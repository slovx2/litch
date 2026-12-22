// issue 第二版的单一来源（X-37）：全部筛选、计数、代建与更新校验直接复用 @litch/core 纯函数与协议常量。
import {
  activeIssueFilterCount,
  hasLegacyIssueFilters,
  type IssueListFilterPatch,
  type IssueOriginCounts,
  isIssueExcludedByListFilter,
  isManagerIssueOrigin,
  isManagerProxyIssue,
  issueOriginOf,
  isUnsupportedOriginError,
  MANAGER_ISSUE_ORIGINS,
  type ManagerIssueFilter,
  type ManagerIssueOrigin,
  normalizeIssueOrigins,
  patchIssueListFilter,
  readIssueOriginCounts,
  sanitizeIssueListFilter,
  toggleIssueOrigin,
  verifyIssueOriginUpdate,
} from '@litch/core'

export {
  hasLegacyIssueFilters,
  type IssueListFilterPatch,
  type IssueOriginCounts,
  isIssueExcludedByListFilter as isExcludedByListFilter,
  isManagerIssueOrigin,
  isManagerProxyIssue as isManagerProxyOrigin,
  issueOriginOf,
  isUnsupportedOriginError,
  MANAGER_ISSUE_ORIGINS,
  type ManagerIssueOrigin,
  normalizeIssueOrigins as normalizeOrigins,
  patchIssueListFilter,
  readIssueOriginCounts as readOriginCounts,
  sanitizeIssueListFilter,
  toggleIssueOrigin as toggleOriginSelection,
  verifyIssueOriginUpdate as verifyOriginUpdateResult,
}

export const readFilterOrigins = (filter: ManagerIssueFilter | undefined): ManagerIssueOrigin[] =>
  normalizeIssueOrigins(filter?.origins)

/** 当前是否生效了任意新工具栏筛选（状态、来源，或可选的有效搜索词）。 */
export function hasActiveIssueListFilter(
  filter: ManagerIssueFilter | undefined,
  options?: { includeSearch?: boolean },
): boolean {
  if (!filter) return false
  const clean = sanitizeIssueListFilter(filter)
  if (options?.includeSearch) return activeIssueFilterCount(clean) > 0
  const { text: _text, ...rest } = clean
  return activeIssueFilterCount(rest) > 0
}
