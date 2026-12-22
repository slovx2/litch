// issue 第二版的编号、错误文本、旧连接投影与设备生成的提示。
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ISSUE_IDLE_SECONDS,
  isManagerIssueNumber,
  isManagerIssueOrigin,
  legacyClientIssueStatus,
  legacyIssueStatus,
  legacyIssueWaitingOn,
  legacyItemStatus,
  legacyToolIssueStatus,
  MANAGER_ISSUE_ORIGINS,
  MANAGER_ISSUE_V2_METHOD,
  type ManagerIssueEvent,
  managerIssueCapturedText,
  managerIssueErrorText,
  managerIssueEventBrief,
  managerIssueMemberKind,
  managerIssueMigratedText,
  managerIssueNoteText,
  managerIssueStaleHint,
  managerIssueUntriagedHint,
} from '../src/manager-issue-v2.mjs'

test('成员编号：条目、待办、线、X-n 各自识别，非法的返回 null', () => {
  assert.equal(managerIssueMemberKind('D-1'), 'decision')
  assert.equal(managerIssueMemberKind('R-2'), 'request')
  assert.equal(managerIssueMemberKind('P-3'), 'report')
  assert.equal(managerIssueMemberKind('S-proposal-1'), 'suggestion')
  assert.equal(managerIssueMemberKind('I-55'), 'todo')
  assert.equal(managerIssueMemberKind('thread:019a'), 'line')
  assert.equal(managerIssueMemberKind('X-12'), 'issue')
  for (const bad of ['X-0', 'D-0', 'thread:', 'S-', '#X-1', 'I-x'])
    assert.equal(managerIssueMemberKind(bad), null, bad)
  assert.equal(isManagerIssueNumber('X-7'), true)
  assert.equal(isManagerIssueNumber('X-07'), false)
  assert.equal(ISSUE_IDLE_SECONDS, 86400)
  assert.equal(new Set(Object.values(MANAGER_ISSUE_V2_METHOD)).size, 9)
  for (const method of Object.values(MANAGER_ISSUE_V2_METHOD))
    assert.match(method, /^litch\/manager\/issues?\//)
})

test('错误文本：缺 issue 列候选并说明 newIssue；派线另说明 noIssue；没有候选时直说', () => {
  const recent = Array.from({ length: 12 }, (_, i) => ({
    id: `X-${i + 1}` as const,
    title: `Issue ${i + 1}`,
  }))
  const missing = managerIssueErrorText.issueRequired(recent)
  assert.match(missing, /^issue is required\. Pass issue \(an open X-n\) or newIssue \{title\}\./)
  assert.match(missing, /Recently active: X-1 Issue 1, .*X-10 Issue 10\. Use summary to see all\./)
  assert.doesNotMatch(missing, /X-11/)
  assert.match(
    managerIssueErrorText.lineIssueRequired([]),
    /noIssue: true when this line serves no user issue/,
  )
  assert.match(managerIssueErrorText.lineIssueRequired([]), /no open issues yet; pass newIssue/)
  assert.equal(
    managerIssueErrorText.issueEnded('X-9', 'done', Date.UTC(2026, 11, 1, 23) / 1000),
    'X-9 ended as done on 2026-12-01. Reopen it with issue_reopen, or pass another issue or newIssue.',
  )
  assert.equal(
    managerIssueErrorText.onlyOneOwnership(true),
    'Pass only one of issue, newIssue or noIssue.',
  )
  assert.equal(
    managerIssueErrorText.closePending('X-12', ['D-40', 'R-7']),
    'X-12 still has pending items owned by it: D-40, R-7. Withdraw, cancel or move them first.',
  )
  assert.match(
    managerIssueErrorText.closeReplyOwed('X-12', ['org/repo#108']),
    /^X-12 has an accepted GitHub request without a result reply: org\/repo#108\. Reply with external_write \(purpose result\) first, or pass noReply/,
  )
  assert.equal(
    managerIssueNoteText.mergedRewrite('X-9', 'X-12'),
    'X-9 was merged into X-12; recorded under X-12.',
  )
  assert.equal(
    managerIssueErrorText.itemsBecameTodos,
    'Items became issue todos. Use todo_add with issue (an open X-n) or newIssue; todo_update to finish or drop.',
  )
})

test('旧连接投影：四态映射回 status、waiting 与旧事项状态', () => {
  assert.equal(legacyIssueStatus('active'), 'in_progress')
  assert.equal(legacyIssueStatus('stuck'), 'blocked')
  assert.equal(legacyIssueStatus('waiting'), 'open')
  assert.equal(legacyIssueStatus('ended', 'done'), 'resolved')
  assert.equal(legacyIssueStatus('ended', 'merged'), 'resolved')
  assert.equal(legacyIssueStatus('ended', 'dropped'), 'closed')
  assert.equal(legacyIssueWaitingOn('waiting'), 'user')
  assert.equal(legacyIssueWaitingOn('stuck'), 'agent')
  assert.equal(legacyIssueWaitingOn('ended'), null)
  assert.equal(
    legacyItemStatus({ state: 'open', owner: { kind: 'line', threadId: 't' } }),
    'running',
  )
  assert.equal(legacyItemStatus({ state: 'open', owner: { kind: 'manager' } }), 'backlog')
  assert.equal(legacyItemStatus({ state: 'done', owner: { kind: 'manager' } }), 'done')
  assert.equal(legacyItemStatus({ state: 'dropped', owner: { kind: 'manager' } }), 'deferred')
  assert.deepEqual(legacyClientIssueStatus('resolved', false), { action: 'close', outcome: 'done' })
  assert.deepEqual(legacyClientIssueStatus('closed', false), {
    action: 'close',
    outcome: 'dropped',
  })
  assert.deepEqual(legacyClientIssueStatus('open', true), { action: 'reopen' })
  assert.deepEqual(legacyClientIssueStatus('blocked', false), { action: 'none' })
  assert.deepEqual(legacyClientIssueStatus('resolved', true), { action: 'none' })
  assert.deepEqual(legacyToolIssueStatus('closed'), { action: 'close', outcome: 'dropped' })
  assert.deepEqual(legacyToolIssueStatus('in_progress'), { action: 'reject' })
})

const line = (kind: 'line_reported' | 'line_failed', title: string): ManagerIssueEvent =>
  kind === 'line_reported'
    ? {
        seq: 1,
        issueId: 'X-12',
        objectId: 'thread:t1',
        at: 1,
        actor: { kind: 'line', threadId: 't1', title },
        kind,
        body: { threadId: 't1', title, firstLine: 'done', unverified: 1 },
      }
    : {
        seq: 2,
        issueId: 'X-12',
        objectId: 'thread:t1',
        at: 2,
        actor: { kind: 'device' },
        kind,
        body: { threadId: 't1', title, error: null },
      }

test('提示：过时现状最多 5 个，未整理快速记录最多 10 条，空列表不出字', () => {
  const brief = managerIssueEventBrief(line('line_reported', 'L'))
  assert.equal(brief, 'line "L" reported')
  const hint = managerIssueStaleHint(
    Array.from({ length: 7 }, (_, i) => ({ id: `X-${i + 1}` as const, because: brief })),
  )
  assert.match(hint, /^Summaries out of date: X-1 \(line "L" reported\), /)
  assert.match(hint, /X-5 \(line "L" reported\)\. Update with issue_update patch\.summary\.$/)
  assert.doesNotMatch(hint, /X-6/)
  assert.equal(managerIssueStaleHint([]), '')
  assert.equal(managerIssueUntriagedHint([]), '')
  const untriaged = managerIssueUntriagedHint(
    Array.from({ length: 11 }, (_, i) => ({ id: `X-${i + 1}` as const, title: `t${i}` })),
  )
  assert.match(untriaged, /X-10 "t9"/)
  assert.doesNotMatch(untriaged, /X-11/)
  assert.match(
    managerIssueCapturedText('X-17', '手机通知太吵'),
    /^The user captured X-17:\n\n手机通知太吵\n\n/,
  )
  assert.match(managerIssueEventBrief(line('line_failed', 'L')), /failed/)
  assert.deepEqual(MANAGER_ISSUE_ORIGINS, ['feishu', 'github', 'user', 'manager', 'other'])
  for (const origin of MANAGER_ISSUE_ORIGINS) assert.equal(isManagerIssueOrigin(origin), true)
  for (const bad of ['', 'slack', 'bot', null, 1]) assert.equal(isManagerIssueOrigin(bad), false)
  assert.equal(
    managerIssueEventBrief({
      seq: 3,
      issueId: 'X-12',
      objectId: null,
      at: 3,
      actor: { kind: 'user' },
      kind: 'edited',
      body: { fields: ['origin'], origin: { from: 'feishu', to: 'user' } },
    }),
    'origin (feishu -> user) edited',
  )
})

test('迁移事件：讲新规则，按类型列未归类（每类至多 30 个），空的段落不出现', () => {
  const text = managerIssueMigratedText({
    unassigned: {
      decisions: Array.from({ length: 32 }, (_, i) => `D-${i + 1}`),
      requests: [],
      suggestions: ['S-p1'],
      todos: ['I-3'],
      lines: [],
    },
    waitingOnUser: ['X-4'],
    followUpResumed: [],
    blocked: ['X-5'],
    todosLostNotes: [],
  })
  assert.match(text, /issues \(X-n\) are now containers/)
  assert.match(text, /noIssue: true/)
  assert.match(text, /decisions: D-1, .*D-30 and 2 more; suggestions: S-p1; todos: I-3\./)
  assert.match(text, /waiting for the user.*X-4/)
  assert.match(text, /overdue wait.*X-5/)
  assert.doesNotMatch(text, /For you requests:|Follow-up was paused|why and unverified/)
})
