// 真实设备路由上的注入、隔离与持久指令，原生上游用协议夹具。
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { SESSION_TOOLS } from '../../protocol/src/client-tools-sessions.mjs'
import { NATIVE_BACKGROUND_NAMESPACE } from '../../protocol/src/native-background-wake.mjs'
import { NativeBackgroundStore } from '../src/native-background-store.mjs'
import { openSessionDatabase } from '../src/session-store.mjs'
import { listenUnix } from '../src/sockets.mjs'
import { codexRig, sentTo } from './codex-kit.mjs'
import { codexThread, FakeCodex } from './fake-codex.mjs'
import { installConfig } from './fake-codex-config.mjs'
import { settle, TestClient } from './helpers.mjs'
import { until } from './tree-kit.mjs'

for (const remote of [false, true])
  test(`NATIVE-WAKE-ROUTE-004 ${remote ? '远程套接字转发' : '直连'}后台插话来源只给声明连接，实时与重载一致`, async () => {
    const fake = new FakeCodex()
    fake.cliVersion = '0.166.0'
    const item = {
      id: 'native-item',
      type: 'userMessage',
      clientId: 'bg-client',
      content: [
        {
          type: 'text',
          text: '<litch-background-completed>{}</litch-background-completed>',
          text_elements: [],
        },
      ],
    }
    const stored = codexThread(99, 400, {
      status: { type: 'idle' },
      turns: [
        { id: 'original', status: 'completed', items: [item] },
        { id: 'wake', status: 'completed', items: [] },
      ],
    })
    fake.threads.push(stored)
    fake.handlers['thread/read'] = () => ({ thread: stored })
    fake.handlers['thread/resume'] = (params) =>
      params.excludeTurns
        ? {
            thread: { ...stored, turns: [] },
            initialTurnsPage: { data: stored.turns, nextCursor: null },
          }
        : { thread: stored }
    fake.handlers['thread/items/list'] = () => ({ data: [item], nextCursor: null })
    const env = codexRig({ fake })
    const socket = join(env.stateDir, 'relay.sock')
    const server = remote ? await listenUnix(socket, (wire) => env.device.attach(wire)) : null
    const db = openSessionDatabase(env.stateDir)
    new NativeBackgroundStore(db).rememberInput(stored.id, 'bg-client', 'batch')
    new NativeBackgroundStore(db).rememberTurn(stored.id, 'wake', 'idle-batch')
    try {
      const peers = await Promise.all(
        [
          ['harness', 'nativeBackgroundWake', 'backgroundTasks', 'toolImages'],
          ['harness', 'backgroundTasks'],
          ['harness'],
        ].map(async (extensions) => {
          const client = remote ? await TestClient.overSocket(socket) : env.connect()
          await client.initialize(extensions)
          await client.call('thread/resume', { threadId: stored.id })
          return client
        }),
      )
      fake.notify('item/started', { threadId: stored.id, turnId: 'original', item })
      fake.notify('item/completed', { threadId: stored.id, turnId: 'original', item })
      await settle()
      for (const [index, client] of peers.entries()) {
        const marker = index === 0 ? 'backgroundTask' : undefined
        const live = client.notifications.findLast(
          (frame: any) => frame.method === 'item/completed',
        ) as any
        assert.equal(live?.params.item.litchOrigin, marker)
        assert.equal(
          (client.notifications.findLast((frame) => frame.method === 'item/started')?.params as any)
            ?.item.litchOrigin,
          marker,
        )
        const resumed = await client.call('thread/resume', { threadId: stored.id })
        assert.equal(resumed.thread.turns[0].items[0].litchOrigin, marker)
        const paged = await client.call('thread/resume', {
          threadId: stored.id,
          excludeTurns: true,
          initialTurnsPage: { limit: 10, sortDirection: 'desc', itemsView: 'full' },
        })
        assert.equal(paged.initialTurnsPage.data[0].items[0].litchOrigin, marker)
        assert.equal(
          paged.initialTurnsPage.data[0].litchOrigin,
          undefined,
          '插话不改变普通回合来源',
        )
        assert.equal(
          paged.initialTurnsPage.data[1].litchOrigin,
          index < 2 ? 'backgroundTask' : undefined,
        )
        const history = await client.call('thread/read', {
          threadId: stored.id,
          includeTurns: true,
        })
        assert.equal(history.thread.turns[0].items[0].litchOrigin, marker)
        const turns = await client.call('thread/turns/list', { threadId: stored.id })
        assert.equal(
          turns.data.find((turn: any) => turn.id === 'original').items[0].litchOrigin,
          marker,
        )
        const items = await client.call('thread/items/list', { threadId: stored.id })
        assert.equal(items.data[0].litchOrigin, marker)
        client.close()
      }
    } finally {
      db.close()
      await server?.close()
      await env.close()
    }
  })

test('NATIVE-WAKE-ROUTE-001 仅新声明连接的新建原生会话注入，恢复补规则，配置关闭不动原生配置', async () => {
  const fake = new FakeCodex()
  fake.cliVersion = '0.163.0'
  const env = codexRig({ fake })
  installConfig(fake)
  try {
    const client = env.connect()
    await client.initialize(['harness', 'backgroundTasks', 'nativeBackgroundWake', 'harnessConfig'])
    const plain = env.connect()
    await plain.initialize(['harness', 'backgroundTasks'])
    const { thread } = await client.call('thread/start', { harness: 'codex', cwd: '/work' })
    const created = sentTo(fake, 'thread/start').at(-1)
    assert.ok(created.dynamicTools.some((t: any) => t.name === 'litch_background'))
    assert.match(created.developerInstructions, /explicit delegation is the exception/)
    assert.equal(
      created.dynamicTools.find((t: any) => t.name === 'litch_background').instructions,
      undefined,
    )
    await client.call('thread/resume', { threadId: thread.id })
    assert.match(
      sentTo(fake, 'thread/resume').at(-1).developerInstructions,
      /explicit delegation is the exception/,
    )
    await plain.call('thread/start', { harness: 'codex', cwd: '/work' })
    assert.ok(
      !sentTo(fake, 'thread/start')
        .at(-1)
        .dynamicTools?.some((t: any) => t.name === 'litch_background'),
    )
    const config = await client.call('litch/harness/config/read', { harness: 'codex' })
    assert.equal(config.settings.find((s: any) => s.key === 'litch.backgroundWake')?.default, true)
    await client.call('litch/harness/config/write', {
      harness: 'codex',
      expectedVersion: config.version,
      edits: [{ key: 'litch.backgroundWake', value: false }],
    })
    assert.equal(env.device.nativeBackground.enabled('codex'), false)
    assert.ok(!JSON.stringify(sentTo(fake, 'config/batchWrite')).includes('litch.backgroundWake'))
    await client.call('thread/start', { harness: 'codex', cwd: '/work' })
    assert.ok(
      !sentTo(fake, 'thread/start')
        .at(-1)
        .dynamicTools?.some((t: any) => t.name === 'litch_background'),
    )
  } finally {
    await env.close()
  }
})

test('NATIVE-WAKE-ROUTE-002 多连接重复工具只登记一次；新字段仅给新声明连接', async () => {
  const fake = new FakeCodex()
  fake.cliVersion = '0.163.0'
  const stored = codexThread(99, 400, { status: { type: 'idle' } })
  fake.threads.push(stored)
  fake.handlers['thread/start'] = () => ({ thread: stored })
  const env = codexRig({ fake })
  try {
    const client = env.connect()
    await client.initialize(['harness', 'backgroundTasks', 'nativeBackgroundWake'])
    const legacy = env.connect()
    await legacy.initialize(['harness', 'backgroundTasks'])
    const plain = env.connect()
    await plain.initialize(['harness'])
    const { thread } = await client.call('thread/start', { harness: 'codex', cwd: '/work' })
    fake.handlers['thread/backgroundTerminals/list'] = () => ({
      data: [{ itemId: 'cmd', processId: '123' }],
    })
    fake.notify('item/started', {
      threadId: thread.id,
      turnId: 'first',
      item: {
        type: 'commandExecution',
        id: 'cmd',
        command: 'test',
        processId: '123',
        status: 'inProgress',
      },
    })
    await settle()
    for (const link of fake.live)
      link.send({
        id: 888,
        method: 'item/tool/call',
        params: {
          threadId: thread.id,
          turnId: 'first',
          callId: 'watch-once',
          namespace: 'litch_background',
          tool: 'watch',
          arguments: { session_id: '123', purpose: 'read test result' },
        },
      })
    await client.waitFor(
      (frame: any) =>
        frame.method === 'litch/thread/background/changed' &&
        frame.params.tasks.some((t: any) => t.litchWake === 'watching'),
    )
    const now = await client.call('thread/read', { threadId: thread.id, includeTurns: true })
    assert.equal(now.thread.litchBackground.tasks.filter((t: any) => t.litchWake).length, 1)
    const old = await legacy.call('thread/read', { threadId: thread.id, includeTurns: true })
    assert.ok(!JSON.stringify(old).includes('litchWake'))
    assert.ok(!legacy.raw.some((raw) => raw.includes('litchWake') || raw.includes('nativeWake')))
    assert.ok(!plain.raw.some((raw) => raw.includes('litchBackground')))
    assert.equal(client.requests.filter((f) => f.method === 'item/tool/call').length, 0)
  } finally {
    await env.close()
  }
})

test('NATIVE-WAKE-ROUTE-003 不满足协议下限的原生 Codex 不注入', async () => {
  const env = codexRig()
  try {
    const client = env.connect()
    await client.initialize(['harness', 'nativeBackgroundWake'])
    await client.call('thread/start', { harness: 'codex', cwd: '/work' })
    assert.ok(
      !sentTo(env.codex, 'thread/start')
        .at(-1)
        .dynamicTools?.some((t: any) => t.name === 'litch_background'),
    )
  } finally {
    await env.close()
  }
})

test('工作线正常回报、退订和重连后还能登记；只有明确发消息能解除中断', async () => {
  const parent = codexThread(1, 400, { status: { type: 'idle' } })
  const child = codexThread(2, 400, { status: { type: 'idle' } })
  const fake = new FakeCodex([parent, child])
  fake.cliVersion = '0.163.0'
  fake.handlers['thread/start'] = () => ({ thread: child })
  fake.handlers['turn/interrupt'] = () => ({})
  fake.handlers['turn/steer'] = ({ expectedTurnId }) => ({ turnId: expectedTurnId })
  let turns = 0
  fake.handlers['turn/start'] = () => ({
    turn: { id: `turn-${++turns}`, status: 'inProgress', items: [] },
  })
  const env = codexRig({ fake })
  let client = env.connect()
  let callId = 0
  const tool = async (
    threadId: string,
    turnId: string,
    namespace: string,
    name: string,
    args: Record<string, unknown>,
  ) => {
    const id = ++callId
    for (const connection of fake.live)
      connection.send({
        id,
        method: 'item/tool/call',
        params: { threadId, turnId, namespace, tool: name, arguments: args, callId: `call-${id}` },
      })
    const answer = () => fake.live.flatMap((c) => c.answers).find((frame) => frame.id === id)
    await until(() => !!answer(), `${namespace}.${name} 返回结果`)
    return answer().result
  }
  const watch = async (turnId: string) => {
    const id = `command-${callId}`
    const processId = String(callId + 100)
    fake.handlers['thread/backgroundTerminals/list'] = () => ({ data: [{ itemId: id, processId }] })
    fake.notify('item/started', {
      threadId: child.id,
      turnId,
      item: { type: 'commandExecution', id, command: 'finite', processId, status: 'inProgress' },
    })
    return tool(child.id, turnId, NATIVE_BACKGROUND_NAMESPACE, 'watch', {
      session_id: processId,
      purpose: '核对有限任务的结果',
    })
  }
  const end = (turnId: string, status: 'completed' | 'interrupted') =>
    fake.notify('turn/completed', {
      threadId: child.id,
      turn: { id: turnId, status, items: [{ type: 'agentMessage', text: '工作线回报' }] },
    })
  const input = [{ type: 'text', text: '继续测试', text_elements: [] }]
  const extensions = ['harness', 'sessionTree', 'backgroundTasks', 'nativeBackgroundWake']
  try {
    await client.initialize(extensions)
    await client.call('thread/resume', { threadId: parent.id })
    await client.call('thread/start', { harness: 'codex', cwd: child.cwd })
    const { turn: parentTurn } = await client.call('turn/start', { threadId: parent.id, input })
    env.device.sessionTree.store.addLineage({
      threadId: child.id,
      parentThreadId: parent.id,
      harness: 'codex',
      kind: 'fresh',
      origin: 'model',
      title: '工作线',
      prompt: '执行有限命令',
      wakeParent: true,
      createdAt: Date.now(),
    })
    const link = await env.device.sessionTree.link('codex')
    const startChild = async () => {
      await env.device.sessionTree.watch('codex', child.id)
      const { turn } = await link.request('turn/start', { threadId: child.id, input })
      return turn.id as string
    }
    const first = await startChild()
    assert.equal((await watch(first)).success, true)
    end(first, 'completed')
    await until(
      () => sentTo(fake, 'turn/steer').some((p) => p.threadId === parent.id),
      '父会话收到自动回报',
    )
    const second = await startChild()
    assert.equal((await watch(second)).success, true, '正常结束后仍能登记')
    end(second, 'completed')
    client.close()
    // 原生 Codex 在线程无订阅者且空闲后广播这两帧，客户端重连不代表用户发过消息。
    fake.notify('thread/status/changed', { threadId: child.id, status: { type: 'notLoaded' } })
    fake.notify('thread/closed', { threadId: child.id })
    client = env.connect()
    await client.initialize(extensions)
    const reconnected = await client.call('thread/resume', { threadId: child.id })
    assert.deepEqual(
      reconnected.thread.litchBackground.tasks.map((task: { litchWake: string }) => task.litchWake),
      ['lost', 'lost'],
      '卸载取消旧终端登记',
    )
    const third = await startChild()
    assert.equal((await watch(third)).success, true, '重连后新命令能登记')

    await client.call('turn/interrupt', { threadId: child.id, turnId: third })
    end(third, 'interrupted')
    assert.match((await watch(third)).contentItems[0].text, /Continuation was stopped/)
    const stopped = await startChild()
    assert.equal((await watch(stopped)).success, false, '自动开始回合不解除用户的停止')
    end(stopped, 'completed')
    await until(() => !env.device.sessionTree.isActive(child.id), '已停止的线再次空闲')
    const message = await tool(parent.id, parentTurn.id, SESSION_TOOLS.name, 'send', {
      thread_id: child.id,
      message: '重新开始有限任务',
    })
    assert.equal(message.success, true)
    const resumed = env.device.sessionTree.activeTurn(child.id)
    assert.ok(resumed)
    end(third, 'interrupted')
    assert.equal((await watch(resumed)).success, true, '明确发消息后能登记，旧通知不再阻塞')
  } finally {
    await env.close()
  }
})

for (const version of ['0.157.1', '0.163.0', '0.166.0']) {
  test(`NATIVE-WAKE-HINT 版本 ${version}：设置可写、工具状态、空会话与扩展隔离`, async () => {
    const fake = new FakeCodex()
    fake.cliVersion = version
    const old = codexThread(88, 400, { status: { type: 'idle' } })
    fake.threads.push(old)
    const env = codexRig({ fake })
    installConfig(fake)
    try {
      const client = env.connect()
      await client.initialize([
        'harness',
        'harnessConfig',
        'backgroundTasks',
        'nativeBackgroundWake',
      ])
      const plain = env.connect()
      await plain.initialize(['harness', 'backgroundTasks'])
      const config = await client.call('litch/harness/config/read', { harness: 'codex' })
      const spec = config.settings.find((s: any) => s.key === 'litch.backgroundWake')
      assert.equal(spec.default, true)
      assert.ok(!spec.readOnly)
      assert.match(spec.description['zh-CN'], /0.163.0/)
      assert.match(spec.description.en, /0.163.0/)
      if (version === '0.157.1') {
        assert.match(spec.description['zh-CN'], /当前 Codex 0.157.1 不支持.*设备详情升级/)
        assert.match(spec.description.en, /0.157.1 does not support/)
      }
      const { thread } = await client.call('thread/start', { harness: 'codex', cwd: '/work' })
      assert.deepEqual(thread.litchBackground.nativeWake, {
        enabled: true,
        installed: version !== '0.157.1',
        supported: version !== '0.157.1',
        version,
      })
      const resumed = await client.call('thread/resume', { threadId: old.id })
      assert.equal(resumed.thread.litchBackground.nativeWake.installed, false)
      const read = await plain.call('thread/read', { threadId: old.id, includeTurns: false })
      assert.equal(read.thread.litchBackground?.nativeWake, undefined)
      const listed = await client.call('thread/list', {})
      assert.equal(
        listed.data.find((t: any) => t.id === old.id).litchBackground.nativeWake.installed,
        false,
      )
      await client.call('litch/harness/config/write', {
        harness: 'codex',
        expectedVersion: config.version,
        edits: [{ key: 'litch.backgroundWake', value: false }],
      })
      await settle()
      assert.equal(env.device.nativeBackground.enabled('codex'), false)
      const changed = client.notifications
        .filter(
          (n: any) =>
            n.method === 'litch/thread/background/changed' && n.params.threadId === old.id,
        )
        .at(-1)
      assert.equal((changed?.params as any)?.nativeWake.enabled, false)
      const latest = await client.call('litch/harness/config/read', { harness: 'codex' })
      await client.call('litch/harness/config/write', {
        harness: 'codex',
        expectedVersion: latest.version,
        edits: [{ key: 'litch.backgroundWake', value: true }],
      })
      assert.equal(env.device.nativeBackground.enabled('codex'), true)
      if (version === '0.157.1') {
        fake.cliVersion = '0.163.0'
        for (const connection of fake.live) connection.drop()
        const updated = await client.waitFor(
          (frame: any) =>
            frame.method === 'litch/thread/background/changed' &&
            frame.params.threadId === old.id &&
            frame.params.nativeWake?.version === '0.163.0',
        )
        assert.equal((updated.params as any).nativeWake.supported, true)
        assert.equal((updated.params as any).nativeWake.installed, false, '升级不会给旧会话补工具')
      }
    } finally {
      await env.close()
    }
  })
}
