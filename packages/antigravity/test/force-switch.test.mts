import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { AGY_ACCOUNTS } from '../../protocol/src/agy-accounts.mjs'
import { EXTENSION } from '../../protocol/src/device.mjs'
import type { RpcPeer, WireMessage } from '../../shared/src/types.mjs'
import { type Backend, loadAcp } from '../src/backend-loader.mjs'
import { AgyCredentialVault, FORCE_FILE_TOKEN } from '../src/credential-vault.mjs'
import { AntigravityRouter } from '../src/router.mjs'

function makeClient(
  router: AntigravityRouter,
  id: string,
  extensions: string[] = ['acpControls', AGY_ACCOUNTS, EXTENSION.backgroundTasks],
) {
  const messages: any[] = []
  const peer: RpcPeer = { id, close() {}, send: (message) => messages.push(message) }
  let seq = 0
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const request = ++seq
    await router.handle(peer, { id: request, method, params })
    const response = messages.find((message) => message.id === request)
    if (!response || response.error)
      throw Object.assign(new Error(response?.error?.message ?? 'missing reply'), {
        code: response?.error?.code,
      })
    return response.result
  }
  return {
    peer,
    messages,
    call,
    disconnect: () => router.closePeer(peer),
    init: () => call('initialize', { capabilities: { litchExtensions: extensions } }),
  }
}

async function waitUntil(check: () => boolean, label: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (check()) return
    await delay(20)
  }
  assert.fail(`等待超时：${label}`)
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function mockFixture(
  t: { after(fn: () => Promise<void>): void },
  options: {
    supportsStop?: boolean
    stopHook?: (stop: () => void) => Promise<void>
    env?: NodeJS.ProcessEnv
    sdk?: Backend
  } = {},
) {
  const home = await mkdtemp(join(tmpdir(), 'litch-agy-force-mock-'))
  const data = join(home, '.gemini', 'antigravity-cli')
  const state = join(home, 'adapter')
  const token = join(new AgyCredentialVault(data).active, 'antigravity-oauth-token')
  const cli = join(home, 'fake-agy')
  writeFileSync(cli, '#!/bin/sh\n# v1.5.30\n', { mode: 0o700 })
  let generation = 0
  let running = false
  let stopCalls = 0
  let acpStarts = 0
  let ignoreFlag = false
  let holdProbe: (() => Promise<void>) | undefined
  let quotaGate: { started: Promise<void>; aborted: Promise<void> } | undefined
  let quotaHold = false
  const observations: Array<{ input: unknown; credential: string }> = []
  const router = new AntigravityRouter(state, {
    env: { HOME: home, USERPROFILE: home, CHA_AGY_CLI: cli, ...options.env },
    ...(options.sdk ? { sdk: options.sdk } : {}),
    quota: (_account, signal) => {
      if (!quotaHold) return Promise.resolve(null)
      let markStarted!: () => void
      let markAborted!: () => void
      const started = new Promise<void>((resolve) => {
        markStarted = resolve
      })
      const aborted = new Promise<void>((resolve) => {
        markAborted = resolve
      })
      quotaGate = { started, aborted }
      markStarted()
      return new Promise((resolve) => {
        signal.addEventListener(
          'abort',
          () => {
            markAborted()
            resolve(null)
          },
          { once: true },
        )
      })
    },
    acp: async (_id, env): Promise<Backend> => {
      acpStarts++
      const forced = env[FORCE_FILE_TOKEN] === 'true'
      const isolated = env.HOME !== home
      assert.ok(env.HOME)
      const dir = join(env.HOME, '.gemini', 'antigravity-cli')
      const app = env.CHA_AGY_ARGS?.match(/--app-data-dir=(\S+)/)?.[1] ?? 'antigravity-cli'
      const path = join(env.HOME, '.gemini', app, 'antigravity-oauth-token')
      const pid = ++generation
      const log = join(dir, 'log', `acp-server-20261222_140000-${pid}.log`)
      let guard: Parameters<NonNullable<Backend['setAccountGuard']>>[0] | undefined
      let verified = false
      const readCred = () => (forced ? (existsSync(path) ? readFileSync(path, 'utf8') : '') : 'dev')
      const probeAccount = async () => {
        if (!isolated && holdProbe) {
          const hold = holdProbe
          holdProbe = undefined
          await hold()
        }
        const identity = readCred().split(':')[0]
        const email = `${identity}@example.invalid`
        mkdirSync(dirname(log), { recursive: true })
        if (forced && !ignoreFlag)
          appendFileSync(log, `Using file-based token storage because ${FORCE_FILE_TOKEN} is set\n`)
        if (identity) appendFileSync(log, `applyAuthResult: email=${email}, authMethod=consumer\n`)
        return {
          pid,
          identity:
            forced && identity
              ? { email: createHash('sha256').update(`agy:email:${email}`).digest('hex') }
              : null,
          view: {
            status: identity ? ('signedIn' as const) : ('signedOut' as const),
            methods: [],
            logout: true,
            instruction: null,
          },
        }
      }
      const backend: Backend = {
        probeAccount,
        accountBusy: () => !isolated && running,
        ...(options.supportsStop !== false
          ? {
              async stopForAccountSwitch() {
                stopCalls++
                if (options.stopHook) {
                  await options.stopHook(() => {
                    running = false
                  })
                } else {
                  running = false
                }
              },
            }
          : {}),
        setAccountGuard(check) {
          guard = check
        },
        async ensureAccount() {
          if (verified) return
          assert.ok(guard)
          const validate = guard()
          assert.ok(validate)
          validate(await probeAccount())
          verified = true
        },
        closePeer() {},
        async close() {},
        handle(peer: RpcPeer, message: WireMessage) {
          if (!('method' in message && 'id' in message)) return
          const params: any = message.params ?? {}
          let result: unknown = {}
          if (message.method === 'litch/acp/auth/authenticate')
            result = { login: { attemptId: 'fixture' } }
          else if (message.method === 'litch/acp/auth/continue') {
            assert.ok(isolated)
            writeFileSync(path, params.authorizationCode)
          } else if (message.method === 'runtime/info') {
            result = { engine: 'agy', extensions: ['acpControls'] }
          } else if (message.method === 'thread/start' || message.method === 'thread/resume') {
            result = {
              thread: {
                id: params.threadId ?? 'session-1',
                cwd: home,
                createdAt: 1,
                updatedAt: 1,
                turns: [],
              },
            }
          } else if (message.method === 'turn/start') {
            observations.push({ input: params.input, credential: readCred() })
          }
          peer.send({ jsonrpc: '2.0', id: message.id, result })
        },
      }
      return backend
    },
  })
  t.after(async () => {
    running = false
    await router.close()
    await rm(home, { recursive: true, force: true })
  })
  const owner = makeClient(router, 'owner')
  await owner.init()
  const add = async (label: string) =>
    (await owner.call('litch/acp/accounts/add', { label })).account.id as string
  const authorize = async (id: string, cred: string) => {
    const { login } = await owner.call('litch/acp/auth/authenticate', {
      litchAgyAccountId: id,
      methodId: 'oauth-personal',
    })
    await owner.call('litch/acp/auth/continue', {
      litchAgyAccountId: id,
      attemptId: login.attemptId,
      authorizationCode: cred,
    })
  }
  return {
    home,
    data,
    state,
    token,
    router,
    owner,
    add,
    authorize,
    observations,
    setBusy: (value: boolean) => {
      running = value
    },
    setIgnoreFlag: (value: boolean) => {
      ignoreFlag = value
    },
    setQuotaHold: (value: boolean) => {
      quotaHold = value
    },
    quotaGate: () => quotaGate,
    stopCalls: () => stopCalls,
    acpStarts: () => acpStarts,
    holdProbe: () => {
      let notify!: () => void
      let release!: () => void
      const started = new Promise<void>((resolve) => {
        notify = resolve
      })
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      holdProbe = () => {
        notify()
        return gate
      }
      return { started, release }
    },
    readActiveToken: () => (existsSync(token) ? readFileSync(token, 'utf8') : null),
  }
}

test('强切前置校验：能力声明、force 类型与 expectedCurrent 绑定、目标/登录中/同号/路径校验均不误停旧工作', async (t) => {
  const f = await mockFixture(t)
  const a = await f.add('A')
  const b = await f.add('B')
  const c = await f.add('C')
  await f.authorize(a, 'a:token')
  await f.authorize(b, 'b:token')
  await f.owner.call('litch/acp/accounts/select', { litchAgyAccountId: a })

  const list = await f.owner.call('litch/acp/accounts/list')
  assert.equal(list.forceSelect, true)
  assert.equal(list.current, a)

  f.setBusy(true)
  // 普通切换仍报 -32071，不停止工作
  await assert.rejects(
    f.owner.call('litch/acp/accounts/select', { litchAgyAccountId: b, expectedCurrent: a }),
    { code: -32071 },
  )
  await assert.rejects(
    f.owner.call('litch/acp/accounts/select', {
      litchAgyAccountId: b,
      expectedCurrent: a,
      force: false,
    }),
    { code: -32071 },
  )
  // 非布尔 force / 缺少 expectedCurrent / 当前账号不匹配 / 目标未登录 / 不存在目标均直接拒绝，绝不停止
  await assert.rejects(
    f.owner.call('litch/acp/accounts/select', {
      litchAgyAccountId: b,
      expectedCurrent: a,
      force: 'true' as any,
    }),
    { code: -32602 },
  )
  await assert.rejects(
    f.owner.call('litch/acp/accounts/select', { litchAgyAccountId: b, force: true }),
    { code: -32602 },
  )
  await assert.rejects(
    f.owner.call('litch/acp/accounts/select', {
      litchAgyAccountId: b,
      expectedCurrent: '',
      force: true,
    }),
    { code: -32602 },
  )
  await assert.rejects(
    f.owner.call('litch/acp/accounts/select', {
      litchAgyAccountId: b,
      expectedCurrent: 'default',
      force: true,
    }),
    { code: -32004, message: /当前账号已变化/ },
  )
  await assert.rejects(
    f.owner.call('litch/acp/accounts/select', {
      litchAgyAccountId: c,
      expectedCurrent: a,
      force: true,
    }),
    { code: -32004, message: /请先登录/ },
  )
  await assert.rejects(
    f.owner.call('litch/acp/accounts/select', {
      litchAgyAccountId: '00000000-0000-4000-8000-000000000099',
      expectedCurrent: a,
      force: true,
    }),
    { code: -32602 },
  )
  // 目标就是当前账号时，即使带 force:true 也绝不停止工作
  assert.deepEqual(
    await f.owner.call('litch/acp/accounts/select', {
      litchAgyAccountId: a,
      expectedCurrent: a,
      force: true,
    }),
    { current: a },
  )
  // 正在登录中时拒绝强切且不停止工作
  const { login } = await f.owner.call('litch/acp/auth/authenticate', {
    litchAgyAccountId: c,
    methodId: 'oauth-personal',
  })
  await assert.rejects(
    f.owner.call('litch/acp/accounts/select', {
      litchAgyAccountId: b,
      expectedCurrent: a,
      force: true,
    }),
    { code: -32004, message: /请先结束/ },
  )
  await f.owner.call('litch/acp/auth/cancel', { litchAgyAccountId: c, attemptId: login.attemptId })
  // 凭据目录残留异常事务时 preflight 拦住，不白停工作
  const journal = join(f.data, 'litch-account-credentials', 'transition.json')
  writeFileSync(journal, '{"broken":true}')
  await assert.rejects(
    f.owner.call('litch/acp/accounts/select', {
      litchAgyAccountId: b,
      expectedCurrent: a,
      force: true,
    }),
    { code: -32004, message: /凭据路径重定向或不一致/ },
  )
  assert.equal(f.stopCalls(), 0)
  assert.equal(f.readActiveToken(), 'a:token')
})

test('并发强切、在途额度查询中止、后端不支持强停、停止失败与停止中断连均保证凭据安全', async (t) => {
  // 1) 后端不支持 stopForAccountSwitch 且正忙：绝不跳过 busy
  {
    const f = await mockFixture(t, { supportsStop: false })
    const a = await f.add('A')
    const b = await f.add('B')
    await f.authorize(a, 'a:token')
    await f.authorize(b, 'b:token')
    await f.owner.call('litch/acp/accounts/select', { litchAgyAccountId: a })
    f.setBusy(true)
    await assert.rejects(
      f.owner.call('litch/acp/accounts/select', {
        litchAgyAccountId: b,
        expectedCurrent: a,
        force: true,
      }),
      { code: -32004, message: /不支持强制停止/ },
    )
    assert.equal(f.readActiveToken(), 'a:token')
    assert.equal((await f.owner.call('litch/acp/accounts/list')).current, a)
  }

  // 2) 停止失败时绝不移动凭据
  {
    const f = await mockFixture(t, {
      stopHook: async () => {
        throw new Error('进程拒绝退出')
      },
    })
    const a = await f.add('A')
    const b = await f.add('B')
    await f.authorize(a, 'a:token')
    await f.authorize(b, 'b:token')
    await f.owner.call('litch/acp/accounts/select', { litchAgyAccountId: a })
    f.setBusy(true)
    await assert.rejects(
      f.owner.call('litch/acp/accounts/select', {
        litchAgyAccountId: b,
        expectedCurrent: a,
        force: true,
      }),
      /进程拒绝退出/,
    )
    assert.equal(f.readActiveToken(), 'a:token')
    assert.equal((await f.owner.call('litch/acp/accounts/list')).current, a)
  }

  // 3) 并发强切互斥 + 在途额度查询中止 + 停止期间新回合排队到新账号
  {
    let releaseStop!: () => void
    let stopEntered!: () => void
    const entered = new Promise<void>((resolve) => {
      stopEntered = resolve
    })
    const gate = new Promise<void>((resolve) => {
      releaseStop = resolve
    })
    const f = await mockFixture(t, {
      stopHook: async (markStopped) => {
        stopEntered()
        await gate
        markStopped()
      },
    })
    const a = await f.add('A')
    const b = await f.add('B')
    const c = await f.add('C')
    await f.authorize(a, 'a:token')
    await f.authorize(b, 'b:token')
    await f.authorize(c, 'c:token')
    await f.owner.call('litch/acp/accounts/select', { litchAgyAccountId: a })
    const { thread } = await f.owner.call('thread/start')
    f.setBusy(true)
    f.setQuotaHold(true)
    const quotaReq = f.owner.call('account/rateLimits/read', {})
    await waitUntil(() => !!f.quotaGate(), '额度查询进入')
    const qGate = f.quotaGate()
    assert.ok(qGate)
    await qGate.started

    const first = f.owner.call('litch/acp/accounts/select', {
      litchAgyAccountId: b,
      expectedCurrent: a,
      force: true,
    })
    await entered
    await qGate.aborted
    // 并发第二次强切被立刻拒绝，且不会报 -32071
    await assert.rejects(
      f.owner.call('litch/acp/accounts/select', {
        litchAgyAccountId: c,
        expectedCurrent: a,
        force: true,
      }),
      { code: -32004, message: /请先结束/ },
    )
    // 切换期间到达的新回合被阻塞，绝不发给旧账号
    const queuedTurn = f.owner.call('turn/start', { threadId: thread.id, input: 'after-force' })
    assert.equal(f.observations.length, 0)
    releaseStop()
    assert.deepEqual(await first, { current: b })
    await quotaReq
    await queuedTurn
    assert.equal(f.observations.at(-1)?.credential, 'b:token')
    assert.equal(f.readActiveToken(), 'b:token')
  }

  // 4) 停止期间发起连接断开：不移动凭据，原账号仍可恢复工作
  {
    let releaseStop!: () => void
    let stopEntered!: () => void
    const entered = new Promise<void>((resolve) => {
      stopEntered = resolve
    })
    const gate = new Promise<void>((resolve) => {
      releaseStop = resolve
    })
    const f = await mockFixture(t, {
      stopHook: async (markStopped) => {
        stopEntered()
        await gate
        markStopped()
      },
    })
    const a = await f.add('A')
    const b = await f.add('B')
    await f.authorize(a, 'a:token')
    await f.authorize(b, 'b:token')
    await f.owner.call('litch/acp/accounts/select', { litchAgyAccountId: a })
    f.setBusy(true)
    const switching = f.owner.call('litch/acp/accounts/select', {
      litchAgyAccountId: b,
      expectedCurrent: a,
      force: true,
    })
    await entered
    f.owner.disconnect()
    releaseStop()
    await assert.rejects(switching, /连接已断开|客户端已断开/)
    const second = makeClient(f.router, 'second')
    await second.init()
    assert.equal((await second.call('litch/acp/accounts/list')).current, a)
    assert.equal(f.readActiveToken(), 'a:token')
  }

  // 5) 停止后核验失败回滚 & 提交前断连回滚
  {
    const f = await mockFixture(t)
    const a = await f.add('A')
    const b = await f.add('B')
    await f.authorize(a, 'a:token')
    await f.authorize(b, 'b:token')
    await f.owner.call('litch/acp/accounts/select', { litchAgyAccountId: a })
    f.setBusy(true)
    f.setIgnoreFlag(true)
    await assert.rejects(
      f.owner.call('litch/acp/accounts/select', {
        litchAgyAccountId: b,
        expectedCurrent: a,
        force: true,
      }),
      /无法确认文件凭据模式/,
    )
    assert.equal(f.readActiveToken(), 'a:token')
    assert.equal((await f.owner.call('litch/acp/accounts/list')).current, a)

    // 恢复支持后，在核验提交前断开连接，确认完整回滚到 A
    f.setIgnoreFlag(false)
    f.setBusy(true)
    const hold = f.holdProbe()
    const switching = f.owner.call('litch/acp/accounts/select', {
      litchAgyAccountId: b,
      expectedCurrent: a,
      force: true,
    })
    await hold.started
    f.owner.disconnect()
    hold.release()
    await assert.rejects(switching, /连接已断开|客户端已断开/)
    const after = makeClient(f.router, 'after')
    await after.init()
    assert.equal((await after.call('litch/acp/accounts/list')).current, a)
    assert.equal(f.readActiveToken(), 'a:token')
    assert.equal(new AgyCredentialVault(f.data).has(b), true)
  }
})

const forceAgyCli = `import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const baseHome = process.env.TEST_SHARED_HOME || process.env.HOME
const app = process.argv.findLast(arg => arg.startsWith('--app-data-dir='))?.split('=')[1] ?? 'antigravity-cli'
const profile = process.argv.findLast(arg => arg.startsWith('--cli_dir_name='))?.split('=')[1] ?? '.'
const data = join(process.env.HOME, '.gemini', app)
const tokenPath = join(data, 'antigravity-oauth-token')
const eventsPath = join(baseHome, 'cli-events.jsonl')
const logDir = join(data, profile, 'log')
mkdirSync(logDir, { recursive: true })
const token = existsSync(tokenPath) ? readFileSync(tokenPath, 'utf8') : ''
const identity = token.split(':')[0] || ''
const mode = process.env.LITCH_AGY_ACP_SHELL || 'unknown'
const isolated = process.argv.includes('--sandbox')
const log = join(logDir, 'acp-server-' + process.pid + '.log')
if (process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === 'true')
  appendFileSync(log, 'Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set\\n')
if (identity)
  appendFileSync(log, 'applyAuthResult: email=' + identity + '@example.invalid, authMethod=consumer\\n')

const emit = (entry) => appendFileSync(eventsPath, JSON.stringify({ pid: process.pid, mode, isolated, identity, ...entry }) + '\\n')
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n')
const pendingPrompts = new Map()
const versions = existsSync(join(baseHome, 'cli-version')) ? readFileSync(join(baseHome, 'cli-version'), 'utf8').trim() : '1.5.10'
const sessions = new Map()
const historyFile = join(baseHome, 'cli-history.json')
const loadHistory = () => (existsSync(historyFile) ? JSON.parse(readFileSync(historyFile, 'utf8')) : {})
const saveHistory = (all) => writeFileSync(historyFile, JSON.stringify(all))

let seq = 1
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line)
  if (!msg.method) continue
  emit({ method: msg.method, sessionId: msg.params?.sessionId ?? null })
  if (msg.method === 'session/cancel') {
    const sid = msg.params?.sessionId
    const p = pendingPrompts.get(sid)
    if (p) {
      pendingPrompts.delete(sid)
      send({ id: p.id, result: { stopReason: 'cancelled' } })
    }
    continue
  }
  if (msg.id === undefined) continue
  if (msg.method === 'initialize') {
    send({
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'agy', version: versions },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { list: {}, resume: {}, close: {} },
          _meta: { antigravity: { systemPrompt: { append: true } } },
        },
      },
    })
    continue
  }
  if (msg.method === 'session/list') {
    send({ id: msg.id, result: { sessions: [] } })
    continue
  }
  if (msg.method === 'session/new') {
    const sid = 'sess-' + process.pid + '-' + seq++
    sessions.set(sid, [])
    const all = loadHistory()
    all[sid] = []
    saveHistory(all)
    send({
      id: msg.id,
      result: {
        sessionId: sid,
        models: { currentModelId: 'fake', availableModels: [{ modelId: 'fake', name: 'Fake' }] },
      },
    })
    continue
  }
  if (msg.method === 'session/resume') {
    send({
      id: msg.id,
      result: {
        models: { currentModelId: 'fake', availableModels: [{ modelId: 'fake', name: 'Fake' }] },
      },
    })
    continue
  }
  if (msg.method === 'session/load') {
    if (existsSync(join(baseHome, 'block-load'))) {
      // 模拟阻塞回读：等待外部释放标记文件
      while (existsSync(join(baseHome, 'block-load'))) {
        await new Promise((r) => setTimeout(r, 25))
      }
      send({
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: { sessionUpdate: 'tool_call', toolCallId: 'sub-1', name: 'invoke_subagent', status: 'completed' },
        },
      })
      send({
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '晚到回读结果' } },
        },
      })
    }
    send({ id: msg.id, result: {} })
    continue
  }
  if (msg.method === 'session/close') {
    send({ id: msg.id, result: {} })
    continue
  }
  if (msg.method === 'session/prompt') {
    const sid = msg.params.sessionId
    const promptText = (msg.params.prompt || []).map((b) => b.text || '').join('\\n')
    const all = loadHistory()
    all[sid] = [...(all[sid] || []), identity + ':' + promptText]
    saveHistory(all)
    emit({ method: 'prompt.recorded', sessionId: sid, promptText, historyLen: all[sid].length })
    if (promptText.includes('WATCH_SUBAGENT')) {
      send({
        method: 'session/update',
        params: {
          sessionId: sid,
          update: { sessionUpdate: 'tool_call', toolCallId: 'sub-1', name: 'invoke_subagent', status: 'completed' },
        },
      })
      send({ id: msg.id, result: { stopReason: 'end_turn' } })
      continue
    }
    if (promptText.includes('HOLD_APPROVAL')) {
      pendingPrompts.set(sid, { id: msg.id })
      send({
        id: 'perm-' + sid,
        method: 'session/request_permission',
        params: {
          sessionId: sid,
          toolCall: { toolCallId: 'tc-' + sid, title: 'Run test', kind: 'execute' },
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
          ],
        },
      })
      continue
    }
    if (promptText.includes('HOLD_TURN')) {
      pendingPrompts.set(sid, { id: msg.id })
      continue
    }
    send({
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'reply:' + identity + ':hist=' + all[sid].length },
        },
      },
    })
    send({ id: msg.id, result: { stopReason: 'end_turn' } })
  }
}
`

test('真实 AcpServer 强切：覆盖普通/受管/隔离回合、审批、后台看护与命令，抑制续跑、不误停 SDK、支持重接历史与核验失败回滚', async (t) => {
  const home = realpathSync(await mkdtemp(join(tmpdir(), 'litch-agy-force-acp-')))
  const data = join(home, '.gemini', 'antigravity-cli')
  const state = join(home, 'adapter')
  const cli = join(home, 'force-agy.mjs')
  writeFileSync(cli, forceAgyCli, { mode: 0o700 })
  let sdkClosed = false
  let sdkCalls = 0
  const sdk: Backend = {
    handle(peer, message) {
      if (!('method' in message && 'id' in message)) return
      sdkCalls++
      peer.send({ jsonrpc: '2.0', id: message.id, result: { ok: true } })
    },
    closePeer() {},
    async close() {
      sdkClosed = true
    },
  }
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    TEST_SHARED_HOME: home,
    PATH: process.env.PATH,
    CHA_AGY_CLI: cli,
    CHA_AGY_FORCE_SWITCH_CANCEL_GRACE_MS: '800',
  }
  let currentAcp: (Backend & { shells?: any; agyBackground?: any }) | undefined
  const router = new AntigravityRouter(state, {
    env,
    sdk,
    acp: async (_account, acpEnv) => {
      const server = await loadAcp(state, acpEnv)
      if (acpEnv.HOME === home) currentAcp = server as any
      return server
    },
  })
  t.after(async () => {
    await router.close()
    await rm(home, { recursive: true, force: true })
  })

  const owner = makeClient(router, 'owner')
  await owner.init()
  const a = (await owner.call('litch/acp/accounts/add', { label: 'A' })).account.id as string
  const b = (await owner.call('litch/acp/accounts/add', { label: 'B' })).account.id as string
  const seedSlot = (id: string, value: string) => {
    const slot = join(data, 'litch-account-credentials', id)
    mkdirSync(slot, { recursive: true, mode: 0o700 })
    writeFileSync(join(slot, 'antigravity-oauth-token'), value, { mode: 0o600 })
    const file = join(state, 'accounts.json')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    raw.accounts = raw.accounts.map((row: any) =>
      row.id === id
        ? {
            ...row,
            state: 'ready',
            email: `${value.split(':')[0]}@example.invalid`,
            identity: {
              email: createHash('sha256')
                .update(`agy:email:${value.split(':')[0]}@example.invalid`)
                .digest('hex'),
            },
          }
        : row,
    )
    writeFileSync(file, JSON.stringify(raw))
  }
  seedSlot(a, 'alpha:v1')
  seedSlot(b, 'beta:v1')

  // 重新实例化以读取种子状态，并切到 A
  const router2 = new AntigravityRouter(state, {
    env,
    sdk,
    acp: async (_account, acpEnv) => {
      const server = await loadAcp(state, acpEnv)
      if (acpEnv.HOME === home) currentAcp = server as any
      return server
    },
  })
  t.after(async () => {
    await router2.close()
  })
  await router.close()
  sdkClosed = false

  const c = makeClient(router2, 'c1')
  await c.init()
  await c.call('litch/acp/accounts/select', { litchAgyAccountId: a })

  // 1) 普通会话（进行中回合 + 审批）
  const ordinary = (await c.call('thread/start', { cwd: home })).thread.id as string
  // 2) 受管会话（进行中回合）
  const managed = (await c.call('thread/start', { cwd: home, litchAgyManagedShell: true })).thread
    .id as string
  // 3) 隔离会话（isolatedSkills，进行中回合）
  const restricted = (
    await c.call('thread/start', {
      cwd: home,
      dynamicTools: [
        {
          type: 'namespace',
          name: 'litch_isolated_skills',
          description: 'isolated skills',
          tools: [],
        },
      ],
    })
  ).thread.id as string
  // 4) 后台看护会话（1.5.10 + invoke_subagent 触发 agyBackground watch）
  const watched = (await c.call('thread/start', { cwd: home })).thread.id as string
  const watchTurn = (
    await c.call('turn/start', {
      threadId: watched,
      input: [{ type: 'text', text: 'WATCH_SUBAGENT' }],
    })
  ).turn.id as string
  await waitUntil(
    () =>
      c.messages.some(
        (m) =>
          m.method === 'turn/completed' &&
          m.params?.threadId === watched &&
          m.params?.turn?.id === watchTurn,
      ),
    '看护前置回合完成',
  )
  assert.ok(currentAcp?.agyBackground?.tasks(watched.slice('agy:acp:'.length)).length > 0)

  // 启动运行中后台命令（带 wakeOnExit:true）
  assert.ok(currentAcp)
  const shellTask = currentAcp.shells.start(
    ordinary.slice('agy:acp:'.length),
    { command: 'node -e "setTimeout(() => {}, 30000)"', wakeOnExit: true },
    home,
  )
  assert.ok(shellTask.pid && pidAlive(shellTask.pid))

  // 在普通（含审批）、受管、隔离三个会话上各起一个阻塞回合
  await c.call('turn/start', {
    threadId: ordinary,
    input: [{ type: 'text', text: 'HOLD_APPROVAL' }],
  })
  await c.call('turn/start', {
    threadId: managed,
    input: [{ type: 'text', text: 'HOLD_TURN_MANAGED' }],
  })
  await c.call('turn/start', {
    threadId: restricted,
    input: [{ type: 'text', text: 'HOLD_TURN_ISOLATED' }],
  })
  await waitUntil(
    () => c.messages.some((m) => m.method === 'item/commandExecution/requestApproval'),
    '等待审批到达',
  )
  const eventsBefore = readFileSync(join(home, 'cli-events.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  const oldPids = [...new Set(eventsBefore.map((e) => e.pid as number))]
  assert.ok(eventsBefore.some((e) => e.isolated && e.identity === 'alpha'))
  assert.ok(oldPids.length >= 3, `应同时存在普通/受管/隔离进程: ${JSON.stringify(oldPids)}`)

  // 普通切换必须仍然报 -32071
  await assert.rejects(
    c.call('litch/acp/accounts/select', { litchAgyAccountId: b, expectedCurrent: a }),
    { code: -32071 },
  )

  // 执行显式强切 A -> B
  const switched = await c.call('litch/acp/accounts/select', {
    litchAgyAccountId: b,
    expectedCurrent: a,
    force: true,
  })
  assert.deepEqual(switched, { current: b })
  assert.equal(sdkClosed, false)
  assert.equal(
    readFileSync(join(new AgyCredentialVault(data).active, 'antigravity-oauth-token'), 'utf8'),
    'beta:v1',
  )

  // 确认旧 agy 进程全部退出，后台 shell 进程已停且没有续跑
  for (const pid of oldPids) assert.equal(pidAlive(pid), false, `旧 agy 进程 ${pid} 应已退出`)
  await waitUntil(() => !pidAlive(shellTask.pid), '后台 shell 进程退出')
  for (const tid of [ordinary, managed, restricted]) {
    assert.ok(
      c.messages.some(
        (m) =>
          m.method === 'turn/completed' &&
          m.params?.threadId === tid &&
          m.params?.turn?.status === 'interrupted',
      ),
      `会话 ${tid} 应以 interrupted 结束`,
    )
  }
  assert.ok(c.messages.some((m) => m.method === 'serverRequest/resolved'))

  // 等一小段窗口确认没有任何被停后台命令或看护悄悄续跑
  const promptCountAfterSwitch = readFileSync(join(home, 'cli-events.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
    .filter((e) => e.method === 'prompt.recorded').length
  await delay(500)
  const promptCountLater = readFileSync(join(home, 'cli-events.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
    .filter((e) => e.method === 'prompt.recorded').length
  assert.equal(promptCountLater, promptCountAfterSwitch, '被停任务绝不能悄悄续跑')

  // 切到 B 后，原普通会话和受管会话按原 ID 重接历史，并用 B 的凭据继续
  assert.equal((await c.call('thread/resume', { threadId: ordinary })).thread.id, ordinary)
  const afterTurn = (
    await c.call('turn/start', {
      threadId: ordinary,
      input: [{ type: 'text', text: 'AFTER_SWITCH_B' }],
    })
  ).turn.id as string
  await waitUntil(
    () =>
      c.messages.some(
        (m) =>
          m.method === 'turn/completed' &&
          m.params?.threadId === ordinary &&
          m.params?.turn?.id === afterTurn &&
          m.params?.turn?.status === 'completed',
      ),
    '切到 B 后原会话续跑完成',
  )
  const recordedAfter = readFileSync(join(home, 'cli-events.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
    .find((e) => e.method === 'prompt.recorded' && e.promptText.includes('AFTER_SWITCH_B'))
  assert.equal(recordedAfter?.identity, 'beta')
  assert.ok(recordedAfter?.historyLen >= 2, '应保留原会话历史')

  // 核验失败回滚：破坏 A 私库令牌为错误身份，强切 B -> A 停止 B 的活动回合后核验失败应回滚回 B
  writeFileSync(
    join(data, 'litch-account-credentials', a, 'antigravity-oauth-token'),
    'intruder:v1',
    { mode: 0o600 },
  )
  await c.call('turn/start', {
    threadId: ordinary,
    input: [{ type: 'text', text: 'HOLD_TURN_BEFORE_ROLLBACK' }],
  })
  await assert.rejects(
    c.call('litch/acp/accounts/select', {
      litchAgyAccountId: a,
      expectedCurrent: b,
      force: true,
    }),
    /与所选账号不符/,
  )
  assert.equal((await c.call('litch/acp/accounts/list')).current, b)
  assert.equal(
    readFileSync(join(new AgyCredentialVault(data).active, 'antigravity-oauth-token'), 'utf8'),
    'beta:v1',
  )
  // 回滚后 B 仍可重接同一会话继续工作
  const rollbackTurn = (
    await c.call('turn/start', {
      threadId: ordinary,
      input: [{ type: 'text', text: 'AFTER_ROLLBACK_B' }],
    })
  ).turn.id as string
  await waitUntil(
    () =>
      c.messages.some(
        (m) =>
          m.method === 'turn/completed' &&
          m.params?.threadId === ordinary &&
          m.params?.turn?.id === rollbackTurn &&
          m.params?.turn?.status === 'completed',
      ),
    '回滚后原会话继续完成',
  )
  assert.equal(sdkCalls, 0)
})

test('X-35 协作回归：账号失效时可列停现存看护与命令且不启动新后端/登录，并绕开阻塞回读避免晚返', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'litch-agy-x35-bg-'))
  const data = join(home, '.gemini', 'antigravity-cli')
  const state = join(home, 'adapter')
  const cli = join(home, 'force-agy.mjs')
  writeFileSync(cli, forceAgyCli, { mode: 0o700 })
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    TEST_SHARED_HOME: home,
    PATH: process.env.PATH,
    CHA_AGY_CLI: cli,
  }
  let acpCreations = 0
  let currentAcp:
    | (Backend & { shells?: any; agyBackground?: any; live?: Map<string, any> })
    | undefined
  const router = new AntigravityRouter(state, {
    env,
    acp: async (_account, acpEnv) => {
      acpCreations++
      const server = await loadAcp(state, acpEnv)
      if (acpEnv.HOME === home) currentAcp = server as any
      return server
    },
  })
  t.after(async () => {
    await router.close()
    await rm(home, { recursive: true, force: true })
  })

  const c = makeClient(router, 'c1')
  await c.init()
  const a = (await c.call('litch/acp/accounts/add', { label: 'A' })).account.id as string
  const slot = join(data, 'litch-account-credentials', a)
  mkdirSync(slot, { recursive: true, mode: 0o700 })
  writeFileSync(join(slot, 'antigravity-oauth-token'), 'alpha:v1', { mode: 0o600 })
  const accountsFile = join(state, 'accounts.json')
  const rawAccounts = JSON.parse(readFileSync(accountsFile, 'utf8'))
  rawAccounts.accounts = rawAccounts.accounts.map((row: any) =>
    row.id === a
      ? {
          ...row,
          state: 'unavailable',
          current: true,
          email: 'alpha@example.invalid',
          identity: {
            email: createHash('sha256').update('agy:email:alpha@example.invalid').digest('hex'),
          },
        }
      : row,
  )
  writeFileSync(accountsFile, JSON.stringify(rawAccounts))

  // 1) 后端尚未加载且当前账号失效：list/terminate/clean 返回空/false，绝不启动新后端/凭据/CLI
  const coldRouter = new AntigravityRouter(state, {
    env,
    acp: async () => {
      acpCreations++
      throw new Error('绝不能启动新后端或登录')
    },
  })
  t.after(async () => {
    await coldRouter.close()
  })
  const cold = makeClient(coldRouter, 'cold')
  await cold.init()
  const coldThread = 'agy:acp:not-loaded-session'
  assert.deepEqual(await cold.call('thread/backgroundTerminals/list', { threadId: coldThread }), {
    data: [],
    nextCursor: null,
  })
  assert.deepEqual(
    await cold.call('thread/backgroundTerminals/terminate', {
      threadId: coldThread,
      processId: 'agy-result-watch:t1',
    }),
    { terminated: false },
  )
  assert.deepEqual(
    await cold.call('thread/backgroundTerminals/clean', { threadId: coldThread }),
    {},
  )
  // 缺少 threadId / 旧独立账号 / 携带 litchAgyAccountId 仍受原边界拦截
  await assert.rejects(cold.call('thread/backgroundTerminals/list', {}), { code: -32602 })
  await assert.rejects(
    cold.call('thread/backgroundTerminals/list', {
      threadId: `agy:acp:@${a}:legacy-1`,
    }),
    /只读历史/,
  )
  await assert.rejects(
    cold.call('thread/backgroundTerminals/list', {
      threadId: coldThread,
      litchAgyAccountId: a,
    }),
    { code: -32602 },
  )
  assert.equal(acpCreations, 0, '未加载后端时绝不能触发新后端/CLI 启动')

  // 2) 后端已加载，启用账号 A 建会话并产生 agyBackground 看护 + 运行中 shell；
  //    随后删除活跃凭据使账号失效，仍可在不启动新后端/登录的前提下 list & terminate/clean！
  rawAccounts.accounts = rawAccounts.accounts.map((row: any) =>
    row.id === a ? { ...row, state: 'ready', current: false } : row,
  )
  writeFileSync(accountsFile, JSON.stringify(rawAccounts))
  const liveRouter = new AntigravityRouter(state, {
    env,
    acp: async (_account, acpEnv) => {
      acpCreations++
      const server = await loadAcp(state, acpEnv)
      if (acpEnv.HOME === home) currentAcp = server as any
      return server
    },
  })
  t.after(async () => {
    await liveRouter.close()
  })
  const liveClient = makeClient(liveRouter, 'live')
  await liveClient.init()
  await liveClient.call('litch/acp/accounts/select', { litchAgyAccountId: a })
  const launchesBefore = acpCreations
  const threadId = (await liveClient.call('thread/start', { cwd: home })).thread.id as string
  const rawId = threadId.slice('agy:acp:'.length)

  // 开启阻塞回读标记：让后续看护的 session/load 卡在 serial(threadId) 里
  const blockFile = join(home, 'block-load')
  writeFileSync(blockFile, '1')
  const watchTurnId = (
    await liveClient.call('turn/start', {
      threadId,
      input: [{ type: 'text', text: 'WATCH_SUBAGENT' }],
    })
  ).turn.id as string
  await waitUntil(
    () =>
      liveClient.messages.some(
        (m) =>
          m.method === 'turn/completed' &&
          m.params?.threadId === threadId &&
          m.params?.turn?.id === watchTurnId,
      ),
    '触发看护的回合完成',
  )
  assert.ok((currentAcp?.agyBackground.tasks(rawId).length ?? 0) > 0)

  // 等看护进入阻塞中的 session/load（占用 serial(threadId)）
  await waitUntil(() => {
    if (!existsSync(join(home, 'cli-events.jsonl'))) return false
    return readFileSync(join(home, 'cli-events.jsonl'), 'utf8').includes('"method":"session/load"')
  }, '看护进入阻塞回读 session/load')

  // 此时令账号失效（删除活跃凭据文件，并将账号状态标为 unavailable）
  await rm(join(new AgyCredentialVault(data).active, 'antigravity-oauth-token'), { force: true })
  await assert.rejects(
    liveClient.call('turn/start', { threadId, input: [{ type: 'text', text: 'must-fail' }] }),
    /凭据已缺失|需要重新登录/,
  )
  assert.equal(acpCreations, launchesBefore, '验证失效期间未新建后端')

  // 在 session/load 仍阻塞 serial(threadId) 且账号已失效的状态下，list 与 terminate 必须立即生效
  const startedAt = Date.now()
  const listed = await liveClient.call('thread/backgroundTerminals/list', { threadId })
  const watchItem = listed.data.find((item: any) =>
    String(item.processId).startsWith('agy-result-watch:'),
  )
  assert.ok(watchItem, `应列出阻塞中的看护: ${JSON.stringify(listed)}`)
  const terminated = await liveClient.call('thread/backgroundTerminals/terminate', {
    threadId,
    processId: watchItem.processId,
  })
  assert.deepEqual(terminated, { terminated: true })
  assert.ok(Date.now() - startedAt < 2_000, '应绕开阻塞回读串行锁立即返回')
  assert.equal(currentAcp?.agyBackground.tasks(rawId).length, 0)
  assert.equal(acpCreations, launchesBefore, '停止现存看护绝不启动新后端或登录')

  // 解除阻塞让旧回读晚返，确认旧回读结果绝不被追加到会话里
  await rm(blockFile, { force: true })
  await delay(200)
  const snapshot = currentAcp?.live?.get(rawId)?.projection.snapshot() ?? []
  assert.equal(
    JSON.stringify(snapshot).includes('晚到回读结果'),
    false,
    '被停止看护的旧回读绝不能晚返追加到会话',
  )
})

test('强切停止有界超时：拒绝无限等待且超时时绝不移动凭据', async (t) => {
  let releaseHold!: () => void
  const hold = new Promise<void>((resolve) => {
    releaseHold = resolve
  })
  const f = await mockFixture(t, {
    env: { CHA_AGY_FORCE_SWITCH_TIMEOUT_MS: '120' },
    stopHook: async (markStopped) => {
      await hold
      markStopped()
    },
  })
  // 在 stopForAccountSwitch 之外再测一次在途 work 排空超时
  const a = await f.add('A')
  const b = await f.add('B')
  await f.authorize(a, 'a:token')
  await f.authorize(b, 'b:token')
  await f.owner.call('litch/acp/accounts/select', { litchAgyAccountId: a })
  f.setBusy(true)
  // 用真实 AcpServer + 挂起不退出/超短总超时验证不会无限等待
  releaseHold()
  const home = await mkdtemp(join(tmpdir(), 'litch-agy-timeout-'))
  const data = join(home, '.gemini', 'antigravity-cli')
  const state = join(home, 'adapter')
  const cli = join(home, 'stubborn-agy.mjs')
  writeFileSync(
    cli,
    `import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
const data = join(process.env.HOME, '.gemini', 'antigravity-cli')
mkdirSync(join(data, 'log'), { recursive: true })
const app = process.argv.find(arg => arg.startsWith('--app-data-dir='))?.split('=')[1] ?? 'antigravity-cli'
const path = join(process.env.HOME, '.gemini', app, 'antigravity-oauth-token')
const token = existsSync(path) ? readFileSync(path, 'utf8') : ''
const id = token.split(':')[0] || ''
const log = join(data, 'log', 'acp-server-' + process.pid + '.log')
appendFileSync(log, 'Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set\\n')
if (id) appendFileSync(log, 'applyAuthResult: email=' + id + '@example.invalid, authMethod=consumer\\n')
process.on('SIGTERM', () => {})
setInterval(() => {}, 60_000)
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line)
  if (msg.id === undefined) continue
  if (msg.method === 'initialize')
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { list: {}, resume: {} } } } }) + '\\n')
  else if (msg.method === 'session/list')
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessions: [] } }) + '\\n')
  else if (msg.method === 'session/new')
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'stuck-1', models: { currentModelId: 'fake', availableModels: [{ modelId: 'fake', name: 'Fake' }] } } }) + '\\n')
  else if (msg.method === 'session/prompt') {
    // 故意忽略 session/cancel 与 SIGTERM，测试超时边界
  }
}
`,
    { mode: 0o700 },
  )
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    PATH: process.env.PATH,
    CHA_AGY_CLI: cli,
    CHA_AGY_FORCE_SWITCH_TIMEOUT_MS: '150',
    CHA_AGY_FORCE_SWITCH_CANCEL_GRACE_MS: '50',
  }
  const seed = new AntigravityRouter(state, { env })
  const sc = makeClient(seed, 'seed')
  await sc.init()
  const sa = (await sc.call('litch/acp/accounts/add', { label: 'A' })).account.id as string
  const sb = (await sc.call('litch/acp/accounts/add', { label: 'B' })).account.id as string
  await seed.close()
  for (const [id, val] of [
    [sa, 'alpha:v1'],
    [sb, 'beta:v1'],
  ] as const) {
    mkdirSync(join(data, 'litch-account-credentials', id), { recursive: true, mode: 0o700 })
    writeFileSync(join(data, 'litch-account-credentials', id, 'antigravity-oauth-token'), val, {
      mode: 0o600,
    })
  }
  const accountsFile = join(state, 'accounts.json')
  const raw = JSON.parse(readFileSync(accountsFile, 'utf8'))
  raw.accounts = raw.accounts.map((row: any) => {
    if (row.id === sa)
      return {
        ...row,
        state: 'ready',
        email: 'alpha@example.invalid',
        identity: {
          email: createHash('sha256').update('agy:email:alpha@example.invalid').digest('hex'),
        },
      }
    if (row.id === sb)
      return {
        ...row,
        state: 'ready',
        email: 'beta@example.invalid',
        identity: {
          email: createHash('sha256').update('agy:email:beta@example.invalid').digest('hex'),
        },
      }
    return row
  })
  writeFileSync(accountsFile, JSON.stringify(raw))
  const r = new AntigravityRouter(state, { env })
  t.after(async () => {
    await r.close()
    await rm(home, { recursive: true, force: true })
  })
  const c = makeClient(r, 'c')
  await c.init()
  await c.call('litch/acp/accounts/select', { litchAgyAccountId: sa })
  const { thread } = await c.call('thread/start', { cwd: home })
  await c.call('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'hang' }] })
  const t0 = Date.now()
  await assert.rejects(
    c.call('litch/acp/accounts/select', {
      litchAgyAccountId: sb,
      expectedCurrent: sa,
      force: true,
    }),
    { code: -32004, message: /超时/ },
  )
  assert.ok(Date.now() - t0 < 8_000, '强切停止超时后应迅速返回，绝不无限等待')
  assert.equal((await c.call('litch/acp/accounts/list')).current, sa)
  assert.equal(
    readFileSync(join(new AgyCredentialVault(data).active, 'antigravity-oauth-token'), 'utf8'),
    'alpha:v1',
  )
})
