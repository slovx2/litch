// 受限会话（Restricted Session）与每回合发起人策略（Per-Turn Principal Policy）安全回归测试：
// - 工具硬裁剪（注入层 + 调用层）：litch_sessions / litch_manager / litch_machine / 全局 IM 工具均不可见且硬拒绝；
// - 禁止逃逸：禁止 thread/fork 逃逸为普通会话、禁止 turn/steer 插话、禁止 :danger-full-access、禁止转交控制端桌面；
// - 策略边界校验：无有效策略直接拒绝（禁止静默降级），应用/域名/工作目录白名单严格生效；
// - 派生工作身份锁死：子任务与后台任务永久锁定原回合发起人策略快照，不随后续发言人切换或覆盖。

import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import type { HelperRequester } from '../../../third_party/litch-automation/packages/computer-use/src/index.mjs'
import {
  CLIENT_TOOL_METHOD,
  CLIENT_TOOL_NAMESPACE,
  CLIENT_TOOLS_CAPABILITY,
} from '../../protocol/src/client-tools.mjs'
import { DINGTALK_TOOLS } from '../../protocol/src/client-tools-dingtalk.mjs'
import { FEISHU_TOOLS } from '../../protocol/src/client-tools-feishu.mjs'
import { sessionTools } from '../../protocol/src/client-tools-sessions.mjs'
import { clientToolSpecs } from '../../protocol/src/client-tools-specs.mjs'
import { TASKS_TOOLS } from '../../protocol/src/client-tools-tasks.mjs'
import { DEVICE_COMPUTER_USE_EXTENSION } from '../../protocol/src/device-computer-use.mjs'
import {
  RESTRICTED_SESSION_FIELD,
  TURN_PRINCIPAL_POLICY_FIELD,
} from '../src/restricted-session.mjs'
import { startChild } from '../src/session-start.mjs'
import {
  assertAppAllowed,
  assertDomainAllowed,
  assertWorkspacePathAllowed,
  createTurnPrincipalPolicy,
  PrincipalPolicyError,
  toAutomationPrincipalContext,
} from '../src/turn-principal-policy.mjs'
import { FakeEngine, failureOf } from './fake-engine.mjs'
import { rig, TestClient } from './helpers.mjs'
import { until } from './tree-kit.mjs'

test('受限会话工具硬裁剪与越权调用硬拦截（含重启持久化）', async (t) => {
  const pi = new FakeEngine('pi')
  let env = rig(
    { pi },
    {},
    {
      clientToolSettings: {
        'tools.machine': true,
        'tools.browser': true,
        'tools.computer': true,
      },
    },
  )
  t.after(async () => {
    await env.close()
  })

  const workspaceRoot = join(env.stateDir, 'svc-logistics-root')
  mkdirSync(workspaceRoot, { recursive: true })

  const client = env.connect()
  await client.initialize(['harness', 'sessionTree', 'clientTools'], {
    [CLIENT_TOOLS_CAPABILITY]: {
      namespaces: ['litch_browser', 'litch_computer', 'litch_machine', 'litch_echo'],
      desktop: { hostname: 'controller-mac', name: 'Controller Mac' },
    },
  })

  // 1. 拒绝请求 :danger-full-access
  await assert.rejects(
    client.call('thread/start', {
      harness: 'pi',
      cwd: workspaceRoot,
      permissions: ':danger-full-access',
      [RESTRICTED_SESSION_FIELD]: {
        sessionMode: 'restricted',
        serviceId: 'svc-logistics',
        cwd: workspaceRoot,
        mountedMethods: ['booking-v1'],
        mountedRules: ['no-cancel-without-confirm'],
      },
    }),
    { message: /PRINCIPAL_POLICY_TOOL_FORBIDDEN/ },
  )

  // 2. 拒绝越界 cwd
  await assert.rejects(
    client.call('thread/start', {
      harness: 'pi',
      cwd: env.stateDir,
      [RESTRICTED_SESSION_FIELD]: {
        sessionMode: 'restricted',
        serviceId: 'svc-logistics',
        cwd: workspaceRoot,
      },
    }),
    { message: /PRINCIPAL_POLICY_WORKSPACE_OUT_OF_BOUNDS/ },
  )

  // 3. 合法创建受限会话，故意传入全套越权动态工具，验证注入层彻底硬裁剪
  const started = await client.call('thread/start', {
    harness: 'pi',
    cwd: workspaceRoot,
    dynamicTools: [
      sessionTools(true, true),
      { name: CLIENT_TOOL_NAMESPACE.manager, tools: [{ name: 'board_read' }] },
      { name: 'litch_machine', tools: [{ name: 'exec' }] },
      FEISHU_TOOLS,
      DINGTALK_TOOLS,
      TASKS_TOOLS,
      { name: 'litch_custom_allowed', tools: [{ name: 'ping' }] },
    ],
    [RESTRICTED_SESSION_FIELD]: {
      sessionMode: 'restricted',
      serviceId: 'svc-logistics',
      cwd: workspaceRoot,
      mountedMethods: ['booking-v1'],
      mountedRules: ['no-cancel-without-confirm'],
    },
  })
  const threadId = started.thread.id as string
  assert.equal(env.device.restrictedSessions.isRestricted(threadId), true)

  const engineThread = pi.thread(threadId)
  const injectedNames = ((engineThread.dynamicTools ?? []) as { name: string }[]).map(
    (item) => item.name,
  )
  for (const forbidden of [
    'litch_sessions',
    'litch_manager',
    'litch_machine',
    'litch_feishu',
    'litch_dingtalk',
    'litch_tasks',
    'litch_repository',
    'litch_agy_external',
  ]) {
    assert.ok(!injectedNames.includes(forbidden), `受限会话不得注入 ${forbidden}`)
  }
  assert.ok(injectedNames.includes('litch_custom_allowed'), '非越权自定义工具保留')

  // 4. 禁止通过 thread/fork 逃逸为普通会话
  await assert.rejects(client.call('thread/fork', { threadId }), {
    message: /PRINCIPAL_POLICY_TOOL_FORBIDDEN/,
  })

  // 5. 无有效 TurnPrincipalPolicy 发起回合必须硬拒绝（绝不静默降级为默认全权限）
  await assert.rejects(
    client.call('turn/start', {
      threadId,
      input: [{ type: 'text', text: '无策略尝试' }],
    }),
    { message: /PRINCIPAL_POLICY_MISSING/ },
  )

  // 6. 禁止策略启用控制端设备权限
  await assert.rejects(
    client.call('turn/start', {
      threadId,
      input: [{ type: 'text', text: '越权控制端' }],
      [TURN_PRINCIPAL_POLICY_FIELD]: {
        serviceId: 'svc-logistics',
        principalId: 'user-a',
        role: 'member',
        workspaceRoot,
        canUseControllerDevice: true,
      },
    }),
    { message: /PRINCIPAL_POLICY_CONTROLLER_FORBIDDEN/ },
  )

  // 7. 携带有效策略开启回合
  const policyA = createTurnPrincipalPolicy({
    serviceId: 'svc-logistics',
    principalId: 'user-a',
    role: 'member',
    workspaceRoot,
    allowedApps: ['LogisticsApp'],
    allowedDomains: ['booking.example.com'],
    canUseControllerDevice: false,
  })
  await client.call('turn/start', {
    threadId,
    input: [{ type: 'text', text: '办理预约' }],
    [TURN_PRINCIPAL_POLICY_FIELD]: policyA,
  })
  await until(() => pi.running(threadId), '受限回合开始')

  // 8. 回合进行中禁止 turn/steer 插话
  await assert.rejects(
    client.call('turn/steer', {
      threadId,
      input: [{ type: 'text', text: '其他人插话取消' }],
      expectedTurnId: pi.current(threadId)?.id,
    }),
    { message: /PRINCIPAL_POLICY_IDENTITY_LOCKED/ },
  )

  // 9. 运行时工具硬拦截：即使引擎强行发起越权工具调用，也必须全部被硬拒绝
  const sessionCall = await pi.callTool(threadId, 'litch_sessions', 'list', {})
  assert.equal(failureOf(sessionCall?.answer), 'blocked')
  assert.match(
    String(sessionCall?.answer?.result?.contentItems?.[0]?.text ?? ''),
    /PRINCIPAL_POLICY_TOOL_FORBIDDEN/,
  )

  const managerCall = await pi.callTool(threadId, 'litch_manager', 'board_read', {})
  assert.equal(failureOf(managerCall?.answer), 'blocked')
  assert.match(
    String(managerCall?.answer?.result?.contentItems?.[0]?.text ?? ''),
    /PRINCIPAL_POLICY_TOOL_FORBIDDEN/,
  )

  // 命令行 litch/clientTool/invoke 调用控制端桌面也必须被硬拒绝
  const invokeResult = await client.call(CLIENT_TOOL_METHOD.invoke, {
    namespace: 'litch_machine',
    tool: 'exec',
    threadId,
    arguments: {},
  })
  assert.equal(invokeResult.success, false)
  assert.match(JSON.stringify(invokeResult.contentItems), /PRINCIPAL_POLICY_CONTROLLER_FORBIDDEN/)

  // 10. 重启设备服务后，受限会话记录从 sessions.sqlite 恢复，边界不丢失
  pi.end(threadId)
  const stateDir = env.stateDir
  client.close()
  await env.device.close()
  env = rig({ pi }, {}, { stateDir })
  assert.equal(env.device.restrictedSessions.isRestricted(threadId), true)
  assert.equal(env.device.restrictedSessions.get(threadId)?.serviceId, 'svc-logistics')
  assert.deepEqual(env.device.restrictedSessions.get(threadId)?.mountedMethods, ['booking-v1'])
})

test('Per-Turn Policy 边界断言与派生子任务/后台任务身份锁死', async (t) => {
  const pi = new FakeEngine('pi')
  const env = rig({ pi })
  t.after(async () => {
    await env.close()
  })

  const workspaceRoot = join(env.stateDir, 'svc-root')
  mkdirSync(workspaceRoot, { recursive: true })

  // 1. 策略工具函数：应用、域名（含子域名防绕过）、路径越界与自动化上下文透传
  const policyA = createTurnPrincipalPolicy({
    serviceId: 'svc-logistics',
    principalId: 'user-a',
    role: 'owner',
    workspaceRoot,
    allowedApps: ['WarehouseClient'],
    allowedDomains: ['booking.example.com'],
    canUseControllerDevice: false,
  })
  assertAppAllowed(policyA, 'warehouseclient')
  assert.throws(
    () => assertAppAllowed(policyA, 'Terminal'),
    (error: unknown) => {
      assert.ok(error instanceof PrincipalPolicyError)
      assert.equal(error.code, 'PRINCIPAL_POLICY_APP_FORBIDDEN')
      return true
    },
  )

  assertDomainAllowed(policyA, 'https://booking.example.com/orders')
  assertDomainAllowed(policyA, 'https://sub.booking.example.com/orders')
  assert.throws(
    () => assertDomainAllowed(policyA, 'https://evil-booking.example.com/orders'),
    (error: unknown) => {
      assert.ok(error instanceof PrincipalPolicyError)
      assert.equal(error.code, 'PRINCIPAL_POLICY_DOMAIN_FORBIDDEN')
      return true
    },
  )

  assert.equal(
    assertWorkspacePathAllowed(policyA, 'sub/report.txt'),
    join(workspaceRoot, 'sub/report.txt'),
  )
  assert.throws(
    () => assertWorkspacePathAllowed(policyA, '../private-notes.txt'),
    (error: unknown) => {
      assert.ok(error instanceof PrincipalPolicyError)
      assert.equal(error.code, 'PRINCIPAL_POLICY_WORKSPACE_OUT_OF_BOUNDS')
      return true
    },
  )

  const autoCtx = toAutomationPrincipalContext(policyA)
  assert.equal(autoCtx.canUseControllerDevice, false)
  assert.deepEqual(autoCtx.allowedApps, ['warehouseclient'])
  assert.deepEqual(autoCtx.allowedDomains, ['booking.example.com'])

  // 2. 在受限会话回合 A 期间派生子会话与后台任务，验证身份锁死不随回合 B 切换
  const client = env.connect()
  await client.initialize(['harness', 'sessionTree'])
  const started = await client.call('thread/start', {
    harness: 'pi',
    cwd: workspaceRoot,
    [RESTRICTED_SESSION_FIELD]: {
      sessionMode: 'restricted',
      serviceId: 'svc-logistics',
      cwd: workspaceRoot,
    },
  })
  const parentId = started.thread.id as string

  await client.call('turn/start', {
    threadId: parentId,
    input: [{ type: 'text', text: 'A 发起预约' }],
    [TURN_PRINCIPAL_POLICY_FIELD]: policyA,
  })
  await until(() => pi.running(parentId), '回合 A 运行中')
  const turnAId = pi.current(parentId)?.id as string

  // 锁死后台任务 A
  const bgLock = env.device.turnPolicies.lockDerivedWork('bg-task-a', 'background', {
    threadId: parentId,
    turnId: turnAId,
  })
  assert.equal(bgLock.policy.principalId, 'user-a')

  // 派生子会话：强制继承受限模式、锁死 A 的策略且裁剪全部越权工具
  const child = await startChild(
    env.device.sessionTree,
    parentId,
    {
      kind: 'fresh',
      title: 'A 的异步子任务',
      prompt: '检查预约回执',
      background: '这是受限会话派生出来的后台检查子任务，需要持续跟踪预约单的最终确认结果。',
      wakeParent: false,
      cwd: workspaceRoot,
    },
    'user',
  )
  assert.equal(env.device.restrictedSessions.isRestricted(child.threadId), true)
  assert.equal(env.device.turnPolicies.requireDerivedPolicy(child.threadId).principalId, 'user-a')
  const childToolNames = ((pi.thread(child.threadId).dynamicTools ?? []) as { name: string }[]).map(
    (item) => item.name,
  )
  assert.ok(!childToolNames.includes('litch_sessions'))
  assert.ok(!childToolNames.includes('litch_manager'))

  // 回合 A 结束，B 开启新回合
  pi.end(parentId)
  await until(() => !pi.running(parentId), '回合 A 结束')

  const policyB = createTurnPrincipalPolicy({
    serviceId: 'svc-logistics',
    principalId: 'user-b',
    role: 'external',
    workspaceRoot,
    allowedDomains: ['query.example.com'],
    canUseControllerDevice: false,
  })
  await client.call('turn/start', {
    threadId: parentId,
    input: [{ type: 'text', text: 'B 查询物流' }],
    [TURN_PRINCIPAL_POLICY_FIELD]: policyB,
  })
  await until(() => pi.running(parentId), '回合 B 运行中')

  // 当前群会话策略已切换为 B
  assert.equal(env.device.turnPolicies.requireTurnPolicy(parentId).principalId, 'user-b')
  assert.deepEqual(env.device.turnPolicies.requireTurnPolicy(parentId).allowedDomains, [
    'query.example.com',
  ])

  // 但 A 的后台任务和派生子任务仍然牢牢锁死为 A 的身份与权限
  assert.equal(env.device.turnPolicies.requireDerivedPolicy('bg-task-a').principalId, 'user-a')
  assert.deepEqual(env.device.turnPolicies.requireDerivedPolicy('bg-task-a').allowedDomains, [
    'booking.example.com',
  ])
  assert.equal(env.device.turnPolicies.requireDerivedPolicy(child.threadId).principalId, 'user-a')

  // 试图用 B 的身份覆盖 A 的派生后台任务，必须被硬拒绝
  assert.throws(
    () =>
      env.device.turnPolicies.lockDerivedWork('bg-task-a', 'background', {
        threadId: parentId,
      }),
    (error: unknown) => {
      assert.ok(error instanceof PrincipalPolicyError)
      assert.equal(error.code, 'PRINCIPAL_POLICY_IDENTITY_LOCKED')
      return true
    },
  )

  pi.end(parentId)
  pi.end(child.threadId)
})

test('受限会话与本地 Computer Use / 严格域名白名单协同：透传 appAllowlist 与 strictDomainAllowlist 且严禁切向控制端', async (t) => {
  const pi = new FakeEngine('pi')
  const helperRequests: { method: string; params: Record<string, unknown> }[] = []
  const helper: HelperRequester = {
    async request(method, params = {}) {
      helperRequests.push({ method, params })
      if (method === 'permissions') return { accessibility: true, screenRecording: true }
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
      return { text: `executed ${method}` }
    },
  }
  const env = rig(
    { pi },
    {},
    {
      clientToolSettings: {
        'tools.machine': true,
        'tools.browser': true,
        'tools.computer': true,
      },
      computerUse: {
        enabled: true,
        probeDesktop: async () => 'interactive',
        deviceId: 'worker-mac-restricted',
        hostLabel: 'Worker Mac',
        platform: 'darwin',
        helper: { client: async () => helper, connected: helper, restart: async () => {} },
      },
    },
  )
  t.after(async () => {
    await env.close()
  })

  const workspaceRoot = join(env.stateDir, 'svc-automation')
  mkdirSync(workspaceRoot, { recursive: true })

  // 控制端桌面在线且声明了 litch_computer / litch_browser，验证受限回合绝不会路由到控制端
  const controller = new TestClient((wire) => env.device.attach(wire, true))
  const controllerToolCalls = () =>
    controller.requests.filter((frame) => frame.method === 'item/tool/call').length
  await controller.initialize(
    ['harness', 'sessionTree', 'clientTools', DEVICE_COMPUTER_USE_EXTENSION],
    {
      [CLIENT_TOOLS_CAPABILITY]: {
        namespaces: [
          CLIENT_TOOL_NAMESPACE.computer,
          CLIENT_TOOL_NAMESPACE.browser,
          CLIENT_TOOL_NAMESPACE.machine,
        ],
        computerTargetRouting: 1,
        desktop: { name: 'Controller Mac', hostname: 'controller-mac' },
      },
    },
  )

  const started = await controller.call('thread/start', {
    harness: 'pi',
    cwd: workspaceRoot,
    dynamicTools: [
      ...clientToolSpecs([CLIENT_TOOL_NAMESPACE.computer, CLIENT_TOOL_NAMESPACE.browser]),
      sessionTools(false),
      FEISHU_TOOLS,
    ],
    [RESTRICTED_SESSION_FIELD]: {
      sessionMode: 'restricted',
      serviceId: 'svc-ops',
      cwd: workspaceRoot,
    },
  })
  const threadId = started.thread.id as string

  // 工具裁剪保留白名单受控的 litch_computer / litch_browser，同时彻底移除 litch_sessions / litch_feishu / litch_machine
  const dynamicTools = (pi.thread(threadId).dynamicTools ?? []) as {
    name?: string
    instructions?: string
  }[]
  const names = dynamicTools.map((item) => item.name)
  assert.ok(names.includes(CLIENT_TOOL_NAMESPACE.computer))
  assert.ok(names.includes(CLIENT_TOOL_NAMESPACE.browser))
  assert.ok(!names.includes(CLIENT_TOOL_NAMESPACE.sessions))
  assert.ok(!names.includes('litch_feishu'))
  assert.ok(!names.includes(CLIENT_TOOL_NAMESPACE.machine))
  const computerSpec = dynamicTools.find((item) => item.name === CLIENT_TOOL_NAMESPACE.computer)
  assert.match(String(computerSpec?.instructions ?? ''), /sessionDevice/)

  const policy = createTurnPrincipalPolicy({
    serviceId: 'svc-ops',
    principalId: 'operator-1',
    role: 'member',
    workspaceRoot,
    allowedApps: ['com.apple.TextEdit'],
    allowedDomains: ['booking.example.com'],
    canUseControllerDevice: false,
  })
  await controller.call('turn/start', {
    threadId,
    input: [{ type: 'text', text: '在白名单内执行本地桌面与浏览器检查' }],
    [TURN_PRINCIPAL_POLICY_FIELD]: policy,
  })
  await until(() => pi.running(threadId), '受限自动化回合已启动')

  // 1. 允许名单内的应用在 sessionDevice 成功执行，不触达控制端
  const allowedCu = await pi.callTool(threadId, CLIENT_TOOL_NAMESPACE.computer, 'click', {
    app: 'com.apple.TextEdit',
    x: 12,
    y: 34,
  })
  assert.equal(allowedCu?.answer?.result?.success, true)
  assert.equal(controllerToolCalls(), 0)
  assert.ok(helperRequests.some((item) => item.method === 'click'))

  // 2. 不在 allowedApps 中的应用被 appAllowlist 硬拒绝
  const deniedApp = await pi.callTool(threadId, CLIENT_TOOL_NAMESPACE.computer, 'click', {
    app: 'com.apple.Terminal',
    x: 1,
    y: 2,
  })
  assert.equal(deniedApp?.answer?.result?.success, false)
  assert.match(JSON.stringify(deniedApp?.answer?.result?.contentItems), /app_not_allowed/)
  assert.equal(controllerToolCalls(), 0)

  // 3. 模型显式试图切向 controller，被回合策略硬拒绝（forbidden），绝不触发控制端
  const hijackController = await pi.callTool(threadId, CLIENT_TOOL_NAMESPACE.computer, 'click', {
    location: 'controller',
    app: 'com.apple.TextEdit',
    x: 12,
    y: 34,
  })
  assert.equal(failureOf(hijackController?.answer), 'forbidden')
  assert.equal(controllerToolCalls(), 0)

  // 4. 浏览器访问白名单外域名，被 strictDomainAllowlist 硬拒绝
  const deniedDomain = await pi.callTool(threadId, CLIENT_TOOL_NAMESPACE.browser, 'navigate', {
    url: 'https://evil.example.com/steal',
  })
  assert.equal(deniedDomain?.answer?.result?.success, false)
  assert.match(
    JSON.stringify(deniedDomain?.answer?.result?.contentItems),
    /PRINCIPAL_POLICY_DOMAIN_FORBIDDEN/,
  )
  assert.match(JSON.stringify(deniedDomain?.answer?.result?.contentItems), /domain_not_allowed/)
  assert.equal(controllerToolCalls(), 0)

  // 5. 浏览器访问白名单内域名但本机未启用 Device Chrome 时，明确拒绝且绝不回退到控制端桌面
  const noFallback = await pi.callTool(threadId, CLIENT_TOOL_NAMESPACE.browser, 'navigate', {
    url: 'https://booking.example.com/orders',
  })
  assert.equal(failureOf(noFallback?.answer), 'blocked')
  assert.match(
    JSON.stringify(noFallback?.answer?.result?.contentItems),
    /PRINCIPAL_POLICY_CONTROLLER_FORBIDDEN/,
  )
  assert.equal(controllerToolCalls(), 0)

  // 下一回合没有应用授权，即使上一回合曾放行、控制端仍在线，也不能列举或操作桌面。
  pi.end(threadId)
  const before = helperRequests.filter((item) => item.method === 'click').length
  const guest = env.connect()
  await guest.initialize(['harness', 'clientTools', DEVICE_COMPUTER_USE_EXTENSION])
  for (const [caller, apps] of [
    [controller, []],
    [guest, ['com.apple.TextEdit']],
  ] as const) {
    await caller.call('turn/start', {
      threadId,
      input: [{ type: 'text', text: 'test' }],
      [TURN_PRINCIPAL_POLICY_FIELD]: createTurnPrincipalPolicy({
        ...policy,
        principalId: 'bot',
        role: 'service',
        allowedApps: apps,
      }),
    })
    const denied = await pi.callTool(threadId, CLIENT_TOOL_NAMESPACE.computer, 'click', {
      app: 'com.apple.TextEdit',
      location: 'sessionDevice',
      x: 12,
      y: 34,
    })
    assert.match(JSON.stringify(denied?.answer), /PRINCIPAL_POLICY_APP_FORBIDDEN/)
    assert.equal(helperRequests.filter((item) => item.method === 'click').length, before)
    assert.equal(controllerToolCalls(), 0)
    pi.end(threadId)
  }
})
