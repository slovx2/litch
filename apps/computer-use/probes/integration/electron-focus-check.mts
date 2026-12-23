// 仅操作本仓库自有无副作用的后台 Electron 测试窗口，全程不抢焦点、不激活测试窗口。
// 使用 focus-watch.swift（NSWorkspace 激活通知 + 5ms 轮询）统计前台切换次数、光标位移与真实控件变化。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { MacLauncher } from '../../../../third_party/litch-automation/packages/computer-use/src/launcher-mac.mjs'
import { withChromiumTestArgs } from '../../../../third_party/litch-automation/scripts/chromium-test-args.mjs'
import { PROBE_IDENTITY } from './identity.mjs'
import { probeAppPath } from './shared-probe.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const cu = resolve(here, '../..')
const resultPath = process.argv[2]
if (!resultPath) throw new Error('需要结果 JSON 的绝对路径')
const noPrivate = process.env.LITCH_CU_PROBE_NO_PRIVATE === '1'
const root = mkdtempSync('/tmp/litch-cu-electron-focus-')
const report: any[] = []
const children: number[] = []
const watchEvents: any[] = []
let client: any
let watcher: ReturnType<typeof spawn> | undefined

const readState = () => JSON.parse(readFileSync(join(root, 'electron', 'state.json'), 'utf8'))
async function until(fn: () => any, timeout = 12000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try {
      const value = fn()
      if (value) return value
    } catch {}
    await delay(40)
  }
  throw new Error('等待 Electron 夹具超时')
}
async function fixtureCommand(action: string) {
  const id = randomUUID()
  writeFileSync(join(root, 'electron', 'command.json'), JSON.stringify({ id, action }))
  if (action !== 'quit') await until(() => readState().lastCommandId === id, 5000)
  await delay(100)
}

try {
  for (const name of ['home', 'codex', 'electron', 'helper']) mkdirSync(join(root, name))
  const watcherBinary = join(root, 'focus-watch')
  execFileSync('swiftc', [join(here, 'focus-watch.swift'), '-o', watcherBinary])
  watcher = spawn(watcherBinary, [], { stdio: ['pipe', 'pipe', 'inherit'] })
  let watchBuf = ''
  watcher.stdout?.on('data', (chunk) => {
    watchBuf += chunk
    const lines = watchBuf.split('\n')
    watchBuf = lines.pop() ?? ''
    for (const line of lines) {
      if (line.trim()) watchEvents.push({ ...JSON.parse(line), time: performance.now() })
    }
  })
  await until(() => watchEvents.length > 0)

  const env = { ...process.env, HOME: `${root}/home`, CODEX_HOME: `${root}/codex` }
  delete env.ELECTRON_RUN_AS_NODE
  const electronBin = join(
    cu,
    '../desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron',
  )
  const electronProc = spawn(
    electronBin,
    withChromiumTestArgs([
      join(here, 'electron-fixture.cjs'),
      '--directory',
      join(root, 'electron'),
    ]),
    { env, stdio: 'ignore' },
  )
  if (electronProc.pid) children.push(electronProc.pid)
  const initialFixture = await until(() => {
    const s = readState()
    return s.pid && s.windowId && s.points?.['btn-top'] ? s : null
  })
  const targetPid = initialFixture.pid as number

  const launcher = new MacLauncher({
    identity: PROBE_IDENTITY,
    appPath: probeAppPath(),
    directory: join(root, 'helper'),
    version: null,
    async launch(path, launchEnv) {
      execFileSync('open', [
        '-n',
        '-g',
        ...Object.entries({
          ...launchEnv,
          HOME: `${root}/home`,
          CODEX_HOME: `${root}/codex`,
          LITCH_CU_PROBE_NO_PRIVATE: noPrivate ? '1' : '0',
        }).flatMap(([k, v]) => ['--env', `${k}=${v}`]),
        path,
      ])
    },
  })
  client = await launcher.establish('zh-CN', () => {})
  const permissions = await client.request('permissions')
  assert.equal(permissions.accessibility, true, '探针缺少辅助功能权限')
  assert.equal(permissions.screenRecording, true, '探针缺少录屏权限')
  await delay(800)
  const capability = await client.request('backgroundCapabilities')
  report.push({
    meta: {
      electron: initialFixture.electron,
      chromium: initialFixture.chromium,
      titleBarStyle: initialFixture.titleBarStyle,
      targetPid,
      noPrivate,
      permissions,
      capability,
    },
  })
  if (noPrivate) {
    assert.equal(capability.mouse, 'unavailable')
    assert.equal(capability.syntheticFocus, 'unavailable')
  } else {
    assert.equal(capability.mouse, 'available')
    assert.equal(capability.syntheticFocus, 'available')
  }

  const base = { session: 'electron-bg-matrix', turnId: 'turn-1', app: 'com.github.Electron' }
  const call = (method: string, params: any = {}) =>
    client.request(method, { ...base, actionId: randomUUID(), ...params }, 15000)

  async function measured(name: string, action: () => Promise<any>) {
    const startIdx = watchEvents.length
    const startSnap = watchEvents.at(-1)
    const initialFront = startSnap.pid
    const initialCursor = { x: startSnap.x, y: startSnap.y }
    const before = readState()
    let result: any
    let error: string | undefined
    try {
      result = await action()
    } catch (e) {
      error = String(e)
    }
    await delay(120)
    const changes = watchEvents.slice(startIdx)
    const targetActivations = changes.filter((e) => e.pid === targetPid)
    const frontSwitches = changes.filter((e) => e.pid !== initialFront).length
    const maxCursorDist = changes.reduce(
      (max, e) => Math.max(max, Math.hypot(e.x - initialCursor.x, e.y - initialCursor.y)),
      0,
    )
    const after = readState()
    const row = {
      name,
      error,
      usedForegroundNote:
        typeof result?.text === 'string' && result.text.includes('briefly used the foreground'),
      targetActivations: targetActivations.length,
      frontSwitches,
      maxCursorDist: Number(maxCursorDist.toFixed(2)),
      cornerTrap: after.counts?.['corner-trap-down'] ?? 0,
      beforeCounts: before.counts,
      afterCounts: after.counts,
      checked: after.checked,
      text: after.text,
      scrollY: after.scrollY,
      menuOpen: after.menuOpen,
      lastMod: after.lastMod,
      isFocused: after.isFocused,
    }
    report.push(row)
    console.log(
      JSON.stringify({
        name,
        error,
        targetActivations: row.targetActivations,
        maxCursorDist: row.maxCursorDist,
        usedFG: row.usedForegroundNote,
      }),
    )
    assert.equal(error, undefined, `${name} 失败: ${error}`)
    assert.equal(row.usedForegroundNote, false, `${name} 不应切前台`)
    assert.equal(row.targetActivations, 0, `${name} 导致 Electron 切到前台`)
    assert.equal(row.cornerTrap, 0, `${name} 误触窗口左上角 (0,0) 陷阱`)
    return { result, after, row }
  }

  let shot: any
  await measured('get_app_state', async () => {
    shot = await call('getAppState')
    return shot
  })
  const tree = shot.text as string
  const findIndex = (needle: string) => {
    const line = tree.split('\n').find((l) => l.includes(needle))
    return Number(line?.match(/\[(\d+)\]/)?.[1])
  }
  const shotPoint = (key: string) => {
    const s = readState()
    const p = s.points[key]
    return {
      x: ((p.x - s.frame.x) * shot.screenshot.width) / s.frame.width,
      y: ((p.y - s.frame.y) * shot.screenshot.height) / s.frame.height,
    }
  }

  const btnTopIdx = findIndex('顶部按钮')
  const linkTopIdx = findIndex('测试链接')
  const chkIdx = findIndex('复选开关')
  const txtIdx = findIndex('输入测试')
  assert.ok(
    btnTopIdx > 0 && linkTopIdx > 0 && chkIdx > 0 && txtIdx > 0,
    `未找到全部 AX 元素: ${tree}`,
  )

  // 1. 公开 AXPress 语义点击（无论私有鼠标是否可用都应 0 前台切换且不依赖合成激活）
  await fixtureCommand('reset')
  const rBtn = await measured('ax_click_button', () => call('click', { element: btnTopIdx }))
  assert.equal(rBtn.after.counts['btn-top'], 1)
  assert.equal(rBtn.after.isFocused, false)
  const rLink = await measured('ax_click_link', () => call('click', { element: linkTopIdx }))
  assert.equal(rLink.after.counts['link-top'], 1)
  assert.equal(rLink.after.isFocused, false)
  const rChk = await measured('ax_click_checkbox', () => call('click', { element: chkIdx }))
  assert.equal(rChk.after.checked, true)
  assert.equal(rChk.after.counts['chk-change'], 1)
  assert.equal(rChk.after.isFocused, false)

  if (!noPrivate) {
    // 2. 坐标单击（顶部、底部、非语义 div、canvas）
    await fixtureCommand('reset')
    const cTop = await measured('coord_click_top', () => call('click', shotPoint('btn-top')))
    assert.equal(cTop.after.counts['btn-top'], 1)
    const cBot = await measured('coord_click_bottom', () => call('click', shotPoint('btn-bottom')))
    assert.equal(cBot.after.counts['btn-bottom'], 1)
    const cDiv = await measured('coord_click_div', () => call('click', shotPoint('div-plain')))
    assert.equal(cDiv.after.counts['div-plain-click'], 1)
    assert.equal(cDiv.after.counts['div-plain-pdown'], 1)
    const cCanvas = await measured('coord_click_canvas', () => call('click', shotPoint('canvas')))
    assert.equal(cCanvas.after.counts['canvas-click'], 1)

    // 3. 连续两步下拉菜单（打开菜单 -> 点击选项，验证无中途 blur 关闭）
    await fixtureCommand('reset')
    const mOpen = await measured('coord_menu_open', () => call('click', shotPoint('btn-menu')))
    assert.equal(mOpen.after.menuOpen, true)
    const mOpt = await measured('coord_menu_option', () => call('click', shotPoint('menu-opt-1')))
    assert.equal(mOpt.after.counts['menu-opt-1'], 1)

    // 4. 双击、右击、修饰键点击
    await fixtureCommand('reset')
    const cDbl = await measured('coord_dblclick_canvas', () =>
      call('click', { ...shotPoint('canvas'), count: 2 }),
    )
    assert.equal(cDbl.after.counts['canvas-dblclick'], 1)
    assert.equal(cDbl.after.counts['canvas-click'], 2)
    const cRight = await measured('coord_rightclick_canvas', () =>
      call('click', { ...shotPoint('canvas'), button: 'right' }),
    )
    assert.equal(cRight.after.counts['canvas-rclick'], 1)
    const cMod = await measured('coord_shift_click', () =>
      call('click', { ...shotPoint('btn-mod'), modifiers: 'shift' }),
    )
    assert.equal(cMod.after.counts['btn-mod'], 1)
    assert.equal(cMod.after.lastMod?.shift, true)

    // 5. 元素聚焦打字（中英文，全后台不切前台）与后台滚动
    await fixtureCommand('reset')
    const rType = await measured('type_text_element', () =>
      call('typeText', { element: txtIdx, text: 'Hello中文' }),
    )
    assert.equal(rType.after.text, 'Hello中文')
    const rScroll = await measured('scroll_background', () =>
      call('scroll', { ...shotPoint('scroll-box'), direction: 'down', amount: 2 }),
    )
    assert.ok(rScroll.after.scrollY > 0)

    // 6. 连续 10 次坐标点击（核对 10/10 成功率、0 重复点击、0 前台切换）
    await fixtureCommand('reset')
    const rRapid = await measured('rapid_10x_clicks', async () => {
      let last: any
      for (let i = 0; i < 10; i++) last = await call('click', shotPoint('btn-top'))
      return last
    })
    assert.equal(rRapid.after.counts['btn-top'], 10)

    // 7. 回合结束后合成激活干净失活
    const rEnd = await measured('turn_ended_cleanup', () =>
      client.request('turnEnded', { session: base.session, turnId: base.turnId }),
    )
    assert.equal(rEnd.after.isFocused, false)
    assert.equal(rEnd.after.webFocused, false)

    // 8. 保留显式停止保护
    await client.request('getAppState', { ...base, turnId: 'turn-2', actionId: randomUUID() })
    await client.request('stopSession', { session: base.session })
    await assert.rejects(
      client.request('click', {
        ...base,
        turnId: 'turn-2',
        actionId: randomUUID(),
        element: btnTopIdx,
      }),
      /stopped/i,
    )
  }
} catch (error) {
  report.push({ fatal: String(error), root })
  process.exitCode = 1
} finally {
  if (client) {
    await client.request('shutdown').catch(() => {})
    client.close()
  }
  watcher?.stdin?.end()
  try {
    await fixtureCommand('quit')
  } catch {}
  await delay(150)
  for (const pid of children) {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {}
  }
  writeFileSync(resultPath, JSON.stringify({ root, report }, null, 2))
  console.log(resultPath)
}
