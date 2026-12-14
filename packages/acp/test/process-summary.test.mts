import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { EXTENSION } from '../../protocol/src/device.mjs'
import { Projection } from '../src/projection.mjs'
import { AcpServer } from '../src/server.mjs'
import { client, dispose, isolate, violations } from './client.mjs'

function makeProjection(id = 'thread-1', cwd = '/workspace/demo') {
  const projection = new Projection({
    id,
    cwd,
    name: null,
    preview: '',
    createdAt: 1,
    updatedAt: 1,
    forkedFromId: null,
    ephemeral: false,
  })
  projection.server = 'agy'
  return projection
}

test('Projection：run_command 保留 toolSummary/toolAction 且不覆盖原始命令', () => {
  const projection = makeProjection()
  const events: Array<{ method: string; params: any }> = []
  const notify = (method: string, params: any) => events.push({ method, params })
  projection.begin(notify, 1000)

  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'cmd-1',
      kind: 'execute',
      name: 'run_command',
      title: 'rg -n unavailable packages/ui',
      status: 'in_progress',
      rawInput: {
        CommandLine: 'rg -n unavailable packages/ui',
        toolSummary: '搜索不可用提示文案',
      },
    },
    notify,
  )
  projection.update(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cmd-1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'hit line 12' } }],
      rawOutput: { exitCode: 0 },
    },
    notify,
  )

  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'cmd-2',
      kind: 'execute',
      title: 'git status',
      status: 'in_progress',
      args: { command: 'git status --short', toolAction: '查看仓库状态' },
    },
    notify,
  )
  projection.update(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cmd-2',
      status: 'completed',
      rawOutput: { exitCode: 0 },
    },
    notify,
  )

  projection.finish({ stopReason: 'end_turn' }, notify, 2000)
  const items = projection.turns[0]?.items ?? []
  assert.equal(items.length, 2)
  assert.equal(items[0].type, 'commandExecution')
  assert.equal(items[0].command, 'rg -n unavailable packages/ui')
  assert.equal(items[0].litchSummary, '搜索不可用提示文案')
  assert.equal(items[0].aggregatedOutput, 'hit line 12')
  assert.equal(items[1].type, 'commandExecution')
  assert.equal(items[1].command, 'git status --short')
  assert.equal(items[1].litchSummary, '查看仓库状态')

  const started = events.find(
    (e) => e.method === 'item/started' && e.params.item.id.endsWith(':cmd-1'),
  )
  assert.equal(started?.params.item.litchSummary, '搜索不可用提示文案')
})

test('Projection：read_file 规范化文件名与行号，防止丑陋 File 标题覆盖并保留完整路径参数', () => {
  const projection = makeProjection()
  const notify = () => {}
  projection.begin(notify, 1000)

  // 范围行号，且后续帧发回丑陋 title
  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'r-1',
      kind: 'read',
      name: 'read_file',
      title: 'File ../../../../../repo/packages/ui/src/i18n/zh-CN-hconfig.ts',
      status: 'in_progress',
      locations: [{ path: '/repo/packages/ui/src/i18n/zh-CN-hconfig.ts' }],
      rawInput: {
        Path: '/repo/packages/ui/src/i18n/zh-CN-hconfig.ts',
        StartLine: 1,
        EndLine: 297,
      },
    },
    notify,
  )
  projection.update(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'r-1',
      title: 'File ../../../../../repo/packages/ui/src/i18n/zh-CN-hconfig.ts',
      status: 'completed',
    },
    notify,
  )

  // 单行
  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'r-2',
      kind: 'read',
      name: 'read_file',
      title: 'File ../../a/demo.ts',
      status: 'completed',
      rawInput: { Path: '/repo/src/demo.ts', StartLine: 12, EndLine: 12 },
    },
    notify,
  )

  // 无行号
  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'r-3',
      kind: 'read',
      title: 'File ../../README.md',
      status: 'completed',
      locations: [{ path: '/repo/README.md' }],
    },
    notify,
  )

  projection.finish({ stopReason: 'end_turn' }, notify, 2000)
  const [first, second, third] = projection.turns[0]?.items ?? []
  assert.equal(first.tool, 'Read zh-CN-hconfig.ts #L1-297')
  assert.equal(first.arguments.Path, '/repo/packages/ui/src/i18n/zh-CN-hconfig.ts')
  assert.equal(second.tool, 'Read demo.ts #L12')
  assert.equal(third.tool, 'Read README.md')
  assert.equal(third.arguments.path, '/repo/README.md')
})

test('Projection：search_web、invoke_subagent、run_workflow 规范化投影', () => {
  const projection = makeProjection()
  const events: Array<{ method: string; params: any }> = []
  const notify = (method: string, params: any) => events.push({ method, params })
  projection.begin(notify, 1000)

  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'web-1',
      kind: 'search',
      name: 'search_web',
      title: 'Search Web',
      status: 'in_progress',
      rawInput: { query: 'ACP protocol spec' },
    },
    notify,
  )
  projection.update(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'web-1',
      status: 'completed',
    },
    notify,
  )

  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'sub-1',
      kind: 'other',
      name: 'invoke_subagent',
      title: 'invoke_subagent',
      status: 'completed',
      rawInput: { TypeName: 'research', Role: '协议调研员', Prompt: '检查扩展定义' },
    },
    notify,
  )

  projection.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'wf-1',
      kind: 'other',
      name: 'run_workflow',
      title: 'run_workflow',
      status: 'completed',
      rawInput: { Description: '并行检查全部引擎包' },
    },
    notify,
  )

  projection.finish({ stopReason: 'end_turn' }, notify, 2000)
  const [web, sub, wf] = projection.turns[0]?.items ?? []
  assert.equal(web.type, 'webSearch')
  assert.equal(web.query, 'ACP protocol spec')
  assert.deepEqual(web.action, { type: 'search', query: 'ACP protocol spec', queries: null })
  assert.equal(web.results, null)
  assert.equal('status' in web, false)
  assert.equal(
    events.some((e) => e.method === 'item/completed' && e.params.item.type === 'webSearch'),
    true,
  )

  assert.equal(sub.type, 'mcpToolCall')
  assert.equal(sub.tool, '协议调研员')
  assert.equal(sub.arguments.Role, '协议调研员')

  assert.equal(wf.type, 'mcpToolCall')
  assert.equal(wf.tool, '并行检查全部引擎包')
  assert.equal(wf.arguments.Description, '并行检查全部引擎包')
})

test('Projection：update_steps 映射为 turn/plan/updated，不留噪音条目，回放同样还原计划', () => {
  const live = makeProjection('live-1')
  const events: Array<{ method: string; params: any }> = []
  const notify = (method: string, params: any) => events.push({ method, params })
  const turn = live.begin(notify, 1000)

  live.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'steps-1',
      kind: 'other',
      name: 'update_steps',
      title: 'Run update_steps',
      status: 'in_progress',
      rawInput: {
        steps: [
          { title: '分析协议扩展', status: 'done' },
          { title: '实现 ACP 投影', status: 'in_progress' },
          { title: '跳过多余检查', status: 'skipped' },
          { title: '失败重试步骤', status: 'failed' },
          { title: '提交代码', status: 'pending' },
        ],
      },
    },
    notify,
  )
  // 后续 tool_call_update 不再带 name，同样必须静默不产生噪音条目
  live.update(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'steps-1',
      status: 'completed',
    },
    notify,
  )
  live.finish({ stopReason: 'end_turn' }, notify, 2000)

  assert.equal(live.turns[0]?.items.length, 0)
  const planEvents = events.filter((e) => e.method === 'turn/plan/updated')
  assert.equal(planEvents.length, 1)
  assert.deepEqual(planEvents[0]?.params, {
    turnId: turn.id,
    explanation: null,
    plan: [
      { step: '分析协议扩展', status: 'completed' },
      { step: '实现 ACP 投影', status: 'inProgress' },
      { step: '跳过多余检查', status: 'completed' },
      { step: '失败重试步骤', status: 'pending' },
      { step: '提交代码', status: 'pending' },
    ],
  })
  assert.deepEqual(live.plans.get(turn.id), planEvents[0]?.params.plan)

  // session/load 回放场景：不发实时通知，但记录 plans 与 litchSummary
  const replayed = makeProjection('replay-1')
  const replayEvents: any[] = []
  replayed.startReplay()
  replayed.update(
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '检查摘要' } },
    (m, p) => replayEvents.push({ m, p }),
  )
  replayed.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'replay-cmd',
      kind: 'execute',
      title: 'ls -la',
      status: 'completed',
      rawInput: { CommandLine: 'ls -la', toolSummary: '列出目录内容' },
    },
    (m, p) => replayEvents.push({ m, p }),
  )
  replayed.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'replay-steps',
      name: 'update_steps',
      status: 'completed',
      rawInput: { steps: [{ title: '检查完成', status: 'done' }] },
    },
    (m, p) => replayEvents.push({ m, p }),
  )
  replayed.endReplay()
  assert.equal(replayEvents.length, 0)
  const replayedTurn = replayed.turns[0]
  assert.ok(replayedTurn)
  assert.equal(replayedTurn.items.length, 2)
  assert.equal(replayedTurn.items[1].litchSummary, '列出目录内容')
  assert.deepEqual(replayed.plans.get(replayedTurn.id), [{ step: '检查完成', status: 'completed' }])
})

test('AcpServer：litchSummary 仅发给声明 acpControls 的连接，且持久化与 resume 还原 turn/plan/updated', async () => {
  const env = await isolate()
  const fakeScript = join(env.root, 'summary-agent.mjs')
  await writeFile(
    fakeScript,
    `
import { createInterface } from 'node:readline'
const rl = createInterface({ input: process.stdin })
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')
let seq = 0
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'agy', version: '1.5.30' } } })
    return
  }
  if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-' + (++seq) } })
    return
  }
  if (msg.method === 'session/prompt') {
    const sid = msg.params.sessionId
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'steps-1',
          name: 'update_steps',
          title: 'Run update_steps',
          status: 'completed',
          rawInput: { steps: [{ title: '执行检查', status: 'done' }] },
        },
      },
    })
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'cmd-1',
          kind: 'execute',
          title: 'echo ok',
          status: 'in_progress',
          rawInput: { CommandLine: 'echo ok', toolSummary: '打印检查结果' },
        },
      },
    })
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'cmd-1',
          status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
          rawOutput: { exitCode: 0 },
        },
      },
    })
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
    return
  }
  if (msg.method === 'session/load') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
    return
  }
  send({ jsonrpc: '2.0', id: msg.id, result: {} })
})
`,
    'utf8',
  )
  const serverEnv = { ...env.env, CHA_ACP_ARGS: `"${fakeScript}"` }
  let server = new AcpServer(env.home, serverEnv)
  const beforeViolations = violations.size
  try {
    const litch = client(server)
    const plain = client(server)
    await litch.call('initialize', {
      clientInfo: { name: 'litch', version: '1' },
      capabilities: { litchExtensions: [EXTENSION.acpControls, EXTENSION.threadCapabilities] },
    })
    await plain.call('initialize', { clientInfo: { name: 'official', version: '1' } })

    const started = await litch.call('thread/start', { cwd: env.cwd })
    const threadId = started.thread.id
    await plain.call('thread/resume', { threadId })

    await litch.call('turn/start', {
      threadId,
      input: [{ type: 'text', text: '跑检查', text_elements: [] }],
    })
    await litch.until('turn/completed', (p) => p.threadId === threadId)
    await plain.until('turn/completed', (p) => p.threadId === threadId)

    const litchCompleted = litch.notifications.find(
      (n) => n.method === 'item/completed' && n.params.item.type === 'commandExecution',
    )
    const plainCompleted = plain.notifications.find(
      (n) => n.method === 'item/completed' && n.params.item.type === 'commandExecution',
    )
    assert.equal(litchCompleted?.params.item.litchSummary, '打印检查结果')
    assert.equal(plainCompleted?.params.item.litchSummary, undefined)
    assert.equal(
      litch.notifications.some((n) => n.method === 'turn/plan/updated'),
      true,
    )

    // 关闭服务端重建实例，从 adapter.sqlite 恢复并验证 resume 还原 plan 与 litchSummary 门控
    await server.close()
    server = new AcpServer(env.home, serverEnv)
    const litch2 = client(server)
    const plain2 = client(server)
    await litch2.call('initialize', {
      clientInfo: { name: 'litch', version: '1' },
      capabilities: { litchExtensions: [EXTENSION.acpControls, EXTENSION.threadCapabilities] },
    })
    await plain2.call('initialize', { clientInfo: { name: 'official', version: '1' } })

    const readLitch = await litch2.call('thread/read', { threadId, includeTurns: true })
    const readPlain = await plain2.call('thread/read', { threadId, includeTurns: true })
    assert.equal(readLitch.thread.turns[0].items[1].litchSummary, '打印检查结果')
    assert.equal(readPlain.thread.turns[0].items[1].litchSummary, undefined)

    await litch2.call('thread/resume', { threadId, excludeTurns: true })
    const restoredPlan = await litch2.until('turn/plan/updated', (p) => p.threadId === threadId)
    assert.deepEqual(restoredPlan.plan, [{ step: '执行检查', status: 'completed' }])
    assert.equal(violations.size, beforeViolations)
  } finally {
    await dispose({ ...env, server, desktop: client(server) })
  }
})
