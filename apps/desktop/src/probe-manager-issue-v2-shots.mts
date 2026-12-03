// issue 第二版看板的截图（看样子用）：设了 LITCH_ISSUE_V2_SHOTS（一个目录）就在冒烟跑完后，
// 在隐藏窗口里按三种皮肤 × 亮暗各截列表与详情，再截决策页、快速记录弹窗和最窄窗口。
// 平时不设，验收里不截图；截出来的图不进仓库。
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'

const SKINS = ['retro', 'human', 'standard'] as const
const THEMES = ['light', 'dark'] as const

/** 页面里：换外观、切页签或打开详情，等画好 */
async function stage(skin: string, theme: string, view: string): Promise<boolean> {
  const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
  const one = (selector: string) => document.querySelector<HTMLElement>(selector)
  ;(
    window as unknown as { __litchLook: { set(patch: { skin: string; theme: string }): void } }
  ).__litchLook.set({ skin, theme })
  one('[data-act="iv2-capture-close"]')?.click()
  if (one('[data-act="iv2-back"]')) one('[data-act="iv2-back"]')?.click()
  await pause(150)
  if (view === 'list' || view === 'detail' || view === 'capture')
    one('[data-iv2-tab="issues"]')?.click()
  if (view === 'decisions') one('[data-iv2-tab="decisions"]')?.click()
  await pause(300)
  if (view === 'detail') {
    one('[data-iv2-issue="X-12"]')?.click()
    await pause(600)
  }
  if (view === 'capture') {
    one('[data-act="iv2-capture"]')?.click()
    await pause(200)
  }
  document.querySelector('.mg-board .side-body, .mg-board')?.scrollTo?.(0, 0)
  await pause(250)
  return Boolean(view === 'detail' ? one('[data-iv2-detail="X-12"]') : one('[data-iv2-tab]'))
}

async function shot(window: BrowserWindow, dir: string, name: string): Promise<void> {
  const image = await window.webContents.capturePage(undefined, { stayHidden: true })
  if (!image.isEmpty()) writeFileSync(join(dir, `${name}.png`), image.toPNG())
}

export async function issueV2Shots(window: BrowserWindow): Promise<string[]> {
  const dir = process.env.LITCH_ISSUE_V2_SHOTS
  if (!dir) return []
  mkdirSync(dir, { recursive: true })
  const missed: string[] = []
  const take = async (skin: string, theme: string, view: string, name: string) => {
    const ok = (await window.webContents.executeJavaScript(
      `(${stage.toString()})(${JSON.stringify(skin)}, ${JSON.stringify(theme)}, ${JSON.stringify(view)})`,
      true,
    )) as boolean
    if (!ok) missed.push(name)
    await shot(window, dir, name)
  }
  for (const skin of SKINS)
    for (const theme of THEMES) {
      await take(skin, theme, 'list', `${skin}-${theme}-list`)
      await take(skin, theme, 'detail', `${skin}-${theme}-detail`)
    }
  for (const theme of THEMES) {
    await take('retro', theme, 'decisions', `retro-${theme}-decisions`)
    await take('standard', theme, 'decisions', `standard-${theme}-decisions`)
  }
  await take('human', 'light', 'capture', 'human-light-capture')
  await take('retro', 'dark', 'capture', 'retro-dark-capture')
  // 最窄窗口：看板与对话分开显示，工具栏收成“筛选”
  const [width, height] = window.getSize()
  const [least] = window.getMinimumSize()
  window.setSize(least ?? 900, height ?? 800)
  await new Promise((done) => setTimeout(done, 400))
  await window.webContents.executeJavaScript(
    `document.querySelector('.mg-narrow button:last-child')?.click()`,
    true,
  )
  for (const view of ['list', 'decisions', 'detail'])
    await take('retro', 'dark', view, `narrow-retro-dark-${view}`)
  await take('standard', 'light', 'list', 'narrow-standard-light-list')
  window.setSize(width ?? 1360, height ?? 860)
  return missed
}
