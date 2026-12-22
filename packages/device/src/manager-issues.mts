// issue 的设备入口：X-n 的读写、第一版的 issues/list 与特殊对象投影、第二版的新方法。
// X-n 的状态由 issue_state 索引给出；第一版连接看到的 status/waiting 由四态映射（manager-issue-projection.mts
// 再剥掉第二版字段）。评论与投递在经理库的同一事务中保存。
import { randomUUID } from 'node:crypto'
import { EXTENSION } from '../../protocol/src/device.mjs'
import type { ExternalIssueId } from '../../protocol/src/external-sources.mjs'
import { managerRequestStatus } from '../../protocol/src/manager.mjs'
import {
  isManagerIssueNumber,
  legacyClientIssueStatus,
  legacyIssueStatus,
  legacyIssueWaiting,
  type ManagerIssueHeadV2,
  type ManagerIssueMembership,
  type ManagerIssueNumber,
  type ManagerIssueOrigin,
  type ManagerTodoId,
  managerIssueCapturedText,
  managerIssueMemberKind,
  managerIssueMigratedText,
  MANAGER_ISSUE_V2_METHOD as V2,
} from '../../protocol/src/manager-issue-v2.mjs'
import {
  type ManagerIssue,
  type ManagerIssueActivityNotification,
  type ManagerIssueAuthorKind,
  type ManagerIssueChangedNotification,
  type ManagerIssueComment,
  type ManagerIssueHead,
  type ManagerIssueId,
  type ManagerIssuePage,
  type ManagerIssueQuery,
  MANAGER_ISSUE_METHOD as METHOD,
  managerIssueRefKind,
  MANAGER_ISSUE_NOTIFICATION as NOTICE,
} from '../../protocol/src/manager-issues.mjs'
import type { ManagerPost } from '../../protocol/src/manager-posts.mjs'
import { formatSessionEvent } from '../../protocol/src/session-tree.mjs'
import { managerSuggestionIssueStatus } from '../../protocol/src/suggestion-inbox.mjs'
import { ExternalStore } from './external-store.mjs'
import type { DeviceManagers } from './manager.mjs'
import { ManagerChat } from './manager-chat.mjs'
import type { IssueBodyV2 } from './manager-issue-facts.mjs'
import type { ManagerIssueV2PendingInput } from './manager-issue-migrate.mjs'
import { issueQuery } from './manager-issue-query.mjs'
import { validOrigin, validSummary, validWait } from './manager-issue-writes.mjs'
import { addRelations, projectedRelations } from './manager-relations.mjs'
import { isRequest } from './manager-requests.mjs'
import { managerNow } from './manager-store.mjs'
import { fields, invalid, keys, ManagerError, text } from './manager-validate.mjs'
import { isObject } from './wire.mjs'

interface Meta {
  discussionOpened?: boolean
  revision: number
  updatedAt: number
}
const fail = (reason: string, message: string): never => {
  throw new ManagerError(reason, message)
}
const pending = (issue: Pick<ManagerIssue, 'kind' | 'status'>) =>
  issue.kind !== 'report' &&
  ['open', 'pending', 'endorsed', 'in_progress', 'blocked'].includes(issue.status)
const legacyHead = (i: ManagerIssue): ManagerIssueHead => ({
  id: i.id,
  kind: i.kind,
  title: i.title,
  preview: i.body.slice(0, 300),
  status: i.status,
  ...(i.waiting ? { waiting: i.waiting } : {}),
  stateGroup: i.stateGroup,
  author: i.author.kind,
  followUp: i.followUp.state,
  unread: i.unread,
  revision: i.revision,
  createdAt: i.createdAt,
  updatedAt: i.updatedAt,
})
/** 用户在这上面的动作要送给经理：未结束的 X-n，或按类型推导跟进开着的 D/R/P/S（开关已去掉，推导照旧）。 */
const reachesManager = (issue: ManagerIssue) =>
  issue.kind === 'ordinary' ? !issue.outcome : issue.followUp.state === 'on'

// 仅聚合连接可用的出站能力；不接受来自 JSON 请求的标记。
export const MANAGER_CHAT_VIEW = Symbol('managerChatView')

export class ManagerIssues {
  private readonly specialVersions = new Map<string, Map<string, string>>()
  private readonly seenPending = new Map<
    string,
    {
      promise: Promise<unknown>
      timer: NodeJS.Timeout
      reject(error: unknown): void
    }
  >()
  private closed = false
  readonly owner: DeviceManagers
  readonly chat: ManagerChat
  constructor(owner: DeviceManagers) {
    this.owner = owner
    this.chat = new ManagerChat(owner)
  }
  private get store() {
    return this.owner.store
  }
  private get writes() {
    return this.owner.issueWrites
  }
  /** 供已授权的外部投影入口使用；旧讨论区仍读取 get。 */
  getWithExternal(managerId: string, ref: string): ManagerIssue {
    const issue = this.get(managerId, ref)
    return issue.kind === 'ordinary'
      ? {
          ...issue,
          ...new ExternalStore(this.store).issueFields(managerId, issue.id as ExternalIssueId),
        }
      : issue
  }
  /** 已处在接单事务内；沿用现有关系和用户未读索引。 */
  onExternalCreated(managerId: string, issueId: ExternalIssueId, summary?: string): void {
    const body = this.writes.body(managerId, issueId) as IssueBodyV2
    this.owner.issueEvents.append(
      managerId,
      issueId,
      null,
      'created',
      { kind: 'manager' },
      {
        title: body.title,
        via: 'external',
        origin: body.origin ?? 'github',
      },
    )
    if (summary !== undefined) this.writes.setSummary(managerId, issueId, summary, 'manager', false)
    this.owner.issueIndex.touch(managerId, [issueId])
    this.event(managerId, this.get(managerId, issueId, false), 'manager', 'issue-created')
  }
  /** 事务成功后才广播。 */
  onExternalChanged(managerId: string, issueId: ExternalIssueId, created: boolean): void {
    this.owner.issueIndex.touch(managerId, [issueId])
    this.broadcast(managerId, this.get(managerId, issueId, false), created ? 'created' : 'updated')
  }
  seen(given: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(new ManagerError('closed', 'Manager service is closed.'))
    const p = fields(given)
    keys(p, ['managerId', 'id', 'revision'])
    const key = JSON.stringify([text(p.managerId, 'managerId'), text(p.id, 'id'), p.revision])
    const waiting = this.seenPending.get(key)
    if (waiting) return waiting.promise
    let reject!: (error: unknown) => void
    let timer!: NodeJS.Timeout
    // 固定合并窗口不因后续请求延长；只延迟已读，列表和摘要无需等待它。
    const promise = new Promise<unknown>((resolve, failed) => {
      reject = failed
      timer = setTimeout(() => {
        this.seenPending.delete(key)
        try {
          resolve(this.call(METHOD.seen, given))
        } catch (error) {
          failed(error)
        }
      }, 25)
    })
    this.seenPending.set(key, { promise, timer, reject })
    return promise
  }
  close(): void {
    this.closed = true
    this.chat.close()
    for (const entry of this.seenPending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new ManagerError('closed', 'Manager service is closed.'))
    }
    this.seenPending.clear()
  }
  specialChanged(managerId: string): void {
    const known = this.specialVersions.get(managerId) ?? new Map<string, string>()
    this.specialVersions.set(managerId, known)
    const relations = this.store.relations(managerId)
    for (const post of this.owner.posts.list(managerId, [])) {
      const raw = this.special(managerId, post, post.id)
      const fingerprint = JSON.stringify([
        raw.revision,
        raw.status,
        raw.discussion,
        raw.unread,
        relations.filter((r) => r.from.target === raw.id || r.to.target === raw.id),
      ])
      if (known.get(post.id) === fingerprint) continue
      known.set(post.id, fingerprint)
      this.broadcast(managerId, this.get(managerId, post.id, false), 'updated')
    }
  }
  private resolve(managerId: string, ref: string): ManagerIssueId {
    const kind = managerIssueRefKind(ref)
    if (kind === 'invalid' || (kind === 'ordinary' && !this.store.issue(managerId, ref)))
      fail('unknownIssue', 'This issue does not belong to this manager.')
    if (kind === 'special') this.owner.posts.current(managerId, ref)
    return ref as ManagerIssueId
  }
  private special(managerId: string, post: ManagerPost, id: ManagerIssueId): ManagerIssue {
    const object = this.store.object(managerId, post.id)
    const review = post.proposalId ? this.store.suggestionReview(managerId, post.proposalId) : null
    const ownSuggestion =
      post.kind === 'suggestion' &&
      (post.sourceThreadId === this.store.manager(managerId)?.threadId ||
        this.store.history(managerId).includes(post.sourceThreadId ?? ''))
    const rawStatus =
      object && isRequest(object)
        ? managerRequestStatus(object)
        : ((object as { status?: string } | null)?.status ??
          (post.kind === 'report' ? (post.unread ? 'unread' : 'read') : post.fields.status))
    const status = (
      post.kind === 'suggestion'
        ? managerSuggestionIssueStatus(String(rawStatus), review?.state ?? null, ownSuggestion)
        : rawStatus
    ) as ManagerIssue['status']
    return {
      id,
      kind: post.kind,
      title: post.title,
      body: post.body,
      status,
      stateGroup: 'closed',
      author: { kind: 'manager' },
      revision: post.revision,
      createdAt: post.createdAt,
      updatedAt: post.updatedAt,
      followUp: {
        state: post.kind === 'report' || status === 'open' || status === 'endorsed' ? 'on' : 'off',
        changedAt: post.createdAt,
        changedBy: 'manager',
      },
      discussion: {
        comments: [],
        questions: post.discussion.messages,
        summary: post.discussion.summary,
        legacy: post.discussion,
      },
      relations: [],
      timeline: [],
      unread: post.unread === true,
      quick: {
        revision: post.revision,
        ...(post.kind === 'decision'
          ? {
              decision: {
                options:
                  'options' in (object ?? {})
                    ? (object as import('../../protocol/src/manager.mjs').ManagerDecision).options
                    : [],
                answerable: status === 'open',
                ignored: status === 'ignored',
              },
            }
          : post.kind === 'request'
            ? {
                request: {
                  buttonLabel:
                    typeof post.fields.buttonLabel === 'string' ? post.fields.buttonLabel : null,
                  deliverable: status === 'open',
                },
              }
            : post.kind === 'report'
              ? { report: { unread: !!post.unread, canMarkRead: !!post.unread } }
              : post.proposalId
                ? {
                    suggestion: {
                      proposalId: post.proposalId,
                      canStart: rawStatus === 'pending' && review?.state !== 'dismissed',
                      reviewed: !!review || ownSuggestion,
                    },
                  }
                : {}),
      },
    }
  }
  private ordinaryHead(
    managerId: string,
    id: ManagerIssueNumber,
    now = managerNow(),
  ): ManagerIssueHeadV2 {
    const [head] = this.owner.issueIndex.heads(managerId, [id], now)
    if (head) return head
    this.owner.issueIndex.touch(managerId, [id])
    const [updated] = this.owner.issueIndex.heads(managerId, [id], now)
    if (!updated) throw new Error('Missing issue state')
    return updated
  }
  /** X-n：正文加索引里的推导结果；第一版字段由四态映射。 */
  private ordinary(managerId: string, id: ManagerIssueNumber): ManagerIssue {
    const raw = this.store.issue(managerId, id) as ManagerIssue & IssueBodyV2
    const head = this.ordinaryHead(managerId, id)
    const {
      outcome: _o,
      endedAt: _e,
      endedBy: _b,
      endReason: _r,
      mergedInto: _m,
      summary: _s,
      wait: _w,
      capture: _c,
      noReply: _n,
      blockedReason: _br,
      status: _status,
      origin: _origin,
      ...rest
    } = raw
    const issue: ManagerIssue = {
      ...rest,
      status: legacyIssueStatus(head.state, head.outcome),
      followUp: { state: 'on', changedAt: raw.createdAt, changedBy: raw.author.kind },
      state: head.state,
      stateWhy: head.stateWhy,
      stateSince: head.stateSince,
      ...(head.origin ? { origin: head.origin } : {}),
      summary: head.summary,
      latest: head.latest,
      needs: head.needs,
      lines: head.lines,
      ...(head.wait ? { wait: head.wait } : {}),
      ...(head.capture ? { capture: head.capture } : {}),
      ...(head.outcome ? { outcome: head.outcome } : {}),
      ...(head.mergedInto ? { mergedInto: head.mergedInto } : {}),
      ...(head.ended ? { ended: head.ended } : {}),
      replyOwed: head.replyOwed,
    }
    const waiting = legacyIssueWaiting(head)
    if (waiting) issue.waiting = { ...waiting, stale: false } as never
    else delete issue.waiting
    return issue
  }
  private applyLegacyListFields(managerId: string, issue: ManagerIssue, discussion = true) {
    const id = issue.id
    const meta = this.store.issueMeta(managerId, id) as Meta | null
    issue.revision += meta?.revision ?? 0
    issue.updatedAt = Math.max(issue.updatedAt, meta?.updatedAt ?? 0)
    if (discussion)
      issue.discussion.opened =
        meta?.discussionOpened === true ||
        issue.discussion.questions.length > 0 ||
        this.store.issueHasComments(managerId, id)
    issue.stateGroup =
      issue.kind === 'report'
        ? (issue.status as 'read' | 'unread')
        : pending(issue)
          ? issue.kind === 'ordinary'
            ? 'open'
            : 'pending'
          : 'closed'
    issue.unread ||= this.store.issueUnread(managerId, id, 'user')
  }
  get(managerId: string, ref: string, detail = true): ManagerIssue {
    const id = this.resolve(managerId, ref)
    const issue = isManagerIssueNumber(id)
      ? this.ordinary(managerId, id)
      : this.special(managerId, this.owner.posts.current(managerId, id), id)
    this.applyLegacyListFields(managerId, issue)
    // 列表只取头字段；不能为了分页遍历所有议题的评论和整份审计。
    if (!detail) return issue
    issue.discussion.comments = this.store.issueComments(managerId, id) as ManagerIssueComment[]
    issue.relations = projectedRelations(this.store, managerId).filter(
      (r) => r.from.target === id || r.to.target === id,
    )
    issue.timeline = [
      {
        id: `created:${id}`,
        kind: 'created',
        actor: issue.author.kind,
        at: issue.createdAt,
        summary: issue.title,
      },
    ]
    for (const comment of issue.discussion.comments)
      issue.timeline.push({
        id: `comment:${comment.id}`,
        kind: 'comment',
        actor: comment.author.kind,
        at: comment.createdAt,
        summary: comment.body,
        commentId: comment.id,
      })
    for (const q of issue.discussion.questions) {
      issue.timeline.push({
        id: `question:${q.id}`,
        kind: 'question',
        actor: 'user',
        at: q.at,
        summary: q.question,
      })
      if (q.answer)
        issue.timeline.push({
          id: `answer:${q.id}`,
          kind: 'answer',
          actor: q.mode === 'manager' ? 'manager' : 'question',
          at: q.answeredAt ?? q.at,
          summary: q.answer,
        })
    }
    for (const change of [
      ...this.store.changes(managerId),
      ...this.store.issueChanges(managerId),
    ].filter((c) => String(c.objectId) === id)) {
      if (!change.before) continue
      issue.timeline.push({
        id: `change:${change.id}`,
        changeId: change.id,
        kind: change.fields.includes('status')
          ? 'status'
          : change.fields.includes('readRevision')
            ? 'read'
            : change.fields.includes('followUp')
              ? 'followUp'
              : 'edited',
        actor: change.by === 'user-conversation' ? 'user' : change.by,
        at: change.at,
        summary: change.why,
      })
    }
    if (id.startsWith('S-')) {
      const review = this.store.suggestionReview(managerId, id.slice(2))
      if (review?.at !== null && review?.at !== undefined)
        issue.timeline.push({
          id: `review:${id}:${review.at}`,
          kind: 'status',
          actor: 'manager',
          at: review.at,
          summary: review.reason ?? review.state,
        })
      const proposal = this.owner.tree.store.proposal(id.slice(2))
      if (proposal?.settledAt)
        issue.timeline.push({
          id: `settled:${id}:${proposal.settledAt}`,
          kind: 'status',
          actor: 'device',
          at: proposal.settledAt,
          summary: proposal.status,
        })
    }
    for (const r of issue.relations)
      issue.timeline.push({
        id: `relation:${r.id}`,
        kind: 'relation',
        actor: r.by === 'projection' ? 'device' : r.by,
        at: r.at,
        summary: `${r.from.target} → ${r.to.target}`,
      })
    issue.timeline.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
    return issue
  }
  private legacyOrdinaryHeads(managerId: string, now: number): ManagerIssueHead[] {
    const states = this.owner.issueIndex.legacyListStates(managerId, now)
    return this.store.db
      .prepare(`SELECT i.id, i.body, m.body AS meta,
      EXISTS(SELECT 1 FROM issue_notifications n WHERE n.manager_id=i.manager_id
        AND n.issue_id=i.id AND n.recipient='user' AND n.seen_at IS NULL) AS unread
      FROM issues i LEFT JOIN issue_meta m ON m.manager_id=i.manager_id AND m.issue_id=i.id
      WHERE i.manager_id=?`)
      .all(managerId)
      .map((row) => {
        const raw = JSON.parse(String(row.body)) as ManagerIssue
        const state =
          states.get(String(row.id)) ??
          this.ordinaryHead(managerId, raw.id as ManagerIssueNumber, now)
        const meta = row.meta === null ? null : (JSON.parse(String(row.meta)) as Meta)
        const waiting = legacyIssueWaiting(state)
        return {
          id: raw.id,
          kind: 'ordinary',
          title: raw.title,
          preview: raw.body.slice(0, 300),
          status: legacyIssueStatus(state.state, state.outcome),
          ...(waiting ? { waiting: { ...waiting, stale: false } as never } : {}),
          stateGroup: state.state === 'ended' ? 'closed' : 'open',
          author: raw.author.kind,
          followUp: 'on',
          unread: raw.unread || !!row.unread,
          revision: raw.revision + (meta?.revision ?? 0),
          createdAt: raw.createdAt,
          updatedAt: Math.max(raw.updatedAt, meta?.updatedAt ?? 0),
        }
      })
  }
  private legacySpecialHeads(
    managerId: string,
    query: ManagerIssueQuery,
    kinds: NonNullable<ManagerIssueQuery['kinds']>,
  ) {
    const decisions = kinds.includes('decision')
    const requests = kinds.includes('request')
    const ids = [
      ...(decisions || requests
        ? this.store
            .objects(managerId)
            .filter(
              (o) => (decisions && o.id.startsWith('D-')) || (requests && o.id.startsWith('R-')),
            )
            .map((o) => o.id)
        : []),
      ...(kinds.includes('report') ? this.store.publishedReports(managerId).map((r) => r.id) : []),
      ...(kinds.includes('suggestion')
        ? this.owner.paging.suggestions(managerId).map((p) => p.id)
        : []),
    ]
    return [...new Set(ids)].flatMap((id) => {
      const issue = this.special(
        managerId,
        this.owner.posts.current(managerId, id),
        id as ManagerIssueId,
      )
      this.applyLegacyListFields(managerId, issue, query.discussionsOnly === true)
      return query.discussionsOnly && issue.discussion.opened !== true ? [] : [legacyHead(issue)]
    })
  }
  list(managerId: string, query: ManagerIssueQuery): ManagerIssuePage {
    const offset = query.cursor ? Number(query.cursor) : 0
    const limit = query.limit ?? 30
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      invalid('Invalid issue page cursor or limit.')
    const now = managerNow()
    const kinds = query.kinds ?? ['ordinary']
    // waiting 只管 X-n：有它时 X-n 按“未结束且下一步在其中”过滤，不看 statuses
    const waitingFilter = query.waiting?.length ? query.waiting : null
    const issues = [
      ...(kinds.includes('ordinary') && query.issue !== 'none'
        ? this.legacyOrdinaryHeads(managerId, now)
        : []),
      ...this.legacySpecialHeads(managerId, query, kinds),
    ].filter(
      (i) =>
        (waitingFilter && i.kind === 'ordinary'
          ? !!i.waiting && waitingFilter.includes(i.waiting.on)
          : !query.statuses?.length || query.statuses.includes(i.status)) &&
        (!query.authors?.length || query.authors.includes(i.author)) &&
        (!query.followUp || query.followUp === 'all' || query.followUp === i.followUp) &&
        (query.unread === undefined || query.unread === i.unread),
    )
    issues.sort(
      (a, b) =>
        (query.order === 'pending' ? Number(pending(b)) - Number(pending(a)) : 0) ||
        (query.order === 'oldest'
          ? a.createdAt - b.createdAt
          : query.order === 'updated'
            ? b.updatedAt - a.updatedAt
            : b.createdAt - a.createdAt) ||
        b.id.localeCompare(a.id, 'en', { numeric: true }),
    )
    // 只有按 issue 筛选或分组需要全集的归属，普通翻页只给回包里的行补归属。
    const ctx = this.owner.issueIndex.context(managerId)
    let decorated =
      query.issue !== undefined || query.groupBy === 'issue'
        ? this.owner.issueReads.decorate(ctx, issues)
        : null
    if (decorated && query.issue !== undefined) {
      const wanted = query.issue
      decorated = decorated.filter((entry) =>
        wanted === 'none'
          ? entry.kind !== 'ordinary' && (entry.issue === null || entry.issue === 'none')
          : entry.issue === wanted || entry.relatedIssues.includes(wanted) || entry.id === wanted,
      )
    }
    if (decorated && query.groupBy === 'issue') {
      const key = (entry: NonNullable<typeof decorated>[number]) =>
        entry.kind === 'ordinary'
          ? entry.id
          : entry.issue && entry.issue !== 'none'
            ? entry.issue
            : 'none'
      const first = new Map<string, number>()
      decorated.forEach((entry, index) => {
        if (!first.has(key(entry))) first.set(key(entry), index)
      })
      decorated = decorated
        .map((entry, index) => ({ entry, index }))
        .sort(
          (a, b) =>
            (first.get(key(a.entry)) ?? 0) - (first.get(key(b.entry)) ?? 0) || a.index - b.index,
        )
        .map(({ entry }) => entry)
    }
    const total = decorated?.length ?? issues.length
    const page =
      decorated?.slice(offset, offset + limit) ??
      this.owner.issueReads.decorate(ctx, issues.slice(offset, offset + limit))
    const ordinary = new Map(
      this.owner.issueIndex
        .heads(
          managerId,
          page.filter((i) => i.kind === 'ordinary').map((i) => i.id),
          now,
        )
        .map((head) => [head.id, head]),
    )
    return {
      query,
      total,
      nextCursor: offset + limit < total ? String(offset + limit) : null,
      entries: page.map(({ issue, relatedIssues, issueTitle, ...i }) => ({
        // 第二版列表头（X-n 的四态等、条目的归属）在前；与第一版同名的字段以第一版为准
        ...(i.kind === 'ordinary'
          ? ordinary.get(i.id as ManagerIssueNumber)
          : { issue, relatedIssues, issueTitle }),
        ...i,
        ...(() => {
          const missingResultReply = this.owner.external?.store.resultReplies.missing(
            managerId,
            i.id,
          )
          return missingResultReply ? { missingResultReply } : {}
        })(),
      })),
    }
  }
  /** 关于某个 X-n 的投递：入队并记下，排队中算“经理处理中”。 */
  enqueue(managerId: string, issueId: string, text: string): string {
    const id = this.store.enqueue(managerId, text)
    if (isManagerIssueNumber(issueId))
      this.store.db
        .prepare('INSERT OR IGNORE INTO issue_deliveries VALUES(?,?,?,?)')
        .run(id, managerId, issueId, managerNow())
    this.owner.issueIndex.touch(managerId, [issueId])
    return id
  }
  private event(
    managerId: string,
    issue: ManagerIssue,
    actor: ManagerIssueAuthorKind,
    kind: ManagerIssueActivityNotification['kind'],
    comment?: ManagerIssueComment,
  ): ManagerIssueActivityNotification {
    const event: ManagerIssueActivityNotification = {
      managerId,
      issueId: issue.id,
      eventId: randomUUID(),
      kind,
      actor,
      followUp: 'on',
      unread: actor === 'manager',
    }
    this.store.saveIssueNotification(
      managerId,
      event.eventId,
      issue.id,
      actor === 'manager' ? 'user' : 'manager',
      JSON.stringify(event),
    )
    // 未结束 X-n 上的用户动作总是送给经理；已结束的只保存，要经理处理先重开
    if (actor === 'user' && reachesManager(issue))
      this.enqueue(
        managerId,
        issue.id,
        formatSessionEvent({
          kind: 'manager-issue',
          notes: [],
          manager: {
            managerId,
            text:
              JSON.stringify({
                ...event,
                title: issue.title,
                revision: issue.revision,
                ...(comment ? { commentId: comment.id, body: comment.body } : { body: issue.body }),
              }) +
              '\nRead issue_get before responding. Comments are discussion, not decision answers or delivery.',
          },
        }),
      )
    return event
  }
  /** 第二版连接带新列表头；未声明的连接由投影改成 updated、去掉 head。 */
  announceHead(
    managerId: string,
    head: ManagerIssueHeadV2,
    change: ManagerIssueChangedNotification['change'],
  ): void {
    this.owner.tree.host.announce(
      NOTICE.changed,
      { managerId, issueId: head.id, revision: head.revision, change, head },
      EXTENSION.managerIssues,
    )
  }
  private broadcast(
    managerId: string,
    issue: ManagerIssue,
    change: ManagerIssueChangedNotification['change'],
    event?: ManagerIssueActivityNotification,
  ): void {
    const head = isManagerIssueNumber(issue.id)
      ? this.owner.issueIndex.heads(managerId, [issue.id])[0]
      : undefined
    this.owner.tree.host.announce(
      NOTICE.changed,
      { managerId, issueId: issue.id, revision: issue.revision, change, ...(head ? { head } : {}) },
      EXTENSION.managerIssues,
    )
    if (event) this.owner.tree.host.announce(NOTICE.activity, event, EXTENSION.managerIssues)
    if (event?.actor === 'user' && reachesManager(issue)) this.owner.kick(managerId)
  }
  /** 写操作后：受影响 X-n 的新列表头逐个广播（归属变化时 change=membership）。 */
  private announceIssues(
    managerId: string,
    ids: Iterable<string | null | undefined>,
    change: ManagerIssueChangedNotification['change'],
  ): ManagerIssueHeadV2[] {
    const wanted = [...new Set(ids)].filter(
      (id): id is ManagerIssueNumber => typeof id === 'string' && isManagerIssueNumber(id),
    )
    this.owner.issueIndex.touch(managerId, wanted)
    const heads = this.owner.issueIndex.heads(managerId, wanted)
    for (const head of heads) this.announceHead(managerId, head, change)
    return heads
  }
  private links(
    managerId: string,
    issueId: string,
    params: Record<string, unknown>,
    actor: ManagerIssueAuthorKind,
  ): void {
    // related 里的 X-n 等同 relatedIssues：只记成员表的相关，其余证据链接照旧
    const relatedIssues: ManagerIssueNumber[] = []
    const keep = (list: unknown) =>
      Array.isArray(list)
        ? list.filter((entry) => {
            const target = fields(entry)
            if (target.kind === 'issue' && isManagerIssueNumber(target.target)) {
              relatedIssues.push(target.target)
              return false
            }
            return true
          })
        : list
    const evidence = { ...params, source: keep(params.source), related: keep(params.related) }
    addRelations(
      this.store,
      managerId,
      issueId,
      evidence,
      (id) => this.owner.lines.mark(id)?.managerId === managerId,
      (id) =>
        this.owner.lines.mark(this.owner.tree.store.proposal(id)?.threadId ?? '')?.managerId ===
        managerId,
      actor,
    )
    if (relatedIssues.length)
      this.writes.relate(
        managerId,
        issueId,
        relatedIssues,
        [],
        actor === 'user' ? 'user' : 'manager',
      )
  }
  private idempotent<T>(
    managerId: string,
    actor: string,
    method: string,
    p: Record<string, unknown>,
    work: () => T,
  ): T {
    const key =
      p.idempotencyKey === undefined ? undefined : text(p.idempotencyKey, 'idempotencyKey')
    const signature = JSON.stringify(
      Object.fromEntries(
        Object.entries(p)
          .filter(([name]) => name !== 'idempotencyKey')
          .sort(([a], [b]) => a.localeCompare(b)),
      ),
    )
    if (key) {
      const saved = this.store.idempotency(managerId, `${actor}:${method}:${key}`, method) as {
        signature: string
        response: T
      } | null
      if (saved) {
        if (saved.signature !== signature)
          fail(
            'issueIdempotencyConflict',
            'This idempotency key was already used for different content.',
          )
        return saved.response
      }
    }
    return this.store.transaction(() => {
      const response = work()
      if (key)
        this.store.saveIdempotency(managerId, `${actor}:${method}:${key}`, method, {
          signature,
          response,
        })
      return response
    })
  }
  /** 经理回合里动过的 X-n：进行中 · 经理处理中。 */
  private touched(managerId: string, actor: ManagerIssueAuthorKind, ids: (string | null)[]): void {
    if (actor !== 'manager') return
    const manager = this.store.manager(managerId)
    if (!manager || !this.owner.tree.occupiesSlot(manager.threadId)) return
    const map = this.owner.issueIndex.touchedInTurn.get(managerId) ?? new Map()
    const marked = ids.filter((id): id is ManagerIssueNumber => !!id && isManagerIssueNumber(id))
    for (const id of marked) map.set(id, managerNow())
    this.owner.issueIndex.touchedInTurn.set(managerId, map)
    // 记号是推导事实之一：记下后重算
    this.owner.issueIndex.touch(managerId, marked)
  }
  call(method: string, given: unknown, actor: ManagerIssueAuthorKind = 'user'): unknown {
    const p = fields(given)
    const chat =
      actor !== 'user' || (p as { [MANAGER_CHAT_VIEW]?: true })[MANAGER_CHAT_VIEW] === true
    const managerId = text(p.managerId, 'managerId')
    if (!this.store.manager(managerId)) fail('unknownManager', 'This manager does not exist.')
    if (method === METHOD.list) return { page: this.listCall(managerId, p) }
    if (method === METHOD.read) {
      keys(p, ['managerId', 'id'])
      const id = text(p.id, 'id')
      const issue = this.owner.external
        ? this.getWithExternal(managerId, id)
        : this.get(managerId, id)
      return isManagerIssueNumber(issue.id)
        ? {
            issue,
            contents: this.owner.issueReads.contents(
              this.owner.issueIndex.context(managerId),
              issue.id,
              chat,
            ),
          }
        : { issue }
    }
    if (method === V2.query)
      return issueQuery(
        this.owner.issueIndex,
        p,
        {
          none: (id) => this.owner.issueReads.unassignedCounts(this.owner.issueIndex.context(id)),
          needsYou: (id) => this.owner.issueReads.needsYou(this.owner.issueIndex.context(id)),
        },
        chat,
      )
    if (method === V2.timeline) {
      keys(p, ['managerId', 'id', 'cursor', 'limit', 'filter'])
      const id = text(p.id, 'id')
      if (!isManagerIssueNumber(id) || !this.store.issue(managerId, id))
        fail('unknownIssue', 'This issue does not belong to this manager.')
      if (p.filter !== undefined && p.filter !== 'all' && p.filter !== 'talk')
        invalid('Invalid filter.')
      if (p.cursor !== undefined) text(p.cursor, 'cursor')
      const ctx = this.owner.issueIndex.context(managerId)
      return this.owner.issueEvents.page(
        managerId,
        this.owner.issueIndex.scope(ctx, id as ManagerIssueNumber),
        p.cursor as string | undefined,
        (p.limit as number | undefined) ?? 30,
        (p.filter as 'all' | 'talk' | undefined) ?? 'all',
        chat,
      )
    }
    if (method === V2.unassigned) {
      keys(p, ['managerId', 'cursor', 'limit'])
      if (p.cursor !== undefined) text(p.cursor, 'cursor')
      return this.owner.issueReads.unassigned(
        this.owner.issueIndex.context(managerId),
        p.cursor as string | undefined,
        (p.limit as number | undefined) ?? 30,
      )
    }
    if (method === METHOD.seen) {
      keys(p, ['managerId', 'id', 'revision'])
      // 已读不改正文版本。重复确认不写库、不广播，避免每次都让所有客户端重读整板。
      const before = this.get(managerId, text(p.id, 'id'), false)
      if (p.revision !== before.revision)
        fail(
          'issueConflict',
          'The issue changed; read issue_get and retry with its current revision.',
        )
      const changed = before.unread && this.store.markIssueSeen(managerId, before.id, managerNow())
      const issue = this.get(managerId, before.id)
      if (changed) this.broadcast(managerId, issue, 'read')
      return { issue }
    }
    // 用户评论仍可保存到已结束经理；事件保持待投递，drain 不再启动它。
    if (actor === 'manager') this.owner.writer.active(managerId)
    if (method === V2.capture) return this.capture(managerId, p)
    if ((Object.values(V2) as string[]).includes(method))
      return this.writeV2(method, managerId, p, actor)
    if (method === METHOD.create) return this.create(managerId, p, actor)
    return this.edit(method, managerId, p, actor)
  }
  private listCall(managerId: string, p: Record<string, unknown>): ManagerIssuePage {
    keys(p, [
      'managerId',
      'kinds',
      'discussionsOnly',
      'statuses',
      'authors',
      'followUp',
      'unread',
      'waiting',
      'issue',
      'groupBy',
      'order',
      'cursor',
      'limit',
    ])
    for (const field of ['kinds', 'statuses', 'authors', 'waiting'])
      if (
        p[field] !== undefined &&
        (!Array.isArray(p[field]) || !(p[field] as unknown[]).every((v) => typeof v === 'string'))
      )
        invalid(`Invalid ${field}.`)
    const accepted: Record<string, readonly string[]> = {
      kinds: ['ordinary', 'decision', 'suggestion', 'request', 'report'],
      authors: ['user', 'manager'],
      waiting: ['user', 'agent'],
      statuses: [
        'open',
        'in_progress',
        'blocked',
        'resolved',
        'closed',
        'answered',
        'expired',
        'withdrawn',
        'ignored',
        'pending',
        'endorsed',
        'started',
        'dismissed',
        'delivered',
        'replied',
        'cancelled',
        'unread',
        'read',
      ],
    }
    for (const [field, allowed] of Object.entries(accepted))
      if (
        Array.isArray(p[field]) &&
        (p[field] as string[]).some((value) => !allowed.includes(value))
      )
        invalid(`Invalid ${field}.`)
    if (p.followUp !== undefined && !['on', 'off', 'all'].includes(String(p.followUp)))
      invalid('Invalid followUp.')
    if (p.discussionsOnly !== undefined && typeof p.discussionsOnly !== 'boolean')
      invalid('discussionsOnly must be a boolean.')
    if (p.unread !== undefined && typeof p.unread !== 'boolean')
      invalid('unread must be a boolean.')
    if (p.issue !== undefined && p.issue !== 'none' && !isManagerIssueNumber(p.issue))
      invalid('issue must be an X-n or none.')
    if (p.groupBy !== undefined && p.groupBy !== 'issue') invalid('groupBy must be issue.')
    if (
      p.order !== undefined &&
      !['newest', 'oldest', 'pending', 'updated'].includes(String(p.order))
    )
      invalid('Invalid issue order.')
    return this.list(managerId, {
      ...p,
      order: p.order ?? 'newest',
    } as unknown as ManagerIssueQuery)
  }
  private create(managerId: string, p: Record<string, unknown>, actor: ManagerIssueAuthorKind) {
    keys(p, [
      'managerId',
      'title',
      'body',
      'origin',
      'summary',
      'relatedIssues',
      'wait',
      'source',
      'related',
      'followUp',
      'idempotencyKey',
    ])
    const title = text(p.title, 'title')
    const body = p.body === undefined ? '' : text(p.body, 'body', false)
    // 第二版没有跟进开关：旧连接传了照收，不起作用
    if (p.followUp !== undefined && p.followUp !== 'on' && p.followUp !== 'off')
      invalid('Invalid followUp.')
    const origin = p.origin === undefined ? undefined : validOrigin(p.origin)
    const summary = p.summary === undefined ? undefined : validSummary(p.summary)
    const wait = p.wait === undefined ? undefined : validWait(p.wait, managerNow())
    const relatedIssues = this.writes.issueList(managerId, p.relatedIssues, 'relatedIssues')
    let event: ManagerIssueActivityNotification | undefined
    const result = this.idempotent(managerId, actor, METHOD.create, p, () => {
      const id = this.writes.create(
        managerId,
        {
          title,
          body,
          ...(origin !== undefined ? { origin } : {}),
          ...(summary !== undefined ? { summary } : {}),
          ...(wait ? { wait } : {}),
          ...(relatedIssues ? { relatedIssues: relatedIssues as ManagerIssueNumber[] } : {}),
          via: actor === 'user' ? 'user' : 'manager',
        },
        actor === 'user' ? 'user' : 'manager',
      )
      this.links(managerId, id, p, actor)
      event = this.event(managerId, this.get(managerId, id, false), actor, 'issue-created')
      this.touched(managerId, actor, [id])
      return { issue: this.get(managerId, id) }
    })
    this.broadcast(managerId, result.issue, 'created', event)
    return result
  }
  private capture(managerId: string, p: Record<string, unknown>): unknown {
    keys(p, ['managerId', 'text', 'from', 'idempotencyKey'])
    const raw = text(p.text, 'text')
    if (p.from !== 'quick' && p.from !== 'composer') invalid('from must be quick or composer.')
    text(p.idempotencyKey, 'idempotencyKey')
    this.owner.writer.active(managerId)
    const key = `user:${V2.capture}:${String(p.idempotencyKey)}`
    const replay = this.store.idempotency(managerId, key, V2.capture) as {
      response: { id: ManagerIssueNumber }
    } | null
    const result = this.idempotent(managerId, 'user', V2.capture, p, () => {
      const id = this.writes.capture(managerId, raw, p.from as 'quick' | 'composer')
      this.store.saveIssueNotification(
        managerId,
        randomUUID(),
        id,
        'manager',
        JSON.stringify({ managerId, issueId: id, kind: 'issue-created', actor: 'user' }),
      )
      this.enqueue(
        managerId,
        id,
        formatSessionEvent({
          kind: 'manager-issue',
          notes: [],
          manager: { managerId, text: managerIssueCapturedText(id, raw) },
        }),
      )
      return { id }
    })
    const [head] = this.owner.issueIndex.heads(managerId, [result.id])
    if (!replay) {
      this.broadcast(managerId, this.get(managerId, result.id, false), 'created')
      this.owner.kick(managerId)
    }
    return { head, created: !replay }
  }
  private writeV2(
    method: string,
    managerId: string,
    p: Record<string, unknown>,
    actor: ManagerIssueAuthorKind,
  ): unknown {
    const who = actor === 'user' ? 'user' : 'manager'
    let membership: ManagerIssueMembership | undefined
    let note: string | undefined
    let droppedTodos: string[] | undefined
    let change: ManagerIssueChangedNotification['change'] = 'state'
    let affected: (string | null)[] = []
    let kick = false
    if (method === V2.close)
      keys(p, ['managerId', 'id', 'outcome', 'reason', 'noReply', 'idempotencyKey'])
    else if (method === V2.reopen) keys(p, ['managerId', 'id', 'reason', 'idempotencyKey'])
    else if (method === V2.merge) keys(p, ['managerId', 'from', 'into', 'why', 'idempotencyKey'])
    else if (method === V2.move) keys(p, ['managerId', 'object', 'to', 'why', 'idempotencyKey'])
    else if (method === V2.relate)
      keys(p, ['managerId', 'object', 'add', 'remove', 'why', 'idempotencyKey'])
    else fail('methodNotFound', `Unknown issue method: ${method}`)
    const optional = (value: unknown, field: string) =>
      value === undefined || value === null ? undefined : text(value, field)
    const result = this.idempotent(managerId, actor, method, p, () => {
      if (method === V2.close) {
        const id = text(p.id, 'id')
        const done = this.writes.close(
          managerId,
          id,
          p.outcome as 'done' | 'dropped',
          optional(p.reason, 'reason'),
          optional(p.noReply, 'noReply'),
          who,
        )
        droppedTodos = done.droppedTodos
        note = done.note
        affected = [id]
      } else if (method === V2.reopen) {
        const id = text(p.id, 'id')
        this.writes.reopen(managerId, id, optional(p.reason, 'reason'), who)
        affected = [id]
        if (who === 'user') {
          const issue = this.get(managerId, id, false)
          this.event(managerId, issue, 'user', 'issue-updated')
          kick = true
        }
      } else if (method === V2.merge) {
        const from = text(p.from, 'from')
        const into = this.writes.merge(
          managerId,
          from,
          text(p.into, 'into'),
          optional(p.why, 'why'),
          who,
        )
        affected = [from, into]
      } else if (method === V2.move) {
        const object = text(p.object, 'object')
        const moved = this.writes.move(managerId, object, text(p.to, 'to'), who)
        note = moved.note
        affected = [
          moved.from === 'none' ? null : moved.from,
          moved.issue === 'none' ? null : moved.issue,
        ]
        membership = this.owner.issueReads.membership(
          this.owner.issueIndex.context(managerId),
          object,
        )
        change = 'membership'
      } else {
        const object = text(p.object, 'object')
        const list = (value: unknown, field: string) =>
          this.writes.issueList(managerId, value, field)
        if (managerIssueMemberKind(object) !== 'issue')
          this.owner.issueReads.objectTitle(managerId, object)
        else this.writes.target(managerId, object)
        const done = this.writes.relate(
          managerId,
          object,
          list(p.add, 'add'),
          list(p.remove, 'remove'),
          who,
        )
        membership = this.owner.issueReads.membership(
          this.owner.issueIndex.context(managerId),
          object,
        )
        affected = [
          ...done.added,
          ...done.removed,
          isManagerIssueNumber(object)
            ? object
            : membership.issue === 'none'
              ? null
              : membership.issue,
        ]
        change = 'membership'
      }
      this.touched(managerId, actor, affected)
      const heads = this.owner.issueIndex.heads(
        managerId,
        affected.filter((id): id is ManagerIssueNumber => !!id && isManagerIssueNumber(id)),
      )
      return {
        heads,
        ...(membership ? { membership } : {}),
        ...(note ? { note } : {}),
        ...(droppedTodos ? { droppedTodos } : {}),
      }
    })
    // change 在事务回调里改写，类型收窄看不到
    const changed = change as ManagerIssueChangedNotification['change']
    for (const head of result.heads) this.announceHead(managerId, head, changed)
    if (changed === 'membership') this.owner.changed(managerId)
    if (kick) this.owner.kick(managerId)
    return result
  }
  private edit(
    method: string,
    managerId: string,
    p: Record<string, unknown>,
    actor: ManagerIssueAuthorKind,
  ): unknown {
    if (method !== METHOD.comment && method !== METHOD.update && method !== METHOD.follow)
      fail('methodNotFound', `Unknown issue method: ${method}`)
    const who = actor === 'user' ? 'user' : 'manager'
    let target = text(p.id, 'id')
    let note: string | undefined
    if (isManagerIssueNumber(target) && actor === 'manager') {
      const found = this.writes.target(managerId, target)
      target = found.id
      note = found.note
    }
    const before = this.get(managerId, target)
    if (p.revision !== before.revision && !note)
      fail(
        'issueConflict',
        'The issue changed; read issue_get and retry with its current revision.',
      )
    if (method === METHOD.follow) {
      keys(p, ['managerId', 'id', 'revision', 'state', 'why'])
      // 第二版没有跟进开关：旧连接照收，不起作用，回读总是 on
      if (actor === 'manager')
        invalid(
          'Follow-up was removed: comments on open issues always wake you; closed issues never do.',
        )
      return { issue: before }
    }
    const legacyPatch = p.patch
    if (
      method === METHOD.update &&
      actor === 'user' &&
      before.kind === 'ordinary' &&
      isObject(legacyPatch) &&
      Object.keys(legacyPatch).length > 0 &&
      Object.keys(legacyPatch).every((key) => key === 'status' || key === 'followUp') &&
      (legacyPatch.followUp === undefined ||
        legacyPatch.followUp === 'on' ||
        legacyPatch.followUp === 'off') &&
      (legacyPatch.status === undefined ||
        (['open', 'in_progress', 'blocked', 'resolved', 'closed'].includes(
          String(legacyPatch.status),
        ) &&
          legacyClientIssueStatus(String(legacyPatch.status), !!before.outcome).action === 'none'))
    ) {
      keys(p, ['managerId', 'id', 'revision', 'patch', 'why'])
      if (p.why !== undefined) text(p.why, 'why')
      // 老客户端的无效状态写入也不能改版本、已读位置或审计。
      return { issue: before }
    }
    let event: ManagerIssueActivityNotification | undefined
    let change: ManagerIssueChangedNotification['change'] = 'updated'
    let closeAs: { outcome: 'done' | 'dropped' } | null = null
    let reopen = false
    const result = this.idempotent(managerId, actor, method, p, () => {
      const at = managerNow()
      const meta = (this.store.issueMeta(managerId, before.id) as Meta | null) ?? {
        revision: 0,
        updatedAt: before.updatedAt,
      }
      if (method === METHOD.comment) {
        keys(p, [
          'managerId',
          'id',
          'revision',
          'body',
          'replyTo',
          'idempotencyKey',
          'why',
          'commentId',
          'commentRevision',
        ])
        const body = text(p.body, 'body')
        const previous =
          p.commentId === undefined
            ? undefined
            : before.discussion.comments.find((c) => c.id === p.commentId)
        if (p.commentId !== undefined || p.commentRevision !== undefined) {
          if (!previous) fail('unknownComment', 'The comment does not belong to this issue.')
          if (previous!.author.kind !== actor)
            fail('issueForbidden', 'You may edit only your own comments.')
          if (previous!.revision !== p.commentRevision)
            fail('issueCommentConflict', 'The comment changed; read it again.')
        }
        if (
          p.replyTo !== undefined &&
          p.replyTo !== null &&
          !before.discussion.comments.some((c) => c.id === p.replyTo)
        )
          fail('unknownComment', 'Reply comment does not belong to this issue.')
        const comment: ManagerIssueComment = {
          id: previous?.id ?? randomUUID(),
          revision: (previous?.revision ?? 0) + 1,
          author: { kind: actor },
          body,
          replyTo: previous?.replyTo ?? (typeof p.replyTo === 'string' ? p.replyTo : null),
          createdAt: previous?.createdAt ?? at,
          updatedAt: at,
        }
        this.store.saveIssueComment(managerId, before.id, comment.id, comment)
        this.store.saveIssueMeta(managerId, before.id, { ...meta, updatedAt: at })
        this.store.recordIssue(
          managerId,
          before.id,
          actor,
          previous ?? null,
          { commentId: comment.id, body, revision: comment.revision },
          typeof p.why === 'string' ? p.why : previous ? 'Comment edited' : 'Comment added',
        )
        if (!previous && isManagerIssueNumber(before.id))
          this.owner.issueEvents.append(
            managerId,
            before.id,
            null,
            'comment',
            { kind: actor },
            {
              commentId: comment.id,
              preview: Array.from(body).slice(0, 160).join(''),
            },
          )
        if (!previous && before.kind !== 'ordinary')
          this.writes.itemDiscussed(
            managerId,
            this.owner.posts.current(managerId, before.id),
            comment.id,
            'comment',
            actor,
            comment.createdAt,
          )
        event = this.event(managerId, before, actor, 'issue-comment', comment)
        change = 'commented'
      } else {
        keys(p, ['managerId', 'id', 'revision', 'patch', 'why'])
        const patch = fields(p.patch)
        keys(patch, [
          'title',
          'body',
          'origin',
          'status',
          'followUp',
          'waitingOn',
          'source',
          'related',
          'discussionOpened',
          'summary',
          'wait',
          'ackFailure',
        ])
        if (
          before.kind !== 'ordinary' &&
          Object.keys(patch).some((key) => key !== 'discussionOpened')
        )
          fail(
            'issueTypeMismatch',
            'Use the special issue quick actions or post_reply to edit this issue.',
          )
        const why = p.why === undefined && actor === 'user' ? 'Issue updated' : text(p.why, 'why')
        if (patch.followUp !== undefined && patch.followUp !== 'on' && patch.followUp !== 'off')
          invalid('Invalid followUp.')
        if (patch.followUp !== undefined && actor === 'manager')
          invalid(
            'Follow-up was removed: comments on open issues always wake you; closed issues never do.',
          )
        if (
          patch.status !== undefined &&
          !['open', 'in_progress', 'blocked', 'resolved', 'closed'].includes(String(patch.status))
        )
          invalid('Invalid issue status.')
        if (patch.waitingOn !== undefined) {
          if (actor !== 'manager')
            fail('issueForbidden', 'Only the manager can mark whose move is next.')
          invalid(
            'waitingOn was removed: Litch derives who is waiting from decisions, requests and lines. Raise a decision if you need the user.',
          )
        }
        if (patch.discussionOpened !== undefined && patch.discussionOpened !== true)
          invalid('discussionOpened can only be true.')
        if (patch.discussionOpened === true) meta.discussionOpened = true
        if (patch.status !== undefined) {
          const ended = !!before.outcome
          const action = legacyClientIssueStatus(String(patch.status), ended)
          if (actor === 'manager' && action.action !== 'close')
            invalid(
              'Issue state is derived by Litch. Use wait {on, what, checkAt} for external waits, or issue_close.',
            )
          if (action.action === 'close') closeAs = { outcome: action.outcome }
          else if (action.action === 'reopen') reopen = true
        }
        if (before.kind === 'ordinary') {
          const id = before.id as ManagerIssueNumber
          const body = this.writes.body(managerId, id) as IssueBodyV2
          const fieldsChanged: ('title' | 'body' | 'origin')[] = []
          let originChanged: { from: ManagerIssueOrigin; to: ManagerIssueOrigin } | undefined
          if (patch.title !== undefined && patch.title !== body.title) {
            body.title = text(patch.title, 'title')
            fieldsChanged.push('title')
          }
          if (patch.body !== undefined && patch.body !== body.body) {
            body.body = text(patch.body, 'body', false)
            fieldsChanged.push('body')
          }
          if (patch.origin !== undefined) {
            const nextOrigin = validOrigin(patch.origin)
            const prevOrigin = this.owner.issueIndex.originOf(managerId, id, body)
            if (body.origin !== nextOrigin) body.origin = nextOrigin
            if (nextOrigin !== prevOrigin) {
              fieldsChanged.push('origin')
              originChanged = { from: prevOrigin, to: nextOrigin }
            }
          }
          if (patch.wait !== undefined) {
            if (patch.wait === null) delete body.wait
            else body.wait = validWait(patch.wait, at)
            this.owner.issueEvents.append(
              managerId,
              id,
              null,
              'wait',
              { kind: who },
              {
                wait: body.wait ?? null,
                ...(patch.wait === null ? { cleared: 'manager' as const } : {}),
              },
            )
          }
          if (patch.ackFailure !== undefined) {
            const threadId = text(patch.ackFailure, 'ackFailure')
            const line = this.owner.issueIndex.context(managerId).lines().get(threadId)
            if (!line || line.issue !== id) invalid(`${threadId} is not a line of ${id}.`)
            this.owner.issueEvents.append(
              managerId,
              id,
              `thread:${threadId}`,
              'line_ack',
              { kind: who },
              {
                threadId,
                title: line.title,
              },
            )
          }
          this.store.saveIssue(managerId, id, body)
          if (fieldsChanged.length)
            this.owner.issueEvents.append(
              managerId,
              id,
              null,
              'edited',
              { kind: who },
              {
                fields: fieldsChanged,
                ...(originChanged ? { origin: originChanged } : {}),
              },
            )
          if (patch.summary !== undefined)
            this.writes.setSummary(managerId, id, validSummary(patch.summary), who, false)
          if (actor === 'manager' && Object.keys(patch).length)
            this.writes.triaged(managerId, id, 'manager')
          this.links(managerId, id, patch, actor)
          if (
            actor === 'user' &&
            fieldsChanged.some((field) => field === 'title' || field === 'body')
          ) {
            event = this.event(managerId, this.get(managerId, id, false), actor, 'issue-updated')
          }
        }
        this.store.saveIssueMeta(managerId, before.id, {
          ...meta,
          revision: meta.revision + 1,
          updatedAt: at,
        })
        this.store.recordIssue(
          managerId,
          before.id,
          actor,
          { revision: before.revision },
          { patch },
          why,
        )
        if (actor === 'manager')
          event = this.event(
            managerId,
            this.get(managerId, before.id, false),
            actor,
            'issue-updated',
          )
        if (closeAs) {
          this.writes.close(managerId, before.id, closeAs.outcome, why, undefined, who)
          change = 'status'
        } else if (reopen) {
          this.writes.reopen(managerId, before.id, why, who)
          change = 'status'
        }
      }
      this.touched(managerId, actor, [before.id])
      if (isManagerIssueNumber(before.id)) this.owner.issueIndex.touch(managerId, [before.id])
      const issue = this.get(managerId, before.id)
      return {
        issue,
        ...(note ? { note } : {}),
        ...(closeAs && actor === 'manager'
          ? { note: 'status is derived now; use issue_close/issue_reopen.' }
          : {}),
      }
    })
    this.broadcast(managerId, result.issue, change, event)
    return result
  }
  /** 迁移留下的一次性事件：补上会话树里的未归类线和卡，排进投递（经理被停止的下次启动时收到）。 */
  finishMigration(managerId: string): void {
    const row = this.store.db
      .prepare('SELECT body FROM issue_v2_pending WHERE manager_id=?')
      .get(managerId)
    if (!row) return
    const input = JSON.parse(String(row.body)) as ManagerIssueV2PendingInput
    const entries = this.owner.issueReads.unassignedEntries(
      this.owner.issueIndex.context(managerId),
    )
    const text = managerIssueMigratedText({
      unassigned: {
        decisions: input.decisions,
        requests: input.requests,
        suggestions: entries.flatMap((entry) =>
          entry.kind === 'object' && entry.head.kind === 'suggestion' ? [entry.head.id] : [],
        ),
        todos: input.todos,
        lines: entries.flatMap((entry) => (entry.kind === 'line' ? [entry.line.threadId] : [])),
      },
      waitingOnUser: input.waitingOnUser,
      followUpResumed: input.followUpResumed,
      blocked: input.blocked,
      todosLostNotes: input.todosLostNotes as ManagerTodoId[],
    })
    this.store.transaction(() => {
      this.store.enqueue(
        managerId,
        formatSessionEvent({ kind: 'manager-issue', notes: [], manager: { managerId, text } }),
      )
      this.store.db.prepare('DELETE FROM issue_v2_pending WHERE manager_id=?').run(managerId)
    })
  }
}
