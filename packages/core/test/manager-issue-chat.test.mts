import assert from 'node:assert/strict'
import test from 'node:test'
import type { ManagerIssueEvent } from '../../protocol/src/manager-issue-v2.mjs'
import { managerIssueV2Samples } from '../../protocol/src/manager-issue-v2-samples.mjs'
import { createMockCore } from '../src/mock/mock-core.mjs'
import { sampleIssueChat, ISSUE_CHAT_SAMPLE as scene } from '../src/mock/sample-issue-v2.mjs'
import type { SessionView } from '../src/model.mjs'
import type { ManagerBoardTopicView } from '../src/model-manager.mjs'
import type { ManagerChatMarksView } from '../src/model-manager-issue-v2.mjs'
import {
  managerChatMarksByItem,
  mergeManagerIssueTimeline,
  projectManagerIssueDiscussion,
  resolveManagerChatMessage,
} from '../src/projection/manager-issue-chat.mjs'
import { projectIssueTimeline } from '../src/projection/manager-issue-v2.mjs'
import {
  expandManagerIssueDiscussion,
  foldManagerIssueTimeline,
} from '../src/projection/manager-issue-v2-rows.mjs'
import { fakeClock } from './helpers.mjs'

const samples = managerIssueV2Samples.chat.timeline
const discussionEvent = samples.entries.find((event) => event.kind === 'item_discussed')!
const wordsEvent = samples.entries.find((event) => event.kind === 'user_words')!

test('折叠只合并连续的同一条目；展开只高亮 entryId 和 role 同时命中的行', () => {
  const sample = sampleIssueChat(1_800_000_000, 'zh-CN')
  const discussion = projectManagerIssueDiscussion(
    sample.questions['D-40'],
    sample.comments['D-40'],
  )
  const event = (seq: number, row: (typeof discussion)[number], id = 'D-40' as const) => ({
    ...discussionEvent,
    seq,
    at: row.at,
    body: { ...discussionEvent.body, id, entryId: row.entryId, role: row.role },
  })
  const [before, comment, question, answer, distilled] = discussion
  const rows = foldManagerIssueTimeline([
    event(7, distilled!),
    event(6, answer!),
    event(5, question!),
    wordsEvent,
    event(4, comment!),
    { ...event(3, comment!), body: { ...event(3, comment!).body, id: 'D-41' } },
    event(2, before!),
  ])
  assert.deepEqual(
    rows.map(({ kind }) => kind),
    ['discussion', 'event', 'event', 'event', 'event'],
  )
  const fold = rows[0]
  assert.ok(fold?.kind === 'discussion')
  assert.deepEqual([fold.objectId, fold.count, fold.first.seq, fold.last.seq], ['D-40', 3, 7, 5])
  const expanded = expandManagerIssueDiscussion(discussion, fold.events)
  assert.deepEqual(expanded.earlier, [before, comment])
  assert.deepEqual(
    expanded.entries.map(({ entry, highlighted }) => [entry.role, highlighted]),
    [
      ['question', true],
      ['answer', true],
      ['distilled', true],
    ],
  )
  const onlyAnswer = expandManagerIssueDiscussion(discussion, [event(6, answer!)])
  assert.deepEqual(onlyAnswer.earlier, [before, comment, question])
  assert.deepEqual(
    onlyAnswer.entries.map(({ highlighted }) => highlighted),
    [true, false],
  )
})

test('时间线按 at 再按 seq 合页；回填不跳到顶部，保留页游标与逐条讨论数', () => {
  const page = projectIssueTimeline(samples)
  const [newer, discussed, words] = page.entries
  assert.ok(newer && discussed && words?.kind === 'user_words')
  assert.equal(words.body.messages[0]?.at, wordsEvent.body.messages[0]!.at * 1000)
  assert.equal(page.nextCursor, samples.nextCursor)

  const older = { ...newer, seq: 30, at: words.at - 1 } as ManagerIssueEvent
  const deeper = mergeManagerIssueTimeline(
    page,
    {
      entries: [words, older],
      nextCursor: 'opaque-tail',
      discussions: { 'D-41': 2 },
    },
    true,
    true,
  )
  assert.deepEqual(
    deeper.entries.map(({ seq }) => seq),
    [newer.seq, discussed.seq, words.seq, 30],
  )
  assert.deepEqual(deeper.discussions, { 'D-40': 1, 'D-41': 2 })
  const backdated = { ...words, seq: 999 }
  const refreshed = mergeManagerIssueTimeline(
    deeper,
    {
      entries: [newer, backdated, discussed, words],
      nextCursor: 'opaque-new-head',
      discussions: { 'D-40': 3 },
    },
    false,
    true,
  )
  assert.deepEqual(
    refreshed.entries.map(({ seq }) => seq),
    [newer.seq, 999, discussed.seq, words.seq, 30],
  )
  assert.deepEqual(refreshed.discussions, { 'D-40': 3, 'D-41': 2 })
  assert.equal(refreshed.nextCursor, 'opaque-tail')
})

test('共享模拟场景走通时间线、已作答的讨论、真实气泡匹配和不存在的原文', async () => {
  const { clock } = fakeClock(1_800_000_000_000)
  const core = createMockCore({ clock, managerIssueV2: true })
  const { managerId, threadId, deviceId } = scene
  const controller = new AbortController()
  const track = <T,>(topic: Parameters<typeof core.subscribe>[0]) => {
    let current: T
    const stop = core.subscribe(topic, {
      snapshot: (value) => {
        current = value as T
      },
      delta: (ops) => {
        current = (ops.at(-1) as { view: T }).view
      },
      error: (error) => {
        throw error
      },
    })
    return { value: () => current, stop }
  }
  const board = track<ManagerBoardTopicView>({ kind: 'managerBoard', deviceId, managerId })
  const marks = track<ManagerChatMarksView>({
    kind: 'managerChatMarks',
    deviceId,
    managerId,
    threadId,
  })
  const session = track<SessionView>({ kind: 'session', deviceId, sessionId: threadId })
  const run = (name: string, p: Record<string, unknown>) =>
    core.command(name as never, { deviceId, managerId, ...p } as never, controller.signal)
  try {
    await run('managers.issue.timeline', { id: scene.issue, filter: 'all' })
    await run('managers.issue.timeline', { id: scene.issue, filter: 'talk' })
    const { all, talk } = board.value().issuesV2!.timelines[scene.issue]!
    assert.equal(all?.discussions?.[scene.resolvedDiscussion], 1)
    const related = all?.entries.find(
      (e) => e.kind === 'item_resolved' && e.body.id === scene.resolvedDiscussion,
    )
    assert.deepEqual(related?.via, { related: 'X-15' })
    assert.ok(talk?.entries.some(({ kind }) => kind === 'item_discussed'))
    const words = talk?.entries.find((e) => e.kind === 'user_words')
    assert.ok(words)
    const [current, old] = words.body.messages
    const liveView = session.value()
    const index = managerChatMarksByItem(liveView, marks.value().entries)
    const where = resolveManagerChatMessage(liveView, current!)
    assert.ok(where)
    assert.deepEqual(
      index.get(where.itemId)?.targets.map(({ id }) => id),
      ['X-12', 'D-40'],
    )
    assert.equal(index.get('issue-chat-U-30-user')?.targets[0]?.id, scene.marksIssue)
    assert.equal(index.get('issue-chat-U-32-user')?.targets[0]?.id, scene.foldedDiscussion)
    assert.equal(resolveManagerChatMessage(liveView, old!), null)
    assert.deepEqual(
      await run('managers.chat.original', { threadId: old!.threadId, id: old!.id }),
      {
        text: '首页太远了。',
        attachments: 0,
      },
    )
    assert.equal(await run('managers.chat.original', { threadId, id: old!.id }), null)
    await run('managers.issue.discussion', { id: scene.foldedDiscussion })
    await run('managers.issue.discussion', { id: scene.resolvedDiscussion })
    const discussions = board.value().issuesV2!.discussions
    assert.equal(discussions[scene.foldedDiscussion]?.length, 5)
    assert.equal(discussions[scene.resolvedDiscussion]?.[0]?.role, 'comment')
  } finally {
    session.stop()
    marks.stop()
    board.stop()
  }
})
