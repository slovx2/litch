// S1 隔离浏览器验收。自动启动回环 Vite，只控制自己创建的 headless CFT。
// 用法：npm run client:check:search；也可用 LITCH_SEARCH_UI 指向已启动的回环夹具。
// LITCH_SEARCH_CPU=4 在渲染进程中降速；输入响应仅报告冷值和预热后 11 次样本的 p90，不作门禁。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { withChromiumTestArgs } from '../third_party/litch-automation/scripts/chromium-test-args.mjs'
import { checkAnswerReply } from './check-answer-reply.mjs'
import { checkSearchR3 } from './check-search-r3.mjs'
import { checkSearchReview } from './check-search-review.mjs'
import { Cdp, until } from './chrome-m0/cdp.mjs'
import { INPUT_SAMPLES, inputMetrics } from './search-input-metrics.mjs'
import { installSearchTrace } from './search-trace.mjs'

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
if (!binary?.includes('for Testing')) throw new Error('需要隔离 Chrome for Testing')
let base = process.env.LITCH_SEARCH_UI
if (base && !/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error('只接受回环夹具')
const work = mkdtempSync(join(tmpdir(), 'litch-search-ui-'))
const outputBase = resolve('.local/search-ui')
const output = join(outputBase, `${Date.now()}-${process.pid}`)
mkdirSync(output, { recursive: true })
const cpuRate = Number(process.env.LITCH_SEARCH_CPU ?? 1)
const report = { checks: [], success: false, work, output, cpuRate }
let vite
if (!base) {
  const reserve = createServer()
  await new Promise((resolve) => reserve.listen(0, '127.0.0.1', resolve))
  const port = reserve.address().port
  await new Promise((resolve) => reserve.close(resolve))
  base = `http://127.0.0.1:${port}`
  vite = spawn(
    process.execPath,
    [
      resolve('packages/ui/node_modules/vite/bin/vite.js'),
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
    ],
    {
      cwd: resolve('packages/ui'),
      env: { PATH: process.env.PATH, HOME: work, CODEX_HOME: join(work, 'codex') },
      stdio: 'ignore',
    },
  )
}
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
    stdio: ['ignore', 'ignore', 'pipe'],
  },
)
let cdp
let log = ''
const errors = []
const consoleErrors = []
child.stderr.on('data', (data) => {
  log += data.toString()
})
try {
  await until(async () => (await fetch(`${base}/test/search-fixture.html`)).ok, '回环界面服务')
  const port = await until(
    () => Number(readFileSync(join(work, 'profile/DevToolsActivePort'), 'utf8').split('\n')[0]),
    '浏览器端口',
  )
  assert.ok(
    execFileSync('ps', ['-p', String(child.pid), '-o', 'command='], { encoding: 'utf8' }).includes(
      `${work}/profile`,
    ),
  )
  // 调试端口先就绪，初始页面可能还没建好；不能把端口文件当成页面就绪信号。
  const page = await until(async () => {
    const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    return tabs.find((tab) => tab.type === 'page')?.webSocketDebuggerUrl
  }, '浏览器页面')
  cdp = await Cdp.connect(page)
  await cdp.call('Runtime.enable')
  await cdp.call('Emulation.setCPUThrottlingRate', { rate: cpuRate })
  // 用英文浏览器复查 CI 的语言差异，避免本机中文环境掩盖夹具漏设语言。
  await cdp.call('Emulation.setUserAgentOverride', {
    userAgent: (await cdp.call('Browser.getVersion')).userAgent,
    acceptLanguage: 'en-US,en',
  })
  await cdp.call('Page.enable')
  await cdp.call('Page.addScriptToEvaluateOnNewDocument', {
    source: `(${installSearchTrace.toString()})()`,
  })
  cdp.listeners.add((message) => {
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      consoleErrors.push(message.params.args.map((arg) => arg.description ?? arg.value).join(' '))
      if (consoleErrors.length > 20) consoleErrors.shift()
    }
    if (message.method === 'Runtime.exceptionThrown')
      errors.push(
        message.params.exceptionDetails.text +
          ': ' +
          message.params.exceptionDetails.exception?.description,
      )
  })
  const evaluate = async (expression) => {
    const r = await cdp.call('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (r.exceptionDetails)
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }
  // 后续文案与按钮断言使用中文，必须与浏览器的默认语言解耦。
  await cdp.call('Page.navigate', { url: `${base}/test/search-fixture.html?lang=zh-CN` })
  await until(() => evaluate(`!!document.querySelector('.search-entry')`), '对话入口')
  assert.equal(await evaluate('navigator.language'), 'en-US')
  assert.equal(await evaluate('window.__litchLook.get().lang'), 'zh-CN')
  report.checks.push({ name: '英文浏览器下夹具固定中文' })
  await evaluate(`document.querySelector('.search-entry').click()`)
  await until(() => evaluate(`!!document.querySelector('.search-bar input')`), '搜索框')
  const before = await evaluate(
    `({turns:document.querySelectorAll('.turn').length,early:!!document.querySelector('[data-search-turn="t0"]')})`,
  )
  assert.equal(before.early, false)
  report.checks.push({ name: '早期命中尚未挂载', ...before })
  const query = async (text, record = true) => {
    report.pendingQuery = { text, startedAt: Date.now() }
    const frameMs = await evaluate(
      `new Promise(resolve=>{const start=performance.now();const input=document.querySelector('.search-bar input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(text)});input.dispatchEvent(new Event('input',{bubbles:true}));requestAnimationFrame(()=>resolve(performance.now()-start));})`,
    )
    await until(
      () =>
        evaluate(
          `!document.querySelector('.search-count').textContent.includes('正在') && !!CSS.highlights.get('litch-find-current')?.size`,
        ),
      `查询 ${text}`,
    )
    const result = await evaluate(
      `(()=>{const range=[...CSS.highlights.get('litch-find-current')][0];const rect=range.getBoundingClientRect();const bar=document.querySelector('.search-float').getBoundingClientRect();return {text:range.toString(),count:document.querySelector('.search-count').textContent,visible:rect.bottom>0&&rect.top<innerHeight,covered:rect.right>bar.left&&rect.left<bar.right&&rect.bottom>bar.top&&rect.top<bar.bottom,where:[Math.round(rect.left),Math.round(rect.top),Math.round(bar.left),Math.round(bar.top),Math.round(bar.right),Math.round(bar.bottom),document.querySelector('.search-float').textContent],mounted:document.querySelectorAll('.turn').length};})()`,
    )
    if (record) report.checks.push({ name: text, frameMs, ...result })
    assert.ok(result.visible, `${text} 不在视口`)
    // 查找条浮在右上角：当前命中不能被它盖住
    assert.equal(result.covered, false, `${text} 被查找条盖住：${JSON.stringify(result.where)}`)
    assert.equal(
      result.text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' '),
      text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' '),
      '高亮须属于当前查询',
    )
    delete report.pendingQuery
    return { ...result, frameMs }
  }
  assert.equal((await query('跨节点匹配')).text, '跨节点匹配')
  // 查找条是右上角浮着的紧凑一条：不占一行、不推内容，靠右，输入框约 240
  const bar = await evaluate(
    `(()=>{const host=document.querySelector('.search-bar').getBoundingClientRect();const f=document.querySelector('.search-float').getBoundingClientRect();const s=document.querySelector('.tr-scroll').getBoundingClientRect();const i=document.querySelector('.search-float input').getBoundingClientRect();return {host:host.height,width:f.width,input:i.width,right:Math.round(s.right-f.right),top:Math.round(f.top-s.top)}})()`,
  )
  report.checks.push({ name: '查找条浮在右上角', ...bar })
  assert.equal(bar.host, 0, '查找条仍占一行高度')
  assert.ok(bar.width <= 480 && bar.input <= 260, `查找条不紧凑：${JSON.stringify(bar)}`)
  assert.ok(
    bar.right >= 0 && bar.right <= 48 && bar.top >= 0 && bar.top <= 16,
    `查找条不在右上角：${JSON.stringify(bar)}`,
  )
  await query('ThoughtNeedle')
  await query('ProcessNeedle')
  await query('CodeNeedle')
  await query('ｃｏｄｅｎｅｅｄｌｅ')
  await query('最早中文')
  await query('👩‍💻')
  await query('i̇stanbul')
  await query('PlanNeedle')
  await query('QuestionNeedle')
  await query('AnswerNeedle')
  await query('OptionNeedle')
  await query('CommentNeedle')
  await query('QuoteNeedle')
  // 冷路径的单次值留在上面的语义报告中。热路径先预热一轮，再逐查询采样，不能把不同
  // 查询混在一起稀释慢项；每次都切到不同文本，并照常验证当前高亮与视口。
  const inputQueries = [
    '跨节点匹配',
    'ThoughtNeedle',
    'ProcessNeedle',
    'CodeNeedle',
    'ｃｏｄｅｎｅｅｄｌｅ',
    '最早中文',
    '👩‍💻',
    'i̇stanbul',
    'PlanNeedle',
    'QuestionNeedle',
    'AnswerNeedle',
    'OptionNeedle',
    'CommentNeedle',
    'QuoteNeedle',
    '容量文本',
  ]
  const samples = new Map(inputQueries.map((text) => [text, []]))
  for (let round = 0; round <= INPUT_SAMPLES; round++)
    for (const text of inputQueries) {
      const { frameMs } = await query(text, false)
      if (round > 0) samples.get(text).push(frameMs)
    }
  report.inputPerformance = Object.fromEntries(
    [...samples].map(([text, values]) => [text, inputMetrics(values)]),
  )
  // 共享 runner 上的等待帧时间不能稳定代表产品计算耗时；计时仅记录，功能断言继续拦截。
  await evaluate(
    `(()=>{const input=document.querySelector('.search-bar input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'ToolNeedle');input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  )
  await until(
    () => evaluate(`document.querySelector('.search-count').textContent.includes('未找到')`),
    '排除工具',
  )
  report.checks.push({ name: '工具不参与搜索' })
  await evaluate(`window.searchFixture.append(' StreamingNeedle')`)
  await query('StreamingNeedle')
  await evaluate(`window.searchFixture.replaceFirst('ReplacementNeedle')`)
  await query('ReplacementNeedle')
  await evaluate(`window.searchFixture.pulse()`)
  await query('PulseNeedle')
  await evaluate(`window.searchFixture.ask()`)
  await query('PendingNeedle')
  await query('PendingOptionNeedle')
  await evaluate(`window.searchFixture.answer()`)
  await query('AnsweredAsyncNeedle')
  await evaluate(`window.searchFixture.append(' DuplicateNeedle DuplicateNeedle')`)
  await query('DuplicateNeedle')
  await evaluate(
    `document.querySelector('.search-bar button[aria-label="下一处（Enter）"]').click()`,
  )
  await until(
    () => evaluate(`document.querySelector('.search-count').textContent==='2 / 2'`),
    '下一处',
  )
  await evaluate(
    `document.querySelector('.search-bar input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true}))`,
  )
  await until(
    () => evaluate(`document.querySelector('.search-count').textContent==='1 / 2'`),
    'Shift+Enter 上一处',
  )
  report.checks.push({ name: '命中上下跳转' })
  // 搜索 Worker 正在处理一万条目时，主线程仍可响应输入与下一帧。
  const inputMs = await evaluate(
    `new Promise(resolve=>{const start=performance.now();const input=document.querySelector('.search-bar input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'容量文本');input.dispatchEvent(new Event('input',{bubbles:true}));requestAnimationFrame(()=>resolve(performance.now()-start));})`,
  )
  // 一万条目场景与其他查询一样只记录计时；当前高亮和可见性仍由 query 验证。
  report.checks.push({ name: '10000 条目输入到下一帧', ms: inputMs })
  await query('ThoughtNeedle')
  await evaluate(
    `document.querySelector('.search-bar input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`,
  )
  await until(
    () =>
      evaluate(
        `!document.querySelector('.search-bar') && !CSS.highlights.has('litch-find-current')`,
      ),
    'Esc 关闭并清除高亮',
  )
  assert.equal(
    await evaluate(`!!document.querySelector('[data-search-item="t0:thought"] .item-detail')`),
    false,
  )
  report.checks.push({ name: '退出恢复思考折叠' })
  const modifier = (await evaluate('/mac/i.test(navigator.platform)')) ? 'metaKey' : 'ctrlKey'
  await evaluate(
    `document.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyF',key:'f',${modifier}:true,bubbles:true}))`,
  )
  await until(() => evaluate(`!!document.querySelector('.search-bar input')`), 'Ctrl+F')
  await evaluate(
    `document.querySelector('.search-bar input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));document.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyF',key:'f',${modifier}:true,shiftKey:true,bubbles:true}))`,
  )
  await until(() => evaluate(`!!document.querySelector('.search-dialog[open]')`), '全局搜索')
  await evaluate(
    `(()=>{const input=document.querySelector('.search-dialog input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'rust');input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  )
  await until(
    () => evaluate(`document.querySelector('.search-results')?.textContent.includes('已归档')`),
    '默认包含归档标题',
  )
  report.checks.push({
    name: '跨设备全局入口与归档标题',
    status: await evaluate(`document.querySelector('.search-coverage').textContent`),
  })
  // 重新读取是标题行里关闭按钮左边的图标，悬停写明；设备状态在结果后面，不在输入框下面占一行
  const titles = await evaluate(
    `(()=>{const d=document.querySelector('.search-dialog');const r=d.querySelector('.modal-head .search-refresh');const close=r?.nextElementSibling;const cov=d.querySelector('.search-coverage');const res=d.querySelector('.search-results');return {icon:!!r?.querySelector('svg')&&r.textContent.trim()==='',title:r?.title,label:r?.getAttribute('aria-label'),beforeClose:close?.getAttribute('aria-label')?.startsWith('关闭'),after:!!cov&&!!(res.compareDocumentPosition(cov)&Node.DOCUMENT_POSITION_FOLLOWING)}})()`,
  )
  report.checks.push({ name: '全局搜索标题行与设备状态', ...titles })
  assert.deepEqual(titles, {
    icon: true,
    title: '重新读取会话列表',
    label: '重新读取会话列表',
    beforeClose: true,
    after: true,
  })
  await evaluate(`window.__litchLook?.set({skin:'standard',theme:'light'})`)
  await cdp
    .call('Page.captureScreenshot', { format: 'png' })
    .then((r) => writeFileSync(join(output, 'titles.png'), Buffer.from(r.data, 'base64')))
  await checkSearchReview({ cdp, evaluate, query, report, output, base })
  await checkSearchR3({ cdp, evaluate, query, report, output, base })
  await checkAnswerReply({ cdp, evaluate, query, report, base })
  assert.deepEqual(errors, [])
  report.success = true
} catch (error) {
  report.error = String(error)
  report.browserErrors = errors
  report.consoleErrors = consoleErrors
  if (cdp) {
    report.debug = await cdp.call('Runtime.evaluate', {
      expression: `(()=>{const s=document.querySelector('.tr-scroll');const r=[...(CSS.highlights.get('litch-find-current')??[])][0];return {trace:window.__litchSearchTrace,visibility:document.visibilityState,focus:document.hasFocus(),url:location.href,ready:document.readyState,language:document.documentElement.lang,browserLanguage:navigator.language,query:document.querySelector('.search-bar input')?.value,scroll:s?{top:s.scrollTop,height:s.clientHeight,total:s.scrollHeight}:null,rect:r?.getBoundingClientRect().toJSON(),body:document.body.getBoundingClientRect().toJSON(),html:document.querySelector('.search-bar')?.textContent}})()`,
      returnByValue: true,
    })
    const shot = await cdp.call('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(output, 'failure.png'), Buffer.from(shot.data, 'base64'))
  }
  // CI 不一定上传报告文件，失败日志也要保留实际语言、查询和界面状态。
  console.error(
    'LITCH_SEARCH_FAILURE',
    JSON.stringify({
      error: report.error,
      pendingQuery: report.pendingQuery,
      browserErrors: errors,
      consoleErrors,
      debug: report.debug,
    }),
  )
  throw error
} finally {
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2))
  writeFileSync(join(outputBase, 'report.json'), JSON.stringify(report, null, 2))
  writeFileSync(join(output, 'browser.log'), log)
  cdp?.close()
  child.kill('SIGTERM')
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ])
  if (child.exitCode === null) child.kill('SIGKILL')
  vite?.kill('SIGTERM')
  if (report.success) rmSync(work, { recursive: true, force: true })
  // 失败时保留仅含假会话的隔离 profile 便于诊断，不触碰用户浏览器。
}
console.log(JSON.stringify(report, null, 2))
