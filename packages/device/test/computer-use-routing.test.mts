import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import test from 'node:test'
import type { HelperRequester } from '../../../third_party/litch-automation/packages/computer-use/src/index.mjs'
import type {
  ClientToolCallParams,
  ClientToolCallResponse,
} from '../../protocol/src/client-tools.mjs'
import {
  DEVICE_COMPUTER_USE_EXTENSION,
  DEVICE_COMPUTER_USE_STATUS,
  type DeviceComputerUseStatus,
} from '../../protocol/src/device-computer-use.mjs'
import { type ComputerUseController, ComputerUseRouter } from '../src/computer-use-routing.mjs'
import { DeviceServer } from '../src/device.mjs'
import { DeviceComputerUseRuntime } from '../src/device-computer-use-runtime.mjs'
import { type FakeConnection, FakeUpstream } from './fake-upstream.mjs'
import { settle, TestClient, tempDir } from './helpers.mjs'

function createFakeMacHelper() {
  const requests: { method: string; params: Record<string, unknown> }[] = []
  const permissions = { accessibility: true, screenRecording: true }
  const helper: HelperRequester = {
    async request(method, params = {}) {
      requests.push({ method, params })
      if (method === 'permissions') return permissions
      if (method === 'inspectTarget') return { self: false, pid: 500 }
      if (method === 'listApps') {
        return {
          apps: [
            {
              name: 'TextEdit',
              fileName: 'TextEdit',
              bundleId: 'com.apple.TextEdit',
              pid: 500,
              active: true,
              windows: 1,
            },
            {
              name: 'Terminal',
              fileName: 'Terminal',
              bundleId: 'com.apple.Terminal',
              pid: 501,
              active: false,
              windows: 1,
            },
          ],
        }
      }
      if (method === 'getAppState') {
        return {
          app: { name: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 500 },
          window: { title: 'Notes', width: 640, height: 480 },
          screenshot: { width: 640, height: 480, mime: 'image/png', data: 'YWJj' },
          text: '[1] TextArea',
          diff: false,
          truncated: false,
        }
      }
      return { text: `executed ${method}` }
    },
  }
  return {
    requests,
    permissions,
    access: { client: async () => helper, connected: helper, restart: async () => {} },
  }
}

test('sessionDevice 无需控制端在线即可运行本地 Computer Use，支持 appAllowlist 并在异常时绝不降级到 controller', async () => {
  const stateDir = tempDir()
  const fake = createFakeMacHelper()
  let isLocked = false
  let controllerCalls = 0
  const controllerOnline = true
  const controller: ComputerUseController = {
    id: 'ctrl-conn-1',
    deviceId: 'controller-mac',
    hostLabel: 'Controller Mac',
    ready: () => controllerOnline,
    async call() {
      controllerCalls++
      return { success: true, contentItems: [{ type: 'inputText', text: 'from controller' }] }
    },
  }
  const runtime = new DeviceComputerUseRuntime({
    stateDir,
    deviceId: 'worker-mac-01',
    hostLabel: 'Worker Mac',
    platform: 'darwin',
    enabled: true,
    probeDesktop: async () => (isLocked ? 'locked' : 'interactive'),
    helper: fake.access,
  })
  const router = new ComputerUseRouter(runtime)

  try {
    const scope = { harness: 'codex', threadId: 'th-1', turnId: 'turn-1' }
    router.setTurnPolicy(scope, {
      location: 'sessionDevice',
      deviceId: 'worker-mac-01',
      appAllowlist: ['com.apple.TextEdit'],
    })

    // 1. 控制端完全不在线（controller = null），sessionDevice 正常执行白名单内应用
    const ok = await router.route(
      scope,
      {
        ...scope,
        callId: 'c-1',
        namespace: 'litch_computer',
        tool: 'click',
        arguments: { app: 'com.apple.TextEdit', x: 10, y: 20, location: 'sessionDevice' },
      },
      { negotiated: true, controller: null, signal: new AbortController().signal },
    )
    assert.ok(ok)
    assert.equal(ok.success, true)
    assert.equal(controllerCalls, 0)
    // 路由字段 location/deviceId 已被剥离，不污染底层助手参数
    const clickReq = fake.requests.find((r) => r.method === 'click')
    assert.ok(clickReq)
    assert.equal('location' in clickReq.params, false)
    assert.equal('deviceId' in clickReq.params, false)

    // 2. 越权应用被 appAllowlist 拦截，且绝不切到在线的 controller
    fake.requests.length = 0
    const blocked = await router.route(
      scope,
      {
        ...scope,
        callId: 'c-2',
        namespace: 'litch_computer',
        tool: 'press_key',
        arguments: { app: 'com.apple.Terminal', key: 'Return' },
      },
      { negotiated: true, controller, signal: new AbortController().signal },
    )
    assert.ok(blocked)
    assert.equal(blocked.success, false)
    assert.match(JSON.stringify(blocked), /app_not_allowed/)
    assert.equal(controllerCalls, 0)

    // 3. 模型试图在参数里覆盖可信回合策略切向 controller -> 直接拒绝
    const conflict = await router.route(
      scope,
      {
        ...scope,
        callId: 'c-3',
        namespace: 'litch_computer',
        tool: 'click',
        arguments: { app: 'com.apple.TextEdit', x: 1, y: 1, location: 'controller' },
      },
      { negotiated: true, controller, signal: new AbortController().signal },
    )
    assert.ok(conflict)
    assert.equal(conflict.success, false)
    assert.match(JSON.stringify(conflict), /forbidden/)
    assert.equal(controllerCalls, 0)

    // 4. 工作机锁屏 / 权限不足 / 助手断线重连 -> 明确失败，绝不静默切换到在线的 controller
    isLocked = true
    const locked = await router.route(
      scope,
      {
        ...scope,
        callId: 'c-4',
        namespace: 'litch_computer',
        tool: 'click',
        arguments: { app: 'com.apple.TextEdit', x: 1, y: 1 },
      },
      { negotiated: true, controller, signal: new AbortController().signal },
    )
    assert.ok(locked)
    assert.equal(locked.success, false)
    assert.equal(controllerCalls, 0)

    // 即使随后恢复 ready，旧回合因代次（epoch）已变也拒绝继续，防断线重连静默续跑
    isLocked = false
    await runtime.refresh()
    const afterReconnect = await router.route(
      scope,
      {
        ...scope,
        callId: 'c-5',
        namespace: 'litch_computer',
        tool: 'click',
        arguments: { app: 'com.apple.TextEdit', x: 1, y: 1 },
      },
      { negotiated: true, controller, signal: new AbortController().signal },
    )
    assert.ok(afterReconnect)
    assert.equal(afterReconnect.success, false)
    assert.match(JSON.stringify(afterReconnect), /disconnected or reconnected/)
    assert.equal(controllerCalls, 0)

    // 新回合权限不足时返回 permission 错误，同样不切向 controller
    fake.permissions.accessibility = false
    const turn2 = { harness: 'codex', threadId: 'th-1', turnId: 'turn-2' }
    const noPerm = await router.route(
      turn2,
      {
        ...turn2,
        callId: 'c-6',
        namespace: 'litch_computer',
        tool: 'click',
        arguments: { app: 'com.apple.TextEdit', x: 1, y: 1, location: 'sessionDevice' },
      },
      { negotiated: true, controller, signal: new AbortController().signal },
    )
    assert.ok(noPerm)
    assert.equal(noPerm.success, false)
    assert.match(JSON.stringify(noPerm), /\[litch:permission\]/)
    assert.equal(controllerCalls, 0)
  } finally {
    await runtime.close()
    rmSync(stateDir, { recursive: true, force: true })
  }
})

test('location: controller 绑定具体控制端与 deviceId；断线或拒绝绝不静默切换到 sessionDevice', async () => {
  const stateDir = tempDir()
  const fake = createFakeMacHelper()
  const runtime = new DeviceComputerUseRuntime({
    stateDir,
    deviceId: 'worker-mac-01',
    platform: 'darwin',
    enabled: true,
    probeDesktop: async () => 'interactive',
    helper: fake.access,
  })
  const router = new ComputerUseRouter(runtime)

  let ctrlReady = true
  const forwardedArgs: unknown[] = []
  const controller: ComputerUseController = {
    id: 'ctrl-1',
    deviceId: 'laptop-alice',
    hostLabel: 'Alice MacBook',
    ready: () => ctrlReady,
    async call(params: ClientToolCallParams): Promise<ClientToolCallResponse> {
      forwardedArgs.push(params.arguments)
      return { success: true, contentItems: [{ type: 'inputText', text: 'controller-ok' }] }
    },
  }

  try {
    const scope = { harness: 'codex', threadId: 'th-2', turnId: 'turn-1' }
    router.setTurnPolicy(scope, {
      location: 'controller',
      deviceId: 'laptop-alice',
      appAllowlist: ['com.apple.Notes'],
    })

    // 1. 允许白名单内的应用发往 controller，剥离路由字段
    const ok = await router.route(
      scope,
      {
        ...scope,
        callId: 'c-1',
        namespace: 'litch_computer',
        tool: 'click',
        arguments: {
          app: 'com.apple.Notes',
          x: 5,
          y: 6,
          location: 'controller',
          deviceId: 'laptop-alice',
        },
      },
      { negotiated: true, controller, signal: new AbortController().signal },
    )
    assert.ok(ok)
    assert.equal(ok.success, true)
    assert.deepEqual(forwardedArgs[0], { app: 'com.apple.Notes', x: 5, y: 6 })
    assert.equal(fake.requests.length, 0)

    // 2. 控制端路径同样在设备侧校验 appAllowlist
    const blocked = await router.route(
      scope,
      {
        ...scope,
        callId: 'c-2',
        namespace: 'litch_computer',
        tool: 'press_key',
        arguments: { app: 'com.apple.Terminal', key: 'cmd+q' },
      },
      { negotiated: true, controller, signal: new AbortController().signal },
    )
    assert.ok(blocked)
    assert.equal(blocked.success, false)
    assert.match(JSON.stringify(blocked), /app_not_allowed/)
    assert.equal(forwardedArgs.length, 1)

    // 3. 控制端中途断线 -> 立即失败，绝不静默切向本地 sessionDevice
    ctrlReady = false
    const offline = await router.route(
      scope,
      {
        ...scope,
        callId: 'c-3',
        namespace: 'litch_computer',
        tool: 'click',
        arguments: { app: 'com.apple.Notes', x: 5, y: 6 },
      },
      { negotiated: true, controller, signal: new AbortController().signal },
    )
    assert.ok(offline)
    assert.equal(offline.success, false)
    assert.match(JSON.stringify(offline), /\[litch:noExecutor\]/)
    assert.equal(fake.requests.length, 0, '控制端断线后严禁触及 sessionDevice 助手')

    // 4. 新回合指定不匹配的 deviceId -> 明确拒绝，绝不静默切换
    const turn2 = { harness: 'codex', threadId: 'th-2', turnId: 'turn-2' }
    ctrlReady = true
    const wrongDevice = await router.route(
      turn2,
      {
        ...turn2,
        callId: 'c-4',
        namespace: 'litch_computer',
        tool: 'click',
        arguments: {
          app: 'com.apple.Notes',
          x: 1,
          y: 1,
          location: 'controller',
          deviceId: 'laptop-bob',
        },
      },
      { negotiated: true, controller, signal: new AbortController().signal },
    )
    assert.ok(wrongDevice)
    assert.equal(wrongDevice.success, false)
    assert.match(JSON.stringify(wrongDevice), /does not match requested deviceId/)
    assert.equal(fake.requests.length, 0)
  } finally {
    await runtime.close()
    rmSync(stateDir, { recursive: true, force: true })
  }
})

test('DeviceServer 端到端：按声明暴露 deviceComputerUse 扩展，无控制端时直连本地 Computer Use 并响应状态查询', async () => {
  const stateDir = tempDir()
  const fake = createFakeMacHelper()
  const pi = new FakeUpstream('pi')
  const device = new DeviceServer({
    stateDir,
    importExisting: false,
    clientToolSettings: { 'tools.computer': true },
    upstreams: [{ id: 'pi', connect: pi.connector }],
    computerUse: {
      deviceId: 'worker-e2e-01',
      hostLabel: 'Worker E2E',
      platform: 'darwin',
      enabled: true,
      probeDesktop: async () => 'interactive',
      helper: fake.access,
    },
  })

  const askUpstream = async (
    connection: FakeConnection,
    id: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<ClientToolCallResponse> => {
    const before = connection.answers.length
    connection.send({ id, method, params })
    for (let i = 0; i < 100; i++) {
      if (connection.answers.length > before) {
        const answer = connection.answers.at(-1) as {
          id?: unknown
          result?: ClientToolCallResponse
        }
        if (answer.id === id && answer.result) return answer.result
      }
      await settle(10)
    }
    throw new Error(`Timed out waiting for upstream answer ${id}`)
  }

  try {
    // 未声明 deviceComputerUse 的普通客户端看不到该扩展，调用状态方法报错
    const legacy = new TestClient(device)
    await legacy.call('initialize', {
      clientInfo: { name: 'legacy', version: '1.0.0' },
      capabilities: { litchExtensions: ['harness'] },
    })
    const legacyInfo = (await legacy.call('runtime/info')) as { device: { extensions: string[] } }
    assert.equal(legacyInfo.device.extensions.includes(DEVICE_COMPUTER_USE_EXTENSION), false)
    await assert.rejects(legacy.call(DEVICE_COMPUTER_USE_STATUS))

    // 声明了 deviceComputerUse 的客户端可见该扩展并查询状态
    const client = new TestClient(device)
    await client.call('initialize', {
      clientInfo: { name: 'modern', version: '1.0.0' },
      capabilities: {
        litchExtensions: ['harness', DEVICE_COMPUTER_USE_EXTENSION],
      },
    })
    const info = (await client.call('runtime/info')) as { device: { extensions: string[] } }
    assert.ok(info.device.extensions.includes(DEVICE_COMPUTER_USE_EXTENSION))
    const status = (await client.call(DEVICE_COMPUTER_USE_STATUS)) as DeviceComputerUseStatus
    assert.equal(status.enabled, true)
    assert.equal(status.condition, 'ready')
    assert.equal(status.deviceId, 'worker-e2e-01')

    // 模拟上游引擎发来 item/tool/call（无任何声明 litch_computer 的控制端在线！），直通 sessionDevice 执行
    const started = (await client.call('thread/start', { harness: 'pi', cwd: stateDir })) as {
      thread: { id: string }
    }
    const threadId = started.thread.id
    const turnId = 'turn-local-cu'
    device.computerUseRouter?.setTurnPolicy(
      { harness: 'pi', threadId, turnId },
      {
        location: 'sessionDevice',
        deviceId: 'worker-e2e-01',
        appAllowlist: ['com.apple.TextEdit'],
      },
    )

    const upstream = pi.connections.at(-1)!
    const reply = await askUpstream(upstream, 'req-1', 'item/tool/call', {
      threadId,
      turnId,
      callId: 'cu-call-1',
      namespace: 'litch_computer',
      tool: 'click',
      arguments: { app: 'com.apple.TextEdit', x: 12, y: 34 },
    })
    assert.equal(reply.success, true)
    assert.ok(fake.requests.some((r) => r.method === 'click'))

    // 控制端断开后，工作机仍独立执行同一会话的下一条本地 Computer Use 调用
    client.close()
    await settle(20)
    // 经仍在连接的另一条无控制端能力的观察者上游通道（或模拟引擎发来）验证本地执行不依赖任何控制端
    const headlessUpstream = pi.connections[0]!
    const replyAfterDisconnect = await askUpstream(headlessUpstream, 'req-2', 'item/tool/call', {
      threadId,
      turnId,
      callId: 'cu-call-2',
      namespace: 'litch_computer',
      tool: 'type_text',
      arguments: { app: 'com.apple.TextEdit', text: 'still running headless' },
    })
    assert.equal(replyAfterDisconnect.success, true)
    assert.ok(fake.requests.some((r) => r.method === 'typeText'))
  } finally {
    await device.close()
    rmSync(stateDir, { recursive: true, force: true })
  }
})
