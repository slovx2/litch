// 非 Claude Code（Codex、AGY 等）私人助手绑定钉钉后自动补齐 litch_dingtalk 工具并成功回信的回归测试。
import assert from 'node:assert/strict'
import test from 'node:test'
import { DINGTALK_TOOLS_NAMESPACE } from '../../protocol/src/client-tools-dingtalk.mjs'
import { DINGTALK_EXTENSION, DINGTALK_METHOD as M } from '../../protocol/src/dingtalk.mjs'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
} from '../../protocol/src/manager.mjs'
import { AGY_MANAGER_TAKEOVER, RESUME_TOOLS_READ } from '../../protocol/src/resume-tools.mjs'
import { codexRig, sentTo } from './codex-kit.mjs'
import { APP_KEY, CORP, EMPLOYEE, FakeDingTalk, ROBOT, SECRET } from './dingtalk-fake.mjs'
import { codexThread } from './fake-codex.mjs'
import { FakeEngine, resultOf } from './fake-engine.mjs'
import { rig, TestClient } from './helpers.mjs'
import { until } from './tree-kit.mjs'

const BOT_ID = 'personal'
const CREDENTIALS = { appKey: APP_KEY, appSecret: SECRET, robotCode: ROBOT, corpId: CORP }

function setupCodexHandlers(env: ReturnType<typeof codexRig>) {
  let serial = 200
  const start = env.codex.handlers['thread/start']
  assert.ok(start)
  env.codex.handlers['thread/start'] = (params, connection) => {
    const result = start(params, connection) as { thread: { id: string } }
    const thread = env.codex.threads.find((one) => one.id === result.thread.id)
    assert.ok(thread)
    const identity = codexThread(++serial, 9000)
    Object.assign(thread, identity, { cwd: params.cwd, dynamicTools: params.dynamicTools })
    return { ...result, thread }
  }
  env.codex.handlers['thread/name/set'] = () => ({})
  env.codex.handlers['thread/goal/get'] = () => ({ goal: null })
  const resume = env.codex.handlers['thread/resume']
  assert.ok(resume)
  env.codex.handlers['thread/resume'] = (params, connection) => ({
    ...(resume(params, connection) as Record<string, unknown>),
    activePermissionProfile: ':workspace',
  })
  const read = env.codex.handlers['thread/read']
  assert.ok(read)
  env.codex.handlers['thread/read'] = (params, connection) => {
    const result = read(params, connection) as { thread: { turns: unknown[] } }
    result.thread.turns = params.includeTurns
      ? ((env.codex.threads.find((thread) => thread.id === params.threadId)?.turns as unknown[]) ??
        [])
      : []
    return result
  }
  const startTurn = env.codex.handlers['turn/start']
  assert.ok(startTurn)
  const active = new Map<string, string>()
  env.codex.handlers['turn/start'] = (params, connection) => {
    const result = startTurn(params, connection) as { turn: { id: string } }
    result.turn.id = `turn-${++serial}`
    active.set(params.threadId, result.turn.id)
    const thread = env.codex.threads.find((one) => one.id === params.threadId)
    if (thread) {
      thread.status = { type: 'active' }
      const previous = Array.isArray(thread.turns) ? thread.turns : []
      thread.turns = [...previous, { id: result.turn.id, status: 'inProgress', items: [] }]
    }
    return result
  }
  const end = (threadId: string, text = '完成') => {
    const turnId = active.get(threadId)
    assert.ok(turnId, `线程 ${threadId} 无进行中回合`)
    const turn = {
      id: turnId,
      status: 'completed',
      items: [{ type: 'agentMessage', id: `answer-${++serial}`, text }],
    }
    const thread = env.codex.threads.find((one) => one.id === threadId)
    assert.ok(thread)
    const previous = Array.isArray(thread.turns) ? thread.turns : []
    thread.turns = previous.map((one: any) => (one.id === turnId ? turn : one))
    thread.status = { type: 'idle' }
    env.codex.notify('turn/completed', { threadId, turn })
  }
  const callTool = async (threadId: string, namespace: string, tool: string, args: unknown) => {
    const turnId = active.get(threadId)
    assert.ok(turnId, `线程 ${threadId} 无进行中回合`)
    const callId = `call-${++serial}`
    const id = env.codex.ask('item/tool/call', {
      threadId,
      turnId,
      callId,
      namespace,
      tool,
      arguments: args,
    })
    await until(
      () =>
        env.codex.connections.some((connection) =>
          connection.answers.some((entry) => entry.id === id),
        ),
      `等待工具应答 ${namespace}.${tool}`,
    )
    const answer = env.codex.connections
      .flatMap((connection) => connection.answers)
      .find((entry) => entry.id === id)
    return resultOf(answer)
  }
  return { end, callTool }
}

test('已有 Codex 私人助手绑定钉钉后自动重建带 litch_dingtalk 的线程、保留既有工具并成功回信', async (t) => {
  const fake = new FakeDingTalk()
  await fake.start()
  let now = Date.now()
  const env = codexRig({
    toolSettings: {
      'tools.browser': true,
      'tools.computer': true,
      'tools.machine': true,
    },
    device: {
      dingtalk: {
        fixture: {
          origin: fake.origin,
          now: () => now,
          tickMs: 10,
          reconnectMs: 30,
          batchSeconds: 2,
        },
      },
    },
  })
  const codex = setupCodexHandlers(env)
  const admin = new TestClient((wire) => env.device.attach(wire, true))
  t.after(async () => {
    admin.close()
    await env.close()
    await fake.close()
  })
  await admin.initialize(['harness', 'litchManager', DINGTALK_EXTENSION])

  const { manager, threadId: initialThreadId } = await admin.call(MANAGER_METHOD.create, {
    cwd: env.stateDir,
    harness: 'codex',
    model: null,
    effort: null,
    name: 'Codex 私人助手',
    scope: '日常协助',
    rules: '',
    template: 'blank',
    dispatch: { ...MANAGER_DEFAULT_DISPATCH, worktree: false },
    contact: { ...MANAGER_DEFAULT_CONTACT },
    firstTask: '',
  })
  const tree = env.device.sessionTree
  await until(() => tree.isActive(initialThreadId), 'Codex 开场回合')
  codex.end(initialThreadId, '开场完成')
  await until(() => !tree.isActive(initialThreadId), 'Codex 空闲')

  const initialTools = (tree.store.tools(initialThreadId) ?? []) as { name: string }[]
  assert.equal(
    initialTools.some((spec) => spec.name === DINGTALK_TOOLS_NAMESPACE),
    false,
    '绑定前 Codex 线程无 litch_dingtalk',
  )

  // configure(target: null) -> 登记本人 -> 绑定 Codex 私人助手（无需人工调用 manager/reset）
  await admin.call(M.botConfigure, { botId: BOT_ID, ...CREDENTIALS, target: null })
  await until(() => fake.connections === 1, '钉钉上线')
  await admin.call(M.memberSet, {
    botId: BOT_ID,
    expectedRevision: 1,
    userId: EMPLOYEE,
    name: '本人',
  })
  await admin.call(M.routeSet, {
    botId: BOT_ID,
    expectedRevision: 2,
    target: { targetKind: 'manager', managerId: manager.id, ownerPrincipalId: EMPLOYEE },
  })

  await until(
    () => {
      const current = env.device.managers.manager(manager.id)
      assert.ok(
        !['failed', 'summaryFailed'].includes(current.reset?.phase ?? ''),
        JSON.stringify(current.reset),
      )
      return current.threadId !== initialThreadId && current.reset?.phase === 'ready'
    },
    'Codex 自动重建并具备 litch_dingtalk',
    5000,
  )
  const refreshed = env.device.managers.manager(manager.id)
  const newThreadId = refreshed.threadId
  assert.notEqual(newThreadId, initialThreadId)
  const newTools = (tree.store.tools(newThreadId) ?? []) as { name: string }[]
  for (const name of [
    DINGTALK_TOOLS_NAMESPACE,
    'litch_manager',
    'litch_sessions',
    'litch_repository',
    'litch_tasks',
    'litch_browser',
    'litch_computer',
    'litch_machine',
  ]) {
    assert.ok(
      newTools.some((spec) => spec.name === name),
      `重建后的 Codex 线程应保留/具备 ${name}`,
    )
  }

  // 接班首轮结束后，真实私聊进入新 Codex 线程并成功调用 litch_dingtalk.reply 回信
  await until(() => tree.isActive(newThreadId), 'Codex 新线程接班回合')
  codex.end(newThreadId, '接班完成')
  await until(() => !tree.isActive(newThreadId), 'Codex 接班完成并空闲')

  assert.equal(
    (await fake.push(fake.message('codex-dm-1', { text: { content: '76*19=?' } }))).code,
    200,
  )
  now += 3000
  await until(
    () =>
      sentTo(env.codex, 'turn/start').some(
        (params) =>
          params.threadId === newThreadId &&
          String(params.input?.[0]?.text ?? '').includes('manager-dingtalk'),
      ),
    '钉钉私聊投递到新 Codex 线程',
    5000,
  )
  const deliveredPrompt = String(
    sentTo(env.codex, 'turn/start')
      .filter((params) => params.threadId === newThreadId)
      .at(-1)?.input?.[0]?.text ?? '',
  )
  assert.doesNotMatch(deliveredPrompt, /DingTalk tools are not installed/)
  assert.match(deliveredPrompt, /Use litch_dingtalk/)

  const reply = await codex.callTool(newThreadId, DINGTALK_TOOLS_NAMESPACE, 'reply', {
    requestId: 'DT-1',
    text: '棠梨 1444',
  })
  assert.equal(reply.status, 'queued')
  await until(() => fake.sent.length === 1, 'Codex 回信送达钉钉')
  assert.match(String(fake.sent[0]?.body.msgParam), /棠梨 1444/)
})

test('Codex 私人助手待刷新被取消后，首次钉钉私聊唤醒前自动重建并补齐 litch_dingtalk 再投递', async (t) => {
  const fake = new FakeDingTalk()
  await fake.start()
  let now = Date.now()
  const env = codexRig({
    device: {
      dingtalk: {
        fixture: {
          origin: fake.origin,
          now: () => now,
          tickMs: 10,
          reconnectMs: 30,
          batchSeconds: 2,
        },
      },
    },
  })
  const codex = setupCodexHandlers(env)
  const admin = new TestClient((wire) => env.device.attach(wire, true))
  t.after(async () => {
    admin.close()
    await env.close()
    await fake.close()
  })
  await admin.initialize(['harness', 'litchManager', DINGTALK_EXTENSION])

  const { manager, threadId: initialThreadId } = await admin.call(MANAGER_METHOD.create, {
    cwd: env.stateDir,
    harness: 'codex',
    model: null,
    effort: null,
    name: 'Codex 唤醒刷新',
    scope: '测试',
    rules: '',
    template: 'blank',
    dispatch: { ...MANAGER_DEFAULT_DISPATCH, worktree: false },
    contact: { ...MANAGER_DEFAULT_CONTACT },
    firstTask: '',
  })
  const tree = env.device.sessionTree
  await until(() => tree.isActive(initialThreadId), '开场进行中')

  await admin.call(M.botConfigure, { botId: BOT_ID, ...CREDENTIALS, target: null })
  await until(() => fake.connections === 1, '连接在线')
  await admin.call(M.memberSet, {
    botId: BOT_ID,
    expectedRevision: 1,
    userId: EMPLOYEE,
    name: '本人',
  })
  await admin.call(M.routeSet, {
    botId: BOT_ID,
    expectedRevision: 2,
    target: { targetKind: 'manager', managerId: manager.id, ownerPrincipalId: EMPLOYEE },
  })
  assert.equal(
    env.device.managers.manager(manager.id).reset?.phase,
    'waiting',
    '忙碌时仅排队不打断',
  )

  // 模拟用户插话取消 waiting 后回合结束，此时旧线程仍无 litch_dingtalk
  env.device.managers.resets.cancel(manager.id)
  codex.end(initialThreadId, '开场结束')
  await until(() => !tree.isActive(initialThreadId), '旧线程空闲')
  assert.equal(env.device.managers.manager(manager.id).threadId, initialThreadId)

  // 钉钉私聊到达：wake 检测到缺工具 -> 自动重建线程 -> 接班完成后投递到新线程
  await fake.push(fake.message('codex-dm-wake', { text: { content: '在吗' } }))
  now += 3000
  await until(
    () => env.device.managers.manager(manager.id).threadId !== initialThreadId,
    '唤醒触发 Codex 自动换绑',
    5000,
  )
  const newThreadId = env.device.managers.manager(manager.id).threadId
  await until(() => tree.isActive(newThreadId), '新线程接班回合')
  codex.end(newThreadId, '接班完毕')
  await until(
    () =>
      sentTo(env.codex, 'turn/start').some(
        (params) =>
          params.threadId === newThreadId &&
          String(params.input?.[0]?.text ?? '').includes('manager-dingtalk'),
      ),
    '新线程收到私聊投递',
    5000,
  )
  assert.equal(
    sentTo(env.codex, 'turn/start').some(
      (params) =>
        params.threadId === initialThreadId &&
        String(params.input?.[0]?.text ?? '').includes('manager-dingtalk'),
    ),
    false,
    '绝不向缺工具的旧线程投递',
  )
})

test('Antigravity 空底座私人助手绑定钉钉后原地刷新安装 litch_dingtalk，不更换会话', async (t) => {
  const fake = new FakeDingTalk()
  await fake.start()
  const agy = new FakeEngine('agy')
  agy.declaration = {
    ...agy.declaration,
    capabilities: [AGY_MANAGER_TAKEOVER],
  }
  const readTools = agy.handlers[RESUME_TOOLS_READ]
  assert.ok(readTools)
  agy.handlers[RESUME_TOOLS_READ] = (params, connection) => ({
    ...(readTools(params, connection) as Record<string, unknown>),
    overlay: true,
    managerConfirmed: true,
    activePermissionProfile: { id: ':danger-full-access', extends: null },
    approvalPolicy: 'never',
  })
  agy.config = { approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } }
  const env = rig(
    { agy },
    {},
    {
      dingtalk: { fixture: { origin: fake.origin, tickMs: 10, reconnectMs: 30, batchSeconds: 2 } },
    },
  )
  const admin = new TestClient((wire) => env.device.attach(wire, true))
  t.after(async () => {
    admin.close()
    await env.close()
    await fake.close()
  })
  await admin.initialize(['harness', 'litchManager', DINGTALK_EXTENSION])
  const { manager, threadId } = await admin.call(MANAGER_METHOD.create, {
    cwd: env.stateDir,
    harness: 'agy',
    permission: ':danger-full-access',
    model: null,
    effort: null,
    name: 'AGY 助手',
    scope: '测试',
    rules: '',
    template: 'blank',
    dispatch: { ...MANAGER_DEFAULT_DISPATCH, worktree: false },
    contact: { ...MANAGER_DEFAULT_CONTACT },
    firstTask: '',
  })
  await until(() => agy.running(threadId), 'AGY 开场')
  agy.end(threadId, 'completed', '好')
  await until(() => !env.device.sessionTree.isActive(threadId), 'AGY 空闲')

  await admin.call(M.botConfigure, { botId: BOT_ID, ...CREDENTIALS, target: null })
  await until(() => fake.connections === 1, '钉钉上线')
  await admin.call(M.memberSet, {
    botId: BOT_ID,
    expectedRevision: 1,
    userId: EMPLOYEE,
    name: '本人',
  })
  await admin.call(M.routeSet, {
    botId: BOT_ID,
    expectedRevision: 2,
    target: { targetKind: 'manager', managerId: manager.id, ownerPrincipalId: EMPLOYEE },
  })
  await until(
    () => env.device.managers.manager(manager.id).reset?.phase === 'ready',
    'AGY 原地刷新完成',
    5000,
  )
  const current = env.device.managers.manager(manager.id)
  assert.equal(current.threadId, threadId, 'AGY 空底座原地刷新保持同一会话')
  assert.ok(
    (env.device.sessionTree.store.tools(threadId) ?? []).some(
      (spec: any) => spec?.name === DINGTALK_TOOLS_NAMESPACE,
    ),
    'AGY 已安装 litch_dingtalk',
  )
})
