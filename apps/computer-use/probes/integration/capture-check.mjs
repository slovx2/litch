// 只观察本轮自有 AppKit 夹具；--popup 加验无标题对话框的坐标与键盘输入。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import {
  MacLauncher,
  PROBE_IDENTITY,
  probeAppPath,
} from '../../.artifacts/integration/remote-driver.mjs'
import { acquireProbeBuildLock } from './shared-probe.mjs'

const output = process.argv[2]
const popup = process.argv.includes('--popup')
assert(output && !existsSync(output), '需要新的验收记录目录')
const out = resolve(output)
mkdirSync(out, { recursive: true })
const cu = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const root = mkdtempSync('/tmp/litch-cu-capture-')
for (const name of ['home', 'codex']) mkdirSync(join(root, name))
const env = { HOME: join(root, 'home'), CODEX_HOME: join(root, 'codex') }
const bundle = join(out, 'Litch Capture Fixture.app')
const app = 'io.github.slovx2.litch.capture-fixture'
mkdirSync(join(bundle, 'Contents/MacOS'), { recursive: true })
writeFileSync(
  join(bundle, 'Contents/Info.plist'),
  `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${app}</string>
<key>CFBundleExecutable</key><string>Fixture</string><key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleName</key><string>Litch Capture Fixture</string><key>LSUIElement</key><true/></dict></plist>`,
)
execFileSync(
  'swiftc',
  [
    join(cu, 'probes/background/Fixture.swift'),
    '-o',
    join(bundle, 'Contents/MacOS/Fixture'),
    '-framework',
    'AppKit',
  ],
  { env: { ...process.env, ...env } },
)
execFileSync('codesign', ['--force', '--sign', '-', bundle])
const appPath = probeAppPath()
const launcher = new MacLauncher({
  identity: PROBE_IDENTITY,
  appPath,
  directory: join(root, 'helper'),
  version: null,
  async launch(path, keys) {
    execFileSync('open', [
      '-n',
      '-g',
      '-a',
      path,
      ...Object.entries({
        ...keys,
        ...env,
        ...(!popup && { LITCH_CU_PROBE_NO_PRIVATE: '1' }),
      }).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
    ])
  },
})
const report = {
  root,
  appPath,
  startedAt: new Date().toISOString(),
  success: false,
  blocked: false,
  foreground: [],
}
const controller = new AbortController()
let client, fixturePid, monitor, fixture
try {
  client = await launcher.establish('zh-CN', console.log)
  report.hello = client.hello
  assert.equal(client.hello.bundlePath, appPath)
  let unexpectedRelease
  try {
    unexpectedRelease = await acquireProbeBuildLock(appPath)
    assert.fail('运行中的原生探针必须阻止重建')
  } catch (error) {
    assert.match(error.message, /探针正在运行或构建中/)
    report.runningBuildBlocked = true
  } finally {
    await unexpectedRelease?.()
  }
  report.permissions = await client.request('permissions')
  assert(
    report.permissions.accessibility && report.permissions.screenRecording,
    '缺少既有系统权限；停止，不请求授权',
  )
  const audit = () => {
    try {
      const row = JSON.parse(readFileSync(join(root, 'helper/foreground.json'), 'utf8'))
      if (report.foreground.at(-1)?.frontBundle !== row.frontBundle) report.foreground.push(row)
      if (
        [
          'com.apple.loginwindow',
          'com.apple.SecurityAgent',
          'com.apple.UserNotificationCenter',
        ].includes(row.frontBundle)
      ) {
        report.blocked = true
        controller.abort()
        clearInterval(monitor)
      }
    } catch {}
  }
  audit()
  assert.equal(report.blocked, false, '已有系统确认在前台，停止验收')
  monitor = setInterval(audit, 50)
  execFileSync('open', [
    '-n',
    '-g',
    '-a',
    bundle,
    ...Object.entries(env).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
    '--args',
    '--directory',
    join(root, 'fixture'),
    '--role',
    popup ? 'popup' : 'capture',
  ])
  const fixtureState = () => JSON.parse(readFileSync(join(root, 'fixture/state.json'), 'utf8'))
  for (let i = 0; i < 100 && !report.blocked; i++) {
    try {
      fixture = fixtureState()
      fixturePid = fixture.pid
      if (!popup || fixture.visibleWindowLayers.length >= 3) break
    } catch {}
    await delay(50)
  }
  assert(fixturePid && !report.blocked, '自有夹具未就绪或已出现系统确认')
  if (popup) {
    report.fixture = { ...fixture.popup, visibleWindowLayers: fixture.visibleWindowLayers }
    assert.equal(fixture.popup.title, '')
    assert(
      fixture.visibleWindowLayers.includes(3) &&
        fixture.visibleWindowLayers.filter((layer) => layer === 0).length >= 2,
    )
  }
  const params = { session: 'capture-check', app, turnId: 'capture-check', targetPid: fixturePid }
  const state = await client.request(
    'getAppState',
    { ...params, actionId: 'capture-once' },
    15000,
    controller.signal,
  )
  if (!state.screenshot?.data) report.observation = state
  assert(state.screenshot?.data, '必须返回实际截图')
  writeFileSync(join(out, 'fixture.jpg'), Buffer.from(state.screenshot.data, 'base64'))
  report.capture = {
    width: state.screenshot.width,
    height: state.screenshot.height,
    window: state.window,
  }
  // 系统确认可能晚于截图结果出现；先等审计，避免在确认窗口出来时开始动作。
  for (let i = 0; i < 30 && !report.blocked; i++) await delay(50)
  if (popup && !report.blocked) {
    const { frame, point, id } = fixture.popup
    assert.equal(state.window.id, id, '截图必须来自同一进程的无标题对话框')
    assert.match(state.text, /弹窗计数按钮/)
    const x = ((point.x - frame.x) / frame.width) * state.screenshot.width
    const y = ((point.y - frame.y) / frame.height) * state.screenshot.height
    await client.request(
      'click',
      { ...params, actionId: 'popup-click', x, y },
      15000,
      controller.signal,
    )
    const clicked = fixtureState()
    report.clicks = { popup: clicked.popup.clicks, main: clicked.clicks }
    assert.deepEqual(report.clicks, { popup: 1, main: 0 })

    const action = (method, args) =>
      client.request(
        method,
        { ...params, ...args, actionId: `popup-${method}` },
        15000,
        controller.signal,
      )
    const command = async (name) => {
      writeFileSync(join(root, 'fixture/command.json'), JSON.stringify({ id: name, action: name }))
      for (let i = 0; i < 40; i++) {
        const state = fixtureState()
        if (state.commandID === name) return state.popup
        await delay(50)
      }
      assert.fail(`夹具未响应：${name}`)
    }
    await command('focusPopupText')
    await action('typeText', { text: '测试@' })
    const typed = fixtureState().popup
    assert.equal(typed.text, '测试@')
    assert.equal(typed.suggestions, false, 'Unicode @ 不应被误作物理快捷键')
    await action('pressKey', { key: 'shift+2' })
    const pressed = fixtureState().popup
    report.keyboard = { unicode: typed, physical: pressed }
    assert.equal(pressed.suggestions, true, '实际键码应展开自有候选浮层')
    const suggestions = await action('getAppState', { full: true })
    assert(pressed.suggestionWindowId > 0, '候选浮层必须有窗口号')
    assert.equal(suggestions.window?.id, pressed.suggestionWindowId, '非激活候选浮层必须能独立截图')
    writeFileSync(join(out, 'suggestions.jpg'), Buffer.from(suggestions.screenshot.data, 'base64'))
    await action('click', {
      x: suggestions.screenshot.width / 2,
      y: suggestions.screenshot.height / 2,
    })
    assert.equal(fixtureState().popup.suggestionClicks, 1, '截图坐标必须实际选中候选项')
    const marked = await command('startPopupComposition')
    assert.equal(marked.marked, true)
    assert.equal((await command('finishPopupComposition')).marked, false)
    report.keyboard = {
      unicode: typed,
      physical: pressed,
      marked: marked.marked,
      capturedSuggestions: suggestions.window.id,
      suggestionClicks: 1,
    }

    await command('closePopup')
    await assert.rejects(action('click', { x, y }), /window changed/i)
    assert.equal(fixtureState().clicks, 0, '旧截图坐标不得点击另一个窗口')
  }
  report.success = !report.blocked
} catch (error) {
  report.error = error.message
  process.exitCode = 1
} finally {
  clearInterval(monitor)
  if (fixturePid) {
    try {
      process.kill(fixturePid, 'SIGTERM')
    } catch {}
  }
  await client?.request('shutdown').catch(() => {})
  client?.close()
  await launcher.afterShutdown()
  report.finishedAt = new Date().toISOString()
  if (report.blocked) process.exitCode = 1
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
}
