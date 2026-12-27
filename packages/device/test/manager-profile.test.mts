import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
  type ManagerCreateParams,
} from '../../protocol/src/manager.mjs'
import {
  isManagerQuestionTools,
  managerQuestionTools,
} from '../../protocol/src/manager-question.mjs'
import { assistantInstructions } from '../../protocol/src/prompt-text.mjs'
import { WORKBUDDY_ASSISTANT_MODES } from '../../protocol/src/resume-tools.mjs'
import { parseSessionEvent } from '../../protocol/src/session-tree.mjs'
import { managerTools, updateInstalledManagerRules } from '../src/manager-rules.mjs'
import { startChild } from '../src/session-start.mjs'
import { codexRig, sentTo } from './codex-kit.mjs'
import { FakeEngine } from './fake-engine.mjs'
import { rig } from './helpers.mjs'
import { text, until } from './tree-kit.mjs'

const draft = (cwd: string): ManagerCreateParams => ({
  cwd,
  harness: 'pi',
  name: '店铺助手',
  scope: '店铺运营',
  rules: '先核对库存。',
  template: 'blank',
  firstTask: '',
  model: null,
  effort: null,
  dispatch: MANAGER_DEFAULT_DISPATCH,
  contact: MANAGER_DEFAULT_CONTACT,
})
const extensions = ['harness', 'litchManager', 'sessionTree', 'clientTools']
const checkRules = (rules: string | null) => {
  assert.ok(rules)
  assert.match(rules, /WakeQora 私人助手/)
  assert.match(rules, /店铺运营/)
  assert.match(rules, /先核对库存/)
  assert.match(rules, /助手看板/)
  assert.match(rules, /子任务/)
  assert.doesNotMatch(rules.replace('WakeQora', ''), /[a-zA-Z]|经理|董事/)
}

test('助手热更保留角色，事项答疑沿用受限工具集', () => {
  const settings = { ...draft('/shop'), profile: 'assistant' as const }
  const installed = managerTools({ ...settings, rules: '旧要求' }, false)
  const refreshed = updateInstalledManagerRules(installed, settings, false)
  checkRules(assistantInstructions(refreshed))
  assert.doesNotMatch(assistantInstructions(refreshed) ?? '', /旧要求/)
  const tools = managerQuestionTools('item', 'thread', 'assistant')
  assert.ok(isManagerQuestionTools(tools))
  assert.deepEqual(
    tools.map((s) => s.tools),
    managerQuestionTools('item', 'thread').map((s) => s.tools),
  )
  assert.match(assistantInstructions(tools) ?? '', /私人助手事项答疑/)
})

test('缺省和显式经理生成相同工具与指令，照常规划并提醒归档', async (t) => {
  const pi = new FakeEngine('pi')
  const env = rig({ pi })
  t.after(() => env.close())
  const client = env.connect()
  await client.initialize(extensions)
  const input = draft(env.stateDir)
  assert.deepEqual(managerTools(input), managerTools({ ...input, profile: 'manager' }))
  assert.deepEqual(
    managerTools(input).map((s) => s.tools),
    managerTools({ ...input, profile: 'assistant' }).map((s) => s.tools),
  )
  for (const spec of [input, { ...input, profile: 'manager' }]) {
    const { threadId } = await client.call(MANAGER_METHOD.create, spec)
    const turns = () => pi.sent('turn/start').filter((p) => p.threadId === threadId)
    await until(() => pi.running(threadId), '经理开场')
    const first = turns()[0].input[0].text
    assert.equal(parseSessionEvent(first).event?.kind, 'manager-open')
    assert.match(first, /Plan the first issues/)
    pi.end(threadId, 'completed', '计划')
    await until(() => !env.device.sessionTree.isActive(threadId), '开场结束')
    await client.call('turn/start', { threadId, input: text('记住库存数量') })
    pi.end(threadId, 'completed', '收到')
    await until(() => turns().length === 3, '归档提醒')
    assert.match(turns()[2].input[0].text, /chat_distill/)
    pi.end(threadId)
  }
})

test('私人助手静默创建，两轮聊天不提醒，设备重启、恢复、接班与派生后角色不串用', async (t) => {
  const pi = new FakeEngine('pi')
  let env = rig({ pi })
  pi.handlers['thread/name/set'] = () => ({})
  t.after(() => env.close())
  let client = env.connect()
  await client.initialize(extensions)
  const input = { ...draft(env.stateDir), profile: 'assistant' }
  const { manager, threadId } = await client.call(MANAGER_METHOD.create, input)
  assert.equal(manager.profile, 'assistant')
  assert.deepEqual(env.device.managers.store.deliveries(manager.id), [])
  assert.equal(pi.sent('turn/start').length, 0)
  for (const [index, message] of ['看看今天的库存', '再看昨天的'].entries()) {
    if (index === 1) {
      await env.device.close()
      env = rig({ pi }, {}, { stateDir: env.stateDir })
      client = env.connect()
      await client.initialize(extensions)
      const list = await client.call(MANAGER_METHOD.list, {})
      assert.equal(list.managers[0].profile, 'assistant')
      await client.call('thread/resume', { threadId })
    }
    checkRules(assistantInstructions(env.device.sessionTree.store.tools(threadId)))
    const { turn } = await client.call('turn/start', { threadId, input: text(message) })
    pi.end(threadId, 'completed', '已核对')
    await until(() => !env.device.sessionTree.isActive(threadId), '聊天结束')
    assert.equal(env.device.managers.issues.chat.unrouted(threadId, turn.id).length, index + 1)
    assert.equal(env.device.sessionTree.turnEndChecks.peek(threadId), undefined)
  }
  assert.deepEqual(
    pi.sent('turn/start').map((p) => p.input[0].text),
    ['看看今天的库存', '再看昨天的'],
  )
  await client.call(MANAGER_METHOD.reset, { managerId: manager.id })
  const current = () => env.device.managers.manager(manager.id)
  await until(() => {
    const state = current()
    assert.notEqual(state.reset?.phase, 'failed', JSON.stringify(state.reset))
    return state.threadId !== threadId && pi.running(state.threadId)
  }, '助手接班')
  const next = current()
  assert.equal(next.profile, 'assistant')
  checkRules(assistantInstructions(pi.thread(next.threadId).dynamicTools))
  const handover = pi.sent('turn/start').at(-1).input[0].text
  assert.match(handover, /WakeQora 私人助手/)
  assert.match(handover, /再看昨天的/)
  assert.doesNotMatch(handover, /Litch|经理|董事|Plan the first issues|chat_distill/)
  const child = await startChild(
    env.device.sessionTree,
    next.threadId,
    { kind: 'fresh', title: '核对', prompt: '核对库存', wakeParent: false, worktree: false },
    'model',
  )
  const tools = pi.thread(child.threadId).dynamicTools as { name: string }[]
  assert.ok(!tools.some((s) => s.name === 'litch_manager'))
  assert.match(assistantInstructions(tools) ?? '', /子任务助手/)
  assert.doesNotMatch(pi.sent('turn/start').at(-1).input[0].text, /Litch|经理|董事/)
})

const mode = 'acp:mode:default'
const plan = 'acp:mode:plan'
function buddy(selected = mode) {
  const workbuddy = new FakeEngine('workbuddy')
  Object.assign(workbuddy.declaration, {
    capabilities: [WORKBUDDY_ASSISTANT_MODES],
    permissionPresets: [':danger-full-access', mode, plan].map((id) => ({ id })),
  })
  Object.assign(workbuddy.config, {
    activePermissionProfile: { id: selected },
    sandbox: { type: 'dangerFullAccess' },
  })
  workbuddy.handlers['model/list'] = () => ({ data: [{ id: 'fake', isDefault: true }] })
  workbuddy.handlers['thread/name/set'] = () => ({})
  return workbuddy
}

test('WorkBuddy 助手仅按声明选择原生模式，缺省不用记住的完全访问，回读不符不发布', async (t) => {
  const workbuddy = buddy()
  const env = rig({ workbuddy })
  t.after(() => env.close())
  const client = env.connect()
  await client.initialize([...extensions, 'harnessProjectPermissions'])
  const info = (await client.call('runtime/info')).harnesses[0]
  assert.deepEqual(info.assistantPermissionModes, [mode, plan])
  const other = env.connect()
  await other.initialize()
  assert.equal((await other.call('runtime/info')).harnesses[0].assistantPermissionModes, undefined)
  const input = { ...draft(env.stateDir), harness: 'workbuddy', profile: 'assistant' }
  await client.call('litch/harnessProjectPermission/set', {
    cwd: input.cwd,
    harness: input.harness,
    permission: ':danger-full-access',
    confirmed: true,
  })
  for (const patch of [
    { permission: ':workspace' },
    { permission: ':read-only' },
    { permission: 'acp:mode:unknown' },
    { permission: mode, profile: 'manager' },
  ]) {
    const error = await client.fails(MANAGER_METHOD.create, { ...input, ...patch })
    assert.equal(error.data.reason, 'unsupportedPermission')
  }
  assert.equal(workbuddy.sent('thread/start').length, 0)
  const { manager } = await client.call(MANAGER_METHOD.create, input)
  assert.equal(manager.permission, mode)
  assert.equal(workbuddy.sent('thread/start')[0].permissions, mode)
  const mismatch = await client.fails(MANAGER_METHOD.create, {
    ...input,
    permission: plan,
    firstTask: '不可执行',
  })
  assert.equal(mismatch.data.reason, 'unsupportedPermission')
  assert.equal(workbuddy.sent('thread/archive').length, 1)
  assert.equal(workbuddy.sent('turn/start').length, 0)
  assert.equal((await client.call(MANAGER_METHOD.list)).managers.length, 1)
  // 已打开的创建表单不能沿用换账号之前的声明，也不能退回第一个高权限选项。
  workbuddy.declaration.permissionPresets = [{ id: 'acp:mode:fullAccess' }]
  const removed = await client.fails(MANAGER_METHOD.create, input)
  assert.equal(removed.data.reason, 'unsupportedPermission')
  workbuddy.declaration.capabilities = []
  assert.equal((await client.call('runtime/info')).harnesses[0].assistantPermissionModes, undefined)
  assert.equal(workbuddy.sent('thread/start').length, 2)
})

test('WorkBuddy 助手派生和换会话沿用原生审批模式，拒绝改档或跨引擎套用', async (t) => {
  const workbuddy = buddy()
  const env = rig({ workbuddy, pi: new FakeEngine('pi') })
  t.after(() => env.close())
  const client = env.connect()
  await client.initialize(extensions)
  const { manager, threadId } = await client.call(MANAGER_METHOD.create, {
    ...draft(env.stateDir),
    harness: 'workbuddy',
    profile: 'assistant',
  })
  const child = (patch: { permission?: string; harness?: string }) =>
    startChild(
      env.device.sessionTree,
      threadId,
      {
        kind: 'fresh',
        title: '库存',
        prompt: '核对库存',
        wakeParent: false,
        worktree: false,
        ...patch,
      },
      'model',
    )
  await assert.rejects(child({ permission: ':danger-full-access' }), /审批模式/)
  await assert.rejects(child({ permission: plan }), /审批模式/)
  await assert.rejects(child({ harness: 'pi' }), /Cannot compare/)
  workbuddy.declaration.permissionPresets = [{ id: plan }]
  await assert.rejects(child({}), /审批模式/)
  workbuddy.declaration.permissionPresets = [{ id: mode }]
  const started = await child({})
  assert.equal(workbuddy.sent('thread/start').at(-1).permissions, mode)
  workbuddy.end(started.threadId, 'completed', '库存已核对')
  await until(() => !env.device.sessionTree.isActive(started.threadId), '子任务结束')
  await client.call(MANAGER_METHOD.reset, { managerId: manager.id })
  await until(() => {
    const current = env.device.managers.manager(manager.id)
    assert.notEqual(current.reset?.phase, 'failed', JSON.stringify(current.reset))
    return current.threadId !== threadId
  }, '助手换会话')
  assert.equal(workbuddy.sent('thread/start').at(-1).permissions, mode)
})

test('WorkBuddy 助手确认接班只接受同引擎同模式，候选漂移时保留原绑定', async (t) => {
  const workbuddy = buddy(plan)
  const env = rig({ workbuddy, pi: new FakeEngine('pi') })
  t.after(() => env.close())
  const client = env.connect()
  await client.initialize([...extensions, 'litchManagerResetTarget'])
  const { manager, threadId } = await client.call(MANAGER_METHOD.create, {
    ...draft(env.stateDir),
    profile: 'assistant',
    harness: 'workbuddy',
    permission: plan,
  })
  const managerId = manager.id
  const preview = (target?: unknown) =>
    client.call(MANAGER_METHOD.resetPreview, { managerId, target })
  const { target, canSubmit, expectedThreadId } = await preview()
  assert.equal(canSubmit, true)
  assert.equal(target.permission, plan)
  for (const patch of [
    { permission: mode },
    { permission: ':danger-full-access' },
    { harness: 'pi' },
    { permission: 'acp:mode:unknown' },
  ]) {
    const blocked = await preview({ ...target, ...patch })
    assert.equal(blocked.canSubmit, false)
    assert.ok(blocked.reasons.some((r: { code: string }) => r.code === 'permissionMismatch'))
    const error = await client.fails(MANAGER_METHOD.reset, {
      managerId,
      target: blocked.target,
      expectedThreadId,
      expectedSettingsHash: blocked.expectedSettingsHash,
      requestId: JSON.stringify(patch),
    })
    assert.equal(error.data.litch, 'managerResetUnavailable')
  }
  Object.assign(workbuddy.config, { activePermissionProfile: { id: 'acp:mode:unknown' } })
  assert.equal((await preview()).canSubmit, false)
  Object.assign(workbuddy.config, { activePermissionProfile: { id: plan } })
  const resume = workbuddy.handlers['thread/resume']
  assert.ok(resume)
  workbuddy.handlers['thread/resume'] = (params, connection) => {
    const settings = resume(params, connection) as Record<string, unknown>
    return params.threadId === threadId ? settings : { ...settings, approvalPolicy: 'never' }
  }
  const { expectedSettingsHash } = await preview(target)
  await client.call(MANAGER_METHOD.reset, {
    managerId,
    target,
    expectedThreadId,
    expectedSettingsHash,
    requestId: 'drift',
  })
  const current = () => env.device.managers.manager(managerId)
  await until(() => current().reset?.phase === 'failed', '候选复核')
  assert.equal(current().threadId, threadId)
  assert.match(current().reset?.error ?? '', /审批模式/)
  workbuddy.handlers['thread/resume'] = resume
  const retry = await preview()
  await client.call(MANAGER_METHOD.reset, {
    managerId,
    target: retry.target,
    expectedThreadId,
    expectedSettingsHash: retry.expectedSettingsHash,
    requestId: 'keep',
  })
  await until(() => current().threadId !== threadId, '接班提交')
  assert.equal(current().permission, plan)
  assert.equal(workbuddy.sent('thread/start').at(-1).permissions, plan)
})

test('原生入口创建及恢复均保留中文规则，显式首项任务只执行一次', async (t) => {
  const env = codexRig()
  t.after(() => env.close())
  const client = env.connect()
  await client.initialize(extensions)
  const firstTask = '请核对库存'
  const { threadId } = await client.call(MANAGER_METHOD.create, {
    ...draft(env.stateDir),
    harness: 'codex',
    profile: 'assistant',
    firstTask,
  })
  await until(() => sentTo(env.codex, 'turn/start').length === 1, '首项任务')
  assert.equal(sentTo(env.codex, 'turn/start')[0].input[0].text, firstTask)
  await client.call('thread/resume', { threadId })
  for (const method of ['thread/start', 'thread/resume'])
    checkRules(sentTo(env.codex, method).at(-1).developerInstructions)
})
