import assert from 'node:assert/strict'
import { mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { type FeishuServiceConfig, FEISHU_METHOD as M } from '../../protocol/src/feishu.mjs'
import {
  RESTRICTED_AUTHORIZER_METHOD as AUTH,
  RESTRICTED_AUTHORIZER_EXTENSION,
} from '../../protocol/src/restricted-authorizer.mjs'
import { RESTRICTED_IM_TOOLS_NAMESPACE as im } from '../src/restricted-session.mjs'
import { FakeEngine, failureOf, resultOf } from './fake-engine.mjs'
import { FeishuFakeHarness } from './feishu-harness.mjs'
import { rig, TestClient } from './helpers.mjs'

const appId = 'cli_0123456789abcdef'
const chatId = 'oc_team'
const alice = 'ou_alice'
const bob = 'ou_bob'
const serviceId = 'orders'
const target = { targetKind: 'restricted_service', defaultServiceId: serviceId }
const managerId = 'm1'

async function setup(t: TestContext) {
  const pi = new FakeEngine('pi')
  const h = await FeishuFakeHarness.start(t, { upstreams: { pi } })
  const { admin, fake, env } = h
  const app = fake.addApp({ appId })
  fake.addChat({
    chatId,
    name: '测试群',
    bots: new Set([appId]),
    members: [{ openId: alice, name: '甲' }],
  })
  await h.configure(appId)
  const feishu = env.device.feishu
  assert.ok(feishu)
  await feishu.chats.sync(appId)
  const cwd = join(realpathSync(env.stateDir), 'orders')
  mkdirSync(cwd)
  const service: FeishuServiceConfig = {
    serviceId,
    enabled: true,
    cwd,
    harness: 'pi',
    memberOpenIds: [alice],
    allowedTools: ['read_message'],
    allowedApps: ['Calc'],
    allowedDomains: ['example.org'],
  }
  const dm = async (sender: string, parentId?: string) => {
    const message = fake.postMessage({
      chatId: `oc_p2p_${sender}`,
      chatType: 'p2p',
      sender,
      text: '测试私聊',
      ...(parentId ? { parentId } : {}),
    })
    await fake.push(appId, 'im.message.receive_v1', fake.receiveEvent(message))
    return message.message_id
  }
  const route = async () => (await admin.call(M.routeGet, { appId })).route
  const register = async () => {
    await admin.call(M.serviceRegister, { appId, service })
    await admin.call(M.routeSet, { appId, expectedRevision: 1, target })
  }
  return { pi, h, admin, fake, app, env, feishu, service, dm, route, register }
}

test('飞书服务注册要求外置鉴权：离线拒绝，注册后按本条私聊身份办理', async (t) => {
  const { h, env, service, register, dm, feishu, pi } = await setup(t)
  service.requireExternalAuthorizer = true
  await register()
  const failures: string[] = []
  feishu.onRestrictedUnhandled = (f) => {
    failures.push(f.code)
  }
  await dm(alice)
  await h.until(() => failures.length === 1)
  assert.deepEqual(failures, ['IM_TURN_DENIED'])
  assert.equal(pi.sent('thread/start').length, 0)
  const client = new TestClient((wire) =>
    env.device.attach({ ...wire, localDeviceSocket: true }, true),
  )
  t.after(() => client.close())
  await client.initialize(['harness', RESTRICTED_AUTHORIZER_EXTENSION])
  await client.call(AUTH.register, {})
  await dm(alice)
  const frame = await client.waitFor((f) => f.method === AUTH.authorizeTurn)
  assert.partialDeepStrictEqual(frame.params, {
    platform: 'feishu',
    botId: appId,
    serviceId,
    senderOpenId: alice,
    chatKind: 'p2p',
  })
  client.answer(frame.id, { allowed: true, rules: 'live-policy' })
  const { threadId } = await h.until(() => pi.sent('turn/start')[0])
  assert.match(JSON.stringify(pi.sent('thread/start')[0]), /live-policy/)
  pi.end(threadId)
  await env.device.restrictedIm.queue.drainIdle()
})

test('品牌配对：按确认时的私聊目标和成员范围显示名称', async (t) => {
  const { admin, fake, feishu, dm, service, env } = await setup(t)
  assert.equal((await admin.call(M.appList, {})).supportsPairingCopy, true)
  const lastText = () => JSON.parse(fake.messages.at(-1)?.content ?? '{}').text as string
  const request = async (sender: string) => {
    await dm(sender)
    await feishu.bindings.idle()
    const text = lastText()
    assert.match(text, /^【Example】.*\n.*in Example\./)
    assert.doesNotMatch(text, /Litch/)
    const code = /[A-Z2-9]{4}-[A-Z2-9]{4}/.exec(text)?.[0]
    assert.ok(code)
    return code
  }
  const approve = async (code: string) => {
    await admin.call(M.bindingApprove, { appId, code })
    await feishu.bindings.idle()
    assert.match(lastText(), /^【Example】已配对/)
    assert.doesNotMatch(lastText(), /Litch|经理|orders/)
    return lastText()
  }
  const ref = { appId, expectedRevision: 1, target: null }
  for (const hostBrand of [' ', 'x\ny', 'x'.repeat(257)])
    assert.equal((await admin.fails(M.routeSet, { ...ref, hostBrand })).code, -32602)
  await admin.call(M.routeSet, { ...ref, hostBrand: 'Example' })
  assert.match(await approve(await request('ou_first')), /等待管理员/)
  const a = await request(alice)
  const b = await request(bob)
  const c = await request('ou_third')
  env.device.managers.store.saveManager({
    id: managerId,
    name: '小禾',
    status: 'active',
    threadId: 't1',
  } as never)
  await admin.call(M.routeSet, {
    appId,
    expectedRevision: 2,
    target: {
      targetKind: 'manager',
      managerId,
      ownerPrincipalId: 'ou_third',
    },
  })
  assert.match(await approve(c), /小禾.*\n.*小禾/)
  await admin.call(M.serviceRegister, { appId, service: { ...service, assistantLabel: '客服' } })
  await admin.call(M.routeSet, { appId, expectedRevision: 3, target })
  assert.match(await approve(a), /客服.*\n.*客服/)
  assert.doesNotMatch(await approve(b), /客服|小禾/)
})

test('管理方法先检查扩展、管理员权限，再严格校验参数；公有查询不暴露路由', async (t) => {
  const { env, admin, service, register, fake, h } = await setup(t)
  const reader = env.connect()
  const undeclared = env.connect()
  t.after(() => {
    reader.close()
    undeclared.close()
  })
  await reader.initialize(['harness', 'litchFeishu'])
  await undeclared.initialize()
  for (const method of [
    M.routeGet,
    M.routeSet,
    M.routeGroupSet,
    M.serviceList,
    M.serviceRegister,
    M.serviceUpdate,
    M.serviceRemove,
    M.testSend,
    M.testGet,
  ]) {
    assert.equal((await undeclared.fails(method, {})).data?.litch, 'extensionRequired')
    assert.equal((await reader.fails(method, {})).data?.litch, 'deviceAdminRequired')
    assert.equal((await admin.fails(method, { invalid: true })).code, -32602)
  }
  for (const patch of [
    { permission: ':danger-full-access' },
    { allowedTools: ['litch_computer'] },
    { cwd: 'relative' },
    { memberOpenIds: ['*'] },
  ])
    assert.equal(
      (await admin.fails(M.serviceRegister, { appId, service: { ...service, ...patch } })).code,
      -32602,
    )
  await register()
  assert.equal('binding' in (await reader.call(M.appGet, { appId })).app, false)
  assert.equal('binding' in (await reader.call(M.appList, {})).apps[0], false)
  const other = 'cli_2222222222222222'
  fake.addApp({ appId: other })
  await h.configure(other)
  assert.equal(
    (await admin.fails(M.serviceRegister, { appId: other, service })).message,
    'feishu_service_taken',
  )
  assert.equal(
    (await admin.fails(M.serviceUpdate, { appId: other, service, expectedRevision: 1 })).message,
    'feishu_service_not_found',
  )
  const denied = await admin.fails(M.routeSet, { appId: other, expectedRevision: 1, target })
  assert.equal(denied.message, 'feishu_service_not_found')
  assert.equal(
    await env.device.restrictedIm.getService(serviceId)?.resolvePrincipalPolicy({
      serviceId,
      platform: 'dingtalk',
      botId: appId,
      senderId: alice,
      chatKind: 'p2p',
      chatId,
      messageId: 'om_a',
    }),
    null,
  )
})

test('旧经理和新私人目标默认拒绝非本人；同值更新保留确认，换经理重置确认', async (t) => {
  const { admin, env, route, dm, feishu, fake } = await setup(t)
  for (const id of [managerId, 'm2'])
    env.device.managers.store.saveManager({ id, threadId: `t${id}` } as never)
  const legacy = feishu.store.app(appId)
  assert.ok(legacy)
  feishu.store.saveApp({ ...legacy, creatorOpenId: bob })
  await admin.call(M.appUpdate, { appId, managerId, expectedRevision: 1 })
  assert.equal((await route()).target.allowOthersConfirmed, false)
  for (const sender of [alice, bob]) {
    await dm(sender)
    await feishu.bindings.idle()
    const text = JSON.parse(fake.messages.at(-1)?.content ?? '{}').text
    const code = /[A-Z2-9]{4}-[A-Z2-9]{4}/.exec(text)?.[0]
    assert.ok(code)
    await admin.call(M.bindingApprove, { appId, code })
    await feishu.bindings.idle()
  }
  const blocked = await dm(bob)
  assert.equal(feishu.messages.get(appId, blocked), null)
  assert.equal(feishu.inbox.list(managerId, ['queued']).length, 0)
  assert.ok(
    feishu.store
      .auditEntries(appId)
      .some(
        (e) => e.detail?.messageId === blocked && e.detail.code === 'IM_MANAGER_OTHERS_UNCONFIRMED',
      ),
  )
  const personal = { targetKind: 'manager', managerId, ownerPrincipalId: alice }
  await admin.call(M.routeSet, { appId, expectedRevision: 2, target: personal })
  assert.deepEqual((await route()).target, { ...personal, allowOthersConfirmed: false })
  await dm(bob)
  const owner = await dm(alice)
  assert.deepEqual(
    feishu.inbox.list(managerId, ['queued']).map((e) => e.messageId),
    [owner],
  )
  await admin.call(M.routeSet, {
    appId,
    expectedRevision: 3,
    target: { ...personal, allowOthersConfirmed: true },
  })
  await admin.call(M.appUpdate, { appId, expectedRevision: 4, managerId, ackReaction: 'none' })
  assert.equal((await route()).target.allowOthersConfirmed, true)
  const allowed = await dm(bob)
  assert.equal(feishu.inbox.list(managerId, ['queued'])[0]?.messageId, allowed)
  await admin.call(M.appUpdate, { appId, expectedRevision: 5, managerId: 'm2' })
  assert.deepEqual((await route()).target, {
    targetKind: 'manager',
    managerId: 'm2',
    allowOthersConfirmed: false,
  })
})

test('只给已接入群覆盖；应用属性回传 null 不丢路由，重启能按覆盖执行，显式换经理解除引用', async (t) => {
  const { admin, env, h, pi, fake, app, register, service, route, feishu } = await setup(t)
  await register()
  const second = { ...service, serviceId: 'finance' }
  await admin.call(M.serviceRegister, { appId, service: second })
  const override = { appId, expectedRevision: 2, chatId, serviceId: 'finance' }
  assert.equal((await admin.fails(M.routeGroupSet, override)).message, 'feishu_chat_not_admitted')
  await admin.call(M.chatAccess, {
    appId,
    chatId,
    expectedRevision: feishu.chats.get(appId, chatId).revision,
    speech: 'free',
    wakeBound: false,
    wakers: [],
    retentionDays: 30,
    reviewTtlHours: 24,
  })
  await feishu.records.idle()
  await admin.call(M.routeGroupSet, override)
  assert.equal((await admin.fails(M.routeGroupSet, override)).message, 'feishu_revision_conflict')
  await admin.call(M.appUpdate, { appId, expectedRevision: 3, ackReaction: 'none' })
  await admin.call(M.appUpdate, { appId, expectedRevision: 4, managerId: null, enabled: true })
  const expected = await route()
  assert.deepEqual(expected.target, { ...target, groupRouteOverrides: { [chatId]: 'finance' } })
  assert.equal(
    (await admin.fails(M.serviceRemove, { appId, expectedRevision: 1, serviceId: 'finance' }))
      .message,
    'feishu_service_in_use',
  )
  admin.close()
  await env.device.close()
  const restarted = rig(
    { pi },
    {},
    { stateDir: env.stateDir, feishu: { fixture: { origin: fake.origin } } },
  )
  const next = new TestClient((wire) => restarted.device.attach(wire, true))
  try {
    await next.initialize(['harness', 'litchFeishu'])
    assert.deepEqual((await next.call(M.routeGet, { appId })).route, expected)
    assert.equal((await next.call(M.serviceList, { appId })).services.length, 2)
    await h.until(
      () =>
        fake.connected(appId) === 1 &&
        restarted.device.feishu?.app(appId).connection.state === 'connected',
    )
    const message = fake.postMessage({
      chatId,
      sender: alice,
      text: '@_user_1 查询',
      mentions: [{ openId: app.botOpenId, name: '机器人' }],
    })
    await fake.push(appId, 'im.message.receive_v1', fake.receiveEvent(message))
    const record = await h.until(() =>
      restarted.device.restrictedSessions.list().find((row) => pi.running(row.threadId)),
    )
    assert.equal(record.serviceId, 'finance')
    pi.end(record.threadId)
    await restarted.device.restrictedIm.queue.drainIdle()
    assert.deepEqual(
      (await next.call(M.routeGroupSet, { ...override, expectedRevision: 5, serviceId: null }))
        .route.target,
      target,
    )
    await next.call(M.serviceRemove, { appId, expectedRevision: 1, serviceId: 'finance' })
    restarted.device.managers.store.saveManager({ id: managerId, threadId: 't1' } as never)
    await next.call(M.appUpdate, { appId, expectedRevision: 6, managerId })
    assert.deepEqual((await next.call(M.routeGet, { appId })).route.target, {
      targetKind: 'manager',
      managerId,
      allowOthersConfirmed: false,
    })
    await next.call(M.serviceRemove, { appId, expectedRevision: 1, serviceId })
    assert.equal(restarted.device.restrictedIm.getService(serviceId), null)
  } finally {
    next.close()
    await restarted.device.close()
  }
})

test('受管回合只使用成员策略、独立目录和工具白名单，收紧后立即拒绝旧工具和待办', async (t) => {
  const { h, env, admin, service, register, dm, pi, feishu } = await setup(t)
  await register()
  const deniedId = await dm(bob)
  await env.device.restrictedIm.queue.drainIdle()
  assert.equal(pi.sent('turn/start').length, 0)
  assert.ok(
    feishu.store
      .auditEntries(appId)
      .some(
        (e) => e.detail?.messageId === deniedId && e.detail.code === 'IM_PRINCIPAL_UNAUTHORIZED',
      ),
  )
  const first = await dm(alice)
  const { threadId } = await h.until(() =>
    env.device.restrictedSessions.list().find((row) => pi.running(row.threadId)),
  )
  const start = pi.sent('thread/start')[0]
  assert.equal(start.permissions, ':read-only')
  assert.equal(start.cwd, service.cwd)
  assert.deepEqual(
    start.dynamicTools.map((s: { name: string }) => s.name),
    [im],
  )
  assert.deepEqual(
    start.dynamicTools[0].tools.map((s: { name: string }) => s.name),
    ['read_message'],
  )
  const policy = env.device.turnPolicies.requireTurnPolicy(threadId)
  assert.equal(policy.principalId, alice)
  assert.equal(policy.workspaceRoot, service.cwd)
  assert.deepEqual(policy.allowedApps, ['calc'])
  assert.deepEqual(policy.allowedDomains, ['example.org'])
  assert.equal(policy.canUseControllerDevice, false)
  const call = async (name: string, tool: string) =>
    (await pi.callTool(threadId, name, tool, {}))?.answer
  assert.equal(resultOf(await call(im, 'read_message')).messageId, first)
  assert.equal(failureOf(await call(im, 'reply')), 'blocked')
  assert.equal(failureOf(await call('litch_feishu', 'feishu_chats')), 'blocked')
  assert.equal(env.device.restrictedSessions.isToolAllowed(threadId, 'litch_computer'), false)
  assert.match(
    (await admin.fails('turn/start', { threadId, input: [] })).message,
    /IDENTITY_LOCKED/,
  )
  pi.end(threadId)
  await env.device.restrictedIm.queue.drainIdle()
  const resumed = await dm(alice)
  await h.until(() => pi.running(threadId))
  assert.equal(resultOf(await call(im, 'read_message')).messageId, resumed)
  const resume = pi.sent('thread/resume').at(-1)
  assert.equal(resume?.cwd, service.cwd)
  assert.equal(resume?.permissions, ':read-only')
  assert.equal(resume?.dynamicTools, undefined)
  const pending = await dm(alice)
  const update = { appId, expectedRevision: 1, service: { ...service, memberOpenIds: [bob] } }
  assert.equal((await admin.call(M.serviceUpdate, update)).service.revision, 2)
  assert.equal((await admin.fails(M.serviceUpdate, update)).message, 'feishu_revision_conflict')
  assert.equal(failureOf(await call(im, 'read_message')), 'blocked')
  pi.end(threadId)
  await env.device.restrictedIm.queue.drainIdle()
  assert.ok(
    feishu.store
      .auditEntries(appId)
      .some((e) => e.detail?.messageId === pending && e.action === 'restricted_rejected'),
  )
  assert.equal(pi.sent('turn/start').length, 2)
  await admin.call(M.routeSet, { appId, expectedRevision: 2, target: null })
  await admin.call(M.serviceRemove, { appId, serviceId, expectedRevision: 2 })
  assert.deepEqual((await admin.call(M.serviceList, { appId })).services, [])
})

test('探针仅发给授权成员，平台确认、幂等和本人引用回复分开核对；失败返回平台码', async (t) => {
  const { admin, fake, register, dm, pi, feishu } = await setup(t)
  await register()
  const request = { appId, operationId: 'probe-001' }
  assert.equal(
    (await admin.fails(M.testSend, { ...request, openId: bob })).message,
    'feishu_test_user_not_authorized',
  )
  const send = () => admin.call(M.testSend, { ...request, openId: alice })
  const [first, again] = await Promise.all([send(), send()])
  assert.deepEqual(first, again)
  assert.equal(fake.sent.length, 1)
  assert.equal(first.receipt.messageId, fake.sent[0]?.messageId)
  assert.equal(first.receipt.reply, undefined)
  assert.equal(
    (await admin.fails(M.testSend, { ...request, openId: bob })).message,
    'feishu_operation_conflict',
  )
  const reply = await dm(alice, first.receipt.messageId)
  assert.equal((await admin.call(M.testGet, request)).receipt.reply.messageId, reply)
  assert.equal(feishu.messages.get(appId, reply), null)
  assert.equal(pi.sent('turn/start').length, 0)
  fake.sendFaults.push({ kind: 'error', code: 230002 })
  assert.equal(
    (await admin.fails(M.testSend, { appId, operationId: 'probe-error', openId: alice })).message,
    'feishu_not_found_230002',
  )
})

test('受限飞书群聊：允许 reply 且守则未写工具提示时自动兜底回群，显式调用 reply 不重复发信', async (t) => {
  const { admin, fake, app, env, feishu, pi, h, service } = await setup(t)
  await admin.call(M.serviceRegister, {
    appId,
    service: {
      ...service,
      allowedTools: ['read_message', 'reply'],
      rules: '仅回答口令，不提工具。',
    },
  })
  await admin.call(M.routeSet, { appId, expectedRevision: 1, target })
  await admin.call(M.chatAccess, {
    appId,
    chatId,
    expectedRevision: feishu.chats.get(appId, chatId).revision,
    speech: 'free',
    wakeBound: false,
    wakers: [],
    retentionDays: 30,
    reviewTtlHours: 24,
  })
  await feishu.records.idle()
  const askGroup = async (text: string) => {
    const message = fake.postMessage({
      chatId,
      sender: alice,
      text: `@_user_1 ${text}`,
      mentions: [{ openId: app.botOpenId, name: '测试机器人' }],
    })
    await fake.push(appId, 'im.message.receive_v1', fake.receiveEvent(message))
    return message.message_id
  }

  // 1. 仅输出最终回答未调 reply -> 兜底发回原群
  const firstId = await askGroup('请报口令')
  await h.until(() => pi.sent('turn/start').length === 1)
  assert.match(
    String(pi.sent('turn/start')[0]?.input?.[0]?.text ?? ''),
    /litch_restricted_im\.reply/,
  )
  const threadId = pi.sent('turn/start')[0].threadId as string
  pi.end(threadId, 'completed', '飞书口令 9527')
  await env.device.restrictedIm.queue.drainIdle()
  assert.equal(fake.sent.length, 1)
  assert.equal(fake.sent[0]?.path, `/open-apis/im/v1/messages/${firstId}/reply`)
  assert.equal(JSON.parse(String(fake.sent[0]?.body.content)).text, '飞书口令 9527')

  // 2. 显式调用 reply 后再结束 -> 不重复发送
  const secondId = await askGroup('再来一次')
  await h.until(() => pi.sent('turn/start').length === 2)
  const called = await pi.callTool(threadId, im, 'reply', { text: '飞书显式回复' })
  assert.equal(called?.answer?.result?.success, true)
  pi.end(threadId, 'completed', '已完成回复')
  await env.device.restrictedIm.queue.drainIdle()
  assert.equal(fake.sent.length, 2)
  assert.equal(fake.sent[1]?.path, `/open-apis/im/v1/messages/${secondId}/reply`)
  assert.equal(JSON.parse(String(fake.sent[1]?.body.content)).text, '飞书显式回复')
})
