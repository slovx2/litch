// 飞书 & 钉钉双模式解耦 + 受限服务独立分发（禁跨人攒批）+ 按群分派覆盖 + 钉钉多机器人并存集成测试。
// 全部运行在隔离 HOME 与本地回环假 IM / 假引擎之上，不触碰真实账号或外网。

import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import test from 'node:test'
import { type WebSocket, WebSocketServer } from 'ws'
import { DINGTALK_EXTENSION } from '../../protocol/src/dingtalk.mjs'
import { FEISHU_EXTENSION, FEISHU_METHOD } from '../../protocol/src/feishu.mjs'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
} from '../../protocol/src/manager.mjs'
import { REVIEWS_EXTENSION } from '../../protocol/src/reviews.mjs'
import { RESTRICTED_IM_TOOLS_NAMESPACE } from '../src/restricted-session.mjs'
import { createTurnPrincipalPolicy } from '../src/turn-principal-policy.mjs'
import { FakeEngine, failureOf, resultOf } from './fake-engine.mjs'
import { FakeFeishu } from './feishu-fake.mjs'
import { rig, settle, TestClient } from './helpers.mjs'
import { until } from './tree-kit.mjs'

/** 支持多机器人并发连接的回环假钉钉服务（每个机器人按 appKey/appSecret/robotCode 独立连接与回执）。 */
class MultiBotFakeDingTalk {
  private readonly ws = new WebSocketServer({ noServer: true })
  private readonly server = createServer((req, res) => {
    void this.rest(req, res).catch(() => res.destroy())
  })
  private readonly bots = new Map<
    string,
    { appKey: string; appSecret: string; robotCode: string }
  >()
  private readonly tickets = new Map<string, string>()
  private readonly sockets = new Map<string, WebSocket>()
  private readonly acks = new Map<string, (ack: Record<string, unknown>) => void>()
  private seq = 0
  origin = ''
  sent: { token: string; path: string; body: Record<string, unknown> }[] = []

  addBot(appKey: string, appSecret: string, robotCode: string): void {
    this.bots.set(appKey, { appKey, appSecret, robotCode })
  }

  connectedBots(): string[] {
    return [...this.sockets.entries()]
      .filter(([, socket]) => socket.readyState === socket.OPEN)
      .map(([appKey]) => appKey)
  }

  async start(): Promise<void> {
    this.server.on('upgrade', (req, socket, head) => {
      const ticket = new URL(req.url ?? '/', this.origin).searchParams.get('ticket') ?? ''
      const appKey = this.tickets.get(ticket)
      if (!appKey) return socket.destroy()
      this.tickets.delete(ticket)
      this.ws.handleUpgrade(req, socket, head, (client) => {
        this.sockets.set(appKey, client)
        client.on('message', (raw) => {
          const ack = JSON.parse(raw.toString())
          const id = String(ack.headers?.messageId)
          this.acks.get(id)?.(ack)
          this.acks.delete(id)
        })
      })
    })
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  async close(): Promise<void> {
    for (const socket of this.ws.clients) socket.terminate()
    this.ws.close()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  async push(appKey: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
    const socket = this.sockets.get(appKey)
    assert.ok(socket && socket.readyState === socket.OPEN, `机器人 ${appKey} 未建立 Stream 连接`)
    const id = `cb-${++this.seq}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.acks.delete(id)
        reject(new Error('Stream ACK 超时'))
      }, 2500).unref()
      this.acks.set(id, (ack) => {
        clearTimeout(timer)
        resolve(ack)
      })
      socket.send(
        JSON.stringify({
          specVersion: '1.0',
          type: 'CALLBACK',
          headers: {
            messageId: id,
            topic: '/v1.0/im/bot/messages/get',
            contentType: 'application/json',
          },
          data: JSON.stringify(data),
        }),
      )
    })
  }

  private async rest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.origin)
    const reply = (status: number, data: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
    if (url.pathname === '/v1.0/gateway/connections/open') {
      const bot = this.bots.get(String(body.clientId ?? ''))
      if (!bot || bot.appSecret !== body.clientSecret) return reply(401, {})
      const ticket = `t-${++this.seq}`
      this.tickets.set(ticket, bot.appKey)
      return reply(200, { endpoint: `${this.origin.replace('http:', 'ws:')}/connect`, ticket })
    }
    if (url.pathname === '/v1.0/oauth2/accessToken') {
      const bot = this.bots.get(String(body.appKey ?? ''))
      if (!bot || bot.appSecret !== body.appSecret) return reply(401, {})
      return reply(200, { accessToken: `tok-${bot.appKey}`, expireIn: 7200 })
    }
    if (
      [
        '/v1.0/robot/oToMessages/batchSend',
        '/v1.0/robot/groupMessages/send',
        '/robot/sendBySession',
      ].includes(url.pathname)
    ) {
      this.sent.push({
        token: String(req.headers['x-acs-dingtalk-access-token'] ?? ''),
        path: url.pathname,
        body,
      })
      return reply(200, { processQueryKey: `rcpt-${++this.seq}` })
    }
    reply(404, {})
  }
}

test('飞书双模式解耦：直连私人助手非本人确认闸 + 受限服务禁跨人攒批、私聊隔离、群聊串行、按群覆盖与不可达明示', async (t) => {
  const fake = new FakeFeishu()
  const APP_DIRECT = 'cli_1111111111111111'
  const APP_COLLEAGUE = 'cli_2222222222222222'
  fake.addApp({
    appId: APP_DIRECT,
    secret: 'secret-direct',
    botOpenId: 'ou_bot_direct',
    botName: '私人助手Bot',
  })
  fake.addApp({
    appId: APP_COLLEAGUE,
    secret: 'secret-colleague',
    botOpenId: 'ou_bot_colleague',
    botName: '团队服务Bot',
  })
  fake.addChat({
    chatId: 'oc_direct_g',
    name: '私人测试群',
    bots: new Set([APP_DIRECT]),
    members: [
      { openId: 'ou_owner', name: '负责人' },
      { openId: 'ou_other', name: '其他同事' },
    ],
  })
  fake.addChat({
    chatId: 'oc_g1',
    name: '物流群',
    bots: new Set([APP_COLLEAGUE]),
    members: [
      { openId: 'ou_alice', name: '小罗' },
      { openId: 'ou_bob', name: '小林' },
    ],
  })
  fake.addChat({
    chatId: 'oc_g2',
    name: '财务群',
    bots: new Set([APP_COLLEAGUE]),
    members: [{ openId: 'ou_alice', name: '小罗' }],
  })
  fake.addChat({
    chatId: 'oc_g3_unadmitted',
    name: '未准入群',
    bots: new Set([APP_COLLEAGUE]),
    members: [{ openId: 'ou_alice', name: '小罗' }],
  })
  await fake.start()
  t.after(() => fake.close())

  const pi = new FakeEngine('pi')
  const nowSec = 1_700_000_000
  const env = rig(
    { pi },
    {},
    {
      feishu: {
        fixture: { origin: fake.origin, now: () => nowSec, wakeTickMs: 15, outboxTickMs: 15 },
      },
    },
  )
  const admin = new TestClient((wire) => env.device.attach(wire, true))
  t.after(async () => {
    admin.close()
    await env.close()
  })
  await admin.initialize(['harness', 'litchManager', FEISHU_EXTENSION, REVIEWS_EXTENSION])

  const { manager, threadId: managerThreadId } = await admin.call(MANAGER_METHOD.create, {
    cwd: env.stateDir,
    harness: 'pi',
    model: null,
    effort: null,
    name: '私人经理',
    scope: '个人事务',
    template: 'blank',
    dispatch: { ...MANAGER_DEFAULT_DISPATCH, worktree: false },
    contact: { ...MANAGER_DEFAULT_CONTACT },
    rules: '',
    firstTask: '',
  })
  await until(() => pi.running(managerThreadId), '经理首回合')
  pi.end(managerThreadId)

  const feishu = env.device.feishu
  assert.ok(feishu)
  assert.equal(await feishu.available(), true)

  // —— 部分 A：直连私人助手模式的非本人风险确认开关 ——
  const directApp = await feishu.configure(APP_DIRECT, 'secret-direct', 'op-cfg-direct')
  await until(
    () => fake.connected(APP_DIRECT) > 0 && feishu.app(APP_DIRECT).connection.state === 'connected',
    '私人助手飞书连上',
  )
  feishu.setTarget(APP_DIRECT, directApp.revision, {
    targetKind: 'manager',
    managerId: manager.id,
    ownerPrincipalId: 'ou_owner',
    allowOthersConfirmed: false,
  })
  const pairUser = async (openId: string, chatId: string) => {
    const msg = fake.postMessage({ chatId, sender: openId, text: '配对', chatType: 'p2p' })
    await fake.push(APP_DIRECT, 'im.message.receive_v1', fake.receiveEvent(msg))
    await feishu.bindings.idle()
    const reply = fake.messages
      .filter((one) => one.chat_id === chatId && one.sender.sender_type === 'app')
      .at(-1)
    const text = JSON.parse(reply?.content ?? '{}').text as string
    const match = /([A-Z2-9]{4})-([A-Z2-9]{4})/.exec(text)
    assert.ok(match, `应返回配对码：${text}`)
    await feishu.bindingApprove(APP_DIRECT, `${match[1]}${match[2]}`)
  }
  await pairUser('ou_owner', 'oc_dm_owner')
  await pairUser('ou_other', 'oc_dm_other')

  // 未确认对外开放前：他人私聊被拦截，本人私聊放行
  await fake.push(APP_DIRECT, 'im.message.receive_v1', {
    sender: { sender_id: { open_id: 'ou_other' }, sender_type: 'user' },
    message: {
      message_id: 'om_other_blocked',
      chat_id: 'oc_dm_other',
      chat_type: 'p2p',
      message_type: 'text',
      content: JSON.stringify({ text: '他人直连尝试' }),
      create_time: String(nowSec * 1000),
    },
  })
  await fake.push(APP_DIRECT, 'im.message.receive_v1', {
    sender: { sender_id: { open_id: 'ou_owner' }, sender_type: 'user' },
    message: {
      message_id: 'om_owner_ok',
      chat_id: 'oc_dm_owner',
      chat_type: 'p2p',
      message_type: 'text',
      content: JSON.stringify({ text: '本人私聊指令' }),
      create_time: String(nowSec * 1000),
    },
  })
  const directInbox = feishu.inbox.list(manager.id, ['queued', 'notified', 'processed'])
  assert.deepEqual(
    directInbox.map((entry) => entry.messageId),
    ['om_owner_ok'],
    '未确认对外开放时只放行本人私聊，严禁放行非本人',
  )
  assert.ok(
    feishu.store
      .auditEntries(APP_DIRECT)
      .some((entry) => entry.action === 'manager_others_blocked'),
  )

  // 显式开启 allowOthersConfirmed 后放行非本人
  const refreshedDirect = feishu.app(APP_DIRECT)
  feishu.setTarget(APP_DIRECT, refreshedDirect.revision, {
    targetKind: 'manager',
    managerId: manager.id,
    ownerPrincipalId: 'ou_owner',
    allowOthersConfirmed: true,
  })
  await fake.push(APP_DIRECT, 'im.message.receive_v1', {
    sender: { sender_id: { open_id: 'ou_other' }, sender_type: 'user' },
    message: {
      message_id: 'om_other_allowed',
      chat_id: 'oc_dm_other',
      chat_type: 'p2p',
      message_type: 'text',
      content: JSON.stringify({ text: '确认后他人来信' }),
      create_time: String(nowSec * 1000),
    },
  })
  assert.ok(
    feishu.inbox
      .list(manager.id, ['queued', 'notified', 'processed'])
      .some((entry) => entry.messageId === 'om_other_allowed'),
  )

  // —— 部分 B：受限服务模式（与经理解耦、禁攒批、私聊隔离、群聊串行、按群覆盖） ——
  const logisticsRoot = join(env.stateDir, 'svc-logistics')
  const financeRoot = join(env.stateDir, 'svc-finance')
  mkdirSync(logisticsRoot, { recursive: true })
  mkdirSync(financeRoot, { recursive: true })

  const identities: unknown[] = []
  let financeOnline = true
  env.device.restrictedIm.registerService({
    serviceId: 'svc-logistics',
    authorizeTurn: async (request) => {
      identities.push(request)
      return { allowed: true }
    },
    harness: 'pi',
    cwd: logisticsRoot,
    enabled: true,
    resolvePrincipalPolicy: ({ senderId }) =>
      createTurnPrincipalPolicy({
        serviceId: 'svc-logistics',
        principalId: senderId,
        role: senderId === 'ou_alice' ? 'owner' : 'member',
        workspaceRoot: logisticsRoot,
        allowedDomains: senderId === 'ou_alice' ? ['booking.example.com'] : ['query.example.com'],
        canUseControllerDevice: false,
      }),
  })
  env.device.restrictedIm.registerService({
    serviceId: 'svc-finance',
    harness: 'pi',
    cwd: financeRoot,
    enabled: true,
    available: () => financeOnline,
    resolvePrincipalPolicy: ({ senderId }) =>
      createTurnPrincipalPolicy({
        serviceId: 'svc-finance',
        principalId: senderId,
        role: 'member',
        workspaceRoot: financeRoot,
        allowedDomains: ['finance.example.com'],
        canUseControllerDevice: false,
      }),
  })

  const colleagueApp = await feishu.configure(APP_COLLEAGUE, 'secret-colleague', 'op-cfg-colleague')
  await until(
    () =>
      fake.connected(APP_COLLEAGUE) > 0 &&
      feishu.app(APP_COLLEAGUE).connection.state === 'connected',
    '受限服务飞书连上',
  )
  await feishu.chats.sync(APP_COLLEAGUE)

  // 严禁在受限服务的默认目标或按群覆盖中混入私人经理
  assert.throws(
    () =>
      feishu.setTarget(APP_COLLEAGUE, colleagueApp.revision, {
        targetKind: 'restricted_service',
        defaultServiceId: manager.id,
      }),
    /IM_OVERRIDE_MANAGER_FORBIDDEN/,
  )
  assert.throws(
    () =>
      feishu.setTarget(APP_COLLEAGUE, colleagueApp.revision, {
        targetKind: 'restricted_service',
        defaultServiceId: 'svc-logistics',
        groupRouteOverrides: { oc_g2: manager.id },
      }),
    /IM_OVERRIDE_MANAGER_FORBIDDEN/,
  )

  // 合法绑定为受限服务（managerId 保持 null，彻底解耦经理）
  const boundColleague = feishu.setTarget(APP_COLLEAGUE, colleagueApp.revision, {
    targetKind: 'restricted_service',
    defaultServiceId: 'svc-logistics',
  })
  assert.equal(boundColleague.managerId, null)

  // 准入 oc_g1 与 oc_g2（不准入 oc_g3_unadmitted）
  for (const chatId of ['oc_g1', 'oc_g2']) {
    const chat = feishu.chats.get(APP_COLLEAGUE, chatId)
    await admin.call(FEISHU_METHOD.chatAccess, {
      appId: APP_COLLEAGUE,
      chatId,
      expectedRevision: chat.revision,
      speech: 'free',
      wakeBound: true,
      wakers: [],
      retentionDays: 30,
      reviewTtlHours: 24,
    })
  }
  // 给 oc_g2 设置按群覆盖到 svc-finance
  feishu.setGroupRouteOverride(
    APP_COLLEAGUE,
    feishu.app(APP_COLLEAGUE).revision,
    'oc_g2',
    'svc-finance',
  )

  // 1. 私聊隔离：Alice 和 Bob 分别私聊，无需配对私人经理，各自落在独立受限会话，且绝不攒批
  const dmAlice = fake.postMessage({
    chatId: 'oc_p2p_alice',
    sender: 'ou_alice',
    text: 'Alice 私聊预约',
    chatType: 'p2p',
    at: nowSec * 1000,
  })
  const event = fake.receiveEvent(dmAlice)
  await fake.push(APP_COLLEAGUE, 'im.message.receive_v1', {
    ...event,
    sender: {
      tenant_key: 'tenant',
      sender_type: 'user',
      sender_id: { open_id: 'ou_alice', union_id: 'union', user_id: 'employee' },
    },
  })
  const dmBob = fake.postMessage({
    chatId: 'oc_p2p_bob',
    sender: 'ou_bob',
    text: 'Bob 私聊查询',
    chatType: 'p2p',
    at: nowSec * 1000,
  })
  await fake.push(APP_COLLEAGUE, 'im.message.receive_v1', fake.receiveEvent(dmBob))

  await until(
    () =>
      env.device.restrictedSessions.findByRoute(
        `feishu:${APP_COLLEAGUE}:svc-logistics:p2p:ou_alice`,
      ) !== null &&
      env.device.restrictedSessions.findByRoute(
        `feishu:${APP_COLLEAGUE}:svc-logistics:p2p:ou_bob`,
      ) !== null,
    '私聊按发起人隔离创建两个独立受限会话',
  )
  assert.deepEqual(
    identities.find((item: any) => item.senderOpenId === 'ou_alice'),
    {
      platform: 'feishu',
      botId: APP_COLLEAGUE,
      serviceId: 'svc-logistics',
      chatId: 'oc_p2p_alice',
      chatKind: 'p2p',
      senderOpenId: 'ou_alice',
      tenantKey: 'tenant',
      senderUnionId: 'union',
      senderUserId: 'employee',
    },
  )
  const aliceDmRecord = env.device.restrictedSessions.findByRoute(
    `feishu:${APP_COLLEAGUE}:svc-logistics:p2p:ou_alice`,
  )
  const bobDmRecord = env.device.restrictedSessions.findByRoute(
    `feishu:${APP_COLLEAGUE}:svc-logistics:p2p:ou_bob`,
  )
  assert.ok(aliceDmRecord && bobDmRecord)
  const aliceDmThread = aliceDmRecord.threadId
  const bobDmThread = bobDmRecord.threadId
  assert.notEqual(aliceDmThread, bobDmThread)

  // 验证最小权限工具 litch_restricted_im：可读当前消息并仅回复原会话，禁止指定其他目标，禁止调用 litch_feishu
  await until(() => pi.running(aliceDmThread), 'Alice 私聊回合运行中')
  const readCurrent = await pi.callTool(
    aliceDmThread,
    RESTRICTED_IM_TOOLS_NAMESPACE,
    'read_message',
    {},
  )
  assert.equal(resultOf(readCurrent?.answer).messageId, dmAlice.message_id)
  assert.equal(resultOf(readCurrent?.answer).sender.id, 'ou_alice')

  const badReply = await pi.callTool(aliceDmThread, RESTRICTED_IM_TOOLS_NAMESPACE, 'reply', {
    text: '跨会话发送',
    chatId: 'oc_g1',
  })
  assert.equal(failureOf(badReply?.answer), 'blocked')

  const goodReply = await pi.callTool(aliceDmThread, RESTRICTED_IM_TOOLS_NAMESPACE, 'reply', {
    text: '已收到 Alice 的预约',
  })
  assert.equal(resultOf(goodReply?.answer).replied, true)
  assert.ok(
    fake.sent.some(
      (req) =>
        req.appId === APP_COLLEAGUE &&
        req.path === `/open-apis/im/v1/messages/${dmAlice.message_id}/reply`,
    ),
  )

  const forbiddenFeishu = await pi.callTool(aliceDmThread, 'litch_feishu', 'feishu_chats', {})
  assert.equal(failureOf(forbiddenFeishu?.answer), 'blocked')

  await until(() => pi.running(bobDmThread), 'Bob 私聊回合运行中')
  pi.end(aliceDmThread)
  pi.end(bobDmThread)

  // 2. 群聊串行排队（oc_g1）：Alice 先发，执行中 Bob 再发，必须共用同一受限会话且串行执行
  await fake.push(APP_COLLEAGUE, 'im.message.receive_v1', {
    sender: { sender_id: { open_id: 'ou_alice' }, sender_type: 'user' },
    message: {
      message_id: 'om_g1_alice',
      chat_id: 'oc_g1',
      chat_type: 'group',
      message_type: 'text',
      content: JSON.stringify({ text: '@_user_1 帮我预约' }),
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_colleague' }, name: '团队服务Bot' }],
      create_time: String(nowSec * 1000),
    },
  })
  await until(
    () =>
      env.device.restrictedSessions.findByRoute(
        `feishu:${APP_COLLEAGUE}:svc-logistics:group:oc_g1`,
      ) !== null,
    '群聊受限会话创建',
  )
  const g1Record = env.device.restrictedSessions.findByRoute(
    `feishu:${APP_COLLEAGUE}:svc-logistics:group:oc_g1`,
  )
  assert.ok(g1Record)
  const g1Thread = g1Record.threadId
  await until(() => pi.running(g1Thread), '群聊 Alice 回合运行中')
  assert.equal(env.device.turnPolicies.requireTurnPolicy(g1Thread).principalId, 'ou_alice')

  // Alice 执行期间 Bob 在同一群 @ 机器人 -> 必须排队而不插话、不攒批
  await fake.push(APP_COLLEAGUE, 'im.message.receive_v1', {
    sender: { sender_id: { open_id: 'ou_bob' }, sender_type: 'user' },
    message: {
      message_id: 'om_g1_bob',
      chat_id: 'oc_g1',
      chat_type: 'group',
      message_type: 'text',
      content: JSON.stringify({ text: '@_user_1 查单号' }),
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_colleague' }, name: '团队服务Bot' }],
      create_time: String(nowSec * 1000),
    },
  })
  const g1Route = `feishu:${APP_COLLEAGUE}:svc-logistics:group:oc_g1`
  assert.equal(env.device.restrictedIm.queue.queued(g1Route).length, 1)
  assert.equal(pi.turns.get(g1Thread)?.length, 1, 'Alice 执行期间绝不向当前回合插话或开启并行回合')

  // Alice 结束后，Bob 自动出队，同一受限会话开启第 2 回合且策略切换为 Bob
  pi.end(g1Thread)
  await until(() => (pi.turns.get(g1Thread)?.length ?? 0) === 2, 'Bob 出队启动第 2 回合')
  assert.equal(env.device.turnPolicies.requireTurnPolicy(g1Thread).principalId, 'ou_bob')
  assert.deepEqual(env.device.turnPolicies.requireTurnPolicy(g1Thread).allowedDomains, [
    'query.example.com',
  ])
  pi.end(g1Thread)

  // 3. 按群覆盖（oc_g2 -> svc-finance）+ 未准入群拒收（oc_g3_unadmitted）+ 目标不可达明示不改派
  await fake.push(APP_COLLEAGUE, 'im.message.receive_v1', {
    sender: { sender_id: { open_id: 'ou_alice' }, sender_type: 'user' },
    message: {
      message_id: 'om_g2_ok',
      chat_id: 'oc_g2',
      chat_type: 'group',
      message_type: 'text',
      content: JSON.stringify({ text: '@_user_1 核对费用' }),
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_colleague' }, name: '团队服务Bot' }],
      create_time: String(nowSec * 1000),
    },
  })
  await until(
    () =>
      env.device.restrictedSessions.findByRoute(
        `feishu:${APP_COLLEAGUE}:svc-finance:group:oc_g2`,
      ) !== null,
    'oc_g2 命中按群覆盖路由到 svc-finance',
  )
  const g2Record = env.device.restrictedSessions.findByRoute(
    `feishu:${APP_COLLEAGUE}:svc-finance:group:oc_g2`,
  )
  assert.ok(g2Record)
  const g2Thread = g2Record.threadId
  await until(() => pi.running(g2Thread), 'svc-finance 回合运行')
  pi.end(g2Thread)

  // 未准入群 oc_g3_unadmitted 直接拒收
  await fake.push(APP_COLLEAGUE, 'im.message.receive_v1', {
    sender: { sender_id: { open_id: 'ou_alice' }, sender_type: 'user' },
    message: {
      message_id: 'om_g3_denied',
      chat_id: 'oc_g3_unadmitted',
      chat_type: 'group',
      message_type: 'text',
      content: JSON.stringify({ text: '@_user_1 未准入测试' }),
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_colleague' }, name: '团队服务Bot' }],
      create_time: String(nowSec * 1000),
    },
  })
  await settle(30)
  assert.equal(
    env.device.restrictedSessions.findByRoute(
      `feishu:${APP_COLLEAGUE}:svc-logistics:group:oc_g3_unadmitted`,
    ),
    null,
  )

  // svc-finance 离线不可达时，明确返回未办理，绝不自动改派到默认 svc-logistics 或私人经理
  const unhandled: { serviceId: string; code: string }[] = []
  feishu.onRestrictedUnhandled = (info) => {
    unhandled.push({ serviceId: info.serviceId, code: info.code })
  }
  financeOnline = false
  await fake.push(APP_COLLEAGUE, 'im.message.receive_v1', {
    sender: { sender_id: { open_id: 'ou_alice' }, sender_type: 'user' },
    message: {
      message_id: 'om_g2_offline',
      chat_id: 'oc_g2',
      chat_type: 'group',
      message_type: 'text',
      content: JSON.stringify({ text: '@_user_1 财务机离线测试' }),
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_colleague' }, name: '团队服务Bot' }],
      create_time: String(nowSec * 1000),
    },
  })
  await until(() => unhandled.length === 1, '不可达服务显式记录未办理')
  assert.deepEqual(unhandled[0], { serviceId: 'svc-finance', code: 'IM_SERVICE_UNREACHABLE' })
  assert.equal(
    env.device.restrictedSessions.findByRoute(`feishu:${APP_COLLEAGUE}:svc-logistics:group:oc_g2`),
    null,
    '不可达时严禁自动改派给默认受限服务',
  )
  // 确认受限服务来信从未进入私人经理的 feishu_inbox
  assert.ok(
    !feishu.inbox
      .list(manager.id, ['queued', 'notified', 'processed'])
      .some((entry) => entry.appId === APP_COLLEAGUE),
  )
})

test('钉钉多机器人并存与双模式路由：私人助手机器人与受限服务机器人独立连接、禁跨人攒批与按群覆盖', async (t) => {
  const fake = new MultiBotFakeDingTalk()
  fake.addBot('app-manager', 'secret-manager', 'robot-manager')
  fake.addBot('app-colleague', 'secret-colleague', 'robot-colleague')
  await fake.start()
  t.after(() => fake.close())

  const pi = new FakeEngine('pi')
  let nowMs = Date.now()
  const env = rig(
    { pi },
    {},
    {
      dingtalk: {
        fixture: {
          origin: fake.origin,
          now: () => nowMs,
          tickMs: 15,
          reconnectMs: 30,
          batchSeconds: 1,
        },
      },
    },
  )
  const admin = new TestClient((wire) => env.device.attach(wire, true))
  t.after(async () => {
    admin.close()
    await env.close()
  })
  await admin.initialize(['harness', 'litchManager', DINGTALK_EXTENSION, REVIEWS_EXTENSION])

  const { manager, threadId: managerThreadId } = await admin.call(MANAGER_METHOD.create, {
    cwd: env.stateDir,
    harness: 'pi',
    model: null,
    effort: null,
    name: '钉钉经理',
    scope: '个人工作',
    template: 'blank',
    dispatch: { ...MANAGER_DEFAULT_DISPATCH, worktree: false },
    contact: { ...MANAGER_DEFAULT_CONTACT },
    rules: '',
    firstTask: '',
  })
  await until(() => pi.running(managerThreadId), '经理首回合')
  pi.end(managerThreadId)

  const dingtalk = env.device.dingtalk
  assert.ok(dingtalk)

  const logisticsRoot = join(env.stateDir, 'dt-logistics')
  const financeRoot = join(env.stateDir, 'dt-finance')
  mkdirSync(logisticsRoot, { recursive: true })
  mkdirSync(financeRoot, { recursive: true })
  const identities: unknown[] = []
  let financeAvailable = true
  env.device.restrictedIm.registerService({
    serviceId: 'svc-dt-logistics',
    authorizeTurn: async (request) => {
      identities.push(request)
      return { allowed: true }
    },
    harness: 'pi',
    cwd: logisticsRoot,
    enabled: true,
    resolvePrincipalPolicy: ({ senderId }) =>
      createTurnPrincipalPolicy({
        serviceId: 'svc-dt-logistics',
        principalId: senderId,
        role: senderId === 'staff-a' ? 'owner' : 'member',
        workspaceRoot: logisticsRoot,
        allowedApps: senderId === 'staff-a' ? ['BookingDesktop'] : ['ViewerApp'],
        canUseControllerDevice: false,
      }),
  })
  env.device.restrictedIm.registerService({
    serviceId: 'svc-dt-finance',
    harness: 'pi',
    cwd: financeRoot,
    enabled: true,
    available: () => financeAvailable,
    resolvePrincipalPolicy: ({ senderId }) =>
      createTurnPrincipalPolicy({
        serviceId: 'svc-dt-finance',
        principalId: senderId,
        role: 'member',
        workspaceRoot: financeRoot,
        canUseControllerDevice: false,
      }),
  })

  // 同时配置 2 个钉钉机器人：1 个绑定私人经理（未确认对外开放），1 个绑定受限服务
  await dingtalk.configureBot({
    botId: 'bot-manager',
    name: '私人钉钉助手',
    appKey: 'app-manager',
    appSecret: 'secret-manager',
    robotCode: 'robot-manager',
    corpId: 'corp-1',
    target: {
      targetKind: 'manager',
      managerId: manager.id,
      ownerPrincipalId: 'staff-owner',
      allowOthersConfirmed: false,
    },
  })
  await dingtalk.configureBot({
    botId: 'bot-colleague',
    name: '物流团队同事',
    appKey: 'app-colleague',
    appSecret: 'secret-colleague',
    robotCode: 'robot-colleague',
    corpId: 'corp-1',
    target: {
      targetKind: 'restricted_service',
      defaultServiceId: 'svc-dt-logistics',
    },
  })

  await until(
    () =>
      fake.connectedBots().includes('app-manager') &&
      fake.connectedBots().includes('app-colleague'),
    '两个钉钉机器人同时建立独立 Stream 长连接',
  )
  assert.equal(dingtalk.botsState(true).length, 2)

  // 给 bot-manager 添加两个成员，测试未确认对外开放时拦截非本人
  dingtalk.upsertBotMember('bot-manager', { userId: 'staff-owner', name: '本人' })
  dingtalk.upsertBotMember('bot-manager', { userId: 'staff-other', name: '他人' })
  const blockedOthers: string[] = []
  dingtalk.onManagerOthersBlocked = (info) => blockedOthers.push(info.senderId)

  await fake.push('app-manager', {
    msgId: 'dt-mgr-other',
    conversationType: '1',
    conversationId: 'conv-other',
    chatbotCorpId: 'corp-1',
    senderCorpId: 'corp-1',
    senderStaffId: 'staff-other',
    chatbotUserId: 'bot-u1',
    robotCode: 'robot-manager',
    msgtype: 'text',
    text: { content: '非本人尝试直连' },
  })
  await fake.push('app-manager', {
    msgId: 'dt-mgr-owner',
    conversationType: '1',
    conversationId: 'conv-owner',
    chatbotCorpId: 'corp-1',
    senderCorpId: 'corp-1',
    senderStaffId: 'staff-owner',
    chatbotUserId: 'bot-u1',
    robotCode: 'robot-manager',
    msgtype: 'text',
    text: { content: '本人指令' },
  })
  assert.deepEqual(blockedOthers, ['staff-other'])
  const mgrBot = dingtalk.store.bot('bot-manager')
  assert.ok(mgrBot)
  assert.deepEqual(
    dingtalk.store.records(mgrBot.scope).map((r) => r.message.id),
    ['dt-mgr-owner'],
  )

  // 给 bot-colleague 准入两个群 cid-g1 与 cid-g2，并配置 cid-g2 覆盖到 svc-dt-finance
  dingtalk.upsertBotGroup('bot-colleague', { id: 'cid-g1', name: '送仓群', mode: 'free' })
  dingtalk.upsertBotGroup('bot-colleague', { id: 'cid-g2', name: '财务群', mode: 'free' })
  // 严禁覆盖到私人经理
  assert.throws(
    () => dingtalk.setBotGroupRouteOverride('bot-colleague', 'cid-g2', manager.id),
    /IM_OVERRIDE_MANAGER_FORBIDDEN/,
  )
  dingtalk.setBotGroupRouteOverride('bot-colleague', 'cid-g2', 'svc-dt-finance')

  // 1. 受限服务私聊隔离（不攒批）
  await fake.push('app-colleague', {
    msgId: 'dt-dm-a',
    senderUnionId: 'union-a',
    conversationType: '1',
    conversationId: 'conv-dm-a',
    chatbotCorpId: 'corp-1',
    senderCorpId: 'corp-1',
    senderStaffId: 'staff-a',
    chatbotUserId: 'bot-u2',
    robotCode: 'robot-colleague',
    msgtype: 'text',
    text: { content: 'A 私聊预约' },
  })
  await fake.push('app-colleague', {
    msgId: 'dt-dm-b',
    conversationType: '1',
    conversationId: 'conv-dm-b',
    chatbotCorpId: 'corp-1',
    senderCorpId: 'corp-1',
    senderStaffId: 'staff-b',
    chatbotUserId: 'bot-u2',
    robotCode: 'robot-colleague',
    msgtype: 'text',
    text: { content: 'B 私聊查询' },
  })
  await until(
    () =>
      env.device.restrictedSessions.findByRoute(
        'dingtalk:bot-colleague:svc-dt-logistics:p2p:staff-a',
      ) !== null &&
      env.device.restrictedSessions.findByRoute(
        'dingtalk:bot-colleague:svc-dt-logistics:p2p:staff-b',
      ) !== null,
    '钉钉受限私聊按人隔离',
  )
  assert.deepEqual(
    identities.find((item: any) => item.staffId === 'staff-a'),
    {
      platform: 'dingtalk',
      botId: 'bot-colleague',
      serviceId: 'svc-dt-logistics',
      chatId: 'conv-dm-a',
      chatKind: 'p2p',
      senderOpenId: 'staff-a',
      senderUserId: 'staff-a',
      senderUnionId: 'union-a',
      corpId: 'corp-1',
      staffId: 'staff-a',
      unionId: 'union-a',
    },
  )
  const dmARecord = env.device.restrictedSessions.findByRoute(
    'dingtalk:bot-colleague:svc-dt-logistics:p2p:staff-a',
  )
  const dmBRecord = env.device.restrictedSessions.findByRoute(
    'dingtalk:bot-colleague:svc-dt-logistics:p2p:staff-b',
  )
  assert.ok(dmARecord && dmBRecord)
  const dmAThread = dmARecord.threadId
  const dmBThread = dmBRecord.threadId
  assert.notEqual(dmAThread, dmBThread)
  await until(() => pi.running(dmAThread), 'A 私聊回合运行')
  const dtReply = await pi.callTool(dmAThread, RESTRICTED_IM_TOOLS_NAMESPACE, 'reply', {
    text: '钉钉受限单会话回执',
  })
  assert.equal(resultOf(dtReply?.answer).replied, true)
  assert.ok(fake.sent.some((req) => req.token === 'tok-app-colleague'))
  pi.end(dmAThread)
  pi.end(dmBThread)

  // 2. 群聊 cid-g1 严格串行，绝不触发 DingTalkWake MAX_BATCH 跨人合并
  await fake.push('app-colleague', {
    msgId: 'dt-g1-a',
    conversationType: '2',
    conversationId: 'cid-g1',
    isInAtList: true,
    chatbotCorpId: 'corp-1',
    senderCorpId: 'corp-1',
    senderStaffId: 'staff-a',
    chatbotUserId: 'bot-u2',
    robotCode: 'robot-colleague',
    msgtype: 'text',
    text: { content: 'A 群内预约' },
  })
  await until(
    () =>
      env.device.restrictedSessions.findByRoute(
        'dingtalk:bot-colleague:svc-dt-logistics:group:cid-g1',
      ) !== null,
    '钉钉群聊受限会话创建',
  )
  const dtG1Record = env.device.restrictedSessions.findByRoute(
    'dingtalk:bot-colleague:svc-dt-logistics:group:cid-g1',
  )
  assert.ok(dtG1Record)
  const dtG1Thread = dtG1Record.threadId
  await until(() => pi.running(dtG1Thread), 'A 群回合执行中')

  await fake.push('app-colleague', {
    msgId: 'dt-g1-b',
    conversationType: '2',
    conversationId: 'cid-g1',
    isInAtList: true,
    chatbotCorpId: 'corp-1',
    senderCorpId: 'corp-1',
    senderStaffId: 'staff-b',
    chatbotUserId: 'bot-u2',
    robotCode: 'robot-colleague',
    msgtype: 'text',
    text: { content: 'B 群内查询' },
  })
  assert.equal(
    env.device.restrictedIm.queue.queued('dingtalk:bot-colleague:svc-dt-logistics:group:cid-g1')
      .length,
    1,
  )
  pi.end(dtG1Thread)
  await until(() => (pi.turns.get(dtG1Thread)?.length ?? 0) === 2, 'B 出队独立执行第 2 回合')
  assert.equal(env.device.turnPolicies.requireTurnPolicy(dtG1Thread).principalId, 'staff-b')
  assert.deepEqual(env.device.turnPolicies.requireTurnPolicy(dtG1Thread).allowedApps, ['viewerapp'])
  pi.end(dtG1Thread)

  // 3. 按群覆盖 cid-g2 目标不可达时明确回报未办理而不自动改派
  const unhandled: { botId: string; serviceId: string; code: string }[] = []
  dingtalk.onRestrictedUnhandled = (info) => {
    unhandled.push({ botId: info.botId, serviceId: info.serviceId, code: info.code })
  }
  financeAvailable = false
  await fake.push('app-colleague', {
    msgId: 'dt-g2-offline',
    conversationType: '2',
    conversationId: 'cid-g2',
    isInAtList: true,
    chatbotCorpId: 'corp-1',
    senderCorpId: 'corp-1',
    senderStaffId: 'staff-a',
    chatbotUserId: 'bot-u2',
    robotCode: 'robot-colleague',
    msgtype: 'text',
    text: { content: '财务不可达测试' },
  })
  await until(() => unhandled.length === 1, '钉钉按群覆盖服务不可达显式未办理')
  assert.deepEqual(unhandled[0], {
    botId: 'bot-colleague',
    serviceId: 'svc-dt-finance',
    code: 'IM_SERVICE_UNREACHABLE',
  })

  // 推进时钟确认 DingTalkWake 绝不会唤醒私人经理处理 bot-colleague 的消息
  nowMs += 10_000
  await settle(60)
  const colleagueBot = dingtalk.store.bot('bot-colleague')
  assert.ok(colleagueBot)
  assert.ok(
    dingtalk.store
      .records(colleagueBot.scope)
      .every((record) => record.state === 'restricted_dispatched'),
  )
})
