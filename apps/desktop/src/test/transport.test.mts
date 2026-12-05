// 远程传输的心跳：区分“链路断了”和“设备忙”（transport-ws.mts 的 busy）。
// 回环上的 WebSocket 服务不自动回 pong，由用例决定设备什么时候“卡住”、什么时候“缓过来”；
// 时间整体缩小约 100 倍：心跳 15 秒超时 → 150 毫秒，最多等 60 秒 → 600 毫秒。
import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { describeText, type Text, type TransportCloseSummary } from '@litch/core'
import { WebSocket, WebSocketServer } from 'ws'
import { wrapSocket } from '../transport-ws.mjs'

const HEARTBEAT = { everyMs: 100, timeoutMs: 150 }
const GRACE = { probeAfterMs: 50, pendingDeadlineMs: 250, graceMs: 600 }
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function rig(probe: () => Promise<boolean>) {
  const server = new WebSocketServer({ port: 0, autoPong: false })
  await once(server, 'listening')
  /** 设备卡住：收到 ping 不回 */
  let frozen = false
  let peer: WebSocket | null = null
  const owed: Buffer[] = []
  server.on('connection', (ws) => {
    peer = ws
    ws.on('ping', (data) => {
      if (frozen) owed.push(data)
      else ws.pong(data)
    })
  })
  const socket = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/`)
  await once(socket, 'open')
  let probes = 0
  const transport = wrapSocket(socket, {
    heartbeat: HEARTBEAT,
    busy: {
      ...GRACE,
      probe: () => {
        probes++
        return probe()
      },
    },
  })
  const busy: boolean[] = []
  let closed: {
    reason: string | null
    at: number
    summary: TransportCloseSummary | undefined
  } | null = null
  const started = Date.now()
  transport.listen({
    message() {},
    close(reason: Text | null, summary) {
      closed = {
        reason: reason === null ? null : describeText(reason),
        at: Date.now() - started,
        summary,
      }
    },
    busy(next) {
      busy.push(next)
    },
  })
  return {
    busy,
    closed: () => closed,
    probes: () => probes,
    freeze() {
      frozen = true
    },
    /** 设备缓过来：欠的 pong 一起补上 */
    thaw() {
      frozen = false
      for (const data of owed.splice(0)) peer?.pong(data)
    },
    async close() {
      transport.close()
      server.close()
      await sleep(20)
    },
  }
}

test('设备卡住但链路通（约 20 秒）：不断开，报忙，缓过来后静默恢复', async () => {
  const env = await rig(async () => true)
  try {
    await sleep(120)
    env.freeze()
    // 卡住 200 毫秒（相当于 20 秒）：超过心跳超时，没到上限
    await sleep(350)
    assert.equal(env.closed(), null)
    assert.deepEqual(env.busy, [true])
    env.thaw()
    await sleep(50)
    assert.deepEqual(env.busy, [true, false])
    await sleep(300)
    assert.equal(env.closed(), null, '恢复后照常心跳')
    assert.ok(env.probes() >= 1)
  } finally {
    await env.close()
  }
})

test('设备卡住超过上限：按“没有响应”断开重连', async () => {
  const env = await rig(async () => true)
  try {
    await sleep(120)
    env.freeze()
    await sleep(900)
    const closed = env.closed()
    assert.ok(closed, '超过上限应断开')
    assert.match(String(closed.reason), /unresponsive/)
    assert.deepEqual(closed.summary, {
      initiator: 'client',
      source: 'busyDeadline',
      probe: 'reachable',
    })
    assert.deepEqual(env.busy, [true])
  } finally {
    await env.close()
  }
})

test('链路真断（探测连不上）：和原来一样在心跳超时时断开，不报忙', async () => {
  const env = await rig(async () => false)
  try {
    await sleep(120)
    env.freeze()
    const frozenAt = Date.now()
    while (!env.closed() && Date.now() - frozenAt < 1000) await sleep(10)
    const closed = env.closed()
    assert.ok(closed)
    assert.match(String(closed.reason), /heartbeat/)
    assert.deepEqual(closed.summary, { initiator: 'client', source: 'heartbeat', probe: 'failed' })
    // 冻结后第一拍心跳最晚 100 毫秒发出，再等 150 毫秒超时
    assert.ok(Date.now() - frozenAt < 400, `${Date.now() - frozenAt}ms`)
    assert.deepEqual(env.busy, [])
  } finally {
    await env.close()
  }
})

test('探测超过 15 秒才答：延长等待，保留随后恢复的原连接', async () => {
  let markProbe = () => {}
  let answerProbe = (_ok: boolean) => {}
  const probeStarted = new Promise<void>((resolve) => {
    markProbe = resolve
  })
  const probeAnswer = new Promise<boolean>((resolve) => {
    answerProbe = resolve
  })
  const env = await rig(() => {
    markProbe()
    return probeAnswer
  })
  try {
    env.freeze()
    await probeStarted
    await sleep(125)
    assert.equal(env.closed(), null, '第 15 秒探测仍未完成时不断开')
    assert.deepEqual(env.busy, [], '尚未确认可达，不能报设备忙')
    answerProbe(true)
    await sleep(10)
    assert.deepEqual(env.busy, [true])
    env.thaw()
    await sleep(25)
    assert.deepEqual(env.busy, [true, false])
    assert.equal(env.closed(), null)
  } finally {
    await env.close()
  }
})

test('探测一直不答：第 25 秒收场，摘要保留 pending', async () => {
  const env = await rig(() => new Promise<boolean>(() => {}))
  try {
    env.freeze()
    const frozenAt = Date.now()
    while (!env.closed() && Date.now() - frozenAt < 1000) await sleep(10)
    const closed = env.closed()
    assert.ok(closed)
    assert.match(String(closed.reason), /heartbeat/)
    assert.deepEqual(closed.summary, { initiator: 'client', source: 'heartbeat', probe: 'pending' })
    assert.ok(Date.now() - frozenAt >= 250)
    assert.deepEqual(env.busy, [])
  } finally {
    await env.close()
  }
})
