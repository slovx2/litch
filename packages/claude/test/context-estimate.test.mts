import assert from 'node:assert/strict'
import test from 'node:test'
import { EXTENSION } from '../../protocol/src/device.mjs'
import {
  IDLE_COMPACT_READ,
  MANAGER_IDLE_COMPACT_EXTENSION,
} from '../../protocol/src/manager-idle-compact.mjs'
import type { RuntimeHandlers } from '../src/types.mjs'
import { type Connection, openStage, type Stage } from './fixtures/in-process.mjs'

// 压缩后的上下文占用是估计（扩展 litchContextEstimate）：压缩边界上的 postTokens 只算摘要，
// 下一次实际请求还要加上工具定义、系统提示。估计值带 litchCompactEstimate，实际请求到了去掉；
// 没声明的连接收到的形状与上游相同。数字取自两次实际观察到的时序（M3 手动压缩、M5 空闲压缩）。

const WINDOW = 1_000_000
const text = (value: string) => [{ type: 'text', text: value }]
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

async function request(handlers: RuntimeHandlers, inputTokens: number) {
  await handlers.onEvent({
    type: 'context_usage',
    usage: { input_tokens: inputTokens, output_tokens: 0 },
    contextWindow: WINDOW,
    agentToolUseId: null,
  })
}

async function withStage(name: string, run: (stage: Stage) => Promise<void>): Promise<void> {
  const stage = await openStage(name)
  try {
    await run(stage)
  } finally {
    await stage.dispose()
  }
}

/** 一个回合：模型请求一次，占用是 inputTokens */
async function turn(stage: Stage, client: Connection, threadId: string, inputTokens: number) {
  stage.script = async (_context, handlers) => {
    await handlers.onEvent({ type: 'session', claudeSessionId: 'fixture-native-session' })
    await request(handlers, inputTokens)
    await handlers.onEvent({ type: 'text_delta', delta: '好' })
    await handlers.onEvent({ type: 'completed', success: true, result: '好' })
  }
  const started = await client.request('turn/start', { threadId, input: text('继续') })
  assert.equal((await client.completed(started.turn.id)).status, 'completed')
  await settle()
}

/** 压缩回合的剧本：CLI 报压缩边界和压缩后的词元数 */
const compactTo = (postTokens: number) => async (_context: unknown, handlers: RuntimeHandlers) => {
  await handlers.onEvent({ type: 'context_compacted', messageId: 'boundary', postTokens })
  await handlers.onEvent({ type: 'completed', success: true, result: '' })
}

const usages = (connection: Connection, threadId: string, from = 0) =>
  connection.trace
    .slice(from)
    .filter(
      (message) =>
        message.method === 'thread/tokenUsage/updated' && message.params?.threadId === threadId,
    )
    .map((message) => message.params.tokenUsage)

test('CTX-EST-001（M3）：手动压缩后占用标成估计，下一次实际请求换成实际值；没声明的连接看不到标记', async () => {
  await withStage('ctx-estimate-manual', async (stage) => {
    const declared = await stage.connect('declared', {
      litchExtensions: [EXTENSION.contextEstimate],
    })
    const plain = await stage.connect('plain')
    const { thread } = await declared.request('thread/start', { cwd: stage.directory })
    await plain.request('thread/resume', { threadId: thread.id })
    await settle()
    await turn(stage, declared, thread.id, 412_300)

    const mark = { declared: declared.trace.length, plain: plain.trace.length }
    stage.script = compactTo(7_850)
    await declared.request('thread/compact/start', { threadId: thread.id })
    await declared.notification('thread/compacted', (params) => params.threadId === thread.id)
    await settle()
    const compacted = usages(declared, thread.id, mark.declared).at(-1)
    assert.equal(compacted.last.totalTokens, 7_850)
    assert.equal(compacted.litchCompactEstimate, true, '压缩后的占用是估计')
    const bare = usages(plain, thread.id, mark.plain).at(-1)
    assert.equal(bare.last.totalTokens, 7_850)
    assert.equal('litchCompactEstimate' in bare, false, '没声明的连接收到上游的形状')

    // 恢复时回放存下的用量：声明了的连接照存下的带标记，没声明的照样去掉
    const replayed = await stage.connect('replayed', {
      litchExtensions: [EXTENSION.contextEstimate],
    })
    const other = await stage.connect('other')
    await replayed.request('thread/resume', { threadId: thread.id })
    await other.request('thread/resume', { threadId: thread.id })
    await settle()
    assert.equal(usages(replayed, thread.id).at(-1)?.litchCompactEstimate, true)
    assert.equal('litchCompactEstimate' in (usages(other, thread.id).at(-1) ?? {}), false)

    const next = declared.trace.length
    await turn(stage, declared, thread.id, 150_468)
    const actual = usages(declared, thread.id, next)
    assert.equal(actual.at(-1).last.totalTokens, 150_468)
    assert.ok(
      actual.every((usage) => usage.last.totalTokens !== 150_468 || !usage.litchCompactEstimate),
      '实际请求的占用不带估计标记',
    )
    assert.equal(actual.at(-1).litchCompactEstimate, undefined)
    assert.equal(stage.store.threadUsage(thread.id)?.tokenUsage.litchCompactEstimate, undefined)
  })
})

test('CTX-EST-002（M5）：空闲压缩的探测带 usageEstimated，下一次请求后为 false', async () => {
  await withStage('ctx-estimate-idle', async (stage) => {
    const device = await stage.connect('device', {
      litchExtensions: [MANAGER_IDLE_COMPACT_EXTENSION, EXTENSION.contextEstimate],
    })
    const { thread } = await device.request('thread/start', { cwd: stage.directory })
    await turn(stage, device, thread.id, 912_891)
    const read = async () => {
      const reply = await device.raw(IDLE_COMPACT_READ, { threadId: thread.id })
      assert.ok(reply.result, JSON.stringify(reply.error))
      return reply.result
    }
    const before = await read()
    assert.equal(before.idle, true)
    assert.equal(before.usedTokens, 912_891)
    assert.equal(before.usageEstimated, false)

    stage.script = compactTo(8_697)
    const reserved = 'codex-harness-adapter:00000000-0000-4000-8000-000000000001'
    const { turnId } = await device.request('thread/compact/start', {
      threadId: thread.id,
      litchIdleCompact: before,
      litchIdleCompactTurnId: reserved,
    })
    assert.equal(turnId, reserved)
    assert.equal((await device.completed(turnId)).status, 'completed')
    await settle()
    const after = await read()
    assert.equal(after.usageTurnId, turnId)
    assert.equal(after.usedTokens, 8_697)
    assert.equal(after.usageEstimated, true, '压缩后的用量是估计')

    await turn(stage, device, thread.id, 149_759)
    const latest = await read()
    assert.equal(latest.usedTokens, 149_759)
    assert.equal(latest.usageEstimated, false)

    // CLI 在回合里自己压缩（自动压缩）走同一个标记；同一回合里随后的实际请求清掉它
    stage.script = async (_context, handlers) => {
      await handlers.onEvent({ type: 'context_compacted', messageId: 'auto', postTokens: 9_120 })
      await request(handlers, 151_004)
      await handlers.onEvent({ type: 'completed', success: true, result: '好' })
    }
    const mark = device.trace.length
    const started = await device.request('turn/start', {
      threadId: thread.id,
      input: text('下一步'),
    })
    assert.equal((await device.completed(started.turn.id)).status, 'completed')
    await settle()
    assert.deepEqual(
      usages(device, thread.id, mark).map((usage) => [
        usage.last.totalTokens,
        usage.litchCompactEstimate === true,
      ]),
      [
        [9_120, true],
        [151_004, false],
      ],
    )
  })
})
