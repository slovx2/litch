// issue 第二版的单一来源（X-37）：筛选规范化、计数读取、经理代建判定、旧筛选清理与更新校验。
// 类型与枚举直接复用协议/核心导出，严格不复用证据字段 source 或外部关联字段 sources，缺省不伪造数字。
import {
  isManagerIssueOrigin,
  MANAGER_ISSUE_ORIGINS,
  type ManagerIssueFilter,
  type ManagerIssueHeadV2,
  type ManagerIssueListCounts,
  type ManagerIssueOrigin,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import { issueSearchText } from '../../../../../../packages/core/src/projection/manager-issue-v2-list.mts'
import type { ManagerIssue } from '../../../../../../packages/protocol/src/manager-issues.mts'

export { isManagerIssueOrigin, MANAGER_ISSUE_ORIGINS, type ManagerIssueOrigin }

export interface IssueOriginCounts {
  byOrigin: Record<ManagerIssueOrigin, number>
  all: number
}

/** 读取 issue 或列表头上的单一来源；缺失或非法返回 null，绝不从外部绑定 sources 推断。 */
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
  if (issueOriginOf(item) !== 'user') return false
  const author = item.author
  if (typeof author === 'string') return author === 'manager'
  return author?.kind === 'manager'
}

/** 按固定五类次序去重；未选或五项全选均归一为空数组（表示不限）。 */
export function normalizeOrigins(origins: readonly unknown[] | undefined): ManagerIssueOrigin[] {
  if (!origins?.length) return []
  const picked = MANAGER_ISSUE_ORIGINS.filter((key) => origins.includes(key))
  return picked.length === MANAGER_ISSUE_ORIGINS.length ? [] : picked
}

export function readFilterOrigins(filter: ManagerIssueFilter | undefined): ManagerIssueOrigin[] {
  if (!filter) return []
  return normalizeOrigins(filter.origins)
}

/** 切换单项来源：选满五项或取消最后一项时自动归一为全部（空数组）。 */
export function toggleOriginSelection(
  current: readonly ManagerIssueOrigin[],
  origin: ManagerIssueOrigin,
): ManagerIssueOrigin[] {
  const next = current.includes(origin)
    ? current.filter((item) => item !== origin)
    : [...current, origin]
  return normalizeOrigins(next)
}

/** 检测核心记忆里是否残留旧界面已移除的筛选条件（需要你、旧来源、相关、待整理）。 */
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

/** 清理已移除的旧条件，仅保留 text / states / origins / order，origins 空或全选时省略。 */
export function sanitizeIssueListFilter(filter: ManagerIssueFilter = {}): ManagerIssueFilter {
  const origins = readFilterOrigins(filter)
  const next: ManagerIssueFilter = {}
  if (filter.states?.length) next.states = [...filter.states]
  if (origins.length) next.origins = origins
  if (filter.text) next.text = filter.text
  if (filter.order) next.order = filter.order
  return next
}

/** 基于当前筛选应用补丁并清理旧字段；值为 undefined 的键会被移除。 */
export function patchIssueListFilter(
  filter: ManagerIssueFilter,
  patch: Partial<Pick<ManagerIssueFilter, 'states' | 'origins' | 'text' | 'order'>>,
): ManagerIssueFilter {
  const merged: ManagerIssueFilter = {
    ...sanitizeIssueListFilter(filter),
    ...patch,
  }
  for (const key of Object.keys(merged) as (keyof ManagerIssueFilter)[]) {
    if (merged[key] === undefined) delete merged[key]
  }
  return sanitizeIssueListFilter(merged)
}

/** 当前是否生效了任意列表筛选（状态、来源，或可选的有效搜索词）。 */
export function hasActiveIssueListFilter(
  filter: ManagerIssueFilter | undefined,
  options?: { includeSearch?: boolean },
): boolean {
  if (!filter) return false
  return Boolean(
    filter.states?.length ||
      readFilterOrigins(filter).length ||
      (options?.includeSearch && issueSearchText(filter)),
  )
}

/** 读取设备返回的 byOrigin 聚合计数；缺失或字段不完整时返回 null，绝不按当前页伪造。 */
export function readOriginCounts(
  counts: ManagerIssueListCounts | null | undefined,
): IssueOriginCounts | null {
  const raw = counts?.byOrigin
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

/** 判断详情中的 issue 是否已不符合列表当前生效筛选（状态或来源），用于详情联动提示。 */
export function isExcludedByListFilter(
  issue: Pick<ManagerIssue, 'state' | 'origin'>,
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

/** 校验 update 回包是否实际写入了目标来源；旧设备静默忽略 patch.origin 时返回 false。 */
export function verifyOriginUpdateResult(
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
