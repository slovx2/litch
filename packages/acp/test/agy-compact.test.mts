import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  IDLE_COMPACT_READ,
  MANAGER_IDLE_COMPACT_EXTENSION,
} from '../../protocol/src/manager-idle-compact.mjs'
import { declarationFor } from '../src/declaration.mjs'
import { AcpServer } from '../src/server.mjs'
import { client, dispose, isolate, scene, text, turn, violations } from './client.mjs'

// agy 的手动压缩（agy-compact.mts）：会话报的命令清单里有 compact 才声明、才接；回合里只有一个压缩条目，
// 交给 agy 的是一条“/compact”。假 agent 演 agy：不推正文，压完报一次占用（fake-agent.mts）。

const AGY_COMMANDS = JSON.stringify([
  { name: 'goal', description: 'Run until done.' },
  { name: 'compact', description: 'Compact the conversation now.' },
])

async function setup(extra: Record<string, string> = {}) {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    FAKE_ACP_COMMANDS: AGY_COMMANDS,
    ...extra,
  })
  isolated.env.CHA_AGY_CLI = isolated.env.CHA_ACP_CLI
  isolated.env.CHA_AGY_ARGS = isolated.env.CHA_ACP_ARGS
  const server = new AcpServer(isolated.home, isolated.env)
  const desktop = client(server)
  await desktop.call('initialize', { capabilities: { litchExtensions: ['threadCapabilities'] } })
  return { ...isolated, server, desktop }
}

const compactable = (thread: any): boolean => thread.litchCapabilities.features.compact

async function device(server: AcpServer) {
  const peer = client(server)
  await peer.call('initialize', {
    capabilities: { litchExtensions: [MANAGER_IDLE_COMPACT_EXTENSION] },
  })
  return peer
}

test('agy 自动压缩：独立授权握手、只读探测、原子核对、回合号与最新用量归属', async () => {
  const s = await setup({ FAKE_ACP_COMPACT_MS: '100' })
  try {
    const dev = await device(s.server)
    assert.ok((await dev.call('runtime/info')).extensions.includes(MANAGER_IDLE_COMPACT_EXTENSION))
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const threadId = thread.id
    const read = () => dev.call(IDLE_COMPACT_READ, { threadId })
    await assert.rejects(s.desktop.call(IDLE_COMPACT_READ, { threadId }), /未声明/)
    const seed = await turn(s, threadId, text('hello'))
    const before = await read()
    assert.deepEqual(before, {
      idle: true,
      lastTurnId: seed.id,
      lastTurnActivityAt: seed.completedAt * 1000,
      usageTurnId: seed.id,
      usedTokens: 1200,
      windowTokens: 200000,
    })
    const params = { threadId, litchIdleCompact: before }
    await assert.rejects(s.desktop.call('thread/compact/start', params), /未声明/)
    const noSample = await turn(s, threadId, text('request-usage-only'))
    assert.equal((await read()).usageTurnId, null)
    assert.equal((await read()).lastTurnId, noSample.id)
    await assert.rejects(dev.call('thread/compact/start', params), /状态已改变/)

    const latest = await turn(s, threadId, text('hello'))
    const snapshot = await read()
    assert.equal(snapshot.usageTurnId, latest.id)
    const reserved = 'codex-harness-adapter:00000000-0000-4000-8000-000000000001'
    const { turnId } = await dev.call('thread/compact/start', {
      threadId,
      litchIdleCompact: snapshot,
      litchIdleCompactTurnId: reserved,
    })
    assert.equal(turnId, reserved)
    assert.ok(
      !dev.notifications.some(
        (row) => row.method === 'turn/started' && row.params.turn.id === turnId,
      ),
    )
    assert.equal((await read()).idle, false)
    const done = await dev.until('turn/completed', (p) => p.turn.id === turnId)
    assert.equal(done.turn.status, 'completed')
    assert.deepEqual(await read(), { ...snapshot, usageTurnId: turnId, usedTokens: 300 })
    assert.equal(
      (await s.received()).filter(
        (m) => m.method === 'session/prompt' && m.params.prompt[0].text === '/compact',
      ).length,
      1,
    )
  } finally {
    await dispose(s)
  }
})

test('agy 自动压缩：后台任务在跑和结果待投都不压；压后没有新快照就没有用量', async () => {
  const s = await setup({ FAKE_ACP_COMPACT_RESULT: 'no-usage' })
  try {
    const dev = await device(s.server)
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const threadId = thread.id
    await turn(s, threadId, text('hello'))
    const read = () => dev.call(IDLE_COMPACT_READ, { threadId })
    const before = await read()
    const shell = s.server.shells?.start(threadId, { command: 'sleep 0.4' }, s.cwd)
    assert.ok(shell)
    assert.equal((await read()).idle, false)
    await assert.rejects(
      dev.call('thread/compact/start', { threadId, litchIdleCompact: before }),
      /状态已改变/,
    )
    for (let i = 0; i < 100 && shell.status === 'running'; i++) await sleep(10)
    assert.equal(shell.status, 'completed')
    assert.equal((await read()).idle, false, '完成还未交付')
    assert.equal(s.server.shells?.cancelWake(threadId, shell.id), true)
    const { turnId } = await dev.call('thread/compact/start', {
      threadId,
      litchIdleCompact: before,
    })
    const done = await dev.until('turn/completed', (p) => p.turn.id === turnId)
    assert.equal(done.turn.status, 'completed')
    assert.deepEqual(await read(), {
      ...before,
      usageTurnId: null,
      usedTokens: null,
      windowTokens: null,
    })
  } finally {
    await dispose(s)
  }
})

test('agy 自动压缩：普通正文和 end_turn 不能冒充压缩完成', async () => {
  const s = await setup({ FAKE_ACP_COMPACT_RESULT: 'error' })
  try {
    const dev = await device(s.server)
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    await turn(s, thread.id, text('hello'))
    const litchIdleCompact = await dev.call(IDLE_COMPACT_READ, { threadId: thread.id })
    const { turnId } = await dev.call('thread/compact/start', {
      threadId: thread.id,
      litchIdleCompact,
    })
    const done = await dev.until('turn/completed', (p) => p.turn.id === turnId)
    assert.equal(done.turn.status, 'failed')
    assert.equal((await turn(s, thread.id, text('hello'))).status, 'completed')
  } finally {
    await dispose(s)
  }
})

test('只有 agy 且命令清单里有 compact 时声明压缩；别的 ACP agent 不声明', () => {
  const commands = JSON.parse(AGY_COMMANDS)
  assert.equal(declarationFor('agy', null).features?.compact, false)
  assert.equal(
    declarationFor('agy', null, { configOptions: null, models: null, modes: null, commands })
      .features?.compact,
    true,
  )
  for (const id of ['acp', 'gemini', 'qwen'] as const)
    assert.equal(
      declarationFor(id, null, { configOptions: null, models: null, modes: null, commands })
        .features?.compact,
      false,
    )
})

test('agy 压缩：命令清单到了才声明；回合里只有压缩条目，交给 agy 的是“/compact”，占用按压完报的', async () => {
  const s = await setup()
  const { desktop } = s
  try {
    const { thread } = await desktop.call('thread/start', { cwd: s.cwd })
    // 命令清单在建会话的应答之后才到：到了之后会话能力跟着更新
    const updated = await desktop.until(
      'thread/settings/updated',
      (p) => p.threadId === thread.id && compactable(p.threadSettings.thread),
    )
    assert.ok(updated)
    // agy 的 /compact 接在 Litch 的压缩上，不再当技能列
    const skills = await desktop.call('skills/list', { cwds: [s.cwd] })
    assert.deepEqual(
      skills.data[0].skills.map((skill: any) => skill.name),
      ['goal'],
    )
    // 还没说过话：agy 会把“/compact”当普通的话，不压
    await assert.rejects(
      desktop.call('thread/compact/start', { threadId: thread.id }),
      (error: any) => error.code === -32600,
    )
    assert.equal((await turn(s, thread.id, text('hello'))).status, 'completed')
    const before = desktop.notifications.length
    assert.deepEqual(await desktop.call('thread/compact/start', { threadId: thread.id }), {})
    const { turnId } = await desktop.until(
      'item/started',
      (p) => p.item.type === 'contextCompaction',
    )
    const done = await desktop.until('turn/completed', (p) => p.turn.id === turnId)
    assert.equal(done.turn.status, 'completed')
    assert.deepEqual(
      done.turn.items.map((item: any) => item.type),
      ['contextCompaction'],
    )
    const seen = desktop.notifications.slice(before)
    const compaction = done.turn.items[0]
    for (const method of ['item/started', 'item/completed'])
      assert.ok(
        seen.some((n) => n.method === method && n.params.item?.id === compaction.id),
        method,
      )
    // 占用是压完 agy 报的那一次，不是写摘要那次请求的
    const usage = seen.filter((n) => n.method === 'thread/tokenUsage/updated').at(-1)
    assert.equal(usage.params.tokenUsage.last.totalTokens, 300)
    const prompts = (await s.received()).filter((m) => m.method === 'session/prompt')
    assert.deepEqual(prompts.at(-1).params.prompt, [{ type: 'text', text: '/compact' }])
    // 压缩回合在历史里照样在，下一回合照常
    const read = await desktop.call('thread/read', { threadId: thread.id, includeTurns: true })
    assert.equal(read.thread.turns.at(-1).items[0].type, 'contextCompaction')
    assert.equal((await turn(s, thread.id, text('hello'))).status, 'completed')
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})

test('agy 压缩进行中：插话按回合不一致拒绝；停止后收成打断、压缩条目不完成', async () => {
  const s = await setup({ FAKE_ACP_STEER: '1', FAKE_ACP_COMPACT_MS: '5000' })
  const { desktop } = s
  try {
    const { thread } = await desktop.call('thread/start', { cwd: s.cwd })
    assert.equal((await turn(s, thread.id, text('hello'))).status, 'completed')
    await desktop.call('thread/compact/start', { threadId: thread.id })
    const { turnId } = await desktop.until(
      'item/started',
      (p) => p.item.type === 'contextCompaction',
    )
    // 等“/compact”交出去再插
    for (let i = 0; i < 100; i++) {
      const prompts = (await s.received()).filter((m) => m.method === 'session/prompt')
      if (prompts.at(-1)?.params.prompt[0]?.text === '/compact') break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    await assert.rejects(
      desktop.call('turn/steer', {
        threadId: thread.id,
        expectedTurnId: turnId,
        input: text('插话'),
      }),
      /正在压缩上下文/,
    )
    await assert.rejects(
      desktop.call('turn/start', { threadId: thread.id, input: text('hello') }),
      (error: any) => error.code === -32009,
    )
    await desktop.call('turn/interrupt', { threadId: thread.id })
    const done = await desktop.until('turn/completed', (p) => p.turn.id === turnId)
    assert.equal(done.turn.status, 'interrupted')
    assert.ok(
      !desktop.notifications.some(
        (n) => n.method === 'item/completed' && n.params.item?.type === 'contextCompaction',
      ),
    )
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})

test('旧版 agy（命令清单里没有 compact）与别的 ACP agent：不声明，调了答 -32601，不交给 agent', async () => {
  for (const s of [await setup({ FAKE_ACP_COMMANDS: '[{"name":"goal"}]' }), await scene()]) {
    try {
      const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
      const done = await turn(s, thread.id, text('hello'))
      assert.equal(done.status, 'completed')
      const read = await s.desktop.call('thread/read', { threadId: thread.id })
      assert.equal(read.thread.litchCapabilities?.features.compact ?? false, false)
      const dev = await device(s.server)
      await assert.rejects(dev.call(IDLE_COMPACT_READ, { threadId: thread.id }), /未声明/)
      await assert.rejects(
        s.desktop.call('thread/compact/start', { threadId: thread.id }),
        (error: any) => error.code === -32601,
      )
      const prompts = (await s.received()).filter((m) => m.method === 'session/prompt')
      assert.equal(prompts.length, 1)
    } finally {
      await dispose(s)
    }
  }
})
