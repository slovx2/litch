import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { BackgroundShells, type ShellTask } from '../../shared/src/background-shell.mjs'
import { dispose, FAKE_AGENT, isolate, scene, text, turn } from './client.mjs'

const shell = (tool: string, args: object) =>
  text(`tool gemini shell_${tool} ${JSON.stringify(args)}`)
const caps = JSON.stringify({ loadSession: true, sessionCapabilities: { resume: {}, close: {} } })

const agyScene = () =>
  scene({
    CHA_ACP_AGENT: 'agy',
    CHA_AGY_CLI: process.execPath,
    CHA_AGY_ARGS: `"${FAKE_AGENT}"`,
    FAKE_ACP_CAPS: caps,
  })

test('agy Default：没有 MCP 审批回调也要先批准实际命令；拒绝不注册，批准后仍是 Default', async () => {
  const s = await agyScene()
  try {
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const input = shell('start', { command: 'printf approved', cwd: '..', wake_on_exit: false })
    let decision = 'decline'
    s.desktop.onRequest((request) => {
      assert.equal(request.method, 'item/commandExecution/requestApproval')
      assert.equal(request.params.command, 'printf approved')
      assert.equal(request.params.cwd, resolve(s.cwd, '..'))
      assert.deepEqual(request.params.availableDecisions, ['accept', 'decline', 'cancel'])
      return { decision }
    })
    const refused = await turn(s, thread.id, input)
    assert.match(JSON.stringify(refused.items), /No task was started or registered/)
    assert.deepEqual(s.server.shells?.list(thread.id), [])
    decision = 'accept'
    const allowed = await turn(s, thread.id, input)
    assert.match(JSON.stringify(allowed.items), /Automatic continuation is off/)
    const [task] = s.server.shells?.list(thread.id) ?? []
    assert.ok(task)
    assert.equal(
      (await s.server.shells?.read(thread.id, task.id, { waitSeconds: 5 }))?.output,
      'approved',
    )
    assert.equal(s.desktop.requests.length, 2)
    assert.ok(!s.server.live.get(thread.id)?.agyFullAccess)
    decision = 'cancel'
    await turn(s, thread.id, input)
    assert.equal(s.server.shells?.list(thread.id).length, 1)
    assert.ok((await s.received()).some(({ method }) => method === 'session/cancel'))
  } finally {
    await dispose(s)
  }
})

test('agy 在当前回合读到完成结果，消费接续；没有重复唤醒', async () => {
  const s = await agyScene()
  try {
    const { thread } = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      permissions: ':danger-full-access',
    })
    const first = await turn(s, thread.id, shell('start', { command: 'sleep 1; printf result' }))
    assert.match(JSON.stringify(first.items), /Completion registered/)
    const [task] = s.server.shells?.list(thread.id) ?? []
    assert.ok(task)
    const read = await turn(s, thread.id, shell('read', { id: task.id, wait_seconds: 5 }))
    assert.match(JSON.stringify(read.items), /completed \(exit code 0\)/)
    assert.match(JSON.stringify(read.items), /result/)
    await sleep(500)
    assert.equal(s.desktop.notifications.filter((row) => row.method === 'turn/completed').length, 2)
    assert.equal(s.desktop.requests.length, 0)
  } finally {
    await dispose(s)
  }
})

test('agy：会话已释放，后台命令退出到交付接续之间仍不能切换账号', async () => {
  const s = await agyScene()
  try {
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    await s.desktop.call('thread/unsubscribe', { threadId: thread.id })
    assert.equal(s.server.live.has(thread.id), false)
    const shells = s.server.shells
    assert.ok(shells)
    const task = shells.start(thread.id, { command: 'printf done' }, s.cwd)
    assert.equal(s.server.accountBusy(), true)
    await shells.read(thread.id, task.id, { waitSeconds: 5 })
    assert.equal(shells.runningCount(), 0)
    assert.equal(s.server.accountBusy(), true)
    assert.ok(shells.cancelWake(thread.id, task.id))
    assert.equal(s.server.accountBusy(), false)
  } finally {
    await dispose(s)
  }
})

test('agy：运行时非正常退出只恢复任务记录，不复用进程号；下一轮报告一次', async () => {
  const s = await isolate()
  const task: ShellTask = {
    id: 'shell-fixture',
    threadId: 'one',
    command: 'sleep 30',
    title: 'fixture',
    cwd: s.cwd,
    pid: 123,
    status: 'running',
    exitCode: 0,
    signal: null,
    startedAt: 1,
    log: resolve(s.home, 'background-shell/one/shell-fixture.log'),
    logBytes: 0,
    totalBytes: 0,
    continuation: { state: 'registered' },
  }
  let snapshot = [task]
  const shells = new BackgroundShells(
    resolve(s.home, 'background-shell'),
    { changed: () => {}, finished: () => assert.fail('不能重投旧接续') },
    () => 400,
    {
      read: () => structuredClone(snapshot),
      write: (_id, saved) => (snapshot = structuredClone(saved)),
    },
  )
  try {
    assert.equal(shells.get('one', task.id)?.pid, null)
    assert.equal(shells.get('one', task.id)?.exitCode, null)
    assert.equal(shells.get('one', task.id)?.status, 'stopped')
    assert.equal(shells.hasPendingWake('one'), false)
    assert.equal(shells.stop('one', task.id, 'user'), false)
    assert.match(shells.takeStopNotice('one') ?? '', /process outcome unverified/)
    assert.equal(shells.takeStopNotice('one'), null)
    assert.equal(snapshot[0]?.continuation?.restartNotice, undefined)
  } finally {
    await shells.close()
    await s.restore()
  }
})
