import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { InvocationContext, ToolInvocation } from '../../automation-contracts/src/runtime.mjs'
import { createComputerExecutor } from '../src/executor.mjs'
import {
  AppNotAllowedError,
  createComputerUse,
  type HelperRequester,
  isAppAllowed,
  normalizeAppIdentifier,
} from '../src/index.mjs'

test('appAllowlist 规范化与精确匹配边界：Bundle ID、进程名、路径、AUMID 与防伪造', () => {
  assert.equal(normalizeAppIdentifier('  Com.Apple.TextEdit  '), 'com.apple.textedit')
  assert.equal(
    normalizeAppIdentifier('C:\\Windows\\System32\\Notepad.EXE'),
    'c:/windows/system32/notepad.exe',
  )

  // macOS Bundle ID 严格匹配，拒绝伪造后缀/前缀
  assert.equal(isAppAllowed({ bundleId: 'com.apple.TextEdit' }, ['com.apple.textedit']), true)
  assert.equal(isAppAllowed({ bundleId: 'com.apple.TextEdit.evil' }, ['com.apple.TextEdit']), false)
  assert.equal(isAppAllowed({ bundleId: 'evil.com.apple.TextEdit' }, ['com.apple.TextEdit']), false)

  // 进程名 / .exe / .app 规范化匹配，拒绝子串伪造
  assert.equal(isAppAllowed({ exe: 'C:\\Windows\\System32\\notepad.exe' }, ['notepad']), true)
  assert.equal(isAppAllowed({ exe: 'C:\\Windows\\System32\\notepad.exe' }, ['Notepad.EXE']), true)
  assert.equal(
    isAppAllowed({ exe: 'C:\\Windows\\System32\\evil-notepad.exe' }, ['notepad.exe']),
    false,
  )
  assert.equal(isAppAllowed({ fileName: 'TextEdit', name: '文本编辑' }, ['TextEdit.app']), true)
  assert.equal(
    isAppAllowed({ fileName: 'TextEditHelper', name: 'TextEditHelper' }, ['TextEdit']),
    false,
  )

  // 完整路径规则必须全路径一致，不因同名 exe 放行其他目录
  assert.equal(
    isAppAllowed({ exe: 'C:\\Windows\\System32\\notepad.exe' }, [
      'C:\\Windows\\System32\\notepad.exe',
    ]),
    true,
  )
  assert.equal(
    isAppAllowed({ exe: 'C:\\Temp\\Evil\\notepad.exe' }, ['C:\\Windows\\System32\\notepad.exe']),
    false,
  )

  // AUMID 匹配
  assert.equal(
    isAppAllowed({ aumid: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' }, [
      'microsoft.windowsnotepad_8wekyb3d8bbwe!app',
    ]),
    true,
  )

  // 空数组白名单拒绝全部应用
  assert.equal(isAppAllowed({ bundleId: 'com.apple.TextEdit' }, []), false)
})

test('macOS 执行器：按回合注入 appAllowlist 拦截越权点击/输入/快捷键/聚焦与批量动作，未传时保持兼容', async () => {
  const requests: { method: string; params: Record<string, unknown> }[] = []
  const helper: HelperRequester = {
    async request(method, params = {}) {
      requests.push({ method, params })
      if (method === 'permissions') return { accessibility: true, screenRecording: true }
      if (method === 'inspectTarget') return { self: false, pid: 101 }
      if (method === 'listApps') {
        return {
          apps: [
            {
              name: '文本编辑',
              fileName: 'TextEdit',
              bundleId: 'com.apple.TextEdit',
              pid: 101,
              active: true,
              windows: 1,
            },
            {
              name: 'Terminal',
              fileName: 'Terminal',
              bundleId: 'com.apple.Terminal',
              pid: 202,
              active: false,
              windows: 1,
            },
          ],
        }
      }
      if (method === 'getAppState') {
        return {
          app: { name: '文本编辑', bundleId: 'com.apple.TextEdit', pid: 101 },
          window: { title: 'Doc', width: 100, height: 100 },
          screenshot: { width: 100, height: 100, mime: 'image/png', data: 'YWJj' },
          text: '[1] TextArea',
          diff: false,
          truncated: false,
        }
      }
      return { text: 'ok' }
    },
  }
  const runtime = createComputerUse({
    hostId: 'host-mac',
    namespace: 'litch_computer',
    productName: 'Litch',
    helperName: 'Litch Computer Use',
    platform: 'darwin',
    batch: true,
    helper: { client: async () => helper, connected: helper, restart: async () => {} },
    disposeHelper: async () => {},
  })
  const scope = {
    hostId: 'host-mac',
    deviceId: 'dev-1',
    sessionId: 's1',
    turnId: 't1',
    callId: 'c1',
  }
  const makeContext = (appAllowlist?: readonly string[]): InvocationContext => ({
    signal: new AbortController().signal,
    hold: () => () => {},
    approvals: { request: async () => null, dismiss: async () => {} },
    ...(appAllowlist !== undefined ? { appAllowlist } : {}),
  })
  const invoke = (tool: string, args: Record<string, unknown>, appAllowlist?: readonly string[]) =>
    runtime.executor.execute(
      { scope, namespace: 'litch_computer', tool, arguments: args } as ToolInvocation,
      makeContext(appAllowlist),
    )

  // 未传 appAllowlist 时，允许操作 Terminal（完全向后兼容）
  const compat = await invoke('press_key', { app: 'com.apple.Terminal', key: 'cmd+n' })
  assert.equal(compat.success, true)

  requests.length = 0
  // 允许名单内通过显示名或 Bundle ID 均放行
  const allowedState = await invoke('get_app_state', { app: '文本编辑' }, ['com.apple.TextEdit'])
  assert.equal(allowedState.success, true)
  const allowedClick = await invoke('click', { app: 'TextEdit', x: 10, y: 10 }, [
    'com.apple.TextEdit',
  ])
  assert.equal(allowedClick.success, true)

  // 越权点击、输入、快捷键、聚焦全部拒绝，且绝不向助手发送动作
  for (const [tool, args] of [
    ['click', { app: 'com.apple.Terminal', x: 1, y: 1 }],
    ['type_text', { app: 'Terminal', text: 'rm -rf /' }],
    ['press_key', { app: 'com.apple.Terminal', key: 'Return' }],
    ['get_app_state', { app: 'Terminal' }],
  ] as const) {
    requests.length = 0
    const blocked = await invoke(tool, args, ['com.apple.TextEdit'])
    assert.equal(blocked.success, false, tool)
    assert.equal(blocked.error?.code, 'app_not_allowed', tool)
    assert.equal(blocked.error?.mayHaveExecuted, false, tool)
    assert.equal(
      requests.some((r) => ['click', 'typeText', 'pressKey', 'getAppState'].includes(r.method)),
      false,
      `${tool} 被拦截时不能向助手派发动作`,
    )
  }

  // 批量动作第二步越权：在预检阶段即拒绝，第一步也不能执行
  requests.length = 0
  const batchBlocked = await invoke(
    'run_actions',
    {
      actions: [
        { tool: 'click', arguments: { app: 'com.apple.TextEdit', x: 1, y: 1 } },
        { tool: 'press_key', arguments: { app: 'com.apple.Terminal', key: 'Return' } },
      ],
    },
    ['com.apple.TextEdit'],
  )
  assert.equal(batchBlocked.success, false)
  assert.equal(batchBlocked.error?.code, 'app_not_allowed')
  assert.equal(
    requests.some((r) => ['click', 'pressKey'].includes(r.method)),
    false,
    '批量预检拦截后不得执行任何一步',
  )
  await runtime.dispose()
})

test('Windows 执行器：解析真实应用元数据后校验 appAllowlist，阻止越权操作', async () => {
  const requests: string[] = []
  const helper: HelperRequester = {
    hello: {
      protocol: 1,
      pid: 10,
      version: '1.0.0',
      platform: 'win32',
      integrity: 'medium',
      uacEnabled: true,
    },
    async request(method) {
      requests.push(method)
      if (method === 'listApps') {
        return {
          apps: [
            {
              appId: 'C:\\Windows\\System32\\notepad.exe',
              name: 'Notepad',
              exe: 'C:\\Windows\\System32\\notepad.exe',
              aumid: null,
              pid: 300,
              active: true,
              integrity: 'medium',
              windows: [{ id: 1, title: 'Untitled', active: true }],
            },
            {
              appId: 'C:\\Windows\\System32\\cmd.exe',
              name: 'Command Prompt',
              exe: 'C:\\Windows\\System32\\cmd.exe',
              aumid: null,
              pid: 400,
              active: false,
              integrity: 'medium',
              windows: [{ id: 2, title: 'cmd', active: false }],
            },
          ],
        }
      }
      if (method === 'getAppState') {
        return {
          app: {
            appId: 'C:\\Windows\\System32\\notepad.exe',
            name: 'Notepad',
            exe: 'C:\\Windows\\System32\\notepad.exe',
            aumid: null,
            pid: 300,
          },
          window: { id: 1, title: 'Untitled', width: 200, height: 200 },
          windows: [{ id: 1, title: 'Untitled' }],
          screenshot: null,
          tree: { ref: 'r1', role: 'Window', states: [], actions: [], children: [] },
          truncated: false,
          notes: [],
        }
      }
      return {}
    },
  }
  const executor = createComputerExecutor({
    helper: { client: async () => helper, connected: helper, restart: async () => {} },
    platform: 'win32',
  })
  const base = {
    id: 'call-1',
    callId: 'call-1',
    threadId: 'th-1',
    turnId: 'tu-1',
    namespace: 'litch_computer',
    device: { id: 'win-dev' },
  }
  const ctx = {
    signal: new AbortController().signal,
    ask: async () => null,
    appAllowlist: ['notepad.exe'],
  }

  const ok = await executor.call(
    { ...base, tool: 'type_text', arguments: { app: 'Notepad', text: 'hi' } },
    ctx,
  )
  assert.equal(ok.success, true)

  requests.length = 0
  const denied = await executor.call(
    { ...base, tool: 'type_text', arguments: { app: 'cmd.exe', text: 'whoami' } },
    ctx,
  )
  assert.equal(denied.success, false)
  assert.match(JSON.stringify(denied), /app_not_allowed/)
  assert.deepEqual(requests, ['listApps'])

  // 确认 AppNotAllowedError 结构清晰
  const err = new AppNotAllowedError('cmd.exe', ['notepad.exe'])
  assert.equal(err.detail.code, 'app_not_allowed')
  assert.deepEqual(err.detail.allowed, ['notepad.exe'])
})
