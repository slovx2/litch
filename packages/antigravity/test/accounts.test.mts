import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { AGY_ACCOUNTS } from '../../protocol/src/agy-accounts.mjs'
import { RESUME_TOOLS_READ } from '../../protocol/src/resume-tools.mjs'
import type { RpcPeer, WireMessage } from '../../shared/src/types.mjs'
import { AgyAccounts } from '../src/accounts.mjs'
import { type Backend, loadAcp } from '../src/backend-loader.mjs'
import { AgyCredentialVault, FORCE_FILE_TOKEN } from '../src/credential-vault.mjs'
import { AntigravityRouter } from '../src/router.mjs'

function client(router: AntigravityRouter, id: string) {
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
    call,
    async completed() {
      for (let i = 0; i < 500; i++) {
        const done = messages.find((m) => m.method === 'turn/completed')
        if (done) return done.params.turn
        await delay(20)
      }
      assert.fail('后台任务没有唤醒会话')
    },
    disconnect: () => router.closePeer(peer),
    init: () =>
      call('initialize', { capabilities: { litchExtensions: ['acpControls', AGY_ACCOUNTS] } }),
  }
}

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const home = await mkdtemp(join(tmpdir(), 'litch-agy-shared-test-'))
  const data = join(home, '.gemini', 'antigravity-cli')
  const state = join(home, 'adapter')
  const token = join(new AgyCredentialVault(data).active, 'antigravity-oauth-token')
  const cli = join(home, 'fake-agy')
  writeFileSync(cli, '#!/bin/sh\n# v1.5.28\n', { mode: 0o700 })
  const threads = new Map<string, string[]>()
  const observations: Array<{ input: string; credential: string; history: string[] }> = []
  const quotaRequests: string[] = []
  let generation = 0
  let running = false
  let ignoreFlag = false
  let probeError: Error | null = null
  let holdProbe: (() => Promise<void>) | undefined
  let activeGeneration: number | null = null
  let native = 'device'
  let hideNativeIdentity = false
  const writeToken = (value: string) => {
    mkdirSync(dirname(token), { recursive: true })
    writeFileSync(token, value, { mode: 0o600 })
  }
  const active = (force: boolean, path: string) =>
    force && !ignoreFlag ? (existsSync(path) ? readFileSync(path, 'utf8') : '') : native
  const factory = () =>
    new AntigravityRouter(state, {
      env: { HOME: home, USERPROFILE: home, CHA_AGY_CLI: cli },
      quota: async (id) => quotaRequests.push(id),
      acp: async (id, env): Promise<Backend> => {
        assert.equal(env[FORCE_FILE_TOKEN], id === 'default' ? undefined : 'true')
        const forced = env[FORCE_FILE_TOKEN] === 'true'
        const isolated = env.HOME !== home
        assert.ok(env.HOME)
        const data = join(env.HOME, '.gemini', 'antigravity-cli')
        const dir = env.CHA_AGY_ARGS?.match(/--app-data-dir=(\S+)/)?.[1] ?? 'antigravity-cli'
        const path = join(env.HOME, '.gemini', dir, 'antigravity-oauth-token')
        const pid = ++generation
        const log = join(data, 'log', `acp-server-20261214_144633-${pid}.log`)
        if (!isolated) activeGeneration = generation
        let guard: Parameters<NonNullable<Backend['setAccountGuard']>>[0] | undefined
        let verifiedGeneration: number | null = null
        const probeAccount = async () => {
          if (!isolated && holdProbe) {
            const hold = holdProbe
            holdProbe = undefined
            await hold()
          }
          if (probeError) throw probeError
          if (!isolated && activeGeneration === null) activeGeneration = ++generation
          const identity = active(forced, path).split(':')[0]
          const email = `${identity}@example.invalid`
          mkdirSync(dirname(log), { recursive: true })
          if (forced && !ignoreFlag)
            appendFileSync(
              log,
              `Using file-based token storage because ${FORCE_FILE_TOKEN} is set\n`,
            )
          if (identity && (forced || !hideNativeIdentity))
            appendFileSync(log, `applyAuthResult: email=${email}, authMethod=consumer\n`)
          if (!forced && hideNativeIdentity)
            appendFileSync(
              join(data, 'log', 'acp-server-20261214_144633-999999.log'),
              `applyAuthResult: email=${email}, authMethod=consumer\n`,
            )
          return {
            pid,
            // 默认账号模拟只在 ACP 日志提供邮箱，保存账号同时提供协议摘要。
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
        return {
          probeAccount,
          accountBusy: () => !isolated && running,
          setAccountGuard(check) {
            guard = check
          },
          async ensureAccount() {
            if (activeGeneration !== null && verifiedGeneration === activeGeneration) return
            assert.ok(guard)
            const validate = guard()
            assert.ok(validate)
            validate(await probeAccount())
            verifiedGeneration = activeGeneration
          },
          closePeer() {},
          async close() {
            if (isolated) return
            assert.equal(running, false, '忙碌进程不能被停止')
            activeGeneration = null
          },
          handle(peer: RpcPeer, message: WireMessage) {
            if (!('method' in message && 'id' in message)) return
            const params: any = message.params ?? {}
            let result: unknown = {}
            if (message.method === 'litch/acp/auth/authenticate')
              result = { login: { attemptId: 'fixture' } }
            if (message.method === 'litch/acp/auth/continue') {
              if (forced) {
                assert.ok(isolated)
                writeFileSync(path, params.authorizationCode)
              } else {
                native = params.authorizationCode
                appendFileSync(
                  join(data, 'log', 'acp-login-123.log'),
                  `applyAuthResult: email=${native}@example.invalid, authMethod=consumer\n`,
                )
              }
            }
            if (message.method === 'runtime/info')
              result = { engine: 'agy', extensions: ['acpControls'] }
            if (message.method === 'thread/start' || message.method === 'thread/resume') {
              const id = params.threadId ?? `session-${threads.size}`
              if (!threads.has(id)) threads.set(id, [])
              result = { thread: { id, cwd: '/fixture', createdAt: 1, updatedAt: 1, turns: [] } }
            }
            if (message.method === 'turn/start') {
              const history = threads.get(params.threadId)
              assert.ok(history)
              observations.push({
                input: params.input,
                credential: active(forced, path),
                history: [...history],
              })
              history.push(params.input)
            }
            peer.send({ jsonrpc: '2.0', id: message.id, result })
          },
        }
      },
    })
  let router = factory()
  t.after(async () => {
    running = false
    await router.close()
    await rm(home, { recursive: true, force: true })
  })
  let channel = client(router, 'owner')
  await channel.init()
  const call: typeof channel.call = (...args) => channel.call(...args)
  const add = async (label: string) =>
    (await call('litch/acp/accounts/add', { label })).account.id as string
  const act = (id: string, method: string, params = {}) =>
    call(method, { litchAgyAccountId: id, ...params })
  const authorize = async (id: string, credential: string) => {
    const { login } = await act(id, 'litch/acp/auth/authenticate', { methodId: 'oauth-personal' })
    await act(id, 'litch/acp/auth/continue', {
      attemptId: login.attemptId,
      authorizationCode: credential,
    })
  }
  return {
    home,
    data,
    state,
    add,
    act,
    authorize,
    async login(id: string, credential: string) {
      await authorize(id, credential)
      await act(id, 'litch/acp/accounts/select')
    },
    call,
    writeToken,
    completed: () => channel.completed(),
    observations,
    quotaRequests,
    disconnect: () => channel.disconnect(),
    generation: () => activeGeneration,
    holdProbe() {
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
    pending: () =>
      readdirSync(join(data, 'litch-account-credentials')).filter((name) =>
        name.startsWith('login-'),
      ),
    setBusy(value: boolean) {
      running = value
    },
    setNative(value: string) {
      native = value
    },
    hideNativeIdentity(value: boolean) {
      hideNativeIdentity = value
    },
    ignoreFlag(value = true) {
      ignoreFlag = value
    },
    setProbeError(error: Error | null) {
      probeError = error
    },
    dropGeneration() {
      activeGeneration = null
    },
    async useCli(source: string) {
      await router.close()
      const file = join(home, 'fixture.mjs')
      writeFileSync(file, source, { mode: 0o700 })
      let acp!: Backend
      router = new AntigravityRouter(state, {
        env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH, CHA_AGY_CLI: file },
        acp: async (_, env) => {
          acp = await loadAcp(state, env)
          return acp
        },
      })
      channel = client(router, 'owner')
      await channel.init()
      // 元数据探测不再创建业务后端，显式核验后再访问该后端的后台命令。
      assert.equal((await call('litch/acp/auth/read')).status, 'signedIn')
      return acp as Backend & {
        shells: { start(id: string, options: object, cwd: string): { status: string } }
      }
    },
    updateCli(version: string) {
      const next = `${cli}.next`
      writeFileSync(next, `#!/bin/sh\n# ${version} ${'x'.repeat(version.length * 4)}\n`)
      chmodSync(next, 0o700)
      const now = new Date(Date.now() + 5_000)
      utimesSync(next, now, now)
      renameSync(next, cli)
    },
    removeActiveToken() {
      if (existsSync(token)) unlinkSync(token)
    },
    readActiveToken() {
      return existsSync(token) ? readFileSync(token, 'utf8') : null
    },
    async restart() {
      await router.close()
      router = factory()
      channel = client(router, 'owner')
      await channel.init()
    },
  }
}

test('手动 A → B → A：同一会话、经理和工作线保留 ID，回到 A 使用写回后的凭据', async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  const b = await f.add('B')
  await f.login(a, 'a:original')
  const threads = []
  for (const role of ['conversation', 'manager', 'workline']) {
    const { thread } = await f.call('thread/start')
    threads.push(thread.id)
    assert.match(thread.id, /^agy:acp:session-/)
    await f.call('turn/start', { threadId: thread.id, input: `A ${role}` })
  }
  f.setBusy(true)
  await f.authorize(b, 'b')
  await assert.rejects(f.act(b, 'litch/acp/accounts/select'), { code: -32071 })
  f.setBusy(false)
  f.writeToken('a:refreshed')
  await f.login(b, 'b')
  await f.restart()
  for (const id of threads) {
    assert.equal((await f.call('thread/resume', { threadId: id })).thread.id, id)
    await f.call('turn/start', { threadId: id, input: 'B' })
  }
  await f.act(a, 'litch/acp/accounts/select')
  for (const id of threads) await f.call('turn/start', { threadId: id, input: 'A again' })
  assert.equal((await f.call('litch/acp/accounts/list')).current, a)
  for (const [i, observation] of f.observations.slice(6).entries()) {
    assert.equal(observation.credential, 'a:refreshed')
    assert.deepEqual(observation.history, [`A ${['conversation', 'manager', 'workline'][i]}`, 'B'])
  }
  await f.act(b, 'litch/acp/accounts/delete')
  assert.equal(new AgyCredentialVault(f.data).has(b), false)
})

const mac = { skip: process.platform !== 'darwin' }

test('macOS 升级：保留选中的账号和设备登录，原邮箱重登后不受设备续期影响', mac, async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  const b = await f.add('B')
  await f.login(a, 'a:old')
  await f.authorize(b, 'b:saved')
  const { thread } = await f.call('thread/start')
  const native = join(f.data, 'antigravity-oauth-token')
  const parked = join(f.data, 'litch-account-credentials', 'default', 'cache')
  mkdirSync(parked, { recursive: true })
  writeFileSync(join(parked, 'acp-auth-state.json'), 'legacy')
  f.removeActiveToken()
  writeFileSync(native, 'device:refreshed')
  await f.restart()
  const list = () => f.call('litch/acp/accounts/list')
  const select = (id: string) => f.act(id, 'litch/acp/accounts/select')
  assert.equal((await list()).current, a)
  assert.equal((await list()).accounts[1].state, 'unavailable')
  assert.deepEqual((await f.act(a, 'account/rateLimits/read')).rateLimitsByLimitId, {})
  assert.equal(f.quotaRequests.length, 0)
  await assert.rejects(f.call('turn/start', { threadId: thread.id, input: 'blocked' }), /原邮箱/)
  assert.equal(f.observations.length, 0)
  await assert.rejects(f.authorize(a, 'device'), /已在列表中/)
  assert.equal(f.readActiveToken(), null)
  await f.authorize(a, 'a:again')
  assert.equal(readFileSync(native, 'utf8'), 'device:refreshed')
  writeFileSync(native, 'device:next')
  await f.restart()
  await f.call('turn/start', { threadId: thread.id, input: 'again' })
  assert.equal(f.observations.at(-1)?.credential, 'a:again')
  await select(b)
  assert.equal(f.readActiveToken(), 'b:saved')
  await select('default')
  assert.equal(readFileSync(native, 'utf8'), 'device:next')
  assert.equal(readFileSync(join(parked, 'acp-auth-state.json'), 'utf8'), 'legacy')
  f.setNative('a')
  await f.restart()
  await assert.rejects(f.call('turn/start', { threadId: thread.id, input: 'wrong' }), /重复/)
  assert.equal((await list()).accounts[0].state, 'mismatch')
  await f.authorize('default', 'device')
  assert.equal((await list()).accounts[0].state, 'ready')
})

test('macOS 旧版当前行 mismatch：不把共享位置残留的保存账号认成默认身份', mac, async (t) => {
  const f = await fixture(t)
  const id = await f.add('A')
  await f.login(id, 'a:old')
  f.removeActiveToken()
  new AgyAccounts(f.state).change(id, 'mismatch')
  const native = join(f.data, 'antigravity-oauth-token')
  writeFileSync(native, 'a:old')
  f.setNative('a')
  await f.restart()
  await assert.rejects(f.act('default', 'litch/acp/accounts/select'), /重复/)
  assert.equal((await f.call('litch/acp/accounts/list')).current, id)
  await f.authorize(id, 'a:new')
  assert.equal(f.readActiveToken(), 'a:new')
  assert.equal(readFileSync(native, 'utf8'), 'a:old')
})

test('macOS 仅链接原库和会话目录，拒绝替换链接、独立 WAL 或重定向凭据目录', mac, async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  await f.login(a, 'a')
  const vault = new AgyCredentialVault(f.data)
  const brain = join(vault.active, 'brain')
  assert.equal(realpathSync(brain), realpathSync(join(f.data, 'brain')))
  const wal = join(vault.active, 'conversation_summaries.db-wal')
  writeFileSync(wal, 'unexpected')
  assert.throws(() => vault.prepareSession(), /重定向或不一致/)
  unlinkSync(wal)
  unlinkSync(brain)
  symlinkSync(f.home, brain)
  assert.throws(() => vault.prepareSession(), /重定向或不一致/)
  assert.equal(f.readActiveToken(), 'a')
  const cache = join(vault.active, 'cache')
  symlinkSync(f.home, cache)
  assert.throws(() => vault.activeFile(), /重定向或不一致/)
})

test('macOS 遇旧版中断的激活事务时闭锁，不回收设备原位文件', mac, async (t) => {
  const f = await fixture(t)
  const id = await f.add('A')
  await f.authorize(id, 'a')
  const path = join(f.data, 'litch-account-credentials', 'transition.json')
  const native = join(f.data, 'antigravity-oauth-token')
  writeFileSync(native, 'device')
  writeFileSync(
    path,
    JSON.stringify({
      id: 'f8ae4b5a-8dda-4f1d-a977-c1ee0da07872',
      from: 'default',
      to: id,
      owner: process.pid,
      temporary: false,
      phase: 'activating',
    }),
  )
  await f.restart()
  await assert.rejects(f.act(id, 'litch/acp/accounts/select'), /账号状态未能恢复/)
  assert.equal(readFileSync(native, 'utf8'), 'device')
  assert.ok(existsSync(path))
})

test('升级后若 agy 忽略文件模式，拒绝切换、回滚且不让新回合使用默认登录', async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  const b = await f.add('B')
  await f.login(a, 'a')
  await f.login(b, 'b')
  await f.act('default', 'litch/acp/accounts/select')
  f.ignoreFlag()
  await assert.rejects(f.act(a, 'litch/acp/accounts/select'), /无法确认文件凭据模式/)
  const roster = await f.call('litch/acp/accounts/list')
  assert.equal(roster.current, 'default')
  assert.equal(roster.accounts.find((row: { id: string }) => row.id === a).state, 'unavailable')
  const vault = new AgyCredentialVault(f.data)
  assert.equal(vault.has(a), true)
  assert.equal(vault.has(b), true)
  assert.equal(vault.activeFile(), false)
})

test('选中已有邮箱时授权给另一账号，退回原凭据；重启时仍能接续默认共享目录', async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  const b = await f.add('B')
  await f.login(a, 'a')
  await f.login(b, 'b')
  await assert.rejects(f.login(a, 'wrong'), /Google 账号与所选账号不符/)
  await f.restart()
  assert.equal((await f.call('litch/acp/accounts/list')).current, b)
  const { thread } = await f.call('thread/start')
  await f.call('turn/start', { threadId: thread.id, input: 'after rollback' })
  assert.equal(f.observations.at(-1)?.credential, 'b')
})

test('迁移独立槽先备份历史、排除凭据、保留原文件，重开不覆盖备份', async (t) => {
  const f = await fixture(t)
  await f.act('default', 'litch/acp/auth/read')
  const id = 'da2deb30-005c-4e97-aaf3-22bf9fa0d177'
  const slot = join(f.state, 'accounts', id)
  const native = join(slot, 'home', '.gemini', 'antigravity-cli')
  mkdirSync(join(native, 'conversations'), { recursive: true })
  const original = join(native, 'conversations', 'legacy.db')
  writeFileSync(original, 'pretend native history')
  writeFileSync(join(native, 'antigravity-oauth-token'), 'synthetic old token')
  writeFileSync(
    join(f.state, 'accounts.json'),
    JSON.stringify([
      { id: 'default', label: null, state: 'ready' },
      { id, label: 'Old', state: 'ready', current: true },
    ]),
  )
  const migrated = new AgyAccounts(f.state)
  assert.equal(migrated.current(), 'default')
  assert.equal(migrated.find(id).state, 'signedOut')
  assert.equal(migrated.archive(id)?.sessions, 1)
  const backup = join(slot, 'history-backup', 'agy')
  assert.equal(existsSync(join(backup, 'antigravity-oauth-token')), false)
  assert.equal(readFileSync(join(native, 'antigravity-oauth-token'), 'utf8'), 'synthetic old token')
  writeFileSync(original, 'changed original')
  assert.equal(new AgyAccounts(f.state).archive(id)?.sessions, 1)
  assert.equal(
    readFileSync(join(backup, 'conversations', 'legacy.db'), 'utf8'),
    'pretend native history',
  )
})

test('默认钥匙串由 agy 自己选择；切回若身份变了则仍保留原生效的文件账号', async (t) => {
  const f = await fixture(t)
  const name = await f.add('Saved')
  await f.login(name, 'saved')
  f.setNative('other-system-identity')
  await assert.rejects(f.act('default', 'litch/acp/accounts/select'), /Google 账号与所选账号不符/)
  const roster = await f.call('litch/acp/accounts/list')
  assert.equal(roster.current, name)
  f.setNative('device')
  new AgyAccounts(f.state).change('default', 'signedOut')
  await f.restart()
  await f.act('default', 'litch/acp/accounts/select')
  assert.equal((await f.call('litch/acp/accounts/list')).current, 'default')
})

test('原生登录与已保存账号重复：保留原邮箱和续期凭据，重登原邮箱后反复切换', async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  await f.login(a, 'a:v1')
  await f.authorize(a, 'a:v2')
  f.setNative('a')
  const select = (id: string) => f.act(id, 'litch/acp/accounts/select')
  const list = () => f.call('litch/acp/accounts/list')
  await assert.rejects(select('default'), /设备.*已保存账号.*默认账号.*原邮箱/)
  const failed = await list()
  assert.equal(failed.current, a)
  assert.equal(failed.accounts[0].state, 'mismatch')
  assert.equal(failed.accounts[0].email, 'device@example.invalid')
  assert.equal(f.readActiveToken(), 'a:v2')
  await f.restart()
  await assert.rejects(f.authorize('default', 'a'), /已保存账号/)
  assert.equal((await list()).current, a)
  assert.equal(f.readActiveToken(), 'a:v2')
  await f.authorize('default', 'device')
  for (let i = 0; i < 2; i++) {
    assert.equal((await list()).current, 'default')
    assert.equal(f.readActiveToken(), null)
    await select(a)
    assert.equal(f.readActiveToken(), 'a:v2')
    await select('default')
  }
})

test('默认登录回填成功但新 ACP 没有身份，不能凭登录日志切换或误记为已退出', async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  await f.login(a, 'a')
  f.hideNativeIdentity(true)
  await assert.rejects(f.authorize('default', 'device'), /无法核对/)
  await assert.rejects(f.act('default', 'litch/acp/accounts/select'), /无法核对/)
  const roster = await f.call('litch/acp/accounts/list')
  assert.equal(roster.current, a)
  assert.equal(roster.accounts[0].state, 'ready')
  assert.equal(f.readActiveToken(), 'a')
})

test('当前默认登录有冲突时保留登录入口，不能发回合或用旧身份解除冲突', async (t) => {
  const f = await fixture(t)
  await f.act('default', 'litch/acp/auth/read')
  f.setNative('another')
  const view = await f.act('default', 'litch/acp/auth/read')
  assert.equal(view.status, 'signedOut')
  assert.equal(view.methods[0].id, 'oauth-personal')
  await assert.rejects(f.call('thread/start'), /不可用/)
  await f.authorize('default', 'device')
  assert.equal((await f.call('litch/acp/accounts/list')).accounts[0].state, 'ready')
})

test('迁移旧 ID 可读取 ACP 历史，发回合时拒绝且不启动旧 agy', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'litch-agy-legacy-test-'))
  const state = join(home, 'adapter')
  const account = '58c1617f-ff58-4896-ac8a-d9331aaa2145'
  const old = join(state, 'accounts', account, 'state')
  const oldToken = join(
    state,
    'accounts',
    account,
    'home',
    '.gemini',
    'antigravity-cli',
    'antigravity-oauth-token',
  )
  mkdirSync(dirname(oldToken), { recursive: true })
  writeFileSync(oldToken, 'fixture-legacy-login')
  const marker = join(home, 'process-was-started')
  const cli = join(home, 'agy.mjs')
  const env = { HOME: home, USERPROFILE: home, CHA_AGY_CLI: cli }
  writeFileSync(
    cli,
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, '')`,
  )
  await (await loadAcp(old, env)).close()
  const db = new DatabaseSync(join(old, 'acp', 'adapter.sqlite'))
  const record = {
    id: 'before-upgrade',
    cwd: home,
    name: 'legacy transcript',
    preview: 'legacy transcript',
    createdAt: 1,
    updatedAt: 2,
    forkedFromId: null,
    spoken: true,
    userNamed: true,
  }
  db.prepare('INSERT INTO metadata VALUES(?, ?, ?)').run(
    'session',
    record.id,
    JSON.stringify(record),
  )
  db.close()
  writeFileSync(
    join(state, 'accounts.json'),
    JSON.stringify([
      { id: 'default', state: 'ready', label: null },
      { id: account, state: 'ready', label: 'Legacy', current: true },
    ]),
  )
  const router = new AntigravityRouter(state, { env })
  t.after(async () => {
    await router.close()
    await rm(home, { recursive: true, force: true })
  })
  const channel = client(router, 'reader')
  await channel.init()
  const threadId = `agy:acp:@${account}:${record.id}`
  const view = await channel.call('thread/resume', { threadId })
  assert.equal(view.thread.id, threadId)
  assert.equal(view.thread.name, record.name)
  await assert.rejects(
    channel.call('turn/start', { threadId, input: 'must not execute' }),
    /只读历史/,
  )
  await channel.call('litch/acp/accounts/delete', { litchAgyAccountId: account })
  assert.equal(existsSync(oldToken), false)
  assert.equal((await channel.call('thread/read', { threadId })).thread.name, record.name)
  assert.equal(existsSync(marker), false)
})

test('提交前重启回收在共享目录的候选文件，提交后重启保留选中的文件', async (t) => {
  const { home, data, writeToken } = await fixture(t)
  const vault = new AgyCredentialVault(data)
  const a = 'f8ae4b5a-8dda-4f1d-a977-c1ee0da07872'
  const b = '36540bd5-bd59-4089-9207-a0f2709b2532'
  const token = join(vault.active, 'antigravity-oauth-token')
  const protectedToken = join(
    home,
    '.gemini',
    'antigravity-cli',
    'litch-account-credentials',
    b,
    'antigravity-oauth-token',
  )
  mkdirSync(dirname(protectedToken), { recursive: true })
  writeFileSync(protectedToken, 'fixture-B')
  writeToken('fixture-A')
  vault.begin(a, b)
  new AgyCredentialVault(data).recover(undefined)
  assert.equal(readFileSync(token, 'utf8'), 'fixture-A')
  assert.equal(vault.has(b), true)
  const commit = vault.begin(a, b)
  new AgyCredentialVault(data).recover(commit)
  assert.equal(readFileSync(token, 'utf8'), 'fixture-B')
  assert.equal(vault.has(a), true)
})

test('添加账号保存完整登录后继续用原账号；取消、重复授权都恢复原账号', async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  const b = await f.add('B')
  await f.login(a, 'a')
  const { login } = await f.act(b, 'litch/acp/auth/authenticate', { methodId: 'oauth-personal' })
  await f.act(b, 'litch/acp/auth/cancel', { attemptId: login.attemptId })
  assert.equal((await f.call('litch/acp/accounts/list')).current, a)
  await assert.rejects(f.authorize(b, 'a'), /已在列表中/)
  assert.equal((await f.call('litch/acp/accounts/list')).current, a)
  await f.authorize(b, 'b')
  assert.equal((await f.call('litch/acp/accounts/list')).current, a)
  const vault = new AgyCredentialVault(f.data)
  assert.equal(vault.has(b), true)
  const { thread } = await f.call('thread/start')
  await f.call('turn/start', { threadId: thread.id, input: 'still under A' })
  assert.equal(f.observations.at(-1)?.credential, 'a')
  await f.act(b, 'litch/acp/accounts/select')
  await f.call('turn/start', { threadId: thread.id, input: 'now B' })
  assert.equal(f.observations.at(-1)?.credential, 'b')
})

test('非当前账号清单落盘失败时，原凭据和登录方式缓存一起回滚', async (t) => {
  const f = await fixture(t)
  const id = await f.add('A')
  const vault = new AgyCredentialVault(f.data)
  const slot = join(f.data, 'litch-account-credentials', id)
  const install = (value: string, remember: () => void) => {
    const login = vault.createLogin()
    try {
      mkdirSync(join(login.data, 'cache'), { recursive: true })
      writeFileSync(join(login.data, 'antigravity-oauth-token'), value)
      writeFileSync(join(login.data, 'cache', 'acp-auth-state.json'), value)
      login.stage()
      vault.save(login.scratch, id, remember)
    } finally {
      login.remove()
    }
  }
  install('old', () => {})
  assert.throws(
    () =>
      install('new', () => {
        throw new Error('write failed')
      }),
    /write failed/,
  )
  assert.equal(readFileSync(join(slot, 'antigravity-oauth-token'), 'utf8'), 'old')
  assert.equal(readFileSync(join(slot, 'cache', 'acp-auth-state.json'), 'utf8'), 'old')
  assert.deepEqual(f.pending(), [])
})

test('忙时独立登录、重登、失败和删除均不换活跃进程；回填期间原账号仍可发消息', async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  const b = await f.add('B')
  await f.login(a, 'a:one')
  const generation = f.generation()
  f.setBusy(true)
  const begin = () => f.act(b, 'litch/acp/auth/authenticate', { methodId: 'oauth-personal' })
  const { login } = await begin()
  assert.equal(f.pending().length, 1)
  await assert.rejects(f.act(b, 'litch/acp/accounts/delete'), { code: -32004 })
  const { thread } = await f.call('thread/start')
  await f.call('turn/start', { threadId: thread.id, input: 'during' })
  assert.equal((await f.act(a, 'litch/acp/auth/read')).status, 'signedIn')
  await f.act(b, 'litch/acp/auth/cancel', { attemptId: login.attemptId })
  assert.deepEqual(f.pending(), [])
  await f.authorize(b, 'b:v1')
  await f.authorize(b, 'b:v2')
  await assert.rejects(f.authorize(b, 'other'), /与所选账号不符/)
  await assert.rejects(f.authorize(b, 'a'), /已在列表中/)
  f.ignoreFlag()
  await assert.rejects(begin(), /不支持文件凭据模式/)
  f.ignoreFlag(false)
  const token = join(f.data, 'litch-account-credentials', b, 'antigravity-oauth-token')
  assert.equal(readFileSync(token, 'utf8'), 'b:v2')
  assert.equal((await f.act(b, 'litch/acp/auth/read')).status, 'signedIn')
  await f.act(b, 'litch/acp/accounts/delete')
  assert.equal(existsSync(token), false)
  assert.equal(f.generation(), generation)
  assert.equal(f.readActiveToken(), 'a:one')
  await f.call('turn/start', { threadId: thread.id, input: 'after' })
  assert.deepEqual(f.observations.at(-1), {
    input: 'after',
    credential: 'a:one',
    history: ['during'],
  })
  assert.deepEqual(f.pending(), [])
})

test('忙时不消费当前账号授权码；仅重试才应用，过时的选择及原生登录不能反向覆盖', async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  const b = await f.add('B')
  await f.login(a, 'a:old')
  await f.authorize(b, 'b')
  const select = () => f.act(b, 'litch/acp/accounts/select', { expectedCurrent: a })
  const native = () =>
    f.act('default', 'litch/acp/auth/authenticate', {
      methodId: 'oauth-personal',
      expectedCurrent: a,
    })
  f.setBusy(true)
  await assert.rejects(select(), { code: -32071 })
  await assert.rejects(native(), { code: -32071 })
  const { login } = await f.act(a, 'litch/acp/auth/authenticate', { methodId: 'oauth-personal' })
  const submit = () =>
    f.act(a, 'litch/acp/auth/continue', { attemptId: login.attemptId, authorizationCode: 'a:new' })
  await assert.rejects(submit(), { code: -32071 })
  assert.equal(f.readActiveToken(), 'a:old')
  f.setBusy(false)
  assert.equal(f.readActiveToken(), 'a:old')
  await submit()
  assert.equal(f.readActiveToken(), 'a:new')
  await assert.rejects(f.authorize(a, 'other'), /与所选账号不符/)
  assert.equal(f.readActiveToken(), 'a:new')
  await select()
  await assert.rejects(native(), /当前账号已变化/)
  await assert.rejects(
    f.act(a, 'litch/acp/accounts/select', { expectedCurrent: a }),
    /当前账号已变化/,
  )
  assert.equal(f.readActiveToken(), 'b')
})

test('隔离授权断连或超时会回收临时 HOME，不打断当前账号', async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  const b = await f.add('B')
  await f.login(a, 'a')
  f.setBusy(true)
  const begin = () => f.act(b, 'litch/acp/auth/authenticate', { methodId: 'oauth-personal' })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await begin()
  t.mock.timers.tick(600_001)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(f.pending(), [])
  await begin()
  f.disconnect()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(f.pending(), [])
  assert.equal(f.readActiveToken(), 'a')
})

test('当前账号在共享目录复验失败时回滚，已到达的回合只使用原凭据', async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  const b = await f.add('B')
  await f.login(a, 'a:old')
  await f.authorize(b, 'b')
  const { thread } = await f.call('thread/start')
  const hold = f.holdProbe()
  const refreshing = f.authorize(a, 'a:new')
  await hold.started
  assert.equal(f.readActiveToken(), 'a:new')
  const turn = f.call('turn/start', { threadId: thread.id, input: 'queued' })
  await assert.rejects(f.act(b, 'litch/acp/accounts/delete'), { code: -32004 })
  assert.equal(f.observations.length, 0)
  f.writeToken('other')
  hold.release()
  await assert.rejects(refreshing, /与所选账号不符/)
  await turn
  assert.equal(f.observations.at(-1)?.credential, 'a:old')
  assert.equal(f.readActiveToken(), 'a:old')
  assert.deepEqual(f.pending(), [])
})

test('授权码已经提交后取消：晚到的核验结果不能激活，原凭据和清单不变', async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  await f.login(a, 'a:old')
  const { login } = await f.act(a, 'litch/acp/auth/authenticate', { methodId: 'oauth-personal' })
  const hold = f.holdProbe()
  const refreshing = f.act(a, 'litch/acp/auth/continue', {
    attemptId: login.attemptId,
    authorizationCode: 'a:new',
  })
  await hold.started
  const cancel = f.act(a, 'litch/acp/auth/cancel', { attemptId: login.attemptId })
  hold.release()
  await assert.rejects(refreshing, /登录已取消/)
  await cancel
  assert.equal(f.readActiveToken(), 'a:old')
  assert.deepEqual(f.pending(), [])
})

test('agy CLI 自动更新替换二进制后，非默认账号保持 ready、不中断对话、不动凭据，重启后仍正常', async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  await f.login(a, 'a:v1')
  const { thread } = await f.call('thread/start')
  await f.call('turn/start', { threadId: thread.id, input: 'before update' })
  assert.equal(f.readActiveToken(), 'a:v1')

  // 模拟 agy CLI 原地替换（mtime、size 与 inode 均改变），且会话正在运行中
  f.setBusy(true)
  f.updateCli('1.5.30')
  await f.call('turn/start', { threadId: thread.id, input: 'during busy update' })
  f.setBusy(false)
  await f.call('turn/start', { threadId: thread.id, input: 'after idle update' })

  const roster = await f.call('litch/acp/accounts/list')
  assert.equal(roster.current, a)
  assert.equal(roster.accounts.find((row: { id: string }) => row.id === a).state, 'ready')
  const persisted = JSON.parse(readFileSync(join(f.state, 'accounts.json'), 'utf8'))
  assert.equal(persisted.accounts.find((row: { id: string }) => row.id === a).state, 'ready')
  assert.equal(f.readActiveToken(), 'a:v1')
  assert.deepEqual(
    f.observations.map((entry) => entry.credential),
    ['a:v1', 'a:v1', 'a:v1'],
  )

  // 重启路由后，新 ACP 进程首次启动仍正常核验并继续工作
  await f.restart()
  await f.call('turn/start', { threadId: thread.id, input: 'after restart' })
  assert.equal(f.observations.at(-1)?.credential, 'a:v1')
  assert.equal(
    (await f.call('litch/acp/accounts/list')).accounts.find((row: { id: string }) => row.id === a)
      .state,
    'ready',
  )
})

// 每个子进程只在启动时留下自己的文件模式和身份，session/list 不重复写入日志。
const rotatingCli = `import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
const home = process.env.HOME
const data = join(home, '.gemini', 'antigravity-cli')
const mode = process.env.LITCH_AGY_ACP_SHELL
const app = process.argv.find(arg => arg.startsWith('--app-data-dir='))?.split('=')[1] ?? 'antigravity-cli'
const token = readFileSync(join(home, '.gemini', app, 'antigravity-oauth-token'), 'utf8')
const identity = token.split(':')[0]
const log = join(data, 'log', 'acp-server-' + process.pid + '.log')
mkdirSync(join(data, 'log'), { recursive: true })
if (process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === 'true' && !token.includes('unsupported'))
  appendFileSync(log, 'Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set\\n')
const email = (mode === '1' && token.includes('bad-managed') ? 'wrong' : identity) + '@example.invalid'
appendFileSync(log, 'applyAuthResult: email=' + email + ', authMethod=consumer\\n')
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line)
  if (id === undefined) continue
  appendFileSync(join(home, 'events'), [mode, process.pid, method].join(' ') + '\\n')
  let result = {}
  if (method === 'initialize') result = {
    protocolVersion: 1, agentCapabilities: { sessionCapabilities: { list: {}, resume: {} } }
  }
  if (method === 'session/list') result = { sessions: [] }
  if (method === 'session/new') result = {
    sessionId: 'session-' + process.pid,
    models: { currentModelId: 'fake', availableModels: [{ modelId: 'fake', name: 'Fake' }] },
  }
  if (method === 'session/prompt') result = { stopReason: 'end_turn' }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
}
`

test('保存账号续期后列表触发换代，有后台命令也可并发握手和恢复，不重建后端', async (t) => {
  const f = await fixture(t)
  await f.login(await f.add('A'), 'a:original')
  const server = await f.useCli(rotatingCli)
  const { thread } = await f.call('thread/start', { cwd: f.home })
  const params = { threadId: thread.id }
  const shell = server.shells.start(
    thread.id.slice('agy:acp:'.length),
    { command: 'node -e "setTimeout(() => {}, 30000)"', wakeOnExit: false },
    f.home,
  )
  const launches = () =>
    readFileSync(join(f.home, 'events'), 'utf8').match(/^host .* initialize$/gm) ?? []
  assert.equal(launches().length, 1)
  f.writeToken('a:refreshed')
  await f.call('thread/list', { limit: 10 })
  assert.equal(launches().length, 2)
  assert.equal(server.accountBusy?.(), true)
  await Promise.all([f.call(RESUME_TOOLS_READ, params), f.call('runtime/info')])
  assert.equal((await f.call('thread/resume', params)).thread.id, thread.id)
  await f.call(RESUME_TOOLS_READ, params)
  assert.equal(shell.status, 'running')
  assert.equal(launches().length, 2)

  // 缺少新进程自己的文件模式证据时，不能沿用前一代的成功记录。
  f.writeToken('a:unsupported')
  await assert.rejects(
    f.call('turn/start', { ...params, input: [{ type: 'text', text: 'blocked' }] }),
    /无法确认文件凭据模式/,
  )
  assert.doesNotMatch(readFileSync(join(f.home, 'events'), 'utf8'), /session\/prompt/)
  f.writeToken('a:restored')
  await Promise.all([
    f.call(RESUME_TOOLS_READ, params),
    f.call('runtime/info'),
    f.call('thread/resume', params),
  ])
  assert.equal(shell.status, 'running')
  assert.equal(launches().length, 4)
})

test('保存账号后台命令自行唤醒：新进程先核验再恢复会话，后续订阅复用同一进程', async (t) => {
  const f = await fixture(t)
  await f.login(await f.add('A'), 'a:original')
  const server = await f.useCli(rotatingCli)
  const { thread } = await f.call('thread/start', { cwd: f.home })
  f.writeToken('a:renewed')
  server.shells.start(
    thread.id.slice('agy:acp:'.length),
    { command: 'echo done', wakeOnExit: true },
    f.home,
  )
  const turn = await f.completed()
  assert.equal(turn.status, 'completed', JSON.stringify(turn.error))
  await f.call(RESUME_TOOLS_READ, { threadId: thread.id })
  const events = readFileSync(join(f.home, 'events'), 'utf8').trim().split('\n')
  const launches = events.filter((e) => e.endsWith(' initialize'))
  assert.equal(launches.length, 2, events.join('\n'))
  const pid = launches[1]?.split(' ')[1]
  const methods = events.filter((e) => e.split(' ')[1] === pid).map((e) => e.split(' ')[2])
  assert.deepEqual(methods.slice(0, 2), ['initialize', 'session/list'])
  assert.ok(methods.includes('session/resume'))
  assert.equal(methods.filter((method) => method === 'session/prompt').length, 1)
})

test('受管进程也要独立核验，身份冲突时不能拿到 session/new', async (t) => {
  const f = await fixture(t)
  await f.login(await f.add('A'), 'a:original')
  await f.useCli(rotatingCli)
  const start = () => f.call('thread/start', { cwd: f.home, litchAgyManagedShell: true })
  await start()
  f.writeToken('a:bad-managed')
  await assert.rejects(start(), /账号与所选账号不符/)
  const events = readFileSync(join(f.home, 'events'), 'utf8')
  assert.equal(events.match(/^1 .* initialize$/gm)?.length, 2)
  assert.equal(events.match(/session\/new/g)?.length, 1)
})

test('新进程忽略文件模式时拒绝操作并防串号，不破坏凭据；恢复支持后无需重登可继续', async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  await f.login(a, 'a:token')
  const { thread } = await f.call('thread/start')

  // 模拟旧 ACP 进程退出后，新启动的进程不再支持文件模式
  f.dropGeneration()
  f.ignoreFlag(true)
  await assert.rejects(
    f.call('turn/start', { threadId: thread.id, input: 'must reject' }),
    /无法确认文件凭据模式/,
  )
  assert.equal(f.observations.length, 0)
  assert.equal(f.readActiveToken(), 'a:token')
  assert.equal(
    (await f.call('litch/acp/accounts/list')).accounts.find((row: { id: string }) => row.id === a)
      .state,
    'ready',
  )

  // 升回支持文件模式的版本后，无需重登即可直接恢复工作
  f.ignoreFlag(false)
  await f.call('turn/start', { threadId: thread.id, input: 'recovered' })
  assert.equal(f.observations.at(-1)?.credential, 'a:token')
})

test('旧版遗留 unavailable 但凭据仍在时重启自动恢复 ready；真实凭据缺失与身份冲突仍拦截', async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  await f.login(a, 'a:saved')

  // 模拟 accounts.json 中历史被误落盘为 unavailable，但活跃凭据文件完好
  const file = join(f.state, 'accounts.json')
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  raw.accounts = raw.accounts.map((row: { id: string; state: string }) =>
    row.id === a ? { ...row, state: 'unavailable' } : row,
  )
  writeFileSync(file, JSON.stringify(raw))
  await f.restart()

  const recovered = await f.call('litch/acp/accounts/list')
  assert.equal(recovered.current, a)
  assert.equal(recovered.accounts.find((row: { id: string }) => row.id === a).state, 'ready')
  const { thread } = await f.call('thread/start')
  await f.call('turn/start', { threadId: thread.id, input: 'auto recovered' })
  assert.equal(f.observations.at(-1)?.credential, 'a:saved')

  // 暂时性探测失败不把账号持久化写成 unavailable
  f.dropGeneration()
  f.setProbeError(new Error('temporary probe timeout'))
  await assert.rejects(
    f.call('turn/start', { threadId: thread.id, input: 'transient error' }),
    /temporary probe timeout/,
  )
  assert.equal(
    JSON.parse(readFileSync(file, 'utf8')).accounts.find((row: { id: string }) => row.id === a)
      .state,
    'ready',
  )
  f.setProbeError(null)
  await f.call('turn/start', { threadId: thread.id, input: 'after transient error' })
  assert.equal(f.observations.at(-1)?.credential, 'a:saved')

  // 真实凭据冲突时拦截并标记 mismatch
  f.dropGeneration()
  f.writeToken('other:wrong')
  await assert.rejects(
    f.call('turn/start', { threadId: thread.id, input: 'wrong identity' }),
    /Google 账号与所选账号不符/,
  )
  assert.equal(
    (await f.call('litch/acp/accounts/list')).accounts.find((row: { id: string }) => row.id === a)
      .state,
    'mismatch',
  )

  // 恢复原凭据并模拟活跃凭据文件真正缺失时拦截并标记 unavailable
  const reset = JSON.parse(readFileSync(file, 'utf8'))
  reset.accounts = reset.accounts.map((row: { id: string; state: string }) =>
    row.id === a ? { ...row, state: 'ready' } : row,
  )
  writeFileSync(file, JSON.stringify(reset))
  f.writeToken('a:saved')
  await f.restart()
  f.removeActiveToken()
  await assert.rejects(
    f.call('turn/start', { threadId: thread.id, input: 'missing token' }),
    /凭据已缺失/,
  )
  assert.equal(
    (await f.call('litch/acp/accounts/list')).accounts.find((row: { id: string }) => row.id === a)
      .state,
    'unavailable',
  )
})

test('非当前账号曾因 ignoreFlag 标为 unavailable 但私库凭据仍在，恢复支持后可重新切换并变回 ready', async (t) => {
  const f = await fixture(t)
  const a = await f.add('A')
  await f.login(a, 'a:vault')
  await f.act('default', 'litch/acp/accounts/select')
  f.ignoreFlag(true)
  await assert.rejects(f.act(a, 'litch/acp/accounts/select'), /无法确认文件凭据模式/)
  assert.equal(
    (await f.call('litch/acp/accounts/list')).accounts.find((row: { id: string }) => row.id === a)
      .state,
    'unavailable',
  )

  f.ignoreFlag(false)
  await f.act(a, 'litch/acp/accounts/select')
  const roster = await f.call('litch/acp/accounts/list')
  assert.equal(roster.current, a)
  assert.equal(roster.accounts.find((row: { id: string }) => row.id === a).state, 'ready')
})
