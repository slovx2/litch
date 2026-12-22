// issue 第二版的经理工具形状与规则文本：后续设备线、核心线都以这里为准。
import assert from 'node:assert/strict'
import test from 'node:test'
import { FEISHU_TOOLS, FEISHU_TOOLS_INSTRUCTIONS } from '../src/client-tools-feishu.mjs'
import {
  MANAGER_ANSWERS_TEXT,
  MANAGER_TOOLS,
  managerEndText,
  managerOpenText,
  managerRoleRules,
  managerSessionRules,
  managerSessionTools,
} from '../src/client-tools-manager.mjs'
import { EXTERNAL_ISSUE_WORKFLOW_RULES } from '../src/external-sources.mjs'

type Schema = { properties: Record<string, any>; required?: string[] }
const tool = (name: string) => {
  const found = MANAGER_TOOLS.tools.find((one) => one.name === name)
  assert.ok(found, name)
  return found as typeof found & { inputSchema: Schema }
}

test('经理工具：新增 issue_close/reopen/merge/move/relate 与 todo_add/update，删除 issue_follow', () => {
  const names = MANAGER_TOOLS.tools.map((one) => one.name)
  for (const name of [
    'issue_create',
    'issue_get',
    'issue_comment',
    'issue_update',
    'issue_close',
    'issue_reopen',
    'issue_merge',
    'issue_move',
    'issue_relate',
    'todo_add',
    'todo_update',
    'report',
    'relate',
    'summary',
    'board_list',
    'add',
    'update',
    'close',
    'verify',
  ])
    assert.ok(names.includes(name), name)
  assert.equal(names.includes('issue_follow'), false)
  assert.equal(new Set(names).size, names.length)
})

test('add、report、todo_add 带归属参数；add 只剩决策和请你做，决策不再有 blocks', () => {
  for (const name of ['add', 'report']) {
    const props = tool(name).inputSchema.properties
    assert.ok(props.issue && props.newIssue && props.relatedIssues, name)
    assert.deepEqual(props.newIssue.required, ['title'])
    // 编号格式写在说明里，由设备校验（Codex 会丢掉 pattern）
    assert.equal(props.issue.pattern, undefined)
    assert.match(props.issue.description, /X-12/)
  }
  const todo = tool('todo_add').inputSchema
  assert.ok(todo.properties.issue && todo.properties.newIssue)
  assert.equal(todo.properties.relatedIssues, undefined)
  assert.deepEqual(todo.required, ['title'])
  const add = tool('add').inputSchema.properties
  assert.deepEqual(add.kind.enum, ['decision', 'request'])
  assert.equal(add.item, undefined)
  assert.equal(add.decision.properties.blocks, undefined)
  // 缺 issue 由设备报错并列候选，schema 不把它列为必填（三选一表达不了）
  assert.deepEqual(tool('add').inputSchema.required, ['kind'])
  for (const name of ['update', 'close'])
    assert.deepEqual(tool(name).inputSchema.properties.kind.enum, ['decision', 'request'])
  assert.deepEqual(tool('close').inputSchema.properties.status.enum, [
    'expired',
    'withdrawn',
    'cancelled',
  ])
})

test('issue_update 的 patch 只剩标题、正文、来源、现状、等待、确认失败；issue_create 去掉跟进并支持 origin', () => {
  const patch = tool('issue_update').inputSchema.properties.patch
  assert.deepEqual(Object.keys(patch.properties).sort(), [
    'ackFailure',
    'body',
    'origin',
    'summary',
    'title',
    'wait',
  ])
  assert.deepEqual(patch.properties.origin.enum, ['feishu', 'github', 'user', 'manager', 'other'])
  assert.deepEqual(patch.properties.wait.type, ['object', 'null'])
  assert.deepEqual(patch.properties.wait.required, ['on', 'what', 'checkAt'])
  const create = tool('issue_create').inputSchema
  assert.equal(create.properties.followUp, undefined)
  assert.deepEqual(create.required, ['title'])
  assert.ok(
    create.properties.summary &&
      create.properties.wait &&
      create.properties.relatedIssues &&
      create.properties.origin,
  )
  assert.deepEqual(create.properties.origin.enum, ['feishu', 'github', 'user', 'manager', 'other'])
  assert.deepEqual(tool('add').inputSchema.properties.newIssue.properties.origin.enum, [
    'feishu',
    'github',
    'user',
    'manager',
    'other',
  ])
  assert.deepEqual(tool('issue_close').inputSchema.properties.outcome.enum, ['done', 'dropped'])
  assert.deepEqual(tool('issue_close').inputSchema.required, ['id', 'outcome', 'reason'])
  assert.ok(tool('issue_close').inputSchema.properties.noReply)
  assert.deepEqual(tool('todo_update').inputSchema.properties.patch.properties.state.enum, [
    'open',
    'done',
    'dropped',
  ])
})

test('经理版 litch_sessions：去掉 wrap_up，start 与 hand_off 接 issue/newIssue/noIssue', () => {
  for (const taskCards of [true, false]) {
    const sessions = managerSessionTools(taskCards)
    const names = sessions.tools.map((one) => one.name)
    assert.equal(names.includes('wrap_up'), false)
    for (const name of ['start', 'hand_off']) {
      const spec = sessions.tools.find((one) => one.name === name)
      assert.ok(spec)
      const props = (spec.inputSchema as Schema).properties
      assert.ok(props.issue && props.newIssue && props.noIssue && props.relatedIssues, name)
      assert.match(spec.description, /noIssue: true/)
    }
    const start = sessions.tools.find((one) => one.name === 'start')
    assert.ok(start)
    assert.doesNotMatch(start.description, /\bitems?\b/)
  }
})

test('规则文本：issue 规则的五段原文进经理规则，不再提事项、#I-n、waitingOn 与跟进开关', () => {
  const role = managerRoleRules('scope')
  for (const text of [
    'The Console is organized by issues (X-n): one issue per thing the user cares about.',
    'Every decision, For you request, report, suggestion and todo belongs to exactly one issue: pass issue or newIssue when creating it, and relatedIssues when it also matters to other issues.',
    'Never mark state yourself; end an issue with issue_close (done or dropped) and reopen with issue_reopen.',
    'never use it to shelve an issue',
    'Keep each issue’s one-line summary (at most 140 characters, plain text) current with issue_update whenever something under it changes.',
    'Todos are your internal checklist inside an issue; the user can read them but never acts on them.',
    'When the user captures an issue, tidy it in the next turn',
    'add a todo to the issue for unverified work you will follow up',
    'check landed commits and the issue’s todos for duplicates',
    '#X-n / #D-n',
    'Comments are not quick-action answers.',
  ])
    assert.ok(role.includes(text), text)
  for (const removed of [
    /Items are|manager item|in items|items for duplicates/,
    /#I-n/,
    /waitingOn/,
    /Paused follow-up|issue_follow/,
    /notebook/,
  ])
    assert.doesNotMatch(role, removed)
  for (const taskCards of [true, false]) {
    const session = managerSessionRules(4, taskCards)
    assert.match(session, /Each line you start belongs to an issue unless you pass noIssue: true/)
    assert.doesNotMatch(session, /\bitems?\b/i)
  }
  assert.match(MANAGER_ANSWERS_TEXT, /update todos, issue summaries and the situation/)
  assert.match(managerOpenText('scope'), /Plan the first issues for this scope/)
  const end = managerEndText('release')
  assert.match(end, /remaining issues, decisions and todos/)
  assert.match(end, /update todos, issue summaries and decision landed locations/)
  assert.doesNotMatch(end, /\bitems?\b/)
  const namespace = `${MANAGER_TOOLS.description} ${JSON.stringify(MANAGER_TOOLS.tools)}`
  assert.doesNotMatch(namespace, /manager item|I-n manager|Items are|kind=item/)
  assert.match(EXTERNAL_ISSUE_WORKFLOW_RULES, /issue_close/)
  assert.doesNotMatch(EXTERNAL_ISSUE_WORKFLOW_RULES, /in_progress|blocked|resolved|follow-up/)
})

test('飞书：线程绑定工具接 issue/newIssue，说明不再让经理开事项', () => {
  const bind = FEISHU_TOOLS.tools.find((one) => one.name === 'feishu_thread_bind')
  assert.ok(bind)
  const schema = bind.inputSchema as Schema
  assert.deepEqual(schema.required, ['messageId'])
  assert.ok(schema.properties.issue && schema.properties.newIssue)
  assert.match(FEISHU_TOOLS_INSTRUCTIONS, /feishu_thread_bind/)
  assert.doesNotMatch(FEISHU_TOOLS_INSTRUCTIONS, /open an item/)
})
