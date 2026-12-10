import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  answerOf,
  type BlockInput,
  blockInput,
  bucketItems,
  processSegments,
  processTally,
  projectItem,
  projectThread,
  visibleProcessParts,
  workingShown,
} from '../src/index.mjs'
import { agyThoughtThread } from './agy-thought-fixture.mjs'
import { agentText, thread, turn } from './fixtures.mjs'

const text = (id: string, phase?: BlockInput['phase']): BlockInput => ({
  id,
  kind: 'agentMessage',
  ...(phase ? { phase } : {}),
})
const tool = (id: string): BlockInput => ({ id, kind: 'toolCall' })

function visible(items: BlockInput[], folded = true): string[] {
  const blocks = bucketItems(items)
  const segments = processSegments(blocks)
  return blocks.flatMap((block) => {
    if (block.type === 'answer') return [block.itemId]
    if (block.type !== 'process') return []
    const segment = segments.get(block.key)
    assert.ok(segment)
    return visibleProcessParts(block.parts, folded, segment.keepSteps).flatMap((part) =>
      part.type === 'steps' ? [`tools:${part.itemIds.join(',')}`] : [part.itemId],
    )
  })
}

test('Claude 式未知阶段：文字、工具、重要结论、工具、短收尾，结束后仍按原序可见', () => {
  const items = [text('start', 'unknown'), tool('one'), text('finding'), tool('two'), text('end')]
  assert.deepEqual(visible(items), ['start', 'tools:one', 'finding', 'tools:two', 'end'])
  assert.deepEqual(visible(items, false), visible(items))
})

test('Codex 式原生阶段：只隐藏 commentary 与工具，明确 final 仍显示', () => {
  const items = [text('note', 'commentary'), tool('one'), text('answer', 'final')]
  assert.deepEqual(visible(items), ['answer'])
  assert.deepEqual(visible(items, false), ['note', 'tools:one', 'answer'])
})

test('混合阶段：原生 commentary 隐藏，unknown 与 final 保留，工具摘要留在原位', () => {
  const items = [
    text('note', 'commentary'),
    tool('one'),
    text('finding', 'unknown'),
    tool('two'),
    text('note2', 'commentary'),
    text('answer', 'final'),
  ]
  assert.deepEqual(visible(items), ['tools:one', 'finding', 'tools:two', 'answer'])
  assert.deepEqual(visible(items, false), [
    'note',
    'tools:one',
    'finding',
    'tools:two',
    'note2',
    'answer',
  ])
})

test('插话切段：未知阶段正文不改变其他段的原生 commentary 折叠', () => {
  assert.deepEqual(
    visible([
      text('finding', 'unknown'),
      tool('one'),
      { id: 'user', kind: 'userMessage' },
      text('note', 'commentary'),
      tool('two'),
      text('answer', 'final'),
    ]),
    ['finding', 'tools:one', 'answer'],
  )
})

test('agy 思考受全局开关控制：默认按步骤折叠；开启后进行中按正文显示，回合结束自动收起', () => {
  const expanded = [
    'tools:t:cmd-0',
    't:thought-0',
    'tools:t:cmd-1',
    't:thought-1',
    'tools:t:cmd-2',
    't:a',
  ]
  const raw = agyThoughtThread.turns[0]?.items.find((item) => item.type === 'reasoning')
  assert.ok(raw)
  for (const harness of ['agy', 'acp', 'antigravity', 'opencode', 'codex', 'claude']) {
    const view = projectThread(agyThoughtThread, { deviceId: 'local', harness })
    const displayed = view.turns[0]
    assert.ok(displayed)
    const ordered = displayed.itemIds.map((id) => {
      const item = view.items[id]
      assert.ok(item)
      return item
    })
    const live = projectItem(raw, true, harness)

    // 默认关闭：agy 思考和其他 harness 一样归入步骤组，不计入过程说明。
    const offInputs = ordered.map((item) => blockInput(item.id, item))
    assert.deepEqual(visible(offInputs, true), ['t:a'], `${harness} 关闭时回合结束收起`)
    assert.deepEqual(
      visible(offInputs, false),
      ['tools:t:cmd-0,t:thought-0,t:cmd-1,t:thought-1,t:cmd-2', 't:a'],
      `${harness} 关闭时思考与命令合并为步骤组`,
    )
    const offTally = processTally(ordered.slice(1, -1))
    assert.equal(offTally.notes, 0, `${harness} 关闭时不计入说明`)
    assert.equal(offTally.steps, 3)
    assert.equal(workingShown(true, [live], 0), true, `${harness} 关闭时思考中仍显示正在工作`)

    // 开启开关：仅 agy 思考按过程说明展示，进行中展开，回合结束随过程自动收起。
    const on = { progressThoughts: true }
    const onInputs = ordered.map((item) => blockInput(item.id, item, on))
    assert.deepEqual(visible(onInputs, true), ['t:a'], `${harness} 开启时回合结束必须自动收起`)
    assert.deepEqual(
      visible(onInputs, false),
      harness === 'agy'
        ? expanded
        : ['tools:t:cmd-0,t:thought-0,t:cmd-1,t:thought-1,t:cmd-2', 't:a'],
      `${harness} 开启时展开顺序`,
    )
    assert.equal(
      answerOf(onInputs.slice(0, -1)),
      undefined,
      `只有思考的回合没有最终回答：${harness}`,
    )
    assert.equal(answerOf(onInputs), 't:a')
    const onTally = processTally(ordered.slice(1, -1), null, on)
    assert.equal(onTally.notes, harness === 'agy' ? 2 : 0, harness)
    assert.equal(onTally.steps, 3)
    assert.equal(
      workingShown(true, [live], 0, on),
      harness !== 'agy',
      `${harness} 开启时仅 agy 思考出字让开正在工作`,
    )
    assert.deepEqual(blockInput(live.id, live, on), {
      ...onInputs.find((item) => item.id === 't:thought-0'),
      id: live.id,
    })
  }
})

for (const harness of [
  'codex',
  'claude',
  'pi',
  'opencode',
  'dsh',
  'acp',
  'gemini',
  'antigravity',
]) {
  test(`${harness} 载入：仅 harness 原生 commentary 可用于折叠，协议数据不改`, () => {
    const message = agentText('m', '中间的重要结论', 'commentary')
    const final = agentText('f', '已完成', 'final_answer')
    const view = projectThread(thread({ id: 's', turns: [turn('t', [message, final])] }), {
      deviceId: 'local',
      harness,
    })
    const projected = view.items['t:m']
    assert.ok(projected)
    assert.equal(
      projected.kind === 'agentMessage' && projected.phase,
      harness === 'codex' ? 'commentary' : 'unknown',
    )
    assert.equal(view.items['t:f']?.kind === 'agentMessage' && view.items['t:f'].phase, 'final')
    assert.equal(message.type === 'agentMessage' && message.phase, 'commentary')
    // 条目增量与历史投影采用相同的来源判断。
    assert.deepEqual(projectItem(message, false, harness), { ...projected, id: 'm' })
    assert.equal(
      bucketItems([blockInput(projected.id, projected)])[0]?.type,
      harness === 'codex' ? 'process' : 'answer',
    )
  })
}
