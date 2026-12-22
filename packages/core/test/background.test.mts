// 后台任务（backgroundTasks 扩展）：报集合的连接照会话对象上的 litchBackground 和变化通知投影到侧栏摘要；
// 不报的从已结束回合里还 inProgress 的命令派生；回合上的 litchOrigin 进 TurnView.origin
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LitchBackground, ThreadItem } from '../../protocol/src/index.mjs'
import { abilitiesOf } from '../src/device/harness.mjs'
import {
  connectChannel,
  createMockCore,
  createPortPair,
  type ItemView,
  reduceSession,
  type SessionOp,
  type SessionSummary,
  type SessionView,
  type SidebarOp,
  serveChannel,
  type TurnView,
} from '../src/index.mjs'
import {
  backgroundEntries,
  backgroundHint,
  backgroundStoppable,
  deriveBackground,
  nativeBackgroundHint,
  projectBackground,
  projectOrigin,
  runningFromTurn,
  sessionBackground,
  taskOfItem,
  wokenBy,
} from '../src/projection/background.mjs'
import { projectTurn } from '../src/projection/session.mjs'
import { deviceWorld, features } from './device-world.mjs'
import { harness } from './fake-device.mjs'
import { type Handler, RpcFailure } from './fake-server.mjs'
import { thread, turn, userText } from './fixtures.mjs'
import { fakeClock, settle } from './helpers.mjs'
import { watchSession } from './wire.mjs'

const commandItem = (id: string, status: 'inProgress' | 'completed'): ThreadItem =>
  ({
    type: 'commandExecution',
    id,
    command: `npm run ${id}`,
    cwd: '/work',
    pluginId: null,
    scriptPath: null,
    processId: null,
    source: 'agent',
    status,
    commandActions: [],
    aggregatedOutput: '',
    exitCode: status === 'completed' ? 0 : null,
    durationMs: null,
  }) as ThreadItem

const monitor: LitchBackground = {
  tasks: [{ id: 'monitor-1', kind: 'monitor', title: '等待构建', status: 'running' }],
  wakesOnFinish: true,
}
const cleared: LitchBackground = { tasks: [], wakesOnFinish: false }
const completed: LitchBackground = {
  ...monitor,
  tasks: monitor.tasks.map((task) => ({ ...task, status: 'completed' })),
}
const readOnly = {
  'thread/resume': () => {
    throw new RpcFailure(-32000, 'read only')
  },
}

async function backgroundWorld(extra: Record<string, Handler> = {}, initial?: LitchBackground) {
  const source = {
    ...thread({ id: 'a', name: '目录标题', turns: [turn('t1', [userText('u1', '等构建')])] }),
    ...(initial ? { litchBackground: initial } : {}),
  }
  const agy = harness('agy', {
    declaration: { features: features({ backgroundTasks: true }) },
    threads: [source],
  })
  const world = deviceWorld([agy], { extra })
  world.core.start()
  await settle()
  return { ...world, source, summary: () => world.side.sessions.get('a') }
}

for (const method of ['thread/resume', 'thread/read']) {
  test(`BG-CORE-011 重开时用 ${method} 补回目录漏掉的看护和后台条，只更新后台集合`, async () => {
    const world = await backgroundWorld(method === 'thread/read' ? readOnly : {})
    const first = watchSession(world.core)
    await settle()
    assert.ok(first.seen.view)
    first.close()
    world.time.advance(11 * 60_000)
    await settle()
    world.source.litchBackground = monitor
    world.source.name = '旧标题'
    const before = world.summary()
    assert.equal(before?.background, null)
    const reopened = watchSession(world.core)
    await settle()
    const view = reopened.seen.view
    assert.ok(view)
    assert.equal(view.live, method === 'thread/resume')
    assert.equal(world.sent(method).length, 2)
    const summary = world.summary()
    assert.ok(summary)
    assert.deepEqual(summary, { ...before, background: projectBackground(monitor) })
    const reported = sessionBackground(
      view.can.backgroundTasks,
      summary.background,
      view.turns,
      view.items,
    )
    assert.equal(backgroundHint(backgroundEntries(reported, view.agents)), 1)
    reopened.close()
  })
}

for (const method of ['thread/resume', 'thread/read']) {
  test(`BG-CORE-012 ${method} 缺字段保留原集合，明确空集合清除并记录来源`, async () => {
    const world = await backgroundWorld(method === 'thread/read' ? readOnly : {}, monitor)
    delete world.source.litchBackground
    const watched = watchSession(world.core)
    await settle()
    assert.ok(watched.seen.view)
    assert.equal(world.summary()?.background?.running, 1)
    world.source.litchBackground = cleared
    world.peer.last().notify('thread/reverted', { threadId: 'a' })
    await settle()
    assert.equal(world.summary()?.background, null)
    assert.deepEqual(
      world.traces.filter((e) => e.event === 'background.drop').map((e) => e.fields.cause),
      [method],
    )
    watched.close()
  })
}

// 已经拿到后台快照，但补历史还没返回。这里能同时检查最终采纳时机和通知顺序。
async function pendingHistory(initial?: LitchBackground) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const world = await backgroundWorld(
    {
      'thread/turns/list': async () => {
        await gate
        return { data: [], nextCursor: null }
      },
    },
    initial,
  )
  world.source.turns = []
  world.source.litchBackground = monitor
  const watched = watchSession(world.core)
  await settle()
  assert.equal(world.sent('thread/turns/list').length, 1)
  assert.equal(watched.seen.view, null)
  return { ...world, watched, release }
}

for (const [name, latest] of Object.entries({
  清空: cleared,
  完成: completed,
  新看护: {
    ...monitor,
    tasks: monitor.tasks.map((task) => ({ ...task, id: 'monitor-2' })),
  },
})) {
  test(`BG-CORE-013 载入期间收到${name}通知，旧快照不能覆盖`, async () => {
    const world = await pendingHistory()
    assert.equal(world.summary()?.background, null)
    world.peer.last().notify('litch/thread/background/changed', { threadId: 'a', ...latest })
    await settle()
    world.release()
    await settle()
    assert.ok(world.watched.seen.view)
    assert.deepEqual(world.summary()?.background, projectBackground(latest))
    world.watched.close()
  })
}

test('BG-CORE-014 载入期间取消订阅，已经返回的看护不能写入目录', async () => {
  const world = await pendingHistory()
  world.watched.close()
  world.release()
  await settle()
  assert.equal(world.summary()?.background, null)
})

test('BG-CORE-015 设置通知的清空按原方法归因，回放设置不能覆盖之后收到的终态', async () => {
  const world = await pendingHistory(monitor)
  const settings = (litchBackground: LitchBackground) =>
    world.peer.last().notify('thread/settings/updated', {
      threadId: 'a',
      threadSettings: { thread: { ...world.source, harness: 'agy', litchBackground } },
    })
  settings(cleared)
  settings(monitor)
  world.peer.last().notify('litch/thread/background/changed', { threadId: 'a', ...completed })
  await settle()
  world.release()
  await settle()
  assert.ok(world.watched.seen.view)
  assert.deepEqual(world.summary()?.background, projectBackground(completed))
  assert.deepEqual(
    world.traces.filter((e) => e.event === 'background.drop').map((e) => e.fields.cause),
    ['thread/settings/updated', 'litch/thread/background/changed'],
  )
  world.watched.close()
})

test('BG-CORE-016 已结束的看护不能被同一任务的旧运行快照复活', async () => {
  const world = await backgroundWorld({}, completed)
  world.source.litchBackground = monitor
  const watched = watchSession(world.core)
  await settle()
  assert.ok(watched.seen.view)
  assert.deepEqual(world.summary()?.background, projectBackground(completed))
  watched.close()
})

test('BG-CORE-017 会话先于目录返回，目录对账结束时仍能补回看护', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const world = await backgroundWorld({
    'thread/list': async () => {
      await gate
      return {
        data: [{ ...thread({ id: 'a', name: '目录标题' }), harness: 'agy' }],
        nextCursor: null,
      }
    },
  })
  world.source.litchBackground = monitor
  const watched = watchSession(world.core)
  await settle()
  assert.ok(watched.seen.view)
  assert.equal(world.summary(), undefined)
  release()
  await settle()
  assert.deepEqual(world.summary()?.background, projectBackground(monitor))
  watched.close()
})

test('BG-CORE-NATIVE 登记与暂停状态进入任务投影，未知状态不展示', () => {
  const background = projectBackground({
    tasks: [
      { id: 'a', kind: 'shell', title: 'build', status: 'completed', litchWake: 'paused' },
      { id: 'b', kind: 'shell', title: 'server', status: 'running', litchWake: 'invented' },
    ],
    wakesOnFinish: false,
  })
  assert.equal(background?.tasks[0]?.litchWake, 'paused')
  assert.equal(background?.tasks[1]?.litchWake, undefined)
  const entries = backgroundEntries(background, [])
  assert.equal(entries?.entries.find((e) => e.id === 'a')?.task?.litchWake, 'paused')
})

test('BG-CORE-001 集合的投影：形状不对的丢掉，不认识的种类当 other，空集合是 null；来历只认得出的', () => {
  assert.equal(projectBackground(undefined), null)
  assert.equal(projectBackground({ tasks: [], wakesOnFinish: true }), null)
  const view = projectBackground({
    tasks: [
      {
        id: 'a',
        kind: 'shell',
        title: 'npm run dev',
        status: 'running',
        itemId: 'i1',
        startedAt: 5,
      },
      { id: 'b', kind: 'mystery', title: 'x', status: 'completed', endedAt: 9 },
      { kind: 'shell', title: '没有标识' },
      null,
    ],
    wakesOnFinish: true,
  })
  assert.deepEqual(view, {
    tasks: [
      {
        id: 'a',
        kind: 'shell',
        title: 'npm run dev',
        status: 'running',
        itemId: 'i1',
        turnId: null,
        agentThreadId: null,
        startedAt: 5,
        endedAt: null,
      },
      {
        id: 'b',
        kind: 'other',
        title: 'x',
        status: 'completed',
        itemId: null,
        turnId: null,
        agentThreadId: null,
        startedAt: null,
        endedAt: 9,
      },
    ],
    running: 1,
    wakesOnFinish: true,
  })
  assert.equal(projectOrigin('backgroundTask'), 'backgroundTask')
  assert.equal(projectOrigin('schedule'), 'schedule')
  assert.equal(projectOrigin('user'), undefined)
  assert.equal(projectOrigin('whatever'), undefined)
  const woke = projectTurn({ ...turn('t2', []), litchOrigin: 'backgroundTask' } as never)
  assert.equal(woke.turn.origin, 'backgroundTask')
  assert.equal('origin' in projectTurn(turn('t3', [])).turn, false)
})

test('BG-CORE-002 退路派生：已结束回合里还 inProgress 的命令算在跑，进行中的回合不算；挂回回合、找叫醒它的任务', () => {
  const done = projectTurn(
    turn('local:1', [
      userText('u', '起服务'),
      commandItem('dev', 'inProgress'),
      commandItem('lint', 'completed'),
    ]),
  )
  const live = projectTurn(
    turn('t2', [commandItem('build', 'inProgress')], { status: 'inProgress' }),
  )
  const items: Record<string, ItemView> = {}
  for (const item of [...done.items, ...live.items]) items[item.id] = item
  const turns: TurnView[] = [done.turn, live.turn]
  const derived = deriveBackground(turns, items)
  assert.deepEqual(
    derived?.tasks.map((task) => [task.title, task.itemId, task.turnId, task.status]),
    [['npm run dev', 'dev', 'local:1', 'running']],
  )
  assert.equal(derived?.running, 1)
  assert.equal(derived?.wakesOnFinish, null)
  assert.equal(runningFromTurn(derived, done.turn), 1)
  assert.equal(runningFromTurn(derived, live.turn), 0)
  assert.equal(taskOfItem(derived, 'local:1:dev')?.title, 'npm run dev')
  assert.equal(taskOfItem(derived, 'local:1:lint'), null)
  // 报集合的照集合，派生的不用
  const reported = projectBackground({
    tasks: [
      { id: 'x', kind: 'shell', title: '先结束的', status: 'completed', endedAt: 1_000 },
      { id: 'y', kind: 'shell', title: '后结束的', status: 'failed', endedAt: 2_000 },
      { id: 'z', kind: 'shell', title: '还在跑', status: 'running', startedAt: 10 },
    ],
    wakesOnFinish: true,
  })
  assert.equal(sessionBackground(true, reported, turns, items), reported)
  assert.equal(sessionBackground(true, null, turns, items), null)
  assert.equal(sessionBackground(false, reported, turns, items)?.tasks[0]?.title, 'npm run dev')
  const woke: TurnView = { ...done.turn, startedAt: 2_100 }
  assert.equal(wokenBy(reported, woke)?.title, '后结束的')
  assert.equal(wokenBy(reported, { ...woke, startedAt: null }), null)
})

test('BG-CORE-003 设备：握手声明 backgroundTasks；集合挂在侧栏摘要上，变化通知整份替换；回合的来历进会话', async () => {
  const codex = harness('codex', {
    declaration: { features: features({ backgroundTasks: true }) },
    threads: [
      thread({
        id: 'a',
        updatedAt: 1_700_000_300,
        turns: [turn('t1', [userText('u1', '起服务')])],
        litchBackground: {
          tasks: [
            { id: 'k1', kind: 'shell', title: 'npm run dev', status: 'running', startedAt: 1 },
          ],
          wakesOnFinish: true,
        },
      } as never),
    ],
  })
  const world = deviceWorld([codex])
  world.core.start()
  for (let i = 0; i < 4; i++) await settle()
  const init = world.peer.last().seen.find((entry) => entry.method === 'initialize')
  assert.ok(init, '握手发出去了')
  const caps = (init.params as { capabilities: { litchExtensions: string[] } }).capabilities
  assert.ok(caps.litchExtensions.includes('backgroundTasks'))
  assert.equal(world.side.sessions.get('a')?.background?.running, 1)

  const watched = watchSession(world.core, 'a')
  await settle()
  assert.equal(watched.seen.view?.can.backgroundTasks, true)

  world.peer.last().notify('litch/thread/background/changed', {
    threadId: 'a',
    tasks: [
      {
        id: 'k1',
        kind: 'shell',
        title: 'npm run dev',
        status: 'completed',
        startedAt: 1,
        endedAt: 9,
      },
    ],
    wakesOnFinish: true,
  })
  await settle()
  const after = world.side.sessions.get('a')?.background
  assert.equal(after?.running, 0)
  assert.equal(after?.tasks[0]?.status, 'completed')

  // 后台任务结束后引擎自己开的那一轮：开始时没带来历的，结束时带来也认
  world.peer
    .last()
    .notify('turn/started', { threadId: 'a', turn: turn('t2', [], { status: 'inProgress' }) })
  await settle()
  world.peer.last().notify('turn/completed', {
    threadId: 'a',
    turn: { ...turn('t2', []), litchOrigin: 'backgroundTask' },
  })
  await settle()
  const woke = watched.seen.view?.turns.find((entry) => entry.id === 't2')
  assert.equal(woke?.origin, 'backgroundTask')

  world.peer.last().notify('litch/thread/background/changed', {
    threadId: 'a',
    tasks: [],
    wakesOnFinish: true,
  })
  await settle()
  assert.equal(world.side.sessions.get('a')?.background, null)
  const nativeWake = { enabled: true, installed: false, supported: true, version: '0.163.0' }
  world.peer.last().notify('litch/thread/background/changed', {
    threadId: 'a',
    tasks: [],
    wakesOnFinish: false,
    nativeWake,
  })
  await settle()
  assert.deepEqual(world.side.sessions.get('a')?.background?.nativeWake, nativeWake)
  world.peer.last().notify('litch/thread/background/changed', {
    threadId: 'a',
    tasks: [],
    wakesOnFinish: false,
    nativeWake: { ...nativeWake, enabled: false },
  })
  await settle()
  assert.equal(nativeBackgroundHint(world.side.sessions.get('a')?.background), null)
  watched.close()
})

test('BG-CORE-004 模拟：说“后台任务”起两条后台命令，回合结束时两条在跑；先结束的叫醒会话，另一条后来失败', async () => {
  const time = fakeClock(1_700_000_000_000)
  const [uiPort, corePort] = createPortPair()
  serveChannel(corePort, createMockCore({ clock: time.clock, chunkMs: 0 }), { clock: time.clock })
  const channel = connectChannel(uiPort)
  const rows = new Map<string, SessionSummary>()
  channel.subscribe(
    { kind: 'sidebar', deviceId: 'local' },
    {
      snapshot: (data) => {
        for (const entry of data.sessions) rows.set(entry.id, entry)
      },
      delta(ops: SidebarOp[]) {
        for (const op of ops) if (op.op === 'session.upsert') rows.set(op.session.id, op.session)
      },
    },
  )
  const state = { view: null as SessionView | null }
  channel.subscribe(
    { kind: 'session', deviceId: 'local', sessionId: 's1' },
    {
      snapshot: (data) => {
        state.view = structuredClone(data)
      },
      delta(ops: SessionOp[]) {
        for (const op of ops) if (state.view) reduceSession(state.view, structuredClone(op))
      },
    },
  )
  const until = async (check: () => boolean, label: string) => {
    for (let i = 0; i < 400 && !check(); i++) {
      time.advance(50)
      await settle()
    }
    assert.ok(check(), label)
  }
  await settle()
  await channel.command('session.send', {
    deviceId: 'local',
    sessionId: 's1',
    text: '起两个后台任务',
  })
  const background = () => {
    const view = state.view
    if (!view) return null
    return sessionBackground(
      view.can.backgroundTasks,
      rows.get('s1')?.background ?? null,
      view.turns,
      view.items,
    )
  }
  await until(() => state.view?.turns.at(-1)?.status === 'completed', '回合说完了')
  assert.equal(rows.get('s1')?.status, 'idle')
  assert.equal(background()?.running, 2)
  const started = state.view?.turns.at(-1)
  assert.ok(started)
  assert.equal(runningFromTurn(background(), started), 2)
  // 不报集合的连接也派生得出同样两条
  assert.equal(deriveBackground(state.view?.turns ?? [], state.view?.items ?? {})?.running, 2)

  await until(() => state.view?.turns.at(-1)?.origin === 'backgroundTask', '测试跑完叫醒了会话')
  const woke = state.view?.turns.at(-1)
  assert.ok(woke)
  assert.equal(
    woke.itemIds.some((id) => state.view?.items[id]?.kind === 'userMessage'),
    false,
  )
  assert.equal(wokenBy(background(), woke)?.title, 'npm test -- --reporter dot')
  assert.equal(background()?.running, 1)
  await until(() => background()?.running === 0, 'dev 服务也结束了')
  assert.deepEqual(
    background()?.tasks.map((task) => [task.title, task.status]),
    [
      ['npm run dev', 'failed'],
      ['npm test -- --reporter dot', 'completed'],
    ],
  )
})

test('BG-CORE-005 后台任务还在跑时人接着说话：新回合进行中，集合和输入框上方那一行照样数着它们', async () => {
  const time = fakeClock(1_700_000_000_000)
  const [uiPort, corePort] = createPortPair()
  serveChannel(corePort, createMockCore({ clock: time.clock, chunkMs: 40 }), { clock: time.clock })
  const channel = connectChannel(uiPort)
  const rows = new Map<string, SessionSummary>()
  channel.subscribe(
    { kind: 'sidebar', deviceId: 'local' },
    {
      snapshot: (data) => {
        for (const entry of data.sessions) rows.set(entry.id, entry)
      },
      delta(ops: SidebarOp[]) {
        for (const op of ops) if (op.op === 'session.upsert') rows.set(op.session.id, op.session)
      },
    },
  )
  const state = { view: null as SessionView | null }
  channel.subscribe(
    { kind: 'session', deviceId: 'local', sessionId: 's1' },
    {
      snapshot: (data) => {
        state.view = structuredClone(data)
      },
      delta(ops: SessionOp[]) {
        for (const op of ops) if (state.view) reduceSession(state.view, structuredClone(op))
      },
    },
  )
  const until = async (check: () => boolean, label: string) => {
    for (let i = 0; i < 400 && !check(); i++) {
      time.advance(20)
      await settle()
    }
    assert.ok(check(), label)
  }
  const send = (text: string) =>
    channel.command('session.send', { deviceId: 'local', sessionId: 's1', text })
  // 报集合的照摘要，不报的照会话派生：两条路都要数得出
  const reported = () => backgroundHint(backgroundEntries(rows.get('s1')?.background ?? null, []))
  const derived = () =>
    backgroundHint(
      backgroundEntries(deriveBackground(state.view?.turns ?? [], state.view?.items ?? {}), []),
    )
  // 等的是 n 个回合之后新起的那个回合（样例会话里本来就有说完了的回合）
  const turnAfter = (n: number, status: string) => () =>
    (state.view?.turns.length ?? 0) > n && state.view?.turns.at(-1)?.status === status
  // 样例会话载入时最后一个回合还在流：等它说完再发，免得消息排进队里
  await until(
    () => state.view !== null && state.view.turns.at(-1)?.status !== 'running',
    '会话载入了、空闲',
  )
  const first = state.view?.turns.length ?? 0
  await send('起两个后台任务')
  await until(turnAfter(first, 'completed'), '回合说完了')
  assert.equal(reported(), 2)
  assert.equal(derived(), 2)
  const before = state.view?.turns.length ?? 0

  await send('趁它们跑着，再说一句')
  await until(turnAfter(before, 'running'), '新回合在跑')
  assert.equal(rows.get('s1')?.status, 'running')
  assert.equal(reported(), 2, '新回合进行中，摘要上的集合还数着两个')
  assert.equal(derived(), 2, '新回合进行中，上一回合留下的两条命令照样派生得出')
  await until(turnAfter(before, 'completed'), '新回合说完了')
  assert.equal(reported(), 2)
})

test('BG-CORE-006 后台任务列表把子代理合进来（会话树的子会话不算）：挂着子线程的 Claude 后台子代理只留子线程那一行，运行中在前，数在跑的', () => {
  const background = projectBackground({
    wakesOnFinish: true,
    tasks: [
      { id: 'b1', kind: 'shell', title: 'npm run dev', status: 'running', startedAt: 1_000 },
      {
        id: 'b2',
        kind: 'agent',
        title: '查日志（标题和子线程的不一样也认得出）',
        status: 'running',
        agentThreadId: 'a1',
        startedAt: 2_000,
      },
      {
        id: 'b3',
        kind: 'shell',
        title: 'npm test',
        status: 'completed',
        startedAt: 500,
        endedAt: 3_000,
      },
    ],
  })
  const agent = (id: string, description: string, state: 'running' | 'completed' | null) => ({
    id,
    parentId: 'p',
    nickname: null,
    role: 'general-purpose',
    description,
    prompt: '',
    status: state === 'running' ? ('running' as const) : ('idle' as const),
    turn:
      state === null
        ? null
        : { state, startedAt: 1_500, durationMs: state === 'running' ? null : 900, error: null },
    canInput: null,
    updatedAt: 0,
  })
  const view = backgroundEntries(background, [
    agent('a1', '查日志', 'running'),
    agent('a2', '读文档', 'completed'),
    agent('a3', '排队', null),
  ])
  assert.ok(view)
  assert.deepEqual(
    view.entries.map((entry) => [entry.key, entry.status]),
    [
      ['task:b1', 'running'],
      ['agent:a1', 'running'],
      // 还没回合的子代理是排队，也算在跑；不知道开始时间的排在在跑的最后
      ['agent:a3', 'running'],
      ['task:b3', 'completed'],
      ['agent:a2', 'completed'],
    ],
  )
  // 集合里的 b2 挂着子线程 a1：只算一次
  assert.equal(backgroundHint(view), 3)
  assert.equal(view.entries.find((entry) => entry.key === 'agent:a2')?.endedAt, 2_400)
  assert.equal(view.wakesOnFinish, true)
  assert.equal(backgroundEntries(null, []), null)
  // 只有子代理在跑（没有集合）也数得出：输入框上方那一行照样出
  assert.equal(backgroundHint(backgroundEntries(null, [agent('a1', '查日志', 'running')])), 1)
  // 子代理列表还没来（设备没列过）：挂着子线程的那一行也当子代理画，点了进子代理页；没挂的照旧是任务
  const early = backgroundEntries(background, [])
  assert.ok(early)
  const b2 = early.entries.find((entry) => entry.key === 'agent:a1')
  assert.equal(b2?.source, 'agent')
  assert.equal(b2?.id, 'a1')
  assert.equal(b2?.task?.id, 'b2')
  assert.equal(early.entries.find((entry) => entry.key === 'task:b1')?.source, 'task')
})

test('BG-CORE-009 停止按钮看 harness 报的能力：命令、监视要 stopBackground，子代理要 stopAgent，结束的都不能', () => {
  const background = projectBackground({
    wakesOnFinish: true,
    tasks: [
      { id: 'b1', kind: 'shell', title: 'npm run dev', status: 'running', startedAt: 1 },
      { id: 'b2', kind: 'monitor', title: 'PR 检查', status: 'running', startedAt: 2 },
      { id: 'b3', kind: 'workflow', title: '工作流', status: 'running', startedAt: 3 },
      { id: 'b4', kind: 'shell', title: 'npm test', status: 'completed', startedAt: 0, endedAt: 1 },
    ],
  })
  const agent = {
    id: 'a1',
    parentId: 'p',
    nickname: null,
    role: 'general-purpose',
    description: '查日志',
    prompt: '',
    status: 'running' as const,
    turn: { state: 'running' as const, startedAt: 4, durationMs: null, error: null },
    canInput: null,
    updatedAt: 0,
  }
  const view = backgroundEntries(background, [agent])
  assert.ok(view)
  const stoppable = (features: object) => {
    const abilities = abilitiesOf(features as never, 'x')
    return view.entries
      .filter((entry) => backgroundStoppable(entry, abilities))
      .map((entry) => entry.key)
      .sort()
  }
  // dsh 那样只报集合、停不了：一个“停止”都不出
  assert.deepEqual(stoppable({ backgroundTasks: true }), [])
  assert.deepEqual(stoppable({ backgroundTasks: true, stopBackground: true, stopAgent: true }), [
    'agent:a1',
    'task:b1',
    'task:b2',
  ])
  // 没有能力位（harness 还没报上来）的都不出
  assert.deepEqual(
    view.entries.filter((entry) => backgroundStoppable(entry, null)).map((entry) => entry.key),
    [],
  )
})

test('Antigravity 原生后台任务只读不可单独停止，litch_shell 仍保持可停止', () => {
  const background = projectBackground({
    wakesOnFinish: false,
    tasks: [
      { id: 'shell-1', kind: 'shell', title: 'npm run build', status: 'running', startedAt: 1 },
      {
        id: 'agy-native:call-cmd',
        kind: 'shell',
        title: 'grep -r foo',
        status: 'running',
        itemId: 'turn-1:tool:call-cmd',
        turnId: 'turn-1',
        startedAt: 2,
      },
      {
        id: 'agy-native:call-sub',
        kind: 'agent',
        title: 'invoke_subagent · Researcher',
        status: 'running',
        itemId: 'turn-1:tool:call-sub',
        turnId: 'turn-1',
        startedAt: 3,
      },
      {
        id: 'agy-native:call-mon',
        kind: 'monitor',
        title: 'watcher',
        status: 'running',
        startedAt: 4,
      },
    ],
  })
  const view = backgroundEntries(background, null)
  assert.ok(view)
  const abilities = abilitiesOf(
    { backgroundTasks: true, stopBackground: true, stopAgent: true } as never,
    'agy',
  )
  assert.deepEqual(
    view.entries.filter((entry) => backgroundStoppable(entry, abilities)).map((entry) => entry.id),
    ['shell-1'],
  )
})

test('BG-CORE-007 已在列表里的会话再收到 thread/started（没带集合）：后台任务照旧在跑，空了只认变化通知', async () => {
  const codex = harness('codex', {
    declaration: { features: features({ backgroundTasks: true }) },
    threads: [
      thread({
        id: 'a',
        updatedAt: 1_700_000_300,
        turns: [turn('t1', [userText('u1', '起服务')])],
        litchBackground: {
          tasks: [
            { id: 'k1', kind: 'shell', title: 'npm run dev', status: 'running', startedAt: 1 },
          ],
          wakesOnFinish: true,
        },
      } as never),
    ],
  })
  const world = deviceWorld([codex])
  world.core.start()
  for (let i = 0; i < 4; i++) await settle()
  assert.equal(world.side.sessions.get('a')?.background?.running, 1)

  // Claude 入口重扫原生会话后把这个会话再发一次：会话对象里没有 litchBackground
  world.peer.last().notify('thread/started', {
    thread: thread({ id: 'a', updatedAt: 1_700_000_400, name: '改了名' }),
  })
  await settle()
  assert.equal(world.side.sessions.get('a')?.background?.running, 1, '那一行不能因此没了')

  world.peer.last().notify('litch/thread/background/changed', {
    threadId: 'a',
    tasks: [],
    wakesOnFinish: true,
  })
  await settle()
  assert.equal(world.side.sessions.get('a')?.background, null)
})

test('BG-CORE-008 诊断：后台任务数从有变没有时记一行 background.drop（是谁改的、前后的集合摘要、会话状态），平时不记；界面的 diag.note 进同一份', async () => {
  const codex = harness('codex', {
    declaration: { features: features({ backgroundTasks: true }) },
    threads: [
      thread({
        id: 'a',
        updatedAt: 1_700_000_300,
        turns: [turn('t1', [userText('u1', '起服务')])],
        litchBackground: {
          tasks: [
            { id: 'k1', kind: 'shell', title: 'npm run dev', status: 'running', startedAt: 1 },
            { id: 'k2', kind: 'monitor', title: 'tail -f log', status: 'running', startedAt: 2 },
          ],
          wakesOnFinish: true,
        },
      } as never),
    ],
  })
  const world = deviceWorld([codex])
  world.core.start()
  for (let i = 0; i < 4; i++) await settle()
  const drops = () => world.traces.filter((entry) => entry.event === 'background.drop')
  const task = (id: string, kind: string, status: string) => ({
    id,
    kind,
    title: 'secret command text',
    status,
    startedAt: 1,
  })

  // 少了一个、还有一个在跑：不记
  world.peer.last().notify('litch/thread/background/changed', {
    threadId: 'a',
    tasks: [task('k1', 'shell', 'running'), task('k2', 'monitor', 'completed')],
    wakesOnFinish: true,
  })
  await settle()
  assert.equal(drops().length, 0)

  world.peer.last().notify('litch/thread/background/changed', {
    threadId: 'a',
    tasks: [task('k1', 'shell', 'completed'), task('k2', 'monitor', 'completed')],
    wakesOnFinish: true,
  })
  await settle()
  assert.equal(drops().length, 1)
  const [drop] = drops()
  assert.equal(drop?.level, 'warn')
  assert.equal(drop?.fields.device, 'local')
  assert.equal(drop?.fields.sessionId, 'a')
  assert.equal(drop?.fields.cause, 'litch/thread/background/changed')
  assert.deepEqual(drop?.fields.before, {
    running: 1,
    total: 2,
    tasks: [
      { id: 'k1', kind: 'shell', status: 'running' },
      { id: 'k2', kind: 'monitor', status: 'completed' },
    ],
  })
  assert.equal((drop?.fields.after as { running: number } | undefined)?.running, 0)
  assert.equal(JSON.stringify(drop).includes('secret command text'), false, '不记标题（命令）')

  // 已经是 0 了：再来一份空的不再记
  world.peer.last().notify('litch/thread/background/changed', {
    threadId: 'a',
    tasks: [],
    wakesOnFinish: true,
  })
  await settle()
  assert.equal(drops().length, 1)

  await world.command('diag.note', {
    event: 'backgroundBar.hidden',
    fields: {
      sessionId: 'a',
      beforeTasks: 1,
      reports: true,
      nested: { no: 1 },
      long: 'x'.repeat(300),
    },
  })
  const note = world.traces.find((entry) => entry.event === 'ui.backgroundBar.hidden')
  assert.ok(note, '界面的诊断进了核心的摘要')
  assert.equal(note.fields.beforeTasks, 1)
  assert.equal('nested' in note.fields, false, '对象不收')
  assert.equal((note.fields.long as string).length, 100)
  assert.equal(
    world.traces.some((entry) => entry.event === 'command' && entry.fields.command === 'diag.note'),
    false,
    '不另记一行命令',
  )
})

test('空后台集合保留原生工具状态，区分旧版本、未知版本、未安装与已关闭', () => {
  const nativeWake = { enabled: true, installed: false, supported: false, version: '0.157.1' }
  const background = projectBackground({ tasks: [], wakesOnFinish: false, nativeWake })
  assert.equal(background?.running, 0)
  const entries = backgroundEntries(background, [])
  assert.equal(entries?.entries.length, 0)
  assert.deepEqual(nativeBackgroundHint(entries), {
    key: 'background.native.unsupported',
    args: { version: '0.157.1' },
  })
  assert.equal(
    nativeBackgroundHint({ nativeWake: { ...nativeWake, version: null } })?.key,
    'background.native.unknown',
  )
  assert.equal(
    nativeBackgroundHint({ nativeWake: { ...nativeWake, supported: true } })?.key,
    'background.native.missing',
  )
  assert.equal(nativeBackgroundHint({ nativeWake: { ...nativeWake, enabled: false } }), null)
  assert.equal(
    nativeBackgroundHint({ nativeWake: { ...nativeWake, supported: true, installed: true } }),
    null,
  )
  assert.equal(projectBackground({ tasks: [], wakesOnFinish: false }), null)
  assert.equal(projectBackground({ tasks: [], nativeWake: { enabled: true } }), null)
})

test('BG-CORE-010 收到不含后台集合的 thread/settings/updated 时保留运行中后台状态', async () => {
  const agy = harness('agy', {
    declaration: { features: features({ backgroundTasks: true }) },
    threads: [
      thread({
        id: 'agy:acp:s1',
        updatedAt: 1_700_000_300,
        turns: [turn('t1', [userText('u1', '跑后台')])],
        litchBackground: {
          tasks: [
            { id: 'shell-1', kind: 'shell', title: 'sleep 30', status: 'running', startedAt: 1 },
          ],
          wakesOnFinish: true,
        },
      } as never),
    ],
  })
  const world = deviceWorld([agy])
  world.core.start()
  for (let i = 0; i < 4; i++) await settle()
  assert.equal(world.side.sessions.get('agy:acp:s1')?.background?.running, 1)

  const watched = watchSession(world.core, 'agy:acp:s1')
  await settle()
  assert.equal(watched.seen.view?.can.backgroundTasks, true)

  world.peer.last().notify('thread/settings/updated', {
    threadId: 'agy:acp:s1',
    threadSettings: {
      thread: thread({ id: 'agy:acp:s1', updatedAt: 1_700_000_305 }),
      model: 'gemini-3-pro',
    },
  })
  await settle()
  assert.equal(world.side.sessions.get('agy:acp:s1')?.background?.running, 1)
  assert.equal(
    world.traces.some((entry) => entry.event === 'background.drop'),
    false,
  )

  world.peer.last().notify('litch/thread/background/changed', {
    threadId: 'agy:acp:s1',
    tasks: [],
    wakesOnFinish: false,
  })
  await settle()
  assert.equal(world.side.sessions.get('agy:acp:s1')?.background, null)
})

test('BG-CORE-011 停止后台看护/命令：未打开会话与重开无前台回合也可停；精确匹配 processId、分页查找、拒停原生只读项且失效不误杀', async () => {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  let pages: Record<string, { data: any[]; nextCursor: string | null }> = {
    '': {
      data: [{ itemId: 'item-shared', processId: 'shell-keep', command: 'sleep 60', cwd: '/w' }],
      nextCursor: 'p2',
    },
    p2: {
      data: [
        {
          itemId: 'anchor-1',
          processId: 'agy-result-watch:turn-1',
          command: '子智能体可能仍在运行',
          cwd: '/w',
        },
        { itemId: 'item-target', processId: 'shell-target', command: 'sleep 30', cwd: '/w' },
      ],
      nextCursor: null,
    },
  }
  const terminated: Array<{ threadId: string; processId: string }> = []
  let terminateResult = true
  const agy = harness('agy', {
    declaration: { features: features({ backgroundTasks: true, stopBackground: true }) },
    threads: [
      thread({
        id: 'agy:acp:s1',
        updatedAt: 1_700_000_300,
        turns: [turn('turn-1', [userText('u1', '开看护')])],
        litchBackground: {
          tasks: [
            {
              id: 'agy-result-watch:turn-1',
              kind: 'monitor',
              title: '子智能体可能仍在运行',
              status: 'running',
              turnId: 'turn-1',
              startedAt: 1,
            },
            {
              id: 'shell-target',
              kind: 'shell',
              title: 'sleep 30',
              status: 'running',
              itemId: 'item-target',
              startedAt: 2,
            },
            {
              id: 'agy-native:call-1',
              kind: 'shell',
              title: 'native cmd',
              status: 'running',
              itemId: 'item-shared',
              startedAt: 3,
            },
          ],
          wakesOnFinish: true,
        },
      } as never),
    ],
  })
  const world = deviceWorld([agy], {
    extra: {
      'thread/backgroundTerminals/list': (params) => {
        const p = (params ?? {}) as Record<string, unknown>
        requests.push({ method: 'thread/backgroundTerminals/list', params: p })
        const key = typeof p.cursor === 'string' ? p.cursor : ''
        return pages[key] ?? { data: [], nextCursor: null }
      },
      'thread/backgroundTerminals/terminate': (params) => {
        const p = (params ?? {}) as Record<string, unknown>
        requests.push({ method: 'thread/backgroundTerminals/terminate', params: p })
        terminated.push({ threadId: String(p.threadId), processId: String(p.processId) })
        return { terminated: terminateResult }
      },
    },
  })
  world.core.start()
  for (let i = 0; i < 4; i++) await settle()
  // 会话尚未打开（无 live.view，无前台回合），直接经后台页停止第二页上的看护
  await world.command('session.stopBackground', {
    deviceId: 'local',
    sessionId: 'agy:acp:s1',
    taskId: 'agy-result-watch:turn-1',
    itemId: null,
  })
  assert.deepEqual(terminated, [{ threadId: 'agy:acp:s1', processId: 'agy-result-watch:turn-1' }])

  // agy-native: 即使带了与运行中 shell 相同的 itemId 也必须当场拒绝，不能发 list/terminate 误杀
  const beforeNative = requests.length
  await assert.rejects(
    world.command('session.stopBackground', {
      deviceId: 'local',
      sessionId: 'agy:acp:s1',
      taskId: 'agy-native:call-1',
      itemId: 'item-shared',
    }),
    /原生后台任务不支持单独停止/,
  )
  assert.equal(requests.length, beforeNative)

  // 已失效的看护 ID 即使带了 itemId 也绝不借 itemId 误杀其他任务
  const beforeStale = terminated.length
  await assert.rejects(
    world.command('session.stopBackground', {
      deviceId: 'local',
      sessionId: 'agy:acp:s1',
      taskId: 'agy-result-watch:turn-old',
      itemId: 'item-shared',
    }),
    /找不到这个后台任务/,
  )
  assert.equal(terminated.length, beforeStale)

  // 精确停止第二页的 shell-target
  await world.command('session.stopBackground', {
    deviceId: 'local',
    sessionId: 'agy:acp:s1',
    taskId: 'shell-target',
    itemId: 'item-target',
  })
  assert.deepEqual(terminated.at(-1), { threadId: 'agy:acp:s1', processId: 'shell-target' })

  // 并发竞态：list 时还在，terminate 返回 false 时明确拒绝
  terminateResult = false
  await assert.rejects(
    world.command('session.stopBackground', {
      deviceId: 'local',
      sessionId: 'agy:acp:s1',
      taskId: 'shell-target',
      itemId: 'item-target',
    }),
    /没能停掉这个后台任务/,
  )
  pages = { '': { data: [], nextCursor: null } }
})
