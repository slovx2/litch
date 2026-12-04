// 经理输入框里的“发成 issue”（71 号设计 8.5）：输入框宽时是强调色文字按钮；
// 窄了（模型、强度、权限几个选择会被挤没）收成同高的图标按钮，名字和快捷键留在提示里。
import { useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../../app/icons.tsx'

/** 输入框比这窄就收成图标 */
const COMPACT_BELOW = 600

export function AsIssueButton({
  label,
  tip,
  disabled,
  onClick,
}: {
  label: string
  tip: string
  disabled: boolean
  onClick(): void
}) {
  const button = useRef<HTMLButtonElement>(null)
  const [compact, setCompact] = useState(false)
  useLayoutEffect(() => {
    const box = button.current?.closest<HTMLElement>('.cmp')
    if (!box || typeof ResizeObserver === 'undefined') return
    const measure = () => setCompact(box.clientWidth < COMPACT_BELOW)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    return () => observer.disconnect()
  }, [])
  return (
    <button
      ref={button}
      type="button"
      className="btn cmp-as-issue"
      data-act="iv2-send-as-issue"
      data-compact={compact || undefined}
      disabled={disabled}
      title={tip}
      aria-label={label}
      onClick={onClick}
    >
      <Icon name="note" small />
      {compact ? null : <span>{label}</span>}
    </button>
  )
}
