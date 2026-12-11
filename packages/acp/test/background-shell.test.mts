import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Projection } from '../src/projection.mjs'
import { AcpServer } from '../src/server.mjs'
import { client, dispose, isolate, scene, text, turn } from './client.mjs'

// 注入的后台 shell 在通用 ACP 入口（acp）上：经会话的 MCP 桥交给 agent、入口自己执行；命令在回合结束后跑完，
// 入口把结果作为一句话交给 agent，另开一轮，记成后台任务唤醒的。gemini、qwen 不带。
// 假 agent 收到“tool gemini <工具> <参数>”就调 MCP 工具，别的话回“收到：<原话>”（fake-agent.mts）。

const ON = { CHA_BACKGROUND_SHELL: '1' }

/** 一条声明了 backgroundTasks 的连接 */
async function litch(server: AcpServer) {
  const peer = client(server)
  await peer.call('initialize', {
    clientInfo: { name: 'litch', version: '0' },
    capabilities: { litchExtensions: ['backgroundTasks'] },
  })
  return peer
}

const start = (args: object) =>
  text(`tool gemini shell_start ${JSON.stringify({ command: 'sleep 0.5; echo bg-done', ...args })}`)

test('ACP：后台 shell 跑完另开一轮；来历、集合只给声明过的连接；重启后来历还在', async () => {
  const s = await scene(ON)
  try {
    const peer = await litch(s.server)
    const info = await peer.call('runtime/info', {})
    assert.equal(info.features.backgroundTasks, true)
    assert.equal(info.features.stopBackground, true)
    assert.ok(info.extensions.includes('backgroundTasks'))
    const { thread } = await peer.call('thread/start', { cwd: s.cwd })
    await s.desktop.call('thread/resume', { threadId: thread.id })
    const first = await turn(s, thread.id, start({ title: '演示' }))
    assert.match(JSON.stringify(first.items), /Started background task shell-1/)
    const item = first.items.find((entry: any) => entry.type === 'dynamicToolCall')
    assert.equal(item?.namespace, 'litch_shell')
    const wake = (await peer.until('turn/completed', (p) => p.turn.id !== first.id)).turn
    assert.equal(wake.litchOrigin, 'backgroundTask')
    assert.equal(
      wake.items.some((entry: any) => entry.type === 'userMessage'),
      false,
    )
    // agent 收到的那句话是结果
    const reply = wake.items.find((entry: any) => entry.type === 'agentMessage')?.text ?? ''
    assert.match(reply, /<litch-background-event>/)
    assert.match(reply, /bg-done/)
    // 没声明的连接
    for (const done of s.desktop.notifications.filter((m: any) => m.method === 'turn/completed'))
      assert.equal(done.params.turn.litchOrigin, undefined)
    assert.equal(
      s.desktop.notifications.some((m: any) => m.method === 'litch/thread/background/changed'),
      false,
    )
    const read = (await peer.call('thread/read', { threadId: thread.id, includeTurns: true }))
      .thread
    assert.equal(read.litchBackground.tasks[0].status, 'completed')
    assert.equal(read.litchBackground.tasks[0].title, '演示')
    assert.equal(read.litchBackground.tasks[0].itemId, item.id)
    assert.equal(read.turns.at(-1).litchOrigin, 'backgroundTask')
    const plain = (await s.desktop.call('thread/read', { threadId: thread.id, includeTurns: true }))
      .thread
    assert.equal(plain.litchBackground, undefined)
    assert.equal(plain.turns.at(-1).litchOrigin, undefined)

    // 重启：回合和来历从库里摆回来，集合只在内存里
    await s.server.close()
    const again = new AcpServer(s.home, s.env)
    try {
      const reader = await litch(again)
      const restored = (
        await reader.call('thread/read', { threadId: thread.id, includeTurns: true })
      ).thread
      assert.deepEqual(
        restored.turns.map((one: any) => one.litchOrigin ?? null),
        [null, 'backgroundTask'],
      )
      assert.equal(restored.litchBackground, undefined)
    } finally {
      await again.close()
    }
  } finally {
    await s.restore()
  }
})

test('ACP：用户停掉的不唤醒，下一轮接在用户的话后面告诉 agent 一次；backgroundTerminals 列得出、停得掉', async () => {
  const s = await scene(ON)
  try {
    const peer = await litch(s.server)
    const { thread } = await peer.call('thread/start', { cwd: s.cwd })
    await turn(s, thread.id, start({ command: 'sleep 30' }))
    const listed = await peer.call('thread/backgroundTerminals/list', { threadId: thread.id })
    assert.equal(listed.data.length, 1)
    assert.equal(listed.data[0].command, 'sleep 30')
    const stopped = await peer.call('thread/backgroundTerminals/terminate', {
      threadId: thread.id,
      processId: listed.data[0].processId,
    })
    assert.equal(stopped.terminated, true)
    await peer.until('litch/thread/background/changed', (p) => p.tasks[0]?.status === 'stopped')
    await new Promise((resolve) => setTimeout(resolve, 800))
    const completed = peer.notifications.filter((m: any) => m.method === 'turn/completed')
    assert.equal(completed.length, 1, '没有唤醒')
    // 用户的下一句：agent 收到的那句后面接着“被用户停了”，画出来的用户的话还是原话；只交一次
    const next = await turn(s, thread.id, text('接着'))
    const reply = next.items.find((entry: any) => entry.type === 'agentMessage')?.text ?? ''
    assert.match(reply, /^收到：接着\n\n<litch-background-notice>/)
    assert.match(reply, /shell-1 was stopped by the user after \d+s\. Command: sleep 30/)
    const user = next.items.find((entry: any) => entry.type === 'userMessage')
    assert.deepEqual(
      user.content.map((part: any) => part.text),
      ['接着'],
    )
    const after = await turn(s, thread.id, text('再说'))
    assert.doesNotMatch(JSON.stringify(after.items), /stopped by the user/)
  } finally {
    await dispose(s)
  }
})

test('ACP：acp 默认带后台 shell，不带动态工具的会话也挂 litch 的 MCP 服务', async () => {
  const s = await scene()
  try {
    assert.notEqual(s.server.shells, null)
    const peer = await litch(s.server)
    await peer.call('thread/start', { cwd: s.cwd })
    const created = (await s.received()).filter((m: any) => m.method === 'session/new')
    assert.equal(created.at(-1).params.mcpServers[0]?.name, 'litch')
  } finally {
    await dispose(s)
  }
})

test('ACP：gemini、qwen 不带后台 shell；acp 关着时也不带', async () => {
  for (const extra of [
    { ...ON, CHA_ACP_AGENT: 'gemini' },
    { ...ON, CHA_ACP_AGENT: 'qwen' },
    { CHA_BACKGROUND_SHELL: '0' },
  ]) {
    const s = await scene(extra)
    try {
      assert.equal(s.server.shells, null, JSON.stringify(extra))
    } finally {
      await dispose(s)
    }
  }
})

test('ACP：回放历史时，交给 agent 的后台结果另起一轮、记来历，不画成用户的话', () => {
  const projection = new Projection({
    id: 's1',
    cwd: '/tmp',
    name: null,
    preview: '',
    createdAt: 1,
    updatedAt: 2,
    forkedFromId: null,
    ephemeral: false,
  })
  const quiet = () => {}
  const user = (value: string) => ({
    sessionUpdate: 'user_message_chunk',
    content: { type: 'text', text: value },
  })
  const agent = (value: string) => ({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: value },
  })
  projection.startReplay()
  projection.update(user('跑一下'), quiet)
  projection.update(agent('在跑了'), quiet)
  projection.update(user('<litch-background-event>\nBackground task shell-1 exited'), quiet)
  projection.update(user(' 后半段'), quiet)
  projection.update(agent('跑完了'), quiet)
  // agent 对后台结果什么都没说（出错了），紧跟着就是用户的下一句：不能被当成结果的后半段吞掉
  projection.update({ ...user('<litch-background-event>\nshell-2 exited'), messageId: 'm1' }, quiet)
  projection.update({ ...user('还有一句'), messageId: 'm2' }, quiet)
  projection.update(agent('好的'), quiet)
  projection.endReplay()
  assert.equal(projection.turns.length, 4)
  const [first, second, third, fourth] = projection.turns
  assert.equal(projection.origins.get(first?.id ?? ''), undefined)
  assert.equal(projection.origins.get(second?.id ?? ''), 'backgroundTask')
  assert.deepEqual(
    second?.items.map((item: any) => item.type),
    ['agentMessage'],
  )
  assert.equal(projection.origins.get(third?.id ?? ''), 'backgroundTask')
  assert.deepEqual(third?.items, [])
  assert.equal(projection.origins.get(fourth?.id ?? ''), undefined)
  assert.equal((fourth?.items[0] as any)?.content[0].text, '还有一句')
})

test('ACP：回放历史时，接在用户的话后面的“被用户停了”不另起一轮，照记下的整句找回原话', () => {
  const sent =
    '接着\n\n<litch-background-notice>\nBackground task shell-1 was stopped by the user after 3s. Command: sleep 30\n</litch-background-notice>'
  const projection = new Projection(
    {
      id: 's1',
      cwd: '/tmp',
      name: null,
      preview: '',
      createdAt: 1,
      updatedAt: 2,
      forkedFromId: null,
      ephemeral: false,
    },
    (value) =>
      value === sent
        ? { content: [{ type: 'text', text: '接着', text_elements: [] }], clientId: 'c1' }
        : null,
  )
  const quiet = () => {}
  projection.startReplay()
  projection.update(
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: sent } },
    quiet,
  )
  projection.update(
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '好' } },
    quiet,
  )
  projection.endReplay()
  assert.equal(projection.turns.length, 1)
  assert.equal(projection.origins.get(projection.turns[0]?.id ?? ''), undefined)
  const user = projection.turns[0]?.items[0] as any
  assert.deepEqual(user.content, [{ type: 'text', text: '接着', text_elements: [] }])
  assert.equal(user.clientId, 'c1')
})

test('ACP：后台 shell 运行中触发 thread/settings/updated 时仅向声明连接附带 litchBackground', async () => {
  const s = await scene(ON)
  try {
    const peer = await litch(s.server)
    const { thread } = await peer.call('thread/start', { cwd: s.cwd })
    await s.desktop.call('thread/resume', { threadId: thread.id })
    await turn(s, thread.id, start({ command: 'sleep 30', title: '长任务' }))
    await peer.call('thread/settings/update', { threadId: thread.id })
    const withExt = await peer.until(
      'thread/settings/updated',
      (p) => p.threadId === thread.id && p.threadSettings?.thread?.id === thread.id,
    )
    assert.equal(withExt.threadSettings.thread.litchBackground?.tasks[0]?.status, 'running')
    assert.equal(withExt.threadSettings.thread.litchBackground?.tasks[0]?.title, '长任务')
    const withoutExt = await s.desktop.until(
      'thread/settings/updated',
      (p) => p.threadId === thread.id && p.threadSettings?.thread?.id === thread.id,
    )
    assert.equal(withoutExt.threadSettings.thread.litchBackground, undefined)
  } finally {
    await dispose(s)
  }
})

const AGY_COMMANDS = JSON.stringify([
  { name: 'compact', description: 'Compact the conversation now.' },
])

async function agySteerScene(extra: Record<string, string> = {}) {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    FAKE_ACP_STEER: '1',
    ...extra,
  })
  isolated.env.CHA_AGY_CLI = isolated.env.CHA_ACP_CLI
  isolated.env.CHA_AGY_ARGS = isolated.env.CHA_ACP_ARGS
  const server = new AcpServer(isolated.home, isolated.env)
  const desktop = client(server)
  await desktop.call('initialize', {
    clientInfo: { name: 'litch', version: '0' },
    capabilities: { litchExtensions: ['backgroundTasks', 'threadCapabilities'] },
  })
  return { ...isolated, server, desktop }
}

test('agy：活跃回合进行中后台 shell 退出直接插话注入，不另起 backgroundTask 回合且不生成用户气泡', async () => {
  const s = await agySteerScene()
  try {
    const { thread } = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      permissions: ':danger-full-access',
    })
    const { turn: active } = await s.desktop.call('turn/start', {
      threadId: thread.id,
      input: text('wait'),
    })
    await s.desktop.until('item/agentMessage/delta', (p) => p.delta === '等着')
    s.server.shells?.start(
      thread.id,
      {
        command: 'printf live-steer-ok',
        title: '活跃看护',
        wakeOnExit: true,
        purpose: 'check live steer',
      },
      s.cwd,
    )
    const done = (await s.desktop.until('turn/completed', (p) => p.turn.id === active.id)).turn
    assert.equal(done.status, 'completed')
    assert.equal(done.litchOrigin, undefined)
    const users = done.items.filter((item: any) => item.type === 'userMessage')
    assert.equal(users.length, 1, '不能把后台事件画成用户气泡')
    assert.equal(users[0].content[0].text, 'wait')
    const messages = done.items.filter((item: any) => item.type === 'agentMessage')
    assert.equal(messages.length, 2, '插话前应分段收尾原正文')
    assert.equal(messages[0].text, '等着')
    assert.equal(messages[0].phase, 'commentary')
    assert.match(messages[1].text, /<litch-background-event>/)
    assert.match(messages[1].text, /live-steer-ok/)
    assert.equal(messages[1].phase, 'final_answer')
    await sleep(300)
    const completed = s.desktop.notifications.filter((m: any) => m.method === 'turn/completed')
    assert.equal(completed.length, 1, '不能在活跃回合结束后另起第二个 backgroundTask 回合')
    const prompts = (await s.received()).filter((m: any) => m.method === 'session/prompt')
    assert.equal(prompts.length, 2)
    assert.match(prompts[1].params.prompt[0].text, /live-steer-ok/)
  } finally {
    await dispose(s)
  }
})

test('agy：/compact 活跃回合不插话，压完后安全回落到新开 backgroundTask 回合', async () => {
  const s = await agySteerScene({
    FAKE_ACP_COMMANDS: AGY_COMMANDS,
    FAKE_ACP_COMPACT_MS: '400',
  })
  try {
    const { thread } = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      permissions: ':danger-full-access',
    })
    await turn(s, thread.id, text('hello'))
    await s.desktop.call('thread/compact/start', { threadId: thread.id })
    const compactStarted = (
      await s.desktop.until(
        'item/started',
        (p) => p.threadId === thread.id && p.item?.type === 'contextCompaction',
      )
    ).turnId as string
    s.server.shells?.start(
      thread.id,
      {
        command: 'printf after-compact',
        title: '压完后唤醒',
        wakeOnExit: true,
      },
      s.cwd,
    )
    const compactDone = (
      await s.desktop.until('turn/completed', (p) => p.turn.id === compactStarted)
    ).turn
    assert.equal(compactDone.status, 'completed')
    assert.equal(
      compactDone.items.some((item: any) => item.type === 'agentMessage'),
      false,
      '压缩回合内不得插话',
    )
    const wakeDone = (
      await s.desktop.until('turn/completed', (p) => p.turn.litchOrigin === 'backgroundTask')
    ).turn
    assert.equal(wakeDone.status, 'completed')
    assert.equal(
      wakeDone.items.some((item: any) => item.type === 'userMessage'),
      false,
    )
    assert.match(
      wakeDone.items.find((item: any) => item.type === 'agentMessage')?.text ?? '',
      /after-compact/,
    )
  } finally {
    await dispose(s)
  }
})

test('agy：活跃回合被中断后不插话也不新开回合，挂起的后台唤醒按 shellWakeBlocked 取消', async () => {
  const s = await agySteerScene()
  try {
    const { thread } = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      permissions: ':danger-full-access',
    })
    const { turn: active } = await s.desktop.call('turn/start', {
      threadId: thread.id,
      input: text('wait'),
    })
    await s.desktop.until('item/agentMessage/delta', (p) => p.delta === '等着')
    const task = s.server.shells?.start(
      thread.id,
      {
        command: 'sleep 0.3; printf after-interrupt',
        title: '中断后退出',
        wakeOnExit: true,
      },
      s.cwd,
    )
    assert.ok(task)
    await s.desktop.call('turn/interrupt', { threadId: thread.id })
    const interrupted = (await s.desktop.until('turn/completed', (p) => p.turn.id === active.id))
      .turn
    assert.equal(interrupted.status, 'interrupted')
    const deadline = Date.now() + 3000
    while (task.continuation?.state === 'registered' && Date.now() < deadline) await sleep(30)
    assert.equal(task.continuation?.state, 'cancelled')
    const prompts = (await s.received()).filter((m: any) => m.method === 'session/prompt')
    assert.equal(prompts.length, 1, '中断后不得再发任何后台唤醒 prompt')
    const completed = s.desktop.notifications.filter((m: any) => m.method === 'turn/completed')
    assert.equal(completed.length, 1)
  } finally {
    await dispose(s)
  }
})

test('agy：退出后已被消费的后台任务在活跃回合内不发多余 prompt', async () => {
  const s = await agySteerScene()
  try {
    const { thread } = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      permissions: ':danger-full-access',
    })
    const { turn: active } = await s.desktop.call('turn/start', {
      threadId: thread.id,
      input: text('wait'),
    })
    await s.desktop.until('item/agentMessage/delta', (p) => p.delta === '等着')
    const task = s.server.shells?.start(
      thread.id,
      {
        command: 'printf already-read',
        title: '已读任务',
        wakeOnExit: true,
      },
      s.cwd,
    )
    assert.ok(task)
    // 模拟模型在 read/cancel/stop 里先消费了接续
    s.server.shells?.cancelWake(thread.id, task.id)
    await s.server.wake(thread.id, [task])
    await sleep(300)
    const prompts = (await s.received()).filter((m: any) => m.method === 'session/prompt')
    assert.equal(prompts.length, 1, '已消费的任务不应注入额外 session/prompt')
    await s.desktop.call('turn/interrupt', { threadId: thread.id })
    await s.desktop.until('turn/completed', (p) => p.turn.id === active.id)
  } finally {
    await dispose(s)
  }
})

test('agy：活跃回合内多个 shell 连续退出与并发重入 agyShellWake 无丢事件且无重复投递', async () => {
  const s = await agySteerScene()
  try {
    const { thread } = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      permissions: ':danger-full-access',
    })
    // 延迟 attach，使多个 shell 在首条 prompt 交出前并发进入同一个 agyShellWake 队列
    const originalAttach = (s.server as any).attach.bind(s.server)
    let releaseAttach: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      releaseAttach = resolve
    })
    let gated = true
    ;(s.server as any).attach = async (live: any) => {
      if (gated) {
        gated = false
        await gate
      }
      return originalAttach(live)
    }
    const { turn: active } = await s.desktop.call('turn/start', {
      threadId: thread.id,
      input: text('wait'),
    })
    const first = s.server.shells?.start(
      thread.id,
      { command: 'printf first-shell', wakeOnExit: true },
      s.cwd,
    )
    const second = s.server.shells?.start(
      thread.id,
      { command: 'sleep 0.4; printf second-shell', wakeOnExit: true },
      s.cwd,
    )
    assert.ok(first && second)
    // 等第一个先退出进入 agyShellWake、第二个跨越 settle 窗口后并发重入同一个队列，再放行首条 prompt
    const deadline = Date.now() + 3000
    while ((first.status === 'running' || second.status === 'running') && Date.now() < deadline)
      await sleep(30)
    await sleep(400)
    releaseAttach()
    const done = (await s.desktop.until('turn/completed', (p) => p.turn.id === active.id)).turn
    assert.equal(done.status, 'completed')
    const prompts = (await s.received()).filter((m: any) => m.method === 'session/prompt')
    const wakeTexts = prompts.slice(1).map((m: any) => String(m.params.prompt?.[0]?.text ?? ''))
    assert.equal(
      wakeTexts.filter((t: string) => t.includes('first-shell')).length,
      1,
      'first-shell 应恰好投递一次',
    )
    assert.equal(
      wakeTexts.filter((t: string) => t.includes('second-shell')).length,
      1,
      'second-shell 应恰好投递一次',
    )
    assert.equal(
      done.items.filter((item: any) => item.type === 'userMessage').length,
      1,
      '并发多 shell 注入也不应生成额外用户气泡',
    )
    await sleep(300)
    const completed = s.desktop.notifications.filter((m: any) => m.method === 'turn/completed')
    assert.equal(completed.length, 1, '不应另起多余回合')
  } finally {
    await dispose(s)
  }
})

test('agy：活跃回合内两个 shell 错时连续退出（先插话、后回落新开回合）均不丢事件且不重复投递', async () => {
  const s = await agySteerScene()
  try {
    const { thread } = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      permissions: ':danger-full-access',
    })
    const { turn: active } = await s.desktop.call('turn/start', {
      threadId: thread.id,
      input: text('wait'),
    })
    await s.desktop.until('item/agentMessage/delta', (p) => p.delta === '等着')
    s.server.shells?.start(thread.id, { command: 'printf seq-first', wakeOnExit: true }, s.cwd)
    s.server.shells?.start(
      thread.id,
      { command: 'sleep 0.9; printf seq-second', wakeOnExit: true },
      s.cwd,
    )
    const firstTurn = (await s.desktop.until('turn/completed', (p) => p.turn.id === active.id)).turn
    assert.equal(firstTurn.status, 'completed')
    assert.match(
      firstTurn.items.filter((item: any) => item.type === 'agentMessage').at(-1)?.text ?? '',
      /seq-first/,
    )
    const secondTurn = (
      await s.desktop.until('turn/completed', (p) => p.turn.litchOrigin === 'backgroundTask')
    ).turn
    assert.equal(secondTurn.status, 'completed')
    assert.match(
      secondTurn.items.find((item: any) => item.type === 'agentMessage')?.text ?? '',
      /seq-second/,
    )
    const prompts = (await s.received()).filter((m: any) => m.method === 'session/prompt')
    const wakeTexts = prompts.slice(1).map((m: any) => String(m.params.prompt?.[0]?.text ?? ''))
    assert.equal(wakeTexts.filter((t: string) => t.includes('seq-first')).length, 1)
    assert.equal(wakeTexts.filter((t: string) => t.includes('seq-second')).length, 1)
  } finally {
    await dispose(s)
  }
})

test('agy：活跃回合内 steerShellWake 遇上游模型报错且第二条 prompt 永不返回，短超时主动取消并回收进程', async () => {
  const s = await agySteerScene({
    CHA_AGY_ERROR_GRACE_MS: '200',
    FAKE_ACP_STEER_ERROR_HANG:
      'INVALID_ARGUMENT (code 400): Request contains an invalid argument. api_key=AIza-secret-wake',
  })
  try {
    const { thread } = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      permissions: ':danger-full-access',
    })
    const original = s.server.runtime.current()
    assert.ok(original)
    const { turn: active } = await s.desktop.call('turn/start', {
      threadId: thread.id,
      input: text('wait'),
    })
    await s.desktop.until('item/agentMessage/delta', (p) => p.delta === '等着')
    s.server.shells?.start(
      thread.id,
      {
        command: 'printf wake-error-hang',
        title: '唤醒遇错',
        wakeOnExit: true,
      },
      s.cwd,
    )
    const done = (await s.desktop.until('turn/completed', (p) => p.turn.id === active.id)).turn
    assert.equal(done.status, 'failed')
    assert.match(
      done.error?.message ?? '',
      /400 INVALID_ARGUMENT: Request contains an invalid argument\./,
    )
    assert.doesNotMatch(done.error?.message ?? '', /AIza-secret-wake/)
    assert.ok(
      !done.items.some((item: any) => item.type === 'agentMessage' && /⚠/.test(item.text)),
      '错误帧不应写进正文',
    )
    assert.ok(
      (await s.received()).some((m: any) => m.method === 'session/cancel'),
      '超时后应主动发送 session/cancel',
    )
    const prompts = (await s.received()).filter((m: any) => m.method === 'session/prompt')
    assert.equal(prompts.length, 2)
    assert.match(prompts[1].params.prompt[0].text, /wake-error-hang/)
    // 下一回合换用新进程并回收旧进程
    delete s.env.FAKE_ACP_STEER_ERROR_HANG
    const next = await s.desktop.call('turn/start', { threadId: thread.id, input: text('hello') })
    const recovered = (await s.desktop.until('turn/completed', (p) => p.turn.id === next.turn.id))
      .turn
    assert.equal(recovered.status, 'completed')
    assert.notEqual(s.server.runtime.current(), original)
    assert.ok(
      original.child.exitCode !== null || original.child.signalCode !== null,
      '作废的旧 agy 进程应已被回收退出',
    )
  } finally {
    await dispose(s)
  }
})
