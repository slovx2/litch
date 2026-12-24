import { memo, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useT } from '../app/appearance.ts'
import { Check, Close, Icon } from '../app/icons.tsx'
import { useEmbed } from '../embed/context.ts'
import { drawMermaid, firstLine, useLook } from './mermaid.ts'
import { SearchCodeContext } from './search/context.ts'

interface MermaidBlockProps {
  bounded?: boolean
  text: string
  /** 代码块还没写完（流式输出中、围栏还没闭合）：先显示源码，写完再画 */
  open: boolean
  anchor?: string | undefined
}

type Drawn =
  | { look: string; text: string; svg: string }
  | { look: string; text: string; error: string }

/**
 * mermaid 代码块：画成图。块头上可以在“图 / 源码”之间切换、复制源码、放大查看。
 * 还没写完、画图库还在装载、画不出来（语法错）的时候显示源码；画不出来时块头写出错误的第一行。
 */
export const MermaidBlock = memo(function MermaidBlock({
  text,
  open,
  anchor,
  bounded = false,
}: MermaidBlockProps) {
  const t = useT()
  const look = useLook(bounded)
  const root = useEmbed()?.root
  const [source, setSource] = useState(false)
  const searchSource = useContext(SearchCodeContext)
  const [zoomed, setZoomed] = useState(false)
  const [drawn, setDrawn] = useState<Drawn | null>(null)
  const [copied, setCopied] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  useEffect(() => {
    if (open) return
    let alive = true
    drawMermaid(text, look, bounded, root).then(
      (svg) => alive && setDrawn({ look, text, svg }),
      (error: unknown) => alive && setDrawn({ look, text, error: firstLine(error) }),
    )
    return () => {
      alive = false
    }
  }, [text, look, open, bounded, root])

  // 换了外观、正在重画时先留着上一张，免得块的高度来回跳
  const current = !open && drawn?.text === text ? drawn : null
  const svg = current && 'svg' in current ? current.svg : null
  const error = current && 'error' in current ? current.error : null
  const figure = svg !== null && !source && !searchSource

  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setCopied(false), 1500)
      },
      () => {},
    )
  }

  return (
    <div className="code mmd" data-anchor={anchor}>
      <div className="code-head">
        <span className="mmd-lang">mermaid</span>
        {error ? (
          <span className="mmd-err" title={error}>
            {t('mermaid.failed', { reason: error })}
          </span>
        ) : null}
        <span className="mmd-tools">
          {svg !== null ? (
            // biome-ignore lint/a11y/useSemanticElements: 沿用别处那排按钮的写法（.seg），用 fieldset 会带出浏览器自己的边框和排版
            <span className="seg mmd-seg" role="group" aria-label={t('mermaid.view')}>
              <button type="button" aria-pressed={!source} onClick={() => setSource(false)}>
                {t('mermaid.figure')}
              </button>
              <button type="button" aria-pressed={source} onClick={() => setSource(true)}>
                {t('mermaid.source')}
              </button>
            </span>
          ) : null}
          {/* 复制、放大只放图标，名称在悬停提示和读屏里；复制成功时换成对勾 */}
          <button
            type="button"
            className="ibtn"
            data-act="mermaid-copy"
            title={t(copied ? 'code.copied' : 'code.copy')}
            aria-label={t(copied ? 'code.copied' : 'code.copy')}
            onClick={copy}
          >
            {copied ? <Check /> : <Icon name="copy" small />}
          </button>
          {svg !== null ? (
            <button
              type="button"
              className="ibtn"
              data-act="mermaid-zoom"
              title={t('mermaid.zoom')}
              aria-label={t('mermaid.zoom')}
              onClick={() => setZoomed(true)}
            >
              <Icon name="maximize" small />
            </button>
          ) : null}
        </span>
      </div>
      {figure ? (
        <Figure svg={svg} scale={Number(current?.look.split(':')[1])} />
      ) : (
        <pre>
          <code>{text}</code>
        </pre>
      )}
      {zoomed && svg !== null ? <MermaidViewer svg={svg} onClose={() => setZoomed(false)} /> : null}
    </div>
  )
})

/**
 * 画好的 SVG 放进页面。它是画图库在严格模式下输出、自己净化过的；
 * 页面的内容安全策略也不许内联脚本，图里就算带了也不会执行。
 */
function Figure({ svg, scale }: { svg: string; scale: number }) {
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (host.current) {
      host.current.innerHTML = svg
      const figure = host.current.querySelector('svg')
      // 默认档沿用宽图适配容器；只有放大字号时保留重画后的尺寸，避免适配宽度抵消放大。
      if (scale > 1 && figure?.viewBox.baseVal.width) {
        figure.style.width = `${figure.viewBox.baseVal.width}px`
        figure.style.maxWidth = 'none'
        figure.style.flex = 'none'
      }
    }
  }, [svg, scale])
  return <div ref={host} className="mmd-fig" />
}

/** 把平移缩放写到图上 */
function place(
  stage: HTMLDivElement | null,
  { x, y, scale }: { x: number; y: number; scale: number },
) {
  if (stage) stage.style.transform = `translate(${x}px, ${y}px) scale(${scale})`
}

const MAX_SCALE = 8
const FIT_MARGIN = 24

/** 放大查看：盖在整个窗口上，滚轮缩放（以鼠标处为中心）、拖动平移、双击复原。Esc、点关闭按钮关上 */
function MermaidViewer({ svg, onClose }: { svg: string; onClose(): void }) {
  const t = useT()
  const dialog = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const view = useRef({ x: 0, y: 0, scale: 1 })
  /** 刚打开时那一档：整张图放得下，最多放大到两倍 */
  const fit = useRef({ x: 0, y: 0, scale: 1 })
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)

  useLayoutEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  useLayoutEffect(() => {
    const surface = canvas.current
    const holder = stage.current
    if (!surface || !holder) return
    holder.innerHTML = svg
    const figure = holder.querySelector('svg')
    if (!figure) return
    // 按图本来的大小画，再整体缩放；不然它会照块里的宽度缩成一条
    const box = figure.viewBox.baseVal
    const width = box?.width || figure.getBoundingClientRect().width || 1
    const height = box?.height || figure.getBoundingClientRect().height || 1
    figure.style.maxWidth = 'none'
    figure.style.width = `${width}px`
    figure.style.height = `${height}px`
    const refit = () => {
      const w = surface.clientWidth
      const h = surface.clientHeight
      if (!w || !h) return
      const pad = Math.min(FIT_MARGIN, w / 4, h / 4)
      const scale = Math.min(2, (w - 2 * pad) / width, (h - 2 * pad) / height)
      fit.current = view.current = {
        scale,
        x: (w - width * scale) / 2,
        y: (h - height * scale) / 2,
      }
      if (drag.current && surface.hasPointerCapture(drag.current.id))
        surface.releasePointerCapture(drag.current.id)
      drag.current = null
      place(holder, view.current)
    }
    refit()
    const observer = new ResizeObserver(refit)
    observer.observe(surface)
    const wheel = (event: WheelEvent) => {
      // 触控板捏合也会发 wheel；拦住它的默认页面缩放。
      event.preventDefault()
      if (drag.current) return
      const before = view.current
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? surface.clientHeight : 1
      const scale = Math.min(
        MAX_SCALE,
        Math.max(
          Math.min(0.2, fit.current.scale),
          before.scale * Math.exp(-event.deltaY * unit * 0.002),
        ),
      )
      // 缩放与图位移使用同一个画布坐标系，鼠标下的图点不动。
      const rect = surface.getBoundingClientRect()
      const x = event.clientX - rect.left
      const y = event.clientY - rect.top
      const ratio = scale / before.scale
      view.current = {
        scale,
        x: x - (x - before.x) * ratio,
        y: y - (y - before.y) * ratio,
      }
      place(holder, view.current)
    }
    surface.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      surface.removeEventListener('wheel', wheel)
    }
  }, [svg])

  return (
    <dialog
      ref={dialog}
      className="mmd-viewer"
      aria-label={t('mermaid.label')}
      onClose={(event) => {
        // StrictMode 的清理会排队发 close；重开的对话框不应被这条旧事件关闭。
        if (!event.currentTarget.open) onClose()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation()
      }}
    >
      <header className="mmd-viewer-bar">
        <span className="mmd-hint">{t('mermaid.hint')}</span>
        <button
          type="button"
          className="ibtn mmd-viewer-close"
          title={t('viewer.close')}
          aria-label={t('viewer.close')}
          onClick={() => dialog.current?.close()}
        >
          <Close />
        </button>
      </header>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 图面保留 SVG 语义；这里只处理指针平移和复位。 */}
      <div
        ref={canvas}
        className="mmd-canvas"
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return
          drag.current = {
            id: event.pointerId,
            x: event.clientX - view.current.x,
            y: event.clientY - view.current.y,
          }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          if (drag.current?.id !== event.pointerId) return
          view.current = {
            ...view.current,
            x: event.clientX - drag.current.x,
            y: event.clientY - drag.current.y,
          }
          place(stage.current, view.current)
        }}
        onLostPointerCapture={(event) => {
          if (drag.current?.id === event.pointerId) drag.current = null
        }}
        onDoubleClick={() => {
          view.current = fit.current
          place(stage.current, view.current)
        }}
      >
        <div ref={stage} className="mmd-stage" />
      </div>
    </dialog>
  )
}
