import assert from 'node:assert/strict'
import test from 'node:test'
import { DINGTALK_TOOLS_NAMESPACE } from '../../protocol/src/client-tools-dingtalk.mjs'
import {
  DINGTALK_EXTENSION,
  DINGTALK_STATE,
  DINGTALK_UPDATE,
} from '../../protocol/src/dingtalk.mjs'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
} from '../../protocol/src/manager.mjs'
import { requestDetails } from '../src/dingtalk/wake.mjs'
import { startChild } from '../src/session-start.mjs'
import { APP_KEY, CORP, EMPLOYEE, FakeDingTalk, GROUP, ROBOT, SECRET } from './dingtalk-fake.mjs'
import { FakeEngine, failureOf, resultOf } from './fake-engine.mjs'
import { rig, TestClient } from './helpers.mjs'
import { until } from './tree-kit.mjs'

test('持久化失败发送失败 ACK；原生引用与编号有歧义时完整保留候选，同群约束阻止串话', async (t) => {
  const fake = new FakeDingTalk()
  await fake.start()
  const pi = new FakeEngine('pi')
  pi.handlers['thread/name/set'] = () => ({})
  const env = rig({ pi }, {}, { dingtalk: { fixture: { origin: fake.origin, batchSeconds: 60 } } })
  const admin = new TestClient((wire) => env.device.attach(wire, true))
  t.after(async () => {
    admin.close()
    await env.close()
    await fake.close()
  })
  await admin.initialize(['harness', 'litchManager', DINGTALK_EXTENSION])
  const { manager, threadId } = await admin.call(MANAGER_METHOD.create, {
    cwd: env.stateDir,
    harness: 'pi',
    model: null,
    effort: null,
    name: '经理',
    scope: '示例',
    template: 'blank',
    dispatch: { ...MANAGER_DEFAULT_DISPATCH, worktree: false },
    contact: { ...MANAGER_DEFAULT_CONTACT },
    rules: '',
    firstTask: '',
  })
  await until(() => pi.running(threadId), '经理首回合')
  const configure = (appSecret: string) =>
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
  await configure('invalid-test-secret')
  await until(
    async () => (await admin.call(DINGTALK_STATE, {})).connection === 'authentication',
    '鉴权失败',
  )
  await configure(SECRET)
  await until(() => fake.connections === 1, '正确凭据连接')
  await admin.call(DINGTALK_UPDATE, { action: 'member', userId: EMPLOYEE, name: '测试成员' })
  await admin.call(DINGTALK_UPDATE, { action: 'group', id: GROUP, name: '测试群', mode: 'free' })
  const dt = env.device.dingtalk
  assert.ok(dt)
  const { store } = dt
  const scope = store.config()?.scope
  assert.ok(scope)
  const configureGroup = (id: string, text: string, extra: Record<string, unknown> = {}) =>
    fake.message(id, {
      conversationType: '2',
      conversationId: GROUP,
      isInAtList: true,
      text: { content: text },
      ...extra,
    })
  const one = configureGroup('group-one', '同群本地原文')
  const insert = store.insert
  store.insert = () => {
    throw new Error('模拟写入失败')
  }
  assert.equal((await fake.push(one)).code, 500)
  assert.equal(store.records(scope).length, 0)
  store.insert = insert
  assert.equal((await fake.push(one)).code, 200)
  await fake.push(configureGroup('group-two', '另一项请求'))
  await fake.push(fake.message('dm', { text: { content: '私聊内容' } }))
  await fake.push(
    configureGroup('group-three', '继续 DT-2 或 DT-3', {
      originalMsgId: 'group-one',
      repliedMsg: { msgtype: 'text', text: { content: '平台摘录' } },
    }),
  )
  const record = store.request(scope, 'DT-4')
  assert.ok(record)
  assert.equal(requestDetails(dt, record).quote, '同群本地原文')
  assert.deepEqual(requestDetails(dt, record).continues, ['DT-1', 'DT-2'])
  assert.equal(
    (
      await fake.push(
        configureGroup('group-remote-quote', '请看引用', {
          originalMsgId: 'group-unseen',
          text: {
            content: '请看引用',
            repliedMsg: {
              msgType: 'text',
              msgId: 'group-unseen',
              content: { text: '平台随引用携带的原文' },
            },
          },
        }),
      )
    ).code,
    200,
  )
  const remoteQuote = store.request(scope, 'DT-5')
  assert.ok(remoteQuote)
  assert.equal(requestDetails(dt, remoteQuote).quote, '平台随引用携带的原文')

  pi.end(threadId)
  await until(
    () => env.device.managers.manager(manager.id).reset?.phase === 'ready',
    '经理自动换绑并安装钉钉工具',
    5000,
  )
  const activeThreadId = env.device.managers.manager(manager.id).threadId
  await until(() => pi.running(activeThreadId), '经理回合')
  const child = await startChild(
    env.device.sessionTree,
    activeThreadId,
    {
      kind: 'fresh',
      title: '测试钉钉工作线',
      prompt: '请按授权回复',
      worktree: false,
      wakeParent: false,
    },
    'model',
  )
  const childId = child.threadId
  assert.ok(childId)
  await until(() => pi.running(childId), '工作线回合')
  assert.ok(
    env.device.sessionTree.store
      .tools(childId)
      ?.some((spec) => (spec as { name: string }).name === DINGTALK_TOOLS_NAMESPACE),
  )
  const invoke = async (id: string, tool: string, args: unknown) => {
    const result = await pi.callTool(id, DINGTALK_TOOLS_NAMESPACE, tool, args)
    assert.ok(result)
    return result.answer
  }
  const denied = await invoke(childId, 'reply', { requestId: 'DT-4', text: '尚未获授权' })
  assert.equal(failureOf(denied), 'invalid')
  await invoke(activeThreadId, 'delegate', { requestId: 'DT-4', threadId: childId })
  assert.equal(resultOf(await invoke(childId, 'read', { requestId: 'DT-4' })).id, 'DT-4')
  assert.equal(failureOf(await invoke(childId, 'read', { requestId: 'DT-1' })), 'invalid')
  assert.equal(
    resultOf(await invoke(childId, 'reply', { requestId: 'DT-4', text: '已核实' })).status,
    'queued',
  )
  await until(() => fake.sent.length === 1, '获授权的工作线回复')
  await invoke(activeThreadId, 'delegate', { requestId: 'DT-4', threadId: childId, revoke: true })
  assert.equal(failureOf(await invoke(childId, 'read', { requestId: 'DT-4' })), 'invalid')
})
