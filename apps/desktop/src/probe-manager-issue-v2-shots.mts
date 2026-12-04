// issue 第二版看板的截图（看样子用）：设了 LITCH_ISSUE_V2_SHOTS（一个目录）就在冒烟跑完后，
// 在隐藏窗口里按三种皮肤 × 亮暗各截列表与详情，再截条目页组头（含已结束 issue）、工作线页分组、
// 详情的外部一节（GitHub、飞书线程）、快速记录弹窗和最窄窗口。
// 平时不设，验收里不截图；截出来的图不进仓库。
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'

const SKINS = ['retro', 'human', 'standard'] as const
const THEMES = ['light', 'dark'] as const

/** 一张图摆成什么样：页签、打开的详情、条目页状态分组、滚到哪、是否开快速记录 */
interface Scene {
  skin: string
  theme: string
  tab: string
  detail?: string
  status?: string
  scrollTo?: string
  capture?: boolean
}

/** 页面里：换外观、切页签或打开详情，等画好；返回要等的那一处在不在 */
async function stage(scene: Scene): Promise<boolean> {
  const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
  const one = (selector: string) => document.querySelector<HTMLElement>(selector)
  ;(
    window as unknown as { __litchLook: { set(patch: { skin: string; theme: string }): void } }
  ).__litchLook.set({ skin: scene.skin, theme: scene.theme })
  one('[data-act="iv2-capture-close"]')?.click()
  one('[data-act="iv2-back"]')?.click()
  await pause(150)
  one(`[data-iv2-tab="${scene.tab}"]`)?.click()
  await pause(400)
  // 条目页的状态分组按页签记住：没指定就回到默认的“待处理”
  const status = one(`[data-issue-filter-status="${scene.status ?? 'todo'}"]`)
  if (status && status.getAttribute('aria-pressed') !== 'true') {
    status.click()
    await pause(600)
  }
  if (scene.detail) {
    one(`[data-iv2-issue="${scene.detail}"]`)?.click()
    await pause(700)
  }
  if (scene.capture) {
    one('[data-act="iv2-capture"]')?.click()
    await pause(200)
  }
  const target = scene.scrollTo ? one(scene.scrollTo) : null
  if (target) target.scrollIntoView({ block: 'start' })
  else document.querySelector('.mg-board .side-body, .mg-board')?.scrollTo?.(0, 0)
  await pause(300)
  if (scene.scrollTo) return Boolean(target)
  if (scene.detail) return Boolean(one(`[data-iv2-detail="${scene.detail}"]`))
  return Boolean(one(`[data-iv2-tab="${scene.tab}"][aria-pressed="true"]`))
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
      await take(`${skin}-${theme}-list`, { skin, theme, tab: 'issues' })
      await take(`${skin}-${theme}-detail`, { skin, theme, tab: 'issues', detail: 'X-12' })
    }
  for (const theme of THEMES) {
    await take(`retro-${theme}-decisions`, { skin: 'retro', theme, tab: 'decisions' })
    await take(`standard-${theme}-decisions`, { skin: 'standard', theme, tab: 'decisions' })
    // 状态选“全部”：已回答的 D-11 归属已完成的 X-8，组头是打勾的状态点
    await take(`human-${theme}-decisions-all`, {
      skin: 'human',
      theme,
      tab: 'decisions',
      status: 'all',
      scrollTo: '[data-iv2-group="X-8"]',
    })
    await take(`retro-${theme}-lines`, { skin: 'retro', theme, tab: 'lines' })
    await take(`standard-${theme}-lines`, { skin: 'standard', theme, tab: 'lines' })
    await take(`retro-${theme}-x12-external`, {
      skin: 'retro',
      theme,
      tab: 'issues',
      detail: 'X-12',
      scrollTo: '[data-iv2-external]',
    })
    await take(`human-${theme}-x15-feishu`, {
      skin: 'human',
      theme,
      tab: 'issues',
      detail: 'X-15',
      scrollTo: '[data-iv2-feishu]',
    })
  }
  await take('standard-light-requests', { skin: 'standard', theme: 'light', tab: 'requests' })
  await take('retro-dark-reports', { skin: 'retro', theme: 'dark', tab: 'reports' })
  await take('human-light-capture', { skin: 'human', theme: 'light', tab: 'issues', capture: true })
  await take('retro-dark-capture', { skin: 'retro', theme: 'dark', tab: 'issues', capture: true })
  // 最窄窗口：看板与对话分开显示，工具栏收成“筛选”
  const [width, height] = window.getSize()
  const [least] = window.getMinimumSize()
  window.setSize(least ?? 900, height ?? 800)
  await new Promise((done) => setTimeout(done, 400))
  await window.webContents.executeJavaScript(
    `document.querySelector('.mg-narrow button:last-child')?.click()`,
    true,
  )
  await take('narrow-retro-dark-list', { skin: 'retro', theme: 'dark', tab: 'issues' })
  await take('narrow-retro-dark-decisions', { skin: 'retro', theme: 'dark', tab: 'decisions' })
  await take('narrow-retro-dark-lines', { skin: 'retro', theme: 'dark', tab: 'lines' })
  await take('narrow-retro-dark-detail', {
    skin: 'retro',
    theme: 'dark',
    tab: 'issues',
    detail: 'X-12',
  })
  await take('narrow-standard-light-list', { skin: 'standard', theme: 'light', tab: 'issues' })
  window.setSize(width ?? 1360, height ?? 860)
  return missed
}
