// issue 第二版的小部件：状态记号、标题后的小标签、条目卡头的“属于 X-n / 相关于 X-k”标记。
// 条目卡片本身不在这里：决策、请你做、建议、报告照旧用控制台的 IssueCard / IssueQuick。
import type { ManagerIssueHeadV2 } from '../../../../core/src/model-manager-issue-v2.mts'
import { managerItemIssueMark } from '../../../../core/src/projection/manager-issue-v2-rows.mts'
import type {
  ManagerIssueMembership,
  ManagerIssueNumber,
  ManagerIssueOutcome,
  ManagerIssueState,
} from '../../../../protocol/src/manager-issue-v2.mts'
import { useT } from '../../app/appearance.ts'
import { isManagerProxyOrigin, issueOriginOf } from './origin.ts'
import { issueOriginText, issueStateText } from './text.ts'

/** 状态记号（列表行、组头、选择器用；形状随状态变，分组标题已经写了状态，这里只给悬停） */
export function StateDot({
  state,
  outcome,
}: {
  state: ManagerIssueState
  outcome?: ManagerIssueOutcome | null | undefined
}) {
  const t = useT()
  const label = issueStateText(t, state, outcome)
  return (
    <span
      className="iv2-dot"
      data-state={state}
      data-outcome={state === 'ended' ? (outcome ?? undefined) : undefined}
      role="img"
      aria-label={label}
      title={label}
    >
      <i aria-hidden="true" />
    </span>
  )
}

/** 带字的状态（详情头） */
export function StateChip({
  state,
  outcome,
  tip,
}: {
  state: ManagerIssueState
  outcome?: ManagerIssueOutcome | null | undefined
  /** 悬停提示：状态的原因 */
  tip?: string | undefined
}) {
  const t = useT()
  return (
    <span
      className="iv2-chip"
      title={tip}
      data-state={state}
      data-outcome={state === 'ended' ? (outcome ?? undefined) : undefined}
    >
      <i aria-hidden="true" />
      {issueStateText(t, state, outcome)}
    </span>
  )
}

/** 标题后的小标签：单一来源、与来源不重复的外部关联、待在原帖回复（虚线框）、待整理 */
export function HeadTags({
  head,
}: {
  head: Pick<ManagerIssueHeadV2, 'sources' | 'replyOwed' | 'capture' | 'state' | 'author'> & {
    origin?: unknown
  }
}) {
  const t = useT()
  const origin = issueOriginOf(head)
  const proxy = isManagerProxyOrigin(head)
  // 保留真实外部关联标志；若外部关联与主来源同名，不重复叠画两枚相同标签
  const extraSources = origin ? head.sources.filter((source) => source !== origin) : head.sources
  const untriaged = !!head.capture && !head.capture.triaged && head.state !== 'ended'
  if (!origin && !extraSources.length && !head.replyOwed && !untriaged) return null
  return (
    <span className="iv2-tags">
      {origin ? (
        <span
          className="iv2-tag"
          data-origin={origin}
          title={proxy ? t('iv2.origin.proxy.tip') : t(`iv2.origin.${origin}.desc`)}
        >
          {issueOriginText(t, origin)}
        </span>
      ) : null}
      {extraSources.map((source) => (
        <span key={source} className="iv2-tag" data-source={source}>
          {t(`iv2.source.${source}`)}
        </span>
      ))}
      {head.replyOwed ? (
        <span className="iv2-tag" data-reply-owed title={t('iv2.reply.owed.tip')}>
          {t('iv2.reply.owed')}
        </span>
      ) : null}
      {untriaged ? (
        <span className="iv2-tag" data-untriaged title={t('iv2.untriaged.tip')}>
          {t('iv2.untriaged')}
        </span>
      ) : null}
    </span>
  )
}

/**
 * 条目卡元信息下的小标记：分组时只标“相关于 X-k”（归属由组头表明）；
 * 平铺、按 issue 筛选或在详情的“需要你”里，标“属于 X-n”（here 是当前所在的 issue，自己名下的不标）。
 */
export function ItemIssueMark({
  head,
  grouped,
  here,
  onOpen,
}: {
  head: Partial<ManagerIssueMembership>
  grouped: boolean
  here?: ManagerIssueNumber | null | undefined
  onOpen(id: ManagerIssueNumber): void
}) {
  const t = useT()
  const mark = managerItemIssueMark(head, grouped)
  if (!mark) return null
  const owner = mark.owner && mark.owner !== here ? mark.owner : null
  const related = mark.related.filter((id) => id !== here)
  if (!owner && !related.length) return null
  return (
    <div className="iv2-item-mark">
      {owner ? (
        <button
          type="button"
          className="iv2-owner"
          data-iv2-owner={owner}
          title={here ? t('iv2.owned.tip', { id: owner }) : t('iv2.group.open', { id: owner })}
          onClick={(event) => {
            event.stopPropagation()
            onOpen(owner)
          }}
        >
          {t('iv2.owned.by', { id: owner })} ↗
        </button>
      ) : null}
      {related.map((id) => (
        <button
          type="button"
          key={id}
          className="iv2-owner dim"
          data-iv2-related={id}
          title={t('iv2.group.open', { id })}
          onClick={(event) => {
            event.stopPropagation()
            onOpen(id)
          }}
        >
          {t('iv2.related.of', { id })}
        </button>
      ))}
    </div>
  )
}
