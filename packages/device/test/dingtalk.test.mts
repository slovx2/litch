import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { type TestContext } from 'node:test'
import { DINGTALK_TOOLS_NAMESPACE } from '../../protocol/src/client-tools-dingtalk.mjs'
import {
  DINGTALK_CHANGED,
  DINGTALK_EXTENSION,
  DINGTALK_STATE,
  DINGTALK_UPDATE,
} from '../../protocol/src/dingtalk.mjs'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
} from '../../protocol/src/manager.mjs'
import { REVIEWS_EXTENSION, REVIEWS_METHOD } from '../../protocol/src/reviews.mjs'
import { attachmentUrl, DingTalkError } from '../src/dingtalk/api.mjs'
import {
  APP_KEY,
  CORP,
  DOWNLOAD_CODE,
  EMPLOYEE,
  FakeDingTalk,
  GROUP,
  ROBOT,
  SECRET,
} from './dingtalk-fake.mjs'
import { FakeEngine, resultOf } from './fake-engine.mjs'
import { rig, settle, TestClient } from './helpers.mjs'
import { until } from './tree-kit.mjs'

test('钉钉返回阿里云 HTTP 附件地址时只走 HTTPS，并保留签名', () => {
  const oss = 'example.oss-cn-hangzhou.aliyuncs.com'
  const resource = '/test%20file.txt?Signature=abc%2Bdef%3D&Expires=120'
  assert.equal(attachmentUrl(`http://${oss}${resource}`).href, `https://${oss}${resource}`)
  for (const url of [
    `http://${oss}.example.com${resource}`,
    `http://${oss}:8000${resource}`,
    `http://account@${oss}${resource}`,
    `http://${oss}${resource}#fragment`,
  ])
    assert.throws(() => attachmentUrl(url), DingTalkError)
})

async function fixture(t: TestContext, harness = 'pi') {
  const fake = new FakeDingTalk()
  await fake.start()
  t.after(() => fake.close())
  const pi = new FakeEngine(harness)
  pi.handlers['thread/name/set'] = () => ({})
  let now = Date.now()
  const options = {
    dingtalk: {
      fixture: {
        origin: fake.origin,
        now: () => now,
        tickMs: 10,
        reconnectMs: 30,
        batchSeconds: 2,
      },
    },
  }
  let env = rig({ [harness]: pi }, {}, options)
  let admin = new TestClient((wire) => env.device.attach(wire, true))
  await admin.initialize(['harness', 'litchManager', DINGTALK_EXTENSION, REVIEWS_EXTENSION])
  t.after(async () => {
    admin.close()
    await env.close()
  })
  const { manager, threadId } = await admin.call(MANAGER_METHOD.create, {
    cwd: env.stateDir,
    harness,
    model: null,
    effort: null,
    name: '示例经理',
    scope: '示例项目',
    template: 'blank',
    dispatch: { ...MANAGER_DEFAULT_DISPATCH, worktree: false },
    contact: { ...MANAGER_DEFAULT_CONTACT },
    rules: '',
    firstTask: '',
  })
  await until(() => pi.running(threadId), '经理首回合')
  const configure = async (appSecret = SECRET) =>
    admin.call(DINGTALK_UPDATE, {
      action: 'configure',
      appKey: APP_KEY,
      appSecret,
      robotCode: ROBOT,
      corpId: CORP,
      managerId: manager.id,
      ownerPrincipalId: EMPLOYEE,
      allowOthersConfirmed: true,
    })
  await configure()
  await until(() => fake.connections === 1, '钉钉建立连接')
  await admin.call(DINGTALK_UPDATE, { action: 'member', userId: EMPLOYEE, name: '示例成员' })
  const allow = (mode = 'free') =>
    admin.call(DINGTALK_UPDATE, { action: 'group', id: GROUP, name: '示例项目群', mode })
  const currentThreadId = () => env.device.managers.manager(manager.id).threadId
  const tool = async (name: string, args: unknown = {}) => {
    const found = await pi.callTool(currentThreadId(), DINGTALK_TOOLS_NAMESPACE, name, args)
    assert.ok(found)
    return resultOf(found.answer)
  }
  const group = (msgId: string, fields: Record<string, unknown> = {}) =>
    fake.message(msgId, {
      conversationType: '2',
      conversationId: GROUP,
      isInAtList: true,
      ...fields,
    })
  return {
    fake,
    pi,
    threadId,
    manager,
    allow,
    group,
    tool,
    configure,
    get env() {
      return env
    },
    get admin() {
      return admin
    },
    get now() {
      return now
    },
    advance(seconds: number) {
      now += seconds * 1000
    },
    async restart() {
      const stateDir = env.stateDir
      admin.close()
      await env.device.close()
      env = rig({ [harness]: pi }, {}, { ...options, stateDir })
      admin = new TestClient((wire) => env.device.attach(wire, true))
      await admin.initialize(['harness', 'litchManager', DINGTALK_EXTENSION, REVIEWS_EXTENSION])
    },
  }
}

test('私聊只绑成员也进入无人值守；未声明、非管理员、身份错或群未明确 @ 都挡住', async (t) => {
  const h = await fixture(t)
  const plain = h.env.connect()
  t.after(() => plain.close())
  await plain.initialize(['harness'])
  await assert.rejects(plain.call(DINGTALK_STATE, {}), {
    message: 'This method requires litchDingtalk',
  })
  const readOnly = h.env.connect()
  t.after(() => readOnly.close())
  await readOnly.initialize(['harness', DINGTALK_EXTENSION])
  assert.equal((await readOnly.call(DINGTALK_STATE, {})).admin, false)
  await assert.rejects(readOnly.call(DINGTALK_UPDATE, { action: 'enable', enabled: false }), {
    message: 'This operation requires a device administrator',
  })
  assert.equal(h.env.device.managers.unattended(h.threadId), 'manager')
  const ignored = [
    h.fake.message('missing-staff', { senderStaffId: undefined }),
    h.fake.message('spoof-staff', { senderUserId: 'other-user' }),
    h.fake.message('wrong-corp', { senderCorpId: 'other-org' }),
    h.fake.message('wrong-robot', { robotCode: 'other-bot' }),
    h.fake.message('unbound', { senderStaffId: 'unbound' }),
    h.group('unapproved'),
  ]
  for (const payload of ignored) assert.equal((await h.fake.push(payload)).code, 200)
  await h.allow()
  assert.equal((await h.fake.push(h.group('unmentioned', { isInAtList: false }))).code, 200)
  assert.equal((await h.fake.push(h.group('external-group', { isExternal: true }))).code, 200)
  const store = h.env.device.dingtalk?.store
  assert.ok(store)
  const config = store.config()
  assert.ok(config)
  assert.equal(store.records(config.scope).length, 0)
  const note = h.admin.waitFor(
    (frame) => (frame as { method?: string }).method === DINGTALK_CHANGED,
  )
  h.fake.drop()
  await note
  await until(() => h.fake.connections === 2, 'Stream 重连')
  await until(
    async () => (await h.admin.call(DINGTALK_STATE, {})).connection === 'online',
    '重连状态',
  )
  assert.ok(
    (await h.admin.call(DINGTALK_STATE, {})).gaps.every((gap: { to: unknown }) => gap.to !== null),
  )
  const ping = await h.fake.push({ opaque: 'example' }, 'SYSTEM', 'ping')
  assert.equal(ping.code, 200)
  assert.deepEqual(JSON.parse(String(ping.data)), { opaque: 'example' })
  assert.doesNotMatch(
    JSON.stringify(await h.admin.call(DINGTALK_STATE, {})),
    /example-app|example-test-secret|example-robot/,
  )
})

test('无客户端时私聊与群 @ 成批进入经理；引用附件按需下载，回复回到原会话', async (t) => {
  const h = await fixture(t, 'claude-code')
  await h.allow()
  const store = h.env.device.dingtalk?.store
  assert.ok(store)
  const config = store.config()
  assert.ok(config)
  h.admin.close()
  const dm = h.fake.message('private', { text: { content: '私聊测试' } })
  assert.equal((await h.fake.push(dm)).code, 200)
  assert.equal(store.records(config.scope).length, 1, '收到 ACK 时消息已经落盘')
  assert.equal((await h.fake.push(dm)).code, 200)
  assert.equal(store.records(config.scope).length, 1)
  await h.fake.push(h.group('group-first', { text: { content: '群原文' } }))
  await h.fake.push(
    h.group('group-quote', {
      msgtype: 'richText',
      content: {
        richText: [{ text: '请接着看' }, { type: 'picture', pictureDownloadCode: DOWNLOAD_CODE }],
      },
      originalMsgId: 'remote-file',
      repliedMsg: {
        msgtype: 'file',
        msgId: 'remote-file',
        content: { fileName: 'example.txt', downloadCode: DOWNLOAD_CODE },
      },
      sessionWebhook: `${h.fake.origin}/robot/sendBySession?session=sample-capability`,
      sessionWebhookExpiredTime: h.now + 60_000,
    }),
  )
  assert.equal(h.fake.downloads, 0)
  h.pi.end(h.threadId)
  h.advance(3)
  await until(
    () => JSON.stringify(h.pi.current(h.threadId)?.items ?? []).includes('manager-dingtalk'),
    '经理收到设备投递',
    8000,
  )
  assert.ok(
    h.env.device.sessionTree.store
      .tools(h.threadId)
      ?.some((spec) => (spec as { name: string }).name === DINGTALK_TOOLS_NAMESPACE),
    '原地刷新安装了工具',
  )
  const turn = JSON.stringify(h.pi.current(h.threadId)?.items)
  assert.match(turn, /DT-1.*DT-2.*DT-3/)
  assert.doesNotMatch(turn, /sample-capability|download-test-capability|temporary-test-capability/)
  const read = await h.tool('read', { requestId: 'DT-3' })
  assert.deepEqual(
    read.attachments.map((item: { name: string }) => item.name),
    ['picture', 'example.txt'],
  )
  const file = await h.tool('attachment', { requestId: 'DT-3', index: 2 })
  assert.equal(h.fake.downloads, 1)
  assert.equal(readFileSync(file.path, 'utf8'), '示例附件')
  assert.doesNotMatch(JSON.stringify(file), /download-test-capability|temporary-test-capability/)
  await h.tool('reply', { requestId: 'DT-1', text: '收到私聊' })
  await h.tool('reply', { requestId: 'DT-2', text: '**回复群**', format: 'markdown' })
  await h.tool('reply', { requestId: 'DT-3', text: '收到附件', mentionSender: true })
  await until(() => h.fake.sent.length === 3, '三条回复都送出')
  assert.deepEqual(
    h.fake.sent.map((x) => x.path),
    ['/v1.0/robot/oToMessages/batchSend', '/v1.0/robot/groupMessages/send', '/robot/sendBySession'],
  )
  assert.deepEqual(h.fake.sent[0]?.body.userIds, [EMPLOYEE])
  assert.equal(h.fake.sent[1]?.body.openConversationId, GROUP)
  assert.equal(h.fake.sent[1]?.body.msgKey, 'sampleMarkdown')
  assert.match(String(h.fake.sent[1]?.body.msgParam), /\[DT-2\].*\*\*回复群\*\*/)
  assert.deepEqual(h.fake.sent[2]?.body.at, { atUserIds: [EMPLOYEE], isAtAll: false })
})

test('审批和临时回传过期后走主动 API；结果不明及入箱重启恢复', async (t) => {
  const h = await fixture(t)
  // 结束绑定前开启的首回合，让非 Claude 经理自动换绑并安装 litch_dingtalk 工具后再调用回复。
  h.pi.end(h.threadId)
  await until(
    () => h.env.device.managers.manager(h.manager.id).reset?.phase === 'ready',
    '经理自动安装钉钉工具',
    5000,
  )
  const activeThreadId = h.env.device.managers.manager(h.manager.id).threadId
  await until(() => h.pi.running(activeThreadId), '新经理接班回合')
  await h.allow('approval')
  const old = h.group('expiring', {
    sessionWebhook: `${h.fake.origin}/robot/sendBySession?session=expired`,
    sessionWebhookExpiredTime: h.now - 1,
  })
  await h.fake.push(old)
  const queued = await h.tool('reply', { requestId: 'DT-1', text: '回复原群', mentionSender: true })
  assert.equal(queued.status, 'pending')
  assert.equal(h.fake.sent.length, 0)
  const { review } = await h.admin.call(REVIEWS_METHOD.get, { reviewId: queued.reviewId })
  assert.equal(review.provider, 'dingtalk')
  assert.equal(review.preview.provider, 'dingtalk')
  assert.deepEqual(review.preview.mentions, [{ userId: EMPLOYEE, name: '示例成员' }])
  h.fake.dropResponse = true
  await h.admin.call(REVIEWS_METHOD.decide, {
    reviewId: review.reviewId,
    decision: 'approve',
    expectedRevision: review.revision,
  })
  await until(
    async () => (await h.admin.call(DINGTALK_STATE, {})).pendingChecks === 1,
    '待核对持久化',
  )
  assert.equal(h.fake.sent[0]?.path, '/v1.0/robot/groupMessages/send')
  assert.equal(h.fake.sent[0]?.body.openConversationId, GROUP)
  const repeated = await h.tool('reply', {
    requestId: 'DT-1',
    text: '回复原群',
    mentionSender: true,
  })
  assert.equal(repeated.id, queued.id)
  await h.fake.push(h.fake.message('queued-before-restart'))
  await h.restart()
  await until(() => h.fake.connections === 2, '重启后重建连接')
  assert.equal((await h.admin.call(DINGTALK_STATE, {})).pendingChecks, 1)
  assert.equal((await h.fake.push(old)).code, 200)
  const store = h.env.device.dingtalk?.store
  assert.ok(store)
  const config = store.config()
  assert.ok(config)
  assert.deepEqual(
    store.records(config.scope).map((r) => r.seq),
    [1, 2],
  )
  await settle(60)
  assert.equal(h.fake.sent.length, 1)
})
