import { type ContextUsage, keys, type SessionSummary } from '@litch/core'
import { useT } from '../app/appearance.ts'
import { whyNot } from '../app/errors.ts'
import { usePopover } from '../app/popover.ts'
import { useKey } from '../app/services.tsx'
import { showToast } from '../app/toasts.tsx'
import { AccountLimits, MeterRow, useAccountLimits } from './AccountLimits.tsx'
import { contextMeterText, contextTokensText, shortTokens } from './limits.ts'
import { toolLoadingText } from './tool-loading-text.ts'

// 写短词元数的在 limits.ts（手机端也用），这里转一手，别处照旧从这里引
export { shortTokens }

/** 圆环的周长（半径 6） */
const RING = 2 * Math.PI * 6

/** 手动压缩上下文。已有的会话才有 */
export interface Compaction {
  /** 对面会不会。不会的话入口留着但停用，上面写着为什么 */
  able: boolean
  /** 有回合在进行，这时压不了 */
  busy: boolean
  run(): Promise<unknown>
}

/**
 * 有订阅额度可看的 harness。不能压缩、也没报上下文时，只有它们的圆环是打开额度弹层的按钮；
 * 别的 harness 照旧按声明（报了上下文才显示、能压缩才可点），不出空的入口。
 */
const QUOTA_HARNESSES = new Set(['claude-code', 'codex', 'agy'])

/** 弹层里的账号额度：弹层开着才订阅 */
function OpenLimits({ deviceId, harness }: { deviceId: string; harness: string }) {
  return <AccountLimits rows={useAccountLimits(deviceId, harness)} />
}

/**
 * 弹层里 Claude 会话的 Litch 工具：怎么加载、常驻多少、为什么全部常驻（toolLoading 扩展）。弹层开着才订阅，
 * 对面没报（其他 harness、还没起过 CLI）不出
 */
function OpenTools({ deviceId, sessionId }: { deviceId: string; sessionId: string }) {
  const t = useT()
  const loading = useKey<SessionSummary>(keys.summary(deviceId, sessionId))?.toolLoading
  if (!loading) return null
  const text = toolLoadingText(loading, t)
  return (
    <div className="ctx-tools">
      <div className="ctx-tools-head">{t('context.tools.title')}</div>
      <div>{text.how}</div>
      <div>{text.resident}</div>
      {text.onDemand ? <div>{text.onDemand}</div> : null}
      {text.searchHint ? <div>{text.searchHint}</div> : null}
    </div>
  )
}

function Ring({ percent, text }: { percent: number | null; text: string | null }) {
  return (
    <>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle className="ctx-track" cx="8" cy="8" r="6" />
        {percent === null ? null : (
          <circle
            className="ctx-fill"
            cx="8"
            cy="8"
            r="6"
            strokeDasharray={`${(percent / 100) * RING} ${RING}`}
            transform="rotate(-90 8 8)"
          />
        )}
      </svg>
      {text === null ? null : <span className="mono">{text}</span>}
    </>
  )
}

/**
 * 上下文占用：一个小圆环加百分比，快满的时候换成提醒的颜色。
 * 给了 compact 的话它是个按钮，点开能手动压缩上下文；这时对面没报过占用也显示（一个空的圆环）。
 * 有订阅额度的 harness（QUOTA_HARNESSES）即使还没报告上下文或不支持压缩，也能打开弹层查看额度。
 * 给了 limits（会话在哪台设备、哪个 harness 上）时，弹层里另有一段账号额度，没有额度时不出。
 */
export function ContextMeter({
  usage,
  compact,
  limits,
  session,
}: {
  usage: ContextUsage | null
  compact?: Compaction | undefined
  limits?: { deviceId: string; harness: string } | undefined
  /** 已有的会话：弹层里显示它的 Litch 工具加载情况 */
  session?: { deviceId: string; sessionId: string } | undefined
}) {
  const t = useT()
  const { open, setOpen, close, root, trigger, pop, onKeyDown } = usePopover()
  const percent = usage?.windowTokens
    ? Math.min(100, Math.round((usage.usedTokens / usage.windowTokens) * 100))
    : null
  const quota = limits && QUOTA_HARNESSES.has(limits.harness)
  if (usage === null && !compact && !quota) return null
  // 压缩后的估计只算摘要，不拿它判断快满了
  const level =
    percent === null || usage?.estimated
      ? ''
      : percent >= 90
        ? ' full'
        : percent >= 70
          ? ' high'
          : ''
  const label = usage?.estimated
    ? t('context.estimated', { used: contextTokensText(usage, false) })
    : percent === null || !usage?.windowTokens
      ? usage
        ? t('context.windowUnknown', { used: shortTokens(usage.usedTokens) })
        : t('context.unknown')
      : t('composer.context', {
          percent,
          used: shortTokens(usage.usedTokens),
          window: shortTokens(usage.windowTokens),
        })
  if (!compact && !quota) {
    return (
      <span className={`ctx${level}`} role="img" title={label} aria-label={label}>
        <Ring percent={percent} text={contextMeterText(usage)} />
      </span>
    )
  }
  /** 现在为什么压不了（按钮下面一行小字）。能压就是 null */
  const blocked =
    compact && !compact.able
      ? t('context.compactUnsupported')
      : compact?.busy
        ? t('context.compactBusy')
        : null
  const run = () => {
    // 压不了的时候点了不关弹层：原因就写在按钮下面
    if (blocked || !compact) return
    close(true)
    compact.run().catch((error: unknown) =>
      showToast({
        id: 'compact-failed',
        tone: 'err',
        lifeMs: 8000,
        text: (say) => say('context.compactFailed', { reason: whyNot(error, say) }),
      }),
    )
  }
  return (
    <div className="pick ctx-pick" ref={root}>
      <button
        ref={trigger}
        type="button"
        className={`ctx ctx-btn${level}`}
        title={label}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Ring percent={percent} text={contextMeterText(usage)} />
      </button>
      {open ? (
        <div
          className="pick-pop ctx-pop"
          role="dialog"
          aria-label={label}
          ref={pop}
          onKeyDown={onKeyDown}
        >
          <MeterRow
            label={t('context.label')}
            percent={percent}
            detail={usage ? contextTokensText(usage) : null}
          />
          {usage?.estimated ? <div className="ctx-note">{t('context.estimatedNote')}</div> : null}
          {session ? <OpenTools deviceId={session.deviceId} sessionId={session.sessionId} /> : null}
          {limits ? <OpenLimits deviceId={limits.deviceId} harness={limits.harness} /> : null}
          {/* 压不了的时候不用 disabled：还能聚焦、悬停，下面写着为什么 */}
          {compact ? (
            <button
              type="button"
              className="btn ctx-compact"
              aria-disabled={blocked !== null}
              onClick={run}
            >
              {t('context.compact')}
            </button>
          ) : null}
          {blocked !== null ? <div className="ctx-why">{blocked}</div> : null}
        </div>
      ) : null}
    </div>
  )
}
