import { useEffect, useRef, useState } from 'react'
import { useT } from '../../app/appearance.ts'
import { Close, Icon } from '../../app/icons.tsx'
import { releaseToastHost, showToast } from '../../app/toasts.tsx'
import { copyImage, downloadImage, type MediaSource } from './actions.ts'
import { useMediaMenu } from './MediaMenu.tsx'
import './images.css'
import { clampScale, type Point, spread, wheelFactor, zoomAround } from './zoom.ts'

export interface GalleryImage {
  id: string
  url: string
  width: number
  height: number
  label: string
  href: string
  source: MediaSource
  reveal?: () => void
  save?: ((host?: HTMLElement) => void) | undefined
}

export function Lightbox({
  entries,
  selected,
  close,
}: {
  entries: GalleryImage[]
  selected: string
  close(): void
}) {
  const t = useT()
  const dialog = useRef<HTMLDialogElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const img = useRef<HTMLImageElement>(null)
  const [index, setIndex] = useState(
    Math.max(
      0,
      entries.findIndex((entry) => entry.id === selected),
    ),
  )
  const [scale, setScale] = useState<number | null>(null)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const drag = useRef<{
    x: number
    y: number
    origin: typeof offset
    pointerId: number
    moved: boolean
    blank: boolean
  } | null>(null)
  /** 按在图上的各个指针（触摸屏两根手指捏合用） */
  const pointers = useRef(new Map<number, Point>())
  /** 捏合开始时的两指距离、中点和那时的缩放、平移 */
  const pinch = useRef<{
    distance: number
    middle: Point
    scale: number
    offset: Point
  } | null>(null)
  const entry = entries[index]
  const mediaMenu = useMediaMenu(
    {
      kind: 'image',
      source: entry?.source ?? { kind: 'tool' },
      label: entry?.label ?? '',
      image: entry,
    },
    undefined,
    close,
  )
  useEffect(() => {
    const element = dialog.current
    const before = document.activeElement as HTMLElement | null
    element?.showModal()
    return () => {
      element?.close()
      releaseToastHost(element)
      before?.focus()
    }
  }, [])
  // 滚轮要能拦下浏览器自己的缩放（触控板捏合是带 Ctrl 的滚轮），React 的 onWheel 是被动监听拦不住，这里自己挂
  const onWheel = useRef<(event: WheelEvent) => void>(() => {})
  onWheel.current = (event) => {
    if (drag.current) drag.current.moved = true
    // 都绕着指针缩
    zoom(
      wheelFactor(event.deltaY, event.deltaMode, event.ctrlKey),
      local(event.clientX, event.clientY),
    )
  }
  useEffect(() => {
    const element = stage.current
    if (!element) return
    const listener = (event: WheelEvent) => {
      event.preventDefault()
      onWheel.current(event)
    }
    element.addEventListener('wheel', listener, { passive: false })
    return () => element.removeEventListener('wheel', listener)
  }, [])
  if (!entry) return null
  const reset = () => {
    setScale(null)
    setOffset({ x: 0, y: 0 })
  }
  const next = (step: number) => {
    setIndex((at) => Math.max(0, Math.min(entries.length - 1, at + step)))
    reset()
  }
  const fitted = () => (img.current?.clientWidth ?? entry.width) / entry.width
  /** 相对舞台中心的坐标 */
  const local = (x: number, y: number): Point => {
    const box = stage.current?.getBoundingClientRect()
    return box
      ? { x: x - box.left - box.width / 2, y: y - box.top - box.height / 2 }
      : { x: 0, y: 0 }
  }
  /** 缩放 factor 倍，指针（或舞台中心）下面的那一点不动 */
  const zoom = (factor: number, point: Point = { x: 0, y: 0 }) => {
    const current = scale ?? fitted()
    const next = clampScale(current * factor)
    setOffset((was) => zoomAround(was, next / current, point))
    setScale(next)
  }
  const copy = async () => {
    try {
      await copyImage(entry)
    } catch {
      showToast({
        id: 'media-copy',
        host: dialog.current ?? undefined,
        tone: 'err',
        lifeMs: 5000,
        text: (tr) => tr('message.copy.failed'),
      })
    }
  }
  const save = () => {
    if (entry.save) return entry.save(dialog.current ?? undefined)
    downloadImage(entry, entry.href)
  }
  return (
    <dialog
      ref={dialog}
      className="media-lightbox"
      aria-label={entry.label}
      onPointerDown={(event) => {
        if (
          event.button !== 0 ||
          (event.target instanceof Element &&
            event.target.closest('.media-lightbox-tools, [role="menu"], .toasts'))
        )
          return
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
        if (pointers.current.size === 2) {
          // 第二根手指按下：改成捏合。原来那一下拖动作废，抬手时也不当成点背景关闭
          const [a, b] = [...pointers.current.values()].map((at) => local(at.x, at.y))
          if (a && b) pinch.current = { ...spread(a, b), scale: scale ?? fitted(), offset }
          drag.current = null
          return
        }
        if (drag.current || pinch.current) {
          if (drag.current) drag.current.moved = true
          return
        }
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = {
          x: event.clientX,
          y: event.clientY,
          origin: offset,
          pointerId: event.pointerId,
          moved: false,
          blank: event.target !== img.current,
        }
      }}
      onPointerMove={(event) => {
        if (pointers.current.has(event.pointerId))
          pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
        const from = pinch.current
        if (from) {
          const [a, b] = [...pointers.current.values()].map((at) => local(at.x, at.y))
          if (!a || !b) return
          const now = spread(a, b)
          const next = clampScale((from.scale * now.distance) / (from.distance || 1))
          const turned = zoomAround(from.offset, next / from.scale, from.middle)
          setScale(next)
          setOffset({
            x: turned.x + now.middle.x - from.middle.x,
            y: turned.y + now.middle.y - from.middle.y,
          })
          return
        }
        const start = drag.current
        if (!start || start.pointerId !== event.pointerId) return
        const dx = event.clientX - start.x,
          dy = event.clientY - start.y
        start.moved ||= Math.hypot(dx, dy) > 4
        if (start.moved) setOffset({ x: start.origin.x + dx, y: start.origin.y + dy })
      }}
      onPointerUp={(event) => {
        pointers.current.delete(event.pointerId)
        if (pointers.current.size < 2) pinch.current = null
        const start = drag.current
        if (!start || start.pointerId !== event.pointerId) return
        drag.current = null
        if (
          start.blank &&
          !start.moved &&
          Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 4
        )
          close()
      }}
      onPointerCancel={(event) => {
        pointers.current.delete(event.pointerId)
        if (pointers.current.size < 2) pinch.current = null
        drag.current = null
      }}
      onLostPointerCapture={(event) => {
        pointers.current.delete(event.pointerId)
        if (pointers.current.size < 2) pinch.current = null
        drag.current = null
      }}
      onDoubleClick={(event) => {
        if (
          !(
            event.target instanceof Element &&
            event.target.closest('.media-lightbox-tools, [role="menu"], .toasts')
          )
        )
          reset()
      }}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          next(event.key === 'ArrowLeft' ? -1 : 1)
        }
      }}
    >
      <div className="media-lightbox-tools">
        {entries.length > 1 ? (
          <>
            <button
              type="button"
              className="ibtn"
              title={t('media.previous')}
              aria-label={t('media.previous')}
              disabled={index === 0}
              onClick={() => next(-1)}
            >
              <Icon name="prev" />
            </button>
            <span>
              {index + 1} / {entries.length}
            </span>
            <button
              type="button"
              className="ibtn"
              title={t('media.next')}
              aria-label={t('media.next')}
              disabled={index === entries.length - 1}
              onClick={() => next(1)}
            >
              <Icon name="next" />
            </button>
          </>
        ) : null}
        {/* 缩小、适应窗口 / 原始尺寸、放大是一组：同一个框里，两个尺寸档是二选一的切换 */}
        <fieldset className="media-lightbox-zoom" aria-label={t('media.zoom')}>
          <button
            type="button"
            className="ibtn"
            title={t('preview.zoomOut')}
            aria-label={t('preview.zoomOut')}
            onClick={() => zoom(0.8)}
          >
            <Icon name="minus" />
          </button>
          <button
            type="button"
            className="media-lightbox-step"
            aria-pressed={scale === null}
            onClick={reset}
          >
            {t('media.fit')}
          </button>
          <button
            type="button"
            className="media-lightbox-step"
            aria-pressed={scale === 1}
            title={t('preview.actual')}
            aria-label={t('preview.actual')}
            onClick={() => {
              setScale(1)
              setOffset({ x: 0, y: 0 })
            }}
          >
            100%
          </button>
          <button
            type="button"
            className="ibtn"
            title={t('preview.zoomIn')}
            aria-label={t('preview.zoomIn')}
            onClick={() => zoom(1.25)}
          >
            <Icon name="plus" />
          </button>
        </fieldset>
        <span className="grow" />
        <button
          type="button"
          className="ibtn"
          title={t('media.copy')}
          aria-label={t('media.copy')}
          onClick={() => void copy()}
        >
          <Icon name="copy" />
        </button>
        <button
          type="button"
          className="ibtn"
          title={t('media.save')}
          aria-label={t('media.save')}
          onClick={save}
        >
          <Icon name="download" />
        </button>
        {entry.reveal ? (
          <button
            type="button"
            className="ibtn"
            title={t('media.menu.files')}
            aria-label={t('media.menu.files')}
            onClick={() => {
              entry.reveal?.()
              close()
            }}
          >
            <Icon name="folder" />
          </button>
        ) : null}
        <button
          type="button"
          className="ibtn media-lightbox-close"
          title={t('viewer.close')}
          aria-label={t('viewer.close')}
          onClick={close}
        >
          <Close />
        </button>
      </div>
      <div ref={stage} className="media-lightbox-stage">
        <img
          ref={img}
          onContextMenu={mediaMenu.onContextMenu}
          src={entry.url}
          alt={entry.label}
          draggable={false}
          style={{
            transform: `translate(${offset.x}px, ${offset.y}px)`,
            ...(scale === null
              ? {}
              : {
                  width: entry.width * scale,
                  height: entry.height * scale,
                  maxWidth: 'none',
                  maxHeight: 'none',
                }),
          }}
        />
      </div>
      {mediaMenu.menu}
    </dialog>
  )
}
