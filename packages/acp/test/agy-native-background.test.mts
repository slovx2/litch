import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AGY_NATIVE_BACKGROUND_PREFIX } from '../../protocol/src/background-tasks.mjs'
import { AgyNativeBackground } from '../src/agy-native-background.mjs'
import { AGY_WAIT_RULE } from '../src/agy-shell.mjs'
import { Projection } from '../src/projection.mjs'
import { AcpServer } from '../src/server.mjs'
import { client, dispose, isolate, scene, text } from './client.mjs'

function makeProjection(threadId = 'thread-1') {
  let at = 1_000
  const changes: string[] = []
  const events: Array<{ method: string; params: any }> = []
  const tracker = new AgyNativeBackground(
    (id) => changes.push(id),
    () => at,
  )
  const projection = new Projection({
    id: threadId,
    cwd: '/tmp',
    name: null,
    preview: '',
    createdAt: 1,
    updatedAt: 1,
    forkedFromId: null,
    ephemeral: false,
  })
  projection.server = 'agy'
  projection.onToolUpdate = (event) => tracker.toolUpdate(threadId, event)
  projection.onAgentText = (turnId) => tracker.agentText(threadId, turnId)
  projection.onToolClaimedDynamic = (itemId) => tracker.toolClaimedDynamic(threadId, itemId)
  projection.onTurnFinished = (turnId, status) => tracker.turnFinished(threadId, turnId, status)
  const notify = (method: string, params: any) => events.push({ method, params })
  return {
    tracker,
    projection,
    changes,
    events,
    notify,
    setNow: (value: number) => {
      at = value
    },
  }
}

test('普通前台短命令完成后模型继续输出正文或调新工具，不会进入后台任务集合', () => {
  const { tracker, projection, changes, notify } = makeProjection()
  projection.begin(notify, 1_000, undefined, 'turn-1')
  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'cmd-short',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'git status' },
    },
    notify,
  )
  projection.update(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cmd-short',
      status: 'completed',
      rawOutput: { exitCode: 0, output: 'clean' },
    },
    notify,
  )
  projection.update(
    {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '工作区干净' },
    },
    notify,
  )
  projection.finish({ stopReason: 'end_turn' }, notify, 1_500)
  assert.deepEqual(tracker.tasks('thread-1'), [])
  assert.deepEqual(changes, [])
})

test('原生命令或子代理后台化后，模型输出正文或调新工具立刻进入集合并随完成/中断收尾', () => {
  const { tracker, projection, changes, notify, setNow } = makeProjection()
  projection.begin(notify, 1_000, undefined, 'turn-1')

  // 原生命令仍 inProgress，紧接着输出正文 -> 立刻晋升为 running
  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'cmd-bg',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'grep -r pattern' },
    },
    notify,
  )
  assert.deepEqual(tracker.tasks('thread-1'), [])
  projection.update(
    {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '我先继续看其他文件' },
    },
    notify,
  )
  assert.equal(changes.length, 1)
  const [first] = tracker.tasks('thread-1')
  assert.equal(first?.id, `${AGY_NATIVE_BACKGROUND_PREFIX}cmd-bg`)
  assert.equal(first?.kind, 'shell')
  assert.equal(first?.title, 'grep -r pattern')
  assert.equal(first?.status, 'running')
  assert.equal(first?.turnId, 'turn-1')
  assert.equal(first?.itemId, 'turn-1:tool:cmd-bg')
  assert.equal(typeof first?.startedAt, 'number')

  // 原生子代理仍 inProgress，模型再调新短命令 -> 子代理晋升为 agent，短命令完成不误入
  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'sub-1',
      name: 'invoke_subagent',
      kind: 'other',
      title: 'invoke_subagent',
      status: 'in_progress',
      rawInput: { Role: 'Code Researcher' },
    },
    notify,
  )
  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'cmd-quick',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'ls' },
    },
    notify,
  )
  projection.update(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cmd-quick',
      status: 'completed',
      rawOutput: { exitCode: 0, output: 'ok' },
    },
    notify,
  )
  const running = tracker.tasks('thread-1')
  assert.deepEqual(
    running.map((task) => [task.id, task.kind, task.status]),
    [
      [`${AGY_NATIVE_BACKGROUND_PREFIX}cmd-bg`, 'shell', 'running'],
      [`${AGY_NATIVE_BACKGROUND_PREFIX}sub-1`, 'agent', 'running'],
    ],
  )
  assert.equal(running[1]?.title, 'invoke_subagent · Code Researcher')

  // 原生命令自然完成 -> 同步转为 completed 并记录 endedAt
  setNow(5_000)
  projection.update(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cmd-bg',
      status: 'completed',
      rawOutput: { exitCode: 0, output: 'matched' },
    },
    notify,
  )
  const afterComplete = tracker.tasks('thread-1')
  assert.equal(
    afterComplete.find((t) => t.id === `${AGY_NATIVE_BACKGROUND_PREFIX}cmd-bg`)?.status,
    'completed',
  )
  assert.equal(
    afterComplete.find((t) => t.id === `${AGY_NATIVE_BACKGROUND_PREFIX}cmd-bg`)?.endedAt,
    5_000,
  )

  // 回合被中断 -> 残留运行中的子代理收尾为 stopped，避免僵尸项
  setNow(9_000)
  projection.finish({ interrupted: true }, notify, 9_000)
  const afterInterrupt = tracker.tasks('thread-1')
  assert.equal(
    afterInterrupt.every((t) => t.status !== 'running'),
    true,
  )
  assert.equal(
    afterInterrupt.find((t) => t.id === `${AGY_NATIVE_BACKGROUND_PREFIX}sub-1`)?.status,
    'stopped',
  )
  assert.equal(
    afterInterrupt.find((t) => t.id === `${AGY_NATIVE_BACKGROUND_PREFIX}sub-1`)?.endedAt,
    9_000,
  )
})

test('显式后台化标记触发纳入，且排除 Litch 动态工具、外部 MCP 工具及并行只读工具', () => {
  const { tracker, projection, notify } = makeProjection()
  projection.dynamicTool = (update) =>
    update?.toolCallId === 'litch-shell-call'
      ? {
          mcpName: 'shell_start',
          namespace: 'litch_shell',
          tool: 'start',
          description: '',
          inputSchema: {},
        }
      : null
  projection.begin(notify, 1_000, undefined, 'turn-1')

  // Litch 动态工具、外部 MCP 工具、并行只读工具都不应被误纳入
  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'litch-shell-call',
      kind: 'other',
      status: 'in_progress',
    },
    notify,
  )
  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'ext-mcp',
      kind: 'execute',
      title: 'MCP Tool query',
      status: 'in_progress',
      rawInput: { ServerName: 'third_party', ToolName: 'query', Arguments: {} },
    },
    notify,
  )
  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'read-1',
      kind: 'read',
      title: 'read_file a.ts',
      status: 'in_progress',
    },
    notify,
  )
  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'read-2',
      kind: 'read',
      title: 'read_file b.ts',
      status: 'in_progress',
    },
    notify,
  )
  projection.update(
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '继续' } },
    notify,
  )
  assert.deepEqual(tracker.tasks('thread-1'), [])

  // 显式后台化标记：无须新正文或新工具调用也立刻纳入
  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'cmd-marked',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'tail -f app.log' },
    },
    notify,
  )
  projection.update(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cmd-marked',
      status: 'in_progress',
      content: [
        {
          type: 'content',
          content: { type: 'text', text: 'Tool is running as a background task.' },
        },
      ],
    },
    notify,
  )
  assert.deepEqual(
    tracker.tasks('thread-1').map((t) => [t.id, t.kind, t.status]),
    [[`${AGY_NATIVE_BACKGROUND_PREFIX}cmd-marked`, 'shell', 'running']],
  )
})

test('AGY_WAIT_RULE 包含原生 run_command 意外后台化/阻塞后用 manage_task 清理的提醒', () => {
  assert.match(AGY_WAIT_RULE, /run_command/)
  assert.match(AGY_WAIT_RULE, /manage_task/)
})

test('假 agy 端到端：原生后台命令推送变更通知并同步收尾，中断时先于 turn/completed 收尾，非 agy 不触发', async () => {
  const isolated = await isolate({ CHA_ACP_AGENT: 'agy' })
  isolated.env.CHA_AGY_CLI = isolated.env.CHA_ACP_CLI
  isolated.env.CHA_AGY_ARGS = isolated.env.CHA_ACP_ARGS
  const server = new AcpServer(isolated.home, isolated.env)
  const desktop = client(server)
  try {
    await desktop.call('initialize', { capabilities: { litchExtensions: ['backgroundTasks'] } })
    const { thread } = await desktop.call('thread/start', { cwd: isolated.cwd })

    // 场景 1：原生命令后台化 + 模型发正文 -> 推送 running；命令完成 -> 推送 completed
    const updates: any[] = []
    const origLength = desktop.notifications.length
    const { turn: t1 } = await desktop.call('turn/start', {
      threadId: thread.id,
      input: text('fixture-native-bg-text'),
    })
    const runningNotice = await desktop.until(
      'litch/thread/background/changed',
      (p) =>
        p.threadId === thread.id &&
        p.tasks.some(
          (task: any) =>
            task.id === `${AGY_NATIVE_BACKGROUND_PREFIX}call-native-bg` &&
            task.status === 'running',
        ),
    )
    assert.equal(runningNotice.wakesOnFinish, false)
    const completedNotice = await desktop.until(
      'litch/thread/background/changed',
      (p) =>
        p.threadId === thread.id &&
        p.tasks.some(
          (task: any) =>
            task.id === `${AGY_NATIVE_BACKGROUND_PREFIX}call-native-bg` &&
            task.status === 'completed',
        ),
    )
    const doneTask = completedNotice.tasks.find(
      (task: any) => task.id === `${AGY_NATIVE_BACKGROUND_PREFIX}call-native-bg`,
    )
    assert.equal(doneTask.kind, 'shell')
    assert.equal(doneTask.title, 'grep -r pattern')
    assert.equal(doneTask.turnId, t1.id)
    assert.equal(doneTask.itemId, `${t1.id}:tool:call-native-bg`)
    assert.equal(typeof doneTask.endedAt, 'number')
    await desktop.until('turn/completed', (p) => p.turn.id === t1.id)

    // 场景 2：显式后台化标记挂住 -> thread/read 可见 running；turn/interrupt 时须先于 turn/completed 收尾为 stopped
    const { turn: t2 } = await desktop.call('turn/start', {
      threadId: thread.id,
      input: text('fixture-native-bg-hang'),
    })
    await desktop.until(
      'litch/thread/background/changed',
      (p) =>
        p.threadId === thread.id &&
        p.tasks.some(
          (task: any) =>
            task.id === `${AGY_NATIVE_BACKGROUND_PREFIX}call-native-hang` &&
            task.status === 'running',
        ),
    )
    const readWhileRunning = await desktop.call('thread/read', {
      threadId: thread.id,
      includeTurns: false,
    })
    assert.equal(
      readWhileRunning.thread.litchBackground?.tasks?.some(
        (task: any) =>
          task.id === `${AGY_NATIVE_BACKGROUND_PREFIX}call-native-hang` &&
          task.status === 'running',
      ),
      true,
    )
    await desktop.call('turn/interrupt', { threadId: thread.id })
    await desktop.until('turn/completed', (p) => p.turn.id === t2.id)

    for (const note of desktop.notifications.slice(origLength)) updates.push(note)
    const stoppedIndex = updates.findIndex(
      (n) =>
        n.method === 'litch/thread/background/changed' &&
        n.params.tasks.some(
          (task: any) =>
            task.id === `${AGY_NATIVE_BACKGROUND_PREFIX}call-native-hang` &&
            task.status === 'stopped',
        ),
    )
    const turnCompletedIndex = updates.findIndex(
      (n) => n.method === 'turn/completed' && n.params.turn.id === t2.id,
    )
    assert.ok(stoppedIndex >= 0, '中断时残留原生任务应转为 stopped')
    assert.ok(turnCompletedIndex > stoppedIndex, '收尾通知应先于 turn/completed 发出')
  } finally {
    await dispose({ ...isolated, server, desktop })
  }

  // 非 agy（通用 acp）不启用原生后台任务识别
  const nonAgy = await scene()
  try {
    await nonAgy.desktop.call('initialize', {
      capabilities: { litchExtensions: ['backgroundTasks'] },
    })
    const { thread } = await nonAgy.desktop.call('thread/start', { cwd: nonAgy.cwd })
    const { turn } = await nonAgy.desktop.call('turn/start', {
      threadId: thread.id,
      input: text('fixture-native-bg-text'),
    })
    await nonAgy.desktop.until('turn/completed', (p) => p.turn.id === turn.id)
    assert.equal(
      nonAgy.desktop.notifications.some((n) => n.method === 'litch/thread/background/changed'),
      false,
    )
  } finally {
    await dispose(nonAgy)
  }
})
