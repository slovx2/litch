import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RpcError } from '../../core/src/connection/rpc.mjs'
import { createLiveSessions } from '../../core/src/device/live.mjs'
import { outgoing } from '../../core/src/projection/outgoing.mjs'
import { formatSessionEvent } from '../../protocol/src/session-tree.mjs'
import { AcpServer } from '../dist/acp/src/server.mjs'
import { client, dispose, isolate, text, violations } from '../dist/acp/test/client.mjs'

for (const phase of ['starting', 'running', 'ending', 'ended-before-reply', 'queue']) {
  test(`agy 用户发送与设备唤醒竞争：${phase}`, { timeout: 12000 }, async () => {
    const isolated = await isolate({ CHA_ACP_AGENT: 'agy', FAKE_ACP_STEER: '1' })
    isolated.env.CHA_AGY_CLI = isolated.env.CHA_ACP_CLI
    isolated.env.CHA_AGY_ARGS = isolated.env.CHA_ACP_ARGS
    const server = new AcpServer(isolated.home, isolated.env)
    const desktop = client(server)
    const device = client(server)
    const { promise: promptReady, resolve: releasePrompt } = Promise.withResolvers()
    const attach = server.attach.bind(server)
    const said = '来自用户的消息'
    const wake = formatSessionEvent({ kind: 'wake', notes: [] })
    const seen = []
    const paths = []
    const errors = []
    let systemId
    let threadId = ''
    // 模拟网络中正在途中的开始通知，让核心按最后一份空闲快照发 turn/start。
    let holding = false
    let held = []
    const flush = () => {
      holding = false
      for (const deliver of held) deliver()
      held = []
    }
    const finishSystem = async () => {
      await device.call('turn/steer', {
        threadId,
        expectedTurnId: systemId,
        input: text('完成唤醒回合'),
      })
      await device.until('turn/completed', (p) => p.turn.id === systemId)
    }
    const live = createLiveSessions({
      deviceId: 'test',
      clock: {
        now: Date.now,
        setTimer(callback, delay) {
          const timer = setTimeout(callback, delay)
          timer.unref()
          return () => clearTimeout(timer)
        },
      },
      online: () => true,
      harnessFor: () => 'agy',
      owner: () => 'agy',
      ready: () => true,
      sole: () => 'agy',
      harnessName: () => 'Antigravity',
      declared: () => null,
      terms: () => null,
      shelved: () => false,
      touched: () => {},
      started: () => {},
      // 夹具不维护侧栏后台集合，只核对交回的快照属于发起载入的会话。
      beginBackgroundLoad(id) {
        return ({ thread }) => assert.equal(thread.id, id)
      },
      log: () => {},
      async request(method, params) {
        if (method === 'turn/start' || method === 'turn/steer') paths.push(method)
        if (method === 'turn/start' && !systemId) {
          holding = true
          if (phase === 'starting')
            server.attach = async (thread) => {
              await promptReady
              return attach(thread)
            }
          const { turn } = await device.call('turn/start', {
            threadId,
            input: [...text('wait'), ...text(wake)],
          })
          systemId = turn.id
          if (phase !== 'starting')
            await device.until('item/agentMessage/delta', (p) => p.delta === '等着')
        }
        if (method === 'turn/steer') {
          if (phase === 'starting') {
            // 先把插话交给 ACP，再放开系统回合的原 prompt。
            assert.equal(
              (await isolated.received()).some((m) => m.method === 'session/prompt'),
              false,
            )
            const result = desktop.call(method, params)
            releasePrompt()
            return result
          }
          if (phase === 'ending') {
            holding = true
            await finishSystem()
            holding = false
            held = []
          }
        }
        try {
          return await desktop.call(method, params)
        } catch (error) {
          const reply = error
          const message = reply.message.slice(method.length + 2)
          if (method === 'turn/start' || method === 'turn/steer')
            seen.push({ code: reply.code, message })
          // 制造另一种乱序：拒绝前才收到系统开始，核心可能暂时将其认作自己的占位。
          if (method === 'turn/start' && phase === 'running') flush()
          if (method === 'turn/start' && phase === 'ended-before-reply') await finishSystem()
          throw new RpcError(reply.code, message, reply.data)
        }
      },
    })
    const send = desktop.peer.send.bind(desktop.peer)
    desktop.peer.send = (wire) => {
      send(wire)
      if ('method' in wire && !('id' in wire)) {
        const deliver = () => live.notification(wire.method, wire.params)
        if (holding) held.push(deliver)
        else deliver()
      }
    }
    const { promise: opened, resolve: open } = Promise.withResolvers()
    let unwatch = () => {}
    try {
      await desktop.call('initialize')
      await device.call('initialize')
      const { thread } = await device.call('thread/start', { cwd: isolated.cwd })
      threadId = thread.id
      unwatch = live.open(threadId, {
        snapshot: () => {
          if (phase !== 'queue' && systemId) {
            holding = false
            held = []
          }
          open()
        },
        delta: () => {},
        error: (error) => errors.push(error),
      })
      await opened
      await live.send(threadId, outgoing(said), phase !== 'queue')
      if (phase === 'queue') {
        assert.deepEqual(paths, ['turn/start'])
        assert.equal(live.view(threadId)?.queued[0]?.text, said)
        await finishSystem()
        flush()
      }
      const sameTurn = phase === 'starting' || phase === 'running'
      const { turn: delivered } = await device.until('turn/completed', (p) =>
        p.turn.items.some(
          (item) =>
            item.type === 'userMessage' && item.content?.some((block) => block.text === said),
        ),
      )
      assert.equal(delivered.id === systemId, sameTurn)
      assert.equal(delivered.status, 'completed')
      assert.deepEqual(
        paths,
        phase === 'queue' || phase === 'ended-before-reply'
          ? ['turn/start', 'turn/start']
          : phase === 'ending'
            ? ['turn/start', 'turn/steer', 'turn/start']
            : ['turn/start', 'turn/steer'],
      )
      assert.deepEqual(seen, [
        { code: -32009, message: '会话已有活动回合' },
        ...(phase === 'ending' ? [{ code: -32009, message: '指定回合与活动回合不一致' }] : []),
      ])
      const prompts = (await isolated.received()).filter((m) => m.method === 'session/prompt')
      assert.ok(prompts[0].params.prompt.some((block) => block.text?.includes(wake)))
      assert.equal(
        prompts.filter((m) => m.params.prompt.some((block) => block.text === said)).length,
        1,
      )
      const { thread: read } = await device.call('thread/read', { threadId, includeTurns: true })
      assert.equal(
        read.turns
          .flatMap((turn) => turn.items)
          .filter(
            (item) =>
              item.type === 'userMessage' && item.content?.some((block) => block.text === said),
          ).length,
        1,
      )
      assert.deepEqual(
        live.view(threadId)?.turns.map((turn) => turn.status),
        [...(!sameTurn ? ['completed'] : []), 'completed'],
      )
      assert.deepEqual(live.view(threadId)?.queued, [])
      assert.deepEqual(errors, [])
      assert.deepEqual([...violations], [])
    } finally {
      releasePrompt()
      unwatch()
      await dispose({ ...isolated, server, desktop })
    }
  })
}
