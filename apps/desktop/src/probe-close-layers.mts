// Cmd/Ctrl+W 先关浮层的验收（overlay-close.mts、packages/ui/src/app/close-layer.ts），对着模拟核心，
// 由 scripts/smoke.mjs --close-layers 起。隐藏窗口收不到系统菜单的加速键（模拟按键只进页面，不经过菜单），
// 所以核对“关闭窗口”这一项的加速键是 CmdOrCtrl+W，再当作用户点了这一项：走的是加速键触发的同一个处理函数。
// 依次看：开着图片查看器时只关查看器；完整讨论页、issue 详情页时回到列表；什么都没开时照原样去关窗口（这里拦下，不真关）。
import { type BrowserWindow, Menu } from 'electron'
import { CLOSE_ITEM } from './menu.mjs'
import { runInPage, type SmokeHooks } from './smoke.mjs'

interface LayerState {
  /** 开着的模态对话框（图片查看器、配置助手等） */
  modals: string[]
  lightbox: boolean
  /** 完整讨论页 */
  full: boolean
  /** 决策列表上的 D-15 卡片 */
  listed: boolean
  /** issue 第二版的详情页、列表 */
  detail: boolean
  issues: boolean
}

function layerState(): LayerState {
  const modals = [...document.querySelectorAll('dialog')]
    .filter((dialog) => dialog.matches(':modal'))
    .map((dialog) => dialog.className || dialog.getAttribute('aria-label') || 'dialog')
  return {
    modals,
    lightbox: Boolean(document.querySelector('dialog.media-lightbox[open]')),
    full: Boolean(document.querySelector('[data-issue-thread="page"]')),
    listed: Boolean(document.querySelector('[data-issue="D-15"] [data-act="issue-toggle"]')),
    detail: Boolean(document.querySelector('[data-iv2-detail]')),
    issues: Boolean(document.querySelector('[data-iv2-list]')),
  }
}

/** 页面里的公共手：等、点、关掉启动时弹出来的对话框（配置助手），免得它先被 Cmd+W 关掉 */
async function layerKit(): Promise<void> {
  const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
  for (let round = 0; round < 20; round += 1) {
    const open = [...document.querySelectorAll('dialog')].filter((d) => d.matches(':modal'))
    if (!open.length) return
    for (const dialog of open) dialog.requestClose()
    await sleep(100)
  }
}

/** 在模拟会话的输入框里贴一张图，点开它的缩略图（和消息里的图片共用同一个查看器） */
async function openImage(): Promise<boolean> {
  const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
  const one = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)
  const until = async <T,>(what: string, read: () => T | null | undefined | false) => {
    const end = Date.now() + 15_000
    while (Date.now() < end) {
      const value = read()
      if (value) return value
      await sleep(30)
    }
    throw new Error(
      `Cmd+W 验收：等待超时：${what}；${JSON.stringify({
        crumb: one('.crumb')?.textContent,
        attachments: document.querySelectorAll('.cmp-att').length,
        hint: one('.cmp-hint')?.textContent,
        modals: [...document.querySelectorAll('dialog')]
          .filter((dialog) => dialog.matches(':modal'))
          .map((dialog) => dialog.className),
      })}`,
    )
  }
  const session = await until('模拟会话', () =>
    [...document.querySelectorAll<HTMLElement>('.ss-row:not(.projection-group *)')].find((row) =>
      row.textContent?.includes('远程设备安装指引'),
    ),
  )
  session.click()
  await until('模拟会话打开', () => one('.crumb')?.textContent?.includes('远程设备安装指引'))
  await sleep(300)
  // 切会话时输入框会换一个：贴之前再取一次，没贴上就再贴一次
  for (let round = 0; round < 3 && !one('.cmp-att img'); round += 1) {
    const input = await until('输入框', () => one<HTMLTextAreaElement>('.dock textarea.cmp-text'))
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 200
    const pen = canvas.getContext('2d')
    if (pen) {
      pen.fillStyle = '#4179af'
      pen.fillRect(0, 0, 320, 200)
    }
    const png = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'))
    if (!png) throw new Error('Cmd+W 验收：画不出测试用的图片')
    const clipboard = new DataTransfer()
    clipboard.items.add(new File([png], 'image.png', { type: 'image/png' }))
    input.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }),
    )
    await sleep(1000)
  }
  ;(await until('输入区的图片', () => one('.cmp-att img'))).click()
  await until('图片查看器', () => one('dialog.media-lightbox[open]'))
  return true
}

/** 进经理 m1 的决策页，打开 D-15 的讨论抽屉，再点展开图标进完整讨论页 */
async function openFull(): Promise<boolean> {
  const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
  const one = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)
  const until = async <T,>(what: string, read: () => T | null | undefined | false) => {
    const end = Date.now() + 15_000
    while (Date.now() < end) {
      const value = read()
      if (value) return value
      await sleep(30)
    }
    throw new Error(`Cmd+W 验收：等待超时：${what}`)
  }
  const click = async (selector: string) => (await until(selector, () => one(selector))).click()
  await click('[data-sidebar-mode="manager"]')
  await click('[data-manager-id="m1"] [data-session] > button')
  await click('[data-iv2-tab="decisions"]')
  const card = await until('D-15 卡片', () => one('[data-issue="D-15"]'))
  if (!card.querySelector('[data-act="issue-discuss"]'))
    card.querySelector<HTMLElement>('[data-act="issue-toggle"]')?.click()
  await click('[data-issue="D-15"] [data-act="issue-discuss"]')
  await click('.mg-talk-pane [data-act="issue-full"]')
  await until('完整讨论页', () => one('[data-issue-thread="page"]'))
  return true
}

/** 经理 m1 的 issue 页签里打开 X-12 的详情页（第二版） */
async function openDetail(): Promise<boolean> {
  const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
  const one = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)
  const until = async <T,>(what: string, read: () => T | null | undefined | false) => {
    const end = Date.now() + 15_000
    while (Date.now() < end) {
      const value = read()
      if (value) return value
      await sleep(30)
    }
    throw new Error(`Cmd+W 验收：等待超时：${what}`)
  }
  const click = async (selector: string) => (await until(selector, () => one(selector))).click()
  await click('[data-iv2-tab="issues"]')
  await click('[data-iv2-issue="X-12"]')
  await until('X-12 详情页', () => one('[data-iv2-detail="X-12"]'))
  return true
}

export async function runCloseLayerChecks(
  window: BrowserWindow,
  hooks: SmokeHooks,
): Promise<readonly [object, string[]]> {
  const failed: string[] = []
  const seen: Record<string, unknown> = {}
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
  const state = () => runInPage(window, layerState)
  const until = async (what: string, ok: (now: LayerState) => boolean) => {
    const end = Date.now() + 5_000
    let now = await state()
    while (!ok(now) && Date.now() < end) {
      await pause(50)
      now = await state()
    }
    if (!ok(now)) failed.push(`${what}：${JSON.stringify(now)}`)
    return now
  }
  // 界面报“有浮层”经过一次进程间消息，按下之前等它到
  const press = async () => {
    await pause(300)
    if (!hooks.menu(CLOSE_ITEM)) failed.push('菜单里没有“关闭窗口”')
  }

  const accelerator = Menu.getApplicationMenu()?.getMenuItemById(CLOSE_ITEM)?.accelerator
  seen.accelerator = accelerator
  if (accelerator !== 'CmdOrCtrl+W') failed.push(`“关闭窗口”的加速键不对：${accelerator}`)

  await runInPage(window, layerKit)
  await runInPage(window, openImage)
  await press()
  seen.image = await until('开着图片查看器时 Cmd+W 没只关查看器', (now) => !now.lightbox)
  if (window.isDestroyed()) return [seen, [...failed, '开着图片查看器时 Cmd+W 把窗口关了']]

  await runInPage(window, layerKit)
  await runInPage(window, openFull)
  await press()
  seen.full = await until('完整讨论页里 Cmd+W 没回到列表', (now) => !now.full && now.listed)
  if (window.isDestroyed()) return [seen, [...failed, '完整讨论页里 Cmd+W 把窗口关了']]

  await runInPage(window, layerKit)
  await runInPage(window, openDetail)
  await press()
  seen.detail = await until('issue 详情页里 Cmd+W 没回到列表', (now) => !now.detail && now.issues)
  if (window.isDestroyed()) return [seen, [...failed, 'issue 详情页里 Cmd+W 把窗口关了']]

  // 什么都没开：照原样去关窗口。拦下这一次，窗口留着给后面收尾
  await runInPage(window, layerKit)
  let closing = false
  const hold = (event: Electron.Event) => {
    closing = true
    event.preventDefault()
  }
  window.on('close', hold)
  await press()
  const end = Date.now() + 3_000
  while (!closing && Date.now() < end) await pause(50)
  window.removeListener('close', hold)
  seen.closeWindow = closing
  if (!closing) failed.push('没有浮层时 Cmd+W 没去关窗口')
  return [seen, failed]
}
