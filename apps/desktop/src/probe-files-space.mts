// 文件预览空间的验收（模拟核心）在页面里的那几段：铺满工作区与还原、收起文件树、同目录前后翻、
// 图片和 Markdown 里的图打开灯箱。每一段原样送进页面执行，不能引用外面的东西；
// 要受信任的按键、点击（Esc 关对话框、点背景）由主进程那一头（probe-files-space-run.mts）发。
import type { FilesKit } from './probe-files-kit.mjs'

export interface SpaceRect {
  left: number
  top: number
  width: number
  height: number
}

export interface ExpandSeen {
  /** 面板铺满前后的宽度，和它所在那一行（.body）的宽度 */
  before: number
  after: SpaceRect
  body: SpaceRect
  /** 对话区被盖住时键盘进不去 */
  mainInert: boolean
  /** 铺满时不出的：树、根目录导航、面板的标签栏 */
  tree: boolean
  navigation: boolean
  tabs: boolean
  /** 铺满按钮的提示和按下状态 */
  title: string
  pressed: string
  /** 前后翻：下一个、再上一个分别到了哪个文件 */
  next: string
  back: string
  /** 远程设备上标题栏里是“另存到本机” */
  destination: string
}

/** 打开某个会话的文件面板，展开 docs/images，单击打开 relative，等它画出来 */
export async function spaceOpen(title: string, relative: string): Promise<string> {
  const kit = (window as unknown as { __filesKit: FilesKit }).__filesKit
  await kit.openSession(title)
  await kit.sleep(180)
  if (!kit.sideOpen()) {
    kit.toggle()
    await kit.until('面板打开', () => kit.sideOpen())
  }
  kit.one<HTMLButtonElement>('.side-tab[data-tab="files"]')?.click()
  await kit.until('文件树有了行', () => kit.rows().length > 0, 30_000)
  await kit.expand('docs')
  await kit.expand('docs/images')
  await kit.open(relative)
  if (relative.endsWith('.svg'))
    await kit.until('图画出来', () =>
      kit.one<HTMLImageElement>('.fp-image-stage img')?.complete ? true : null,
    )
  return kit.side()?.dataset.device ?? ''
}

/** 点铺满，量面板盖住了整行、树和导航让出来；再前后翻一次 */
export async function spaceExpand(): Promise<ExpandSeen> {
  const kit = (window as unknown as { __filesKit: FilesKit }).__filesKit
  const { one, until, frame } = kit
  const rect = (element: Element | null): SpaceRect => {
    const box = element?.getBoundingClientRect()
    return box
      ? { left: box.left, top: box.top, width: box.width, height: box.height }
      : { left: 0, top: 0, width: 0, height: 0 }
  }
  const before = kit.side()?.offsetWidth ?? 0
  const button = await until('铺满按钮', () => one<HTMLButtonElement>('[data-tool="expand"]'))
  button.focus()
  button.click()
  await until('面板铺满', () => kit.side()?.dataset.expanded === 'true')
  await frame()
  const expand = one<HTMLButtonElement>('[data-tool="expand"]')
  const seen = {
    before,
    after: rect(kit.side()),
    body: rect(one('.body')),
    mainInert: one('.main')?.inert === true,
    tree: one('.ft') !== null,
    navigation: one('.ft-navigation')?.offsetParent !== null,
    tabs: one('.side-tabs')?.offsetParent !== null,
    title: expand?.title ?? '',
    pressed: expand?.getAttribute('aria-pressed') ?? '',
    destination: one('.fv-head [data-tool$="-local"]')?.dataset.tool ?? '',
  }
  const path = () => one('.fv-file')?.dataset.path?.split('/').pop() ?? ''
  const from = path()
  one<HTMLButtonElement>('[data-tool="next-file"]')?.click()
  await until('翻到下一个', () => path() !== from && one('.fv-file')?.dataset.state === 'ready')
  const next = path()
  one<HTMLButtonElement>('[data-tool="prev-file"]')?.click()
  await until('翻回来', () => path() === from && one('.fv-file')?.dataset.state === 'ready')
  await until('图画出来', () =>
    one<HTMLImageElement>('.fp-image-stage img')?.complete ? true : null,
  )
  one<HTMLButtonElement>('[data-tool="expand"]')?.focus()
  return { ...seen, next, back: path() }
}

/** 现在是不是铺着、焦点在哪（Esc 之后看） */
export function spaceState(): { expanded: boolean; focus: string; lightbox: boolean } {
  const active = document.activeElement as HTMLElement | null
  return {
    expanded: document.querySelector<HTMLElement>('.side')?.dataset.expanded === 'true',
    focus: active?.dataset.tool ?? active?.className ?? '',
    lightbox: document.querySelector('dialog.media-lightbox[open]') !== null,
  }
}

export interface LightboxSeen {
  /** 打开后焦点进了对话框 */
  focusInside: boolean
  fitWidth: number
  /** 滚轮往上一格、触控板捏合（带 Ctrl 的滚轮）、点“原始尺寸”之后图画多宽 */
  wheel: number
  pinch: number
  actual: number
  natural: number
  /** 背景上一个空白点（窗口坐标），给主进程去点 */
  blank: { x: number; y: number }
}

/** 点图（或 Markdown 里的图）打开灯箱，量缩放 */
export async function spaceLightbox(selector: string): Promise<LightboxSeen> {
  const kit = (window as unknown as { __filesKit: FilesKit }).__filesKit
  const { one, until, frame } = kit
  const open = await until('能点开的图', () => one<HTMLButtonElement>(selector))
  open.focus()
  open.click()
  const dialog = await until('灯箱打开', () =>
    one<HTMLDialogElement>('dialog.media-lightbox[open]'),
  )
  const img = await until('灯箱里的图', () => {
    const element = dialog.querySelector<HTMLImageElement>('.media-lightbox-stage img')
    return element?.complete ? element : null
  })
  await frame()
  const stage = dialog.querySelector<HTMLElement>('.media-lightbox-stage') as HTMLElement
  const box = stage.getBoundingClientRect()
  const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }
  const fitWidth = img.getBoundingClientRect().width
  stage.dispatchEvent(
    new WheelEvent('wheel', { ...at, deltaY: -100, bubbles: true, cancelable: true }),
  )
  await frame()
  const wheel = img.getBoundingClientRect().width
  stage.dispatchEvent(
    new WheelEvent('wheel', { ...at, deltaY: -8, ctrlKey: true, bubbles: true, cancelable: true }),
  )
  await frame()
  const pinch = img.getBoundingClientRect().width
  dialog.querySelector<HTMLButtonElement>('button[aria-label="原始尺寸"]')?.click()
  await frame()
  const actual = img.getBoundingClientRect().width
  dialog.querySelector<HTMLButtonElement>('button[aria-pressed]')?.click()
  await frame()
  return {
    focusInside: dialog.contains(document.activeElement),
    fitWidth,
    wheel,
    pinch,
    actual,
    natural: img.naturalWidth,
    blank: { x: box.left + 12, y: box.bottom - 12 },
  }
}

export interface TreeSeen {
  /** 收起后树还在不在、查看器占了文件标签多宽、记下来没有 */
  hidden: boolean
  viewerShare: number
  saved: string
  /** 再显示：树回来了 */
  back: boolean
  mode: string
}

/** 收起、再显示文件树 */
export async function spaceTree(): Promise<TreeSeen> {
  const kit = (window as unknown as { __filesKit: FilesKit }).__filesKit
  const { one, until, frame } = kit
  one<HTMLButtonElement>('[data-tool="tree"]')?.click()
  await until('树收起', () => !one('.ft'))
  await frame()
  const files = kit.files()?.getBoundingClientRect()
  const viewer = one('.fv')?.getBoundingClientRect()
  const seen = {
    hidden: !one('.ft'),
    viewerShare: files && viewer ? viewer.width / files.width : 0,
    saved: localStorage.getItem('litch.files') ?? '',
    mode: kit.side()?.dataset.mode ?? '',
  }
  one<HTMLButtonElement>('[data-tool="tree"]')?.click()
  await until('树回来', () => one('.ft'))
  return { ...seen, back: one('.ft') !== null }
}

/** 换外观（验收一律走 __litchLook），等字体到齐再过两帧 */
export async function spaceLook(skin: string, theme: string): Promise<void> {
  const look = (window as unknown as { __litchLook: { set(next: object): void } }).__litchLook
  look.set({ skin, theme })
  await document.fonts.ready
  for (let n = 0; n < 2; n++) await new Promise((done) => requestAnimationFrame(done))
}
