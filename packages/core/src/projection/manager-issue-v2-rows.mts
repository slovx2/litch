// issue 第二版的两种折叠显示：详情时间线的折叠（71 号 4.7），条目页按归属 issue 分组（8.4）。
import type {
  ManagerIssueEvent,
  ManagerIssueMembership,
  ManagerIssueNumber,
} from '../../../protocol/src/manager-issue-v2.mjs'
import type { ManagerBoardTopicView } from '../model-manager.mjs'
import type { ManagerIssueDiscussionRow, ManagerIssueRef } from '../model-manager-issue-v2.mjs'

type DiscussionEvent = Extract<ManagerIssueEvent, { kind: 'item_discussed' }>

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
  | {
      kind: 'discussion'
      objectId: DiscussionEvent['body']['id']
      count: number
      /** 当前显示顺序里的首尾，展开时按 events 的 entryId + role 标记。 */
      first: DiscussionEvent
      last: DiscussionEvent
      events: DiscussionEvent[]
    }

const isMinorEvent = (event: ManagerIssueEvent): boolean =>
  event.kind === 'related_changed' ||
  (event.kind === 'edited' && !event.body.fields.includes('origin'))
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
    } else if (event.kind === 'item_discussed') {
      const objectId = event.body.id
      const discussion = [event]
      while (end < events.length) {
        const next = events[end]!
        if (next.kind !== 'item_discussed' || next.body.id !== objectId) break
        discussion.push(next)
        end++
      }
      if (discussion.length >= 2) {
        rows.push({
          kind: 'discussion',
          objectId,
          count: discussion.length,
          first: event,
          last: discussion.at(-1)!,
          events: discussion,
        })
        at = end
        continue
      }
    } else if (isMinorEvent(event) || TODOS.has(event.kind)) {
      const todos = TODOS.has(event.kind)
      while (
        end < events.length &&
        (todos ? TODOS.has(events[end]!.kind) : isMinorEvent(events[end]!))
      )
        end++
      if (todos) {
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

const discussionKey = (row: Pick<ManagerIssueDiscussionRow, 'entryId' | 'role'>) =>
  JSON.stringify([row.entryId, row.role])

/** 展开讨论：按进入的位置隐藏更早的记录；只有本行的条目高亮，较新的讨论仍可读。 */
export function expandManagerIssueDiscussion(
  discussion: readonly ManagerIssueDiscussionRow[],
  events: readonly (DiscussionEvent | Extract<ManagerIssueEvent, { kind: 'item_resolved' }>)[],
): {
  earlier: ManagerIssueDiscussionRow[]
  entries: { entry: ManagerIssueDiscussionRow; highlighted: boolean }[]
} {
  const matches = new Set(
    events.flatMap((event) => (event.kind === 'item_discussed' ? [discussionKey(event.body)] : [])),
  )
  const start = discussion.findIndex((row) => matches.has(discussionKey(row)))
  const split = Math.max(0, start)
  return {
    earlier: discussion.slice(0, split),
    entries: discussion.slice(split).map((entry) => ({
      entry,
      highlighted: matches.has(discussionKey(entry)),
    })),
  }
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
      /** 组头状态点：refs 里有这条 issue 才有（核心补读到之前为 null） */
      state: ManagerIssueRef['state'] | null
      outcome: ManagerIssueRef['outcome'] | null
    }
  | { kind: 'item'; head: T; issue: ManagerItemGroupKey }

/**
 * 设备按 groupBy=issue 排好的条目：相邻两条归属不同就插一个组头（跨页时同一组的组头可能再出现一次）；
 * 收起的组只留组头。collapsed 由界面按设备 + 经理 + 页签记住（managerBoardMemory）。
 * refs 是 ManagerIssueV2View.refs：组头的状态与结果从这里取，条目没带标题时也用它的标题。
 */
export function groupManagerItemsByIssue<
  T extends Partial<ManagerIssueMembership> & { issueTitle?: string | null },
>(
  entries: readonly T[],
  collapsed: ReadonlySet<string> = new Set(),
  refs: Readonly<Record<string, ManagerIssueRef>> = {},
): ManagerItemRow<T>[] {
  const rows: ManagerItemRow<T>[] = []
  let header: Extract<ManagerItemRow<T>, { kind: 'group' }> | null = null
  for (const head of entries) {
    const issue = managerItemGroupKey(head)
    if (!header || header.issue !== issue) {
      const ref: ManagerIssueRef | undefined = issue === 'none' ? undefined : refs[issue]
      header = {
        kind: 'group',
        issue,
        title: issue === 'none' ? null : (head.issueTitle ?? ref?.title ?? null),
        count: 0,
        collapsed: collapsed.has(issue),
        state: ref?.state ?? null,
        outcome: ref?.outcome ?? null,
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

/**
 * 看板数据里出现的 issue 编号（条目与线的归属、相关）：核心据此补读组头要的列表头（ManagerIssueV2View.refs）。
 */
export function managerIssueRefIds(
  heads: Iterable<Partial<ManagerIssueMembership> | null | undefined>,
): ManagerIssueNumber[] {
  const ids = new Set<ManagerIssueNumber>()
  for (const head of heads) {
    if (!head) continue
    if (head.issue && head.issue !== 'none') ids.add(head.issue)
    for (const id of head.relatedIssues ?? []) ids.add(id)
  }
  return [...ids]
}

/** 看板话题里所有带归属的数据（工作线、分页的条目、条目页）上的编号 */
export function managerBoardIssueRefIds(
  view: { board: ManagerBoardTopicView['board'] } & {
    paging?: ManagerBoardTopicView['paging'] | undefined
    issues?: ManagerBoardTopicView['issues'] | undefined
  },
): ManagerIssueNumber[] {
  const pages = <T,>(record: Record<string, { entries: T[] }> | undefined) =>
    Object.values(record ?? {}).flatMap((page) => page.entries)
  return managerIssueRefIds([
    ...(view.board?.lines ?? []),
    ...(view.paging?.summary.lines.lines ?? []),
    ...(view.paging?.summary.initial.entries ?? []),
    ...pages(view.paging?.pages),
    ...(pages(view.issues?.pages) as Partial<ManagerIssueMembership>[]),
  ])
}

/**
 * 时间线里外部事件的可读说法（核心不带语言，界面按 key 取文案）。原始引用（飞书的 chatId:线程键）不给人读，
 * 只放在 ref/url 里留给链接或悬停；GitHub 的 owner/repo#n 本身可读，作 subject 写进句子。
 * byActor：行首已经写着外部账号（GitHub @alice、飞书 @王磊），句子用“评论了 …”这类以人为主语的说法。
 */
type GithubPhrase = 'comment' | 'review' | 'merged' | 'closed' | 'reopened' | 'message'
export interface ManagerIssueExternalPhrase {
  /** 文案键的后半段；byActor 时带 .by 后缀（CI 没有以人为主语的说法） */
  key:
    | `github.${GithubPhrase}`
    | `github.${GithubPhrase}.by`
    | `github.ci.${'success' | 'failure' | 'pending' | 'other'}`
    | 'feishu.message'
    | 'feishu.message.by'
  byActor: boolean
  /** 句子里的位置；飞书为 null */
  subject: string | null
  /** CI 结论原文（key 为 github.ci.other 时写进句子） */
  conclusion: string | null
  ref: string
  url: string | null
}
const CI_PASSED = new Set(['success', 'neutral', 'skipped'])
const CI_FAILED = new Set([
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'startup_failure',
])
const CI_RUNNING = new Set(['pending', 'queued', 'in_progress', 'requested', 'waiting'])
export function managerIssueExternalPhrase(
  event: Extract<ManagerIssueEvent, { kind: 'external' }>,
): ManagerIssueExternalPhrase {
  const { body, actor } = event
  const named = actor.kind === 'external' && !!actor.login
  const base = { ref: body.ref, url: body.url, conclusion: body.conclusion ?? null }
  if (body.provider === 'feishu')
    return {
      ...base,
      key: named ? 'feishu.message.by' : 'feishu.message',
      byActor: named,
      subject: null,
    }
  if (body.type === 'ci') {
    const value = body.conclusion?.toLowerCase() ?? 'pending'
    const ci = CI_PASSED.has(value)
      ? 'success'
      : CI_FAILED.has(value)
        ? 'failure'
        : CI_RUNNING.has(value)
          ? 'pending'
          : 'other'
    return { ...base, key: `github.ci.${ci}`, byActor: false, subject: body.ref }
  }
  return {
    ...base,
    key: named ? `github.${body.type}.by` : `github.${body.type}`,
    byActor: named,
    subject: body.ref,
  }
}
