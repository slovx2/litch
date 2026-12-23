// 真实 agy 经 Litch：会话规矩走追加系统提示、手动压缩走 /compact。模型只连接回环服务，独立 HOME、假 key。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import {
  PRESENTATION_RULES,
  PRESENTATION_SPEC,
} from '../../../protocol/src/client-tools-presentation.mjs'
import {
  TOOL_SUMMARY_NAMESPACE,
  TOOL_SUMMARY_ZH_CN,
  toolSummarySpec,
} from '../../../protocol/src/tool-summary-language.mjs'
import { AcpServer } from '../../src/server.mjs'
import { client, dispose, isolate, text, violations } from '../client.mjs'

const binary = process.env.TEST_AGY_CLI
if (!binary) throw new Error('请提供 TEST_AGY_CLI；不使用真实账号')

const MARK = 'LITCH-RULES-MARKER-4417'
const RULES_SPEC = {
  type: 'namespace',
  name: 'litch_manager',
  description: '经理看板。',
  instructions: `你是经理。${MARK}`,
  tools: [
    { type: 'function', name: 'summary', description: '看板摘要', inputSchema: { type: 'object' } },
  ],
}

test('真实 agy：规矩进系统提示且只一份，换进程接回仍在；Litch 的压缩交 /compact，下一轮带摘要', async () => {
  const isolated = await isolate({ CHA_ACP_AGENT: 'agy' })
  const mains: { system: string; contents: string }[] = []
  const http = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const main = body.tools?.some((tool: any) =>
      tool.functionDeclarations?.some((entry: any) => entry.name === 'run_command'),
    )
    if (main)
      mains.push({
        system: JSON.stringify(body.systemInstruction ?? ''),
        contents: JSON.stringify(body.contents ?? []),
      })
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(
      `data: ${JSON.stringify({
        candidates: [
          {
            content: { role: 'model', parts: [{ text: main ? `reply-${mains.length}` : 'title' }] },
            index: 0,
            finishReason: 'STOP',
          },
        ],
      })}\n\n`,
    )
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  assert.ok(address && typeof address !== 'string')
  const env = {
    PATH: process.env.PATH,
    HOME: isolated.root,
    XDG_CONFIG_HOME: isolated.root,
    XDG_STATE_HOME: isolated.root,
    XDG_CACHE_HOME: isolated.root,
    CHA_ACP_AGENT: 'agy',
    CHA_AGY_CLI: binary,
    CHA_AGY_ARGS: 'acp --disable-telemetry',
    GEMINI_API_KEY: 'fake-local-key',
    GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${address.port}`,
  }
  const open = async () => {
    const server = new AcpServer(isolated.home, env)
    const desktop = client(server)
    await desktop.call('initialize', {
      capabilities: { litchExtensions: ['acpControls', 'threadCapabilities'] },
    })
    // Litch 的登录入口只放行 Google 账号流程；这里直接让隔离进程用假 API key
    const agent = await server.runtime.agent()
    await server.ask(agent, 'authenticate', { methodId: 'gemini-api-key' })
    return { ...isolated, server, desktop }
  }
  const run = async (s: Awaited<ReturnType<typeof open>>, id: string, input: any[]) => {
    const { turn } = await s.desktop.call('turn/start', { threadId: id, input })
    return (await s.desktop.until('turn/completed', (p) => p.turn.id === turn.id)).turn
  }
  const copies = (value: string) => value.split(MARK).length - 1
  let s = await open()
  try {
    assert.equal(s.server.runtime.known?.systemPromptAppend, true)
    const started = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      dynamicTools: [RULES_SPEC],
    })
    const id = started.thread.id
    assert.equal((await run(s, id, text('hello'))).status, 'completed')
    assert.equal(copies(mains.at(-1)?.system ?? ''), 1)
    // 第一轮之后 agy 报了命令清单，会话声明能压缩
    const read = await s.desktop.call('thread/read', { threadId: id })
    assert.equal(read.thread.litchCapabilities.features.compact, true)
    assert.equal((await run(s, id, text('second'))).status, 'completed')

    const before = mains.length
    await s.desktop.call('thread/compact/start', { threadId: id })
    const { turnId } = await s.desktop.until(
      'item/started',
      (p) => p.item.type === 'contextCompaction',
    )
    const compacted = (await s.desktop.until('turn/completed', (p) => p.turn.id === turnId)).turn
    assert.equal(compacted.status, 'completed')
    assert.deepEqual(
      compacted.items.map((item: any) => item.type),
      ['contextCompaction'],
    )
    assert.ok(
      s.desktop.notifications.some(
        (n) => n.method === 'item/completed' && n.params.item?.type === 'contextCompaction',
      ),
    )
    // 压缩那次请求让模型写接续摘要
    assert.ok(mains.slice(before).some((entry) => entry.contents.includes('continuation summary')))
    assert.equal((await run(s, id, text('after'))).status, 'completed')
    assert.ok(mains.at(-1)?.contents.includes('CONTEXT_SUMMARY'))
    assert.equal(copies(mains.at(-1)?.system ?? ''), 1)
    await s.server.close()

    // 适配器重启、agy 换进程：接回时不再带规矩，agy 存着的那份还在，只有一份
    s = await open()
    await s.desktop.call('thread/resume', { threadId: id })
    assert.equal((await run(s, id, text('resumed'))).status, 'completed')
    assert.equal(copies(mains.at(-1)?.system ?? ''), 1)
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
    http.closeAllConnections()
    await new Promise<void>((resolve) => http.close(() => resolve()))
  }
})

test('真实 agy：新建英文无注入、新建中文精确一次并保留其他规则（含无工具会话），接回老中文会话保持原样', async () => {
  const isolated = await isolate({ CHA_ACP_AGENT: 'agy' })
  const mains: { system: string }[] = []
  const http = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const main = body.tools?.some((tool: any) =>
      tool.functionDeclarations?.some((entry: any) => entry.name === 'run_command'),
    )
    if (main) {
      const parts = Array.isArray(body.systemInstruction?.parts)
        ? body.systemInstruction.parts
            .map((part: any) => (typeof part?.text === 'string' ? part.text : ''))
            .join('\n')
        : JSON.stringify(body.systemInstruction ?? '')
      mains.push({ system: parts })
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(
      `data: ${JSON.stringify({
        candidates: [
          {
            content: { role: 'model', parts: [{ text: main ? `ok-${mains.length}` : 'title' }] },
            index: 0,
            finishReason: 'STOP',
          },
        ],
      })}\n\n`,
    )
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  assert.ok(address && typeof address !== 'string')
  const env = {
    PATH: process.env.PATH,
    HOME: isolated.root,
    XDG_CONFIG_HOME: isolated.root,
    XDG_STATE_HOME: isolated.root,
    XDG_CACHE_HOME: isolated.root,
    CHA_ACP_AGENT: 'agy',
    CHA_AGY_CLI: binary,
    CHA_AGY_ARGS: 'acp --disable-telemetry',
    GEMINI_API_KEY: 'fake-local-key',
    GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${address.port}`,
  }
  const server = new AcpServer(isolated.home, env)
  const desktop = client(server)
  const count = (needle: string) => (mains.at(-1)?.system ?? '').split(needle).length - 1
  const zhSpec = toolSummarySpec('zh-CN')
  assert.ok(zhSpec)
  const run = async (id: string, input: string) => {
    const { turn } = await desktop.call('turn/start', { threadId: id, input: text(input) })
    return (await desktop.until('turn/completed', (p) => p.turn.id === turn.id)).turn
  }
  try {
    await desktop.call('initialize', {
      capabilities: { litchExtensions: ['acpControls', 'threadCapabilities', 'clientTools'] },
    })
    const agent = await server.runtime.agent()
    await server.ask(agent, 'authenticate', { methodId: 'gemini-api-key' })

    // 1. 新建英文会话（不带 litch_tool_summary）：0 次，其他规则完整保留
    const enSession = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      dynamicTools: [RULES_SPEC, PRESENTATION_SPEC],
    })
    assert.equal((await run(enSession.thread.id, 'turn-en')).status, 'completed')
    assert.equal(count(TOOL_SUMMARY_ZH_CN), 0)
    assert.equal(count(TOOL_SUMMARY_NAMESPACE), 0)
    assert.equal(count(MARK), 1)
    assert.equal(count(PRESENTATION_RULES), 1)

    // 2. 新建中文会话（带 litch_tool_summary）：精确 1 次，其他规则完整保留
    const zhSession = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      dynamicTools: [RULES_SPEC, PRESENTATION_SPEC, zhSpec],
    })
    assert.equal((await run(zhSession.thread.id, 'turn-zh')).status, 'completed')
    assert.equal(count(TOOL_SUMMARY_ZH_CN), 1)
    assert.equal(count(MARK), 1)
    assert.equal(count(PRESENTATION_RULES), 1)

    // 3. 接回中文老会话：保持原样 1 次
    await desktop.call('thread/resume', { threadId: zhSession.thread.id })
    assert.equal((await run(zhSession.thread.id, 'turn-zh-resumed')).status, 'completed')
    assert.equal(count(TOOL_SUMMARY_ZH_CN), 1)
    assert.equal(count(MARK), 1)

    // 4. 无工具新会话（仅无工具命名空间）：中文精确 1 次且保留其他规则
    const plainZh = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      dynamicTools: [PRESENTATION_SPEC, zhSpec],
    })
    assert.equal((await run(plainZh.thread.id, 'plain-zh')).status, 'completed')
    assert.equal(count(TOOL_SUMMARY_ZH_CN), 1)
    assert.equal(count(PRESENTATION_RULES), 1)
    assert.deepEqual([...violations], [])
  } finally {
    await dispose({ ...isolated, server, desktop })
    http.closeAllConnections()
    await new Promise<void>((resolve) => http.close(() => resolve()))
  }
})
