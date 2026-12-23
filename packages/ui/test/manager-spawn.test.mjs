// 经理手动派出工作线专用页（manager-spawn.ts）纯逻辑测试：
// 覆盖 dispatch 继承、切回父引擎显式 harness、跨引擎防串设置、换型号清旧强度、
// fresh 区分省略继承与显式 '' 目标引擎默认、fork 仅同引擎 Claude Code、防默认值覆盖与过期守卫。
import assert from 'node:assert/strict'
import { test } from 'node:test'

const {
  canManagerFork,
  changeManagerSpawnHarness,
  changeManagerSpawnKind,
  changeManagerSpawnModel,
  ENGINE_DEFAULT_VALUE,
  INHERIT_VALUE,
  inheritedForHarness,
  initialManagerSpawnFields,
  managerSpawnBlocker,
  managerSpawnFatalBlocker,
  managerSpawnParams,
  syncManagerSpawnDefaults,
} = await import('../src/manager/manager-spawn.ts')

const readyDevice = {
  connection: 'online',
  sessionTree: true,
  worktrees: true,
  harnesses: [
    { id: 'claude-code', state: 'ready', abilities: { fork: true } },
    { id: 'codex', state: 'ready', abilities: { fork: true } },
    { id: 'pi', state: 'ready', abilities: { fork: true } },
    { id: 'agy', state: 'ready', abilities: { fork: false } },
  ],
}

const managerWithSeparateDispatch = {
  id: 'm1',
  threadId: 't-mgr',
  harness: 'claude-code',
  model: 'claude-opus-4',
  effort: 'high',
  status: 'active',
  dispatch: {
    harness: 'codex',
    model: 'gpt-5.3-codex',
    effort: 'medium',
    worktree: true,
    merge: 'manager',
    maxRunningLines: 4,
  },
}

test('初始值继承经理有效派线设置，提交显式带 harness、省略 model/effort 继承，且不带项目目录和全局调度字段', () => {
  const fields = initialManagerSpawnFields(managerWithSeparateDispatch, null, true)
  assert.equal(fields.harness, 'codex')
  assert.equal(fields.model, INHERIT_VALUE)
  assert.equal(fields.effort, INHERIT_VALUE)
  assert.equal(fields.worktree, true)

  const params = managerSpawnParams(
    { ...fields, title: '  接口联调  ', prompt: '  完成回归  ', background: ' 已有方案 ' },
    managerWithSeparateDispatch,
    { device: readyDevice },
  )
  assert.deepEqual(params, {
    kind: 'fresh',
    harness: 'codex',
    title: '接口联调',
    prompt: '完成回归',
    background: '已有方案',
    wakeParent: true,
    worktree: true,
  })
  assert.equal('workspaceId' in params, false)
  assert.equal('cwd' in params, false)
  assert.equal('maxRunningLines' in params, false)
  assert.equal('merge' in params, false)
  assert.equal('model' in params, false)
  assert.equal('effort' in params, false)
})

test('dispatch.harness 另设时用户改回父引擎：显式传父引擎 harness，继承经理自身设置不串旧 dispatch', () => {
  const initial = initialManagerSpawnFields(managerWithSeparateDispatch, null, true)
  const backToParent = changeManagerSpawnHarness(
    initial,
    'claude-code',
    managerWithSeparateDispatch,
    { model: 'claude-sonnet-4', effort: 'low' },
    readyDevice,
  )
  assert.equal(backToParent.harness, 'claude-code')
  assert.equal(backToParent.model, INHERIT_VALUE)
  assert.equal(backToParent.effort, INHERIT_VALUE)

  const inherited = inheritedForHarness(managerWithSeparateDispatch, 'claude-code', {
    model: 'claude-sonnet-4',
    effort: 'low',
  })
  assert.deepEqual(inherited, {
    source: 'manager',
    model: 'claude-sonnet-4',
    effort: 'low',
  })

  // 显式携带 harness: 'claude-code'，不会因等于父引擎而省略导致后端误派回 codex
  const params = managerSpawnParams(
    { ...backToParent, prompt: '回到父引擎执行' },
    managerWithSeparateDispatch,
    { parentSettings: { model: 'claude-sonnet-4', effort: 'low' }, device: readyDevice },
  )
  assert.equal(params.harness, 'claude-code')
  assert.equal('model' in params, false)
  assert.equal('effort' in params, false)
})

test('跨引擎切到第三方引擎：清空旧型号/强度并省略参数，绝不串旧 dispatch', () => {
  const initial = initialManagerSpawnFields(managerWithSeparateDispatch, null, true)
  const switched = changeManagerSpawnHarness(
    { ...initial, kind: 'fork' },
    'pi',
    managerWithSeparateDispatch,
    null,
    readyDevice,
  )
  assert.equal(switched.harness, 'pi')
  assert.equal(switched.model, ENGINE_DEFAULT_VALUE)
  assert.equal(switched.effort, ENGINE_DEFAULT_VALUE)
  assert.equal(switched.kind, 'fresh')

  const params = managerSpawnParams(
    { ...switched, prompt: '跨引擎任务' },
    managerWithSeparateDispatch,
    {
      device: readyDevice,
    },
  )
  assert.equal(params.harness, 'pi')
  assert.equal('model' in params, false)
  assert.equal('effort' in params, false)
})

test('经理手动 fresh 区分省略（继承）与显式空串 ""（本次目标引擎默认），换型号清空旧强度', () => {
  const initial = initialManagerSpawnFields(managerWithSeparateDispatch, null, true)
  const inherited = inheritedForHarness(managerWithSeparateDispatch, 'codex', null)

  // 显式改用目标引擎默认模型 -> 同时清空旧强度，均显式传 ""
  const toEngineDefault = changeManagerSpawnModel(initial, ENGINE_DEFAULT_VALUE, inherited)
  assert.equal(toEngineDefault.model, ENGINE_DEFAULT_VALUE)
  assert.equal(toEngineDefault.effort, ENGINE_DEFAULT_VALUE)
  const defaultParams = managerSpawnParams(
    { ...toEngineDefault, prompt: '用目标默认' },
    managerWithSeparateDispatch,
    { device: readyDevice },
  )
  assert.equal(defaultParams.model, '')
  assert.equal(defaultParams.effort, '')

  // 换具体型号 -> 清空旧强度（不遗留旧 medium），由于原继承有 effort，显式传 effort: ""
  const toAnotherModel = changeManagerSpawnModel(initial, 'gpt-5.4', inherited)
  assert.equal(toAnotherModel.model, 'gpt-5.4')
  assert.equal(toAnotherModel.effort, ENGINE_DEFAULT_VALUE)
  const overrideParams = managerSpawnParams(
    { ...toAnotherModel, prompt: '换型号', worktree: false },
    managerWithSeparateDispatch,
    { device: readyDevice },
  )
  assert.equal(overrideParams.model, 'gpt-5.4')
  assert.equal(overrideParams.effort, '')
  assert.equal(overrideParams.worktree, false)

  // 换型号后再选具体强度 -> 传具体型号与强度
  const withEffort = managerSpawnParams(
    { ...toAnotherModel, effort: 'high', prompt: '换型号加强度' },
    managerWithSeparateDispatch,
    { device: readyDevice },
  )
  assert.equal(withEffort.model, 'gpt-5.4')
  assert.equal(withEffort.effort, 'high')
})

test('经理 fork 仅允许可替换工具的同引擎 Claude Code，不确定时不开放', () => {
  assert.equal(canManagerFork('claude-code', 'claude-code', readyDevice), true)
  assert.equal(canManagerFork('claude-code', 'codex', readyDevice), false)
  assert.equal(canManagerFork('codex', 'codex', readyDevice), false)
  assert.equal(canManagerFork('agy', 'agy', readyDevice), false)
  assert.equal(
    canManagerFork('claude-code', 'claude-code', {
      harnesses: [{ id: 'claude-code', state: 'ready', abilities: null }],
    }),
    false,
  )
  assert.equal(canManagerFork('claude-code', 'claude-code', null), false)

  // 即使字段传入 kind: 'fork'，非支持场景提交强制降为 fresh
  const forcedFresh = managerSpawnParams(
    {
      ...initialManagerSpawnFields(managerWithSeparateDispatch, null, true),
      kind: 'fork',
      prompt: 'x',
    },
    managerWithSeparateDispatch,
    { device: readyDevice },
  )
  assert.equal(forcedFresh.kind, 'fresh')

  // 同引擎 Claude Code 切到 fork 时：不支持显式空串清空，自动归位继承且绝不传 ""
  const claudeManager = {
    ...managerWithSeparateDispatch,
    dispatch: { ...managerWithSeparateDispatch.dispatch, harness: null, model: null, effort: null },
  }
  const inheritedClaude = inheritedForHarness(claudeManager, 'claude-code', null)
  const clearedFresh = {
    ...initialManagerSpawnFields(claudeManager, null, true),
    model: ENGINE_DEFAULT_VALUE,
    effort: ENGINE_DEFAULT_VALUE,
  }
  const toFork = changeManagerSpawnKind(clearedFresh, 'fork', inheritedClaude)
  assert.equal(toFork.kind, 'fork')
  assert.equal(toFork.model, INHERIT_VALUE)
  assert.equal(toFork.effort, INHERIT_VALUE)
  const forkParams = managerSpawnParams(
    { ...toFork, prompt: '  \n带上下文排障\n细节' },
    claudeManager,
    {
      device: readyDevice,
    },
  )
  assert.equal(forkParams.kind, 'fork')
  assert.equal(forkParams.title, '带上下文排障')
  assert.equal('model' in forkParams, false)
  assert.equal('effort' in forkParams, false)
  // 即使直接构造 fork + ENGINE_DEFAULT_VALUE，提交参数也绝不发 model: '' / effort: ''
  const guardedForkParams = managerSpawnParams(
    { ...clearedFresh, kind: 'fork', prompt: '守卫测试' },
    claudeManager,
    { device: readyDevice },
  )
  assert.equal(guardedForkParams.kind, 'fork')
  assert.equal('model' in guardedForkParams, false)
  assert.equal('effort' in guardedForkParams, false)
})

test('延迟加载的默认值不会覆盖用户已手动修改的字段', () => {
  const manager = {
    ...managerWithSeparateDispatch,
    model: null,
    effort: null,
    dispatch: {
      ...managerWithSeparateDispatch.dispatch,
      harness: null,
      model: null,
      effort: null,
      worktree: true,
    },
  }
  const initial = initialManagerSpawnFields(manager, null, false)
  // 用户先手动改了模型和工作树
  const edited = { ...initial, model: 'claude-sonnet-4', worktree: false }
  const dirty = new Set(['model', 'worktree'])
  const synced = syncManagerSpawnDefaults(
    edited,
    dirty,
    manager,
    { model: 'claude-opus-4', effort: 'high' },
    true,
  )
  assert.equal(synced.model, 'claude-sonnet-4')
  assert.equal(synced.worktree, false)
  assert.equal(synced.effort, ENGINE_DEFAULT_VALUE)

  // 未动过的字段正常补齐继承默认
  const cleanSynced = syncManagerSpawnDefaults(
    initial,
    new Set(),
    manager,
    { model: 'claude-opus-4', effort: 'high' },
    true,
  )
  assert.equal(cleanSynced.model, INHERIT_VALUE)
  assert.equal(cleanSynced.effort, INHERIT_VALUE)
  assert.equal(cleanSynced.worktree, true)
})

test('过期、换绑、收尾、结束、重置中、离线或不支持会话树时阻断提交', () => {
  assert.equal(
    managerSpawnBlocker({
      manager: managerWithSeparateDispatch,
      expectedSessionId: 't-mgr',
      device: readyDevice,
      targetHarness: 'codex',
    }),
    null,
  )
  assert.equal(
    managerSpawnBlocker({
      manager: undefined,
      expectedSessionId: 't-mgr',
      device: readyDevice,
      targetHarness: 'codex',
    }),
    'manager.spawn.missing',
  )
  assert.equal(
    managerSpawnBlocker({
      manager: { ...managerWithSeparateDispatch, threadId: 't-mgr-new' },
      expectedSessionId: 't-mgr',
      device: readyDevice,
      targetHarness: 'codex',
    }),
    'manager.spawn.stale',
  )
  assert.equal(
    managerSpawnBlocker({
      manager: { ...managerWithSeparateDispatch, status: 'ending' },
      expectedSessionId: 't-mgr',
      device: readyDevice,
      targetHarness: 'codex',
    }),
    'manager.endingNote',
  )
  assert.equal(
    managerSpawnBlocker({
      manager: { ...managerWithSeparateDispatch, status: 'ended' },
      expectedSessionId: 't-mgr',
      device: readyDevice,
      targetHarness: 'codex',
    }),
    'manager.readOnly',
  )
  assert.equal(
    managerSpawnBlocker({
      manager: { ...managerWithSeparateDispatch, reset: { phase: 'applying' } },
      expectedSessionId: 't-mgr',
      device: readyDevice,
      targetHarness: 'codex',
    }),
    'manager.resetApplying',
  )
  assert.equal(
    managerSpawnBlocker({
      manager: managerWithSeparateDispatch,
      expectedSessionId: 't-mgr',
      device: { ...readyDevice, connection: 'offline' },
      targetHarness: 'codex',
    }),
    'manager.offline',
  )
  assert.equal(
    managerSpawnBlocker({
      manager: managerWithSeparateDispatch,
      expectedSessionId: 't-mgr',
      device: { ...readyDevice, sessionTree: false },
      targetHarness: 'codex',
    }),
    'manager.spawn.unsupported',
  )
  // 默认派出引擎暂不可用时：阻塞提交，但不属于致命阻塞（允许用户改选其他 ready 引擎）
  assert.equal(
    managerSpawnFatalBlocker({
      manager: managerWithSeparateDispatch,
      expectedSessionId: 't-mgr',
      device: readyDevice,
    }),
    null,
  )
  assert.equal(
    managerSpawnFatalBlocker({
      manager: { ...managerWithSeparateDispatch, status: 'ended' },
      expectedSessionId: 't-mgr',
      device: readyDevice,
    }),
    'manager.readOnly',
  )
  assert.equal(
    managerSpawnBlocker({
      manager: managerWithSeparateDispatch,
      expectedSessionId: 't-mgr',
      device: readyDevice,
      targetHarness: 'missing-harness',
    }),
    'manager.harnessRequired',
  )
})
