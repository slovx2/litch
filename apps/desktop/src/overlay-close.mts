// Cmd+W（Windows、Linux 上 Ctrl+W）先关界面上最上层的浮层（图片查看器、对话框、完整讨论页、issue 详情页），没有浮层才关窗口。
// 菜单的加速键比页面的 keydown 先到，页面拦不住，所以由这里决定：界面有浮层、没浮层时各报一次（OVERLAY），
// 菜单的“关闭窗口”点下时，有浮层就发 MENU 的 overlay.close 请界面关最上面那一层（packages/ui/src/app/close-layer.ts），
// 没有就照原样关窗口。界面收到时浮层刚好已经没了，回 CLOSE_WINDOW，这边再关窗口。
import { BrowserWindow, ipcMain, type WebContents } from 'electron'
import { CLOSE_WINDOW, MENU, OVERLAY } from './ipc.mjs'

/** 报了有浮层的那些页面 */
const open = new Set<number>()

/** 装上：isUi 认发消息的是不是界面自己的主框架（别的页面报的不算） */
export function installOverlayClose(isUi: (sender: WebContents, frame: unknown) => boolean): void {
  ipcMain.on(OVERLAY, (event, value: unknown) => {
    if (!isUi(event.sender, event.senderFrame)) return
    if (value === true) open.add(event.sender.id)
    else open.delete(event.sender.id)
  })
  ipcMain.on(CLOSE_WINDOW, (event) => {
    if (!isUi(event.sender, event.senderFrame)) return
    BrowserWindow.fromWebContents(event.sender)?.close()
  })
}

/** 界面重新加载、进程没了，报过的浮层都不算数了；窗口关了忘掉它 */
export function trackOverlays(window: BrowserWindow): void {
  const { webContents } = window
  const id = webContents.id
  const forget = () => open.delete(id)
  webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) forget()
  })
  webContents.on('render-process-gone', forget)
  window.on('closed', forget)
}

/** 菜单的“关闭窗口”：这个窗口有浮层就请界面关最上面一层，没有就关窗口 */
export function closeTopmost(window: BrowserWindow): void {
  const { webContents } = window
  if (!webContents.isDestroyed() && open.has(webContents.id))
    webContents.send(MENU, 'overlay.close')
  else window.close()
}
