import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
} from '../../protocol/src/manager.mjs'
import {
  MANAGER_ISSUE_CHAT_METHOD as CHAT,
  MANAGER_ISSUE_CHAT_NOTIFICATION,
} from '../../protocol/src/manager-issue-chat.mjs'
import {
  type ManagerIssueTimelinePage,
  MANAGER_ISSUE_V2_METHOD as V2,
} from '../../protocol/src/manager-issue-v2.mjs'
import {
  MANAGER_ISSUE_METHOD as ISSUE,
  MANAGER_ISSUE_NOTIFICATION,
} from '../../protocol/src/manager-issues.mjs'
import { MANAGER_POST_METHOD as POST } from '../../protocol/src/manager-posts.mjs'
import { formatSessionEvent } from '../../protocol/src/session-tree.mjs'
import { ExternalStore } from '../src/external-store.mjs'
import { managerNow } from '../src/manager-store.mjs'
import { managerToolSummary } from '../src/manager-summary.mjs'
import { got, text, treeRig, until } from './tree-kit.mjs'

const V2_CLIENT = ['harness', 'litchManager', 'litchManagerIssues', 'litchManagerIssueV2']
const CHAT_CLIENT = [...V2_CLIENT, 'litchManagerIssueChat']
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

async function setup(t: TestContext) {
  const env = treeRig()
  t.after(() => env.close())
  env.pi.declaration = {
    extensions: ['clientTools'],
    features: { ephemeralFork: true, managerQuestions: true },
  }
  const client = env.connect()
  await client.initialize(CHAT_CLIENT)
  const legacy = env.connect()
  await legacy.initialize(V2_CLIENT)
  let n = 0
  const startManager = async () => {
    const { manager, threadId } = await client.call(MANAGER_METHOD.create, {
      cwd: env.stateDir,
      harness: 'pi',
      model: null,
      effort: null,
      name: `经理 ${++n}`,
      scope: '',
      rules: '',
      template: 'blank',
      firstTask: '',
      dispatch: MANAGER_DEFAULT_DISPATCH,
      contact: MANAGER_DEFAULT_CONTACT,
    })
    await until(() => env.pi.running(threadId), '经理启动')
    env.pi.end(threadId, 'completed', '首轮完成')
    await until(() => !env.device.sessionTree.isActive(threadId), '经理闲置')
    return { managerId: String(manager.id), threadId: String(threadId) }
  }
  const { managerId, threadId } = await startManager()
  const device = env.device.managers
  const chat = device.issues.chat
  let callId = 0
  const call = (tool: string, args: unknown, turnId = 'delivery') => ({
    harness: 'pi',
    threadId,
    turnId,
    callId: `chat-${++callId}`,
    namespace: 'litch_manager',
    tool,
    arguments: args,
  })
  const tool = async (name: string, args: unknown) => {
    const result = await device.tool(call(name, args))
    const item = result.contentItems[0]
    assert.ok(item?.type === 'inputText' && result.success, JSON.stringify(result))
    return JSON.parse(item.text)
  }
  const timeline = (
    id: string,
    args: Record<string, unknown> = {},
  ): Promise<ManagerIssueTimelinePage> => client.call(V2.timeline, { managerId, id, ...args })
  return {
    env,
    client,
    legacy,
    managerId,
    threadId,
    device,
    chat,
    call,
    tool,
    timeline,
    startManager,
  }
}

test('条目讨论：经理追问、主动及直接答复、临时问答和公开评论各记引用；修改不重记', async (t) => {
  const { env, client, legacy, managerId, threadId, device, chat, call, tool, timeline } =
    await setup(t)
  const { issue } = await tool('issue_create', { title: '归属' })
  const { issue: other } = await tool('issue_create', { title: '相关' })
  const { id } = await tool('add', {
    kind: 'decision',
    issue: issue.id,
    relatedIssues: [other.id],
    decision: {
      title: '一个选择',
      background: '',
      options: [{ id: 'a', label: '是', description: '' }],
    },
  })
  const { post } = await client.call(POST.question, {
    managerId,
    id,
    revision: 1,
    question: '为什么要做？',
    mode: 'manager',
  })
  const questionId = post.discussion.messages[0].id
  await tool('post_reply', { id, revision: 1, questionId, text: '因为要跟进', why: '回答' })
  await tool('post_reply', { id, revision: 1, text: '主动补充', why: '补充' })
  const revision = device.posts.current(managerId, id).revision
  await client.call(MANAGER_METHOD.questionAsk, {
    managerId,
    decisionId: id,
    revision,
    question: '临时追问',
  })
  await until(() => {
    const q = device.store.question(managerId, id)
    return Boolean(q?.threadId && env.pi.running(q.threadId))
  }, '临时回合 started')
  const questionThread = device.store.question(managerId, id)?.threadId
  assert.ok(questionThread)
  env.pi.end(questionThread, 'completed', '临时答复')
  await until(
    () => device.store.question(managerId, id)?.discussion.messages.at(-1)?.status === 'completed',
    '临时回合完成',
  )
  const beforeComment = (await client.call(ISSUE.read, { managerId, id })).issue
  await client.call(ISSUE.comment, {
    managerId,
    id,
    revision: beforeComment.revision,
    body: '公开评论',
  })
  const postWithComment = (await client.call(ISSUE.read, { managerId, id })).issue
  const comment = postWithComment.discussion.comments[0]
  await client.call(ISSUE.comment, {
    managerId,
    id,
    revision: postWithComment.revision,
    body: '修改后的评论',
    commentId: comment.id,
    commentRevision: comment.revision,
  })
  const original = chat.input(threadId, { input: text('也记在决策上') })
  assert.ok(original)
  original('add-to-decision')
  chat.tool(
    managerId,
    call('chat_distill', { target: id, text: '也记在决策上' }, 'add-to-decision'),
  )
  const page = await timeline(issue.id, { filter: 'talk' })
  const discussions = page.entries.filter((entry) => entry.kind === 'item_discussed').reverse()
  assert.deepEqual(
    discussions.map(({ body, actor }) => [body.role, actor.kind]),
    [
      ['question', 'user'],
      ['answer', 'manager'],
      ['answer', 'manager'],
      ['question', 'user'],
      ['answer', 'question'],
      ['comment', 'user'],
      ['distilled', 'user'],
    ],
  )
  assert.ok(
    discussions.every(
      (event) => Object.keys(event.body).sort().join(',') === 'entryId,id,kind,role,title',
    ),
  )
  assert.equal(page.discussions?.[id as `D-${number}`], 7)
  const related = await timeline(other.id, { filter: 'talk' })
  assert.ok(
    related.entries
      .filter((event) => event.kind === 'item_discussed')
      .every((event) => event.via && 'related' in event.via && event.via.related === issue.id),
  )
  assert.equal(device.issueIndex.heads(managerId, [issue.id])[0]?.userInvolved, true)
  assert.equal(device.issueIndex.heads(managerId, [other.id])[0]?.userInvolved, false)
  const old = await legacy.call(V2.timeline, { managerId, id: issue.id, filter: 'talk' })
  assert.equal(
    old.entries.some((entry: { kind: string }) => entry.kind === 'item_discussed'),
    false,
  )
  assert.equal('discussions' in old, false)
  const oldPost = (await legacy.call(ISSUE.read, { managerId, id })).issue
  const last = oldPost.discussion.questions.at(-1)
  assert.deepEqual(
    { mode: last.mode, answer: last.answer, messages: last.messages },
    { mode: 'manager', answer: ' ', messages: undefined },
  )
  const oldDetail = await legacy.call(ISSUE.read, { managerId, id: issue.id })
  assert.equal(
    oldDetail.contents.timeline.entries.some(
      (event: { kind: string }) => event.kind === 'item_discussed',
    ),
    false,
  )
  assert.equal(oldDetail.issue.latest.kind, 'item_created')
})

test('只记录已承认的客户端输入，快回合与插话在收尾前入账；提醒、会话间消息与被拒插话不入账', async (t) => {
  const { env, client, managerId, threadId, device, chat, call, startManager } = await setup(t)
  const seen: { turn: string; pending: string[] }[] = []
  const tree = env.device.sessionTree
  const turnEvent = tree.turnEvent.bind(tree)
  // 设备收尾模块与本线并行；这里在公共回合入口验证它调用的登记和延迟接口。
  tree.turnEvent = (harness, method, params) => {
    if (method === 'turn/started') chat.observeInput(method, params)
    const deliver = () => {
      if (method === 'turn/completed' && params.threadId === threadId) {
        const id = String((params.turn as { id: unknown }).id)
        seen.push({ turn: id, pending: chat.unrouted(threadId, id).map((one) => one.id) })
      }
      turnEvent(harness, method, params)
    }
    if (
      method === 'turn/completed' &&
      params.threadId === threadId &&
      chat.deferCompletion(threadId, String((params.turn as { id: unknown }).id), deliver)
    )
      return
    deliver()
  }
  const start = env.pi.handlers['turn/start']
  assert.ok(start)
  env.pi.handlers['turn/start'] = (params, connection) => {
    const result = start(params, connection)
    if (params.clientUserMessageId === 'fast') env.pi.end(threadId, 'completed', '立即完成')
    return result
  }
  const fast = await client.call('turn/start', {
    threadId,
    input: text('首条'),
    clientUserMessageId: 'fast',
  })
  await until(() => seen.some((event) => event.turn === fast.turn.id), '处理快回合的结束通知')
  assert.deepEqual(seen.find((event) => event.turn === fast.turn.id)?.pending, ['U-1'])
  chat.markReminded(threadId, ['U-1'])
  assert.deepEqual(chat.unrouted(threadId, fast.turn.id), [])

  const second = await client.call('turn/start', { threadId, input: text('第二条') })
  const expectedTurnId = second.turn.id
  await assert.rejects(
    client.call('turn/steer', { threadId, expectedTurnId: 'wrong', input: text('被拒') }),
  )
  const steer = env.pi.handlers['turn/steer']
  assert.ok(steer)
  env.pi.handlers['turn/steer'] = (params, connection) => {
    const result = steer(params, connection)
    if (params.clientUserMessageId === 'steer') env.pi.end(threadId, 'completed', '插话之后结束')
    return result
  }
  await client.call('turn/steer', {
    threadId,
    expectedTurnId,
    input: text('插话'),
    clientUserMessageId: 'steer',
  })
  await until(() => seen.some((event) => event.turn === expectedTurnId), '处理插话回合的结束通知')
  assert.deepEqual(seen.find((event) => event.turn === expectedTurnId)?.pending, ['U-2', 'U-3'])
  assert.deepEqual(chat.unrouted(threadId, fast.turn.id), [])
  assert.equal((await client.call(CHAT.original, { managerId, threadId, id: 'U-3' })).text, '插话')

  assert.equal(chat.input(threadId, { input: [{ ...text('会话间消息')[0], litchPeer: {} }] }), null)
  assert.equal(
    chat.input(threadId, { input: text(formatSessionEvent({ kind: 'remind', notes: [] })) }),
    null,
  )
  const peer = env.pi.selfTurn(threadId)
  env.pi.notify('item/completed', {
    threadId,
    turnId: peer.id,
    item: { id: 'peer', type: 'userMessage', content: text('其他会话'), litchPeer: {} },
  })
  env.pi.end(threadId)
  await until(() => !env.device.sessionTree.isActive(threadId), '会话间事件结束')
  assert.equal(chat.pending(managerId).count, 3)

  assert.throws(
    () => chat.tool(managerId, call('chat_distill', { target: 'X-1', text: '投递' })),
    /no messages the user typed in this turn.*U-3/s,
  )
  const another = await startManager()
  assert.throws(
    () =>
      chat.tool(another.managerId, {
        ...call('chat_skip', { messages: ['U-3'], reason: '无关' }),
        threadId: another.threadId,
      }),
    /U-3 is not a message/,
  )
  assert.equal(
    await client.call(CHAT.original, { managerId, threadId: another.threadId, id: 'U-1' }),
    null,
  )
  assert.equal(managerToolSummary(device, managerId, false).chatPending?.count, 3)
})

test('归纳按原时间插入；旧于或同秒不使现状过时，较晚才使现状过时', async (t) => {
  const { client, legacy, managerId, threadId, device, chat, call, tool, timeline } = await setup(t)
  const { issue } = await tool('issue_create', { title: '通知声', summary: '现状' })
  const summary = device.issueWrites.body(managerId, issue.id)?.summary
  assert.ok(summary)
  const db = device.store.db
  const started = db.prepare(
    'UPDATE manager_chat_messages SET at=? WHERE manager_id=? AND turn_id=?',
  )
  for (const offset of [-1, 0, 1]) {
    const turnId = `chat-${offset}`
    const send = chat.input(threadId, {
      input: text(`第 ${offset} 条`),
      clientUserMessageId: turnId,
    })
    assert.ok(send)
    send(turnId)
    started.run((summary.at + offset) * 1_000, managerId, turnId)
  }
  const skip = chat.tool(managerId, call('chat_skip', { messages: ['U-1'], reason: '可留可不留' }))
  assert.deepEqual(skip, { skipped: ['U-1'] })
  await tick()
  const beforeChanges = got(client, MANAGER_ISSUE_NOTIFICATION.changed).length
  const legacyBefore = got(legacy, MANAGER_ISSUE_CHAT_NOTIFICATION.changed).length
  for (const offset of [-1, 0, 1]) {
    chat.tool(
      managerId,
      call('chat_distill', { target: issue.id, text: `用户说 ${offset}` }, `chat-${offset}`),
    )
    assert.equal(device.issueIndex.row(managerId, issue.id)?.summaryStale, offset === 1 ? 1 : 0)
    if (offset === -1) {
      await tick()
      assert.ok(
        got(client, MANAGER_ISSUE_NOTIFICATION.changed)
          .slice(beforeChanges)
          .some((notice) => notice.issueId === issue.id && notice.head.latest.kind === 'summary'),
      )
    }
  }
  const page = await timeline(issue.id, { filter: 'talk', limit: 2 })
  assert.deepEqual(
    page.entries.map(({ kind, at }) => [kind, at]),
    [
      ['user_words', summary.at + 1],
      ['user_words', summary.at],
    ],
  )
  assert.ok(page.nextCursor)
  assert.ok(Array.isArray(JSON.parse(page.nextCursor)))
  const rest = await timeline(issue.id, { filter: 'talk', limit: 10, cursor: page.nextCursor })
  assert.deepEqual(
    rest.entries.filter((event) => event.kind === 'user_words').map((event) => event.at),
    [summary.at - 1],
  )
  await assert.rejects(timeline(issue.id, { cursor: '2' }))
  await assert.rejects(
    legacy.call(V2.timeline, { managerId, id: issue.id, cursor: page.nextCursor }),
  )
  const detail = await client.call(ISSUE.read, { managerId, id: issue.id })
  assert.deepEqual(
    detail.contents.staleBy.map((event: { at: number }) => event.at),
    [summary.at + 1],
  )
  const marks = await client.call(CHAT.marks, { managerId, threadId })
  assert.equal(marks.entries.length, 3)
  assert.equal(marks.entries[2].targets[0].id, issue.id)
  assert.equal(marks.entries[2].clientMessageId, 'chat--1')
  await assert.rejects(legacy.call(CHAT.marks, { managerId, threadId }))
  assert.ok(
    got(client, MANAGER_ISSUE_CHAT_NOTIFICATION.changed).some((notice) =>
      notice.ids.includes('U-1'),
    ),
  )
  assert.equal(got(legacy, MANAGER_ISSUE_CHAT_NOTIFICATION.changed).length, legacyBefore)
  const previousCount = db
    .prepare('SELECT count(*) AS n FROM deliveries WHERE manager_id=?')
    .get(managerId)?.n
  const { issue: moved } = await tool('issue_create', { title: '合并去处' })
  await tool('issue_merge', { from: issue.id, into: moved.id, why: '相关内容合并' })
  const result = chat.tool(
    managerId,
    call('chat_distill', { target: issue.id, text: '同一句再归纳', messages: ['U-1'] }),
  )
  assert.deepEqual(
    result && typeof result === 'object' && 'target' in result ? result.target : null,
    { id: moved.id, title: '合并去处' },
  )
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM deliveries WHERE manager_id=?').get(managerId)?.n,
    previousCount,
  )
  await tool('issue_close', { id: moved.id, outcome: 'done', reason: '完成' })
  assert.throws(
    () =>
      chat.tool(
        managerId,
        call('chat_distill', { target: issue.id, text: '结束了', messages: ['U-1'] }),
      ),
    /is ended/,
  )
})

test('外部分块：未参与才下沉；等待、作答、评论、新建、归纳和合并正确计数', async (t) => {
  const { client, legacy, managerId, threadId, device, chat, call, tool } = await setup(t)
  const x: Record<string, string> = {}
  for (const title of [
    'waiting',
    'answer',
    'comment',
    'talk',
    'mergeFrom',
    'mergeTo',
    'chat',
    'external',
  ]) {
    const { issue } = await tool('issue_create', { title })
    x[title] = issue.id
  }
  const user = await client.call(ISSUE.create, { managerId, title: 'user' })
  x.user = user.issue.id
  const external = new ExternalStore(device.store)
  external.transaction(() => {
    for (const [index, issueId] of Object.values(x).entries()) {
      external.bindRef({
        provider: 'github',
        kind: 'issue',
        repoId: '51',
        number: String(index + 1),
        url: `https://github.com/example/project/issues/${index + 1}`,
        managerId,
        issueId: issueId as `X-${number}`,
        origin: 'intake',
        createdAt: managerNow(),
      })
    }
  })
  const decision = {
    title: '归属决策',
    background: '',
    options: [{ id: 'a', label: '是', description: '' }],
  }
  const wait = await tool('add', { kind: 'decision', decision, issue: x.waiting })
  const answer = await tool('add', { kind: 'decision', decision, issue: x.answer })
  const talk = await tool('add', {
    kind: 'decision',
    decision,
    issue: x.talk,
    relatedIssues: [x.external],
  })
  const move = await tool('add', { kind: 'decision', decision, issue: x.mergeFrom })
  await client.call(MANAGER_METHOD.decisionIgnore, {
    managerId,
    decisionId: wait.id,
    revision: 1,
    reason: '暂不处理',
  })
  await client.call(MANAGER_METHOD.answersSubmit, {
    managerId,
    answers: [{ decisionId: answer.id, revision: 1, optionId: 'a', text: '' }],
  })
  const commentOn = (await client.call(ISSUE.read, { managerId, id: x.comment })).issue
  await client.call(ISSUE.comment, {
    managerId,
    id: x.comment,
    revision: commentOn.revision,
    body: '我参与了',
  })
  await client.call(POST.question, {
    managerId,
    id: talk.id,
    revision: 1,
    question: '这是讨论',
    mode: 'manager',
  })
  await client.call(POST.question, {
    managerId,
    id: move.id,
    revision: 1,
    question: '移动前讨论',
    mode: 'manager',
  })
  await tool('issue_move', { object: move.id, to: x.comment, why: '移走再合并' })
  await tool('issue_merge', { from: x.mergeFrom, into: x.mergeTo, why: '取并集' })
  const send = chat.input(threadId, { input: text('记录我说的') })
  assert.ok(send)
  send('user')
  chat.tool(managerId, call('chat_distill', { target: x.chat, text: '记录我说的' }, 'user'))
  const query = (given: object, via = client) =>
    via.call(V2.query, { managerId, scope: 'open', ...given })
  const waitingMine = await query({ audience: 'mine', states: ['waiting'] })
  assert.ok(waitingMine.entries.some((entry: { id: string }) => entry.id === x.external))
  await client.call(MANAGER_METHOD.decisionIgnore, {
    managerId,
    decisionId: talk.id,
    revision: 1,
    reason: '讨论结束',
  })
  const externalGroup = await query({ audience: 'external' })
  assert.deepEqual(
    externalGroup.entries.map(({ id }: { id: string }) => id).sort(),
    [x.waiting, x.external].sort(),
  )
  assert.equal(externalGroup.counts.external, 2)
  const activeState = await query({ audience: 'external', states: ['waiting'] })
  assert.equal(activeState.total, 0)
  assert.equal(activeState.counts.external, 2)
  const mine = await query({ audience: 'mine' })
  assert.ok(mine.entries.every(({ userInvolved }: { userInvolved: boolean }) => userInvolved))
  assert.equal(mine.entries.length, 6)
  assert.equal((await query({ audience: 'mine', sources: ['github'] })).entries.length, 8)
  assert.equal((await query({ audience: 'mine', text: 'external' })).entries[0].id, x.external)
  const old = await query({ audience: 'external' }, legacy)
  assert.equal(old.entries.length, 8)
  assert.equal('external' in old.counts, false)
  assert.ok(old.entries.every((entry: object) => !('userInvolved' in entry)))
  device.issueIndex.rebuild(managerId)
  assert.equal(device.issueIndex.row(managerId, String(x.mergeTo))?.userInvolvedAt !== null, true)
})
