// F4：收件箱与叫醒。真实 SDK 连回环上的假飞书，经理跑在假引擎上：
// 谁 @ 了机器人、回复了机器人才进收件箱；攒批 20 秒/60 秒；经理在跑回合时留队；投递只带上次之后的新消息；
// 限额顺延；经理工具 litch_feishu；无人值守算上飞书。
import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import test, { type TestContext } from 'node:test'
import { BACKGROUND_TASKS_NOTIFICATION } from '../../protocol/src/background-tasks.mjs'
import { FEISHU_TOOL, FEISHU_TOOLS_NAMESPACE } from '../../protocol/src/client-tools-feishu.mjs'
import { FEISHU_NOTIFICATION, FEISHU_METHOD as M } from '../../protocol/src/feishu.mjs'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
} from '../../protocol/src/manager.mjs'
import { parseSessionEvent } from '../../protocol/src/session-tree.mjs'
import { FEISHU_SPEECH_PROVIDER } from '../src/feishu/chats.mjs'
import { FEISHU_SCOPES, REACTION_SCOPE } from '../src/feishu/permissions.mjs'
import { FakeEngine, resultOf } from './fake-engine.mjs'
import type { FakeMessage } from './feishu-fake.mjs'
import { FeishuFakeHarness } from './feishu-harness.mjs'
import { settle } from './helpers.mjs'
import { until } from './tree-kit.mjs'

const APP = 'cli_0123456789abcdef'
const TEAM = 'oc_team'
const ALICE = 'ou_alice'
const BOB = 'ou_bob'

async function setup(t: TestContext) {
  let clock = Math.floor(Date.now() / 1000)
  const log: string[] = []
  const pi = new FakeEngine('pi')
  const h = await FeishuFakeHarness.start(t, {
    upstreams: { pi },
    now: () => clock,
    wakeTickMs: 10,
    log: (line) => log.push(line),
  })
  const app = h.fake.addApp({ appId: APP })
  for (const scope of FEISHU_SCOPES) app.scopes.add(scope)
  h.fake.addChat({
    chatId: TEAM,
    name: '示例项目群',
    bots: new Set([APP]),
    members: [
      { openId: ALICE, name: '示例成员甲' },
      { openId: BOB, name: '示例成员乙' },
    ],
  })
  // 接入前的旧消息：只补进历史，不算“新消息”
  h.fake.postMessage({
    chatId: TEAM,
    sender: ALICE,
    text: '接入前的旧话',
    at: Date.now() - 3_600_000,
  })
  await h.configure(APP)
  await h.until(async () => (await h.admin.call(M.chatList, { appId: APP })).chats.length === 1)

  const client = h.env.connect()
  await client.initialize(['harness', 'litchManager'])
  t.after(() => client.close())
  const { manager, threadId } = await client.call(MANAGER_METHOD.create, {
    cwd: h.env.stateDir,
    harness: 'pi',
    model: null,
    effort: null,
    name: '经理',
    scope: '测试',
    template: 'blank',
    dispatch: { ...MANAGER_DEFAULT_DISPATCH, worktree: false },
    contact: { ...MANAGER_DEFAULT_CONTACT },
    rules: '',
    firstTask: '',
  })
  await until(() => pi.running(threadId), '经理第一个回合')

  const current = (await h.admin.call(M.appGet, { appId: APP })).app
  await h.admin.call(M.routeSet, {
    appId: APP,
    expectedRevision: current.revision,
    target: { targetKind: 'manager', managerId: manager.id, allowOthersConfirmed: true },
  })
  const chat = (await h.admin.call(M.chatGet, { appId: APP, chatId: TEAM })).chat
  await h.admin.call(M.chatAccess, {
    appId: APP,
    chatId: TEAM,
    expectedRevision: chat.revision,
    speech: 'free',
    wakeBound: true,
    wakers: [ALICE],
    retentionDays: 90,
    reviewTtlHours: 24,
  })
  const feishu = h.env.device.feishu
  assert.ok(feishu)
  const wakeHost = feishu.wake.host
  assert.ok(wakeHost)
  // 测试经理走 Pi；夹具直接声明工具已安装，以便核对实际投递给模型的说明。
  feishu.wake.host = { ...wakeHost, toolsInstalled: () => true }
  await feishu.records.idle()
  const say = async (input: Parameters<typeof h.fake.postMessage>[0]) => {
    const message = h.fake.postMessage(input)
    await h.fake.push(APP, 'im.message.receive_v1', h.fake.receiveEvent(message))
    return message
  }
  const reacted = (messageId: string) =>
    [...h.fake.reactions.values()].some((reaction) => reaction.messageId === messageId)
  const mention = { openId: app.botOpenId, name: '测试机器人' }
  const turnStarts = () => pi.sent('turn/start').filter((params) => params.threadId === threadId)
  return {
    h,
    pi,
    client,
    log,
    app,
    feishu,
    manager,
    threadId,
    say,
    reacted,
    mention,
    turnStarts,
    advance: (seconds: number) => {
      clock += seconds
    },
  }
}

test('飞书 @ 唤醒有长期后台 shell 的空闲经理，同一消息只投一次', async (t) => {
  const { h, pi, feishu, manager, threadId, say, mention, advance, turnStarts } = await setup(t)
  const { background, sessionTree: tree } = h.env.device
  pi.notify(BACKGROUND_TASKS_NOTIFICATION.changed, {
    threadId,
    tasks: [{ id: 'long-shell', kind: 'shell', title: '等结果', status: 'running', startedAt: 1 }],
    wakesOnFinish: true,
  })
  pi.end(threadId)
  await until(() => !tree.isActive(threadId) && background.running(threadId) === 1, '只剩后台')
  const before = turnStarts().length
  const message = await say({
    chatId: TEAM,
    sender: ALICE,
    text: '@_user_1 看这里',
    mentions: [mention],
  })
  advance(25)
  await until(() => feishu.wake.lastDelivered(manager.id) !== null, '送进经理回合')
  assert.equal(feishu.inbox.list(manager.id, ['notified'])[0]?.messageId, message.message_id)
  assert.equal(background.running(threadId), 1)
  pi.end(threadId)
  // 同一条长连接事件重到，且经过多次队列检查。
  await h.fake.push(APP, 'im.message.receive_v1', h.fake.receiveEvent(message))
  await settle(60)
  assert.equal(turnStarts().length, before + 1)
  assert.equal(feishu.inbox.list(manager.id, ['queued', 'notified']).length, 1)
})

test('投递阻塞只记录状态变化：活动回合、待答、重置，解除后送达', async (t) => {
  const { h, pi, log, feishu, manager, threadId, say, mention, advance, turnStarts } =
    await setup(t)
  const { sessionTree: tree, managers } = h.env.device
  const before = turnStarts().length
  const reason = async () =>
    (await h.admin.call(M.inboxList, { managerId: manager.id })).queueReason
  const waitingLogs = () => log.filter((line) => line.includes('feishu.wake.waiting.'))
  const privateText = '不可写进设备日志的飞书正文'
  await say({ chatId: TEAM, sender: ALICE, text: `@_user_1 ${privateText}`, mentions: [mention] })
  const oldestReceivedAt = feishu.now()
  advance(25)
  await h.until(async () => (await reason()) === 'activeTurn')
  await settle(60)
  assert.equal(waitingLogs().length, 1)
  assert.equal(pi.sent('turn/steer').length, 0)
  assert.equal(turnStarts().length, before)

  pi.end(threadId)
  const link = await tree.link('pi')
  tree.pending.add('pi', link, 'item/tool/requestUserInput', { threadId }, 37)
  await h.until(async () => (await reason()) === 'pendingRequest')
  assert.equal(turnStarts().length, before)

  const reset = managers.store.reset(manager.id)
  managers.store.saveReset({
    managerId: manager.id,
    oldThreadId: threadId,
    applied: reset?.applied ?? null,
    phase: 'waiting',
  })
  tree.pending.resolve(link, 37)
  await h.until(async () => (await reason()) === 'managerReset')
  await settle(60)
  assert.equal(turnStarts().length, before)
  assert.equal(waitingLogs().length, 3)

  await say({ chatId: TEAM, sender: ALICE, text: '@_user_1 再来一条', mentions: [mention] })
  advance(25)
  managers.resets.cancel(manager.id)
  await until(() => turnStarts().length === before + 1, '重置取消后投递')
  assert.equal(await reason(), undefined)
  const events = waitingLogs().map((line) => {
    const match = /feishu\.wake\.waiting\.(\w+) (\{.*\})$/.exec(line)
    assert.ok(match?.[2])
    return [match[1], JSON.parse(match[2])] as const
  })
  assert.deepEqual(
    events.map(([event, meta]) => [event, meta.reason, meta.previousReason]),
    [
      ['started', 'activeTurn', undefined],
      ['changed', 'pendingRequest', 'activeTurn'],
      ['changed', 'managerReset', 'pendingRequest'],
      ['cleared', null, 'managerReset'],
    ],
  )
  for (const [event, meta] of events) {
    assert.equal(meta.oldestReceivedAt, oldestReceivedAt)
    assert.equal(meta.count, event === 'cleared' ? 2 : 1)
  }
  assert.ok(log.every((line) => !line.includes(privateText)))
})

test('用户停止经理后，飞书 @ 留队', async (t) => {
  const { h, client, pi, manager, threadId, say, mention, advance, turnStarts } = await setup(t)
  const before = turnStarts().length
  await client.call('turn/interrupt', { threadId, turnId: pi.current(threadId)?.id })
  await say({ chatId: TEAM, sender: ALICE, text: '@_user_1 暂时留队', mentions: [mention] })
  advance(25)
  await h.until(
    async () =>
      (await h.admin.call(M.inboxList, { managerId: manager.id })).queueReason ===
      'previousTurnCutShort',
  )
  assert.equal(turnStarts().length, before)
})

test('发送前后台结果转为待接续，飞书仍留队，接续回合结束后只投递一次', async (t) => {
  const { h, pi, feishu, manager, threadId, say, mention, advance, turnStarts } = await setup(t)
  const tree = h.env.device.sessionTree
  pi.end(threadId)
  await until(() => !tree.isActive(threadId), '经理空闲')
  const link = await tree.link('pi')
  const request = link.request.bind(link)
  let pending = false
  let inject = true
  tree.host.continuationPending = (id) => id === threadId && pending
  link.request = (method, params, options) => {
    if (method === 'turn/start' && inject) {
      inject = false
      pending = true
    }
    return request(method, params, options)
  }
  const before = turnStarts().length
  await say({ chatId: TEAM, sender: ALICE, text: '@_user_1 与后台同时到', mentions: [mention] })
  advance(25)
  await h.until(() => feishu.wake.queueReason(manager.id, APP) === 'continuationPending')
  assert.equal(turnStarts().length, before)
  assert.equal(feishu.wake.lastDelivered(manager.id), null, '没有写入未发送的投递')
  pi.selfTurn(threadId)
  await until(() => tree.isActive(threadId), '后台接续回合已开始')
  pending = false
  await settle(40)
  assert.equal(pi.sent('turn/steer').length, 0)
  pi.end(threadId)
  await until(() => turnStarts().length === before + 1, '接续结束后投递')
  pi.end(threadId)
  await settle(60)
  assert.equal(turnStarts().length, before + 1)
  assert.equal(feishu.inbox.list(manager.id, ['queued', 'notified'])[0]?.status, 'notified')
})

test('找机器人才进收件箱并得到表情回应：@ 或回复机器人、发送人在叫醒名单里', async (t) => {
  const { h, app, feishu, manager, say, mention, reacted } = await setup(t)
  const inbox = () => feishu.inbox.list(manager.id, ['queued', 'notified', 'processed'])

  const asked = await say({
    chatId: TEAM,
    sender: ALICE,
    text: '@_user_1 看一下',
    mentions: [mention],
  })
  await say({ chatId: TEAM, sender: BOB, text: '@_user_1 我也要', mentions: [mention] })
  await say({ chatId: TEAM, sender: ALICE, text: '随便聊聊' })
  await say({
    chatId: TEAM,
    sender: ALICE,
    text: '@_user_1 不是机器人',
    mentions: [{ openId: BOB, name: '示例成员乙' }],
  })
  assert.deepEqual(
    inbox().map((entry) => [entry.messageId, entry.trigger, entry.senderIdentity, entry.status]),
    [[asked.message_id, 'mention', 'member', 'queued']],
  )

  // 回复机器人发的消息：那条本地没有（机器人发言在 F5 之前不落库），回源读到后判定
  const bot: FakeMessage = {
    ...h.fake.postMessage({ chatId: TEAM, sender: ALICE, text: '机器人说的' }),
    sender: { id: APP, id_type: 'app_id', sender_type: 'app', tenant_key: 'tenant-fake' },
  }
  h.fake.messages.splice(h.fake.messages.length - 1, 1, bot)
  const reply = await say({ chatId: TEAM, sender: ALICE, text: '好的', parentId: bot.message_id })
  await h.until(() => inbox().some((entry) => entry.messageId === reply.message_id))
  await h.until(() => reacted(asked.message_id) && reacted(reply.message_id))
  assert.equal(inbox().find((entry) => entry.messageId === reply.message_id)?.trigger, 'reply')
  // 回复的是普通人的消息：不算
  const plain = await say({ chatId: TEAM, sender: ALICE, text: '回你', parentId: asked.message_id })
  await feishu.records.idle()
  assert.ok(!inbox().some((entry) => entry.messageId === plain.message_id))
  assert.equal(h.fake.calls.filter((one) => one.path.endsWith('/reactions')).length, 2)
  assert.deepEqual(
    [...h.fake.reactions.values()].map((reaction) => reaction.emoji),
    ['Typing', 'Typing'],
    '没设过表情：默认敲键盘',
  )
  // 进了收件箱的消息过保留期只清正文
  assert.equal(feishu.messages.get(APP, asked.message_id)?.pinned, true)

  // 界面读：列表带消息、单条读取
  const page = await h.admin.call(M.inboxList, { managerId: manager.id, limit: 1 })
  assert.equal(page.entries.length, 1)
  assert.ok(page.next)
  const first = page.entries[0]
  assert.ok(first)
  assert.equal(page.messages[first.inboxId]?.chatName, '示例项目群')
  const one = await h.admin.call(M.inboxGet, { inboxId: first.inboxId })
  assert.equal(one.entry.inboxId, first.inboxId)
  void app
})

test('攒批与投递：入箱先给表情回应；经理空闲后只带新增上下文；提示遵守发言模式', async (t) => {
  const { h, pi, feishu, manager, threadId, say, mention, reacted, turnStarts, advance } =
    await setup(t)
  const notes = () =>
    h.admin.notifications.filter((frame) => frame.method === FEISHU_NOTIFICATION.inboxChanged)
  const before = turnStarts().length

  await say({ chatId: TEAM, sender: BOB, text: '先说一句背景' })
  const asked = await say({
    chatId: TEAM,
    sender: ALICE,
    text: '@_user_1 帮忙看 <b>这个</b>',
    mentions: [mention],
  })
  await h.until(() => reacted(asked.message_id))
  advance(5)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(turnStarts().length, before, '还没静默够 20 秒')
  advance(30)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(turnStarts().length, before, '经理在跑回合：留队')
  assert.equal(feishu.inbox.list(manager.id, ['queued']).length, 1)

  pi.end(threadId, 'completed', '好')
  await until(() => turnStarts().length === before + 1, '空下来后送进新回合')
  const text = String(turnStarts().at(-1)?.input?.[0]?.text ?? '')
  const event = parseSessionEvent(text).event
  assert.equal(event?.kind, 'manager-feishu')
  assert.match(event?.manager?.text ?? '', /示例项目群 1/)
  assert.match(text, /<litch-external-data source="feishu">/)
  assert.match(text, /先说一句背景/)
  assert.match(text, /@测试机器人 帮忙看 &lt;b&gt;这个&lt;\/b&gt;/)
  assert.match(text, /\[FI-1 · mentioned the bot · sender member\]/)
  assert.match(
    text,
    /Free speech or direct messages \(FI-1\).*brief acknowledgment in the original conversation.*result/i,
  )
  assert.doesNotMatch(text, /Do not send an initial text acknowledgment/)
  assert.doesNotMatch(text, /接入前的旧话/)
  // 会话事件的 JSON 注释里不重复正文
  assert.equal(text.split('先说一句背景').length, 2)
  await until(
    () => feishu.inbox.list(manager.id, ['notified'])[0]?.messageId === asked.message_id,
    '标记已送达',
  )
  assert.ok(notes().length > 0)

  // 第二批只带游标之后的
  pi.end(threadId, 'completed', '处理了')
  feishu.policies.set(FEISHU_SPEECH_PROVIDER, `${APP}/${TEAM}`, {
    mode: 'approval',
    updatedAt: feishu.now(),
  })
  await say({ chatId: TEAM, sender: ALICE, text: '@_user_1 还有一件', mentions: [mention] })
  advance(25)
  await until(() => turnStarts().length === before + 2, '第二批')
  const second = String(turnStarts().at(-1)?.input?.[0]?.text ?? '')
  assert.match(second, /还有一件/)
  assert.doesNotMatch(second, /先说一句背景/)
  assert.match(second, /FI-2/)
  assert.match(
    second,
    /Approval required \(FI-2\).*Do not send an initial text acknowledgment.*normal approval process/,
  )
  assert.doesNotMatch(second, /Before starting work, send a brief acknowledgment/)
})

test('限额：15 分钟内叫满 10 次后顺延，收件箱标限额中', async (t) => {
  const { h, feishu, manager, threadId, pi, say, mention, reacted, turnStarts, advance } =
    await setup(t)
  pi.end(threadId, 'completed', '好')
  await until(() => !pi.running(threadId), '经理空闲')
  const db = feishu.store.managers.db
  const now = feishu.now()
  for (let index = 0; index < 10; index++)
    db.prepare('INSERT INTO feishu_deliveries VALUES(?,?,?,?,?)').run(
      `old-${index}`,
      manager.id,
      APP,
      now - 60,
      JSON.stringify({ state: 'confirmed', inboxIds: [] }),
    )
  const before = turnStarts().length
  const message = await say({
    chatId: TEAM,
    sender: ALICE,
    text: '@_user_1 在吗',
    mentions: [mention],
  })
  advance(25)
  await until(
    () => feishu.inbox.list(manager.id, ['queued'])[0]?.note === 'rate_limited',
    '标限额中',
  )
  assert.equal(turnStarts().length, before)
  await h.until(() => reacted(message.message_id))
  advance(900)
  await until(() => turnStarts().length === before + 1, '下一个窗口送出')
})

test('表情权限缺失可检查补申请；跳过请求且未接入的群不回应', async (t) => {
  const { h, app, feishu, manager, say, mention, reacted } = await setup(t)
  app.scopes.delete(REACTION_SCOPE)
  const checked = await h.admin.call(M.appCheck, { appId: APP })
  assert.ok(checked.app.capability?.missingScopes.includes(REACTION_SCOPE))
  const before = h.fake.calls.filter((one) => one.path.endsWith('/reactions')).length
  const message = await say({ chatId: TEAM, sender: ALICE, text: '没权限', mentions: [mention] })
  assert.equal(feishu.inbox.list(manager.id, ['queued'])[0]?.messageId, message.message_id)
  assert.equal(h.fake.calls.filter((one) => one.path.endsWith('/reactions')).length, before)

  app.scopes.add(REACTION_SCOPE)
  await h.admin.call(M.appCheck, { appId: APP })
  const unused = 'oc_unconnected'
  h.fake.addChat({ chatId: unused, name: '未接入群', bots: new Set([APP]), members: [] })
  const outside = await say({ chatId: unused, sender: ALICE, text: '你好', mentions: [mention] })
  const inside = await say({ chatId: TEAM, sender: ALICE, text: '已接入', mentions: [mention] })
  await h.until(() => reacted(inside.message_id))
  assert.equal(feishu.inbox.list(manager.id, ['queued']).length, 2)
  assert.ok(!reacted(outside.message_id))
  assert.equal(h.fake.calls.filter((one) => one.path.endsWith('/reactions')).length, before + 1)
})

test('经理工具：列收件箱、标处理完、查群和成员、查历史、下载附件、记引用；无人值守算上飞书', async (t) => {
  const { h, pi, feishu, manager, threadId, say, mention, reacted, turnStarts, advance } =
    await setup(t)
  assert.ok(h.env.device.managers.unattended(threadId), '应用启用且接入了群')
  const bundle = h.env.device.managers.bundle(
    h.env.device.managers.store.manager(manager.id) as never,
  )
  assert.ok(bundle.some((spec) => spec.name === FEISHU_TOOLS_NAMESPACE))

  pi.end(threadId, 'completed', '好')
  const before = turnStarts().length
  h.fake.resources.set('file_report', { bytes: Buffer.from('report body'), type: 'text/plain' })
  const filed = await say({
    chatId: TEAM,
    sender: ALICE,
    msgType: 'file',
    content: JSON.stringify({ file_key: 'file_report', file_name: '../报告.txt' }),
  })
  const asked = await say({
    chatId: TEAM,
    sender: ALICE,
    text: '@_user_1 看看附件',
    mentions: [mention],
  })
  await h.until(() => reacted(asked.message_id))
  advance(25)
  await until(() => turnStarts().length === before + 1, '送进回合')
  const call = async (tool: string, args: unknown = {}) => {
    const result = await pi.callTool(threadId, FEISHU_TOOLS_NAMESPACE, tool, args)
    assert.ok(result)
    return result.answer
  }

  const listed = resultOf(await call('feishu_inbox_list'))
  assert.equal(listed.entries.length, 1)
  assert.match(listed.entries[0].text, /看看附件/)
  const chats = resultOf(await call('feishu_chats'))
  assert.deepEqual(
    chats.chats.map((chat: { chatId: string; speech: string }) => [chat.chatId, chat.speech]),
    [[TEAM, 'free']],
  )
  const members = resultOf(await call('feishu_members', { chat: '示例项目群' }))
  assert.deepEqual(members.members.map((one: { openId: string }) => one.openId).sort(), [
    ALICE,
    BOB,
  ])
  const history = resultOf(await call('feishu_history', { chat: TEAM, keyword: '附件' }))
  assert.equal(history.count, 1)
  assert.match(history.text, /<litch-external-data source="feishu">/)
  const all = resultOf(await call('feishu_history', { chat: TEAM }))
  assert.match(all.text, /fileKey=file_report/)

  const saved = resultOf(
    await call('feishu_attachment', { messageId: filed.message_id, fileKey: 'file_report' }),
  )
  assert.ok(saved.path.startsWith(h.env.stateDir))
  assert.ok(!saved.path.includes('..'))
  assert.equal(statSync(saved.path).mode & 0o777, 0o600)
  const again = resultOf(
    await call('feishu_attachment', { messageId: filed.message_id, fileKey: 'file_report' }),
  )
  assert.equal(again.path, saved.path)
  assert.equal(
    h.fake.calls.filter((one) => one.path.includes('/resources/')).length,
    1,
    '同一附件只下一次',
  )

  const ref = resultOf(
    await call('feishu_message_ref', { messageId: filed.message_id, issueId: 'X-1' }),
  )
  assert.equal(ref.kept, true)
  assert.equal(feishu.messages.get(APP, filed.message_id)?.pinned, true)

  // 不带 ID：标上次列出的那批；之后到的不受影响
  await say({ chatId: TEAM, sender: ALICE, text: '@_user_1 后来的', mentions: [mention] })
  const done = resultOf(await call('feishu_inbox_done'))
  assert.deepEqual(done.processed, [listed.entries[0].inboxId])
  await h.until(() => !reacted(asked.message_id))
  assert.equal(
    h.fake.calls.filter(
      (one) => one.method === 'DELETE' && one.path.includes(asked.message_id + '/reactions/'),
    ).length,
    1,
  )
  assert.equal(feishu.inbox.list(manager.id, ['queued']).length, 1)

  const missing = await call('feishu_members', { chat: '不存在的群' })
  assert.equal(missing.result.success, false)
})

test('每个应用可以换收到消息时的表情，也可以不加', async (t) => {
  const { h, feishu, manager, say, mention, reacted } = await setup(t)
  const app = async () => (await h.admin.call(M.appGet, { appId: APP })).app
  assert.equal((await app()).ackReaction, 'Typing', '没设过时显示默认')
  const set = async (ackReaction: 'OK' | 'none') => {
    const current = await app()
    const updated = await h.admin.call(M.appUpdate, {
      appId: APP,
      expectedRevision: current.revision,
      ackReaction,
    })
    assert.equal(updated.app.ackReaction, ackReaction)
  }
  await set('OK')
  const asked = await say({
    chatId: TEAM,
    sender: ALICE,
    text: '@_user_1 看一下',
    mentions: [mention],
  })
  await h.until(() => reacted(asked.message_id))
  assert.equal(
    [...h.fake.reactions.values()].find((reaction) => reaction.messageId === asked.message_id)
      ?.emoji,
    'OK',
  )
  await set('none')
  const before = h.fake.calls.filter((one) => one.path.endsWith('/reactions')).length
  const quiet = await say({
    chatId: TEAM,
    sender: ALICE,
    text: '@_user_1 再看',
    mentions: [mention],
  })
  await h.until(() =>
    feishu.inbox
      .list(manager.id, ['queued', 'notified', 'processed'])
      .some((entry) => entry.messageId === quiet.message_id),
  )
  await feishu.records.idle()
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(
    h.fake.calls.filter((one) => one.path.endsWith('/reactions')).length,
    before,
    '选了不加表情就不发回应',
  )
  await assert.rejects(
    h.admin.call(M.appUpdate, {
      appId: APP,
      expectedRevision: (await app()).revision,
      ackReaction: 'typing' as never,
    }),
    '不认识的表情（大小写不对）直接拒绝',
  )
})

test('飞书回复链单一归属；并入后新消息记到目标，结束不要求回帖', async (t) => {
  const { h, pi, feishu, manager, threadId, say, advance } = await setup(t)
  const db = h.env.device.managers.store.db
  const tool = async (namespace: string, name: string, args: unknown) => {
    const response = await pi.callTool(threadId, namespace, name, args)
    assert.ok(response)
    return response.answer
  }
  const board = (name: string, args: unknown) => tool('litch_manager', name, args)
  const bind = (messageId: string, owner: object) =>
    tool(FEISHU_TOOLS_NAMESPACE, 'feishu_thread_bind', { messageId, ...owner })

  const root = await say({ chatId: TEAM, sender: ALICE, text: '原话题' })
  await h.until(() => !!feishu.messages.get(APP, root.message_id))
  assert.equal((await bind('om_', { newIssue: { title: '格式错' } })).result.success, false)
  assert.equal(db.prepare('SELECT count(*) AS n FROM issues').get()?.n, 0)
  assert.deepEqual(resultOf(await bind(root.message_id, { newIssue: { title: '源' } })), {
    issue: 'X-1',
  })
  const target = resultOf(await board('issue_create', { title: '目标' })).issue
  assert.equal(target.id, 'X-2')
  advance(1)
  const followup = await say({
    chatId: TEAM,
    sender: BOB,
    text: '正文不进时间线',
    parentId: root.message_id,
    at: feishu.now() * 1000,
  })
  await h.until(() => !!feishu.messages.get(APP, followup.message_id))
  assert.equal(
    (await bind(followup.message_id, { newIssue: { title: '重复' } })).result.success,
    false,
  )
  assert.equal((await bind(followup.message_id, { issue: 'X-2' })).result.success, false)
  assert.deepEqual(resultOf(await bind(followup.message_id, { issue: 'X-1' })), { issue: 'X-1' })

  assert.ok((await board('issue_merge', { from: 'X-1', into: 'X-2', why: '重复' })).result.success)
  assert.ok(
    (
      await board('issue_update', {
        id: 'X-2',
        revision: resultOf(await board('issue_get', { id: 'X-2' })).issue.revision,
        why: '记录外部等待',
        patch: { wait: { on: 'feishu', what: '等回复', checkAt: feishu.now() + 60 } },
      })
    ).result.success,
  )
  advance(1)
  const later = await say({
    chatId: TEAM,
    sender: ALICE,
    text: '并入后的正文',
    parentId: root.message_id,
    at: feishu.now() * 1000,
  })
  await h.until(() => !!feishu.messages.get(APP, later.message_id))
  await h.fake.push(APP, 'im.message.receive_v1', h.fake.receiveEvent(later))
  const rows = db
    .prepare("SELECT issue_id,body FROM issue_events WHERE kind='external' ORDER BY seq")
    .all()
  assert.deepEqual(
    rows.map((row) => row.issue_id),
    ['X-1', 'X-2'],
  )
  assert.equal(JSON.parse(String(rows[1]?.body)).clearedWait, true)
  assert.doesNotMatch(JSON.stringify(rows), /正文/)
  assert.equal(db.prepare('SELECT count(*) AS n FROM issues').get()?.n, 2)
  assert.equal(db.prepare('SELECT issue_id FROM feishu_issue_threads').get()?.issue_id, 'X-2')
  const closed = resultOf(
    await board('issue_close', { id: 'X-2', outcome: 'done', reason: '已处理' }),
  ).issue
  assert.equal(closed.outcome, 'done')
  assert.equal(closed.replyOwed, false)
})

test('飞书问答直接回帖且不建 issue，需跟进的线程绑定到已有 issue', async (t) => {
  const { h, pi, feishu, manager, threadId, say, mention, advance, turnStarts } = await setup(t)
  const { managers, sessionTree } = h.env.device
  const db = managers.store.db
  const count = db.prepare('SELECT count(*) AS n FROM issues WHERE manager_id=?')
  const call = async (ns: string, name: string, args: unknown) => {
    const response = await pi.callTool(threadId, ns, name, args)
    assert.ok(response)
    return resultOf(response.answer)
  }
  const feishuTool = (name: string, args: unknown) => call(FEISHU_TOOLS_NAMESPACE, name, args)
  const end = async () => {
    pi.end(threadId)
    await until(() => !sessionTree.isActive(threadId), '经理空闲')
  }
  const deliver = async (text: string) => {
    const before = turnStarts().length
    const message = await say({
      chatId: TEAM,
      sender: ALICE,
      text: `@_user_1 ${text}`,
      mentions: [mention],
    })
    advance(25)
    await until(() => turnStarts().length === before + 1, '飞书消息送进经理回合')
    return message
  }
  const { issue } = await call('litch_manager', 'issue_create', { title: '周会发布流程' })
  await end()

  const question = await deliver('周会几点开始？')
  await feishuTool(FEISHU_TOOL.send, {
    chat: TEAM,
    replyTo: question.message_id,
    text: '下午三点。',
    operationId: 'issue-chat-question',
  })
  await feishuTool(FEISHU_TOOL.inboxDone, {})
  await h.until(() =>
    h.fake.calls.some(({ path }) => path.endsWith(`/${question.message_id}/reply`)),
  )
  assert.equal(feishu.inbox.list(manager.id, ['processed'])[0]?.messageId, question.message_id)
  assert.equal(db.prepare('SELECT count(*) AS n FROM feishu_issue_threads').get()?.n, 0)
  assert.equal(count.get(manager.id)?.n, 1)
  await end()

  const followup = await deliver('发布窗口还没确定，请继续跟进周会发布流程。')
  assert.deepEqual(
    await feishuTool(FEISHU_TOOL.threadBind, { messageId: followup.message_id, issue: issue.id }),
    { issue: issue.id },
  )
  await feishuTool(FEISHU_TOOL.inboxDone, {})
  assert.equal(count.get(manager.id)?.n, 1)
  assert.equal(db.prepare('SELECT issue_id FROM feishu_issue_threads').get()?.issue_id, issue.id)
  advance(1)
  await say({
    chatId: TEAM,
    sender: BOB,
    text: '时间定在周四。',
    parentId: followup.message_id,
    at: feishu.now() * 1000,
  })
  await h.until(
    () =>
      db.prepare("SELECT issue_id FROM issue_events WHERE kind='external'").get()?.issue_id ===
      issue.id,
  )
  await end()
})
