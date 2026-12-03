// issue 第二版接进经理核心：能力检测、断线读缓存、筛选按经理记住、通知带列表头就地更新、条目页参数。
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MANAGER_ISSUE_V2_METHOD as M,
  type ManagerIssueListParams,
} from '../../protocol/src/manager-issue-v2.mjs'
import { MANAGER_ISSUE_METHOD } from '../../protocol/src/manager-issues.mjs'
import type { HostSink } from '../src/channel/server.mjs'
import { createManagers, IDLE_BOARDS, type ManagersHost } from '../src/device/manager.mjs'
import { FakeIssueDevice } from '../src/mock/mock-issue-v2-device.mjs'
import { sampleIssueV2 } from '../src/mock/sample-issue-v2.mjs'
import type { ManagerBoardTopicView, ManagerFeaturesView } from '../src/model-manager.mjs'
import { fakeClock } from './helpers.mjs'

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function fixture(features: Partial<ManagerFeaturesView> = { issues: true, issueV2: true }) {
  const time = fakeClock()
  const now = () => Math.floor(time.clock.now() / 1000)
  const device = new FakeIssueDevice(sampleIssueV2(now(), 'zh-CN'), () => null, now)
  let online = true
  const requests: { method: string; params: any }[] = []
  const host: ManagersHost = {
    clock: time.clock,
    deviceId: 'local',
    online: () => online,
    supported: () => true,
    features: () => ({ feedback: true, posts: true, ignore: true, ...features }),
    request: (async (method: string, params: any) => {
      requests.push({ method, params })
      if (method === M.query) return structuredClone(device.query(params as ManagerIssueListParams))
      if (method === M.unassigned)
        return structuredClone(device.unassigned(params.cursor, params.limit))
      if (method === MANAGER_ISSUE_METHOD.read) return structuredClone(device.read(params.id))
      if (method === MANAGER_ISSUE_METHOD.list)
        return { page: { query: params, entries: [], total: 0, nextCursor: null } }
      if (method === 'litch/manager/board/read')
        return {
          board: {
            managerId: params.managerId,
            situation: null,
            decisions: [],
            items: [],
            lines: [],
            activities: [],
            changes: [],
          },
        }
      throw new Error(`unexpected ${method}`)
    }) as ManagersHost['request'],
    fail: (error) => error as never,
    changed() {},
    log() {},
  }
  const managers = createManagers(host)
  const views = new Map<string, ManagerBoardTopicView>()
  const sink = (managerId: string): HostSink =>
    ({
      snapshot: (view: ManagerBoardTopicView) => views.set(managerId, view),
      delta: (ops: { op: string; view: ManagerBoardTopicView }[]) => {
        for (const op of ops) views.set(managerId, op.view)
      },
    }) as unknown as HostSink
  return {
    time,
    device,
    managers,
    requests,
    sink,
    view: (managerId = 'm1') => views.get(managerId)?.issuesV2,
    setOnline: (value: boolean) => {
      online = value
    },
  }
}

test('设备没声明第二版：列表命令回 unsupported，不发请求；条目页去掉 issue 筛选与分组', async () => {
  const f = fixture({ issues: true, issueWaiting: true, issueDiscussions: true })
  await assert.rejects(
    f.managers.issueList('m1'),
    (error: { code?: string }) => error.code === 'unsupported',
  )
  assert.equal(f.managers.issueWatch('m1', 'w', ['X-1']), null)
  assert.equal(f.requests.filter((one) => one.method.startsWith('litch/manager/issue')).length, 0)
  await f.managers.issue(MANAGER_ISSUE_METHOD.list, {
    managerId: 'm1',
    kinds: ['decision'],
    order: 'newest',
    issue: 'X-2',
    groupBy: 'issue',
  } as never)
  const sent = f.requests.find((one) => one.method === MANAGER_ISSUE_METHOD.list)!.params
  assert.equal('issue' in sent, false)
  assert.equal('groupBy' in sent, false)
})

test('第二版设备：条目页带上 issue 筛选与分组', async () => {
  const f = fixture({ issues: true, issueWaiting: true, issueDiscussions: true, issueV2: true })
  await f.managers.issue(MANAGER_ISSUE_METHOD.list, {
    managerId: 'm1',
    kinds: ['decision'],
    order: 'newest',
    issue: 'X-2',
    groupBy: 'issue',
  } as never)
  const sent = f.requests.find((one) => one.method === MANAGER_ISSUE_METHOD.list)!.params
  assert.equal(sent.issue, 'X-2')
  assert.equal(sent.groupBy, 'issue')
})

test('断线：换筛选只记下、不发请求，显示读过的缓存；重连后补读', async () => {
  const f = fixture()
  f.managers.openBoard('m1', f.sink('m1'))
  await f.managers.issueList('m1')
  await flush()
  const stuck = f.view()?.list.groups.stuck.entries.length ?? 0
  assert.ok(stuck > 0)
  f.setOnline(false)
  f.managers.offline()
  const before = f.requests.length
  await f.managers.issueList('m1', { states: ['stuck'] })
  assert.equal(f.requests.length, before)
  assert.deepEqual(f.view()?.list.filter.states, ['stuck'])
  // 回到读过的筛选：缓存还在，标成过期
  await f.managers.issueList('m1', {})
  assert.equal(f.view()?.list.groups.stuck.entries.length, stuck)
  assert.equal(f.view()?.list.stale, true)
  assert.equal(f.requests.length, before)
  f.setOnline(true)
  f.managers.resync()
  await flush()
  assert.equal(f.view()?.list.stale, false)
  assert.ok(f.requests.length > before)
})

test('筛选按经理记住：看板缓存被挤掉后再打开仍用上次的筛选', async () => {
  const f = fixture()
  const close = f.managers.openBoard('m1', f.sink('m1'))
  await f.managers.issueList('m1', { sources: ['github'], order: 'updated' })
  await flush()
  close()
  for (let i = 0; i <= IDLE_BOARDS; i++) f.managers.openBoard(`other-${i}`, f.sink(`other-${i}`))()
  f.managers.openBoard('m1', f.sink('m1'))
  await f.managers.issueList('m1')
  await flush()
  assert.deepEqual(f.view()?.list.filter, { sources: ['github'], order: 'updated' })
  const last = f.requests.filter((one) => one.method === M.query).at(-1)!.params
  assert.deepEqual(last.sources, ['github'])
  assert.equal(last.order, 'updated')
})

test('issue/changed 带列表头：已加载的行就地换掉，不重读列表', async () => {
  const f = fixture()
  f.managers.openBoard('m1', f.sink('m1'))
  await f.managers.issueList('m1')
  await flush()
  const issue = f.device.issues.get('X-9')!
  issue.title = '发版 0.54.1'
  const head = f.device.head(issue)
  const before = f.requests.filter((one) => one.method === M.query && one.params.limit !== 1).length
  f.managers.notification('litch/manager/issue/changed', {
    managerId: 'm1',
    issueId: 'X-9',
    revision: 2,
    change: 'updated',
    head,
  })
  assert.equal(
    f.view()?.list.groups.stuck.entries.find((one) => one.id === 'X-9')?.title,
    '发版 0.54.1',
  )
  f.time.advance(60)
  await flush()
  assert.equal(
    f.requests.filter((one) => one.method === M.query && one.params.limit !== 1).length,
    before,
  )
})
