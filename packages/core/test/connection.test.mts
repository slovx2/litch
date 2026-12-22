import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  RESTRICTED_AUTHORIZER_METHOD as AUTH,
  ConnectError,
  createCore,
  createLink,
  createRpc,
  createTransportPair,
  type LinkState,
  RESTRICTED_AUTHORIZER_EXTENSION,
  type Text,
} from '../src/index.mjs'
import { fakeOpener, INIT, RpcFailure, serveFake } from './fake-server.mjs'
import { fakeClock, settle } from './helpers.mjs'

const CLIENT = { name: 'litch-test', title: null, version: '0.0.0' }

test('显式注册逐回合鉴权：冻结身份、拒绝非法请求、撤回和断开均取消回调', async () => {
  const peer = fakeOpener({ [AUTH.register]: () => ({}), [AUTH.unregister]: () => ({}) })
  const aborted: string[] = []
  const link = createLink({
    open: peer.open,
    clock: fakeClock().clock,
    clientInfo: CLIENT,
    state() {},
    notification() {},
    async authorizeTurn(request, signal) {
      assert.ok(Object.isFrozen(request))
      if (request.senderOpenId === 'ok') return { allowed: true, rules: 'rule' }
      if (request.senderOpenId === 'error') throw new Error('private')
      return new Promise((resolve) =>
        signal.addEventListener('abort', () => {
          aborted.push(request.senderOpenId)
          resolve({ allowed: true })
        }),
      )
    },
  })
  link.start()
  await settle()
  const server = peer.last()
  const init = server.seen.find((v) => v.method === 'initialize')?.params as {
    capabilities: { litchExtensions: string[] }
  }
  assert.ok(init.capabilities.litchExtensions.includes(RESTRICTED_AUTHORIZER_EXTENSION))
  await link.request(AUTH.register, {})
  const ask = (senderOpenId: string) =>
    server.ask(
      AUTH.authorizeTurn,
      {
        platform: 'feishu',
        serviceId: 'svc',
        botId: 'bot',
        chatKind: 'p2p',
        chatId: 'dm',
        senderOpenId,
      },
      senderOpenId,
    )
  assert.deepEqual(await ask('ok'), { id: 'ok', result: { allowed: true, rules: 'rule' } })
  assert.deepEqual(await ask('error'), { id: 'error', result: { allowed: false } })
  assert.deepEqual(await server.ask(AUTH.authorizeTurn, {}, 'bad'), {
    id: 'bad',
    result: { allowed: false },
  })
  void ask('cancel')
  void ask('close')
  await settle()
  server.notify('serverRequest/resolved', { requestId: 'cancel', threadId: null })
  await settle()
  assert.deepEqual(aborted, ['cancel'])
  await link.request(AUTH.unregister, {})
  link.stop()
  assert.deepEqual(aborted, ['cancel', 'close'])
})

function rpcSetup(handlers: Parameters<typeof serveFake>[1]) {
  const time = fakeClock()
  const [client, server] = createTransportPair()
  const fake = serveFake(server, handlers)
  const notes: unknown[] = []
  const closes: (Text | null)[] = []
  const rpc = createRpc(client, {
    clock: time.clock,
    notification: (method, params) => notes.push([method, params]),
    close: (reason) => closes.push(reason),
  })
  return { rpc, fake, time, notes, closes }
}

test('请求：应答按编号配对，错误带着错误码', async () => {
  const { rpc } = rpcSetup({
    echo: (params) => ({ got: params }),
    boom: () => {
      throw new RpcFailure(-32600, 'Invalid request')
    },
  })
  const [a, b] = await Promise.all([rpc.request('echo', 1), rpc.request('echo', 2)])
  assert.deepEqual([a, b], [{ got: 1 }, { got: 2 }])
  await assert.rejects(rpc.request('boom', {}), { name: 'RpcError', code: -32600 })
  await assert.rejects(rpc.request('nope', {}), { name: 'RpcError', code: -32601 })
})

test('请求：超时、取消、断开都会让等待结束', async () => {
  const { rpc, fake, time, closes } = rpcSetup({ hang: () => undefined })
  const slow = rpc.request('hang', {}, { timeoutMs: 100 })
  await settle()
  time.advance(100)
  await assert.rejects(slow, { reason: 'timeout' })

  const controller = new AbortController()
  const cancelled = rpc.request('hang', {}, { signal: controller.signal })
  controller.abort()
  await assert.rejects(cancelled, { reason: 'cancelled' })

  const dropped = rpc.request('hang', {})
  await settle()
  fake.drop()
  await assert.rejects(dropped, { reason: 'closed' })
  assert.deepEqual(closes, [null])
  await assert.rejects(rpc.request('hang', {}), { reason: 'closed' })
  assert.equal(time.pending(), 0, '结束的请求不该留着定时器')
})

test('通知交给处理函数；对面发来的请求没人处理时也有应答', async () => {
  const { fake, notes } = rpcSetup({})
  fake.notify('thread/started', { thread: { id: 't' } })
  const reply = await fake.ask('item/commandExecution/requestApproval', {})
  assert.deepEqual(notes, [['thread/started', { thread: { id: 't' } }]])
  assert.ok('error' in reply && reply.error.code === -32601)
})

function linkSetup(handlers: Parameters<typeof fakeOpener>[0] = {}) {
  const time = fakeClock()
  const peer = fakeOpener(handlers)
  const states: LinkState[] = []
  const notes: string[] = []
  const link = createLink({
    open: peer.open,
    clock: time.clock,
    clientInfo: CLIENT,
    backoffMs: [100, 200],
    state: (state) => states.push(state),
    notification: (method) => notes.push(method),
  })
  const phases = () => states.map((state) => state.phase)
  // 经函数取状态：直接读 link.state 的话，前面的断言会把它的类型收窄，后面再判断别的阶段就过不了类型检查
  const current = (): LinkState => link.state
  return { link, peer, time, states, phases, current, notes }
}

const NATIVE_CHANGE = '原生会话正在变更，请稍后重试'

test('重连后恢复会话、发消息遇到原生变更：短暂退避，原消息只受理一次', async () => {
  let changing = false
  let accepted = 0
  const check = () => {
    if (changing) throw new RpcFailure(-32009, NATIVE_CHANGE)
  }
  const { link, peer, time, current } = linkSetup({
    'thread/resume': () => {
      check()
      return { thread: { id: 't' } }
    },
    'turn/start': () => {
      check()
      accepted++
      return { turn: { id: 'turn' } }
    },
  })
  link.start()
  await settle()
  await link.request('thread/resume', { threadId: 't' })
  peer.last().drop()
  await settle()
  time.advance(100)
  await settle()
  assert.equal(current().phase, 'connected')
  changing = true
  const read = link.request('thread/resume', { threadId: 't' })
  const input = {
    threadId: 't',
    clientUserMessageId: 'm',
    input: [{ type: 'text' as const, text: '一次', text_elements: [] }],
  }
  const send = link.request('turn/start', input)
  const both = Promise.all([read, send])
  void both.catch(() => {})
  await settle()
  time.advance(99)
  await settle()
  assert.equal(peer.last().seen.filter(({ method }) => method === 'turn/start').length, 1)
  time.advance(1)
  await settle()
  assert.equal(accepted, 0)
  changing = false
  time.advance(200)
  assert.deepEqual(await both, [{ thread: { id: 't' } }, { turn: { id: 'turn' } }])
  assert.equal(accepted, 1)
  assert.deepEqual(
    peer
      .last()
      .seen.filter(({ method }) => method === 'turn/start')
      .map(({ params }) => params),
    [input, input, input],
  )
  link.stop()
})

test('原生变更的重发有时限，其他 -32009 或没有应答的发送不重发', async () => {
  let lifts = 0
  let sends = 0
  const { link, time } = linkSetup({
    'thread/resume': () => {
      lifts++
      throw new RpcFailure(-32009, NATIVE_CHANGE)
    },
    'turn/steer': () => {
      sends++
      throw new RpcFailure(-32009, '指定回合与当前活动回合不一致')
    },
    'turn/start': () => {
      sends++
      return undefined
    },
  })
  link.start()
  await settle()
  const stillBusy = assert.rejects(
    link.request('thread/resume', { threadId: 't' }, { timeoutMs: 250 }),
    { code: -32009, message: NATIVE_CHANGE },
  )
  await settle()
  time.advance(100)
  await stillBusy
  assert.equal(lifts, 2, '下一次退避会超过原请求预算')
  await assert.rejects(
    link.request('turn/steer', { threadId: 't', expectedTurnId: 'old', input: [] }),
    {
      code: -32009,
      message: '指定回合与当前活动回合不一致',
    },
  )
  const lostReply = assert.rejects(
    link.request(
      'turn/start',
      { threadId: 't', input: [] },
      {
        timeoutMs: 100,
      },
    ),
    { reason: 'timeout' },
  )
  await settle()
  time.advance(100)
  await lostReply
  assert.equal(sends, 2)
  link.stop()
})

test('等原生变更时旧连接断开，不在新连接上补发', async () => {
  const { link, peer, time, current } = linkSetup({
    'turn/start': () => {
      throw new RpcFailure(-32009, NATIVE_CHANGE)
    },
  })
  link.start()
  await settle()
  const send = assert.rejects(link.request('turn/start', { threadId: 't', input: [] }), {
    reason: 'closed',
  })
  await settle()
  peer.last().drop()
  await settle()
  time.advance(100)
  await send
  await settle()
  assert.equal(current().phase, 'connected')
  assert.equal(
    peer.last().seen.some(({ method }) => method === 'turn/start'),
    false,
  )
  link.stop()
})

test('连接：使用传输的 25 秒握手预算，超时后自动重试，EOF 不等预算用完', async () => {
  const { clock, advance } = fakeClock()
  const peer = fakeOpener({ initialize: () => undefined })
  const states: LinkState[] = []
  const link = createLink({
    async open(signal, report) {
      return { ...(await peer.open(signal, report)), handshakeTimeoutMs: 25_000 }
    },
    clock,
    clientInfo: CLIENT,
    state: (state) => states.push(state),
    notification() {},
  })
  const latest = () => states.at(-1)
  link.start()
  await settle()
  advance(24_999)
  await settle()
  assert.equal(latest()?.phase, 'handshaking')
  advance(1)
  await settle()
  assert.match(JSON.stringify(latest()), /25000/)
  assert.equal(latest()?.phase, 'waiting')
  advance(500)
  await settle()
  assert.equal(latest()?.phase, 'handshaking')
  peer.last().drop()
  await settle()
  assert.equal(latest()?.phase, 'waiting')
  assert.doesNotMatch(JSON.stringify(latest()), /25000/)
  link.stop()
})

test('连接：后台暂停保留连接对象，禁止所有重试入口，恢复只连一次', async () => {
  const { link, peer, time, current } = linkSetup()
  link.start()
  await settle()
  const first = peer.last()
  link.setPaused(false)
  assert.equal(peer.last(), first, '健康连接不应该重握手')
  link.setPaused(true)
  assert.equal(current().phase, 'idle')
  link.retry()
  link.reopen()
  link.start()
  time.advance(60_000)
  await settle()
  assert.equal(current().phase, 'idle')
  assert.equal(peer.last(), first)
  link.setPaused(false)
  link.setPaused(false)
  await settle()
  assert.equal(current().phase, 'connected')
  assert.notEqual(peer.last(), first)
  link.stop()
})

test('连接：重试计时中暂停，旧重试定时器不会重新拨号', async () => {
  const { link, peer, time, current } = linkSetup()
  peer.failures.push(new Error('offline'))
  link.start()
  await settle()
  assert.equal(current().phase, 'waiting')
  link.setPaused(true)
  time.advance(60_000)
  await settle()
  assert.equal(current().phase, 'idle')
  assert.equal(time.pending(), 0)
  link.setPaused(false)
  await settle()
  assert.equal(current().phase, 'connected')
  link.stop()
})

test('连接：initialize 还在等待时暂停立即关闭传输，不留下握手超时', async () => {
  const { link, time, current } = linkSetup({ initialize: () => undefined })
  link.start()
  await settle()
  assert.equal(current().phase, 'handshaking')
  assert.equal(time.pending(), 1)
  link.setPaused(true)
  await settle()
  assert.equal(current().phase, 'idle')
  assert.equal(time.pending(), 0)
})

test('核心后台暂停只影响 SSH，恢复后沿用原订阅，已停止的核心不会偷偷启动', async () => {
  const time = fakeClock()
  const handlers = { 'project/list': () => ({ data: [] }), 'thread/list': () => ({ data: [] }) }
  const local = fakeOpener(handlers)
  const remote = fakeOpener(handlers)
  const core = createCore({
    clock: time.clock,
    version: 'test',
    devices: [
      {
        id: 'local',
        kind: 'local',
        name: '本机',
        host: '',
        target: null,
        wire: 'green',
        open: local.open,
      },
      {
        id: 'remote',
        kind: 'ssh',
        name: '远程',
        host: '',
        target: null,
        wire: 'orange',
        open: remote.open,
      },
    ],
  })
  let updates = 0
  const close = core.subscribe(
    { kind: 'app' },
    {
      snapshot() {
        updates++
      },
      delta() {
        updates++
      },
      error() {},
    },
  )
  core.setConnectionsPaused(true)
  core.start()
  await settle()
  assert.equal(local.servers.length, 1)
  assert.equal(remote.servers.length, 0)
  core.setConnectionsPaused(false)
  await settle()
  assert.equal(remote.servers.length, 1)
  const before = updates
  core.setConnectionsPaused(true)
  core.setConnectionsPaused(false)
  await settle()
  assert.equal(local.servers.length, 1)
  assert.equal(remote.servers.length, 2)
  assert.ok(updates > before)
  core.setConnectionsPaused(true)
  core.stop()
  core.setConnectionsPaused(false)
  await settle()
  assert.equal(remote.servers.length, 2)
  close()
})

test('连接：开传输、握手、连上，握手里带着客户端信息', async () => {
  const { link, peer, phases, current } = linkSetup({ ping: () => ({ pong: true }) })
  link.start()
  await settle()
  assert.deepEqual(phases(), ['connecting', 'handshaking', 'connected'])
  assert.deepEqual(current(), { phase: 'connected', info: INIT })
  const seen = peer.last().seen
  assert.equal(seen[0]?.method, 'initialize')
  assert.deepEqual((seen[0]?.params as { clientInfo: unknown } | undefined)?.clientInfo, CLIENT)
  assert.equal(seen[1]?.method, 'initialized')
})

test('连接：连不上就按退避重试，连上后计数清零', async () => {
  const { link, peer, time, states, phases, current } = linkSetup()
  peer.failures.push(new Error('ENOENT'), new ConnectError('unreachable', '没人监听'))
  link.start()
  await settle()
  assert.deepEqual(phases(), ['connecting', 'waiting'])
  const first = states[1]
  assert.ok(first?.phase === 'waiting' && first.attempt === 1)
  assert.equal(first.failure.text, 'ENOENT')
  assert.equal(first.retryAt - time.clock.now(), 100)

  time.advance(100)
  await settle()
  const second = states[states.length - 1]
  assert.ok(second?.phase === 'waiting' && second.attempt === 2)
  assert.equal(second.retryAt - time.clock.now(), 200)

  time.advance(200)
  await settle()
  assert.equal(current().phase, 'connected')

  // 连上之后断开：从头开始退避
  peer.last().drop()
  await settle()
  const dropped = current()
  assert.ok(dropped.phase === 'waiting' && dropped.attempt === 1)
  time.advance(100)
  await settle()
  assert.equal(current().phase, 'connected')
  assert.equal(peer.servers.length, 2)
})

test('连接：不值得重试的失败直接停在失败；手动重试可以再来', async () => {
  const { link, peer, time, phases, current } = linkSetup()
  peer.failures.push(new ConnectError('notInstalled', '对面没有装设备服务', false))
  link.start()
  await settle()
  assert.deepEqual(phases(), ['connecting', 'failed'])
  assert.equal(time.pending(), 0)
  const failure = current()
  for (let i = 0; i < 2; i++) {
    link.setPaused(true)
    link.retry()
    link.setPaused(false)
    link.start()
    await settle()
    assert.deepEqual(current(), failure)
    assert.equal(peer.servers.length, 0)
    assert.equal(time.pending(), 0)
  }
  link.retry()
  await settle()
  assert.equal(current().phase, 'connected')
})

test('连接：连着的时候让它重新连一次，这条放下、当场再开一条；没连着时不动', async () => {
  const { link, peer, phases, current } = linkSetup()
  // 还没开始：什么都不做
  link.reopen()
  await settle()
  assert.deepEqual(phases(), [])
  link.start()
  await settle()
  assert.equal(current().phase, 'connected')
  const first = peer.last()

  link.reopen()
  await settle()
  // 不经过“等着重试”：不是出了错，没有退避
  assert.deepEqual(phases(), [
    'connecting',
    'handshaking',
    'connected',
    'connecting',
    'handshaking',
    'connected',
  ])
  assert.equal(peer.servers.length, 2)
  assert.notEqual(peer.last(), first)
  // 新的那条从握手开始
  assert.equal(peer.last().seen[0]?.method, 'initialize')

  // 停在失败上的时候不归它管：那是“重试”的事
  const stuck = linkSetup()
  stuck.peer.failures.push(new ConnectError('notInstalled', '对面没有装设备服务', false))
  stuck.link.start()
  await settle()
  stuck.link.reopen()
  await settle()
  assert.equal(stuck.current().phase, 'failed')
})

test('连接：失败里带着“该给哪一份怎么办”，没给的不带这一项', async () => {
  const guided = linkSetup()
  guided.peer.failures.push(
    new ConnectError('outdated', '适配器太旧', false, '未知命令: version', 'upgradeService'),
  )
  guided.link.start()
  await settle()
  const state = guided.current()
  assert.ok(state.phase === 'failed')
  assert.deepEqual(state.failure, {
    stage: 'outdated',
    text: '适配器太旧',
    detail: '未知命令: version',
    guide: 'upgradeService',
  })

  const plain = linkSetup()
  plain.peer.failures.push(new ConnectError('auth', '登录被拒', false))
  plain.link.start()
  await settle()
  const other = plain.current()
  assert.ok(other.phase === 'failed')
  assert.equal('guide' in other.failure, false)
})

test('连接：对面拒绝握手不重试，握手超时会重试', async () => {
  const refused = linkSetup({
    initialize: () => {
      throw new RpcFailure(-32600, 'unsupported client')
    },
  })
  refused.link.start()
  await settle()
  const state = refused.current()
  assert.ok(state.phase === 'failed' && state.failure.stage === 'handshake')

  const silent = linkSetup({ initialize: () => undefined })
  silent.link.start()
  await settle()
  assert.equal(silent.current().phase, 'handshaking')
  silent.time.advance(10_000)
  await settle()
  const waiting = silent.current()
  assert.ok(waiting.phase === 'waiting' && waiting.failure.stage === 'handshake')
})

test('连接：没连上时请求立刻失败；停止后不再重连', async () => {
  const { link, peer, time, current } = linkSetup()
  await assert.rejects(link.request('thread/list', {}), { reason: 'closed' })
  peer.failures.push(new Error('x'))
  link.start()
  await settle()
  link.stop()
  assert.equal(current().phase, 'idle')
  time.advance(10_000)
  await settle()
  assert.equal(current().phase, 'idle')
  assert.equal(peer.servers.length, 0)
})
