import assert from 'node:assert/strict'
import test from 'node:test'
import { Ajv } from 'ajv'
import extension from '../../../protocol/extensions/manager-issue-chat.json' with { type: 'json' }
import {
  EXTERNAL_INTAKE_RULES,
  MANAGER_TOOLS,
  managerRoleRules,
} from '../src/client-tools-manager.mjs'
import { isManagerChatMessageId, managerChatErrorText } from '../src/client-tools-manager-chat.mjs'
import { EXTENSION } from '../src/device.mjs'
import { legacyManagerChatQuestion } from '../src/manager.mjs'
import {
  MANAGER_ISSUE_CHAT_METHOD as CHAT,
  MANAGER_ISSUE_CHAT_NOTIFICATION,
} from '../src/manager-issue-chat.mjs'
import {
  MANAGER_ISSUE_RELATED_EVENT_KINDS,
  MANAGER_ISSUE_STALE_EVENT_KINDS,
  MANAGER_ISSUE_TALK_EVENT_KINDS,
  parseManagerIssueChatTimelineCursor,
} from '../src/manager-issue-v2.mjs'
import { managerIssueV2Samples } from '../src/manager-issue-v2-samples.mjs'
import {
  formatSessionEvent,
  parseSessionEvent,
  type SessionChatRoutingCheck,
  type SessionEvent,
} from '../src/session-tree.mjs'

test('对话扩展：依赖 V2，标记页和按条读原文是分开的请求', () => {
  assert.equal(EXTENSION.managerIssueChat, extension.extension)
  const ajv = new Ajv({ strictSchema: false })
  const declaration = ajv.compile(extension.declaration.schema)
  assert.equal(declaration([EXTENSION.managerIssueChat]), false)
  assert.equal(declaration([EXTENSION.managerIssueV2, EXTENSION.managerIssueChat]), true)
  ajv.addSchema(extension, extension.extension)
  const validate = (method: string, field: 'params' | 'result', sample: unknown) => {
    const index = extension.parts.findIndex((part) => part.method === method)
    assert.notEqual(index, -1, method)
    const check = ajv.compile({ $ref: `${extension.extension}#/parts/${index}/${field}` })
    assert.ok(check(sample), JSON.stringify(check.errors))
  }
  const manager = { managerId: 'manager-1', threadId: 't-manager' }
  validate(CHAT.marks, 'params', manager)
  validate(CHAT.marks, 'result', managerIssueV2Samples.chat.marks)
  validate(CHAT.original, 'params', { ...manager, id: 'U-31' })
  validate(CHAT.original, 'result', { text: '登录后回到原页面。', attachments: 0 })
  validate(CHAT.original, 'result', null)
  validate(MANAGER_ISSUE_CHAT_NOTIFICATION.changed, 'params', { ...manager, ids: ['U-31'] })
})

test('对话快照：外部计数、旧时间补记以及按时间与序号分页', () => {
  const { after, chat } = managerIssueV2Samples
  assert.equal(after.open.total, chat.mine.total + chat.external.total)
  assert.equal(chat.mine.counts.external, chat.external.total)
  assert.equal(chat.mine.counts.stuck, 1)
  assert.equal(chat.external.counts.stuck, 1)
  assert.equal(chat.mine.entries[1]?.userInvolved, false, '仍等你的外部 issue 不折叠')
  const [latest, discussion, words] = chat.timeline.entries
  assert.ok(latest && discussion && words)
  assert.equal(discussion.kind, 'item_discussed')
  assert.equal(words.kind, 'user_words')
  assert.ok(latest.at > discussion.at && latest.seq < discussion.seq)
  assert.equal(discussion.at, words.at)
  assert.ok(discussion.seq > words.seq)
  assert.equal(chat.timeline.discussions['D-40'], 1)
  assert.equal(chat.discussion.id, discussion.body.entryId)
  assert.deepEqual(parseManagerIssueChatTimelineCursor(chat.timeline.nextCursor), [
    words.at,
    words.seq,
  ])
  for (const invalid of ['25', '[4]', '[4,0]', '[4,null]', '[4,5,6]', 'broken'])
    assert.equal(parseManagerIssueChatTimelineCursor(invalid), null)
  for (const kind of [discussion.kind, words.kind]) {
    assert.ok(MANAGER_ISSUE_TALK_EVENT_KINDS.includes(kind))
    assert.ok(MANAGER_ISSUE_STALE_EVENT_KINDS.includes(kind))
  }
  assert.ok(MANAGER_ISSUE_RELATED_EVENT_KINDS.includes(discussion.kind))
  assert.ok(!MANAGER_ISSUE_RELATED_EVENT_KINDS.includes(words.kind))
})

test('对话工具：注册在经理命名空间，编号只写进说明，缺消息给出候选', () => {
  for (const [name, required] of [
    ['chat_distill', ['target', 'text']],
    ['chat_skip', ['messages', 'reason']],
    ['chat_messages', []],
  ] as const) {
    const tool = MANAGER_TOOLS.tools.find((one) => one.name === name)
    assert.ok(tool)
    assert.deepEqual(tool.inputSchema.required, required)
    assert.doesNotMatch(JSON.stringify(tool.inputSchema), /"pattern"/)
  }
  assert.equal(isManagerChatMessageId('U-31'), true)
  assert.equal(isManagerChatMessageId('U-031'), false)
  assert.match(managerRoleRules(''), /U-n; chat_messages.*chat_distill.*chat_skip/)
  assert.match(EXTERNAL_INTAKE_RULES, /on GitHub.*accept it, reply and close it in the same turn/)
  assert.equal(
    managerChatErrorText.invalidMessage('U-31'),
    'U-31 is not a message the user typed in this manager conversation.',
  )
  assert.equal(
    managerChatErrorText.issueEnded('X-12'),
    'X-12 is ended. Reopen it with issue_reopen or choose another issue.',
  )
  const pending = managerChatErrorText.noTurnMessages(
    Array.from({ length: 11 }, (_, i) => ({
      id: `U-${i + 31}`,
      at: 0,
      excerpt: '字'.repeat(83),
    })),
  )
  assert.match(pending, /Pass messages explicitly/)
  assert.match(pending, /U-31 \(1970-01-01T00:00:00\.000Z\)/)
  assert.ok(pending.includes(`${'字'.repeat(80)}…`))
  assert.doesNotMatch(pending, /U-41/)
})

test('旧客户端看到归纳正文，但不会因空答案触发待答或失败的提示', () => {
  const { discussion } = managerIssueV2Samples.chat
  const legacy = legacyManagerChatQuestion(discussion)
  assert.equal(legacy.question, discussion.question)
  assert.equal(legacy.mode, 'manager')
  assert.equal(legacy.status, 'completed')
  assert.equal(legacy.messages, undefined)
  assert.equal(legacy.answer, ' ')
})

test('旧 wrap_up 提醒快照：加了 wrapUp 检查后整条消息逐字不变', () => {
  const remind: SessionEvent = {
    kind: 'remind',
    notes: [],
    pendingQuestions: [
      { title: 'Use <a> or <b>?', options: [{ label: 'A', answer: 'Use A' }], ignored: false },
    ],
  }
  // 从原有提醒出口采样，包含可见正文、模型说明和隐藏 JSON。
  const snapshot = String.raw`<litch-session-event kind="remind">
You ended your last turn without calling litch_sessions.wrap_up. This message is from Litch, not typed by the user.
Call litch_sessions.wrap_up now, with the suggested tasks your last reply implies or an empty list, then end your turn with at most one short line. Do not repeat or summarize your last reply: the user already has it.
当前未答问题 / Current unanswered questions:
仍有效就不要重问；过时用 litch_sessions.wrap_up 的 withdraw_questions 按题目原文撤回；改问先撤旧再问新。用户已忽略的题不要催问，过时则撤回。
Do not repeat valid questions. Withdraw obsolete questions by exact title using litch_sessions.wrap_up.withdraw_questions; withdraw before rephrasing. Do not remind the user about ignored questions; withdraw them if obsolete.
{"title":"Use \u003ca\u003e or \u003cb\u003e?","options":[{"label":"A","answer":"Use A"}],"ignored":false}
<!-- {"kind":"remind","notes":[],"pendingQuestions":[{"title":"Use <a\u003e or <b\u003e?","options":[{"label":"A","answer":"Use A"}],"ignored":false}]} -->
</litch-session-event>`
  assert.equal(formatSessionEvent(remind), snapshot)
  assert.equal(formatSessionEvent({ ...remind, checks: [{ name: 'wrapUp' }] }), snapshot)
})

test('对话收尾：单独提醒无需 wrap_up，支持合并、附加现状提示和限制摘录', () => {
  const chatRouting: SessionChatRoutingCheck = {
    name: 'chatRouting',
    messages: Array.from({ length: 12 }, (_, i) => ({
      id: `U-${i + 31}`,
      at: (14 * 60 + 2) * 60,
      excerpt: i === 0 ? '🙂'.repeat(125) : '回原页面\n继续',
    })),
  }
  const modelHint = 'Summaries out of date: X-12.'
  const reminder: SessionEvent = { kind: 'remind', notes: [], checks: [chatRouting] }
  const rendered = formatSessionEvent(reminder, modelHint)
  assert.match(rendered, /End-of-turn check: these messages the user typed/)
  assert.match(rendered, /litch_manager\.chat_distill/)
  assert.match(rendered, /chat_skip/)
  assert.match(rendered, /U-32 \(14:02\) "回原页面 继续"/)
  assert.ok(rendered.includes(`${'🙂'.repeat(120)}…`))
  assert.match(rendered, /and 2 more \(chat_messages lists them\)/)
  assert.doesNotMatch(rendered, /wrap_up|U-41/)
  assert.ok(rendered.includes(modelHint))
  const check = parseSessionEvent(rendered).event?.checks?.[0]
  assert.equal(check?.name === 'chatRouting' && check.messages.length, 10)
  const combined = formatSessionEvent({
    ...reminder,
    checks: [{ name: 'wrapUp' }, chatRouting],
  })
  assert.match(combined, /Call litch_sessions\.wrap_up now/)
  assert.match(combined, /litch_manager\.chat_distill/)
})
