// 系统回合的收起块在手机上的行（src/core/rows.ts，规矩在核心的 systemRuns）：每个系统回合一行标题、下面露它的结尾文字，
// 回合之间一律切开，回合里的系统消息不切块；正在跑的回合照常画，点标题行开合。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RowBuilder } from '../src/core/rows.ts'
import { experiment } from '../src/experiment.ts'

experiment.seal = 300

const user = (id, text = '用户的话') => ({ id, kind: 'userMessage', text, attachments: [] })
const report = (id) => ({
  id,
  kind: 'userMessage',
  text: '',
  attachments: [],
  event: {
    kind: 'notes',
    notes: [{ threadId: 'child', title: '子会话', status: 'completed', excerpt: '做完了' }],
  },
})
const read = (id) => ({
  id,
  kind: 'toolCall',
  source: 'litch_sessions',
  tool: 'read',
  input: [],
  output: [],
  error: null,
  durationMs: 10,
  status: 'completed',
})
const answer = (id) => ({
  id,
  kind: 'agentMessage',
  text: '写给用户的话',
  phase: 'unknown',
  status: 'completed',
})

function viewOf(turns) {
  const items = {}
  return {
    forkedFrom: null,
    can: { finalOnStart: false },
    agents: [],
    proposals: [],
    requests: [],
    turns: turns.map(([id, list, status = 'completed']) => {
      for (const item of list) items[item.id] = item
      return {
        id,
        status,
        itemIds: list.map((item) => item.id),
        startedAt: null,
        durationMs: 1000,
        error: null,
      }
    }),
    items,
  }
}

/** 行的种类和所属回合，标题行写成 run */
const shape = (rows) =>
  rows.map((row) => (row.key.endsWith(':run') ? `run:${row.turnId}` : `${row.type}:${row.turnId}`))

test('连续几条回报：每个回合各一行标题，收着时不画系统消息、过程和回合尾；点开只开自己那一块', () => {
  const view = viewOf([
    ['r1', [report('r1-u'), read('r1-c')]],
    ['r2', [report('r2-u'), read('r2-c1'), read('r2-c2')]],
    ['r3', [report('r3-u'), read('r3-c')]],
  ])
  const builder = new RowBuilder()
  const rows = builder.build(view, 'all')
  assert.deepEqual(shape(rows), ['run:r1', 'run:r2', 'run:r3'])
  const head = rows[1]
  assert.equal(head.type, 'process')
  assert.equal(head.steps, 2)
  assert.equal(head.durationMs, 1000)
  assert.deepEqual(head.messages, [{ kind: 'report', n: 1 }])
  assert.equal(head.expanded, false)
  // 点开 r2：只摊开它自己的回报、过程和回合尾
  builder.toggle('r2:run', 'r2')
  const open = builder.build(view, new Set(['r2']))
  assert.equal(open[1].expanded, true)
  assert.deepEqual(shape(open), ['run:r1', 'run:r2', 'event:r2', 'group:r2', 'status:r2', 'run:r3'])
  builder.toggle('r2:run', 'r2')
  assert.deepEqual(shape(builder.build(view, new Set(['r2']))), ['run:r1', 'run:r2', 'run:r3'])
})

const peer = (id) => ({
  id,
  kind: 'userMessage',
  text: '对方发来的话',
  attachments: [],
  peer: { name: '别的会话', session: null, bypass: false },
})
const wrapUp = (id) => ({ ...read(id), tool: 'wrap_up', wrapUp: { suggestions: [] } })
/** Claude 经理的事件回合（形状照真实经理会话，内容虚构）：消息 → 工具 →（中途一段话 → 工具）→ 空收尾 → 结尾一段话 */
const claudeEvent = (id, mid = false) => [
  id,
  [
    id.startsWith('p') ? peer(`${id}-u`) : report(`${id}-u`),
    read(`${id}-read`),
    ...(mid ? [answer(`${id}-mid`), read(`${id}-start`)] : []),
    read(`${id}-send`),
    wrapUp(`${id}-wrap`),
    answer(`${id}-end`),
  ],
]

test('Claude 经理连续 5 个带结尾文字的事件回合：每个回合一行标题，露各自的结尾文字和状态行', () => {
  const view = viewOf([
    claudeEvent('e1'),
    claudeEvent('p2'),
    claudeEvent('e3', true),
    claudeEvent('e4'),
    claudeEvent('p5'),
  ])
  const builder = new RowBuilder()
  const rows = builder.build(view, 'all')
  assert.deepEqual(
    shape(rows),
    ['e1', 'p2', 'e3', 'e4', 'p5'].flatMap((id) => [`run:${id}`, `md:${id}`, `status:${id}`]),
  )
  assert.deepEqual(rows[3].messages, [{ kind: 'message', n: 1 }])
  // 读会话、派线、发消息三步（空收尾不算）
  assert.equal(rows[6].steps, 3)
  assert.equal(rows[7].itemId, 'e3-end')
  // 展开 e3：它的消息、过程、中途文字、结尾文字和状态行按时间排，别的回合不动
  builder.toggle('e3:run', 'e3')
  const open = shape(builder.build(view, new Set(['e3'])))
  assert.deepEqual(
    open.filter((entry) => entry.endsWith(':e3')),
    ['run:e3', 'event:e3', 'group:e3', 'md:e3', 'group:e3', 'md:e3', 'status:e3'],
  )
  assert.deepEqual(
    open.filter((entry) => entry.endsWith(':e4')),
    ['run:e4', 'md:e4', 'status:e4'],
  )
})

test('中间夹着用户的话：用户的回合照常画；没写字的系统回合只有标题行，不借别的回合的文字', () => {
  const view = viewOf([
    ['r1', [report('r1-u'), read('r1-c')]],
    ['u1', [user('u1-u'), read('u1-c'), answer('u1-a')]],
    ['r2', [report('r2-u'), read('r2-c'), answer('r2-a')]],
    ['r3', [report('r3-u'), read('r3-c')]],
  ])
  const rows = new RowBuilder().build(view, 'all')
  assert.deepEqual(shape(rows), [
    'run:r1',
    'user:u1',
    'process:u1',
    'group:u1',
    'md:u1',
    'status:u1',
    'run:r2',
    'md:r2',
    'status:r2',
    'run:r3',
  ])
})

test('正在跑的系统回合照常实时画；结束后自成一块，不并进前面的块', () => {
  const builder = new RowBuilder()
  const running = viewOf([
    ['r1', [report('r1-u'), read('r1-c')]],
    ['r2', [report('r2-u'), read('r2-c')], 'running'],
  ])
  const live = builder.build(running, 'all')
  assert.deepEqual(shape(live), ['run:r1', 'event:r2', 'group:r2', 'status:r2'])
  const done = viewOf([
    ['r1', [report('r1-u'), read('r1-c')]],
    ['r2', [report('r2-u'), read('r2-c')]],
  ])
  const rows = builder.build(done, new Set(['r2']))
  assert.deepEqual(shape(rows), ['run:r1', 'run:r2'])
  assert.deepEqual(rows[0].messages, [{ kind: 'report', n: 1 }])
  assert.deepEqual(rows[1].messages, [{ kind: 'report', n: 1 }])
})

const scheduled = (id) => ({
  id,
  kind: 'userMessage',
  text: '巡检',
  attachments: [],
  system: { kind: 'scheduledTask', task: '巡检', manual: false, prompt: '巡检' },
})
const finished = (id) => ({
  id,
  kind: 'userMessage',
  text: '',
  attachments: [],
  event: { kind: 'background-completed', notes: [] },
})

test('后台任务结束、定时任务一个接一个开的回合：每个回合一块一段结尾；回合里插进来的系统消息不切块', () => {
  // 形状照一个真实 Claude 会话（内容虚构）：后台任务结束开的回合没有开场消息，和定时任务开的回合交替
  const view = viewOf([
    ['b1', [read('b1-c'), answer('b1-mid'), read('b1-x'), answer('b1-end')]],
    ['s1', [scheduled('s1-u'), read('s1-c'), wrapUp('s1-wrap'), answer('s1-end')]],
    ['b2', [read('b2-c'), answer('b2-end')]],
    ['s2', [scheduled('s2-u'), read('s2-c'), answer('s2-mid'), finished('s2-bg'), read('s2-d')]],
  ])
  for (const id of ['b1', 'b2']) view.turns.find((turn) => turn.id === id).origin = 'backgroundTask'
  view.items['s2-end'] = answer('s2-end')
  view.turns[3].itemIds.push('s2-end')
  const builder = new RowBuilder()
  const rows = builder.build(view, 'all')
  assert.deepEqual(
    shape(rows),
    ['b1', 's1', 'b2', 's2'].flatMap((id) => [`run:${id}`, `md:${id}`, `status:${id}`]),
  )
  assert.deepEqual(
    rows.filter((row) => row.type === 'md').map((row) => row.itemId),
    ['b1-end', 's1-end', 'b2-end', 's2-end'],
  )
  assert.deepEqual(rows[0].messages, [{ kind: 'background', n: 1 }])
  // s2 跑着时插进来的后台任务结束：和开场的定时任务算在同一块里
  assert.deepEqual(rows[9].messages, [
    { kind: 'schedule', n: 1 },
    { kind: 'background', n: 1 },
  ])
  builder.toggle('s2:run', 's2')
  const open = shape(builder.build(view, new Set(['s2'])))
  assert.equal(open.filter((entry) => entry === 'run:s2').length, 1)
  assert.equal(open.filter((entry) => entry.startsWith('process:')).length, 0)
})

test('用户发起的回合中途插进来的系统消息：不切开过程，只有一行“已处理”，展开后按时间排在过程里', () => {
  const view = viewOf([
    [
      'u1',
      [
        user('u1-u'),
        read('u1-c1'),
        report('u1-r'),
        finished('u1-bg'),
        read('u1-c2'),
        answer('u1-a'),
      ],
    ],
  ])
  const builder = new RowBuilder()
  const rows = builder.build(view, 'all')
  // 收着：一行“已处理”，插进来的消息跟着收起（Claude 分不清阶段的回答下，步骤组仍各自一行汇总）
  assert.deepEqual(
    shape(rows).filter((entry) => entry !== 'group:u1'),
    ['user:u1', 'process:u1', 'md:u1', 'status:u1'],
  )
  assert.equal(rows[1].expanded, false)
  assert.deepEqual(rows[1].messages, [
    { kind: 'report', n: 1 },
    { kind: 'background', n: 1 },
  ])
  builder.toggle('u1:process', 'u1')
  const open = shape(builder.build(view, new Set(['u1'])))
  assert.equal(open.filter((entry) => entry === 'process:u1').length, 1)
  assert.deepEqual(open.slice(0, 2), ['user:u1', 'process:u1'])
  // 回报和后台任务结束排在两组步骤之间，回答在过程后面
  const first = open.indexOf('event:u1')
  assert.ok(first > open.indexOf('group:u1'))
  assert.equal(open.filter((entry) => entry === 'event:u1').length, 2)
  assert.ok(open.lastIndexOf('group:u1') > first)
  assert.ok(open.indexOf('md:u1') > open.lastIndexOf('group:u1'))
  // 用户本人插的话照旧切开
  const steered = viewOf([
    ['u2', [user('u2-u'), read('u2-c1'), user('u2-add', '补充'), read('u2-c2'), answer('u2-a')]],
  ])
  const split = shape(new RowBuilder().build(steered, 'all'))
  assert.equal(split.filter((entry) => entry === 'process:u2').length, 2)
})
