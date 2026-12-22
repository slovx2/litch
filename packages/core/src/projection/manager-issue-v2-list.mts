// issue 第二版列表的纯函数：筛选规范化与查询参数、行落在哪个分组、通知带来的新列表头就地挪动，
// 以及列表行、时间线折叠、条目页按 issue 分组这些界面共用的显示数据。核心缓存、模拟核心和两端界面共用。
import {
  isManagerIssueOrigin,
  MANAGER_ISSUE_ORIGINS,
  MANAGER_ISSUE_SEARCH_MAX,
  MANAGER_ISSUE_SEARCH_MIN,
  type ManagerIssueEvent,
  type ManagerIssueHeadV2,
  type ManagerIssueListParams,
  type ManagerIssueListScope,
  type ManagerIssueNumber,
  type ManagerIssueOpenState,
  type ManagerIssueOrigin,
  type ManagerIssueOutcome,
  type ManagerIssueStateWhy,
  type ManagerIssueWait,
} from '../../../protocol/src/manager-issue-v2.mjs'
import { MANAGER_PAGE_SIZE } from '../../../protocol/src/manager-paging.mjs'
import type {
  ManagerIssueFilter,
  ManagerIssueGroupView,
  ManagerIssueListCounts,
  ManagerIssueListView,
} from '../model-manager-issue-v2.mjs'

const OPEN: readonly ManagerIssueOpenState[] = ['waiting', 'stuck', 'active']
const SOURCES = ['github', 'feishu', 'none'] as const
const NEEDS = ['any', 'owned', 'relatedOnly'] as const
type GroupKey = ManagerIssueOpenState | 'ended' | 'external'
const GROUP_KEYS: readonly GroupKey[] = ['waiting', 'stuck', 'active', 'ended', 'external']

const issueSources = (filter: ManagerIssueFilter): ManagerIssueListParams['sources'] =>
  !('origins' in filter) && filter.externalSources ? ['github', 'feishu'] : filter.sources

/** 来源筛选规范化：按固定五类顺序去重，未选或全选五类均归一为空数组（表示不限）。 */
export function normalizeIssueOrigins(origins?: readonly unknown[]): ManagerIssueOrigin[] {
  if (!origins?.length) return []
  const picked = MANAGER_ISSUE_ORIGINS.filter((origin) => origins.includes(origin))
  return picked.length === MANAGER_ISSUE_ORIGINS.length ? [] : picked
}

/** 切换单项来源筛选：选满五类或取消最后一项时自动归一为空数组（不限）。 */
export function toggleIssueOrigin(
  current: readonly ManagerIssueOrigin[],
  origin: ManagerIssueOrigin,
): ManagerIssueOrigin[] {
  const next = current.includes(origin)
    ? current.filter((item) => item !== origin)
    : [...current, origin]
  return normalizeIssueOrigins(next)
}

/** 读取 issue 或列表头上的单一来源；缺失或非法返回 null，绝不从外部绑定 sources 推断。 */
export function issueOriginOf(item: unknown): ManagerIssueOrigin | null {
  if (!item || typeof item !== 'object') return null
  const value = (item as { origin?: unknown }).origin
  return isManagerIssueOrigin(value) ? value : null
}

/** 是否含已从主工具栏移除的旧筛选字段（仅程序化调用仍可使用）。 */
export function hasLegacyIssueFilters(filter?: ManagerIssueFilter): boolean {
  if (!filter) return false
  return Boolean(
    filter.needs ||
      filter.sources?.length ||
      filter.externalSources ||
      filter.relatedTo ||
      filter.untriaged,
  )
}

/** 清理已下线的旧工具栏筛选字段，只保留新工具栏可见的 text/states/origins/order。 */
export function sanitizeIssueListFilter(filter: ManagerIssueFilter = {}): ManagerIssueFilter {
  return normalizeIssueFilter({
    ...(filter.states ? { states: filter.states } : {}),
    ...(filter.origins ? { origins: filter.origins } : {}),
    ...(filter.text ? { text: filter.text } : {}),
    ...(filter.order ? { order: filter.order } : {}),
  })
}

export type IssueListFilterPatch = {
  [K in 'states' | 'origins' | 'text' | 'order']?: ManagerIssueFilter[K] | undefined
}

/** 基于当前筛选应用新工具栏补丁并清理旧筛选字段；值为 undefined 的键会被移除。 */
export function patchIssueListFilter(
  filter: ManagerIssueFilter,
  patch: IssueListFilterPatch,
): ManagerIssueFilter {
  const merged: Record<string, unknown> = {
    ...sanitizeIssueListFilter(filter),
    ...patch,
  }
  for (const key of Object.keys(merged)) {
    if (merged[key] === undefined) delete merged[key]
  }
  return sanitizeIssueListFilter(merged as ManagerIssueFilter)
}

/** 规范化：数组按固定次序去重、全选等于不限、空的去掉、搜索去首尾空白；缓存与记忆都按它的结果算键。 */
export function normalizeIssueFilter(filter: ManagerIssueFilter = {}): ManagerIssueFilter {
  const states = OPEN.filter((state) => filter.states?.includes(state))
  const hasOrigins = 'origins' in filter
  const origins = normalizeIssueOrigins(filter.origins)
  const sources = SOURCES.filter((source) => filter.sources?.includes(source))
  const text = filter.text?.trim().slice(0, MANAGER_ISSUE_SEARCH_MAX)
  return {
    ...(states.length && states.length < OPEN.length ? { states } : {}),
    ...(origins.length ? { origins } : {}),
    ...(filter.needs && NEEDS.includes(filter.needs) ? { needs: filter.needs } : {}),
    ...(hasOrigins
      ? sources.length
        ? { sources }
        : {}
      : filter.externalSources
        ? { externalSources: true as const }
        : sources.length
          ? { sources }
          : {}),
    ...(filter.relatedTo ? { relatedTo: filter.relatedTo } : {}),
    ...(filter.untriaged ? { untriaged: true as const } : {}),
    ...(text ? { text } : {}),
    order: filter.order ?? 'attention',
  }
}

/** 搜索不到 MANAGER_ISSUE_SEARCH_MIN 个字符时不算搜索（不发给设备、不算生效的筛选） */
export const issueSearchText = (filter: ManagerIssueFilter): string | null =>
  filter.text && [...filter.text].length >= MANAGER_ISSUE_SEARCH_MIN ? filter.text : null

/** 用户在主动找东西或按来源筛选时不把匹配的行折进外部组。 */
export const splitExternalIssues = (filter: ManagerIssueFilter): boolean =>
  !normalizeIssueOrigins(filter.origins).length &&
  !issueSources(filter)?.length &&
  !filter.relatedTo &&
  !issueSearchText(filter)

export const isExternalIssue = (
  head: Pick<ManagerIssueHeadV2, 'sources' | 'state' | 'userInvolved'>,
): boolean =>
  head.state !== 'ended' &&
  head.state !== 'waiting' &&
  head.sources.length > 0 &&
  head.userInvolved === false

/** 已生效的筛选个数（窄宽度“筛选 2”、清除全部）；排序不算 */
export function activeIssueFilterCount(filter: ManagerIssueFilter): number {
  const states = OPEN.filter((state) => filter.states?.includes(state))
  const origins = normalizeIssueOrigins(filter.origins)
  return (
    Number(states.length > 0 && states.length < OPEN.length) +
    Number(origins.length > 0) +
    Number(!!filter.needs) +
    Number(!!(origins.length ? filter.sources?.length : issueSources(filter)?.length)) +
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
  group: GroupKey,
  cursor?: string | null,
  limit = MANAGER_PAGE_SIZE,
  split = false,
): ManagerIssueListParams {
  const scope: ManagerIssueListScope = group === 'ended' ? 'ended' : 'open'
  const text = issueSearchText(filter)
  const origins = normalizeIssueOrigins(filter.origins)
  const sources = origins.length ? filter.sources : issueSources(filter)
  const useSplit = split && !origins.length
  return {
    managerId,
    scope,
    ...(group === 'external'
      ? { audience: 'external', ...(filter.states?.length ? { states: filter.states } : {}) }
      : group === 'ended'
        ? {}
        : { states: [group], ...(useSplit ? { audience: 'mine' } : {}) }),
    ...(origins.length ? { origins } : {}),
    ...(filter.needs ? { needs: filter.needs } : {}),
    ...(sources?.length ? { sources } : {}),
    ...(filter.relatedTo ? { relatedTo: filter.relatedTo } : {}),
    ...(filter.untriaged ? { untriaged: true as const } : {}),
    ...(text ? { text } : {}),
    order: group === 'external' ? 'attention' : (filter.order ?? 'attention'),
    ...(cursor ? { cursor } : {}),
    limit,
  }
}

/** 当前筛选下显示哪些未结束分组 */
export const visibleOpenGroups = (filter: ManagerIssueFilter): ManagerIssueOpenState[] =>
  filter.states?.length ? OPEN.filter((state) => filter.states!.includes(state)) : [...OPEN]

export const managerIssueGroupOf = (head: Pick<ManagerIssueHeadV2, 'state'>) => head.state

const untriaged = (head: ManagerIssueHeadV2) => !!head.capture && !head.capture.triaged

/** 除状态与 origins 外的筛选条件：counts.byOrigin 聚合和 issueFilterMatch 共用。 */
function issueBaseFilterMatch(
  head: ManagerIssueHeadV2,
  filter: ManagerIssueFilter,
): boolean | null {
  if (filter.untriaged && !untriaged(head)) return false
  const origins = normalizeIssueOrigins(filter.origins)
  const sources = origins.length ? filter.sources : issueSources(filter)
  if (sources?.length) {
    const hit = head.sources.length
      ? head.sources.some((source) => sources.includes(source))
      : sources.includes('none')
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

/**
 * 这一行还在不在当前筛选里（状态以外的条件）。true/false 是确定的；null 是客户端判不了
 * （搜索可能命中正文前段、相关要查成员表、或旧设备未返回 origin），由调用方决定保留旧行还是重读。
 */
export function issueFilterMatch(
  head: ManagerIssueHeadV2,
  filter: ManagerIssueFilter,
): boolean | null {
  const origins = normalizeIssueOrigins(filter.origins)
  if (origins.length) {
    if (!isManagerIssueOrigin(head.origin)) return null
    if (!origins.includes(head.origin)) return false
  }
  return issueBaseFilterMatch(head, filter)
}

/** 就地同步 counts.byOrigin：只在设备已经返回 byOrigin 且基础条件可判定时调整，绝不伪造。 */
function nextByOrigin(
  current: Record<ManagerIssueOrigin, number> | undefined,
  previous: ManagerIssueHeadV2 | null,
  head: ManagerIssueHeadV2,
  created: boolean,
  filter: ManagerIssueFilter,
): Record<ManagerIssueOrigin, number> | undefined {
  if (!current) return undefined
  const prevBase = !created && previous ? issueBaseFilterMatch(previous, filter) : false
  const headBase = issueBaseFilterMatch(head, filter)
  if (prevBase === null || headBase === null) return current
  const prevOrigin =
    prevBase && previous && previous.state !== 'ended' && isManagerIssueOrigin(previous.origin)
      ? previous.origin
      : null
  const headOrigin =
    headBase && head.state !== 'ended' && isManagerIssueOrigin(head.origin) ? head.origin : null
  if (prevOrigin === headOrigin) return current
  const next = { ...current }
  if (prevOrigin) next[prevOrigin] = Math.max(0, next[prevOrigin] - 1)
  if (headOrigin) next[headOrigin] = next[headOrigin] + 1
  return next
}

/** 组内次序（与设备的键集合排序同义），平局按编号大的在前 */
export function compareIssueHeads(order: ManagerIssueFilter['order'], group: GroupKey) {
  const key = (head: ManagerIssueHeadV2) =>
    group === 'ended'
      ? (head.ended?.at ?? head.updatedAt)
      : group === 'external'
        ? head.stateSince
        : order === 'updated'
          ? head.updatedAt
          : order === 'newest'
            ? head.createdAt
            : head.stateSince
  const number = (head: ManagerIssueHeadV2) => Number(head.id.slice(2))
  const rank = { waiting: 0, stuck: 1, active: 2, ended: 3 }
  return (a: ManagerIssueHeadV2, b: ManagerIssueHeadV2) =>
    (group === 'external' ? rank[a.state] - rank[b.state] : 0) ||
    key(b) - key(a) ||
    number(b) - number(a)
}

export const issueGroupView = (list: ManagerIssueListView, key: GroupKey) =>
  key === 'external' ? list.external : list.groups[key]
export const withIssueGroup = (
  list: ManagerIssueListView,
  key: GroupKey,
  value: ManagerIssueGroupView,
): ManagerIssueListView =>
  key === 'external'
    ? { ...list, external: value }
    : { ...list, groups: { ...list.groups, [key]: value } }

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
  const groupOf = (row: ManagerIssueHeadV2) =>
    list.external && isExternalIssue(row) ? 'external' : managerIssueGroupOf(row)
  const shown = (key: GroupKey, row: ManagerIssueHeadV2) =>
    key !== 'external' ||
    !list.external?.loaded ||
    visibleOpenGroups(list.filter).includes(row.state as ManagerIssueOpenState)
  const find = (key: GroupKey) =>
    issueGroupView(list, key)?.entries.find((one) => one.id === head.id)
  const loaded = GROUP_KEYS.find((key) => find(key))
  let previous = loaded ? find(loaded)! : null
  let from: GroupKey | undefined = loaded
  if (!loaded && known && !created) {
    const was = issueFilterMatch(known, list.filter)
    if (was === null) return null
    if (was) {
      previous = known
      from = groupOf(known)
    }
  } else if (!loaded && !created) return null
  const match = issueFilterMatch(head, list.filter)
  if (!loaded && match === null) return null
  const keep = match !== false
  const target = groupOf(head)
  const prior = previous ?? (created ? null : (known ?? null))
  const byOrigin = nextByOrigin(list.counts?.byOrigin, prior, head, created, list.filter)
  if (loaded && keep && from === target && shown(target, head) && target !== 'external')
    return {
      ...list,
      groups: {
        ...list.groups,
        [target]: {
          ...list.groups[target],
          entries: list.groups[target].entries.map((one) => (one.id === head.id ? head : one)),
        },
      },
      counts: list.counts && {
        ...list.counts,
        ...(byOrigin ? { byOrigin } : {}),
        untriaged: list.counts.untriaged + Number(untriaged(head)) - Number(untriaged(previous!)),
      },
    }
  const counts = list.counts && { ...list.counts, ...(byOrigin ? { byOrigin } : {}) }
  if (from && previous) {
    const group = issueGroupView(list, from)!
    if (shown(from, previous))
      list = withIssueGroup(list, from, {
        ...group,
        entries: group.entries.filter((one) => one.id !== head.id),
        total: Math.max(0, group.total - 1),
      })
    if (counts) {
      counts[from] = Math.max(0, (counts[from] ?? 0) - 1)
      counts.untriaged = Math.max(0, counts.untriaged - Number(untriaged(previous)))
    }
  }
  if (keep) {
    if (counts) {
      counts[target] = (counts[target] ?? 0) + 1
      counts.untriaged += Number(untriaged(head))
    }
    if (shown(target, head))
      list = withIssueGroup(
        list,
        target,
        insertHead(issueGroupView(list, target)!, head, list.filter, target, loaded === target),
      )
  }
  return { ...list, counts }
}

function insertHead(
  group: ManagerIssueGroupView,
  head: ManagerIssueHeadV2,
  filter: ManagerIssueFilter,
  key: GroupKey,
  wasLoaded = false,
): ManagerIssueGroupView {
  const total = group.total + 1
  if (!group.loaded) return { ...group, total }
  const compare = compareIssueHeads(filter.order, key)
  const at = group.entries.findIndex((one) => compare(head, one) < 0)
  if (at < 0 && group.nextCursor && !wasLoaded) return { ...group, total }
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

/** 经理代用户创建：原作者为 manager 且单一来源为 user。 */
export function isManagerProxyIssue(
  item:
    | {
        author: 'user' | 'manager' | { kind: 'user' | 'manager' }
        origin?: ManagerIssueOrigin | undefined
      }
    | null
    | undefined,
): boolean {
  if (!item || item.origin !== 'user') return false
  return typeof item.author === 'string'
    ? item.author === 'manager'
    : item.author.kind === 'manager'
}

/** 计算 byOrigin 五类合计；设备未返回或字段不完整时返回 null，不臆造数字。 */
export function issueOriginTotal(
  byOrigin: Partial<Record<ManagerIssueOrigin, number>> | null | undefined,
): number | null {
  if (!byOrigin) return null
  let total = 0
  for (const origin of MANAGER_ISSUE_ORIGINS) {
    const count = byOrigin[origin]
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) return null
    total += count
  }
  return total
}

export interface IssueOriginCounts {
  byOrigin: Record<ManagerIssueOrigin, number>
  all: number
}

/** 读取设备返回的 byOrigin 聚合计数与五类合计；缺失或不完整时返回 null，不按当前页伪造。 */
export function readIssueOriginCounts(
  counts: Pick<ManagerIssueListCounts, 'byOrigin'> | null | undefined,
): IssueOriginCounts | null {
  const raw = counts?.byOrigin
  const all = issueOriginTotal(raw)
  if (all === null || !raw) return null
  const byOrigin = {} as Record<ManagerIssueOrigin, number>
  for (const origin of MANAGER_ISSUE_ORIGINS) byOrigin[origin] = raw[origin]
  return { byOrigin, all }
}

/** 详情中判断当前 issue 是否已不在列表生效筛选（状态/来源）内，用于联动提示。 */
export function isIssueExcludedByListFilter(
  issue: { state?: string | undefined; origin?: unknown },
  filter: ManagerIssueFilter | undefined,
): boolean {
  if (!filter) return false
  const origins = normalizeIssueOrigins(filter.origins)
  if (origins.length) {
    const origin = issueOriginOf(issue)
    if (origin && !origins.includes(origin)) return true
  }
  if (
    filter.states?.length &&
    issue.state &&
    issue.state !== 'ended' &&
    !filter.states.includes(issue.state as ManagerIssueOpenState)
  ) {
    return true
  }
  return false
}

/** 校验 update 回包是否实际写入目标来源；旧设备静默忽略 patch.origin 时返回 false。 */
export function verifyIssueOriginUpdate(
  detail: { issue?: unknown } | null | undefined,
  expected: ManagerIssueOrigin,
): boolean {
  return issueOriginOf(detail?.issue) === expected
}

/** 判断更新错误是否属于旧设备不支持或协议拒绝 origin 字段。 */
export function isUnsupportedOriginError(cause: unknown): boolean {
  if (!cause || typeof cause !== 'object') return false
  const code = (cause as { code?: unknown }).code
  return code === 'unsupported' || code === 'extensionRequired'
}

/** 标题后的小标签：单一来源、经理代建标记、外部关联、待在原帖回复、待整理 */
export function managerIssueRowTags(head: ManagerIssueHeadV2) {
  return {
    origin: isManagerIssueOrigin(head.origin) ? head.origin : null,
    createdByManagerForUser: isManagerProxyIssue(head),
    sources: head.sources,
    replyOwed: head.replyOwed,
    untriaged: untriaged(head),
  }
}

/** 行上显示的时间：已结束显示结束时间，其余显示最近动静 */
export const managerIssueRowTime = (head: ManagerIssueHeadV2) =>
  head.state === 'ended' ? (head.ended?.at ?? head.updatedAt) : head.updatedAt
