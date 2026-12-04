// 输入框上方：这个会话里生效的限时授权，每类（MCP 每个服务）一个小条（类别、剩多久、撤销）。没有就不占地方。
import {
  MANAGER_TIMED_APPROVAL_MAX_HOURS,
  TIMED_APPROVAL_MIN_HOURS,
  TIMED_APPROVAL_PRESETS,
  type TimedApproval,
  timedApprovalCovers,
  timedRemaining,
  validTimedApprovalHours,
} from '@litch/core'
import { useState } from 'react'
import { useAppearance, useT } from '../app/appearance.ts'
import { useNow } from '../app/clock.ts'
import { reasonOf } from '../app/errors.ts'
import { Close, Icon } from '../app/icons.tsx'
import { useServices } from '../app/services.tsx'
import { showToast } from '../app/toasts.tsx'
import { timedWhat, untilText, useTimedApprovals } from './timed.ts'

export function TimedBar({ deviceId, sessionId }: { deviceId: string; sessionId: string }) {
  const t = useT()
  const { lang } = useAppearance()
  const now = useNow()
  const { channel } = useServices()
  const view = useTimedApprovals(deviceId)
  const [revoking, setRevoking] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const grants = (view?.grants ?? []).filter(
    (grant) => timedApprovalCovers(grant, sessionId, view?.managerThreads) && grant.expiresAt > now,
  )
  if (!grants.length) return null
  const revoke = (id: string) => {
    setRevoking(id)
    channel.command('timedApproval.revoke', { deviceId, id }).then(
      () => setRevoking(null),
      (failure: unknown) => {
        setRevoking(null)
        showToast({
          id: 'timed-revoke',
          tone: 'err',
          lifeMs: 6000,
          text: (tr) => tr('timed.revokeFailed', { reason: reasonOf(failure, tr) }),
        })
      },
    )
  }
  return (
    <>
      {grants.map((grant) => {
        const what = timedWhat(t, grant)
        if (!what) return null
        const { hours, minutes } = timedRemaining(grant.expiresAt, now)
        const left = hours
          ? minutes
            ? t('timed.left.hm', { hours, minutes })
            : t('timed.left.h', { hours })
          : t('timed.left.m', { minutes: Math.max(1, minutes) })
        const label = t(grant.managerId ? 'timed.managerBar' : 'timed.bar', { what })
        return (
          <div key={grant.id} className="timed-grant">
            <span
              className="timedbar"
              data-timed={grant.category}
              title={t('timed.barTitle', { time: untilText(grant.expiresAt, now, lang) })}
            >
              <Icon name="clock" small />
              <span className="lead">{label}</span>
              {grant.managerId ? (
                <button
                  type="button"
                  className="timed-edit left"
                  data-timed-edit={grant.category}
                  aria-expanded={editing === grant.id}
                  title={t('timed.edit')}
                  onClick={() => setEditing(editing === grant.id ? null : grant.id)}
                >
                  {t('timed.left', { left })}
                </button>
              ) : (
                <span className="left">{t('timed.left', { left })}</span>
              )}
              <button
                type="button"
                className="x"
                aria-label={t('timed.revoke')}
                title={t(grant.managerId ? 'timed.managerRevoke' : 'timed.revoke')}
                disabled={revoking === grant.id}
                onClick={() => revoke(grant.id)}
              >
                <Close />
              </button>
            </span>
            {editing === grant.id && grant.managerId ? (
              <EditDuration
                grant={grant}
                deviceId={deviceId}
                now={now}
                onDone={() => setEditing(null)}
              />
            ) : null}
          </div>
        )
      })}
    </>
  )
}

function EditDuration({
  grant,
  deviceId,
  now,
  onDone,
}: {
  grant: TimedApproval
  deviceId: string
  now: number
  onDone(): void
}) {
  const t = useT()
  const { channel } = useServices()
  const [text, setText] = useState(() =>
    String(Math.min(24, Math.max(0.25, Math.ceil((grant.expiresAt - now) / 900_000) / 4))),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const hours = Number(text)
  const valid = validTimedApprovalHours(hours) && hours <= MANAGER_TIMED_APPROVAL_MAX_HOURS
  const save = async () => {
    if (!valid || busy) return
    setBusy(true)
    setError('')
    try {
      await channel.command('timedApproval.resize', { deviceId, id: grant.id, hours })
      onDone()
    } catch (failure) {
      setError(t('timed.failed', { reason: reasonOf(failure, t) }))
      setBusy(false)
    }
  }
  return (
    <fieldset className="req-timed" aria-label={t('timed.edit')} data-timed-editor>
      <div className="timed-row">
        {TIMED_APPROVAL_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            className={preset === hours ? 'btn timed-preset on' : 'btn timed-preset'}
            aria-pressed={preset === hours}
            disabled={busy}
            onClick={() => setText(String(preset))}
          >
            {t('timed.preset', { hours: preset })}
          </button>
        ))}
        <label className="timed-hours">
          <input
            className="req-input"
            type="number"
            min={TIMED_APPROVAL_MIN_HOURS}
            max={MANAGER_TIMED_APPROVAL_MAX_HOURS}
            step="any"
            value={text}
            aria-label={t('timed.hoursLabel')}
            disabled={busy}
            onChange={(event) => setText(event.target.value)}
          />
          {t('timed.hoursUnit')}
        </label>
        <button
          type="button"
          className="btn primary"
          data-timed-save
          disabled={busy || !valid}
          onClick={() => void save()}
        >
          {t('timed.saveDuration')}
        </button>
      </div>
      <div className={valid && !error ? 'timed-hint' : 'timed-hint err'}>
        {error ||
          (valid
            ? t('timed.fromNow')
            : t('timed.range', {
                min: TIMED_APPROVAL_MIN_HOURS,
                max: MANAGER_TIMED_APPROVAL_MAX_HOURS,
              }))}
      </div>
    </fieldset>
  )
}
