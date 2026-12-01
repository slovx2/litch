// 文件预览空间的验收（模拟核心）在主进程这一头的编排：页面里的几段（probe-files-space.mts）之间，
// 由这里发受信任的 Esc 和点击（合成的按键关不了对话框）、改窗口大小、截图。
// 给了 LITCH_SPACE_SHOTS（一个目录）就把铺满和灯箱在两种皮肤、两种明暗下各截一张存进去。
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { installFilesKit } from './probe-files-kit.mjs'
import {
  type ExpandSeen,
  type LightboxSeen,
  spaceExpand,
  spaceLightbox,
  spaceLook,
  spaceOpen,
  spaceState,
  spaceTree,
  type TreeSeen,
} from './probe-files-space.mjs'

/** 模拟核心示例数据里的会话：本机 litch 项目里闲着的那个，和 build-01（经 ssh 的远程设备）上的那个 */
const LOCAL = '设备进程的转发开销基准'
const REMOTE = '跑一遍官方桌面端请求回放'
const IMAGE = 'docs/images/preview.svg'
const LOOKS = [
  ['retro', 'light'],
  ['retro', 'dark'],
  ['human', 'light'],
  ['human', 'dark'],
] as const

/** 把页面里的一段原样送进去执行（和 smoke.mts 的 runInPage 一样；不从那里引，免得互相引用） */
async function runInPage<T, A extends unknown[]>(
  window: BrowserWindow,
  probe: (...args: A) => Promise<T> | T,
  ...args: A
): Promise<T> {
  const list = args.map((arg) => JSON.stringify(arg)).join(', ')
  return (await window.webContents.executeJavaScript(`(${probe.toString()})(${list})`, true)) as T
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** 受信任的按键：Esc 要经浏览器自己的处理才关得了对话框 */
async function press(window: BrowserWindow, keyCode: string): Promise<void> {
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode })
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode })
  await pause(150)
}

async function clickAt(window: BrowserWindow, point: { x: number; y: number }): Promise<void> {
  const x = Math.round(point.x)
  const y = Math.round(point.y)
  window.webContents.sendInputEvent({ type: 'mouseMove', x, y })
  window.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
  window.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
  await pause(150)
}

async function shoot(window: BrowserWindow, name: string): Promise<void> {
  const dir = process.env.LITCH_SPACE_SHOTS
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  await pause(250)
  const image = await window.webContents.capturePage(undefined, { stayHidden: true })
  writeFileSync(join(dir, `${name}.png`), image.toPNG())
}

const near = (a: number, b: number) => Math.abs(a - b) <= 2

function judgeExpand(seen: ExpandSeen, where: string, remote: boolean): string[] {
  const failed: string[] = []
  const check = (ok: boolean, what: string) => {
    if (!ok) failed.push(`${where}：${what}（${JSON.stringify(seen)}）`)
  }
  check(
    near(seen.after.width, seen.body.width) && near(seen.after.height, seen.body.height),
    '铺满后面板应盖住对话所在的整行',
  )
  check(seen.after.width > seen.before + 100, '铺满后应明显变宽')
  check(seen.mainInert, '对话区被盖住时应不可聚焦（inert）')
  check(!seen.tree && !seen.navigation && !seen.tabs, '铺满时树、导航、面板标签栏应让出来')
  check(seen.title === '还原（Esc）' && seen.pressed === 'true', '铺满按钮应变成“还原（Esc）”')
  check(seen.next === 'shot.png' && seen.back === 'preview.svg', '同目录前后翻应按树里的顺序')
  if (remote) check(seen.destination === 'save-local', '远程设备上应仍有“另存到本机”')
  return failed
}

function judgeLightbox(seen: LightboxSeen, where: string): string[] {
  const failed: string[] = []
  const check = (ok: boolean, what: string) => {
    if (!ok) failed.push(`${where}：${what}（${JSON.stringify(seen)}）`)
  }
  check(seen.focusInside, '灯箱打开后焦点应在灯箱里')
  check(seen.wheel > seen.fitWidth * 1.1, '滚轮往上应放大')
  check(seen.pinch > seen.wheel, '触控板捏合（带 Ctrl 的滚轮）应接着放大')
  check(near(seen.actual, seen.natural), '“原始尺寸”应按图的实际像素画')
  return failed
}

/** Esc 一次只退一层：先关灯箱（焦点回到图），再还原（焦点还在图上，不跳走） */
async function escapeLayers(window: BrowserWindow, where: string): Promise<string[]> {
  const failed: string[] = []
  await press(window, 'Escape')
  const first = await runInPage(window, spaceState)
  if (first.lightbox || !first.expanded || first.focus !== 'fp-image-open')
    failed.push(`${where}：第一次 Esc 应只关灯箱、焦点回到图（${JSON.stringify(first)}）`)
  await press(window, 'Escape')
  const second = await runInPage(window, spaceState)
  if (second.expanded || second.focus !== 'fp-image-open')
    failed.push(`${where}：第二次 Esc 应还原、焦点留在图上（${JSON.stringify(second)}）`)
  return failed
}

export async function runFilesSpaceChecks(
  window: BrowserWindow,
): Promise<readonly [object, string[]]> {
  const failed: string[] = []
  const seen: Record<string, unknown> = {}
  await runInPage(window, installFilesKit)

  // ---------- 本机：铺满、前后翻、灯箱、两次 Esc ----------
  seen.local = await runInPage(window, spaceOpen, LOCAL, IMAGE)
  const expand = await runInPage(window, spaceExpand)
  failed.push(...judgeExpand(expand, '本机', false))
  const box = await runInPage(window, spaceLightbox, '.fp-image-open')
  failed.push(...judgeLightbox(box, '本机图片'))
  failed.push(...(await escapeLayers(window, '本机')))
  seen.expand = expand
  seen.lightbox = box

  // 点灯箱背景关闭
  await runInPage(window, spaceLightbox, '.fp-image-open')
  await clickAt(window, box.blank)
  const clicked = await runInPage(window, spaceState)
  if (clicked.lightbox) failed.push(`点灯箱背景应关闭（${JSON.stringify(clicked)}）`)

  // Markdown 里的图
  await runInPage(window, spaceOpen, LOCAL, 'docs/images/preview.md')
  const inline = await runInPage(window, spaceLightbox, '.fp-document .fp-image-open')
  failed.push(...judgeLightbox(inline, 'Markdown 里的图'))
  await press(window, 'Escape')
  const inlineClosed = await runInPage(window, spaceState)
  if (inlineClosed.lightbox || inlineClosed.focus !== 'fp-image-open')
    failed.push(`Markdown 里的图：Esc 应关灯箱、焦点回到图（${JSON.stringify(inlineClosed)}）`)

  // ---------- 收起文件树 ----------
  const tree: TreeSeen = await runInPage(window, spaceTree)
  if (
    !tree.hidden ||
    tree.viewerShare < 0.97 ||
    !tree.back ||
    !tree.saved.includes('"collapsed":true')
  )
    failed.push(`收起文件树（${JSON.stringify(tree)}）`)
  seen.tree = tree

  // ---------- 最小窗口：面板挤成上下摆，铺满照样盖满，树照样收得起 ----------
  const [width, height] = window.getContentSize()
  const [minWidth, minHeight] = window.getMinimumSize()
  window.setContentSize(minWidth || 900, minHeight || 560)
  await pause(300)
  await runInPage(window, spaceOpen, LOCAL, IMAGE)
  const narrowTree: TreeSeen = await runInPage(window, spaceTree)
  if (!narrowTree.hidden || !narrowTree.back)
    failed.push(`窄窗口收起文件树（${JSON.stringify(narrowTree)}）`)
  const narrow = await runInPage(window, spaceExpand)
  failed.push(...judgeExpand(narrow, '窄窗口', false))
  await press(window, 'Escape')
  const restored = await runInPage(window, spaceState)
  if (restored.expanded || restored.focus !== 'expand')
    failed.push(`窄窗口：铺满后直接 Esc 应还原、焦点留在铺满按钮（${JSON.stringify(restored)}）`)
  seen.narrow = { mode: narrowTree.mode, expand: narrow }
  window.setContentSize(width ?? 1360, height ?? 860)
  await pause(300)

  // ---------- 远程设备（build-01，经 ssh）：同样铺满、前后翻、灯箱 ----------
  seen.remote = await runInPage(window, spaceOpen, REMOTE, IMAGE)
  const remote = await runInPage(window, spaceExpand)
  failed.push(...judgeExpand(remote, '远程设备', true))
  const remoteBox = await runInPage(window, spaceLightbox, '.fp-image-open')
  failed.push(...judgeLightbox(remoteBox, '远程设备图片'))
  failed.push(...(await escapeLayers(window, '远程设备')))

  // ---------- 截图：本机会话里铺满和灯箱，两种皮肤各两种明暗 ----------
  if (process.env.LITCH_SPACE_SHOTS) {
    await runInPage(window, spaceOpen, LOCAL, IMAGE)
    for (const [skin, theme] of LOOKS) {
      await runInPage(window, spaceLook, skin, theme)
      await runInPage(window, spaceExpand)
      await shoot(window, `${skin}-${theme}-expanded`)
      await runInPage(window, spaceLightbox, '.fp-image-open')
      await shoot(window, `${skin}-${theme}-lightbox`)
      await press(window, 'Escape')
      await press(window, 'Escape')
      await shoot(window, `${skin}-${theme}-panel`)
    }
  }
  return [seen, failed]
}
