// issue 第二版核心缓存，对着模拟核心的假设备跑（与桌面、手机预览同一份示例数据）。
import assert from 'node:assert/strict'
import test from 'node:test'
import { MANAGER_ISSUE_V2_METHOD as M } from '../../protocol/src/manager-issue-v2.mjs'
import { mockPosts, sampleReport } from '../src/mock/manager-posts.mjs'
import { MockIssueV2 } from '../src/mock/mock-manager-issue-v2.mjs'
import { sampleManagers } from '../src/mock/sample-manager.mjs'
import type { ManagerBoardView } from '../src/model-manager.mjs'
import type { ManagerIssueV2View } from '../src/model-manager-issue-v2.mjs'
import { fakeClock } from './helpers.mjs'

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function fixture() {
  const time = fakeClock()
  const data = sampleManagers('local', time.clock.now(), 'zh-CN')
  const board = data.boards.find((one) => one.managerId === 'm1') as ManagerBoardView
  board.posts = [sampleReport(time.clock.now(), 'zh-CN')]
  board.posts = mockPosts(board)
  let published = 0
  const mock = new MockIssueV2({
    clock: time.clock,
    lang: 'zh-CN',
    issueChat: () => false,
    itemIssue: () => {
      throw new Error('旧设备不读条目讨论')
    },
    board: (_device, managerId) => (managerId === 'm1' ? board : null),
    publish: () => {
      published++
    },
  })
  const run = (name: string, params: Record<string, unknown> = {}) =>
    mock.command(name, { deviceId: 'local', managerId: 'm1', ...params }) as Promise<unknown>
  const view = () => mock.view('local', 'm1') as ManagerIssueV2View
  const calls = (method?: string) =>
    mock.requests.filter((one) => one.managerId === 'm1' && (!method || one.method === method))
  /** 让在途请求、通知和 50ms 合并窗口都走完 */
  const settle = async (ms = 60) => {
    await flush()
    time.advance(ms)
    await flush()
    time.advance(ms)
    await flush()
  }
  return { time, board, mock, run, view, calls, settle, published: () => published }
}

const ids = (view: ManagerIssueV2View, group: 'waiting' | 'stuck' | 'active' | 'ended') =>
  view.list.groups[group].entries.map((one) => one.id)

test('打开列表：三个未结束分组各读一页，已结束不读，计数与“不属于任何 issue”来自设备', async () => {
  const f = fixture()
  const t0 = f.time.clock.now()
  await f.run('managers.issues.query')
  await f.settle()
  const view = f.view()
  assert.deepEqual(
    calls(f, M.query).map((one) => (one.params as { states?: string[]; scope: string }).states),
    [['waiting'], ['stuck'], ['active']],
  )
  assert.deepEqual(new Set(ids(view, 'waiting')), new Set(['X-12', 'X-15', 'X-16']))
  assert.deepEqual(new Set(ids(view, 'stuck')), new Set(['X-9', 'X-20', 'X-21', 'X-22', 'X-23']))
  assert.equal(view.list.groups.active.entries.length, 30)
  assert.ok(view.list.groups.active.total > 30)
  assert.ok(view.list.groups.active.nextCursor)
  assert.equal(view.list.groups.ended.loaded, false)
  assert.equal(view.list.groups.ended.total, view.list.counts?.ended)
  assert.ok((view.list.counts?.ended ?? 0) > 30)
  assert.equal(view.list.counts?.untriaged, 1)
  // 需要你按对象去重：D-15、D-16、R-1、D-17（未归类）、不挂 issue 的线带出的建议和审批
  assert.equal(view.list.counts?.needsYou, 6)
  // “不属于任何 issue”没展开：条数与需要你取自计数，不读条目
  assert.equal(calls(f, M.unassigned).length, 0)
  assert.equal(view.list.none.loaded, false)
  assert.equal(view.list.none.total, 6)
  assert.equal(view.list.none.needs, 3)
  await f.run('managers.issues.more', { group: 'none' })
  await f.settle()
  assert.equal(calls(f, M.unassigned).length, 1)
  assert.equal(f.view().list.none.needs, 3)
  assert.deepEqual(
    f.view().list.none.entries.map((one) => one.kind),
    ['object', 'object', 'todo', 'line', 'line', 'lineRequest'],
  )
  // 时间投影成毫秒
  const x12 = view.list.groups.waiting.entries.find((one) => one.id === 'X-12')!
  assert.equal(x12.needs.count, 2)
  assert.equal(x12.createdAt, t0 - 180 * 60_000)
  assert.equal(x12.replyOwed, true)
  const x16 = view.list.groups.waiting.entries.find((one) => one.id === 'X-16')!
  assert.deepEqual(x16.needs, { count: 1, related: 1 })
})

const calls = (f: ReturnType<typeof fixture>, method: string) => f.calls(method)

test('再显示 30 条接在后面；已结束第一次展开才读，按结束时间倒序', async () => {
  const f = fixture()
  await f.run('managers.issues.query')
  await f.settle()
  await f.run('managers.issues.more', { group: 'active' })
  const active = f.view().list.groups.active
  assert.equal(active.entries.length, active.total)
  assert.equal(active.nextCursor, null)
  assert.equal(new Set(active.entries.map((one) => one.id)).size, active.entries.length)
  await f.run('managers.issues.more', { group: 'ended' })
  const ended = f.view().list.groups.ended
  assert.equal(ended.loaded, true)
  assert.equal(ended.entries.length, 30)
  const at = ended.entries.map((one) => one.ended!.at)
  assert.deepEqual(
    at,
    [...at].sort((a, b) => b - a),
  )
  // 刷新时照原样读到已展开的深度
  const before = f.calls(M.query).length
  await f.run('managers.issues.query', { manual: true })
  const reread = f.calls(M.query).slice(before)
  assert.equal(
    reread.filter((one) => (one.params as { states?: string[] }).states?.[0] === 'active').length,
    2,
  )
  assert.equal(
    reread.filter((one) => (one.params as { scope: string }).scope === 'ended').length,
    1,
  )
})

test('筛选按经理记住；换回读过的筛选先显示缓存再重读；搜索不足两字不算', async () => {
  const f = fixture()
  await f.run('managers.issues.query')
  await f.settle()
  await f.run('managers.issues.query', { filter: { sources: ['github'] } })
  assert.deepEqual(new Set(ids(f.view(), 'waiting')), new Set(['X-12']))
  assert.deepEqual(ids(f.view(), 'stuck'), ['X-9'])
  assert.deepEqual(f.view().list.filter, { sources: ['github'], order: 'attention' })
  // 不给筛选：沿用记住的
  await f.run('managers.issues.query')
  assert.deepEqual(f.view().list.filter.sources, ['github'])
  // 换回不筛：缓存立刻显示（stale），重读后 stale 落下
  const pending = f.run('managers.issues.query', { filter: {} })
  assert.equal(f.view().list.stale, true)
  assert.equal(f.view().list.groups.waiting.entries.length, 3)
  await pending
  assert.equal(f.view().list.stale, false)
  const before = f.calls(M.query).length
  await f.run('managers.issues.query', { filter: { text: '缓' } })
  const sent = f.calls(M.query).slice(before)
  assert.ok(sent.every((one) => !('text' in (one.params as object))))
  await f.run('managers.issues.query', { filter: { text: '缓存' } })
  const found = Object.values(f.view().list.groups).flatMap((group) => group.entries)
  assert.ok(found.length > 0)
  assert.ok(found.every((one) => one.title.includes('缓存') || one.summary?.text.includes('缓存')))
})

test('issue 选择器：未结束的按最近更新，搜编号或标题，结果不进缓存', async () => {
  const f = fixture()
  const page = (await f.run('managers.issues.search', {})) as {
    entries: { id: string; state: string; updatedAt: number }[]
    nextCursor: string | null
  }
  assert.equal(page.entries.length, 30)
  assert.ok(page.entries.every((one) => one.state !== 'ended'))
  const at = page.entries.map((one) => one.updatedAt)
  assert.deepEqual(
    at,
    [...at].sort((a, b) => b - a),
  )
  assert.ok(page.nextCursor)
  // 搜索也看现状：X-16 的现状提到 X-12
  const hit = (await f.run('managers.issues.search', { text: 'X-12' })) as typeof page
  assert.deepEqual(hit.entries.map((one) => one.id).sort(), ['X-12', 'X-16'])
  const title = (await f.run('managers.issues.search', { text: '私聊绑定' })) as typeof page
  assert.deepEqual(
    title.entries.map((one) => one.id),
    ['X-15'],
  )
  assert.equal(f.view(), undefined)
})

test('快速记录：立即出现在进行中且待整理，经理整理后就地变成已整理，不重读列表', async () => {
  const f = fixture()
  await f.run('managers.issues.query')
  await f.settle()
  const before = f.calls(M.query).length
  const result = (await f.run('managers.issue.capture', {
    text: '  导出按钮没反应  \n点了没有任何提示',
    from: 'quick',
    idempotencyKey: 'k-1',
  })) as { id: string; created: boolean }
  assert.equal(result.created, true)
  const head = f.view().list.groups.active.entries.find((one) => one.id === result.id)!
  assert.equal(head.title, '导出按钮没反应')
  assert.equal(head.capture?.triaged, false)
  assert.equal(head.stateWhy, 'manager')
  assert.equal(f.view().list.counts?.untriaged, 2)
  // 幂等：同一个键返回同一个
  const again = (await f.run('managers.issue.capture', {
    text: '导出按钮没反应',
    from: 'quick',
    idempotencyKey: 'k-1',
  })) as { id: string; created: boolean }
  assert.deepEqual(again, { ...again, id: result.id, created: false })
  f.time.advance(3000)
  await f.settle()
  const tidied = f.view().list.groups.active.entries.find((one) => one.id === result.id)!
  assert.equal(tidied.capture?.triaged, true)
  assert.equal(tidied.summary?.text, '已整理，稍后跟进')
  assert.equal(f.view().list.counts?.untriaged, 1)
  // 只轻读了计数（limit 1），没有整页重读
  const after = f.calls(M.query).slice(before)
  assert.ok(after.every((one) => (one.params as { limit: number }).limit === 1))
})

test('结束先按写完的样子挪到已结束，被拒时原样恢复并给出原因', async () => {
  const f = fixture()
  await f.run('managers.issues.query')
  await f.settle()
  const closing = f.run('managers.issue.close', { id: 'X-18', outcome: 'done' })
  assert.ok(!ids(f.view(), 'active').includes('X-18'))
  assert.deepEqual(f.view().writing, ['X-18'])
  const counts = f.view().list.counts!
  await closing
  assert.ok(!ids(f.view(), 'active').includes('X-18'))
  assert.equal(f.view().list.counts?.ended, counts.ended)
  assert.deepEqual(f.view().writing, [])
  // X-12 还有归属的等你条目：设备拒绝，行回到等你
  const refused = f.run('managers.issue.close', { id: 'X-12', outcome: 'done' })
  assert.ok(!ids(f.view(), 'waiting').includes('X-12'))
  await assert.rejects(refused, /D-15/)
  assert.ok(ids(f.view(), 'waiting').includes('X-12'))
  // 重开回到进行中
  await f.run('managers.issue.reopen', { id: 'X-18' })
  assert.ok(ids(f.view(), 'active').includes('X-18'))
})

test('看板对象变化后，通知带来的列表头把 issue 挪到新分组，计数跟着挪', async () => {
  const f = fixture()
  await f.run('managers.issues.query')
  await f.settle()
  const before = f.view().list.counts!
  const queries = f.calls(M.query).length
  const decision = f.board.decisions.find((one) => one.id === 'D-16')!
  decision.status = 'answered'
  decision.revision++
  f.mock.boardChanged('local', 'm1')
  await f.settle()
  const view = f.view()
  assert.ok(!ids(view, 'waiting').includes('X-15'))
  // 20 小时前的动静：进行中 · 近期，排在已加载的 30 条之后，只加计数
  assert.ok(!ids(view, 'active').includes('X-15'))
  assert.equal(view.list.counts?.waiting, before.waiting - 1)
  assert.equal(view.list.counts?.active, before.active + 1)
  assert.equal(view.list.groups.waiting.total, before.waiting - 1)
  assert.equal(view.list.groups.active.total, before.active + 1)
  assert.ok(
    f
      .calls(M.query)
      .slice(queries)
      .every((one) => (one.params as { limit: number }).limit === 1),
  )
})

test('详情：在看的读一次并随通知重读；时间线往更早翻；合并后源进已结束', async () => {
  const f = fixture()
  await f.run('managers.issues.query')
  await f.settle()
  await f.run('managers.issue.watch', { watcher: 'detail', ids: ['X-12'] })
  await f.settle()
  const detail = f.view().details['X-12']!
  assert.equal(detail.stale, false)
  assert.deepEqual(
    detail.contents?.needs.map((one) => (one.kind === 'object' ? one.head.id : one.threadId)),
    ['D-15', 'R-1'],
  )
  assert.deepEqual(
    detail.contents?.reports.map((one) => one.id),
    ['P-1'],
  )
  assert.equal(detail.contents?.todos.length, 3)
  assert.equal(f.view().timelines['X-12']?.all?.entries[0]?.kind, 'comment')
  const reads = f.calls('litch/manager/issue/read').length
  await f.run('managers.issue.merge', { from: 'X-16', into: 'X-12' })
  await f.settle()
  assert.ok(!ids(f.view(), 'waiting').includes('X-16'))
  assert.ok(f.calls('litch/manager/issue/read').length > reads)
  assert.deepEqual(f.view().details['X-12']?.contents?.mergedFrom, ['X-16'])
  // 讨论筛选单独分页
  await f.run('managers.issue.timeline', { id: 'X-12', filter: 'talk' })
  assert.deepEqual(
    f.view().timelines['X-12']?.talk?.entries.map((one) => one.kind),
    ['comment'],
  )
})

test('改归属：未归类的决策挂到 issue 后，未归类组和目标 issue 的需要你都变', async () => {
  // 没展开时：计数跟着变
  const g = fixture()
  await g.run('managers.issues.query')
  await g.settle()
  await g.run('managers.issue.move', { object: 'D-17', to: 'X-14' })
  await g.settle()
  assert.deepEqual([g.view().list.none.total, g.view().list.none.needs], [5, 2])
  assert.equal(calls(g, M.unassigned).length, 0)
  // 展开过：条目照原样重读
  const f = fixture()
  await f.run('managers.issues.query')
  await f.run('managers.issues.more', { group: 'none' })
  await f.settle()
  assert.ok(
    f.view().list.none.entries.some((one) => one.kind === 'object' && one.head.id === 'D-17'),
  )
  await f.run('managers.issue.move', { object: 'D-17', to: 'X-14' })
  await f.settle()
  assert.ok(
    !f.view().list.none.entries.some((one) => one.kind === 'object' && one.head.id === 'D-17'),
  )
  const x14 = f.view().list.groups.waiting.entries.find((one) => one.id === 'X-14')
  assert.equal(x14?.needs.count, 1)
  assert.equal(f.mock.membership('local', 'm1', 'D-17').issueTitle, '设备离线重连')
})

test('组头编号：没见过的一拍内按 ids 一次取，超过上限分批；没有的刷新前不重读', async () => {
  const f = fixture()
  f.mock.refs('local', 'm1', ['X-8', 'X-12'])
  f.mock.refs('local', 'm1', ['X-999', 'X-12'])
  await f.settle()
  // 两个调用合进一次请求
  assert.deepEqual(
    calls(f, M.query).map((one) => (one.params as { ids?: string[] }).ids),
    [['X-8', 'X-12', 'X-999']],
  )
  assert.equal(f.view().refs['X-8']?.state, 'ended')
  assert.equal(f.view().refs['X-12']?.title, '登录后跳回首页')
  assert.equal(f.view().refs['X-999'], undefined)
  // 已经问过的编号不再读；刷新时没读到的再试一次
  f.mock.refs('local', 'm1', ['X-999', 'X-8'])
  await f.settle()
  assert.equal(calls(f, M.query).length, 1)
  // 一次超过 50 个分批取
  const many = Array.from({ length: 60 }, (_, i) => `X-${1000 + i}`)
  f.mock.refs('local', 'm1', many)
  await f.settle()
  assert.deepEqual(
    calls(f, M.query)
      .slice(1)
      .map((one) => (one.params as { ids?: string[] }).ids?.length),
    [50, 10],
  )
  // 列表头随通知变：重开 X-8 后 refs 跟着变成未结束
  await f.run('managers.issue.reopen', { id: 'X-8', idempotencyKey: 'r1' })
  await f.settle()
  assert.notEqual(f.view().refs['X-8']?.state, 'ended')
})

test('来源筛选、byOrigin 全量未结束计数、经理代建样例与修改来源实时同步', async () => {
  const f = fixture()
  await f.run('managers.issues.query')
  await f.settle()
  const baseCounts = f.view().list.counts!
  assert.ok(baseCounts.byOrigin)
  // 五类来源在未结束样例里均有覆盖
  for (const origin of ['feishu', 'github', 'user', 'manager', 'other'] as const)
    assert.ok(baseCounts.byOrigin[origin] > 0, origin)
  const openTotal = baseCounts.waiting + baseCounts.stuck + baseCounts.active
  const originSum = Object.values(baseCounts.byOrigin).reduce((a, b) => a + b, 0)
  assert.equal(originSum, openTotal)

  // X-16 是经理代用户创建（author=manager, origin=user）；X-9 是经理自主但关联 GitHub PR
  const x16 = f.view().list.groups.waiting.entries.find((one) => one.id === 'X-16')!
  assert.equal(x16.author, 'manager')
  assert.equal(x16.origin, 'user')
  const x9 = f.view().list.groups.stuck.entries.find((one) => one.id === 'X-9')!
  assert.equal(x9.origin, 'manager')
  assert.deepEqual(x9.sources, ['github'])

  // 单态筛选、来源多选、分页都不改变 byOrigin（全量未结束口径）
  await f.run('managers.issues.query', { filter: { states: ['waiting'] } })
  assert.deepEqual(f.view().list.counts?.byOrigin, baseCounts.byOrigin)

  await f.run('managers.issues.query', { filter: { origins: ['feishu', 'github'] } })
  assert.deepEqual(f.view().list.filter.origins, ['feishu', 'github'])
  assert.deepEqual(f.view().list.counts?.byOrigin, baseCounts.byOrigin)
  assert.deepEqual(new Set(ids(f.view(), 'waiting')), new Set(['X-12', 'X-15']))
  // X-9 虽有 sources:['github'] 但 origin='manager'，不应命中 origins:['feishu','github']
  assert.deepEqual(ids(f.view(), 'stuck'), [])

  // 搜索条件应作用于 byOrigin（例如搜“缓存”）
  await f.run('managers.issues.query', { filter: { text: '缓存', origins: ['user'] } })
  const searchByOrigin = f.view().list.counts!.byOrigin!
  const searchSum = Object.values(searchByOrigin).reduce((a, b) => a + b, 0)
  assert.ok(searchSum > 0 && searchSum < openTotal)

  // 回到 origins:['feishu']，打开 X-15 详情并修改来源为 user：
  // 立即从 feishu 筛选移出、byOrigin 同步、详情 origin 与时间线更新，且原有飞书外部关联保留
  await f.run('managers.issues.query', { filter: { origins: ['feishu'] } })
  await f.run('managers.issue.watch', { watcher: 'detail', ids: ['X-15'] })
  await f.settle()
  assert.ok(ids(f.view(), 'waiting').includes('X-15'))
  const beforeFeishu = f.view().list.counts!.byOrigin!.feishu
  const beforeUser = f.view().list.counts!.byOrigin!.user
  const detailBefore = f.view().details['X-15']!
  assert.equal(detailBefore.issue.origin, 'feishu')
  assert.equal(detailBefore.contents?.feishuThreads.length, 1)

  await f.run('managers.issue.update', {
    id: 'X-15',
    revision: detailBefore.issue.revision,
    patch: { origin: 'user' },
    why: '修正来源',
  })
  await f.settle()
  assert.ok(!ids(f.view(), 'waiting').includes('X-15'))
  assert.equal(f.view().list.counts!.byOrigin!.feishu, beforeFeishu - 1)
  assert.equal(f.view().list.counts!.byOrigin!.user, beforeUser + 1)
  const detailAfter = f.view().details['X-15']!
  assert.equal(detailAfter.issue.origin, 'user')
  // 原有飞书绑定与作者均不变
  assert.equal(detailAfter.issue.author.kind, 'manager')
  assert.equal(detailAfter.contents?.feishuThreads.length, 1)
  const edited = f.view().timelines['X-15']?.all?.entries[0]
  assert.equal(edited?.kind, 'edited')
  assert.deepEqual(edited?.body, {
    fields: ['origin'],
    origin: { from: 'feishu', to: 'user' },
  })

  // 非法来源被拒，原值不变
  await assert.rejects(
    f.run('managers.issue.update', {
      id: 'X-15',
      revision: detailAfter.issue.revision,
      patch: { origin: 'unknown' },
      why: '非法来源',
    }),
    /origin/,
  )
  assert.equal(f.view().details['X-15']?.issue.origin, 'user')
})
