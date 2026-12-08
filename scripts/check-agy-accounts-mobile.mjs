// 手机账号页模拟验收。使用隔离 Chrome for Testing；runner 结束时回收 Expo 和浏览器。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withChromiumTestArgs } from '../third_party/litch-automation/scripts/chromium-test-args.mjs'
import { Cdp, until } from './chrome-m0/cdp.mjs'
import { runManagerMobile } from './manager-mobile-runner.mjs'

if (!process.argv[2]) {
  const controller = new AbortController()
  const stop = () => controller.abort(new Error('手机账号验收中断'))
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    await runManagerMobile({ check: import.meta.filename, signal: controller.signal })
  } finally {
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
  }
} else {
  const home = mkdtempSync(join(tmpdir(), 'agy-accounts-mobile-'))
  const chrome = spawn(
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
  const closed = once(chrome, 'close')
  let stderr = ''
  chrome.stderr.on('data', (data) => {
    stderr += data
  })
  let cdp
  try {
    cdp = await Cdp.connect(
      await until(() => /DevTools listening on (ws:\S+)/.exec(stderr)?.[1], '预览浏览器'),
    )
    const { targetId } = await cdp.call('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await cdp.call('Target.attachToTarget', { targetId, flatten: true })
    const call = (method, params) => cdp.call(method, params, sessionId)
    const read = async (expression) => {
      const result = await call('Runtime.evaluate', { expression, returnByValue: true })
      assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails))
      return result.result.value
    }
    await call('Emulation.setDeviceMetricsOverride', {
      width: 430,
      height: 932,
      deviceScaleFactor: 1,
      mobile: true,
    })
    const url = new URL(process.argv[2])
    url.searchParams.set('scene', 'agy-accounts')
    await call('Page.navigate', { url: url.href })
    const node = (id) => `document.querySelector(${JSON.stringify(`[data-testid="${id}"]`)})`
    const wait = (id) => until(() => read(`!!${node(id)}`), id, 90_000)
    const click = async (id) => {
      await wait(id)
      await until(
        () => read(`!${node(id)}.disabled && ${node(id)}.getAttribute('aria-disabled') !== 'true'`),
        id,
      )
      await read(`${node(id)}.click()`)
    }
    const said = (text) =>
      until(() => read(`document.body.innerText.includes(${JSON.stringify(text)})`), text)
    const slot = 'a0000000-0000-4000-8000-000000000002'
    await click('agy:account:pick')
    await click(`agy:account:option:${slot}`)
    assert.match(await read(`${node('agy:account:pick')}.innerText`), /实验账号/)
    await click('hc:agy:quota')
    await said('已用 20%')
    await click(`hc:agy:slot:${slot}`)
    await click('hc:agy:quota')
    await said('已用 70%')
    await until(
      () => read(`${node('hc:acp:status')}?.textContent.includes('需要验证')`),
      '命名槽验证状态',
    )
    await said('实验账号需要验证')

    const output = process.env.LITCH_SUGGESTION_SHOTS
    if (output) {
      mkdirSync(output, { recursive: true })
      const screenshot = await call('Page.captureScreenshot', { format: 'png' })
      writeFileSync(join(output, 'mobile-accounts.png'), Buffer.from(screenshot.data, 'base64'))
    }
    await click('hc:agy:rename')
    await wait('hc:agy:label')
    await read(`${node('hc:agy:label')}.focus(); ${node('hc:agy:label')}.select()`)
    await call('Input.insertText', { text: '改名后的账号' })
    await click('hc:agy:save')
    await said('改名后的账号')
    await click('hc:acp:logout')
    await said('需登录')
    await click('hc:acp:login:oauth-personal')
    await wait('hc:acp:code').catch(async (error) => {
      console.error(await read('document.body.innerText'))
      throw error
    })
    await wait('hc:acp:code')
    await read(`${node('hc:acp:code')}.focus()`)
    await call('Input.insertText', { text: 'fixture-code' })
    await click('hc:acp:submit')
    await until(() => read(`!${node('hc:acp:submit')}`), '模拟登录完成')
    await click('hc:agy:delete')
    await click('hc:agy:save')
    await until(() => read(`!${node(`hc:agy:slot:${slot}`)}`), '移除账号')
    console.log('手机账号页：默认槽与命名槽额度分开，验证提示、改名、退出、模拟授权和移除通过。')
  } finally {
    cdp?.close()
    chrome.kill()
    await closed
    rmSync(home, { recursive: true, force: true })
  }
}
