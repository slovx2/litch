import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
} from '../../protocol/src/manager.mjs'
import { managerBoardHref, parseManagerBoardHref } from '../../protocol/src/manager-board-link.mjs'
import {
  MANAGER_ISSUE_METHOD as M,
  type ManagerIssue,
  type ManagerIssueHead,
  MANAGER_ISSUE_NOTIFICATION as N,
} from '../../protocol/src/manager-issues.mjs'
import { managerQuestionToolAllowed } from '../../protocol/src/manager-question.mjs'
import { parseSessionEvent, SESSION_TREE_METHOD } from '../../protocol/src/session-tree.mjs'
import { MANAGER_SCHEMA_VERSION } from '../src/manager-store.mjs'
import { startChild } from '../src/session-start.mjs'
import { MANAGER_V9_SQL } from './fixtures/manager-v9.mjs'
import { rig } from './helpers.mjs'
import { refuseSteer, treeRig, until } from './tree-kit.mjs'

async function setup() {
  const env = treeRig()
  const client = env.connect()
  await client.initialize([
    'harness',
    'litchManager',
    'litchManagerIssues',
    'litchManagerIssueDiscussions',
  ])
  const { manager, threadId } = await client.call(MANAGER_METHOD.create, {
    cwd: env.stateDir,
    harness: 'pi',
    model: null,
    effort: null,
    name: 'Issue 经理',
    scope: '',
    rules: '',
    template: 'blank',
    firstTask: '',
    dispatch: MANAGER_DEFAULT_DISPATCH,
    contact: MANAGER_DEFAULT_CONTACT,
  })
  await until(() => env.pi.running(threadId), '经理启动')
  return { env, client, managerId: manager.id as string, threadId: threadId as string }
}

test('经理看板写入回执有可复制的 Markdown 引用和简短回复说明，读操作不附加', async () => {
  const { env, managerId, threadId } = await setup()
  let seq = 0
  const call = async (tool: string, args: unknown) => {
    const result = await env.device.managers.tool({
      harness: 'pi',
      threadId,
      turnId: 'turn',
      callId: `receipt-${++seq}`,
      namespace: 'litch_manager',
      tool,
      arguments: args,
    })
    const item = result.contentItems[0]
    assert.ok(item?.type === 'inputText')
    assert.equal(result.success, true, item.text)
    return JSON.parse(item.text)
  }
  const expectLink = (result: { boardReference: string; replyHint: string }, id: string) => {
    const href = managerBoardHref(managerId, id)
    assert.ok(result.boardReference.endsWith(`](${href})`))
    assert.deepEqual(parseManagerBoardHref(href), { managerId, id })
    assert.match(result.replyHint, /boardReference.*one or two key points; do not repeat the body/i)
  }
  try {
    // 第二版：条目都挂在 X-n 下，先开 issue
    const issue = await call('issue_create', { title: '议题', body: '详细正文' })
    expectLink(issue, 'X-1')
    const decision = await call('add', {
      kind: 'decision',
      decision: { title: '决定', background: '背景' },
      issue: 'X-1',
    })
    expectLink(decision, 'D-1')
    expectLink(
      await call('update', {
        kind: 'decision',
        id: 'D-1',
        patch: { background: '新背景' },
        why: '更新依据',
      }),
      'D-1',
    )
    expectLink(await call('answer', { id: 'D-1', optionId: null, text: '已确认' }), 'D-1')
    expectLink(
      await call('add', {
        kind: 'request',
        request: { title: '请检查', description: '检查配置' },
        revision: 0,
        why: '需要用户核对',
        issue: 'X-1',
      }),
      'R-1',
    )
    expectLink(
      await call('issue_comment', { id: 'X-1', revision: 1, body: '处理结果', why: '更新进度' }),
      'X-1',
    )
    const report = await call('report', {
      title: '报告',
      body: '详细验证',
      why: '交付',
      issue: 'X-1',
    })
    expectLink(report, 'P-1')
    expectLink(
      await call('post_reply', { id: 'P-1', revision: 1, patch: { body: '附录' }, why: '补充' }),
      'P-1',
    )
    expectLink(await call('status', { text: '### 正在做\n**验证**' }), 'overview')
    assert.equal((await call('issue_get', { id: 'X-1' })).boardReference, undefined)
  } finally {
    await env.close()
  }
})

test('已读风暴合并为一次写入，重复确认不广播，读取无需等合并窗口', async () => {
  const { env, client, managerId } = await setup()
  try {
    const created = env.device.managers.issues.call(
      M.create,
      {
        managerId,
        title: '未读讨论',
        body: '',
      },
      'manager',
    ) as { issue: { id: string; revision: number } }
    const params = { managerId, id: created.issue.id, revision: created.issue.revision }
    const store = env.device.managers.store
    const original = store.markIssueSeen.bind(store)
    let writes = 0
    store.markIssueSeen = (...args) => {
      writes++
      return original(...args)
    }
    const pending = Array.from({ length: 1000 }, () =>
      env.device.managers.call(M.seen, params, true, true, true, true),
    )
    let finished = false
    void pending[0]!.then(() => {
      finished = true
    })
    const page = await client.call(M.list, { managerId, kinds: ['ordinary'] })
    assert.equal(page.page.entries[0].unread, true, '读取先于延迟的已读更新完成')
    const summary = await env.device.managers.call(
      'litch/manager/board/summary',
      { managerId },
      true,
      true,
      true,
      true,
    )
    assert.ok(summary && typeof summary === 'object' && 'summary' in summary)
    assert.equal(finished, false)
    const results = (await Promise.all(pending)) as { issue: { unread: boolean } }[]
    assert.ok(results.every((result) => !result.issue.unread))
    assert.equal(writes, 1)
    const reads = () =>
      client.notifications.filter(
        (frame) => frame.method === N.changed && (frame.params as any).change === 'read',
      ).length
    await until(() => reads() === 1, '首次已读通知投递')
    const before = reads()
    await client.call(M.seen, params)
    assert.equal(writes, 1, '已读时不再写库')
    assert.equal(reads(), before, '空操作不产生新一轮失效通知')
    env.device.managers.issues.call(M.comment, { ...params, body: '新回复' }, 'manager')
    assert.equal((await client.call(M.read, { managerId, id: params.id })).issue.unread, true)
    await client.call(M.seen, params)
    assert.equal(writes, 2, '新回复仍能正常标记已读')
  } finally {
    await env.close()
  }
})

test('服务关闭撤销待处理的已读，不能在库关闭后继续写入', async () => {
  const { env, managerId } = await setup()
  const issues = env.device.managers.issues
  const pending = issues.seen({ managerId, id: 'X-1', revision: 1 })
  const failed = assert.rejects(pending, /closed/)
  await env.close()
  await failed
  await assert.rejects(issues.seen({ managerId, id: 'X-1', revision: 1 }), /closed/)
})

test('X 编号独立；创建、评论、状态和跟进；报告未读不变；旧连接没有 issue 通知或字段', async () => {
  const { env, client, managerId, threadId } = await setup()
  try {
    const old = env.connect()
    await old.initialize(['harness', 'litchManager'])
    const denied = await old.fails(M.create, { managerId, title: '不应写入', body: '' })
    assert.equal(denied.data.litch, 'extensionRequired')
    const created = await client.call(M.create, {
      managerId,
      title: '跟进',
      body: '',
      idempotencyKey: 'create-1',
    })
    assert.equal(created.issue.id, 'X-1')
    assert.equal(created.issue.author.kind, 'user')
    assert.deepEqual(
      await client.call(M.create, {
        managerId,
        title: '跟进',
        body: '',
        idempotencyKey: 'create-1',
      }),
      created,
    )
    // 第二版：决策与报告挂在 X-1 下；编号仍各自独立
    const d = env.device.managers.writer.tool(managerId, 'add', {
      kind: 'decision',
      decision: { title: '决策', background: '' },
      issue: 'X-1',
    }) as any
    assert.equal(d.id, 'D-1')
    const p = env.device.managers.posts.tool(managerId, 'report', {
      title: '报告',
      body: '正文',
      why: '报告',
      issue: 'X-1',
    }).post
    await env.device.managers.settleDeliveries(managerId)
    assert.ok(
      env.pi.seen.some((f) => f.method === 'turn/steer'),
      '正在运行时插话',
    )
    const comment = { managerId, id: 'X-1', revision: 1, body: '评论', idempotencyKey: 'comment-1' }
    const reply = await client.call(M.comment, comment)
    assert.equal(reply.issue.discussion.comments.length, 1)
    assert.equal(reply.issue.revision, 1, '评论不改变原帖 revision')
    assert.deepEqual(await client.call(M.comment, comment), reply)
    const edited = await client.call(M.comment, {
      managerId,
      id: 'X-1',
      revision: 1,
      body: '编辑后的评论',
      commentId: reply.issue.discussion.comments[0].id,
      commentRevision: 1,
    })
    assert.equal(edited.issue.discussion.comments[0].revision, 2)
    assert.equal(edited.issue.revision, 1)
    assert.equal(edited.issue.discussion.comments.length, 1)
    const forbiddenEdit = await env.device.managers.tool({
      harness: 'pi',
      threadId,
      turnId: 'turn',
      callId: 'edit-user',
      namespace: 'litch_manager',
      tool: 'issue_comment',
      arguments: {
        id: 'X-1',
        revision: 1,
        body: '不能改用户评论',
        why: '测试',
        commentId: reply.issue.discussion.comments[0].id,
        commentRevision: 2,
      },
    })
    assert.equal(forbiddenEdit.success, false)
    assert.equal(
      (await client.fails(M.comment, { ...comment, body: '同 key 不同正文' })).data.litch,
      'issueIdempotencyConflict',
    )
    // 第二版没有跟进开关：旧客户端关跟进照收不起作用，用户评论照样送达经理
    let paused = (
      await client.call(M.follow, { managerId, id: 'X-1', revision: 1, state: 'off', why: '暂停' })
    ).issue
    assert.equal(paused.followUp.state, 'on')
    await env.device.managers.settleDeliveries(managerId)
    const steers = () => env.pi.seen.filter((f) => f.method === 'turn/steer').length
    const sent = steers()
    paused = (
      await client.call(M.comment, {
        ...comment,
        revision: paused.revision,
        body: '暂停期间',
        idempotencyKey: 'comment-2',
      })
    ).issue
    assert.equal(paused.discussion.comments.length, 2)
    await env.device.managers.settleDeliveries(managerId)
    assert.ok(steers() > sent, '关了跟进的评论也插话给经理')
    const changed = (
      await client.call(M.update, {
        managerId,
        id: paused.id,
        revision: paused.revision,
        patch: { status: 'blocked', title: '受阻' },
        why: '等条件',
      })
    ).issue
    // 状态由四态推导：改 blocked 不起作用，D-1 待答所以是等你（旧状态 open）；标题照改
    assert.equal(changed.status, 'open')
    assert.equal(changed.title, '受阻')
    assert.equal(changed.followUp.state, 'on')
    assert.equal(
      (
        await client.fails(M.update, {
          managerId,
          id: changed.id,
          revision: 1,
          patch: { status: 'resolved' },
          why: '旧草稿',
        })
      ).data.litch,
      'issueConflict',
    )
    const special = (await client.call(M.read, { managerId, id: 'D-1' })).issue
    assert.equal(special.id, 'D-1')
    const specialFollow = (
      await client.call(M.follow, {
        managerId,
        id: special.id,
        revision: special.revision,
        state: 'off',
      })
    ).issue
    // 跟进开关已移除：旧客户端关跟进照收不起作用，版本不变，回读按推导（待答决策跟进开着）
    assert.equal(specialFollow.quick.revision, 1)
    assert.equal(specialFollow.revision, special.revision)
    assert.equal(specialFollow.followUp.state, 'on')
    await client.call(M.comment, {
      managerId,
      id: special.id,
      revision: specialFollow.revision,
      body: '讨论不是答案',
    })
    assert.equal(
      (env.device.managers.store.object(managerId, 'D-1') as { status?: string } | null)?.status,
      'open',
    )
    await client.call(M.comment, {
      managerId,
      id: p.id,
      revision: p.revision,
      body: '讨论不是已阅',
    })
    assert.equal(env.device.managers.posts.get(managerId, p.id).unread, true)
    const list = await client.call(M.list, { managerId, order: 'newest' })
    assert.deepEqual(
      list.page.entries.map((i: any) => i.id),
      ['X-1'],
    )
    assert.equal(list.page.entries[0].status, 'open')
    const board = (await old.call(MANAGER_METHOD.boardRead, { managerId })).board
    assert.equal('issues' in board, false)
    assert.equal(JSON.stringify(board).includes('X-1'), false)
    assert.equal(
      old.notifications.some((n) => Object.values(N).includes(n.method as any)),
      false,
    )
    assert.equal(managerQuestionToolAllowed('litch_manager', 'issue_comment'), false)
    assert.equal(managerQuestionToolAllowed('litch_manager', 'issue_get'), true)
    const unowned = await env.device.managers.tool({
      harness: 'pi',
      threadId: 'other',
      turnId: '',
      callId: 'fake',
      namespace: 'litch_manager',
      tool: 'issue_comment',
      arguments: comment,
    })
    assert.equal(unowned.success, false)
    assert.equal(env.pi.running(threadId), true)
  } finally {
    await env.close()
  }
})

test('经理评论持久未读，重连读取与 seen；用户评论唤醒闲置经理但不唤醒已结束经理', async () => {
  const { env, client, managerId, threadId } = await setup()
  try {
    let issue = (
      await client.call(M.create, { managerId, title: '讨论', body: '', followUp: 'off' })
    ).issue
    const tool = await env.device.managers.tool({
      harness: 'pi',
      threadId,
      turnId: env.pi.current(threadId)!.id as string,
      callId: 'm-comment',
      namespace: 'litch_manager',
      tool: 'issue_comment',
      arguments: {
        id: issue.id,
        revision: issue.revision,
        body: '经理回复',
        why: '回复用户',
        idempotencyKey: 'manager-1',
      },
    })
    assert.equal(tool.success, true)
    issue = JSON.parse((tool.contentItems[0] as any).text).issue
    assert.equal(issue.unread, true)
    await until(() => client.notifications.some((n) => n.method === N.activity), '经理评论通知')
    const reconnect = env.connect()
    await reconnect.initialize(['harness', 'litchManagerIssues', 'litchManagerIssueDiscussions'])
    assert.equal((await reconnect.call(M.read, { managerId, id: issue.id })).issue.unread, true)
    assert.equal(
      (await reconnect.call(M.seen, { managerId, id: issue.id, revision: issue.revision })).issue
        .unread,
      false,
    )
    env.pi.end(threadId, 'completed', '完成')
    await until(() => !env.device.sessionTree.isActive(threadId), '经理闲置')
    issue = (
      await reconnect.call(M.follow, {
        managerId,
        id: issue.id,
        revision: issue.revision,
        state: 'on',
      })
    ).issue
    assert.equal(env.pi.running(threadId), false, '恢复不回放暂停评论')
    await reconnect.call(M.comment, {
      managerId,
      id: issue.id,
      revision: issue.revision,
      body: '请继续',
    })
    await until(() => env.pi.running(threadId), '用户新评论唤醒')
    const current = env.pi.current(threadId)!.items[0] as any
    assert.equal(parseSessionEvent(current.content[0].text).event?.kind, 'manager-issue')
    await env.device.managers.settleDeliveries(managerId)
    env.pi.end(threadId, 'completed', '完成')
    await until(() => !env.device.sessionTree.isActive(threadId), '再次闲置')
    const record = env.device.managers.store.manager(managerId)!
    env.device.managers.store.saveManager({ ...record, status: 'ended', endedAt: 100 })
    await reconnect.call(M.comment, {
      managerId,
      id: issue.id,
      revision: issue.revision,
      body: '结束后留言',
    })
    await env.device.managers.settleDeliveries(managerId)
    assert.equal(env.pi.running(threadId), false)
    assert.equal(env.device.managers.store.deliveries(managerId).length, 1)
  } finally {
    await env.close()
  }
})

test('经理创建 issue 使用工具调用幂等键，X 关系可读，失败事务回滚评论与通知', async () => {
  const { env, client, managerId, threadId } = await setup()
  try {
    const call = {
      harness: 'pi',
      threadId,
      turnId: 'turn',
      callId: 'create-idem',
      namespace: 'litch_manager',
      tool: 'issue_create',
      // 关系目标不再有 item 种类；用仓库外的证据链接验证关系可读
      arguments: {
        title: '经理议题',
        body: '',
        related: [{ kind: 'url', target: 'https://example.com/spec' }],
      },
    }
    const first = await env.device.managers.tool(call)
    assert.equal(first.success, true)
    assert.deepEqual(await env.device.managers.tool(call), first)
    const issue = JSON.parse((first.contentItems[0] as any).text).issue
    assert.equal(issue.id, 'X-1')
    assert.equal(issue.author.kind, 'manager')
    assert.equal(issue.unread, true)
    assert.equal(issue.relations[0].to.target, 'https://example.com/spec')
    const linked = (
      await client.call(M.create, {
        managerId,
        title: '用户关联',
        body: '',
        related: [{ kind: 'issue', target: 'X-1' }],
        followUp: 'off',
      })
    ).issue
    // related 里的 X-n 记成相关 issue（成员表），不再是一条证据关系
    assert.deepEqual(env.device.managers.issueMembers.relatedIssues(managerId, linked.id), ['X-1'])
    const original = env.device.managers.store.enqueue
    env.device.managers.store.enqueue = () => {
      throw new Error('模拟投递写入失败')
    }
    try {
      await client.fails(M.comment, {
        managerId,
        id: 'X-1',
        revision: 1,
        body: '必须回滚',
        idempotencyKey: 'atomic',
      })
      assert.equal(env.device.managers.issues.get(managerId, 'X-1').discussion.comments.length, 0)
    } finally {
      env.device.managers.store.enqueue = original
    }
    const retry = await client.call(M.comment, {
      managerId,
      id: 'X-1',
      revision: 1,
      body: '必须回滚',
      idempotencyKey: 'atomic',
    })
    assert.equal(retry.issue.discussion.comments.length, 1)
  } finally {
    await env.close()
  }
})

test('设备重启后评论与幂等回执保留，未投递事件恢复且只交一次', async () => {
  const { env, client, managerId, threadId } = await setup()
  let second: ReturnType<typeof rig> | undefined
  try {
    refuseSteer(env.pi)
    const created = (
      await client.call(M.create, { managerId, title: '跨重启', body: '', followUp: 'off' })
    ).issue
    const followed = (
      await client.call(M.follow, {
        managerId,
        id: created.id,
        revision: created.revision,
        state: 'on',
      })
    ).issue
    const input = {
      managerId,
      id: created.id,
      revision: followed.revision,
      body: '持久评论',
      idempotencyKey: 'restart-comment',
    }
    const result = await client.call(M.comment, input)
    await env.device.managers.settleDeliveries(managerId)
    const pendingId = env.device.managers.store.deliveries(managerId)[0]?.id
    assert.ok(pendingId)
    await env.device.close()
    env.pi.end(threadId, 'completed', '完成')
    second = rig({ pi: env.pi }, {}, { stateDir: env.stateDir })
    const after = second.connect()
    await after.initialize(['harness', 'litchManagerIssues', 'litchManagerIssueDiscussions'])
    assert.deepEqual(await after.call(M.comment, input), result)
    assert.equal(
      (await after.call(M.read, { managerId, id: created.id })).issue.discussion.comments.length,
      1,
    )
    // 第二版用户新建也排给经理：重启后先交“新建”，插话被拒时评论排在后面，等这一回合结束再开下一回合
    await until(
      () => {
        if (second!.device.managers.store.deliveries(managerId).length === 0) return true
        if (env.pi.running(threadId) && env.pi.seen.some((f) => f.method === 'turn/steer'))
          env.pi.end(threadId, 'completed', '完成')
        return false
      },
      '重启后出队',
      5000,
    )
    assert.equal(env.pi.running(threadId), true)
    const delivered = env.pi.seen.filter(
      (f) => f.method === 'turn/start' && JSON.stringify(f.params).includes('持久评论'),
    )
    assert.equal(delivered.length, 1)
  } finally {
    if (second) await second.close()
    else await env.close()
  }
})

test('v6 连续升级保留 D/R/P/S/I、问答、关联、报告已阅；不建立别名表', async () => {
  const { env, managerId, threadId } = await setup()
  let second: ReturnType<typeof rig> | undefined
  try {
    const { store, writer, posts } = env.device.managers
    writer.tool(managerId, 'add', {
      kind: 'decision',
      decision: { title: 'D', background: '依据' },
      newIssue: { title: '旧库' },
    })
    // v6 时代的事项是旧形状：直接按旧形状落库，升级时由第二版迁移改成待办
    store.db.prepare('INSERT INTO objects VALUES(?,?,?)').run(
      managerId,
      'I-1',
      JSON.stringify({
        id: 'I-1',
        title: 'I',
        status: 'backlog',
        owner: { kind: 'manager' },
        blockedBy: [],
        why: '',
        links: [],
        basis: [],
        unverified: [],
        revision: 1,
        checked: null,
        createdAt: 1,
        updatedAt: 1,
      }),
    )
    writer.tool(managerId, 'add', {
      kind: 'request',
      request: { title: 'R', description: '操作' },
      revision: 0,
      why: '请你做',
      issue: 'X-1',
    })
    const report = posts.tool(managerId, 'report', {
      title: 'P',
      body: '结论',
      why: '汇报',
      issue: 'X-1',
      related: [{ kind: 'issue', target: 'D-1' }],
    }).post
    posts.read(managerId, report.id, report.revision)
    const proposal = env.device.sessionTree.propose({
      threadId,
      title: 'S',
      background: '后续',
      prompt: '任务',
      kind: 'fresh',
      harness: 'pi',
      model: null,
      cwd: env.stateDir,
      wakeParent: false,
    })
    store.saveQuestion({
      managerId,
      decisionId: 'D-1',
      discussion: {
        messages: [
          {
            id: 'question-1',
            question: '旧追问',
            answer: '旧回答',
            at: 2,
            answeredAt: 3,
            status: 'completed',
            refreshed: false,
            mode: 'manager',
          },
        ],
        summary: '摘要',
        light: false,
        forwarded: 1,
      },
      threadId: null,
      threads: ['retired-question'],
      source: 'source',
      revision: 1,
    })
    store.saveSuggestionReview(managerId, proposal.id, { state: 'endorsed', at: 2, reason: '保留' })
    const before = {
      objects: store.objects(managerId),
      questions: store.questions(managerId),
      reports: store.publishedReports(managerId),
      relations: store.relations(managerId),
      changes: store.changes(managerId),
    }
    await env.device.close()
    const db = new DatabaseSync(join(env.stateDir, 'manager.sqlite'))
    // 先按冻结的 v9 结构去掉后续新增表，再降到 v6；不能让新表伪装成旧库内容。
    const historical = new DatabaseSync(':memory:')
    try {
      historical.exec(MANAGER_V9_SQL)
      const names = new Set(
        historical
          .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
          .all()
          .map((row) => String(row.name)),
      )
      for (const row of db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()) {
        const name = String(row.name)
        if (!names.has(name)) db.exec(`DROP TABLE "${name.replaceAll('"', '""')}"`)
      }
    } finally {
      historical.close()
    }
    db.exec(
      "DROP TABLE manager_reset_requests; DROP TABLE manager_resets; DROP TABLE manager_history; DROP TABLE issues; DROP TABLE issue_comments; DROP TABLE issue_notifications; DROP TABLE issue_idempotency; DROP TABLE issue_meta; DROP TABLE issue_history; DELETE FROM counters WHERE kind='issue'; PRAGMA user_version=6",
    )
    db.close()
    second = rig({ pi: env.pi }, {}, { stateDir: env.stateDir })
    const after = second.device.managers.store
    assert.equal(
      after.db.prepare('PRAGMA user_version').get()?.user_version,
      MANAGER_SCHEMA_VERSION,
    )
    // D/R 原样保留；旧事项 I-1 迁成待办（第二版迁移的既定改写）
    const notTodo = (list: { id: string }[]) => list.filter((one) => !one.id.startsWith('I-'))
    assert.deepEqual(notTodo(after.objects(managerId)), notTodo(before.objects))
    const todo = after.object(managerId, 'I-1') as unknown as Record<string, unknown>
    assert.equal(todo.state, 'open')
    assert.equal(todo.title, 'I')
    assert.equal('status' in todo, false)
    assert.deepEqual(after.questions(managerId), before.questions)
    assert.deepEqual(after.publishedReports(managerId), before.reports)
    assert.deepEqual(after.relations(managerId), before.relations)
    assert.deepEqual(after.changes(managerId), before.changes)
    assert.equal(after.suggestionReview(managerId, proposal.id)?.state, 'endorsed')
    assert.equal(
      after.db.prepare("SELECT name FROM sqlite_master WHERE name='issue_aliases'").get(),
      undefined,
    )
    const api = second.connect()
    await api.initialize(['harness', 'litchManagerIssues', 'litchManagerIssueDiscussions'])
    const page = (
      await api.call(M.list, {
        managerId,
        kinds: ['ordinary', 'decision', 'request', 'report', 'suggestion'],
        order: 'oldest',
      })
    ).page
    assert.deepEqual(
      new Set(page.entries.map((i: any) => i.id)),
      new Set(['D-1', 'R-1', 'P-1', `S-${proposal.id}`]),
    )
    assert.equal((await api.call(M.read, { managerId, id: 'P-1' })).issue.unread, false)
    assert.equal(
      (await api.call(M.read, { managerId, id: 'D-1' })).issue.discussion.questions[0].answer,
      '旧回答',
    )
    assert.equal(
      (await api.call(M.create, { managerId, title: '新增', body: '', followUp: 'off' })).issue.id,
      'X-1',
    )
  } finally {
    if (second) await second.close()
    else await env.close()
  }
})

test('第二版迁移把受阻原因（含历史里最近一次转为受阻的说明）写进 wait，旧连接的列表不再带 blockedReason', async () => {
  const { env, client, managerId } = await setup()
  let upgraded: ReturnType<typeof rig> | undefined
  try {
    const { store } = env.device.managers
    const seed = async (title: string) =>
      (await client.call(M.create, { managerId, title, body: '旧版描述' })).issue as ManagerIssue
    const change = (before: ManagerIssue, status: ManagerIssue['status'], why: string) => {
      const after = { ...before, status }
      store.recordIssue(managerId, before.id, 'manager', before, after, why)
      return after
    }
    const old = await seed('旧版等待作者')
    const first = change(old, 'blocked', '旧周期在等评审')
    const doing = change(first, 'in_progress', '评审已完成')
    const reason = '等作者补齐验证；周三复查'
    const latest = change(doing, 'blocked', `  ${reason}  `)
    store.saveIssue(managerId, old.id, { ...latest, title: '在等作者补验证' })

    const noReason = await seed('没有可恢复的原因')
    const reopened = change(change(noReason, 'blocked', '上一轮等合并'), 'open', '已不等这一项')
    store.saveIssue(managerId, noReason.id, {
      ...change(reopened, 'blocked', '   '),
      blockedReason: '   ',
    })

    const explicit = await seed('旧版已经记录原因')
    store.saveIssue(managerId, explicit.id, {
      ...change(explicit, 'blocked', '不应覆盖记下的原因'),
      blockedReason: '已记原因',
    })
    const active = await seed('已继续处理')
    store.saveIssue(
      managerId,
      active.id,
      change(change(active, 'blocked', '已经过期的原因'), 'in_progress', '恢复处理'),
    )
    const history = store.issueChanges(managerId)
    await env.device.close()
    // 退回第二版之前：去掉第二版的表，版本号减一，重启时跑第二版迁移
    const db = new DatabaseSync(join(env.stateDir, 'manager.sqlite'))
    for (const table of [
      'issue_members',
      'issue_events',
      'issue_state',
      'issue_deliveries',
      'issue_v2_pending',
    ])
      db.exec(`DROP TABLE ${table}`)
    db.exec(`PRAGMA user_version=${MANAGER_SCHEMA_VERSION - 1}`)
    db.close()

    upgraded = rig({ pi: env.pi }, {}, { stateDir: env.stateDir })
    const reopenedStore = upgraded.device.managers.store
    const wait = (id: string) =>
      (reopenedStore.issue(managerId, id) as unknown as { wait?: { what: string } }).wait?.what
    assert.equal(wait(old.id), reason)
    assert.equal(wait(noReason.id), 'Blocked before the upgrade')
    assert.equal(wait(explicit.id), '已记原因')
    assert.equal(wait(active.id), undefined)
    for (const id of [old.id, noReason.id, explicit.id, active.id])
      assert.equal('blockedReason' in (reopenedStore.issue(managerId, id) as object), false)
    const api = upgraded.connect()
    await api.initialize(['harness', 'litchManagerIssues'])
    const { page } = await api.call(M.list, { managerId, kinds: ['ordinary'], order: 'oldest' })
    const heads = new Map((page.entries as ManagerIssueHead[]).map((head) => [head.id, head]))
    assert.ok([...heads.values()].every((head) => !('blockedReason' in head)))
    assert.equal(heads.get(active.id)?.status === 'blocked', false)
    // 迁移只追加，旧审计原样
    assert.deepEqual(reopenedStore.issueChanges(managerId), history)
  } finally {
    if (upgraded) await upgraded.close()
    else await env.close()
  }
})

test('issue 讨论过滤在计数和分页前生效；开启标记持久化且不改变快速动作', async () => {
  const { env, client, managerId } = await setup()
  try {
    // 第二版：决策和报告挂在 X-1 下，先开 issue
    await client.call(M.create, { managerId, title: '议题', body: '' })
    const decisions = Array.from(
      { length: 3 },
      (_, i) =>
        env.device.managers.writer.tool(managerId, 'add', {
          kind: 'decision',
          decision: { title: `决策 ${i}`, background: '' },
          issue: 'X-1',
        }) as any,
    )
    const report = env.device.managers.posts.tool(managerId, 'report', {
      title: '报告',
      body: '报告正文',
      why: '测试',
      issue: 'X-1',
    }).post
    const query = {
      managerId,
      kinds: ['ordinary', 'decision', 'report'],
      discussionsOnly: true,
      order: 'oldest',
      limit: 1,
    }
    assert.equal((await client.call(M.list, query)).page.total, 1)
    const before = (await client.call(M.read, { managerId, id: decisions[0].id })).issue
    const opened = (
      await client.call(M.update, {
        managerId,
        id: before.id,
        revision: before.revision,
        patch: { discussionOpened: true },
        why: '打开讨论',
      })
    ).issue
    assert.equal(opened.discussion.opened, true)
    assert.deepEqual(opened.quick, before.quick)
    assert.equal(opened.status, before.status)
    assert.equal(
      (env.device.managers.store.issueMeta(managerId, before.id) as any).discussionOpened,
      true,
    )
    await client.call(M.comment, { managerId, id: decisions[1].id, revision: 1, body: '已有评论' })
    await client.call(M.update, {
      managerId,
      id: report.id,
      revision: report.revision,
      patch: { discussionOpened: true },
      why: '打开讨论',
    })
    assert.equal((await client.call(M.read, { managerId, id: report.id })).issue.status, 'unread')
    const page = (await client.call(M.list, query)).page
    assert.equal(page.total, 4)
    const ids = [page.entries[0].id]
    let cursor = page.nextCursor
    while (cursor) {
      const next = (await client.call(M.list, { ...query, cursor })).page
      ids.push(...next.entries.map((i: any) => i.id))
      cursor = next.nextCursor
    }
    assert.deepEqual(new Set(ids), new Set(['X-1', decisions[0].id, decisions[1].id, report.id]))
    assert.equal((await client.call(M.list, { ...query, discussionsOnly: false })).page.total, 5)
    const denied = await client.fails(M.update, {
      managerId,
      id: opened.id,
      revision: opened.revision,
      patch: { discussionOpened: true, title: '不能绕过快速动作' },
      why: '测试',
    })
    assert.equal(denied.data.litch, 'issueTypeMismatch')
    assert.equal(
      (await client.call(M.read, { managerId, id: opened.id })).issue.title,
      before.title,
    )
  } finally {
    await env.close()
  }
})

test('新设备对未声明讨论子能力的连接不回传标记，并拒绝新字段', async () => {
  const { env, client, managerId } = await setup()
  try {
    const old = env.connect()
    await old.initialize(['harness', 'litchManagerIssues'])
    const created = (await client.call(M.create, { managerId, title: '协商测试', body: '' })).issue
    await client.call(M.update, {
      managerId,
      id: created.id,
      revision: created.revision,
      patch: { discussionOpened: true },
      why: '打开讨论',
    })
    const newReply = (await client.call(M.read, { managerId, id: created.id })).issue
    const oldReply = (await old.call(M.read, { managerId, id: created.id })).issue
    assert.equal(newReply.discussion.opened, true)
    assert.equal('opened' in oldReply.discussion, false)
    assert.equal((await old.call(M.list, { managerId, order: 'newest' })).page.total, 1)
    assert.equal(
      (await old.fails(M.list, { managerId, order: 'newest', discussionsOnly: true })).data.litch,
      'extensionRequired',
    )
    assert.equal(
      (
        await old.fails(M.update, {
          managerId,
          id: created.id,
          revision: newReply.revision,
          patch: { discussionOpened: true },
          why: '未声明',
        })
      ).data.litch,
      'extensionRequired',
    )
  } finally {
    await env.close()
  }
})

test('报告上的用户评论插话或唤醒一次；关跟进不起作用，经理评论不唤醒', async () => {
  const { env, client, managerId, threadId } = await setup()
  try {
    const { posts, issues, store } = env.device.managers
    const post = posts.tool(managerId, 'report', {
      title: '星云验收报告',
      body: '隔离报告正文',
      why: '记录验收',
      newIssue: { title: '星云验收' },
    }).post
    const read = () => issues.get(managerId, post.id)
    const deliveries = () =>
      env.pi.seen.filter(
        (frame) =>
          ['turn/start', 'turn/steer'].includes(frame.method) &&
          JSON.stringify(frame.params).includes('星云报告评论'),
      )
    assert.equal(read().followUp.state, 'on')
    const currentTurn = env.pi.current(threadId)!.id
    const comment = {
      managerId,
      id: post.id,
      revision: read().revision,
      body: '星云报告评论：请核对验收',
      idempotencyKey: 'nebula-report-running',
    }
    await client.call(M.comment, comment)
    await env.device.managers.settleDeliveries(managerId)
    assert.equal(deliveries().length, 1)
    assert.equal(deliveries()[0]!.method, 'turn/steer')
    assert.equal(env.pi.current(threadId)!.id, currentTurn)
    await client.call(M.comment, comment)
    await env.device.managers.settleDeliveries(managerId)
    assert.equal(deliveries().length, 1, '幂等重试不重复插话')
    posts.read(managerId, post.id, post.revision)
    assert.equal(read().followUp.state, 'on', '已阅报告仍默认跟进')

    env.pi.end(threadId, 'completed', '完成')
    await until(() => !env.device.sessionTree.isActive(threadId), '报告评论前经理空闲')
    await client.call(M.comment, {
      ...comment,
      body: '星云报告评论：空闲时继续核对',
      idempotencyKey: 'nebula-report-idle',
    })
    await until(() => env.pi.running(threadId), '报告评论唤醒经理')
    await env.device.managers.settleDeliveries(managerId)
    assert.equal(deliveries().length, 2)
    assert.equal(deliveries()[1]!.method, 'turn/start')
    assert.equal(store.deliveries(managerId).length, 0)
    assert.equal(read().unread, false, '用户评论保留报告已阅状态')

    // 跟进开关已移除：关跟进照收不起作用，之后的用户评论照样唤醒经理
    const paused = (
      await client.call(M.follow, {
        managerId,
        id: post.id,
        revision: read().revision,
        state: 'off',
      })
    ).issue
    assert.equal(paused.followUp.state, 'on')
    await env.device.managers.settleDeliveries(managerId)
    env.pi.end(threadId, 'completed', '完成')
    await until(() => !env.device.sessionTree.isActive(threadId), '关跟进后经理空闲')
    const saved = (
      await client.call(M.comment, {
        ...comment,
        revision: paused.revision,
        body: '星云报告评论：关了跟进也送达',
        idempotencyKey: 'nebula-report-paused',
      })
    ).issue
    assert.equal(saved.discussion.comments.length, 3)
    await until(() => env.pi.running(threadId), '关跟进后的评论仍唤醒经理')
    await env.device.managers.settleDeliveries(managerId)
    assert.equal(deliveries().length, 3)
    env.pi.end(threadId, 'completed', '完成')
    await until(() => !env.device.sessionTree.isActive(threadId), '再次空闲')
    const calls = env.pi.seen.length
    issues.call(
      M.comment,
      {
        managerId,
        id: post.id,
        revision: saved.revision,
        body: '经理记录核对结果',
        why: '记录',
      },
      'manager',
    )
    await env.device.managers.settleDeliveries(managerId)
    assert.equal(env.pi.running(threadId), false, '经理评论不唤醒自己')
    assert.equal(env.pi.seen.length, calls)
    assert.equal(store.deliveries(managerId).length, 0)
  } finally {
    await env.close()
  }
})

test('跟进状态按类型推导、不再有显式开关：待答决策与报告、请求、建议跟进，已处理决策不跟进；开关请求照收不起作用', async () => {
  const { env, client, managerId, threadId } = await setup()
  let second: ReturnType<typeof rig> | undefined
  try {
    const { store, writer, posts, issues } = env.device.managers
    const ordinary = (
      await client.call(M.create, {
        managerId,
        title: '星云普通议题',
        body: '',
        followUp: 'off',
      })
    ).issue
    // 第二版：未结束的 X-n 总是跟进，旧参数照收不起作用
    assert.equal(ordinary.followUp.state, 'on')
    writer.tool(managerId, 'add', {
      kind: 'decision',
      decision: { title: '星云决策', background: '' },
      issue: ordinary.id,
    })
    writer.tool(managerId, 'add', {
      kind: 'request',
      request: { title: '星云请求', description: '' },
      revision: 0,
      why: '请求',
      issue: ordinary.id,
    })
    const report = posts.tool(managerId, 'report', {
      title: '星云报告',
      body: '报告正文',
      why: '汇报',
      issue: ordinary.id,
    }).post
    const proposal = env.device.sessionTree.propose({
      threadId,
      title: '星云建议',
      background: '后续任务',
      prompt: '核对验收',
      kind: 'fresh',
      harness: 'pi',
      model: null,
      cwd: env.stateDir,
      wakeParent: false,
    })
    const suggestionId = `S-${proposal.id}`
    for (const status of ['open', 'answered', 'ignored', 'expired', 'withdrawn'] as const) {
      const decision = store.object(managerId, 'D-1')!
      store.saveObject(managerId, { ...decision, status } as typeof decision)
      assert.equal(
        issues.get(managerId, 'D-1').followUp.state,
        status === 'open' ? 'on' : 'off',
        status,
      )
      if (status !== 'open') {
        await env.device.managers.settleDeliveries(managerId)
        const sent = env.pi.seen.length
        await client.call(M.comment, {
          managerId,
          id: 'D-1',
          revision: issues.get(managerId, 'D-1').revision,
          body: `已处理决策的评论 ${status}`,
        })
        await env.device.managers.settleDeliveries(managerId)
        assert.equal(env.pi.seen.length, sent, '已处理决策评论不插话或唤醒')
      }
    }
    for (const id of ['R-1', report.id, suggestionId]) {
      assert.equal(issues.get(managerId, id).followUp.state, 'on', id)
      assert.equal(store.issueMeta(managerId, id), null)
    }
    posts.read(managerId, report.id, report.revision)
    assert.equal(issues.get(managerId, report.id).followUp.state, 'on', '已阅报告仍跟进')
    const page = (followUp: 'on' | 'off') =>
      issues.list(managerId, {
        managerId,
        kinds: ['ordinary', 'decision', 'suggestion', 'request', 'report'],
        followUp,
        order: 'newest',
      })
    assert.equal(page('on').total, 4)
    assert.deepEqual(
      page('off').entries.map((one) => one.id),
      ['D-1'],
    )
    // 用户关跟进：照收，不写 meta、不改版本、回读仍是 on
    const before = issues.get(managerId, report.id)
    const paused = (
      await client.call(M.follow, {
        managerId,
        id: report.id,
        revision: before.revision,
        state: 'off',
      })
    ).issue
    assert.equal(paused.followUp.state, 'on')
    assert.equal(paused.revision, before.revision)
    assert.equal(store.issueMeta(managerId, report.id), null)
    assert.equal(page('on').total, 4)
    // 经理关跟进：明确报错并给出新规则
    assert.throws(
      () =>
        issues.call(
          M.follow,
          { managerId, id: report.id, revision: before.revision, state: 'off', why: '暂不跟进' },
          'manager',
        ),
      /Follow-up was removed/,
    )
    await env.device.close()
    second = rig({ pi: env.pi }, {}, { stateDir: env.stateDir })
    assert.equal(second.device.managers.issues.get(managerId, report.id).followUp.state, 'on')
    assert.equal(second.device.managers.issues.get(managerId, ordinary.id).followUp.state, 'on')
  } finally {
    if (second) await second.close()
    else await env.close()
  }
})

test('忽略待审核建议后 issue 进行中筛选移除，详情与分页计数保持一致', async () => {
  const { env, managerId, threadId } = await setup()
  try {
    const client = env.connect()
    await client.initialize(['harness', 'sessionTree', 'litchManager', 'litchManagerIssues'])
    const source = await startChild(
      env.device.sessionTree,
      threadId,
      {
        title: '星云工作线',
        prompt: '隔离验证',
        kind: 'fresh',
        worktree: false,
        wakeParent: false,
      },
      'user',
    )
    const proposal = env.device.sessionTree.propose({
      threadId: source.threadId,
      title: '待审核建议',
      background: '隔离背景',
      prompt: '隔离任务',
      kind: 'fresh',
      harness: 'pi',
      model: null,
      cwd: env.stateDir,
      wakeParent: false,
    })
    const query = { managerId, kinds: ['suggestion'], statuses: ['pending'] }
    const before = (await client.call(M.list, query)).page
    assert.equal(before.total, 1)
    assert.equal(before.entries[0].id, `S-${proposal.id}`)
    await client.call(SESSION_TREE_METHOD.proposalDismiss, { proposalId: proposal.id })
    const after = (await client.call(M.list, query)).page
    assert.equal(after.total, 0)
    assert.equal(after.entries.length, 0)
    const dropped = (await client.call(M.list, { ...query, statuses: ['dismissed'] })).page
    assert.equal(dropped.total, 1)
    assert.equal(dropped.entries[0].id, `S-${proposal.id}`)
    assert.equal(
      (await client.call(M.read, { managerId, id: `S-${proposal.id}` })).issue.status,
      'dismissed',
    )
    assert.equal(env.device.managers.paging.summary(managerId).counts.suggestion.dismissed, 1)
  } finally {
    await env.close()
  }
})
