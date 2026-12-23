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

test('真实 agy：toolSummary 系统提示英文无、中文精确一次、切模型保持、反复切换不叠加、切回英文清除并保留其他规则（含无工具会话）', async () => {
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

    // 场景 1：带规则与工具的会话 —— 英文无 -> 中文 1 次 -> 切模型仍 1 次 -> 切回英文无 -> 再中文 1 次 -> 切回英文无
    const started = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      dynamicTools: [RULES_SPEC, PRESENTATION_SPEC],
    })
    const id = started.thread.id
    assert.equal((await run(id, 'turn-en-1')).status, 'completed')
    assert.equal(count(TOOL_SUMMARY_ZH_CN), 0)
    assert.equal(count(MARK), 1)
    assert.equal(count(PRESENTATION_RULES), 1)

    await desktop.call('thread/resume', {
      threadId: id,
      excludeTurns: true,
      dynamicTools: [RULES_SPEC, PRESENTATION_SPEC, zhSpec],
    })
    assert.equal((await run(id, 'turn-zh-1')).status, 'completed')
    assert.equal(count(TOOL_SUMMARY_ZH_CN), 1)
    assert.equal(count(MARK), 1)
    assert.equal(count(PRESENTATION_RULES), 1)

    // 切模型后下轮保持
    const listed = await desktop.call('model/list', {})
    const otherModel = listed.data.find((entry: any) => entry.id !== started.model)?.id
    if (otherModel) {
      await desktop.call('thread/settings/update', { threadId: id, model: otherModel })
      assert.equal((await run(id, 'turn-zh-model')).status, 'completed')
      assert.equal(count(TOOL_SUMMARY_ZH_CN), 1)
      assert.equal(count(MARK), 1)
    }

    // 切回英文：彻底清除且保留其他规则
    await desktop.call('thread/resume', {
      threadId: id,
      excludeTurns: true,
      dynamicTools: [RULES_SPEC, PRESENTATION_SPEC],
    })
    assert.equal((await run(id, 'turn-en-2')).status, 'completed')
    assert.equal(count(TOOL_SUMMARY_ZH_CN), 0)
    assert.equal(count(TOOL_SUMMARY_NAMESPACE), 0)
    assert.equal(count(MARK), 1)
    assert.equal(count(PRESENTATION_RULES), 1)

    // 再次切中文并切回英文：不叠加
    await desktop.call('thread/resume', {
      threadId: id,
      excludeTurns: true,
      dynamicTools: [RULES_SPEC, PRESENTATION_SPEC, zhSpec],
    })
    assert.equal((await run(id, 'turn-zh-2')).status, 'completed')
    assert.equal(count(TOOL_SUMMARY_ZH_CN), 1)
    await desktop.call('thread/resume', {
      threadId: id,
      excludeTurns: true,
      dynamicTools: [RULES_SPEC, PRESENTATION_SPEC],
    })
    assert.equal((await run(id, 'turn-en-3')).status, 'completed')
    assert.equal(count(TOOL_SUMMARY_ZH_CN), 0)
    assert.equal(count(MARK), 1)

    // 场景 2：无工具会话（仅无工具命名空间）—— 中文 1 次 -> 切回英文 0 次，保留其他规则
    const plain = await desktop.call('thread/start', {
      cwd: isolated.cwd,
      dynamicTools: [PRESENTATION_SPEC, zhSpec],
    })
    assert.equal((await run(plain.thread.id, 'plain-zh')).status, 'completed')
    assert.equal(count(TOOL_SUMMARY_ZH_CN), 1)
    assert.equal(count(PRESENTATION_RULES), 1)
    await desktop.call('thread/resume', {
      threadId: plain.thread.id,
      excludeTurns: true,
      dynamicTools: [PRESENTATION_SPEC],
    })
    assert.equal((await run(plain.thread.id, 'plain-en')).status, 'completed')
    assert.equal(count(TOOL_SUMMARY_ZH_CN), 0)
    assert.equal(count(PRESENTATION_RULES), 1)
    assert.deepEqual([...violations], [])
  } finally {
    await dispose({ ...isolated, server, desktop })
    http.closeAllConnections()
    await new Promise<void>((resolve) => http.close(() => resolve()))
  }
})
