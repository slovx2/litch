import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate, setTimeout as sleep } from 'node:timers/promises'
import {
  AGY_BACKGROUND_LIMIT_MS,
  AGY_RESULT_WATCH_PREFIX,
  AgyBackgroundWatch,
  agyNeedsReadback,
  newAgyBackgroundUpdates,
} from '../src/agy-background.mjs'
import type { AgentCapabilities } from '../src/declaration.mjs'
import { runtimeInfo } from '../src/versions.mjs'
import { client, dispose, FAKE_AGENT, scene, turn, text as userText } from './client.mjs'

test('只有 1.5.15 之前的 agy 回读：新版在 prompt 内送达子结果，报不出版本按新版', () => {
  for (const version of ['1.5.2', '1.5.14', '1.4.12', '0.9.0'])
    assert.equal(agyNeedsReadback(version), true)
  for (const version of ['1.5.15', '1.5.22', '1.6.0', '2.0.0', null, undefined, '', 'dev'])
    assert.equal(agyNeedsReadback(version), false)
})

const invoke = {
  sessionUpdate: 'tool_call',
  toolCallId: 'invoke-1',
  name: 'invoke_subagent',
  status: 'completed',
}
const text = (value: string) => ({
  sessionUpdate: 'agent_message_chunk',
  content: { type: 'text', text: value },
})

test('agy 回放按原生工具 ID 定位，只追加新父回答；分块差异不重画历史', () => {
  const before = [invoke, text('已'), text('开始')]
  assert.deepEqual(
    newAgyBackgroundUpdates(
      before,
      [text('旧回合'), invoke, text('已开始结果来了')],
      invoke.toolCallId,
    ),
    [text('结果来了')],
  )
  assert.deepEqual(newAgyBackgroundUpdates(before, [invoke, text('已开始')], invoke.toolCallId), [])
  assert.deepEqual(
    newAgyBackgroundUpdates(before, [invoke, text('其他内容')], invoke.toolCallId),
    [],
  )
  assert.deepEqual(newAgyBackgroundUpdates(before, [text('结果来了')], invoke.toolCallId), [])
  const tool = { sessionUpdate: 'tool_call', toolCallId: 'read-result', status: 'completed' }
  assert.deepEqual(
    newAgyBackgroundUpdates(before, [invoke, text('已开始'), tool], invoke.toolCallId),
    [],
  )
  assert.deepEqual(
    newAgyBackgroundUpdates(
      before,
      [invoke, text('已开始'), tool, text('好了')],
      invoke.toolCallId,
    ),
    [tool, text('好了')],
  )
})

test('agy 历史可包含未完成正文；后续快照只提取新增长的后半句', () => {
  const before = [invoke, text('已开始')]
  const partial = [invoke, text('已开始前半句')]
  const final = [invoke, text('已开始前半句后半句')]
  assert.deepEqual(newAgyBackgroundUpdates(before, partial, invoke.toolCallId), [text('前半句')])
  assert.deepEqual(newAgyBackgroundUpdates(partial, final, invoke.toolCallId), [text('后半句')])
})

function fixture() {
  let reads = 0
  let expired = 0
  let allowed = true
  let replay: () => Promise<any[] | null> = async () => [invoke, text('已开始')]
  const appended: any[][] = []
  const watch = new AgyBackgroundWatch({
    allowed: () => allowed,
    replay: async () => {
      reads++
      return replay()
    },
    append: (_id, updates) => appended.push(updates),
    changed() {},
    expired: () => {
      expired++
    },
  })
  return {
    watch,
    appended,
    get reads() {
      return reads
    },
    get expired() {
      return expired
    },
    allow: (value: boolean) => {
      allowed = value
    },
    replay: (value: () => Promise<any[] | null>) => {
      replay = value
    },
    start() {
      watch.observe('s', invoke)
      watch.observe('s', text('已开始'))
      watch.start('s', 't')
    },
  }
}

test('只观察到派发后才回读，3/5/10/20/30 秒退避；有内容后保持检查且不重复追加', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const f = fixture()
  f.watch.start('s', 't')
  assert.equal(f.watch.tasks('s').length, 0)
  f.start()
  assert.equal(f.watch.tasks('s')[0]?.kind, 'monitor')
  assert.equal(f.watch.tasks('s')[0]?.title, '子智能体可能仍在运行')
  for (const delay of [3000, 5000, 10000, 20000, 30000]) {
    const before = f.reads
    t.mock.timers.tick(delay - 1)
    await setImmediate()
    assert.equal(f.reads, before)
    t.mock.timers.tick(1)
    await setImmediate()
    assert.equal(f.reads, before + 1)
  }
  f.replay(async () => [invoke, text('已开始好了')])
  t.mock.timers.tick(30000)
  await setImmediate()
  assert.deepEqual(f.appended, [[text('好了')]])
  assert.equal(f.watch.tasks('s').length, 1)
  t.mock.timers.tick(30000)
  await setImmediate()
  assert.deepEqual(f.appended, [[text('好了')]])
  t.mock.timers.tick(AGY_BACKGROUND_LIMIT_MS)
  await setImmediate()
  assert.equal(f.watch.tasks('s').length, 0)
  assert.equal(f.expired, 0)
})

for (const received of [false, true])
  test(`十分钟最多检查次数：收到内容=${received}，静默一分钟后降为每60秒`, async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
    const f = fixture()
    if (received) f.replay(async () => [invoke, text('已开始结果')])
    f.start()
    for (let second = 0; second < 600; second++) {
      t.mock.timers.tick(1000)
      await setImmediate()
    }
    assert.equal(f.reads, received ? 13 : 22)
    assert.equal(f.expired, received ? 0 : 1)
    assert.equal(f.watch.tasks('s').length, 0)
  })

test('回放出现下一条用户消息是明确边界，不把后续会话内容混进来', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const f = fixture()
  f.replay(async () => [
    invoke,
    text('已开始结果'),
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '下一句' } },
    text('别的回答'),
  ])
  f.start()
  t.mock.timers.tick(3000)
  await setImmediate()
  assert.deepEqual(f.appended, [[text('结果')]])
  assert.equal(f.watch.tasks('s').length, 0)
})

test('用户新消息/关闭/归档/断线取消在途结果；超时只撤监视器并提示', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const f = fixture()
  let release: (value: any[]) => void = () => {}
  f.replay(
    () =>
      new Promise((resolve) => {
        release = resolve
      }),
  )
  f.start()
  t.mock.timers.tick(3000)
  f.watch.stop('s')
  release([invoke, text('已开始迟到')])
  await setImmediate()
  assert.deepEqual(f.appended, [])
  assert.equal(f.watch.tasks('s').length, 0)
  f.start()
  t.mock.timers.tick(AGY_BACKGROUND_LIMIT_MS)
  await setImmediate()
  assert.equal(f.expired, 1)
  assert.equal(f.watch.tasks('s').length, 0)
  release([invoke, text('已开始超时后')])
  await setImmediate()
  assert.deepEqual(f.appended, [])
  f.start()
  f.allow(false)
  t.mock.timers.tick(3000)
  await setImmediate()
  assert.equal(f.watch.tasks('s').length, 0)
  f.watch.close()
})

test('回放超限或不支持 load 时停止，不反复回读大历史', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const f = fixture()
  f.replay(async () => null)
  f.start()
  t.mock.timers.tick(3000)
  await setImmediate()
  assert.equal(f.expired, 1)
  assert.equal(f.watch.tasks('s').length, 0)
})

test('stopTask 按会话与看护 ID 精确停止；失效/错会话不误停，回读未返回期间停止后晚返不追加不续跑', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  let changedCalls: string[] = []
  const appended: Array<{ id: string; updates: any[] }> = []
  const expired: string[] = []
  const releases = new Map<string, (value: any[] | null) => void>()
  const watch = new AgyBackgroundWatch({
    allowed: () => true,
    replay: (id) =>
      new Promise((resolve) => {
        releases.set(id, resolve)
      }),
    append: (id, updates) => appended.push({ id, updates }),
    changed: (id) => changedCalls.push(id),
    expired: (id) => expired.push(id),
  })
  const startWatch = (id: string, turnId: string) => {
    watch.observe(id, invoke)
    watch.observe(id, text('已开始'))
    watch.start(id, turnId)
  }
  startWatch('s1', 'turn-1')
  startWatch('s2', 'turn-1')
  const taskId = `${AGY_RESULT_WATCH_PREFIX}turn-1`
  assert.equal(watch.terminals('s1', '/work')[0]?.processId, taskId)
  assert.equal(watch.terminals('s1', '/work')[0]?.cwd, '/work')
  // 错 ID、错会话不误停
  assert.equal(watch.stopTask('s1', `${AGY_RESULT_WATCH_PREFIX}turn-old`), false)
  assert.equal(watch.stopTask('s3', taskId), false)
  assert.equal(watch.tasks('s1').length, 1)
  assert.equal(watch.tasks('s2').length, 1)

  // 触发 s1 与 s2 的首次回读，保持在途未返回
  t.mock.timers.tick(3000)
  await setImmediate()
  assert.ok(releases.has('s1'))
  assert.ok(releases.has('s2'))

  // 在回读未返回期间精确停止 s1 的看护
  changedCalls = []
  assert.equal(watch.stopTask('s1', taskId), true)
  assert.equal(watch.stopTask('s1', taskId), false, '重复停止不二次触发')
  assert.deepEqual(changedCalls, ['s1'])
  assert.equal(watch.tasks('s1').length, 0)
  assert.equal(watch.terminals('s1').length, 0)
  assert.equal(watch.tasks('s2').length, 1, '另一会话看护不受影响')

  // s1 晚返带新正文也不追加、不提示过期、不继续调度；s2 正常追加
  releases.get('s1')?.([invoke, text('已开始迟到结果')])
  releases.get('s2')?.([invoke, text('已开始正常结果')])
  await setImmediate()
  assert.deepEqual(appended, [{ id: 's2', updates: [text('正常结果')] }])
  assert.deepEqual(expired, [])

  // 推进超 10 分钟：s1 已彻底停止不会再触发过期或回读
  t.mock.timers.tick(AGY_BACKGROUND_LIMIT_MS + 10_000)
  await setImmediate()
  assert.deepEqual(expired, [])
  assert.equal(watch.tasks('s2').length, 0)
  watch.close()
})

test('versions.runtimeInfo：旧版 agy 关闭后台 shell 时仍声明 stopBackground，新版关闭时不虚报', () => {
  const capsOf = (version: string): AgentCapabilities => ({
    protocolVersion: 1,
    loadSession: true,
    list: false,
    fork: false,
    resume: true,
    close: true,
    delete: false,
    title: false,
    archive: false,
    additionalDirectories: false,
    logout: false,
    audio: false,
    mcpHttp: false,
    mcpSse: false,
    image: false,
    embeddedContext: false,
    systemPromptAppend: false,
    authMethods: [],
    agentInfo: { name: 'agy', title: null, version },
  })
  assert.equal(runtimeInfo('agy', capsOf('1.5.2'), false).features?.stopBackground, true)
  assert.equal(runtimeInfo('agy', capsOf('1.5.30'), false).features?.stopBackground, undefined)
  assert.equal(runtimeInfo('agy', capsOf('1.5.30'), true).features?.stopBackground, true)
  assert.equal(runtimeInfo('acp', capsOf('1.5.2'), false).features?.stopBackground, undefined)
})

const CAPS_OLD_AGY = JSON.stringify({
  loadSession: true,
  sessionCapabilities: { resume: {}, close: {} },
})

async function agyBackgroundScene(extra: Record<string, string> = {}) {
  return scene({
    CHA_ACP_AGENT: 'agy',
    CHA_AGY_CLI: process.execPath,
    CHA_AGY_ARGS: `"${FAKE_AGENT}"`,
    FAKE_ACP_CAPS: CAPS_OLD_AGY,
    ...extra,
  })
}

test('agy：thread/backgroundTerminals 列出并精确停止 agy-result-watch（不发 session/cancel、不影响 shell 与他会话、未声明连接不可见）', async () => {
  const s = await agyBackgroundScene({ CHA_BACKGROUND_SHELL: '1' })
  try {
    const litch = client(s.server)
    await litch.call('initialize', {
      clientInfo: { name: 'litch', version: '0' },
      capabilities: { litchExtensions: ['backgroundTasks', 'threadCapabilities'] },
    })
    const info = await litch.call('runtime/info', {})
    assert.equal(info.features.stopBackground, true)

    const { thread: t1 } = await litch.call('thread/start', {
      cwd: s.cwd,
      permissions: ':danger-full-access',
    })
    // 会话级 litchCapabilities 必须同样携带 stopBackground，避免覆盖 harness 级能力导致双端按钮不可达
    assert.equal(t1.litchCapabilities?.features?.stopBackground, true)
    const { thread: t2 } = await litch.call('thread/start', {
      cwd: s.cwd,
      permissions: ':danger-full-access',
    })
    await s.desktop.call('thread/resume', { threadId: t1.id })

    // 在 t1 和 t2 上各挂一个 agy-result-watch 看护，并在 t1 上另起一个 litch_shell
    s.server.agyBackground?.observe(t1.id, invoke)
    s.server.agyBackground?.observe(t1.id, text('已开始'))
    s.server.agyBackground?.start(t1.id, 'turn-watch-1')
    s.server.agyBackground?.observe(t2.id, invoke)
    s.server.agyBackground?.observe(t2.id, text('已开始'))
    s.server.agyBackground?.start(t2.id, 'turn-watch-2')
    const shell1 = s.server.shells?.start(
      t1.id,
      { command: 'sleep 0.6; printf shell-still-wakes', title: '并行命令', wakeOnExit: true },
      s.cwd,
    )
    assert.ok(shell1)
    assert.equal(s.server.accountBusy(), true)

    const watchId1 = `${AGY_RESULT_WATCH_PREFIX}turn-watch-1`
    // 声明了 backgroundTasks 的连接能看到 shell 与看护；未声明连接只看到 shell
    const listedLitch = await litch.call('thread/backgroundTerminals/list', { threadId: t1.id })
    assert.deepEqual(
      listedLitch.data.map((entry: any) => entry.processId),
      [shell1.id, watchId1],
    )
    const listedPlain = await s.desktop.call('thread/backgroundTerminals/list', { threadId: t1.id })
    assert.deepEqual(
      listedPlain.data.map((entry: any) => entry.processId),
      [shell1.id],
    )
    // 未声明连接不能通过 terminate 停掉 Litch 看护
    assert.deepEqual(
      await s.desktop.call('thread/backgroundTerminals/terminate', {
        threadId: t1.id,
        processId: watchId1,
      }),
      { terminated: false },
    )
    assert.equal(s.server.agyBackground?.tasks(t1.id).length, 1)

    // 错 ID、错会话不会误停
    assert.deepEqual(
      await litch.call('thread/backgroundTerminals/terminate', {
        threadId: t1.id,
        processId: `${AGY_RESULT_WATCH_PREFIX}turn-watch-2`,
      }),
      { terminated: false },
    )
    assert.equal(s.server.agyBackground?.tasks(t1.id).length, 1)
    assert.equal(s.server.agyBackground?.tasks(t2.id).length, 1)

    // 精确停止 t1 的看护：不发 session/cancel，t1 的 shell 照常跑完唤醒，t2 的看护照常保留
    const stopped = await litch.call('thread/backgroundTerminals/terminate', {
      threadId: t1.id,
      processId: watchId1,
    })
    assert.deepEqual(stopped, { terminated: true })
    assert.equal(s.server.agyBackground?.tasks(t1.id).length, 0)
    assert.equal(s.server.agyBackground?.tasks(t2.id).length, 1)
    assert.equal(
      (await s.received()).some((m: any) => m.method === 'session/cancel'),
      false,
      '停止看护不能伪装成取消回合',
    )
    const wakeTurn = (
      await litch.until(
        'turn/completed',
        (p) => p.threadId === t1.id && p.turn?.litchOrigin === 'backgroundTask',
      )
    ).turn
    assert.match(
      wakeTurn.items.find((item: any) => item.type === 'agentMessage')?.text ?? '',
      /shell-still-wakes/,
    )

    // 再停掉 t2 的看护，确认 accountBusy 解除
    assert.deepEqual(
      await litch.call('thread/backgroundTerminals/terminate', {
        threadId: t2.id,
        processId: `${AGY_RESULT_WATCH_PREFIX}turn-watch-2`,
      }),
      { terminated: true },
    )
    assert.equal(s.server.accountBusy(), false)
  } finally {
    await dispose(s)
  }
})

test('agy：原会话重开且无前台回合时可精确停止单个 litch_shell 看护（不唤醒，另一后台任务照常唤醒）', async () => {
  const s = await agyBackgroundScene({ CHA_BACKGROUND_SHELL: '1' })
  try {
    const peer1 = client(s.server)
    await peer1.call('initialize', {
      clientInfo: { name: 'litch', version: '0' },
      capabilities: { litchExtensions: ['backgroundTasks'] },
    })
    const { thread } = await peer1.call('thread/start', {
      cwd: s.cwd,
      permissions: ':danger-full-access',
    })
    await turn(s, thread.id, userText('先完成一轮'))
    const watchShell = s.server.shells?.start(
      thread.id,
      { command: 'sleep 30', title: '定时看护', wakeOnExit: true, purpose: 'watch job' },
      s.cwd,
    )
    const otherShell = s.server.shells?.start(
      thread.id,
      { command: 'sleep 0.7; printf other-ok', title: '其他任务', wakeOnExit: true },
      s.cwd,
    )
    assert.ok(watchShell && otherShell)

    // 模拟原会话退订并重新打开（无前台回合）
    await peer1.call('thread/unsubscribe', { threadId: thread.id })
    const peer2 = client(s.server)
    await peer2.call('initialize', {
      clientInfo: { name: 'litch', version: '0' },
      capabilities: { litchExtensions: ['backgroundTasks'] },
    })
    const resumed = await peer2.call('thread/resume', { threadId: thread.id })
    assert.equal(resumed.thread.litchBackground.wakesOnFinish, true)
    assert.deepEqual(
      resumed.thread.litchBackground.tasks.map((task: any) => [task.id, task.status]),
      [
        [watchShell.id, 'running'],
        [otherShell.id, 'running'],
      ],
    )

    // 精确停止 watchShell：不再唤醒，otherShell 照常完成并唤醒
    const listed = await peer2.call('thread/backgroundTerminals/list', { threadId: thread.id })
    assert.equal(listed.data.length, 2)
    assert.deepEqual(
      await peer2.call('thread/backgroundTerminals/terminate', {
        threadId: thread.id,
        processId: watchShell.id,
      }),
      { terminated: true },
    )
    await peer2.until(
      'litch/thread/background/changed',
      (p) =>
        p.threadId === thread.id &&
        p.tasks.some((task: any) => task.id === watchShell.id && task.status === 'stopped'),
    )
    const wake = (
      await peer2.until(
        'turn/completed',
        (p) => p.threadId === thread.id && p.turn?.litchOrigin === 'backgroundTask',
      )
    ).turn
    const reply = wake.items.find((item: any) => item.type === 'agentMessage')?.text ?? ''
    assert.match(reply, /other-ok/)
    assert.doesNotMatch(reply, /<litch-background-event>[\s\S]*定时看护/)
    await sleep(400)
    const wakes = peer2.notifications.filter(
      (n: any) => n.method === 'turn/completed' && n.params.turn?.litchOrigin === 'backgroundTask',
    )
    assert.equal(wakes.length, 1)
    assert.equal(s.server.accountBusy(), false)
  } finally {
    await dispose(s)
  }
})
