// 工作线一张卡（工作线页与详情的“工作线”一节共用，样子同原型）：第一行运行点、标题、issue 标记、
// harness、状态，右侧 ↗ 打开那条线的对话；下面分支、最近回报、没验项。
import { type DeviceView, keys, type SessionSummary } from '@litch/core'
import type { ReactNode } from 'react'
import type { ManagerLineView } from '../../../../core/src/model-manager.mts'
import type { ManagerIssueLine } from '../../../../protocol/src/manager-issue-v2.mts'
import { requestOpenSession } from '../../app/actions.ts'
import { useT } from '../../app/appearance.ts'
import { badgeOf, nameOf } from '../../app/device.ts'
import { useKey } from '../../app/services.tsx'
import { idleCompactLabel } from '../idle-compact-label.ts'

type T = ReturnType<typeof useT>

/** 分支一行：分支名 · 几个提交（领先基线的） · 是否已合并 */
function branchText(
  t: T,
  line: Pick<ManagerIssueLine, 'branch' | 'ahead' | 'merged'>,
): string | null {
  if (!line.branch) return null
  const parts = [line.branch]
  if (line.ahead) parts.push(t('iv2.line.commits', { n: line.ahead }))
  if (line.merged !== null) parts.push(t(line.merged ? 'manager.merged' : 'manager.unmerged'))
  return parts.join(' · ')
}

function Card({
  threadId,
  deviceId,
  title,
  running,
  failed,
  status,
  harness,
  mark,
  branch,
  report,
  notes,
}: {
  threadId: string
  deviceId: string
  title: string
  running: boolean
  failed: boolean
  status: string
  harness?: ReactNode
  mark?: ReactNode
  branch: string | null
  report: string | null
  notes?: ReactNode
}) {
  const t = useT()
  const summary = useKey<SessionSummary>(keys.summary(deviceId, threadId))
  return (
    <article className="iv2-line" data-iv2-line={threadId} data-failed={failed || undefined}>
      <header>
        {running ? <span className="st run" /> : null}
        <b className="grow ell">{title}</b>
        {mark}
        {harness}
        {summary?.machineApproval ? (
          <span className="pill wait">{t('sidebar.waitApproval')}</span>
        ) : null}
        <span className={failed ? 'pill err' : 'pill mute'}>{status}</span>
        <button
          type="button"
          className="ibtn iv2-line-open"
          title={t('manager.openSession')}
          aria-label={t('manager.openSession')}
          onClick={() => requestOpenSession({ deviceId, sessionId: threadId })}
        >
          ↗
        </button>
      </header>
      {branch ? <p className="dim mono">{branch}</p> : null}
      {report ? <p>{report}</p> : null}
      {notes}
    </article>
  )
}

/** 工作线页：看板上的线（有 harness、没验项、空闲压缩记录） */
export function BoardLineCard({
  line,
  deviceId,
  mark,
}: {
  line: ManagerLineView
  deviceId: string
  mark?: ReactNode
}) {
  const t = useT()
  const device = useKey<DeviceView>(keys.device(deviceId))
  return (
    <Card
      threadId={line.threadId}
      deviceId={deviceId}
      title={line.title}
      running={line.status === 'running'}
      failed={line.status === 'error'}
      status={
        line.status === 'running'
          ? t('iv2.line.running')
          : line.status === 'error'
            ? t('iv2.line.failed')
            : t(`manager.${line.status}`)
      }
      harness={
        <span className="chip" title={nameOf(device, line.harness, t)}>
          {badgeOf(device, line.harness)}
        </span>
      }
      mark={mark}
      branch={branchText(t, line)}
      report={line.report?.text ?? null}
      notes={
        <>
          {line.unverified.map((text) => (
            <p className="iv2-line-unverified" key={text}>
              {text}
            </p>
          ))}
          {line.idleCompactLast ? (
            <p className="dim" data-line-compact>
              {idleCompactLabel(line.idleCompactLast, t)}
            </p>
          ) : null}
        </>
      }
    />
  )
}

/** issue 详情：这个 issue 名下的线（设备给的摘要，没有 harness） */
export function IssueLineCard({ line, deviceId }: { line: ManagerIssueLine; deviceId: string }) {
  const t = useT()
  return (
    <Card
      threadId={line.threadId}
      deviceId={deviceId}
      title={line.title}
      running={line.running}
      failed={line.failed}
      status={
        line.failed
          ? t('iv2.line.failed')
          : line.status === 'running'
            ? t('iv2.line.running')
            : t(`manager.${line.status}`)
      }
      branch={branchText(t, line)}
      report={line.reportPreview}
      notes={
        line.unverifiedCount ? (
          <p className="iv2-line-unverified">{t('iv2.unverified', { n: line.unverifiedCount })}</p>
        ) : null
      }
    />
  )
}
