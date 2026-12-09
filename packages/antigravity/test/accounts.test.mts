import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { AcpAuthView } from '../../protocol/src/acp-controls.mjs'
import { AGY_ACCOUNTS } from '../../protocol/src/agy-accounts.mjs'
import type { RpcPeer, WireMessage } from '../../shared/src/types.mjs'
import { AgyAccounts } from '../src/accounts.mjs'
import type { Backend } from '../src/backend-loader.mjs'
import { AntigravityRouter } from '../src/router.mjs'

const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const info = { engine: 'agy', extensions: ['acpControls'] }
class AccountEngine implements Backend {
  peer: RpcPeer | undefined
  identity = 'default'
  active = false
  signedIn = true
  calls: string[] = []
  issue?: AcpAuthView['issue']
  approvals: unknown[] = []
  delivered: unknown[] = []

  constructor(identity: string) {
    this.identity = identity
  }
  accountBusy() {
    return this.active
  }
  async probeAccount() {
    return {
      identity: { subject: hash(this.identity), email: hash(`${this.identity}@example.invalid`) },
      view: {
        methods: [],
        logout: true,
        instruction: null,
        status: this.signedIn ? ('signedIn' as const) : ('signedOut' as const),
        ...(this.issue ? { issue: this.issue } : {}),
      },
    }
  }
  handle(peer: RpcPeer, message: WireMessage) {
    this.peer = peer
    if (!('method' in message)) {
      this.approvals.push(message)
      return
    }
    if (!('id' in message)) return
    this.calls.push(message.method)
    const thread = {
      id: 'same-native-id',
      cwd: '/workspace',
      createdAt: 1,
      updatedAt: 2,
      turns: [],
    }
    let result: unknown = {}
    switch (message.method) {
      case 'runtime/info':
        result = info
        break
      case 'thread/list':
        result = { data: [thread], nextCursor: null }
        break
      case 'model/list':
        result = { data: [{ id: this.identity }] }
        break
      case 'thread/start':
      case 'thread/read':
      case 'thread/resume':
        result = { thread }
        break
      case 'turn/start':
        this.delivered.push(message.params)
        break
      case 'litch/acp/auth/authenticate':
        result = { login: { attemptId: 'same-attempt' } }
        break
      case 'litch/acp/auth/logout':
        this.signedIn = false
        break
    }
    peer.send({ jsonrpc: '2.0', id: message.id, result })
  }
  closePeer() {}
  async close() {}
}

function client(router: AntigravityRouter, id: string, declared = true) {
  const messages: any[] = []
  const peer: RpcPeer = {
    id,
    close() {},
    send(message) {
      messages.push(message)
    },
  }
  let seq = 0
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const request = ++seq
    await router.handle(peer, { id: request, method, params })
    const response = messages.find((message) => message.id === request)
    if (!response || response.error) throw new Error(response?.error?.message ?? 'missing reply')
    return response.result
  }
  const init = () =>
    call('initialize', {
      capabilities: { litchExtensions: declared ? ['acpControls', AGY_ACCOUNTS] : ['acpControls'] },
    })
  return { messages, peer, init, call }
}

test('槽 ID 区分同名线程、审批、模型和额度；登录请求不可跨连接、删除后只读且重启不换槽', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agy-accounts-'))
  const original = new AccountEngine('existing')
  const entries = new Map([['default', original]])
  const sdk = new AccountEngine('sdk')
  const options = {
    sdk,
    acp: async (id: string) => {
      const entry = entries.get(id) ?? new AccountEngine(id)
      entries.set(id, entry)
      return entry
    },
    quota: async (id: string) => ({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: id,
              buckets: [
                { id: 'q', window: '5h', remaining_fraction: id === 'default' ? 0.8 : 0.3 },
              ],
            },
          ],
        },
      },
    }),
  }
  let router = new AntigravityRouter(dir, options)
  try {
    const main = client(router, 'main')
    const other = client(router, 'other')
    const legacy = client(router, 'legacy', false)
    await Promise.all([main.init(), other.init(), legacy.init()])
    const { accounts } = await main.call('litch/acp/accounts/list')
    assert.deepEqual(accounts, [
      { id: 'default', label: null, state: 'ready', identityVerified: false },
    ])
    await assert.rejects(legacy.call('litch/acp/accounts/list'), /扩展未声明/)
    const d = (await main.call('thread/start')).thread.id
    assert.equal(d, 'agy:acp:same-native-id')
    const { account } = await main.call('litch/acp/accounts/add', { label: '第二份' })
    const scope = { litchAgyAccountId: account.id }
    await assert.rejects(main.call('thread/start', scope), /未登录/)
    await main.call('litch/acp/auth/authenticate', { ...scope, methodId: 'oauth-personal' })
    const finish = { ...scope, attemptId: 'same-attempt', authorizationCode: 'fixture' }
    await assert.rejects(other.call('litch/acp/auth/continue', finish), /不属于此连接/)
    await assert.rejects(
      main.call('litch/acp/auth/continue', { ...finish, litchAgyAccountId: 'default' }),
      /不属于此连接/,
    )
    await main.call('litch/acp/auth/continue', finish)
    const e = (await main.call('thread/start', scope)).thread.id
    assert.equal(e, `agy:acp:@${account.id}:same-native-id`)
    assert.deepEqual((await main.call('model/list', scope)).data, [{ id: account.id }])
    await main.call('thread/resume', { threadId: d })
    await main.call('thread/resume', { threadId: e })
    await assert.rejects(
      main.call('thread/resume', { threadId: e, litchAgyAccountId: 'default' }),
      /只能用于/,
    )
    const second = entries.get(account.id)
    assert.ok(second)
    second.issue = { kind: 'verificationRequired', text: 'Fixture verification needed.' }
    assert.equal((await main.call('litch/acp/auth/read', scope)).issue.kind, 'verificationRequired')
    const challenged = (await main.call('litch/acp/accounts/list')).accounts
    assert.equal(
      challenged.find((row: { id: string }) => row.id === account.id).verificationRequired,
      true,
    )
    assert.equal(
      challenged.find((row: { id: string }) => row.id === 'default').verificationRequired,
      undefined,
    )
    delete second.issue
    await main.call('litch/acp/auth/read', scope)
    assert.equal(
      (await main.call('litch/acp/accounts/list')).accounts.some(
        (row: { verificationRequired?: boolean }) => row.verificationRequired,
      ),
      false,
    )

    for (const engine of [original, second])
      engine.peer?.send({
        id: 'approval',
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'same-native-id' },
      })
    const a = main.messages.slice(-2)
    assert.notEqual(a[0].id, a[1].id)
    assert.deepEqual(
      a.map((row) => row.params.threadId),
      [d, e],
    )
    await router.handle(main.peer, { jsonrpc: '2.0', id: a[1].id, result: { decision: 'accept' } })
    assert.equal(original.approvals.length, 0)
    assert.equal(second.approvals.length, 1)
    const [firstQuota, secondQuota] = await Promise.all([
      legacy.call('account/rateLimits/read'),
      main.call('account/rateLimits/read', scope),
    ])
    assert.equal(firstQuota.rateLimitsByLimitId['agy:q'].primary.usedPercent, 20)
    assert.equal(secondQuota.rateLimitsByLimitId['agy:q'].primary.usedPercent, 70)
    assert.ok(legacy.messages.every((row) => row.params?.litchAgyAccountId === undefined))
    second.active = true
    await assert.rejects(main.call('litch/acp/accounts/delete', scope), /运行中的回合/)
    second.active = false
    await main.call('litch/acp/accounts/delete', scope)
    await router.close()
    router = new AntigravityRouter(dir, options)
    const after = client(router, 'after')
    await after.init()
    assert.equal((await after.call('thread/read', { threadId: e })).thread.id, e)
    await assert.rejects(after.call('turn/start', { threadId: e }), /已移除/)
    await after.call('turn/start', { threadId: d })
    assert.equal(second.delivered.length, 0)
    assert.equal(original.delivered.length, 1)
  } finally {
    await router.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('拒绝已占用的身份、相同主体的矛盾字段以及账号目录软链接', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agy-identities-'))
  try {
    const accounts = new AgyAccounts(dir)
    accounts.verify('default', { subject: hash('alice'), email: hash('alice-email') })
    const one = accounts.add('一')
    const two = accounts.add('二')
    assert.throws(() => accounts.verify(one.id, { email: hash('alice-email') }), /另一账号槽/)
    accounts.verify(two.id, { subject: hash('bob'), id: hash('bob-id') })
    assert.throws(
      () => accounts.verify(two.id, { subject: hash('bob'), id: hash('carol') }),
      /不符/,
    )
    const root = join(dir, 'accounts')
    await mkdir(root)
    await symlink(dir, join(root, one.id), 'dir')
    assert.throws(() => accounts.context(one.id, {}), /不能重定向/)
    const reopened = new AgyAccounts(dir)
    assert.equal(reopened.find(two.id).state, 'mismatch')
    assert.throws(() => reopened.verify(two.id, {}), /无法重新验证/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  )
const authLine = (email: string) =>
  `I1209 10:56:44.644952      40 server_oauth.go:221] applyAuthResult: email=${email}, authMethod=consumer, quotaProject=\n`

test('邮箱取自各槽 agy 日志；设为当前；删除只清本槽凭据并保留会话，重新登录按原 ID 恢复', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agy-account-rows-'))
  const home = join(dir, 'home')
  const defaultLog = join(home, '.gemini', 'antigravity-cli', 'log')
  await mkdir(defaultLog, { recursive: true })
  await writeFile(join(defaultLog, 'acp-server-20261209_105644-1.log'), authLine('Dev@Example.com'))
  // 指向别处的软链接不算
  await symlink(join(dir, 'missing.log'), join(defaultLog, 'cli-20261209_105645.log'))
  const entries = new Map<string, AccountEngine>()
  const options = {
    env: { HOME: home },
    acp: async (id: string) => {
      const entry = entries.get(id) ?? new AccountEngine(id)
      entries.set(id, entry)
      return entry
    },
  }
  const router = new AntigravityRouter(dir, options)
  try {
    const main = client(router, 'main')
    await main.init()
    let roster = await main.call('litch/acp/accounts/list')
    assert.equal(roster.current, 'default')
    assert.equal(roster.accounts[0].email, 'dev@example.com')

    const { account } = await main.call('litch/acp/accounts/add', { label: '工作号' })
    const scope = { litchAgyAccountId: account.id }
    await assert.rejects(main.call('litch/acp/accounts/select', scope), /请先登录/)
    const data = join(dir, 'accounts', account.id, 'home', '.gemini', 'antigravity-cli')
    const token = join(data, 'antigravity-oauth-token')
    const method = join(data, 'cache', 'acp-auth-state.json')
    const conversation = join(data, 'conversations', 'native-1.db')
    const signIn = async () => {
      await mkdir(join(data, 'cache'), { recursive: true })
      await mkdir(join(data, 'conversations'), { recursive: true })
      await mkdir(join(data, 'log'), { recursive: true })
      await writeFile(token, 'fixture')
      await writeFile(method, '{"methodId":"oauth-personal"}')
      await writeFile(
        join(data, 'log', 'acp-login-20261209_110000-2.log'),
        authLine('work@example.org'),
      )
      await main.call('litch/acp/auth/authenticate', { ...scope, methodId: 'oauth-personal' })
      await main.call('litch/acp/auth/continue', {
        ...scope,
        attemptId: 'same-attempt',
        authorizationCode: 'fixture',
      })
    }
    await signIn()
    assert.deepEqual(await main.call('litch/acp/accounts/select', scope), { current: account.id })
    const e = (await main.call('thread/start', scope)).thread.id
    await writeFile(conversation, '')
    roster = await main.call('litch/acp/accounts/list')
    const row = roster.accounts.find((one: { id: string }) => one.id === account.id)
    assert.equal(roster.current, account.id)
    assert.equal(row.email, 'work@example.org')
    assert.equal(row.sessions, 1)

    // 整次删除先校验两项凭据。任何目录被重定向时，槽外文件和槽内另一项都不能被删除。
    const cache = join(data, 'cache')
    const savedCache = join(data, 'saved-cache')
    const otherCache = join(dir, 'other-cache')
    await mkdir(otherCache)
    const otherAuth = join(otherCache, 'acp-auth-state.json')
    await writeFile(otherAuth, 'other account')
    await rename(cache, savedCache)
    await symlink(otherCache, cache, 'junction')
    await assert.rejects(main.call('litch/acp/accounts/delete', scope), /账号目录不能重定向/)
    assert.equal(await readFile(otherAuth, 'utf8'), 'other account')
    assert.equal(await readFile(token, 'utf8'), 'fixture')
    assert.equal(entries.get(account.id)?.calls.includes('litch/acp/auth/logout'), false)
    assert.equal((await main.call('litch/acp/accounts/list')).current, account.id)
    await unlink(cache)
    await rename(savedCache, cache)

    await main.call('litch/acp/accounts/delete', scope)
    roster = await main.call('litch/acp/accounts/list')
    const removed = roster.accounts.find((one: { id: string }) => one.id === account.id)
    assert.equal(removed.state, 'deleted')
    assert.equal(removed.email, 'work@example.org')
    assert.equal(removed.sessions, 1)
    assert.equal(roster.current, 'default')
    assert.equal(await exists(token), false)
    assert.equal(await exists(method), false)
    assert.equal(await exists(conversation), true)
    // macOS 上独立槽先走官方退出（该槽 HOME 下看不到用户的登录钥匙串）；其他系统只删本槽文件
    assert.equal(
      entries.get(account.id)?.calls.includes('litch/acp/auth/logout'),
      process.platform === 'darwin',
    )
    assert.equal((await main.call('thread/read', { threadId: e })).thread.id, e)
    await assert.rejects(main.call('turn/start', { threadId: e }), /已移除/)
    await assert.rejects(main.call('litch/acp/auth/logout', scope), /已移除/)

    entries.get(account.id)!.signedIn = true
    await signIn()
    assert.equal(
      (await main.call('litch/acp/accounts/list')).accounts.find(
        (one: { id: string }) => one.id === account.id,
      ).state,
      'ready',
    )
    await main.call('turn/start', { threadId: e })

    // 默认槽：退出走官方 logout；设备上重新登录后读状态即恢复可用
    const original = entries.get('default')
    assert.ok(original)
    await main.call('litch/acp/auth/logout', { litchAgyAccountId: 'default' })
    assert.ok(original.calls.includes('litch/acp/auth/logout'))
    assert.equal((await main.call('litch/acp/accounts/list')).accounts[0].state, 'signedOut')
    await assert.rejects(
      main.call('litch/acp/accounts/delete', { litchAgyAccountId: 'default' }),
      /不能删除/,
    )
    const restarted = entries.get('default')
    assert.ok(restarted)
    restarted.signedIn = true
    await main.call('litch/acp/auth/read', { litchAgyAccountId: 'default' })
    assert.equal((await main.call('litch/acp/accounts/list')).accounts[0].state, 'ready')
  } finally {
    await router.close()
    await rm(dir, { recursive: true, force: true })
  }
})
