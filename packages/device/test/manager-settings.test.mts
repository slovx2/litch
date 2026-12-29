import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
  type ManagerCreateParams,
  type ManagerResetPreview,
  type ManagerResetTarget,
} from '../../protocol/src/manager.mjs'
import { AGY_MANAGER_TAKEOVER, RESUME_TOOLS_READ } from '../../protocol/src/resume-tools.mjs'
import { prepareInstructions } from '../src/codex-instructions.mjs'
import {
  externalManagerUpgrade,
  managerInstructions,
  managerTools,
  refreshManagerRules,
} from '../src/manager-rules.mjs'
import { validateCreate, validatePatch } from '../src/manager-validate.mjs'
import { FakeEngine } from './fake-engine.mjs'
import { rig } from './helpers.mjs'
import { treeRig, until } from './tree-kit.mjs'

const settings = (cwd: string): ManagerCreateParams => ({
  cwd,
  harness: 'pi',
  model: null,
  effort: null,
  name: '经理设定验收',
  scope: '',
  rules: '',
  template: 'blank',
  firstTask: '',
  dispatch: { ...MANAGER_DEFAULT_DISPATCH },
  contact: { ...MANAGER_DEFAULT_CONTACT },
})

test('经理设定：创建和修改允许空范围及空设定，保留用户原文，仍校验字段类型', async () => {
  const env = treeRig()
  try {
    const input = settings(env.stateDir)
    assert.equal(validateCreate(input).scope, '')
    assert.deepEqual(validatePatch({ scope: '', rules: '' }), { scope: '', rules: '' })
    assert.throws(() => validateCreate({ ...input, scope: null }), /scope must be text/)
    assert.throws(() => validatePatch({ scope: 1 }), /scope must be text/)
    assert.throws(() => validatePatch({ rules: null }), /rules must be text/)
    assert.equal(input.dispatch.worktree, false)
    const client = env.connect()
    await client.initialize(['harness', 'litchManager'])
    const { manager } = await client.call(MANAGER_METHOD.create, input)
    assert.equal(manager.scope, '')
    assert.equal(manager.rules, '')
    const rules = '  中文角色设定\n\n保留行距与空格。  '
    const updated = await client.call(MANAGER_METHOD.update, {
      managerId: manager.id,
      scope: '',
      rules,
    })
    assert.equal(updated.manager.rules, rules)
    const cleared = await client.call(MANAGER_METHOD.update, {
      managerId: manager.id,
      scope: '',
      rules: '',
    })
    assert.equal(cleared.manager.rules, '')
    assert.doesNotMatch(managerInstructions(cleared.manager), /Your scope:/)
  } finally {
    await env.close()
  }
})

test('经理自动规则：更新任务分配后恢复和分叉均采用最新设置，用户设定保持最后且不承诺桌面通知', async () => {
  const env = treeRig()
  try {
    const client = env.connect()
    await client.initialize(['harness', 'litchManager'])
    const input = { ...settings(env.stateDir), rules: 'CUSTOM-PROMPT-END' }
    const { manager, threadId } = await client.call(MANAGER_METHOD.create, input)
    const original = managerInstructions(manager)
    assert.match(original, /share the working folder/)
    assert.match(original, /By default, work lines that modify code share/)
    assert.match(original, /default, not a requirement/)
    assert.match(original, /At most 4 work lines/)
    assert.match(original, /manager merges the work line/)
    assert.doesNotMatch(original.split('\n<!--')[0] ?? '', /desktop notification/i)
    const context = {
      store: env.device.sessionTree.store,
      ask: async () => ({ config: { developer_instructions: 'project rules' } }),
      log: () => {},
    }
    const start = await prepareInstructions(
      'thread/start',
      {
        cwd: env.stateDir,
        dynamicTools: managerTools(manager),
      },
      context,
    )
    assert.ok(start)
    start.remember({ thread: { id: threadId, cwd: env.stateDir } })
    const dispatch = {
      harness: 'claude-code',
      model: 'test-model',
      effort: 'high',
      worktree: true,
      merge: 'user' as const,
      maxRunningLines: 2,
    }
    const { manager: updated } = await client.call(MANAGER_METHOD.update, {
      managerId: manager.id,
      dispatch,
      contact: { desktopNotification: false, unanswered: 'wait' },
    })
    const current = managerInstructions(updated)
    const body = current.split('\n<!--')[0] ?? ''
    assert.ok(body.endsWith(input.rules))
    assert.match(body, /Default work line harness: claude-code/)
    assert.match(body, /Default work line model: test-model/)
    assert.match(body, /reasoning effort: high/)
    assert.match(body, /Use separate worktrees/)
    assert.match(body, /Use separate worktrees for work lines that modify code by default/)
    assert.match(body, /worktree: true or false explicitly to override it for a line/)
    assert.match(body, /At most 2 work lines/)
    assert.match(body, /The user merges work lines/)
    assert.match(body, /Wait for unanswered decisions/)
    assert.doesNotMatch(body, /share the working folder|At most 4 work lines|desktop notification/i)
    assert.equal(refreshManagerRules('litch_manager', current), current)
    for (const method of ['thread/resume', 'thread/fork']) {
      const prepared = await prepareInstructions(method, { threadId }, context)
      assert.ok(prepared)
      const text = String(prepared.params.developerInstructions)
      assert.match(text, /project rules/)
      assert.match(text, /At most 2 work lines/)
      assert.match(text, /Keep at most 2 lines/)
      assert.match(text, /The user merges work lines/)
      assert.match(text, /CUSTOM-PROMPT-END/)
      assert.doesNotMatch(text, /At most 4 work lines|Keep at most 4 lines/)
    }
  } finally {
    await env.close()
  }
})

test('Antigravity 存量旧会话：改派线默认参数与通知不触发假过期；改自定义规则仍标过期待换会话', async () => {
  const env = rig({ agy: new FakeEngine('agy') })
  try {
    const client = env.connect()
    await client.initialize(['harness', 'litchManager'])
    const { manager, threadId } = await client.call(MANAGER_METHOD.create, {
      ...settings(env.stateDir),
      harness: 'agy',
      rules: '创建时的规则',
    })
    await until(() => env.device.sessionTree.isActive(threadId), '经理开场')
    const record = env.device.sessionTree.store.instructions(threadId)
    assert.equal(manager.reset.mode, 'replace')
    assert.equal(manager.reset.outdated, false)

    // 修改 dispatch.* 与 contact.desktopNotification 不触发假过期
    const dispatchUpdated = (
      await client.call(MANAGER_METHOD.update, {
        managerId: manager.id,
        dispatch: {
          ...MANAGER_DEFAULT_DISPATCH,
          worktree: true,
          merge: 'user',
          maxRunningLines: 7,
        },
        contact: { desktopNotification: false, unanswered: 'wait' },
      })
    ).manager
    assert.equal(dispatchUpdated.reset.outdated, false, '改派线设置与通知不得误标过期')
    assert.equal(dispatchUpdated.reset.mode, 'replace')

    // 存量旧会话改自定义规则仍触发过期，恢复原值解除过期
    const save = (rules: string) =>
      client.call(MANAGER_METHOD.update, { managerId: manager.id, rules })
    const edited = (await save('保存新规则')).manager
    assert.equal(edited.rules, '保存新规则')
    assert.equal(edited.reset.outdated, true)
    assert.equal(edited.reset.mode, 'replace')
    assert.equal(edited.reset.applied, manager.reset.applied)
    assert.deepEqual(env.device.sessionTree.store.instructions(threadId), record)
    assert.equal(env.device.managers.store.deliveries(manager.id).length, 0)
    assert.equal((await save(manager.rules)).manager.reset.outdated, false)
  } finally {
    await env.close()
  }
})

function agyEngine(overlay: boolean) {
  const agy = new FakeEngine('agy')
  const account = { current: 'default', confirmed: 'default' }
  agy.handlers['litch/acp/accounts/list'] = () => ({ subscription: true, current: account.current })
  agy.declaration = {
    ...agy.declaration,
    capabilities: [AGY_MANAGER_TAKEOVER],
  }
  agy.handlers['model/list'] = () => ({
    data: [
      {
        id: 'fake',
        model: 'fake',
        displayName: 'Fake',
        isDefault: true,
        supportedReasoningEfforts: [],
      },
    ],
    nextCursor: null,
  })
  const origRead = agy.handlers[RESUME_TOOLS_READ]
  assert.ok(origRead)
  agy.handlers[RESUME_TOOLS_READ] = (params, conn) => {
    const snap = origRead(params, conn) as Record<string, unknown>
    return {
      ...snap,
      overlay,
      litchAgyAccountId: account.confirmed,
      managerConfirmed: true,
      activePermissionProfile: { id: ':danger-full-access', extends: null },
      approvalPolicy: 'never',
    }
  }
  agy.config = { approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } }
  return { agy, account }
}

test('Antigravity 冷握手不宣告接班能力，创建与预览时复核', async (t) => {
  const { agy } = agyEngine(true)
  const describe = agy.handlers['runtime/info']
  assert.ok(describe)
  agy.handlers['runtime/info'] = (params, connection) => {
    const info = describe(params, connection) as Record<string, unknown>
    return params.litchProbeAgyCapabilities
      ? info
      : { ...info, cliBuild: 'unknown', capabilities: [] }
  }
  const env = rig({ agy })
  t.after(() => env.close())
  const client = env.connect()
  await client.initialize(['harness', 'litchManager', 'litchManagerResetTarget'])
  assert.ok(!agy.sent('runtime/info').some((p) => p.litchProbeAgyCapabilities))
  const { manager } = await client.call(MANAGER_METHOD.create, {
    ...settings(env.stateDir),
    harness: 'agy',
    profile: 'assistant',
    permission: ':danger-full-access',
  })
  assert.equal(manager.reset.mode, 'refresh')
  const plan = await client.call(MANAGER_METHOD.resetPreview, { managerId: manager.id })
  assert.ok(plan.candidates.find((c: { harness: string }) => c.harness === 'agy')?.enabled)
})

const savedAccount = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'

async function agyTakeover(t: TestContext) {
  const { agy, account } = agyEngine(false)
  agy.handlers['thread/name/set'] = () => ({})
  const start = agy.handlers['thread/start']
  assert.ok(start)
  agy.handlers['thread/start'] = (params, conn) => {
    const result = start(params, conn) as { thread: { id: string } }
    const thread = agy.thread(result.thread.id)
    // 共享目录中的线程即使使用已保存账号也没有 @账号 前缀。
    thread.id = result.thread.id = `agy:acp:${thread.id}`
    return result
  }
  const env = rig({ agy })
  t.after(() => env.close())
  const client = env.connect()
  await client.initialize([
    'harness',
    'litchManager',
    'litchManagerResetTarget',
    'litchAgyAccounts',
  ])
  const { manager, threadId } = await client.call(MANAGER_METHOD.create, {
    ...settings(env.stateDir),
    harness: 'agy',
    profile: 'assistant',
    permission: ':danger-full-access',
  })
  const managerId = manager.id
  const preview = (target?: ManagerResetTarget): Promise<ManagerResetPreview> =>
    client.call(MANAGER_METHOD.resetPreview, { managerId, target })
  const submit = ({ target, expectedThreadId, expectedSettingsHash }: ManagerResetPreview) =>
    client.call(MANAGER_METHOD.reset, {
      managerId,
      target,
      expectedThreadId,
      expectedSettingsHash,
      requestId: 'agy-replace',
    })
  const current = () => env.device.managers.manager(managerId)
  const settle = () =>
    until(() => ['ready', 'failed'].includes(current().reset?.phase ?? ''), '接班结束')
  return { agy, account, threadId, preview, submit, current, settle }
}

test('Antigravity 接班：共享线程沿用设备当前保存账号，候选与预览一致', async (t) => {
  const f = await agyTakeover(t)
  f.account.current = f.account.confirmed = savedAccount
  const plan = await f.preview()
  assert.equal(plan.canSubmit, true)
  assert.equal(plan.mode, 'replace')
  await f.submit(plan)
  await f.settle()
  assert.equal(plan.source.litchAgyAccountId, savedAccount)
  assert.equal(plan.target.litchAgyAccountId, savedAccount)
  assert.equal(f.current().reset?.phase, 'ready')
  assert.notEqual(f.current().threadId, f.threadId)
  await until(() => f.agy.running(f.current().threadId), '接班首轮')
  for (const method of ['model/list', 'thread/start', 'turn/start']) {
    const request = f.agy.seen.findLast((entry) => entry.method === method)
    assert.equal(request?.params.expectedCurrent, savedAccount, method)
    if (method !== 'turn/start') assert.equal(request?.params.litchAgyAccountId, savedAccount)
  }
})

test('Antigravity 接班：显式换号需先在设备切换，再重新预览提交', async (t) => {
  const f = await agyTakeover(t)
  const original = await f.preview()
  const plan = await f.preview({ ...original.target, litchAgyAccountId: savedAccount })
  assert.equal(plan.canSubmit, false)
  assert.ok(plan.reasons.some((reason) => reason.code === 'accountMismatch'))
  await assert.rejects(
    f.submit(plan),
    (error: any) => error.data.litch === 'managerResetUnavailable',
  )
  f.account.current = f.account.confirmed = savedAccount
  await assert.rejects(
    f.submit(original),
    (error: any) => error.data.litch === 'managerResetConflict',
  )
  assert.equal(f.agy.threads.length, 1)
  const fresh = await f.preview(plan.target)
  assert.equal(fresh.canSubmit, true)
  await f.submit(fresh)
  await f.settle()
  assert.equal(f.current().reset?.operation?.committed, true)
  assert.equal(f.current().reset?.operation?.target.litchAgyAccountId, savedAccount)
})

test('Antigravity 接班：候选核验账号不符时不换绑，不投递交接包', async (t) => {
  const f = await agyTakeover(t)
  f.account.confirmed = savedAccount
  await f.submit(await f.preview())
  await f.settle()
  assert.equal(f.current().reset?.phase, 'failed')
  assert.match(f.current().reset?.error ?? '', /selected account/)
  assert.equal(f.agy.threads[1]?.archived, true)
  assert.equal(f.current().threadId, f.threadId)
  assert.equal(
    f.agy.seen.some((entry) => entry.method === 'turn/start'),
    false,
  )
})

test('Antigravity 接班：无法确认当前订阅账号时不回落到默认账号', async (t) => {
  const f = await agyTakeover(t)
  f.agy.handlers['litch/acp/accounts/list'] = () => ({ subscription: false, current: 'default' })
  const plan = await f.preview()
  assert.equal(plan.target.litchAgyAccountId, undefined)
  assert.equal(plan.canSubmit, false)
  assert.ok(plan.reasons.some((reason) => reason.code === 'accountMismatch'))
})

test('Antigravity 空底座经理：改派线不触发热更，改规则原地热更 TurnOverlay，工具升级原地 refresh 不换会话', async () => {
  const { agy } = agyEngine(true)
  const env = rig({ agy })
  try {
    const client = env.connect()
    await client.initialize(['harness', 'litchManager', 'litchManagerResetTarget'])
    const { manager, threadId } = await client.call(MANAGER_METHOD.create, {
      ...settings(env.stateDir),
      harness: 'agy',
      permission: ':danger-full-access',
      rules: '初始规则 V1',
    })
    assert.equal(manager.reset.mode, 'refresh')
    assert.equal(manager.reset.outdated, false)
    await until(() => env.device.sessionTree.isActive(threadId), '经理开场')
    agy.end(threadId)
    await until(() => !env.device.sessionTree.isActive(threadId), '开场结束')

    const resumeCallsWithTools = () =>
      agy.seen.filter(
        (entry) => entry.method === 'thread/resume' && Array.isArray(entry.params?.dynamicTools),
      )
    const beforeResumeCount = resumeCallsWithTools().length

    // 1. 仅改名称、派线默认参数与桌面通知：直接保存，不发 thread/resume({ dynamicTools })，不标过期
    const dispatchOnly = (
      await client.call(MANAGER_METHOD.update, {
        managerId: manager.id,
        name: '改名经理',
        dispatch: { ...MANAGER_DEFAULT_DISPATCH, worktree: true, maxRunningLines: 6 },
        contact: { desktopNotification: false, unanswered: 'wait' },
      })
    ).manager
    assert.equal(dispatchOnly.reset.outdated, false)
    assert.equal(dispatchOnly.reset.mode, 'refresh')
    assert.equal(
      resumeCallsWithTools().length,
      beforeResumeCount,
      '非指令变更不触发 TurnOverlay 热更',
    )

    // 2. 改自定义规则：直接通过 thread/resume({ dynamicTools }) 原地热更，不标过期，不入队 manager-rules 事件
    const rulesUpdated = (
      await client.call(MANAGER_METHOD.update, {
        managerId: manager.id,
        rules: '原地热更规则 V2',
      })
    ).manager
    assert.equal(rulesUpdated.rules, '原地热更规则 V2')
    assert.equal(rulesUpdated.reset.outdated, false)
    assert.equal(rulesUpdated.reset.mode, 'refresh')
    assert.equal(resumeCallsWithTools().length, beforeResumeCount + 1)
    const pushedTools = resumeCallsWithTools().at(-1)?.params.dynamicTools as Array<{
      name: string
      instructions?: string
    }>
    assert.match(
      pushedTools.find((one) => one.name === 'litch_manager')?.instructions ?? '',
      /原地热更规则 V2/,
    )
    assert.equal(env.device.managers.store.deliveries(manager.id).length, 0)

    // 3. 模拟工具集落后（删除一个已装工具）：reset.outdated=true 且 mode='refresh'；
    //    autoRefresh 不对 agy 自动触发（留待用户确认）；externalManagerUpgrade 返回 action:'refresh'
    const storedTools = env.device.sessionTree.store.tools(threadId) as Array<{
      name: string
      tools?: unknown[]
    }>
    const staleTools = storedTools.map((spec) =>
      spec.name === 'litch_manager' && Array.isArray(spec.tools)
        ? { ...spec, tools: spec.tools.slice(0, 1) }
        : spec,
    )
    env.device.sessionTree.store.setTools(threadId, staleTools)
    const outdated = env.device.managers.manager(manager.id)
    assert.equal(outdated.reset?.outdated, true)
    assert.equal(outdated.reset?.mode, 'refresh')
    assert.equal(
      env.device.managers.resets.autoRefresh(manager.id),
      'unavailable',
      'agy 不应静默自动刷新',
    )
    const expected = env.device.managers.bundle(outdated, false)
    assert.deepEqual(
      externalManagerUpgrade(
        outdated,
        { threadId, fingerprint: outdated.reset?.applied ?? null },
        expected,
        staleTools,
        true,
      ),
      { ready: false, reason: 'manager_tools_outdated', action: 'refresh' },
    )

    // 4. 预览同配置重置应返回 mode:'refresh'；执行原地 refresh 不换 threadId，更新工具与指纹后恢复最新
    const preview = await client.call(MANAGER_METHOD.resetPreview, { managerId: manager.id })
    assert.equal(preview.mode, 'refresh')
    assert.equal(preview.canSubmit, true)
    await client.call(MANAGER_METHOD.reset, {
      managerId: manager.id,
      target: preview.target,
      expectedThreadId: preview.expectedThreadId,
      expectedSettingsHash: preview.expectedSettingsHash,
      requestId: 'agy-refresh-1',
    })
    await until(
      () => env.device.managers.manager(manager.id).reset?.phase === 'ready',
      'agy 原地刷新完成',
    )
    const refreshed = env.device.managers.manager(manager.id)
    assert.equal(refreshed.threadId, threadId, '原地 refresh 不更换 threadId')
    assert.equal(refreshed.reset?.outdated, false)
    assert.equal(refreshed.reset?.mode, 'refresh')
  } finally {
    await env.close()
  }
})
