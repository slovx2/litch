import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { AGY_ACCOUNTS } from '../../protocol/src/agy-accounts.mjs'
import type { RpcPeer } from '../../shared/src/types.mjs'
import { AntigravityRouter } from '../src/router.mjs'

const entry = fileURLToPath(new URL('../src/adapter.mjs', import.meta.url))
const run = promisify(execFile)

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'agy-startup-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const cli = join(home, 'agy.mjs')
  const log = join(home, 'requests')
  await writeFile(
    cli,
    `import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const env = process.env
for await (const line of createInterface({input: process.stdin})) {
  const {id, method} = JSON.parse(line)
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({
    method, home: env.HOME, forced: env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE,
    inherited: !!(env.GEMINI_API_KEY || env.GOOGLE_API_KEY || env.AGY_ADC_AUTH || env.GOOGLE_APPLICATION_CREDENTIALS)
  }) + '\\n')
  const result = {protocolVersion: Number(env.TEST_PROTOCOL ?? 1), agentInfo: {name:'agy', version:'1.5.30'},
    agentCapabilities: {loadSession: true, sessionCapabilities: {list:{},fork:{}}}}
  console.log(JSON.stringify({jsonrpc: '2.0', id, result}))
}`,
    { mode: 0o700 },
  )
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    CHA_ANTIGRAVITY_HOME: home,
    CHA_AGY_CLI: cli,
    AGY_ADC_AUTH: 'true',
    GOOGLE_APPLICATION_CREDENTIALS: 'fixture',
    GOOGLE_API_KEY: 'fixture',
    GEMINI_API_KEY: 'fixture',
  }
  const probe = async (overrides = {}) => {
    const { stdout } = await run(process.execPath, [entry, '--runtime-info'], {
      env: { ...env, ...overrides },
      timeout: 10_000,
    })
    return JSON.parse(stdout)
  }
  const id = randomUUID()
  const path = join(home, 'accounts.json')
  const seed = async (state: string) => {
    const data = JSON.stringify({
      accounts: [
        { id: 'default', state: 'ready', label: null },
        { id, state, current: true, email: 'a@example.invalid', label: 'A' },
      ],
    })
    await writeFile(path, data)
    return data
  }
  const check = async (count: number) => {
    const events = (await readFile(log, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    assert.equal(events.length, count)
    for (const event of events) {
      assert.equal(event.method, 'initialize')
      assert.equal(event.forced, 'true')
      assert.equal(event.inherited, false)
      assert.notEqual(event.home, home)
      assert.equal(existsSync(event.home), false)
    }
  }
  return { id, home, path, env, probe, seed, check }
}

function declaration(info: any) {
  assert.equal(info.engine, 'agy')
  assert.ok(info.protocolVersion)
  assert.equal(info.cliBuild, '1.5.30')
  assert.equal(info.features.fork, true)
  for (const key of ['harnessConfig', 'acpControls', AGY_ACCOUNTS, 'threadCapabilities'])
    assert.ok(info.extensions.includes(key), key)
}

test('--runtime-info 只握手，不读写账号、不回退默认登录，CLI 与协议错误仍阻止启动', async (t) => {
  const f = await fixture(t)
  declaration(await f.probe())
  assert.equal(existsSync(f.path), false)
  for (const state of ['mismatch', 'unavailable', 'signedOut', 'ready']) {
    const original = await f.seed(state)
    declaration(await f.probe())
    assert.equal(await readFile(f.path, 'utf8'), original)
  }
  await f.check(5)
  const missing = { CHA_AGY_CLI: join(f.home, 'missing') }
  await assert.rejects(f.probe(missing), /CLI 不可执行或未找到/)
  await assert.rejects(f.probe({ TEST_PROTOCOL: '2' }), /ACP 协议版本不符/)
  await writeFile(join(f.home, 'routing.json'), '{"authenticationMode":"apiKey"}')
  assert.equal((await f.probe(missing)).engine, 'agy')
  await f.check(6)
})

test('设备握手能发现订阅设置和账号，身份异常时不向 ACP 发送业务请求', async (t) => {
  for (const state of ['mismatch', 'signedOut', 'unavailable', 'ready']) {
    const f = await fixture(t)
    await f.seed(state)
    const router = new AntigravityRouter(f.home, { env: f.env })
    t.after(() => router.close())
    let seq = 0
    const call = async (method: string, params = {}) => {
      let reply: any
      const id = ++seq
      const peer: RpcPeer = {
        id: 'device',
        close() {},
        send(message) {
          if (!('method' in message) && message.id === id) reply = message
        },
      }
      await router.handle(peer, { id, method, params })
      if (reply.error) throw Object.assign(new Error(reply.error.message), reply.error)
      return reply.result
    }
    await call('initialize', {
      capabilities: { litchExtensions: ['harnessConfig', 'acpControls', AGY_ACCOUNTS] },
    })
    for (const info of await Promise.all([call('runtime/info'), call('runtime/info')]))
      declaration(info)
    assert.equal(
      (await call('litch/harness/config/read')).values.authenticationMode,
      'subscription',
    )
    const roster = await call('litch/acp/accounts/list')
    assert.equal(roster.current, f.id)
    assert.equal(
      roster.accounts[1].state,
      state === 'ready' && process.platform === 'darwin' ? 'unavailable' : state,
    )
    assert.equal(
      (await call('litch/acp/auth/read', { litchAgyAccountId: f.id })).status,
      'signedOut',
    )
    for (const method of ['thread/start', 'model/list', 'config/read', 'turn/start'])
      await assert.rejects(
        call(method, method === 'turn/start' ? { threadId: 'agy:acp:existing' } : {}),
        { code: -32004 },
      )
    assert.equal((await call('litch/acp/accounts/list')).current, f.id)
    await f.check(1)
  }
})
