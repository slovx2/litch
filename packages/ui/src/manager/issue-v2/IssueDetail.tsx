// issue 详情（71 号 8.3）：返回 → 标题行（状态、⋯ 菜单）→ 现状（过时标记）→ 需要你（条目页同一套卡片）
// → 时间线与评论 → 工作线、报告、经理待办、外部、相关。数据来自核心的 issuesV2.details[X-n]，打开时登记观察。
import { type ReactNode, useState } from 'react'
import type { ManagerIssueNumber } from '../../../../core/src/model-manager-issue-v2.mts'
import { managerIssueRowBadge } from '../../../../core/src/projection/manager-issue-v2-list.mts'
import type { ManagerIssueNeed } from '../../../../protocol/src/manager-issue-v2.mts'
import type { ManagerIssueKind } from '../../../../protocol/src/manager-issues.mts'
import { requestOpenSession } from '../../app/actions.ts'
import { useT } from '../../app/appearance.ts'
import { useCloseLayer } from '../../app/close-layer.ts'
import { reasonOf } from '../../app/errors.ts'
import { ago } from '../../app/format.ts'
import { Caret, Check, Icon } from '../../app/icons.tsx'
import { IssueExternal } from '../../external/IssueExternal.tsx'
import { ExternalLink } from '../../transcript/ExternalLink.tsx'
import { BoardError } from '../BoardError.tsx'
import { BoardMarkdown } from '../BoardMarkdown.tsx'
import type { IssueCommands } from '../issues/data.ts'
import { useIssueV2, useIssueV2Watch } from './data.ts'
import { IssueMenu } from './IssueMenu.tsx'
import { IssueTimeline } from './IssueTimeline.tsx'
import { IssueLineCard } from './LineCard.tsx'
import { usePop } from './ListToolbar.tsx'
import {
  isExcludedByListFilter,
  isManagerProxyOrigin,
  issueOriginOf,
  isUnsupportedOriginError,
  MANAGER_ISSUE_ORIGINS,
  type ManagerIssueOrigin,
  verifyIssueOriginUpdate,
} from './origin.ts'
import { StateChip, StateDot } from './parts.tsx'
import { eventText, eventWho, issueBadgeText, issueOriginText } from './text.ts'

const NEED_KINDS: ManagerIssueKind[] = ['decision', 'request', 'suggestion', 'report']

/** 详情头部单一来源编辑：保留原外部绑定与作者，失败时原值不变且可恢复重试 */
function IssueOriginRow({
  id,
  issue,
  issueCommands,
}: {
  id: ManagerIssueNumber
  issue: NonNullable<ReturnType<typeof useIssueV2>['view']>['details'][string]['issue']
  issueCommands: IssueCommands
}) {
  const t = useT()
  const { view, commands, disabled, reason } = useIssueV2()
  const { open, setOpen, root } = usePop()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const origin = issueOriginOf(issue)
  const proxy = isManagerProxyOrigin(issue)
  const writing = (view?.writing.includes(id) ?? false) || busy
  const excluded = isExcludedByListFilter(issue, view?.list.filter)

  const pick = (next: ManagerIssueOrigin) => {
    setOpen(false)
    if (next === origin || disabled || writing) return
    setBusy(true)
    setError('')
    setSaved(false)
    void issueCommands
      .update({
        id,
        revision: issue.revision,
        patch: { origin: next },
        why: t('iv2.origin.edit.why'),
      })
      .then(
        (result) => {
          setBusy(false)
          if (!verifyIssueOriginUpdate(result as { issue?: unknown } | null | undefined, next)) {
            setError(t('iv2.origin.unsupported'))
            return
          }
          setSaved(true)
          // 触发列表按当前筛选刷新，确保返回列表即见联动结果
          void commands.query().catch(() => {})
        },
        (cause) => {
          setBusy(false)
          setError(
            isUnsupportedOriginError(cause) ? t('iv2.origin.unsupported') : reasonOf(cause, t),
          )
        },
      )
  }

  return (
    <div className="iv2-head-meta" data-iv2-origin-row>
      <span className="dim">{t('iv2.filter.source')}</span>
      <span className="iv2-pick" ref={root}>
        <button
          type="button"
          className="iv2-origin-trigger"
          data-act="iv2-origin-edit"
          data-origin={origin ?? 'unset'}
          disabled={disabled || writing}
          aria-haspopup="listbox"
          aria-expanded={open}
          title={disabled ? reason : t('iv2.origin.edit.tip')}
          onClick={() => {
            setError('')
            setOpen(!open)
          }}
        >
          <span data-iv2-origin-label>
            {origin ? issueOriginText(t, origin) : t('iv2.origin.unset')}
          </span>
          <Caret />
        </button>
        {open ? (
          <div
            className="pick-pop down iv2-origin-edit-pop"
            role="listbox"
            aria-label={t('iv2.origin.edit.tip')}
            data-iv2-origin-menu
          >
            <div className="pick-list">
              {MANAGER_ISSUE_ORIGINS.map((one) => {
                const selected = origin === one
                return (
                  <button
                    type="button"
                    role="option"
                    key={one}
                    className="pick-opt iv2-origin-opt"
                    data-act="iv2-origin-pick"
                    data-origin={one}
                    aria-selected={selected}
                    onClick={() => pick(one)}
                  >
                    <span className="iv2-origin-mark" aria-hidden="true">
                      {selected ? <Check /> : null}
                    </span>
                    <span className="iv2-origin-main">
                      <b>{issueOriginText(t, one)}</b>
                      <span className="iv2-opt-sub">{t(`iv2.origin.${one}.desc`)}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        ) : null}
      </span>
      {proxy ? (
        <span className="iv2-tag" data-proxy="true" title={t('iv2.origin.proxy.tip')}>
          {t('iv2.origin.proxy')}
        </span>
      ) : null}
      {saved && !error ? (
        <span className="iv2-origin-saved" data-iv2-origin-saved>
          {t('iv2.origin.saved')}
        </span>
      ) : null}
      {excluded ? (
        <span
          className="iv2-origin-excluded"
          data-iv2-origin-excluded
          title={t('iv2.origin.excluded.tip')}
        >
          {t('iv2.origin.excluded')}
        </span>
      ) : null}
      {error ? (
        <p className="err iv2-origin-err" role="alert" data-iv2-origin-error>
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function IssueDetail({
  id,
  issueCommands,
  onBack,
  onItem,
  renderNeeds,
}: {
  id: ManagerIssueNumber
  issueCommands: IssueCommands
  onBack(): void
  /** 打开一个条目（D/R/P/S） */
  onItem(id: string): void
  /** “需要你”的条目：条目页同一套控制台卡片，只列这个 issue 的待处理条目 */
  renderNeeds(kind: ManagerIssueKind): ReactNode
}) {
  const t = useT()
  const { view, manager, open } = useIssueV2()
  useIssueV2Watch(manager, [id])
  const detail = view?.details[id]
  const loading = view?.loading.includes(`detail:${id}`)
  // 详情页在桌面上算一层浮层：Cmd/Ctrl+W 和点“返回列表”一样
  useCloseLayer(onBack)
  const back = (
    <button type="button" className="btn ghost iv2-back" data-act="iv2-back" onClick={onBack}>
      <Icon name="prev" small />
      {t('iv2.back')}
    </button>
  )
  if (!detail)
    return (
      <div className="iv2-detail" data-iv2-detail={id}>
        {back}
        <h2 className="iv2-head-title">
          <span className="mono dim">{id}</span>
        </h2>
        {view?.error && !loading ? (
          <BoardError error={view.error} />
        ) : (
          <p className="dim">{t('manager.loading')}</p>
        )}
      </div>
    )
  const { issue, contents } = detail
  const mergedInto = issue.mergedInto
  const state = issue.state ?? 'active'
  const needs = contents?.needs ?? []
  const objectNeeds = needs.filter(
    (need): need is Extract<ManagerIssueNeed, { kind: 'object' }> => need.kind === 'object',
  )
  const lineNeeds = needs.filter(
    (need): need is Extract<ManagerIssueNeed, { kind: 'line' }> => need.kind === 'line',
  )
  const kinds = NEED_KINDS.filter((kind) => objectNeeds.some((need) => need.head.kind === kind))
  const staleBy = contents?.staleBy ?? []
  const todos = contents?.todos ?? []
  const counted = todos.filter((todo) => todo.state !== 'dropped')
  const done = counted.filter((todo) => todo.state === 'done').length
  const raw = issue.capture?.raw.trim()
  const head = issue.state
    ? {
        state: issue.state,
        stateWhy: issue.stateWhy ?? 'recent',
        needs: issue.needs ?? { count: 0, related: 0 },
        lines: issue.lines ?? { running: 0, failed: 0, total: 0 },
        ...(issue.wait ? { wait: issue.wait } : {}),
        ...(issue.outcome ? { outcome: issue.outcome } : {}),
        ...(issue.mergedInto ? { mergedInto: issue.mergedInto } : {}),
      }
    : null
  const badge =
    head && head.state !== 'ended'
      ? issueBadgeText(
          t,
          managerIssueRowBadge(head as Parameters<typeof managerIssueRowBadge>[0], Date.now()),
        )
      : null
  return (
    <div className="iv2-detail" data-iv2-detail={id}>
      {back}
      <header className="iv2-head">
        <div className="iv2-head-top">
          <span className="mono dim">{issue.id}</span>
          <h2 className="iv2-head-title grow">{issue.title}</h2>
          {/* 状态的原因（等 CI、线失败……）同原型不另占一行，放在状态的悬停提示里 */}
          <StateChip
            state={state}
            outcome={issue.outcome}
            tip={badge ? [badge.text, badge.tip].filter(Boolean).join('\n') : undefined}
          />
          <IssueMenu id={id} issue={issue} issueCommands={issueCommands} />
        </div>
        <IssueOriginRow id={id} issue={issue} issueCommands={issueCommands} />
        {issue.summary ? (
          <p className="iv2-now" data-stale={issue.summary.stale || undefined}>
            <span>{issue.summary.text}</span>{' '}
            <span className="dim iv2-now-meta">
              {t('iv2.who.manager')} · {ago(issue.summary.at, Date.now(), t)}
              {issue.summary.stale && staleBy.length ? (
                <span
                  className="iv2-stale"
                  title={staleBy
                    .map((event) =>
                      [eventWho(t, event), eventText(t, event)].filter(Boolean).join(' '),
                    )
                    .join('\n')}
                >
                  {' · '}
                  {t('iv2.stale', { n: staleBy.length })}
                </span>
              ) : null}
            </span>
          </p>
        ) : null}
        {mergedInto ? (
          <button type="button" className="iv2-owner" onClick={() => open(mergedInto)}>
            {t('iv2.merged.into', { id: mergedInto })} ↗
          </button>
        ) : null}
        {issue.ended?.reason ? (
          <p className="dim">{t('iv2.ended.reason', { reason: issue.ended.reason })}</p>
        ) : null}
      </header>
      {needs.length ? (
        <section className="iv2-sec iv2-needs" data-iv2-needs>
          <h3>
            {t('iv2.sec.needs')} <span className="pill wait">{needs.length}</span>
          </h3>
          {lineNeeds.map((need) => (
            <button
              type="button"
              key={`${need.threadId}:${need.request}`}
              className="iv2-link"
              data-iv2-line-need={need.threadId}
              onClick={() =>
                requestOpenSession({ deviceId: manager.deviceId, sessionId: need.threadId })
              }
            >
              <span className="grow ell">
                {t('iv2.line.request', { title: need.title })} ·{' '}
                {t(`iv2.line.request.${need.request}`)}
              </span>
              <span aria-hidden="true">↗</span>
            </button>
          ))}
          {kinds.map((kind) => (
            <div key={kind} data-iv2-needs-kind={kind}>
              {renderNeeds(kind)}
            </div>
          ))}
        </section>
      ) : null}
      {issue.body || (raw && raw !== issue.title) ? (
        <details className="iv2-sec iv2-body">
          <summary>{t('iv2.sec.body')}</summary>
          {issue.body ? <BoardMarkdown text={issue.body} /> : null}
          {raw && raw !== issue.title && raw !== issue.body.trim() ? (
            <blockquote className="iv2-raw" title={t('iv2.sec.raw')}>
              {raw}
            </blockquote>
          ) : null}
        </details>
      ) : null}
      <IssueTimeline id={id} detail={detail} issueCommands={issueCommands} onItem={onItem} />
      {contents?.lines.length ? (
        <section className="iv2-sec" data-iv2-lines>
          <h3>{t('iv2.sec.lines')}</h3>
          {contents.lines.map((line) => (
            <IssueLineCard key={line.threadId} line={line} deviceId={manager.deviceId} />
          ))}
        </section>
      ) : null}
      {contents?.reports.length ? (
        <section className="iv2-sec" data-iv2-reports>
          <h3>{t('iv2.sec.reports')}</h3>
          {contents.reports.map((report) => (
            <button
              type="button"
              key={report.id}
              className="iv2-link"
              onClick={() => onItem(report.id)}
            >
              <span className="mono dim">{report.id}</span>
              <span className="ell grow">{report.title}</span>
              {report.issue && report.issue !== id && report.issue !== 'none' ? (
                <span className="dim">{t('iv2.owned.by', { id: report.issue })}</span>
              ) : null}
              <span aria-hidden="true">↗</span>
            </button>
          ))}
        </section>
      ) : null}
      {todos.length ? (
        <details className="iv2-sec iv2-todos" data-iv2-todos>
          <summary title={t('iv2.sec.todos.tip')}>
            {t('iv2.sec.todos', { done, total: counted.length })}
          </summary>
          <ul>
            {todos.map((todo) => (
              <li key={todo.id} data-state={todo.state}>
                <span
                  className="iv2-todo-mark"
                  role="img"
                  aria-label={t(`iv2.todo.${todo.state}`)}
                />
                <span className="grow">{todo.title}</span>
                <span className="dim iv2-todo-owner">
                  {todo.owner.kind === 'manager'
                    ? t('iv2.who.manager')
                    : (contents?.lines.find(
                        (line) => line.threadId === (todo.owner as { threadId: string }).threadId,
                      )?.title ?? t('iv2.todo.line'))}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {issue.externalRefs?.length || contents?.feishuThreads.length || contents?.noReply.length ? (
        <section className="iv2-sec" data-iv2-external>
          <h3>{t('iv2.sec.external')}</h3>
          <IssueExternal manager={manager} issue={issue} />
          {contents?.feishuThreads.length ? (
            <div className="ext-row" data-iv2-feishu>
              <span className="ext-refs-label">{t('iv2.source.feishu')}</span>
              {contents.feishuThreads.map((thread) =>
                thread.url ? (
                  <ExternalLink
                    key={thread.threadKey}
                    href={thread.url}
                    openInSystem
                    className="ext-text-link"
                  >
                    <span className="mono">{thread.chatId}</span>
                  </ExternalLink>
                ) : (
                  <span key={thread.threadKey} className="mono dim" title={thread.threadKey}>
                    {thread.chatId}
                  </span>
                ),
              )}
              <span className="grow" />
              {issue.missingResultReply ? (
                <span className="iv2-tag" data-reply-owed title={t('iv2.reply.owed.tip')}>
                  {t('iv2.reply.owed')}
                </span>
              ) : null}
            </div>
          ) : null}
          {contents?.noReply.map((one) => (
            <p key={one.ref} className="dim">
              {t('iv2.noReply', { ref: one.ref, reason: one.reason })}
            </p>
          ))}
        </section>
      ) : null}
      {contents?.related.length || contents?.mergedFrom.length ? (
        <section className="iv2-sec" data-iv2-related>
          <h3>{t('iv2.sec.related')}</h3>
          {contents.related.map((other) => (
            <button
              type="button"
              key={other.id}
              className="iv2-link"
              onClick={() => open(other.id)}
            >
              <StateDot state={other.state} />
              <span className="mono dim">{other.id}</span>
              <span className="ell grow">{other.title}</span>
              <span aria-hidden="true">↗</span>
            </button>
          ))}
          {contents.mergedFrom.map((from) => (
            <button type="button" key={from} className="iv2-link" onClick={() => open(from)}>
              <span className="mono dim">{from}</span>
              <span className="ell grow dim">{t('iv2.ev.merged.in', { id: from })}</span>
              <span aria-hidden="true">↗</span>
            </button>
          ))}
        </section>
      ) : null}
    </div>
  )
}
