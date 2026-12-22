// issue 第二版接进经理核心：能力检测、断线读缓存、筛选按经理记住、通知带列表头就地更新、条目页参数。
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MANAGER_ISSUE_CHAT_METHOD as CHAT,
  MANAGER_ISSUE_CHAT_NOTIFICATION as CHAT_NOTICE,
} from '../../protocol/src/manager-issue-chat.mjs'
import {
  MANAGER_ISSUE_V2_METHOD as M,
  type ManagerIssueListParams,
} from '../../protocol/src/manager-issue-v2.mjs'
import { MANAGER_ISSUE_METHOD } from '../../protocol/src/manager-issues.mjs'
import { MANAGER_PAGING_METHOD } from '../../protocol/src/manager-paging.mjs'
import type { HostSink } from '../src/channel/server.mjs'
import { createManagers, IDLE_BOARDS, type ManagersHost } from '../src/device/manager.mjs'
import { FakeIssueDevice } from '../src/mock/mock-issue-v2-device.mjs'
import { sampleIssueV2 } from '../src/mock/sample-issue-v2.mjs'
import type { ManagerBoardTopicView, ManagerFeaturesView } from '../src/model-manager.mjs'
import type { ManagerChatMarksView } from '../src/model-manager-issue-v2.mjs'
import { fakeClock } from './helpers.mjs'

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function fixture(features: Partial<ManagerFeaturesView> = { issues: true, issueV2: true }) {
  const time = fakeClock()
  const now = () => Math.floor(time.clock.now() / 1000)
  const device = new FakeIssueDevice(
    sampleIssueV2(now(), 'zh-CN', features.issueChat),
    () => null,
    now,
    features.issueChat,
  )
  let online = true
  let marked = device.seed.chat?.marks ?? []
  let holdTimeline: Promise<void> | undefined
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
      if (method === M.timeline) {
        const page = structuredClone(
          device.timeline(params.id, params.filter, params.cursor, params.limit),
        )
        const hold = holdTimeline
        holdTimeline = undefined
        if (hold) await hold
        return page
      }
      if (method === CHAT.marks) {
        assert.equal(params.threadId, 'm1')
        const offset = params.cursor === 'opaque:next-page' ? 1 : 0
        return {
          entries: marked.slice(offset, offset ? undefined : 1),
          nextCursor: !offset && marked.length > 1 ? 'opaque:next-page' : null,
        }
      }
      if (method === MANAGER_ISSUE_METHOD.read) {
        if (params.id === 'D-40' && device.seed.chat)
          return {
            issue: { discussion: { comments: device.seed.chat.comments['D-40'], questions: [] } },
          }
        return structuredClone(device.read(params.id))
      }
      if (method === MANAGER_PAGING_METHOD.detail && params.id === 'D-40' && device.seed.chat)
        return {
          object: { discussion: { messages: device.seed.chat.questions['D-40'] } },
          post: null,
        }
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
    removeMark: () => {
      marked = marked.slice(1)
    },
    holdNextTimeline: () => {
      let resume = () => {}
      holdTimeline = new Promise<void>((resolve) => {
        resume = resolve
      })
      return resume
    },
  }
}

test('仅声明 V2 的设备不分外部组，也不发讨论、标记和原文请求', async () => {
  const f = fixture()
  f.managers.openBoard('m1', f.sink('m1'))
  await f.managers.issueList('m1')
  assert.equal(f.view()?.list.external, null)
  assert.ok(
    f.requests.filter(({ method }) => method === M.query).every(({ params }) => !params.audience),
  )
  await f.managers.issueTimeline('m1', 'X-12', 'all')
  assert.equal(f.view()?.timelines['X-12']?.all?.discussions, undefined)
  const before = f.requests.length
  await assert.rejects(f.managers.issueMore('m1', 'external'), { code: 'unsupported' })
  await assert.rejects(f.managers.issueDiscussion('m1', 'D-40'), { code: 'unsupported' })
  await assert.rejects(f.managers.chatOriginal({ managerId: 'm1', threadId: 'm1', id: 'U-31' }), {
    code: 'unsupported',
  })
  let marks: ManagerChatMarksView | undefined
  f.managers.openChatMarks(
    { managerId: 'm1', threadId: 'm1' },
    {
      snapshot: (value) => {
        marks = value as ManagerChatMarksView
      },
      delta() {},
      error(error) {
        throw error
      },
    },
  )()
  await flush()
  assert.equal(marks?.available, false)
  assert.equal(f.requests.length, before)
})

test('外部组延迟翻页；翻页和已结束都不覆盖我的状态计数', async () => {
  const f = fixture({ issues: true, issueV2: true, issueChat: true })
  f.managers.openBoard('m1', f.sink('m1'))
  await f.managers.issueList('m1')
  const counts = f.view()?.list.counts
  assert.equal(counts?.external, 42)
  assert.equal(f.view()?.list.external?.loaded, false)
  assert.equal(f.view()?.list.external?.total, 42)
  const queries = () =>
    f.requests
      .filter(({ method }) => method === M.query)
      .map(({ params }) => params as ManagerIssueListParams)
  assert.deepEqual(
    queries().map(({ audience }) => audience),
    ['mine', 'mine', 'mine'],
  )
  await f.managers.issueMore('m1', 'external')
  assert.equal(f.view()?.list.external?.entries.length, 30)
  assert.equal(f.view()?.list.external?.total, 42)
  const cursor = f.view()?.list.external?.nextCursor
  assert.ok(cursor)
  await f.managers.issueMore('m1', 'external')
  assert.equal(queries().at(-1)?.cursor, cursor)
  assert.equal(f.view()?.list.external?.entries.length, 42)
  assert.equal(f.view()?.list.external?.nextCursor, null)
  await f.managers.issueMore('m1', 'ended')
  assert.deepEqual(f.view()?.list.counts, counts)
  assert.equal(queries().at(-1)?.audience, undefined)

  for (const filter of [
    { externalSources: true } as const,
    { text: '导出' },
    { relatedTo: 'X-12' } as const,
  ]) {
    await f.managers.issueList('m1', filter)
    assert.equal(f.view()?.list.external, null)
    assert.equal(queries().at(-1)?.audience, undefined)
    if ('externalSources' in filter)
      assert.deepEqual(queries().at(-1)?.sources, ['github', 'feishu'])
  }
  await f.managers.issueList('m1', { states: ['stuck'] })
  await f.managers.issueMore('m1', 'external')
  assert.equal(f.view()?.list.counts?.external, 42)
  assert.ok(f.view()?.list.external?.entries.length)
  assert.ok(f.view()?.list.external?.entries.every(({ state }) => state === 'stuck'))
  assert.deepEqual(queries().at(-1)?.states, ['stuck'])
})

test('外部条目等你时上移，等你结束时回到外部组，用户参与后留在上方', async () => {
  const f = fixture({ issues: true, issueV2: true, issueChat: true })
  f.managers.openBoard('m1', f.sink('m1'))
  await f.managers.issueList('m1')
  await f.managers.issueMore('m1', 'external')
  const issue = f.device.issues.get('X-31')!
  const external = f.device.head(issue)
  const change = (head: typeof external) =>
    f.managers.notification('litch/manager/issue/changed', {
      managerId: 'm1',
      issueId: issue.id,
      revision: 2,
      change: 'state',
      head,
    })
  const list = () => f.view()!.list
  const inExternal = () => list().external?.entries.some(({ id }) => id === issue.id)
  assert.equal(inExternal(), true)
  change({ ...external, state: 'waiting', stateWhy: 'needs', needs: { count: 1, related: 1 } })
  assert.equal(inExternal(), false)
  assert.equal(list().counts?.external, 41)
  assert.ok(list().groups.waiting.entries.some(({ id }) => id === issue.id))
  change(external)
  assert.equal(inExternal(), true)
  assert.equal(list().counts?.external, 42)
  assert.ok(!list().groups.waiting.entries.some(({ id }) => id === issue.id))
  f.device.record(
    issue,
    'comment',
    { kind: 'user' },
    { commentId: 'test-comment', preview: '参与讨论' },
  )
  change(f.device.head(issue))
  assert.equal(inExternal(), false)
  assert.equal(list().counts?.external, 41)
  assert.ok(list().groups.stuck.entries.some(({ id }) => id === issue.id))
  f.time.advance(60)
  await flush()
  assert.equal(list().counts?.external, 41)
})

test('讨论由两次读取合并缓存；收到条目通知后同一编号重新读', async () => {
  const f = fixture({ issues: true, issueV2: true, issueChat: true })
  f.managers.openBoard('m1', f.sink('m1'))
  await f.managers.issueDiscussion('m1', 'D-40')
  assert.deepEqual(
    f.view()?.discussions['D-40']?.map(({ role }) => role),
    ['question', 'comment', 'question', 'answer', 'distilled'],
  )
  const before = f.requests.length
  await f.managers.issueDiscussion('m1', 'D-40')
  assert.equal(f.requests.length, before)
  f.managers.notification('litch/manager/issue/changed', {
    managerId: 'm1',
    issueId: 'D-40',
    change: 'commented',
    revision: 2,
  })
  assert.equal(f.view()?.discussions['D-40'], undefined)
  await f.managers.issueDiscussion('m1', 'D-40')
  assert.equal(f.requests.filter(({ method }) => method === MANAGER_PAGING_METHOD.detail).length, 2)
})

test('回填讨论令时间线和讨论缓存失效，即使列表头的 latest 不变', async () => {
  const f = fixture({ issues: true, issueV2: true, issueChat: true })
  f.managers.openBoard('m1', f.sink('m1'))
  f.managers.issueWatch('m1', 'detail', ['X-12'])
  await flush()
  await f.managers.issueTimeline('m1', 'X-12', 'talk')
  await f.managers.issueTimeline('m1', 'X-15', 'all')
  await f.managers.issueDiscussion('m1', 'D-40')
  const other = f.view()?.timelines['X-15']
  assert.ok(other)
  assert.ok(f.view()?.timelines['X-12']?.all)
  assert.ok(f.view()?.timelines['X-12']?.talk)

  const resume = f.holdNextTimeline()
  const oldRead = f.managers.issueTimeline('m1', 'X-12', 'talk')
  const issue = f.device.issue('X-12')
  const latest = f.device.head(issue).latest
  assert.ok(latest)
  const at = latest.at - 1
  const id = 'backfilled-discussion'
  f.device.seed.chat!.questions['D-40'].push({
    ...f.device.seed.chat!.questions['D-40'][0]!,
    id,
    at,
    question: '按原时间补记的讨论',
  })
  f.device.record(
    issue,
    'item_discussed',
    { kind: 'user' },
    {
      id: 'D-40',
      kind: 'decision',
      title: '回跳到原页面吗？',
      entryId: id,
      role: 'question',
    },
    'D-40',
  )
  issue.events.at(-1)!.at = at
  const head = f.device.head(issue)
  assert.deepEqual(head.latest, latest)
  f.managers.notification('litch/manager/issue/changed', {
    managerId: 'm1',
    issueId: issue.id,
    revision: head.revision,
    change: 'state',
    head,
  })
  assert.equal(f.view()?.timelines['X-12'], undefined)
  assert.equal(f.view()?.timelines['X-15'], other)
  assert.equal(f.view()?.discussions['D-40'], undefined)

  f.time.advance(60)
  await flush()
  const refreshed = () => f.view()?.timelines['X-12']
  const hasDiscussion = (filter: 'all' | 'talk') =>
    refreshed()?.[filter]?.entries.some((e) => e.kind === 'item_discussed' && e.body.entryId === id)
  assert.equal(hasDiscussion('all'), true)
  assert.equal(hasDiscussion('talk'), true)
  resume()
  await oldRead
  assert.equal(hasDiscussion('talk'), true)
  await f.managers.issueDiscussion('m1', 'D-40')
  assert.ok(f.view()?.discussions['D-40']?.some((one) => one.entryId === id))
})

test('对话标记按会话订阅、逐页回传游标，通知后更新并删去旧标记', async () => {
  const f = fixture({ issues: true, issueV2: true, issueChat: true })
  const position = { managerId: 'm1', threadId: 'm1' }
  let marks: ManagerChatMarksView | undefined
  const close = f.managers.openChatMarks(position, {
    snapshot: (value) => {
      marks = value as ManagerChatMarksView
    },
    delta() {},
    error(error) {
      throw error
    },
  })
  await flush()
  const callCursors = () =>
    f.requests.filter(({ method }) => method === CHAT.marks).map(({ params }) => params.cursor)
  assert.deepEqual(
    marks?.entries.map(({ id }) => id),
    ['U-30', 'U-31', 'U-32'],
  )
  assert.deepEqual(callCursors(), [undefined, 'opaque:next-page'])
  f.removeMark()
  f.managers.notification(CHAT_NOTICE.changed, {
    ...position,
    threadId: 'unrelated',
    ids: ['U-30'],
  })
  await flush()
  assert.equal(callCursors().length, 2)
  f.managers.notification(CHAT_NOTICE.changed, { ...position, ids: ['U-30'] })
  await flush()
  assert.deepEqual(
    marks?.entries.map(({ id }) => id),
    ['U-31', 'U-32'],
  )
  assert.deepEqual(callCursors().slice(-2), [undefined, 'opaque:next-page'])
  close()
  f.managers.notification(CHAT_NOTICE.changed, { ...position, ids: ['U-31'] })
  await flush()
  assert.equal(callCursors().length, 4)
})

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

test('外部组场景：byOrigin 含外部、不受分块与 origins 筛选影响；origins 生效时不拆外部组', async () => {
  const f = fixture({ issues: true, issueV2: true, issueChat: true })
  f.managers.openBoard('m1', f.sink('m1'))
  await f.managers.issueList('m1')
  const counts = f.view()!.list.counts!
  assert.ok(counts.byOrigin)
  // byOrigin 聚合全部未结束 issue（含我的三组 + 外部折叠组）
  const openAll = counts.waiting + counts.stuck + counts.active + (counts.external ?? 0)
  const byOriginSum = Object.values(counts.byOrigin).reduce((a, b) => a + b, 0)
  assert.equal(byOriginSum, openAll)

  // 展开外部组和已结束组不改变 byOrigin
  await f.managers.issueMore('m1', 'external')
  await f.managers.issueMore('m1', 'ended')
  assert.deepEqual(f.view()!.list.counts?.byOrigin, counts.byOrigin)

  // 按 origins 筛选时：不拆外部组，不传 audience，且 byOrigin 仍反映全部未结束分布
  await f.managers.issueList('m1', { origins: ['github'] })
  assert.equal(f.view()!.list.external, null)
  const lastQuery = f.requests.filter(({ method }) => method === M.query).at(-1)!
    .params as ManagerIssueListParams
  assert.deepEqual(lastQuery.origins, ['github'])
  assert.equal(lastQuery.audience, undefined)
  assert.deepEqual(f.view()!.list.counts?.byOrigin, counts.byOrigin)
})

test('旧设备未返回 byOrigin 时不伪造计数；新设备 update 改 origin 立即同步详情与列表', async () => {
  const time = fakeClock()
  const now = () => Math.floor(time.clock.now() / 1000)
  const device = new FakeIssueDevice(sampleIssueV2(now(), 'zh-CN'), () => null, now)
  let omitOriginCounts = true
  const host: ManagersHost = {
    clock: time.clock,
    deviceId: 'local',
    online: () => true,
    supported: () => true,
    features: () => ({ feedback: true, posts: true, ignore: true, issues: true, issueV2: true }),
    request: (async (method: string, params: any) => {
      if (method === M.query) {
        const res = structuredClone(device.query(params as ManagerIssueListParams))
        if (omitOriginCounts) delete res.counts.byOrigin
        return res
      }
      if (method === MANAGER_ISSUE_METHOD.read) return structuredClone(device.read(params.id))
      if (method === MANAGER_ISSUE_METHOD.update) {
        const issue = device.issue(params.id)
        const prev = issue.origin
        if (params.patch?.origin) {
          issue.origin = params.patch.origin
          device.record(
            issue,
            'edited',
            { kind: 'user' },
            {
              fields: ['origin'],
              origin: { from: prev, to: issue.origin },
            },
          )
        }
        return structuredClone(device.read(params.id))
      }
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
  let view: ManagerBoardTopicView | undefined
  managers.openBoard('m1', {
    snapshot: (v: ManagerBoardTopicView) => {
      view = v
    },
    delta: (ops: { view: ManagerBoardTopicView }[]) => {
      for (const op of ops) view = op.view
    },
  } as unknown as HostSink)

  const current = () => view
  // 旧设备：不返回 byOrigin，核心绝不伪造
  await managers.issueList('m1')
  assert.equal(current()?.issuesV2?.list.counts?.byOrigin, undefined)

  // 新设备：返回 byOrigin，且 update 改 origin 后详情立即反映最新 origin 与 revision
  omitOriginCounts = false
  await managers.issueList('m1', { origins: ['feishu'] }, true)
  managers.issueWatch('m1', 'detail', ['X-15'])
  await flush()
  const before = current()!.issuesV2!.details['X-15']!.issue
  assert.equal(before.origin, 'feishu')
  const updated = await managers.issue(MANAGER_ISSUE_METHOD.update, {
    managerId: 'm1',
    id: 'X-15',
    revision: before.revision,
    patch: { origin: 'other' },
    why: '归类修正',
  })
  assert.equal(updated.issue.origin, 'other')
  assert.equal(current()!.issuesV2!.details['X-15']!.issue.origin, 'other')
  assert.equal(current()!.issuesV2!.details['X-15']!.issue.revision, updated.issue.revision)
  // 设备广播带最新 origin 的 head：X-15 从 feishu 筛选列表就地移出，byOrigin 同步
  const head = device.head(device.issue('X-15'))
  managers.notification('litch/manager/issue/changed', {
    managerId: 'm1',
    issueId: 'X-15',
    revision: head.revision,
    change: 'updated',
    head,
  })
  assert.ok(!current()!.issuesV2!.list.groups.waiting.entries.some((one) => one.id === 'X-15'))
  assert.ok((current()!.issuesV2!.list.counts?.byOrigin?.other ?? 0) > 0)
})
