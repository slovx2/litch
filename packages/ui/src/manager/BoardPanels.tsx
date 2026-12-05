import { type DeviceView, keys, type ManagerBoardPages, type SessionSummary } from '@litch/core'
import { type ReactNode, useLayoutEffect, useRef } from 'react'
import type { ManagerItemId, ManagerItemView } from '../../../core/src/model-manager.mts'
import { requestOpenSession } from '../app/actions.ts'
import { useT } from '../app/appearance.ts'
import { badgeOf, nameOf } from '../app/device.ts'
import { useKey } from '../app/services.tsx'
import { BoardMarkdown } from './BoardMarkdown.tsx'
import { BoardReferences } from './BoardReferences.tsx'
import { idleCompactLabel } from './idle-compact-label.ts'
import { Relations } from './Relations.tsx'

export function Item({ item }: { item: ManagerItemView }) {
  const t = useT()
  return (
    <article className="mg-item" data-manager-item={item.id} tabIndex={-1}>
      <header className="mg-item-heading">
        <span className="mono mg-item-id">{item.id}</span>
        <h3>{item.title}</h3>
        <div className="mg-item-badges">
          <span className={`pill ${item.status === 'blocked' ? 'wait' : 'mute'}`}>
            {t(`manager.status.${item.status}`)}
          </span>
          <span className="mg-item-owner">{t(`manager.${item.owner.kind}`)}</span>
        </div>
      </header>
      <Relations id={item.id} kind="item" reverse />
      {item.why ? (
        <div className="mg-item-reason">
          <BoardMarkdown text={item.why} />
        </div>
      ) : null}
      {item.blockedBy.length || item.unverified.length ? (
        <div className="mg-item-meta">
          {item.blockedBy.length ? (
            <div className="mg-item-meta-row">
              <span className="mg-meta-label">
                {t('manager.waitDecisions', { n: item.blockedBy.length })}
              </span>
              <div className="mg-item-waits">
                {item.blockedBy.map((id) => (
                  <BoardReferences key={id} text={id} />
                ))}
              </div>
            </div>
          ) : null}
          {item.unverified.length ? (
            <div className="mg-item-unverified">
              <span className="pill wait">{t('manager.unverified')}</span>
              <ul>
                {item.unverified.map((text) => (
                  <li key={text}>
                    <BoardMarkdown text={text} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  )
}

/** 一条工作线的卡片（工作线页签；第二版按 issue 分组时同样用它） */
export function LineCard({
  line,
  deviceId,
  head,
  mark,
}: {
  line: ManagerBoardPages['lines'][number]
  deviceId: string
  head?: import('../../../protocol/src/manager-paging.mts').ManagerLineHead | undefined
  /** 卡头的 issue 标记（第二版平铺或筛选时的“属于 X-n”） */
  mark?: ReactNode
}) {
  const t = useT()
  const device = useKey<DeviceView>(keys.device(deviceId))
  const summary = useKey<SessionSummary>(keys.summary(deviceId, line.threadId))
  return (
    <article className="mg-card">
      <header>
        <span className="pill mute">
          {head?.checkedAt === null ? t('manager.paging.unchecked') : t(`manager.${line.status}`)}
        </span>
        <b className="grow">{line.title}</b>
        {summary?.machineApproval ? (
          <span className="pill wait">{t('sidebar.waitApproval')}</span>
        ) : null}
        {mark}
        <span className="chip" title={nameOf(device, line.harness, t)}>
          {badgeOf(device, line.harness)}
        </span>
        <button
          type="button"
          className="btn ghost"
          onClick={() => requestOpenSession({ deviceId, sessionId: line.threadId })}
        >
          {t('manager.openSession')}
        </button>
      </header>
      {line.branch ? (
        <p className="dim mono">
          {line.branch}
          {line.merged !== null
            ? ` · ${t(line.merged ? 'manager.merged' : 'manager.unmerged')}`
            : ''}
          {line.ahead !== null ? ` · +${line.ahead}` : ''}
        </p>
      ) : null}
      {line.report ? <p>{line.report.text}</p> : null}
      {head?.reportPreview ? <p>{head?.reportPreview}</p> : null}
      {head?.unverifiedCount ? (
        <p>
          {t('manager.unverified')} · {head?.unverifiedCount}
        </p>
      ) : null}
      {head?.checkedAt ? (
        <small className="dim">
          {t('manager.paging.checked')} · {new Date(head?.checkedAt ?? 0).toLocaleString()}
        </small>
      ) : null}
      {line.idleCompactLast ? (
        <small className="dim" data-line-compact>
          {idleCompactLabel(line.idleCompactLast, t)}
        </small>
      ) : null}
      {line.unverified.map((text) => (
        <p className="mg-unverified" key={text}>
          {text}
        </p>
      ))}
    </article>
  )
}

export function BoardPanels({
  pages,
  deviceId,
  tab,
  target,
  onLocated,
  lineHeads,
}: {
  pages: ManagerBoardPages
  deviceId: string
  tab: 'items' | 'lines'
  target: { id: ManagerItemId } | null
  onLocated(): void
  lineHeads?: import('../../../protocol/src/manager-paging.mts').ManagerLineHead[]
}) {
  const t = useT()
  const list = useRef<HTMLDivElement>(null)
  const headOf = (id: string) => lineHeads?.find((head) => head.threadId === id)
  useLayoutEffect(() => {
    if (tab !== 'items' || !target) return
    const item = list.current?.querySelector<HTMLElement>(`[data-manager-item="${target.id}"]`)
    if (!item) return
    // 已完成、暂缓默认折叠；先展开所在分组，再滚动和聚焦。
    const group = item.closest('details')
    if (group) group.open = true
    item.scrollIntoView({ block: 'start' })
    item.focus({ preventScroll: true })
    onLocated()
  }, [tab, target, onLocated])
  if (tab === 'items')
    return (
      <div className="mg-stack" ref={list}>
        {(['blocked', 'running', 'review', 'backlog', 'deferred', 'done'] as const).map(
          (status) => {
            const items = pages.items[status]
            return items.length ? (
              <details key={status} open={status !== 'done' && status !== 'deferred'}>
                <summary>
                  {t(`manager.${status}`)} {items.length}
                </summary>
                {items.map((item) => (
                  <Item key={item.id} item={item} />
                ))}
              </details>
            ) : null
          },
        )}
        {!pages.overview.stats.totalItems ? <p>{t('manager.none')}</p> : null}
      </div>
    )
  const lines = pages.lines.filter((line) => !line.archived)
  return (
    <div className="mg-stack">
      {lines.map((line) => (
        <LineCard
          key={line.threadId}
          line={line}
          deviceId={deviceId}
          head={headOf(line.threadId)}
        />
      ))}
      {!lines.length ? <p>{t('manager.none')}</p> : null}
    </div>
  )
}
