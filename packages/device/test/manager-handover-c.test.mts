import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
  type ManagerResetPreview,
} from '../../protocol/src/manager.mjs'
import { managerHandoverTranscript } from '../src/manager-rules.mjs'
import { sessionToolsHandler } from '../src/session-tools.mjs'
import { codexThread, FakeCodex } from './fake-codex.mjs'
import { FakeControl, managed } from './fake-control.mjs'
import { FakeEngine, type FakeTurn, failureOf, resultOf } from './fake-engine.mjs'
import { rig } from './helpers.mjs'
import { SESSIONS, until } from './tree-kit.mjs'

async function setupSwitch() {
  const claude = new FakeEngine('claude-code')
  const codex = new FakeCodex()
  claude.declaration.features = {
    ephemeralFork: true,
    backgroundTasks: true,
    steer: true,
    managerQuestions: true,
    goals: true,
  }
  claude.handlers['thread/goal/get'] = () => ({ goal: null })
  claude.handlers['thread/name/set'] = () => ({})
  const turns = new Map<string, FakeTurn[]>()
  const configs = new Map<
    string,
    { model: string; reasoningEffort: string | null; activePermissionProfile: string }
  >()
  let seq = 0
  const start = codex.handlers['thread/start']!
  codex.handlers['thread/start'] = (params, connection) => {
    const created = start(params, connection) as { thread: { id: string } }
    const thread = codex.threads.find((one) => one.id === created.thread.id)!
    Object.assign(thread, codexThread(++seq, 9000), {
      cwd: params.cwd,
      dynamicTools: params.dynamicTools,
      status: { type: 'idle' },
    })
    configs.set(thread.id, {
      model: params.model ?? 'codex-model',
      reasoningEffort: params.config?.model_reasoning_effort ?? 'medium',
      activePermissionProfile: params.permissions ?? ':workspace',
    })
    return { ...created, thread, ...configs.get(thread.id) }
  }
  codex.handlers['thread/resume'] = (params) => ({
    thread: { ...codex.threads.find((one) => one.id === params.threadId), turns: [] },
    ...configs.get(params.threadId),
    approvalPolicy: 'on-request',
    modelProvider: 'target-provider',
    serviceTier: 'fast',
  })
  codex.handlers['thread/read'] = (params) => ({
    thread: {
      ...codex.threads.find((one) => one.id === params.threadId),
      turns: params.includeTurns ? structuredClone(turns.get(params.threadId) ?? []) : [],
    },
  })
  const startTurn = codex.handlers['turn/start']!
  codex.handlers['turn/start'] = (params, connection) => {
    startTurn(params, connection)
    const turn: FakeTurn = {
      id: `codex-turn-${++seq}`,
      status: 'inProgress',
      items: [{ type: 'userMessage', id: `u-${seq}`, content: params.input }],
      error: null,
    }
    turns.set(params.threadId, [...(turns.get(params.threadId) ?? []), turn])
    codex.threads.find((one) => one.id === params.threadId)!.status = {
      type: 'active',
      activeFlags: [],
    }
    queueMicrotask(() => codex.notify('turn/started', { threadId: params.threadId, turn }))
    return { turn }
  }
  codex.handlers['thread/goal/get'] = () => ({ goal: null })
  codex.handlers['thread/name/set'] = () => ({})
  codex.handlers['config/read'] = () => ({
    config: { model_provider: 'target-provider', service_tier: 'fast' },
  })
  const catalog = (id: string) => ({
    data: [
      {
        id,
        model: id,
        isDefault: true,
        litchModelIdentity: { provider: 'fixture', trusted: true },
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: ['low', 'medium', 'high'].map((reasoningEffort) => ({
          reasoningEffort,
        })),
      },
    ],
    nextCursor: null,
  })
  codex.handlers['model/list'] = () => catalog('codex-model')
  claude.handlers['model/list'] = () => catalog('fake')
  const control = new FakeControl([managed('claude-code'), { ...managed('codex'), native: true }])
  control.patch({
    values: { 'tools.browser': false, 'tools.computer': false, 'tools.machine': false } as never,
  })
  const fakes = { 'claude-code': claude, codex }
  const env = rig(
    {},
    {},
    {
      control,
      dial: (socket) => fakes[socket.slice('fake://'.length) as keyof typeof fakes].connector,
    },
  )
  const client = env.connect()
  await client.initialize(['harness', 'litchManager', 'litchManagerResetTarget', 'sessionTree'])
  const created = await client.call(MANAGER_METHOD.create, {
    cwd: env.stateDir,
    harness: 'claude-code',
    model: 'fake',
    effort: 'medium',
    permission: ':workspace',
    name: '交接验证经理',
    scope: '验证方案 C',
    rules: '',
    template: 'blank',
    dispatch: MANAGER_DEFAULT_DISPATCH,
    contact: MANAGER_DEFAULT_CONTACT,
    firstTask: '',
  })
  const oldId = created.threadId as string
  const tree = env.device.sessionTree
  await until(() => claude.running(oldId), '开场')
  claude.end(oldId, 'completed', '开场答复')
  await until(() => !tree.isActive(oldId), '空闲')
  const endCodex = (id: string, text = 'ok', status: FakeTurn['status'] = 'completed') => {
    const turn = turns.get(id)?.at(-1)
    assert.ok(turn)
    turn.status = status
    if (text) turn.items.push({ type: 'agentMessage', id: `a-${++seq}`, text })
    codex.threads.find((one) => one.id === id)!.status = { type: 'idle' }
    codex.notify('turn/completed', { threadId: id, turn })
    return turn
  }
  const preview = async () =>
    (await client.call(MANAGER_METHOD.resetPreview, {
      managerId: created.manager.id,
      target: { harness: 'codex', model: null, effort: null, permission: ':workspace' },
    })) as ManagerResetPreview
  return {
    ...env,
    client,
    claude,
    codex,
    turns,
    tree,
    manager: created.manager,
    oldId,
    endCodex,
    preview,
    current: () => env.device.managers.manager(created.manager.id),
  }
}

test('managerHandoverTranscript：受控预算裁剪单轮并淘汰超限旧轮，保留最近轮与翻页指针', () => {
  const entries = Array.from({ length: 10 }, (_, idx) => ({
    turnId: `t-${idx + 1}`,
    status: 'completed',
    input: `用户问题 ${idx + 1}：${'甲'.repeat(800)}`,
    answer: `经理答复 ${idx + 1}：${'乙'.repeat(1200)}`,
  }))
  const built = managerHandoverTranscript(entries, { maxTurns: 8, tokenBudget: 5000 })
  assert.ok(built.included >= 1 && built.included <= 8)
  assert.equal(built.hasMore, true)
  assert.ok(built.oldestTurnId)
  assert.ok(built.text.includes('经理答复 10'))
  assert.ok(!built.text.includes('经理答复 1：'))
  const estimatedTokens = Array.from(built.text).reduce(
    (sum, ch) => sum + (ch.charCodeAt(0) > 127 ? 1 : 0.25),
    0,
  )
  assert.ok(estimatedTokens <= 5000, `超出预算：${estimatedTokens}`)
})

test('方案 C 跨 harness 切换不跑旧摘要，注入最近 8 轮摘录与完整历史；旧历史读取失败优雅降级不阻断换绑', async () => {
  const env = await setupSwitch()
  try {
    const historyTurns = env.claude.turns.get(env.oldId)!
    for (let i = 1; i <= 9; i++) {
      historyTurns.push({
        id: `hist-turn-${i}`,
        status: 'completed',
        items: [
          {
            type: 'userMessage',
            id: `u-hist-${i}`,
            content: [{ type: 'text', text: `第 ${i} 轮讨论`, text_elements: [] }],
          },
          { type: 'agentMessage', id: `a-hist-${i}`, text: `第 ${i} 轮结论` },
        ],
        error: null,
      })
    }
    const turnsBefore = historyTurns.length
    const plan = await env.preview()
    await env.client.call(MANAGER_METHOD.reset, {
      managerId: env.manager.id,
      target: plan.target,
      expectedThreadId: plan.expectedThreadId,
      expectedSettingsHash: plan.expectedSettingsHash,
      requestId: 'scheme-c-1',
    })
    await until(() => env.current().threadId !== env.oldId, '换绑完成', 5000)
    assert.equal(env.claude.turns.get(env.oldId)!.length, turnsBefore, '不向旧经理发默认摘要回合')
    const nextId = env.current().threadId
    await until(() => env.turns.get(nextId)?.length === 1, '新经理接班首轮', 5000)
    const handoverText = String((env.turns.get(nextId)![0]!.items[0]!.content as any[])[0].text)
    assert.ok(handoverText.includes('第 9 轮结论'))
    assert.ok(handoverText.includes('第 2 轮结论'))
    assert.ok(!handoverText.includes('开场答复'), '只摘录最后 8 轮，更早轮次通过翻页读取')
    assert.ok(handoverText.includes('before_turn'))
    const indexJson = handoverText.split('\n').find((line) => line.startsWith('{"managerId"'))!
    const parsedIndex = JSON.parse(indexJson)
    assert.deepEqual(
      parsedIndex.history.threads.map((entry: any) => entry.threadId),
      [env.oldId],
    )
    env.endCodex(nextId, '已接手')
    await until(() => !env.tree.isActive(nextId), '接班完成')

    // 第二次换绑：模拟源历史读取失败，验证优雅降级仅保留看板与历史指针，绝不阻断换绑
    const secondPlan = (await env.client.call(MANAGER_METHOD.resetPreview, {
      managerId: env.manager.id,
      target: { harness: 'claude-code', model: null, effort: null, permission: ':workspace' },
    })) as ManagerResetPreview
    const origReadWindow = env.tree.readWindow.bind(env.tree)
    env.tree.readWindow = async (threadId, limit, beforeTurn) => {
      if (threadId === nextId) throw new Error('source harness offline')
      return origReadWindow(threadId, limit, beforeTurn)
    }
    await env.client.call(MANAGER_METHOD.reset, {
      managerId: env.manager.id,
      target: secondPlan.target,
      expectedThreadId: secondPlan.expectedThreadId,
      expectedSettingsHash: secondPlan.expectedSettingsHash,
      requestId: 'scheme-c-degrade',
    })
    await until(() => env.current().threadId !== nextId, '降级仍成功换绑', 5000)
    const thirdId = env.current().threadId
    await until(() => env.claude.running(thirdId), '第三任接班首轮', 5000)
    const degradedText = JSON.stringify(env.claude.turns.get(thirdId)?.[0] ?? {})
    assert.ok(degradedText.includes('source harness offline'))
    const degradedJson = String(
      (env.claude.turns.get(thirdId)![0]!.items[0]!.content as any[])[0].text,
    )
      .split('\n')
      .find((line) => line.startsWith('{"managerId"'))!
    assert.deepEqual(
      JSON.parse(degradedJson).history.threads.map((entry: any) => entry.threadId),
      [env.oldId, nextId],
    )
  } finally {
    await env.close()
  }
})

test('升级前持久化残留 summarizing 记录重启后直接按交接包完成换绑，不卡死', async () => {
  const env = await setupSwitch()
  try {
    const plan = await env.preview()
    const targetStart = env.codex.handlers['thread/start']!
    env.codex.handlers['thread/start'] = () => {
      throw new Error('pause')
    }
    await env.client.call(MANAGER_METHOD.reset, {
      managerId: env.manager.id,
      target: plan.target,
      expectedThreadId: plan.expectedThreadId,
      expectedSettingsHash: plan.expectedSettingsHash,
      requestId: 'legacy-summarizing',
    })
    await until(() => env.current().reset?.phase === 'failed', '写入操作意图', 5000)
    const saved = env.device.managers.store.reset(env.manager.id)!
    const { candidateStarting: _candidateStarting, error: _error, ...legacy } = saved
    env.codex.handlers['thread/start'] = targetStart
    env.device.managers.store.saveReset({
      ...legacy,
      phase: 'summarizing',
      summaryStarting: true,
    })
    env.device.managers.resets.tick(env.manager.id)
    await until(() => env.current().threadId !== env.oldId, '直接推进完成换绑', 5000)
    assert.equal(env.current().harness, 'codex')
  } finally {
    await env.close()
  }
})

test('问题 3：handover=failed 后新经理完成非原失败回合自动消解；重试接班与忽略均正常工作', async () => {
  const env = await setupSwitch()
  try {
    const oldClient = env.connect()
    await oldClient.initialize(['harness', 'litchManager'])
    const plan = await env.preview()
    await env.client.call(MANAGER_METHOD.reset, {
      managerId: env.manager.id,
      target: plan.target,
      expectedThreadId: plan.expectedThreadId,
      expectedSettingsHash: plan.expectedSettingsHash,
      requestId: 'handover-p3',
    })
    await until(() => env.current().threadId !== env.oldId, '换绑提交', 5000)
    const newId = env.current().threadId
    await until(() => env.turns.get(newId)?.length === 1, '首轮开始', 5000)
    // 首轮接班失败 → operation.handover = 'failed'
    env.endCodex(newId, '', 'failed')
    await until(() => env.current().reset?.operation?.handover === 'failed', '进入接班失败', 5000)
    assert.ok(env.current().reset?.error)

    // 未声明扩展的旧连接调用补救 RPC 被拒绝
    await assert.rejects(
      oldClient.call(MANAGER_METHOD.resetRetryHandover, { managerId: env.manager.id }),
      (error: any) => error.data?.litch === 'extensionRequired',
    )
    await assert.rejects(
      oldClient.call(MANAGER_METHOD.resetDismissHandover, { managerId: env.manager.id }),
      (error: any) => error.data?.litch === 'extensionRequired',
    )

    // 1) 显式重试接班：不新建线程、不改变经理绑定，基于最新看板重跑接班回合
    const startCountBefore = env.codex.seen.filter((one) => one.method === 'thread/start').length
    env.device.managers.writer.tool(env.manager.id, 'add', {
      kind: 'decision',
      newIssue: { title: '接班重试测试' },
      decision: {
        title: '重试前新增的实时决策',
        background: '验证重试使用实时看板',
        options: [{ id: 'a', label: 'A', description: '选 A' }],
      },
    })
    await env.client.call(MANAGER_METHOD.resetRetryHandover, { managerId: env.manager.id })
    await until(() => (env.turns.get(newId)?.length ?? 0) === 2, '重试接班回合启动', 5000)
    assert.equal(env.current().threadId, newId, '不改变经理绑定')
    assert.equal(
      env.codex.seen.filter((one) => one.method === 'thread/start').length,
      startCountBefore,
      '不新建线程',
    )
    const retryText = String((env.turns.get(newId)![1]!.items[0]!.content as any[])[0].text)
    assert.ok(retryText.includes('重试前新增的实时决策'))
    // 再次让重试接班失败，进入自动消解验证
    env.endCodex(newId, '', 'failed')
    await until(() => env.current().reset?.operation?.handover === 'failed', '再次失败', 5000)

    // 2) 新经理完成一轮普通成功回合（非原失败回合）→ 自动消解告警并记审计日志
    await env.client.call('turn/start', {
      threadId: newId,
      input: [{ type: 'text', text: '继续干活', text_elements: [] }],
    })
    env.endCodex(newId, '普通回合完成', 'completed')
    await until(() => env.current().reset?.operation?.handover === 'accepted', '自动消解', 5000)
    assert.equal(env.current().reset?.error, undefined)
    assert.ok(
      env.device.managers.store
        .changes(env.manager.id)
        .some((change) => change.why.includes('handover alert cleared')),
    )

    // 3) 显式忽略（dismissHandover）：清除告警且幂等
    const record = env.device.managers.store.reset(env.manager.id)!
    env.device.managers.store.saveReset({
      ...record,
      error: 'injected failure',
      operation: { ...record.operation!, handover: 'failed' },
    })
    assert.equal(env.current().reset?.operation?.handover, 'failed')
    await env.client.call(MANAGER_METHOD.resetDismissHandover, { managerId: env.manager.id })
    assert.equal(env.current().reset?.operation?.handover, 'accepted')
    assert.equal(env.current().reset?.error, undefined)
    // 幂等再调一次不报错
    await env.client.call(MANAGER_METHOD.resetDismissHandover, { managerId: env.manager.id })
    assert.equal(env.current().reset?.operation?.handover, 'accepted')
  } finally {
    await env.close()
  }
})

test('litch_sessions.read：向后兼容 + 按需窗口懒读 + before_turn 向前翻页读已归档旧经理 + 临时助手隔离', async () => {
  const env = await setupSwitch()
  try {
    // 造 11 轮对话（含开场共 12 轮）
    const historyTurns = env.claude.turns.get(env.oldId)!
    for (let i = 1; i <= 11; i++) {
      historyTurns.push({
        id: `page-turn-${i}`,
        status: 'completed',
        items: [
          {
            type: 'userMessage',
            id: `u-page-${i}`,
            content: [{ type: 'text', text: `问题 ${i}`, text_elements: [] }],
          },
          { type: 'agentMessage', id: `a-page-${i}`, text: `回答 ${i}` },
        ],
        error: null,
      })
    }
    // 模拟引擎支持 thread/turns/list 分页，并统计每次 read 拉了多少页
    const pageCalls: { limit: number; cursor?: string }[] = []
    const allTurns = structuredClone(env.claude.turns.get(env.oldId)!)
    assert.equal(allTurns.length, 12)
    env.claude.handlers['thread/turns/list'] = (params) => {
      pageCalls.push({ limit: params.limit, cursor: params.cursor })
      const desc = [...allTurns].reverse()
      const start = params.cursor ? Number(params.cursor) : 0
      const slice = desc.slice(start, start + params.limit)
      const next = start + slice.length < desc.length ? String(start + slice.length) : null
      return { data: slice, nextCursor: next }
    }
    // 切换到 codex 新经理并归档旧经理会话
    const plan = await env.preview()
    await env.client.call(MANAGER_METHOD.reset, {
      managerId: env.manager.id,
      target: plan.target,
      expectedThreadId: plan.expectedThreadId,
      expectedSettingsHash: plan.expectedSettingsHash,
      requestId: 'paging-test',
    })
    await until(() => env.current().threadId !== env.oldId, '换绑完成', 5000)
    const newId = env.current().threadId
    // 标记旧经理历史会话为已归档，验证新经理仍可无缝向前翻页读取
    env.tree.host.index.see({ id: env.oldId, updatedAt: 1 }, 'claude-code', true)
    assert.equal(env.tree.host.index.archived(env.oldId), true)

    const handler = sessionToolsHandler(env.device.sessionTree, {} as never)
    const callRead = async (callerThreadId: string, args: Record<string, unknown>) =>
      handler(
        {
          harness: callerThreadId === newId ? 'codex' : 'claude-code',
          threadId: callerThreadId,
          turnId: 'read-turn',
          callId: `read-${Math.random()}`,
          namespace: SESSIONS,
          tool: 'read',
          arguments: args,
        },
        { signal: new AbortController().signal },
      )

    // 第 1 页：尾读最近 4 轮，验证只发了 1 次分页请求且 limit=5（不扫全盘！）
    pageCalls.length = 0
    const p1 = resultOf({
      result: await callRead(newId, { thread_id: env.oldId, turns: 4 }),
    })
    assert.equal(p1.session.archived, true)
    assert.equal(pageCalls.length, 1, '尾读 4 轮只需 1 次分页请求，不扫全盘')
    assert.equal(pageCalls[0]!.limit, 5)
    assert.equal(p1.turns.length, 4)
    assert.equal(p1.turns[0].answer, '回答 8')
    assert.equal(p1.turns[3].answer, '回答 11')
    assert.equal(p1.has_more, true)
    assert.equal(p1.oldest_turn_id, p1.turns[0].turn_id)
    assert.equal(p1.next_cursor, p1.oldest_turn_id)

    // 第 2 页：传 before_turn = p1.next_cursor 向前翻页 4 轮
    const p2 = resultOf({
      result: await callRead(newId, {
        thread_id: env.oldId,
        turns: 4,
        before_turn: p1.next_cursor,
      }),
    })
    assert.equal(p2.turns.length, 4)
    assert.equal(p2.turns[0].answer, '回答 4')
    assert.equal(p2.turns[3].answer, '回答 7')
    assert.equal(p2.has_more, true)
    assert.equal(p2.next_cursor, p2.oldest_turn_id)

    // 第 3 页：继续向前翻页读到最开头（含开场答复 + 回答 1~3）
    const p3 = resultOf({
      result: await callRead(newId, {
        thread_id: env.oldId,
        turns: 4,
        before_turn: p2.next_cursor,
      }),
    })
    assert.equal(p3.turns.length, 4)
    assert.equal(p3.turns[0].answer, '开场答复')
    assert.equal(p3.turns[3].answer, '回答 3')
    assert.equal(p3.has_more, false)
    assert.equal(p3.next_cursor, null)
    assert.equal(p3.total_turns, 12)

    // 无效 before_turn 明确报 invalid
    const badCursor = await callRead(newId, {
      thread_id: env.oldId,
      turns: 4,
      before_turn: 'nonexistent-turn-id',
    })
    assert.equal(failureOf({ result: badCursor }), 'invalid')

    // 临时助手尝试向前翻页读历史旧经理会话 → 仍被权限隔离拦截
    const origReadable = env.device.managers.questions.readableSessions.bind(
      env.device.managers.questions,
    )
    env.device.managers.questions.readableSessions = (tid) =>
      tid === 'temp-question-thread' ? new Set([newId]) : origReadable(tid)
    const blocked = await callRead('temp-question-thread', {
      thread_id: env.oldId,
      turns: 4,
      before_turn: p1.next_cursor,
    })
    assert.equal(failureOf({ result: blocked }), 'blocked')
  } finally {
    await env.close()
  }
})
