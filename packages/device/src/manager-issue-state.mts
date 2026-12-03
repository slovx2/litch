// X-n 的四态推导（等你、卡住、进行中、已结束）。规则全在这里，顺序就是优先级；输入由设备从成员表、
// 会话树、投递队列和外部观察收集，函数本身不读库、不看时钟以外的东西。
// 落库分两步：issueStateBase 算与时间无关的部分（存进 issue_state），只剩“近期有动静 / 闲置”时返回 soft，
// 读列表时再用 resolveIssueState 按 last_activity 与当前时间判定；deriveIssueState 是两步合起来。
import {
  ISSUE_IDLE_SECONDS,
  MANAGER_ISSUE_STATE_RANK,
  type ManagerIssueMemberId,
  type ManagerIssueNumber,
  type ManagerIssueOpenState,
  type ManagerIssueOutcome,
  type ManagerIssueState,
  type ManagerIssueStateWhy,
  type ManagerIssueWait,
  managerIssueMemberKind,
} from '../../protocol/src/manager-issue-v2.mjs'

/** 成员表反查到的对象（归属或相关到本 issue）。 */
export interface IssueMemberFact {
  id: ManagerIssueMemberId
  role: 'owner' | 'related'
  /**
   * 等用户处理：未答且未忽略的决策、未处理的请你做、用户待开始的建议（与侧栏“待处理”同一判定）。
   * 报告、待办、X-n 的这个值不参与推导。
   */
  pending: boolean
  /** 对象新建（或重新变成待处理）的时间，等你的 since 取其中最新的 */
  at: number
}

/** 候选工作线；只有归属本 issue、未归档的参与推导，noIssue（'none'）和别的 issue 的线一律忽略。 */
export interface IssueLineFact {
  threadId: string
  issue: ManagerIssueNumber | 'none' | null
  archived: boolean
  /** 占并发名额（在跑的回合、后台任务；等审批也算） */
  running: boolean
  /** 线上等用户的审批、输入，或未被经理处理的异步/收尾问题；没有为 null */
  waitingUser: { at: number } | null
  /**
   * 最近一个回合以失败或引擎错误结束、之后没有新回合，且经理没用 ackFailure 确认；没有为 null。
   * 线重新跑起来、被归档、改归属或被确认时由收集方给 null。
   */
  failed: { at: number } | null
  /** 最近回合开始或回报的时间 */
  lastActive: number | null
}

export interface IssueStateFacts {
  issueId: ManagerIssueNumber
  outcome: ManagerIssueOutcome | null
  endedAt: number | null
  members: readonly IssueMemberFact[]
  lines: readonly IssueLineFact[]
  manager: {
    /** running 正在跑回合；idle 空闲可唤醒；down 被用户停止、出错或已结束 */
    session: 'running' | 'idle' | 'down'
    /** 进入 down 的时间 */
    downAt: number | null
    /** 正在跑的回合里动过本 issue 或它的对象的时间；没动过或没在跑为 null */
    touchedInTurnAt: number | null
  }
  /** 关于本 issue 的投递：最早一条排队未送、最早一条在途的入队时间 */
  deliveries: { queuedSince: number | null; inFlightSince: number | null }
  /** 未整理的快速记录（capture.triaged=false）的记录时间 */
  untriagedCaptureAt: number | null
  wait: ManagerIssueWait | null
  /** 设备观察到的外部等待：绑定 PR 的 CI 观察未完成；本 issue 的外部回写发送中或结果未知 */
  external: { ciWatchSince: number | null; replyPendingSince: number | null }
  /** 最近一次动静，用 issueLastActivity 算 */
  lastActivity: number
}

export interface IssueNeedsCount {
  count: number
  related: number
}
export interface IssueLinesCount {
  running: number
  failed: number
  total: number
}

/** 与时间无关的推导结果：fixed 已定；soft 只剩第 8、9 条（近期有动静则进行中，否则闲置卡住）。 */
export type IssueStateBase =
  | { kind: 'fixed'; state: ManagerIssueState; why: ManagerIssueStateWhy; since: number }
  | { kind: 'soft' }

export interface IssueStateRow {
  base: IssueStateBase
  needs: IssueNeedsCount
  lines: IssueLinesCount
  lastActivity: number
}

export interface IssueStateResult {
  state: ManagerIssueState
  why: ManagerIssueStateWhy
  since: number
}

const latest = (values: readonly (number | null | undefined)[]) => {
  const known = values.filter((value): value is number => typeof value === 'number')
  return known.length ? Math.max(...known) : null
}
const earliest = (values: readonly (number | null | undefined)[]) => {
  const known = values.filter((value): value is number => typeof value === 'number')
  return known.length ? Math.min(...known) : null
}

/** 最近一次动静：本 issue 时间线（含相关对象的事件）、现状更新、本 issue 的线最近回合开始或回报中最晚的。 */
export function issueLastActivity(parts: {
  latestEventAt: number | null
  summaryAt: number | null
  lineActivity: readonly (number | null)[]
  createdAt: number
}): number {
  return latest([parts.latestEventAt, parts.summaryAt, ...parts.lineActivity, parts.createdAt]) ?? 0
}

/** 本 issue 的线：归属本 issue 且未归档。 */
export function issueOwnLines(facts: Pick<IssueStateFacts, 'issueId' | 'lines'>): IssueLineFact[] {
  return facts.lines.filter((line) => line.issue === facts.issueId && !line.archived)
}

/** 需要你：对象集里的待处理条目（归属与相关），加本 issue 的线的待答请求（算归属）。待办、报告、X-n 不计。 */
export function issueNeeds(
  facts: Pick<IssueStateFacts, 'issueId' | 'members' | 'lines'>,
): IssueNeedsCount {
  let count = 0
  let related = 0
  for (const member of facts.members) {
    const kind = managerIssueMemberKind(member.id)
    if (!member.pending || (kind !== 'decision' && kind !== 'request' && kind !== 'suggestion'))
      continue
    count++
    if (member.role === 'related') related++
  }
  count += issueOwnLines(facts).filter((line) => line.waitingUser).length
  return { count, related }
}

export function issueLinesCount(
  facts: Pick<IssueStateFacts, 'issueId' | 'lines'>,
): IssueLinesCount {
  const own = issueOwnLines(facts)
  return {
    running: own.filter((line) => line.running).length,
    failed: own.filter((line) => line.failed).length,
    total: own.length,
  }
}

/** 推导规则的第 1–7 条；都不成立时返回 soft。 */
export function issueStateBase(facts: IssueStateFacts): IssueStateBase {
  const fixed = (state: ManagerIssueState, why: ManagerIssueStateWhy, since: number | null) =>
    ({ kind: 'fixed', state, why, since: since ?? facts.lastActivity }) as const
  // 1 已结束
  if (facts.outcome) return fixed('ended', facts.outcome, facts.endedAt)
  const own = issueOwnLines(facts)
  // 2 等你：对象集里有待处理条目，或本 issue 的线有等用户的请求
  const pendingAt = facts.members
    .filter((member) => {
      const kind = managerIssueMemberKind(member.id)
      return member.pending && (kind === 'decision' || kind === 'request' || kind === 'suggestion')
    })
    .map((member) => member.at)
  const lineAsks = own.flatMap((line) => (line.waitingUser ? [line.waitingUser.at] : []))
  if (pendingAt.length || lineAsks.length)
    return fixed('waiting', 'needs', latest([...pendingAt, ...lineAsks]))
  // 3 线失败
  const failedAt = own.flatMap((line) => (line.failed ? [line.failed.at] : []))
  if (failedAt.length) return fixed('stuck', 'line_failed', latest(failedAt))
  // 4 经理没在运行，而投递在排队或快速记录未整理
  const queued = facts.deliveries.queuedSince ?? facts.deliveries.inFlightSince
  if (facts.manager.session === 'down' && (queued !== null || facts.untriagedCaptureAt !== null))
    return fixed(
      'stuck',
      'manager_down',
      latest([facts.manager.downAt, earliest([queued, facts.untriagedCaptureAt])]),
    )
  // 5 线在跑
  const running = own.filter((line) => line.running)
  if (running.length) return fixed('active', 'line', latest(running.map((line) => line.lastActive)))
  // 6 经理本回合动过它，或关于它的投递在排队、在途
  const turn = facts.manager.session === 'running' ? facts.manager.touchedInTurnAt : null
  if (turn !== null || queued !== null)
    return fixed(
      'active',
      'manager',
      latest([turn, earliest([facts.deliveries.queuedSince, facts.deliveries.inFlightSince])]),
    )
  // 7 等外部：设备观察到的在前，经理标的 wait 在后
  if (facts.external.ciWatchSince !== null)
    return fixed('stuck', 'external_ci', facts.external.ciWatchSince)
  if (facts.external.replyPendingSince !== null)
    return fixed('stuck', 'external_github', facts.external.replyPendingSince)
  if (facts.wait)
    return fixed(
      'stuck',
      facts.wait.on === 'github'
        ? 'external_github'
        : facts.wait.on === 'feishu'
          ? 'external_feishu'
          : 'external_other',
      facts.wait.at,
    )
  return { kind: 'soft' }
}

/** 第 8、9 条：最近一次动静距今不超过 ISSUE_IDLE_SECONDS 为进行中，否则卡住 · 闲置。 */
export function resolveIssueState(
  base: IssueStateBase,
  lastActivity: number,
  now: number,
): IssueStateResult {
  if (base.kind === 'fixed') return { state: base.state, why: base.why, since: base.since }
  return now - lastActivity <= ISSUE_IDLE_SECONDS
    ? { state: 'active', why: 'recent', since: lastActivity }
    : { state: 'stuck', why: 'idle', since: lastActivity }
}

/** issue_state 一行要存的推导结果（不含时间相关的最终判定）。 */
export function issueStateRow(facts: IssueStateFacts): IssueStateRow {
  return {
    base: issueStateBase(facts),
    needs: issueNeeds(facts),
    lines: issueLinesCount(facts),
    lastActivity: facts.lastActivity,
  }
}

export function deriveIssueState(facts: IssueStateFacts, now: number): IssueStateResult {
  return resolveIssueState(issueStateBase(facts), facts.lastActivity, now)
}

/** 列表排序键：等你 0、卡住 1、进行中 2；soft 行按当前时间换算。已结束返回 null。 */
export function issueStateRank(result: Pick<IssueStateResult, 'state'>): number | null {
  return result.state === 'ended'
    ? null
    : MANAGER_ISSUE_STATE_RANK[result.state as ManagerIssueOpenState]
}

/** soft 行判闲置的分界：last_activity 小于它即闲置。SQL 与内存判定共用。 */
export const issueIdleCutoff = (now: number) => now - ISSUE_IDLE_SECONDS
