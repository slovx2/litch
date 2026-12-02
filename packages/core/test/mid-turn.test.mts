// 插话按协议回合内的顺序识别，分段不改变回合边界。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  blockInput,
  bucketItems,
  type ItemView,
  processDuration,
  processSegments,
  processSettled,
  projectTurn,
  turnAddition,
  visibleProcessParts,
} from '../src/index.mjs'
import { agentText, turn, userText } from './fixtures.mjs'

for (const count of [0, 1, 2]) {
  test(`普通回合 ${count} 次补充：开头不标注，各段计数不串段`, () => {
    const input = [userText('u', '开头'), agentText('n0', '说明', 'commentary')]
    for (let i = 1; i <= count; i++)
      input.push(userText(`u${i}`, '补充'), agentText(`n${i}`, '说明', 'commentary'))
    input.push(agentText('a', '回答', 'final_answer'))
    const view = projectTurn(turn('t', input))
    assert.equal(turnAddition(view.turn, 't:u'), false)
    for (let i = 1; i <= count; i++) assert.equal(turnAddition(view.turn, `t:u${i}`), true)
    const blocks = bucketItems(view.items.map((item) => blockInput(item.id, item)))
    const segments = [...new Set(processSegments(blocks).values())]
    assert.deepEqual(
      segments.map((s) => s.itemIds),
      Array.from({ length: count + 1 }, (_, i) => [`t:n${i}`]),
    )
  })
}

test('后台自发回合的第一条用户消息也是补充，只有一个真实回合', () => {
  for (const before of [[], [agentText('n', '后台检查', 'commentary')]]) {
    const view = projectTurn({
      ...turn('t', [
        ...before,
        userText('u', '为什么又倒了'),
        agentText('a', '有防御', 'final_answer'),
      ]),
      litchOrigin: 'backgroundTask',
    } as never)
    assert.equal(view.turn.origin, 'backgroundTask')
    assert.equal(turnAddition(view.turn, 't:u'), true)
  }
})

test('补充后没有最终回答：保持回合和条目顺序，结束后不自动收起', () => {
  const view = projectTurn(
    turn('t', [
      userText('u', '开头'),
      agentText('n', '说明', 'commentary'),
      userText('added', '补充'),
      agentText('last', '检查尚未完成', 'commentary'),
    ]),
  )
  assert.deepEqual(view.turn.itemIds, ['t:u', 't:n', 't:added', 't:last'])
  assert.equal(turnAddition(view.turn, 't:added'), true)
  const blocks = bucketItems(view.items.map((item) => blockInput(item.id, item)))
  assert.equal(
    blocks.some((block) => block.type === 'answer'),
    false,
  )
  assert.equal(processSettled(view.turn.status, []), false)
  assert.equal(new Set(processSegments(blocks).values()).size, 2)
})

test('目标续跑只隐藏开头的代发输入，真实补充保留', () => {
  const view = projectTurn({
    ...turn('t', [
      userText('start', '继续目标'),
      userText('u', '补充约束'),
      agentText('a', '回答'),
    ]),
    litchOrigin: 'goal',
  } as never)
  assert.deepEqual(view.turn.itemIds, ['t:u', 't:a'])
  assert.equal(view.turn.hiddenInputId, 'start')
  assert.equal(turnAddition(view.turn, 't:u'), true)
})

test('待办等外露块不拆摘要；只有用户条目划分各段', () => {
  const blocks = bucketItems([
    { id: 'a', kind: 'reasoning' },
    { id: 'todo', kind: 'todo' },
    { id: 'b', kind: 'command' },
    { id: 'u', kind: 'userMessage' },
    { id: 'c', kind: 'command' },
  ])
  const segments = processSegments(blocks)
  assert.equal(segments.get('a'), segments.get('b'))
  assert.deepEqual(segments.get('a')?.itemIds, ['a', 'b'])
  assert.deepEqual(segments.get('c')?.itemIds, ['c'])
})

test('长回合多次插话和压缩：已结束段独立收起，最后一段和压缩后新增条目仍在原位', () => {
  const view = projectTurn(
    turn('t', [
      userText('u', '开始'),
      agentText('n0', '说明', 'commentary'),
      agentText('a0', '阶段回答', 'final_answer'),
      userText('u1', '经理插话'),
      agentText('n1', '下一阶段', 'commentary'),
      agentText('a1', '阶段回答', 'final_answer'),
      userText('u2', '父会话插话'),
      agentText('n2', '继续工作', 'commentary'),
      { id: 'compact', type: 'contextCompaction' },
      agentText('n3', '压缩后继续工作', 'commentary'),
    ]),
  )
  const blocks = bucketItems(
    view.items.map((item) => blockInput(item.id, item)),
    { turnRunning: true },
  )
  const segments = processSegments(blocks)
  const all = [...new Set(segments.values())]
  assert.deepEqual(
    all.map((segment) => segment.closed),
    [true, true, false],
  )
  assert.deepEqual(
    all.map((segment) => segment.answerIds),
    [['t:a0'], ['t:a1'], []],
  )
  assert.equal(segments.get('t:n2'), segments.get('t:n3'), '压缩本身不结束过程段')
  assert.deepEqual(
    blocks.slice(-3).map((block) => block.type),
    ['process', 'compaction', 'process'],
  )
  assert.deepEqual(
    all.map((segment) =>
      processSettled(
        'running',
        view.items.filter((item) => segment.answerIds.includes(item.id)),
        {
          closed: segment.closed,
          items: view.items.filter((item) => segment.itemIds.includes(item.id)),
        },
      ),
    ),
    [true, true, false],
  )
})

test('分段耗时要求该段所有条目的完整时间，历史缺时间不编造；无补充仍用总时长', () => {
  const view = projectTurn(turn('t', [agentText('n', '说明', 'commentary')]))
  view.turn.durationMs = 196000
  assert.equal(processDuration(view.turn, view.items, false), 196000)
  assert.equal(processDuration(view.turn, view.items, true), null)
  view.items[0]!.span = { from: 1000, to: 6000 }
  assert.equal(processDuration(view.turn, view.items, true), 5000)
  view.items[0]!.span.to = null
  assert.equal(processDuration(view.turn, view.items, true), null)
})

test('用户发起的回合中途插进来的系统消息不切开过程：按时间排在过程里，整个回合一段过程', () => {
  const items: ItemView[] = [
    { id: 'u', kind: 'userMessage', text: '查一下', attachments: [] },
    { id: 'n1', kind: 'agentMessage', text: '先看日志', phase: 'commentary', status: 'completed' },
    {
      id: 'r',
      kind: 'userMessage',
      text: '',
      attachments: [],
      event: {
        kind: 'notes',
        notes: [{ threadId: 'c', title: '子会话', status: 'completed', excerpt: '做完了' }],
      },
    },
    {
      id: 'bg',
      kind: 'userMessage',
      text: '',
      attachments: [],
      event: { kind: 'background-completed', notes: [] },
    },
    { id: 'n2', kind: 'agentMessage', text: '再看回报', phase: 'commentary', status: 'completed' },
    { id: 'a', kind: 'agentMessage', text: '结论', phase: 'final', status: 'completed' },
  ]
  const blocks = bucketItems(items.map((item) => blockInput(item.id, item)))
  assert.deepEqual(
    blocks.map((block) => block.type),
    ['user', 'process', 'answer'],
  )
  const process = blocks[1]
  assert.equal(process?.type, 'process')
  if (process?.type === 'process')
    assert.deepEqual(process.parts, [
      { type: 'note', itemId: 'n1' },
      { type: 'message', itemId: 'r' },
      { type: 'message', itemId: 'bg' },
      { type: 'note', itemId: 'n2' },
    ])
  const segments = [...new Set(processSegments(blocks).values())]
  assert.equal(segments.length, 1)
  assert.deepEqual(segments[0]?.itemIds, ['n1', 'r', 'bg', 'n2'])
  // 收起时插进来的消息跟着收；用户自己插的话照旧切开
  assert.deepEqual(
    visibleProcessParts(process?.type === 'process' ? process.parts : [], true, false),
    [],
  )
  const steered = bucketItems(
    [
      ...items.slice(0, 2),
      { id: 'u2', kind: 'userMessage', text: '补充', attachments: [] } as ItemView,
      ...items.slice(4),
    ].map((item) => blockInput(item.id, item)),
  )
  assert.equal(new Set(processSegments(steered).values()).size, 2)
})
