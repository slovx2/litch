// 真实 agy 经 Litch 插话：第一条 prompt 的模型请求挂住时插一句，模型只连接回环服务，独立 HOME、假 key。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { AcpServer } from '../../src/server.mjs'
import { client, dispose, isolate, text, violations } from '../client.mjs'

const binary = process.env.TEST_AGY_CLI
if (!binary) throw new Error('请提供 TEST_AGY_CLI；不使用真实账号')

test('真实 agy 插话：同一 Litch 回合，下一次模型请求带上插话，按最后一条 prompt 收尾', async () => {
  const isolated = await isolate({ CHA_ACP_AGENT: 'agy' })
  const userTexts: string[][] = []
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const http = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const main = body.tools?.some((tool: any) =>
      tool.functionDeclarations?.some((entry: any) => entry.name === 'run_command'),
    )
    const chunk = (text: string, finish: boolean) =>
      `data: ${JSON.stringify({
        candidates: [
          {
            content: { role: 'model', parts: [{ text }] },
            index: 0,
            ...(finish ? { finishReason: 'STOP' } : {}),
          },
        ],
      })}\n\n`
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    if (!main) {
      response.end(chunk('title', true))
      return
    }
    userTexts.push(
      (body.contents ?? [])
        .filter((content: any) => content.role === 'user')
        .flatMap((content: any) => content.parts ?? [])
        .map((part: any) => String(part.text ?? '')),
    )
    if (userTexts.length === 1) {
      response.write(chunk('first-step ', false))
      await held
    }
    response.end(chunk(`reply-${userTexts.length}`, true))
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
      capabilities: { litchExtensions: ['acpControls', 'threadCapabilities'] },
    })
    // Litch 的登录入口只放行 Google 账号流程；这里直接让隔离进程用假 API key
    const agent = await server.runtime.agent()
    await server.ask(agent, 'authenticate', { methodId: 'gemini-api-key' })
    const started = await desktop.call('thread/start', { cwd: s.cwd })
    const id = started.thread.id
    assert.equal(started.thread.litchCapabilities.features.steer, true)
    const { turn } = await desktop.call('turn/start', { threadId: id, input: text('first ask') })
    await desktop.until('item/agentMessage/delta', (p) => p.delta.includes('first-step'))
    assert.deepEqual(
      await desktop.call('turn/steer', {
        threadId: id,
        expectedTurnId: turn.id,
        clientUserMessageId: 'steer-real',
        input: text('STEER also say banana'),
      }),
      { turnId: turn.id },
    )
    // agy 收到第二条 prompt 后立刻让第一条回 end_turn；Litch 回合不能在这时收尾
    await new Promise((resolve) => setTimeout(resolve, 500))
    assert.equal(
      desktop.notifications.some(
        (n) => n.method === 'turn/completed' && n.params.turn.id === turn.id,
      ),
      false,
    )
    release()
    const done = await desktop.until('turn/completed', (p) => p.turn.id === turn.id)
    assert.equal(done.turn.status, 'completed')
    assert.equal(userTexts.length, 2)
    assert.ok(userTexts[1]?.some((part) => part.includes('STEER also say banana')))
    const users = done.turn.items.filter((item: any) => item.type === 'userMessage')
    assert.deepEqual(
      users.map((item: any) => item.clientId),
      [null, 'steer-real'],
    )
    assert.ok(
      done.turn.items.some(
        (item: any) => item.type === 'agentMessage' && item.text.includes('reply-2'),
      ),
    )
    assert.equal(
      desktop.notifications.filter(
        (n) => n.method === 'turn/completed' && n.params.turn.id === turn.id,
      ).length,
      1,
    )
    assert.deepEqual([...violations], [])
  } finally {
    release()
    await dispose(s)
    http.closeAllConnections()
    await new Promise<void>((resolve) => http.close(() => resolve()))
  }
})
