import assert from 'node:assert/strict'
import test from 'node:test'
import { MANAGER_ISSUE_V2_METHOD as V2 } from '../../protocol/src/manager-issue-v2.mjs'
import {
  MANAGER_ISSUE_METHOD as M,
  type ManagerIssue,
  managerIssueFixture,
} from '../../protocol/src/manager-issues.mjs'
import { channelFailure } from '../src/device/faults.mjs'
import type { ManagersHost } from '../src/device/manager.mjs'
import { ManagerIssueV2Cache } from '../src/device/manager-issue-v2.mjs'
import { ManagerIssueCache } from '../src/device/manager-issues.mjs'
import { managerIssueQueryKey } from '../src/model-manager-issues.mjs'
import { fakeClock, settle, systemClock } from './helpers.mjs'

function fixture(clock = systemClock) {
  const issue: ManagerIssue = structuredClone(managerIssueFixture.newOrdinary)
  issue.unread = true
  const query = { managerId: 'm', order: 'newest' as const }
  const calls: string[] = []
  let block: ((method: string) => Promise<void>) | null = null
  const host = {
    clock,
    online: () => true,
    features: () => ({ issues: true, issueDiscussions: true }),
    log() {},
    fail: channelFailure,
    request: async (method: string, params: unknown) => {
      calls.push(method)
      await block?.(method)
      if (method === M.list)
        return { page: { query: params, entries: [], total: 0, nextCursor: null } }
      return { issue: structuredClone(issue) }
    },
  } as unknown as ManagersHost
  const cache = new ManagerIssueCache(host, 'm', () => {})
  return {
    cache,
    calls,
    issue,
    query,
    block: (next: typeof block) => {
      block = next
    },
  }
}

test('慢设备：1000次同页/已读请求各合并为一条，已读成功不会触发全页刷新', async () => {
  const f = fixture()
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  f.block(() => wait)
  const seen = { managerId: 'm', id: f.issue.id, revision: f.issue.revision }
  const requests = Array.from({ length: 1000 }, () => [
    f.cache.call(M.list, f.query),
    f.cache.call(M.seen, seen),
  ]).flat()
  await settle()
  assert.deepEqual(f.calls, [M.list, M.seen], '两种请求互不串行阻塞')
  f.issue.unread = false
  release()
  await Promise.all(requests)
  await settle()
  assert.deepEqual(f.calls, [M.list, M.seen])
})

test('超时后发布失败不立即重试；冷却结束或重连后可恢复', async (t) => {
  t.mock.method(Date, 'now', () => 1000)
  const f = fixture()
  f.block(async () => {
    throw new Error('timeout')
  })
  await assert.rejects(f.cache.call(M.list, f.query), /timeout/)
  const failed = await Promise.allSettled(
    Array.from({ length: 1000 }, () => f.cache.call(M.list, f.query)),
  )
  assert.ok(failed.every((result) => result.status === 'rejected'))
  assert.equal(f.calls.length, 1)
  f.block(null)
  t.mock.method(Date, 'now', () => 31_001)
  await f.cache.call(M.list, f.query)
  assert.equal(f.calls.length, 2)
  f.block(async () => {
    throw new Error('timeout')
  })
  await assert.rejects(f.cache.call(M.read, { managerId: 'm', id: f.issue.id }))
  f.cache.watch('ui', [], [f.issue.id])
  f.cache.stop()
  f.block(null)
  await f.cache.refresh()
  assert.equal(f.calls.at(-1), M.read, '断线前的已订阅详情在恢复后重读')
})

test('手动重试立即绕过冷却并合并连点，同期自动重读仍受冷却限制', async () => {
  for (const method of [M.list, M.read] as const) {
    const f = fixture()
    const params = method === M.list ? f.query : { managerId: 'm', id: f.issue.id }
    f.block(async () => {
      throw new Error('timeout')
    })
    await assert.rejects(f.cache.call(method, params), /timeout/)
    let release!: () => void
    const wait = new Promise<void>((resolve) => {
      release = resolve
    })
    f.block(() => wait)
    const manual = f.cache.call(method, params, { manual: true })
    assert.equal(f.cache.call(method, params, { manual: true }), manual)
    await settle()
    assert.equal(f.calls.length, 2, '手动请求不等30秒冷却')
    await assert.rejects(f.cache.call(method, params), /timeout/, '自动重读不借手动重试绕过冷却')
    assert.equal(f.calls.length, 2)
    release()
    await manual
    f.block(null)
    await f.cache.call(method, params)
    assert.equal(f.calls.length, 3, '手动成功清理失败记录')
  }
})

test('手动整板刷新立即重读失败页，自动通知刷新保持冷却', async () => {
  const f = fixture()
  f.block(async () => {
    throw new Error('timeout')
  })
  await assert.rejects(f.cache.call(M.list, f.query), /timeout/)
  f.cache.watch('ui', [f.query], [])
  await settle()
  await assert.rejects(f.cache.refresh(), /timeout/)
  assert.equal(f.calls.length, 1)
  f.block(null)
  await f.cache.refresh({ manual: true })
  assert.equal(f.calls.length, 2)
})

test('通知风暴：跨帧通知在50ms窗口合并；慢读取期间的新通知隔750ms补读一轮', async () => {
  const clock = fakeClock()
  const f = fixture(clock.clock)
  await f.cache.call(M.list, f.query)
  f.cache.watch('ui', [f.query], [])
  f.calls.length = 0
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  f.block(() => wait)
  const refreshing = f.cache.refresh()
  for (let n = 0; n < 1000; n++) {
    void f.cache.refresh()
    if (n % 100 === 0) await settle()
  }
  clock.advance(49)
  await settle()
  assert.equal(f.calls.length, 0)
  clock.advance(1)
  await settle()
  assert.deepEqual(f.calls, [M.list])
  for (let n = 0; n < 1000; n++) void f.cache.refresh()
  f.block(null)
  release()
  await settle()
  clock.advance(749)
  await settle()
  assert.deepEqual(f.calls, [M.list])
  clock.advance(1)
  await refreshing
  assert.deepEqual(f.calls, [M.list, M.list])
})

test('通知合并使用注入的时钟，停止时取消窗口且不发送迟到请求', async () => {
  const clock = fakeClock()
  const f = fixture(clock.clock)
  await f.cache.call(M.list, f.query)
  f.cache.watch('ui', [f.query], [])
  f.calls.length = 0
  const refreshing = f.cache.refresh()
  await settle()
  assert.equal(clock.pending(), 1)
  clock.advance(49)
  await settle()
  assert.deepEqual(f.calls, [])
  f.cache.stop()
  await refreshing
  assert.equal(clock.pending(), 0)
  clock.advance(100)
  await settle()
  assert.deepEqual(f.calls, [])
})

for (const version of ['v1', 'v2'] as const) {
  test(`${version}：持续六秒的通知风暴限流，末次变更后补齐五页`, async (t) => {
    const clock = fakeClock(0)
    const calls: { at: number; cursor: string | undefined }[] = []
    const query = { managerId: 'm', order: 'newest' as const }
    const counts = {
      waiting: 0,
      stuck: 0,
      active: 5,
      ended: 0,
      none: 0,
      noneNeeds: 0,
      untriaged: 0,
      needsYou: 0,
    }
    let revision = 1
    const host = {
      clock: clock.clock,
      online: () => true,
      features: () => ({ issues: true, issueV2: version === 'v2' }),
      log: (msg: string) => assert.fail(msg),
      request: async (method: string, params: { cursor?: string }) => {
        assert.equal(method, version === 'v1' ? M.list : V2.query)
        calls.push({ at: clock.clock.now(), cursor: params.cursor })
        const page = Number(params.cursor ?? 0)
        const id = `X-${page + 1}`
        const entries = [
          {
            id,
            revision,
            kind: 'ordinary',
            title: id,
            preview: '',
            status: 'in_progress',
            stateGroup: 'open',
            author: 'manager',
            followUp: 'on',
            unread: false,
            createdAt: page + 1,
            updatedAt: page + 1,
            state: 'active',
            stateWhy: 'recent',
            stateSince: 1,
            summary: null,
            latest: null,
            replyOwed: false,
            sources: [],
            needs: { count: 0, related: 0 },
            todos: { open: 0, total: 0 },
            lines: { total: 0, running: 0, failed: 0 },
          },
        ]
        await new Promise<void>((resolve) => clock.clock.setTimer(resolve, 150))
        const reply = { entries, total: 5, nextCursor: page < 4 ? String(page + 1) : null }
        return version === 'v1'
          ? { page: { query: params, ...reply } }
          : { ...reply, counts, now: 1 }
      },
    } as unknown as ManagersHost
    let v1Entries: readonly { revision: number }[] = []
    const v1 = new ManagerIssueCache(host, 'm', (view) => {
      v1Entries = view.pages[managerIssueQueryKey(query)]?.entries ?? []
    })
    const v2 = new ManagerIssueV2Cache(host, 'm', { filter: { states: ['active'] } }, () => {})
    const tick = async (ms: number) => {
      await settle()
      clock.advance(ms)
      await settle()
    }
    for (let page = 0; page < 5; page++) {
      const read =
        version === 'v1'
          ? v1.call(M.list, { ...query, ...(page ? { cursor: String(page) } : {}) })
          : page
            ? v2.more('active')
            : v2.query()
      await tick(150)
      await read
    }
    if (version === 'v1') v1.watch('ui', [query], [])
    const started = clock.clock.now()
    calls.length = 0
    for (let ms = 0; ms < 6000; ms += 10) {
      if (ms % 30 === 0) {
        revision++
        if (version === 'v1') void v1.refresh()
        else v2.notify({ managerId: 'm', issueId: 'X-1', revision, change: 'updated' })
      }
      await tick(10)
      if (ms === 200) {
        const entries = version === 'v1' ? v1Entries : v2.view().list.groups.active.entries
        assert.ok(entries[0]!.revision > 1, '首页先于后页显示新内容')
        if (version === 'v2') assert.equal(entries.length, 5, '新后页抵达前保留已加载的行')
      }
    }
    const during = calls.length
    for (let ms = 0; ms < 3000; ms += 10) await tick(10)
    const lastFirst = calls.findLast((call) => !call.cursor)
    t.diagnostic(
      `6 秒 ${during} 次；含补读共 ${calls.length} 次；最后一轮在 ${lastFirst!.at - started}ms 开始`,
    )
    assert.ok(lastFirst!.at > started + 5970, '末次通知后重新请求首页')
    assert.ok(during <= 20, '读完一轮后给设备留空档')
    for (const [i, call] of calls.entries())
      if (i && !call.cursor) assert.ok(call.at - calls[i - 1]!.at >= 150 + 750)
    const entries = version === 'v1' ? v1Entries : v2.view().list.groups.active.entries
    assert.deepEqual(
      entries.map((entry) => entry.revision),
      Array(5).fill(revision),
    )
  })
}
