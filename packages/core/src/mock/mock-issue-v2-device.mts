// 模拟核心里的“设备”：按协议形状（秒）回答 issue 第二版的方法，背后是 sample-issue-v2.mts 的示例。
// 核心的真缓存（device/manager-issue-v2.mts）对着它跑，所以预览里的分组分页、就地更新、乐观写入与真设备同一套代码。
// 状态推导是设备规则（packages/device/src/manager-issue-state.mts）的简化版：线、外部、经理的事实写定在示例里，
// 需要你按看板对象的实时状态算。

import { managerRequestStatus } from '../../../protocol/src/manager.mjs'
import {
  ISSUE_IDLE_SECONDS,
  isManagerIssueNumber,
  isManagerIssueOrigin,
  legacyIssueStatus,
  MANAGER_ISSUE_CAPTURE_TITLE_LIMIT,
  MANAGER_ISSUE_DETAIL_EVENTS,
  MANAGER_ISSUE_IDS_MAX,
  MANAGER_ISSUE_RELATED_EVENT_KINDS,
  MANAGER_ISSUE_STALE_EVENT_KINDS,
  MANAGER_ISSUE_TALK_EVENT_KINDS,
  type ManagerIssueContents,
  type ManagerIssueEvent,
  type ManagerIssueEventActor,
  type ManagerIssueEventBodies,
  type ManagerIssueEventKind,
  type ManagerIssueHeadV2,
  type ManagerIssueLine,
  type ManagerIssueListCounts,
  type ManagerIssueListParams,
  type ManagerIssueMembership,
  type ManagerIssueNumber,
  type ManagerIssueOpenState,
  type ManagerIssueOrigin,
  type ManagerIssueStateWhy,
  type ManagerIssueUnassignedEntry,
  parseManagerIssueChatTimelineCursor,
} from '../../../protocol/src/manager-issue-v2.mjs'
import type { ManagerIssue } from '../../../protocol/src/manager-issues.mjs'
import type { ManagerObjectHead } from '../../../protocol/src/manager-paging.mjs'
import type { ManagerPostId } from '../../../protocol/src/manager-posts.mjs'
import { ChannelError } from '../channel/protocol.mjs'
import type { ManagerBoardView } from '../model-manager.mjs'
import { compareManagerIssueEvents } from '../projection/manager-issue-chat.mjs'
import { isExternalIssue, normalizeIssueOrigins } from '../projection/manager-issue-v2-list.mjs'
import { type IssueV2Seed, type IssueV2SeedIssue, seedEvents } from './sample-issue-v2.mjs'

export interface FakeIssue extends Omit<IssueV2SeedIssue, 'events'> {
  revision: number
  events: ManagerIssueEvent[]
  comments: ManagerIssue['discussion']['comments']
}
type Member = IssueV2Seed['members'][string]

const STALE = new Set<ManagerIssueEventKind>(MANAGER_ISSUE_STALE_EVENT_KINDS)
const TALK = new Set<ManagerIssueEventKind>(MANAGER_ISSUE_TALK_EVENT_KINDS)
const RELATED = new Set<ManagerIssueEventKind>(MANAGER_ISSUE_RELATED_EVENT_KINDS)
const seconds = (ms: number) => Math.floor(ms / 1000)
const number = (id: string) => Number(id.slice(2))

/** 一个经理的模拟 issue 库 */
export class FakeIssueDevice {
  readonly issues = new Map<ManagerIssueNumber, FakeIssue>()
  readonly members = new Map<string, Member>()
  readonly seed: IssueV2Seed
  readonly board: () => ManagerBoardView | null
  readonly now: () => number
  readonly issueChat: boolean
  private seq = 0
  constructor(
    seed: IssueV2Seed,
    board: () => ManagerBoardView | null,
    now: () => number,
    issueChat = false,
  ) {
    this.seed = seed
    this.board = board
    this.now = now
    this.issueChat = issueChat
    for (const issue of seed.issues) {
      const events = seedEvents(issue, () => ++this.seq)
      const comments = [...(issue.comments ?? [])]
      const known = new Set(comments.map((one) => one.id))
      for (const event of events) {
        if (event.kind !== 'comment' || known.has(event.body.commentId)) continue
        known.add(event.body.commentId)
        comments.push({
          id: event.body.commentId,
          revision: 1,
          author: { kind: event.actor.kind === 'manager' ? 'manager' : 'user' },
          body: event.body.preview,
          replyTo: null,
          createdAt: event.at,
          updatedAt: event.at,
        })
      }
      this.issues.set(issue.id, {
        ...issue,
        revision: 1,
        events,
        comments,
      })
    }
    for (const [id, member] of Object.entries(seed.members)) this.members.set(id, member)
  }

  // ---------- 看板对象 ----------

  /** 看板对象的卡头（秒），带归属；看板上没有的为 null */
  objectHead(id: string): ManagerObjectHead | null {
    const board = this.board()
    if (!board) return null
    const member = this.members.get(id)
    const membership = {
      issue: member?.issue ?? null,
      relatedIssues: member?.related ?? [],
      issueTitle: member?.issue ? (this.issues.get(member.issue)?.title ?? null) : null,
    }
    const decision = board.decisions.find((one) => one.id === id)
    if (decision)
      return {
        id: decision.id,
        kind: 'decision',
        title: decision.title,
        preview: decision.background.slice(0, 160),
        status: decision.status,
        pending: decision.status === 'open',
        revision: decision.revision,
        createdAt: seconds(decision.createdAt),
        updatedAt: seconds(decision.updatedAt),
        ...membership,
      }
    const request = board.requests?.find((one) => one.id === id)
    if (request) {
      const status = managerRequestStatus(request)
      return {
        id: request.id,
        kind: 'request',
        title: request.title,
        preview: request.description.slice(0, 160),
        status,
        pending: status === 'open',
        revision: request.revision,
        createdAt: seconds(request.createdAt),
        updatedAt: seconds(request.updatedAt),
        ...membership,
      }
    }
    const post = board.posts?.find((one) => one.id === id)
    if (post && (post.kind === 'report' || post.kind === 'suggestion')) {
      const status =
        post.kind === 'report'
          ? post.unread
            ? 'unread'
            : 'read'
          : String(post.fields.status ?? 'pending')
      return {
        id: post.id,
        kind: post.kind,
        title: post.title,
        preview: post.body.slice(0, 160),
        status,
        pending: post.kind === 'report' ? !!post.unread : ['pending', 'endorsed'].includes(status),
        revision: post.revision,
        createdAt: seconds(post.createdAt),
        updatedAt: seconds(post.updatedAt),
        ...membership,
      }
    }
    return this.seed.looseObjects.find((one) => one.id === id) ?? null
  }
  /** 需要你：未答决策、未处理请你做、待开始建议（报告不算） */
  private open(head: ManagerObjectHead | null) {
    return !!head && head.kind !== 'report' && head.pending
  }
  needsOf(issue: FakeIssue) {
    const owned: ManagerObjectHead[] = []
    const related: ManagerObjectHead[] = []
    for (const [id, member] of this.members) {
      const head = this.objectHead(id)
      if (!this.open(head)) continue
      if (member.issue === issue.id) owned.push(head!)
      else if (member.related?.includes(issue.id)) related.push(head!)
    }
    return { owned, related }
  }

  // ---------- 推导与列表头 ----------

  lastActivity(issue: FakeIssue) {
    return Math.max(
      issue.createdAt,
      issue.summary?.at ?? 0,
      ...issue.events.map((event) => event.at),
      ...issue.todos.map((todo) => todo.updatedAt),
    )
  }
  derive(
    issue: FakeIssue,
    now = this.now(),
  ): {
    state: ManagerIssueHeadV2['state']
    why: ManagerIssueStateWhy
    since: number
  } {
    const last = this.lastActivity(issue)
    if (issue.outcome) return { state: 'ended', why: issue.outcome, since: issue.ended?.at ?? last }
    const needs = this.needsOf(issue)
    const pending = [...needs.owned, ...needs.related]
    if (pending.length)
      return {
        state: 'waiting',
        why: 'needs',
        since: Math.max(...pending.map((one) => one.updatedAt)),
      }
    const facts = issue.facts
    if (facts.lineFailed) return { state: 'stuck', why: 'line_failed', since: last }
    if (facts.managerDown) return { state: 'stuck', why: 'manager_down', since: last }
    if (facts.lineRunning) return { state: 'active', why: 'line', since: last }
    if (facts.manager) return { state: 'active', why: 'manager', since: last }
    if (facts.externalCi) return { state: 'stuck', why: 'external_ci', since: last }
    if (issue.wait)
      return {
        state: 'stuck',
        why: `external_${issue.wait.on}` as ManagerIssueStateWhy,
        since: issue.wait.at,
      }
    return last >= now - ISSUE_IDLE_SECONDS
      ? { state: 'active', why: 'recent', since: last }
      : { state: 'stuck', why: 'idle', since: last }
  }
  head(issue: FakeIssue, now = this.now()): ManagerIssueHeadV2 {
    const { state, why, since } = this.derive(issue, now)
    const needs = this.needsOf(issue)
    const summaryAt = issue.summary?.at ?? 0
    const makesStale = (event: ManagerIssueEvent) =>
      event.at > summaryAt &&
      STALE.has(event.kind) &&
      ((event.kind !== 'comment' && event.kind !== 'item_discussed') || event.actor.kind === 'user')
    const stale = issue.events.some(makesStale)
    issue.userInvolved ||=
      issue.author === 'user' ||
      issue.events.some(
        (event) =>
          event.actor.kind === 'user' &&
          (event.kind === 'comment' ||
            event.kind === 'user_words' ||
            event.kind === 'item_discussed' ||
            (event.kind === 'item_resolved' &&
              ['answered', 'delivered', 'replied', 'started'].includes(event.body.result))),
      )
    return {
      id: issue.id,
      title: issue.title,
      author: issue.author,
      origin: issue.origin,
      revision: issue.revision,
      createdAt: issue.createdAt,
      updatedAt: this.lastActivity(issue),
      unread: false,
      sources: issue.sources,
      ...(this.issueChat ? { userInvolved: issue.userInvolved } : {}),
      replyOwed: issue.replyOwed && state !== 'ended',
      todos: {
        open: issue.todos.filter((todo) => todo.state === 'open').length,
        total: issue.todos.length,
      },
      state,
      stateWhy: why,
      stateSince: since,
      summary: issue.summary ? { ...issue.summary, stale } : null,
      latest: this.issueChat
        ? ([...issue.events].sort(compareManagerIssueEvents)[0] ?? null)
        : (issue.events.at(-1) ?? null),
      needs: { count: needs.owned.length + needs.related.length, related: needs.related.length },
      lines: {
        running: issue.lines.filter((line) => line.running).length,
        failed: issue.lines.filter((line) => line.failed).length,
        total: issue.lines.length,
      },
      ...(issue.wait ? { wait: issue.wait } : {}),
      ...(issue.capture ? { capture: issue.capture } : {}),
      ...(issue.outcome ? { outcome: issue.outcome } : {}),
      ...(issue.mergedInto ? { mergedInto: issue.mergedInto } : {}),
      ...(issue.ended ? { ended: issue.ended } : {}),
    }
  }

  // ---------- 列表 ----------

  private matchesBase(head: ManagerIssueHeadV2, issue: FakeIssue, p: ManagerIssueListParams) {
    if (p.needs === 'any' && !head.needs.count) return false
    if (p.needs === 'owned' && head.needs.count === head.needs.related) return false
    if (p.needs === 'relatedOnly' && (!head.needs.related || head.needs.related < head.needs.count))
      return false
    if (p.sources?.length) {
      const hit = issue.sources.length
        ? issue.sources.some((source) => p.sources!.includes(source))
        : p.sources.includes('none')
      if (!hit) return false
    }
    if (p.untriaged && !(issue.capture && !issue.capture.triaged)) return false
    if (p.relatedTo) {
      const other = this.issues.get(p.relatedTo)
      if (!issue.related.includes(p.relatedTo) && !other?.related.includes(issue.id)) return false
    }
    if (p.text) {
      const text = p.text.toLowerCase()
      const hay = [issue.id, issue.title, issue.summary?.text ?? '', issue.body.slice(0, 1000)]
        .join('\n')
        .toLowerCase()
      if (!hay.includes(text) && issue.id !== `X-${text}`) return false
    }
    return true
  }

  query(p: ManagerIssueListParams) {
    if (
      p.origins !== undefined &&
      (!Array.isArray(p.origins) || !p.origins.every(isManagerIssueOrigin))
    )
      throw new ChannelError('invalid', 'Invalid origins.')
    const origins = normalizeIssueOrigins(p.origins)
    const now = this.now()
    const baseRows = [...this.issues.values()]
      .map((issue) => ({ issue, head: this.head(issue, now) }))
      .filter(({ head, issue }) => this.matchesBase(head, issue, p))
    const byOrigin: Record<ManagerIssueOrigin, number> = {
      feishu: 0,
      github: 0,
      user: 0,
      manager: 0,
      other: 0,
    }
    for (const { head } of baseRows)
      if (head.state !== 'ended' && head.origin) byOrigin[head.origin]++
    const rows = origins.length
      ? baseRows.filter(({ issue }) => origins.includes(issue.origin))
      : baseRows
    const unassigned = this.unassignedEntries()
    const counts: ManagerIssueListCounts = {
      waiting: 0,
      stuck: 0,
      active: 0,
      ended: 0,
      none: unassigned.length,
      noneNeeds: unassigned.filter((one) => one.kind === 'object' || one.kind === 'lineRequest')
        .length,
      untriaged: 0,
      needsYou: this.needsYou(),
      byOrigin,
      ...(this.issueChat ? { external: 0 } : {}),
    }
    const audience =
      this.issueChat &&
      p.scope === 'open' &&
      !origins.length &&
      !p.sources?.length &&
      !p.relatedTo &&
      !p.text
        ? p.audience
        : undefined
    const matchesAudience = (head: ManagerIssueHeadV2) =>
      !audience || (audience === 'mine' ? !isExternalIssue(head) : isExternalIssue(head))
    for (const { head } of rows) {
      if (head.state === 'ended' || matchesAudience(head)) counts[head.state]++
      if (counts.external !== undefined && isExternalIssue(head)) counts.external++
      if (head.capture && !head.capture.triaged) counts.untriaged++
    }
    // 按编号批量取：忽略其余筛选与分页，不论结束与否，按给出的顺序返回存在的
    if (p.ids) {
      if (p.ids.length > MANAGER_ISSUE_IDS_MAX)
        throw new ChannelError('invalid', `ids takes at most ${MANAGER_ISSUE_IDS_MAX} issues.`)
      const entries = p.ids.flatMap((id) => {
        const issue = this.issues.get(id)
        return issue ? [this.head(issue, now)] : []
      })
      return { entries, total: entries.length, nextCursor: null, counts, now }
    }
    const scoped = rows.filter(({ head }) =>
      p.scope === 'ended'
        ? head.state === 'ended'
        : head.state !== 'ended' &&
          matchesAudience(head) &&
          (!p.states?.length || p.states.includes(head.state as ManagerIssueOpenState)),
    )
    const rank = { waiting: 0, stuck: 1, active: 2, ended: 3 }
    const key = (head: ManagerIssueHeadV2) =>
      p.scope === 'ended'
        ? (head.ended?.at ?? head.updatedAt)
        : p.order === 'updated'
          ? head.updatedAt
          : p.order === 'newest'
            ? head.createdAt
            : head.stateSince
    scoped.sort(
      (a, b) =>
        (p.scope === 'open' && p.order === 'attention'
          ? rank[a.head.state] - rank[b.head.state]
          : 0) ||
        key(b.head) - key(a.head) ||
        number(b.head.id) - number(a.head.id),
    )
    const offset = Number(p.cursor ?? 0)
    const limit = Math.min(p.limit ?? 30, 100)
    return {
      entries: scoped.slice(offset, offset + limit).map(({ head }) => head),
      total: scoped.length,
      nextCursor: offset + limit < scoped.length ? String(offset + limit) : null,
      counts,
      now,
    }
  }

  needsYou() {
    let count = this.seed.lineRequests.length
    for (const id of this.members.keys()) if (this.open(this.objectHead(id))) count++
    for (const head of this.seed.looseObjects) if (this.open(head)) count++
    return count
  }

  unassignedEntries(): ManagerIssueUnassignedEntry[] {
    const entries: ManagerIssueUnassignedEntry[] = []
    for (const [id, member] of this.members) {
      if (member.issue) continue
      const head = this.objectHead(id)
      if (head && this.open(head))
        entries.push({
          kind: 'object',
          head,
          origin: member.noIssueLine ? 'noIssueLine' : 'migrated',
        })
    }
    for (const head of this.seed.looseObjects)
      if (!this.members.get(head.id)?.issue && this.open(head))
        entries.push({ kind: 'object', head, origin: 'noIssueLine' })
    for (const todo of this.seed.looseTodos)
      if (!todo.issue && todo.state === 'open')
        entries.push({ kind: 'todo', todo, origin: 'migrated' })
    for (const { line, origin } of this.seed.looseLines)
      entries.push({ kind: 'line', line, origin })
    for (const request of this.seed.lineRequests)
      if (!this.lineMembership(request.threadId)?.issue?.startsWith('X-'))
        entries.push({ kind: 'lineRequest', ...request, origin: 'noIssueLine' })
    return entries
  }

  // ---------- 工作线 ----------
  // 线放在所属 issue 的 lines 里，不属于任何 issue 的放在 looseLines；相关记在成员表的 thread:<id> 上。

  private lineAt(threadId: string) {
    for (const issue of this.issues.values()) {
      const line = issue.lines.find((one) => one.threadId === threadId)
      if (line) return { line, owner: issue, loose: null }
    }
    const loose = this.seed.looseLines.find((one) => one.line.threadId === threadId)
    return loose ? { line: loose.line, owner: null, loose } : null
  }

  /** 示例里的全部工作线（看板的工作线页与它对齐） */
  allLines(): ManagerIssueLine[] {
    return [
      ...[...this.issues.values()].flatMap((issue) => issue.lines),
      ...this.seed.looseLines.map((one) => one.line),
    ]
  }

  /** 线的归属，与详情里列的线同源；不挂 issue 的线是 'none'，迁移遗留是 null；不认识的线为 null */
  lineMembership(threadId: string): ManagerIssueMembership | null {
    const at = this.lineAt(threadId)
    if (!at) return null
    return {
      issue: at.owner?.id ?? (at.loose?.origin === 'noIssueLine' ? 'none' : null),
      relatedIssues: this.members.get(`thread:${threadId}`)?.related ?? [],
    }
  }

  /** 把线挪到另一个 issue，或标成不挂 issue；返回原来的 issue */
  moveLine(threadId: string, to: FakeIssue | null): ManagerIssueNumber | null {
    const at = this.lineAt(threadId)
    if (!at) throw new ChannelError('notFound', `${threadId} is not a line of this manager.`)
    if (at.owner) at.owner.lines = at.owner.lines.filter((one) => one.threadId !== threadId)
    if (at.loose) this.seed.looseLines.splice(this.seed.looseLines.indexOf(at.loose), 1)
    if (to) to.lines = [...to.lines, at.line]
    else this.seed.looseLines.push({ line: at.line, origin: 'noIssueLine' })
    return at.owner?.id ?? null
  }

  unassigned(cursor?: string, limit = 30) {
    const all = this.unassignedEntries()
    const offset = Number(cursor ?? 0)
    return {
      entries: all.slice(offset, offset + limit),
      total: all.length,
      needs: all.filter((entry) => entry.kind === 'object' || entry.kind === 'lineRequest').length,
      nextCursor: offset + limit < all.length ? String(offset + limit) : null,
    }
  }

  // ---------- 写入时间线 ----------

  record<K extends ManagerIssueEventKind>(
    issue: FakeIssue,
    kind: K,
    actor: ManagerIssueEventActor,
    body: ManagerIssueEventBodies[K],
    objectId: string | null = null,
  ) {
    issue.events.push({
      seq: ++this.seq,
      issueId: issue.id,
      objectId,
      at: this.now(),
      actor,
      kind,
      body,
    } as ManagerIssueEvent)
    issue.revision++
  }

  issue(id: string): FakeIssue {
    const issue = isManagerIssueNumber(id) ? this.issues.get(id) : undefined
    if (!issue) throw new ChannelError('notFound', `${id} is not an issue of this manager.`)
    return issue
  }

  timeline(id: string, filter: 'all' | 'talk' = 'all', cursor?: string, limit = 30) {
    const issue = this.issue(id)
    const visible = this.issueChat
      ? [
          ...issue.events,
          ...[...this.issues.values()]
            .filter((other) => other.id !== id)
            .flatMap((other) =>
              other.events.flatMap((event) =>
                event.objectId &&
                RELATED.has(event.kind) &&
                this.members.get(event.objectId)?.related?.includes(issue.id)
                  ? [{ ...event, via: { related: other.id } }]
                  : [],
              ),
            ),
        ]
      : issue.events
    const own = visible.filter((event) => filter === 'all' || TALK.has(event.kind))
    if (this.issueChat) {
      const key = cursor ? parseManagerIssueChatTimelineCursor(cursor) : null
      if (cursor && !key) throw new ChannelError('invalid', 'Invalid timeline cursor')
      const older = own
        .sort(compareManagerIssueEvents)
        .filter((event) => !key || event.at < key[0] || (event.at === key[0] && event.seq < key[1]))
      const entries = older.slice(0, limit)
      const discussions: Partial<Record<ManagerPostId, number>> = {}
      for (const event of entries)
        if (
          event.kind === 'item_created' ||
          event.kind === 'item_resolved' ||
          event.kind === 'item_discussed'
        )
          discussions[event.body.id] = [...this.issues.values()].reduce(
            (count, one) =>
              count +
              one.events.filter((e) => e.kind === 'item_discussed' && e.body.id === event.body.id)
                .length,
            0,
          )
      const last = entries.at(-1)
      return {
        entries,
        nextCursor: last && older.length > limit ? JSON.stringify([last.at, last.seq]) : null,
        discussions,
      }
    }
    const ordered = [...own].sort((a, b) => b.seq - a.seq)
    const offset = Number(cursor ?? 0)
    return {
      entries: ordered.slice(offset, offset + limit),
      nextCursor: offset + limit < ordered.length ? String(offset + limit) : null,
    }
  }

  /** 快速记录的标题与正文：首行作标题（超长截断、整行进正文），其余进正文 */
  static captureText(text: string) {
    const [first = '', ...rest] = text.trim().split('\n')
    const line = first.trim()
    const long = [...line].length > MANAGER_ISSUE_CAPTURE_TITLE_LIMIT
    const title = long ? [...line].slice(0, MANAGER_ISSUE_CAPTURE_TITLE_LIMIT).join('') : line
    return { title, body: [...(long ? [line] : []), ...rest].join('\n').trim() }
  }

  /** issue/read：第一版的 issue 形状带上第二版字段，加对象集、待办、线、最近时间线 */
  read(id: string): { issue: ManagerIssue; contents: ManagerIssueContents } {
    const issue = this.issue(id)
    const head = this.head(issue)
    const needs = this.needsOf(issue)
    const heads = [...this.members.keys()]
      .map((one) => this.objectHead(one))
      .filter((one): one is ManagerObjectHead => !!one)
      .filter((one) => one.issue === issue.id || one.relatedIssues?.includes(issue.id))
    const related = new Set([
      ...issue.related,
      ...[...this.issues.values()]
        .filter((one) => one.related.includes(issue.id))
        .map((one) => one.id),
    ])
    const summaryAt = issue.summary?.at ?? 0
    const status = legacyIssueStatus(head.state, head.outcome)
    const {
      id: _id,
      title: _title,
      author: _author,
      revision: _revision,
      createdAt: _c,
      updatedAt,
      unread: _u,
      sources: _s,
      replyOwed: _r,
      todos: _t,
      ...fields
    } = head
    return {
      issue: {
        id: issue.id,
        kind: 'ordinary',
        title: issue.title,
        body: issue.body,
        status,
        stateGroup: head.state === 'ended' ? 'closed' : 'open',
        author: { kind: issue.author },
        revision: issue.revision,
        createdAt: issue.createdAt,
        updatedAt,
        followUp: { state: 'on', changedAt: issue.createdAt, changedBy: 'manager' },
        discussion: { comments: issue.comments, questions: [], summary: null },
        relations: [],
        timeline: [],
        quick: {},
        unread: false,
        ...fields,
        ...(issue.externalRefs ? { externalRefs: issue.externalRefs } : {}),
        ...(issue.intakeMandates ? { intakeMandates: issue.intakeMandates } : {}),
      },
      contents: {
        needs: [
          ...needs.owned.map((one) => ({ kind: 'object' as const, head: one, related: false })),
          ...needs.related.map((one) => ({ kind: 'object' as const, head: one, related: true })),
        ],
        items: heads.filter((one) => one.kind !== 'report'),
        reports: heads.filter((one) => one.kind === 'report'),
        todos: issue.todos,
        lines: issue.lines,
        related: [...related].flatMap((one) => {
          const other = this.issues.get(one)
          if (!other) return []
          const derived = this.derive(other)
          return [{ id: other.id, title: other.title, state: derived.state, stateWhy: derived.why }]
        }),
        mergedFrom: [...this.issues.values()]
          .filter((one) => one.mergedInto === issue.id)
          .map((one) => one.id),
        timeline: this.timeline(issue.id, 'all', undefined, MANAGER_ISSUE_DETAIL_EVENTS),
        staleBy: issue.summary
          ? issue.events.filter(
              (event) =>
                event.at > summaryAt &&
                STALE.has(event.kind) &&
                ((event.kind !== 'comment' && event.kind !== 'item_discussed') ||
                  event.actor.kind === 'user'),
            )
          : [],
        feishuThreads: issue.feishuThreads ?? [],
        noReply: [],
      },
    }
  }
}
