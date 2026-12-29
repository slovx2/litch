import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { EngineLink } from '../src/engine-link.mjs'
import { RestrictedImDispatcher } from '../src/im-dual-mode.mjs'
import type { AuthorizeTurn } from '../src/restricted-authorization.mjs'
import { restrictedRules } from '../src/restricted-rules.mjs'
import {
  parseRestrictedSessionSpec,
  RestrictedSessionRegistry,
} from '../src/restricted-session.mjs'
import { createTurnPrincipalPolicy, TurnPrincipalRegistry } from '../src/turn-principal-policy.mjs'
import { FakeEngine } from './fake-engine.mjs'
import { rig } from './helpers.mjs'

function setup(t: TestContext, harness: string, authorizeTurn?: AuthorizeTurn) {
  const env = rig({})
  t.after(() => env.close())
  const root = realpathSync(env.stateDir)
  const cwd = join(root, 'project')
  const dir = join(root, 'approved')
  mkdirSync(cwd)
  mkdirSync(join(dir, 'example'), { recursive: true })
  const file = join(dir, 'example', 'SKILL.md')
  writeFileSync(file, 'method-one')
  const sessions = new RestrictedSessionRegistry(env.device.sessionTree.store)
  const restart = () => new RestrictedSessionRegistry(env.device.sessionTree.store)
  const requests: { method: string; params: any }[] = []
  const replies: string[] = []
  const failures: string[] = []
  let threads = 0
  const link = {
    native: harness === 'codex',
    runtime: {
      engine: harness,
      capabilities: ['restricted.skillIsolation'],
      permissionPresets: [{ id: ':read-only' }],
    },
    async request(method: string, params: any) {
      requests.push({ method, params })
      if (method === 'skills/list')
        return {
          data: [
            {
              cwd,
              errors: [],
              skills: [{ path: join(root, '.agents', 'skills', 'private', 'SKILL.md') }],
            },
          ],
        }
      if (method === 'thread/start') return { thread: { id: 'thread-' + ++threads } }
      if (method === 'turn/start') return { turn: { id: 'done', status: 'completed' } }
      return {}
    },
    onClose: () => () => {},
    onNotification: () => () => {},
    close() {},
  } as unknown as EngineLink
  const dispatcher = new RestrictedImDispatcher({
    restrictedSessions: sessions,
    turnPolicies: new TurnPrincipalRegistry(),
    openEngineLink: async () => link,
    seeThread() {},
    rememberTools() {},
  })
  t.after(() => dispatcher.close())
  dispatcher.registerService({
    serviceId: 'svc',
    harness,
    cwd,
    permission: ':read-only',
    enabled: true,
    generation: 'v1',
    allowedTools: [],
    ...(authorizeTurn ? { authorizeTurn, authorizeTimeoutMs: 50 } : {}),
    resolvePrincipalPolicy: ({ senderId }) =>
      createTurnPrincipalPolicy({
        serviceId: 'svc',
        workspaceRoot: cwd,
        principalId: senderId,
        role: 'member',
      }),
  })
  let serial = 0
  const enqueue = (senderId: string) => {
    const result = dispatcher.dispatch({
      platform: 'feishu',
      botId: 'bot',
      serviceId: 'svc',
      chatId: 'group',
      chatKind: 'group',
      senderId,
      text: 'question',
      messageId: String(++serial),
      reply: async (text) => {
        replies.push(text)
      },
      onUnhandled: (failure) => {
        failures.push(failure.code)
      },
    })
    assert.equal(result.dispatched, true)
  }
  return {
    cwd,
    dir,
    file,
    sessions,
    restart,
    requests,
    replies,
    failures,
    enqueue,
    drain: () => dispatcher.queue.drainIdle(),
  }
}

test('拒单、异常、超时、非法回执均不进引擎；同群下一人重新鉴权', async (t) => {
  const seen: string[] = []
  const f = setup(t, 'codex', async ({ senderOpenId }, signal) => {
    seen.push(senderOpenId)
    if (senderOpenId === 'denied') return { allowed: false, denialMessage: '申请未通过' }
    if (senderOpenId === 'error') throw new Error('private failure')
    if (senderOpenId === 'slow')
      return new Promise((resolve) =>
        signal.addEventListener('abort', () => resolve({ allowed: true })),
      )
    if (senderOpenId === 'invalid') return { allowed: true, skillDirs: ['relative'] }
    return { allowed: true }
  })
  const senders = ['denied', 'error', 'slow', 'invalid', 'ok']
  for (const name of senders) f.enqueue(name)
  await f.drain()
  assert.deepEqual(seen, senders)
  assert.deepEqual(f.failures, Array(4).fill('IM_TURN_DENIED'))
  assert.equal(f.replies[0], '申请未通过')
  assert.equal(f.replies.length, 4)
  assert.doesNotMatch(f.replies.join(' '), /private failure/)
  assert.equal(f.requests.filter((r) => r.method === 'turn/start').length, 1)
})

for (const harness of ['codex', 'claude-code', 'agy']) {
  test(
    harness + '：同版恢复，规则、版本、同路径更新、清空白名单分别换代；重启仅找最新路由',
    async (t) => {
      let revision = 1
      let rules = 'rule-one'
      let clear = false
      const f = setup(t, harness, async () => ({
        allowed: true,
        rules,
        revision,
        skillDirs: clear ? [] : [f.dir],
      }))
      const send = async () => {
        f.enqueue('member')
        await f.drain()
      }
      await send()
      await send()
      rules = 'rule-two'
      await send()
      revision++
      await send()
      writeFileSync(f.file, 'method-two')
      await send()
      clear = true
      await send()
      assert.deepEqual(f.failures, [])
      assert.deepEqual(
        f.requests.filter((r) => r.method === 'turn/start').map((r) => r.params.threadId),
        ['thread-1', 'thread-1', 'thread-2', 'thread-3', 'thread-4', 'thread-5'],
      )
      const starts = f.requests.filter((r) => r.method === 'thread/start').map((r) => r.params)
      assert.match(JSON.stringify(starts[0]), /rule-one/)
      assert.match(JSON.stringify(starts[0]), /method-one/)
      assert.doesNotMatch(JSON.stringify(starts[1]), /rule-one/)
      assert.match(JSON.stringify(starts[3]), /method-two/)
      assert.doesNotMatch(JSON.stringify(starts[3]), /method-one/)
      assert.doesNotMatch(JSON.stringify(starts[4]), /method-two/)
      assert.deepEqual(readdirSync(f.cwd), [])
      assert.ok(f.sessions.get('thread-1')?.imOnly)
      assert.equal(f.sessions.get('thread-1')?.routeKey, undefined)
      assert.equal(
        f.restart().findByRoute('feishu:bot:svc:group:group:generation:v1')?.threadId,
        'thread-5',
      )
      if (harness === 'codex') {
        assert.equal(
          f.requests.filter((r) => r.method === 'skills/list' && r.params.forceReload === true)
            .length,
          6,
        )
        for (const { params } of f.requests.filter((r) => r.method.startsWith('thread/'))) {
          assert.equal(params.config['skills.config'][0].enabled, false)
          assert.match(params.developerInstructions, /rule-/)
        }
      } else {
        assert.equal(starts[0].dynamicTools[0].name, 'litch_isolated_skills')
        if (harness === 'agy') assert.equal(starts[0].permissions, 'acp:mode:plan')
      }
    },
  )
}

test('拒绝相对路径、文件、链接、非法开关、不可核验的目录和 Codex 清单', async (t) => {
  const f = setup(t, 'codex')
  const spec = { cwd: f.cwd, sessionMode: 'restricted', serviceId: 'svc' }
  for (const invalid of [
    { skillDirs: ['relative'] },
    { skillDirs: [f.cwd] },
    { skillDirs: [f.file] },
    { skillDirs: [join(f.cwd, 'missing')] },
    { isolateUserSkills: 1 },
    { rules: [] },
  ])
    assert.throws(
      () => parseRestrictedSessionSpec({ ...spec, ...invalid }),
      /PRINCIPAL_POLICY_INVALID/,
    )
  const isolated = parseRestrictedSessionSpec({ ...spec, skillDirs: [f.dir] })
  await assert.rejects(
    restrictedRules(isolated, 'codex', true, async () => ({ data: [] })),
    /catalog/,
  )
  await assert.rejects(
    restrictedRules(isolated, 'other', false, async () => null),
    /cannot isolate/,
  )
  await assert.rejects(
    restrictedRules(isolated, 'claude-code', false, async () => null, {
      engine: 'claude-code',
      capabilities: [],
    }),
    /cannot isolate/,
  )
  symlinkSync(f.cwd, join(f.dir, 'link'), 'junction')
  await assert.rejects(
    restrictedRules(isolated, 'agy', false, async () => null, {
      engine: 'agy',
      capabilities: ['restricted.skillIsolation'],
    }),
    /skill root/,
  )
})

test('agy 冷握手后按需核验技能隔离，核验失败或无能力时拒绝', async (t) => {
  const f = setup(t, 'agy')
  const spec = parseRestrictedSessionSpec({
    cwd: f.cwd,
    sessionMode: 'restricted',
    serviceId: 'svc',
    isolateUserSkills: true,
  })
  const cold = { engine: 'agy', cliBuild: 'unknown', capabilities: [] }
  await restrictedRules(
    spec,
    'agy',
    false,
    async (method, params) => {
      assert.equal(method, 'runtime/info')
      assert.deepEqual(params, { litchProbeAgyCapabilities: true })
      return { engine: 'agy', capabilities: ['restricted.skillIsolation'] }
    },
    cold,
  )
  for (const probe of [
    async () => cold,
    async () => {
      throw new Error('offline')
    },
  ])
    await assert.rejects(restrictedRules(spec, 'agy', false, probe, cold), /cannot isolate/)
})

test('直接受限会话启动与恢复保持规则，禁止客户端替换隔离设置', async (t) => {
  const engine = new FakeEngine('claude-code')
  engine.declaration.capabilities = ['restricted.skillIsolation']
  const env = rig({ 'claude-code': engine })
  t.after(() => env.close())
  const client = env.connect()
  await client.initialize(['harness', 'clientTools'])
  const cwd = realpathSync(env.stateDir)
  const { thread } = await client.call('thread/start', {
    harness: 'claude-code',
    cwd,
    litchRestricted: {
      sessionMode: 'restricted',
      serviceId: 'direct',
      cwd,
      isolateUserSkills: true,
      rules: 'approved',
    },
  })
  assert.match(JSON.stringify(engine.thread(thread.id).dynamicTools), /approved/)
  await client.call('thread/resume', { threadId: thread.id })
  await assert.rejects(client.call('thread/compact/start', { threadId: thread.id }), {
    message: /verified turn/,
  })
  await assert.rejects(
    client.call('thread/settings/update', { threadId: thread.id, dynamicTools: [] }),
    { message: /verified turn/ },
  )
  await assert.rejects(client.call('thread/resume', { threadId: thread.id, dynamicTools: [] }), {
    message: /device-managed/,
  })
})
