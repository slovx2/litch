// issue 详情的时间线（71 号 4.7、8.3）：[全部 | 讨论]。全部是设备给的事件（新在前），按核心的规则折叠
// （同一条线连续回报、连续小改动、经理待办变化），底部“更早的”往前翻、评论框；讨论直接用第一版的讨论区
// （评论、经理的提问与作答、草稿与输入法规则都照旧）。
import { useState } from 'react'
import type {
  ManagerIssueDetailView,
  ManagerIssueEvent,
  ManagerIssueNumber,
} from '../../../../core/src/model-manager-issue-v2.mts'
import { foldManagerIssueTimeline } from '../../../../core/src/projection/manager-issue-v2-rows.mts'
import { useT } from '../../app/appearance.ts'
import { reasonOf } from '../../app/errors.ts'
import { ago } from '../../app/format.ts'
import type { IssueCommands } from '../issues/data.ts'
import { IssueDiscussion } from '../issues/IssueDiscussion.tsx'
import { useIssueV2 } from './data.ts'
import { eventText, eventTip, eventWho } from './text.ts'

/** 事件里能点开的条目编号（D/R/P/S） */
function itemOf(event: ManagerIssueEvent): string | null {
  const body = event.body as { id?: unknown }
  return typeof body.id === 'string' && /^[DRPS]-\d+$/.test(body.id) ? body.id : null
}

function EventRow({
  event,
  now,
  onItem,
}: {
  event: ManagerIssueEvent
  now: number
  onItem(id: string): void
}) {
  const t = useT()
  const item = itemOf(event)
  const talk = event.kind === 'comment' || event.kind === 'question' || event.kind === 'answer'
  return (
    <li data-kind={event.kind} data-via={event.via ? 'other' : undefined}>
      <time className="dim" dateTime={new Date(event.at).toISOString()}>
        {ago(event.at, Math.max(now, event.at), t)}
      </time>
      <i className="iv2-tl-dot" aria-hidden="true" />
      <span className="grow">
        {eventWho(t, event) ? <b>{eventWho(t, event)} </b> : null}
        <span className={talk ? undefined : 'dim'} title={eventTip(event)}>
          {eventText(t, event)}
        </span>
        {event.via && 'related' in event.via ? (
          <span className="dim"> · {t('iv2.owned.by', { id: event.via.related })}</span>
        ) : null}
        {item ? (
          <button
            type="button"
            className="iv2-ref"
            data-iv2-ref={item}
            title={t('iv2.group.open', { id: item })}
            onClick={() => onItem(item)}
          >
            ↗
          </button>
        ) : null}
      </span>
    </li>
  )
}

export function IssueTimeline({
  id,
  detail,
  issueCommands,
  onItem,
}: {
  id: ManagerIssueNumber
  detail: ManagerIssueDetailView
  /** 第一版的 issue 命令：评论 */
  issueCommands: IssueCommands
  onItem(id: string): void
}) {
  const t = useT()
  const { view, commands, manager, disabled, reason } = useIssueV2()
  const [tab, setTab] = useState<'all' | 'talk'>('all')
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const page = view?.timelines[id]?.all ?? detail.contents?.timeline
  const rows = foldManagerIssueTimeline(page?.entries ?? [])
  const loading = view?.loading.includes(`timeline:${id}:all`) ?? false
  const now = Date.now()
  const run = (request: Promise<unknown>) => {
    setBusy(true)
    return request.then(
      () => {
        setBusy(false)
        setError('')
        return true
      },
      (cause) => {
        setBusy(false)
        setError(reasonOf(cause, t))
        return false
      },
    )
  }
  const send = async () => {
    const body = comment.trim()
    if (!body || busy) return
    if (await run(issueCommands.comment({ id, revision: detail.issue.revision, body })))
      setComment('')
  }
  return (
    <section className="iv2-sec iv2-timeline-sec" data-iv2-timeline={tab}>
      <div className="iv2-sec-head">
        <h3>{t('iv2.sec.timeline')}</h3>
        <span className="grow" />
        <fieldset className="seg iv2-seg" aria-label={t('iv2.sec.timeline')}>
          {(['all', 'talk'] as const).map((one) => (
            <button
              type="button"
              key={one}
              data-iv2-tl={one}
              aria-pressed={tab === one}
              onClick={() => setTab(one)}
            >
              {t(`iv2.tl.${one}`)}
            </button>
          ))}
        </fieldset>
      </div>
      {tab === 'talk' ? (
        <IssueDiscussion
          issue={detail.issue}
          draftKey={JSON.stringify([manager.deviceId, manager.id, id])}
          disabled={disabled}
          reason={reason}
          special={false}
          onComment={(body) => issueCommands.comment({ id, revision: detail.issue.revision, body })}
        />
      ) : (
        <>
          <ol className="iv2-timeline">
            {rows.map((row) =>
              row.kind === 'event' ? (
                <EventRow key={row.event.seq} event={row.event} now={now} onItem={onItem} />
              ) : (
                <li key={`fold:${row.events[0]?.seq}`} className="iv2-tl-fold" data-fold={row.kind}>
                  <details>
                    <summary>
                      {row.kind === 'lineReports'
                        ? t('iv2.fold.reports', { title: row.title, n: row.events.length })
                        : row.kind === 'todos'
                          ? t('iv2.fold.todos', { n: row.events.length })
                          : t('iv2.fold.minor', { n: row.events.length })}
                    </summary>
                    <ol className="iv2-timeline">
                      {row.events.map((event) => (
                        <EventRow key={event.seq} event={event} now={now} onItem={onItem} />
                      ))}
                    </ol>
                  </details>
                </li>
              ),
            )}
          </ol>
          {page?.nextCursor ? (
            <button
              type="button"
              className="btn ghost iv2-tl-more"
              data-act="iv2-timeline-more"
              disabled={loading}
              onClick={() => void run(commands.timeline(id, 'all', true))}
            >
              {loading ? t('manager.loading') : t('iv2.tl.more')}
            </button>
          ) : null}
          <div className="iv2-comment">
            <textarea
              className="req-input"
              rows={1}
              data-act="iv2-comment"
              placeholder={disabled ? reason : t('iv2.comment.placeholder')}
              aria-label={t('iv2.comment.placeholder')}
              disabled={disabled}
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.shiftKey) return
                // 输入法还在选词：这个回车是确认候选
                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                event.preventDefault()
                void send()
              }}
            />
            <button
              type="button"
              className="btn"
              data-act="iv2-comment-send"
              disabled={disabled || busy || !comment.trim()}
              title={disabled ? reason : undefined}
              onClick={() => void send()}
            >
              {t('iv2.comment.send')}
            </button>
          </div>
        </>
      )}
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  )
}
