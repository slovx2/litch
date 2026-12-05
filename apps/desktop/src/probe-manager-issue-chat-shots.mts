// issue 对话归纳的截图（看样子用）：设了 LITCH_ISSUE_CHAT_SHOTS（一个目录）就在冒烟跑完后，
// 在隐藏窗口里按三种皮肤 × 亮暗截 X-12 时间线（D-40 讨论展开），再截外部组、对话标记与跳转后的闪烁、
// 原文兜底、讨论页签，以及最窄窗口。平时不设，验收里不截图；截出来的图不进仓库。
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'

const SKINS = ['retro', 'human', 'standard'] as const
const THEMES = ['light', 'dark'] as const

interface Scene {
  skin: string
  theme: string
  /** timeline：X-12 时间线展开 D-40；external：列表外部组展开；jump：点“原文 ↗”后对话里闪的那一刻；
   *  original：旧会话消息的原文兜底；talk：讨论页签；resolved：已作答 D-41 的讨论 */
  what: 'timeline' | 'external' | 'jump' | 'original' | 'talk' | 'resolved'
}

async function stage(scene: Scene): Promise<boolean> {
  const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
  const one = (selector: string) => document.querySelector<HTMLElement>(selector)
  ;(
    window as unknown as { __litchLook: { set(patch: { skin: string; theme: string }): void } }
  ).__litchLook.set({ skin: scene.skin, theme: scene.theme })
  // 窄窗口一次只显示一边：先回看板
  one('.mg-narrow button:last-child')?.click()
  one('[data-act="iv2-back"]')?.click()
  await pause(150)
  one('[data-iv2-tab="issues"]')?.click()
  await pause(400)
  // 把一处滚到看板可见区的上部，避开吸顶的工具栏
  const show = (element: HTMLElement | null, offset = 60) => {
    if (!element) return
    element.scrollIntoView({ block: 'start' })
    let scroller = element.parentElement
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement
    if (scroller) scroller.scrollTop -= offset
  }
  // 隐藏窗口里滚动后要等一帧以上才画到截图里
  const settle = () => pause(300)
  if (scene.what === 'external') {
    const head = one('[data-act="iv2-external"]')
    if (head?.getAttribute('aria-expanded') !== 'true') head?.click()
    await pause(700)
    show(one('[data-iv2-state-group="external"]'), 120)
    await settle()
    return Boolean(one('[data-iv2-state-group="external"] [data-iv2-issue]'))
  }
  one('[data-iv2-issue="X-12"]')?.click()
  await pause(800)
  if (scene.what === 'talk') {
    one('[data-iv2-tl="talk"]')?.click()
    await pause(800)
    show(one('[data-iv2-timeline]'))
    await settle()
    return Boolean(one('[data-iv2-talk-chat]'))
  }
  if (scene.what === 'resolved') {
    const toggle = [...document.querySelectorAll<HTMLElement>('li[data-kind="item_resolved"]')]
      .map((row) => row.querySelector<HTMLElement>('[data-act="iv2-disc-toggle"]'))
      .find(Boolean)
    toggle?.click()
    await pause(800)
    show(one('[data-iv2-disc="D-41"]')?.closest('li') ?? null, 120)
    await settle()
    return Boolean(one('[data-iv2-disc="D-41"] li'))
  }
  if (scene.what === 'jump' || scene.what === 'original') {
    const words = one('li[data-kind="user_words"]')
    show(words, 200)
    await pause(200)
    one(
      `li[data-kind="user_words"] [data-iv2-message="${scene.what === 'jump' ? 'U-31' : 'U-33'}"]`,
    )?.click()
    await pause(scene.what === 'jump' ? 250 : 900)
    return Boolean(
      scene.what === 'jump' ? one('.umsg[data-flash]') : one('[data-iv2-original="U-33"]'),
    )
  }
  one('[data-iv2-disc-fold="D-40"]')?.click()
  await pause(800)
  show(one('[data-iv2-timeline]'))
  await settle()
  return Boolean(one('[data-iv2-disc="D-40"] li'))
}

async function shot(window: BrowserWindow, dir: string, name: string): Promise<void> {
  const image = await window.webContents.capturePage(undefined, { stayHidden: true })
  if (!image.isEmpty()) writeFileSync(join(dir, `${name}.png`), image.toPNG())
}

export async function issueChatShots(window: BrowserWindow): Promise<string[]> {
  const dir = process.env.LITCH_ISSUE_CHAT_SHOTS
  if (!dir) return []
  mkdirSync(dir, { recursive: true })
  const missed: string[] = []
  const take = async (name: string, scene: Scene) => {
    const ok = (await window.webContents.executeJavaScript(
      `(${stage.toString()})(${JSON.stringify(scene)})`,
      true,
    )) as boolean
    if (!ok) missed.push(name)
    await shot(window, dir, name)
  }
  for (const skin of SKINS)
    for (const theme of THEMES) {
      await take(`${skin}-${theme}-timeline`, { skin, theme, what: 'timeline' })
      await take(`${skin}-${theme}-external`, { skin, theme, what: 'external' })
      await take(`${skin}-${theme}-jump`, { skin, theme, what: 'jump' })
    }
  await take('human-light-original', { skin: 'human', theme: 'light', what: 'original' })
  await take('retro-dark-original', { skin: 'retro', theme: 'dark', what: 'original' })
  await take('standard-light-talk', { skin: 'standard', theme: 'light', what: 'talk' })
  await take('human-dark-resolved', { skin: 'human', theme: 'dark', what: 'resolved' })
  // 最窄窗口：看板与对话分开显示；跳原文时切到对话
  const [width, height] = window.getSize()
  const [least] = window.getMinimumSize()
  window.setSize(least ?? 900, height ?? 800)
  await new Promise((done) => setTimeout(done, 400))
  await take('narrow-retro-dark-timeline', { skin: 'retro', theme: 'dark', what: 'timeline' })
  await take('narrow-human-light-external', { skin: 'human', theme: 'light', what: 'external' })
  await take('narrow-standard-light-jump', { skin: 'standard', theme: 'light', what: 'jump' })
  window.setSize(width ?? 1360, height ?? 860)
  return missed
}
