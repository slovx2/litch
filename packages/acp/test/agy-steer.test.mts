import assert from 'node:assert/strict'
import { test } from 'node:test'
import { declarationFor } from '../src/declaration.mjs'
import { AcpServer } from '../src/server.mjs'
import { client, dispose, isolate, scene, text, violations } from './client.mjs'

async function setup(extra: Record<string, string> = {}) {
  const isolated = await isolate({ CHA_ACP_AGENT: 'agy', FAKE_ACP_STEER: '1', ...extra })
  isolated.env.CHA_AGY_CLI = isolated.env.CHA_ACP_CLI
  isolated.env.CHA_AGY_ARGS = isolated.env.CHA_ACP_ARGS
  const server = new AcpServer(isolated.home, isolated.env)
  const desktop = client(server)
  await desktop.call('initialize', { capabilities: { litchExtensions: ['threadCapabilities'] } })
  return { ...isolated, server, desktop }
}

test('只有 agy 声明插话；其他 ACP agent 仍不声明', () => {
  const agy = declarationFor('agy', null).features
  assert.equal(agy?.steer, true)
  assert.ok(agy?.steerInputTypes?.includes('text'))
  for (const id of ['acp', 'gemini', 'qwen'] as const)
    assert.equal(declarationFor(id, null).features?.steer, false)
})

test('agy 插话：同一回合多一条用户的话，前一条 prompt 的 end_turn 不收尾，按最后一条收尾', async () => {
  const s = await setup()
  const { desktop } = s
  try {
    const { thread } = await desktop.call('thread/start', { cwd: s.cwd })
    const { turn } = await desktop.call('turn/start', { threadId: thread.id, input: text('wait') })
    await desktop.until('item/agentMessage/delta', (p) => p.delta === '等着')
    const steer = {
      threadId: thread.id,
      expectedTurnId: turn.id,
      clientUserMessageId: 'steer-1',
      input: text('hello'),
    }
    assert.deepEqual(await desktop.call('turn/steer', steer), { turnId: turn.id })
    // 同一个标识再发：回原回合，不再交给 agent
    assert.deepEqual(await desktop.call('turn/steer', steer), { turnId: turn.id })
    const done = await desktop.until('turn/completed', (p) => p.turn.id === turn.id)
    assert.equal(done.turn.status, 'completed')
    const users = done.turn.items.filter((item: any) => item.type === 'userMessage')
    assert.equal(users.length, 2)
    assert.equal(users[1].clientId, 'steer-1')
    assert.equal(users[1].content[0].text, 'hello')
    const messages = done.turn.items.filter((item: any) => item.type === 'agentMessage')
    assert.equal(messages.at(-1).text, '你好，世界')
    // 插话之后的正文另起一段，排在插话后面
    const order = done.turn.items.map((item: any) => item.type)
    assert.ok(order.lastIndexOf('agentMessage') > order.lastIndexOf('userMessage'))
    const prompts = (await s.received()).filter((m) => m.method === 'session/prompt')
    assert.equal(prompts.length, 2)
    assert.equal(prompts[1].params.prompt[0].text, 'hello')
    // 回合已结束：再插话按回合不一致拒绝（核心据此对账，把消息退回待发）
    await assert.rejects(
      desktop.call('turn/steer', { ...steer, clientUserMessageId: 'steer-2' }),
      /指定回合与活动回合不一致/,
    )
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})

test('agy 插话后停止：按最后一条 prompt 收成打断', async () => {
  const s = await setup()
  const { desktop } = s
  try {
    const { thread } = await desktop.call('thread/start', { cwd: s.cwd })
    const { turn } = await desktop.call('turn/start', { threadId: thread.id, input: text('wait') })
    await desktop.until('item/agentMessage/delta', (p) => p.delta === '等着')
    await desktop.call('turn/steer', {
      threadId: thread.id,
      expectedTurnId: turn.id,
      input: text('wait'),
    })
    await desktop.call('turn/interrupt', { threadId: thread.id })
    const done = await desktop.until('turn/completed', (p) => p.turn.id === turn.id)
    assert.equal(done.turn.status, 'interrupted')
    assert.ok((await s.received()).some((m) => m.method === 'session/cancel'))
  } finally {
    await dispose(s)
  }
})

test('非 agy 的 ACP agent 收到插话：方法不存在', async () => {
  const s = await scene()
  try {
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const { turn } = await s.desktop.call('turn/start', {
      threadId: thread.id,
      input: text('wait'),
    })
    await s.desktop.until('item/agentMessage/delta', (p) => p.delta === '等着')
    await assert.rejects(
      s.desktop.call('turn/steer', {
        threadId: thread.id,
        expectedTurnId: turn.id,
        input: text('hello'),
      }),
      /不支持往进行中的回合里插话/,
    )
    await s.desktop.call('turn/interrupt', { threadId: thread.id })
  } finally {
    await dispose(s)
  }
})
