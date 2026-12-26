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

test('WorkBuddy 助手派生和换会话沿用原生审批模式，拒绝改档或跨引擎套用', async (t) => {
  const workbuddy = new FakeEngine('workbuddy')
  const mode = 'acp:mode:default'
  Object.assign(workbuddy.config, { activePermissionProfile: { id: mode } })
  workbuddy.handlers['thread/name/set'] = () => ({})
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
  await assert.rejects(child({ harness: 'pi' }), /Cannot compare/)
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
