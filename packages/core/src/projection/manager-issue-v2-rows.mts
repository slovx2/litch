// issue 第二版的两种折叠显示：详情时间线的折叠（71 号 4.7），条目页按归属 issue 分组（8.4）。
import type {
  ManagerIssueEvent,
  ManagerIssueMembership,
  ManagerIssueNumber,
} from '../../../protocol/src/manager-issue-v2.mjs'

/**
 * 时间线的一行。lineReports：同一条线连续多次回报、中间没有别的事件（≥2 次）；
 * minor：连续的标题正文修改、相关增删（≥2 条，“N 条小改动”）；todos：连续的待办增减（“经理待办 N 条变化”，1 条也折）。
 * 折起来的行点开就是 events 原样。
 */
export type ManagerIssueTimelineRow =
  | { kind: 'event'; event: ManagerIssueEvent }
  | { kind: 'lineReports'; threadId: string; title: string; events: ManagerIssueEvent[] }
  | { kind: 'minor'; events: ManagerIssueEvent[] }
  | { kind: 'todos'; events: ManagerIssueEvent[] }

const MINOR = new Set(['edited', 'related_changed'])
const TODOS = new Set(['todo_added', 'todo_closed'])

/** 按给定次序（时间线分页是新在前）折叠；不改变事件先后 */
export function foldManagerIssueTimeline(
  events: readonly ManagerIssueEvent[],
): ManagerIssueTimelineRow[] {
  const rows: ManagerIssueTimelineRow[] = []
  let at = 0
  while (at < events.length) {
    const event = events[at]!
    let end = at + 1
    if (event.kind === 'line_reported') {
      const thread = event.body.threadId
      while (
        end < events.length &&
        events[end]!.kind === 'line_reported' &&
        (events[end] as Extract<ManagerIssueEvent, { kind: 'line_reported' }>).body.threadId ===
          thread
      )
        end++
      if (end - at >= 2) {
        rows.push({
          kind: 'lineReports',
          threadId: thread,
          title: event.body.title,
          events: events.slice(at, end),
        })
        at = end
        continue
      }
    } else if (MINOR.has(event.kind) || TODOS.has(event.kind)) {
      const set = MINOR.has(event.kind) ? MINOR : TODOS
      while (end < events.length && set.has(events[end]!.kind)) end++
      if (set === TODOS) {
        rows.push({ kind: 'todos', events: events.slice(at, end) })
        at = end
        continue
      }
      if (end - at >= 2) {
        rows.push({ kind: 'minor', events: events.slice(at, end) })
        at = end
        continue
      }
      end = at + 1
    }
    rows.push({ kind: 'event', event })
    at = at + 1
  }
  return rows
}

/** 条目页分组的键：归属 X-n，或“不属于任何 issue”（未归类、迁移前的历史、不挂 issue 的线带出的） */
export type ManagerItemGroupKey = ManagerIssueNumber | 'none'
export const managerItemGroupKey = (head: Partial<ManagerIssueMembership>): ManagerItemGroupKey =>
  head.issue && head.issue !== 'none' ? head.issue : 'none'

export type ManagerItemRow<T> =
  | {
      kind: 'group'
      issue: ManagerItemGroupKey
      /** 组头标题（ObjectHead/IssueHead 的 issueTitle）；none 为 null */
      title: string | null
      /** 这一段已加载的条目数 */
      count: number
      collapsed: boolean
    }
  | { kind: 'item'; head: T; issue: ManagerItemGroupKey }

/**
 * 设备按 groupBy=issue 排好的条目：相邻两条归属不同就插一个组头（跨页时同一组的组头可能再出现一次）；
 * 收起的组只留组头。collapsed 由界面按设备 + 经理 + 页签记住（managerBoardMemory）。
 */
export function groupManagerItemsByIssue<
  T extends Partial<ManagerIssueMembership> & { issueTitle?: string | null },
>(entries: readonly T[], collapsed: ReadonlySet<string> = new Set()): ManagerItemRow<T>[] {
  const rows: ManagerItemRow<T>[] = []
  let header: Extract<ManagerItemRow<T>, { kind: 'group' }> | null = null
  for (const head of entries) {
    const issue = managerItemGroupKey(head)
    if (!header || header.issue !== issue) {
      header = {
        kind: 'group',
        issue,
        title: issue === 'none' ? null : (head.issueTitle ?? null),
        count: 0,
        collapsed: collapsed.has(issue),
      }
      rows.push(header)
    }
    header.count++
    if (!header.collapsed) rows.push({ kind: 'item', head, issue })
  }
  return rows
}

/**
 * 卡头编号旁的小标记：分组时只标“相关于 X-k”（归属已由组头表明）；平铺或按 issue 筛选时标“属于 X-n”，
 * 另有相关的一并给。都没有为 null。
 */
export function managerItemIssueMark(
  head: Partial<ManagerIssueMembership>,
  grouped: boolean,
): { owner: ManagerIssueNumber | null; related: ManagerIssueNumber[] } | null {
  const owner = !grouped && head.issue && head.issue !== 'none' ? head.issue : null
  const related = head.relatedIssues ?? []
  return owner || related.length ? { owner, related } : null
}
