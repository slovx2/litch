import assert from 'node:assert/strict'
import test from 'node:test'
import { AGY_ACCOUNTS } from '../../protocol/src/agy-accounts.mjs'
import { BACKGROUND_TASKS_NOTIFICATION } from '../../protocol/src/background-tasks.mjs'
import { FakeEngine } from './fake-engine.mjs'
import { rig, settle } from './helpers.mjs'
import { intervalTask } from './task-kit.mjs'

test('设备透传 agy 强切参数，不误停其他引擎或定时任务配置，并抑制被停子会话后台误唤醒父会话', async () => {
  const agy = new FakeEngine('agy')
  const pi = new FakeEngine('pi')
  agy.declaration = {
    ...agy.declaration,
    extensions: ['acpControls', AGY_ACCOUNTS, 'backgroundTasks', 'clientTools'],
    features: { backgroundTasks: true },
  }
  let selectSeen: any = null
  let agySeq = 0
  const baseStart = agy.handlers['thread/start']
  assert.ok(baseStart)
  agy.handlers['thread/start'] = (params, connection) => {
    const res = baseStart(params, connection) as { thread: { id: string } }
    const oldId = res.thread.id
    const id = `agy:acp:${++agySeq}`
    res.thread.id = id
    const found = agy.threads.find((t) => t.id === oldId)
    if (found) found.id = id
    const turns = agy.turns.get(oldId)
    if (turns) {
      agy.turns.delete(oldId)
      agy.turns.set(id, turns)
    }
    const subs = agy.subscribers.get(oldId)
    if (subs) {
      agy.subscribers.delete(oldId)
      agy.subscribers.set(id, subs)
    }
    return res
  }

  let agyChild = ''
  agy.handlers['litch/acp/accounts/select'] = (params) => {
    selectSeen = params
    // 模拟强切过程中 agy 停止子会话后台任务，发出 status:'stopped' 通知
    agy.notify(BACKGROUND_TASKS_NOTIFICATION.changed, {
      threadId: agyChild,
      tasks: [
        {
          id: 'shell-1',
          kind: 'shell',
          title: 'sleep 30',
          status: 'stopped',
          startedAt: 1000,
          endedAt: 2000,
        },
      ],
      wakesOnFinish: false,
    })
    return { current: params.litchAgyAccountId }
  }

  const env = rig({ agy, pi }, { settleMs: 10, listTimeoutMs: 2000 })
  try {
    const client = env.connect()
    await client.initialize([
      'harness',
      'acpControls',
      AGY_ACCOUNTS,
      'backgroundTasks',
      'sessionTree',
      'deviceTasks',
    ])

    // 建立一个 pi 引擎活跃回合与一个定时任务配置，确认强切不影响它们
    const piStarted = await client.call('thread/start', { harness: 'pi', cwd: '/work' })
    const piThread = piStarted.thread.id as string
    await client.call('turn/start', {
      threadId: piThread,
      input: [{ type: 'text', text: 'pi-still-running' }],
    })
    const { task } = await client.call('litch/task/create', {
      ...intervalTask('/work', 60),
      name: '保留的定时任务',
      target: {
        kind: 'newThread',
        harness: 'agy',
        cwd: '/work',
        workspaceId: null,
        settings: { model: null, effort: null, permission: null },
      },
    })

    // 经真实协议建立 agy 父会话与子会话（工作线），构造子会话 backgroundOwed
    const parentStarted = await client.call('thread/start', { harness: 'agy', cwd: '/work' })
    const agyParent = parentStarted.thread.id as string
    const startedChild = await client.call('litch/session/start', {
      parentThreadId: agyParent,
      kind: 'fresh',
      title: '工作线',
      prompt: '跑一个后台命令',
      wakeParent: true,
    })
    agyChild = startedChild.threadId as string
    agy.notify(BACKGROUND_TASKS_NOTIFICATION.changed, {
      threadId: agyChild,
      tasks: [
        { id: 'shell-1', kind: 'shell', title: 'sleep 30', status: 'running', startedAt: 1000 },
      ],
      wakesOnFinish: true,
    })
    agy.end(agyChild, 'completed', '后台命令已启动')
    await settle(80)
    const parentTurnsBefore = (agy.turns.get(agyParent) ?? []).length

    // 经设备转发显式强切
    const result = await client.call('litch/acp/accounts/select', {
      harness: 'agy',
      litchAgyAccountId: '00000000-0000-4000-8000-000000000002',
      expectedCurrent: 'default',
      force: true,
    })
    assert.deepEqual(result, { current: '00000000-0000-4000-8000-000000000002' })
    assert.deepEqual(selectSeen, {
      litchAgyAccountId: '00000000-0000-4000-8000-000000000002',
      expectedCurrent: 'default',
      force: true,
    })

    await settle(100)
    // 被强切停掉的后台任务补报标记为 stopped by the user，且绝不能自动唤醒父会话
    const parentTurnsAfter = (agy.turns.get(agyParent) ?? []).length
    assert.equal(
      parentTurnsAfter,
      parentTurnsBefore,
      '强切停止子会话后台任务不得自动唤醒 agy 父会话',
    )
    const notes = env.device.sessionTree.store.notes(agyParent)
    const bgNote = notes.find((n) => n.excerpt.includes('Background tasks finished'))
    assert.ok(bgNote, '应保留非唤醒的后台停止记录')
    assert.equal(bgNote.wake, false, '强切停止的后台任务回报不得设为唤醒父会话')

    // pi 引擎未收到打断，定时任务配置完好保留
    assert.equal(
      pi.seen.some((m) => m.method === 'turn/interrupt'),
      false,
      '不得误停其他引擎的回合',
    )
    const tasks = await client.call('litch/task/list', {})
    assert.ok(tasks.data.some((row: any) => row.id === task.id && row.status === 'active'))
  } finally {
    await env.close()
  }
})
