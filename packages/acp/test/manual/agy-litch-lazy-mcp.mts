// 真实 agy（1.5.26 起）经 call_mcp_tool 调 Litch 工具：默认权限下不弹命令审批，只显示一条动态工具。
// 手动运行：TEST_AGY_CLI 指向官方 agy；隔离 HOME、假 key、回环模型，不读取真实登录态。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { SESSION_TOOLS } from '../../../protocol/src/client-tools-sessions.mjs'
import { AcpServer } from '../../src/server.mjs'
import { client, dispose, isolate, text, turn, violations } from '../client.mjs'

const binary = process.env.TEST_AGY_CLI
if (!binary) throw new Error('请提供 TEST_AGY_CLI；不使用真实账号')

test('真实 agy 的 call_mcp_tool 在默认权限下只交给 Litch 执行', async () => {
  const isolated = await isolate({ CHA_ACP_AGENT: 'agy' })
  let calls = 0
  const failures: unknown[] = []
  const http = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString())
      const names = (body.tools ?? []).flatMap((tool: any) =>
        (tool.functionDeclarations ?? []).map((entry: any) => entry.name),
      )
      const main = names.includes('run_command')
      if (main) calls++
      if (main && calls === 1)
        assert.ok(names.includes('call_mcp_tool'), '这版 agy 没有 call_mcp_tool')
      const parts =
        main && calls === 1
          ? [
              {
                functionCall: {
                  name: 'call_mcp_tool',
                  args: {
                    ServerName: 'litch',
                    ToolName: 'sessions_wrap_up',
                    Arguments: { suggestions: [] },
                  },
                },
              },
            ]
          : [{ text: 'done' }]
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(
        `data: ${JSON.stringify({
          candidates: [{ content: { role: 'model', parts }, index: 0, finishReason: 'STOP' }],
        })}\n\n`,
      )
    } catch (error) {
      failures.push(error)
      response.writeHead(500)
      response.end()
    }
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  assert.ok(address && typeof address !== 'string')
  const server = new AcpServer(isolated.home, {
    PATH: process.env.PATH,
    HOME: isolated.root,
    XDG_CONFIG_HOME: isolated.root,
    XDG_STATE_HOME: isolated.root,
    XDG_CACHE_HOME: isolated.root,
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    CHA_ACP_AGENT: 'agy',
    CHA_AGY_CLI: binary,
    CHA_AGY_ARGS: 'acp --disable-telemetry',
    GEMINI_API_KEY: 'fake-local-key',
    GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${address.port}`,
  })
  const desktop = client(server)
  const s = { ...isolated, server, desktop }
  try {
    await desktop.call('initialize', {
      capabilities: {
        litchExtensions: ['acpControls', 'threadCapabilities', 'clientTools'],
        litchClientTools: { namespaces: ['litch_sessions'] },
      },
    })
    await server.ask(await server.runtime.agent(), 'authenticate', { methodId: 'gemini-api-key' })
    const { thread } = await desktop.call('thread/start', {
      cwd: s.cwd,
      permissions: 'acp:mode:default',
      dynamicTools: [SESSION_TOOLS],
    })
    desktop.onRequest((request) =>
      request.method === 'item/tool/call'
        ? { success: true, contentItems: [{ type: 'inputText', text: '已收尾' }] }
        : { decision: 'decline' },
    )
    const done = await turn(s, thread.id, text('Wrap up.'))
    assert.equal(done.status, 'completed')
    assert.deepEqual(failures, [])
    assert.deepEqual(
      desktop.requests.map((request) => request.method),
      ['item/tool/call'],
    )
    const tools = done.items.filter((item: any) =>
      ['dynamicToolCall', 'commandExecution', 'mcpToolCall'].includes(item.type),
    )
    assert.equal(tools.length, 1)
    assert.equal(tools[0].type, 'dynamicToolCall')
    assert.deepEqual(tools[0].arguments, { suggestions: [] })
    assert.equal(tools[0].status, 'completed')
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
    http.closeAllConnections()
    await new Promise<void>((resolve) => http.close(() => resolve()))
  }
})
