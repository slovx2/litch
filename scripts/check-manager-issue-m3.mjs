// 正式设备与 Pi 通过回环假模型验收 issue 的状态、时间线及新旧连接并存。
// 先 npm run build，再 node scripts/check-manager-issue-m3.mjs。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  MANAGER_METHOD as M,
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
} from '../packages/device/dist/packages/protocol/src/manager.mjs'
import { MANAGER_ISSUE_V2_METHOD as V2 } from '../packages/device/dist/packages/protocol/src/manager-issue-v2.mjs'
import { MANAGER_ISSUE_METHOD as V1 } from '../packages/device/dist/packages/protocol/src/manager-issues.mjs'
import { MANAGER_ANSWERS_HEARD, MANAGER_HEARD, MANAGER_OPENED } from './client-fixture-manager.mjs'
import {
  managerClient,
  managerReply,
  startManagerFixture,
  until,
} from './client-fixture-manager-check.mjs'
import { SESSIONS_HEARD } from './client-fixture-sessions.mjs'

const extensions = ['litchManagerIssues', 'litchManagerIssueWaiting', 'litchManagerIssueV2']
const text = (value) => [{ type: 'text', text: value, text_elements: [] }]
const background =
  '这是本机的隔离验收。设备和引擎通过真实协议连接，模型位于本机回环上，目录中没有个人配置。只做验收所需的确认与演示。'

async function runManager(client, cwd, name) {
  const opened = await client.call(M.create, {
    cwd,
    harness: 'pi',
    model: null,
    effort: null,
    name,
    scope: '核对 issue 的状态与时间线',
    template: 'blank',
    dispatch: { ...MANAGER_DEFAULT_DISPATCH, worktree: false },
    contact: { ...MANAGER_DEFAULT_CONTACT, desktopNotification: false },
    rules: '只用隔离环境与回环假模型。',
    firstTask: '',
  })
  await client.call('thread/resume', { threadId: opened.threadId })
  await managerReply(client, opened.threadId, MANAGER_OPENED, 'manager-open')
  return opened
}

function commander(client, threadId) {
  return async (tool, args, namespace = '经理') => {
    const said = `${namespace}：${tool} ${JSON.stringify(args)}`
    const { turn } = await until(
      `经理空闲后执行 ${tool}`,
      async () => {
        try {
          return await client.call('turn/start', { threadId, input: text(said) })
        } catch (error) {
          if (error.code !== -32009) throw error
          return null
        }
      },
      Boolean,
      20_000,
    )
    const expected = namespace === '经理' ? MANAGER_HEARD : SESSIONS_HEARD
    const reply = (await managerReply(client, threadId, expected, null, turn.id))
      .slice(expected.length)
      .trim()
    assert.doesNotMatch(reply, /^\[litch:/, said)
    return JSON.parse(reply)
  }
}

test('回环假模型：快速记录、整理、决策、开线失败到结束', { timeout: 300_000 }, async (t) => {
  // 用唯一临时文件在观察到真实运行态后释放模型响应。
  const scratch = mkdtempSync(join(tmpdir(), 'm3-gate-'))
  const gate = join(scratch, 'release')
  t.after(() => rmSync(scratch, { recursive: true }))
  const fixture = await startManagerFixture(t, { LITCH_FIXTURE_FAILURE_GATE: gate })
  const client = await managerClient(t, fixture.socket, [], extensions)
  const legacy = await managerClient(t, fixture.socket, [], extensions.slice(0, -1))
  const { manager, threadId } = await runManager(client, fixture.engines.cwd, 'M3 验收经理')
  const managerId = manager.id
  const call = commander(client, threadId)
  const capture = await client.call(V2.capture, {
    managerId,
    text: 'M3 快速记录',
    from: 'quick',
    idempotencyKey: 'm3-capture',
  })
  assert.equal(capture.head.state, 'active')
  assert.equal(capture.head.capture.triaged, false)
  const id = capture.head.id
  const params = { managerId, id }
  const live = async () => (await client.call(V1.read, params)).issue
  const old = async () => (await legacy.call(V1.read, params)).issue
  const timeline = async () => (await client.call(V2.timeline, params)).entries
  async function check(stage, state, kind, status, waiting) {
    const issue = await until(stage, live, (value) => value.state === state, 20_000)
    const events = await timeline()
    if (kind)
      assert.ok(
        events.some((event) => event.kind === kind),
        JSON.stringify(events),
      )
    const previous = await old()
    assert.equal(previous.status, status)
    assert.equal(previous.waiting?.on, waiting)
    for (const field of ['state', 'capture', 'summary', 'latest', 'outcome', 'needs', 'replyOwed'])
      assert.equal(previous[field], undefined, `旧字段：${field}`)
    assert.equal(previous.followUp.state, 'on')
    t.diagnostic(
      `${stage}: ${issue.state} / ${issue.stateWhy}; 旧版 ${status}/${waiting ?? '-'}; 时间线 ${events.map((event) => event.kind).join(', ')}`,
    )
    return issue
  }
  await until('经理自动整理', live, (issue) => issue.title === 'M3 整理后的议题', 20_000)
  const tidied = await check('整理', 'active', 'summary', 'in_progress', 'agent')
  assert.ok(tidied.capture.triaged)
  assert.ok(
    (await timeline()).some((event) => event.kind === 'created' && event.body.via === 'capture'),
  )
  await assert.rejects(legacy.call(V2.timeline, params))
  await assert.rejects(
    legacy.call(V2.capture, {
      managerId,
      text: '旧版不应新建',
      from: 'quick',
      idempotencyKey: 'legacy-capture',
    }),
  )

  const decision = await call('add', {
    kind: 'decision',
    issue: id,
    decision: {
      title: '是否开放工作线？',
      background: 'M3 验收先答复，再启动隔离工作线。',
      options: [{ id: 'go', label: '开始', description: '核对运行态和故障。' }],
      recommend: 'go',
    },
  })
  await check('等你', 'waiting', 'item_created', 'open', 'user')
  const feedback = await client.call(M.feedbackSubmit, {
    managerId,
    questions: [],
    answers: [{ decisionId: decision.id, revision: 1, optionId: 'go', text: '按此方案执行' }],
  })
  assert.deepEqual(feedback.rejected, [])
  await managerReply(client, threadId, MANAGER_ANSWERS_HEARD, 'manager-answers')
  await check('作答', 'active', 'item_resolved', 'in_progress', 'agent')

  const line = await call(
    'start',
    {
      title: 'M3 故障工作线',
      background,
      prompt: `M3 模型故障：用当前隔离的工作线，在模型响应之前先检查设备报告的运行状态，随后由夹具发出确定性错误。`,
      issue: id,
      initiation: 'user_asked',
      worktree: false,
    },
    '会话',
  )
  try {
    await until('运行中的线', live, (issue) => issue.lines?.running === 1, 20_000)
    await check('派线后进行中', 'active', 'line_started', 'in_progress', 'agent')
  } finally {
    writeFileSync(gate, '', { mode: 0o600 })
  }
  const stuck = await check('线失败后卡住', 'stuck', 'line_failed', 'blocked', 'agent')
  assert.equal(stuck.stateWhy, 'line_failed')
  assert.equal(stuck.lines.failed, 1)
  assert.ok(line.thread_id)
  const oldUpdate = async (status) =>
    (
      await legacy.call(V1.update, {
        ...params,
        revision: (await old()).revision,
        patch: { status },
      })
    ).issue
  const legacyBefore = await old()
  assert.deepEqual(
    (await legacy.call(V1.follow, { ...params, revision: legacyBefore.revision, state: 'off' }))
      .issue,
    legacyBefore,
  )
  for (const status of ['open', 'blocked', 'in_progress'])
    assert.deepEqual(await oldUpdate(status), legacyBefore)
  const statuses = new Map()
  for (const [title, status, owner] of [
    ['未开始', 'backlog', { kind: 'manager' }],
    ['归工作线', 'running', { kind: 'line', threadId: line.thread_id }],
    ['已办', 'done', { kind: 'manager' }],
    ['放弃', 'deferred', { kind: 'manager' }],
  ]) {
    const { todo } = await call('todo_add', { issue: id, title, owner })
    statuses.set(todo.id, status)
    if (status === 'done' || status === 'deferred')
      await call('todo_update', {
        id: todo.id,
        revision: todo.revision,
        patch: { state: status === 'done' ? 'done' : 'dropped' },
        reason: '验收历史待办',
      })
  }
  const { board } = await legacy.call(M.boardRead, { managerId })
  const legacyItemStatus = new Map(board.items.map(({ id, status }) => [id, status]))
  assert.deepEqual(legacyItemStatus, statuses)
  assert.equal(board.todos, undefined)
  assert.equal(board.decisions[0].issue, undefined)
  assert.equal(board.lines[0].issue, undefined)
  t.diagnostic('旧版跟进开关不生效；board.items 四种状态、旧版归属隐藏')
  await call('issue_close', { id, outcome: 'done', reason: '已验到预期的失败状态' })
  await check('结束', 'ended', 'ended', 'resolved', undefined)
  for (const status of ['blocked', 'in_progress', 'resolved', 'closed']) {
    const ended = await old()
    assert.deepEqual(await oldUpdate(status), ended)
  }
  assert.equal((await oldUpdate('open')).status, 'blocked', '重开后仍按已失败的线推导')
  assert.equal((await oldUpdate('closed')).status, 'closed')
  await oldUpdate('open')
  assert.equal((await oldUpdate('resolved')).status, 'resolved')
  const into = (await call('issue_create', { title: 'M3 待处理的议题' })).issue.id
  const from = (await call('issue_create', { title: '重复的兼容检查' })).issue.id
  await call('issue_merge', { from, into, why: '同一件事' })
  const merged = (await legacy.call(V1.read, { managerId, id: from })).issue
  assert.equal(merged.status, 'resolved')
  assert.equal(merged.mergedInto, undefined)
  t.diagnostic('旧版结束/重开/放弃/并入兼容；忽略的状态写入不改变版本或时间线')

  // 可注入隐藏窗口验收，复用本次设备和数据，不需要另起一个模拟核心。
  if (process.env.LITCH_M3_DESKTOP_CHECK) {
    await call('add', {
      kind: 'decision',
      issue: into,
      decision: { title: 'M3 桌面决策', background: '验证条目分组。' },
    })
    await call('add', {
      kind: 'request',
      issue: into,
      revision: 0,
      why: '条目筛选验收',
      request: { title: 'M3 桌面请你做', description: '验证 issue 筛选。' },
    })
    await call('report', {
      issue: into,
      title: 'M3 桌面报告',
      body: '验证条目分组。',
      why: '集成验收',
    })
    await call(
      'start',
      {
        issue: into,
        title: 'M3 桌面建议',
        background,
        prompt: '在隔离验收中检查条目归属。',
        initiation: 'propose',
        worktree: false,
      },
      '会话',
    )
    await call('issue_create', {
      title: 'M3 等外部确认',
      wait: {
        on: 'other',
        what: '等待隔离夹具的结果',
        checkAt: Math.floor(Date.now() / 1000) + 600,
      },
    })
    for (let i = 1; i <= 14; i++) await call('issue_create', { title: `M3 吸顶滚动样例 ${i}` })
    const ui = await runManager(client, fixture.engines.cwd, 'M3 切换目标')
    const child = spawn(
      process.execPath,
      [
        process.env.LITCH_M3_DESKTOP_CHECK,
        JSON.stringify({ socket: fixture.socket, managerId, otherId: ui.manager.id, id, into }),
      ],
      { stdio: 'inherit', env: process.env },
    )
    const [code, signal] = await once(child, 'exit')
    assert.equal(code, 0, `隐藏窗口验收失败：${signal ?? code}`)
  }
})
