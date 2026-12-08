// npm run build --prefix packages/{acp,device} 后运行。两份 CLI 都要显式指定，模型只走回环。
// TEST_AGY_CLI=/path/to/agy CHA_CODEX_CLI=/path/to/codex node scripts/check-agy-manager.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
// 进程变量只读一次；夹具中设备与 ACP 各有一份构建，先把 CLI 路径交给设备。
import '../packages/device/dist/packages/shared/src/adapter-cli.mjs'
import { AcpServer } from '../packages/acp/dist/acp/src/server.mjs'
import { startWebSocketTransport } from '../packages/acp/dist/shared/src/transports.mjs'
import { unixConnector } from '../packages/device/dist/packages/device/src/sockets.mjs'
import { FakeControl, managed } from '../packages/device/dist/packages/device/test/fake-control.mjs'
import { rig } from '../packages/device/dist/packages/device/test/helpers.mjs'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
} from '../packages/device/dist/packages/protocol/src/manager.mjs'
import { MANAGER_ISSUE_METHOD } from '../packages/device/dist/packages/protocol/src/manager-issues.mjs'
import { SESSION_TREE_METHOD } from '../packages/device/dist/packages/protocol/src/session-tree.mjs'
import { checkAgyBackground } from './check-agy-background.mjs'
import { checkAgyControlledTools } from './check-agy-controlled-tools.mjs'
import { checkAgyIdleCompact } from './check-agy-idle-compact.mjs'
import { checkDelivery } from './check-agy-manager-delivery.mjs'
import { checkExternal, externalFixture } from './check-agy-manager-external.mjs'
import {
  agyModel,
  background,
  crossResult,
  crossTask,
  editedRule,
  originalRule,
  sameResult,
  sameTask,
} from './check-agy-manager-model.mjs'
import { checkCrossTakeover, checkTakeover } from './check-agy-manager-takeover.mjs'
import {
  codexConfig,
  codexSocketCleanup,
  startResponsesModel,
  userText,
} from './client-fixture-responses.mjs'

const agy = process.env.TEST_AGY_CLI
const codex = process.env.CHA_CODEX_CLI
assert.ok(agy?.startsWith('/') && codex?.startsWith('/'), '请显式提供两份隔离 CLI 的绝对路径')
const root = mkdtempSync('/tmp/lagym-')
const paths = Object.fromEntries(
  ['agy', 'codex', 'work', 'device'].map((name) => [name, join(root, name)]),
)
for (const directory of Object.values(paths)) mkdirSync(directory)
const evidence = process.env.LITCH_AGY_MANAGER_OUTPUT
const takeover = process.env.LITCH_AGY_MANAGER_TAKEOVER === '1'
const external = takeover && process.env.LITCH_AGY_MANAGER_EXTERNAL === '1'
const backgroundChecks = process.env.LITCH_AGY_BACKGROUND === '1'
const idleCompactChecks = process.env.LITCH_AGY_IDLE_COMPACT === '1'
let idleCompactNow = Date.now()
const fixture = external
  ? await externalFixture({ root, work: paths.work, state: paths.device })
  : null
const report = (name, data) => {
  if (evidence) appendFileSync(join(evidence, name), `${JSON.stringify(data)}\n`)
}
const log = (line) => report('device.jsonl', line)
const remote = await agyModel((row) => report('agy-model.jsonl', row))
const responses = []
const crossGate = Promise.withResolvers()
const codexModel = await startResponsesModel(async (body) => {
  responses.push({
    input: userText(body),
    managerTools: body.tools?.some((tool) => tool.name === 'litch_manager') ?? false,
    agyExternalTools: body.tools?.some((tool) => /agy_external/.test(tool.name ?? '')) ?? false,
    agyWaitRule: JSON.stringify(body).includes('Antigravity ACP: before ending a turn to await CI'),
    oldRole: [originalRule, 'You are a Litch manager.'].some((rule) =>
      JSON.stringify(body).includes(rule),
    ),
  })
  if (userText(body).includes(crossTask)) await crossGate.promise
  return { text: userText(body).includes(crossTask) ? crossResult : 'Codex fixture ready.' }
})
const base = {
  HOME: root,
  TMPDIR: root,
  USERPROFILE: root,
  CODEX_HOME: paths.codex,
  XDG_CONFIG_HOME: join(root, 'config'),
  XDG_CACHE_HOME: join(root, 'cache'),
  XDG_DATA_HOME: join(root, 'data'),
  XDG_STATE_HOME: join(root, 'state'),
  PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
  HTTP_PROXY: 'http://127.0.0.1:9',
  HTTPS_PROXY: 'http://127.0.0.1:9',
  ALL_PROXY: 'http://127.0.0.1:9',
  NO_PROXY: '127.0.0.1,localhost',
}
const agySocket = join(root, 'agy.sock')
const codexSocket = join(root, 'codex.sock')
const agyEnv = {
  ...base,
  ...(fixture
    ? { PATH: `${join(paths.device, 'external-agent-gh', 'command')}:${base.PATH}` }
    : {}),
  CHA_ACP_AGENT: 'agy',
  CHA_AGY_CLI: agy,
  CHA_AGY_ARGS: evidence
    ? `acp --disable-telemetry --log-file=${join(evidence, 'native-agy.log')}`
    : 'acp --disable-telemetry',
  GEMINI_API_KEY: 'fixture-key',
  GOOGLE_GEMINI_BASE_URL: remote.url,
}
const control = new FakeControl([managed('agy'), { ...managed('codex'), native: true }])
if (backgroundChecks) {
  control.service = { pid: 1, startedAt: 'fixture-1', root, version: 'fixture', detached: true }
  control.push()
}
let acp, router, transport, codexProcess, device, manager, managerThread
let modelFailureProbe = false
let cleanupCodexSocket = () => {}
const text = (value) => [{ type: 'text', text: value }]
const wait = async (predicate, description, ms = 30_000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (remote.errors.length) throw remote.errors[0]
    if (predicate()) return
    await sleep(25)
  }
  assert.fail(`超时：${description}`)
}
const noteCount = (result) => remote.requests.filter((row) => row.prompt.includes(result)).length
const idle = () => !device.device.sessionTree.isActive(managerThread)
const queue = () => device.device.sessionTree.store.notes(managerThread)
const openAcp = async () => {
  acp = new AcpServer(paths.agy, agyEnv)
  if (idleCompactChecks) {
    const notify = acp.agentNotification.bind(acp)
    acp.agentNotification = (method, params, ...rest) => {
      if (
        params?.update?.sessionUpdate === 'usage_update' ||
        (params?.update?.sessionUpdate === 'agent_message_chunk' &&
          params.update.content?.text?.includes('⚠'))
      )
        report('agy-compact-acp.jsonl', params)
      return notify(method, params, ...rest)
    }
  }
  if (process.env.LITCH_AGY_MODEL_FAILURES === '1') {
    const notify = acp.agentNotification.bind(acp)
    acp.agentNotification = (method, params, ...rest) => {
      if (modelFailureProbe) report('model-failure-acp.jsonl', { method, params })
      return notify(method, params, ...rest)
    }
    const ask = acp.ask.bind(acp)
    acp.ask = async (agent, method, params, ...rest) => {
      const result = await ask(agent, method, params, ...rest)
      if (modelFailureProbe && method === 'session/prompt')
        report('model-failure-acp.jsonl', { method, result })
      return result
    }
  }
  if (takeover) {
    const request = acp.agentRequest.bind(acp)
    acp.agentRequest = (method, params, ...rest) => {
      if (method === 'session/request_permission') {
        report('acp-approval-probe.jsonl', {
          sessionId: params.sessionId,
          call: params.toolCall,
          mounted:
            acp.clientTools.detectPermission(params.sessionId, params.toolCall)?.mcpName ?? null,
        })
      }
      return request(method, params, ...rest)
    }
  }
  await acp.ask(await acp.runtime.agent(), 'authenticate', { methodId: 'gemini-api-key' })
  if (takeover || idleCompactChecks) {
    const { AntigravityRouter } = await import(
      '../packages/antigravity/dist/antigravity/src/router.mjs'
    )
    router = new AntigravityRouter(join(root, 'router'), { env: agyEnv, acp: async () => acp })
  }
  transport = await startWebSocketTransport(
    `unix://${agySocket}`,
    (peer, message) => (router ?? acp).handle(peer, message),
    (peer) => (router ?? acp).closePeer(peer),
  )
}
const connect = async () => {
  const client = device.connect()
  await client.initialize([
    'harness',
    'litchManager',
    'litchManagerIssues',
    'litchManagerIssueV2',
    'sessionTree',
    'backgroundTasks',
    'litchManagerResetTarget',
    'deviceTasks',
  ])
  return client
}
const openDevice = () =>
  rig(
    {},
    { settleMs: 600 },
    {
      stateDir: paths.device,
      control,
      log,
      ...(idleCompactChecks ? { managerIdleCompactClock: () => idleCompactNow } : {}),
      ...fixture?.options,
      dial: (address) => unixConnector(address === 'fake://agy' ? agySocket : codexSocket),
    },
  )
const input = {
  cwd: paths.work,
  harness: 'agy',
  model: null,
  effort: null,
  name: 'Antigravity fixture',
  scope: '',
  rules: originalRule,
  firstTask: 'AGY_MANAGER_SETUP',
  template: 'blank',
  permission: ':danger-full-access',
  dispatch: { ...MANAGER_DEFAULT_DISPATCH, worktree: false },
  contact: MANAGER_DEFAULT_CONTACT,
}
const start = (harness, prompt) => ({
  title: prompt,
  background,
  prompt,
  harness,
  kind: 'fresh',
  initiation: 'user_asked',
  issue: 'X-1',
  worktree: false,
})
const tool = (name, args) => ({ call: name, args })
try {
  await openAcp()
  writeFileSync(join(paths.codex, 'config.toml'), codexConfig(codexModel.baseUrl))
  codexProcess = spawn(codex, ['app-server', '--listen', `unix://${codexSocket}`], {
    env: base,
    cwd: paths.work,
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  codexProcess.stderr.on('data', (chunk) => report('codex.jsonl', String(chunk)))
  await wait(() => existsSync(codexSocket), 'Codex socket')
  cleanupCodexSocket = codexSocketCleanup(codexSocket)
  device = openDevice()
  let client = await connect()
  const originalTmp = process.env.TMPDIR
  try {
    process.env.TMPDIR = join(root, 'missing-temp')
    const failure = await client.fails(MANAGER_METHOD.create, input)
    assert.match(failure.message, /could not start its MCP bridge/)
    assert.equal((await client.call(MANAGER_METHOD.list, {})).managers.length, 0)
  } finally {
    if (originalTmp === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = originalTmp
  }
  console.log('通过：真实 agy 经理在桥监听失败时明确报错且不落库')
  remote.script(input.firstTask, [
    tool('manager_summary'),
    tool('manager_issue_create', { title: 'Isolated board issue' }),
    tool('manager_add', {
      kind: 'decision',
      issue: 'X-1',
      decision: { title: 'Proceed?', background: 'Fixture' },
    }),
    tool('sessions_start', start('agy', sameTask)),
    tool('sessions_start', start('codex', crossTask)),
  ])
  const releaseSame = remote.hold(sameTask)
  const created = await client.call(MANAGER_METHOD.create, input)
  manager = created.manager
  managerThread = created.threadId
  assert.equal(manager.harness, 'agy')
  assert.equal(manager.reset.outdated, false)

  await wait(
    () =>
      remote.requests.some((row) => row.prompt.includes(sameTask)) &&
      responses.some((row) => row.input.includes(crossTask)),
    '两条 fresh 工作线发给模型',
  )
  await wait(idle, '经理派线回合结束')
  releaseSame()
  crossGate.resolve()
  await wait(
    () => idle() && noteCount(sameResult) === 1 && noteCount(crossResult) === 1,
    '两个结果各回报一次',
  )
  const board = async () =>
    (await client.call(MANAGER_METHOD.boardRead, { managerId: manager.id })).board
  const issue = () => client.call(MANAGER_ISSUE_METHOD.read, { managerId: manager.id, id: 'X-1' })
  const firstBoard = await board()
  assert.equal(firstBoard.decisions[0]?.id, 'D-1')
  assert.equal(firstBoard.lines.length, 2)
  assert.equal((await issue()).contents?.lines.length, 2)
  const same = remote.requests.find((row) => row.prompt.includes(sameTask))
  assert.ok(same.names.some((name) => name.endsWith('_sessions_list')))
  assert.ok(!same.names.some((name) => name.startsWith('mcp_litch_manager_')))
  assert.ok(!same.system.includes(originalRule) && !same.contents.includes(input.firstTask))
  assert.ok(!same.system.includes('You are a Litch manager.'))
  assert.deepEqual(
    responses.filter((row) => row.input.includes(crossTask)),
    [
      {
        input: responses.find((row) => row.input.includes(crossTask)).input,
        managerTools: false,
        agyExternalTools: false,
        agyWaitRule: false,
        oldRole: false,
      },
    ],
  )
  assert.equal(client.requests.length, 0, 'Litch 自有 MCP 调用不需要二次审批')
  const fork = await client.fails(SESSION_TREE_METHOD.start, {
    parentThreadId: managerThread,
    kind: 'fork',
    title: 'blocked fork',
    prompt: 'Do not fork.',
    wakeParent: false,
    worktree: false,
  })
  assert.match(fork.message, /kind fresh/)
  console.log(
    '通过：新建、摘要、issue、决策、同/跨 harness fresh、规则与工具隔离、分叉拒绝、回报去重',
  )

  const answer = await client.call(MANAGER_METHOD.answersSubmit, {
    managerId: manager.id,
    answers: [{ decisionId: 'D-1', revision: 1, optionId: null, text: 'Proceed' }],
  })
  assert.notEqual(answer.delivery, 'none')
  await wait(
    () => idle() && remote.requests.some((row) => row.prompt.includes('Proceed')),
    '用户决策交付',
  )
  remote.script('AGY_SHELL_CHECK', [
    tool('shell_start', {
      command: 'sleep 2; printf AGY_SHELL_RESULT_752',
      title: 'Finite fixture',
    }),
  ])
  await client.call('turn/start', { threadId: managerThread, input: text('AGY_SHELL_CHECK') })
  await wait(() => idle() && noteCount('AGY_SHELL_RESULT_752') === 1, '有限后台任务唤醒')
  console.log('通过：用户答复、litch_shell 有限任务完成唤醒')

  const stoppedLine = await checkDelivery({
    client,
    tree: device.device.sessionTree,
    managerThread,
    remote,
    wait,
    idle,
  })
  const changed = await client.call(MANAGER_METHOD.update, {
    managerId: manager.id,
    rules: editedRule,
  })
  assert.equal(changed.manager.reset.outdated, true)
  assert.equal(changed.manager.reset.applied, manager.reset.applied)
  assert.equal(device.device.managers.store.deliveries(manager.id).length, 0)

  const agent = await acp.runtime.agent()
  const exited = once(agent.child, 'exit')
  agent.child.kill('SIGKILL')
  await exited
  await device.device.close()
  device = openDevice()
  client = await connect()
  assert.equal((await client.call(MANAGER_METHOD.list, {})).managers[0]?.threadId, managerThread)
  assert.equal((await board()).lines.length, 6)
  await device.device.sessionTree.settleManagerQueue(managerThread)
  assert.ok(
    queue().some((row) => row.threadId === stoppedLine),
    '设备重启后保留未投递结果',
  )
  assert.equal(noteCount('STOPPED_REPORT_519'), 0)
  const { turn: resume } = await client.call('turn/start', {
    threadId: managerThread,
    input: text('AGY_MANUAL_RESUME'),
  })
  await client.waitFor(
    (row) => row.method === 'turn/completed' && row.params.turn.id === resume.id,
    30_000,
  )
  await wait(() => idle() && noteCount('STOPPED_REPORT_519') === 1, '重启后用户发话带上队列')
  remote.script('AGY_CLOSE_ISSUE', [
    tool('manager_issue_close', { id: 'X-1', outcome: 'done', reason: 'Both lines finished.' }),
  ])
  const { turn } = await client.call('turn/start', {
    threadId: managerThread,
    input: text('AGY_CLOSE_ISSUE'),
  })
  await client.waitFor(
    (row) => row.method === 'turn/completed' && row.params.turn.id === turn.id,
    30_000,
  )
  assert.equal((await issue()).issue.outcome, 'done')
  const closeRequest = remote.requests.find((row) => row.prompt.includes('AGY_CLOSE_ISSUE'))
  assert.ok(closeRequest?.system.includes(originalRule))
  assert.ok(
    !closeRequest?.system.includes(editedRule) && !closeRequest?.contents.includes(editedRule),
  )
  assert.equal((await client.call(MANAGER_METHOD.list, {})).managers[0].reset.outdated, true)
  assert.equal(noteCount(sameResult), 1)
  assert.equal(noteCount(crossResult), 1)
  assert.equal(queue().length, 0)
  assert.equal(noteCount('STOPPED_REPORT_519'), 1)
  assert.equal(noteCount('AGY_SHELL_RESULT_752'), 1)
  await wait(idle, '结案回合及收尾提醒结束')
  if (takeover) {
    if (fixture) await fixture.bind(device.device, manager)
    managerThread = await checkTakeover({
      client,
      device: device.device,
      managerThread,
      manager,
      acp,
      remote,
      wait,
      report,
      external,
      async restart() {
        await device.device.close()
        device = openDevice()
        client = await connect()
        return { device: device.device, client }
      },
    })
    await device.device.close()
    device = openDevice()
    client = await connect()
    assert.equal((await client.call(MANAGER_METHOD.list, {})).managers[0]?.threadId, managerThread)
    assert.equal((await board()).lines.length, 6)
    console.log('通过：设备重启后保留 agy 接班绑定、工作线与结案数据')
    if (fixture && process.env.LITCH_AGY_EXTERNAL_TOOLS === '1')
      await checkAgyControlledTools({
        fixture,
        device: device.device,
        client,
        manager: device.device.managers.manager(manager.id),
        remote,
        root,
        wait,
        report,
      })
    if (fixture)
      await checkExternal({
        fixture,
        device: device.device,
        manager: device.device.managers.manager(manager.id),
        remote,
        wait,
        report,
      })
  }
  if (idleCompactChecks)
    await checkAgyIdleCompact({
      client,
      device: device.device,
      manager: device.device.managers.manager(manager.id),
      remote,
      root,
      advance: (ms) => (idleCompactNow = Math.max(idleCompactNow, Date.now()) + ms),
      wait,
      report,
    })
  if (backgroundChecks) {
    client = await checkAgyBackground({
      client,
      threadId: managerThread,
      remote,
      root,
      wait,
      report,
      async restart() {
        const liveDevice = device.device
        const { thread } = await client.call('thread/read', {
          threadId: managerThread,
          includeTurns: true,
        })
        report('agy-background-restart.jsonl', {
          observed: liveDevice.db
            .prepare('SELECT thread_id, state, turn_id FROM restart_turns')
            .all(),
          status: thread.status,
          lastTurn: thread.turns.at(-1)?.id,
          lastStatus: thread.turns.at(-1)?.status,
          lastOrigin: thread.turns.at(-1)?.litchOrigin,
          running: liveDevice.background.tasks(managerThread),
          pending: liveDevice.sessionTree.pending.list(managerThread).length,
          approvals: liveDevice.approvals.list(managerThread, true).length,
          manager: liveDevice.managers.store.forThread(managerThread)?.status,
          held: liveDevice.managers.resets.held(managerThread),
          refusal: liveDevice.managers.resets.refusal(managerThread),
        })
        assert.deepEqual(await control.onAsk('restart.prepare'), { prepared: 1 })
        await device.device.close()
        await transport.close()
        if (router) await router.close()
        else await acp.close()
        router = undefined
        control.service = { ...control.service, pid: 2, startedAt: 'fixture-2' }
        control.push()
        await openAcp()
        device = openDevice()
        return connect()
      },
    })
  }
  if (process.env.LITCH_AGY_MODEL_FAILURES === '1') {
    const run = async (marker) => {
      let started
      for (let attempt = 0; !started && attempt < 200; attempt++) {
        try {
          started = await client.call('turn/start', {
            threadId: managerThread,
            input: text(marker),
          })
        } catch (error) {
          // 设备先收到完成，再等 ACP 把会话从进程释放。
          if (error?.code !== -32009) throw error
          await sleep(25)
        }
      }
      assert.ok(started, `会话没有空闲：${marker}`)
      const finished = await client.waitFor(
        (row) => row.method === 'turn/completed' && row.params.turn.id === started.turn.id,
        240_000,
      )
      assert.equal(finished.params.threadId, managerThread)
      await wait(idle, '失败或恢复回合已收尾')
      return finished.params.turn
    }
    for (const [code, status, message] of [
      [401, 'UNAUTHENTICATED', 'Fixture model credential expired'],
      [429, 'RESOURCE_EXHAUSTED', 'Fixture model quota exhausted'],
    ]) {
      const marker = `AGY_MODEL_FAILURE_${code}`
      const restore = remote.fail(marker, { code, status, message })
      try {
        modelFailureProbe = true
        const failed = await run(marker)
        report('model-failures.jsonl', { code, turn: failed })
        assert.ok(remote.requests.some((row) => row.prompt.includes(marker)))
        assert.equal(failed.status, 'failed')
        assert.match(failed.error?.message ?? '', new RegExp(`${code} ${status}`))
      } finally {
        modelFailureProbe = false
        restore()
      }
      assert.equal((await run(`AGY_MODEL_RESTORED_${code}`)).status, 'completed')
      assert.equal((await client.call(MANAGER_METHOD.list, {})).managers[0].threadId, managerThread)
    }
    console.log('通过：探测真实 agy 对回环模型 401、429 的回包，恢复后原会话继续工作')
  }
  await client.call(MANAGER_METHOD.end, { managerId: manager.id })
  await wait(() => device.device.managers.manager(manager.id).status === 'ended', '经理结束后只读')
  client.close()
  client = await connect()
  assert.equal((await client.call(MANAGER_METHOD.list, {})).managers[0].status, 'ended')
  assert.equal((await issue()).issue.outcome, 'done')
  console.log('通过：官方 ACP 进程退出、设备重建、待投结果恢复、议题和经理结案、客户端重连无重发')
  if (takeover)
    await checkCrossTakeover({
      client,
      device: device.device,
      managerInput: input,
      wait,
      report,
    })
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  crossGate.resolve()
  await device?.device.close()
  await transport?.close()
  if (router) await router.close()
  else await acp?.close()
  if (codexProcess?.pid && codexProcess.exitCode === null && codexProcess.signalCode === null) {
    const exited = once(codexProcess, 'exit')
    codexProcess.kill()
    await exited
  }
  cleanupCodexSocket()
  await codexModel.close()
  await remote.close()
  await fixture?.close()
  if (evidence)
    writeFileSync(join(evidence, 'codex-model.json'), JSON.stringify(responses, null, 2))
  rmSync(root, { recursive: true, force: true })
}
