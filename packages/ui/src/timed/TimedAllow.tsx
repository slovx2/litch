// 审批卡上的“限时允许”：点开一行选时长（几个常用值或自己填），确认后授予这个会话这一类（MCP 再按服务）的限时授权。
// 授予之后不用再答这张卡片：原生审批由设备一并代答，客户端工具由核心按名单放行，卡片自己消失。
import {
  keys,
  MANAGER_TIMED_APPROVAL_MAX_HOURS,
  managerMark,
  type RequestView,
  type SessionSummary,
  TIMED_APPROVAL_MAX_HOURS,
  TIMED_APPROVAL_MIN_HOURS,
  TIMED_APPROVAL_PRESETS,
  timedTargetOf,
  validTimedApprovalHours,
} from '@litch/core'
import { useRef, useState } from 'react'
import { useAppearance, useT } from '../app/appearance.ts'
import { useNow } from '../app/clock.ts'
import { reasonOf } from '../app/errors.ts'
import { Icon } from '../app/icons.tsx'
import { useKey, useServices } from '../app/services.tsx'
import { showGoneRequest } from '../composer/respond.tsx'
import { timedWhat, untilText, useTimedApprovals } from './timed.ts'

const DEFAULT_HOURS = 4

interface Props {
  deviceId: string
  sessionId: string
  request?: RequestView
  /** 异步操作只有用户选中的这张转入后台；授时和单次批准一起交给执行桌面。 */
  grantMachine?(hours: number, managerTree: boolean): Promise<unknown>
  scopedTarget?: boolean
  /** 卡片正在答复别的选项 */
  disabled: boolean
  begin?(): boolean
  end?(): void
}

/** 卡片按钮行里的入口；这张卡片不能限时放行（或设备不支持）时什么都不画 */
export function useTimedAllow({
  deviceId,
  sessionId,
  request,
  disabled,
  begin,
  end,
  grantMachine,
  scopedTarget,
}: Props) {
  const t = useT()
  const { lang } = useAppearance()
  const now = useNow()
  const { channel } = useServices()
  const view = useTimedApprovals(deviceId)
  const summary = useKey<SessionSummary>(keys.summary(deviceId, sessionId))
  const managerTree =
    !!view?.managerScopes && !scopedTarget && !!summary && managerMark(summary)?.role === 'manager'
  const max = managerTree ? MANAGER_TIMED_APPROVAL_MAX_HOURS : TIMED_APPROVAL_MAX_HOURS
  const target = request
    ? timedTargetOf(request)
    : grantMachine
      ? { category: 'machine' as const, scope: '' }
      : null
  const [open, setOpen] = useState(false)
  const [text, setText] = useState(String(DEFAULT_HOURS))
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const what = scopedTarget
    ? t('machine.deferred.thisTarget')
    : target
      ? timedWhat(t, target)
      : null
  if (!target || !what || (!scopedTarget && !view?.available)) return { button: null, panel: null }

  const hours = Number(text)
  const valid = text.trim() !== '' && validTimedApprovalHours(hours) && hours <= max
  const grant = () => {
    if (!valid || disabled || sending.current || begin?.() === false) return
    sending.current = true
    setBusy(true)
    setError(null)
    const result = grantMachine
      ? grantMachine(hours, managerTree)
      : channel.command('timedApproval.grant', {
          deviceId,
          threadId: sessionId,
          ...(request ? { requestId: request.id } : {}),
          category: target.category,
          ...(target.scope ? { scope: target.scope } : {}),
          hours,
          ...(managerTree ? { managerTree } : {}),
        })
    result.catch((failure: unknown) => {
      sending.current = false
      end?.()
      setBusy(false)
      if (showGoneRequest(failure)) return
      setError(t('timed.failed', { reason: reasonOf(failure, t) }))
    })
  }

  const button = (
    <button
      type="button"
      className="btn ghost timed-open"
      disabled={disabled || busy}
      aria-expanded={open}
      title={managerTree ? t('timed.managerTitle') : t('timed.openTitle', { what })}
      onClick={() => setOpen(!open)}
    >
      <Icon name="clock" small />
      {t('timed.open')}
    </button>
  )
  const panel = open ? (
    <fieldset className="req-timed" aria-label={t('timed.open')}>
      <div className="timed-row">
        {TIMED_APPROVAL_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            className={hours === preset ? 'btn timed-preset on' : 'btn timed-preset'}
            aria-pressed={hours === preset}
            disabled={disabled || busy}
            onClick={() => setText(String(preset))}
          >
            {t('timed.preset', { hours: preset })}
          </button>
        ))}
        <label className="timed-hours">
          <input
            className="req-input"
            type="number"
            inputMode="decimal"
            min={TIMED_APPROVAL_MIN_HOURS}
            max={max}
            step={0.5}
            value={text}
            disabled={disabled || busy}
            aria-label={t('timed.hoursLabel')}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Enter') {
                event.preventDefault()
                event.stopPropagation()
                grant()
              }
            }}
          />
          <span>{t('timed.hoursUnit')}</span>
        </label>
        <button
          type="button"
          className="btn primary"
          disabled={!valid || disabled || busy}
          onClick={grant}
        >
          {busy
            ? t('timed.granting')
            : t(managerTree ? 'timed.managerConfirm' : 'timed.confirm', {
                hours: valid ? hours : '—',
              })}
        </button>
      </div>
      <div className={valid ? 'timed-hint' : 'timed-hint err'}>
        {valid
          ? t('timed.until', { time: untilText(now + hours * 3_600_000, now, lang), what })
          : t('timed.range', { min: TIMED_APPROVAL_MIN_HOURS, max })}
      </div>
      {error ? <div className="timed-hint err">{error}</div> : null}
    </fieldset>
  ) : null
  return { button, panel }
}
