// issue 第二版设备行为：归属与 5.2 错误、旧参数拦截、四态与列表、增量索引与全量重建一致、规模耗时、旧连接投影。
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
} from '../../protocol/src/manager.mjs'
import {
  managerIssueErrorText,
  MANAGER_ISSUE_V2_METHOD as V2,
} from '../../protocol/src/manager-issue-v2.mjs'
import {
  MANAGER_ISSUE_METHOD as M,
  type ManagerIssue,
  type ManagerIssuePage,
} from '../../protocol/src/manager-issues.mjs'
import { MANAGER_POST_METHOD } from '../../protocol/src/manager-posts.mjs'
import { recordExternalIssueEvent } from '../src/external/issue-events.mjs'
import { ExternalStore } from '../src/external-store.mjs'
import { issueDeliveryHints } from '../src/manager-issue-tools.mjs'
import { treeRig, until } from './tree-kit.mjs'

const BASE = ['harness', 'litchManager', 'litchManagerIssues', 'litchManagerPaging']

async function setup(extensions = [...BASE, 'litchManagerIssueV2']) {
  const env = treeRig()
  const client = env.connect()
  await client.initialize(extensions)
  const { manager, threadId } = await client.call(MANAGER_METHOD.create, {
    cwd: env.stateDir,
    harness: 'pi',
    model: null,
    effort: null,
    name: 'issue 第二版',
    scope: '',
    rules: '',
    template: 'blank',
    firstTask: '',
    dispatch: MANAGER_DEFAULT_DISPATCH,
    contact: MANAGER_DEFAULT_CONTACT,
  })
  await until(() => env.pi.running(threadId), '经理启动')
  const managerId = manager.id as string
  let seq = 0
  /** 经理会话里的工具调用；返回 {ok, value|text} */
  const tool = async (name: string, args: unknown) => {
    const result = await env.device.managers.tool({
      harness: 'pi',
      threadId,
      turnId: 'turn',
      callId: `v2-${++seq}`,
      namespace: 'litch_manager',
      tool: name,
      arguments: args,
    })
    const item = result.contentItems[0]
    assert.ok(item?.type === 'inputText')
    return result.success
      ? { ok: true as const, value: JSON.parse(item.text) }
      : { ok: false as const, text: item.text }
  }
  const ok = async (name: string, args: unknown) => {
    const result = await tool(name, args)
    assert.ok(result.ok, `${name} 失败：${result.ok ? '' : result.text}`)
    return result.value
  }
  const fails = async (name: string, args: unknown, pattern: RegExp | string) => {
    const result = await tool(name, args)
    assert.equal(result.ok, false, `${name} 应被拒绝`)
    if (!result.ok)
      typeof pattern === 'string'
        ? assert.ok(result.text.includes(pattern), result.text)
        : assert.match(result.text, pattern)
  }
  return { env, client, managerId, threadId, tool, ok, fails }
}

const decision = (title: string) => ({
  kind: 'decision',
  decision: { title, background: '', options: [{ id: 'a', label: '是', description: '' }] },
})

test('现状校验带稳定原因码，模型仍收到原始长度与约束', async (t) => {
  const { env, ok, tool } = await setup()
  t.after(() => env.close())
  const created = await ok('issue_create', { title: '校验' })
  const result = await tool('issue_update', {
    id: created.issue.id,
    revision: created.issue.revision,
    patch: { summary: '字'.repeat(141) },
    why: '测试长度',
  })
  assert.equal(result.ok, false)
  if (!result.ok)
    assert.equal(
      result.text,
      `[litch:invalid] [reason:issueSummary] ${managerIssueErrorText.summaryTooLong(141)}`,
    )
})

test('归属必填：缺 issue 给候选；编号格式错、不存在、已结束都给能改对的提示', async (t) => {
  const { env, ok, fails } = await setup()
  t.after(() => env.close())
  await fails('add', decision('没归属'), managerIssueErrorText.issueRequired([]))
  const created = await ok('issue_create', { title: '登录跳转' })
  assert.equal(created.issue.id, 'X-1')
  await fails('add', decision('缺 issue'), /issue is required.*Recently active: X-1 登录跳转/s)
  await fails(
    'add',
    { ...decision('格式错'), issue: '12' },
    /is not an issue number; issue numbers look like X-12/,
  )
  await fails(
    'add',
    { ...decision('不存在'), issue: 'X-99' },
    /X-99 is not an issue of this manager/,
  )
  await fails(
    'add',
    { ...decision('两种归属'), issue: 'X-1', newIssue: { title: '另一个' } },
    'Pass only one of issue or newIssue.',
  )
  await fails(
    'add',
    { ...decision('格式错的相关'), issue: 'X-1', relatedIssues: ['x1'] },
    /is not an issue number/,
  )
  const added = await ok('add', { ...decision('回跳到哪'), issue: 'X-1' })
  assert.equal(added.issue, 'X-1')
  const fresh = await ok('add', { ...decision('新开一个'), newIssue: { title: '日志保留' } })
  assert.equal(fresh.issue, 'X-2')
  // 有待答决策时不能结束；先处理掉
  await fails('issue_close', { id: 'X-2', outcome: 'done', reason: '完成' }, /D-2/)
})

test('旧会话的旧参数在校验前拦下，给出 5.2 的改法；status 只映射结束', async (t) => {
  const { env, ok, fails } = await setup()
  t.after(() => env.close())
  await ok('issue_create', { title: '首页闪烁' })
  await fails('issue_follow', { id: 'X-1', followUp: 'off' }, managerIssueErrorText.followUpRemoved)
  await fails(
    'add',
    { kind: 'item', item: { title: '旧事项' } },
    managerIssueErrorText.itemsBecameTodos,
  )
  await fails(
    'update',
    { id: 'I-1', patch: { status: 'done' }, why: '' },
    managerIssueErrorText.itemsBecameTodos,
  )
  await fails(
    'issue_update',
    { id: 'X-1', revision: 1, patch: { waitingOn: 'user' } },
    managerIssueErrorText.waitingOnRemoved,
  )
  await fails(
    'issue_update',
    { id: 'X-1', revision: 1, patch: { status: 'blocked' } },
    managerIssueErrorText.statusDerived,
  )
  const closed = await ok('issue_update', { id: 'X-1', revision: 1, patch: { status: 'resolved' } })
  assert.equal(closed.issue.outcome, 'done')
  assert.ok(String(closed.note).length > 0)
})

test('待办：todo_add 必须归属，todo_update 完成、放弃要理由；issue 结束时未完成待办一起放弃', async (t) => {
  const { env, ok, fails } = await setup()
  t.after(() => env.close())
  await fails('todo_add', { title: '没归属' }, /issue is required/)
  const added = await ok('todo_add', { title: '复现登录跳转', newIssue: { title: '登录跳转' } })
  assert.equal(added.issue, 'X-1')
  assert.equal(added.todo.state, 'open')
  await fails('todo_add', { title: '第一行\n第二行', issue: 'X-1' }, /title/i)
  await fails(
    'todo_update',
    { id: added.todo.id, revision: 1, patch: { state: 'dropped' } },
    /reason/i,
  )
  const done = await ok('todo_update', { id: added.todo.id, revision: 1, patch: { state: 'done' } })
  assert.equal(done.todo.state, 'done')
  const second = await ok('todo_add', { title: '补文档', issue: 'X-1' })
  const ended = await ok('issue_close', { id: 'X-1', outcome: 'done', reason: '已修复' })
  assert.deepEqual(ended.droppedTodos, [second.todo.id])
})

test('经理总览：500 条历史决策和 100 条未归类记录只在首页显示重点，正文可另读', async (t) => {
  const { env, client, managerId, ok, fails } = await setup()
  t.after(() => env.close())
  await ok('issue_create', { title: '活跃议题' })
  const { object: example } = await ok('add', {
    ...decision('活跃决策'),
    issue: 'X-1',
  })
  const managers = env.device.managers
  managers.store.transaction(() => {
    for (let i = 2; i <= 526; i++) {
      const id = `D-${i}`
      managers.store.saveObject(managerId, {
        ...example,
        id,
        title: `Board decision ${i}: review acceptance criteria and verify the proposed implementation`,
        background: '完整正文不应出现在总览。'.repeat(75),
        status: i <= 501 ? 'withdrawn' : 'open',
      })
    }
    for (let i = 1; i <= 75; i++) {
      managers.store.saveObject(managerId, {
        id: `I-${i}`,
        title: `迁移待办 ${i}`,
        state: 'open',
        owner: { kind: 'line', threadId: 'archived-fixture' },
        revision: 1,
        createdAt: example.createdAt,
        updatedAt: example.updatedAt,
        links: [],
      })
    }
  })
  for (let i = 0; i < 22; i++)
    await client.call(V2.capture, {
      managerId,
      text: `快速记录 ${i}`,
      from: 'quick',
      idempotencyKey: `capture-${i}`,
    })
  const summary = await ok('summary', {})
  const serialized = JSON.stringify(summary)
  t.diagnostic(`summary: ${serialized.length} 字符，${Buffer.byteLength(serialized)} 字节`)
  assert.ok(serialized.length <= 15_000, '总览应在约 1.5 万字符内')
  assert.doesNotMatch(serialized, /完整正文不应出现在总览/)
  assert.equal(summary.issues.length, 23)
  assert.equal(summary.unassigned.total, 100)
  assert.equal(summary.counts.decision.withdrawn, 500)
  assert.equal(summary.decisions.length, 20)
  assert.deepEqual(Object.keys(summary.decisions[0]).sort(), ['id', 'issue', 'revision', 'title'])
  assert.equal(summary.remaining.decisions, 6)
  assert.equal(summary.orphanTodos.length, 20)
  assert.equal(summary.orphanTodosRemaining, 55)
  assert.equal(summary.untriaged.length, 20)
  assert.equal(summary.untriagedRemaining, 2)
  assert.equal(summary.posts, undefined)

  const filter = { kind: 'todo', issue: 'none', status: 'orphaned', limit: 20 }
  const found = new Set<string>()
  let cursor: string | null = null
  do {
    const page = await ok('board_list', { ...filter, ...(cursor ? { cursor } : {}) })
    assert.equal(page.total, 75)
    for (const row of page.entries) {
      assert.match(row.title, /^迁移待办 \d+$/)
      assert.deepEqual(Object.keys(row).sort(), ['id', 'issue', 'revision', 'status', 'title'])
      assert.equal(row.issue, null)
      assert.equal(row.status, 'open')
      assert.ok(!found.has(row.id))
      found.add(row.id)
    }
    cursor = page.nextCursor
  } while (cursor)
  assert.equal(found.size, 75)
  const captures = await ok('board_list', { kind: 'issue', status: 'untriaged', limit: 20 })
  assert.equal(captures.total, 22)
  assert.ok(captures.nextCursor)
  const history = await ok('board_list', { kind: 'decision', status: 'closed', limit: 20 })
  assert.equal(history.total, 500)
  assert.match((await ok('get', { id: history.entries[0].id })).object.background, /完整正文/)
  assert.equal((await ok('get', { id: 'I-1' })).object.title, '迁移待办 1')
  const first = await ok('board_list', filter)
  await fails('board_list', { ...filter, status: 'open', cursor: first.nextCursor }, /cursor/i)
})

test('经理总览只列待处理条目，分页按归属、类型和状态过滤', async (t) => {
  const { env, client, managerId, threadId, ok, fails } = await setup()
  t.after(() => env.close())
  await ok('issue_create', { title: '所属议题' })
  await ok('issue_create', { title: '相关议题' })
  const { id: requestId } = await ok('add', {
    kind: 'request',
    issue: 'X-1',
    relatedIssues: ['X-2'],
    revision: 0,
    why: '需要用户',
    request: { title: '待处理请求', description: '不要带出的请求正文' },
  })
  const { post: unread } = await ok('report', {
    title: '未读报告',
    body: '详细报告正文',
    why: '汇报',
    issue: 'X-1',
  })
  const { post: read } = await ok('report', {
    title: '已读报告',
    body: '历史报告正文',
    why: '汇报',
    issue: 'X-2',
  })
  await client.call(MANAGER_POST_METHOD.read, { managerId, id: read.id, revision: read.revision })
  const tree = env.device.sessionTree
  const propose = (title: string) =>
    tree.propose({
      threadId,
      title,
      prompt: '完整建议正文',
      background: '建议依据',
      harness: null,
      model: null,
      cwd: null,
      kind: 'fresh',
      wakeParent: true,
      offer: false,
    })
  const pending = propose('待开始建议')
  const dismissed = propose('历史建议')
  await ok('issue_move', { object: `S-${pending.id}`, to: 'X-1', why: '归类' })
  tree.settleProposal(dismissed.id, 'dismissed', null)
  const { todo } = await ok('todo_add', { title: '已做待办', issue: 'X-1' })
  await ok('todo_update', { id: todo.id, revision: 1, patch: { state: 'done' } })

  const summary = await ok('summary', {})
  const head = (id: string, title: string) => ({ id, title, issue: 'X-1', revision: 1 })
  assert.deepEqual(summary.requests, [head(requestId, '待处理请求')])
  assert.deepEqual(summary.reports, [head(unread.id, '未读报告')])
  assert.deepEqual(summary.suggestions, [head(`S-${pending.id}`, '待开始建议')])
  assert.equal(summary.counts.report.read, 1)
  assert.equal(summary.counts.suggestion.dismissed, 1)
  assert.equal(summary.counts.todo.done, 1)
  assert.equal((await ok('post_get', { id: unread.id })).post.body, '详细报告正文')
  assert.deepEqual(
    (await ok('board_list', { kind: 'request', issue: 'X-2', status: 'open' })).entries,
    [{ ...head(requestId, '待处理请求'), status: 'open' }],
  )
  assert.deepEqual(
    (await ok('board_list', { kind: 'todo', issue: 'X-1', status: 'done' })).entries,
    [{ ...head(todo.id, '已做待办'), revision: 2, status: 'done' }],
  )
  assert.equal((await ok('board_list', { kind: 'todo', issue: 'none' })).total, 0)
  await fails('board_list', { kind: 'report', issue: 'X-999' }, /does not belong|not an issue/i)
  await fails('board_list', { kind: 'todo', status: 'blocked' }, /filter/i)
})

/** 固定种子的伪随机数（可复现）。 */
const random = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31
  return seed / 2 ** 31
}

test('性质：随机操作序列下，增量维护的 issue_state 与全量重建逐行一致', async (t) => {
  const { env, managerId, client, ok, tool: call } = await setup()
  // 记下成功过的工具，确认随机序列确实走到了各种写法
  const succeeded = new Set<string>()
  const tool = async (name: string, args: unknown) => {
    const result = await call(name, args)
    if (result.ok) succeeded.add(name)
    else if (process.env.ISSUE_V2_DEBUG) console.log(name, JSON.stringify(args), result.text)
    return result
  }
  t.after(() => env.close())
  const managers = env.device.managers
  const rand = random(20261204)
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T
  const snapshot = () =>
    managers.store.db
      .prepare(
        'SELECT issue_id,base,why,since,rank,ended_at,outcome,needs_owned,needs_related,sources,origin,untriaged,summary_stale,latest_seq,search_text FROM issue_state WHERE manager_id=? ORDER BY num',
      )
      .all(managerId)
      .map((row) => JSON.stringify(row))
  const issues = () =>
    managers.store.db
      .prepare('SELECT id FROM issues WHERE manager_id=? ORDER BY rowid')
      .all(managerId)
      .map((row) => String(row.id))
  const decisions: string[] = []
  const todos: { id: string; revision: number }[] = []
  for (let step = 0; step < 60; step++) {
    const known = issues()
    const op = known.length
      ? pick([
          'create',
          'decide',
          'todo',
          'todoDone',
          'close',
          'reopen',
          'merge',
          'move',
          'relate',
          'comment',
          'capture',
          'summary',
          'origin',
        ])
      : 'create'
    const target = known.length ? pick(known) : 'X-1'
    switch (op) {
      case 'create':
        await ok('issue_create', {
          title: `事项 ${step}`,
          ...(step % 3 === 0 ? { origin: 'user' } : {}),
        })
        break
      case 'decide': {
        const result = await tool('add', { ...decision(`决策 ${step}`), issue: target })
        if (result.ok) decisions.push(result.value.id)
        break
      }
      case 'todo': {
        const result = await tool('todo_add', { title: `待办 ${step}`, issue: target })
        if (result.ok)
          todos.push({ id: result.value.todo.id, revision: result.value.todo.revision })
        break
      }
      case 'todoDone': {
        const todo = todos.shift()
        if (todo)
          await tool('todo_update', {
            id: todo.id,
            revision: todo.revision,
            patch: { state: 'done' },
          })
        break
      }
      case 'close':
        await tool('issue_close', {
          id: target,
          outcome: pick(['done', 'dropped']),
          reason: '性质测试',
        })
        break
      case 'reopen':
        await tool('issue_reopen', { id: target, reason: '再看看' })
        break
      case 'merge':
        await tool('issue_merge', { from: target, into: pick(known), why: '重复' })
        break
      case 'move':
        if (decisions.length)
          await tool('issue_move', { object: pick(decisions), to: target, why: '改归属' })
        break
      case 'relate':
        if (decisions.length)
          await tool('issue_relate', { object: pick(decisions), add: [target], why: '也相关' })
        break
      case 'comment':
        await client
          .call(M.comment, { managerId, id: target, body: `评论 ${step}` })
          .catch(() => null)
        break
      case 'capture':
        await client.call(V2.capture, {
          managerId,
          text: `快速记录 ${step}\n正文`,
          from: 'quick',
          idempotencyKey: `cap-${step}`,
        })
        break
      case 'summary': {
        const revision =
          (managers.store.issueMeta(managerId, target) as { revision?: number } | null)?.revision ??
          1
        await tool('issue_update', {
          id: target,
          revision,
          patch: { summary: `现状 ${step}` },
          why: '更新现状',
        })
        break
      }
      case 'origin': {
        const read = await ok('issue_get', { id: target })
        await tool('issue_update', {
          id: target,
          revision: read.issue.revision,
          patch: { origin: pick(['feishu', 'github', 'user', 'manager', 'other']) },
          why: '修改来源',
        })
        break
      }
    }
    const incremental = snapshot()
    managers.store.db.prepare('DELETE FROM issue_state WHERE manager_id=?').run(managerId)
    managers.issueIndex.rebuild(managerId)
    assert.deepEqual(snapshot(), incremental, `第 ${step} 步（${op} ${target}）后增量与重建不一致`)
  }
  for (const name of [
    'add',
    'issue_update',
    'todo_add',
    'todo_update',
    'issue_close',
    'issue_reopen',
    'issue_merge',
    'issue_move',
    'issue_relate',
  ])
    assert.ok(succeeded.has(name), `随机序列没有成功走到 ${name}`)
})

test('规模：500 个未结束、5000 个已结束 issue，列表首屏与翻页有耗时上限', async (t) => {
  const { env, client, managerId } = await setup()
  t.after(() => env.close())
  const managers = env.device.managers
  const db = managers.store.db
  const now = Math.floor(Date.now() / 1000)
  const insertIssue = db.prepare('INSERT INTO issues VALUES(?,?,?)')
  const insertEvent = db.prepare(
    'INSERT INTO issue_events(manager_id,issue_id,object_id,at,kind,actor,body) VALUES(?,?,NULL,?,\'created\',\'{"kind":"manager"}\',?)',
  )
  db.exec('BEGIN')
  for (let n = 1; n <= 5500; n++) {
    const id = `X-${n}`
    const ended = n > 500
    const at = now - 86400 * 30 + n * 60
    insertIssue.run(
      managerId,
      id,
      JSON.stringify({
        id,
        kind: 'ordinary',
        title: `规模 ${n}`,
        body: '',
        status: ended ? 'resolved' : 'open',
        stateGroup: ended ? 'closed' : 'open',
        author: { kind: 'manager' },
        revision: 1,
        createdAt: at,
        updatedAt: at,
        followUp: { state: 'on', changedAt: at, changedBy: 'manager' },
        discussion: { comments: [], questions: [], summary: null },
        relations: [],
        timeline: [],
        quick: {},
        unread: false,
        ...(ended ? { outcome: 'done', endedAt: at + 30, endedBy: 'manager' } : {}),
      }),
    )
    insertEvent.run(managerId, id, at, JSON.stringify({ title: `规模 ${n}`, via: 'manager' }))
  }
  db.prepare(
    "INSERT INTO counters VALUES(?, 'issue', 5500) ON CONFLICT(manager_id,kind) DO UPDATE SET value=5500",
  ).run(managerId)
  db.exec('COMMIT')
  const rebuildStarted = performance.now()
  managers.issueIndex.rebuild(managerId)
  const rebuildMs = performance.now() - rebuildStarted
  const timed = async <T,>(work: () => Promise<T>) => {
    const started = performance.now()
    const value = await work()
    return { value, ms: performance.now() - started }
  }
  type Page = { entries: { id: string }[]; nextCursor: string | null; total: number }
  const pages = async (scope: 'open' | 'ended') => {
    const seen = new Set<string>()
    const times: number[] = []
    let cursor: string | undefined
    for (let page = 0; page < 4; page++) {
      const { value, ms } = await timed(
        () =>
          client.call(V2.query, {
            managerId,
            scope,
            order: 'attention',
            limit: 50,
            ...(cursor ? { cursor } : {}),
          }) as Promise<Page>,
      )
      times.push(ms)
      for (const entry of value.entries) {
        assert.equal(seen.has(entry.id), false, `${entry.id} 重复出现`)
        seen.add(entry.id)
      }
      assert.equal(value.total, scope === 'open' ? 500 : 5000)
      if (!value.nextCursor) break
      cursor = value.nextCursor
    }
    return times
  }
  const open = await pages('open')
  const ended = await pages('ended')
  const legacy = await timed(() =>
    client.call(M.list, { managerId, kinds: ['ordinary'], order: 'updated', limit: 50 }),
  )
  console.log(
    `ISSUE-V2-SCALE rebuild=${rebuildMs.toFixed(0)}ms open=${open.map((ms) => ms.toFixed(0)).join('/')}ms ended=${ended.map((ms) => ms.toFixed(0)).join('/')}ms legacyList=${legacy.ms.toFixed(0)}ms`,
  )
  // 上限按慢机器留余量；本机实测远低于它
  for (const ms of [...open, ...ended])
    assert.ok(ms < 400, `列表一页 ${ms.toFixed(0)}ms 超过 400ms`)
  assert.ok(legacy.ms < 2000, `第一版列表首屏 ${legacy.ms.toFixed(0)}ms 超过 2000ms`)
  assert.ok(rebuildMs < 10_000, `全量重建 ${rebuildMs.toFixed(0)}ms 超过 10s`)
})

test('issues/list 与 objects/list：第二版连接按 issue 筛选与分组、行带归属；旧连接看不到第二版字段', async (t) => {
  const { env, client, managerId, ok } = await setup()
  t.after(() => env.close())
  await ok('issue_create', { title: '登录' })
  await ok('issue_create', { title: '日志' })
  await ok('add', { ...decision('甲'), issue: 'X-1' })
  await ok('add', { ...decision('乙'), issue: 'X-2', relatedIssues: ['X-1'] })
  await ok('add', { ...decision('丙'), issue: 'X-1' })
  const objects = (await client.call('litch/manager/objects/list', {
    managerId,
    kind: 'decision',
    status: 'all',
    order: 'newest',
    groupBy: 'issue',
    limit: 2,
  })) as { entries: { id: string; issue: string; issueTitle: string }[]; nextCursor: string }
  // newest：D-3(X-1) D-2(X-2) D-1(X-1)；按组：X-1 组在前
  assert.deepEqual(
    objects.entries.map((one) => one.id),
    ['D-3', 'D-1'],
  )
  assert.equal(objects.entries[0]?.issueTitle, '登录')
  const next = (await client.call('litch/manager/objects/list', {
    managerId,
    kind: 'decision',
    status: 'all',
    order: 'newest',
    groupBy: 'issue',
    limit: 2,
    cursor: objects.nextCursor,
  })) as { entries: { id: string }[] }
  assert.deepEqual(
    next.entries.map((one) => one.id),
    ['D-2'],
  )
  const related = (await client.call('litch/manager/objects/list', {
    managerId,
    kind: 'decision',
    status: 'all',
    order: 'newest',
    issue: 'X-1',
  })) as { entries: { id: string }[] }
  assert.deepEqual(related.entries.map((one) => one.id).sort(), ['D-1', 'D-2', 'D-3'])
  const listed = (await client.call(M.list, {
    managerId,
    kinds: ['ordinary'],
    order: 'newest',
  })) as { page: { entries: { id: string; state?: string }[] } }
  assert.ok(listed.page.entries.every((one) => typeof one.state === 'string'))
  const query = (await client.call(V2.query, {
    managerId,
    scope: 'open',
    order: 'attention',
    ids: ['X-2', 'X-1', 'X-9'],
  })) as {
    entries: { id: string }[]
  }
  assert.deepEqual(
    query.entries.map((one) => one.id),
    ['X-2', 'X-1'],
  )
  // 旧连接：没有第二版字段，第二版参数与方法被拒
  const old = env.connect()
  await old.initialize(BASE)
  const read = (await old.call(M.read, { managerId, id: 'X-1' })) as {
    issue: Record<string, unknown>
  }
  assert.equal('state' in read.issue, false)
  assert.equal('replyOwed' in read.issue, false)
  assert.equal(read.issue.status, 'open')
  const page = (await old.call('litch/manager/objects/list', {
    managerId,
    kind: 'decision',
    status: 'all',
    order: 'newest',
  })) as { entries: Record<string, unknown>[] }
  assert.ok(page.entries.every((one) => !('issue' in one) && !('relatedIssues' in one)))
  await assert.rejects(old.call(V2.query, { managerId, scope: 'open', order: 'attention' }))
  await assert.rejects(
    old.call('litch/manager/objects/list', {
      managerId,
      kind: 'decision',
      status: 'all',
      order: 'newest',
      groupBy: 'issue',
    }),
  )
})

test('第一版列表：状态筛选、未读与元数据版本和详情一致，刷新后游标翻页正确', async (t) => {
  const { env, client, managerId, ok } = await setup([...BASE, 'litchManagerIssueWaiting'])
  t.after(() => env.close())
  await ok('issue_create', { title: '待回复', body: '详情' })
  await ok('issue_create', { title: '已放弃' })
  await ok('issue_close', { id: 'X-2', outcome: 'dropped', reason: '无需处理' })
  const managerStore = env.device.managers.store
  managerStore.saveIssueMeta(managerId, 'X-1', { revision: 5, updatedAt: 2_000_000_000 })
  managerStore.saveIssueNotification(managerId, 'event', 'X-1', 'user', '{}')

  const list = async (params: Partial<ManagerIssuePage['query']>) =>
    (
      (await client.call(M.list, { managerId, limit: 1, order: 'pending', ...params })) as {
        page: ManagerIssuePage
      }
    ).page
  const first = await list({})
  assert.equal(first.total, 2)
  assert.ok(first.nextCursor)
  const [entry] = first.entries
  assert.equal(entry?.id, 'X-1')
  const { issue } = (await client.call(M.read, { managerId, id: 'X-1' })) as { issue: ManagerIssue }
  assert.deepEqual(entry?.waiting, issue.waiting)
  assert.equal(entry?.status, issue.status)
  assert.equal(entry?.revision, issue.revision)
  assert.equal(entry?.updatedAt, issue.updatedAt)
  assert.equal(entry?.unread, true)
  assert.equal(entry?.preview, '详情')
  assert.deepEqual(
    (await list({ statuses: ['closed'] })).entries.map(({ id }) => id),
    ['X-2'],
  )
  assert.deepEqual(
    (await list({ cursor: first.nextCursor })).entries.map(({ id }) => id),
    ['X-2'],
  )
  await client.call(M.seen, { managerId, id: issue.id, revision: issue.revision })
  assert.equal(
    (await list({ unread: true })).entries.some(({ id }) => id === issue.id),
    false,
  )
})

test('现状过时的搭车提示：本次投递涉及的 X-n 排在最前，其余按过时早晚', async (t) => {
  const { env, managerId, ok } = await setup()
  t.after(() => env.close())
  for (const title of ['一', '二', '三'])
    await ok('issue_create', { title, summary: `${title}的现状` })
  // 依次过时：X-1 最早，X-3 最晚
  for (const issue of ['X-1', 'X-2', 'X-3'])
    await ok('add', { ...decision(`${issue} 的决策`), issue })
  const managers = env.device.managers
  const [plain] = issueDeliveryHints(managers, managerId)
  assert.match(String(plain), /Summaries out of date: X-1 .*X-2 .*X-3 /)
  const delivery = managers.issues.enqueue(managerId, 'X-3', '关于 X-3 的事件')
  const [ordered] = issueDeliveryHints(managers, managerId, delivery)
  assert.match(String(ordered), /Summaries out of date: X-3 .*X-1 .*X-2 /)
})

test('并入保留两个 GitHub 原帖的回复义务；排队、跳过和回写失败可追溯', async (t) => {
  const { env, client, managerId, threadId, ok, fails } = await setup()
  t.after(() => env.close())
  const managers = env.device.managers
  const store = new ExternalStore(managers.store)
  const at = Math.floor(Date.now() / 1000)
  const { issue: first } = await ok('issue_create', { title: '源' })
  const { issue: second } = await ok('issue_create', { title: '目标' })
  const repo = '100'
  const subjects = ['8', '12'].map((number) => ({
    provider: 'github' as const,
    kind: 'issue' as const,
    repoId: repo,
    number,
    url: `https://github.com/example/demo/issues/${number}`,
  }))
  store.transaction(() => {
    for (const [index, subject] of subjects.entries()) {
      const issueId = index === 0 ? first.id : second.id
      store.bindRef({ ...subject, managerId, issueId, origin: 'intake', createdAt: at })
      store.resultReplies.accepted(managerId, issueId, 'fixture', subject, at)
    }
  })
  await ok('issue_merge', { from: first.id, into: second.id, why: '同一个问题' })
  const [original, another] = subjects
  assert.ok(original && another)
  const target = store.ref(original)
  assert.ok(target)
  assert.equal(target.issueId, second.id)
  recordExternalIssueEvent(
    managers.store,
    managerId,
    target.issueId,
    {
      provider: 'github',
      type: 'comment',
      ref: 'example/demo#8',
      url: `${original.url}#issuecomment-42`,
    },
    'maintainer',
    at,
    true,
  )
  const timeline = () => client.call(V2.timeline, { managerId, id: second.id })
  assert.equal((await timeline()).entries[0].issueId, second.id)
  await fails(
    'issue_close',
    { id: second.id, outcome: 'done', reason: '已验证' },
    /(?=.*demo#8)(?=.*demo#12)/s,
  )

  const outbox = store.queue.enqueueOutbox({
    action: 'comment',
    sourceId: 'fixture',
    managerId,
    actorThreadId: threadId,
    issueId: second.id,
    operationId: 'result-12',
    idempotencyKey: 'result-12',
    targetRef: another,
    resultReply: true,
    policyRevision: 1,
    payloadHash: 'hash',
    payloadRef: 'fixture',
  }).record
  assert.equal((await ok('issue_get', { id: second.id })).issue.replyOwed, true)
  const closed = await ok('issue_close', {
    id: second.id,
    outcome: 'done',
    reason: '已验证',
    noReply: '原帖已撤回',
  })
  assert.equal(closed.issue.outcome, 'done')
  assert.equal(closed.issue.replyOwed, false)
  assert.equal(store.audit('github/100/8')[0]?.reason, '原帖已撤回')
  const ended = (await timeline()).entries.find(({ kind }: { kind: string }) => kind === 'ended')
  assert.deepEqual(ended.body.noReply, [{ ref: 'example/demo#8', reason: '原帖已撤回' }])
  assert.equal(
    store.queue.beginWrite(outbox.operationId, outbox.revision, at, at + 60).outcome,
    'applied',
  )
  assert.equal(
    store.queue.finishWrite(outbox.operationId, 1, { outcome: 'failed', at: at + 1 }).outcome,
    'applied',
  )
  assert.equal((await timeline()).entries[0].body.state, 'failed')
  store.resultReplies.queueReminders()
  assert.deepEqual(
    store.resultReplies.missingForSource('fixture').map((row) => row.subject.number),
    ['12'],
  )
  assert.equal(Object.hasOwn(managers.store.issue(managerId, second.id) as object, 'status'), false)
})
