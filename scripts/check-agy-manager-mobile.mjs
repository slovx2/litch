// 用正式手机页面与模拟核心验议题、归属工作线和打开对话；runner 清理 Expo 和隔离浏览器。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withChromiumTestArgs } from '../third_party/litch-automation/scripts/chromium-test-args.mjs'
import { Cdp, until } from './chrome-m0/cdp.mjs'
import { runManagerMobile } from './manager-mobile-runner.mjs'

const given = process.argv[2]
if (!given) {
  const controller = new AbortController()
  const stop = () => controller.abort(new Error('界面验收中断'))
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    await runManagerMobile({ check: import.meta.filename, signal: controller.signal })
  } finally {
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
  }
} else {
  const url = new URL(given)
  const home = mkdtempSync(join(tmpdir(), 'agy-manager-mobile-'))
  const output = process.env.LITCH_SUGGESTION_SHOTS
  if (output) mkdirSync(output, { recursive: true })
  const browser = spawn(
    process.env.LITCH_CHROME_BINARY,
    withChromiumTestArgs([
      '--headless=new',
      `--user-data-dir=${join(home, 'profile')}`,
      '--remote-debugging-port=0',
      '--no-first-run',
      'about:blank',
    ]),
    {
      env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin' },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  )
  let stderr = ''
  let cdp
  browser.stderr.on('data', (data) => {
    stderr += data
  })
  try {
    const endpoint = await until(
      () => /DevTools listening on (ws:\S+)/.exec(stderr)?.[1],
      '隔离浏览器',
    )
    cdp = await Cdp.connect(endpoint)
    const { targetId } = await cdp.call('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await cdp.call('Target.attachToTarget', { targetId, flatten: true })
    const call = (method, params) => cdp.call(method, params, sessionId)
    const read = async (expression) => {
      const reply = await call('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      })
      assert.ok(!reply.exceptionDetails, JSON.stringify(reply.exceptionDetails))
      return reply.result.value
    }
    const element = (id) => `document.querySelector(${JSON.stringify(`[data-testid="${id}"]`)})`
    const wait = (id) => until(() => read(`!!${element(id)}`), id, 90_000)
    const click = async (id) => {
      await wait(id)
      await read(`${element(id)}.click()`)
    }
    const shot = async (name) => {
      if (!output) return
      await read(
        'document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))',
      )
      const result = await call('Page.captureScreenshot', { format: 'png' })
      writeFileSync(join(output, `${name}.png`), Buffer.from(result.data, 'base64'))
    }
    await call('Emulation.setDeviceMetricsOverride', {
      width: 412,
      height: 915,
      deviceScaleFactor: 1,
      mobile: false,
    })
    url.searchParams.set('scene', 'manager-issue-v2-detail')
    await call('Page.navigate', { url: url.href })
    await wait('iv2-detail-screen')
    assert.match(await read(`${element('iv2-detail-screen')}.innerText`), /X-12/)
    await click('iv2-fold:lines')
    await wait('iv2-line:manager-k1')
    await read(`${element('iv2-line:manager-k1')}.scrollIntoView({ block: 'center' })`)
    await shot('mobile-issue-workline')
    await click('iv2-line:manager-k1')
    await wait('detail:manager')
    await click('detail:manager')
    await wait('manager-lines')
    await wait('manager-line:manager-k1')
    assert.equal(
      await read(`${element('manager-tab:lines')}.getAttribute('aria-selected')`),
      'true',
    )
    await shot('mobile-manager-worklines')
    console.log('通过：手机 issue 详情、归属工作线、工作线对话、返回经理工作线页签')
  } finally {
    cdp?.close()
    if (browser.exitCode === null && browser.signalCode === null) {
      const exited = once(browser, 'exit')
      browser.kill()
      await exited
    }
    rmSync(home, { recursive: true, force: true })
  }
}
