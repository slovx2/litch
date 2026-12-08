// 在真实 agy 与隔离设备之间验证回报门禁；模型响应由夹具按阶段放行。
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { SESSION_TREE_METHOD } from '../packages/device/dist/packages/protocol/src/session-tree.mjs'
import { background } from './check-agy-manager-model.mjs'

export async function checkDelivery({ client, tree, managerThread, remote, wait, idle }) {
  const queued = (id) => tree.store.notes(managerThread).some((row) => row.threadId === id)
  const arrivals = (result) => remote.requests.filter((row) => row.prompt.includes(result)).length
  async function line(marker, result) {
    remote.script(marker, [{ text: result }])
    const release = remote.hold(marker)
    const { threadId } = await client.call(SESSION_TREE_METHOD.start, {
      parentThreadId: managerThread,
      harness: 'agy',
      kind: 'fresh',
      title: marker,
      prompt: marker,
      background,
      wakeParent: true,
      worktree: false,
    })
    await wait(() => remote.requests.some((row) => row.prompt.includes(marker)), '工作线待放行')
    return { threadId, release }
  }
  async function userTurn(value) {
    return (
      await client.call('turn/start', {
        threadId: managerThread,
        input: [{ type: 'text', text: value }],
      })
    ).turn.id
  }
  async function complete(turnId) {
    const frame = await client.waitFor(
      (row) => row.method === 'turn/completed' && row.params.turn.id === turnId,
      30_000,
    )
    return frame.params.turn
  }

  const noReport = await line('CHECK_NO_REPORT_LINE', 'NO_REPORT_982')
  await client.call(SESSION_TREE_METHOD.reportSet, {
    threadId: noReport.threadId,
    reportParent: false,
  })
  noReport.release()
  await wait(() => !tree.isActive(noReport.threadId), '关闭回报的线已完成')
  assert.equal(queued(noReport.threadId), false)
  assert.equal(arrivals('NO_REPORT_982'), 0)

  const paused = await line('CHECK_PAUSED_WAKE_LINE', 'PAUSED_WAKE_398')
  tree.setWakeParent(paused.threadId, false)
  paused.release()
  await wait(() => queued(paused.threadId), '暂停唤醒时报告保留在队列')
  await sleep(250)
  assert.equal(arrivals('PAUSED_WAKE_398'), 0)
  tree.setWakeParent(paused.threadId, true)
  await wait(() => idle() && arrivals('PAUSED_WAKE_398') === 1, '恢复后仅交付一次')
  console.log('通过：关闭回报、暂停唤醒、恢复后投递一次')

  const pending = await line('CHECK_APPROVAL_LINE', 'APPROVAL_REPORT_801')
  await client.call('thread/settings/update', {
    threadId: managerThread,
    permissions: 'acp:mode:default',
  })
  const before = client.requests.length
  remote.script('CHECK_DEFAULT_TOOLS', [
    { call: 'manager_summary' },
    { call: 'shell_start', args: { command: 'printf NO_FULL_ACCESS_SHELL_235' } },
  ])
  const defaults = await userTurn('CHECK_DEFAULT_TOOLS')
  const shellApproval = await client.waitFor(
    (row) =>
      row.id != null &&
      row.method === 'item/commandExecution/requestApproval' &&
      row.params.turnId === defaults,
    10_000,
  )
  assert.equal(shellApproval.params.command, 'printf NO_FULL_ACCESS_SHELL_235')
  client.answer(shellApproval.id, { decision: 'decline' })
  assert.equal((await complete(defaults)).status, 'completed')
  assert.equal(client.requests.length, before + 1, '只有后台命令本身申请审批')
  await wait(
    () =>
      remote.requests.some(
        (row) =>
          row.prompt.includes('CHECK_DEFAULT_TOOLS') &&
          row.contents.includes('No task was started or registered'),
      ),
    'Default 对 Litch 后台执行明确返回权限错误',
  )
  await wait(idle, 'Default 工具回合已空闲')
  remote.script('CHECK_MANAGER_APPROVAL', [
    {
      native: 'run_command',
      args: {
        CommandLine: 'printf AGY_APPROVAL_PROBE',
        WaitMsBeforeAsync: 1000,
        toolSummary: 'Check the approval queue',
      },
    },
  ])
  const turn = await userTurn('CHECK_MANAGER_APPROVAL')
  const approval = await client.waitFor(
    (row) =>
      row.id != null &&
      row.method === 'item/commandExecution/requestApproval' &&
      row.params.turnId === turn,
    10_000,
  )
  pending.release()
  await wait(() => queued(pending.threadId), '审批未答时回报已入队')
  await sleep(250)
  assert.equal(queued(pending.threadId), true)
  assert.equal(arrivals('APPROVAL_REPORT_801'), 0)
  client.answer(approval.id, { decision: 'decline' })
  await complete(turn)
  await wait(() => idle() && arrivals('APPROVAL_REPORT_801') === 1, '审批解决后投递一次')
  console.log('通过：原生命令待批时保留回报，拒绝后交付一次')

  await client.call('thread/settings/update', {
    threadId: managerThread,
    permissions: ':danger-full-access',
  })
  const stopped = await line('CHECK_STOPPED_LINE', 'STOPPED_REPORT_519')
  const releaseManager = remote.hold('CHECK_MANAGER_INTERRUPT')
  const stopTurn = await userTurn('CHECK_MANAGER_INTERRUPT')
  await wait(
    () => remote.requests.some((row) => row.prompt.includes('CHECK_MANAGER_INTERRUPT')),
    '经理已进入待停止回合',
  )
  try {
    await client.call('turn/interrupt', { threadId: managerThread, turnId: stopTurn })
    assert.equal((await complete(stopTurn)).status, 'interrupted')
  } finally {
    releaseManager()
  }
  stopped.release()
  await wait(() => idle() && queued(stopped.threadId), '停止后回报留队')
  await sleep(250)
  assert.equal(arrivals('STOPPED_REPORT_519'), 0)
  console.log('通过：用户打断后不唤醒，结果保留待恢复')
  return stopped.threadId
}
