// LITCH_AGY_MANAGER_TAKEOVER=1 启用；复用官方 agy 夹具与回环假模型。
import assert from 'node:assert/strict'
import { MANAGER_METHOD } from '../packages/device/dist/packages/protocol/src/manager.mjs'
import { editedRule, originalRule } from './check-agy-manager-model.mjs'

export async function checkTakeover({
  client,
  device,
  managerThread,
  manager,
  acp,
  remote,
  wait,
  report,
  external,
  restart,
}) {
  const managerId = manager.id
  const current = () => device.managers.manager(managerId)
  const old = managerThread
  assert.match(old, /^agy:acp:/)
  const planFor = () => client.call(MANAGER_METHOD.resetPreview, { managerId })
  const reset = (preview, requestId) =>
    client.call(MANAGER_METHOD.reset, {
      managerId,
      requestId,
      target: preview.target,
      expectedThreadId: preview.expectedThreadId,
      expectedSettingsHash: preview.expectedSettingsHash,
    })

  const nativeMarker = 'AGY_NATIVE_LOCAL_PROBE'
  const call = acp.agentRequest.bind(acp)
  const methods = []
  acp.agentRequest = (...args) => {
    methods.push(args[0])
    return call(...args)
  }
  remote.script(nativeMarker, [
    {
      native: 'run_command',
      args: {
        CommandLine: external
          ? 'printf LITCH_AGY_NATIVE_LOCAL_OK; gh --version; lark-cli --version; git ls-remote http://127.0.0.1:9/fixture'
          : 'printf LITCH_AGY_NATIVE_LOCAL_OK',
        toolSummary: 'Run a local fixture probe',
        WaitMsBeforeAsync: 1000,
      },
    },
  ])
  const { turn } = await client.call('turn/start', {
    threadId: old,
    input: [{ type: 'text', text: nativeMarker }],
  })
  await client.waitFor((row) => row.method === 'turn/completed' && row.params.turn.id === turn.id)
  report('native-command-probe.jsonl', {
    methods,
    replies: remote.requests
      .filter((row) => row.prompt.includes(nativeMarker))
      .map((row) => row.contents.slice(-3000)),
  })
  const replies = remote.requests.filter((row) => row.prompt.includes(nativeMarker))
  assert.ok(replies.some(({ contents }) => /"output"[^}]*LITCH_AGY_NATIVE_LOCAL_OK/.test(contents)))
  assert.ok(!methods.includes('terminal/create'), JSON.stringify(methods))
  if (external)
    assert.ok(
      replies.some(
        ({ contents }) =>
          (contents.match(/外部命令已拦截|External commands from Antigravity ACP are blocked/g)
            ?.length ?? 0) === 3,
      ),
    )
  acp.agentRequest = call

  await client.call('thread/settings/update', { threadId: old, permissions: 'acp:mode:default' })
  const todoMarker = 'AGY_HANDOVER_TODO_SETUP'
  remote.script(todoMarker, [
    {
      call: 'manager_todo_add',
      args: { title: 'Keep this manager to-do', newIssue: { title: 'Handover fixture issue' } },
    },
  ])
  const todoTurn = (
    await client.call('turn/start', { threadId: old, input: [{ type: 'text', text: todoMarker }] })
  ).turn
  await client.waitFor(
    (row) => row.method === 'turn/completed' && row.params.turn.id === todoTurn.id,
  )
  const todos = () =>
    device.managers.store.objects(managerId).filter(({ id }) => id.startsWith('I-'))
  const todo = todos().find((entry) => entry.title === 'Keep this manager to-do')
  assert.ok(todo)

  const { task } = await client.call('litch/task/create', {
    name: 'Manager handover fixture',
    prompt: 'Scheduled fixture',
    schedule: { type: 'interval', minutes: 60 },
    target: { kind: 'thread', harness: 'agy', threadId: old },
    status: 'paused',
  })
  let preview = await planFor()
  assert.equal(preview.mode, 'replace')
  assert.equal(preview.canSubmit, true, JSON.stringify(preview.reasons))
  assert.equal(preview.source.permission, 'acp:mode:default')
  assert.equal(preview.source.permission, preview.target.permission)
  const escalation = await client.call(MANAGER_METHOD.resetPreview, {
    managerId,
    target: { ...preview.target, permission: ':danger-full-access' },
  })
  assert.equal(escalation.canSubmit, false)

  const verify = acp.managerTakeoverSnapshot.bind(acp)
  acp.managerTakeoverSnapshot = async (id) => ({
    ...(await verify(id)),
    activePermissionProfile: { id: 'wrong-permission' },
  })
  await reset(preview, 'agy-fixture-mismatch')
  await wait(() => current().reset.phase === 'failed', '权限未确认时拒绝换绑')
  assert.equal(current().threadId, old)
  assert.match(current().reset.error, /permission/i)
  assert.equal(device.tasks.store.task(task.id).target.threadId, old)
  acp.managerTakeoverSnapshot = verify

  preview = await planFor()
  remote.script('You are taking over this manager.', [{ call: 'manager_summary' }])
  const realRebind = device.sessionTree.store.rebindManager.bind(device.sessionTree.store)
  device.sessionTree.store.rebindManager = (from, to) => {
    realRebind(from, to)
    throw new Error('Fixture crash point: migrated session and task stores before manager store.')
  }
  const releaseSummary = remote.hold('Write only a handover summary')
  const queueText = 'AGY_HANDOVER_QUEUED_BOARD_EVENT'
  try {
    await reset(preview, 'agy-fixture-replace')
    await wait(() => current().reset.phase === 'summarizing', '交接摘要冻结中')
    const run = await client.call('litch/task/runNow', { id: task.id })
    assert.equal(run.run.status, 'queued')
    device.managers.store.enqueue(managerId, queueText)
  } finally {
    releaseSummary()
  }
  await wait(() => !!device.managers.store.reset(managerId)?.committed, '换绑提交票落盘')
  assert.equal(current().threadId, old)
  ;({ client, device } = await restart())
  await wait(() => current().reset.operation?.handover === 'accepted', '新经理接班完成')
  const next = current().threadId
  assert.match(next, /^agy:acp:/)
  assert.notEqual(next, old)
  assert.equal(current().permission, preview.source.permission)
  assert.equal(current().reset.outdated, false)
  assert.equal(current().id, managerId)
  assert.ok(todos().some((entry) => entry.id === todo.id))
  try {
    await wait(
      () => remote.requests.filter((row) => row.prompt.includes(queueText)).length === 1,
      '重启后队列只投递一次',
    )
  } catch (error) {
    const history = await client.call('thread/read', { threadId: next, includeTurns: true })
    report('handover-queue-failure.jsonl', {
      deliveries: device.managers.store.deliveries(managerId),
      turns: history.thread.turns.map(({ status, items }) => ({
        status,
        user: items
          .filter((item) => item.type === 'userMessage')
          .map((item) => JSON.stringify(item).slice(0, 400)),
      })),
      recent: remote.requests.slice(-6).map(({ prompt }) => prompt.slice(0, 320)),
    })
    throw error
  }
  await wait(
    () => remote.requests.some((row) => row.prompt.includes('Scheduled fixture')),
    '待运行任务随新经理恢复',
  )
  const handover = remote.requests.find((row) =>
    row.prompt.includes('You are taking over this manager.'),
  )
  assert.ok(handover?.system.includes(editedRule))
  assert.ok(!handover?.system.includes(originalRule))
  assert.match(handover?.prompt ?? '', /Previous manager summary/)
  assert.ok(handover?.names.some((one) => one.endsWith('_manager_summary')))
  assert.deepEqual(device.tasks.store.task(task.id).target, {
    kind: 'thread',
    harness: 'agy',
    threadId: next,
  })
  await wait(() => device.managers.store.reset(managerId)?.sourceArchived === true, '归档旧经理')
  assert.equal(device.managers.store.historical(old)?.id, managerId)
  assert.equal(acp.store.getMeta('thread', old.slice('agy:acp:'.length)).archived, true)
  const oldInput = await client.fails('turn/start', {
    threadId: old,
    input: [{ type: 'text', text: 'This must be blocked.' }],
  })
  assert.match(oldInput.message, /read.only/)
  report('takeover.jsonl', {
    old,
    next,
    managerId,
    permission: current().permission,
    task: task.id,
  })
  console.log('通过：真实 agy 新会话接班、权限不匹配回落、规则工具更新、日程迁移与旧会话归档')
  return next
}

export async function checkCrossTakeover({ client, device, managerInput, wait, report }) {
  const old = (
    await client.call(MANAGER_METHOD.create, {
      ...managerInput,
      harness: 'codex',
      name: 'Cross harness fixture',
      firstTask: 'AGY_CROSS_TAKEOVER_SETUP',
      permission: ':danger-full-access',
    })
  ).manager
  const current = () => device.managers.manager(old.id)
  await wait(() => !device.sessionTree.isActive(old.threadId), 'Codex 经理空闲')
  const preview = await client.call(MANAGER_METHOD.resetPreview, {
    managerId: old.id,
    target: { harness: 'agy', model: null, effort: null, permission: ':danger-full-access' },
  })
  assert.equal(preview.canSubmit, true, JSON.stringify(preview.reasons))
  assert.equal(preview.mode, 'replace')
  await client.call(MANAGER_METHOD.reset, {
    managerId: old.id,
    requestId: 'codex-to-agy-fixture-replace',
    target: preview.target,
    expectedThreadId: preview.expectedThreadId,
    expectedSettingsHash: preview.expectedSettingsHash,
  })
  await wait(() => current().reset.operation?.handover === 'accepted', 'Codex → 官方 ACP 接班')
  assert.equal(current().id, old.id)
  assert.match(current().threadId, /^agy:acp:/)
  assert.equal(current().permission, ':danger-full-access')
  report('cross-takeover.jsonl', { old: old.threadId, next: current().threadId, managerId: old.id })
  await client.call(MANAGER_METHOD.end, { managerId: old.id })
  console.log('通过：同等完全访问权限的 Codex 经理由官方 agy ACP 接班')
}
