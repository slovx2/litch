import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { test } from 'node:test'
import { RESUME_TOOLS_READ } from '../../protocol/src/resume-tools.mjs'
import {
  AGY_MANAGED_SHELL_FIELD,
  deviceGithubEnvironmentSocket,
} from '../../shared/src/device-github-environment.mjs'
import { AcpServer } from '../src/server.mjs'
import { client, isolate, text, turn, violations } from './client.mjs'

const APPEND_CAPS = JSON.stringify({
  loadSession: true,
  promptCapabilities: { image: true, embeddedContext: true, audio: false },
  sessionCapabilities: { list: {}, resume: {}, close: {} },
  _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
})

const MANAGER_TOOLS = {
  type: 'namespace',
  name: 'litch_manager',
  description: '经理看板。',
  instructions: '你是经理：先读看板。',
  tools: [
    {
      type: 'function',
      name: 'summary',
      description: '看板摘要',
      inputSchema: { type: 'object', properties: {} },
    },
  ],
}

async function startScopeServer(
  deviceSocket: string,
  resolve: (threadId: string) => 'managed' | 'host' | 'pending',
) {
  const queries: string[] = []
  const server = createServer((socket) => {
    socket.once('data', (data) => {
      const request = JSON.parse(data.toString())
      const scope =
        request.action === 'agy-shell-scope' && typeof request.threadId === 'string'
          ? (queries.push(request.threadId), resolve(request.threadId))
          : null
      socket.end(JSON.stringify({ scope }))
    })
  })
  await new Promise<void>((resolveListen) =>
    server.listen(deviceGithubEnvironmentSocket(deviceSocket), resolveListen),
  )
  return {
    queries,
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  }
}

async function initDesktop(server: AcpServer, onToolCall?: (params: any) => any) {
  const desktop = client(server)
  await desktop.call('initialize', {
    clientInfo: { name: 'litch', version: '0' },
    capabilities: {
      litchExtensions: ['threadCapabilities', 'clientTools', 'resumeTools'],
      litchClientTools: { namespaces: ['litch_manager'] },
    },
  })
  desktop.onRequest((request) => {
    if (request.method === 'item/tool/call') {
      return (
        onToolCall?.(request.params) ?? {
          success: true,
          contentItems: [{ type: 'inputText', text: '{"ok":true}' }],
        }
      )
    }
    throw new Error(`不应弹出人工审批：${request.method}`)
  })
  return desktop
}

test('跨 harness 切入 agy 全链路（候选→改名→接班核验→提交→首轮）全程停留在 agyManaged 不拉普通进程', async () => {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    CHA_BACKGROUND_SHELL: '0',
    FAKE_ACP_CAPS: APPEND_CAPS,
  })
  const deviceSocket = join(isolated.root, 'device.sock')
  const prefix = 'agy:acp:'
  const scopeState: 'managed' | 'host' | 'pending' = 'managed'
  const scopeServer = await startScopeServer(deviceSocket, () => scopeState)
  const server = new AcpServer(
    isolated.home,
    {
      ...isolated.env,
      CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
      CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
      LITCH_DEVICE_SOCKET: deviceSocket,
    },
    null,
    prefix,
  )
  try {
    const desktop = await initDesktop(server)
    const { thread } = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      [AGY_MANAGED_SHELL_FIELD]: true,
      dynamicTools: [MANAGER_TOOLS],
    })
    assert.equal(server.runtime.current(), null, '创建受管候选不应拉起普通进程')
    // 模拟设备收到 thread/started 先写 ThreadIndex，且 isCandidate 命中返回 managed
    await desktop.call('thread/name/set', { threadId: thread.id, name: '接班经理' })
    assert.equal(server.runtime.current(), null, '给受管候选改名不应拉起普通进程')
    const snapshot = await desktop.call(RESUME_TOOLS_READ, { threadId: thread.id })
    assert.ok(Array.isArray(snapshot.dynamicTools))
    assert.equal(server.runtime.current(), null, '接班核验不应拉起普通进程')
    const scene = { ...isolated, server, desktop }
    const result = await turn(scene, thread.id, text('tool agy-lazy manager_summary {}'))
    assert.equal(result.status, 'completed')
    assert.match(
      result.items.find((item: any) => item.type === 'agentMessage')?.text ?? '',
      /"ok":true/,
    )
    assert.equal(server.runtime.current(), null, '提交换绑后首轮不应跳普通进程')
    assert.deepEqual([...violations], [])
  } finally {
    await server.close()
    await scopeServer.close()
    await isolated.restore()
  }
})

test('进程往返切换且 agy 缓存同名 MCP 服务不重发 tools/list 时，不超时且工具调用正常', async () => {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    CHA_BACKGROUND_SHELL: '0',
    FAKE_ACP_CAPS: APPEND_CAPS,
    FAKE_ACP_CACHE_MCP_BY_NAME: '1',
  })
  const deviceSocket = join(isolated.root, 'device.sock')
  const prefix = 'agy:acp:'
  let scopeState: 'managed' | 'host' = 'managed'
  const scopeServer = await startScopeServer(deviceSocket, () => scopeState)
  const server = new AcpServer(
    isolated.home,
    {
      ...isolated.env,
      CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
      CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
      LITCH_DEVICE_SOCKET: deviceSocket,
    },
    null,
    prefix,
  )
  try {
    const desktop = await initDesktop(server)
    const scene = { ...isolated, server, desktop }
    const { thread } = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      [AGY_MANAGED_SHELL_FIELD]: true,
      dynamicTools: [MANAGER_TOOLS],
    })
    assert.equal(
      (await turn(scene, thread.id, text('tool agy-lazy manager_summary {}'))).status,
      'completed',
    )
    // 显式切到普通进程（gen 2）
    scopeState = 'host'
    assert.equal(
      (await turn(scene, thread.id, text('tool agy-lazy manager_summary {}'))).status,
      'completed',
    )
    assert.ok(server.runtime.current(), '切到 host 应启用普通进程')
    // 再切回缓存了同名 MCP 服务、不再重发 tools/list 的 agyManaged（gen 1）
    scopeState = 'managed'
    const back = await turn(scene, thread.id, text('tool agy-lazy manager_summary {}'))
    assert.equal(back.status, 'completed')
    assert.match(
      back.items.find((item: any) => item.type === 'agentMessage')?.text ?? '',
      /"ok":true/,
    )
    assert.deepEqual([...violations], [])
  } finally {
    await server.close()
    await scopeServer.close()
    await isolated.restore()
  }
})

test('confirmManagerBridge 超时时在 attach 内轮换新服务名原地自愈一次，不重发用户 prompt 且审批自动认领', async () => {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    CHA_BACKGROUND_SHELL: '0',
    FAKE_ACP_CAPS: APPEND_CAPS,
  })
  const baseEnv: NodeJS.ProcessEnv = {
    ...isolated.env,
    CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
    CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
  }
  let server = new AcpServer(isolated.home, baseEnv)
  try {
    let desktop = await initDesktop(server)
    const { thread } = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      dynamicTools: [MANAGER_TOOLS],
    })
    const created = (await isolated.received()).find((entry) => entry.method === 'session/new')
    const firstServerName = created?.params?.mcpServers?.[0]?.name
    assert.match(firstServerName, /^litch_[0-9a-f]{12}$/)
    await server.close()

    // 重启后模拟首个 session/resume 时 agy 丢弃/缓存旧服务名不发 tools/list，attach 内原地轮换自愈
    server = new AcpServer(isolated.home, {
      ...baseEnv,
      FAKE_ACP_SKIP_FIRST_RESUME_MCP: '1',
    })
    let toolCalls = 0
    desktop = await initDesktop(server, () => {
      toolCalls += 1
      return {
        success: true,
        contentItems: [{ type: 'inputText', text: '{"recovered":true}' }],
      }
    })
    const scene = { ...isolated, server, desktop }
    await desktop.call('thread/resume', { threadId: thread.id })
    const recovered = await turn(scene, thread.id, text('tool agy-lazy manager_summary {}'))
    assert.equal(recovered.status, 'completed')
    assert.equal(toolCalls, 1)
    assert.match(
      recovered.items.find((item: any) => item.type === 'agentMessage')?.text ?? '',
      /"recovered":true/,
    )
    const received = await isolated.received()
    const resumes = received.filter((entry) => entry.method === 'session/resume')
    const prompts = received.filter((entry) => entry.method === 'session/prompt')
    // 第 1 条是建空底座会话后同进程注入 TurnOverlay；重启后 2 条依次是超时轮换前与轮换后。
    assert.equal(resumes.length, 3)
    assert.equal(prompts.length, 1, '原地自愈发生在发送用户 prompt 之前，只发一次 session/prompt')
    assert.equal(resumes[1]?.params?.mcpServers?.[0]?.name, firstServerName)
    const rotatedServerName = resumes[2]?.params?.mcpServers?.[0]?.name
    assert.match(rotatedServerName, /^litch_[0-9a-f]{12}$/)
    assert.notEqual(rotatedServerName, firstServerName)
    assert.deepEqual([...violations], [])
  } finally {
    await server.close()
    await isolated.restore()
  }
})

test('agy 始终不读取 tools/list 时有限退避重试后仍严格失败，明确未提交消息且绝不发送 prompt', async () => {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    CHA_BACKGROUND_SHELL: '0',
    FAKE_ACP_CAPS: APPEND_CAPS,
  })
  const baseEnv: NodeJS.ProcessEnv = {
    ...isolated.env,
    CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
    CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
  }
  let server = new AcpServer(isolated.home, baseEnv)
  const timingEvents: Array<{ event: string; fields: Record<string, unknown> }> = []
  try {
    let desktop = await initDesktop(server)
    const { thread } = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      dynamicTools: [MANAGER_TOOLS],
    })
    await server.close()

    server = new AcpServer(
      isolated.home,
      {
        ...baseEnv,
        FAKE_ACP_SKIP_MCP: '1',
        CHA_AGY_BRIDGE_TIMEOUT_MS: '180',
        CHA_AGY_BRIDGE_RETRY_DELAYS_MS: '40,80,120',
        CHA_AGY_BRIDGE_RETRY_BUDGET_MS: '10000',
      },
      {
        path: '',
        write: (event, fields) => {
          timingEvents.push({ event, fields: fields ?? {} })
        },
        flush: () => {},
      },
    )
    desktop = await initDesktop(server)
    const scene = { ...isolated, server, desktop }
    await desktop.call('thread/resume', { threadId: thread.id })
    const failed = await turn(scene, thread.id, text('never send prompt'))
    assert.equal(failed.status, 'failed')
    assert.match(
      failed.error?.message ?? '',
      /did not read the Litch MCP tool list after 4 attempts/,
    )
    assert.match(failed.error?.message ?? '', /your message was not sent/)
    assert.doesNotMatch(failed.error?.message ?? '', /network|proxy/i)
    const received = await isolated.received()
    const resumes = received.filter((entry) => entry.method === 'session/resume')
    const prompts = received.filter((entry) => entry.method === 'session/prompt')
    // 第 1 条是建空底座会话后同进程注入 TurnOverlay；重启后 4 次尝试均为不同服务名。
    assert.equal(resumes.length, 5, '默认回合接回最多尝试 4 次，不无限重试')
    const retryNames = resumes.slice(1).map((entry) => entry.params?.mcpServers?.[0]?.name)
    assert.equal(new Set(retryNames).size, 4, '每次退避重试必须轮换全新服务名')
    assert.equal(prompts.length, 0, '桥未确认通过清单校验时绝不发送用户 prompt')
    const attemptEnds = timingEvents.filter((entry) => entry.event === 'acp.attach.attempt.ended')
    const retries = timingEvents.filter((entry) => entry.event === 'acp.attach.retry.scheduled')
    const failedEvent = timingEvents.find((entry) => entry.event === 'acp.attach.failed')
    assert.equal(attemptEnds.length, 4)
    assert.equal(retries.length, 3)
    assert.deepEqual(
      retries.map((entry) => entry.fields.delayMs),
      [40, 80, 120],
    )
    assert.equal(failedEvent?.fields.attempts, 4)
    assert.equal(failedEvent?.fields.maxAttempts, 4)
    assert.equal(typeof failedEvent?.fields.totalMs, 'number')
    assert.deepEqual([...violations], [])
  } finally {
    await server.close()
    await isolated.restore()
  }
})

test('同进程有活跃会话且缓存同名 MCP 服务时，unsubscribe 后工具变更接回主动轮换新服务名不超时', async () => {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    CHA_BACKGROUND_SHELL: '0',
    FAKE_ACP_CAPS: APPEND_CAPS,
    FAKE_ACP_CACHE_MCP_BY_NAME: '1',
  })
  const deviceSocket = join(isolated.root, 'device.sock')
  const scopeServer = await startScopeServer(deviceSocket, () => 'managed')
  const server = new AcpServer(
    isolated.home,
    {
      ...isolated.env,
      CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
      CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
      LITCH_DEVICE_SOCKET: deviceSocket,
    },
    null,
    'agy:acp:',
  )
  try {
    const called: string[] = []
    const desktop = await initDesktop(server, (params) => {
      called.push(`${params.namespace}.${params.tool}`)
      return {
        success: true,
        contentItems: [{ type: 'inputText', text: `{"tool":"${params.tool}"}` }],
      }
    })
    const scene = { ...isolated, server, desktop }
    const { thread: target } = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      [AGY_MANAGED_SHELL_FIELD]: true,
      dynamicTools: [MANAGER_TOOLS],
    })
    assert.equal(
      (await turn(scene, target.id, text('tool agy-lazy manager_summary {}'))).status,
      'completed',
    )
    const initialGen = server.live.get(target.id)?.generation
    assert.ok(initialGen && initialGen > 0)
    const created = (await isolated.received()).find((entry) => entry.method === 'session/new')
    const firstServerName = created?.params?.mcpServers?.[0]?.name
    assert.match(firstServerName, /^litch_[0-9a-f]{12}$/)

    // 取消订阅：发 session/close、卸载 live，但保留同进程 agy 桥缓存
    await desktop.call('thread/unsubscribe', { threadId: target.id })
    assert.equal(server.live.has(target.id), false)

    // 同进程另一条会话占用进程，使其暂不可退休
    const { thread: sibling } = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      [AGY_MANAGED_SHELL_FIELD]: true,
    })
    const siblingTurn = turn(scene, sibling.id, text('fixture-slow-ok 450'))
    await desktop.until('turn/started', (params) => params.threadId === sibling.id)
    await new Promise((resolve) => setTimeout(resolve, 60))

    // 恢复 target 并升级工具清单（同进程仍忙，预约退休）
    const upgradedTools = {
      ...MANAGER_TOOLS,
      instructions: '你是经理：升级 V2。',
      tools: [
        ...MANAGER_TOOLS.tools,
        {
          type: 'function',
          name: 'board_list',
          description: '列出看板',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
    }
    await desktop.call('thread/resume', { threadId: target.id, dynamicTools: [upgradedTools] })

    // 在 sibling 仍在运行时发起下一轮：应主动轮换服务名并快速完成，不等待 5s 超时
    const startedAt = Date.now()
    const second = await turn(scene, target.id, text('tool agy-lazy manager_board_list {}'))
    const elapsedMs = Date.now() - startedAt
    assert.equal(second.status, 'completed')
    assert.ok(elapsedMs < 3000, `主动轮换新服务名不应等待 5s 超时，实际耗时 ${elapsedMs}ms`)
    assert.equal(server.live.get(target.id)?.generation, initialGen, '同进程仍忙时不强杀进程')
    assert.match(
      second.items.find((item: any) => item.type === 'agentMessage')?.text ?? '',
      /"tool":"board_list"/,
    )
    assert.deepEqual(called, ['litch_manager.summary', 'litch_manager.board_list'])

    const targetResumes = (await isolated.received()).filter(
      (entry) => entry.method === 'session/resume' && entry.params?.sessionId === target.id,
    )
    const rotatedName = targetResumes.at(-1)?.params?.mcpServers?.[0]?.name
    assert.match(rotatedName, /^litch_[0-9a-f]{12}$/)
    assert.notEqual(rotatedName, firstServerName, '同代次工具变化时必须轮换全新服务名')

    // sibling 正常完成不受影响
    assert.equal((await siblingTurn).status, 'completed')

    // 进程空闲后再跑一轮：已预约退休的旧进程自动换新代次
    const third = await turn(scene, target.id, text('tool agy-lazy manager_board_list {}'))
    assert.equal(third.status, 'completed')
    const nextGen = server.live.get(target.id)?.generation
    assert.ok(nextGen && nextGen > initialGen, '空闲后应自动切换到新代次进程')
    assert.deepEqual([...violations], [])
  } finally {
    await server.close()
    await scopeServer.close()
    await isolated.restore()
  }
})

test('仅重排 dynamicTools 命名空间顺序时不误判工具变更，不换代也不重建桥', async () => {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    CHA_BACKGROUND_SHELL: '0',
    FAKE_ACP_CAPS: APPEND_CAPS,
    FAKE_ACP_CACHE_MCP_BY_NAME: '1',
  })
  const server = new AcpServer(isolated.home, {
    ...isolated.env,
    CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
    CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
  })
  const extraNamespace = {
    type: 'namespace',
    name: 'litch_extra',
    description: '额外工具。',
    tools: [
      {
        type: 'function',
        name: 'ping',
        description: '测试连通',
        inputSchema: { type: 'object', properties: {} },
      },
    ],
  }
  try {
    const desktop = await initDesktop(server)
    const scene = { ...isolated, server, desktop }
    const { thread } = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      dynamicTools: [MANAGER_TOOLS, extraNamespace],
    })
    const initialGen = server.live.get(thread.id)?.generation
    const resumesBefore = (await isolated.received()).filter(
      (entry) => entry.method === 'session/resume',
    ).length
    // 调换命名空间顺序但工具定义和指令均未变化
    await desktop.call('thread/resume', {
      threadId: thread.id,
      dynamicTools: [extraNamespace, MANAGER_TOOLS],
    })
    assert.equal(server.live.get(thread.id)?.generation, initialGen, '仅重排顺序不应换代')
    assert.equal(
      (await isolated.received()).filter((entry) => entry.method === 'session/resume').length,
      resumesBefore,
      '仅重排顺序应为 no-op，不发额外 session/resume',
    )
    assert.equal(
      (await turn(scene, thread.id, text('tool agy-lazy manager_summary {}'))).status,
      'completed',
    )
    assert.deepEqual([...violations], [])
  } finally {
    await server.close()
    await isolated.restore()
  }
})

test('attach 期间并发收到带变更 dynamicTools 的 thread/resume 时，不超时且工具调用正常', async () => {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    CHA_BACKGROUND_SHELL: '0',
    FAKE_ACP_CAPS: APPEND_CAPS,
    FAKE_ACP_CACHE_MCP_BY_NAME: '1',
  })
  const deviceSocket = join(isolated.root, 'device.sock')
  let delayScope = false
  const scopeServer = createServer((socket) => {
    socket.once('data', (data) => {
      const request = JSON.parse(data.toString())
      const reply = () =>
        socket.end(
          JSON.stringify({
            scope: request.action === 'agy-shell-scope' ? 'managed' : null,
          }),
        )
      if (delayScope) setTimeout(reply, 120)
      else reply()
    })
  })
  await new Promise<void>((resolveListen) =>
    scopeServer.listen(deviceGithubEnvironmentSocket(deviceSocket), resolveListen),
  )
  const server = new AcpServer(
    isolated.home,
    {
      ...isolated.env,
      CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
      CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
      LITCH_DEVICE_SOCKET: deviceSocket,
    },
    null,
    'agy:acp:',
  )
  try {
    const desktop = await initDesktop(server)
    const scene = { ...isolated, server, desktop }
    const { thread } = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      [AGY_MANAGED_SHELL_FIELD]: true,
      dynamicTools: [MANAGER_TOOLS],
    })
    assert.equal(
      (await turn(scene, thread.id, text('tool agy-lazy manager_summary {}'))).status,
      'completed',
    )
    await desktop.call('thread/unsubscribe', { threadId: thread.id })

    // 制造 attach 期间并发 thread/resume(dynamicTools 变更) 的交错窗口
    delayScope = true
    const upgradedTools = {
      ...MANAGER_TOOLS,
      tools: [
        ...MANAGER_TOOLS.tools,
        {
          type: 'function',
          name: 'board_list',
          description: '列出看板',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
    }
    const turnPromise = turn(scene, thread.id, text('tool agy-lazy manager_board_list {}'))
    await desktop.until('turn/started', (params) => params.threadId === thread.id)
    await desktop.call('thread/resume', { threadId: thread.id, dynamicTools: [upgradedTools] })
    const result = await turnPromise
    assert.equal(result.status, 'completed')
    assert.match(
      result.items.find((item: any) => item.type === 'agentMessage')?.text ?? '',
      /"ok":true/,
    )
    assert.deepEqual([...violations], [])
  } finally {
    await server.close()
    await new Promise<void>((resolveClose) => scopeServer.close(() => resolveClose()))
    await isolated.restore()
  }
})

test('连续两次 MCP 清单超时后在第 3 次退避重试恢复，只发一次 prompt 并完整记录分次耗时诊断', async () => {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    CHA_BACKGROUND_SHELL: '0',
    FAKE_ACP_CAPS: APPEND_CAPS,
  })
  const baseEnv: NodeJS.ProcessEnv = {
    ...isolated.env,
    CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
    CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
  }
  let server = new AcpServer(isolated.home, baseEnv)
  const timingEvents: Array<{ event: string; fields: Record<string, unknown> }> = []
  try {
    let desktop = await initDesktop(server)
    const { thread } = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      dynamicTools: [MANAGER_TOOLS],
    })
    await server.close()

    server = new AcpServer(
      isolated.home,
      {
        ...baseEnv,
        FAKE_ACP_SKIP_RESUME_MCP_COUNT: '2',
        CHA_AGY_BRIDGE_TIMEOUT_MS: '180',
        CHA_AGY_BRIDGE_RETRY_DELAYS_MS: '50,100,200',
        CHA_AGY_BRIDGE_RETRY_BUDGET_MS: '10000',
      },
      {
        path: '',
        write: (event, fields) => {
          timingEvents.push({ event, fields: fields ?? {} })
        },
        flush: () => {},
      },
    )
    let toolCalls = 0
    desktop = await initDesktop(server, () => {
      toolCalls += 1
      return { success: true, contentItems: [{ type: 'inputText', text: '{"attempt":3}' }] }
    })
    const scene = { ...isolated, server, desktop }
    await desktop.call('thread/resume', { threadId: thread.id })
    const recovered = await turn(scene, thread.id, text('tool agy-lazy manager_summary {}'))
    assert.equal(recovered.status, 'completed')
    assert.equal(toolCalls, 1)
    assert.match(
      recovered.items.find((item: any) => item.type === 'agentMessage')?.text ?? '',
      /"attempt":3/,
    )
    const received = await isolated.received()
    const resumes = received.filter((entry) => entry.method === 'session/resume')
    const prompts = received.filter((entry) => entry.method === 'session/prompt')
    assert.equal(resumes.length, 4, '建会话 1 次 + 接回第 1/2/3 次')
    assert.equal(prompts.length, 1, '退避重试期间绝不提前发送 prompt，成功后只发一次')
    const names = resumes.slice(1).map((entry) => entry.params?.mcpServers?.[0]?.name)
    assert.equal(new Set(names).size, 3, '三次尝试分别使用互不相同的桥服务名')
    const ends = timingEvents.filter((entry) => entry.event === 'acp.attach.attempt.ended')
    const retries = timingEvents.filter((entry) => entry.event === 'acp.attach.retry.scheduled')
    assert.deepEqual(
      ends.map((entry) => [entry.fields.attempt, entry.fields.outcome]),
      [
        [1, 'timeout'],
        [2, 'timeout'],
        [3, 'ok'],
      ],
    )
    assert.deepEqual(
      retries.map((entry) => [
        entry.fields.attempt,
        entry.fields.nextAttempt,
        entry.fields.delayMs,
      ]),
      [
        [1, 2, 50],
        [2, 3, 100],
      ],
    )
    assert.deepEqual([...violations], [])
  } finally {
    await server.close()
    await isolated.restore()
  }
})

test('MCP 退避重试期间不阻塞会话读取，收到 turn/interrupt 立刻中止且不发 prompt', async () => {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    CHA_BACKGROUND_SHELL: '0',
    FAKE_ACP_CAPS: APPEND_CAPS,
  })
  const baseEnv: NodeJS.ProcessEnv = {
    ...isolated.env,
    CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
    CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
  }
  let server = new AcpServer(isolated.home, baseEnv)
  try {
    let desktop = await initDesktop(server)
    const { thread } = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      dynamicTools: [MANAGER_TOOLS],
    })
    await server.close()

    server = new AcpServer(isolated.home, {
      ...baseEnv,
      FAKE_ACP_SKIP_MCP: '1',
      CHA_AGY_BRIDGE_TIMEOUT_MS: '150',
      // 设一个较长退避，验证退避期间不持锁、打断立刻退出
      CHA_AGY_BRIDGE_RETRY_DELAYS_MS: '4000,4000,4000',
      CHA_AGY_BRIDGE_RETRY_BUDGET_MS: '25000',
    })
    desktop = await initDesktop(server)
    await desktop.call('thread/resume', { threadId: thread.id })
    await desktop.call('turn/start', { threadId: thread.id, input: text('cancel during backoff') })
    // 等第 1 次 150ms 超时并进入 4000ms 退避等待
    await new Promise((resolve) => setTimeout(resolve, 260))

    // 退避期间会话锁与接回锁空闲，thread/read 立即返回
    const readStart = Date.now()
    const read = await desktop.call('thread/read', { threadId: thread.id })
    assert.equal(read.thread.id, thread.id)
    assert.ok(Date.now() - readStart < 500, '退避等待不得阻塞同会话读取')

    const cancelStart = Date.now()
    await desktop.call('turn/interrupt', { threadId: thread.id })
    const completed = await desktop.until(
      'turn/completed',
      (params) => params.threadId === thread.id,
    )
    const cancelMs = Date.now() - cancelStart
    assert.equal(completed.turn.status, 'interrupted')
    assert.ok(cancelMs < 1000, `turn/interrupt 应立刻打断退避等待，实际耗时 ${cancelMs}ms`)
    const received = await isolated.received()
    assert.equal(
      received.filter((entry) => entry.method === 'session/prompt').length,
      0,
      '被打断后绝不发送 prompt',
    )
    assert.equal(
      received.filter((entry) => entry.method === 'session/resume').length,
      2,
      '被打断后不再发起后续重试',
    )
    assert.deepEqual([...violations], [])
  } finally {
    await server.close()
    await isolated.restore()
  }
})

test('MCP 退避重试受总预算上限封顶，剩余预算不足时提前收口退出', async () => {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    CHA_BACKGROUND_SHELL: '0',
    FAKE_ACP_CAPS: APPEND_CAPS,
  })
  const baseEnv: NodeJS.ProcessEnv = {
    ...isolated.env,
    CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
    CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
  }
  let server = new AcpServer(isolated.home, baseEnv)
  try {
    let desktop = await initDesktop(server)
    const { thread } = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      dynamicTools: [MANAGER_TOOLS],
    })
    await server.close()

    server = new AcpServer(isolated.home, {
      ...baseEnv,
      FAKE_ACP_SKIP_MCP: '1',
      CHA_AGY_BRIDGE_TIMEOUT_MS: '220',
      CHA_AGY_BRIDGE_RETRY_DELAYS_MS: '100,100,100',
      // 总预算仅够 2 次尝试，不足以发起第 3 次
      CHA_AGY_BRIDGE_RETRY_BUDGET_MS: '620',
    })
    desktop = await initDesktop(server)
    const scene = { ...isolated, server, desktop }
    await desktop.call('thread/resume', { threadId: thread.id })
    const failed = await turn(scene, thread.id, text('budget capped'))
    assert.equal(failed.status, 'failed')
    assert.match(
      failed.error?.message ?? '',
      /did not read the Litch MCP tool list after 2 attempts/,
    )
    assert.match(failed.error?.message ?? '', /your message was not sent/)
    const resumes = (await isolated.received()).filter((entry) => entry.method === 'session/resume')
    assert.equal(resumes.length, 3, '建会话 1 次 + 预算内最多 2 次接回尝试')
    assert.deepEqual([...violations], [])
  } finally {
    await server.close()
    await isolated.restore()
  }
})

test('后台唤醒 wake() 走同一有限退避重试：前两次超时第 3 次恢复，持续失败时报回合未提交', async () => {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    CHA_BACKGROUND_SHELL: '1',
    FAKE_ACP_CAPS: APPEND_CAPS,
  })
  const baseEnv: NodeJS.ProcessEnv = {
    ...isolated.env,
    CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
    CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
  }
  let server = new AcpServer(isolated.home, baseEnv)
  try {
    let desktop = await initDesktop(server)
    const { thread } = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      dynamicTools: [MANAGER_TOOLS],
    })
    await server.close()

    // 1. 重启后真实后台命令退出触发 wake()：前 2 次丢弃 MCP，第 3 次退避恢复成功
    server = new AcpServer(isolated.home, {
      ...baseEnv,
      FAKE_ACP_SKIP_RESUME_MCP_COUNT: '2',
      CHA_AGY_BRIDGE_TIMEOUT_MS: '160',
      CHA_AGY_BRIDGE_RETRY_DELAYS_MS: '40,80,120',
      CHA_AGY_BRIDGE_RETRY_BUDGET_MS: '10000',
    })
    desktop = await initDesktop(server)
    await desktop.call('thread/resume', { threadId: thread.id })
    assert.ok(server.shells)
    server.shells.start(thread.id, { command: 'printf wake-ok', wakeOnExit: true }, isolated.cwd)
    const wakeDone = await desktop.until(
      'turn/completed',
      (params) => params.threadId === thread.id,
    )
    assert.equal(wakeDone.turn.status, 'completed')
    await server.close()

    // 2. 重启后持续丢弃 MCP：后台唤醒明确报 the turn was not sent to Antigravity，且不发 prompt
    server = new AcpServer(isolated.home, {
      ...baseEnv,
      FAKE_ACP_SKIP_MCP: '1',
      CHA_AGY_BRIDGE_TIMEOUT_MS: '150',
      CHA_AGY_BRIDGE_RETRY_DELAYS_MS: '40,80,120',
      CHA_AGY_BRIDGE_RETRY_BUDGET_MS: '10000',
    })
    desktop = await initDesktop(server)
    await desktop.call('thread/resume', { threadId: thread.id })
    const promptsBefore = (await isolated.received()).filter(
      (entry) => entry.method === 'session/prompt',
    ).length
    assert.ok(server.shells)
    server.shells.start(thread.id, { command: 'printf wake-fail', wakeOnExit: true }, isolated.cwd)
    const wakeFailed = await desktop.until(
      'turn/completed',
      (params) => params.threadId === thread.id,
    )
    assert.equal(wakeFailed.turn.status, 'failed')
    assert.match(
      wakeFailed.turn.error?.message ?? '',
      /did not read the Litch MCP tool list after 4 attempts.*the turn was not sent to Antigravity/,
    )
    const promptsAfter = (await isolated.received()).filter(
      (entry) => entry.method === 'session/prompt',
    ).length
    assert.equal(promptsAfter, promptsBefore, '后台唤醒未通过工具清单校验时绝不发 prompt')
    assert.deepEqual([...violations], [])
  } finally {
    await server.close()
    await isolated.restore()
  }
})

test('退避等待期间 agent 进程断连立刻中止重试，绝不因重试拉起新进程', async () => {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    CHA_BACKGROUND_SHELL: '0',
    FAKE_ACP_CAPS: APPEND_CAPS,
  })
  const baseEnv: NodeJS.ProcessEnv = {
    ...isolated.env,
    CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
    CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
  }
  let server = new AcpServer(isolated.home, baseEnv)
  try {
    let desktop = await initDesktop(server)
    const { thread } = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      dynamicTools: [MANAGER_TOOLS],
    })
    await server.close()

    server = new AcpServer(isolated.home, {
      ...baseEnv,
      FAKE_ACP_SKIP_MCP: '1',
      CHA_AGY_BRIDGE_TIMEOUT_MS: '150',
      CHA_AGY_BRIDGE_RETRY_DELAYS_MS: '4000,4000,4000',
      CHA_AGY_BRIDGE_RETRY_BUDGET_MS: '25000',
    })
    desktop = await initDesktop(server)
    await desktop.call('thread/resume', { threadId: thread.id })
    await desktop.call('turn/start', { threadId: thread.id, input: text('kill during backoff') })
    // 等首次 150ms 超时并进入 4000ms 退避等待
    await new Promise((resolve) => setTimeout(resolve, 260))
    const activeAgent = server.runtime.current()
    assert.ok(activeAgent)
    const startedBeforeKill = (await isolated.received()).filter(
      (entry) => entry.started === true,
    ).length

    const killAt = Date.now()
    activeAgent.child.kill('SIGKILL')
    const completed = await desktop.until(
      'turn/completed',
      (params) => params.threadId === thread.id,
    )
    const exitMs = Date.now() - killAt
    assert.equal(completed.turn.status, 'failed')
    assert.ok(exitMs < 1000, `退避期间进程断连应立刻退出，实际耗时 ${exitMs}ms`)
    assert.equal(server.runtime.current(), null, '断连中止重试后绝不应拉起新 agent 进程')
    const received = await isolated.received()
    assert.equal(
      received.filter((entry) => entry.started === true).length,
      startedBeforeKill,
      '绝不因重试启动新的 agent 进程',
    )
    assert.equal(received.filter((entry) => entry.method === 'session/resume').length, 2)
    assert.equal(received.filter((entry) => entry.method === 'session/prompt').length, 0)
    assert.deepEqual([...violations], [])
  } finally {
    await server.close()
    await isolated.restore()
  }
})

test('退避后排队进入 serialAttach 时若重试预算已过期，不再发起新的 session/resume', async () => {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    CHA_BACKGROUND_SHELL: '0',
    FAKE_ACP_CAPS: APPEND_CAPS,
  })
  const baseEnv: NodeJS.ProcessEnv = {
    ...isolated.env,
    CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
    CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
  }
  let server = new AcpServer(isolated.home, baseEnv)
  try {
    let desktop = await initDesktop(server)
    const { thread } = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      dynamicTools: [MANAGER_TOOLS],
    })
    await server.close()

    server = new AcpServer(isolated.home, {
      ...baseEnv,
      FAKE_ACP_SKIP_MCP: '1',
      CHA_AGY_BRIDGE_TIMEOUT_MS: '150',
      CHA_AGY_BRIDGE_RETRY_DELAYS_MS: '80,80,80',
      CHA_AGY_BRIDGE_RETRY_BUDGET_MS: '480',
    })
    desktop = await initDesktop(server)
    await desktop.call('thread/resume', { threadId: thread.id })
    await desktop.call('turn/start', { threadId: thread.id, input: text('queue expire') })
    // 首次 150ms 超时进入 80ms 退避期间，往同会话 attachLocks 队列塞入一个 350ms 占位任务
    await new Promise((resolve) => setTimeout(resolve, 180))
    const locks = (server as any).attachLocks as Map<string, Promise<unknown>>
    const blocker = new Promise<void>((resolve) => setTimeout(resolve, 350))
    locks.set(thread.id, blocker)

    const completed = await desktop.until(
      'turn/completed',
      (params) => params.threadId === thread.id,
    )
    assert.equal(completed.turn.status, 'failed')
    assert.match(
      completed.turn.error?.message ?? '',
      /did not read the Litch MCP tool list after 1 attempts.*your message was not sent/,
    )
    const received = await isolated.received()
    assert.equal(
      received.filter((entry) => entry.method === 'session/resume').length,
      2,
      '排队后预算已过期，绝不再发起第 2 次 session/resume',
    )
    assert.equal(received.filter((entry) => entry.method === 'session/prompt').length, 0)
    assert.deepEqual([...violations], [])
  } finally {
    await server.close()
    await isolated.restore()
  }
})

test('confirmManagerBridge 中 onSocketsEmpty 重复触发只能缩短、绝不延长原截止时间', async () => {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    CHA_BACKGROUND_SHELL: '0',
    FAKE_ACP_CAPS: APPEND_CAPS,
  })
  const server = new AcpServer(isolated.home, {
    ...isolated.env,
    CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
    CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
  })
  try {
    const { key } = await server.clientTools.mount('t-shorten', [MANAGER_TOOLS], false, 1)
    assert.ok(key)
    const bridge = (server.clientTools as any).bridges.get(key)
    assert.ok(bridge)
    bridge.everConnected = true
    bridge.activeSockets = 1

    const startAt = Date.now()
    // 原始截止时间仅 140ms；80ms 后（仅剩 60ms）多次触发 onSocketsEmpty，不得被延长为 300ms
    const confirming = server.clientTools.confirmManagerBridge(key, { timeoutMs: 140 })
    setTimeout(() => {
      bridge.activeSockets = 0
      const waiters = (server.clientTools as any).listings.get(key)
      if (waiters) {
        for (const waiter of waiters) waiter.onSocketsEmpty()
        for (const waiter of waiters) waiter.onSocketsEmpty()
      }
    }, 80)
    await assert.rejects(confirming, /did not read the Litch MCP tool list/)
    const elapsedMs = Date.now() - startAt
    assert.ok(
      elapsedMs < 240,
      `重复 onSocketsEmpty 不得把原 140ms 截止时间延后，实际耗时 ${elapsedMs}ms`,
    )
  } finally {
    await server.close()
    await isolated.restore()
  }
})
