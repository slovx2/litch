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
    const urlFor = (query) =>
      mobile
        ? new URL(`/?app=1&scene=collapsed-turn&harness=agy&lang=zh-CN${query}`, mobileUrl).href
        : `${base}test/message-phase-fixture.html?lang=zh-CN&scenario=agy${query}`
    await cdp.call('Emulation.setDeviceMetricsOverride', {
      width: mobile ? 412 : 900,
      height: 850,
      deviceScaleFactor: 1,
      mobile: false,
    })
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

    // 1. 默认开关关闭：思考不按正文显示，回合结束收起，展开步骤组才见常规单行思考。
    await cdp.call('Page.navigate', { url: urlFor('') })
    try {
      await until(
        () => evaluate('document.body.innerText.includes("检查完成，可以准备发布。")'),
        `${platform} 默认关闭`,
        60_000,
      )
    } catch (error) {
      console.error(await evaluate('document.body.innerText.slice(0, 1000)'), errors)
      throw error
    }
    await expanded(false)
    assert.equal(await has(first), false, `${platform} 默认关闭时思考不露在外面`)
    await click(processHead)
    await expanded(true)
    await until(() => evaluate(`!!${action(group)}`), `${platform} 步骤组`)
    await click(group)
    await until(() => has(mobile ? last : first), `${platform} 展开步骤组后看到单行思考`)
    assert.equal(await has(mobile ? first : last), false, `${platform} 关闭时按常规单行思考展示`)
    const offShot = await cdp.call('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(artifacts, `${platform}-agy-off.png`), Buffer.from(offShot.data, 'base64'))

    if (baseline) {
      console.log(`${platform} agy 思考：默认关闭常规折叠验证通过`)
      continue
    }

    // 2. 开启开关：回合进行中展开按正文输出完整思考，回合结束后自动收起，点击过程摘要可手动展开。
    await cdp.call('Page.navigate', { url: urlFor('&running=1&thoughtProse=1') })
    await until(
      () =>
        evaluate('!!window.phaseFixture && document.body.innerText.includes("类型检查已经通过。")'),
      `${platform} 开启开关运行中显示完整思考`,
      60_000,
    )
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
    const liveShot = await cdp.call('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(artifacts, `${platform}-agy-live.png`), Buffer.from(liveShot.data, 'base64'))

    // 回合结束：必须自动收起过程，不再露出思考正文。
    await evaluate('window.phaseFixture.finish()')
    await expanded(false)
    await until(
      async () => !(await has(first)) && !(await has(last)),
      `${platform} 回合结束自动收起思考`,
    )
    assert.equal(await has('类型检查已经通过。'), false, `${platform} 第二条思考随过程收起`)
    const foldedShot = await cdp.call('Page.captureScreenshot', { format: 'png' })
    writeFileSync(
      join(artifacts, `${platform}-agy-folded.png`),
      Buffer.from(foldedShot.data, 'base64'),
    )

    // 手动展开过程：完整思考正文可见；再次点击收起：再次隐藏。
    await click(processHead)
    await expanded(true)
    await until(() => has(last), `${platform} 手动展开后看到完整思考`)
    assert.ok(await has(first), `${platform} 手动展开后第一段可见`)
    assert.ok(await has('类型检查已经通过。'), `${platform} 手动展开后第二条思考可见`)
    await click(processHead)
    await expanded(false)
    await until(async () => !(await has(last)), `${platform} 再次收起隐藏思考`)
    console.log(`${platform} agy 思考：默认关闭、开启进行中正文、回合结束自动收起与手动开合均通过`)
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
