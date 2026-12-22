// 隐藏 Electron 驱动的 Antigravity 停止并切换两端 UI 验收。由 scripts/check-agy-force-switch-ui.mjs 启动。
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { app, BrowserWindow } = require('electron')
if (!process.env.HOME?.includes('litch-agy-force-ui-')) throw new Error('必须隔离 HOME')
app.setPath('userData', join(process.env.HOME, 'profile'))

const output = process.env.LITCH_AGY_FORCE_OUTPUT
const WORK = 'a0000000-0000-4000-8000-000000000002'

void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1120,
    height: 800,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  })
  const run = (source) => win.webContents.executeJavaScript(source)
  const wait = async (source, label = source, timeoutMs = 25_000) => {
    const end = Date.now() + timeoutMs
    while (Date.now() < end) {
      if (await run(`Boolean(${source})`)) return
      await delay(50)
    }
    throw new Error(`未等到 ${label}: ${await run('document.body.innerText.slice(-1500)')}`)
  }
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`
  const click = async (sel) => {
    await wait(q(sel), sel)
    await run(`${q(sel)}.click()`)
  }
  const shot = async (name) => {
    await run('document.fonts.ready')
    await run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
    await delay(150)
    await writeFile(join(output, `${name}.png`), (await win.webContents.capturePage()).toPNG())
  }

  const verifyDesktop = async (baseUrl) => {
    win.setSize(1120, 800)

    // 1. 旧设备（无 forceSelect）：仅普通等待和取消等待，不展示“停止并切换”
    await win.loadURL(`${baseUrl}?scenario=legacy-busy&lang=zh-CN&theme=dark`)
    await wait(q(`[data-agy-row="${WORK}"] [data-agy-act="select"]`), 'legacy select')
    await click(`[data-agy-row="${WORK}"] [data-agy-act="select"]`)
    await wait(q('[data-agy-cancel]'), 'legacy cancel')
    assert.equal(
      await run(`Boolean(${q('[data-agy-force-switch]')})`),
      false,
      '旧设备不得展示停止并切换',
    )
    await click('[data-agy-cancel]')
    await wait(`!${q('[data-agy-progress]')}`, 'legacy canceled')

    // 2. 正常支持设备（中文暗色 & 英文亮色）：忙等 -> 确认暂停 -> 取消恢复 -> 连点确认仅发一次 force:true -> 切号成功
    for (const { lang, theme } of [
      { lang: 'zh-CN', theme: 'dark' },
      { lang: 'en', theme: 'light' },
    ]) {
      await win.loadURL(`${baseUrl}?scenario=busy&lang=${lang}&theme=${theme}`)
      await wait(q(`[data-agy-row="${WORK}"] [data-agy-act="select"]`), `select ${lang}`)
      await click(`[data-agy-row="${WORK}"] [data-agy-act="select"]`)
      await wait(q('[data-agy-force-switch]'), `force button ${lang}`)
      await shot(`desktop-wait-${lang}-${theme}`)

      // 打开确认框
      await click('[data-agy-force-switch]')
      await wait("document.querySelector('dialog[open]')", `confirm dialog ${lang}`)
      const dialogText = await run("document.querySelector('dialog[open]').innerText")
      if (lang === 'zh-CN') {
        assert.match(dialogText, /本机/)
        assert.match(dialogText, /dev@example\.com/)
        assert.match(dialogText, /work@example\.org/)
        assert.match(dialogText, /回合.*看护/)
        assert.match(dialogText, /无法回滚/)
        assert.match(dialogText, /保留原账号/)
      } else {
        assert.match(dialogText, /Local/)
        assert.match(dialogText, /dev@example\.com/)
        assert.match(dialogText, /work@example\.org/)
        assert.match(dialogText, /turns and watches/i)
        assert.match(dialogText, /rolled back/i)
      }
      await shot(`desktop-confirm-${lang}-${theme}`)

      // 确认框打开期间暂停普通重试（等待 2.1s > 1.5s）
      const beforePause = await run(
        "window.__agyDesktopCalls.filter(c=>c.name==='agy.accounts.select').length",
      )
      await delay(2100)
      const afterPause = await run(
        "window.__agyDesktopCalls.filter(c=>c.name==='agy.accounts.select').length",
      )
      assert.equal(afterPause, beforePause, '确认框打开期间不得发普通重试')

      // 取消确认 -> 恢复等待并触发一次普通重试
      await click('dialog[open] button.ghost')
      await wait("!document.querySelector('dialog[open]')", 'confirm closed')
      await delay(1800)
      const afterResume = await run(
        "window.__agyDesktopCalls.filter(c=>c.name==='agy.accounts.select').length",
      )
      assert.ok(afterResume > afterPause, '取消确认后应恢复普通等待重试')

      // 再次打开确认并快速连点两次确认按钮
      await click('[data-agy-force-switch]')
      await wait("document.querySelector('dialog[open] .confirm-yes')", 'confirm yes')
      await run(`(() => {
        const b = document.querySelector('dialog[open] .confirm-yes')
        b.click()
        b.click()
      })()`)
      await wait(
        `document.querySelector('[data-agy-row="${WORK}"]').classList.contains('current')`,
        `switched ${lang}`,
      )
      const forceCalls = await run(
        "window.__agyDesktopCalls.filter(c=>c.name==='agy.accounts.select' && c.params?.force===true)",
      )
      assert.equal(forceCalls.length, 1, '连点确认只能发送一次强切')
      assert.deepEqual(forceCalls[0].params, {
        deviceId: 'local',
        litchAgyAccountId: WORK,
        expectedCurrent: 'default',
        force: true,
      })
    }

    // 3. 默认账号核验并切换（recheck）支持停止并切换
    await win.loadURL(`${baseUrl}?scenario=recheck-busy&lang=zh-CN&theme=dark`)
    await wait(q('[data-agy-row="default"] [data-agy-act="select"]'), 'recheck select')
    assert.match(
      await run(`${q('[data-agy-row="default"] [data-agy-act="select"]')}.innerText`),
      /核验并切换/,
    )
    await click('[data-agy-row="default"] [data-agy-act="select"]')
    await wait(q('[data-agy-force-switch]'), 'recheck force btn')
    await click('[data-agy-force-switch]')
    await click('dialog[open] .confirm-yes')
    await wait(
      `document.querySelector('[data-agy-row="default"]').classList.contains('current')`,
      'recheck switched',
    )
    const recheckForce = await run(
      "window.__agyDesktopCalls.filter(c=>c.name==='agy.accounts.select' && c.params?.force===true)",
    )
    assert.equal(recheckForce.length, 1)
    assert.equal(recheckForce[0].params.litchAgyAccountId, 'default')
    assert.equal(recheckForce[0].params.expectedCurrent, WORK)

    // 4. 旧设备不支持错误（agyAccountForceUnsupported）提示等待或升级且不再续试
    await win.loadURL(`${baseUrl}?scenario=force-unsupported&lang=zh-CN&theme=dark`)
    await click(`[data-agy-row="${WORK}"] [data-agy-act="select"]`)
    await click('[data-agy-force-switch]')
    await click('dialog[open] .confirm-yes')
    await wait(
      "document.querySelector('[role=\"alert\"]')?.innerText.includes('升级')",
      'unsupported alert',
    )
    const countAfterErr = await run(
      "window.__agyDesktopCalls.filter(c=>c.name==='agy.accounts.select').length",
    )
    await delay(2000)
    assert.equal(
      await run("window.__agyDesktopCalls.filter(c=>c.name==='agy.accounts.select').length"),
      countAfterErr,
      '强切报错后不得自动续试',
    )

    // 5. 非当前重登不自动强切，退出不展示停止并切换
    await win.loadURL(`${baseUrl}?scenario=relogin-busy&lang=zh-CN&theme=dark`)
    await click(`[data-agy-row="${WORK}"] [data-agy-act="login"]`)
    await wait(q('[data-acp-login-step="wait"]'), 'relogin wait')
    assert.equal(
      await run(`Boolean(${q('[data-agy-force-switch]')})`),
      false,
      '登录流程不得出现停止并切换',
    )
    await delay(1800)
    assert.equal(
      await run(
        "window.__agyDesktopCalls.some(c=>c.name==='agy.accounts.select' || c.params?.force===true)",
      ),
      false,
      '非当前重登不得自动强切',
    )

    await win.loadURL(`${baseUrl}?scenario=logout-busy&lang=zh-CN&theme=dark`)
    await click('[data-agy-row="default"] [data-agy-act="logout"]')
    await click('dialog[open] .confirm-yes')
    await wait(q('[data-agy-cancel]'), 'logout cancel wait')
    assert.equal(
      await run(`Boolean(${q('[data-agy-force-switch]')})`),
      false,
      '退出流程不得出现停止并切换',
    )

    // 6. 离页卸载不触发强切 & 窄窗口不溢出
    await win.loadURL(`${baseUrl}?scenario=busy&lang=zh-CN&theme=dark`)
    win.setSize(760, 700)
    await click(`[data-agy-row="${WORK}"] [data-agy-act="select"]`)
    await wait(q('[data-agy-force-switch]'), 'narrow force btn')
    assert.ok(
      await run(
        "[...document.querySelectorAll('[data-agy-row]')].every(e=>e.scrollWidth<=e.clientWidth+1)",
      ),
      '窄窗口等待态账号行无横向溢出',
    )
    await click('[data-agy-force-switch]')
    await wait("document.querySelector('dialog[open]')", 'confirm open before unmount')
    await run('window.__unmountAgy()')
    await wait(q('[data-unmounted]'), 'unmounted')
    const callsAfterUnmount = await run('window.__agyDesktopCalls.length')
    await delay(2000)
    assert.equal(
      await run('window.__agyDesktopCalls.length'),
      callsAfterUnmount,
      '离页后不得触发请求',
    )

    console.log('PASS 桌面端 Antigravity 停止并切换全场景验收通过')
  }

  const verifyMobile = async (baseUrl) => {
    win.setSize(390, 844)
    const testid = (id) => `[data-testid="${id}"]`

    // 1. 旧设备（无 forceSelect）：仅取消等待，不展示停止并切换
    await win.loadURL(
      `${baseUrl}/?app=1&scene=agy-accounts&agyScenario=legacy-busy&appearance=dark&lang=zh-CN&skin=retro`,
    )
    await click(testid(`hc:agy:slot:${WORK}`))
    await click(testid('hc:agy:act:select'))
    await wait(q(testid('hc:agy:cancel')), 'mobile legacy cancel')
    assert.equal(
      await run(`Boolean(${q(testid('hc:agy:forceSwitch'))})`),
      false,
      '手机旧设备不得展示停止并切换',
    )
    await click(testid('hc:agy:cancel'))
    await wait(`!${q(testid('hc:agy:progress'))}`, 'mobile legacy canceled')

    // 2. 支持设备（中文暗色 & 英文亮色）：忙等 -> 确认暂停 -> 取消恢复 -> 确认强切成功
    for (const { lang, theme } of [
      { lang: 'zh-CN', theme: 'dark' },
      { lang: 'en', theme: 'light' },
    ]) {
      await win.loadURL(
        `${baseUrl}/?app=1&scene=agy-accounts&agyScenario=busy&appearance=${theme}&lang=${lang}&skin=retro`,
      )
      await click(testid(`hc:agy:slot:${WORK}`))
      await click(testid('hc:agy:act:select'))
      await wait(q(testid('hc:agy:forceSwitch')), `mobile force btn ${lang}`)
      await shot(`mobile-wait-${lang}-${theme}`)

      await click(testid('hc:agy:forceSwitch'))
      await wait(q(testid('confirm:ok')), `mobile confirm ${lang}`)
      const bodyText = await run('document.body.innerText')
      if (lang === 'zh-CN') {
        assert.match(bodyText, /本机/)
        assert.match(bodyText, /dev@example\.com/)
        assert.match(bodyText, /无法回滚/)
        assert.match(bodyText, /保留原账号/)
      } else {
        assert.match(bodyText, /Local/)
        assert.match(bodyText, /dev@example\.com/)
        assert.match(bodyText, /rolled back/i)
      }
      await shot(`mobile-confirm-${lang}-${theme}`)

      // 确认框打开期间暂停普通重试
      const before = await run(
        "window.__agyPreviewCalls.filter(c=>c.name==='agy.accounts.select').length",
      )
      await delay(2100)
      assert.equal(
        await run("window.__agyPreviewCalls.filter(c=>c.name==='agy.accounts.select').length"),
        before,
        '手机确认期间不得发普通重试',
      )

      // 点取消关闭确认框 -> 恢复普通等待重试
      await run(`(() => {
        const ok = document.querySelector('[data-testid="confirm:ok"]')
        const cancel = ok?.previousElementSibling
        if (!cancel) throw new Error('missing mobile cancel button')
        cancel.click()
      })()`)
      await wait(`!${q(testid('confirm:ok'))}`, `mobile confirm closed ${lang}`)
      await delay(1800)
      const afterResume = await run(
        "window.__agyPreviewCalls.filter(c=>c.name==='agy.accounts.select').length",
      )
      assert.ok(afterResume > before, '手机取消确认后应恢复普通等待重试')

      // 再次打开确认并点击确认按钮（overlays.tsx 先 onClose 再 onConfirm）
      await click(testid('hc:agy:forceSwitch'))
      await wait(q(testid('confirm:ok')), `mobile confirm again ${lang}`)
      await click(testid('confirm:ok'))
      await wait(
        `document.querySelector(${JSON.stringify(testid(`hc:agy:slot:${WORK}`))})?.innerText.includes(${JSON.stringify(lang === 'zh-CN' ? '当前' : 'Current')})`,
        `mobile switched ${lang}`,
      )
      const forceCalls = await run(
        "window.__agyPreviewCalls.filter(c=>c.name==='agy.accounts.select' && c.params?.force===true)",
      )
      assert.equal(forceCalls.length, 1, '手机确认只能发送一次强切')
      assert.deepEqual(forceCalls[0].params, {
        deviceId: 'local',
        litchAgyAccountId: WORK,
        expectedCurrent: 'default',
        force: true,
      })
    }

    // 3. 默认账号核验并切换
    await win.loadURL(
      `${baseUrl}/?app=1&scene=agy-accounts&agyScenario=recheck-busy&appearance=dark&lang=zh-CN&skin=retro`,
    )
    await click(testid('hc:agy:slot:default'))
    await wait(q(testid('hc:agy:act:select')), 'mobile recheck act')
    assert.match(await run(`${q(testid('hc:agy:act:select'))}.innerText`), /核验并切换/)
    await click(testid('hc:agy:act:select'))
    await click(testid('hc:agy:forceSwitch'))
    await click(testid('confirm:ok'))
    await wait(
      `document.querySelector(${JSON.stringify(testid('hc:agy:slot:default'))})?.innerText.includes('当前')`,
      'mobile recheck switched',
    )
    const recheckCalls = await run(
      "window.__agyPreviewCalls.filter(c=>c.name==='agy.accounts.select' && c.params?.force===true)",
    )
    assert.equal(recheckCalls.length, 1)
    assert.equal(recheckCalls[0].params.litchAgyAccountId, 'default')
    assert.equal(recheckCalls[0].params.expectedCurrent, WORK)

    // 4. 旧设备不支持错误（agyAccountForceUnsupported）不续试
    await win.loadURL(
      `${baseUrl}/?app=1&scene=agy-accounts&agyScenario=force-unsupported&appearance=dark&lang=zh-CN&skin=retro`,
    )
    await click(testid(`hc:agy:slot:${WORK}`))
    await click(testid('hc:agy:act:select'))
    await click(testid('hc:agy:forceSwitch'))
    await click(testid('confirm:ok'))
    await wait(
      `document.querySelector(${JSON.stringify(testid('hc:agy:error'))})?.innerText.includes('升级')`,
      'mobile unsupported error',
    )
    const afterUnsupported = await run(
      "window.__agyPreviewCalls.filter(c=>c.name==='agy.accounts.select').length",
    )
    await delay(2000)
    assert.equal(
      await run("window.__agyPreviewCalls.filter(c=>c.name==='agy.accounts.select').length"),
      afterUnsupported,
      '手机强切报错后不得自动续试',
    )

    // 5. 非当前重登不自动强切 & 退出无强切
    await win.loadURL(
      `${baseUrl}/?app=1&scene=agy-accounts&agyScenario=relogin-busy&appearance=dark&lang=zh-CN&skin=retro`,
    )
    await click(testid(`hc:agy:slot:${WORK}`))
    await click(testid('hc:agy:act:login'))
    await wait(
      `document.querySelector(${JSON.stringify(testid('hc:acp:status'))})?.innerText.includes('空闲后自动继续登录')`,
      'mobile relogin wait',
    )
    assert.equal(await run(`Boolean(${q(testid('hc:agy:forceSwitch'))})`), false)
    await delay(1800)
    assert.equal(
      await run(
        "window.__agyPreviewCalls.some(c=>c.name==='agy.accounts.select' || c.params?.force===true)",
      ),
      false,
    )

    console.log('PASS 手机端 Antigravity 停止并切换全场景验收通过')
  }

  try {
    if (process.env.LITCH_AGY_DESKTOP_URL) await verifyDesktop(process.env.LITCH_AGY_DESKTOP_URL)
    if (process.env.LITCH_AGY_MOBILE_URL) await verifyMobile(process.env.LITCH_AGY_MOBILE_URL)
    app.exit(0)
  } catch (error) {
    console.error(error)
    await shot('failure').catch(() => {})
    app.exit(1)
  }
})
