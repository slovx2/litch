import assert from 'node:assert/strict'
import { chmod, cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import type { RpcPeer, WireMessage } from '../../shared/src/types.mjs'
import { acpModuleUrl, type Backend } from '../src/backend-loader.mjs'
import { decodeThread, rewriteThreads } from '../src/id-space.mjs'
import { AntigravityRouter } from '../src/router.mjs'

class FakeBackend implements Backend {
  readonly calls: Array<{ method: string; params: any }> = []
  readonly peers = new Map<string, RpcPeer>()
  closed = false
  constructor(readonlyId: 'sdk' | 'acp') {
    this.backendId = readonlyId
  }
  readonly backendId: 'sdk' | 'acp'
  peer: RpcPeer | undefined
  async handle(peer: RpcPeer, message: WireMessage): Promise<void> {
    if (!('method' in message) || !('id' in message)) {
      this.calls.push({ method: 'response', params: message })
      return
    }
    this.peer = peer
    this.peers.set(peer.id, peer)
    const p = message.params as any
    this.calls.push({ method: message.method, params: p })
    const thread = {
      id: 'same',
      sessionId: 'same',
      cwd: '/workspace',
      createdAt: 1,
      updatedAt: this.backendId === 'sdk' ? 1 : 2,
      preview: this.backendId,
      turns: [],
    }
    let result: any = {}
    if (message.method === 'runtime/info')
      result = {
        engine: this.backendId,
        extensions: [],
        features: { fork: this.backendId === 'acp' },
      }
    if (['thread/start', 'thread/read', 'thread/resume'].includes(message.method))
      result = { thread }
    if (message.method === 'thread/list') result = { data: [thread], nextCursor: null }
    if (message.method === 'thread/loaded/list') result = { data: ['same'], nextCursor: null }
    if (message.method === 'model/list')
      result = { data: [{ id: this.backendId }], nextCursor: null }
    if (message.method === 'litch/acp/auth/authenticate')
      result = { login: { attemptId: 'test-attempt', url: 'https://accounts.google.com/test' } }
    if (message.method === 'litch/harness/config/read')
      result = { groups: [], settings: [], values: {}, files: [], actions: [], version: '1' }
    peer.send({ jsonrpc: '2.0', id: message.id, result })
  }
  closePeer(peer: RpcPeer): void {
    this.peers.delete(peer.id)
  }
  broadcast(method: string, params: unknown): void {
    for (const peer of this.peers.values()) peer.send({ method, params } as WireMessage)
  }
  async close(): Promise<void> {
    this.closed = true
  }
}
async function setup(declare = true, env: NodeJS.ProcessEnv = {}) {
  const home = await mkdtemp(join(tmpdir(), 'agy-router-'))
  const sdk = new FakeBackend('sdk'),
    acp = new FakeBackend('acp')
  const router = new AntigravityRouter(home, { sdk, acp: async () => acp, env })
  const messages: any[] = []
  const peer: RpcPeer = {
    id: 'p',
    close() {},
    send(message) {
      messages.push(message)
    },
  }
  let id = 0
  const call = async (method: string, params: any = {}) => {
    const request = ++id
    await router.handle(peer, { id: request, method, params })
    const result = messages.find((message) => message.id === request && !message.method)
    if (result.error) throw new Error(result.error.message)
    return result.result
  }
  await call('initialize', {
    capabilities: {
      litchExtensions: declare ? ['acpControls', 'threadCapabilities'] : ['acpControls'],
    },
  })
  return {
    home,
    sdk,
    acp,
    router,
    peer,
    messages,
    call,
    async close() {
      await router.close()
      await rm(home, { force: true, recursive: true })
    },
  }
}
test('同名后端会话隔离、切换鉴权只影响新建、合并分页和原后端恢复', async () => {
  const f = await setup()
  try {
    f.router.settings.write('apiKey')
    assert.deepEqual((await f.call('model/list')).data, [{ id: 'sdk' }])
    const sdk = await f.call('thread/start')
    assert.equal(sdk.thread.id, 'agy:sdk:same')
    const config = await f.call('litch/harness/config/read')
    await f.call('litch/harness/config/write', {
      expectedVersion: config.version,
      edits: [{ key: 'authenticationMode', value: 'subscription' }],
    })
    const acp = await f.call('thread/start')
    assert.deepEqual((await f.call('model/list')).data, [{ id: 'acp' }])
    assert.equal(acp.thread.id, 'agy:acp:same')
    await f.call('thread/resume', { threadId: sdk.thread.id })
    assert.ok(
      f.sdk.calls.some(
        (call) => call.method === 'thread/resume' && call.params.threadId === 'same',
      ),
    )
    const page = await f.call('thread/list', { limit: 1 })
    assert.equal(page.data[0].id, 'agy:acp:same')
    assert.equal(
      (await f.call('thread/list', { limit: 1, cursor: page.nextCursor })).data[0].id,
      'agy:sdk:same',
    )
    assert.deepEqual((await f.call('thread/loaded/list')).data, ['agy:sdk:same', 'agy:acp:same'])
    assert.equal(sdk.thread.litchCapabilities.features.fork, false)
    assert.equal(acp.thread.litchCapabilities.features.fork, true)
    await assert.rejects(f.call('thread/read', { threadId: 'same' }), /前缀/)
  } finally {
    await f.close()
  }
  assert.ok(f.sdk.closed && f.acp.closed)
})
test('通知与审批双向改写，原请求号同名不串后端，未声明者不收能力字段', async () => {
  const f = await setup(false)
  try {
    f.router.settings.write('apiKey')
    const response = await f.call('thread/start')
    assert.equal(response.thread.litchCapabilities, undefined)
    f.sdk.peer?.send({
      id: '1',
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'same', itemId: 'i' },
    })
    const request = f.messages.at(-1)
    assert.equal(request.params.threadId, 'agy:sdk:same')
    await f.router.handle(f.peer, {
      jsonrpc: '2.0',
      id: request.id,
      result: { decision: 'accept' },
    })
    assert.equal(f.sdk.calls.at(-1)?.params.id, '1')
    assert.equal(f.acp.calls.length, 0)
    f.sdk.peer?.send({
      method: 'serverRequest/resolved',
      params: { threadId: 'same', requestId: '1' },
    })
    assert.equal(f.messages.at(-1).params.requestId, request.id)
  } finally {
    await f.close()
  }
})
test('ID 转换不改用户文字或任意工具参数', () => {
  const value = {
    threadId: 'agy:sdk:abc',
    input: [{ text: 'agy:acp:def' }],
    arguments: { threadId: 'agy:acp:def' },
  }
  assert.deepEqual(rewriteThreads(value, 'sdk', false), { ...value, threadId: 'abc' })
  assert.throws(() => decodeThread('agy:other:123'))
})
test('从安装包同构目录动态加载 ACP，状态目录和 API key 隔离', async () => {
  const home = await mkdtemp(join(tmpdir(), 'agy-packed-'))
  try {
    const root = join(home, 'libexec/packages')
    const source = join(root, 'antigravity/dist/antigravity/src/backend-loader.mjs')
    const expected = join(root, 'acp/dist/acp/src/server.mjs')
    await mkdir(join(expected, '..'), { recursive: true })
    await mkdir(join(source, '..'), { recursive: true })
    await cp(new URL('../src/backend-loader.mjs', import.meta.url), source)
    await writeFile(
      expected,
      'export class AcpServer { constructor(home,env){this.home=home;this.env=env} async close(){} }',
    )
    const packed = await import(pathToFileURL(source).href)
    assert.equal(packed.acpModuleUrl().href, pathToFileURL(await realpath(expected)).href)
    assert.equal(acpModuleUrl(pathToFileURL(source).href).href, pathToFileURL(expected).href)
    const backend = await packed.loadAcp(join(home, 'state'), {
      GEMINI_API_KEY: 'fake-key',
      CHA_AGY_CLI: '/agy',
    })
    assert.equal(backend.home, join(home, 'state/acp'))
    assert.equal(backend.env.GEMINI_API_KEY, undefined)
    assert.equal(backend.env.CHA_ACP_AGENT, 'agy')
    assert.equal(backend.env.CHA_AGY_CLI, '/agy')
    await backend.close()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('默认订阅且没有 API key：新建、恢复、能力均只访问 ACP，不加载 SDK', async () => {
  const f = await setup()
  try {
    assert.equal(f.router.settings.mode(), 'subscription')
    assert.equal((await f.call('thread/start')).thread.id, 'agy:acp:same')
    await f.call('thread/resume', { threadId: 'agy:acp:same' })
    const info = await f.call('runtime/info')
    assert.equal(info.features.fork, true)
    assert.equal(f.sdk.calls.length, 0)
    const config = await f.call('litch/harness/config/read')
    assert.match(config.settings[0].description['zh-CN'], /账号限制风险/)
    assert.equal(config.settings[0].default, 'subscription')
  } finally {
    await f.close()
  }
})

test('ACP 账号请求始终走订阅后端，默认 API key 时不落入 SDK', async () => {
  const f = await setup()
  try {
    f.router.settings.write('apiKey')
    assert.ok((await f.call('runtime/info')).extensions.includes('acpControls'))
    await f.call('litch/acp/auth/read')
    const { login } = await f.call('litch/acp/auth/authenticate', { methodId: 'oauth-personal' })
    await f.call('litch/acp/auth/cancel', { attemptId: login.attemptId })
    await f.call('litch/acp/auth/logout')
    assert.equal(
      f.sdk.calls.some((c) => c.method.startsWith('litch/acp/auth/')),
      false,
    )
    assert.equal(f.acp.calls.filter((c) => c.method.startsWith('litch/acp/auth/')).length, 3)
  } finally {
    await f.close()
  }
})

test('订阅额度按需走独立只读 CLI；API key 不查，退出登录撤下旧值，不加载 SDK', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agy-router-quota-'))
  const cli = join(directory, 'agy.mjs')
  await writeFile(
    cli,
    `process.stdout.write(${JSON.stringify(
      JSON.stringify({
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini Models',
                buckets: [
                  {
                    id: 'gemini-5h',
                    window: '5h',
                    remaining_fraction: 0.8,
                    reset_time: '2026-11-08T00:00:00Z',
                  },
                ],
              },
            ],
          },
        },
      }),
    )});`,
  )
  await chmod(cli, 0o700)
  const f = await setup(false, { HOME: directory, USERPROFILE: directory, CHA_AGY_CLI: cli })
  try {
    const response = await f.call('account/rateLimits/read')
    assert.equal(response.rateLimitsByLimitId['agy:gemini-5h'].primary.usedPercent, 20)
    assert.equal(f.sdk.calls.length, 0)
    assert.equal(f.acp.calls.length, 0, '读取额度不额外启动 ACP 会话')
    await f.call('litch/acp/auth/logout')
    const notice = f.messages
      .filter((message) => message.method === 'account/rateLimits/updated')
      .at(-1)
    assert.equal(notice.params.rateLimits.limitId, 'agy:gemini-5h')
    assert.equal(notice.params.rateLimits.primary, null)
    f.router.settings.write('apiKey')
    assert.deepEqual((await f.call('account/rateLimits/read')).rateLimitsByLimitId, {})
    assert.equal(f.sdk.calls.length, 0)
  } finally {
    await f.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('插话按会话前缀交给 ACP 后端，回合号与输入原样', async () => {
  const f = await setup()
  try {
    const input = [{ type: 'text', text: 'agy:acp:same 原样', text_elements: [] }]
    await f.call('turn/steer', {
      threadId: 'agy:acp:same',
      expectedTurnId: 'turn-1',
      clientUserMessageId: 'steer-1',
      input,
    })
    const steer = f.acp.calls.find((call) => call.method === 'turn/steer')
    assert.deepEqual(steer?.params, {
      threadId: 'same',
      expectedTurnId: 'turn-1',
      clientUserMessageId: 'steer-1',
      input,
    })
    assert.equal(
      f.sdk.calls.some((call) => call.method === 'turn/steer'),
      false,
    )
  } finally {
    await f.close()
  }
})

test('ACP 启动与重建后，所有已握手连接都会收到状态与后台任务广播', async () => {
  const home = await mkdtemp(join(tmpdir(), 'agy-router-broadcast-'))
  const backends: FakeBackend[] = []
  const router = new AntigravityRouter(home, {
    sdk: new FakeBackend('sdk'),
    acp: async () => {
      const next = new FakeBackend('acp')
      backends.push(next)
      return next
    },
  })
  const makePeer = (id: string) => {
    const messages: any[] = []
    let seq = 0
    const peer: RpcPeer = {
      id,
      close() {},
      send(message) {
        messages.push(message)
      },
    }
    const call = async (method: string, params: any = {}) => {
      const request = ++seq
      await router.handle(peer, { id: request, method, params })
      const response = messages.find((message) => message.id === request && !message.method)
      if (response.error) throw new Error(response.error.message)
      return response.result
    }
    return { peer, messages, call }
  }
  try {
    const peerA = makePeer('peer-a')
    const peerB = makePeer('peer-b')
    await peerA.call('initialize', {
      capabilities: { litchExtensions: ['acpControls', 'backgroundTasks'] },
    })
    await peerB.call('initialize', {
      capabilities: { litchExtensions: ['acpControls', 'backgroundTasks'] },
    })
    assert.equal(backends.length, 0, '仅外壳握手时不提前启动 ACP 后端')

    // 只有 peerA 触发 ACP 后端启动，已握手的 peerB 也必须挂上并收到广播
    await peerA.call('thread/start')
    await new Promise((resolve) => setTimeout(resolve, 20))
    const first = backends[0]
    assert.ok(first)
    first.broadcast('thread/status/changed', { threadId: 'same', status: { type: 'active' } })
    first.broadcast('litch/thread/background/changed', {
      threadId: 'same',
      tasks: [{ id: 's1', kind: 'shell', title: 'wait', status: 'running' }],
      wakesOnFinish: true,
    })
    assert.ok(
      peerB.messages.some(
        (m) => m.method === 'thread/status/changed' && m.params.threadId === 'agy:acp:same',
      ),
    )
    assert.ok(
      peerB.messages.some(
        (m) =>
          m.method === 'litch/thread/background/changed' && m.params.threadId === 'agy:acp:same',
      ),
    )

    // 登出触发 discardActive() 重建后端后，peerA 重新拉起新后端，peerB 仍应收到广播
    await peerA.call('litch/acp/auth/logout')
    peerB.messages.length = 0
    await peerA.call('thread/start')
    await new Promise((resolve) => setTimeout(resolve, 20))
    const second = backends[1]
    assert.ok(second)
    second.broadcast('thread/status/changed', { threadId: 'same', status: { type: 'idle' } })
    second.broadcast('litch/thread/background/changed', {
      threadId: 'same',
      tasks: [{ id: 's2', kind: 'shell', title: 'wait2', status: 'running' }],
      wakesOnFinish: true,
    })
    assert.ok(
      peerB.messages.some(
        (m) => m.method === 'thread/status/changed' && m.params.threadId === 'agy:acp:same',
      ),
    )
    assert.ok(
      peerB.messages.some(
        (m) =>
          m.method === 'litch/thread/background/changed' && m.params.threadId === 'agy:acp:same',
      ),
    )

    // ACP 已在运行时，新接入且仅完成外壳握手的 peerC 也立即可收广播
    const peerC = makePeer('peer-c')
    await peerC.call('initialize', {
      capabilities: { litchExtensions: ['acpControls', 'backgroundTasks'] },
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    second.broadcast('litch/thread/background/changed', {
      threadId: 'same',
      tasks: [{ id: 's3', kind: 'shell', title: 'wait3', status: 'running' }],
      wakesOnFinish: true,
    })
    assert.ok(
      peerC.messages.some(
        (m) =>
          m.method === 'litch/thread/background/changed' && m.params.threadId === 'agy:acp:same',
      ),
    )
  } finally {
    await router.close()
    await rm(home, { force: true, recursive: true })
  }
})
