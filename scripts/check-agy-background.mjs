// 官方 agy、隔离设备、脚本化假模型；文件闩模拟 CI 或监听器完成。
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const tool = (name, args) => ({ call: `shell_${name}`, args })
const taskId = (result) => /Started background task (shell-[\w-]+)/.exec(result)?.[1]
const outcomes = (remote, marker) =>
  remote.requests
    .filter((row) => row.prompt.includes(marker))
    .flatMap((row) => JSON.parse(row.contents).at(-1)?.parts ?? [])
    .flatMap((part) => part.functionResponse?.response ?? [])

export async function checkAgyBackground({
  client,
  threadId,
  remote,
  root,
  wait,
  restart,
  report,
}) {
  const prompt = (marker) => [{ type: 'text', text: marker }]
  const turns = async () =>
    (await client.call('thread/read', { threadId, includeTurns: true })).thread.turns
  const status = async (id) =>
    (await client.call('thread/read', { threadId })).thread.litchBackground?.tasks.find(
      (task) => task.id === id,
    )?.status
  const waitStatus = async (id, expected) => {
    for (let i = 0; i < 100; i++) {
      if ((await status(id)) === expected) return
      await sleep(50)
    }
    assert.fail(`${id} 未进入 ${expected}`)
  }
  const begin = async (marker) => {
    for (let i = 0; i < 200; i++) {
      try {
        return (await client.call('turn/start', { threadId, input: prompt(marker) })).turn.id
      } catch (error) {
        if (error?.code !== -32009) throw error
        await sleep(25)
      }
    }
    assert.fail(`会话没有空闲：${marker}`)
  }
  const completed = async (id) => {
    const frame = await client.waitFor(
      (row) => row.method === 'turn/completed' && row.params.turn.id === id,
      20_000,
    )
    assert.equal(frame.params.turn.status, 'completed')
  }
  const turn = async (marker, steps) => {
    remote.script(marker, steps)
    await completed(await begin(marker))
    return outcomes(remote, marker)
  }
  const gates = (name) => {
    const gate = join(root, `${name}.gate`)
    const done = join(root, `${name}.done`)
    return {
      command: `while [ ! -f '${gate}' ]; do sleep 0.05; done; printf ${name}_RESULT; touch '${done}'`,
      release: () => writeFileSync(gate, 'ready'),
      done,
    }
  }
  const start = (g, title, wake = true) =>
    tool('start', {
      command: g.command,
      title,
      purpose: `Read the result for ${title}.`,
      wake_on_exit: wake,
    })
  const registered = (reply) => {
    assert.match(reply?.output ?? '', /Completion registered for automatic continuation/)
    const id = taskId(reply.output)
    assert.ok(id)
    return id
  }
  const arrivals = (id) =>
    remote.requests.filter((row) => row.prompt.includes(`Background task ${id} exited:`))

  const ci = gates('AGY_CI')
  await client.call('thread/settings/update', { threadId, permissions: 'acp:mode:default' })
  remote.script('AGY_BG_CI_START', [start(ci, 'Fixture CI')])
  const ciTurn = await begin('AGY_BG_CI_START')
  const approval = await client.waitFor(
    (row) =>
      row.id != null &&
      row.method === 'item/commandExecution/requestApproval' &&
      row.params.turnId === ciTurn,
    10_000,
  )
  assert.equal(approval.params.command, ci.command)
  assert.match(approval.params.reason, /outside the native terminal sandbox/)
  assert.ok(!existsSync(ci.done))
  client.answer(approval.id, { decision: 'accept' })
  await completed(ciTurn)
  const ciId = registered(outcomes(remote, 'AGY_BG_CI_START')[0])
  const ciMarker = `Background task ${ciId} exited:`
  remote.script(ciMarker, [tool('read', { id: ciId })])
  const before = remote.requests.find((row) => row.prompt.includes('AGY_BG_CI_START'))
  assert.match(before?.system ?? '', /before ending a turn to await CI/)
  assert.ok(before?.names.some((name) => name.endsWith('_shell_cancel')))
  assert.equal(await status(ciId), 'running')
  ci.release()
  await wait(
    () => outcomes(remote, ciMarker).some((row) => row.output?.includes('AGY_CI_RESULT')),
    'CI 完成后的唤醒回合读到输出',
  )
  assert.ok(arrivals(ciId)[0].prompt.includes('Purpose: Read the result for Fixture CI.'))
  // 同一唤醒提示词的多次模型采样是一轮，按会话历史核对回合数。
  for (let i = 0; i < 100; i++) {
    if ((await turns()).at(-1)?.status === 'completed') break
    await sleep(30)
  }
  const initialWakes = (await turns()).filter(
    (value) => value.litchOrigin === 'backgroundTask',
  ).length

  await client.call('thread/settings/update', { threadId, permissions: ':danger-full-access' })
  const first = gates('AGY_BATCH_FIRST')
  const second = gates('AGY_BATCH_SECOND')
  const [firstId, secondId] = (
    await turn('AGY_BG_BATCH_START', [start(first, 'First'), start(second, 'Second')])
  ).map(registered)
  const releaseBusy = remote.hold('AGY_BG_BUSY')
  const busy = await begin('AGY_BG_BUSY')
  try {
    await wait(
      () => remote.requests.some((row) => row.prompt.includes('AGY_BG_BUSY')),
      '模型正在处理其他事务',
    )
    first.release()
    await waitStatus(firstId, 'completed')
    await sleep(450)
    second.release()
    await waitStatus(secondId, 'completed')
    await sleep(450)
    assert.equal(arrivals(firstId).length + arrivals(secondId).length, 0)
  } finally {
    releaseBusy()
  }
  await completed(busy)
  await wait(() => arrivals(firstId).length === 1, '运行中完成的两批合并唤醒')
  assert.equal(arrivals(firstId)[0], arrivals(secondId)[0])

  const cancel = gates('AGY_CANCELLED')
  const [cancelled] = await turn('AGY_BG_CANCEL_START', [start(cancel, 'Cancel watch')])
  const cancelId = registered(cancelled)
  const [ack] = await turn('AGY_BG_REMOVE_WATCH', [tool('cancel', { id: cancelId })])
  assert.match(ack.output, /the process was not stopped/)
  assert.equal(await status(cancelId), 'running')
  cancel.release()
  await waitStatus(cancelId, 'completed')
  const [read] = await turn('AGY_BG_READ_CANCELLED', [tool('read', { id: cancelId })])
  assert.match(read.output, /AGY_CANCELLED_RESULT/)
  assert.equal(arrivals(cancelId).length, 0)
  assert.equal(
    (await turns()).filter((value) => value.litchOrigin === 'backgroundTask').length,
    initialWakes + 1,
  )

  const stopped = gates('AGY_STOPPED')
  const [stopStarted] = await turn('AGY_BG_STOP_START', [start(stopped, 'Stop process')])
  const stopId = registered(stopStarted)
  await turn('AGY_BG_STOP', [tool('stop', { id: stopId })])
  await waitStatus(stopId, 'stopped')
  assert.ok(!existsSync(stopped.done))
  assert.equal(arrivals(stopId).length, 0)

  const pending = gates('AGY_RESTARTED')
  const [restartStarted] = await turn('AGY_BG_RESTART_START', [
    tool('start', {
      command: `printf AGY_PARTIAL_OUTPUT; ${pending.command}`,
      title: 'Interrupted CI',
    }),
    { call: 'manager_chat_messages', args: { limit: 30 } },
    {
      call: 'manager_chat_skip',
      args: (body) => {
        // 关闭测试输入的分拣提醒；计划重启只接续有明确用户输入的工作。
        const { functionResponse } = body.contents
          .at(-1)
          .parts.find((part) => part.functionResponse?.name.endsWith('_manager_chat_messages'))
        return {
          messages: JSON.parse(functionResponse.response.output).messages.map((row) => row.id),
          reason: 'Fixture input already handled in this session.',
        }
      },
    },
  ])
  const restartId = registered(restartStarted)
  assert.equal(await status(restartId), 'running')
  client = await restart()
  const restartNote = `Background task ${restartId}: interrupted by runtime shutdown`
  await wait(
    () => remote.requests.some((row) => row.prompt.includes(restartNote)),
    '计划重启恢复消息有中断结局',
  )
  const restartPrompts = remote.requests.filter((row) => row.prompt.includes(restartNote))
  assert.equal(restartPrompts.length, 1)
  assert.match(restartPrompts[0].prompt, /Automatic continuation after a planned service restart/)
  assert.equal(await status(restartId), 'stopped')
  const [saved] = await turn('AGY_BG_RESTART_READ', [tool('read', { id: restartId })])
  assert.match(saved.output, /interrupted by runtime shutdown/)
  assert.match(saved.output, /AGY_PARTIAL_OUTPUT/)
  assert.ok(!existsSync(pending.done))
  assert.equal(arrivals(restartId).length, 0)
  assert.equal(remote.requests.filter((row) => row.prompt.includes(restartNote)).length, 1)
  report('agy-background.jsonl', { ciId, firstId, secondId, cancelId, stopId, restartId })
  console.log(
    '通过：agy Default 批准后台命令、CI 接续与读输出、忙中合并、撤接续与停进程、计划重启报告中断并保留输出',
  )
  return client
}
