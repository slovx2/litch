// issue 第二版的看板（71 号 8.1、8.4）：页签 issue | 决策 | 建议 | 请你做 | 报告 | 工作线，外加现有的 GitHub、飞书、审批。
// issue 页签是列表或详情；决策等四页照旧是控制台（卡片、展开作答、讨论抽屉、批量提交、键盘规则都不变），
// 只加按归属 issue 分组、组头、“属于 X-n / 相关于 X-k”和一行工具栏；工作线页同样按 issue 分组、可按 issue 筛选。
import {
  type ManagerBoardPages,
  managerAttentionCount,
  type SuggestionView,
  suggestionCount,
} from '@litch/core'
import { type ReactNode, useState } from 'react'
import type { ManagerView } from '../../../../core/src/model-manager.mts'
import type {
  ManagerIssueItemHead,
  ManagerIssueNumber,
} from '../../../../core/src/model-manager-issue-v2.mts'
import {
  groupManagerItemsByIssue,
  type ManagerItemGroupKey,
} from '../../../../core/src/projection/manager-issue-v2-rows.mts'
import type { ManagerIssueKind } from '../../../../protocol/src/manager-issues.mts'
import { useT } from '../../app/appearance.ts'
import { Icon } from '../../app/icons.tsx'
import { LineCard } from '../BoardPanels.tsx'
import type { IssueCommands } from '../issues/data.ts'
import type { IssueConsoleV2 } from '../issues/IssueConsole.tsx'
import { groupKeys, type IssuePick, knownIssue, rememberIssueView, useIssueV2 } from './data.ts'
import { IssueDetail } from './IssueDetail.tsx'
import { IssueList } from './IssueList.tsx'
import { ItemToolbar } from './ItemToolbar.tsx'
import { ItemIssueMark, StateDot } from './parts.tsx'
import './issue-v2.css'

export type IssueBoardTab =
  | 'issues'
  | 'decisions'
  | 'suggestions'
  | 'requests'
  | 'reports'
  | 'lines'
export const ISSUE_BOARD_TABS: readonly IssueBoardTab[] = [
  'issues',
  'decisions',
  'suggestions',
  'requests',
  'reports',
  'lines',
]
export const TAB_KIND: Partial<Record<IssueBoardTab, ManagerIssueKind>> = {
  decisions: 'decision',
  suggestions: 'suggestion',
  requests: 'request',
  reports: 'report',
}

/** 本次运行里按设备 + 经理记住的：打开着的 issue 详情、条目页的 issue 筛选、收起的组（再按页签分） */
interface BoardMemory {
  open: ManagerIssueNumber | null
  only: Partial<Record<IssueBoardTab, IssuePick>>
  collapsed: Partial<Record<IssueBoardTab, Set<string>>>
}
const memories = new Map<string, BoardMemory>()
export function issueBoardMemory(deviceId: string, managerId: string): BoardMemory {
  const key = `${deviceId}:${managerId}`
  let memory = memories.get(key)
  if (!memory) {
    memory = { open: null, only: {}, collapsed: {} }
    memories.set(key, memory)
  }
  return memory
}

/** 页签行：issue 的角标是需要你的对象数（与侧栏“N 待处理”同源），其余沿用现有计数 */
export function IssueTabs({
  tab,
  onTab,
  manager,
  suggestions,
  extra,
}: {
  /** null：停在 GitHub、飞书、审批这些外部页签上 */
  tab: IssueBoardTab | null
  onTab(tab: IssueBoardTab): void
  manager: ManagerView
  suggestions: readonly SuggestionView[]
  /** 外部来源的页签（GitHub、飞书、审批），规则不变 */
  extra: ReactNode
}) {
  const t = useT()
  const { view } = useIssueV2()
  const counts: Record<IssueBoardTab, number> = {
    issues: view?.list.counts?.needsYou ?? managerAttentionCount(manager),
    decisions: manager.pendingDecisions,
    suggestions: suggestionCount(suggestions),
    requests: manager.pendingRequests ?? 0,
    reports: manager.pendingReports ?? 0,
    lines: manager.runningLines,
  }
  return (
    <div className="mg-inbox-tabs seg iv2-tabs">
      {ISSUE_BOARD_TABS.map((key) => (
        <button
          type="button"
          key={key}
          data-iv2-tab={key}
          data-board-tab={key}
          aria-pressed={tab === key}
          title={key === 'issues' && counts.issues ? t('iv2.tab.issues.tip') : undefined}
          onClick={() => onTab(key)}
        >
          {t(`iv2.tab.${key}`)}
          {counts[key] ? (
            <span className={key === 'reports' || key === 'lines' ? 'pill mute' : 'pill wait'}>
              {counts[key]}
            </span>
          ) : null}
        </button>
      ))}
      {extra}
    </div>
  )
}

/** 条目页与工作线页的组头：折叠三角、颜色点、编号、标题、条数；右侧单独的 ↗ 进详情 */
export function GroupHead({
  issue,
  title,
  count,
  collapsed,
  onToggle,
}: {
  issue: ManagerItemGroupKey
  title: string | null
  count: number
  collapsed: boolean
  onToggle(): void
}) {
  const t = useT()
  const { open } = useIssueV2()
  const known = issue === 'none' ? null : knownIssue(issue)
  const name = issue === 'none' ? t('iv2.none.group') : (title ?? known?.title ?? '')
  return (
    <div className="iv2-group-head" data-iv2-group={issue}>
      <button
        type="button"
        className="iv2-group-toggle"
        aria-expanded={!collapsed}
        data-iv2-group-toggle={issue}
        onClick={onToggle}
      >
        <span className="iv2-fold" aria-hidden="true">
          {collapsed ? '▸' : '▾'}
        </span>
        {known ? <StateDot state={known.state} outcome={known.outcome} /> : null}
        {issue === 'none' ? null : <span className="mono dim">{issue}</span>}
        <b className="ell grow" title={issue === 'none' ? t('iv2.none.tip') : undefined}>
          {name}
        </b>
        <span className="dim iv2-group-n">{t('iv2.items', { n: count })}</span>
      </button>
      {issue === 'none' ? null : (
        <button
          type="button"
          className="ibtn iv2-group-jump"
          data-iv2-group-jump={issue}
          title={t('iv2.group.open', { id: issue })}
          aria-label={t('iv2.group.open', { id: issue })}
          onClick={() => open(issue)}
        >
          <Icon name="next" small />
        </button>
      )}
    </div>
  )
}

/** 一个条目页签或工作线页签当前的 issue 筛选与收起的组 */
function useTabState(tab: IssueBoardTab) {
  const { manager } = useIssueV2()
  const memory = issueBoardMemory(manager.deviceId, manager.id)
  const [only, setOnlyState] = useState<IssuePick>(memory.only[tab] ?? null)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => new Set(memory.collapsed[tab]),
  )
  const setOnly = (value: IssuePick) => {
    memory.only[tab] = value
    setOnlyState(value)
  }
  const toggle = (key: string) => {
    const next = new Set(collapsed)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    memory.collapsed[tab] = next
    setCollapsed(next)
  }
  return { only, setOnly, collapsed, toggle }
}

/** 决策、建议、请你做、报告：控制台照旧，加分组与标记 */
function ItemTab({
  tab,
  kind,
  renderConsole,
}: {
  tab: IssueBoardTab
  kind: ManagerIssueKind
  renderConsole(kind: ManagerIssueKind, v2: IssueConsoleV2): ReactNode
}) {
  const { open } = useIssueV2()
  const { only, setOnly, collapsed, toggle } = useTabState(tab)
  const grouped = only === null
  return (
    <>
      {renderConsole(kind, {
        issue: only,
        grouped,
        collapsed,
        groupHead: (row) => (
          <GroupHead
            issue={row.issue}
            title={row.title}
            count={row.count}
            collapsed={row.collapsed}
            onToggle={() => toggle(row.issue)}
          />
        ),
        toolbar: (filter, onFilter) => (
          <ItemToolbar only={only} onOnly={setOnly} filter={filter} onFilter={onFilter} />
        ),
        mark: (head: ManagerIssueItemHead) => (
          <ItemIssueMark
            head={head}
            grouped={grouped}
            here={only && only !== 'none' ? only : null}
            onOpen={open}
          />
        ),
      })}
    </>
  )
}

/** 工作线页：每条线标所属 issue；全部时按 issue 分组，可用 issue 选择器筛选 */
function LinesTab({ pages }: { pages: ManagerBoardPages }) {
  const t = useT()
  const { manager, open } = useIssueV2()
  const { only, setOnly, collapsed, toggle } = useTabState('lines')
  const lines = pages.lines
    .filter((line) => !line.archived)
    .filter(
      (line) =>
        only === null ||
        (only === 'none'
          ? !line.issue || line.issue === 'none'
          : line.issue === only || line.relatedIssues?.includes(only)),
    )
  // 同一 issue 的线排在一起，组的先后按组内第一条的位置
  const order = new Map<string, number>()
  for (const line of lines) {
    const key = line.issue && line.issue !== 'none' ? line.issue : 'none'
    if (!order.has(key)) order.set(key, key === 'none' ? Number.MAX_SAFE_INTEGER : order.size)
  }
  const sorted = [...lines].sort(
    (a, b) =>
      (order.get(a.issue && a.issue !== 'none' ? a.issue : 'none') ?? 0) -
      (order.get(b.issue && b.issue !== 'none' ? b.issue : 'none') ?? 0),
  )
  const rows =
    only === null
      ? groupManagerItemsByIssue(
          sorted.map((line) => ({ ...line, issueTitle: null })),
          collapsed,
        )
      : sorted.map((line) => ({ kind: 'item' as const, head: { ...line, issueTitle: null } }))
  const groupKey = groupKeys()
  return (
    <div className="mg-stack iv2-lines" data-iv2-lines>
      <ItemToolbar only={only} onOnly={setOnly} />
      {rows.map((row) =>
        row.kind === 'group' ? (
          <GroupHead
            key={groupKey(row.issue)}
            issue={row.issue}
            title={null}
            count={row.count}
            collapsed={row.collapsed}
            onToggle={() => toggle(row.issue)}
          />
        ) : (
          <LineCard
            key={row.head.threadId}
            line={row.head}
            deviceId={manager.deviceId}
            mark={
              only === null ? null : (
                <ItemIssueMark
                  head={row.head}
                  grouped={false}
                  here={only !== 'none' ? only : null}
                  onOpen={open}
                />
              )
            }
          />
        ),
      )}
      {!lines.length ? <p className="dim">{t('manager.none')}</p> : null}
    </div>
  )
}

export function IssueBoardBody({
  tab,
  detail,
  onBack,
  fresh,
  triage,
  pages,
  issueCommands,
  onItem,
  renderConsole,
}: {
  tab: IssueBoardTab
  /** issue 页签上打开着的详情 */
  detail: ManagerIssueNumber | null
  onBack(): void
  fresh: ManagerIssueNumber | null
  triage: { count: number; open(): void } | null
  pages: ManagerBoardPages
  issueCommands: IssueCommands
  onItem(id: string): void
  renderConsole(kind: ManagerIssueKind, v2: IssueConsoleV2): ReactNode
}) {
  const { open, view } = useIssueV2()
  // 组头、选择器、标签要用编号对应的标题和状态：列表和详情读到的都记一份
  rememberIssueView(view)
  const kind = TAB_KIND[tab]
  if (kind) return <ItemTab key={tab} tab={tab} kind={kind} renderConsole={renderConsole} />
  if (tab === 'lines') return <LinesTab pages={pages} />
  if (detail)
    return (
      <IssueDetail
        key={detail}
        id={detail}
        issueCommands={issueCommands}
        onBack={onBack}
        onItem={onItem}
        renderNeeds={(needKind) =>
          renderConsole(needKind, {
            issue: detail,
            grouped: false,
            embedded: true,
            mark: (head) => (
              <ItemIssueMark head={head} grouped={false} here={detail} onOpen={open} />
            ),
          })
        }
      />
    )
  return <IssueList fresh={fresh} triage={triage} onOpen={open} onItem={onItem} />
}
