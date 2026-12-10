import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Manager, ManagerBoard } from '../../protocol/src/manager.mjs'
import { MANAGER_METHOD, MANAGER_NOTIFICATION } from '../../protocol/src/manager.mjs'
import { createManagers, type ManagersHost } from '../src/device/manager.mjs'
import {
  ChannelError,
  connectChannel,
  createCore,
  createMockCore,
  createPortPair,
  createReplica,
  keys,
  type ManagerBoardTopicView,
  type ManagersView,
  type ManagerView,
  managerBoardPages,
  managerMark,
  managerSessionIds,
  projectManager,
  projectManagerAnswers,
  projectManagerBoard,
  type SessionChildren,
  type SessionSummary,
  serveChannel,
} from '../src/index.mjs'
import { sampleManagers } from '../src/mock/sample-manager.mjs'
import { fakeDevice, harness } from './fake-device.mjs'
import { fakeOpener, type Handler, RpcFailure } from './fake-server.mjs'
import { thread, turn } from './fixtures.mjs'
import { fakeClock, settle, systemClock } from './helpers.mjs'
import { watchSession } from './wire.mjs'

for (const initial of ['active', 'ended'] as const)
  test(`D09：普通详情从 manager.status 派生只读，初始 ${initial}，无需打开经理页`, async () => {
    const { manager } = sample()
    manager.threadId = 'm1'
    manager.status = initial
    const fake = fakeDevice([harness('claude', { threads: [thread({ id: 'm1' })] })])
    fake.device.extensions = ['harness', 'litchManager']
    const peer = fakeOpener({
      ...fake.handlers,
      [MANAGER_METHOD.list]: () => ({ managers: [manager] }),
    })
    const time = fakeClock()
    const core = createCore({
      clock: time.clock,
      version: '1.0.0',
      log() {},
      devices: [
        {
          id: 'local',
          name: '本机',
          host: 'dev@mac',
          kind: 'local',
          target: null,
          wire: 'green',
          open: peer.open,
        },
      ],
    })
    core.start()
    const watched = watchSession(core, 'm1')
    try {
      await settle()
      await settle()
      assert.equal(watched.seen.view?.live, initial === 'active')
      for (const status of ['ending', 'ended'] as const) {
        peer.last().notify(MANAGER_NOTIFICATION.changed, {
          manager: { ...manager, status, updatedAt: manager.updatedAt + 1 },
        })
        await settle()
        assert.equal(watched.seen.view?.live, false)
        assert.deepEqual(watched.seen.view?.note, {
          key: status === 'ending' ? 'manager.endingNote' : 'manager.readOnly',
        })
        await assert.rejects(
          core.command(
            'session.send',
            {
              deviceId: 'local',
              sessionId: 'm1',
              text: '不应发送',
            },
            { aborted: false, addEventListener() {} },
          ),
          { code: 'rejected' },
        )
      }
    } finally {
      watched.close()
      core.stop()
    }
  })

function sample() {
  const data = sampleManagers('local', 1_800_000_000, 'zh-CN')
  const manager = data.managers[0]
  const board = data.boards[0]
  assert.ok(manager && board)
  return { manager: manager as Manager, board: board as ManagerBoard }
}

for (const recovery of ['ready', 'cancel', 'restart', 'inflight', 'repeated'] as const) {
  test(`经理重置订阅被拒后由状态事件恢复，同连接不永久只读：${recovery}`, async () => {
    const { manager } = sample()
    manager.threadId = 'm1'
    manager.status = 'active'
    manager.reset = {
      mode: 'refresh',
      phase: 'waiting',
      current: 'new',
      applied: 'old',
      outdated: true,
    }
    const fake = fakeDevice([harness('claude', { threads: [thread({ id: 'm1' })] })])
    fake.device.extensions = ['harness', 'litchManager']
    let blocked = recovery !== 'restart'
    let resumes = 0
    let failInflight: ((error: Error) => void) | undefined
    const peer = fakeOpener({
      ...fake.handlers,
      [MANAGER_METHOD.list]: () => ({ managers: [manager] }),
      [MANAGER_METHOD.resetCancel]: () => {
        blocked = false
        manager.reset!.phase = 'idle'
        return { manager }
      },
      'thread/resume': (params) => {
        resumes++
        if (blocked) {
          if (recovery === 'inflight')
            return new Promise((_resolve, reject) => {
              failInflight = reject
            })
          throw new RpcFailure(-32600, 'Manager reset is waiting for this session to settle.')
        }
        return fake.handlers['thread/resume']!(params)
      },
    })
    const time = fakeClock()
    const core = createCore({
      clock: time.clock,
      version: '1.0.0',
      log() {},
      devices: [
        {
          id: 'local',
          name: '本机',
          host: 'dev@mac',
          kind: 'local',
          target: null,
          wire: 'green',
          open: peer.open,
        },
      ],
    })
    core.start()
    await settle()
    const watched = watchSession(core, 'm1')
    try {
      await settle()
      await settle()
      if (recovery === 'restart') {
        assert.equal(watched.seen.view?.live, true)
        // 重启保留 waiting，新的设备连接首先拒绝订阅。
        blocked = true
        peer.last().drop()
        await settle()
        time.advance(500)
        await settle()
        await settle()
      }
      const connection = peer.last()
      if (recovery !== 'inflight') {
        assert.equal(watched.seen.view?.live, false)
        assert.deepEqual(watched.seen.view?.note, { key: 'manager.resetWaiting' })
      }
      let before = resumes
      // 数秒没有轮询；放行必须来自经理状态事件或取消操作的应答。
      time.advance(4000)
      await settle()
      assert.equal(resumes, before)
      if (recovery === 'repeated') {
        connection.notify(MANAGER_NOTIFICATION.changed, { manager })
        await settle()
        await settle()
        assert.equal(watched.seen.view?.live, false)
        assert.equal(resumes, before + 1)
        before = resumes
      }
      blocked = false
      manager.reset!.phase = recovery === 'cancel' ? 'idle' : 'ready'
      if (recovery === 'cancel') {
        await core.command(
          'managers.reset.cancel',
          { deviceId: 'local', managerId: manager.id },
          { aborted: false, addEventListener() {} },
        )
      } else {
        connection.notify(MANAGER_NOTIFICATION.changed, { manager })
        await settle()
        failInflight?.(
          new RpcFailure(-32600, 'Manager reset is waiting for this session to settle.'),
        )
      }
      await settle()
      await settle()
      assert.equal(peer.last(), connection)
      assert.equal(watched.seen.view?.live, true)
      assert.equal(watched.seen.view?.note, null)
      assert.equal(resumes, before + 1)
    } finally {
      watched.close()
      core.stop()
    }
  })
}

test('等待重置时本机排队也立即取消重置，当前回合结束后消息原文只发送一次', async () => {
  const { manager } = sample()
  manager.threadId = 'm1'
  manager.status = 'active'
  manager.reset = {
    mode: 'refresh',
    phase: 'waiting',
    current: 'new',
    applied: 'old',
    outdated: true,
  }
  const running = turn('running', [], { status: 'inProgress' })
  const fake = fakeDevice([
    harness('claude', { threads: [thread({ id: 'm1', turns: [running] })] }),
  ])
  fake.device.extensions = ['harness', 'litchManager']
  let cancelled = 0
  const inputs: unknown[] = []
  const peer = fakeOpener({
    ...fake.handlers,
    [MANAGER_METHOD.list]: () => ({ managers: [manager] }),
    [MANAGER_METHOD.resetCancel]: () => {
      cancelled++
      manager.reset!.phase = 'idle'
      return { manager }
    },
    'turn/start': (params) => {
      inputs.push(params)
      return { turn: turn('new', [], { status: 'inProgress' }) }
    },
  })
  const time = fakeClock()
  const core = createCore({
    clock: time.clock,
    version: '1.0.0',
    log() {},
    devices: [
      {
        id: 'local',
        name: '本机',
        host: 'dev@mac',
        kind: 'local',
        target: null,
        wire: 'green',
        open: peer.open,
      },
    ],
  })
  core.start()
  await settle()
  const watched = watchSession(core, 'm1')
  try {
    await settle()
    await core.command(
      'session.send',
      { deviceId: 'local', sessionId: 'm1', text: '排队的完整消息' },
      { aborted: false, addEventListener() {} },
    )
    assert.equal(cancelled, 1)
    assert.equal(inputs.length, 0)
    assert.equal(watched.seen.view?.queued[0]?.text, '排队的完整消息')
    peer
      .last()
      .notify('turn/completed', { threadId: 'm1', turn: { ...running, status: 'completed' } })
    await settle()
    await settle()
    assert.equal(inputs.length, 1)
    assert.match(JSON.stringify(inputs[0]), /排队的完整消息/)
    assert.equal(watched.seen.view?.queued.length, 0)
  } finally {
    watched.close()
    core.stop()
  }
})

test('投影递归转换时间点，保留时长与审计原文，并提供四页分组', () => {
  const { manager, board } = sample()
  board.changes.push({
    id: 'c',
    objectId: 'manager',
    by: 'user',
    at: 12,
    fields: ['updatedAt'],
    before: { updatedAt: 10 },
    after: { updatedAt: 12 },
    why: '',
  })
  const decision = board.decisions[3]
  assert.ok(decision)
  const projected = projectManagerBoard('dev', board)
  assert.equal(projected.decisions[0]?.createdAt, (board.decisions[0]?.createdAt ?? 0) * 1000)
  assert.equal(projected.decisions[3]?.answer?.at, (decision.answer?.at ?? 0) * 1000)
  assert.equal(projected.lines[0]?.report?.at, (board.lines[0]?.report?.at ?? 0) * 1000)
  assert.equal(projected.lines[0]?.elapsedSeconds, board.lines[0]?.elapsedSeconds)
  assert.equal(projected.changes[0]?.at, 12000)
  assert.deepEqual(projected.changes[0]?.after, { updatedAt: 12 })
  assert.equal(projectManager('dev', manager).createdAt, manager.createdAt * 1000)
  const result = projectManagerAnswers({
    accepted: [decision],
    rejected: [{ decisionId: decision.id, code: 'decisionConflict', message: '', decision }],
    delivery: 'queued',
  })
  assert.equal(result.rejected[0]?.decision?.answer?.at, projected.decisions[3]?.answer?.at)
  const pages = managerBoardPages(projected)
  assert.deepEqual(
    [
      pages.decisions.pending.length,
      pages.decisions.answered.length,
      pages.decisions.closed.length,
    ],
    [3, 2, 1],
  )
  assert.deepEqual(
    [
      pages.overview.blocked.length,
      pages.overview.waitingForYou.length,
      pages.items.done.length,
      pages.lines.length,
    ],
    [2, 2, 3, 4],
  )
})

test('副本：普通侧栏过滤整棵经理树，经理复用原有 children 和 summary，看板引用计数', async () => {
  const time = fakeClock()
  const [uiPort, corePort] = createPortPair()
  const server = serveChannel(corePort, createMockCore({ clock: time.clock }), {
    clock: time.clock,
  })
  const channel = connectChannel(uiPort)
  const replica = createReplica(channel)
  const stop = replica.start()
  await settle()
  await settle()
  assert.equal(replica.store.get(keys.managersPending), 5)
  assert.deepEqual(replica.store.get(keys.managerIds('local')), ['m1', 'm3', 'e1', 'e2'])
  const root = replica.store.get<SessionSummary>(keys.summary('local', 'm1'))
  assert.ok(root)
  assert.equal(managerMark(root)?.role, 'manager')
  assert.deepEqual(replica.store.get<SessionChildren>(keys.children('local'))?.m1, [
    'manager-k1',
    'manager-k2',
    'manager-k3',
    'manager-k4',
  ])
  const groups = JSON.stringify(replica.store.get(keys.groups('local')))
  assert.ok(!groups.includes('"m1"') && !groups.includes('"manager-k1"'))
  assert.ok(groups.includes('"k1"'), '原有普通会话不与经理子会话重名')
  const descendant = {
    ...root,
    id: 'grandchild',
    litchManager: undefined,
    lineage: {
      parentId: 'manager-k1',
      kind: 'fresh',
      origin: 'model',
      title: '',
      wakeParent: true,
      reportParent: true,
      createdAt: 0,
      proposalId: null,
    },
  } as SessionSummary
  const child = replica.store.get<SessionSummary>(keys.summary('local', 'manager-k1'))
  assert.ok(child)
  assert.ok(managerSessionIds([descendant, child, root]).has('grandchild'))
  const close1 = replica.openManagerBoard('local', 'm1')
  const close2 = replica.openManagerBoard('local', 'm1')
  await settle()
  assert.equal(
    replica.store.get<ManagerBoardTopicView>(keys.managerBoard('local', 'm1'))?.board?.items.length,
    9,
  )
  close1()
  close1()
  assert.ok(replica.store.get(keys.managerBoard('local', 'm1')))
  const shown = replica.store.get<ManagerBoardTopicView>(keys.managerBoard('local', 'm1'))
  close2()
  // 退订后留着上次的内容：换经理再回来先显示它，快照到了内容没变就不换对象（不重渲染）
  assert.equal(replica.store.get(keys.managerBoard('local', 'm1')), shown)
  let notified = 0
  const unwatch = replica.store.subscribe(keys.managerBoard('local', 'm1'), () => notified++)
  const close3 = replica.openManagerBoard('local', 'm1')
  assert.equal(replica.store.get(keys.managerBoard('local', 'm1')), shown, '重新打开第一帧就有')
  await settle()
  assert.equal(replica.store.get(keys.managerBoard('local', 'm1')), shown)
  assert.equal(notified, 0, '内容没变不通知')
  unwatch()
  close3()
  stop()
  assert.equal(replica.store.get(keys.managerIds('local')), undefined)
  channel.close()
  server()
})

function serviceWorld(
  handlers: Record<string, Handler>,
  features: import('../src/model-manager.mjs').ManagerFeaturesView = {
    feedback: true,
    posts: true,
    ignore: true,
  },
) {
  let online = true
  let supported = true
  const calls: string[] = []
  const host: ManagersHost = {
    clock: systemClock,
    deviceId: 'local',
    online: () => online,
    supported: () => supported,
    features: () => features,
    request: (async (method: string, params: unknown) => {
      calls.push(method)
      return handlers[method]?.(params)
    }) as ManagersHost['request'],
    fail: (error) =>
      error instanceof ChannelError ? error : new ChannelError('internal', String(error)),
    changed() {},
    log() {},
  }
  const service = createManagers(host)
  const lists: ManagersView[] = []
  const boards: ManagerBoardTopicView[] = []
  service.open({
    snapshot: (data) => lists.push(data as ManagersView),
    delta: (ops) => {
      const manager = (ops[0] as { manager: ManagerView }).manager
      lists.push({ deviceId: 'local', available: true, managers: [manager] })
    },
    error() {},
  })
  service.openBoard('m1', {
    snapshot: (data) => boards.push(data as ManagerBoardTopicView),
    delta: (ops) => boards.push((ops[0] as { view: ManagerBoardTopicView }).view),
    error() {},
  })
  return {
    service,
    lists,
    boards,
    calls,
    offline() {
      online = false
      service.offline()
    },
    connect(value = true) {
      online = true
      supported = value
      service.resync()
    },
  }
}

test('接班预览与目标确认完整透传；旧设备拒绝目标调用且不回退成普通重置', async () => {
  const { manager } = sample()
  const target = { harness: 'codex', model: 'fixture', effort: 'high', permission: ':workspace' }
  const seen: unknown[] = []
  const old = serviceWorld({
    [MANAGER_METHOD.reset]: () => {
      throw new Error('不应发送')
    },
  })
  await assert.rejects(
    old.service.previewReset({ managerId: manager.id, target }),
    (error: any) => error.code === 'unsupported',
  )
  await assert.rejects(
    old.service.reset({ managerId: manager.id, target }),
    (error: any) => error.code === 'unsupported',
  )
  assert.ok(!old.calls.includes(MANAGER_METHOD.reset))
  const preview = {
    managerId: manager.id,
    expectedThreadId: manager.threadId,
    expectedSettingsHash: 'hash',
    target,
  }
  const current = serviceWorld(
    {
      [MANAGER_METHOD.resetPreview]: (params) => {
        seen.push(params)
        return preview
      },
      [MANAGER_METHOD.reset]: (params) => {
        seen.push(params)
        return { manager }
      },
    },
    { feedback: true, posts: true, ignore: true, resetTarget: true },
  )
  assert.deepEqual(await current.service.previewReset({ managerId: manager.id, target }), preview)
  const input = {
    managerId: manager.id,
    target,
    expectedThreadId: manager.threadId,
    expectedSettingsHash: 'hash',
    requestId: 'idempotent',
  }
  await current.service.reset(input)
  assert.deepEqual(seen, [{ managerId: manager.id, target }, input])
})

test('连接已完成但经理目录仍在途时，新订阅保持未知，不能将空目录判为普通会话', async () => {
  const { manager } = sample()
  let finish: (value: { managers: Manager[] }) => void = () => {}
  const w = serviceWorld({
    [MANAGER_METHOD.list]: () =>
      new Promise<{ managers: Manager[] }>((resolve) => {
        finish = resolve
      }),
  })
  w.connect()
  const lists: ManagersView[] = []
  const stop = w.service.open({
    snapshot: (data) => lists.push(data as ManagersView),
    delta() {},
    error() {},
  })
  assert.equal(lists.at(-1)?.available, null)
  finish({ managers: [manager] })
  await settle()
  assert.equal(lists.at(-1)?.available, true)
  assert.equal(lists.at(-1)?.managers[0]?.id, manager.id)
  stop()
  w.offline()
})

test('答复成功立即发布权威结果，不依赖通知或整板重读；失败保留待定', async () => {
  for (const mode of ['submit', 'feedback', 'old-feedback']) {
    const feedback = mode !== 'old-feedback'
    const { board } = sample()
    const decision = board.decisions[0]
    assert.ok(decision)
    const answered = {
      ...decision,
      status: 'answered' as const,
      revision: decision.revision + 1,
      updatedAt: decision.updatedAt + 1,
    }
    board.posts = [
      {
        id: decision.id,
        kind: 'decision',
        title: decision.title,
        body: decision.background,
        revision: decision.revision,
        createdAt: decision.createdAt,
        updatedAt: decision.updatedAt,
        fields: {},
        versions: [],
        discussion: { messages: [], light: false, summary: null, forwarded: 0 },
      },
    ]
    let delayed = false
    let failing = false
    const submit = () => {
      if (failing) throw new Error('提交失败')
      return {
        accepted: [answered],
        rejected: [],
        delivery: 'queued',
        acceptedRequests: [],
        rejectedRequests: [],
        acceptedQuestions: [],
        rejectedQuestions: [],
      }
    }
    const w = serviceWorld(
      {
        [MANAGER_METHOD.boardRead]: () => (delayed ? new Promise(() => {}) : { board }),
        [MANAGER_METHOD.answersSubmit]: submit,
        [MANAGER_METHOD.feedbackSubmit]: submit,
      },
      { feedback, posts: true, ignore: true },
    )
    await settle()
    delayed = true
    failing = true
    const answers = [
      { decisionId: decision.id, revision: decision.revision, optionId: null, text: '同意' },
    ]
    await assert.rejects(w.service.submit('m1', answers), /提交失败/)
    assert.equal(w.boards.at(-1)?.board?.decisions[0]?.status, 'open')
    failing = false
    if (mode === 'submit') await w.service.submit('m1', answers)
    else await w.service.feedback({ managerId: 'm1', answers, questions: [] })
    assert.equal(w.boards.at(-1)?.board?.decisions[0]?.status, 'answered')
    assert.equal(w.boards.at(-1)?.board?.decisions[0]?.revision, answered.revision)
    assert.equal(w.boards.at(-1)?.board?.posts?.[0]?.revision, answered.revision)
    assert.equal(w.boards.at(-1)?.board?.posts?.[0]?.updatedAt, answered.updatedAt * 1000)
  }
})

test('部分提交仅移除成功项；提交前旧读取及迟到答复不覆盖更新版本', async () => {
  const { board } = sample()
  const decision = board.decisions[0]
  const other = board.decisions[1]
  assert.ok(decision && other)
  const answered = { ...decision, status: 'answered' as const, revision: decision.revision + 1 }
  let read: () => unknown = () => ({ board })
  let finish: (value: unknown) => void = () => {}
  const w = serviceWorld({
    [MANAGER_METHOD.boardRead]: () => read(),
    [MANAGER_METHOD.answersSubmit]: () => ({
      accepted: [answered],
      rejected: [{ decisionId: other.id, code: 'decisionConflict', message: '', decision: other }],
      delivery: 'queued',
    }),
  })
  await settle()
  read = () =>
    new Promise((resolve) => {
      finish = resolve
    })
  w.service.notification(MANAGER_NOTIFICATION.boardChanged, { managerId: 'm1' })
  const answers = [decision, other].map((d) => ({
    decisionId: d.id,
    revision: d.revision,
    optionId: null,
    text: '同意',
  }))
  const result = await w.service.submit('m1', answers)
  assert.equal(result.rejected.length, 1)
  assert.equal(w.boards.at(-1)?.board?.decisions[0]?.status, 'answered')
  assert.equal(w.boards.at(-1)?.board?.decisions[1]?.status, 'open')
  finish({ board })
  await settle()
  assert.equal(w.boards.at(-1)?.board?.decisions[0]?.status, 'answered', '废弃提交前的整板回包')
  const newer = { ...decision, revision: answered.revision + 1 }
  finish({ board: { ...board, decisions: [newer, other] } })
  await settle()
  await w.service.submit('m1', answers)
  assert.equal(
    w.boards.at(-1)?.board?.decisions[0]?.status,
    'open',
    '保留已由经理重新打开的更新版本',
  )
  assert.equal(w.boards.at(-1)?.board?.decisions[0]?.revision, newer.revision)
})

test('通知观察器已在读取时，界面订阅复用首次读取，不废弃并再读', async () => {
  const { manager, board } = sample()
  let reads = 0
  let finish: (value: { board: ManagerBoard }) => void = () => {}
  const service = createManagers({
    clock: systemClock,
    deviceId: 'local',
    online: () => true,
    supported: () => true,
    features: () => ({ feedback: true, posts: true, ignore: true }),
    request: (async (method) => {
      if (method === MANAGER_METHOD.list)
        return {
          managers: [{ ...manager, contact: { ...manager.contact, desktopNotification: true } }],
        }
      reads++
      return new Promise<{ board: ManagerBoard }>((resolve) => {
        finish = resolve
      })
    }) as ManagersHost['request'],
    changed() {},
    log() {},
    fail: () => new ChannelError('internal', '失败'),
  })
  const noop = { snapshot() {}, delta() {}, error() {} }
  service.open(noop)
  service.resync()
  await settle()
  assert.equal(reads, 1)
  const close = service.openBoard('m1', noop)
  finish({ board })
  await settle()
  assert.equal(reads, 1)
  close()
  service.openBoard('m1', noop)
  await settle()
  assert.equal(reads, 1, '持续观察的快照也不必再读')
})

test('成功答复复用通知触发的对账，旧在途读取才补读，已回填的整板不再读取', async () => {
  for (const stale of [true, false]) {
    const { board } = sample()
    const decision = board.decisions[0]
    assert.ok(decision)
    const answered = { ...decision, status: 'answered' as const, revision: decision.revision + 1 }
    let finish: (value: unknown) => void = () => {}
    let delayed = false
    const result = { accepted: [answered], rejected: [], delivery: 'queued' }
    const w = serviceWorld({
      [MANAGER_METHOD.boardRead]: () =>
        delayed
          ? new Promise((resolve) => {
              finish = resolve
            })
          : { board },
      [MANAGER_METHOD.answersSubmit]: () => result,
    })
    await settle()
    delayed = true
    w.service.notification(MANAGER_NOTIFICATION.boardChanged, { managerId: 'm1' })
    const answers = [
      { decisionId: decision.id, revision: decision.revision, optionId: null, text: '同意' },
    ]
    await w.service.submit('m1', answers)
    const updated = { board: { ...board, decisions: [answered, ...board.decisions.slice(1)] } }
    finish(stale ? { board } : updated)
    await settle()
    assert.equal(w.boards.at(-1)?.board?.decisions[0]?.status, 'answered')
    assert.equal(
      w.calls.filter((method) => method === MANAGER_METHOD.boardRead).length,
      stale ? 3 : 2,
    )
    if (stale) {
      finish(updated)
      await settle()
    }
    const reads = w.calls.filter((method) => method === MANAGER_METHOD.boardRead).length
    await w.service.submit('m1', answers)
    assert.equal(w.calls.filter((method) => method === MANAGER_METHOD.boardRead).length, reads)
  }
})

test('列表对账不覆盖在途通知，看板失效合并补读，断线废弃结果并保留快照', async () => {
  const { manager, board } = sample()
  let resolveList: (value: unknown) => void = () => {}
  let resolveBoard: (value: unknown) => void = () => {}
  let delayBoard = false
  const w = serviceWorld({
    [MANAGER_METHOD.list]: () =>
      new Promise((resolve) => {
        resolveList = resolve
      }),
    [MANAGER_METHOD.boardRead]: () =>
      delayBoard
        ? new Promise((resolve) => {
            resolveBoard = resolve
          })
        : { board },
  })
  await settle()
  w.connect()
  w.service.notification(MANAGER_NOTIFICATION.changed, {
    manager: { ...manager, name: '更新名字', updatedAt: manager.updatedAt + 10 },
  })
  resolveList({ managers: [manager] })
  await settle()
  assert.equal(w.lists.at(-1)?.managers[0]?.name, '更新名字')
  delayBoard = true
  w.service.notification(MANAGER_NOTIFICATION.boardChanged, { managerId: 'm1' })
  w.service.notification(MANAGER_NOTIFICATION.boardChanged, { managerId: 'm1' })
  const count = w.boards.length
  delayBoard = false
  resolveBoard({ board: { ...board, items: [] } })
  await settle()
  assert.equal(w.boards.length, count + 1)
  assert.equal(w.boards.at(-1)?.board?.items.length, 9)
  delayBoard = true
  w.service.notification(MANAGER_NOTIFICATION.boardChanged, { managerId: 'm1' })
  w.offline()
  resolveBoard({ board: { ...board, items: [] } })
  await settle()
  assert.equal(w.boards.at(-1)?.board?.items.length, 9)
  const calls = w.calls.length
  w.connect(false)
  assert.equal(w.calls.length, calls)
  assert.equal(w.lists.at(-1)?.available, false)
  assert.equal(w.boards.at(-1)?.board, null)
  await assert.rejects(w.service.end('m1'), { code: 'unsupported' })
})

for (const supported of [true, false])
  test(`真实核心握手与设备扩展门控：${supported}`, async () => {
    const { manager, board } = sample()
    const fake = fakeDevice([
      harness('claude', {
        threads: [
          Object.assign(thread({ id: 'm1' }), {
            litchManager: { managerId: 'm1', role: 'manager' },
          }),
        ],
      }),
    ])
    fake.device.extensions = supported ? ['harness', 'litchManager'] : ['harness']
    const peer = fakeOpener({
      ...fake.handlers,
      [MANAGER_METHOD.list]: () => ({ managers: [manager] }),
      [MANAGER_METHOD.boardRead]: () => ({ board }),
      [MANAGER_METHOD.update]: (params) => ({ manager: { ...manager, ...(params as object) } }),
    })
    const time = fakeClock()
    const core = createCore({
      clock: time.clock,
      version: '1.0.0',
      log() {},
      devices: [
        {
          id: 'local',
          name: '本机',
          host: 'dev@mac',
          kind: 'local',
          target: null,
          wire: 'green',
          open: peer.open,
        },
      ],
    })
    core.start()
    const snapshots: ManagersView[] = []
    core.subscribe(
      { kind: 'managers', deviceId: 'local' },
      { snapshot: (data) => snapshots.push(data as ManagersView), delta() {}, error() {} },
    )
    core.subscribe(
      { kind: 'managerBoard', deviceId: 'local', managerId: 'm1' },
      { snapshot() {}, delta() {}, error() {} },
    )
    await settle()
    await settle()
    const seen = peer.last().seen
    const init = seen.find((entry) => entry.method === 'initialize')?.params as {
      capabilities: { litchExtensions: string[] }
    }
    assert.ok(init.capabilities.litchExtensions.includes('litchManager'))
    assert.equal(snapshots.at(-1)?.available, supported)
    assert.equal(
      seen.some((entry) => entry.method === MANAGER_METHOD.list),
      supported,
    )
    assert.equal(
      seen.some((entry) => entry.method === MANAGER_METHOD.boardRead),
      supported,
    )
    const request = core.command(
      'managers.update',
      { deviceId: 'local', managerId: 'm1', patch: { name: '改名' } },
      { aborted: false, addEventListener() {} },
    )
    if (supported) assert.equal(((await request) as { manager: ManagerView }).manager.name, '改名')
    else await assert.rejects(request, { code: 'unsupported' })
    core.stop()
  })

test('模拟核心通道：提交答复增加对话回合，结束的示例经理只读', async () => {
  const time = fakeClock()
  const core = createMockCore({ clock: time.clock, chunkMs: 0 })
  const [uiPort, corePort] = createPortPair()
  const close = serveChannel(corePort, core, { clock: time.clock })
  const channel = connectChannel(uiPort)
  const replica = createReplica(channel)
  const stop = replica.start()
  await settle()
  await settle()
  replica.openSession('local', 'm1')
  replica.openSession('local', 'e1')
  replica.openManagerBoard('local', 'm1')
  await settle()
  const before = replica.store.get<string[]>(keys.turnIds('local', 'm1'))?.length ?? 0
  const result = await channel.command('managers.answers.submit', {
    deviceId: 'local',
    managerId: 'm1',
    answers: [{ decisionId: 'D-17', revision: 1, optionId: null, text: '请在网关降级处理' }],
  })
  assert.equal(result.accepted.length, 1)
  time.advance(20)
  await settle()
  assert.equal(replica.store.get<string[]>(keys.turnIds('local', 'm1'))?.length, before + 1)
  assert.equal(
    replica.store.get<ManagerBoardTopicView>(keys.managerBoard('local', 'm1'))?.board?.activities
      .length,
    7,
  )
  assert.equal(replica.store.get<ManagerView>(keys.manager('local', 'm1'))?.pendingDecisions, 2)
  await assert.rejects(
    channel.command('session.send', { deviceId: 'local', sessionId: 'e1', text: '不应发送' }),
    { code: 'rejected' },
  )
  stop()
  channel.close()
  close()
})

test('设备返回经理领域错误时保留错误码、字段和双语提示', async () => {
  const { RpcError } = await import('../src/connection/rpc.mjs')
  const w = serviceWorld({
    [MANAGER_METHOD.boardRead]: () => ({ board: sample().board }),
    [MANAGER_METHOD.update]: () => {
      throw new RpcError(-32602, 'Scope is required', { litch: 'invalidManager', field: 'scope' })
    },
    [MANAGER_METHOD.end]: () => {
      throw new RpcError(-32600, 'The manager has ended', { litch: 'managerEnded' })
    },
  })
  await assert.rejects(w.service.update('m1', { scope: '' }), { code: 'invalid', key: 'scope' })
  await assert.rejects(w.service.end('m1'), {
    code: 'rejected',
    said: { 'zh-CN': '经理已结束，看板只读', en: 'The manager has ended' },
  })
})

test('比应用旧的设备：不认识的方法提示升级设备服务，只认那一种 invalidManager；没宣告 Feedback 时只交答复', async () => {
  const { RpcError } = await import('../src/connection/rpc.mjs')
  const decision = sample().board.decisions[0]
  assert.ok(decision)
  const answered = { ...decision, status: 'answered' as const, revision: decision.revision + 1 }
  let submitted = false
  const w = serviceWorld(
    {
      [MANAGER_METHOD.boardRead]: () => ({
        board: {
          ...sample().board,
          decisions: sample().board.decisions.map((entry) =>
            submitted && entry.id === answered.id ? answered : entry,
          ),
        },
      }),
      [MANAGER_METHOD.answersSubmit]: () => {
        submitted = true
        return {
          accepted: [answered],
          rejected: [],
          delivery: 'queued',
        }
      },
      [MANAGER_METHOD.update]: () => {
        throw new RpcError(-32602, 'Scope is required', { litch: 'invalidManager', field: 'scope' })
      },
      [MANAGER_METHOD.end]: () => {
        throw new RpcError(-32602, 'Unknown manager method: litch/manager/end.', {
          litch: 'invalidManager',
        })
      },
      [MANAGER_METHOD.decisionReopen]: () => {
        throw new RpcError(-32601, 'Unknown manager method: litch/manager/decision/reopen.', {
          litch: 'methodNotFound',
        })
      },
    },
    { feedback: false, posts: false, ignore: false },
  )
  const upgrade = {
    'zh-CN': '设备服务版本较旧，不支持这个操作。请在设备详情里升级设备服务后再试。',
    en: 'The device service is older than this app and does not support this action. Upgrade the device service in the device details, then try again.',
  }
  // 0.27 设备回的那一种 invalidManager、新设备的 -32601：都说设备服务较旧
  await assert.rejects(w.service.end('m1'), { code: 'unsupported', said: upgrade })
  await assert.rejects(w.service.reopen({ managerId: 'm1', decisionId: decision.id }), {
    code: 'unsupported',
    said: upgrade,
  })
  // 别的 invalidManager 照旧
  await assert.rejects(w.service.update('m1', { scope: '' }), { code: 'invalid', key: 'scope' })
  // 没宣告的能力不发请求
  const before = w.calls.length
  await assert.rejects(
    w.service.ask({ managerId: 'm1', decisionId: decision.id, revision: 1, question: '？' }),
    { code: 'unsupported' },
  )
  await assert.rejects(
    w.service.ignore({ managerId: 'm1', decisionId: decision.id, revision: 1 }),
    { code: 'unsupported' },
  )
  await assert.rejects(
    w.service.feedback({
      managerId: 'm1',
      answers: [],
      questions: [{ decisionId: decision.id, revision: 1, question: '？' }],
    }),
    { code: 'unsupported' },
  )
  assert.equal(w.calls.length, before)
  // 只有决策答复：改走第一版就有的 answers/submit，结果照 feedback 的形状给
  const result = await w.service.feedback({
    managerId: 'm1',
    answers: [{ decisionId: decision.id, revision: decision.revision, optionId: null, text: '好' }],
    questions: [],
    requests: [],
  })
  // 交完照常重读看板
  assert.deepEqual(w.calls.slice(before), [MANAGER_METHOD.answersSubmit, MANAGER_METHOD.boardRead])
  assert.equal(result.accepted[0]?.status, 'answered')
  assert.deepEqual(
    [result.acceptedQuestions, result.acceptedRequests, result.rejectedQuestions],
    [[], [], []],
  )
  assert.ok(!w.calls.includes(MANAGER_METHOD.feedbackSubmit))
})

test('控制台通道：报告显式已阅只清未读徽标、不改变待处理，报告、请求和决策的追问独立保存，旧版本拒绝', async () => {
  const time = fakeClock()
  const [uiPort, corePort] = createPortPair()
  const server = serveChannel(corePort, createMockCore({ clock: time.clock, chunkMs: 0 }), {
    clock: time.clock,
  })
  const channel = connectChannel(uiPort)
  const replica = createReplica(channel)
  const stop = replica.start()
  try {
    await settle()
    await settle()
    replica.openManagerBoard('local', 'm1')
    await settle()
    const read = () =>
      replica.store.get<ManagerBoardTopicView>(keys.managerBoard('local', 'm1'))?.board
    assert.equal(read()?.posts?.find((p) => p.id === 'P-1')?.unread, true)
    const pendingBeforeRead = replica.store.get(keys.managersPending)
    await channel.command('managers.report.read', {
      deviceId: 'local',
      managerId: 'm1',
      id: 'P-1',
      revision: 1,
    })
    await settle()
    time.advance(20)
    await settle()
    assert.equal(replica.store.get<ManagerView>(keys.manager('local', 'm1'))?.pendingReports, 0)
    assert.equal(replica.store.get(keys.managersPending), pendingBeforeRead)
    for (const id of ['P-1', 'R-1', 'D-15'] as const) {
      const post = read()?.posts?.find((p) => p.id === id)
      assert.ok(post)
      const result = await channel.command('managers.post.question', {
        deviceId: 'local',
        managerId: 'm1',
        id,
        revision: post.revision,
        question: `问题 ${id}`,
        mode: 'manager',
      })
      assert.equal(result.post.discussion.messages.at(-1)?.question, `问题 ${id}`)
    }
    await assert.rejects(
      channel.command('managers.post.question', {
        deviceId: 'local',
        managerId: 'm1',
        id: 'P-1',
        revision: 999,
        question: '旧草稿',
        mode: 'manager',
      }),
    )
    assert.ok(read()?.relations?.some((r) => r.from.target === 'P-1' && r.to.target === 'I-2'))
  } finally {
    stop()
    channel.close()
    server()
  }
})

test('旧服务没有请求忽略能力时不能把理由偷偷发成普通回复', async () => {
  const world = serviceWorld({})
  await assert.rejects(
    world.service.feedback({
      managerId: 'm',
      answers: [],
      questions: [],
      requests: [
        { requestId: 'R-1', revision: 1, delivered: false, ignored: true, text: '不用做了' },
      ],
    }),
    /not supported|older/,
  )
  assert.ok(!world.calls.includes(MANAGER_METHOD.feedbackSubmit))
})

test('接班失败补救命令需要 resetTarget 能力；支持时透传 retryHandover 与 dismissHandover', async () => {
  const unsupported = serviceWorld(
    {},
    { feedback: true, posts: true, ignore: true, resetTarget: false },
  )
  await assert.rejects(unsupported.service.retryHandover('m1'), /not supported|older/)
  await assert.rejects(unsupported.service.dismissHandover('m1'), /not supported|older/)
  assert.ok(!unsupported.calls.includes(MANAGER_METHOD.resetRetryHandover))
  assert.ok(!unsupported.calls.includes(MANAGER_METHOD.resetDismissHandover))

  const { manager } = sample()
  const base = {
    ...manager,
    reset: {
      mode: 'replace' as const,
      current: 'fp',
      applied: 'fp',
      outdated: false,
      phase: 'ready' as const,
      error: 'handover failed',
      operation: {
        requestId: 'req-1',
        source: {
          threadId: 'old',
          harness: 'claude-code',
          model: 'm-old',
          effort: 'medium',
          permission: ':workspace',
        },
        target: { harness: 'codex', model: 'm-new', effort: 'high', permission: ':workspace' },
        expectedSettingsHash: 'hash',
        candidateThreadId: manager.threadId,
        committed: true,
        handover: 'failed' as const,
      },
    },
  }
  const supported = serviceWorld(
    {
      [MANAGER_METHOD.resetRetryHandover]: () => ({
        manager: {
          ...base,
          reset: {
            ...base.reset,
            error: undefined,
            operation: { ...base.reset.operation, handover: 'pending' },
          },
        },
      }),
      [MANAGER_METHOD.resetDismissHandover]: () => ({
        manager: {
          ...base,
          reset: {
            ...base.reset,
            error: undefined,
            operation: { ...base.reset.operation, handover: 'accepted' },
          },
        },
      }),
    },
    { feedback: true, posts: true, ignore: true, resetTarget: true },
  )
  const retried = await supported.service.retryHandover(manager.id)
  assert.equal(retried.manager.reset?.operation?.handover, 'pending')
  const dismissed = await supported.service.dismissHandover(manager.id)
  assert.equal(dismissed.manager.reset?.operation?.handover, 'accepted')
  assert.ok(supported.calls.includes(MANAGER_METHOD.resetRetryHandover))
  assert.ok(supported.calls.includes(MANAGER_METHOD.resetDismissHandover))
})
