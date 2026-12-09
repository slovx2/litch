// Cmd+W（Windows、Linux 上 Ctrl+W）先关最上层的浮层，没有浮层才关窗口。
// 菜单的加速键比页面的 keydown 先到，所以由外壳决定：界面把“现在有没有浮层”报给外壳（setOverlay），
// 有浮层时外壳的“关闭窗口”改成发 overlay.close 过来，这里关掉最上面的那一层（apps/desktop/src/overlay-close.mts）。
// 浮层两种：模态 <dialog>（图片查看器、各种对话框）自动认，按打开的先后叠；
// 页面里占满一块的阅读页（完整讨论、issue 详情）不是 dialog，用 useCloseLayer 登记，排在所有对话框下面。
import { useEffect, useRef } from 'react'

const layers: Array<{ current: () => void }> = []
/** 开着的模态对话框，后打开的在后面 */
let modals: HTMLDialogElement[] = []
let told: boolean | null = null

const isModal = (dialog: HTMLDialogElement) => dialog.isConnected && dialog.matches(':modal')

function refresh(): void {
  modals = modals.filter(isModal)
  for (const dialog of document.querySelectorAll('dialog'))
    if (isModal(dialog) && !modals.includes(dialog)) modals.push(dialog)
  const open = modals.length > 0 || layers.length > 0
  if (open === told) return
  told = open
  window.litchShell?.setOverlay?.(open)
}

/** 关最上面的一层：对话框按 Esc 的路子走（先发 cancel，各自的关闭逻辑照常跑）。关了一层回 true */
export function closeTopLayer(): boolean {
  refresh()
  const dialog = modals.at(-1)
  if (dialog) {
    dialog.requestClose()
    return true
  }
  const layer = layers.at(-1)
  if (!layer) return false
  layer.current()
  return true
}

/** 页面里的阅读页登记成一层：active 时 Cmd+W 调 close（和它自己的“返回”一样） */
export function useCloseLayer(close: (() => void) | undefined): void {
  const latest = useRef(close ?? (() => {}))
  latest.current = close ?? (() => {})
  const active = Boolean(close)
  useEffect(() => {
    if (!active) return
    const layer = latest
    layers.push(layer)
    refresh()
    return () => {
      layers.splice(layers.indexOf(layer), 1)
      refresh()
    }
  }, [active])
}

/** 只在桌面外壳里装：盯着对话框开合报给外壳，菜单要关浮层时关最上面一层 */
export function installCloseLayers(): () => void {
  const shell = window.litchShell
  if (!shell?.setOverlay) return () => {}
  let queued = false
  const observer = new MutationObserver(() => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      refresh()
    })
  })
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['open'],
  })
  refresh()
  const offMenu = shell.onMenu?.((action) => {
    if (action !== 'overlay.close') return
    // 外壳以为有浮层、其实刚好关掉了：照原样关窗口
    if (!closeTopLayer()) shell.closeWindow?.()
  })
  return () => {
    observer.disconnect()
    offMenu?.()
  }
}
