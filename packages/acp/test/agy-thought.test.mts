import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AcpServer } from '../src/server.mjs'
import { client, dispose, isolate, text, turn, violations } from './client.mjs'

test('agy 工具之间的说明来自 ACP thought 增量；协议仍保留推理和最终答复的区别', async () => {
  const isolated = await isolate({ CHA_ACP_AGENT: 'agy' })
  isolated.env.CHA_AGY_CLI = isolated.env.CHA_ACP_CLI
  isolated.env.CHA_AGY_ARGS = isolated.env.CHA_ACP_ARGS
  const server = new AcpServer(isolated.home, isolated.env)
  const desktop = client(server)
  const scene = { ...isolated, server, desktop }
  try {
    await desktop.call('initialize', { clientInfo: { name: 'test', version: '0' } })
    const { thread, modelProvider } = await desktop.call('thread/start', { cwd: scene.cwd })
    assert.equal(modelProvider, 'agy')
    const done = await turn(scene, thread.id, text('thoughts-between-tools'))
    assert.deepEqual(
      done.items.map((item: { type: string }) => item.type),
      ['userMessage', 'commandExecution', 'reasoning', 'commandExecution', 'agentMessage'],
    )
    assert.deepEqual(done.items[2].summary, ['先核对清单。\n\n然后检查构建产物。'])
    assert.deepEqual(
      desktop.notifications
        .filter((n) => n.method === 'item/reasoning/summaryTextDelta')
        .map((n) => n.params.delta),
      ['先核对清单。', '\n\n然后检查构建产物。'],
    )
    assert.equal(done.items[4].phase, 'final_answer')
    const read = await desktop.call('thread/read', { threadId: thread.id, includeTurns: true })
    assert.deepEqual(read.thread.turns[0].items[2], done.items[2])
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(scene)
  }
})
