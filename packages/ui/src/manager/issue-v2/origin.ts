// issue 第二版的单一来源（X-37）：固定五类枚举、筛选规范化、计数读取、经理代建判定与旧筛选清理。
// 严格不复用证据字段 source 或外部绑定字段 sources，也不按当前页伪造计数。
import type {
  ManagerIssueFilter,
  ManagerIssueHeadV2,
  ManagerIssueListCounts,
} from '../../../../core/src/model-manager-issue-v2.mts'
import type { ManagerIssueOrigin } from '../../../../protocol/src/manager-issue-v2.mts'
import type { ManagerIssue } from '../../../../protocol/src/manager-issues.mts'

export type { ManagerIssueOrigin }

/** 列表文字搜索下限（与 protocol MANAGER_ISSUE_SEARCH_MIN 一致），保持纯 TS 供 Node 单测直接导入。 */
const SEARCH_MIN = 2

export const MANAGER_ISSUE_ORIGINS = [
  'feishu',
  'github',
  'user',
  'manager',
  'other',
] as const satisfies readonly ManagerIssueOrigin[]

const ORIGIN_SET: ReadonlySet<string> = new Set(MANAGER_ISSUE_ORIGINS)

export type ManagerIssueFilterWithOrigins = ManagerIssueFilter & {
  origins?: ManagerIssueOrigin[]
}

export type ManagerIssueCountsWithOrigin = ManagerIssueListCounts & {
  byOrigin?: Partial<Record<ManagerIssueOrigin, number>>
}

export interface IssueOriginCounts {
  byOrigin: Record<ManagerIssueOrigin, number>
  all: number
}

export function isManagerIssueOrigin(value: unknown): value is ManagerIssueOrigin {
  return typeof value === 'string' && ORIGIN_SET.has(value)
}

/** 读取 issue 或列表头上的单一来源；缺省或非法值返回 null，不从外部绑定 sources 推断。 */
export function issueOriginOf(item: unknown): ManagerIssueOrigin | null {
  if (!item || typeof item !== 'object') return null
  const value = (item as { origin?: unknown }).origin
  return isManagerIssueOrigin(value) ? value : null
}

/** 经理代用户创建：原 author 为 manager 且来源归为 user。 */
export function isManagerProxyOrigin(
  item: Pick<ManagerIssue, 'author'> | Pick<ManagerIssueHeadV2, 'author'> | null | undefined,
): boolean {
  if (!item) return false
  const origin = issueOriginOf(item)
  if (origin !== 'user') return false
  const author = item.author
  if (typeof author === 'string') return author === 'manager'
  return author?.kind === 'manager'
}

/** 按固定次序去重；未选或五项全选均归一为空数组（表示不限）。 */
export function normalizeOrigins(origins: readonly unknown[] | undefined): ManagerIssueOrigin[] {
  if (!origins?.length) return []
  const picked = MANAGER_ISSUE_ORIGINS.filter((key) => origins.includes(key))
  return picked.length === MANAGER_ISSUE_ORIGINS.length ? [] : picked
}

export function readFilterOrigins(filter: ManagerIssueFilter | undefined): ManagerIssueOrigin[] {
  if (!filter) return []
  return normalizeOrigins((filter as ManagerIssueFilterWithOrigins).origins)
}

/** 切换单项来源：选中第五项（全选）或取消最后一项时自动归一为全部。 */
export function toggleOriginSelection(
  current: readonly ManagerIssueOrigin[],
  origin: ManagerIssueOrigin,
): ManagerIssueOrigin[] {
  const next = current.includes(origin)
    ? current.filter((item) => item !== origin)
    : [...current, origin]
  return normalizeOrigins(next)
}

/** 检测历史记忆里是否残留已下线的旧筛选字段（需要你、旧来源、相关、待整理）。 */
export function hasLegacyIssueFilters(filter: ManagerIssueFilter | undefined): boolean {
  if (!filter) return false
  return Boolean(
    filter.needs ||
      filter.sources?.length ||
      filter.externalSources ||
      filter.relatedTo ||
      filter.untriaged,
  )
}

/** 清理已下线字段并规范化 origins，避免旧记忆暗中过滤。 */
export function sanitizeIssueListFilter(filter: ManagerIssueFilter = {}): ManagerIssueFilter {
  const origins = readFilterOrigins(filter)
  const next: ManagerIssueFilterWithOrigins = {}
  if (filter.states?.length) next.states = [...filter.states]
  if (origins.length) next.origins = origins
  if (filter.text) next.text = filter.text
  if (filter.order) next.order = filter.order
  return next
}

export type IssueListFilterPatch = {
  [K in 'states' | 'origins' | 'text' | 'order']?: ManagerIssueFilterWithOrigins[K] | undefined
}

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

/** 生效筛选数量（仅统计当前界面可见的状态、来源，以及可选的搜索词）。 */
export function activeV2FilterCount(
  filter: ManagerIssueFilter | undefined,
  options?: { includeSearch?: boolean },
): number {
  if (!filter) return 0
  const hasSearch = Boolean(filter.text && [...filter.text.trim()].length >= SEARCH_MIN)
  return (
    Number(Boolean(filter.states?.length)) +
    Number(readFilterOrigins(filter).length > 0) +
    (options?.includeSearch ? Number(hasSearch) : 0)
  )
}

/** 读取设备/核心返回的 byOrigin 聚合计数；缺失或字段不全时返回 null，绝不按当前页伪造。 */
export function readOriginCounts(
  counts: ManagerIssueListCounts | null | undefined,
): IssueOriginCounts | null {
  const raw = (counts as ManagerIssueCountsWithOrigin | null | undefined)?.byOrigin
  if (!raw || typeof raw !== 'object') return null
  const byOrigin = {} as Record<ManagerIssueOrigin, number>
  let all = 0
  for (const key of MANAGER_ISSUE_ORIGINS) {
    const value = raw[key]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
    byOrigin[key] = value
    all += value
  }
  return { byOrigin, all }
}

/** 详情中判断当前 issue 是否已不在列表生效筛选（状态/来源）内，用于联动提示。 */
export function isExcludedByListFilter(
  issue: Pick<ManagerIssue, 'state'> & { origin?: unknown },
  filter: ManagerIssueFilter | undefined,
): boolean {
  if (!filter) return false
  const origins = readFilterOrigins(filter)
  if (origins.length) {
    const origin = issueOriginOf(issue)
    if (origin && !origins.includes(origin)) return true
  }
  if (
    filter.states?.length &&
    issue.state &&
    issue.state !== 'ended' &&
    !filter.states.includes(issue.state)
  ) {
    return true
  }
  return false
}
