// 构建 ACP、Antigravity 与设备后，显式给 TEST_AGY_CLI 指向隔离的官方 agy。
// 模拟 OAuth、身份与额度；官方 CLI 在同一个隔离 HOME 向同一回环模型发请求。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { startWebSocketTransport } from '../packages/acp/dist/shared/src/transports.mjs'
import { AntigravityRouter } from '../packages/antigravity/dist/antigravity/src/router.mjs'
import { unixConnector } from '../packages/device/dist/packages/device/src/sockets.mjs'
import { FakeControl, managed } from '../packages/device/dist/packages/device/test/fake-control.mjs'
import { rig } from '../packages/device/dist/packages/device/test/helpers.mjs'
import { agyAccountOf } from '../packages/device/dist/packages/protocol/src/agy-accounts.mjs'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
} from '../packages/device/dist/packages/protocol/src/manager.mjs'

const supplied = process.env.TEST_AGY_CLI
assert.ok(process.platform === 'darwin' && supplied?.startsWith('/'))
const root = realpathSync(mkdtempSync('/tmp/laga-'))
process.env.TMPDIR = root
const artifacts = fileURLToPath(new URL('../.artifacts/', import.meta.url))
mkdirSync(artifacts, { recursive: true })
const tools = mkdtempSync(join(artifacts, 'agy-accounts-'))
const binary = join(tools, 'official-agy')
copyFileSync(supplied, binary)
chmodSync(binary, 0o700)
const wrapper = join(tools, 'accounts-cli.mjs')
copyFileSync(fileURLToPath(new URL('./fixture-agy-accounts-cli.mjs', import.meta.url)), wrapper)
chmodSync(wrapper, 0o700)
const work = join(root, 'work')
const state = join(root, 'device')
const upstream = join(root, 'agy.sock')
mkdirSync(work)
const requests = []
const httpObservations = []
let gate
let forceGates
const model = createServer(async (req, res) => {
  try {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const context = JSON.stringify(body.contents ?? [])
    const user = (body.contents ?? [])
      .filter((row) => row.role === 'user')
      .map((row) => row.parts?.map((part) => part.text ?? '').join('\n') ?? '')
    const prompt = user.findLast((row) => row.includes('<USER_REQUEST>')) ?? user.at(-1) ?? ''
    const wire = req.headers['x-goog-api-key'] ?? req.url
    const key = Object.entries({
      A: 'fixture-account-a',
      B: 'fixture-account-b',
      C: 'fixture-account-c',
      default: 'fixture-device',
    }).find(([, value]) => wire.includes(value))?.[0]
    httpObservations.push({
      key,
      prompt: prompt.slice(0, 180),
      tags: context.match(/ACCOUNT_[A-Z_]+/g),
    })
    if (JSON.stringify(body.tools ?? []).includes('run_command')) {
      requests.push({
        key,
        context,
        prompt,
        managerTools: JSON.stringify(body.tools).includes('manager_summary'),
      })
      if (prompt.includes('ACCOUNT_HOLD') && gate) {
        gate.started.resolve()
        await gate.release.promise
      }
      if (forceGates) {
        for (const [tag, entry] of Object.entries(forceGates)) {
          if (prompt.includes(tag)) {
            entry.started.resolve()
            await entry.release.promise
          }
        }
      }
    }
    const result = JSON.stringify({
      candidates: [
        {
          content: { role: 'model', parts: [{ text: '模拟回合完成。' }] },
          finishReason: 'STOP',
          index: 0,
        },
      ],
      usageMetadata: { promptTokenCount: 32, candidatesTokenCount: 5, totalTokenCount: 37 },
    })
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(`data: ${result}\n\n`)
  } catch {
    res.writeHead(500).end()
  }
})
model.listen(0, '127.0.0.1')
await once(model, 'listening')
const env = {
  HOME: root,
  USERPROFILE: root,
  TMPDIR: root,
  PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
  CHA_AGY_CLI: wrapper,
  AGY_ACCOUNTS_FIXTURE: root,
  AGY_ACCOUNTS_REAL: binary,
  GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${model.address().port}`,
  HTTP_PROXY: 'http://127.0.0.1:9',
  HTTPS_PROXY: 'http://127.0.0.1:9',
  ALL_PROXY: 'http://127.0.0.1:9',
  NO_PROXY: '127.0.0.1,localhost',
}
let router, transport, dev, client
const version = execFileSync(process.execPath, [wrapper, '--version'], {
  env,
  encoding: 'utf8',
}).trim()
assert.match(version, /1\.5\.(?:2[56]|30|32)(?!\d)/)
console.log(`官方 agy ${version}，仅回环模型`)
const open = async () => {
  router = new AntigravityRouter(join(root, 'router'), { env })
  transport = await startWebSocketTransport(
    `unix://${upstream}`,
    router.handle.bind(router),
    router.closePeer.bind(router),
  )
  dev = rig(
    {},
    { settleMs: 600, listTimeoutMs: 5000 },
    {
      stateDir: state,
      control: new FakeControl([managed('agy')]),
      dial: () => unixConnector(upstream),
    },
  )
  client = dev.connect()
  await client.initialize([
    'harness',
    'threadCapabilities',
    'acpControls',
    'litchAgyAccounts',
    'litchManager',
    'litchManagerResetTarget',
    'sessionTree',
    'deviceTasks',
  ])
}
const close = async () => {
  client?.close()
  await dev?.device.close()
  await transport?.close()
  await router?.close()
}
const waitDevice = () =>
  until(async () => {
    try {
      await client.call('litch/acp/accounts/list', { harness: 'agy' })
      return true
    } catch (error) {
      if (error.data?.litch !== 'harnessUnavailable') throw error
      return false
    }
  }, '设备识别 agy')
const scope = (id) => ({ harness: 'agy', litchAgyAccountId: id })
// 独立空目录直接跑未模拟的官方 session/list 和 --login：只确认生成链接，随即取消。
async function officialLogin() {
  const cli = join(tools, 'sandbox-agy')
  writeFileSync(
    cli,
    '#!/bin/sh\nexec /usr/bin/sandbox-exec -p "$AGY_PROBE_PROFILE" "$AGY_ACCOUNTS_REAL" "$@" --disable-telemetry\n',
    { mode: 0o700 },
  )
  const home = join(root, 'probe')
  const server = new AntigravityRouter(join(home, 'adapter'), {
    env: {
      ...env,
      HOME: home,
      USERPROFILE: home,
      CHA_AGY_CLI: cli,
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
      AGY_PROBE_PROFILE: `(version 1)
(allow default)
(deny network-outbound)
(deny mach-lookup (global-name "com.apple.securityd" "com.apple.secd"))
(deny file-read* file-write* (subpath "/Users"))
(deny process-exec (literal "/usr/bin/open" "/usr/bin/security"))`,
    },
  })
  let reply
  const peer = {
    id: 'probe',
    close() {},
    send: (message) => {
      if (!message.method) reply = message
    },
  }
  const call = async (method, params) => {
    reply = null
    await server.handle(peer, { id: 1, method, params })
    assert.ok(reply && !reply.error, `${method} 失败（${reply?.error?.code}）`)
    return reply.result
  }
  try {
    await call('initialize', {
      capabilities: { litchExtensions: ['acpControls', 'litchAgyAccounts'] },
    })
    const { account } = await call('litch/acp/accounts/add', { label: '临时账号' })
    const { login } = await call('litch/acp/auth/authenticate', {
      ...scope(account.id),
      methodId: 'oauth-personal',
    })
    assert.ok(login.url.startsWith('https://accounts.google.com/'))
    await call('litch/acp/auth/cancel', { ...scope(account.id), attemptId: login.attemptId })
    assert.deepEqual(
      readdirSync(join(home, '.gemini', 'antigravity-cli', 'litch-account-credentials')),
      [],
    )
    console.log('通过：官方 CLI 独立文件模式预检、生成链接和取消回收，未提交授权码。')
  } finally {
    await server.close()
  }
}
const input = (text) => [{ type: 'text', text, text_elements: [] }]
const until = async (test, name, ms = 35_000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await test()) return
    await sleep(30)
  }
  assert.fail(`等待超时：${name}`)
}
const begin = async (id) => {
  const { login: one } = await client.call('litch/acp/auth/authenticate', {
    ...scope(id),
    methodId: 'oauth-personal',
  })
  assert.match(one.url, /^https:\/\/accounts.google.com\//)
  return { ...scope(id), attemptId: one.attemptId }
}
const login = async (id, code) =>
  client.call('litch/acp/auth/continue', {
    ...(await begin(id)),
    authorizationCode: code,
  })
const start = async (id) =>
  (await client.call('thread/start', { ...scope(id), cwd: work })).thread.id
const turn = async (id, text) => {
  const result = await client.call('turn/start', { threadId: id, input: input(text) })
  const completed = () =>
    client.notifications.find(
      (frame) =>
        frame.method === 'turn/completed' &&
        frame.params.threadId === id &&
        frame.params.turn.id === result.turn.id,
    )
  await until(completed, text)
  const final = completed().params.turn
  assert.equal(
    final.status,
    'completed',
    JSON.stringify({ text, error: final.error, httpObservations }),
  )
}
const expectKey = (marker, key) =>
  assert.equal(
    requests.find((row) => row.prompt.includes(marker))?.key,
    key,
    JSON.stringify({
      marker,
      httpObservations,
      tail: client.notifications
        .filter((frame) => ['warning', 'error', 'turn/completed'].includes(frame.method))
        .slice(-5),
    }),
  )
try {
  await officialLogin()
  await open()
  await waitDevice()
  const add = async (label) =>
    (await client.call('litch/acp/accounts/add', { harness: 'agy', label })).account.id
  const select = (id) => client.call('litch/acp/accounts/select', scope(id))
  const a = await add('试验甲')
  const b = await add('试验乙')
  const quota = async (id, percent) => {
    const value = await client.call('account/rateLimits/read', scope(id))
    assert.equal(value.rateLimitsByLimitId['agy:model-5h'].primary.usedPercent, percent)
  }
  const original = await start('default')
  await turn(original, 'ACCOUNT_ORIGINAL_D')
  expectKey('ACCOUNT_ORIGINAL_D', 'default')
  await login(a, 'A')
  await select(a)
  const shared = join(root, '.gemini', 'antigravity-cli')
  const deviceToken = join(shared, 'antigravity-oauth-token')
  const active = join(shared, 'litch-account-credentials', 'active', '.gemini', 'antigravity-cli')
  const summary = 'conversation_summaries.db'
  assert.equal(realpathSync(join(active, summary)), realpathSync(join(shared, summary)))
  assert.ok(!readdirSync(active).some((name) => name.startsWith(`${summary}-`)))
  // 模拟独立的普通 agy 在 A 生效时把设备登录 D 刷回原位，再让所有 ACP 重新读取。
  writeFileSync(deviceToken, 'D')
  await close()
  await open()
  await waitDevice()
  await client.call('thread/resume', { threadId: original })
  await turn(original, 'ACCOUNT_AFTER_REFRESH_A')
  expectKey('ACCOUNT_AFTER_REFRESH_A', 'A')
  assert.ok(
    requests.some(
      (row) =>
        row.prompt.includes('ACCOUNT_AFTER_REFRESH_A') &&
        row.context.includes('ACCOUNT_ORIGINAL_D'),
    ),
  )
  assert.ok((await client.call('model/list', scope(a))).data.length > 0)
  const restricted = await client.call('thread/start', {
    ...scope(a),
    cwd: work,
    dynamicTools: [
      {
        type: 'namespace',
        name: 'litch_isolated_skills',
        description: 'Restricted',
        instructions: 'Fixture',
        tools: [],
      },
    ],
  })
  assert.ok(restricted.thread.id)
  const ordinary = await start(a)
  assert.equal(agyAccountOf(ordinary), 'default')
  await turn(ordinary, 'ACCOUNT_FIRST_A')
  await quota(a, 20)
  const { manager } = await client.call('litch/manager/create', {
    harness: 'agy',
    name: '共享账号经理夹具',
    cwd: work,
    scope: '',
    rules: '',
    template: 'blank',
    model: null,
    effort: null,
    permission: null,
    dispatch: { ...MANAGER_DEFAULT_DISPATCH },
    contact: { ...MANAGER_DEFAULT_CONTACT },
    firstTask: 'ACCOUNT_MANAGER_A',
  })
  await until(() => requests.some((row) => row.prompt.includes('ACCOUNT_MANAGER_A')), '经理首轮')
  await until(() => !dev.device.sessionTree.isActive(manager.threadId), '经理空闲')
  const line = await client.call('litch/session/start', {
    parentThreadId: manager.threadId,
    kind: 'fresh',
    title: '首条工作线',
    prompt: 'ACCOUNT_LINE_A',
    wakeParent: false,
  })
  await until(() => requests.some((row) => row.prompt.includes('ACCOUNT_LINE_A')), '工作线首轮')
  await until(() => !dev.device.sessionTree.isActive(line.threadId), '工作线空闲')
  expectKey('ACCOUNT_MANAGER_A', 'A')
  expectKey('ACCOUNT_LINE_A', 'A')
  const launches = readFileSync(join(root, 'launches'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  for (const kind of ['session', 'managed', 'restricted', 'quota', 'catalog']) {
    assert.ok(
      launches.some(
        (item) =>
          item.kind === kind &&
          item.identity === 'A' &&
          item.path === join(active, 'antigravity-oauth-token'),
      ),
      JSON.stringify({ kind, launches }),
    )
  }
  console.log('通过：普通、受管、受限、模型目录与额度均指向同一私有登录。')

  await login(b, 'B')
  assert.equal((await client.call('litch/acp/accounts/list', { harness: 'agy' })).current, a)
  await select(b)
  await quota(b, 70)
  gate = { started: Promise.withResolvers(), release: Promise.withResolvers() }
  const held = turn(ordinary, 'ACCOUNT_HOLD_B')
  let refresh
  try {
    await Promise.race([
      gate.started.promise,
      sleep(15_000).then(() => assert.fail('回合未到回环')),
    ])
    const c = await add('试验丙')
    const pending = await begin(c)
    const parallel = await start(b)
    await turn(parallel, 'ACCOUNT_PARALLEL_B')
    expectKey('ACCOUNT_PARALLEL_B', 'B')
    await client.call('litch/acp/auth/continue', { ...pending, authorizationCode: 'C' })
    await login(a, 'A')
    await assert.rejects(login(a, 'C'), { message: /已在列表中/ })
    await client.call('litch/acp/auth/cancel', await begin(a))
    await client.call('litch/acp/accounts/delete', scope(c))
    await assert.rejects(select(a), { code: -32071 })
    refresh = { ...(await begin(b)), authorizationCode: 'B' }
    await assert.rejects(client.call('litch/acp/auth/continue', refresh), { code: -32071 })
    assert.equal((await client.call('litch/acp/accounts/list', { harness: 'agy' })).current, b)
  } finally {
    gate.release.resolve()
  }
  await held
  await client.call('litch/acp/auth/continue', refresh)
  expectKey('ACCOUNT_HOLD_B', 'B')
  const hasHistory = (marker, history) =>
    requests.some((row) => row.prompt.includes(marker) && row.context.includes(history))
  assert.ok(hasHistory('ACCOUNT_HOLD_B', 'ACCOUNT_FIRST_A'))
  await turn(manager.threadId, 'ACCOUNT_MANAGER_B')
  await turn(line.threadId, 'ACCOUNT_LINE_B')
  expectKey('ACCOUNT_MANAGER_B', 'B')
  expectKey('ACCOUNT_LINE_B', 'B')
  assert.ok(hasHistory('ACCOUNT_MANAGER_B', 'ACCOUNT_MANAGER_A'))
  assert.ok(hasHistory('ACCOUNT_LINE_B', 'ACCOUNT_LINE_A'))

  const { task } = await client.call('litch/task/create', {
    name: '共享账号定时夹具',
    prompt: 'ACCOUNT_TASK_B',
    schedule: { type: 'interval', minutes: 60 },
    timezone: 'UTC',
    target: {
      kind: 'newThread',
      harness: 'agy',
      cwd: work,
      workspaceId: null,
      settings: { model: null, effort: null, permission: null },
    },
  })
  const { run } = await client.call('litch/task/runNow', { id: task.id })
  await until(
    async () =>
      (await client.call('litch/task/runs/list', { taskId: task.id })).data.some(
        (row) => row.id === run.id && row.status === 'succeeded',
      ),
    '定时任务跟随 B',
  )
  expectKey('ACCOUNT_TASK_B', 'B')
  await select(a)
  await quota(a, 20)
  await client.call('thread/resume', { threadId: ordinary })
  await turn(ordinary, 'ACCOUNT_BACK_A')
  expectKey('ACCOUNT_BACK_A', 'A')
  assert.ok(hasHistory('ACCOUNT_BACK_A', 'ACCOUNT_HOLD_B'))
  assert.equal((await client.call('litch/acp/accounts/list', { harness: 'agy' })).current, a)
  await login(a, 'A')
  writeFileSync(join(root, 'fixture-native'), 'A')
  await assert.rejects(select('default'), (error) =>
    /当前账号未切换.*已保存账号/.test(error.message),
  )
  const roster = await client.call('litch/acp/accounts/list', { harness: 'agy' })
  assert.equal(roster.current, a)
  assert.equal(roster.accounts[0].state, 'mismatch')
  await turn(ordinary, 'ACCOUNT_ROLLBACK_A')
  expectKey('ACCOUNT_ROLLBACK_A', 'A')
  await login('default', 'D')
  await turn(ordinary, 'ACCOUNT_NATIVE_D')
  expectKey('ACCOUNT_NATIVE_D', 'default')
  await select(a)
  await select('default')
  await turn(ordinary, 'ACCOUNT_NATIVE_AGAIN')
  assert.equal(readFileSync(deviceToken, 'utf8'), 'D')
  console.log('通过：设备登录刷新后重启，原会话、模型目录、额度使用所选账号；新旧会话共享原库。')
  expectKey('ACCOUNT_NATIVE_AGAIN', 'default')
  assert.ok(hasHistory('ACCOUNT_NATIVE_AGAIN', 'ACCOUNT_ROLLBACK_A'))

  // 真实官方 agy 显式强切：普通会话与受管经理同时阻塞回合时停止旧工作、切换并重接历史
  await select(a)
  const listedBeforeForce = await client.call('litch/acp/accounts/list', { harness: 'agy' })
  assert.equal(listedBeforeForce.forceSelect, true)
  assert.equal(listedBeforeForce.current, a)
  forceGates = {
    ACCOUNT_FORCE_ORDINARY: { started: Promise.withResolvers(), release: Promise.withResolvers() },
    ACCOUNT_FORCE_MANAGER: { started: Promise.withResolvers(), release: Promise.withResolvers() },
  }
  try {
    const heldOrd = await client.call('turn/start', {
      threadId: ordinary,
      input: input('ACCOUNT_FORCE_ORDINARY'),
    })
    const heldMgr = await client.call('turn/start', {
      threadId: manager.threadId,
      input: input('ACCOUNT_FORCE_MANAGER'),
    })
    await Promise.race([
      Promise.all([
        forceGates.ACCOUNT_FORCE_ORDINARY.started.promise,
        forceGates.ACCOUNT_FORCE_MANAGER.started.promise,
      ]),
      sleep(20_000).then(() => assert.fail('强切前置普通/经理回合未到回环')),
    ])
    await assert.rejects(
      client.call('litch/acp/accounts/select', { ...scope(b), expectedCurrent: a }),
      { code: -32071 },
    )
    await assert.rejects(
      client.call('litch/acp/accounts/select', {
        ...scope(b),
        expectedCurrent: 'default',
        force: true,
      }),
      { code: -32004, message: /当前账号已变化/ },
    )
    const forced = await client.call('litch/acp/accounts/select', {
      ...scope(b),
      expectedCurrent: a,
      force: true,
    })
    assert.deepEqual(forced, { current: b })
    for (const [tid, turnId] of [
      [ordinary, heldOrd.turn.id],
      [manager.threadId, heldMgr.turn.id],
    ]) {
      await until(
        () =>
          client.notifications.some(
            (frame) =>
              frame.method === 'turn/completed' &&
              frame.params.threadId === tid &&
              frame.params.turn.id === turnId &&
              frame.params.turn.status === 'interrupted',
          ),
        `强切中断 ${tid}`,
      )
    }
  } finally {
    for (const entry of Object.values(forceGates)) entry.release.resolve()
    forceGates = undefined
  }
  await quota(b, 70)
  await turn(ordinary, 'ACCOUNT_AFTER_FORCE_ORDINARY')
  await turn(manager.threadId, 'ACCOUNT_AFTER_FORCE_MANAGER')
  await turn(line.threadId, 'ACCOUNT_AFTER_FORCE_LINE')
  expectKey('ACCOUNT_AFTER_FORCE_ORDINARY', 'B')
  expectKey('ACCOUNT_AFTER_FORCE_MANAGER', 'B')
  expectKey('ACCOUNT_AFTER_FORCE_LINE', 'B')
  assert.ok(hasHistory('ACCOUNT_AFTER_FORCE_ORDINARY', 'ACCOUNT_NATIVE_AGAIN'))
  assert.ok(hasHistory('ACCOUNT_AFTER_FORCE_MANAGER', 'ACCOUNT_MANAGER_B'))
  assert.ok(hasHistory('ACCOUNT_AFTER_FORCE_LINE', 'ACCOUNT_LINE_B'))
  const tasksAfterForce = await client.call('litch/task/list', {})
  assert.ok(tasksAfterForce.data.some((row) => row.id === task.id && row.status === 'active'))
  console.log(
    '通过：真实隔离官方 agy 显式强切停止普通与经理在途回合，切到 B 后重接原历史且定时任务配置完整。',
  )
  console.log('通过：重登当前账号后，原生登录重复时回滚；默认账号重新授权和再次切回均保留原会话。')
  console.log(
    '通过：B 运行中新增、重登、取消、删除其他账号并开并行回合；空闲后重登 B。A → B → A 保留历史；经理、工作线、定时任务与额度跟随。',
  )
} finally {
  gate?.release.resolve()
  await close()
  model.close()
  rmSync(root, { recursive: true, force: true })
  rmSync(tools, { recursive: true, force: true })
}
