import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { CodexClaudeAppServer } from '../src/server.mjs'
import { SessionStore } from '../src/store.mjs'
import type { ClaudeRuntime } from '../src/types.mjs'
import { Connection, sayAndFinish } from './fixtures/in-process.mjs'

test('正常重订阅不关闭原生会话；回退锁期间重订阅和发送明确未受理', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cha-mutation-reconnect-'))
  const store = new SessionStore(join(directory, 'state.sqlite'))
  let entered!: () => void
  let unblock!: () => void
  const inRevert = new Promise<void>((resolve) => {
    entered = resolve
  })
  const release = new Promise<void>((resolve) => {
    unblock = resolve
  })
  let closed = 0
  let started = 0
  const runtime: ClaudeRuntime = {
    async runTurn(context, handlers) {
      started++
      await sayAndFinish('完成')(context, handlers)
    },
    async closeSession() {
      closed++
      entered()
      await release
    },
    async steer() {},
    async interrupt() {},
    async stop() {},
  }
  const server = new CodexClaudeAppServer(store, runtime, null)
  const connect = async (name: string) => {
    const client = new Connection(server, name)
    await client.request('initialize', { clientInfo: { name, version: '0' } })
    return client
  }
  try {
    const desktop = await connect('desktop')
    let mobile = await connect('mobile-before-drop')
    const { thread } = await desktop.request('thread/start', { cwd: directory })
    const threadId = thread.id
    const text = (value: string) => [{ type: 'text', text: value }]
    const { turn } = await desktop.request('turn/start', { threadId, input: text('回退前') })
    await desktop.completed(turn.id)
    await mobile.request('thread/resume', { threadId })
    mobile.disconnect()
    mobile = await connect('mobile-reconnected')
    await mobile.request('thread/resume', { threadId })
    assert.equal(closed, 0, '常规重订阅不关闭或换掉原生会话')

    mobile.disconnect()
    const revert = desktop.request('thread/revert', { threadId, beforeTurnId: turn.id })
    await inRevert
    mobile = await connect('mobile-during-revert')
    const input = { threadId, clientUserMessageId: 'after-revert', input: text('只发一次') }
    for (const [method, params] of [
      ['litch/internal/thread/tools/read', { threadId }],
      ['thread/resume', { threadId }],
      ['turn/start', input],
    ] as const) {
      assert.deepEqual((await mobile.raw(method, params)).error, {
        code: -32009,
        message: '原生会话正在变更，请稍后重试',
      })
    }
    assert.deepEqual(store.listTurnIds(threadId), [turn.id])
    assert.equal(started, 1, '被拒的发送没有进入运行时')
    unblock()
    await revert
    await mobile.request('litch/internal/thread/tools/read', { threadId })
    await mobile.request('thread/resume', { threadId })
    const next = await mobile.request('turn/start', input)
    await mobile.completed(next.turn.id)
    assert.deepEqual(store.listTurnIds(threadId), [next.turn.id])
    assert.equal(started, 2)
  } finally {
    unblock()
    await server.stop()
    await rm(directory, { recursive: true, force: true })
  }
})
