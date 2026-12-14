// 对话区的过程：一个回合分成用户消息、过程（说明段、步骤组、子代理那一行）、最终回答；
// 步骤组的汇总；整段过程什么时候收起来。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  answerOf,
  bucketItems,
  type CommandItem,
  type FileChangeItem,
  type ItemView,
  processFolded,
  processSettled,
  processTally,
  projectItem,
  spanFrom,
  spanOp,
  stepKindOf,
  stepsTally,
  type ToolCallItem,
  thoughtShown,
  toolKind,
  workingShown,
} from '../src/index.mjs'
import { emptyReasoning } from './empty-reasoning-fixture.mjs'

test('Codex 原生空摘要推理：开始、完成及空白增量都不产生空过程步骤，文字到达后恢复显示', () => {
  for (const streaming of [false, true]) {
    const item = projectItem(emptyReasoning, streaming)
    assert.equal(item.kind, 'reasoning')
    assert.equal(thoughtShown(item), false)
    assert.equal(stepsTally([item]).thoughts, 0)
    assert.equal(workingShown(true, [item], 0), true, '空推理由回合工作状态表示')
    const compact = projectItem({ type: 'contextCompaction', id: 'compact' }, true)
    assert.equal(workingShown(true, [item, compact], 0), false, '压缩有自己的状态行')
    if (item.kind !== 'reasoning') throw new Error('应投影成推理')
    assert.equal(thoughtShown({ ...item, text: '\n \t\n' }), false)
    assert.equal(thoughtShown({ ...item, text: '\n检查虚构项目\n' }), true)
  }
})

test('分块：说明把工具调用切成几组，final 留在过程之外', () => {
  const blocks = bucketItems([
    { id: 'u', kind: 'userMessage' },
    { id: 'n1', kind: 'agentMessage', phase: 'commentary' },
    { id: 'r', kind: 'reasoning' },
    { id: 'c1', kind: 'command' },
    { id: 'n2', kind: 'agentMessage', phase: 'commentary' },
    { id: 'f', kind: 'fileChange' },
    { id: 'c2', kind: 'command' },
    { id: 'a', kind: 'agentMessage', phase: 'final' },
  ])
  assert.deepEqual(blocks, [
    { type: 'user', itemId: 'u' },
    {
      type: 'process',
      key: 'n1',
      parts: [
        { type: 'note', itemId: 'n1' },
        { type: 'steps', key: 'r', itemIds: ['r', 'c1'] },
        { type: 'note', itemId: 'n2' },
        { type: 'steps', key: 'f', itemIds: ['f', 'c2'] },
      ],
    },
    { type: 'answer', itemId: 'a' },
  ])
})

test('同回合先给调研结论再回复插入消息：两段 final 都留在折叠区外', () => {
  const blocks = bucketItems([
    { id: 'question', kind: 'userMessage' },
    { id: 'progress', kind: 'agentMessage', phase: 'commentary' },
    { id: 'research', kind: 'toolCall' },
    { id: 'conclusion', kind: 'agentMessage', phase: 'final' },
    { id: 'parent-message', kind: 'userMessage' },
    { id: 'reply-tool', kind: 'toolCall' },
    { id: 'acknowledgement', kind: 'agentMessage', phase: 'final' },
  ])
  assert.deepEqual(
    blocks.filter((block) => block.type === 'answer'),
    [
      { type: 'answer', itemId: 'conclusion' },
      { type: 'answer', itemId: 'acknowledgement' },
    ],
  )
  assert.deepEqual(
    blocks.filter((block) => block.type === 'process'),
    [
      {
        type: 'process',
        key: 'progress',
        parts: [
          { type: 'note', itemId: 'progress' },
          { type: 'steps', key: 'research', itemIds: ['research'] },
        ],
      },
      {
        type: 'process',
        key: 'reply-tool',
        parts: [{ type: 'steps', key: 'reply-tool', itemIds: ['reply-tool'] }],
      },
    ],
  )
})

test('没有新增用户消息时，多段 final 也保留；工具和过程说明仍可折叠', () => {
  const blocks = bucketItems(
    [
      { id: 'first', kind: 'agentMessage', phase: 'final' },
      { id: 'tool', kind: 'toolCall' },
      { id: 'progress', kind: 'agentMessage', phase: 'commentary' },
      { id: 'second', kind: 'agentMessage', phase: 'final' },
    ],
    { turnRunning: true },
  )
  assert.deepEqual(
    blocks.map((block) => block.type),
    ['answer', 'process', 'answer'],
  )
})

test('分块：计划、待办、派出的子会话露在外面，把过程分成几段；子代理那一行排在过程里', () => {
  assert.deepEqual(
    bucketItems([
      { id: 'u', kind: 'userMessage' },
      { id: 'c1', kind: 'command' },
      { id: 'd', kind: 'todo' },
      { id: 'c2', kind: 'command' },
      { id: 'sa', kind: 'toolCall', card: 'inline' },
      { id: 'w', kind: 'toolCall' },
      { id: 's', kind: 'toolCall', card: 'outside' },
      { id: 'p', kind: 'plan' },
      { id: 'a', kind: 'agentMessage', phase: 'final' },
      { id: 'q', kind: 'toolCall', quiet: true },
    ]),
    [
      { type: 'user', itemId: 'u' },
      { type: 'process', key: 'c1', parts: [{ type: 'steps', key: 'c1', itemIds: ['c1'] }] },
      { type: 'todo', itemId: 'd' },
      {
        type: 'process',
        key: 'c2',
        parts: [
          { type: 'steps', key: 'c2', itemIds: ['c2'] },
          { type: 'card', itemId: 'sa' },
          { type: 'steps', key: 'w', itemIds: ['w'] },
        ],
      },
      { type: 'card', itemId: 's' },
      { type: 'plan', itemId: 'p' },
      { type: 'answer', itemId: 'a' },
    ],
  )
})

test('分块：组里再来条目，组和过程的标识都不变', () => {
  const before = bucketItems([{ id: 'r', kind: 'reasoning' }])
  const after = bucketItems([
    { id: 'r', kind: 'reasoning' },
    { id: 'c', kind: 'command' },
  ])
  assert.deepEqual(before, [
    { type: 'process', key: 'r', parts: [{ type: 'steps', key: 'r', itemIds: ['r'] }] },
  ])
  assert.deepEqual(after, [
    { type: 'process', key: 'r', parts: [{ type: 'steps', key: 'r', itemIds: ['r', 'c'] }] },
  ])
})

test('分块：只有提示的回合，提示直接露在外面；提示夹在别的条目中间时进步骤组', () => {
  assert.deepEqual(
    bucketItems([
      { id: 'n', kind: 'notice' },
      { id: 'w', kind: 'toolCall', quiet: true },
    ]),
    [{ type: 'notes', key: 'n', itemIds: ['n'] }],
  )
  assert.deepEqual(
    bucketItems([
      { id: 'u', kind: 'userMessage' },
      { id: 'n', kind: 'notice' },
    ]),
    [
      { type: 'user', itemId: 'u' },
      { type: 'process', key: 'n', parts: [{ type: 'steps', key: 'n', itemIds: ['n'] }] },
    ],
  )
})

test('最终回答的认定：有 final 取最后一条 final；分不清阶段的取最后一条助手消息；最后是说明就没有', () => {
  assert.equal(
    answerOf([
      { id: 'f1', kind: 'agentMessage', phase: 'final' },
      { id: 'c', kind: 'agentMessage', phase: 'commentary' },
      { id: 'f2', kind: 'agentMessage', phase: 'final' },
      { id: 'x', kind: 'agentMessage', phase: 'commentary' },
    ]),
    'f2',
  )
  assert.equal(
    answerOf([
      { id: 'u1', kind: 'agentMessage', phase: 'unknown' },
      { id: 't', kind: 'toolCall' },
      { id: 'u2', kind: 'agentMessage', phase: 'unknown' },
    ]),
    'u2',
  )
  assert.equal(
    answerOf([
      { id: 'u1', kind: 'agentMessage', phase: 'unknown' },
      { id: 'c', kind: 'agentMessage', phase: 'commentary' },
    ]),
    undefined,
  )
  assert.equal(answerOf([{ id: 'c', kind: 'command' }]), undefined)
  // 分不清阶段的：每条都留在原位，不靠最后一条推断前面的文字是过程
  assert.deepEqual(
    bucketItems([
      { id: 'u', kind: 'userMessage' },
      { id: 'm1', kind: 'agentMessage', phase: 'unknown' },
      { id: 't', kind: 'toolCall' },
      { id: 'm2', kind: 'agentMessage', phase: 'unknown' },
    ]),
    [
      { type: 'user', itemId: 'u' },
      { type: 'answer', itemId: 'm1', unphased: true },
      {
        type: 'process',
        key: 't',
        parts: [{ type: 'steps', key: 't', itemIds: ['t'] }],
      },
      { type: 'answer', itemId: 'm2', unphased: true },
    ],
  )
  // 中断了的回合：只有说明，没有最终回答，都在过程里
  assert.deepEqual(
    bucketItems([
      { id: 'u', kind: 'userMessage' },
      { id: 'm', kind: 'agentMessage', phase: 'commentary' },
    ]),
    [
      { type: 'user', itemId: 'u' },
      { type: 'process', key: 'm', parts: [{ type: 'note', itemId: 'm' }] },
    ],
  )
})

test('分块：旧顺序“长回答 → 空收尾 → 一句短话”，长回答连同短话都按回答画', () => {
  // 纯聊天：Claude 入口把短话标 final、长回答标 commentary
  assert.deepEqual(
    bucketItems([
      { id: 'u', kind: 'userMessage' },
      { id: 'long', kind: 'agentMessage', phase: 'commentary' },
      { id: 'w', kind: 'toolCall', quiet: true },
      { id: 'short', kind: 'agentMessage', phase: 'final' },
    ]),
    [
      { type: 'user', itemId: 'u' },
      { type: 'answer', itemId: 'long' },
      { type: 'answer', itemId: 'short' },
    ],
  )
  // 干过活的：前面的工具和说明照旧进过程；连调两次空收尾也一样
  assert.deepEqual(
    bucketItems([
      { id: 'u', kind: 'userMessage' },
      { id: 'm', kind: 'agentMessage', phase: 'commentary' },
      { id: 'c', kind: 'command' },
      { id: 'long', kind: 'agentMessage', phase: 'commentary' },
      { id: 'w1', kind: 'toolCall', quiet: true },
      { id: 'w2', kind: 'toolCall', quiet: true },
      { id: 'short', kind: 'agentMessage', phase: 'final' },
    ]),
    [
      { type: 'user', itemId: 'u' },
      {
        type: 'process',
        key: 'm',
        parts: [
          { type: 'note', itemId: 'm' },
          { type: 'steps', key: 'c', itemIds: ['c'] },
        ],
      },
      { type: 'answer', itemId: 'long' },
      { type: 'answer', itemId: 'short' },
    ],
  )
  // 短话还没来时长回答已经按回答画，短话来了不改画法
  assert.deepEqual(
    bucketItems([
      { id: 'u', kind: 'userMessage' },
      { id: 'long', kind: 'agentMessage', phase: 'commentary' },
      { id: 'w', kind: 'toolCall', quiet: true },
    ]),
    [
      { type: 'user', itemId: 'u' },
      { type: 'answer', itemId: 'long' },
    ],
  )
})

test('分块：新顺序“干活 → 空收尾 → 完整回答”照旧；收尾后又干活、带建议的收尾、带题消息不受空收尾影响', () => {
  assert.deepEqual(
    bucketItems([
      { id: 'u', kind: 'userMessage' },
      { id: 'c', kind: 'command' },
      { id: 'w', kind: 'toolCall', quiet: true },
      { id: 'a', kind: 'agentMessage', phase: 'final' },
    ]),
    [
      { type: 'user', itemId: 'u' },
      { type: 'process', key: 'c', parts: [{ type: 'steps', key: 'c', itemIds: ['c'] }] },
      { type: 'answer', itemId: 'a' },
    ],
  )
  // 空收尾之后又调了工具：收尾前那条还是说明
  assert.deepEqual(
    bucketItems([
      { id: 'u', kind: 'userMessage' },
      { id: 'm', kind: 'agentMessage', phase: 'commentary' },
      { id: 'w', kind: 'toolCall', quiet: true },
      { id: 'c', kind: 'command' },
      { id: 'a', kind: 'agentMessage', phase: 'final' },
    ]),
    [
      { type: 'user', itemId: 'u' },
      {
        type: 'process',
        key: 'm',
        parts: [
          { type: 'note', itemId: 'm' },
          { type: 'steps', key: 'c', itemIds: ['c'] },
        ],
      },
      { type: 'answer', itemId: 'a' },
    ],
  )
  // 带建议的收尾是卡片，不是空收尾：前面那条照旧是说明
  assert.deepEqual(
    bucketItems([
      { id: 'u', kind: 'userMessage' },
      { id: 'm', kind: 'agentMessage', phase: 'commentary' },
      { id: 'w', kind: 'toolCall', card: 'outside' },
      { id: 'a', kind: 'agentMessage', phase: 'final' },
    ]),
    [
      { type: 'user', itemId: 'u' },
      { type: 'process', key: 'm', parts: [{ type: 'note', itemId: 'm' }] },
      { type: 'card', itemId: 'w' },
      { type: 'answer', itemId: 'a' },
    ],
  )
  // 空收尾前是带题的消息、子代理那一行：不算回答
  assert.deepEqual(
    bucketItems([
      { id: 'u', kind: 'userMessage' },
      { id: 'q', kind: 'agentMessage', phase: 'commentary', card: 'outside' },
      { id: 'sa', kind: 'toolCall', card: 'inline' },
      { id: 'w', kind: 'toolCall', quiet: true },
      { id: 'a', kind: 'agentMessage', phase: 'final' },
    ]),
    [
      { type: 'user', itemId: 'u' },
      { type: 'card', itemId: 'q' },
      { type: 'process', key: 'sa', parts: [{ type: 'card', itemId: 'sa' }] },
      { type: 'answer', itemId: 'a' },
    ],
  )
  // 提醒收尾的回合对用户透明：补调的是空收尾，什么都不画（不认最终回答）
  assert.deepEqual(
    bucketItems([
      { id: 'u', kind: 'userMessage', remind: true },
      { id: 'm', kind: 'agentMessage', phase: 'commentary' },
      { id: 'w', kind: 'toolCall', quiet: true },
      { id: 'a', kind: 'agentMessage', phase: 'final' },
    ]),
    [],
  )
})

test('过程告一段落：运行中的最后一段始终展开，较早段需自身结束；被打断的、没回答的不算', () => {
  const answer = (phase: string, status: string) => [
    { kind: 'agentMessage' as const, phase, status },
  ]
  assert.equal(processSettled('completed', answer('unknown', 'completed')), true)
  assert.equal(processSettled('failed', answer('final', 'completed')), true)
  // 照 Codex 桌面端：收起来只剩一行，停下来以后要看的过程、写了一半的回答都藏进去了
  assert.equal(processSettled('interrupted', answer('final', 'completed')), false, '被打断的')
  assert.equal(processSettled('interrupted', []), false)
  assert.equal(processSettled('completed', []), false, '没有最终回答的')
  assert.equal(processSettled('failed', []), false)
  assert.equal(processSettled('running', []), false)
  assert.equal(processSettled('running', answer('final', 'completed')), false)
  assert.equal(
    processSettled('running', answer('final', 'inProgress')),
    false,
    '刚开始就自称最终回答的不算',
  )
  assert.equal(processSettled('running', answer('unknown', 'completed')), false)
  const closed = { closed: true, items: [command('c')] }
  assert.equal(processSettled('running', answer('final', 'completed'), closed), true)
  assert.equal(processSettled('running', answer('final', 'inProgress'), closed), false)
  assert.equal(
    processSettled(
      'running',
      [...answer('final', 'completed'), ...answer('final', 'inProgress')],
      closed,
    ),
    false,
    '较早的 final 不能盖过本段仍在写的另一条回答',
  )
  assert.equal(processSettled('running', answer('unknown', 'completed'), closed), false)
  assert.equal(processSettled('running', [], closed), false)
  assert.equal(
    processSettled('running', answer('final', 'completed'), {
      closed: true,
      items: [command('c', { status: 'inProgress' })],
    }),
    false,
    '插话抵达时前面的工具还没结束，不提前折叠',
  )
})

test('整段过程收不收：告一段落了才收；手动展开过、子代理没做完都不收', () => {
  assert.equal(processFolded(true, false, false), true)
  assert.equal(processFolded(false, false, false), false)
  assert.equal(processFolded(true, true, false), false, '手动展开过')
  assert.equal(processFolded(true, false, true), false, '还有子代理在跑')
})

// ---------- 汇总 ----------

const command = (id: string, fields: Partial<CommandItem> = {}): CommandItem => ({
  id,
  kind: 'command',
  command: 'ls',
  cwd: '/w',
  output: '',
  elided: null,
  exitCode: 0,
  durationMs: 1000,
  startedAt: null,
  status: 'completed',
  ...fields,
})

const tool = (id: string, name: string, fields: Partial<ToolCallItem> = {}): ToolCallItem => ({
  id,
  kind: 'toolCall',
  source: 'claude-code',
  tool: name,
  input: [],
  output: [],
  error: null,
  durationMs: null,
  status: 'completed',
  ...fields,
})

const change = (
  id: string,
  entries: {
    path: string
    change: 'add' | 'update' | 'delete'
    added?: number
    removed?: number
  }[],
  status: FileChangeItem['status'] = 'completed',
): FileChangeItem => ({
  id,
  kind: 'fileChange',
  status,
  changes: entries.map((entry) => ({
    path: entry.path,
    change: entry.change,
    movedTo: null,
    added: entry.added ?? 0,
    removed: entry.removed ?? 0,
    diff: '',
    diffKind: 'patch',
    elided: null,
  })),
})

const thought = (id: string, text = '想想看'): ItemView => ({
  id,
  kind: 'reasoning',
  text,
  status: 'completed',
})

test('工具名认成哪种动作：各家的读、搜、列目录、看网页，别的是调用工具', () => {
  assert.equal(toolKind('Read src/a.ts'), 'read')
  assert.equal(toolKind('Read zh-CN-hconfig.ts #L1-297'), 'read')
  assert.equal(toolKind('read'), 'read')
  assert.equal(toolKind('Grep foo (src)'), 'search')
  assert.equal(toolKind('Glob **/*.ts'), 'search')
  assert.equal(toolKind('ls'), 'list')
  assert.equal(toolKind('WebFetch'), 'web')
  assert.equal(toolKind('search_web'), 'web')
  assert.equal(toolKind('browser_click'), 'tool')
  assert.equal(toolKind({ key: 'collab.wait' } as never), 'tool')
  // 会话工具的 read、list 读的是会话；同名的机器工具读的是文件
  assert.equal(stepKindOf(tool('s', 'read', { source: 'litch_sessions' })), 'tool')
  assert.equal(stepKindOf(tool('s', 'list', { source: 'litch_sessions' })), 'tool')
  assert.equal(stepKindOf(tool('m', 'read_file', { source: 'litch_machine' })), 'read')
  assert.equal(stepKindOf(tool('a', 'Read zh-CN-hconfig.ts #L1-297', { source: 'agy' })), 'read')
})

test('汇总：动作按先后排、带个数；同一个文件改几次算一个；思考不计入；用时是第一条开始到最后一条结束', () => {
  const tally = stepsTally([
    { ...thought('r'), span: { from: 1000, to: 4000 } },
    tool('t1', 'Read a.ts'),
    tool('t2', 'Read b.ts'),
    command('c1', { durationMs: 1500 }),
    change('f1', [{ path: 'a.ts', change: 'update', added: 3, removed: 1 }]),
    change('f2', [
      { path: 'a.ts', change: 'update', added: 2 },
      { path: 'n.ts', change: 'add', added: 10 },
    ]),
    tool('t3', 'Grep x', { durationMs: 500 }),
    { id: 'w', kind: 'webSearch', query: 'q', span: { from: 9000, to: 9000 } },
  ])
  assert.deepEqual(tally.counts, [
    { kind: 'read', n: 2 },
    { kind: 'command', n: 1 },
    { kind: 'update', n: 1 },
    { kind: 'add', n: 1 },
    { kind: 'search', n: 1 },
    { kind: 'web', n: 1 },
  ])
  assert.equal(tally.thoughts, 1)
  assert.equal(tally.steps, 7)
  assert.equal(tally.added, 15)
  assert.equal(tally.removed, 1)
  // 不是命令报的 1.5 秒加工具报的 0.5 秒：思考、模型出字的时间也在里面
  assert.equal(tally.durationMs, 8000)
  assert.equal(tally.failed, 0)
  // 没记过时刻（读历史来的）：只有一条报了用时的组用它，几条的不加起来
  assert.equal(stepsTally([command('c', { durationMs: 1500 })]).durationMs, 1500)
  assert.equal(
    stepsTally([command('c', { durationMs: 1500 }), tool('t', 'x', { durationMs: 500 })])
      .durationMs,
    null,
  )
  // 还在跑的那一条按开始算
  assert.equal(
    stepsTally([
      { ...command('c'), span: { from: 100, to: 600 } },
      { ...command('d', { status: 'inProgress' }), span: { from: 900, to: null } },
    ]).durationMs,
    800,
  )
  // 在跑的组界面一秒一秒地算累计用时：从组里最早开始的那一条起；没记过时刻是 null
  assert.equal(
    spanFrom([
      { ...command('d', { status: 'inProgress' }), span: { from: 900, to: null } },
      { ...command('c'), span: { from: 100, to: 600 } },
    ]),
    100,
  )
  assert.equal(spanFrom([command('c')]), null)
})

test('汇总：没字的思考不算；收尾的建议和问题只记个数、不算步骤', () => {
  const tally = stepsTally([
    thought('r1', ''),
    thought('r2', '  '),
    { id: 'r3', kind: 'reasoning', text: '', status: 'inProgress' },
    thought('r4'),
  ])
  assert.equal(tally.thoughts, 1)
  assert.equal(thoughtShown(thought('r', '')), false)
  assert.equal(thoughtShown({ kind: 'reasoning', text: '', status: 'inProgress' }), false)
  assert.equal(thoughtShown(thought('r', '看一下')), true)
  const wrap = (suggestions: number, ask?: string): ItemView =>
    tool('w', 'wrap_up', {
      wrapUp: {
        suggestions: Array.from({ length: suggestions }, (_, index) => ({
          title: `s${index}`,
          prompt: 'p',
          background: '',
          harness: null,
          model: null,
          effort: null,
          cwd: null,
          kind: 'fresh' as const,
          proposalId: `p${index}`,
          refused: null,
        })),
        ...(ask ? { ask } : {}),
      },
    })
  const cards = stepsTally([command('c'), wrap(2, '接着做吗？')])
  assert.deepEqual(cards.counts, [
    { kind: 'command', n: 1 },
    { kind: 'suggest', n: 2 },
  ])
  assert.equal(cards.steps, 1)
  assert.deepEqual(stepsTally([wrap(0, '接着做吗？')]).counts, [{ kind: 'ask', n: 1 }])
})

test('汇总：失败的命令、工具、改文件都计入失败；拒绝的另算、不算失败', () => {
  const tally = stepsTally([
    command('c1', { exitCode: 1 }),
    command('c2', { status: 'failed', exitCode: null }),
    command('c3', { status: 'declined', exitCode: -1 }),
    tool('t1', 'mcp_tool', { status: 'failed' }),
    tool('t2', 'other', { error: [{ kind: 'text', text: 'boom' }] }),
    change('f', [{ path: 'a', change: 'update' }], 'declined'),
    change('g', [{ path: 'b', change: 'update' }], 'failed'),
  ])
  assert.equal(tally.failed, 5)
  assert.equal(tally.declined, 2)
})

test('汇总：只有思考的组没有动作；只有一条提示时带上它的文字', () => {
  const only = stepsTally([thought('r1'), thought('r2')])
  assert.deepEqual(only.counts, [])
  assert.equal(only.thoughts, 2)
  assert.equal(only.steps, 0)
  assert.equal(only.durationMs, null)
  const notice = stepsTally([
    { id: 'n', kind: 'notice', label: { key: 'notice.enteredReview' } as never, detail: null },
  ])
  assert.deepEqual(notice.counts, [{ kind: 'notice', n: 1 }])
  assert.deepEqual(notice.notice, { key: 'notice.enteredReview' })
  assert.equal(notice.steps, 0)
})

test('整段过程的汇总：说明段、工具步骤、子代理、失败和被拒', () => {
  const tally = processTally([
    { id: 'm1', kind: 'agentMessage', text: '', phase: 'commentary', status: 'completed' },
    thought('r'),
    command('c1'),
    command('c2', { exitCode: 2 }),
    tool('sa', 'x', {
      tool: { key: 'collab.spawnAgent' } as never,
      agents: [
        { threadId: 'k1', state: 'completed', message: null },
        { threadId: 'k2', state: 'errored', message: null },
      ],
    }),
    tool('w', 'x', { tool: { key: 'collab.wait' } as never, agents: [] }),
    { id: 'm2', kind: 'agentMessage', text: '', phase: 'commentary', status: 'completed' },
    change('f', [{ path: 'a', change: 'update' }], 'declined'),
  ])
  assert.deepEqual(tally, {
    notes: 2,
    steps: 4,
    agents: 2,
    failed: 1,
    declined: 1,
    agentsFailed: 1,
  })
})

test('条目的起止时刻：只在跑着的回合里记；开始沿用第一次看到的，结束只记一次；历史里放进来的不记', () => {
  const view = (status: 'running' | 'completed', items: Record<string, ItemView> = {}) =>
    ({
      turns: [{ id: 't', status, itemIds: Object.keys(items) }],
      items,
    }) as never
  const run = command('c', { status: 'inProgress' })
  const added = spanOp(view('running'), { op: 'item.add', turnId: 't', item: run }, 100)
  assert.ok(added.op === 'item.add')
  assert.deepEqual(added.item.span, { from: 100, to: null })
  const before = { c: added.item }
  const done = spanOp(
    view('running', before),
    { op: 'item.add', turnId: 't', item: command('c') },
    700,
  )
  assert.ok(done.op === 'item.add')
  assert.deepEqual(done.item.span, { from: 100, to: 700 }, '开始沿用之前的')
  const again = spanOp(
    view('running', { c: done.item }),
    { op: 'item.add', turnId: 't', item: command('c') },
    900,
  )
  assert.ok(again.op === 'item.add')
  assert.deepEqual(again.item.span, { from: 100, to: 700 }, '完成的通知来两遍，结束不往后挪')
  const history = { op: 'item.add', turnId: 't', item: command('h') } as const
  assert.equal(spanOp(view('completed'), history, 100), history, '读历史放进来的不记')
})

test('分块：上下文压缩是一条露在外面的分隔线，不进过程；压的时候不另写“正在工作”', () => {
  assert.deepEqual(
    bucketItems([
      { id: 'u', kind: 'userMessage' },
      { id: 'c1', kind: 'command' },
      { id: 'k', kind: 'compaction' },
      { id: 'c2', kind: 'command' },
      { id: 'a', kind: 'agentMessage', phase: 'final' },
    ]),
    [
      { type: 'user', itemId: 'u' },
      { type: 'process', key: 'c1', parts: [{ type: 'steps', key: 'c1', itemIds: ['c1'] }] },
      { type: 'compaction', itemId: 'k' },
      { type: 'process', key: 'c2', parts: [{ type: 'steps', key: 'c2', itemIds: ['c2'] }] },
      { type: 'answer', itemId: 'a' },
    ],
  )
  // 手动压缩的回合里只有它
  assert.deepEqual(bucketItems([{ id: 'k', kind: 'compaction' }]), [
    { type: 'compaction', itemId: 'k' },
  ])
  const compaction = (status: 'inProgress' | 'completed'): ItemView => ({
    id: 'k',
    kind: 'compaction',
    status,
    source: 'automatic',
  })
  assert.equal(workingShown(true, [compaction('inProgress')], 0), false)
  assert.equal(workingShown(true, [compaction('completed')], 0), true)
})
