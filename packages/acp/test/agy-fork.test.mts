import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyFork } from '../src/fork.mjs'
import { Projection } from '../src/projection.mjs'
import { AcpServer } from '../src/server.mjs'
import { client, dispose, isolate, type Scene, text, turn, violations } from './client.mjs'

async function open(s: Awaited<ReturnType<typeof isolate>>) {
  const server = new AcpServer(s.home, s.env)
  const desktop = client(server)
  await desktop.call('initialize', { capabilities: { litchExtensions: ['threadCapabilities'] } })
  return { ...s, server, desktop }
}

async function setup(extra: Record<string, string> = {}) {
  const s = await isolate({
    CHA_ACP_AGENT: 'agy',
    FAKE_ACP_AGY_FORK: 'honor',
    FAKE_ACP_BUILD: '1.5.30',
    ...extra,
  })
  s.env.CHA_AGY_CLI = s.env.CHA_ACP_CLI
  s.env.CHA_AGY_ARGS = s.env.CHA_ACP_ARGS
  return open(s)
}

const forks = async (s: Scene) => (await s.received()).filter((m) => m.method === 'session/fork')

test('agy 回放的回合数相同但思考消息号不同，不能当成有效分叉', () => {
  const replay = (messageId: string) => {
    const projection = new Projection({
      id: 'session',
      cwd: '/',
      name: null,
      preview: '',
      createdAt: 0,
      updatedAt: 0,
      forkedFromId: null,
      ephemeral: false,
    })
    projection.server = 'agy'
    projection.startReplay()
    projection.update(
      { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '用户' } },
      () => {},
    )
    projection.update(
      { sessionUpdate: 'agent_thought_chunk', messageId, content: { type: 'text', text: '思考' } },
      () => {},
    )
    projection.endReplay()
    return projection
  }
  const source = replay('step-3')
  assert.throws(() => verifyFork(source, source.turns, replay('step-5')), /回放与指定位置不符/)
})

test('agy 缺少有效锚点、冲突位置或回合内分叉：请求不能退化成整份复制', async () => {
  const s = await setup()
  try {
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const threadId = thread.id
    const first = await turn(s, threadId, text('missing-anchor'))
    const second = await turn(s, threadId, text('second'))
    for (const where of [
      { beforeTurnId: first.id },
      { lastTurnId: first.id },
      { beforeTurnId: second.id },
      { lastTurnId: 'unknown' },
      { lastTurnId: second.id, beforeTurnId: second.id },
      { beforeTurnId: second.id, beforeItemId: 'item' },
    ])
      await assert.rejects(s.desktop.call('thread/fork', { threadId, ...where }), { code: -32602 })
    assert.equal((await forks(s)).length, 0)
  } finally {
    await dispose(s)
  }
})

test('agy 旧版本、未知版本或不能回放：不声明按位置分叉，仍可无位置分叉', async () => {
  for (const extra of [
    { FAKE_ACP_BUILD: '1.5.29' },
    { FAKE_ACP_BUILD: 'unknown' },
    { FAKE_ACP_CAPS: JSON.stringify({ sessionCapabilities: { fork: {} } }) },
  ]) {
    const s = await setup(extra)
    try {
      assert.equal((await s.desktop.call('runtime/info')).features.fork, false)
      const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
      assert.equal(thread.litchCapabilities.features.fork, false)
      const threadId = thread.id
      const first = await turn(s, threadId, text('first'))
      await turn(s, threadId, text('second'))
      await assert.rejects(s.desktop.call('thread/fork', { threadId, lastTurnId: first.id }), {
        code: -32004,
      })
      assert.equal((await forks(s)).length, 0)
      assert.equal((await s.desktop.call('thread/fork', { threadId })).thread.turns.length, 2)
    } finally {
      await dispose(s)
    }
  }
})

test('agy 按回合分叉：重启后仍按原生锚点截断，保留回合号、计划与来历，可再次分叉', async () => {
  let s = await setup()
  try {
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const threadId = thread.id
    assert.equal(thread.litchCapabilities.features.fork, true)
    const first = await turn(s, threadId, text('first'))
    const second = await turn(s, threadId, text('hello retained'))
    const third = await turn(s, threadId, text('hello excluded'))
    const source = await s.server.load(threadId)
    source.projection.origins.set(second.id, 'backgroundTask')
    source.projection.origins.set(third.id, 'backgroundTask')
    s.server.saveTurns(source)
    await s.server.close()
    s = await open(s)
    const fork = await s.desktop.call('thread/fork', {
      threadId,
      beforeTurnId: third.id,
      excludeTurns: true,
    })
    assert.deepEqual(fork.thread.turns, [])
    assert.equal(fork.thread.forkedFromId, threadId)
    assert.equal((await forks(s))[0].params._meta.jetbrains.air.fork.messageId, 'step-3')
    const id = fork.thread.id
    const { store } = s.server
    for (const scope of ['turnOrigins', 'turnPlans'])
      assert.deepEqual(Object.keys(store.getMeta(scope, id)), [second.id])
    assert.deepEqual(store.getMeta('forkAnchors', id), {
      [first.id]: 'step-1',
      [second.id]: 'step-3',
    })
    assert.equal(store.getMeta('turns', threadId).length, 3)
    await s.server.close()
    s = await open(s)
    const resumed = await s.desktop.call('thread/resume', { threadId: id })
    assert.deepEqual(
      resumed.thread.turns.map((t: any) => t.id),
      [first.id, second.id],
    )
    const plan = await s.desktop.until('turn/plan/updated', (p) => p.threadId === id)
    assert.equal(plan.turnId, second.id)
    assert.equal(plan.plan[0].step, '打招呼')
    const next = await s.desktop.call('thread/fork', { threadId: id, lastTurnId: first.id })
    assert.deepEqual(
      next.thread.turns.map((t: any) => t.id),
      [first.id],
    )
    assert.equal((await forks(s))[1].params._meta.jetbrains.air.fork.messageId, 'step-1')
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})

test('agy 静默忽略位置：拒绝整份回放，重启后也不在列表或读取中暴露副本', async () => {
  let s = await setup({ FAKE_ACP_AGY_FORK: 'ignore' })
  try {
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const threadId = thread.id
    const first = await turn(s, threadId, text('first'))
    await turn(s, threadId, text('secret'))
    await assert.rejects(
      s.desktop.call('thread/fork', { threadId, lastTurnId: first.id }),
      /回放与指定位置不符/,
    )
    assert.equal((await forks(s))[0].params._meta.jetbrains.air.fork.messageId, 'step-1')
    const id = (await s.received()).find((m) => m.method === 'session/load').params.sessionId
    assert.notEqual(id, threadId)
    assert.equal(s.server.record(id), null)
    assert.equal(
      s.desktop.notifications.some(
        (n) => n.method === 'thread/started' && n.params.thread.id === id,
      ),
      false,
    )
    await s.server.close()
    s = await open(s)
    const list = await s.desktop.call('thread/list')
    assert.deepEqual(
      list.data.map((t: any) => t.id),
      [threadId],
    )
    await assert.rejects(s.desktop.call('thread/read', { threadId: id }))
  } finally {
    await dispose(s)
  }
})
