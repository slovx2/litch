// Antigravity 账号页的界面验收：隐藏 Electron 对着模拟核心（桌面）和手机预览（可选），截深浅两套图，
// 并核对添加账号对话框完整显示。由 scripts/check-agy-accounts-ui.mjs 启动。
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { app, BrowserWindow } = require('electron')
if (!process.env.HOME?.includes('litch-agy-accounts-ui-')) throw new Error('必须隔离 HOME')
app.setPath('userData', join(process.env.HOME, 'profile'))
const tag = process.env.LITCH_AGY_TAG ?? 'after'
const strict = tag !== 'before'
const output = process.env.LITCH_AGY_OUTPUT

void app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 860,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  })
  const run = (source) => window.webContents.executeJavaScript(source)
  const wait = async (source, name = source) => {
    const end = Date.now() + 20_000
    while (Date.now() < end) {
      if (await run(`Boolean(${source})`)) return
      await delay(50)
    }
    throw new Error(`未等到 ${name}: ${await run('document.body.innerText.slice(-1500)')}`)
  }
  const q = (selector) => `document.querySelector(${JSON.stringify(selector)})`
  const click = async (selector) => {
    await wait(q(selector))
    await run(`${q(selector)}.click()`)
  }
  const checkTabs = async () => {
    const tabs = await run(
      "[...document.querySelectorAll('.hc-tabs [data-tab]')].map(e=>e.dataset.tab)",
    )
    assert.deepEqual(tabs, ['runtime', 'config', 'accounts'])
  }
  const switchMode = async (mode) => {
    await click('.hc-tabs [data-tab="config"]')
    const select = q('[data-hc-key="authenticationMode"] select')
    await wait(select)
    await run(
      `${select}.value = '${mode}'; ${select}.dispatchEvent(new Event('change', {bubbles:true}))`,
    )
    await click('[data-act="hc-save"]')
    await wait("!document.querySelector('[data-hc-save]')")
    await click('.hc-tabs [data-tab="accounts"]')
  }
  const shot = async (name) => {
    await run('document.fonts.ready')
    await run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
    await delay(200)
    await writeFile(join(output, `${name}.png`), (await window.webContents.capturePage()).toPNG())
  }
  /** 对话框的内容区域必须真的有高度，并完整落在对话框里 */
  const dialogComplete = async (label) => {
    await wait("document.querySelector('dialog[open]')")
    const box = await run(`(() => {
      const d = [...document.querySelectorAll('dialog[open]')].at(-1)
      const r = d.getBoundingClientRect()
      const inputs = [...d.querySelectorAll('input,button')].filter((e) => e.offsetParent)
      const clipped = inputs.filter((e) => {
        const b = e.getBoundingClientRect()
        return b.height < 4 || b.bottom > r.bottom + 1 || b.top < r.top - 1
      }).length
      return { height: r.height, controls: inputs.length, clipped, overflow: d.scrollHeight - d.clientHeight }
    })()`)
    if (strict) {
      assert.ok(box.height > 120, `${label} 对话框高度 ${box.height}`)
      assert.equal(box.clipped, 0, `${label} 有控件被截断`)
    }
    return box
  }
  try {
    const mobile = process.env.LITCH_AGY_MOBILE_URL
    if (mobile) {
      window.setSize(390, 844)
      if (strict) {
        await window.loadURL(`${mobile}/?app=1&scene=device&lang=zh-CN`)
        const id = (name) => `[data-testid="${name}"]`
        await click(id('harness:agy:settings'))
        const checkMobileTabs = async () => {
          const tabs = await run(
            `[...document.querySelectorAll('[data-testid^="hc:tab:"][data-testid$=":pick"]')].map(e=>e.dataset.testid)`,
          )
          assert.deepEqual(tabs, [
            'hc:tab:runtime:pick',
            'hc:tab:config:pick',
            'hc:tab:accounts:pick',
          ])
        }
        await click(id('hc:tab:accounts:pick'))
        await wait(q(id('hc:agy:accounts')))
        await checkMobileTabs()
        await click(id('hc:tab:config:pick'))
        await click(id('hc:key:authenticationMode:apiKey'))
        await click(id('hc:save'))
        await wait(`!${q(id('hc:saveBar'))}`)
        await click(id('hc:tab:accounts:pick'))
        await wait(q(id('hc:provider:gemini:method:apiKey')))
        await checkMobileTabs()
        console.log('PASS 手机两种鉴权方式下的设置页签和账号入口')
      }
      for (const theme of ['light', 'dark']) {
        await window.loadURL(
          `${mobile}/?app=1&scene=agy-accounts&appearance=${theme}&lang=zh-CN&skin=retro`,
        )
        await wait("document.body.innerText.includes('账号')")
        await delay(800)
        await shot(`mobile-${tag}-${theme}`)
        if (strict) {
          await click('[data-testid="hc:agy:slot:a0000000-0000-4000-8000-000000000002"]')
          await wait(q('[data-testid="hc:agy:act:delete"]'))
          await delay(400)
          await shot(`mobile-${tag}-${theme}-menu`)
          await click('[data-testid="hc:agy:act:delete"]')
          await wait(q('[data-testid="confirm:ok"]'))
          await delay(400)
          await shot(`mobile-${tag}-${theme}-delete`)
          await window.loadURL(
            `${mobile}/?app=1&scene=agy-accounts&appearance=${theme}&lang=zh-CN&skin=retro`,
          )
          await click('[data-testid="hc:agy:slot:a0000000-0000-4000-8000-000000000003"]')
          await click('[data-testid="hc:agy:act:login"]')
          await wait(q('[data-testid="hc:acp:code"]'))
          await delay(400)
          await shot(`mobile-${tag}-${theme}-login`)
        }
      }
      console.log(`PASS 手机账号页截图（${tag}）`)
      app.exit(0)
      return
    }
    await window.loadURL(`${process.env.LITCH_AGY_URL}/?lang=zh-CN`)
    await click('.sb-settings')
    await wait("document.querySelector('.set-page') && window.__litchLook")
    for (const theme of ['dark', 'light']) {
      await run(
        `window.__litchLook.set(${JSON.stringify({ lang: 'zh-CN', skin: 'retro', theme })})`,
      )
      await click('.set-nav [data-settings-device="local"]')
      await wait(q('[data-manage-state=ready]'))
      await click('[data-harness-block="agy"] [data-act="harness-settings"]')
      await click('.hc-tabs [data-tab="accounts"]')
      await wait(q('[data-agy-accounts]'))
      if (strict) await checkTabs()
      if (strict)
        await wait("document.querySelector('[data-agy-accounts]').innerText.includes('@')")
      else await delay(1500)
      await shot(`desktop-${tag}-${theme}-list`)
      await click('[data-agy-add]')
      const add = await dialogComplete('添加账号')
      await shot(`desktop-${tag}-${theme}-add`)
      console.log(`添加账号对话框 ${theme}`, JSON.stringify(add))
      await run("[...document.querySelectorAll('dialog[open]')].at(-1).close()")
      await wait("!document.querySelector('dialog[open] [data-agy-dialog]')")
      if (strict) {
        // 改名、删除确认、登录这三个对话框也要完整
        await click('[data-agy-row="default"] [data-agy-act="rename"]')
        await dialogComplete('重命名')
        await shot(`desktop-${tag}-${theme}-rename`)
        await run("[...document.querySelectorAll('dialog[open]')].at(-1).close()")
        await click('[data-agy-row="a0000000-0000-4000-8000-000000000002"] [data-agy-act="delete"]')
        await dialogComplete('删除')
        await shot(`desktop-${tag}-${theme}-delete`)
        await run("[...document.querySelectorAll('dialog[open]')].at(-1).close()")
        await click('[data-agy-row="a0000000-0000-4000-8000-000000000003"] [data-agy-act="login"]')
        await wait(q('[data-acp-login-step]'))
        await dialogComplete('登录')
        await shot(`desktop-${tag}-${theme}-login`)
        await click('[data-acp-login-step] [data-acp-cancel]')
        await wait("!document.querySelector('[data-acp-login-step]')")
      }
      await click('[data-act="hc-back"]')
    }
    if (strict) {
      window.setSize(760, 700)
      await click('[data-harness-block="agy"] [data-act="harness-settings"]')
      await click('.hc-tabs [data-tab="accounts"]')
      await wait(q('[data-agy-accounts]'))
      await shot(`desktop-${tag}-narrow`)
      assert.ok(
        await run(
          "[...document.querySelectorAll('[data-agy-row]')].every(e=>e.scrollWidth<=e.clientWidth+1)",
        ),
        '窄窗口账号行无横向溢出',
      )
      await switchMode('apiKey')
      await wait(q('[data-hc-provider="gemini"] [data-kind="env"]'))
      await checkTabs()
      await switchMode('subscription')
      await wait(q('[data-agy-accounts]'))
      await checkTabs()
      console.log('PASS 两种鉴权方式下的设置页签、Gemini 密钥入口和切回订阅')
    }
    console.log(`PASS 桌面账号页截图（${tag}）`)
    app.exit(0)
  } catch (error) {
    console.error(error)
    await shot(`desktop-${tag}-failure`).catch(() => {})
    app.exit(1)
  }
})
