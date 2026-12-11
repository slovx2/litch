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

test('agy 插话后遇上游模型报错且第二条 prompt 永不返回：短超时主动取消、收尾 failed 并回收进程', async () => {
  const s = await setup({ CHA_AGY_ERROR_GRACE_MS: '200' })
  const { desktop } = s
  try {
    const { thread } = await desktop.call('thread/start', { cwd: s.cwd })
    const original = s.server.runtime.current()
    assert.ok(original)
    const { turn } = await desktop.call('turn/start', { threadId: thread.id, input: text('wait') })
    await desktop.until('item/agentMessage/delta', (p) => p.delta === '等着')
    await desktop.call('turn/steer', {
      threadId: thread.id,
      expectedTurnId: turn.id,
      input: text('fixture-error-hang'),
    })
    const done = await desktop.until('turn/completed', (p) => p.turn.id === turn.id)
    assert.equal(done.turn.status, 'failed')
    assert.match(
      done.turn.error?.message ?? '',
      /400 INVALID_ARGUMENT: Request contains an invalid argument\./,
    )
    assert.doesNotMatch(done.turn.error?.message ?? '', /AIza-secret-hang/)
    assert.ok(
      !done.turn.items.some((item: any) => item.type === 'agentMessage' && /⚠/.test(item.text)),
      '错误帧不应写进正文',
    )
    assert.ok(
      (await s.received()).some((m) => m.method === 'session/cancel'),
      '超时后应主动发送 session/cancel',
    )
    // 下一回合应换用全新 agy 进程并回收旧进程
    const next = await desktop.call('turn/start', { threadId: thread.id, input: text('hello') })
    const recovered = await desktop.until('turn/completed', (p) => p.turn.id === next.turn.id)
    assert.equal(recovered.turn.status, 'completed')
    assert.notEqual(s.server.runtime.current(), original)
    assert.ok(
      original.child.exitCode !== null || original.child.signalCode !== null,
      '作废的旧 agy 进程应已被回收退出',
    )
  } finally {
    await dispose(s)
  }
})

test('agy 插话正常完成或宽限期内靠正文/工具进展恢复：清错并取消计时器，不误判失败', async () => {
  const s = await setup({ CHA_AGY_ERROR_GRACE_MS: '200' })
  const { desktop } = s
  try {
    const { thread } = await desktop.call('thread/start', { cwd: s.cwd })
    const original = s.server.runtime.current()
    assert.ok(original)
    for (const [steerInput, expectedText] of [
      ['fixture-slow-ok 350', '延迟正常回复'],
      ['fixture-error-recover-text 50 350', '恢复后的正文'],
      ['fixture-error-recover-tool 50 350', '工具恢复完成'],
    ] as const) {
      const { turn } = await desktop.call('turn/start', {
        threadId: thread.id,
        input: text('wait'),
      })
      await desktop.until(
        'item/agentMessage/delta',
        (p) => p.turnId === turn.id && p.delta === '等着',
      )
      await desktop.call('turn/steer', {
        threadId: thread.id,
        expectedTurnId: turn.id,
        input: text(steerInput),
      })
      const done = await desktop.until('turn/completed', (p) => p.turn.id === turn.id)
      assert.equal(done.turn.status, 'completed', steerInput)
      const messages = done.turn.items.filter((item: any) => item.type === 'agentMessage')
      assert.equal(messages.at(-1)?.text, expectedText)
    }
    assert.equal(
      (await s.received()).filter((m) => m.method === 'session/cancel').length,
      0,
      '正常完成或恢复的回合不得误发 session/cancel',
    )
    assert.equal(s.server.runtime.current(), original, '未触发故障收尾不应更换进程')
  } finally {
    await dispose(s)
  }
})

test('agy 收到错误帧后宽限期内再次插话恢复：重置错误计时器并正常收尾', async () => {
  const s = await setup({ CHA_AGY_ERROR_GRACE_MS: '250' })
  const { desktop } = s
  try {
    const { thread } = await desktop.call('thread/start', { cwd: s.cwd })
    const original = s.server.runtime.current()
    assert.ok(original)
    const { turn } = await desktop.call('turn/start', { threadId: thread.id, input: text('wait') })
    await desktop.until('item/agentMessage/delta', (p) => p.delta === '等着')
    await desktop.call('turn/steer', {
      threadId: thread.id,
      expectedTurnId: turn.id,
      input: text('fixture-error-hang'),
    })
    // 等错误帧先到达（fixture-error-hang 内延迟 10ms 发送）
    await new Promise((resolve) => setTimeout(resolve, 60))
    await desktop.call('turn/steer', {
      threadId: thread.id,
      expectedTurnId: turn.id,
      input: text('fixture-slow-ok 350'),
    })
    const done = await desktop.until('turn/completed', (p) => p.turn.id === turn.id)
    assert.equal(done.turn.status, 'completed')
    const messages = done.turn.items.filter((item: any) => item.type === 'agentMessage')
    assert.equal(messages.at(-1)?.text, '延迟正常回复')
    assert.equal(
      (await s.received()).filter((m) => m.method === 'session/cancel').length,
      0,
      '新一轮插话清掉错误计时器后不应误发 session/cancel',
    )
    assert.equal(s.server.runtime.current(), original)
  } finally {
    await dispose(s)
  }
})
