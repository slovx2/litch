// issue 第二版的单一来源（X-37）：全部规则直接复用 @litch/core 纯函数与协议导出，不另起并行实现。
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
  verifyIssueOriginUpdate,
}

export const readFilterOrigins = (filter: ManagerIssueFilter | undefined): ManagerIssueOrigin[] =>
  normalizeIssueOrigins(filter?.origins)

/** 新工具栏可见筛选生效数（复用核心 sanitize + activeIssueFilterCount；可选是否计入搜索词）。 */
export function activeV2FilterCount(
  filter: ManagerIssueFilter | undefined,
  options?: { includeSearch?: boolean },
): number {
  if (!filter) return 0
  const clean = sanitizeIssueListFilter(filter)
  if (options?.includeSearch) return activeIssueFilterCount(clean)
  const { text: _text, ...rest } = clean
  return activeIssueFilterCount(rest)
}
