import { managerRequestStatus } from '../../../protocol/src/manager.mjs'
import type { ManagerIssueNumber } from '../../../protocol/src/manager-issue-v2.mjs'
import {
  MANAGER_ISSUE_STALE_SECONDS,
  type ManagerIssue,
  type ManagerIssueFollowUpState,
  type ManagerIssueQuery,
  type ManagerIssueWaiting,
  managerIssueHasDiscussion,
} from '../../../protocol/src/manager-issues.mjs'
import { ChannelError } from '../channel/protocol.mjs'
import type { ManagerBoardView } from '../model-manager.mjs'
import { type ManagerIssuesView, managerIssueQueryKey } from '../model-manager-issues.mjs'
import { managerIssuePending } from '../projection/manager-public-issues.mjs'
import { copyValue } from '../value.mjs'

/**
 * 预览里的“下一步在谁”：设备规则（packages/device/src/manager-issue-waiting.mts）的简化版，时间是毫秒。
 * 预览没有真实工作线：关联了会话（且不受阻）的当作线在跑；经理回合、显式标记不模拟。
 */
function mockWaiting(issue: ManagerIssue, now: number): ManagerIssueWaiting | undefined {
  if (issue.kind !== 'ordinary' || !['open', 'in_progress', 'blocked'].includes(issue.status))
    return undefined
  const talk = [
    { by: issue.author.kind, at: issue.createdAt },
    ...issue.discussion.comments.map((one) => ({ by: one.author.kind, at: one.updatedAt })),
  ].reduce((a, b) => (b.at >= a.at ? b : a))
  const since = Math.max(issue.updatedAt, talk.at)
  const line = issue.relations.some((r) => r.from.kind === 'thread' || r.to.kind === 'thread')
  if (issue.status !== 'blocked' && line) return { on: 'agent', why: 'line', since }
  if (issue.followUp.state === 'off') return { on: 'user', why: 'paused', since }
  if (issue.status === 'blocked') return { on: 'agent', why: 'blocked', since }
  if (talk.by === 'user')
    return now - since > MANAGER_ISSUE_STALE_SECONDS * 1000
      ? { on: 'user', why: 'user', stale: true, since }
      : { on: 'agent', why: 'user', since }
  return { on: 'user', why: 'manager', since }
}
const withWaiting = (issue: ManagerIssue, now: number) => {
  const waiting = mockWaiting(issue, now)
  if (waiting) issue.waiting = waiting
  else delete issue.waiting
  return issue
}

/** 预览播种：第一次投影某个经理时调用，返回要加入或同编号覆盖的 issue。 */
export type MockManagerIssueSeed = (
  key: string,
  specials: readonly ManagerIssue[],
) => ManagerIssue[]

/** 第二版设备上条目页卡头的归属；null 是设备没宣告第二版（卡头不带归属） */
export type MockManagerIssueMembership = (
  key: string,
  id: string,
) => {
  issue: ManagerIssueNumber | 'none' | null
  relatedIssues: ManagerIssueNumber[]
  issueTitle: string | null
} | null

export class MockManagerIssues {
  private readonly seed: MockManagerIssueSeed | undefined
  private readonly membership: MockManagerIssueMembership | undefined
  constructor(
    options: { seed?: MockManagerIssueSeed; membership?: MockManagerIssueMembership } = {},
  ) {
    this.seed = options.seed
    this.membership = options.membership
  }
  private readonly records = new Map<string, Map<string, ManagerIssue>>()
  private readonly caches = new Map<string, ManagerIssuesView>()
  private readonly queries = new Map<string, Map<string, ManagerIssueQuery>>()
  private readonly idem = new Map<string, unknown>()
  private readonly followUps = new Map<string, ManagerIssueFollowUpState>()
  private seq = 0
  view(key: string) {
    return this.caches.get(key)
  }
  private data(key: string, board: ManagerBoardView) {
    let records = this.records.get(key)
    const fresh = !records
    if (!records) {
      records = new Map()
      this.records.set(key, records)
    }
    const ordered = [...(board.posts ?? [])].sort(
      (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id, 'en', { numeric: true }),
    )
    const added: ManagerIssue[] = []
    for (const post of ordered) {
      const previous = records.get(post.id)
      const id = post.id
      const decision = board.decisions.find((d) => d.id === post.id)
      const request = board.requests?.find((r) => r.id === post.id)
      const status =
        decision?.status ??
        (request ? managerRequestStatus(request) : undefined) ??
        (post.kind === 'report'
          ? post.unread
            ? 'unread'
            : 'read'
          : String(post.fields.status ?? 'pending'))
      const issue: ManagerIssue = {
        id,
        kind: post.kind,
        title: post.title,
        body: post.body,
        status: status as ManagerIssue['status'],
        stateGroup: 'closed',
        author: { kind: 'manager' },
        revision:
          post.revision +
          (previous ? previous.revision - (previous.quick.revision ?? post.revision) : 0),
        createdAt: post.createdAt,
        updatedAt: post.updatedAt,
        followUp: this.followUps.get(JSON.stringify([key, id])) ?? {
          state:
            post.kind === 'report' || status === 'open' || status === 'endorsed' ? 'on' : 'off',
          changedAt: post.createdAt,
          changedBy: 'manager',
        },
        discussion: {
          opened: previous?.discussion.opened === true,
          comments: previous?.discussion.comments ?? [],
          questions: post.discussion.messages,
          summary: post.discussion.summary,
          legacy: post.discussion,
        },
        relations: (board.relations ?? []).filter(
          (edge) => edge.from.target === id || edge.to.target === id,
        ),
        timeline: previous?.timeline ?? [],
        unread: post.unread ?? false,
        quick: {
          revision: post.revision,
          ...(decision
            ? {
                decision: {
                  options: decision.options,
                  answerable: decision.status === 'open',
                  ignored: decision.status === 'ignored',
                },
              }
            : request
              ? {
                  request: {
                    buttonLabel: request.buttonLabel,
                    deliverable: request.status === 'open',
                  },
                }
              : post.kind === 'report'
                ? { report: { unread: !!post.unread, canMarkRead: !!post.unread } }
                : {
                    suggestion: {
                      proposalId: post.proposalId!,
                      canStart: post.fields.canStart === true,
                      reviewed: post.fields.reviewed === true,
                    },
                  }),
        },
      }
      issue.stateGroup =
        issue.kind === 'report'
          ? (issue.status as 'read' | 'unread')
          : managerIssuePending(issue)
            ? 'pending'
            : 'closed'
      records.set(id, issue)
      if (!previous) added.push(issue)
    }
    // 建议投影可能晚于经理首屏到达；补种新到的特殊条目，不重置已有讨论或 X-n。
    if (this.seed && (fresh || added.length))
      for (const issue of this.seed(key, added))
        if (fresh || issue.kind !== 'ordinary') records.set(issue.id, issue)
    return records
  }
  /** 帖子权威变化后同步已订阅的页与详情；不能只刷新旧看板而留下过时的 issue 状态。 */
  sync(key: string, board: ManagerBoardView) {
    const cache = this.caches.get(key)
    if (!cache) return
    const records = this.data(key, board)
    for (const id of Object.keys(cache.details)) {
      const issue = records.get(id)
      if (issue) cache.details[id] = copyValue(withWaiting(issue, Date.now()))
    }
    for (const [queryKey, query] of this.queries.get(key) ?? [])
      cache.pages[queryKey] = this.cached(key, records, query)
  }
  /** 缓存里的页：加载过更多时保留从头到已加载处的全部条目（与核心缓存的合并结果同形）。 */
  private cached(key: string, records: Map<string, ManagerIssue>, query: ManagerIssueQuery) {
    if (!query.cursor) return this.page(key, records, query)
    const { cursor, ...rest } = query
    return {
      ...this.page(key, records, { ...rest, limit: Number(cursor) + (query.limit ?? 30) }),
      query,
    }
  }
  private refreshCache(key: string, records: Map<string, ManagerIssue>, issue: ManagerIssue) {
    const cache = this.caches.get(key)
    if (!cache) return
    cache.details[issue.id] = copyValue(withWaiting(issue, Date.now()))
    for (const [queryKey, query] of this.queries.get(key) ?? [])
      cache.pages[queryKey] = this.cached(key, records, query)
  }
  /**
   * 预览里模拟经理回复：跟进开着才回（暂停时经理不回），回复标成未读。
   * 由 mock-manager.mts 在用户评论后延时调用；返回是否回了。
   */
  reply(key: string, id: string, body: string, at: number): boolean {
    const records = this.records.get(key)
    const issue = records?.get(id)
    if (!records || !issue || issue.followUp.state !== 'on') return false
    const comment = {
      id: `mock-comment-${++this.seq}`,
      revision: 1,
      author: { kind: 'manager' as const },
      body,
      createdAt: at,
      updatedAt: at,
      replyTo: null,
    }
    issue.discussion.comments.push(comment)
    issue.timeline.push({
      id: `comment:${comment.id}:1`,
      kind: 'comment',
      actor: 'manager',
      at,
      summary: body,
      commentId: comment.id,
    })
    issue.unread = true
    issue.updatedAt = at
    this.refreshCache(key, records, issue)
    return true
  }
  private page(key: string, records: Map<string, ManagerIssue>, q: ManagerIssueQuery) {
    const now = Date.now()
    const waiting = q.waiting?.length ? q.waiting : null
    const member = (id: string) =>
      id.startsWith('X-') ? null : (this.membership?.(key, id) ?? null)
    const owner = (id: string) => {
      const one = member(id)?.issue
      return one && one !== 'none' ? one : 'none'
    }
    const rows = [...records.values()].filter(
      (i) =>
        // 按 issue 筛选：归属或相关到它；none 是无归属的
        (!q.issue ||
          (q.issue === 'none'
            ? owner(i.id) === 'none'
            : owner(i.id) === q.issue || !!member(i.id)?.relatedIssues.includes(q.issue))) &&
        (q.kinds ?? ['ordinary']).includes(i.kind) &&
        (!q.discussionsOnly || i.kind === 'ordinary' || managerIssueHasDiscussion(i)) &&
        (waiting && i.kind === 'ordinary'
          ? !!withWaiting(i, now).waiting && waiting.includes(i.waiting?.on ?? 'user')
          : !q.statuses?.length || q.statuses.includes(i.status)) &&
        (!q.authors?.length || q.authors.includes(i.author.kind)) &&
        (!q.followUp || q.followUp === 'all' || q.followUp === i.followUp.state) &&
        (q.unread === undefined || q.unread === i.unread),
    )
    // 按 issue 分组：组序取组内第一条在现有排序下的位置，组内保持现有排序
    const groupRank = new Map<string, number>()
    const sorted = (a: ManagerIssue, b: ManagerIssue) =>
      (q.order === 'pending'
        ? Number(managerIssuePending(b)) - Number(managerIssuePending(a))
        : 0) ||
      (q.order === 'oldest'
        ? a.createdAt - b.createdAt
        : q.order === 'updated'
          ? b.updatedAt - a.updatedAt
          : b.createdAt - a.createdAt) ||
      b.id.localeCompare(a.id, 'en', { numeric: true })
    if (q.groupBy === 'issue')
      for (const row of [...rows].sort(sorted))
        if (!groupRank.has(owner(row.id))) groupRank.set(owner(row.id), groupRank.size)
    rows.sort(
      (a, b) =>
        (groupRank.get(owner(a.id)) ?? 0) - (groupRank.get(owner(b.id)) ?? 0) ||
        (q.order === 'pending'
          ? Number(managerIssuePending(b)) - Number(managerIssuePending(a))
          : 0) ||
        (q.order === 'oldest'
          ? a.createdAt - b.createdAt
          : q.order === 'updated'
            ? b.updatedAt - a.updatedAt
            : b.createdAt - a.createdAt) ||
        b.id.localeCompare(a.id, 'en', { numeric: true }),
    )
    const offset = Number(q.cursor ?? 0),
      limit = q.limit ?? 30
    return {
      query: q,
      total: rows.length,
      nextCursor: offset + limit < rows.length ? String(offset + limit) : null,
      entries: rows.slice(offset, offset + limit).map((i) => ({
        id: i.id,
        kind: i.kind,
        title: i.title,
        preview: i.body.slice(0, 300),
        status: i.status,
        ...(i.blockedReason ? { blockedReason: i.blockedReason } : {}),
        ...(withWaiting(i, now).waiting ? { waiting: i.waiting } : {}),
        stateGroup: i.stateGroup,
        author: i.author.kind,
        followUp: i.followUp.state,
        unread: i.unread,
        revision: i.revision,
        createdAt: i.createdAt,
        updatedAt: i.updatedAt,
        ...(member(i.id) ?? {}),
      })),
    }
  }
  command(
    key: string,
    board: ManagerBoardView,
    name: string,
    p: Record<string, any>,
    at: number,
  ): unknown {
    const records = this.data(key, board)
    const cache = this.caches.get(key) ?? { pages: {}, details: {}, loading: [], error: null }
    this.caches.set(key, cache)
    if (name === 'managers.issues.list') {
      const { deviceId: _, ...q } = p
      const query = q as ManagerIssueQuery
      const queryKey = managerIssueQueryKey(query)
      let queries = this.queries.get(key)
      if (!queries) {
        queries = new Map()
        this.queries.set(key, queries)
      }
      queries.set(queryKey, query)
      const page = this.page(key, records, query)
      cache.pages[queryKey] = this.cached(key, records, query)
      return { page: copyValue(page) }
    }
    const idem = p.idempotencyKey ? JSON.stringify([key, name, p.idempotencyKey]) : null
    if (idem && this.idem.has(idem)) return copyValue(this.idem.get(idem))
    let issue = records.get(p.id)
    if (name === 'managers.issue.create') {
      if (typeof p.title !== 'string' || !p.title.trim())
        throw new ChannelError('invalid', 'Title required')
      issue = {
        id: `X-${[...records.values()].filter((i) => i.kind === 'ordinary').length + 1}`,
        kind: 'ordinary',
        title: p.title,
        body: p.body,
        status: 'open',
        stateGroup: 'open',
        author: { kind: 'user' },
        revision: 1,
        createdAt: at,
        updatedAt: at,
        followUp: { state: p.followUp ?? 'on', changedAt: at, changedBy: 'user' },
        discussion: { comments: [], questions: [], summary: null },
        timeline: [],
        relations: [],
        quick: {},
        unread: false,
      }
      records.set(issue.id, issue)
    } else {
      if (!issue) throw new ChannelError('notFound', 'Issue not found')
      if (name !== 'managers.issue.read' && p.revision !== issue.revision)
        throw new ChannelError('rejected', 'The issue changed; read again')
      if (name === 'managers.issue.comment') {
        if (typeof p.body !== 'string' || !p.body.trim())
          throw new ChannelError('invalid', 'Comment required')
        const previous =
          p.commentId === undefined
            ? undefined
            : issue.discussion.comments.find((c) => c.id === p.commentId)
        if (p.commentId !== undefined || p.commentRevision !== undefined) {
          if (
            !previous ||
            previous.author.kind !== 'user' ||
            previous.revision !== p.commentRevision
          )
            throw new ChannelError('rejected', 'Only your current comment revision can be edited')
        }
        const id = previous?.id ?? `mock-comment-${++this.seq}`
        const comment = {
          id,
          revision: (previous?.revision ?? 0) + 1,
          author: { kind: 'user' as const },
          body: p.body,
          createdAt: previous?.createdAt ?? at,
          updatedAt: at,
          replyTo: previous?.replyTo ?? p.replyTo ?? null,
        }
        if (previous) Object.assign(previous, comment)
        else issue.discussion.comments.push(comment)
        issue.timeline.push({
          id: `comment:${id}:${comment.revision}`,
          kind: previous ? 'edited' : 'comment',
          actor: 'user',
          at,
          summary: p.body,
          commentId: id,
        })
      } else if (name === 'managers.issue.update') {
        if (
          issue.kind !== 'ordinary' &&
          Object.keys(p.patch).some((key) => key !== 'discussionOpened')
        )
          throw new ChannelError('rejected', 'Use the special issue quick actions')
        const { followUp, discussionOpened, ...patch } = p.patch
        if (discussionOpened === true) issue.discussion.opened = true
        Object.assign(issue, patch)
        if (issue.status !== 'blocked') delete issue.blockedReason
        if (followUp) issue.followUp = { state: followUp, changedAt: at, changedBy: 'user' }
        issue.revision++
        issue.stateGroup = managerIssuePending(issue) ? 'open' : 'closed'
        issue.timeline.push({
          id: `change:mock-${++this.seq}`,
          kind: followUp ? 'followUp' : patch.status ? 'status' : 'edited',
          actor: 'user',
          at,
          summary: typeof p.why === 'string' ? p.why : '',
        })
      } else if (name === 'managers.issue.follow') {
        issue.followUp = { state: p.state, changedAt: at, changedBy: 'user' }
        this.followUps.set(JSON.stringify([key, issue.id]), issue.followUp)
        issue.revision++
        issue.timeline.push({
          id: `change:mock-${++this.seq}`,
          kind: 'followUp',
          actor: 'user',
          at,
          summary: typeof p.why === 'string' ? p.why : '',
        })
      } else if (name === 'managers.issue.seen') issue.unread = issue.quick.report?.unread ?? false
      if (name !== 'managers.issue.read') issue.updatedAt = at
    }
    this.refreshCache(key, records, issue)
    const result = { issue: copyValue(withWaiting(issue, Date.now())) }
    if (idem) this.idem.set(idem, result)
    return result
  }
}
