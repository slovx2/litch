// 迁移后快照样例必须与推导函数、排序与计数规则自洽：核心线与界面线对着它开发。
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  type ManagerIssueHeadV2,
  type ManagerIssueNumber,
  managerIssueMigratedText,
} from '../../protocol/src/manager-issue-v2.mjs'
import { managerIssueV2Samples, SAMPLE_NOW } from '../../protocol/src/manager-issue-v2-samples.mjs'
import {
  deriveIssueState,
  type IssueStateFacts,
  issueLinesCount,
  issueNeeds,
  issueStateRank,
} from '../src/manager-issue-state.mjs'

const { before, after } = managerIssueV2Samples

const factsOf = (head: ManagerIssueHeadV2): IssueStateFacts => ({
  issueId: head.id,
  outcome: head.outcome ?? null,
  endedAt: head.ended?.at ?? null,
  members: [
    ...after.objects.flatMap((object) =>
      object.issue === head.id || object.relatedIssues?.includes(head.id)
        ? [
            {
              id: object.id,
              role: object.issue === head.id ? ('owner' as const) : ('related' as const),
              pending: object.pending,
              at: object.createdAt,
            },
          ]
        : [],
    ),
    // 待办挂着但不参与推导
    ...after.todos
      .filter((todo) => todo.issue === head.id)
      .map((todo) => ({ id: todo.id, role: 'owner' as const, pending: true, at: todo.createdAt })),
  ],
  lines: after.lines.map((line) => ({
    threadId: line.threadId,
    issue: line.issue,
    archived: false,
    running: line.running,
    waitingUser: null,
    failed: null,
    lastActive: before.board.lines.find((old) => old.threadId === line.threadId)?.startedAt ?? null,
  })),
  manager: { session: 'idle', downAt: null, touchedInTurnAt: null },
  deliveries: { queuedSince: null, inFlightSince: null },
  untriagedCaptureAt: null,
  wait: head.wait ?? null,
  external: { ciWatchSince: null, replyPendingSince: null },
  lastActivity: head.updatedAt,
})

test('迁移后样例：每个 X-n 的状态、原因、依据时间、需要你与线数都等于推导结果', () => {
  for (const head of [...after.open.entries, ...after.ended.entries]) {
    const facts = factsOf(head)
    assert.deepEqual(
      deriveIssueState(facts, SAMPLE_NOW),
      { state: head.state, why: head.stateWhy, since: head.stateSince },
      head.id,
    )
    if (head.state === 'ended') continue
    assert.deepEqual(issueNeeds(facts), head.needs, head.id)
    assert.deepEqual(issueLinesCount(facts), head.lines, head.id)
    const todos = after.todos.filter((todo) => todo.issue === head.id)
    assert.deepEqual(
      head.todos,
      { open: todos.filter((todo) => todo.state === 'open').length, total: todos.length },
      head.id,
    )
  }
})

test('迁移后样例：attention 排序、计数与无 issue 分组一致', () => {
  const order = [...after.open.entries].sort(
    (a, b) =>
      (issueStateRank(a) ?? 9) - (issueStateRank(b) ?? 9) ||
      b.stateSince - a.stateSince ||
      Number(a.id.slice(2)) - Number(b.id.slice(2)),
  )
  assert.deepEqual(
    order.map((head) => head.id),
    after.open.entries.map((head) => head.id),
  )
  const count = (state: string) => after.open.entries.filter((head) => head.state === state).length
  assert.equal(after.open.counts.waiting, count('waiting'))
  assert.equal(after.open.counts.stuck, count('stuck'))
  assert.equal(after.open.counts.active, count('active'))
  assert.equal(after.open.counts.ended, after.ended.entries.length)
  assert.equal(after.open.counts.none, after.unassigned.total)
  assert.equal(after.unassigned.entries.length, after.unassigned.total)
  const pendingObjects = after.objects.filter((object) => object.pending)
  assert.equal(after.open.counts.needsYou, pendingObjects.length)
  assert.equal(
    after.unassigned.needs,
    pendingObjects.filter((object) => object.issue === null).length,
  )
  assert.equal(after.overview.waiting, count('waiting'))
  assert.deepEqual(
    after.overview.stuckIssues.map((one) => one.id),
    after.open.entries.filter((head) => head.state === 'stuck').map((head) => head.id),
  )
})

test('迁移前后对应：受阻转 wait、已解决与已关闭转结束、事项转待办、未归类清单齐全', () => {
  const byId = (id: ManagerIssueNumber) =>
    [...after.open.entries, ...after.ended.entries].find((head) => head.id === id)
  for (const old of before.issues) {
    const now = byId(old.id as ManagerIssueNumber)
    assert.ok(now, old.id)
    if (old.status === 'resolved') assert.equal(now.outcome, 'done')
    else if (old.status === 'closed') assert.equal(now.outcome, 'dropped')
    else assert.equal(now.outcome, undefined)
    if (old.status === 'blocked') assert.equal(now.wait?.what, old.blockedReason)
  }
  const states = Object.fromEntries(after.todos.map((todo) => [todo.id, todo.state]))
  assert.deepEqual(states, {
    'I-55': 'open',
    'I-56': 'open',
    'I-57': 'done',
    'I-58': 'open',
    'I-59': 'dropped',
  })
  const text = managerIssueMigratedText(after.migratedEvent)
  assert.match(text, /summary is the board home page.*board_list.*issue: "none"/)
  for (const id of ['D-38', 'S-p1', 'I-56', 't-cleanup', 'X-8', 'I-58'])
    assert.match(text, new RegExp(id))
})
