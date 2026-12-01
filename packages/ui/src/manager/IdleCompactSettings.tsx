// 经理设置“运行环境”页签里的空闲自动压缩，随表单原有的“保存”一起提交。
import { IDLE_COMPACT_MINUTES, IDLE_COMPACT_PERCENT } from '@litch/core'
import { useT } from '../app/appearance.ts'
import { InfoTip } from '../app/InfoTip.tsx'
import type { IdleCompactCheck, IdleCompactDraft } from './idle-compact-draft.ts'

export function IdleCompactFields({
  draft,
  check,
  linesOnly,
  onChange,
}: {
  draft: IdleCompactDraft
  check: IdleCompactCheck
  /** 经理所用 harness 不支持自身压缩：设置只作用于子会话。 */
  linesOnly: boolean
  onChange(next: IdleCompactDraft): void
}) {
  const t = useT()
  const valuesOff = !draft.enabled
  const number = (
    field: 'minutes' | 'percent',
    label: string,
    unit: string,
    ok: boolean,
    range: { min: number; max: number },
  ) => {
    const errorId = `manager-idle-${field}-error`
    return (
      <label className="form-field mg-num-field">
        {label}
        <span className="mg-num">
          <input
            type="text"
            inputMode="numeric"
            className={ok ? 'req-input' : 'req-input wrong'}
            data-manager-field={`idleCompact.${field}`}
            data-manager-idle={field}
            value={draft[field]}
            disabled={valuesOff}
            aria-invalid={!ok || undefined}
            aria-describedby={!ok ? errorId : undefined}
            onChange={(event) => onChange({ ...draft, [field]: event.target.value })}
          />
          <span className="mg-num-unit" aria-hidden="true">
            {unit}
          </span>
        </span>
        {!ok ? (
          <small className="form-note err" id={errorId}>
            {t('manager.idleCompact.range', range)}
          </small>
        ) : null}
      </label>
    )
  }
  return (
    <section className="mng-sec mg-idle" data-manager-idle-compact>
      <h2>
        {t('manager.idleCompact.title')}
        <InfoTip text={t('manager.idleCompact.hint')} />
      </h2>
      <label className="form-check">
        <input
          type="checkbox"
          data-manager-field="idleCompact"
          checked={draft.enabled}
          aria-describedby={linesOnly ? 'manager-idle-note' : undefined}
          onChange={(event) => onChange({ ...draft, enabled: event.target.checked })}
        />
        <span>
          {t('manager.idleCompact.enabled')}
          {/* 只对子会话生效是这位经理的特殊情况：常驻写出来 */}
          {linesOnly ? (
            <>
              <br />
              <small id="manager-idle-note" className="form-note" data-manager-idle-lines-only>
                {t('manager.idleCompact.linesOnly')}
              </small>
            </>
          ) : null}
        </span>
      </label>
      <div className="mg-idle-values" data-off={valuesOff || undefined}>
        {number(
          'minutes',
          t('manager.idleCompact.minutes'),
          t('manager.idleCompact.minutesUnit'),
          check.minutesOk,
          IDLE_COMPACT_MINUTES,
        )}
        {number(
          'percent',
          t('manager.idleCompact.percent'),
          '%',
          check.percentOk,
          IDLE_COMPACT_PERCENT,
        )}
      </div>
    </section>
  )
}
