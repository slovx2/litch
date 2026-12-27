// 先构建 acp；Linux 下把隔离安装的 bin/codebuddy-acp-server 绝对路径作为唯一参数。
// 在独立的网络、进程、挂载空间内，只挂载运行依赖、测试脚本和只读安装包。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.argv[2] !== '--guest') {
  const root = resolve(dirname(realpathSync(process.argv[2])), '..')
  assert.equal(JSON.parse(readFileSync(resolve(root, 'package.json'))).version, '2.191.6')
  const run = spawnSync(
    'bwrap',
    [
      '--unshare-all',
      '--die-with-parent',
      '--clearenv',
      '--ro-bind',
      '/usr',
      '/usr',
      '--symlink',
      'usr/bin',
      '/bin',
      '--symlink',
      'usr/lib',
      '/lib',
      '--symlink',
      'usr/lib64',
      '/lib64',
      '--dev',
      '/dev',
      '--proc',
      '/proc',
      '--tmpfs',
      '/tmp',
      '--ro-bind',
      process.execPath,
      '/runtime/node',
      '--ro-bind',
      root,
      '/package',
      '--ro-bind',
      resolve('packages/acp/dist'),
      '/work/packages/acp/dist',
      '--ro-bind',
      resolve('packages/acp/node_modules'),
      '/work/packages/acp/node_modules',
      '--ro-bind',
      fileURLToPath(import.meta.url),
      '/work/scripts/check-managed-workbuddy.mjs',
      '--setenv',
      'HOME',
      '/tmp/home',
      '--setenv',
      'PATH',
      '/runtime:/usr/bin',
      '--chdir',
      '/work',
      '--',
      'node',
      'scripts/check-managed-workbuddy.mjs',
      '--guest',
    ],
    { stdio: 'inherit', timeout: 150000 },
  )
  assert.equal(run.status, 0)
  process.exit(0)
}

const { AcpServer } = await import('../packages/acp/dist/acp/src/server.mjs')
const { dispatch } = await import('../packages/acp/dist/acp/src/protocol.mjs')
const { credentialPath } = await import('../packages/acp/dist/acp/src/workbuddy-profile.mjs')
const home = '/tmp/adapter'
const cwd = '/tmp/project'
for (const directory of [home, cwd, process.env.HOME]) mkdirSync(directory, { mode: 0o700 })
// 网络空间只通回环；代理额外记录外连尝试，不能把刷新失败后仍然能聊天当成通过。
let outbound = 0
const trap = createServer((_req, res) => {
  outbound++
  res.writeHead(503).end()
})
trap.on('connect', (_req, socket) => {
  outbound++
  socket.destroy()
})
trap.listen(0, '127.0.0.1')
await once(trap, 'listening')
const proxy = `http://127.0.0.1:${trap.address().port}`
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  USERPROFILE: process.env.HOME,
  TMPDIR: '/tmp',
  LANG: 'C.UTF-8',
  CHA_ACP_AGENT: 'workbuddy',
  CHA_WORKBUDDY_CLI: '/package/bin/codebuddy-acp-server',
  HTTP_PROXY: proxy,
  HTTPS_PROXY: proxy,
  NO_PROXY: 'localhost,127.0.0.1',
}
// 2.191.6 的官方账号在扩展共享目录，和 .codebuddy/local_storage 是两套存储。
const stale = JSON.stringify({
  account: { uid: '123456', type: 'personal' },
  auth: { accessToken: randomUUID(), refreshToken: randomUUID(), expiresAt: 1, lastRefreshTime: 1 },
})
const cache = resolve(env.HOME, '.codebuddy/local_storage/entry_test.info')
const protectedFiles = [credentialPath(env), cache].map((path) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, stale)
  // tmpfs 的 relatime 会在首次读取旧文件时更新 atime。
  utimesSync(path, 1, 2)
  return { path, before: lstatSync(path, { bigint: true }) }
})
const records = []
let fault = 0
let readFile = false
function stream(res, chat, text) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const send = (body) =>
    res.write(`${body.type ? `event: ${body.type}\n` : ''}data: ${JSON.stringify(body)}\n\n`)
  if (chat) {
    const chunk = {
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 123,
      model: 'test',
    }
    send({
      ...chunk,
      choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
    })
    send({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    send({
      ...chunk,
      choices: [],
      usage: { prompt_tokens: 123, completion_tokens: 17, total_tokens: 140 },
    })
    res.end('data: [DONE]\n\n')
    return
  }
  const response = { id: 'resp_test', object: 'response', status: 'in_progress', output: [] }
  const item = {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    status: 'in_progress',
    content: [],
  }
  const part = { type: 'output_text', text: '', annotations: [] }
  const ids = { item_id: item.id, output_index: 0, content_index: 0 }
  send({ type: 'response.created', response })
  send({ type: 'response.in_progress', response })
  send({ type: 'response.output_item.added', output_index: 0, item })
  send({ type: 'response.content_part.added', ...ids, part })
  send({ type: 'response.output_text.delta', ...ids, delta: text })
  send({ type: 'response.output_text.done', ...ids, text })
  part.text = text
  send({ type: 'response.content_part.done', ...ids, part })
  item.status = 'completed'
  item.content = [part]
  send({ type: 'response.output_item.done', output_index: 0, item })
  send({
    type: 'response.completed',
    response: {
      ...response,
      status: 'completed',
      output: [item],
      usage: { input_tokens: 123, output_tokens: 17, total_tokens: 140 },
    },
  })
  res.end()
}
async function gateway(name) {
  const credential = randomUUID()
  const models = ['responses', 'chat'].map((api) => ({
    id: `${name}-${api}`,
    name: api,
    api,
    supportsToolCall: true,
    supportsReasoning: true,
    maxInputTokens: 128000,
    maxOutputTokens: 8192,
  }))
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    const { model } = JSON.parse(body)
    const chat = req.url === '/v1/chat/completions'
    const title = req.headers['x-agent-purpose'] === 'conversation_topic'
    records.push({
      name,
      model,
      title,
      body,
      route: req.url,
      auth:
        req.headers.authorization === `Bearer ${credential}` &&
        req.headers['x-api-key'] === credential,
    })
    if (!title && readFile) {
      readFile = false
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const send = (choices, usage) =>
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-tool',
            model,
            object: 'chat.completion.chunk',
            created: 123,
            choices,
            usage,
          })}\n\n`,
        )
      send([
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: randomUUID(),
                type: 'function',
                function: {
                  name: 'Read',
                  arguments: JSON.stringify({ file_path: resolve(cwd, 'example.txt') }),
                },
              },
            ],
          },
          finish_reason: null,
        },
      ])
      send([{ index: 0, delta: {}, finish_reason: 'tool_calls' }])
      send([], { prompt_tokens: 123, completion_tokens: 17, total_tokens: 140 })
      res.end('data: [DONE]\n\n')
      return
    }
    if (!title && fault === 'empty') return stream(res, true, '')
    if (!title && fault === 'disconnect') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'chatcmpl-fail',
            object: 'chat.completion.chunk',
            model,
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: 'unfinished' },
                finish_reason: null,
              },
            ],
          }) +
          '\n\n',
      )
      setTimeout(() => res.destroy(), 110)
      return
    }
    if (!title && fault) {
      res.writeHead(fault, { 'Content-Type': 'application/json', 'Retry-After': '1' })
      res.end('{"error":{"message":"mock failure"}}')
      return
    }
    stream(res, chat, title ? '{"isNewTopic":true,"title":"Test"}' : `answer-${name}`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    server,
    provider: {
      harness: 'workbuddy',
      providerId: name,
      defaultModel: models[0].id,
      models,
      credential,
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      catalogVersion: name,
    },
  }
}
const a = await gateway('first'),
  b = await gateway('second')
let engine
async function boot(provider, adapterHome = home) {
  engine = new AcpServer(adapterHome, env, null, undefined, false, provider)
  const peer = { id: 'test', send() {}, close() {} }
  const call = (method, params = {}) => dispatch(engine, peer, method, params)
  await engine.runtime.agent()
  assert.equal(
    readdirSync(adapterHome).some((name) => name.startsWith('host-product-')),
    false,
  )
  assert.equal(engine.latestCatalog(), null)
  return call
}
async function turn(call, threadId, text, model, status = 'completed') {
  const { turn } = await call('turn/start', { threadId, input: [{ type: 'text', text }], model })
  await engine.live.get(threadId).running.done
  assert.equal(turn.status, status, turn.error?.message)
}
try {
  const first = await boot(a.provider)
  const { thread } = await first('thread/start', { cwd })
  assert.deepEqual(
    (await first('model/list')).data.map((m) => m.id),
    a.provider.models.map((m) => m.id),
  )
  await turn(first, thread.id, 'old-question', 'first-responses')
  await turn(first, thread.id, 'old-chat', 'first-chat')
  const { thread: native } = await first('thread/start', { cwd })
  await turn(first, native.id, 'native-question', 'first-chat')
  await engine.close()
  const boundary = records.length
  const second = await boot(b.provider)
  assert.ok(engine.runtime.current().caps.resume)
  const resumed = await second('thread/resume', { threadId: thread.id })
  assert.equal(resumed.model, 'second-responses')
  assert.equal(resumed.thread.cwd, cwd)
  assert.ok(JSON.stringify(resumed.thread.turns).includes('old-question'))
  assert.deepEqual(
    (await second('model/list')).data.map((m) => m.id),
    b.provider.models.map((m) => m.id),
  )
  await assert.rejects(
    second('turn/start', {
      threadId: thread.id,
      input: [{ type: 'text', text: 'invalid' }],
      model: 'first-chat',
    }),
    { code: -32602 },
  )
  await turn(second, thread.id, 'new-question')
  await turn(second, thread.id, 'new-chat', 'second-chat')
  writeFileSync(resolve(cwd, 'example.txt'), 'tool-result-marker')
  for (fault of ['empty', 401, 'disconnect']) {
    const { thread: isolated } = await second('thread/start', { cwd })
    const before = records.length
    readFile = true
    await turn(
      second,
      isolated.id,
      'read-example',
      'second-chat',
      fault === 'empty' ? 'completed' : 'failed',
    )
    assert.ok(records.slice(before).some((r) => !r.title && r.body.includes('tool-result-marker')))
  }
  for (fault of [401, 402, 403, 429, 'disconnect']) {
    const before = records.length
    await turn(second, thread.id, `fault-${fault}`, 'second-chat', 'failed')
    assert.ok(records.length > before)
    if (fault === 'disconnect')
      assert.ok(records.slice(before).every((r) => r.title || r.route === '/v1/chat/completions'))
  }
  await engine.close()
  // 新适配器库没有会话记录，只能从原生 projects 经 session/list + session/load 回放。
  fault = 0
  const fresh = await boot(b.provider, '/tmp/fresh')
  assert.ok(engine.runtime.current().caps.loadSession)
  const loaded = await fresh('thread/resume', { threadId: native.id })
  assert.equal(loaded.model, 'second-responses')
  assert.equal(loaded.thread.cwd, cwd)
  assert.ok(JSON.stringify(loaded.thread.turns).includes('native-question'))
  assert.ok(JSON.stringify(loaded.thread.turns).includes('answer-first'))
  await turn(fresh, native.id, 'continue-native')
  await engine.close()
  engine = undefined
  assert.ok(
    records.some((r) => r.body.includes('native-question') && r.body.includes('continue-native')),
  )
  assert.equal(outbound, 0, '托管模式尝试访问外部服务')
  for (const { path, before } of protectedFiles) {
    const after = lstatSync(path, { bigint: true })
    assert.equal(after.atimeNs, before.atimeNs, '读取了官方缓存')
    assert.equal(after.ctimeNs, before.ctimeNs, '改写了官方缓存')
    assert.equal(after.ino, before.ino)
    assert.deepEqual(readdirSync(dirname(path)), [basename(path)])
    assert.ok(readFileSync(path, 'utf8') === stale)
  }
  assert.ok(
    records
      .slice(boundary)
      .every(
        (r) =>
          r.name === 'second' &&
          !r.body.includes(a.provider.credential) &&
          a.provider.models.every((m) => !r.body.includes(m.id)),
      ),
  )
  assert.ok(
    records
      .slice(boundary)
      .some(
        (r) =>
          r.body.includes('old-question') &&
          r.body.includes('answer-first') &&
          r.body.includes('new-question'),
      ),
  )
  for (const r of records) {
    assert.ok(r.auth)
    assert.equal(r.route, r.model.endsWith('-chat') ? '/v1/chat/completions' : '/v1/responses')
    assert.ok(r.model.startsWith(`${r.name}-`))
  }
  for (const { provider } of [a, b])
    for (const { id } of provider.models) assert.ok(records.some((r) => !r.title && r.model === id))
  for (const entry of readdirSync('/tmp', { recursive: true })) {
    const path = resolve('/tmp', entry)
    if (!lstatSync(path).isFile()) continue
    const contents = readFileSync(path)
    assert.ok(
      !contents.includes(a.provider.credential) && !contents.includes(b.provider.credential),
      '隔离目录存在残留凭证',
    )
  }
  console.log(
    'WorkBuddy 2.191.6：旧登录隔离、零外连、双路、双头、握手清理、跨服务商恢复与回放、401/402/403/429 及断流通过，请求数',
    records.length,
  )
} finally {
  await engine?.close()
  trap.close()
  a.server.close()
  b.server.close()
}
