import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MANAGER_ISSUE_METHOD as M,
  type ManagerIssue,
  type ManagerIssueQuery,
  managerIssueFixture,
} from '../../protocol/src/manager-issues.mjs'
import type { ManagersHost } from '../src/device/manager.mjs'
import {
  IDLE_ISSUE_PAGES,
  ManagerIssueCache,
  type ManagerIssueCallOptions,
} from '../src/device/manager-issues.mjs'
import { type ManagerIssuesView, managerIssueQueryKey } from '../src/model-manager-issues.mjs'
import { settle } from './helpers.mjs'

/** 设备上的 issue：X-1、X-2，revision 可改；每次请求记一笔 */
function fixture() {
  const issues = new Map<string, ManagerIssue>()
  for (const id of ['X-1', 'X-2'] as const) {
    const issue: ManagerIssue = structuredClone(managerIssueFixture.newOrdinary)
    issue.id = id
    issues.set(id, issue)
  }
  const calls: { method: string; key: string }[] = []
  let online = true
  const host = {
    clock: {
      now: () => Date.now(),
      setTimer: (fn: () => void) => {
        fn()
        return () => {}
      },
    },
    online: () => online,
    features: () => ({ issues: true, issueDiscussions: true, issueWaiting: true }),
    log() {},
    request: async (method: string, params: any) => {
      if (method === M.list) {
        calls.push({ method, key: `${managerIssueQueryKey(params)}:${params.cursor ?? ''}` })
        const entries = [...issues.values()].map((issue) => ({
          id: issue.id,
          kind: issue.kind,
          title: issue.title,
          preview: '',
          status: issue.status,
          stateGroup: 'open',
          author: 'user',
          followUp: 'on',
          unread: false,
          revision: issue.revision,
          createdAt: 1,
          updatedAt: 1,
        }))
        return { page: { query: params, entries, total: entries.length, nextCursor: null } }
      }
      calls.push({ method, key: params.id })
      return { issue: structuredClone(issues.get(params.id)) }
    },
  } as unknown as ManagersHost
  let view: ManagerIssuesView = { pages: {}, details: {}, loading: [], error: null }
  const cache = new ManagerIssueCache(host, 'm', (next) => {
    view = next
  })
  const query = (status: string, extra: Partial<ManagerIssueQuery> = {}): ManagerIssueQuery =>
    ({ managerId: 'm', statuses: [status], order: 'newest', ...extra }) as ManagerIssueQuery
  return {
    cache,
    calls,
    issues,
    query,
    view: () => view,
    setOnline: (value: boolean) => {
      online = value
    },
    list: (q: ManagerIssueQuery, options?: ManagerIssueCallOptions) =>
      cache.call(M.list, q, options),
    read: (id: 'X-1' | 'X-2') => cache.call(M.read, { managerId: 'm', id }),
  }
}

test('变动后只重读在看的页和详情，其余记成过期、不发请求', async () => {
  const f = fixture()
  const open = f.query('open')
  const done = f.query('done')
  await f.list(open)
  await f.list(done)
  await f.read('X-1')
  await f.read('X-2')
  f.cache.watch('console', [open], ['X-1'])
  f.calls.length = 0
  await f.cache.refresh({ manual: true })
  assert.deepEqual(
    f.calls.map((c) => c.method),
    [M.list, M.read],
  )
  assert.equal(f.calls[0]!.key, `${managerIssueQueryKey(open)}:`)
  assert.equal(f.calls[1]!.key, 'X-1')
  // 过期的仍在视图里；重新看上时先照旧显示，后台重读
  const old = f.view().pages[managerIssueQueryKey(done)]
  assert.ok(old)
  const oldDetail = f.view().details['X-2']
  f.calls.length = 0
  f.cache.watch('console', [done], ['X-2'])
  assert.equal(f.view().pages[managerIssueQueryKey(done)], old, '换回来先显示上次的页')
  assert.equal(f.view().details['X-2'], oldDetail, '换回来先显示上次的详情')
  await settle()
  assert.deepEqual(f.calls.map((c) => c.method).sort(), [M.list, M.read].sort())
  assert.ok(f.view().pages[managerIssueQueryKey(done)])
  assert.ok(f.view().details['X-2'])
})

test('新鲜的页重新看上不重读；都退订后变动不再发请求', async () => {
  const f = fixture()
  const open = f.query('open')
  await f.list(open)
  f.cache.watch('a', [open], [])
  f.cache.watch('a', [], [])
  f.calls.length = 0
  f.cache.watch('b', [open], [])
  await settle()
  assert.deepEqual(f.calls, [], '没有变动过的页还是新的')
  f.cache.watch('b', [], [])
  await f.cache.refresh({ manual: true })
  assert.deepEqual(f.calls, [])
})

test('两个观察者看同一页：一个退订不影响另一个', async () => {
  const f = fixture()
  const open = f.query('open')
  await f.list(open)
  f.cache.watch('counts', [open], [])
  f.cache.watch('console', [open], [])
  f.cache.watch('console', [], [])
  f.calls.length = 0
  await f.cache.refresh({ manual: true })
  assert.deepEqual(
    f.calls.map((c) => c.method),
    [M.list],
  )
})

test('在看的页连同加载更多的后页按顺序重读', async () => {
  const f = fixture()
  const open = f.query('open')
  await f.list(open)
  await f.list({ ...open, cursor: '1' })
  f.cache.watch('console', [open], [])
  f.calls.length = 0
  await f.cache.refresh({ manual: true })
  assert.deepEqual(
    f.calls.map((c) => c.key),
    [`${managerIssueQueryKey(open)}:`, `${managerIssueQueryKey(open)}:1`],
  )
})

test('过期的页重新看上：连同当时加载更多的后页按顺序重读', async () => {
  const f = fixture()
  const open = f.query('open')
  await f.list(open)
  await f.list({ ...open, cursor: '1' })
  await f.cache.refresh({ manual: true })
  f.calls.length = 0
  f.cache.watch('console', [open], [])
  assert.ok(f.view().pages[managerIssueQueryKey(open)])
  await settle()
  assert.deepEqual(
    f.calls.map((c) => c.key),
    [`${managerIssueQueryKey(open)}:`, `${managerIssueQueryKey(open)}:1`],
  )
})

test('看上的详情还没读过或已被扔掉：观察时就读', async () => {
  const f = fixture()
  f.cache.watch('page', [], ['X-1'])
  await settle()
  assert.deepEqual(
    f.calls.map((c) => c.key),
    ['X-1'],
  )
  assert.ok(f.view().details['X-1'])
})

test('新读到的列表行比没人在看的详情新：旧详情记成过期，再看时先显示后重读', async () => {
  const f = fixture()
  const open = f.query('open')
  await f.read('X-2')
  f.issues.get('X-2')!.revision += 1
  await f.list(open)
  assert.equal(f.view().details['X-2']?.revision, 1)
  f.calls.length = 0
  f.cache.watch('page', [], ['X-2'])
  assert.equal(f.view().details['X-2']?.revision, 1)
  await settle()
  assert.deepEqual(
    f.calls.map((c) => c.key),
    ['X-2'],
  )
  assert.equal(f.view().details['X-2']?.revision, 2)
  f.cache.watch('page', [], [])
  // 在看的详情不扔（它自己会被重读）
  await f.read('X-1')
  f.cache.watch('page', [], ['X-1'])
  f.issues.get('X-1')!.revision += 1
  await f.list(open)
  assert.ok(f.view().details['X-1'])
})

test('闲置的页有上限，按最久没用的先扔；在看的不扔', async () => {
  const f = fixture()
  const watched = f.query('watched')
  await f.list(watched)
  f.cache.watch('console', [watched], [])
  for (let n = 0; n < IDLE_ISSUE_PAGES + 4; n++) await f.list(f.query(`s${n}`))
  const keys = Object.keys(f.view().pages)
  assert.equal(keys.length, IDLE_ISSUE_PAGES + 1)
  assert.ok(keys.includes(managerIssueQueryKey(watched)))
  assert.ok(!keys.includes(managerIssueQueryKey(f.query('s0'))), '最早的先扔')
  assert.ok(keys.includes(managerIssueQueryKey(f.query(`s${IDLE_ISSUE_PAGES + 3}`))))
})

test('断线时看上过期内容：保留旧快照、不发请求；重连刷新再读', async () => {
  const f = fixture()
  const done = f.query('done')
  await f.list(done)
  await f.cache.refresh({ manual: true })
  f.setOnline(false)
  f.calls.length = 0
  f.cache.watch('console', [done], [])
  assert.ok(f.view().pages[managerIssueQueryKey(done)])
  assert.equal(f.calls.length, 0)
  f.setOnline(true)
  f.cache.stop()
  await f.cache.refresh()
  assert.deepEqual(
    f.calls.map((c) => c.method),
    [M.list],
  )
})
