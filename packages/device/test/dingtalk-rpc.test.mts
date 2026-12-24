import assert from 'node:assert/strict'
import { mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { DINGTALK_EXTENSION, DINGTALK_METHOD as M } from '../../protocol/src/dingtalk.mjs'
import {
  RESTRICTED_AUTHORIZER_METHOD as AUTH,
  RESTRICTED_AUTHORIZER_EXTENSION,
} from '../../protocol/src/restricted-authorizer.mjs'
import type { AuthorizeTurn, TurnAuthorizationRequest } from '../src/restricted-authorization.mjs'
import { APP_KEY, CORP, EMPLOYEE, FakeDingTalk, GROUP, ROBOT, SECRET } from './dingtalk-fake.mjs'
import { FakeEngine } from './fake-engine.mjs'
import { rig, TestClient } from './helpers.mjs'
import { until } from './tree-kit.mjs'

const botId = 'support',
  managerId = 'manager1',
  serviceId = 'orders'
const credentials = { appKey: APP_KEY, appSecret: SECRET, robotCode: ROBOT, corpId: CORP }
const bot = { botId, ...credentials, target: null }
const target = { targetKind: 'restricted_service', defaultServiceId: serviceId }
const manager = { targetKind: 'manager', managerId, ownerPrincipalId: EMPLOYEE }
const group = { botId, id: GROUP, name: '群', mode: 'free' }
const version = (expectedRevision: number) => ({ botId, expectedRevision })
const extensions = ['harness', DINGTALK_EXTENSION]

async function setup(t: TestContext, authorizeTurn?: AuthorizeTurn) {
  const fake = new FakeDingTalk()
  await fake.start()
  const pi = new FakeEngine('pi')
  const options = {
    dingtalk: { fixture: { origin: fake.origin, batchSeconds: 60, reconnectMs: 100 } },
    ...(authorizeTurn ? { authorizeTurn } : {}),
  }
  let env = rig({ pi }, {}, options)
  const connect = async () => {
    const client = new TestClient((wire) => env.device.attach(wire, true))
    await client.initialize(extensions)
    return client
  }
  let admin = await connect()
  t.after(async () => {
    admin.close()
    await env.close()
    await fake.close()
  })
  const cwd = join(realpathSync(env.stateDir), 'workspace')
  mkdirSync(cwd)
  const service = {
    serviceId,
    cwd,
    harness: 'pi',
    enabled: true,
    memberStaffIds: [EMPLOYEE],
    rules: '仅核对订单',
  }
  const dt = env.device.dingtalk
  assert.ok(dt)
  const start = async () => {
    await admin.call(M.botConfigure, bot)
    await admin.call(M.serviceRegister, { botId, service })
    await admin.call(M.routeSet, { ...version(1), target })
    await until(() => fake.connections === 1, '连接')
  }
  const restart = async () => {
    const stateDir = env.stateDir
    admin.close()
    await env.device.close()
    env = rig({ pi }, {}, { ...options, stateDir })
    admin = await connect()
    return { admin, env }
  }
  return { admin, fake, pi, env, dt, service, start, restart }
}

test('声明和管理员检查先于参数；多机器人独立回读、无凭据，异步并发和删除重建不接受旧版本', async (t) => {
  const { admin, env, service } = await setup(t)
  const remote = env.connect(),
    plain = env.connect()
  t.after(() => {
    remote.close()
    plain.close()
  })
  await remote.initialize(extensions)
  await plain.initialize()
  for (const method of Object.values(M)) {
    assert.equal((await plain.fails(method, {})).data.litch, 'extensionRequired')
    if (method !== M.state && method !== M.botGet && method !== M.botList)
      assert.equal((await remote.fails(method, {})).data.litch, 'deviceAdminRequired')
    assert.equal((await admin.fails(method, { bad: true })).code, -32602)
  }
  const input = { ...bot, enabled: false }
  await admin.call(M.botConfigure, input)
  const writes = await Promise.allSettled(
    ['甲', '乙'].map((name) => admin.call(M.botConfigure, { ...input, name, expectedRevision: 1 })),
  )
  assert.equal(writes.filter((w) => w.status === 'fulfilled').length, 1)
  assert.equal(
    writes.find((w) => w.status === 'rejected')?.reason.message,
    'dingtalk_revision_conflict',
  )
  await admin.call(M.botConfigure, { ...input, botId: 'other', appKey: 'other-key' })
  await admin.call(M.serviceRegister, { botId, service })
  await admin.call(M.routeSet, { ...version(2), target })
  assert.equal(
    (await admin.fails(M.routeSet, { botId: 'other', expectedRevision: 1, target })).message,
    'dingtalk_service_not_found',
  )
  assert.equal(
    (await admin.fails(M.serviceRegister, { botId: 'other', service })).message,
    'dingtalk_service_taken',
  )
  assert.deepEqual((await admin.call(M.botGet, { botId })).bot.target, target)
  const list = await remote.call(M.botList, {})
  assert.equal(list.admin, false)
  assert.equal(list.bots.length, 2)
  assert.equal((await remote.call(M.botGet, { botId })).bot.target, null)
  assert.doesNotMatch(
    remote.raw.join(''),
    /example-app|example-test-secret|example-robot|other-key|orders|credential|workspace/,
  )
  assert.equal((await admin.fails(M.botRemove, version(3))).message, 'dingtalk_service_in_use')
  await admin.call(M.routeSet, { ...version(3), target: null })
  await admin.call(M.serviceRemove, { ...version(1), serviceId })
  await admin.call(M.botRemove, version(4))
  assert.equal((await admin.call(M.botConfigure, input)).bot.revision, 5)
  assert.equal(
    (await admin.fails(M.botEnable, { ...version(1), enabled: true })).message,
    'dingtalk_revision_conflict',
  )
})

test('旧请求无本人不放行；绑定后默认仅本人私聊，显式确认才能接收其他成员和群，收紧后旧请求不可用', async (t) => {
  const { env, admin, dt, fake } = await setup(t)
  env.device.managers.store.saveManager({
    id: managerId,
    status: 'active',
    name: '经理',
    threadId: 't',
  } as never)
  const legacy = await admin.call(M.update, { ...credentials, action: 'configure', managerId })
  assert.equal(legacy.managerId, managerId)
  assert.equal('target' in legacy, false)
  await until(() => fake.connections === 1, '默认机器人')
  const ref = { botId: 'default' }
  await admin.call(M.update, { action: 'member', userId: EMPLOYEE, name: '本人' })
  await admin.call(M.memberSet, { ...ref, expectedRevision: 2, userId: 'other', name: '其他' })
  await admin.call(M.groupSet, { ...group, ...ref, expectedRevision: 3 })
  const scope = dt.store.config()?.scope
  assert.ok(scope)
  await fake.push(fake.message('before'))
  assert.equal(dt.store.records(scope).length, 0)
  const route = async (expectedRevision: number, value: unknown) =>
    (await admin.call(M.routeSet, { ...ref, expectedRevision, target: value })).route
  assert.deepEqual((await route(4, manager)).target, { ...manager, allowOthersConfirmed: false })
  const send = async (prefix: string) => {
    await fake.push(fake.message(prefix + '-owner'))
    await fake.push(fake.message(prefix + '-other', { senderStaffId: 'other' }))
    await fake.push(
      fake.message(prefix + '-group', {
        conversationType: '2',
        conversationId: GROUP,
        isInAtList: true,
      }),
    )
  }
  await send('closed')
  assert.deepEqual(
    dt.store.records(scope).map((r) => r.message.id),
    ['closed-owner'],
  )
  await route(5, { ...manager, allowOthersConfirmed: true })
  await send('open')
  assert.equal(dt.store.records(scope).length, 4)
  await route(6, manager)
  assert.deepEqual(
    dt.store
      .records(scope)
      .filter((r) => dt.allowed(r))
      .map((r) => r.message.id),
    ['closed-owner', 'open-owner'],
  )
  await route(7, null)
  await send('unbound')
  assert.equal(dt.store.records(scope).length, 4)
})

test('服务版本、目录隔离和群准入：恢复后按覆盖办理，撤销群同步移除覆盖，不准用经理或跨机器人服务', async (t) => {
  const requests: TurnAuthorizationRequest[] = []
  const { start, admin, env, service, restart, pi, fake } = await setup(t, async (request) => {
    requests.push(request)
    return { allowed: true }
  })
  await start()
  const dir = join(realpathSync(env.stateDir), 'skills')
  mkdirSync(dir)
  const updated = { ...service, skillDirs: [dir], isolateUserSkills: true }
  assert.equal(
    (await admin.call(M.serviceUpdate, { ...version(1), service: updated })).service.revision,
    2,
  )
  assert.equal(
    (await admin.fails(M.serviceUpdate, { ...version(1), service })).message,
    'dingtalk_revision_conflict',
  )
  assert.equal(
    (await admin.fails(M.serviceRemove, { ...version(2), serviceId })).message,
    'dingtalk_service_in_use',
  )
  const override = { botId, groupId: GROUP, serviceId: 'delivery' }
  await admin.call(M.serviceRegister, {
    botId,
    service: { ...service, serviceId: override.serviceId },
  })
  assert.equal(
    (await admin.fails(M.routeGroupSet, { ...override, expectedRevision: 2 })).message,
    'dingtalk_group_not_admitted',
  )
  await admin.call(M.groupSet, { ...group, expectedRevision: 2 })
  env.device.managers.store.saveManager({
    id: managerId,
    status: 'active',
    name: '经理',
    threadId: 't',
  } as never)
  assert.equal(
    (await admin.fails(M.routeGroupSet, { ...override, expectedRevision: 3, serviceId: managerId }))
      .message,
    'IM_OVERRIDE_MANAGER_FORBIDDEN',
  )
  const set = async (expectedRevision: number, id: string | null) =>
    (await admin.call(M.routeGroupSet, { ...override, expectedRevision, serviceId: id })).route
  await set(3, 'delivery')
  assert.deepEqual((await set(4, null)).target, target)
  const route = await set(5, 'delivery')
  assert.equal(route.target.groupRouteOverrides[GROUP], 'delivery')
  assert.equal(
    (await admin.fails(M.serviceRemove, { ...version(1), serviceId: 'delivery' })).message,
    'dingtalk_service_in_use',
  )
  const next = await restart()
  await until(() => fake.connections === 2, '恢复连接')
  assert.deepEqual((await next.admin.call(M.routeGet, { botId })).route, route)
  assert.equal((await next.admin.call(M.serviceList, { botId })).services.length, 2)
  const installed = next.env.device.restrictedIm.getService(serviceId)
  assert.deepEqual(installed?.skillDirs, [dir])
  assert.equal(installed?.isolateUserSkills, true)
  assert.equal(installed?.rules, service.rules)
  const groupMsg = { conversationType: '2', conversationId: GROUP, isInAtList: true }
  await fake.push(fake.message('group', { ...groupMsg, senderUnionId: 'union' }))
  await until(() => pi.seen.some((r) => r.method === 'turn/start'), '按群办理')
  assert.deepEqual(requests, [
    {
      botId,
      platform: 'dingtalk',
      serviceId: 'delivery',
      chatId: GROUP,
      chatKind: 'group',
      senderOpenId: EMPLOYEE,
      senderUserId: EMPLOYEE,
      senderUnionId: 'union',
      corpId: CORP,
      staffId: EMPLOYEE,
      unionId: 'union',
    },
  ])
  const result = await next.admin.call(M.groupSet, { ...group, expectedRevision: 6, remove: true })
  assert.deepEqual(result.bot.target, target)
  assert.equal(result.bot.revision, 7)
  await next.admin.call(M.serviceRemove, { ...version(1), serviceId: 'delivery' })
  assert.equal(next.env.device.restrictedIm.getService('delivery'), null)
})

test('钉钉服务更新后重启保留强制鉴权，Stream 逐条传递企业、员工和统一身份', async (t) => {
  const { start, admin, service, restart, fake, pi } = await setup(t)
  await start()
  await admin.call(M.serviceUpdate, {
    ...version(1),
    service: { ...service, requireExternalAuthorizer: true },
  })
  const { env } = await restart()
  await until(() => fake.connections === 2, '重新连接')
  const dt = env.device.dingtalk
  assert.ok(dt)
  const failures: string[] = []
  dt.onRestrictedUnhandled = (f) => {
    failures.push(f.code)
  }
  await fake.push(fake.message('absent'))
  await until(() => failures.length === 1, '无鉴权连接')
  const client = new TestClient((wire) =>
    env.device.attach({ ...wire, localDeviceSocket: true }, true),
  )
  t.after(() => client.close())
  await client.initialize(['harness', RESTRICTED_AUTHORIZER_EXTENSION])
  await client.call(AUTH.register, {})
  await fake.push(fake.message('deny', { senderUnionId: 'union' }))
  const frame = await client.waitFor((f) => f.method === AUTH.authorizeTurn)
  assert.partialDeepStrictEqual(frame.params, {
    platform: 'dingtalk',
    botId,
    serviceId,
    corpId: CORP,
    staffId: EMPLOYEE,
    unionId: 'union',
    senderOpenId: EMPLOYEE,
    senderUserId: EMPLOYEE,
    senderUnionId: 'union',
  })
  client.answer(frame.id, { allowed: false })
  await until(() => failures.length === 2, '外置拒绝')
  assert.deepEqual(failures, ['IM_TURN_DENIED', 'IM_TURN_DENIED'])
  assert.equal(pi.sent('thread/start').length, 0)
  await fake.push(fake.message('allow'))
  const next = await client.waitFor((f) => f.method === AUTH.authorizeTurn && f.id !== frame.id)
  client.answer(next.id, { allowed: true })
  await until(() => pi.sent('turn/start').length === 1, '重新授权')
  pi.end(pi.sent('turn/start')[0].threadId)
  await env.device.restrictedIm.queue.drainIdle()
})

test('回环钉钉 Stream 到设备鉴权：成员不符、拒绝、抛错、超时均不进引擎，下一条重新授权', async (t) => {
  let count = 0
  const { start, dt, env, pi, fake } = await setup(t, async () => {
    count++
    if (count === 1) return { allowed: false, denialMessage: '未授权' }
    if (count === 2) throw new Error('internal-secret')
    if (count === 3) return new Promise<never>(() => {})
    return { allowed: true }
  })
  await start()
  const dispatcher = env.device.restrictedIm
  const installed = dispatcher.getService(serviceId)
  assert.ok(installed)
  dispatcher.registerService({ ...installed, authorizeTimeoutMs: 40 })
  const failures: string[] = []
  dt.onRestrictedUnhandled = (f) => {
    failures.push(f.code)
  }
  await fake.push(fake.message('unbound', { senderStaffId: 'other' }))
  await until(() => failures.length === 1, '名单不匹配')
  assert.equal(count, 0)
  for (const id of ['deny', 'exception', 'timeout']) await fake.push(fake.message(id))
  await until(() => failures.length === 4, '回合拒绝')
  assert.deepEqual(failures, [
    'IM_PRINCIPAL_UNAUTHORIZED',
    'IM_TURN_DENIED',
    'IM_TURN_DENIED',
    'IM_TURN_DENIED',
  ])
  assert.equal(
    pi.seen.some((r) => r.method === 'turn/start' || r.method === 'thread/start'),
    false,
  )
  assert.equal(fake.sent.length, 3)
  assert.doesNotMatch(JSON.stringify(fake.sent), /internal-secret/)
  await fake.push(fake.message('allow'))
  await until(() => pi.seen.some((r) => r.method === 'turn/start'), '重新授权')
  assert.equal(count, 4)
})

test('自测仅发给授权员工，回执区分平台和私聊回信；结果未知时重启不重发', async (t) => {
  const { start, admin, fake, dt, restart } = await setup(t)
  await start()
  const ref = { botId, operationId: 'probe_123' }
  const send = { ...ref, userId: EMPLOYEE }
  assert.equal(
    (await admin.fails(M.testSend, { ...send, userId: 'other' })).message,
    'dingtalk_test_user_not_authorized',
  )
  await Promise.all([admin.call(M.testSend, send), admin.call(M.testSend, send)])
  assert.equal(fake.sent.length, 1)
  const read = async () => (await admin.call(M.testGet, ref)).receipt
  assert.equal((await read()).processQueryKey, 'fixture-receipt')
  assert.equal(
    (await admin.fails(M.testSend, { ...send, userId: 'other' })).message,
    'dingtalk_operation_conflict',
  )
  const code = JSON.parse(String(fake.sent[0]?.body.msgParam)).content.split('\n').at(-1)
  const text = { content: code }
  await fake.push(fake.message('spoof', { text, senderStaffId: 'other' }))
  await fake.push(
    fake.message('group', { text, conversationType: '2', conversationId: GROUP, isInAtList: true }),
  )
  assert.equal((await read()).reply, undefined)
  await fake.push(fake.message('reply', { text }))
  await fake.push(fake.message('duplicate', { text }))
  assert.equal((await read()).reply.messageId, 'reply')
  assert.equal(dt.store.db.prepare('SELECT COUNT(*) AS n FROM dt_inbox').get()?.n, 0)
  fake.dropResponse = true
  const unknown = { ...send, operationId: 'probe_456' }
  assert.equal((await admin.call(M.testSend, unknown)).receipt.status, 'unknown')
  const next = await restart()
  assert.equal((await next.admin.call(M.testSend, unknown)).receipt.status, 'unknown')
  assert.equal((await next.admin.call(M.testGet, ref)).receipt.reply.messageId, 'reply')
  assert.equal(fake.sent.length, 2)
})

test('机器人独立报告在线时间、停用缺口与重新连接；复用旧版本不能停用', async (t) => {
  const { admin, fake } = await setup(t)
  await admin.call(M.botConfigure, bot)
  await admin.call(M.botConfigure, { ...bot, botId: 'other', appKey: 'second', enabled: false })
  const get = async (id = botId) => (await admin.call(M.botGet, { botId: id })).bot
  await until(async () => (await get()).connection === 'online', '在线')
  assert.ok((await get()).connectedAt)
  const disabled = (await admin.call(M.botEnable, { ...version(1), enabled: false })).bot
  assert.equal(disabled.connection, 'disabled')
  assert.equal(disabled.connectedAt, null)
  assert.equal(disabled.gaps[0].to, null)
  await admin.call(M.botEnable, { ...version(2), enabled: true })
  await until(
    async () => fake.connections === 2 && (await get()).connection === 'online',
    '重新连接',
  )
  assert.ok((await get()).gaps[0].to)
  assert.deepEqual((await get('other')).gaps, [])
  assert.equal(
    (await admin.fails(M.botEnable, { ...version(1), enabled: false })).message,
    'dingtalk_revision_conflict',
  )
})

test('首次绑定与目标来回切换保留本人成员、群准入与连接记录；test/send 一次通过且隔离旧经理请求', async (t) => {
  const { admin, env, dt, fake, service } = await setup(t)
  env.device.managers.store.saveManager({
    id: managerId,
    status: 'active',
    name: '私人助手',
    threadId: 't-mgr',
  } as never)
  await admin.call(M.botConfigure, bot)
  await until(() => fake.connections === 1, '首次连接在线')
  const registered = (
    await admin.call(M.memberSet, { ...version(1), userId: EMPLOYEE, name: '本人' })
  ).bot
  assert.equal(registered.members.length, 1)
  const withGroup = (await admin.call(M.groupSet, { ...group, expectedRevision: 2 })).bot
  assert.equal(withGroup.groups.length, 1)

  // 从 target:null 首次绑定到私人助手：成员与群不丢失，test/send 与 test/get 一次通过
  await admin.call(M.routeSet, { ...version(3), target: manager })
  const afterBind = (await admin.call(M.botGet, { botId })).bot
  assert.deepEqual(afterBind.members, [{ userId: EMPLOYEE, name: '本人' }])
  assert.deepEqual(afterBind.groups, [{ id: GROUP, name: '群', mode: 'free' }])
  const probe1 = (
    await admin.call(M.testSend, { botId, operationId: 'probe_first_bind', userId: EMPLOYEE })
  ).receipt
  assert.equal(probe1.status, 'sent')
  const code1 = JSON.parse(String(fake.sent[0]?.body.msgParam)).content.split('\n').at(-1)
  await fake.push(fake.message('probe-reply-1', { text: { content: code1 } }))
  assert.equal(
    (await admin.call(M.testGet, { botId, operationId: 'probe_first_bind' })).receipt.reply
      .messageId,
    'probe-reply-1',
  )

  // 私人助手收一条旧消息，后续切换目标后旧记录必须隔离
  await fake.push(fake.message('old-manager-dm', { text: { content: '旧私聊' } }))
  const scopeBeforeSwitch = dt.store.bot(botId)?.scope
  assert.ok(scopeBeforeSwitch)
  const oldRecords = dt.store.records(scopeBeforeSwitch)
  assert.equal(oldRecords.length, 1)
  const [firstOld] = oldRecords
  assert.ok(firstOld)
  assert.equal(dt.allowed(firstOld), true)

  // 切到受限服务与群路由覆盖：成员与准入群保留，可直接配置按群覆盖
  await admin.call(M.serviceRegister, { botId, service })
  await admin.call(M.serviceRegister, {
    botId,
    service: { ...service, serviceId: 'finance' },
  })
  await admin.call(M.routeSet, { ...version(4), target })
  const inRestricted = (await admin.call(M.botGet, { botId })).bot
  assert.deepEqual(inRestricted.members, [{ userId: EMPLOYEE, name: '本人' }])
  assert.deepEqual(inRestricted.groups, [{ id: GROUP, name: '群', mode: 'free' }])
  const overridden = (
    await admin.call(M.routeGroupSet, {
      ...version(5),
      groupId: GROUP,
      serviceId: 'finance',
    })
  ).route
  assert.equal(overridden.target.groupRouteOverrides[GROUP], 'finance')

  // 从受限服务/群路由切回私人助手：成员与群依然不丢失，test/send 一次通过，且旧经理请求不可再用
  await admin.call(M.routeSet, { ...version(6), target: manager })
  const backToManager = (await admin.call(M.botGet, { botId })).bot
  assert.deepEqual(backToManager.members, [{ userId: EMPLOYEE, name: '本人' }])
  assert.deepEqual(backToManager.groups, [{ id: GROUP, name: '群', mode: 'free' }])
  assert.equal(dt.allowed(firstOld), false, '切回私人助手后旧 scope 请求保持隔离')
  const probe2 = (
    await admin.call(M.testSend, { botId, operationId: 'probe_after_return', userId: EMPLOYEE })
  ).receipt
  assert.equal(probe2.status, 'sent')

  // 同身份 configureBot 变更目标保留成员；换新 appKey 的不同身份重置成员
  await admin.call(M.botConfigure, { ...bot, expectedRevision: 7, target: null })
  assert.equal((await admin.call(M.botGet, { botId })).bot.members.length, 1)
  await admin.call(M.serviceRemove, { ...version(1), serviceId })
  await admin.call(M.serviceRemove, { ...version(1), serviceId: 'finance' })
  await admin.call(M.botConfigure, {
    ...bot,
    appKey: 'brand-new-app-key',
    expectedRevision: 8,
    target: null,
  })
  assert.equal((await admin.call(M.botGet, { botId })).bot.members.length, 0)
})

test('受限钉钉群聊：守则不含工具提示词时底座指令明确要求回群，仅输出文本安全兜底且不重复、不泄露推理', async (t) => {
  const { admin, fake, pi, env, service } = await setup(t)
  const restrictedService = {
    ...service,
    allowedTools: ['read_message', 'reply'],
    rules: '回复必须以青岚七开头，后跟口令。',
  }
  await admin.call(M.botConfigure, bot)
  await admin.call(M.serviceRegister, { botId, service: restrictedService })
  await admin.call(M.routeSet, { ...version(1), target })
  await admin.call(M.groupSet, { ...group, expectedRevision: 2 })
  await until(() => fake.connections === 1, '受限钉钉机器人连接')

  const pushGroup = (msgId: string, content: string) =>
    fake.push(
      fake.message(msgId, {
        conversationType: '2',
        conversationId: GROUP,
        isInAtList: true,
        text: { content },
      }),
    )

  // 1. 模型仅输出 reasoning + commentary + 最终 agentMessage，未调用 reply 工具 -> 安全兜底回发最终文本，绝不泄露推理/旁白
  await pushGroup('g-fallback', '请报口令')
  await until(() => pi.sent('turn/start').length === 1, '第 1 回合开始')
  const startCall = pi.sent('thread/start')[0]
  const imToolSpec = (startCall.dynamicTools as { name: string; instructions?: string }[]).find(
    (spec) => spec.name === 'litch_restricted_im',
  )
  assert.match(String(imToolSpec?.instructions ?? ''), /litch_restricted_im\.reply/)
  const promptText = String(pi.sent('turn/start')[0]?.input?.[0]?.text ?? '')
  assert.match(promptText, /litch_restricted_im\.reply/)
  const threadId = pi.sent('turn/start')[0].threadId as string
  const turn1 = pi.current(threadId)
  assert.ok(turn1)
  pi.notify('item/completed', {
    threadId,
    turnId: turn1.id,
    item: { type: 'reasoning', id: 'r1', text: '内部推理：不要外泄' },
  })
  pi.notify('item/completed', {
    threadId,
    turnId: turn1.id,
    item: { type: 'agentMessage', id: 'c1', phase: 'commentary', text: '正在查口令，请稍候' },
  })
  pi.end(threadId, 'completed', '青岚七 碧瓦5296')
  await env.device.restrictedIm.queue.drainIdle()
  assert.equal(fake.sent.length, 1, '未调 reply 工具时兜底回发一次')
  const sent1 = JSON.parse(String(fake.sent[0]?.body.msgParam)).content
  assert.equal(sent1, '青岚七 碧瓦5296')
  assert.doesNotMatch(JSON.stringify(fake.sent), /内部推理|正在查口令/)

  // 2. 模型主动调用 litch_restricted_im.reply 后又产出最终文本 -> 只发送一次，绝不重复发送
  await pushGroup('g-explicit-reply', '再报一次口令')
  await until(() => pi.sent('turn/start').length === 2, '第 2 回合开始')
  const replyCall = await pi.callTool(threadId, 'litch_restricted_im', 'reply', {
    text: '青岚七 星砂8147',
  })
  assert.equal(replyCall?.answer?.result?.success, true)
  pi.end(threadId, 'completed', '已在群里回复：青岚七 星砂8147')
  await env.device.restrictedIm.queue.drainIdle()
  assert.equal(fake.sent.length, 2, '已调 reply 工具后不再兜底重复发送')
  assert.equal(JSON.parse(String(fake.sent[1]?.body.msgParam)).content, '青岚七 星砂8147')

  // 3. 回合失败或仅有 commentary 旁白时不兜底发送
  await pushGroup('g-failed', '失败回合')
  await until(() => pi.sent('turn/start').length === 3, '第 3 回合开始')
  pi.end(threadId, 'failed', '半截失败文本', 'boom')
  await env.device.restrictedIm.queue.drainIdle()
  assert.equal(fake.sent.length, 2, '失败回合绝不兜底发信')

  await pushGroup('g-commentary-only', '仅旁白')
  await until(() => pi.sent('turn/start').length === 4, '第 4 回合开始')
  const turn4 = pi.current(threadId)
  assert.ok(turn4)
  pi.notify('item/completed', {
    threadId,
    turnId: turn4.id,
    item: { type: 'agentMessage', id: 'c4', phase: 'commentary', text: '仅内部过程说明' },
  })
  pi.end(threadId, 'completed')
  await env.device.restrictedIm.queue.drainIdle()
  assert.equal(fake.sent.length, 2, '仅有 commentary 旁白时不外发')
})
