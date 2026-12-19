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

test('agy 始终不读取 tools/list 时原地重试仍严格失败，绝不跳过校验或发送用户 prompt', async () => {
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
    })
    desktop = await initDesktop(server)
    const scene = { ...isolated, server, desktop }
    await desktop.call('thread/resume', { threadId: thread.id })
    const failed = await turn(scene, thread.id, text('never send prompt'))
    assert.equal(failed.status, 'failed')
    assert.match(failed.error?.message ?? '', /did not read the Litch MCP tool list/)
    const received = await isolated.received()
    const resumes = received.filter((entry) => entry.method === 'session/resume')
    const prompts = received.filter((entry) => entry.method === 'session/prompt')
    assert.equal(resumes.length, 3, '仅原地轮换重试一次，不无限重试')
    assert.notEqual(
      resumes[1]?.params?.mcpServers?.[0]?.name,
      resumes[2]?.params?.mcpServers?.[0]?.name,
    )
    assert.equal(prompts.length, 0, '桥未确认通过清单校验时绝不发送用户 prompt')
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
