import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import {
  RESTRICTED_AUTHORIZER_EXTENSION as extension,
  RESTRICTED_AUTHORIZER_METHOD as M,
} from '../../protocol/src/restricted-authorizer.mjs'
import { imService } from '../src/im-service.mjs'
import { listenDeviceEndpoints } from '../src/sockets.mjs'
import { FakeEngine } from './fake-engine.mjs'
import { rig, TestClient } from './helpers.mjs'

const extensions = ['harness', extension]
test('真实监听入口：本机管理员可注册，代理管理员、直连身份和普通连接均无权接管或注销', async (t) => {
  const { env, next, engine } = await setup(t)
  const path =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\litch-auth-' + randomUUID()
      : join(env.stateDir, 'device.sock')
  const listeners = await listenDeviceEndpoints(
    path,
    path + '.r',
    env.device.attach.bind(env.device),
  )
  const local = await TestClient.overSocket(path)
  const proxy = await TestClient.overSocket(path + '.r')
  const reader = new TestClient((wire) => env.device.attach({ ...wire, localDeviceSocket: true }))
  const direct = new TestClient((wire) =>
    env.device.attach({ ...wire, localDeviceSocket: true }, true, {
      iss: 'issuer',
      sub: 'user',
      tenant_id: 'tenant',
      role: 'admin',
      scopes: [],
      jti: 'id',
      iat: 0,
      exp: 1,
    }),
  )
  const plain = await TestClient.overSocket(path)
  t.after(async () => {
    for (const client of [local, proxy, reader, direct, plain]) client.close()
    await Promise.all(listeners.map((listener) => listener.close()))
  })
  await plain.initialize()
  await local.initialize(extensions)
  assert.ok((await local.call('runtime/info')).device.extensions.includes(extension))
  assert.equal((await local.fails(M.register, { callback: true })).code, -32602)
  assert.deepEqual(await local.call(M.register, {}), {})
  for (const client of [proxy, reader, direct]) {
    await client.initialize(extensions)
    assert.equal((await client.call('runtime/info')).device.extensions.includes(extension), false)
    for (const method of [M.register, M.unregister])
      assert.equal((await client.fails(method, {})).data.litch, 'deviceAdminRequired')
  }
  assert.equal((await plain.fails(M.register, {})).data.litch, 'extensionRequired')
  const { frame, done } = await next(local)
  assert.equal(proxy.requests.length, 0)
  local.answer(frame.id, { allowed: true })
  await done
  assert.equal(engine.sent('turn/start').length, 1)
  assert.deepEqual(await local.call(M.unregister, {}), {})
})

async function setup(t: TestContext, required = true) {
  const engine = new FakeEngine('claude-code')
  engine.declaration.capabilities = ['restricted.skillIsolation']
  engine.handlers['turn/start'] = () => ({ turn: { id: 'done', status: 'completed' } })
  let deviceAllows = true,
    serviceAllows = true
  const env = rig(
    { 'claude-code': engine },
    {},
    { authorizeTurn: async () => ({ allowed: deviceAllows }) },
  )
  const dispatcher = env.device.restrictedIm
  const root = realpathSync(env.stateDir)
  const cwd = join(root, 'work')
  const dir = join(root, 'approved')
  mkdirSync(cwd)
  mkdirSync(dir)
  writeFileSync(join(dir, 'SKILL.md'), 'approved-method')
  const service = imService(
    'feishu',
    'bot',
    ['alice'],
    {
      cwd,
      serviceId: 'svc',
      harness: 'claude-code',
      enabled: true,
      rules: 'static',
      requireExternalAuthorizer: required,
    },
    'gen',
  )
  const install = (authorizeTimeoutMs: number) =>
    dispatcher.registerService({
      ...service,
      authorizeTimeoutMs,
      authorizeTurn: async () => ({ allowed: serviceAllows }),
    })
  install(5000)
  const connect = async () => {
    const client = new TestClient((wire) =>
      env.device.attach({ ...wire, localDeviceSocket: true }, true),
    )
    await client.initialize(extensions)
    return client
  }
  const a = await connect(),
    b = await connect()
  t.after(async () => {
    a.close()
    b.close()
    await env.close()
  })
  const failures: string[] = [],
    replies: string[] = []
  let n = 0
  const send = () => {
    const result = dispatcher.dispatch({
      platform: 'feishu',
      botId: 'bot',
      chatKind: 'group',
      serviceId: 'svc',
      chatId: 'chat',
      senderId: 'alice',
      tenantKey: 'tenant',
      senderUserId: 'user',
      senderUnionId: 'union',
      messageId: String(++n),
      text: 'private',
      reply: async (text) => {
        replies.push(text)
      },
      onUnhandled: ({ code }) => {
        failures.push(code)
      },
    })
    assert.equal(result.dispatched, true)
    return dispatcher.queue.drainIdle()
  }
  const next = async (client: TestClient) => {
    const before = new Set(client.requests)
    const done = send()
    const frame = await client.waitFor((f) => f.method === M.authorizeTurn && !before.has(f))
    return { frame, done }
  }
  return {
    env,
    a,
    b,
    send,
    next,
    failures,
    replies,
    engine,
    cwd,
    dir,
    install,
    hooks(device: boolean, service: boolean) {
      deviceAllows = device
      serviceAllows = service
    },
  }
}

test('强制鉴权：缺席、替换、注销、断开立即拒绝；旧连接无权应答或清除新连接', {
  timeout: 3500,
}, async (t) => {
  const { a, b, send, next, failures, engine } = await setup(t)
  await send()
  await a.call(M.register, {})
  const old = await next(a)
  await b.call(M.register, {})
  a.answer(old.frame.id, { allowed: true })
  await old.done
  await a.call(M.unregister, {})
  const current = await next(b)
  a.answer(current.frame.id, { allowed: true })
  a.close()
  await b.call(M.unregister, {})
  await current.done
  await send()
  await b.call(M.register, {})
  const interrupted = await next(b)
  b.close()
  await interrupted.done
  await send()
  assert.deepEqual(failures, Array(6).fill('IM_TURN_DENIED'))
  assert.equal(engine.sent('thread/start').length, 0)
  assert.equal(engine.sent('turn/start').length, 0)
})

test('多重鉴权：未强制时注册仍生效，拒绝、畸形、错误、超时和迟到均不进引擎', async (t) => {
  const f = await setup(t, false)
  await f.a.call(M.register, {})
  f.hooks(false, true)
  await f.send()
  f.hooks(true, false)
  await f.send()
  assert.equal(f.a.requests.length, 0)
  f.hooks(true, true)
  const error = { code: -32603, message: 'private-error' }
  const responses = [
    { result: { allowed: false, denialMessage: '拒绝' } },
    { error },
    { error, result: { allowed: true } },
    { result: null },
    { result: { allowed: 1 } },
    { result: { allowed: true, extra: true } },
    { result: { allowed: true, revision: {} } },
    { result: { allowed: true, rules: 2 } },
    ...['relative', f.cwd, f.cwd + '/../approved', join(f.dir, 'missing')].map((path) => ({
      result: { allowed: true, skillDirs: [path] },
    })),
  ]
  for (const response of responses) {
    const { frame, done } = await f.next(f.a)
    f.a.sendRaw(JSON.stringify({ id: frame.id, ...response }))
    await done
  }
  f.install(50)
  const slow = await f.next(f.a)
  await slow.done
  await f.a.waitFor(
    (frame) =>
      frame.method === 'serverRequest/resolved' &&
      (frame.params as { requestId: string }).requestId === slow.frame.id,
  )
  f.a.answer(slow.frame.id, { allowed: true })
  assert.deepEqual(f.failures, Array(responses.length + 3).fill('IM_TURN_DENIED'))
  assert.ok(f.replies.includes('拒绝'))
  assert.doesNotMatch(f.replies.join(' '), /private-error/)
  assert.equal(f.engine.sent('thread/start').length, 0)
  assert.equal(f.engine.sent('turn/start').length, 0)
  await f.a.call(M.unregister, {})
  await f.send()
  assert.equal(f.engine.sent('turn/start').length, 1)
})

test('鉴权放行后、会话准备期间断开也不能启动模型', async (t) => {
  const f = await setup(t)
  const start = f.engine.handlers['thread/start']
  assert.ok(start)
  f.engine.handlers['thread/start'] = (params, connection) => {
    f.a.close()
    return start(params, connection)
  }
  await f.a.call(M.register, {})
  const { frame, done } = await f.next(f.a)
  f.a.answer(frame.id, { allowed: true })
  await done
  assert.deepEqual(f.failures, ['IM_TURN_DENIED'])
  assert.equal(f.engine.sent('turn/start').length, 0)
})

test('只发送身份快照；每回合重新下发规则、版本和技能，省略时恢复静态规则', async (t) => {
  const f = await setup(t)
  await f.a.call(M.register, {})
  for (const overlay of [
    { rules: 'first', revision: 1, skillDirs: [f.dir] },
    { rules: 'second', revision: 'v2', skillDirs: [] },
    {},
  ]) {
    const { frame, done } = await f.next(f.a)
    assert.deepEqual(frame.params, {
      platform: 'feishu',
      botId: 'bot',
      serviceId: 'svc',
      chatId: 'chat',
      chatKind: 'group',
      senderOpenId: 'alice',
      tenantKey: 'tenant',
      senderUserId: 'user',
      senderUnionId: 'union',
    })
    f.a.answer(frame.id, { allowed: true, ...overlay })
    await done
  }
  assert.deepEqual(f.failures, [])
  assert.equal(f.engine.sent('turn/start').length, 3)
  const starts = f.engine.sent('thread/start').map((p) => JSON.stringify(p))
  assert.ok(starts[0] && starts[1] && starts[2])
  assert.match(starts[0], /first/)
  assert.match(starts[0], /approved-method/)
  assert.match(starts[1], /second/)
  assert.doesNotMatch(starts[1], /first|approved-method/)
  assert.match(starts[2], /static/)
  assert.doesNotMatch(starts[2], /second|approved-method/)
})
