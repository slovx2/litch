// 标题旁的问号：设置页里“重要但不显眼”的说明（安全、后果）放这里，不再常驻一行灰字。
// 问号本身是按钮：鼠标停上去、键盘聚焦时浮出说明，点一下钉住（再点、Esc、点别处收起）。
// 说明是顶层浮层（popover），按钮用 aria-describedby 指向它，读屏念完名字接着念说明。
// 菜单项里的问号另见 HelpTip.tsx（那里问号在按钮里面，不能再套一个按钮）。
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useEmbed } from '../embed/context.ts'
import { useT } from './appearance.ts'
import { Help } from './icons.tsx'

/** 说明和问号之间、说明和窗口边沿之间留的空 */
const GAP = 6
const EDGE = 8

export function InfoTip({ text, label }: { text: string; label?: string }) {
  const t = useT()
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)
  const tip = useRef<HTMLSpanElement>(null)
  /** 悬停或键盘聚焦带出来的 */
  const [peek, setPeek] = useState(false)
  /** 点了一下钉住的 */
  const [pinned, setPinned] = useState(false)
  const shown = peek || pinned
  /** 说明挂在 body 下；挂上以后才有（服务端渲染、首帧没有 document） */
  const [host, setHost] = useState<HTMLElement | null>(null)
  const root = useEmbed()?.root
  useEffect(() => setHost(root ?? document.body), [root])

  // 钉住时：Esc、点别处收起
  useEffect(() => {
    if (!pinned) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 只收说明，不让外层（设置页、对话框）把 Esc 当成返回
      event.preventDefault()
      event.stopPropagation()
      setPinned(false)
    }
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && button.current?.contains(event.target)) return
      setPinned(false)
    }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onDown, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onDown, true)
    }
  }, [pinned])

  // 默认放在问号右下方；右边放不下就靠左，下面放不下就放到上面
  useLayoutEffect(() => {
    const box = tip.current
    const mark = button.current
    if (!box || !mark) return
    if (!shown) {
      if (box.matches(':popover-open')) box.hidePopover()
      return
    }
    if (!box.matches(':popover-open')) box.showPopover()
    const at = mark.getBoundingClientRect()
    const width = box.offsetWidth
    const height = box.offsetHeight
    const left = Math.min(at.left, window.innerWidth - EDGE - width)
    const below = at.bottom + GAP
    const top = below + height > window.innerHeight - EDGE ? at.top - GAP - height : below
    box.style.left = `${Math.max(EDGE, left)}px`
    box.style.top = `${Math.max(EDGE, top)}px`
  }, [shown])

  return (
    <>
      <button
        ref={button}
        type="button"
        className="info-q"
        data-info-tip
        aria-label={label ?? t('help.label')}
        aria-describedby={id}
        aria-expanded={shown}
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse') setPeek(true)
        }}
        onPointerLeave={() => setPeek(false)}
        onFocus={(event) => setPeek(event.currentTarget.matches(':focus-visible'))}
        onBlur={() => setPeek(false)}
        onClick={() => setPinned((on) => !on)}
      >
        <Help />
      </button>
      {/* 说明挂到 body 下：不混进标题的文字（textContent），标题照旧只是标题 */}
      {host
        ? createPortal(
            <span ref={tip} id={id} role="tooltip" className="help-tip info-tip" popover="manual">
              {text}
            </span>,
            host,
          )
        : null}
    </>
  )
}
