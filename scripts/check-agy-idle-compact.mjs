// 正式设备和官方 agy；模型及时间阈值由隔离夹具控制。
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { MANAGER_METHOD } from '../packages/device/dist/packages/protocol/src/manager.mjs'
import { IDLE_COMPACT_READ } from '../packages/device/dist/packages/protocol/src/manager-idle-compact.mjs'
import { SESSION_TREE_METHOD } from '../packages/device/dist/packages/protocol/src/session-tree.mjs'
import { background } from './check-agy-manager-model.mjs'

const text = (value) => [{ type: 'text', text: value }]
const fakeUsage = 80_000
const scanAdvance = 6 * 60_000
const toolResults = (remote, marker) =>
  remote.requests
    .filter((row) => row.prompt.includes(marker))
    .flatMap((row) => JSON.parse(row.contents).at(-1)?.parts ?? [])
    .flatMap((part) => part.functionResponse ?? [])
const tidy = [
  { call: 'manager_chat_messages', args: { limit: 30 } },
  {
    call: 'manager_chat_skip',
    args: (body) => {
      const { functionResponse } = body.contents
        .flatMap((entry) => entry.parts ?? [])
        .findLast((part) => part.functionResponse?.name.endsWith('_manager_chat_messages'))
      return {
        messages: JSON.parse(functionResponse.response.output).messages.map((row) => row.id),
        reason: 'Fixture input already handled in the conversation.',
      }
    },
  },
]

export async function checkAgyIdleCompact({
  client,
  device,
  manager,
  remote,
  root,
  advance,
  wait,
  report,
}) {
  const { id, threadId } = manager
  const tree = device.sessionTree
  const engine = await tree.link('agy')
  const read = (target = threadId) => engine.request(IDLE_COMPACT_READ, { threadId: target })
  const state = (target = threadId) => device.managers.store.idleCompact(target)
  const scan = () => device.managers.idleCompact.tick()
  const finish = async (turnId) =>
    (
      await client.waitFor(
        (row) => row.method === 'turn/completed' && row.params.turn.id === turnId,
        25_000,
      )
    ).params.turn
  const begin = async (marker) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      try {
        return (await client.call('turn/start', { threadId, input: text(marker) })).turn.id
      } catch (error) {
        if (error?.code !== -32009) throw error
        await sleep(25)
      }
    }
    assert.fail(`未能开始用户回合：${marker}`)
  }
  const turn = async (marker, steps, size = fakeUsage) => {
    remote.context(marker, size)
    remote.script(marker, [...steps, ...tidy])
    const finished = await finish(await begin(marker))
    assert.equal(finished.status, 'completed')
    await wait(() => !tree.isActive(threadId), '经理闲置')
    return finished
  }

  await client.call(MANAGER_METHOD.update, {
    managerId: id,
    idleCompact: { enabled: true, idleMinutes: 5, contextPercent: 1 },
  })
  await client.call('thread/settings/update', { threadId, permissions: ':danger-full-access' })
  const firstMarker = 'AGY_IDLE_FIRST_SAMPLE'
  const seed = await turn(firstMarker, [
    { call: 'manager_issue_create', args: { title: 'Compact fixture' } },
  ])
  const issue = JSON.parse(
    toolResults(remote, firstMarker).find(({ name }) => name.endsWith('_manager_issue_create'))
      .response.output,
  ).issue.id
  const previous = await read()
  const same = await turn('AGY_IDLE_UNCHANGED_SAMPLE', [])
  const stale = await read()
  assert.equal(stale.lastTurnId, same.id)
  assert.equal(stale.usageTurnId, null, 'agy 没再报相同占用，旧回合的快照不能冒充新用量')
  const next = await turn('AGY_IDLE_FRESH_SAMPLE', [], fakeUsage + 2000)
  const before = await read()
  report('agy-idle-compact.jsonl', { previous, stale, before })
  assert.equal(previous.usageTurnId, seed.id)
  assert.equal(before.usageTurnId, next.id)
  assert.ok(before.usedTokens > before.windowTokens / 100, JSON.stringify(before))
  await assert.rejects(
    engine.request('thread/compact/start', { threadId, litchIdleCompact: previous }),
    /状态已改变/,
  )

  const summary = Promise.withResolvers()
  remote.compactNext({ gate: summary.promise })
  const attempts = remote.compactions.length
  advance(scanAdvance)
  scan()
  let queued
  const lineMarker = 'AGY_IDLE_CHILD_AFTER_COMPACT'
  remote.context(lineMarker, fakeUsage)
  const releaseChild = remote.hold(lineMarker)
  remote.context('AGY_IDLE_USER_AFTER_COMPACT', 2000)
  remote.script('AGY_IDLE_USER_AFTER_COMPACT', [
    ...tidy,
    { call: 'manager_summary' },
    {
      call: 'sessions_start',
      args: {
        title: lineMarker,
        prompt: lineMarker,
        background,
        harness: 'agy',
        kind: 'fresh',
        initiation: 'user_asked',
        issue,
        worktree: false,
        wake_parent: false,
      },
    },
  ])
  try {
    await wait(() => remote.compactions.length === attempts + 1, '经理压缩请求已交给回环模型')
    assert.equal((await read()).idle, false)
    queued = begin('AGY_IDLE_USER_AFTER_COMPACT')
    await sleep(200)
    assert.ok(!remote.requests.some((row) => row.prompt.includes('AGY_IDLE_USER_AFTER_COMPACT')))
  } finally {
    summary.resolve()
  }
  assert.equal((await finish(await queued)).status, 'completed')
  await tree.settleIdleCompacts()
  assert.ok(state().last)
  const follow = remote.requests.find((row) => row.prompt.includes('AGY_IDLE_USER_AFTER_COMPACT'))
  assert.match(follow?.contents ?? '', /AGY_FIXTURE_COMPACT_SUMMARY/)
  const results = toolResults(remote, 'AGY_IDLE_USER_AFTER_COMPACT')
  assert.ok(
    results.some(({ name, response }) => name.endsWith('_manager_summary') && response.output),
  )
  const child = JSON.parse(
    results.find(({ name }) => name.endsWith('_sessions_start')).response.output,
  ).thread_id
  assert.match(child, /^agy:acp:/)
  try {
    await client.call(SESSION_TREE_METHOD.reportSet, { threadId: child, reportParent: false })
  } finally {
    releaseChild()
  }
  await wait(
    () => remote.requests.some((row) => row.prompt.includes(lineMarker)) && !tree.isActive(child),
    '压缩后经理派出工作线',
  )
  const childBefore = await read(child)
  assert.ok(childBefore.usedTokens > childBefore.windowTokens / 100)
  advance(scanAdvance)
  for (let attempt = 0; attempt < 5 && !state(child).last; attempt++) {
    scan()
    await tree.settleIdleCompacts()
  }
  assert.ok(state(child).last, '工作线独立压缩并记录结果')
  assert.equal((await read(child)).lastTurnId, childBefore.lastTurnId)
  report('agy-idle-compact.jsonl', { manager: state().last, child: state(child).last })

  const gate = join(root, 'agy-compact-background.gate')
  await turn('AGY_IDLE_BACKGROUND_START', [
    {
      call: 'shell_start',
      args: {
        command: `while [ ! -f '${gate}' ]; do sleep 0.05; done; printf AGY_IDLE_BACKGROUND_RESULT`,
        title: 'Fixture background event',
      },
    },
  ])
  assert.equal((await read()).idle, false)
  const backgroundAttempts = remote.compactions.length
  advance(scanAdvance)
  scan()
  await tree.settleIdleCompacts()
  assert.equal(remote.compactions.length, backgroundAttempts)
  // 只匹配唤醒提示里的任务结果；发出的命令原文也含有同一个标记。
  writeFileSync(gate, 'ready')
  await wait(
    () =>
      remote.requests.some(
        (row) =>
          row.prompt.includes('<litch-background-event>') &&
          row.prompt.includes('AGY_IDLE_BACKGROUND_RESULT'),
      ) && !tree.isActive(threadId),
    '后台结果未被压缩吞掉',
  )

  const failedSeed = await turn('AGY_IDLE_FAILURE_SAMPLE', [], fakeUsage + 9000)
  const latestGood = state().last
  const failureAt = remote.compactions.length
  remote.compactNext({ fail: true })
  advance(scanAdvance)
  for (let attempt = 0; attempt < 6 && remote.compactions.length === failureAt; attempt++) {
    scan()
    await tree.settleIdleCompacts()
    // 线路回报或后台唤醒可能先占了串行锁；遵从设备下一次探测时间。
    if (remote.compactions.length === failureAt) {
      await sleep(100)
      advance(31_000)
    }
  }
  assert.equal(remote.compactions.length, failureAt + 1)
  assert.deepEqual(state().last, latestGood)
  assert.match(state().attempted, new RegExp(failedSeed.id))
  const failed = (
    await client.call('thread/read', { threadId, includeTurns: true })
  ).thread.turns.at(-1)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.items[0].type, 'contextCompaction')
  advance(scanAdvance)
  scan()
  await tree.settleIdleCompacts()
  assert.equal(remote.compactions.length, failureAt + 1)
  assert.equal((await finish(await begin('AGY_IDLE_CONTINUE_AFTER_FAILURE'))).status, 'completed')
  report('agy-idle-compact.jsonl', { failed: failed.error, attempts: remote.compactions.length })
  console.log(
    '通过：真实 agy 经理和工作线空闲压缩、旧快照拒绝、压缩中用户输入、看板和派线、后台任务保留、失败退让',
  )
}
