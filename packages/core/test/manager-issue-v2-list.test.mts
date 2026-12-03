// issue 第二版的纯函数：筛选与查询参数、列表头就地挪动、列表行、时间线折叠、条目页分组。
import assert from 'node:assert/strict'
import test from 'node:test'
import type { ManagerIssueEvent, ManagerIssueHeadV2 } from '../../protocol/src/manager-issue-v2.mjs'
import { emptyIssueList, type ManagerIssueListView } from '../src/model-manager-issue-v2.mjs'
import { managerIssueQueryKey } from '../src/model-manager-issues.mjs'
import {
  activeIssueFilterCount,
  issueFilterKey,
  issueListParams,
  managerIssueRowBadge,
  managerIssueRowNote,
  normalizeIssueFilter,
  placeIssueHead,
} from '../src/projection/manager-issue-v2-list.mjs'
import {
  foldManagerIssueTimeline,
  groupManagerItemsByIssue,
  managerIssueExternalPhrase,
  managerItemIssueMark,
} from '../src/projection/manager-issue-v2-rows.mjs'
import { managerPageKey } from '../src/projection/manager-paging.mjs'

const head = (id: string, extra: Partial<ManagerIssueHeadV2> = {}): ManagerIssueHeadV2 => ({
  id: id as `X-${number}`,
  title: id,
  author: 'manager',
  revision: 1,
  createdAt: 1000,
  updatedAt: 1000,
  unread: false,
  sources: [],
  replyOwed: false,
  todos: { open: 0, total: 0 },
  state: 'active',
  stateWhy: 'recent',
  stateSince: 1000,
  summary: null,
  latest: null,
  needs: { count: 0, related: 0 },
  lines: { running: 0, failed: 0, total: 0 },
  ...extra,
})
const counts = {
  waiting: 1,
  stuck: 0,
  active: 2,
  ended: 5,
  none: 0,
  noneNeeds: 0,
  untriaged: 0,
  needsYou: 1,
}
function list(): ManagerIssueListView {
  const base = emptyIssueList({ order: 'attention' })
  return {
    ...base,
    groups: {
      waiting: {
        entries: [
          head('X-1', {
            state: 'waiting',
            stateWhy: 'needs',
            stateSince: 500,
            needs: { count: 1, related: 0 },
          }),
        ],
        total: 1,
        nextCursor: null,
        loaded: true,
      },
      stuck: { entries: [], total: 0, nextCursor: null, loaded: true },
      active: {
        entries: [head('X-2', { stateSince: 900 }), head('X-3', { stateSince: 800 })],
        total: 40,
        nextCursor: 'c',
        loaded: true,
      },
      ended: { entries: [], total: 5, nextCursor: null, loaded: false },
    },
    counts: { ...counts },
  }
}

test('筛选规范化：数组定序、全选三态等于不筛、搜索不足两字不进参数和键', () => {
  assert.deepEqual(
    normalizeIssueFilter({ states: ['active', 'waiting'], sources: ['none', 'github'] }),
    {
      states: ['waiting', 'active'],
      sources: ['github', 'none'],
      order: 'attention',
    },
  )
  assert.deepEqual(normalizeIssueFilter({ states: ['waiting', 'stuck', 'active'] }), {
    order: 'attention',
  })
  assert.equal(issueFilterKey({ text: 'a' }), issueFilterKey({}))
  assert.notEqual(issueFilterKey({ text: 'ab' }), issueFilterKey({}))
  assert.equal(activeIssueFilterCount({ text: 'a', untriaged: true, order: 'updated' }), 1)
  assert.deepEqual(issueListParams('m', { needs: 'any', text: 'ab' }, 'stuck'), {
    managerId: 'm',
    scope: 'open',
    states: ['stuck'],
    needs: 'any',
    text: 'ab',
    order: 'attention',
    limit: 30,
  })
  assert.deepEqual(issueListParams('m', {}, 'ended', 'c1'), {
    managerId: 'm',
    scope: 'ended',
    order: 'attention',
    cursor: 'c1',
    limit: 30,
  })
})

test('列表头换组：从旧组拿掉、按组内次序插入新组，计数跟着挪；插在未加载尾部只加计数', () => {
  const moved = placeIssueHead(list(), head('X-1', { stateSince: 950 }))!
  assert.deepEqual(moved.groups.waiting.entries, [])
  assert.deepEqual(
    moved.groups.active.entries.map((one) => one.id),
    ['X-1', 'X-2', 'X-3'],
  )
  assert.equal(moved.counts?.waiting, 0)
  assert.equal(moved.counts?.active, 3)
  assert.equal(moved.groups.active.total, 41)
  // 比已加载的都旧，而后面还有页：不插进来
  const tail = placeIssueHead(list(), head('X-1', { stateSince: 10 }))!
  assert.deepEqual(
    tail.groups.active.entries.map((one) => one.id),
    ['X-2', 'X-3'],
  )
  assert.equal(tail.groups.active.total, 41)
  // 同组只换内容，不重排
  const same = placeIssueHead(list(), head('X-3', { title: '新标题', stateSince: 2000 }))!
  assert.deepEqual(
    same.groups.active.entries.map((one) => [one.id, one.title]),
    [
      ['X-2', 'X-2'],
      ['X-3', '新标题'],
    ],
  )
  // 结束进没展开的已结束组：只加计数
  const ended = placeIssueHead(
    list(),
    head('X-2', { state: 'ended', stateWhy: 'done', outcome: 'done' }),
  )!
  assert.equal(ended.counts?.ended, 6)
  assert.equal(ended.groups.ended.total, 6)
  assert.deepEqual(ended.groups.ended.entries, [])
})

test('列表头放不准时返回 null；见过的列表头可以从没加载的组扣计数', () => {
  // 没见过、不是新建：放不准
  assert.equal(placeIssueHead(list(), head('X-9')), null)
  // 新建的直接插
  const created = placeIssueHead(list(), head('X-9', { stateSince: 5000 }), true)!
  assert.equal(created.groups.active.entries[0]?.id, 'X-9')
  // 搜索判不了的新行：重读
  const searching = { ...list(), filter: { text: '登录', order: 'attention' as const } }
  assert.equal(placeIssueHead(searching, head('X-9'), true), null)
  // 重开一条没展开的已结束：按见过的列表头扣已结束的计数
  const known = head('X-50', { state: 'ended', stateWhy: 'done', outcome: 'done' })
  const reopened = placeIssueHead(list(), head('X-50', { stateSince: 5000 }), false, known)!
  assert.equal(reopened.counts?.ended, 4)
  assert.equal(reopened.counts?.active, 3)
  assert.equal(reopened.groups.active.entries[0]?.id, 'X-50')
  // 不再符合筛选（待整理整理完了）：从列表拿掉
  const untriaged = {
    ...list(),
    filter: { untriaged: true as const, order: 'attention' as const },
    groups: {
      ...list().groups,
      active: {
        entries: [
          head('X-2', { capture: { raw: 'x', from: 'quick' as const, at: 1, triaged: false } }),
        ],
        total: 1,
        nextCursor: null,
        loaded: true,
      },
    },
    counts: { ...counts, active: 1, untriaged: 1 },
  }
  const tidied = placeIssueHead(
    untriaged,
    head('X-2', { capture: { raw: 'x', from: 'quick', at: 1, triaged: true } }),
  )!
  assert.deepEqual(tidied.groups.active.entries, [])
  assert.equal(tidied.counts?.untriaged, 0)
  assert.equal(tidied.counts?.active, 0)
})

test('列表行：现状没过时显示现状，否则“最近”；右侧给需要你、线数或原因', () => {
  const latest = {
    kind: 'summary',
    seq: 1,
    issueId: 'X-1',
    objectId: null,
    at: 1,
    actor: { kind: 'manager' },
    body: { text: 'x' },
  } as ManagerIssueEvent
  assert.deepEqual(
    managerIssueRowNote(head('X-1', { summary: { text: '现状', at: 5, stale: false }, latest })),
    { kind: 'summary', text: '现状', at: 5 },
  )
  assert.deepEqual(
    managerIssueRowNote(head('X-1', { summary: { text: '现状', at: 5, stale: true }, latest })),
    { kind: 'latest', event: latest },
  )
  assert.equal(managerIssueRowNote(head('X-1')), null)
  assert.deepEqual(
    managerIssueRowBadge(
      head('X-1', { state: 'waiting', stateWhy: 'needs', needs: { count: 2, related: 1 } }),
      0,
    ),
    { kind: 'needs', count: 2, related: 1 },
  )
  assert.deepEqual(
    managerIssueRowBadge(
      head('X-1', { stateWhy: 'line', lines: { running: 2, failed: 0, total: 2 } }),
      0,
    ),
    { kind: 'lines', running: 2 },
  )
  const wait = { on: 'other' as const, what: '等上游', checkAt: 100, at: 50 }
  assert.deepEqual(
    managerIssueRowBadge(head('X-1', { state: 'stuck', stateWhy: 'external_other', wait }), 200),
    { kind: 'why', why: 'external_other', wait, overdue: true },
  )
  assert.deepEqual(
    managerIssueRowBadge(
      head('X-1', { state: 'ended', stateWhy: 'merged', outcome: 'merged', mergedInto: 'X-9' }),
      0,
    ),
    { kind: 'ended', outcome: 'merged', mergedInto: 'X-9' },
  )
})

const event = (seq: number, kind: string, body: Record<string, unknown> = {}) =>
  ({
    seq,
    kind,
    issueId: 'X-1',
    objectId: null,
    at: seq,
    actor: { kind: 'device' },
    body,
  }) as unknown as ManagerIssueEvent

test('时间线折叠：同一条线连续回报、连续小改动、待办变化各折成一行', () => {
  const rows = foldManagerIssueTimeline([
    event(9, 'line_reported', { threadId: 'a', title: 'A' }),
    event(8, 'line_reported', { threadId: 'a', title: 'A' }),
    event(7, 'line_reported', { threadId: 'b', title: 'B' }),
    event(6, 'edited', { fields: ['title'] }),
    event(5, 'comment'),
    event(4, 'edited', { fields: ['title'] }),
    event(3, 'related_changed'),
    event(2, 'todo_added'),
    event(1, 'todo_closed'),
  ])
  assert.deepEqual(
    rows.map((row) => (row.kind === 'event' ? row.event.seq : `${row.kind}:${row.events.length}`)),
    ['lineReports:2', 7, 6, 5, 'minor:2', 'todos:2'],
  )
})

test('条目页按 issue 分组：相邻归属不同就插组头，收起的组只留组头；标记分组时只给相关', () => {
  const items = [
    { id: 'D-1', issue: 'X-2' as const, issueTitle: '登录', relatedIssues: [] },
    { id: 'D-2', issue: 'X-2' as const, issueTitle: '登录', relatedIssues: ['X-5' as const] },
    { id: 'D-3', issue: null, relatedIssues: [] },
    { id: 'D-4', issue: 'X-3' as const, issueTitle: '飞书', relatedIssues: [] },
  ]
  const rows = groupManagerItemsByIssue(items, new Set(['X-3']))
  assert.deepEqual(
    rows.map((row) =>
      row.kind === 'group'
        ? `${row.issue}:${row.title}:${row.count}:${row.collapsed}`
        : row.head.id,
    ),
    ['X-2:登录:2:false', 'D-1', 'D-2', 'none:null:1:false', 'D-3', 'X-3:飞书:1:true'],
  )
  assert.deepEqual(managerItemIssueMark(items[1]!, true), { owner: null, related: ['X-5'] })
  assert.equal(managerItemIssueMark(items[0]!, true), null)
  assert.deepEqual(managerItemIssueMark(items[0]!, false), { owner: 'X-2', related: [] })
})

test('条目页的 issue 筛选与分组各成一页；不带时键与原来相同', () => {
  const base = { kind: 'decision' as const, status: 'open', order: 'newest' as const }
  assert.equal(managerPageKey(base), 'decision/open/newest')
  assert.equal(
    managerPageKey({ ...base, issue: 'X-2', groupBy: 'issue' }),
    'decision/open/newest/issue:X-2/byIssue',
  )
  const query = { managerId: 'm', kinds: ['decision' as const], order: 'newest' as const }
  assert.equal(managerIssueQueryKey(query), managerIssueQueryKey({ ...query }))
  assert.notEqual(managerIssueQueryKey(query), managerIssueQueryKey({ ...query, groupBy: 'issue' }))
  assert.ok(managerIssueQueryKey(query).startsWith('[["decision"]'))
})

test('外部事件的说法：飞书不把原始引用写进句子，GitHub 用 owner/repo#n，CI 按结论归类', () => {
  const external = (
    body: Record<string, unknown>,
    actor: Record<string, unknown> = { kind: 'device' },
  ) =>
    ({
      seq: 1,
      kind: 'external',
      issueId: 'X-1',
      objectId: null,
      at: 1,
      actor,
      body,
    }) as unknown as Extract<ManagerIssueEvent, { kind: 'external' }>
  const feishu = managerIssueExternalPhrase(
    external(
      { provider: 'feishu', type: 'message', ref: 'oc_feishu:om_root', url: null },
      { kind: 'external', provider: 'feishu', login: '王磊' },
    ),
  )
  assert.deepEqual(
    [feishu.key, feishu.byActor, feishu.subject, feishu.ref],
    ['feishu.message.by', true, null, 'oc_feishu:om_root'],
  )
  const comment = managerIssueExternalPhrase(
    external(
      { provider: 'github', type: 'comment', ref: 'org/repo#108', url: 'u' },
      { kind: 'external', provider: 'github', login: null },
    ),
  )
  assert.deepEqual(
    [comment.key, comment.byActor, comment.subject],
    ['github.comment', false, 'org/repo#108'],
  )
  const ci = (conclusion?: string) =>
    managerIssueExternalPhrase(
      external({ provider: 'github', type: 'ci', ref: 'org/repo#640', url: null, conclusion }),
    ).key
  assert.deepEqual(
    [ci('success'), ci('failure'), ci('pending'), ci(undefined), ci('stale')],
    [
      'github.ci.success',
      'github.ci.failure',
      'github.ci.pending',
      'github.ci.pending',
      'github.ci.other',
    ],
  )
})
