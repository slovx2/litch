import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { AGY_ACCOUNTS } from '../../protocol/src/agy-accounts.mjs'
import type { RpcPeer, WireMessage } from '../../shared/src/types.mjs'
import { AgyAccounts } from '../src/accounts.mjs'
import { type Backend, loadAcp } from '../src/backend-loader.mjs'
import { AgyCredentialVault, FORCE_FILE_TOKEN } from '../src/credential-vault.mjs'
import { AntigravityRouter } from '../src/router.mjs'

const digest = (email: string) => createHash('sha256').update(`agy:email:${email}`).digest('hex')

function client(router: AntigravityRouter, id: string) {
  const messages: any[] = []
  const peer: RpcPeer = { id, close() {}, send: (message) => messages.push(message) }
  let seq = 0
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const request = ++seq
    await router.handle(peer, { id: request, method, params })
    const response = messages.find((message) => message.id === request)
    if (!response || response.error) throw new Error(response?.error?.message ?? 'missing reply')
    return response.result
  }
  return {
    call,
    init: () =>
      call('initialize', { capabilities: { litchExtensions: ['acpControls', AGY_ACCOUNTS] } }),
  }
}

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const home = await mkdtemp(join(tmpdir(), 'litch-agy-shared-test-'))
  const data = join(home, '.gemini', 'antigravity-cli')
  const state = join(home, 'adapter')
  const token = join(data, 'antigravity-oauth-token')
  const threads = new Map<string, string[]>()
  const observations: Array<{ input: string; credential: string; history: string[] }> = []
  let generation = 0
  let running = false
  let ignoreFlag = false
  let native = 'device'
  const writeToken = (value: string) => {
    mkdirSync(data, { recursive: true })
    writeFileSync(token, value, { mode: 0o600 })
  }
  const active = (force: boolean) =>
    force && !ignoreFlag ? (existsSync(token) ? readFileSync(token, 'utf8') : '') : native
  const factory = () =>
    new AntigravityRouter(state, {
      env: { HOME: home, USERPROFILE: home },
      acp: async (id, env): Promise<Backend> => {
        assert.equal(env[FORCE_FILE_TOKEN], id === 'default' ? undefined : 'true')
        const forced = env[FORCE_FILE_TOKEN] === 'true'
        const log = join(data, 'log', `acp-server-${++generation}.log`)
        const probeAccount = async () => {
          const identity = active(forced).split(':')[0]
          const email = `${identity}@example.invalid`
          mkdirSync(dirname(log), { recursive: true })
          if (forced && !ignoreFlag)
            appendFileSync(
              log,
              `Using file-based token storage because ${FORCE_FILE_TOKEN} is set\n`,
            )
          if (identity)
            appendFileSync(log, `applyAuthResult: email=${email}, authMethod=consumer\n`)
          return {
            identity: identity ? { email: digest(email) } : null,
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
          accountBusy: () => running,
          closePeer() {},
          async close() {
            assert.equal(running, false, '忙碌进程不能被停止')
          },
          handle(peer: RpcPeer, message: WireMessage) {
            if (!('method' in message && 'id' in message)) return
            const params: any = message.params ?? {}
            let result: unknown = {}
            if (message.method === 'litch/acp/auth/authenticate')
              result = { login: { attemptId: 'fixture' } }
            if (message.method === 'litch/acp/auth/continue') writeToken(params.authorizationCode)
            if (message.method === 'runtime/info')
              result = { engine: 'agy', extensions: ['acpControls'] }
            if (message.method === 'thread/start' || message.method === 'thread/resume') {
              const id = params.threadId ?? `session-${threads.size}`
              if (!threads.has(id)) threads.set(id, [])
              result = { thread: { id, cwd: '/fixture', createdAt: 1, updatedAt: 1, turns: [] } }
            }
            if (message.method === 'turn/start') {
              const history = threads.get(params.threadId)!
              observations.push({
                input: params.input,
                credential: active(forced),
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
    observations,
    setBusy(value: boolean) {
      running = value
    },
    setNative(value: string) {
      native = value
    },
    ignoreFlag() {
      ignoreFlag = true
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
  await assert.rejects(f.login(b, 'b'), /运行中的回合/)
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
  await f.act('default', 'litch/acp/accounts/select')
  assert.equal((await f.call('litch/acp/accounts/list')).current, 'default')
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
  const token = join(data, 'antigravity-oauth-token')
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
