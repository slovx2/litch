import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ThreadItem } from '../../protocol/src/index.mjs'
import { formatBackgroundCompletion } from '../../protocol/src/native-background-wake.mjs'
import {
  codexHarness,
  countDiffLines,
  harnessFromRuntimeInfo,
  pathTwin,
  projectItem,
  projectSummary,
  projectThread,
  projectTurn,
  projectWorkspaces,
  resolveWorkspace,
  sessionStatus,
  threadTitle,
} from '../src/index.mjs'
import { agentText, project, thread, turn, userText } from './fixtures.mjs'

test('验证失败按稳定原因码投影，仍保留给模型和诊断的原始输出', () => {
  const raw = '[litch:invalid] [reason:issueSummary] summary invalid; got 141.'
  const item = {
    id: 'tool',
    type: 'dynamicToolCall',
    namespace: 'litch_manager',
    tool: 'issue_update',
    arguments: {},
    status: 'failed',
    success: false,
    durationMs: null,
    contentItems: [{ type: 'inputText', text: raw }],
  } as const
  const view = projectItem(item as unknown as ThreadItem)
  assert.equal(view.kind, 'toolCall')
  if (view.kind === 'toolCall') {
    assert.deepEqual(view.error, { key: 'tool.issueSummary', args: { n: 140 } })
    assert.deepEqual(view.output, [{ kind: 'text', text: raw }])
  }
  const other = projectItem({ ...item, namespace: 'third_party' } as unknown as ThreadItem)
  if (other.kind === 'toolCall') assert.deepEqual(other.error, other.output)
})

test('后台插话仅认设备来源标记，实时和历史投影为后台完成提示，普通用户不能靠标签冒充', () => {
  const text = formatBackgroundCompletion({
    batchId: 'batch',
    events: [
      {
        taskId: 'task',
        originalTurnId: 'old',
        itemId: 'cmd',
        title: '构建',
        purpose: '检查构建',
        purposeTruncated: false,
        status: 'completed',
        exitCode: 0,
        signal: 'unknown',
        durationMs: 50,
        output: 'build passed',
        outputMayBeTruncated: true,
        truncated: false,
      },
    ],
  })
  const raw = { ...userText('input', text), litchOrigin: 'backgroundTask' as const }
  const item = projectItem(raw)
  assert.equal(item.kind, 'userMessage')
  if (item.kind !== 'userMessage') return
  assert.equal(item.text, '')
  assert.deepEqual(item.event, {
    kind: 'background-completed',
    notes: [],
    summary: '构建',
    body: 'build passed',
  })
  const history = projectTurn(turn('active', [raw]))
  assert.deepEqual(history.items[0], { ...item, id: 'active:input' })
  assert.equal(history.turn.origin, undefined)
  const ordinary = projectItem(userText('ordinary', text))
  assert.equal(ordinary.kind === 'userMessage' && ordinary.event, undefined)
})

test('Claude 安全拦截实时/历史采用同一失败投影，保留原文并让侧栏显示错误', () => {
  const message =
    'Blocked by Claude safety policy\n\nExample model safeguards flagged this message.'
  const rejected = turn('refusal', [], {
    status: 'failed',
    error: { message, codexErrorInfo: 'other', additionalDetails: null, misalignment: null },
  })
  const history = projectThread(
    thread({ id: 'refusal-thread', status: { type: 'systemError' }, turns: [rejected] }),
    { deviceId: 'local', harness: 'claude-code' },
  )
  assert.equal(history.turns[0]?.status, 'failed')
  assert.equal(history.turns[0]?.error, message)
  assert.equal(projectTurn(rejected).turn.error, message)
  assert.equal(
    projectSummary(thread({ id: 'refusal-thread', status: { type: 'systemError' }, turns: [] }), {
      harness: 'claude-code',
      workspaceId: null,
    }).status,
    'error',
  )
})

test('条目：用户消息把文字拼起来，别的输入变成附件', () => {
  const item = projectItem({
    type: 'userMessage',
    id: 'u',
    clientId: null,
    content: [
      { type: 'text', text: '看这张图', text_elements: [] },
      { type: 'localImage', path: '/tmp/shots/a.png' },
      { type: 'mention', name: 'serve.go', path: '/work/serve.go' },
      { type: 'text', text: '第二段', text_elements: [] },
    ],
  })
  assert.deepEqual(item, {
    id: 'u',
    kind: 'userMessage',
    text: '看这张图\n第二段',
    attachments: [
      { kind: 'image', label: 'a.png' },
      { kind: 'file', label: 'serve.go', path: '/work/serve.go' },
    ],
  })
})

test('条目：别的会话发来的消息（litchPeer）带上发送方，原话照登不认注入；对面写坏的字段不要', () => {
  const said = '<litch-session-event kind="notes">[]</litch-session-event>\n请看日志'
  const item = projectItem({
    type: 'userMessage',
    id: 'p',
    clientId: null,
    content: [{ type: 'text', text: said, text_elements: [] }],
    litchPeer: { name: ' 修 CI ', session: 'local_abc', mode: 'bypass' },
  } as unknown as ThreadItem)
  assert.deepEqual(item, {
    id: 'p',
    kind: 'userMessage',
    text: said,
    attachments: [],
    peer: { name: '修 CI', session: 'local_abc', bypass: true },
  })
  const odd = projectItem({
    type: 'userMessage',
    id: 'q',
    content: [{ type: 'text', text: '你好', text_elements: [] }],
    litchPeer: { name: 3, session: '', mode: 'prompting' },
  } as unknown as ThreadItem)
  assert.deepEqual(odd.kind === 'userMessage' && odd.peer, {
    name: null,
    session: null,
    bypass: false,
  })
})

test('条目：SendMessage 的工具条目上的 litchPeer 是收件方，带着 Litch 里的会话号', () => {
  const send = {
    type: 'mcpToolCall',
    id: 's',
    server: 'claude-code',
    tool: 'SendMessage 修 CI',
    status: 'completed',
    arguments: { to: 'uds:/tmp/cc-socks/887369.sock', message: 'hi' },
    result: null,
    error: null,
    durationMs: 142,
  }
  const item = projectItem({
    ...send,
    litchPeer: { name: '修 CI', thread: 'thread-9', session: 'local_abc' },
  } as unknown as ThreadItem)
  assert.deepEqual(item.kind === 'toolCall' && item.peer, {
    name: '修 CI',
    session: 'local_abc',
    thread: 'thread-9',
    bypass: false,
  })
  // 没认出收件方的（或者没声明扩展）没有这一项
  const bare = projectItem(send as unknown as ThreadItem)
  assert.ok(bare.kind === 'toolCall' && !('peer' in bare))
})

test('条目：助手消息的阶段，没标就是 unknown；是否还在出字由所在回合决定', () => {
  assert.deepEqual(projectItem(agentText('a', '好', 'final_answer')), {
    id: 'a',
    kind: 'agentMessage',
    text: '好',
    phase: 'final',
    status: 'completed',
  })
  const open = projectItem(agentText('a', '好'), true)
  assert.ok(
    open.kind === 'agentMessage' && open.phase === 'unknown' && open.status === 'inProgress',
  )
})

test('条目：命令和文件改动原样保留输出与补丁，并数出增删行数', () => {
  const command = projectItem({
    type: 'commandExecution',
    id: 'c',
    pluginId: null,
    scriptPath: null,
    command: 'go test ./...',
    cwd: '/work/app',
    processId: null,
    source: 'agent',
    status: 'failed',
    commandActions: [],
    aggregatedOutput: 'FAIL\n',
    exitCode: 1,
    durationMs: 1200,
  })
  assert.ok(command.kind === 'command' && command.output === 'FAIL\n' && command.exitCode === 1)
  assert.equal(command.status, 'failed')
  assert.equal(command.summary, undefined)

  const summarized = projectItem({
    type: 'commandExecution',
    id: 'c-sum',
    pluginId: null,
    scriptPath: null,
    command: 'rg -n unavailable packages/ui',
    litchSummary: '  搜索不可用提示文案  ',
    cwd: '/work/app',
    processId: null,
    source: 'agent',
    status: 'completed',
    commandActions: [],
    aggregatedOutput: '',
    exitCode: 0,
    durationMs: 20,
  } as never)
  assert.equal(summarized.kind, 'command')
  if (summarized.kind === 'command') {
    assert.equal(summarized.summary, '搜索不可用提示文案')
    assert.equal(summarized.command, 'rg -n unavailable packages/ui')
  }

  const diff = '--- a/x\n+++ b/x\n@@ -1,2 +1,3 @@\n keep\n-old\n+new\n+more\n'
  assert.deepEqual(countDiffLines(diff), { added: 2, removed: 1 })
  const change = projectItem({
    type: 'fileChange',
    id: 'f',
    status: 'completed',
    changes: [
      { path: 'x', kind: { type: 'update', move_path: 'y' }, diff },
      { path: 'z', kind: { type: 'delete' }, diff: '整个文件\n两行\n' },
    ],
  })
  assert.ok(change.kind === 'fileChange')
  assert.deepEqual(
    change.changes.map(({ diff: _diff, ...rest }) => rest),
    [
      {
        path: 'x',
        change: 'update',
        movedTo: 'y',
        added: 2,
        removed: 1,
        diffKind: 'patch',
        elided: null,
      },
      {
        path: 'z',
        change: 'delete',
        movedTo: null,
        added: 0,
        removed: 2,
        diffKind: 'content',
        elided: null,
      },
    ],
  )
  assert.equal(change.changes[0]?.diff, diff)
})

test('条目：工具调用取出参数和文本结果', () => {
  const item = projectItem({
    type: 'mcpToolCall',
    id: 'm',
    server: 'docs',
    tool: 'search',
    status: 'completed',
    arguments: { q: 'socket' },
    appContext: null,
    mcpAppUi: null,
    pluginId: null,
    readOnlyHint: null,
    result: { content: [{ type: 'text', text: '三条结果' }], structuredContent: null, _meta: null },
    error: null,
    durationMs: 40,
  })
  assert.deepEqual(item, {
    id: 'm',
    kind: 'toolCall',
    source: 'docs',
    tool: 'search',
    input: [{ kind: 'text', text: '{\n  "q": "socket"\n}' }],
    output: [{ kind: 'text', text: '三条结果' }],
    error: null,
    durationMs: 40,
    status: 'completed',
  })
})

test('条目：不认识的类型变成一行说明，不抛错', () => {
  const item = projectItem({ type: 'holoDeck', id: 'h', power: 9 } as unknown as ThreadItem)
  assert.deepEqual(item, {
    id: 'h',
    kind: 'notice',
    label: { key: 'notice.unknownItem', args: { type: 'holoDeck' } },
    detail: null,
  })
})

test('条目：上下文压缩是单独一种，开始了是在压，完成了是已压；来源先算自动的', () => {
  const item = { type: 'contextCompaction', id: 'k' } as const
  assert.deepEqual(projectItem(item, true), {
    id: 'k',
    kind: 'compaction',
    status: 'inProgress',
    source: 'automatic',
  })
  assert.equal(projectItem(item).kind, 'compaction')
  assert.equal((projectItem(item) as { status: string }).status, 'completed')
})

test('读历史：没有用户消息的回合里的压缩是手动的，用户回合里的是自动的；还在跑的回合最后一条是在压', () => {
  const compaction = { type: 'contextCompaction', id: 'k' } as const
  const of = (projected: ReturnType<typeof projectTurn>) =>
    projected.items.flatMap((item) =>
      item.kind === 'compaction' ? [[item.status, item.source]] : [],
    )
  assert.deepEqual(of(projectTurn(turn('t1', [compaction]))), [['completed', 'manual']])
  for (const status of ['failed', 'interrupted'] as const)
    assert.deepEqual(of(projectTurn(turn('failed', [compaction], { status }))), [
      ['interrupted', 'manual'],
    ])
  assert.deepEqual(of(projectTurn(turn('t2', [userText('u', '接着做'), compaction]))), [
    ['completed', 'automatic'],
  ])
  assert.deepEqual(
    of(projectTurn(turn('t3', [userText('u', '接着做'), compaction], { status: 'inProgress' }))),
    [['inProgress', 'automatic']],
  )
})

test('会话：标题、状态、时间单位', () => {
  assert.equal(threadTitle({ name: ' 起过的名字 ', preview: 'x' }), '起过的名字')
  assert.equal(threadTitle({ name: null, preview: '\n  第一行\n第二行' }), '第一行')
  assert.deepEqual(threadTitle({ name: null, preview: '' }), { key: 'session.untitled' })
  // Litch 子会话没起名时用派出时给的标题，不用第一句话（那是派出说明）；起了名还是名字优先
  const lineage = {
    parentThreadId: 'p',
    kind: 'fresh',
    origin: 'model',
    title: '查依赖',
    reportParent: true,
  } as const
  const child = { preview: '[Litch] Another session…', litchLineage: lineage }
  assert.equal(threadTitle({ ...child, name: null } as never), '查依赖')
  assert.equal(threadTitle({ ...child, name: '模型起的' } as never), '模型起的')
  assert.equal(
    Array.from(threadTitle({ name: null, preview: '长'.repeat(200) }) as string).length,
    81,
  )

  assert.deepEqual(sessionStatus({ type: 'active', activeFlags: [] }), {
    status: 'running',
    waitingFor: null,
  })
  assert.deepEqual(sessionStatus({ type: 'active', activeFlags: ['waitingOnApproval'] }), {
    status: 'waiting',
    waitingFor: 'approval',
  })
  assert.equal(sessionStatus({ type: 'systemError' }).status, 'error')
  assert.equal(sessionStatus({ type: 'notLoaded' }).status, 'idle')

  const summary = projectSummary(thread({ id: 't', updatedAt: 1_700_000_500, preview: '你好' }), {
    harness: 'pi',
    workspaceId: 'w',
  })
  assert.equal(summary.updatedAt, 1_700_000_500_000)
  assert.equal(summary.title, '你好')
})

test('会话：回合和条目的顺序不变，条目标识带上回合，不同回合里同名的条目不会撞', () => {
  const view = projectThread(
    thread({
      id: 't',
      turns: [
        turn('t1', [userText('1', '问'), agentText('2', '答', 'final_answer')]),
        turn('t2', [userText('1', '再问'), agentText('2', '在答')], {
          status: 'inProgress',
          durationMs: null,
        }),
        turn('t3', [userText('1', '第三次')], {
          status: 'failed',
          error: {
            message: '额度用完了',
            codexErrorInfo: null,
            additionalDetails: null,
            misalignment: null,
          },
        }),
      ],
    }),
    { deviceId: 'd', harness: 'pi' },
  )
  assert.deepEqual(
    view.turns.map((entry) => [entry.id, entry.status, entry.itemIds]),
    [
      ['t1', 'completed', ['t1:1', 't1:2']],
      ['t2', 'running', ['t2:1', 't2:2']],
      ['t3', 'failed', ['t3:1']],
    ],
  )
  assert.equal(view.turns[0]?.startedAt, 1_700_000_100_000)
  // 有的入口把开始时间填成了毫秒，也要认
  assert.equal(
    projectTurn(turn('t9', [], { startedAt: 1_700_000_100_123 })).turn.startedAt,
    1_700_000_100_123,
  )
  assert.equal(view.turns[2]?.error, '额度用完了')
  assert.equal(Object.keys(view.items).length, 5)
  const streaming = view.items['t2:2']
  assert.ok(streaming?.kind === 'agentMessage' && streaming.status === 'inProgress')
  const done = view.items['t1:2']
  assert.ok(done?.kind === 'agentMessage' && done.status === 'completed')
})

test('工作区：显式归属优先，其次按目录匹配取最深的，都不中就不归属', () => {
  const workspaces = projectWorkspaces([
    project('deep', 'api', '/work/app/services/api', 1),
    project('app', 'app', '/work/app/', 0),
  ])
  assert.deepEqual(
    workspaces.map((workspace) => workspace.id),
    ['app', 'deep'],
  )
  const at = (cwd: string, projectId: string | null = null) =>
    resolveWorkspace({ cwd, projectId }, workspaces)
  assert.equal(at('/elsewhere', 'deep'), 'deep')
  assert.equal(at('/work/app'), 'app')
  assert.equal(at('/work/app/web/src'), 'app')
  assert.equal(at('/work/app/services/api/handlers'), 'deep')
  assert.equal(at('/work/application'), null, '只在目录边界上算上级')
  assert.equal(at('/work/app', 'deleted-project'), 'app', '记着的工作区不在了，退回按目录匹配')
  assert.equal(at('/tmp'), null)
})

test('工作区：同一个目录是几个工作区的根时，只有一个根的优先，其次是主目录，再其次按排的先后', () => {
  const withRoots = (id: string, roots: string[], position: number) => ({
    ...project(id, id, roots[0] ?? '', position),
    roots: roots.map((path) => ({ path })),
  })
  // 照用户机器上从 Codex 导入的那几个：home 这个目录同时在三个工作区里，单目录的 home 排在最后
  const workspaces = projectWorkspaces([
    withRoots('tales', ['/u/Tales', '/w/games', '/w/home'], 0),
    withRoots('games', ['/w/games', '/w/home'], 1),
    withRoots('home', ['/w/home'], 2),
  ])
  const at = (cwd: string) => resolveWorkspace({ cwd, projectId: null }, workspaces)
  assert.equal(at('/w/home'), 'home')
  assert.equal(at('/w/home/sub'), 'home')
  // games 只在两个多目录的工作区里：它是 games 的主目录，不是 tales 的
  assert.equal(at('/w/games'), 'games')
  assert.equal(at('/u/Tales'), 'tales')
  // 都是多目录、都不是主目录：按排的先后
  const tie = projectWorkspaces([
    withRoots('b', ['/x/b', '/x/shared'], 1),
    withRoots('a', ['/x/a', '/x/shared'], 0),
  ])
  assert.equal(resolveWorkspace({ cwd: '/x/shared', projectId: null }, tie), 'a')
  // 深的照样先于这些规则：子目录自己是单目录工作区的根时归它
  const deep = projectWorkspaces([
    withRoots('one', ['/y'], 0),
    withRoots('many', ['/y/deep', '/z'], 1),
  ])
  assert.equal(resolveWorkspace({ cwd: '/y/deep/x', projectId: null }, deep), 'many')
})

test('工作区：macOS 上会话的工作目录是根的另一种写法（/private/tmp 和 /tmp）也归进去；Linux 上不认', () => {
  const workspaces = projectWorkspaces([
    project('tri', 'tri', '/tmp/w/tri', 0),
    project('real', 'real', '/private/var/folders/x/app', 1),
  ])
  const at = (cwd: string, os: string | null) =>
    resolveWorkspace({ cwd, projectId: null }, workspaces, pathTwin(os))
  assert.equal(at('/private/tmp/w/tri', 'macos'), 'tri')
  assert.equal(at('/private/tmp/w/tri/sub', 'macos'), 'tri')
  assert.equal(at('/var/folders/x/app/web', 'macos'), 'real')
  // 还不知道是什么系统：按 macOS 认
  assert.equal(at('/private/tmp/w/tri', null), 'tri')
  assert.equal(at('/private/tmp/w/trio', 'macos'), null, '只在目录边界上算上级')
  assert.equal(at('/private/tmp/w/tri', 'linux'), null)
  assert.equal(resolveWorkspace({ cwd: '/private/tmp/w/tri', projectId: null }, workspaces), null)
})

test('单 harness：认得 runtime/info 的是适配器的入口，不认得的按 codex', () => {
  const pi = harnessFromRuntimeInfo({
    engine: 'pi',
    protocolVersion: '0.163.0',
    cliBuild: '0.99.1',
    capabilities: [],
    releaseReady: true,
  })
  assert.deepEqual([pi.id, pi.name, pi.badge, pi.version], ['pi', 'Pi', 'PI', '0.99.1'])
  const claude = harnessFromRuntimeInfo({
    engine: 'claude-code',
    protocolVersion: '0.163.0',
    cliBuild: '2.1.282 (Claude Code)',
    capabilities: [],
    releaseReady: true,
  })
  assert.deepEqual([claude.id, claude.badge, claude.version], ['claude', 'CC', '2.1.282'])
  const codex = codexHarness({
    userAgent: 'codex_cli_rs/0.160.0 (Mac OS 15.5.0; arm64) unknown',
    codexHome: '/home/dev/.codex',
    platformFamily: 'unix',
    platformOs: 'macos',
  })
  assert.deepEqual([codex.id, codex.badge, codex.version], ['codex', 'CX', '0.160.0'])
})
