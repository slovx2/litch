// 只验协议、提示词与模型工具参数，不启动设备或连接模型。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Ajv2019 } from 'ajv/dist/2019.js'
import extension from '../../../protocol/extensions/manager.json' with { type: 'json' }
import { CLIENT_TOOL_NAMESPACE } from '../../protocol/src/client-tools.mjs'
import {
  MANAGER_TOOL,
  MANAGER_TOOLS,
  managerEndText,
  managerLineRules,
  managerOpenText,
  managerRoleRules,
  managerRulesText,
  managerSessionRules,
  managerSettingsRules,
} from '../../protocol/src/client-tools-manager.mjs'
import { MANAGER_CHAT_TOOL } from '../../protocol/src/client-tools-manager-chat.mjs'
import {
  archiveRule,
  FRESH_BRIEF,
  outsideLitch,
  PROPOSAL_SUMMARY_RULE,
  sessionProposalRules,
  TITLE_LINE,
  WORKTREE_RULE,
} from '../../protocol/src/client-tools-sessions.mjs'
import { clientToolSpec } from '../../protocol/src/client-tools-specs.mjs'
import { EXTENSION } from '../../protocol/src/device.mjs'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
  MANAGER_NOTIFICATION,
  type ManagerAnswersSubmitResponse,
  type ManagerBoard,
  type ManagerCreateParams,
  type ManagerDecision,
  managerRequestStatus,
} from '../../protocol/src/manager.mjs'
import { MANAGER_PAGING_METHOD } from '../../protocol/src/manager-paging.mjs'
import { dynamicToolProblems } from '../../shared/test/codex-params.mjs'

const ajv = new Ajv2019({ strict: false, allErrors: true })
const definitions = extension.definitions
const validate = (name: keyof typeof definitions, data: unknown): boolean => {
  const check = ajv.compile({ $ref: `#/definitions/${name}`, definitions })
  return check(data) as boolean
}

const decision: ManagerDecision = {
  id: 'D-1',
  revision: 1,
  title: '先做哪一项？',
  background: '需要用户排顺序。',
  options: [{ id: 'a', label: '协议', description: '先定契约' }],
  recommend: 'a',
  default: { kind: 'ask' },
  blocks: ['I-1'],
  links: [],
  basis: [{ kind: 'file', target: 'AGENTS.md', label: null }],
  landed: [],
  status: 'open',
  checked: null,
  answer: null,
  closed: null,
  createdAt: 100,
  updatedAt: 100,
}

test('扩展、方法和通知登记与声明完全一致', () => {
  assert.equal(extension.extension, EXTENSION.manager)
  assert.deepEqual(
    extension.parts.filter((part) => part.kind === 'ClientRequest').map((part) => part.method),
    [...Object.values(MANAGER_PAGING_METHOD), ...Object.values(MANAGER_METHOD)],
  )
  assert.deepEqual(
    extension.parts.filter((part) => part.kind === 'ServerNotification').map((part) => part.method),
    Object.values(MANAGER_NOTIFICATION),
  )
  assert.match(extension.undeclared, /extensionRequired/)
  assert.match(extension.undeclared, /不带 litchManager/)
  // 每个定义都能编译，保证嵌套 $ref 不悬空。
  for (const name of Object.keys(definitions))
    assert.doesNotThrow(() => ajv.compile({ $ref: `#/definitions/${name}`, definitions }))
})

test('创建形状覆盖设置，第一版不收手机或截止执行字段', () => {
  const params: ManagerCreateParams = {
    cwd: '/repo',
    harness: 'codex',
    model: null,
    effort: null,
    name: '',
    scope: '完成版本',
    template: 'release',
    dispatch: { ...MANAGER_DEFAULT_DISPATCH },
    contact: { ...MANAGER_DEFAULT_CONTACT },
    rules: '',
    firstTask: '',
  }
  assert.equal(validate('CreateParams', params), true)
  assert.equal(validate('CreateParams', { ...params, scope: '', rules: '' }), true)
  assert.equal(validate('UpdateParams', { managerId: 'm1', scope: '', rules: '' }), true)
  assert.equal(MANAGER_DEFAULT_DISPATCH.worktree, false)
  assert.equal(validate('Dispatch', { ...params.dispatch, maxRunningLines: 0 }), false)
  assert.equal(validate('Dispatch', { ...params.dispatch, maxRunningLines: 1.5 }), false)
  assert.equal(validate('Contact', { ...params.contact, pushPhone: true }), false)
  assert.equal(validate('Contact', { ...params.contact, unanswered: 'recommend' }), false)
  assert.equal(validate('Decision', { ...decision, due: 300 }), false)
  assert.equal(validate('Decision', { ...decision, status: 'defaulted' }), false)
})

test('决策、看板与部分成功答复的类型和 schema 对齐', () => {
  const board: ManagerBoard = {
    managerId: 'm1',
    situation: { text: '等待排顺序', at: 100 },
    decisions: [decision],
    items: [],
    lines: [],
    activities: [],
    changes: [],
  }
  const result: ManagerAnswersSubmitResponse = {
    accepted: [
      {
        ...decision,
        revision: 2,
        status: 'answered',
        answer: { optionId: 'a', text: '', by: 'user', at: 101 },
      },
    ],
    rejected: [
      {
        decisionId: 'D-2',
        code: 'decisionConflict',
        message: 'Review the updated decision.',
        decision: { ...decision, id: 'D-2' },
      },
    ],
    delivery: 'queued',
  }
  assert.equal(validate('Board', board), true)
  assert.equal(validate('AnswersResponse', result), true)
  assert.equal(validate('SubmittedAnswer', { decisionId: 'D-1', optionId: 'a', text: '' }), false)
  assert.equal(validate('AnswersParams', { managerId: 'm1', answers: [] }), false)
  assert.equal(validate('Decision', { ...decision, id: 'I-1' }), false)
  assert.equal(validate('Owner', { kind: 'line' }), false)
  assert.equal(validate('SessionManagerMark', { managerId: 'm1', role: 'line' }), true)
  assert.equal(validate('SessionManagerMark', { managerId: 'm1', role: 'ordinary' }), false)
})

test('经理工具登记完整，通过原生 Codex 约束，命名空间说明不超过 1024 字', () => {
  assert.equal(clientToolSpec(CLIENT_TOOL_NAMESPACE.manager), MANAGER_TOOLS)
  const names = MANAGER_TOOLS.tools.map((tool) => tool.name)
  const chat: readonly string[] = Object.values(MANAGER_CHAT_TOOL)
  assert.deepEqual(
    names.filter((name) => !chat.includes(name)),
    Object.values(MANAGER_TOOL).filter((name) => !chat.includes(name)),
  )
  assert.deepEqual(
    names.slice(names.indexOf(MANAGER_TOOL.postReply) + 1, names.indexOf(MANAGER_TOOL.summary)),
    chat,
  )
  assert.deepEqual(dynamicToolProblems([MANAGER_TOOLS]), [])
  assert.ok([...MANAGER_TOOLS.description].length <= 1024)
})

test('工具 schema 校验字段形状，拒绝写系统字段、工作线和跨板 id；kind 对应关系由设备校验', () => {
  const cases: Record<string, { valid: unknown; alsoValid?: unknown[]; invalid: unknown[] }> = {
    issue_create: {
      valid: { title: '跟进', summary: '等复现' },
      invalid: [{ body: '缺标题' }, { title: '跟进', followUp: 'on' }],
    },
    issue_get: { valid: { id: 'X-1' }, invalid: [{}] },
    issue_comment: {
      valid: { id: 'X-1', revision: 1, body: '回复', why: '处理评论' },
      invalid: [{ id: 'X-1', body: '缺版本' }],
    },
    issue_update: {
      valid: { id: 'X-1', revision: 1, patch: { summary: '等 CI', wait: null }, why: '进展' },
      invalid: [
        { id: 'X-1', revision: 1, patch: { status: 'blocked' }, why: '状态由设备推导' },
        { id: 'X-1', revision: 1, patch: { waitingOn: 'user' }, why: '已删除' },
      ],
    },
    issue_close: {
      valid: { id: 'X-1', outcome: 'done', reason: '已合入' },
      invalid: [{ id: 'X-1', outcome: 'merged', reason: '只能经合并' }, { id: 'X-1' }],
    },
    issue_reopen: { valid: { id: 'X-1', reason: '又复现' }, invalid: [{ id: 'X-1' }] },
    issue_merge: {
      valid: { from: 'X-2', into: 'X-1', why: '重复' },
      // 编号格式由设备校验（Codex 会丢掉 pattern），schema 只拒形状
      invalid: [{ from: 'X-2', why: '缺目标' }],
    },
    issue_move: {
      valid: { object: 'thread:t1', to: 'none', why: '例行整理' },
      invalid: [{ object: 'D-1', to: 'X-2' }],
    },
    issue_relate: {
      valid: { object: 'D-1', add: ['X-2'], why: '也影响' },
      invalid: [{ object: 'D-1', add: [2], why: '不是编号' }],
    },
    todo_add: {
      valid: { issue: 'X-1', title: '补测试' },
      invalid: [{ issue: 'X-1' }, { title: '负责者不能是用户', owner: { kind: 'user' } }],
    },
    todo_update: {
      valid: { id: 'I-1', revision: 1, patch: { state: 'dropped' }, reason: '不做了' },
      invalid: [{ id: 'I-1', revision: 1, patch: { status: 'review' } }],
    },
    relate: {
      valid: { id: 'D-1', related: [{ kind: 'issue', target: 'X-2' }], why: '来源' },
      invalid: [{ id: 'D-1' }, { id: 'D-1', related: [{ kind: 'item', target: 'I-1' }], why: '' }],
    },
    report: {
      valid: { issue: 'X-1', title: '报告', body: '**说明**', why: '汇报' },
      invalid: [{ title: '缺正文' }],
    },
    post_get: { valid: { id: 'P-1' }, invalid: [{}] },
    post_reply: {
      valid: { id: 'P-1', revision: 1, text: '回复', why: '说明' },
      invalid: [{ id: 'P-1', text: '缺版本' }],
    },
    chat_distill: {
      valid: { target: 'X-1', text: '从原页面继续。', messages: ['U-31', 'U-32'] },
      alsoValid: [{ target: 'D-1', text: '保留旧链接。' }],
      invalid: [
        { text: '缺目标' },
        { target: 'X-1', text: '' },
        { target: 'X-1', text: '一'.repeat(2001) },
        { target: 'X-1', text: '原页面', messages: [] },
        { target: 'X-1', text: '原页面', messages: ['U-31', 'U-31'] },
        { target: 'X-1', text: '原页面', messages: [31] },
        { target: 'X-1', text: '原页面', managerId: 'other' },
      ],
    },
    chat_skip: {
      valid: { messages: ['U-31'], reason: '已当场答复' },
      invalid: [
        { messages: ['U-31'] },
        { messages: [], reason: '无' },
        { messages: ['U-31'], reason: '' },
        { messages: ['U-31', 'U-31'], reason: '已答复' },
        { messages: 'U-31', reason: '已答复' },
        { messages: ['U-31'], reason: '已答复', managerId: 'other' },
      ],
    },
    chat_messages: {
      valid: {},
      alsoValid: [
        { status: 'all', limit: 30 },
        { status: 'pending', limit: 1 },
      ],
      invalid: [
        { status: 'distilled' },
        { limit: 0 },
        { limit: 31 },
        { limit: 1.5 },
        { managerId: 'other' },
      ],
    },
    reply: {
      valid: { id: 'D-1', revision: 2, text: '说明' },
      invalid: [{ id: 'D-1', text: '缺版本' }],
    },
    endorse: { valid: { proposalId: 'p1' }, invalid: [{ proposalId: 'p1', managerId: 'other' }] },
    dismiss: { valid: { proposalId: 'p1', reason: '重复' }, invalid: [{ proposalId: 'p1' }] },
    summary: { valid: {}, invalid: [{ managerId: 'other' }] },
    board_list: {
      valid: { kind: 'todo', issue: 'X-1', status: 'open', limit: 20 },
      invalid: [
        {},
        { kind: 'line' },
        { kind: 'todo', issue: 1 },
        { kind: 'todo', managerId: 'other' },
      ],
    },
    get: { valid: { id: 'D-1' }, invalid: [{}] },
    add: {
      valid: {
        kind: 'decision',
        issue: 'X-1',
        decision: { title: '问题', background: '背景' },
      },
      invalid: [
        { kind: 'line', line: {} },
        { kind: 'item', item: { title: '事项' } },
        { kind: 'decision', issue: 1, decision: { title: '问题', background: '背景' } },
      ],
    },
    update: {
      valid: { kind: 'decision', id: 'D-1', patch: { title: '新标题' }, why: '改写' },
      invalid: [
        { kind: 'decision', id: 'D-1', patch: { status: 'answered' }, why: '不能绕过 answer' },
        { kind: 'decision', id: 'D-1', patch: { blocks: ['I-1'] }, why: '已删除' },
      ],
    },
    verify: {
      valid: { id: 'D-1', commit: null, why: '查过了' },
      invalid: [{ id: 'D-1', commit: null }],
    },
    close: {
      valid: { kind: 'decision', id: 'D-1', status: 'withdrawn', reason: '已不需要' },
      invalid: [
        { kind: 'decision', id: 'D-1', status: 'answered', reason: '不能绕过 answer' },
        { kind: 'decision', id: 'D-1', status: 'expired' },
      ],
    },
    reopen: {
      valid: { id: 'D-1', reason: '情况变了，需要你重新看' },
      invalid: [{ id: 'D-1' }, { id: 'D-1', reason: '理由', status: 'open' }],
    },
    answer: {
      valid: { id: 'D-1', optionId: null, text: '先做协议' },
      invalid: [{ id: 'D-1', optionId: null, text: '先做协议', by: 'manager' }],
    },
    status: { valid: { text: '等验收' }, invalid: [{ text: '等验收', at: 10 }] },
  }
  for (const tool of MANAGER_TOOLS.tools) {
    const check = ajv.compile(tool.inputSchema)
    const sample = cases[tool.name]
    assert.ok(sample, `${tool.name} 缺契约样例`)
    for (const valid of [sample.valid, ...(sample.alsoValid ?? [])])
      assert.equal(check(valid), true, `${tool.name}: ${ajv.errorsText(check.errors)}`)
    for (const invalid of sample.invalid) assert.equal(check(invalid), false, tool.name)
  }
})

test('角色规则保持预算，允许说明选项推荐；经理自行归档自己的线，其他会话仍须同意', () => {
  const role = managerRoleRules('scope-token')
  // 给用户消息归纳与收尾提醒预留长度，仍限制整段常驻角色规则。
  assert.ok(role.length <= 6000, String(role.length))
  assert.match(role, /chat_messages.*chat_distill.*chat_skip/)
  assert.match(role, /scope-token/)
  assert.match(role, /Do not implement code yourself/)
  assert.match(role, /verify recorded basis/)
  assert.match(role, /repository is authoritative/)
  assert.match(role, /Read issue_get before issue_comment\/update\./)
  assert.match(role, /only the user can perform/)
  assert.match(role, /kind=request/)
  assert.match(role, /litch_manager.reply/)
  assert.match(role, /endorse useful work/)
  assert.match(role, /may include options and recommendations/)
  assert.match(role, /submits answers on the board or explicitly in chat/)
  assert.match(
    role,
    /Respect ignored decisions; reopen only after a material change, with a reason/,
  )
  assert.match(role, /never poll for comments/)
  assert.doesNotMatch(role, /mention decision titles only/)
  const sessions = managerSessionRules(4)
  for (const shared of [FRESH_BRIEF, WORKTREE_RULE, TITLE_LINE, outsideLitch(false)])
    assert.ok(sessions.includes(shared))
  assert.match(sessions, /at most 4 lines/)
  assert.match(sessions, /including event turns/)
  assert.match(sessions, /Do not call wrap_up/)
  assert.ok(!sessions.includes(archiveRule(false)))
  assert.match(sessions, /changes are landed \(for example, merged\) or discarded/)
  assert.match(
    sessions,
    /archive them directly with litch_sessions.archive without asking the user/,
  )
  assert.match(
    sessions,
    /Other sessions still require explicit user agreement on the board or in chat/,
  )
  assert.match(sessions, /initiation "propose"/)
  assert.match(sessions, /Never replace already-authorized direct delegation/)
})

test('经理区分已授权任务和自行发现的建议，关闭任务卡时回到看板', () => {
  const role = managerRoleRules('项目所有开发工作')
  assert.match(role, /Start authorized in-scope work/)
  assert.match(role, /Propose self-discovered work under session rules/)
  assert.match(role, /Review every workline card notification/)
  assert.match(
    role,
    /check landed commits and the issue’s todos for duplicates, then endorse useful work or dismiss with a reason/,
  )
  assert.match(role, /Do not recreate cards/)
  for (const taskCards of [true, false]) {
    const sessions = managerSessionRules(4, taskCards)
    assert.match(sessions, /work the user requested or approved.*initiation "user_asked"/)
    assert.match(sessions, /Scope alone does not authorize self-discovered work/)
    assert.match(sessions, /Raise out-of-scope work as a board decision first/)
    assert.doesNotMatch(sessions, /creating this manager authorized this delegation/)
    if (taskCards) {
      assert.match(sessions, /self-discovered work the user has not requested or approved/)
      assert.match(
        sessions,
        /incidental findings in line reports, review improvements or optional follow-ups/,
      )
      assert.match(sessions, /initiation "propose" and a full brief/)
      assert.match(sessions, /starts a line only when the user clicks Start/)
      assert.match(sessions, /Do not leave it only as a todo/)
      assert.match(sessions, /drop any corresponding todo with a reason that references the card/)
    } else {
      assert.match(sessions, /Record self-discovered work as todos or decisions under an issue/)
      assert.match(sessions, /user approval in a board decision before starting it/)
      assert.doesNotMatch(sessions, /initiation "propose"|reference the card|Suggestions tab/)
    }
  }
})

test('线的回报和首次、结束回合遵守草稿约束', () => {
  const line = managerLineRules('版本经理', MANAGER_DEFAULT_DISPATCH)
  assert.match(line, /版本经理/)
  assert.match(line, /没验：/)
  assert.match(line, /Do not send progress messages to the manager during work unless/)
  assert.match(line, /a major change, a major finding, or a decision needed to continue/)
  assert.match(line, /Otherwise, report once at the end of the turn/)
  assert.match(line, /outside this assignment.*initiation "propose".*full brief/)
  assert.match(line, /without waiting for the manager/)
  assert.match(line, /Do not just mention it in your report or do the extra work yourself/)
  assert.match(line, /do not duplicate it in wrap_up or send a separate message/)
  assert.match(line, /Follow the session card limits and wrap-up rules/)
  assert.match(line, /Never substitute cards for already-authorized work or unfinished parts/)
  const withoutCards = managerLineRules('版本经理', MANAGER_DEFAULT_DISPATCH, false)
  assert.match(withoutCards, /Report findings outside this assignment to the manager/)
  assert.doesNotMatch(withoutCards, /initiation "propose"/)
  assert.match(line, /Do not merge, push or release/)
  assert.match(line, /do not inherit litch_manager/)
  assert.match(managerOpenText('范围'), /Do not start lines yet/)
  assert.match(managerOpenText('范围'), /Write in the language of the scope text/)
  assert.match(managerOpenText('范围', '第一件事'), /Write in the language of the scope text/)
  assert.match(managerOpenText('范围', '  '), /Do not start lines yet/)
  const first = '立即调研\n保留原文'
  assert.ok(managerOpenText('范围', first).endsWith(first))
  assert.doesNotMatch(managerOpenText('范围', first), /Do not start lines yet/)
  assert.match(managerEndText('release'), /draft of release notes/)
  assert.doesNotMatch(managerEndText('blank'), /draft of release notes/)
  assert.match(
    managerEndText('blank'),
    /Archive your finished lines whose changes are landed or discarded without asking the user/,
  )
  assert.match(managerEndText('blank'), /Other sessions still require explicit user agreement/)
  assert.doesNotMatch(managerEndText('blank'), /Ask whether the user wants your lines archived/)
})

test('空范围不生成空标题，自动规则和用户设定分别表达', () => {
  assert.doesNotMatch(managerRoleRules(''), /Your scope:/)
  assert.doesNotMatch(managerRoleRules('  '), /Your scope:/)
  assert.doesNotMatch(managerRulesText('', '角色原文'), /Current scope:/)
  assert.ok(managerRulesText('', '角色原文').endsWith('角色原文'))
  assert.match(managerRulesText('', ''), /cleared the custom rules/)
  assert.doesNotMatch(managerOpenText(''), /scope text|scope:/)
  assert.match(managerOpenText(''), /Do not start lines yet/)
  assert.ok(managerOpenText('', '第一项任务').endsWith('第一项任务'))
  const rules = managerSettingsRules(MANAGER_DEFAULT_DISPATCH, MANAGER_DEFAULT_CONTACT)
  assert.match(rules, /share the working folder/)
  assert.match(rules, /Wait for unanswered decisions/)
  assert.doesNotMatch(rules, /desktop notification/i)
})

test('工作树开关只设默认值，两种状态都允许经理按任务覆盖，工作线按实际简报执行', () => {
  for (const worktree of [false, true]) {
    const dispatch = { ...MANAGER_DEFAULT_DISPATCH, worktree }
    const rules = managerSettingsRules(dispatch, MANAGER_DEFAULT_CONTACT)
    assert.match(rules, /default, not a requirement/)
    assert.match(rules, /Choose per task/)
    assert.match(rules, /worktree: true or false explicitly to override it for a line/)
    assert.match(
      rules,
      worktree
        ? /Use separate worktrees for work lines that modify code by default/
        : /By default, work lines that modify code share the working folder; serialize overlapping changes/,
    )
    const line = managerLineRules('经理', dispatch)
    assert.match(line, /Use the folder or worktree assigned in your brief/)
    assert.match(line, /do not create another worktree on your own/)
    assert.match(line, /preserve other lines’ edits/)
    assert.doesNotMatch(line, /Code work shares a folder|Code work uses the worktree/)
  }
})

test('Markdown 字段说明与看板渲染对应，标题及按钮文案仍是纯文本', () => {
  const fields = (name: string): any =>
    MANAGER_TOOLS.tools.find((tool) => tool.name === name)?.inputSchema.properties
  const add = fields('add')
  for (const schema of [
    add.decision.properties.background,
    add.decision.properties.options.items.properties.description,
    fields('issue_close').reason,
    fields('todo_update').reason,
    add.request.properties.description,
    add.why,
    fields('update').why,
    fields('close').reason,
    fields('status').text,
    fields('reply').text,
  ])
    assert.equal(schema.description, 'Markdown.')
  assert.doesNotMatch(add.request.properties.title.description ?? '', /Markdown/)
  assert.doesNotMatch(add.request.properties.buttonLabel.description ?? '', /Markdown/)
  // 怎么写只在命名空间说明里写一次
  assert.match(
    MANAGER_TOOLS.description ?? '',
    /Fields described as Markdown are rendered as Markdown/,
  )
})

test('经理、工作线和普通会话共用建议摘要规则；关闭卡片时不注入', () => {
  for (const rules of [
    managerSessionRules(10),
    managerLineRules('经理', MANAGER_DEFAULT_DISPATCH),
    sessionProposalRules(true),
    sessionProposalRules(false),
  ]) {
    assert.ok(rules.includes(PROPOSAL_SUMMARY_RULE))
    assert.equal(rules.split(PROPOSAL_SUMMARY_RULE).length, 2)
  }
  for (const rules of [
    managerSessionRules(10, false),
    managerLineRules('经理', MANAGER_DEFAULT_DISPATCH, false),
    sessionProposalRules(true, false),
  ])
    assert.ok(!rules.includes(PROPOSAL_SUMMARY_RULE))
  assert.match(PROPOSAL_SUMMARY_RULE, /first sentence of background.*problem.*worth doing/)
  assert.match(PROPOSAL_SUMMARY_RULE, /Keep generic working rules out of the brief/)
})

test('请求忽略只加可选字段，原字段和状态枚举不变；展示状态独立且取消优先', () => {
  const legacy = { requestId: 'R-1', revision: 1, delivered: false, text: '回复' }
  assert.ok(validate('SubmittedRequest', legacy))
  assert.ok(validate('SubmittedRequest', { ...legacy, ignored: true, text: '' }))
  assert.ok(validate('RequestResponse', { delivered: false, text: '', at: 1, ignored: true }))
  assert.equal(validate('SubmittedRequest', { ...legacy, ignored: 'yes' }), false)
  const response = { delivered: false, text: '', at: 1, ignored: true }
  assert.equal(managerRequestStatus({ status: 'replied', response }), 'ignored')
  assert.equal(managerRequestStatus({ status: 'cancelled', response }), 'cancelled')
  assert.equal(managerRequestStatus({ status: 'open', response: null }), 'open')
  assert.equal(
    managerRequestStatus({
      status: 'delivered',
      response: { ...response, ignored: false, delivered: true },
    }),
    'delivered',
  )
  assert.equal(
    managerRequestStatus({ status: 'replied', response: { ...response, ignored: false } }),
    'replied',
  )
})
