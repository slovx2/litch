// 条目页（决策、建议、请你做、报告、工作线）顶上的一行工具栏（71 号 8.4）：左起 issue 选择器 → 状态分段 → 右端排序；
// 和 issue 列表的筛选栏同高、同按钮样式，吸在看板滚动区顶上。放不下时状态和排序收进一个“筛选”按钮（带生效数），
// issue 选择器留在外面。状态、排序就是条目页原来的筛选条件（同一份记忆），只是换了排法。
import type { ManagerIssueFilter } from '../../../../core/src/projection/manager-issue-list.mts'
import { MANAGER_ISSUE_LIST_ORDERS } from '../../../../core/src/projection/manager-issue-list.mts'
import { useT } from '../../app/appearance.ts'
import { Caret } from '../../app/icons.tsx'
import {
  DEFAULT_ISSUE_STATUS_GROUP,
  type IssueStatusGroup,
  issueStatusGroups,
  readIssueStatus,
  withIssueStatusGroup,
} from '../issues/filter-groups.ts'
import type { IssuePick } from './data.ts'
import { IssuePicker } from './IssuePicker.tsx'
import { Options, useCompactBar, usePop } from './ListToolbar.tsx'

type Order = ManagerIssueFilter['order']

export interface ItemToolbarProps {
  only: IssuePick
  onOnly(value: IssuePick): void
  /** 工作线页没有状态和排序，只有 issue 选择器 */
  filter?: ManagerIssueFilter | undefined
  onFilter?: ((filter: ManagerIssueFilter) => void) | undefined
}

function StatusSeg({
  filter,
  onFilter,
}: {
  filter: ManagerIssueFilter
  onFilter(filter: ManagerIssueFilter): void
}) {
  const t = useT()
  const group = readIssueStatus(filter.statuses, filter.kinds)?.group ?? DEFAULT_ISSUE_STATUS_GROUP
  return (
    <fieldset className="seg iv2-status-seg" aria-label={t('issue.filter.status')}>
      {issueStatusGroups(filter.kinds).map((one) => (
        <button
          type="button"
          key={one}
          aria-pressed={one === group}
          data-issue-filter-status={one}
          onClick={() => onFilter(withIssueStatusGroup(filter, one))}
        >
          {t(`issue.group.${one}`)}
        </button>
      ))}
    </fieldset>
  )
}

function Sort({
  filter,
  onFilter,
  inline,
}: {
  filter: ManagerIssueFilter
  onFilter(filter: ManagerIssueFilter): void
  inline?: boolean | undefined
}) {
  const t = useT()
  return (
    <Options<Order>
      name={t('manager.order')}
      value={filter.order}
      choices={MANAGER_ISSUE_LIST_ORDERS.map((one) => [one, t(`issue.order.${one}`)])}
      onChange={(order) => onFilter({ ...filter, order })}
      inline={inline}
      always
      act="iv2-sort"
    />
  )
}

export function ItemToolbar({ only, onOnly, filter, onFilter }: ItemToolbarProps) {
  const t = useT()
  const { bar, compact } = useCompactBar()
  const { open, setOpen, root } = usePop()
  const picker = (
    <IssuePicker
      value={only}
      onChange={onOnly}
      label={t('iv2.filter.label')}
      filter
      act="iv2-only"
    />
  )
  const group: IssueStatusGroup | null = filter
    ? (readIssueStatus(filter.statuses, filter.kinds)?.group ?? DEFAULT_ISSUE_STATUS_GROUP)
    : null
  const changed = group !== null && group !== DEFAULT_ISSUE_STATUS_GROUP ? 1 : 0
  return (
    <div className="iv2-sticky" data-iv2-toolbar="items">
      <div className="iv2-toolbar iv2-items-bar" ref={bar} data-compact={compact || undefined}>
        {picker}
        {filter && onFilter ? (
          compact ? (
            <span className="iv2-pick" ref={root}>
              <button
                type="button"
                className="iv2-filter-btn"
                data-act="iv2-filters"
                data-active={changed || undefined}
                aria-haspopup="dialog"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                {t('iv2.filters')}
                {changed ? <span className="iv2-filter-count">{changed}</span> : null}
                <Caret />
              </button>
              {open ? (
                <div
                  className="pick-pop down iv2-filters-pop"
                  role="dialog"
                  aria-label={t('iv2.filters')}
                >
                  <div className="iv2-filter-row">
                    <span className="dim">{t('issue.filter.status')}</span>
                    <StatusSeg filter={filter} onFilter={onFilter} />
                  </div>
                  <Sort filter={filter} onFilter={onFilter} inline />
                </div>
              ) : null}
            </span>
          ) : (
            <>
              <StatusSeg filter={filter} onFilter={onFilter} />
              <span className="grow" />
              <Sort filter={filter} onFilter={onFilter} />
            </>
          )
        ) : null}
      </div>
    </div>
  )
}
