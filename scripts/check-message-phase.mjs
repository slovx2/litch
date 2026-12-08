import { withChromiumTestArgs } from '../third_party/litch-automation/scripts/chromium-test-args.mjs'
// 原生与推断阶段的无头浏览器验收：正式 Transcript + 模拟核心，截图留在 .artifacts/message-phase。
// 参数可传隔离 Expo 的预览 URL，一并验收手机过程行。

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from '../packages/ui/node_modules/vite/dist/node/index.js'
import { Cdp, until } from './chrome-m0/cdp.mjs'

const binary =
  process.env.LITCH_CHROME_BINARY ??
  globSync(
    join(
      homedir(),
      'Library/Caches/ms-playwright/chromium-*/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    ),
  )
    .sort()
    .at(-1)
assert.ok(binary?.includes('for Testing'))
const work = mkdtempSync(join(tmpdir(), 'litch-message-phase-'))
const artifacts = resolve(process.env.LITCH_FIXTURE_PHASE_SHOTS ?? '.artifacts/message-phase')
const baseline = process.env.LITCH_FIXTURE_AGY_BASELINE === '1'
const mobileUrl = process.argv[2]
mkdirSync(artifacts, { recursive: true })
const vite = await createServer({
  root: resolve('packages/ui'),
  server: { host: '127.0.0.1', port: 0, hmr: false },
  logLevel: 'error',
})
await vite.listen()
const base = vite.resolvedUrls.local[0]
const child = spawn(
  binary,
  withChromiumTestArgs([
    '--headless=new',
    `--user-data-dir=${work}/profile`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--window-size=1200,900',
    'about:blank',
  ]),
  {
    env: { PATH: process.env.PATH, HOME: work, CODEX_HOME: join(work, 'codex'), TMPDIR: work },
    stdio: 'ignore',
  },
)
let cdp
const errors = []
try {
  const port = await until(
    () => Number(readFileSync(join(work, 'profile/DevToolsActivePort'), 'utf8').split('\n')[0]),
    '调试端口',
  )
  const endpoint = await until(
    async () =>
      (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(
        (tab) => tab.type === 'page',
      )?.webSocketDebuggerUrl,
    '自己的页面',
  )
  cdp = await Cdp.connect(endpoint)
  await cdp.call('Runtime.enable')
  await cdp.call('Page.enable')
  cdp.listeners.add((event) => {
    if (event.method === 'Runtime.exceptionThrown') {
      const { exception, text } = event.params.exceptionDetails
      errors.push(exception?.description ?? text)
    }
  })
  const evaluate = async (expression) => {
    const result = await cdp.call('Runtime.evaluate', {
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
  const read = () =>
    evaluate(`({
    text: document.body.innerText,
    groups: [...document.querySelectorAll('.steps-head')].map(e=>e.getAttribute('aria-expanded'))
  })`)
  for (const scenario of baseline ? [] : ['claude', 'codex', 'mixed']) {
    await cdp.call('Page.navigate', {
      url: `${base}test/message-phase-fixture.html?lang=zh-CN&scenario=${scenario}`,
    })
    await until(
      () => evaluate('!!window.phaseFixture && document.body.innerText.includes("检查完成")'),
      '运行中正文',
    )
    await evaluate('window.phaseFixture.finish()')
    await until(() => evaluate('!!document.querySelector(".proc-head")'), '完成后的过程摘要')
    const compact = await read()
    assert.equal(compact.text.includes('开始检查：'), scenario === 'claude')
    assert.equal(compact.text.includes('重要结论：'), scenario !== 'codex')
    assert.equal(compact.text.includes('检查完成。'), true)
    assert.deepEqual(compact.groups, scenario === 'codex' ? [] : ['false', 'false'])
    if (scenario !== 'codex')
      assert.ok(compact.text.indexOf('重要结论：') < compact.text.indexOf('检查完成。'))
    const shot = await cdp.call('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(artifacts, `${scenario}.png`), Buffer.from(shot.data, 'base64'))
    await evaluate('window.phaseFixture.verbose(true)')
    await until(() => evaluate('document.body.innerText.includes("工具输出 one")'), '详细视图')
    const verbose = await read()
    assert.ok(verbose.text.includes('开始检查：') && verbose.text.includes('重要结论：'))
    assert.deepEqual(verbose.groups, ['true', 'true'])
    await evaluate('window.phaseFixture.verbose(false)')
    await until(() => evaluate('!document.body.innerText.includes("工具输出 one")'), '恢复精简')
    assert.equal((await read()).text, compact.text)
    console.log(scenario, JSON.stringify(compact))
  }
  for (const mobile of mobileUrl ? [false, true] : [false]) {
    const platform = mobile ? 'mobile' : 'desktop'
    const url = mobile
      ? new URL('/?app=1&scene=collapsed-turn&harness=agy&lang=zh-CN', mobileUrl).href
      : `${base}test/message-phase-fixture.html?lang=zh-CN&scenario=agy`
    await cdp.call('Emulation.setDeviceMetricsOverride', {
      width: mobile ? 412 : 900,
      height: 850,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await cdp.call('Page.navigate', { url })
    try {
      await until(
        () => evaluate('document.body.innerText.includes("检查完成，可以准备发布。")'),
        platform,
        60_000,
      )
    } catch (error) {
      console.error(await evaluate('document.body.innerText.slice(0, 1000)'), errors)
      throw error
    }
    const processHead = mobile ? '[data-testid="process-head"]' : '.proc-head'
    const group = mobile ? '[data-testid="process-toggle"]' : '.steps-head'
    const body = mobile ? '[data-testid="answer"]' : '.proc-body .agent-message'
    const first = '最初的清单漏了几项发布前的验证。'
    const last = '并核对构建产物是否齐全。'
    const has = (text) => evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`)
    const action = (selector) => `document.querySelector(${JSON.stringify(selector)})`
    const click = (selector) => evaluate(`${action(selector)}.click()`)
    // RN Web 没把 accessibilityState.expanded 转成 aria-expanded；验真实箭头方向。
    const openState = mobile
      ? `(() => {const caret=${action(processHead)}?.querySelector('svg')?.parentElement;
        return caret ? getComputedStyle(caret).transform === 'none' : null})()`
      : `${action(processHead)}?.getAttribute('aria-expanded') === 'true'`
    const expanded = (open) =>
      until(
        () => evaluate(`!!${action(processHead)} && (${openState}) === ${open}`),
        `${platform} ${open ? '展开' : '收起'}过程`,
      )
    await expanded(false)
    if (baseline) {
      assert.equal(await has(first), false)
      await click(processHead)
      await until(() => evaluate(`!!${action(group)}`), `${platform} 步骤组`)
      await click(group)
      await until(() => has(mobile ? last : first), `${platform} 展开后才看到思考`)
      assert.equal(await has(mobile ? first : last), false, '旧版单行只展示一段')
    } else {
      await until(() => has(last), `${platform} 收起时直接显示第二段`)
      const rows = () =>
        evaluate(`[...document.querySelectorAll(${JSON.stringify(body)})]
        .map(e=>({text:e.innerText, lines:e.getBoundingClientRect().height, style:getComputedStyle(e).fontStyle}))`)
      const thoughts = (await rows()).filter(
        ({ text }) => text.includes(first) || text.includes(last),
      )
      assert.ok(thoughts.some(({ text }) => text.includes(first)))
      assert.ok(
        thoughts.some(
          ({ text, lines, style }) => text.includes(last) && lines > 18 && style === 'normal',
        ),
      )
      assert.ok(await has('类型检查已经通过。'), '第二条思考也直接可见')
      await click(processHead)
      await expanded(true)
      assert.ok(await has(last), '展开过程仍显示全文')
      await click(processHead)
      await expanded(false)
      assert.ok(await has(last), '再次收起过程仍显示全文')
    }
    const shot = await cdp.call('Page.captureScreenshot', { format: 'png' })
    writeFileSync(
      join(artifacts, `${platform}-${baseline ? 'before' : 'after'}.png`),
      Buffer.from(shot.data, 'base64'),
    )
    console.log(`${platform} agy 思考：${baseline ? '旧版折叠及截断复现' : '过程收起仍显示全文'}`)
  }
  assert.deepEqual(errors, [])
} finally {
  cdp?.close()
  const stopped = new Promise((resolve) => child.once('exit', resolve))
  child.kill('SIGKILL')
  await stopped
  await vite.close()
  rmSync(work, { recursive: true, force: true })
}
