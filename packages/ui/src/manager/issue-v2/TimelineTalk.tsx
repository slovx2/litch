// 时间线里的对话部分（71 号 12.2、12.4、12.8）：条目讨论就地展开、经理归纳的用户发言、“原文 ↗”跳回经理对话。
// 讨论正文不在时间线事件里，展开时才按条目读（managers.issue.discussion → issuesV2.discussions[编号]）。
import { useEffect, useState } from 'react'
import type {
  ManagerChatMessageRef,
  ManagerIssueDiscussionRow,
  ManagerIssueEvent,
} from '../../../../core/src/model-manager-issue-v2.mts'
import { expandManagerIssueDiscussion } from '../../../../core/src/projection/manager-issue-v2-rows.mts'
import type { ManagerChatOriginal } from '../../../../protocol/src/manager-issue-chat.mts'
import type { ManagerPostId } from '../../../../protocol/src/manager-posts.mts'
import { useT } from '../../app/appearance.ts'
import { ago } from '../../app/format.ts'
import { useIssueV2 } from './data.ts'
import { actorText } from './text.ts'

type DiscussionEvent = Extract<ManagerIssueEvent, { kind: 'item_discussed' | 'item_resolved' }>

/** “经理归纳”小标：用户的话由经理从对话里整理进来 */
export function DistilledTag() {
  const t = useT()
  return (
    <span className="iv2-tag iv2-distilled" title={t('iv2.distilled.tip')}>
      {t('iv2.distilled')}
    </span>
  )
}

/** 找不到原消息时，设备留的原文（或已不在的说明） */
type Fallback = { ref: ManagerChatMessageRef; original: ManagerChatOriginal | null }

/**
 * “原文 ↗”：切到经理对话定位原消息并闪一下。一条消息一个按钮；几条消息时逐条给 U-n。
 * 对话里找不到（经理重置后会话已不在、消息不在已读历史里）就读设备留的原文，显示在下面
 */
export function OriginalLink({ messages }: { messages: readonly ManagerChatMessageRef[] }) {
  const t = useT()
  const { revealChat, commands } = useIssueV2()
  const [fallback, setFallback] = useState<Fallback | null>(null)
  const [busy, setBusy] = useState(false)
  const jump = async (ref: ManagerChatMessageRef) => {
    if (busy) return
    setBusy(true)
    setFallback(null)
    try {
      if (await revealChat(ref)) return
      const original = await commands.original(ref.threadId, ref.id).catch(() => null)
      setFallback({ ref, original })
    } finally {
      setBusy(false)
    }
  }
  if (!messages.length) return null
  return (
    <>
      {messages.length === 1 ? (
        <button
          type="button"
          className="iv2-original-btn"
          data-act="iv2-original"
          data-iv2-message={messages[0]?.id}
          title={t('iv2.original.tip')}
          disabled={busy}
          onClick={() => void jump(messages[0] as ManagerChatMessageRef)}
        >
          {t('iv2.original')} ↗
        </button>
      ) : (
        <span className="iv2-original-list">
          <span className="dim">{t('iv2.original')}</span>
          {messages.map((ref) => (
            <button
              type="button"
              key={ref.id}
              className="iv2-original-btn mono"
              data-act="iv2-original"
              data-iv2-message={ref.id}
              title={t('iv2.original.tip')}
              disabled={busy}
              onClick={() => void jump(ref)}
            >
              {ref.id} ↗
            </button>
          ))}
        </span>
      )}
      {fallback ? (
        <span className="iv2-original" role="note" data-iv2-original={fallback.ref.id}>
          <span className="dim">
            {fallback.original ? t('iv2.original.missing') : t('iv2.original.gone')}
          </span>
          {fallback.original ? (
            <>
              <q className="iv2-original-text">{fallback.original.text}</q>
              {fallback.original.originalLength ? (
                <span className="dim">
                  {t('iv2.original.truncated', { n: fallback.original.originalLength })}
                </span>
              ) : null}
              {fallback.original.attachments ? (
                <span className="dim">
                  {t('iv2.original.attachments', { n: fallback.original.attachments })}
                </span>
              ) : null}
            </>
          ) : null}
          <button
            type="button"
            className="iv2-original-close"
            aria-label={t('iv2.original.close')}
            title={t('iv2.original.close')}
            onClick={() => setFallback(null)}
          >
            ×
          </button>
        </span>
      ) : null}
    </>
  )
}

/** 归纳发言的正文：引号里是经理写的那段，过长两行截断，点开看全 */
export function WordsText({ text }: { text: string }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  return (
    <button
      type="button"
      className="iv2-words-text"
      data-open={open || undefined}
      aria-expanded={open}
      title={open ? undefined : t('iv2.words.expand')}
      onClick={() => setOpen(!open)}
    >
      “{text}”
    </button>
  )
}

/** 讨论里一条的作者：你、经理（临时会话的答复也算经理那边）、外部的人 */
function rowWho(t: ReturnType<typeof useT>, row: ManagerIssueDiscussionRow): string {
  return actorText(t, row.actor)
}

/**
 * 就地展开的条目讨论：追问、答复、评论、归纳按时间合成一列；这次折叠范围里的几条高亮，
 * 更早的收成“更早 N 条”。events 是时间线里点开的那几条（折叠行、单行或已作答行）
 */
export function DiscussionThread({
  id,
  events,
  now,
}: {
  id: ManagerPostId
  events: readonly DiscussionEvent[]
  now: number
}) {
  const t = useT()
  const { view, commands } = useIssueV2()
  const rows = view?.discussions[id]
  const loading = view?.loading.includes(`discussion:${id}`) ?? false
  const [error, setError] = useState(false)
  const [earlierOpen, setEarlierOpen] = useState(false)
  // 没读过、或有新讨论后失效（键被核心删掉）：读一次
  useEffect(() => {
    if (rows || loading || error) return
    void commands.discussion(id).catch(() => setError(true))
  }, [rows, loading, error, commands, id])
  if (!rows)
    return (
      <div className="iv2-disc" data-iv2-disc={id}>
        <p className="dim">
          {error ? t('iv2.disc.failed') : t('manager.loading')}
          {error ? (
            <button type="button" className="iv2-ref" onClick={() => setError(false)}>
              {t('manager.paging.retry')}
            </button>
          ) : null}
        </p>
      </div>
    )
  const { earlier, entries } = expandManagerIssueDiscussion(rows, events)
  const shown = earlierOpen
    ? [...earlier.map((entry) => ({ entry, highlighted: false })), ...entries]
    : entries
  return (
    <div className="iv2-disc" data-iv2-disc={id}>
      {earlier.length && !earlierOpen ? (
        <button
          type="button"
          className="iv2-disc-earlier"
          data-act="iv2-disc-earlier"
          onClick={() => setEarlierOpen(true)}
        >
          {t('iv2.disc.earlier', { n: earlier.length })} ▸
        </button>
      ) : null}
      {shown.length ? (
        <ol>
          {shown.map(({ entry, highlighted }) => (
            <li
              key={`${entry.entryId}:${entry.role}`}
              data-role={entry.role}
              data-hl={highlighted || undefined}
            >
              <span className="iv2-disc-body">
                <b>{rowWho(t, entry)}</b>
                {entry.role === 'distilled' ? <DistilledTag /> : null}{' '}
                {entry.role === 'distilled' ? (
                  <WordsText text={entry.text} />
                ) : (
                  <span className="iv2-disc-text">{entry.text}</span>
                )}
                {entry.role === 'distilled' ? <OriginalLink messages={entry.messages} /> : null}
              </span>
              <time className="dim" dateTime={new Date(entry.at).toISOString()}>
                {ago(entry.at, Math.max(now, entry.at), t)}
              </time>
            </li>
          ))}
        </ol>
      ) : (
        <p className="dim">{t('iv2.disc.empty')}</p>
      )}
    </div>
  )
}
