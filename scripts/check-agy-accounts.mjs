// 构建 ACP、Antigravity 与设备后，显式给 TEST_AGY_CLI 指向隔离的官方 agy 1.5.25/1.5.26。
// 模拟 OAuth、身份与额度；两个官方 CLI 进程在独立 HOME 向同一回环模型发请求。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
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
const root = mkdtempSync('/tmp/laga-')
process.env.TMPDIR = root
const binary = join(root, 'official-agy')
copyFileSync(supplied, binary)
chmodSync(binary, 0o700)
const wrapper = join(root, 'accounts-cli.mjs')
copyFileSync(fileURLToPath(new URL('./fixture-agy-accounts-cli.mjs', import.meta.url)), wrapper)
chmodSync(wrapper, 0o700)
const work = join(root, 'work')
const state = join(root, 'device')
const upstream = join(root, 'agy.sock')
mkdirSync(work)
const requests = []
const httpObservations = []
const parallel = Promise.withResolvers()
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
    const key = [
      'fixture-account-a',
      'fixture-account-b',
      'fixture-account-c',
      'fixture-device',
    ].find((value) => wire.includes(value))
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
      if (prompt.includes('ACCOUNT_PARALLEL')) {
        if (requests.filter((row) => row.prompt.includes('ACCOUNT_PARALLEL')).length === 2)
          parallel.resolve()
        await Promise.race([
          parallel.promise,
          sleep(12_000).then(() => {
            throw new Error('并行回合未同时到达')
          }),
        ])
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
assert.match(version, /1\.5\.2[56](?!\d)/)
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
const input = (text) => [{ type: 'text', text, text_elements: [] }]
const until = async (test, name, ms = 35_000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await test()) return
    await sleep(30)
  }
  assert.fail(`等待超时：${name}`)
}
const login = async (id, code) => {
  const { login: one } = await client.call('litch/acp/auth/authenticate', {
    ...scope(id),
    methodId: 'oauth-personal',
  })
  assert.match(one.url, /^https:\/\/accounts.google.com\//)
  return client.call('litch/acp/auth/continue', {
    ...scope(id),
    attemptId: one.attemptId,
    authorizationCode: code,
  })
}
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
  await open()
  await waitDevice()
  const add = async (label) =>
    (await client.call('litch/acp/accounts/add', { harness: 'agy', label })).account.id
  const [a, b] = await Promise.all([add('试验甲'), add('试验乙')])
  await Promise.all([login(a, 'A'), login(b, 'B')])
  const [ta, tb] = await Promise.all([start(a), start(b)])
  assert.equal(agyAccountOf(ta), a)
  assert.equal(agyAccountOf(tb), b)
  await Promise.all([turn(ta, 'ACCOUNT_PARALLEL_A'), turn(tb, 'ACCOUNT_PARALLEL_B')])
  expectKey('ACCOUNT_PARALLEL_A', 'fixture-account-a')
  expectKey('ACCOUNT_PARALLEL_B', 'fixture-account-b')
  const quotas = await Promise.all(
    [a, b].map((id) => client.call('account/rateLimits/read', scope(id))),
  )
  assert.deepEqual(
    quotas.map((quota) => quota.rateLimitsByLimitId['agy:model-5h'].primary.usedPercent),
    [20, 70],
  )
  console.log('通过：两个真实 ACP 并发使用不同假 key；两份模拟额度同名窗口分别为 20% 和 70%。')

  const duplicate = await add('冲突槽')
  await assert.rejects(login(duplicate, 'A'), (error) =>
    /身份.*不符|另一账号槽/.test(error.message),
  )
  assert.match(
    (await client.fails('thread/start', { ...scope(duplicate), cwd: work })).message,
    /身份冲突/,
  )
  await close()
  await open()
  await waitDevice()
  await client.call('thread/resume', { threadId: ta })
  await turn(ta, 'ACCOUNT_RESUME_A')
  expectKey('ACCOUNT_RESUME_A', 'fixture-account-a')
  assert.ok(
    requests
      .find((row) => row.prompt.includes('ACCOUNT_RESUME_A'))
      .context.includes('ACCOUNT_PARALLEL_A'),
  )
  const result = await client.call('litch/session/agyAccountHandover', {
    threadId: ta,
    litchAgyAccountId: b,
    summary: 'ACCOUNT_HANDOVER_ONLY',
  })
  assert.equal(agyAccountOf(result.threadId), b)
  await until(
    () => requests.some((row) => row.prompt.includes('ACCOUNT_HANDOVER_ONLY')),
    '接班摘要',
  )
  expectKey('ACCOUNT_HANDOVER_ONLY', 'fixture-account-b')
  assert.ok(
    !requests
      .find((row) => row.prompt.includes('ACCOUNT_HANDOVER_ONLY'))
      .context.includes('ACCOUNT_PARALLEL_A'),
  )
  console.log('通过：串号报错；设备和路由重启后原槽恢复；普通会话交接只转给目标槽审核过的摘要。')

  const created = await client.call('litch/manager/create', {
    ...scope(a),
    name: '多账号经理夹具',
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
  const manager = created.manager
  await until(() => requests.some((row) => row.prompt.includes('ACCOUNT_MANAGER_A')), '经理首轮')
  expectKey('ACCOUNT_MANAGER_A', 'fixture-account-a')
  await until(() => !dev.device.sessionTree.isActive(manager.threadId), '经理空闲')
  const spawn = (marker, slot) =>
    client.call('litch/session/start', {
      parentThreadId: manager.threadId,
      kind: 'fresh',
      title: marker,
      prompt: marker,
      wakeParent: false,
      ...(slot ? { litchAgyAccountId: slot } : {}),
    })
  const first = await spawn('ACCOUNT_LINE_INHERITS')
  const second = await spawn('ACCOUNT_LINE_SELECTED', b)
  assert.equal(agyAccountOf(first.threadId), a)
  assert.equal(agyAccountOf(second.threadId), b)
  await until(
    () => requests.some((row) => row.prompt.includes('ACCOUNT_LINE_SELECTED')),
    '指定账号工作线',
  )
  expectKey('ACCOUNT_LINE_INHERITS', 'fixture-account-a')
  expectKey('ACCOUNT_LINE_SELECTED', 'fixture-account-b')

  const { task } = await client.call('litch/task/create', {
    name: '多账号定时夹具',
    prompt: 'ACCOUNT_SCHEDULED_B',
    schedule: { type: 'interval', minutes: 60 },
    timezone: 'UTC',
    target: {
      kind: 'newThread',
      ...scope(b),
      cwd: work,
      workspaceId: null,
      settings: { model: null, effort: null, permission: null },
    },
  })
  const run = async () => (await client.call('litch/task/runNow', { id: task.id })).run
  const findRun = async (id, status) =>
    (await client.call('litch/task/runs/list', { taskId: task.id })).data.find(
      (row) => row.id === id && row.status === status,
    )
  const firstRun = await run()
  await until(() => findRun(firstRun.id, 'succeeded'), '定时任务成功')
  assert.equal(agyAccountOf((await findRun(firstRun.id, 'succeeded')).threadId), b)
  expectKey('ACCOUNT_SCHEDULED_B', 'fixture-account-b')
  await until(() => !dev.device.sessionTree.isActive(second.threadId), '工作线空闲')
  await until(() => !dev.device.sessionTree.isActive(manager.threadId), '经理接班前空闲')
  const attached = (
    await client.call('litch/task/create', {
      name: '保留经理定时任务',
      prompt: '仍然归经理',
      schedule: { type: 'interval', minutes: 60 },
      timezone: 'UTC',
      status: 'paused',
      target: { kind: 'thread', harness: 'agy', threadId: manager.threadId },
    })
  ).task
  const preview = await client.call('litch/manager/reset/preview', {
    managerId: manager.id,
    target: { ...scope(b), model: null, effort: null, permission: 'acp:mode:default' },
  })
  assert.equal(preview.canSubmit, true, JSON.stringify(preview.reasons))
  const escalation = await client.call('litch/manager/reset/preview', {
    managerId: manager.id,
    target: { ...preview.target, permission: ':danger-full-access' },
  })
  assert.equal(escalation.canSubmit, false)
  await client.call('litch/manager/reset', {
    managerId: manager.id,
    target: preview.target,
    requestId: 'account-takeover',
    expectedSettingsHash: preview.expectedSettingsHash,
    expectedThreadId: preview.expectedThreadId,
  })
  await until(() => {
    const reset = dev.device.managers.manager(manager.id).reset
    if (['failed', 'summaryFailed'].includes(reset?.phase)) assert.fail(JSON.stringify(reset))
    return reset?.operation?.handover === 'accepted'
  }, '经理跨账号接班')
  const successor = dev.device.managers.manager(manager.id)
  assert.equal(agyAccountOf(successor.threadId), b)
  assert.ok(successor.historyThreadIds.includes(manager.threadId))
  assert.equal(
    (await client.call('litch/task/list')).data.find((row) => row.id === attached.id).target
      .threadId,
    successor.threadId,
  )
  const handoverHistory = await client.call('thread/read', {
    threadId: successor.threadId,
    includeTurns: true,
  })
  assert.match(JSON.stringify(handoverHistory.thread.turns), /litch-manager-handover:/)
  await until(() => !dev.device.sessionTree.isActive(successor.threadId), '接班后的经理空闲')
  await turn(successor.threadId, 'ACCOUNT_MANAGER_B_AFTER_HANDOVER')
  const received = requests.find((row) => row.prompt.includes('ACCOUNT_MANAGER_B_AFTER_HANDOVER'))
  assert.equal(received?.key, 'fixture-account-b', JSON.stringify(httpObservations.slice(-15)))
  assert.equal(received?.managerTools, true)
  console.log('通过：经理跨账号接班保持 Default 权限、经理 ID、工具与定时任务，旧会话进入历史。')
  await client.call('litch/acp/auth/logout', scope(b))
  assert.match(
    (await client.fails('turn/start', { threadId: tb, input: input('DO_NOT_SEND') })).message,
    /未登录/,
  )
  await client.call('litch/acp/accounts/delete', scope(b))
  const failedRun = await run()
  await until(() => findRun(failedRun.id, 'failed'), '已移除账号的定时任务受阻')
  assert.match((await findRun(failedRun.id, 'failed')).error.message, /已移除/)
  assert.equal(
    (await client.call('thread/read', { threadId: tb, includeTurns: true })).thread.id,
    tb,
  )
  await turn(ta, 'ACCOUNT_A_STILL_AVAILABLE')
  expectKey('ACCOUNT_A_STILL_AVAILABLE', 'fixture-account-a')
  console.log(
    '通过：经理与默认工作线继承甲，指定工作线与定时任务使用乙；乙退出、删除后保留历史，阻止发送且不影响甲。',
  )
} finally {
  await close()
  model.closeAllConnections()
  await new Promise((resolve) => model.close(resolve))
  rmSync(root, { recursive: true, force: true })
}
