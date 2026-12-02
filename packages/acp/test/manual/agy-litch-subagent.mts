// 真实 agy 1.5.15 起：异步子智能体跑完、父模型接着回答之后 session/prompt 才结束。Litch 回合里已有子结果，
// 不该再挂“子智能体可能仍在运行”的回读。模型只连回环服务，独立 HOME、假 key。
import assert from 'node:assert/strict'
import { createServer, type ServerResponse } from 'node:http'
import { test } from 'node:test'
import { AcpServer } from '../../src/server.mjs'
import { client, dispose, isolate, text, turn, violations } from '../client.mjs'

const binary = process.env.TEST_AGY_CLI
if (!binary) throw new Error('请提供 TEST_AGY_CLI；不使用真实账号')

test('真实 agy 子智能体结果在回合内送达：不启动后台回读', async () => {
  const isolated = await isolate({ CHA_ACP_AGENT: 'agy' })
  let mainCalls = 0
  const reply = (response: ServerResponse, parts: unknown[]) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(
      `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts }, index: 0, finishReason: 'STOP' }] })}\n\n`,
    )
  }
  const tool = (name: string, args: unknown) => [{ functionCall: { name, args } }]
  const http = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    if (JSON.stringify(body.systemInstruction ?? '').includes('CHILD_SYSTEM_PROBE')) {
      setTimeout(() => reply(response, [{ text: 'CHILD_RESULT_PROBE' }]), 1500)
      return
    }
    const main = body.tools?.some((entry: any) =>
      entry.functionDeclarations?.some((d: any) => d.name === 'invoke_subagent'),
    )
    if (!main) return reply(response, [{ text: 'Probe title' }])
    mainCalls++
    if (mainCalls === 1)
      reply(
        response,
        tool('define_subagent', {
          Name: 'test-reader',
          Description: 'Isolated background test',
          SystemPrompt: 'CHILD_SYSTEM_PROBE. Reply CHILD_RESULT_PROBE only.',
          EnableWriteTools: false,
        }),
      )
    else if (mainCalls === 2)
      reply(
        response,
        tool('invoke_subagent', {
          TypeName: 'test-reader',
          Role: 'Background reader',
          Prompt: 'Return CHILD_RESULT_PROBE only.',
          Model: 'flash_lite',
        }),
      )
    else
      reply(response, [
        { text: mainCalls === 3 ? 'Started background task.' : 'PARENT_AFTER_CHILD' },
      ])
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
      capabilities: { litchExtensions: ['acpControls', 'backgroundTasks', 'threadCapabilities'] },
    })
    // Litch 的登录入口只放行 Google 账号流程；这里直接让隔离进程用假 API key
    await server.ask(await server.runtime.agent(), 'authenticate', { methodId: 'gemini-api-key' })
    const { thread } = await desktop.call('thread/start', { cwd: s.cwd })
    desktop.onRequest(() => ({ decision: 'accept' }))
    const done = await turn(s, thread.id, text('Start a background reader.'))
    assert.equal(done.status, 'completed')
    assert.ok(
      done.items.some(
        (item: any) => item.type === 'agentMessage' && item.text.includes('PARENT_AFTER_CHILD'),
      ),
    )
    assert.equal(server.agyBackground?.tasks(thread.id).length, 0)
    assert.equal(
      desktop.notifications.some((n) => n.method === 'warning'),
      false,
    )
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
    http.closeAllConnections()
    await new Promise<void>((resolve) => http.close(() => resolve()))
  }
})
