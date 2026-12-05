// 排障用的两类记录：主线程停顿（eventLoop.stall）和大帧交付（send.large）
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { type LoopStall, rpcLoopOperation, watchEventLoop } from '../src/loop-watch.mjs'
import { listenUnix } from '../src/sockets.mjs'
import { FakeUpstream } from './fake-upstream.mjs'
import { rig, settle, TestClient } from './helpers.mjs'

test('主线程停顿超过门槛记一条，记下最长停了多久', async () => {
  const stalls: LoopStall[] = []
  const watch = watchEventLoop((stall) => stalls.push(stall), { everyMs: 200, thresholdMs: 300 })
  try {
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.equal(stalls.length, 0, '空闲时不记')
    watch.measure(rpcLoopOperation('thread/list'), () => {
      const until = Date.now() + 600
      while (Date.now() < until) {}
    })
    await new Promise((resolve) => setTimeout(resolve, 450))
    assert.equal(stalls.length, 1)
    assert.ok(stalls[0]!.maxMs >= 550 && stalls[0]!.maxMs < 2000, String(stalls[0]!.maxMs))
    assert.equal(stalls[0]!.longestSync?.operation, 'thread/list')
    assert.ok((stalls[0]!.longestSync?.ms ?? 0) >= 590)
    assert.ok(stalls[0]!.utilization > 0.5)
    assert.ok(stalls[0]!.threadCpuMs > 0)
    assert.equal(rpcLoopOperation('未识别的外部方法'), 'rpc.other')
  } finally {
    watch.stop()
  }
})

test('大应答记下请求号、字节数和交给系统用了多久，小应答不记', async () => {
  const text = '会话正文 '.repeat(60_000)
  const pi = new FakeUpstream('pi', [{ id: 'big', updatedAt: 1, cwd: '/work' }])
  pi.handlers['thread/read'] = () => ({
    thread: {
      id: 'big',
      updatedAt: 1,
      turns: [{ id: 't', items: [{ type: 'agentMessage', id: 'm', text }] }],
    },
  })
  const records: Record<string, unknown>[] = []
  const env = rig({ pi }, {}, { trace: (event, fields) => records.push({ event, ...fields }) })
  const socket = join(env.stateDir, 'observe.sock')
  const listener = await listenUnix(socket, (wire) => env.device.attach(wire))
  const client = await TestClient.overSocket(socket)
  try {
    await client.initialize()
    await client.call('runtime/info')
    const reply = await client.call('thread/read', { threadId: 'big', includeTurns: true })
    assert.equal(reply.thread.turns[0].items[0].text, text)
    await settle()
    const large = records.filter((entry) => entry.event === 'send.large')
    assert.equal(large.length, 1)
    const read = records.find((entry) => entry.event === 'rpc' && entry.method === 'thread/read')
    assert.equal(large[0]!.id, read?.id)
    assert.ok(Number(large[0]!.bytes) > text.length)
    assert.equal(typeof large[0]!.flushMs, 'number')
    assert.equal(typeof large[0]!.backlog, 'number')
  } finally {
    client.close()
    await listener.close()
    await env.close()
  }
})
