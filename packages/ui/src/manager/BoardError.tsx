// 看板读取没成时的出错条：总览、条目页、issue 列表与详情共用。
// 与正文区分开的淡红底细框，后面是真正的“重试”按钮；原始错误放在文字的悬停提示里。
import { useT } from '../app/appearance.ts'
import { boardErrorText } from './board-error.ts'

export function BoardError({
  error,
  onRetry,
  retrying,
}: {
  error: unknown
  /** 有就给一个“重试”按钮 */
  onRetry?: () => void
  retrying?: boolean
}) {
  const t = useT()
  const { text, detail, code } = boardErrorText(error, t)
  return (
    <div className="mg-load-error" role="alert" data-code={code ?? undefined}>
      <span className="mg-load-error-mark" aria-hidden="true">
        !
      </span>
      <span className="mg-load-error-text" title={detail ?? undefined}>
        {text}
      </span>
      {onRetry ? (
        <button
          type="button"
          className="btn mg-load-error-retry"
          disabled={retrying}
          onClick={onRetry}
        >
          {t('manager.paging.retry')}
        </button>
      ) : null}
    </div>
  )
}
