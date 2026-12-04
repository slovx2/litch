// issue 第二版列表的纯函数：筛选规范化与查询参数、行落在哪个分组、通知带来的新列表头就地挪动，
// 以及列表行、时间线折叠、条目页按 issue 分组这些界面共用的显示数据。核心缓存、模拟核心和两端界面共用。
import {
  MANAGER_ISSUE_SEARCH_MAX,
  MANAGER_ISSUE_SEARCH_MIN,
  type ManagerIssueEvent,
  type ManagerIssueHeadV2,
  type ManagerIssueListParams,
  type ManagerIssueListScope,
  type ManagerIssueNumber,
  type ManagerIssueOpenState,
  type ManagerIssueOutcome,
  type ManagerIssueStateWhy,
  type ManagerIssueWait,
} from '../../../protocol/src/manager-issue-v2.mjs'
import { MANAGER_PAGE_SIZE } from '../../../protocol/src/manager-paging.mjs'
import type {
  ManagerIssueFilter,
  ManagerIssueGroupView,
  ManagerIssueListView,
} from '../model-manager-issue-v2.mjs'

const OPEN: readonly ManagerIssueOpenState[] = ['waiting', 'stuck', 'active']
const SOURCES = ['github', 'feishu', 'none'] as const
const NEEDS = ['any', 'owned', 'relatedOnly'] as const

/** 规范化：数组按固定次序去重、空的去掉、搜索去首尾空白；缓存与记忆都按它的结果算键。 */
export function normalizeIssueFilter(filter: ManagerIssueFilter = {}): ManagerIssueFilter {
  const states = OPEN.filter((state) => filter.states?.includes(state))
  const sources = SOURCES.filter((source) => filter.sources?.includes(source))
  const text = filter.text?.trim().slice(0, MANAGER_ISSUE_SEARCH_MAX)
  return {
    ...(states.length && states.length < OPEN.length ? { states } : {}),
    ...(filter.needs && NEEDS.includes(filter.needs) ? { needs: filter.needs } : {}),
    ...(sources.length ? { sources } : {}),
    ...(filter.relatedTo ? { relatedTo: filter.relatedTo } : {}),
    ...(filter.untriaged ? { untriaged: true as const } : {}),
    ...(text ? { text } : {}),
    order: filter.order ?? 'attention',
  }
}

/** 搜索不到 MANAGER_ISSUE_SEARCH_MIN 个字符时不算搜索（不发给设备、不算生效的筛选） */
export const issueSearchText = (filter: ManagerIssueFilter): string | null =>
  filter.text && [...filter.text].length >= MANAGER_ISSUE_SEARCH_MIN ? filter.text : null

/** 已生效的筛选个数（窄宽度“筛选 2”、清除全部）；排序不算 */
export function activeIssueFilterCount(filter: ManagerIssueFilter): number {
  return (
    Number(!!filter.states?.length) +
    Number(!!filter.needs) +
    Number(!!filter.sources?.length) +
    Number(!!filter.relatedTo) +
    Number(!!filter.untriaged) +
    Number(!!issueSearchText(filter))
  )
}

/** 发给设备时实际生效的部分算键：短于下限的搜索与没有搜索同一份缓存 */
export function issueFilterKey(filter: ManagerIssueFilter): string {
  const { text: _text, ...rest } = normalizeIssueFilter(filter)
  return JSON.stringify({ ...rest, text: issueSearchText(filter) })
}

/** 一个分组一页的 issues/query 参数。未结束分组各查各的（states 只含这一组），已结束按需查。 */
export function issueListParams(
  managerId: string,
  filter: ManagerIssueFilter,
  group: ManagerIssueOpenState | 'ended',
  cursor?: string | null,
  limit = MANAGER_PAGE_SIZE,
): ManagerIssueListParams {
  const scope: ManagerIssueListScope = group === 'ended' ? 'ended' : 'open'
  const text = issueSearchText(filter)
  return {
    managerId,
    scope,
    ...(group === 'ended' ? {} : { states: [group] }),
    ...(filter.needs ? { needs: filter.needs } : {}),
    ...(filter.sources?.length ? { sources: filter.sources } : {}),
    ...(filter.relatedTo ? { relatedTo: filter.relatedTo } : {}),
    ...(filter.untriaged ? { untriaged: true as const } : {}),
    ...(text ? { text } : {}),
    order: filter.order ?? 'attention',
    ...(cursor ? { cursor } : {}),
    limit,
  }
}

/** 当前筛选下显示哪些未结束分组 */
export const visibleOpenGroups = (filter: ManagerIssueFilter): ManagerIssueOpenState[] =>
  filter.states?.length ? OPEN.filter((state) => filter.states!.includes(state)) : [...OPEN]

export const managerIssueGroupOf = (head: Pick<ManagerIssueHeadV2, 'state'>) =>
  head.state === 'ended' ? ('ended' as const) : head.state

const untriaged = (head: ManagerIssueHeadV2) => !!head.capture && !head.capture.triaged

/**
 * 这一行还在不在当前筛选里（状态以外的条件）。true/false 是确定的；null 是客户端判不了
 * （搜索可能命中正文前段，相关要查成员表），由调用方决定保留旧行还是重读。
 */
export function issueFilterMatch(
  head: ManagerIssueHeadV2,
  filter: ManagerIssueFilter,
): boolean | null {
  if (filter.untriaged && !untriaged(head)) return false
  if (filter.sources?.length) {
    const hit = head.sources.length
      ? head.sources.some((source) => filter.sources!.includes(source))
      : filter.sources.includes('none')
    if (!hit) return false
  }
  if (filter.needs === 'any' && head.needs.count === 0) return false
  if (filter.needs === 'owned' && head.needs.count - head.needs.related === 0) return false
  if (
    filter.needs === 'relatedOnly' &&
    (head.needs.related === 0 || head.needs.related < head.needs.count)
  )
    return false
  if (filter.relatedTo) return null
  const text = issueSearchText(filter)?.toLowerCase()
  if (text) {
    const own = [head.id, head.title, head.summary?.text ?? ''].join('\n').toLowerCase()
    const number = /^\d+$/.test(text) && head.id === `X-${text}`
    return own.includes(text) || number ? true : null
  }
  return true
}

/** 组内次序（与设备的键集合排序同义），平局按编号大的在前 */
export function compareIssueHeads(
  order: ManagerIssueFilter['order'],
  group: ManagerIssueOpenState | 'ended',
) {
  const key = (head: ManagerIssueHeadV2) =>
    group === 'ended'
      ? (head.ended?.at ?? head.updatedAt)
      : order === 'updated'
        ? head.updatedAt
        : order === 'newest'
          ? head.createdAt
          : head.stateSince
  const number = (head: ManagerIssueHeadV2) => Number(head.id.slice(2))
  return (a: ManagerIssueHeadV2, b: ManagerIssueHeadV2) => key(b) - key(a) || number(b) - number(a)
}

type GroupKey = ManagerIssueOpenState | 'ended'
const GROUP_KEYS: readonly GroupKey[] = ['waiting', 'stuck', 'active', 'ended']

/**
 * 通知或写入回包带来一条新列表头：已加载的行就地换掉；分组变了从旧组拿掉、按组内次序插进新组，计数跟着挪。
 * 新组还没加载到那个位置（插在已加载的末尾而后面还有页）就只加计数。精确的次序在下次刷新时校正。
 * 不在已加载的行里时，known 是缓存见过的这条的上一个列表头（还没翻到的页、没展开的已结束组）：
 * 按它从旧组扣计数。返回 null：客户端放不准（没见过又不是新建的，或筛选判不了），调用方去重读。
 */
export function placeIssueHead(
  list: ManagerIssueListView,
  head: ManagerIssueHeadV2,
  created = false,
  known?: ManagerIssueHeadV2,
): ManagerIssueListView | null {
  const loaded = GROUP_KEYS.find((key) =>
    list.groups[key].entries.some((one) => one.id === head.id),
  )
  let previous = loaded ? list.groups[loaded].entries.find((one) => one.id === head.id)! : null
  let from: GroupKey | undefined = loaded
  if (!loaded && known && !created) {
    const was = issueFilterMatch(known, list.filter)
    if (was === null) return null
    if (was) {
      previous = known
      from = managerIssueGroupOf(known)
    }
  } else if (!loaded && !created) return null
  const match = issueFilterMatch(head, list.filter)
  if (!loaded && match === null) return null
  const keep = match !== false
  const target = managerIssueGroupOf(head)
  if (loaded && keep && from === target)
    return {
      ...list,
      groups: {
        ...list.groups,
        [from]: {
          ...list.groups[from],
          entries: list.groups[from].entries.map((one) => (one.id === head.id ? head : one)),
        },
      },
      counts: list.counts && {
        ...list.counts,
        untriaged: list.counts.untriaged + Number(untriaged(head)) - Number(untriaged(previous!)),
      },
    }
  const groups = { ...list.groups }
  const counts = list.counts && { ...list.counts }
  if (from && previous) {
    const group = groups[from]
    groups[from] = {
      ...group,
      entries: group.entries.filter((one) => one.id !== head.id),
      total: Math.max(0, group.total - 1),
    }
    if (counts) {
      counts[from] = Math.max(0, counts[from] - 1)
      counts.untriaged = Math.max(0, counts.untriaged - Number(untriaged(previous)))
    }
  }
  if (keep) {
    if (counts) {
      counts[target]++
      counts.untriaged += Number(untriaged(head))
    }
    groups[target] = insertHead(groups[target], head, list.filter, target)
  }
  return { ...list, groups, counts }
}

function insertHead(
  group: ManagerIssueGroupView,
  head: ManagerIssueHeadV2,
  filter: ManagerIssueFilter,
  key: GroupKey,
): ManagerIssueGroupView {
  const total = group.total + 1
  if (!group.loaded) return { ...group, total }
  const compare = compareIssueHeads(filter.order, key)
  const at = group.entries.findIndex((one) => compare(head, one) < 0)
  if (at < 0 && group.nextCursor) return { ...group, total }
  const entries = [...group.entries]
  entries.splice(at < 0 ? entries.length : at, 0, head)
  return { ...group, entries, total }
}

// ---------- 列表行 ----------

/** 第二层：现状存在且未过时显示现状，否则显示最近一条时间线（灰色“最近：”）；都没有为 null */
export type ManagerIssueRowNote =
  | { kind: 'summary'; text: string; at: number }
  | { kind: 'latest'; event: ManagerIssueEvent }
export function managerIssueRowNote(head: ManagerIssueHeadV2): ManagerIssueRowNote | null {
  if (head.summary && !head.summary.stale)
    return { kind: 'summary', text: head.summary.text, at: head.summary.at }
  return head.latest ? { kind: 'latest', event: head.latest } : null
}

/**
 * 第一层右侧：等你写“需要你：N 项”（related 是其中相关条目数，>0 时界面加“（相关）”）；
 * 线在跑写“N 条线在跑”；其余写原因（卡住的等外部带 wait，overdue 是已过复查时间）；已结束写结果。
 */
export type ManagerIssueRowBadge =
  | { kind: 'needs'; count: number; related: number }
  | { kind: 'lines'; running: number }
  | { kind: 'why'; why: ManagerIssueStateWhy; wait: ManagerIssueWait | null; overdue: boolean }
  | { kind: 'ended'; outcome: ManagerIssueOutcome; mergedInto: ManagerIssueNumber | null }
export function managerIssueRowBadge(head: ManagerIssueHeadV2, now: number): ManagerIssueRowBadge {
  if (head.state === 'ended')
    return {
      kind: 'ended',
      outcome: head.outcome ?? (head.stateWhy as ManagerIssueOutcome),
      mergedInto: head.mergedInto ?? null,
    }
  if (head.state === 'waiting')
    return { kind: 'needs', count: head.needs.count, related: head.needs.related }
  if (head.stateWhy === 'line' && head.lines.running > 0)
    return { kind: 'lines', running: head.lines.running }
  const wait = head.stateWhy.startsWith('external_') ? (head.wait ?? null) : null
  return { kind: 'why', why: head.stateWhy, wait, overdue: !!wait && wait.checkAt <= now }
}

/** 标题后的小标签：外部来源、待在原帖回复、待整理 */
export function managerIssueRowTags(head: ManagerIssueHeadV2) {
  return { sources: head.sources, replyOwed: head.replyOwed, untriaged: untriaged(head) }
}

/** 行上显示的时间：已结束显示结束时间，其余显示最近动静 */
export const managerIssueRowTime = (head: ManagerIssueHeadV2) =>
  head.state === 'ended' ? (head.ended?.at ?? head.updatedAt) : head.updatedAt
