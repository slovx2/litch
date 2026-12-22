// issue 详情的时间线（71 号 4.7、8.3）：[全部 | 讨论]。全部是设备给的事件（新在前），按核心的规则折叠
// （同一条线连续回报、连续小改动、经理待办变化），底部“更早的”往前翻、评论框；讨论直接用第一版的讨论区
// （评论、经理的提问与作答、草稿与输入法规则都照旧）。
import { useEffect, useState } from 'react'
import type {
  ManagerIssueDetailView,
  ManagerIssueEvent,
  ManagerIssueNumber,
} from '../../../../core/src/model-manager-issue-v2.mts'
import {
  foldManagerIssueTimeline,
  type ManagerIssueTimelineRow,
} from '../../../../core/src/projection/manager-issue-v2-rows.mts'
import { useT } from '../../app/appearance.ts'
import { reasonOf } from '../../app/errors.ts'
import { ago } from '../../app/format.ts'
import { useDiscussionPane } from '../discussion-pane.ts'
import type { IssueCommands } from '../issues/data.ts'
import { ISSUE_PANE_PREFIX } from '../issues/IssueConsole.tsx'
import { IssueDiscussion } from '../issues/IssueDiscussion.tsx'
import { useIssueV2 } from './data.ts'
import { DiscussionThread, DistilledTag, OriginalLink, WordsText } from './TimelineTalk.tsx'
import { eventText, eventTip, eventWho } from './text.ts'

/** 事件里能点开的条目编号（D/R/P/S） */
function itemOf(event: ManagerIssueEvent): string | null {
  const body = event.body as { id?: unknown }
  return typeof body.id === 'string' && /^[DRPS]-\d+$/.test(body.id) ? body.id : null
}

type DiscussionEvent = Extract<ManagerIssueEvent, { kind: 'item_discussed' | 'item_resolved' }>

/** “打开卡片 ↗”：到条目页定位这张卡，并在看板底部打开它的讨论 */
function OpenCard({ id, onItem }: { id: string; onItem(id: string): void }) {
  const t = useT()
  const pane = useDiscussionPane()
  return (
    <button
      type="button"
      className="iv2-tl-act"
      data-act="iv2-open-card"
      data-iv2-ref={id}
      title={t('iv2.group.open', { id })}
      onClick={() => {
        onItem(id)
        // 条目页画出这张卡之后再打开讨论分屏（分屏属于看板，换页签不关）
        setTimeout(() => pane?.open(`${ISSUE_PANE_PREFIX}${id}`), 0)
      }}
    >
      {t('iv2.disc.open')} ↗
    </button>
  )
}

function EventRow({
  event,
  now,
  onItem,
  discussed,
}: {
  event: ManagerIssueEvent
  now: number
  onItem(id: string): void
  /** 这个条目有讨论（时间线分页给的计数）：已作答行也能展开 */
  discussed?: boolean
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const item = itemOf(event)
  const talk = event.kind === 'comment' || event.kind === 'question' || event.kind === 'answer'
  const who = eventWho(t, event)
  const via =
    event.via && 'related' in event.via ? (
      <span className="dim"> · {t('iv2.owned.by', { id: event.via.related })}</span>
    ) : null
  const time = (
    <time className="dim" dateTime={new Date(event.at).toISOString()}>
      {ago(event.at, Math.max(now, event.at), t)}
    </time>
  )
  // 经理归纳的用户发言：你 · 经理归纳 “……” 原文 ↗
  if (event.kind === 'user_words')
    return (
      <li data-kind={event.kind}>
        {time}
        <i className="iv2-tl-dot" aria-hidden="true" />
        <span className="grow iv2-words">
          <b>{who}</b>
          <DistilledTag /> <WordsText text={event.body.text} />
          <OriginalLink messages={event.body.messages} />
        </span>
      </li>
    )
  // 单条讨论：整句可点，就地展开这个条目的讨论
  if (event.kind === 'item_discussed')
    return (
      <li
        data-kind={event.kind}
        data-via={event.via ? 'other' : undefined}
        data-open={open || undefined}
      >
        {time}
        <i className="iv2-tl-dot" aria-hidden="true" />
        <span className="grow">
          <button
            type="button"
            className="iv2-tl-toggle"
            data-act="iv2-disc-toggle"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <span aria-hidden="true">{open ? '▾' : '▸'}</span> {who ? <b>{who} </b> : null}
            {eventText(t, event)}
          </button>
          {via}
        </span>
        <OpenCard id={event.body.id} onItem={onItem} />
        {open ? <DiscussionThread id={event.body.id} events={[event]} now={now} /> : null}
      </li>
    )
  const expandable = event.kind === 'item_resolved' && discussed
  const originEdited =
    event.kind === 'edited' && (event.body.fields.includes('origin') || Boolean(event.body.origin))
  return (
    <li
      data-kind={event.kind}
      data-edited-origin={originEdited || undefined}
      data-via={event.via ? 'other' : undefined}
      data-open={open || undefined}
    >
      {time}
      <i className="iv2-tl-dot" aria-hidden="true" />
      <span className="grow">
        {who ? <b>{who} </b> : null}
        <span className={talk ? undefined : 'dim'} title={eventTip(event)}>
          {eventText(t, event)}
        </span>
        {via}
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
      {expandable ? (
        <button
          type="button"
          className="iv2-tl-act"
          data-act="iv2-disc-toggle"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span aria-hidden="true">{open ? '▾' : '▸'}</span>{' '}
          {t(open ? 'iv2.disc.collapse' : 'iv2.disc.expand')}
        </button>
      ) : null}
      {expandable && open ? (
        <DiscussionThread
          id={(event as Extract<ManagerIssueEvent, { kind: 'item_resolved' }>).body.id}
          events={[event as DiscussionEvent]}
          now={now}
        />
      ) : null}
    </li>
  )
}

/** 同一条目上连续的讨论折成一行“D-40 上讨论 3 条”，点开就地展开 */
function DiscussionFold({
  row,
  now,
  onItem,
}: {
  row: Extract<ManagerIssueTimelineRow, { kind: 'discussion' }>
  now: number
  onItem(id: string): void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const via = row.first.via && 'related' in row.first.via ? row.first.via.related : null
  return (
    <li data-kind="item_discussed" data-fold="discussion" data-open={open || undefined}>
      <time className="dim" dateTime={new Date(row.first.at).toISOString()}>
        {ago(row.first.at, Math.max(now, row.first.at), t)}
      </time>
      <i className="iv2-tl-dot" aria-hidden="true" />
      <span className="grow">
        <button
          type="button"
          className="iv2-tl-toggle"
          data-act="iv2-disc-toggle"
          data-iv2-disc-fold={row.objectId}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span aria-hidden="true">{open ? '▾' : '▸'}</span>{' '}
          {t('iv2.fold.discussion', { id: row.objectId, n: row.count })}
        </button>
        {via ? <span className="dim"> · {t('iv2.owned.by', { id: via })}</span> : null}
      </span>
      <OpenCard id={row.objectId} onItem={onItem} />
      {open ? <DiscussionThread id={row.objectId} events={row.events} now={now} /> : null}
    </li>
  )
}

/** 时间线的一行：普通事件、讨论折叠、其余几种折叠（线连续回报、小改动、待办变化） */
function TimelineRow({
  row,
  now,
  discussions,
  onItem,
}: {
  row: ManagerIssueTimelineRow
  now: number
  discussions: Partial<Record<string, number>> | undefined
  onItem(id: string): void
}) {
  const t = useT()
  if (row.kind === 'event')
    return (
      <EventRow
        event={row.event}
        now={now}
        onItem={onItem}
        discussed={
          row.event.kind === 'item_resolved' && (discussions?.[row.event.body.id] ?? 0) > 0
        }
      />
    )
  if (row.kind === 'discussion') return <DiscussionFold row={row} now={now} onItem={onItem} />
  return (
    <li className="iv2-tl-fold" data-fold={row.kind}>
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
  )
}

const rowKey = (row: ManagerIssueTimelineRow) =>
  row.kind === 'event' ? String(row.event.seq) : `fold:${row.events[0]?.seq}`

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
  const { view, commands, manager, disabled, reason, chat } = useIssueV2()
  const [tab, setTab] = useState<'all' | 'talk'>('all')
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const page = view?.timelines[id]?.all ?? detail.contents?.timeline
  const rows = foldManagerIssueTimeline(page?.entries ?? [])
  const loading = view?.loading.includes(`timeline:${id}:all`) ?? false
  // 讨论页签：评论、问答照旧是第一版的讨论区；条目上的讨论和经理归纳的发言（对话扩展才有）排在它上面
  const talkPage = chat ? view?.timelines[id]?.talk : undefined
  const talkRows = foldManagerIssueTimeline(
    (talkPage?.entries ?? []).filter(
      (event) => event.kind === 'item_discussed' || event.kind === 'user_words',
    ),
  )
  const talkLoaded = Boolean(talkPage) || (view?.loading.includes(`timeline:${id}:talk`) ?? false)
  useEffect(() => {
    if (tab === 'talk' && chat && !talkLoaded) void commands.timeline(id, 'talk').catch(() => {})
  }, [tab, chat, talkLoaded, commands, id])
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
        <>
          {talkRows.length ? (
            <ol className="iv2-timeline" data-iv2-talk-chat>
              {talkRows.map((row) => (
                <TimelineRow
                  key={rowKey(row)}
                  row={row}
                  now={now}
                  discussions={talkPage?.discussions}
                  onItem={onItem}
                />
              ))}
            </ol>
          ) : null}
          <IssueDiscussion
            issue={detail.issue}
            draftKey={JSON.stringify([manager.deviceId, manager.id, id])}
            disabled={disabled}
            reason={reason}
            special={false}
            onComment={(body) =>
              issueCommands.comment({ id, revision: detail.issue.revision, body })
            }
          />
        </>
      ) : (
        <>
          <ol className="iv2-timeline">
            {rows.map((row) => (
              <TimelineRow
                key={rowKey(row)}
                row={row}
                now={now}
                discussions={page?.discussions}
                onItem={onItem}
              />
            ))}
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
