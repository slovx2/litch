import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import type { HelperRequester } from '../../../third_party/litch-automation/packages/computer-use/src/index.mjs'
import {
  DEVICE_COMPUTER_USE_CHANGED as changed,
  DEVICE_COMPUTER_USE_CONFIGURE as configure,
  type DeviceComputerUseDesktop,
  DEVICE_COMPUTER_USE_EXTENSION as extension,
  DEVICE_COMPUTER_USE_OPEN_SETTINGS as openSettings,
  DEVICE_COMPUTER_USE_RECHECK as recheck,
  DEVICE_COMPUTER_USE_STATUS as status,
} from '../../protocol/src/device-computer-use.mjs'
import { computerUseHost } from '../src/computer-use-host.mjs'
import { DeviceComputerUseRuntime } from '../src/device-computer-use-runtime.mjs'
import { FakeEngine } from './fake-engine.mjs'
import { rig, settle, TestClient, tempDir } from './helpers.mjs'

function mock(platform: string) {
  const data = {
    desktop: 'interactive' as DeviceComputerUseDesktop,
    accessibility: true,
    screenRecording: true,
    calls: [] as string[],
  }
  const client: HelperRequester = {
    hello: {
      platform: 'win32',
      pid: 10,
      version: null,
      protocol: 1,
      integrity: 'medium',
      uacEnabled: true,
    },
    async request(method, params) {
      data.calls.push(method)
      if (method === 'permissions')
        return { accessibility: data.accessibility, screenRecording: data.screenRecording }
      if (method === 'openSettings') return { opened: params?.pane === 'screenRecording' }
      if (method === 'listApps') return { apps: [] }
      return { text: 'ok' }
    },
  }
  return {
    data,
    options: {
      deviceId: 'worker',
      platform,
      probeDesktop: async () => data.desktop,
      helper: { client: async () => client, connected: client, restart: async () => {} },
    },
  }
}

const scope = { harness: 'pi', threadId: 'thread', turnId: 'turn' }
const invoke = (runtime: DeviceComputerUseRuntime) =>
  runtime.call(
    scope,
    { ...scope, namespace: 'litch_computer', tool: 'list_apps', arguments: {}, callId: 'apps' },
    { signal: new AbortController().signal },
  )

for (const platform of ['darwin', 'win32']) {
  test(`${platform}：开关独立持久化，锁屏、未知桌面和睡眠不可操作，解锁后重检恢复`, async (t) => {
    const stateDir = tempDir()
    const { data, options } = mock(platform)
    let runtime = new DeviceComputerUseRuntime({ ...options, stateDir })
    t.after(async () => {
      await runtime.close()
      rmSync(stateDir, { recursive: true, force: true })
    })
    assert.equal((await invoke(runtime)).success, false)
    assert.equal(runtime.status.condition, 'disabled')
    assert.equal(data.calls.length, 0)
    assert.equal((await runtime.configure(true)).condition, 'ready')
    if (platform === 'win32')
      assert.deepEqual(runtime.status.permissions, { integrity: 'medium', uacEnabled: true })
    assert.equal((await invoke(runtime)).success, true)
    for (const desktop of ['locked', 'asleep', 'unknown', 'unavailable'] as const) {
      data.desktop = desktop
      assert.equal((await invoke(runtime)).success, false)
      assert.equal(runtime.status.condition, desktop === 'locked' ? 'locked' : 'unavailable')
      assert.equal(runtime.status.desktop, desktop)
    }
    assert.equal(data.calls.filter((m) => m === 'listApps').length, 1)
    await runtime.close()
    data.desktop = 'interactive'
    runtime = new DeviceComputerUseRuntime({ ...options, stateDir })
    assert.equal((await runtime.refresh()).condition, 'ready')
    assert.equal((await invoke(runtime)).success, true)
    await runtime.configure(false)
    assert.equal((await invoke(runtime)).success, false)
    await runtime.close()
    runtime = new DeviceComputerUseRuntime({ ...options, stateDir })
    assert.equal(runtime.status.enabled, false)
  })
}

test('工作机管理 RPC：按连接协商、管理员写入、真实权限、重检、通知去重与撤权', async (t) => {
  const { data, options } = mock('darwin')
  const pi = new FakeEngine('pi')
  const env = rig(
    { pi },
    {},
    { computerUse: options, clientToolSettings: { 'tools.computer': true } },
  )
  t.after(() => env.close())
  const admin = new TestClient((w) => env.device.attach(w, true))
  const guest = env.connect(),
    legacy = env.connect()
  await admin.initialize(['harness', extension])
  await guest.initialize(['harness', extension])
  await legacy.initialize(['harness'])
  assert.equal((await legacy.call('runtime/info')).device.computerUse, undefined)
  assert.equal((await legacy.fails(status)).data.litch, 'extensionRequired')
  assert.equal((await guest.call(status)).condition, 'disabled')
  for (const [method, p] of [
    [configure, { enabled: true }],
    [openSettings, { pane: 'accessibility' }],
    [recheck, {}],
  ] as const)
    assert.equal((await guest.fails(method, p)).data.litch, 'deviceAdminRequired')
  for (const [method, p] of [
    [configure, { enabled: 'true' }],
    [configure, { enabled: true, extra: 1 }],
    [openSettings, { pane: 'password' }],
    [recheck, []],
    [status, { launch: true }],
  ] as const)
    assert.equal((await admin.fails(method, p)).code, -32602)
  assert.equal(data.calls.length, 0)
  data.screenRecording = false
  const denied = await admin.call(configure, { enabled: true })
  assert.equal(denied.condition, 'permission_required')
  assert.equal(denied.enabled, true)
  assert.equal(denied.helperPresent, true)
  assert.equal(denied.tools.harnesses.pi, true)
  assert.deepEqual(denied.permissions, { accessibility: true, screenRecording: false })
  assert.deepEqual((await guest.call('runtime/info')).device.computerUse, denied)
  assert.ok(env.device.computerUse)
  assert.equal((await invoke(env.device.computerUse)).success, false)
  assert.ok(!data.calls.includes('listApps'))
  assert.deepEqual(await admin.call(openSettings, { pane: 'screenRecording' }), { opened: true })
  data.screenRecording = true
  assert.equal((await admin.call(recheck)).condition, 'ready')
  await guest.waitFor(
    (frame) => frame.method === changed && (frame.params as any).condition === 'ready',
  )
  await admin.call(status)
  await settle()
  assert.equal(
    guest.notifications.filter(
      (f) => f.method === changed && (f.params as any).condition === 'ready',
    ).length,
    1,
  )
  assert.equal(
    legacy.notifications.some((f) => f.method === changed),
    false,
  )
  const { thread } = await admin.call('thread/start', { harness: 'pi', cwd: env.stateDir })
  await admin.call('thread/resume', { threadId: thread.id })
  const tools = pi.thread(thread.id).dynamicTools as any[]
  const computer = tools.find((t) => t.name === 'litch_computer')
  assert.ok(
    computer.tools.every(
      (fn: any) => fn.inputSchema.properties.location && fn.inputSchema.properties.deviceId,
    ),
  )
  const args = { location: 'sessionDevice', deviceId: 'worker' }
  const run = async () =>
    (await pi.callTool(thread.id, 'litch_computer', 'list_apps', args))?.answer.result
  await admin.call('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'apps' }] })
  assert.equal((await run()).success, true)
  await admin.call(configure, { enabled: false })
  await admin.call(configure, { enabled: true })
  assert.equal((await run()).success, false)
  pi.end(thread.id)
  await guest.call('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'apps' }] })
  assert.equal((await run()).success, false)
  const controllerCall = await pi.callTool(thread.id, 'litch_computer', 'list_apps', {
    location: 'controller',
  })
  assert.match(JSON.stringify(controllerCall?.answer), /forbidden/)
  const direct = await guest.fails('litch/clientTool/invoke', {
    namespace: 'litch_computer',
    tool: 'list_apps',
    threadId: thread.id,
  })
  assert.equal(direct.data.litch, 'deviceAdminRequired')
  assert.equal(data.calls.filter((m) => m === 'listApps').length, 1)
})

test('Linux 不支持，macOS / Windows 缺组件时保留开关但不接管桌面', async (t) => {
  const stateDir = tempDir()
  t.after(() => rmSync(stateDir, { recursive: true, force: true }))
  for (const platform of ['linux', 'darwin', 'win32']) {
    const host = computerUseHost(stateDir, stateDir, platform)
    const runtime = new DeviceComputerUseRuntime({ ...host, platform, stateDir, enabled: true })
    assert.equal(
      host.helperPath,
      platform === 'linux'
        ? undefined
        : join(
            stateDir,
            'computer-use',
            platform === 'win32' ? 'litch-computer-use.exe' : 'Litch Device Computer Use.app',
          ),
    )
    assert.equal((await invoke(runtime)).success, false)
    assert.equal(runtime.status.condition, platform === 'linux' ? 'unsupported' : 'helper_missing')
    assert.equal(runtime.status.helperPresent, false)
    assert.equal(runtime.status.desktop, 'unknown')
    assert.equal(runtime.status.supported, platform !== 'linux')
    await runtime.close()
  }
})

test('关闭时迟到的权限探测不能重新授予权限', async (t) => {
  const stateDir = tempDir()
  const { options } = mock('darwin')
  let resolveProbe!: (value: DeviceComputerUseDesktop) => void
  const probe = new Promise<DeviceComputerUseDesktop>((resolve) => {
    resolveProbe = resolve
  })
  const runtime = new DeviceComputerUseRuntime({ ...options, stateDir, probeDesktop: () => probe })
  t.after(async () => {
    await runtime.close()
    rmSync(stateDir, { recursive: true, force: true })
  })
  const pending = runtime.configure(true)
  await Promise.resolve()
  await runtime.configure(false)
  resolveProbe('interactive')
  assert.equal((await pending).condition, 'disabled')
  assert.equal(runtime.status.enabled, false)
})

test('关闭时撤回已经交给助手的在途请求，丢弃迟到的成功结果', async (t) => {
  const stateDir = tempDir()
  const { options } = mock('darwin')
  let started!: () => void
  const running = new Promise<void>((resolve) => {
    started = resolve
  })
  let wasAborted = false
  const original = options.helper.connected.request
  options.helper.connected.request = async (method, params, timeout, signal) => {
    if (method !== 'listApps') return original(method, params, timeout, signal)
    started()
    await new Promise<void>((resolve) =>
      signal?.addEventListener(
        'abort',
        () => {
          wasAborted = true
          resolve()
        },
        { once: true },
      ),
    )
    return { apps: [] }
  }
  const runtime = new DeviceComputerUseRuntime({ ...options, stateDir, enabled: true })
  t.after(async () => {
    await runtime.close()
    rmSync(stateDir, { recursive: true, force: true })
  })
  const result = invoke(runtime)
  await running
  await runtime.configure(false)
  assert.equal(wasAborted, true)
  assert.equal((await result).success, false)
  assert.equal(runtime.status.condition, 'disabled')
})
