// X-n 四态推导逐条覆盖（纯函数，规则顺序见 src/manager-issue-state.mts）。
import assert from 'node:assert/strict'
import test from 'node:test'
import { ISSUE_IDLE_SECONDS } from '../../protocol/src/manager-issue-v2.mjs'
import {
  deriveIssueState,
  type IssueLineFact,
  type IssueMemberFact,
  type IssueStateFacts,
  issueIdleCutoff,
  issueLastActivity,
  issueStateBase,
  issueStateRank,
  issueStateRow,
  resolveIssueState,
} from '../src/manager-issue-state.mjs'

const NOW = 2_000_000_000
const HOUR = 3600
/** 默认：未结束、一小时前有动静、没有任何更强的事实（→ 进行中 · 近期） */
const facts = (patch: Partial<IssueStateFacts> = {}): IssueStateFacts => ({
  issueId: 'X-12',
  outcome: null,
  endedAt: null,
  members: [],
  lines: [],
  manager: { session: 'idle', downAt: null, touchedInTurnAt: null },
  deliveries: { queuedSince: null, inFlightSince: null },
  untriagedCaptureAt: null,
  wait: null,
  external: { ciWatchSince: null, replyPendingSince: null },
  lastActivity: NOW - HOUR,
  ...patch,
})
const member = (
  patch: Partial<IssueMemberFact> & Pick<IssueMemberFact, 'id'>,
): IssueMemberFact => ({
  role: 'owner',
  pending: true,
  at: NOW - 2 * HOUR,
  ...patch,
})
const line = (patch: Partial<IssueLineFact> = {}): IssueLineFact => ({
  threadId: 't1',
  issue: 'X-12',
  archived: false,
  running: false,
  waitingUser: null,
  failed: null,
  lastActive: NOW - 3 * HOUR,
  ...patch,
})
const derive = (patch: Partial<IssueStateFacts> = {}) => deriveIssueState(facts(patch), NOW)

test('第 1 条：已结束压过一切，why 是结束结果，since 是结束时间', () => {
  for (const outcome of ['done', 'dropped', 'merged'] as const)
    assert.deepEqual(
      derive({
        outcome,
        endedAt: NOW - 5,
        members: [member({ id: 'D-1' })],
        lines: [line({ running: true })],
      }),
      { state: 'ended', why: outcome, since: NOW - 5 },
    )
  assert.equal(issueStateRank({ state: 'ended' }), null)
})

test('第 2 条：归属的待答决策、请你做、待开始建议 → 等你，since 取最新的待处理', () => {
  for (const id of ['D-1', 'R-2', 'S-p1'] as const)
    assert.deepEqual(derive({ members: [member({ id })] }), {
      state: 'waiting',
      why: 'needs',
      since: NOW - 2 * HOUR,
    })
  const row = issueStateRow(
    facts({ members: [member({ id: 'D-1', at: NOW - 9 }), member({ id: 'R-2', at: NOW - 3 })] }),
  )
  assert.deepEqual(row.base, { kind: 'fixed', state: 'waiting', why: 'needs', since: NOW - 3 })
  assert.deepEqual(row.needs, { count: 2, related: 0 })
})

test('第 2 条：相关条目同样算等你，并计入 needs.related', () => {
  const related = facts({ members: [member({ id: 'D-41', role: 'related' })] })
  assert.equal(deriveIssueState(related, NOW).state, 'waiting')
  assert.deepEqual(issueStateRow(related).needs, { count: 1, related: 1 })
})

test('第 2 条：已处理的条目、报告、待办、相关 issue 都不让 issue 变成等你', () => {
  const members = [
    member({ id: 'D-1', pending: false }),
    member({ id: 'P-3' }),
    member({ id: 'I-55' }),
    member({ id: 'X-15', role: 'related' }),
  ]
  assert.deepEqual(derive({ members }), { state: 'active', why: 'recent', since: NOW - HOUR })
  assert.deepEqual(issueStateRow(facts({ members })).needs, { count: 0, related: 0 })
})

test('第 2 条：本 issue 的线等审批或输入、未处理的问题 → 等你，压过线在跑和线失败', () => {
  const asking = line({ running: true, waitingUser: { at: NOW - 60 } })
  const failed = line({ threadId: 't2', failed: { at: NOW - 30 } })
  assert.deepEqual(derive({ lines: [asking, failed] }), {
    state: 'waiting',
    why: 'needs',
    since: NOW - 60,
  })
  assert.deepEqual(issueStateRow(facts({ lines: [asking] })).needs, { count: 1, related: 0 })
})

test('显式不挂 issue 的线、别的 issue 的线、已归档的线不影响本 issue', () => {
  const others = [
    line({ issue: 'none', waitingUser: { at: NOW }, failed: { at: NOW }, running: true }),
    line({ threadId: 't2', issue: 'X-99', running: true, failed: { at: NOW } }),
    line({ threadId: 't3', issue: null, running: true }),
    line({ threadId: 't4', archived: true, failed: { at: NOW }, waitingUser: { at: NOW } }),
  ]
  assert.deepEqual(derive({ lines: others }), { state: 'active', why: 'recent', since: NOW - HOUR })
  assert.deepEqual(issueStateRow(facts({ lines: others })).lines, {
    running: 0,
    failed: 0,
    total: 0,
  })
})

test('第 3 条：本 issue 有线失败 → 卡住，压过线在跑、经理在处理和外部等待', () => {
  assert.deepEqual(
    derive({
      lines: [line({ failed: { at: NOW - 100 } }), line({ threadId: 't2', running: true })],
      manager: { session: 'running', downAt: null, touchedInTurnAt: NOW - 5 },
      external: { ciWatchSince: NOW - 10, replyPendingSince: null },
    }),
    { state: 'stuck', why: 'line_failed', since: NOW - 100 },
  )
  assert.deepEqual(
    issueStateRow(
      facts({ lines: [line({ failed: { at: NOW } }), line({ threadId: 't2', running: true })] }),
    ).lines,
    { running: 1, failed: 1, total: 2 },
  )
})

test('第 4 条：经理停了而投递在排队或快速记录未整理 → 卡住 · 经理未运行', () => {
  const down = { session: 'down' as const, downAt: NOW - 50, touchedInTurnAt: null }
  assert.deepEqual(
    derive({ manager: down, deliveries: { queuedSince: NOW - 200, inFlightSince: null } }),
    { state: 'stuck', why: 'manager_down', since: NOW - 50 },
  )
  assert.deepEqual(derive({ manager: down, untriagedCaptureAt: NOW - 20 }), {
    state: 'stuck',
    why: 'manager_down',
    since: NOW - 20,
  })
  // 经理停了但没有等它处理的东西：不算卡住
  assert.equal(derive({ manager: down }).why, 'recent')
  // 经理没停，只是空闲：未整理的记录不让它卡住
  assert.equal(derive({ untriagedCaptureAt: NOW - 20 }).why, 'recent')
})

test('第 5 条：本 issue 有线在跑 → 进行中 · 线，压过经理在处理', () => {
  assert.deepEqual(
    derive({
      lines: [line({ running: true, lastActive: NOW - 40 })],
      deliveries: { queuedSince: NOW - 10, inFlightSince: null },
    }),
    { state: 'active', why: 'line', since: NOW - 40 },
  )
})

test('第 6 条：经理本回合动过它，或关于它的投递在排队、在途 → 进行中 · 经理', () => {
  assert.deepEqual(
    derive({ manager: { session: 'running', downAt: null, touchedInTurnAt: NOW - 7 } }),
    { state: 'active', why: 'manager', since: NOW - 7 },
  )
  assert.deepEqual(derive({ deliveries: { queuedSince: NOW - 9, inFlightSince: null } }), {
    state: 'active',
    why: 'manager',
    since: NOW - 9,
  })
  assert.equal(derive({ deliveries: { queuedSince: null, inFlightSince: NOW - 9 } }).why, 'manager')
  // 回合不在跑时残留的“动过”不算
  assert.equal(
    derive({ manager: { session: 'idle', downAt: null, touchedInTurnAt: NOW - 7 } }).why,
    'recent',
  )
  // 快速记录刚建：投递排队 → 进行中 · 经理处理中
  assert.equal(
    derive({
      untriagedCaptureAt: NOW - 1,
      deliveries: { queuedSince: NOW - 1, inFlightSince: null },
    }).why,
    'manager',
  )
})

test('第 7 条：CI、回写、经理标的等待 → 卡住 · 等外部，压过闲置', () => {
  const old = NOW - 3 * ISSUE_IDLE_SECONDS
  assert.deepEqual(
    derive({ external: { ciWatchSince: NOW - 1380, replyPendingSince: null }, lastActivity: old }),
    { state: 'stuck', why: 'external_ci', since: NOW - 1380 },
  )
  assert.equal(
    derive({ external: { ciWatchSince: null, replyPendingSince: NOW - 5 } }).why,
    'external_github',
  )
  for (const [on, why] of [
    ['github', 'external_github'],
    ['feishu', 'external_feishu'],
    ['other', 'external_other'],
  ] as const)
    assert.deepEqual(
      derive({ wait: { on, what: 'x', checkAt: NOW - 10, at: NOW - 99 }, lastActivity: old }),
      { state: 'stuck', why, since: NOW - 99 },
    )
  // 设备观察到的在前
  assert.equal(
    derive({
      wait: { on: 'other', what: 'x', checkAt: NOW, at: NOW },
      external: { ciWatchSince: NOW - 3, replyPendingSince: null },
    }).why,
    'external_ci',
  )
  // 线在跑时等待不生效（线开始跑时设备另行清掉 wait）
  assert.equal(
    derive({
      wait: { on: 'other', what: 'x', checkAt: NOW, at: NOW },
      lines: [line({ running: true })],
    }).why,
    'line',
  )
})

test('第 8、9 条：24 小时阈值边界，正好 86400 秒仍算近期，多一秒就闲置', () => {
  assert.deepEqual(derive({ lastActivity: NOW - ISSUE_IDLE_SECONDS }), {
    state: 'active',
    why: 'recent',
    since: NOW - ISSUE_IDLE_SECONDS,
  })
  assert.deepEqual(derive({ lastActivity: NOW - ISSUE_IDLE_SECONDS - 1 }), {
    state: 'stuck',
    why: 'idle',
    since: NOW - ISSUE_IDLE_SECONDS - 1,
  })
  // SQL 的分界与内存判定一致：last_activity >= cutoff 为近期
  assert.equal(issueIdleCutoff(NOW), NOW - ISSUE_IDLE_SECONDS)
})

test('待办不参与推导：未完成的待办只算动静，不让 issue 等你或卡住', () => {
  const todos = [member({ id: 'I-1' }), member({ id: 'I-2' })]
  assert.equal(derive({ members: todos }).state, 'active')
  assert.equal(derive({ members: todos, lastActivity: NOW - 2 * ISSUE_IDLE_SECONDS }).why, 'idle')
})

test('落库与读时判定：只剩第 8、9 条时存 soft，换算结果与一次性推导一致', () => {
  const soft = facts({ lastActivity: NOW - ISSUE_IDLE_SECONDS })
  assert.deepEqual(issueStateBase(soft), { kind: 'soft' })
  for (const now of [NOW, NOW + 1, NOW + ISSUE_IDLE_SECONDS])
    assert.deepEqual(
      resolveIssueState(issueStateBase(soft), soft.lastActivity, now),
      deriveIssueState(soft, now),
    )
  assert.equal(issueStateRank(resolveIssueState({ kind: 'soft' }, NOW, NOW)), 2)
  assert.equal(issueStateRank(resolveIssueState({ kind: 'soft' }, 0, NOW)), 1)
  assert.equal(issueStateRank({ state: 'waiting' }), 0)
})

test('最近一次动静取时间线、现状、线活动与创建时间中最晚的', () => {
  assert.equal(
    issueLastActivity({
      latestEventAt: 100,
      summaryAt: 300,
      lineActivity: [null, 250],
      createdAt: 10,
    }),
    300,
  )
  assert.equal(
    issueLastActivity({ latestEventAt: null, summaryAt: null, lineActivity: [], createdAt: 10 }),
    10,
  )
})
