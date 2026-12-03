// 设备忙（链路还通、一阵子没回音）和重连后的限流：rpc.mts 的 busy、throttle，设备显示数据的 busy
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type AppOp,
  type AppView,
  createCore,
  createRpc,
  createTransportPair,
  type DeviceView,
  type Transport,
  type TransportHandlers,
} from '../src/index.mjs'
import { fakeOpener, serveFake } from './fake-server.mjs'
import { fakeClock, settle } from './helpers.mjs'

/** 包一层：拿得到核心交给传输的处理函数，用例里替传输报“设备忙” */
function busyTransport(inner: Transport) {
  let handlers: TransportHandlers | null = null
  const transport: Transport = {
    send: (text) => inner.send(text),
    close: () => inner.close(),
    listen(next) {
      handlers = next
      inner.listen(next)
    },
  }
  return { transport, busy: (value: boolean) => handlers?.busy?.(value) }
}

test('设备忙时到点的请求不作废，回过神来应答照常送到；恢复后再到点才算超时', async () => {
  const time = fakeClock()
  const [client, server] = createTransportPair()
  const answers: ((value: unknown) => void)[] = []
  serveFake(server, {
    slow: () => new Promise((resolve) => answers.push(resolve)),
    hang: () => undefined,
  })
  const { transport, busy } = busyTransport(client)
  const reported: boolean[] = []
  const rpc = createRpc(transport, {
    clock: time.clock,
    notification() {},
    close() {},
    busy: (value) => reported.push(value),
  })
  const slow = rpc.request('slow', {}, { timeoutMs: 100 })
  const hang = rpc.request('hang', {}, { timeoutMs: 100 })
  let hangDone = false
  hang.catch(() => {
    hangDone = true
  })
  await settle()
  busy(true)
  time.advance(20_000)
  await settle()
  assert.equal(hangDone, false, '设备忙时不按超时作废')
  answers[0]?.({ ok: 1 })
  assert.deepEqual(await slow, { ok: 1 })
  busy(false)
  // 回过神来后：下一次检查时再给一段（不超过原超时，这里 100 毫秒），不是当场作废
  time.advance(150)
  await settle()
  assert.equal(hangDone, false)
  time.advance(100)
  await assert.rejects(hang, { reason: 'timeout' })
  assert.deepEqual(reported, [true, false])
})

test('重连后的限流：同时在途最多 max 个，排着的按先后补上，轮到了才开始计超时', async () => {
  const time = fakeClock()
  const [client, server] = createTransportPair()
  const answers = new Map<number, (value: unknown) => void>()
  const fake = serveFake(server, {
    work: (params) => new Promise((resolve) => answers.set((params as { n: number }).n, resolve)),
  })
  const rpc = createRpc(client, { clock: time.clock, notification() {}, close() {} })
  rpc.throttle(2, 10_000)
  const calls = [0, 1, 2, 3, 4].map((n) => rpc.request('work', { n }, { timeoutMs: 1000 }))
  await settle()
  assert.equal(fake.seen.length, 2)
  // 排着的不计时：先到点的只有已经发出去的
  answers.get(0)?.('a')
  await settle()
  assert.equal(fake.seen.length, 3)
  time.advance(900)
  answers.get(1)?.('b')
  answers.get(2)?.('c')
  await settle()
  assert.equal(fake.seen.length, 5)
  answers.get(3)?.('d')
  answers.get(4)?.('e')
  assert.deepEqual(await Promise.all(calls), ['a', 'b', 'c', 'd', 'e'])
  // 窗口过了的新请求不排队
  time.advance(10_000)
  const late = [5, 6, 7].map((n) => rpc.request('work', { n }, { timeoutMs: 0 }))
  await settle()
  assert.equal(fake.seen.length, 8)
  for (const n of [5, 6, 7]) answers.get(n)?.(n)
  await Promise.all(late)
})

test('限流：慢请求占名额有上限；排队时取消当场结束；断开时排着的一起失败', async () => {
  const time = fakeClock()
  const [client, server] = createTransportPair()
  const fake = serveFake(server, { hang: () => undefined })
  const rpc = createRpc(client, { clock: time.clock, notification() {}, close() {} })
  rpc.throttle(1, 60_000)
  const first = rpc.request('hang', {}, { timeoutMs: 60_000 })
  const controller = new AbortController()
  const cancelled = rpc.request('hang', {}, { timeoutMs: 60_000, signal: controller.signal })
  const third = rpc.request('hang', {}, { timeoutMs: 60_000 })
  await settle()
  assert.equal(fake.seen.length, 1)
  controller.abort()
  await assert.rejects(cancelled, { reason: 'cancelled' })
  // 第一个一直不回：占名额最多 5 秒，之后第三个照发
  time.advance(5000)
  await settle()
  assert.equal(fake.seen.length, 2)
  const fourth = rpc.request('hang', {}, { timeoutMs: 60_000 })
  rpc.close()
  for (const pending of [first, third, fourth]) await assert.rejects(pending, { reason: 'closed' })
})

test('设备显示数据：链路报忙时连着的设备带 busy，恢复和断开都去掉', async () => {
  const time = fakeClock()
  const link = { report: (_value: boolean): void => {} }
  const remote = fakeOpener({
    'project/list': () => ({ data: [] }),
    'thread/list': () => ({ data: [] }),
  })
  const core = createCore({
    clock: time.clock,
    version: 'test',
    devices: [
      {
        id: 'remote',
        kind: 'ssh',
        name: '远程',
        host: '',
        target: null,
        wire: 'orange',
        open: async (signal, step) => {
          const wrapped = busyTransport(await remote.open(signal, step))
          link.report = wrapped.busy
          return wrapped.transport
        },
      },
    ],
  })
  const flags: string[] = []
  const record = (device: DeviceView) => flags.push(`${device.connection}:${device.busy === true}`)
  const close = core.subscribe(
    { kind: 'app' },
    {
      snapshot: (data) => {
        for (const device of (data as AppView).devices) record(device)
      },
      delta: (ops) => {
        for (const op of ops as AppOp[]) if (op.op === 'device.upsert') record(op.device)
      },
      error() {},
    },
  )
  core.start()
  await settle()
  assert.equal(flags.at(-1), 'online:false')
  link.report(true)
  await settle()
  assert.equal(flags.at(-1), 'online:true')
  link.report(false)
  await settle()
  assert.equal(flags.at(-1), 'online:false')
  link.report(true)
  await settle()
  remote.servers.at(-1)?.drop()
  await settle()
  assert.ok(flags.at(-1)?.endsWith(':false'), flags.join(' '))
  assert.notEqual(flags.at(-1)?.split(':')[0], 'online')
  close()
  core.stop()
})
