// 真实 agy 经 Litch：只用隔离进程、假 key 和回环模型，核对实际提交的上下文。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { AcpServer } from '../../src/server.mjs'
import { client, dispose, isolate, text, turn, violations } from '../client.mjs'

const binary = process.env.TEST_AGY_CLI
if (!binary) throw new Error('请提供 TEST_AGY_CLI；不使用真实账号')

test('真实 agy：从第二轮分叉，实时、适配器重启、原生历史回放都不带入第三轮', async () => {
  const isolated = await isolate()
  const histories: string[][] = []
  const http = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const main = body.tools?.some((tool: any) =>
      tool.functionDeclarations?.some((entry: any) => entry.name === 'run_command'),
    )
    if (main) histories.push(JSON.stringify(body).match(/FORKTEST-[A-Z]\d+/g) ?? [])
    const parts = main
      ? [{ thought: true, text: '检查' }, { text: `FORKTEST-A${histories.length}` }]
      : [{ text: 'title' }]
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(
      `data: ${JSON.stringify({
        candidates: [{ content: { role: 'model', parts }, index: 0, finishReason: 'STOP' }],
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
  const open = async (home: string) => {
    const server = new AcpServer(home, env)
    const desktop = client(server)
    await desktop.call('initialize', { capabilities: { litchExtensions: ['threadCapabilities'] } })
    const agent = await server.runtime.agent()
    await server.ask(agent, 'authenticate', { methodId: 'gemini-api-key' })
    return { ...isolated, server, desktop }
  }
  let s = await open(isolated.home)
  try {
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const threadId = thread.id
    assert.equal(thread.litchCapabilities.features.fork, true)
    const send = async (id: string, marker: string) => {
      const done = await turn(s, id, text(`FORKTEST-${marker}`))
      assert.equal(done.status, 'completed')
      return done.id
    }
    await send(threadId, 'U1')
    const second = await send(threadId, 'U2')
    const third = await send(threadId, 'U3')
    const check = async (where: object, marker: string) => {
      const fork = await s.desktop.call('thread/fork', { threadId, ...where })
      assert.equal(fork.thread.turns.length, 2)
      await send(fork.thread.id, marker)
      assert.deepEqual(histories.at(-1), [
        'FORKTEST-U1',
        'FORKTEST-A1',
        'FORKTEST-U2',
        'FORKTEST-A2',
        `FORKTEST-${marker}`,
      ])
    }
    await check({ lastTurnId: second }, 'B1')
    await s.server.close()
    s = await open(isolated.home)
    await check({ beforeTurnId: third }, 'B2')
    await s.server.close()
    // 换一份空的适配器库，只从原生 session/load 获得回合和锚点。
    s = await open(`${isolated.root}/fresh`)
    const replay = await s.desktop.call('thread/resume', { threadId })
    assert.equal(replay.thread.turns.length, 3)
    await check({ lastTurnId: replay.thread.turns[1].id }, 'B3')
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
    http.closeAllConnections()
    await new Promise<void>((resolve) => http.close(() => resolve()))
  }
})
