// 定时任务后台 follow 的归属隔离：只跟踪本轮归属的后台任务 ID 集合，忽略会话上既有或后续新起的无关任务；
// 归属任务全部结束且对应收尾 backgroundTask 回合完成后立即收敛退出。
import assert from 'node:assert/strict'
import test from 'node:test'
import type { LitchBackgroundTask } from '../../protocol/src/background-tasks.mjs'
import type { EngineLink } from '../src/engine-link.mjs'
import { type FollowUpdate, followBackground } from '../src/task-follow.mjs'

function fakeLink() {
  let listener: (method: string, params: unknown) => void = () => {}
  let closed = false
  const closeListeners = new Set<() => void>()
  const link = {
    onNotification: (fn: typeof listener) => {
      listener = fn
      return () => {
        listener = () => {}
      }
    },
    onClose: (fn: () => void) => {
      closeListeners.add(fn)
      return () => closeListeners.delete(fn)
    },
    close: () => {
      if (closed) return
      closed = true
      for (const fn of [...closeListeners]) fn()
    },
  } as unknown as EngineLink
  return {
    link,
    emit: (method: string, params: unknown) => listener(method, params),
    isClosed: () => closed,
  }
}

const bg = (id: string, status: LitchBackgroundTask['status']): LitchBackgroundTask => ({
  id,
  kind: 'shell',
  title: id,
  status,
  startedAt: 1_000,
  ...(status === 'running' ? {} : { endedAt: 2_000 }),
})

test('task-follow：无关常驻任务的 backgroundTask 回合不覆写本 run；归属任务收尾后立即 stop', () => {
  const { link, emit, isClosed } = fakeLink()
  let tasks: LitchBackgroundTask[] = [bg('guard', 'running'), bg('owned-1', 'running')]
  const patches: FollowUpdate[] = []
  const stop = followBackground(
    {
      now: Date.now,
      limitMs: 60_000,
      settleMs: 30_000,
      backgroundTasks: () => tasks,
      backgroundWakes: () => true,
      summaryOf: (text) => text,
      log: () => {},
    },
    link,
    't1',
    ['owned-1'],
    (patch) => patches.push(patch),
  )
  try {
    // 会话上已有常驻任务 guard 先退出并触发 backgroundTask 回合：归属任务 owned-1 仍在跑，不应覆写本 run
    tasks = [bg('guard', 'completed'), bg('owned-1', 'running')]
    emit('litch/thread/background/changed', { threadId: 't1', tasks, wakesOnFinish: true })
    emit('turn/started', {
      threadId: 't1',
      turn: { id: 'wake-guard', litchOrigin: 'backgroundTask' },
    })
    emit('item/completed', {
      threadId: 't1',
      turnId: 'wake-guard',
      item: { type: 'agentMessage', text: '常驻看护汇报' },
    })
    emit('turn/completed', {
      threadId: 't1',
      turn: { id: 'wake-guard', litchOrigin: 'backgroundTask' },
    })
    assert.deepEqual(patches, [], '无关常驻任务的续跑回合不得覆写本 run')
    assert.equal(isClosed(), false)

    // 会话上后续又新起一个无关常驻任务 guard-2，同时归属任务 owned-1 结束并完成续跑回合
    tasks = [bg('guard-2', 'running'), bg('owned-1', 'completed')]
    emit('litch/thread/background/changed', { threadId: 't1', tasks, wakesOnFinish: true })
    emit('turn/started', {
      threadId: 't1',
      turn: { id: 'wake-owned', litchOrigin: 'backgroundTask' },
    })
    emit('item/completed', {
      threadId: 't1',
      turnId: 'wake-owned',
      item: { type: 'agentMessage', text: '本轮归属任务完成' },
    })
    emit('turn/completed', {
      threadId: 't1',
      turn: { id: 'wake-owned', litchOrigin: 'backgroundTask' },
    })
    assert.deepEqual(patches, [{ summary: '本轮归属任务完成', backgroundTasks: 0 }])
    assert.equal(isClosed(), true, '归属任务归零且收尾回合完成后应立即 stop，不受 guard-2 拖延')

    // 之后再有无关 backgroundTask 回合也不会再触发更新
    emit('turn/started', {
      threadId: 't1',
      turn: { id: 'wake-later', litchOrigin: 'backgroundTask' },
    })
    emit('item/completed', {
      threadId: 't1',
      turnId: 'wake-later',
      item: { type: 'agentMessage', text: '后续无关汇报' },
    })
    emit('turn/completed', {
      threadId: 't1',
      turn: { id: 'wake-later', litchOrigin: 'backgroundTask' },
    })
    assert.equal(patches.length, 1)
  } finally {
    stop()
  }
})

test('task-follow：归属任务结束后未收到续跑回合，在 settle 超时后清零并收敛', async () => {
  const { link, emit, isClosed } = fakeLink()
  let tasks: LitchBackgroundTask[] = [bg('owned-1', 'running'), bg('guard', 'running')]
  const patches: FollowUpdate[] = []
  const stop = followBackground(
    {
      now: Date.now,
      limitMs: 60_000,
      settleMs: 30,
      backgroundTasks: () => tasks,
      backgroundWakes: () => true,
      summaryOf: (text) => text,
      log: () => {},
    },
    link,
    't1',
    ['owned-1'],
    (patch) => patches.push(patch),
  )
  try {
    tasks = [bg('owned-1', 'stopped'), bg('guard', 'running')]
    emit('litch/thread/background/changed', { threadId: 't1', tasks, wakesOnFinish: true })
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.deepEqual(patches, [{ backgroundTasks: 0 }])
    assert.equal(isClosed(), true)
  } finally {
    stop()
  }
})
