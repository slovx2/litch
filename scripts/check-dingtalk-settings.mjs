// 隔离 Chromium 验证桌面正式组件和手机 Expo 预览。两个页面都使用模拟核心。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../packages/ui/node_modules/vite/dist/node/index.js'
import { withChromiumTestArgs } from '../third_party/litch-automation/scripts/chromium-test-args.mjs'
import { Cdp, until } from './chrome-m0/cdp.mjs'
import { removeTestTree } from './ci/remove-test-tree.mjs'

const [output, mobile] = process.argv.slice(2)
const binary = process.env.LITCH_CHROME_BINARY
assert.ok(output && mobile && binary, '传入截图目录、隔离手机预览地址并设置 LITCH_CHROME_BINARY')
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(mobile).hostname), '只连接回环预览')
mkdirSync(output, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'litch-dingtalk-browser-'))
const vite = await createServer({
  root: new URL('../packages/ui', import.meta.url).pathname,
  server: { host: '127.0.0.1', port: 0, hmr: false },
  logLevel: 'error',
})
let browser, cdp
try {
  await vite.listen()
  browser = spawn(
    binary,
    withChromiumTestArgs([
      '--headless=new',
      `--user-data-dir=${profile}`,
      '--remote-debugging-port=0',
      '--no-first-run',
      'about:blank',
    ]),
    {
      env: { PATH: process.env.PATH, HOME: profile, TMPDIR: profile },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  )
  let logs = ''
  browser.stderr.on('data', (chunk) => {
    logs += chunk
  })
  cdp = await Cdp.connect(
    await until(() => /DevTools listening on (ws:\S+)/.exec(logs)?.[1], '隔离 Chromium'),
  )
  const { targetId } = await cdp.call('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await cdp.call('Target.attachToTarget', { targetId, flatten: true })
  const call = (method, params = {}) => cdp.call(method, params, sessionId)
  const inspect = async (expression) => {
    const result = await call('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (result.exceptionDetails)
      throw new Error(
        result.exceptionDetails.exception?.description ?? result.exceptionDetails.text,
      )
    return result.result.value
  }
  const query = (selector) => `document.querySelector(${JSON.stringify(selector)})`
  const has = (selector) => until(() => inspect(`!!${query(selector)}`), selector, 90000)
  const click = (selector) => inspect(`${query(selector)}.click()`)
  const clickText = (target, content) =>
    inspect(
      `[...${query(target)}.querySelectorAll('button,[role=button]')].find(el=>el.textContent.trim()===${JSON.stringify(content)}).click()`,
    )
  const bounds = (width, height) =>
    call('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    })
  const shot = async (name, selector) => {
    const clip = await inspect(`(async()=> {
      const target=${query(selector)};
      target.scrollIntoView({block:'center',behavior:'instant'});
      await document.fonts.ready;
      await new Promise(requestAnimationFrame);
      const r=target.getBoundingClientRect();
      const x=Math.max(0,Math.floor(r.x)-8), y=Math.max(0,Math.floor(r.y)-8);
      return {x,y,width:Math.min(innerWidth-x,Math.ceil(r.width)+16),height:Math.min(innerHeight-y,Math.ceil(r.height)+16),scale:1};
    })()`)
    const { data } = await call('Page.captureScreenshot', {
      format: 'png',
      clip,
      captureBeyondViewport: false,
    })
    writeFileSync(join(output, `${name}.png`), Buffer.from(data, 'base64'))
  }
  await call('Page.enable')
  await bounds(1080, 1260)
  await call('Page.navigate', {
    url: `${vite.resolvedUrls.local[0]}test/device-chrome-settings-fixture.html`,
  })
  const desktop = '[data-dingtalk-settings]'
  await has(desktop)
  await inspect("window.__litchLook.set({skin:'codex',theme:'light',lang:'en'})")
  await click(`${desktop} button[aria-expanded]`)
  await has('[data-dingtalk-panel]')
  await until(() => inspect(`${query(desktop)}.textContent.includes('Connected')`), '桌面连接状态')
  await shot('desktop-light', desktop)
  await inspect("window.__litchLook.set({skin:'codex',theme:'dark',lang:'en'})")
  await until(() => inspect("window.__litchLook.get().theme === 'dark'"), '桌面深色')
  await shot('desktop-dark', desktop)
  await clickText(desktop, 'Disable')
  await until(() => inspect(`${query(desktop)}.textContent.includes('Disabled')`), '桌面停用')
  await clickText(desktop, 'Enable')
  await until(() => inspect(`${query(desktop)}.textContent.includes('Connected')`), '桌面启用')
  await clickText(desktop, 'App credentials')
  await has(`${desktop} input[type=password]`)
  assert.equal(
    await inspect(`${query(`${desktop} input[type=password]`)}.value`),
    '',
    '密钥表单不回显',
  )
  await bounds(420, 1030)
  await call('Page.navigate', { url: `${mobile}/?app=1&scene=device&lang=en` })
  const phone = '[data-testid="detail:dingtalk"]'
  const button = '[data-testid="dingtalk:settings"]'
  for (const theme of ['light', 'dark']) {
    await has(button)
    await inspect(`window.__litchLook.set({theme:${JSON.stringify(theme)},lang:'en'})`)
    await until(
      () =>
        inspect(
          `new URLSearchParams(location.search).get('appearance') === ${JSON.stringify(theme)} && !!${query(button)}`,
        ),
      `手机${theme}`,
      90000,
    )
    await click(button)
    await has('[data-testid="dingtalk:panel"]')
    await until(() => inspect(`${query(phone)}.textContent.includes('Connected')`), '手机连接状态')
    await shot(`mobile-${theme}`, phone)
  }
  await clickText(phone, 'App credentials')
  await has(`${phone} input[type=password]`)
  assert.equal(
    await inspect(`${query(`${phone} input[type=password]`)}.value`),
    '',
    '手机密钥表单不回显',
  )
  console.log('桌面和手机连接、凭据遮蔽、桌面启停以及两端深浅主题通过')
} finally {
  cdp?.close()
  if (browser?.pid) {
    const exited = new Promise((resolve) => {
      browser.once('exit', resolve)
    })
    browser.kill()
    await exited
  }
  await vite.close()
  removeTestTree(profile)
}
