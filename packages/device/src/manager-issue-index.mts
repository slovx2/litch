// issue_state：每个 X-n 一行推导结果，写事实的同一事务里 touch 重算（只读它自己的对象集），
// 列表首屏和翻页只查这张窄表。闲置是唯一随时间变的部分，读时按 last_activity 当场判。
import {
  isManagerIssueOrigin,
  MANAGER_ISSUE_SEARCH_BODY_CHARS,
  MANAGER_ISSUE_STALE_EVENT_KINDS,
  MANAGER_ISSUE_STATE_RANK,
  type ManagerIssueEvent,
  type ManagerIssueHeadV2,
  type ManagerIssueNumber,
  type ManagerIssueOrigin,
  type ManagerIssueOutcome,
  type ManagerIssueOverview,
  type ManagerIssueSource,
  type ManagerIssueStateWhy,
  type ManagerIssueWait,
  managerIssueMemberKind,
  managerThreadMemberId,
} from '../../protocol/src/manager-issue-v2.mjs'
import type { DeviceManagers } from './manager.mjs'
import type { IssueEventScope } from './manager-issue-events.mjs'
import {
  captureMark,
  type IssueBodyV2,
  IssueFactContext,
  resolveIssueOrigin,
} from './manager-issue-facts.mjs'
import { backfillManagerItemDiscussions } from './manager-issue-migrate.mjs'
import {
  type IssueMemberFact,
  type IssueStateBase,
  issueLastActivity,
  issueLinesCount,
  issueNeeds,
  issueStateBase,
  resolveIssueState,
} from './manager-issue-state.mjs'
import { managerNow } from './manager-store.mjs'

/** issue_state.head 里存的列表头部件（不含随时间变的状态与未读）。 */
interface StoredHead {
  title: string
  author: 'user' | 'manager'
  origin: ManagerIssueOrigin
  revision: number
  createdAt: number
  summary: { text: string; at: number; stale: boolean } | null
  latest: ManagerIssueEvent | null
  legacyLatest: ManagerIssueEvent | null
  needs: { count: number; related: number }
  lines: { running: number; failed: number; total: number }
  todos: { open: number; total: number }
  sources: ManagerIssueSource[]
  replyOwed: boolean
  wait?: ManagerIssueWait
  capture?: ReturnType<typeof captureMark>
  outcome?: IssueBodyV2['outcome']
  mergedInto?: ManagerIssueNumber
  ended?: { at: number; by: 'user' | 'manager'; reason: string | null }
}
export interface IssueIndexRow {
  issueId: ManagerIssueNumber
  num: number
  base: 'waiting' | 'stuck' | 'active' | 'ended' | 'soft'
  why: ManagerIssueStateWhy | null
  since: number | null
  rank: number | null
  lastActivity: number
  createdAt: number
  endedAt: number | null
  outcome: string | null
  needsOwned: number
  needsRelated: number
  sources: string
  origin: ManagerIssueOrigin
  untriaged: number
  summaryStale: number
  latestSeq: number | null
  userInvolvedAt: number | null
  searchText: string
  head: StoredHead
}

const SELECT_ROW = 'SELECT * FROM issue_state WHERE manager_id=? AND issue_id=?'
const rowFromDb = (row: Record<string, unknown>): IssueIndexRow => ({
  issueId: String(row.issue_id) as ManagerIssueNumber,
  num: Number(row.num),
  base: String(row.base) as IssueIndexRow['base'],
  why: row.why === null ? null : (String(row.why) as ManagerIssueStateWhy),
  since: row.since === null ? null : Number(row.since),
  rank: row.rank === null ? null : Number(row.rank),
  lastActivity: Number(row.last_activity),
  createdAt: Number(row.created_at),
  endedAt: row.ended_at === null ? null : Number(row.ended_at),
  outcome: row.outcome === null ? null : String(row.outcome),
  needsOwned: Number(row.needs_owned),
  needsRelated: Number(row.needs_related),
  sources: String(row.sources),
  origin: isManagerIssueOrigin(row.origin) ? row.origin : 'other',
  untriaged: Number(row.untriaged),
  summaryStale: Number(row.summary_stale),
  latestSeq: row.latest_seq === null ? null : Number(row.latest_seq),
  userInvolvedAt: row.user_involved_at == null ? null : Number(row.user_involved_at),
  searchText: String(row.search_text),
  head: JSON.parse(String(row.head)) as StoredHead,
})

const stateAt = (
  base: IssueIndexRow['base'],
  why: IssueIndexRow['why'],
  since: number | null,
  lastActivity: number,
  now: number,
) =>
  base === 'soft'
    ? resolveIssueState({ kind: 'soft' }, lastActivity, now)
    : { state: base, why: why as ManagerIssueStateWhy, since: since ?? lastActivity }
export class ManagerIssueIndex {
  readonly owner: DeviceManagers
  /** 等事务提交后再发的 state 通知：managerId → X-n */
  private readonly changed = new Map<string, Set<ManagerIssueNumber>>()
  private flushScheduled = false
  /** 经理正在跑的回合里动过的 X-n 与时间；回合结束清掉 */
  readonly touchedInTurn = new Map<string, Map<ManagerIssueNumber, number>>()
  constructor(owner: DeviceManagers) {
    this.owner = owner
  }
  private get store() {
    return this.owner.store
  }
  private get db() {
    return this.store.db
  }
  context(managerId: string): IssueFactContext {
    return new IssueFactContext(this.owner, managerId)
  }
  /** 本 issue 时间线的读取范围：写在它名下的、归属它的对象（含继承的线和卡）、相关对象、并入它的 X-m。 */
  scope(ctx: IssueFactContext, issueId: ManagerIssueNumber): IssueEventScope {
    const members = this.owner.issueMembers.membersOf(ctx.managerId, issueId)
    const owned = members.filter((row) => row.role === 'owner').map((row) => row.objectId as string)
    for (const line of ctx.lines().values())
      if (line.issue === issueId && !line.ownRow) owned.push(managerThreadMemberId(line.threadId))
    const proposals = ctx.proposals()
    const ownersByProposal = this.owner.issueMembers.owners(
      ctx.managerId,
      proposals.map((p) => `S-${p.id}`),
    )
    const inherited = new Map<string, ManagerIssueNumber>()
    for (const proposal of proposals) {
      const id = `S-${proposal.id}`
      if (ownersByProposal.has(id)) continue
      const issue = ctx.proposalIssue(proposal, undefined)
      if (!issue || issue === 'none') continue
      inherited.set(id, issue)
      if (issue === issueId) owned.push(id)
    }
    const relatedIds = members.filter((row) => row.role === 'related').map((row) => row.objectId)
    const owners = this.owner.issueMembers.owners(ctx.managerId, relatedIds)
    const related = new Map<string, ManagerIssueNumber | null>()
    for (const id of relatedIds) {
      const owner = owners.get(id) ?? inherited.get(id)
      related.set(id, owner && owner !== 'none' ? owner : null)
    }
    return { issueId, owned, related, mergedFrom: ctx.mergedFrom(issueId) }
  }
  mergedFrom(managerId: string, issueId: ManagerIssueNumber): ManagerIssueNumber[] {
    return this.db
      .prepare(
        "SELECT id FROM issues WHERE manager_id=? AND json_extract(body,'$.mergedInto')=? ORDER BY rowid",
      )
      .all(managerId, issueId)
      .map((row) => String(row.id) as ManagerIssueNumber)
  }
  /** 计算一条 X-n 当前生效的来源分类（与索引落盘严格同源）。 */
  originOf(
    managerId: string,
    issueId: ManagerIssueNumber,
    body = this.store.issue(managerId, issueId) as IssueBodyV2 | null,
  ): ManagerIssueOrigin {
    if (isManagerIssueOrigin(body?.origin)) return body.origin
    const githubRow = this.db
      .prepare(
        `SELECT min(coalesce(json_extract(body,'$.createdAt'), ${Number.MAX_SAFE_INTEGER})) AS at
         FROM external_refs WHERE manager_id=? AND issue_id=? AND provider='github'`,
      )
      .get(managerId, issueId)
    const feishuRow = this.db
      .prepare('SELECT min(at) AS at FROM feishu_issue_threads WHERE manager_id=? AND issue_id=?')
      .get(managerId, issueId)
    return resolveIssueOrigin({
      storedOrigin: body?.origin,
      authorKind: body?.author?.kind,
      hasCapture: Boolean(body?.capture),
      githubAt: githubRow?.at == null ? null : Number(githubRow.at),
      feishuAt: feishuRow?.at == null ? null : Number(feishuRow.at),
    })
  }
  /** 重算一个 X-n 的索引行（不写库）。 */
  compute(
    ctx: IssueFactContext,
    issueId: ManagerIssueNumber,
    participation = this.row(ctx.managerId, issueId)?.userInvolvedAt ?? null,
  ): IssueIndexRow | null {
    const managerId = ctx.managerId
    const body = this.store.issue(managerId, issueId) as IssueBodyV2 | null
    if (!body) return null
    const meta = this.store.issueMeta(managerId, issueId) as {
      revision?: number
      userInvolvedAt?: number
    } | null
    const members = this.owner.issueMembers.membersOf(managerId, issueId)
    const facts: IssueMemberFact[] = []
    let todosOpen = 0
    let todosTotal = 0
    for (const member of members) {
      const kind = managerIssueMemberKind(member.objectId)
      if (kind === 'decision' || kind === 'request') {
        const object = this.store.object(managerId, member.objectId) as {
          status?: string
          createdAt?: number
        } | null
        facts.push({
          id: member.objectId,
          role: member.role === 'related' ? 'related' : 'owner',
          pending: object?.status === 'open',
          at: Number(object?.createdAt ?? member.at),
        })
      } else if (kind === 'suggestion') {
        const proposal = this.owner.tree.store.proposal(member.objectId.slice(2))
        facts.push({
          id: member.objectId,
          role: member.role === 'related' ? 'related' : 'owner',
          pending: !!proposal && ctx.proposalPending(proposal),
          at: proposal?.createdAt ?? member.at,
        })
      } else if (kind === 'todo' && member.role === 'owner') {
        const todo = this.store.object(managerId, member.objectId) as { state?: string } | null
        todosTotal++
        if (todo?.state === 'open') todosOpen++
      }
    }
    // 线提的卡没有自己的行时跟线
    const proposals = ctx.proposals()
    const own = this.owner.issueMembers.owners(
      managerId,
      proposals.map((proposal) => `S-${proposal.id}`),
    )
    for (const proposal of proposals) {
      if (own.has(`S-${proposal.id}`)) continue
      if (ctx.proposalIssue(proposal, undefined) !== issueId) continue
      facts.push({
        id: `S-${proposal.id}`,
        role: 'owner',
        pending: ctx.proposalPending(proposal),
        at: proposal.createdAt,
      })
    }
    const lines = [...ctx.lines().values()]
    const scope = this.scope(ctx, issueId)
    const latest = this.owner.issueEvents.latest(managerId, scope)
    const ownLines = lines.filter((line) => line.issue === issueId && !line.archived)
    const lastActivity = issueLastActivity({
      latestEventAt: latest?.at ?? null,
      summaryAt: body.summary?.at ?? null,
      lineActivity: ownLines.map((line) => line.lastActive),
      createdAt: body.createdAt,
    })
    const manager = this.store.manager(managerId)
    const managerStatus = this.owner.lines.snapshots.get(manager?.threadId ?? '')?.status
    const managerError =
      typeof managerStatus === 'object' &&
      managerStatus !== null &&
      (managerStatus as { type?: unknown }).type === 'systemError'
    const session: 'running' | 'idle' | 'down' =
      !manager || manager.status !== 'active' || managerError
        ? 'down'
        : this.owner.tree.occupiesSlot(manager.threadId)
          ? 'running'
          : 'idle'
    const refs = this.db
      .prepare('SELECT number, body FROM external_refs WHERE manager_id=? AND issue_id=?')
      .all(managerId, issueId)
    const queued = this.db
      .prepare('SELECT min(at) AS at FROM issue_deliveries WHERE manager_id=? AND issue_id=?')
      .get(managerId, issueId)
    const externalQueued = refs.length
      ? this.db
          .prepare(`SELECT min(available_at) AS at FROM external_deliveries
      WHERE manager_id=? AND json_extract(body,'$.issueId')=? AND state IN ('queued','sending')`)
          .get(managerId, issueId)
      : null
    const ci = refs.length
      ? this.db
          .prepare(`SELECT min(json_extract(w.body,'$.observation.at')) AS at
        FROM external_run_watches w JOIN external_refs r ON r.provider='github' AND r.repo_id=w.repo_id
        AND r.number=CAST(json_extract(w.body,'$.prRef.number') AS TEXT)
        WHERE r.manager_id=? AND r.issue_id=? AND json_extract(w.body,'$.observation.status') NOT IN ('completed','expired')`)
          .get(managerId, issueId)
      : null
    const reply = refs.length
      ? this.db
          .prepare(`SELECT min(json_extract(a.body,'$.startedAt')) AS at
        FROM external_outbox o JOIN external_write_attempts a ON a.operation_id=o.operation_id
          AND a.attempt=json_extract(o.body,'$.attempts')
        WHERE o.manager_id=? AND json_extract(o.body,'$.issueId')=? AND o.state IN ('sending','unknown')`)
          .get(managerId, issueId)
      : null
    const num = (value: unknown) => (value === null || value === undefined ? null : Number(value))
    const queuedSince = Math.min(num(queued?.at) ?? Infinity, num(externalQueued?.at) ?? Infinity)
    const stateFacts = {
      issueId,
      outcome: body.outcome ?? null,
      endedAt: body.endedAt ?? null,
      members: facts,
      lines,
      manager: {
        session,
        downAt: session === 'down' ? (manager?.endedAt ?? manager?.updatedAt ?? null) : null,
        touchedInTurnAt:
          session === 'running' ? (this.touchedInTurn.get(managerId)?.get(issueId) ?? null) : null,
      },
      deliveries: {
        queuedSince: Number.isFinite(queuedSince) ? queuedSince : null,
        inFlightSince: null,
      },
      untriagedCaptureAt: body.capture && body.capture.triagedAt === null ? body.capture.at : null,
      wait: body.wait ?? null,
      external: { ciWatchSince: num(ci?.at), replyPendingSince: num(reply?.at) },
      lastActivity,
    }
    const base: IssueStateBase = issueStateBase(stateFacts)
    const needs = issueNeeds(stateFacts)
    const lineCount = issueLinesCount(stateFacts)
    const stale =
      !!body.summary &&
      this.owner.issueEvents.staleSince(
        managerId,
        scope,
        body.summary,
        MANAGER_ISSUE_STALE_EVENT_KINDS,
        1,
      ).length > 0
    const userInvolvedAt =
      participation ??
      [
        body.author?.kind === 'user' ? body.createdAt : null,
        meta?.userInvolvedAt ?? null,
        this.owner.issueEvents.firstUserParticipation(managerId, scope),
      ].reduce<number | null>(
        (earliest, at) => (at === null ? earliest : Math.min(earliest ?? at, at)),
        null,
      )
    const sources: ManagerIssueSource[] = refs.length ? ['github'] : []
    let githubAt: number | null = null
    for (const row of refs) {
      const ref = JSON.parse(String(row.body)) as { createdAt?: unknown }
      const at =
        typeof ref.createdAt === 'number' && Number.isFinite(ref.createdAt)
          ? ref.createdAt
          : Number.MAX_SAFE_INTEGER
      githubAt = githubAt === null ? at : Math.min(githubAt, at)
    }
    const feishuRow = this.db
      .prepare('SELECT min(at) AS at FROM feishu_issue_threads WHERE manager_id=? AND issue_id=?')
      .get(managerId, issueId)
    const feishuAt = feishuRow?.at == null ? null : Number(feishuRow.at)
    if (feishuAt !== null) sources.push('feishu')
    const origin = resolveIssueOrigin({
      storedOrigin: body.origin,
      authorKind: body.author?.kind,
      hasCapture: Boolean(body.capture),
      githubAt,
      feishuAt,
    })
    // 与 issue_close 的拒绝条件同源：列表、详情、结束三处说法一致
    const replyOwed =
      refs.length > 0 &&
      !body.outcome &&
      this.owner.issueWrites.owedReplies(managerId, issueId).length > 0
    const refText = refs
      .map((row) => {
        const ref = JSON.parse(String(row.body)) as { url?: string }
        return `#${String(row.number)} ${ref.url ?? ''}`
      })
      .join(' ')
    const head: StoredHead = {
      title: body.title,
      author: body.author?.kind === 'user' ? 'user' : 'manager',
      origin,
      revision: body.revision + Number(meta?.revision ?? 0),
      createdAt: body.createdAt,
      summary: body.summary ? { text: body.summary.text, at: body.summary.at, stale } : null,
      latest,
      legacyLatest: this.owner.issueEvents.latest(managerId, scope, false),
      needs,
      lines: lineCount,
      todos: { open: todosOpen, total: todosTotal },
      sources,
      replyOwed,
      ...(body.wait ? { wait: body.wait } : {}),
      ...(body.capture ? { capture: captureMark(body) } : {}),
      ...(body.outcome ? { outcome: body.outcome } : {}),
      ...(body.mergedInto ? { mergedInto: body.mergedInto } : {}),
      ...(body.outcome
        ? {
            ended: {
              at: body.endedAt ?? body.updatedAt,
              by: body.endedBy ?? 'manager',
              reason: body.endReason ?? null,
            },
          }
        : {}),
    }
    const fixed = base.kind === 'fixed' ? base : null
    return {
      issueId,
      num: Number(issueId.slice(2)),
      base: fixed ? fixed.state : 'soft',
      why: fixed?.why ?? null,
      since: fixed?.since ?? null,
      rank: fixed && fixed.state !== 'ended' ? MANAGER_ISSUE_STATE_RANK[fixed.state] : null,
      lastActivity,
      createdAt: body.createdAt,
      endedAt: body.outcome ? (body.endedAt ?? body.updatedAt) : null,
      outcome: body.outcome ?? null,
      needsOwned: needs.count - needs.related,
      needsRelated: needs.related,
      sources: sources.join(','),
      origin,
      untriaged: body.capture && body.capture.triagedAt === null && !body.outcome ? 1 : 0,
      summaryStale: stale ? 1 : 0,
      latestSeq: latest?.seq ?? null,
      userInvolvedAt,
      searchText: [
        issueId,
        body.title,
        body.summary?.text ?? '',
        Array.from(body.body ?? '')
          .slice(0, MANAGER_ISSUE_SEARCH_BODY_CHARS)
          .join(''),
        refText,
      ]
        .join('\n')
        .toLowerCase(),
      head,
    }
  }
  row(managerId: string, issueId: string): IssueIndexRow | null {
    const row = this.db.prepare(SELECT_ROW).get(managerId, issueId)
    return row ? rowFromDb(row) : null
  }
  private save(managerId: string, row: IssueIndexRow): void {
    this.db
      .prepare(`INSERT INTO issue_state(manager_id,issue_id,num,base,why,since,rank,last_activity,created_at,
        ended_at,outcome,needs_owned,needs_related,sources,origin,untriaged,summary_stale,latest_seq,search_text,head,user_involved,user_involved_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(manager_id,issue_id) DO UPDATE SET num=excluded.num,base=excluded.base,why=excluded.why,
        since=excluded.since,rank=excluded.rank,last_activity=excluded.last_activity,created_at=excluded.created_at,
        ended_at=excluded.ended_at,outcome=excluded.outcome,needs_owned=excluded.needs_owned,
        needs_related=excluded.needs_related,sources=excluded.sources,origin=excluded.origin,untriaged=excluded.untriaged,
        summary_stale=excluded.summary_stale,latest_seq=excluded.latest_seq,search_text=excluded.search_text,
        head=excluded.head,user_involved=excluded.user_involved,user_involved_at=excluded.user_involved_at`)
      .run(
        managerId,
        row.issueId,
        row.num,
        row.base,
        row.why,
        row.since,
        row.rank,
        row.lastActivity,
        row.createdAt,
        row.endedAt,
        row.outcome,
        row.needsOwned,
        row.needsRelated,
        row.sources,
        row.origin,
        row.untriaged,
        row.summaryStale,
        row.latestSeq,
        row.searchText,
        JSON.stringify(row.head),
        Number(row.userInvolvedAt !== null),
        row.userInvolvedAt,
      )
  }
  /** 只重算给定的几个 X-n；行有变化的记下，事务提交后发 state 通知。 */
  touch(
    managerId: string,
    issueIds: Iterable<string | null | undefined>,
    ctx = this.context(managerId),
    timelineChanged = false,
  ): void {
    const ids = [...new Set(issueIds)].filter(
      (id): id is ManagerIssueNumber => typeof id === 'string' && /^X-[1-9][0-9]*$/.test(id),
    )
    for (const id of ids) {
      const before = this.row(managerId, id)
      const after = this.compute(ctx, id, before?.userInvolvedAt ?? null)
      if (!after) continue
      const changed = !before || JSON.stringify(before) !== JSON.stringify(after)
      if (!changed && !timelineChanged) continue
      if (changed) this.save(managerId, after)
      const pending = this.changed.get(managerId) ?? new Set<ManagerIssueNumber>()
      pending.add(id)
      this.changed.set(managerId, pending)
    }
    if (this.changed.size && !this.flushScheduled) {
      this.flushScheduled = true
      setImmediate(() => this.flush())
    }
  }
  /** 受某条线影响的 X-n（归属它的，含继承）。 */
  touchLine(managerId: string, threadId: string): void {
    const ctx = this.context(managerId)
    const issue = ctx.lines().get(threadId)?.issue
    if (issue && issue !== 'none') this.touch(managerId, [issue], ctx)
  }
  /** 经理会话状态会影响的 X-n：有排队投递或未整理快速记录的。 */
  queuedIssues(managerId: string): string[] {
    return this.db
      .prepare(`SELECT DISTINCT issue_id FROM issue_deliveries WHERE manager_id=?
        UNION SELECT issue_id FROM issue_state WHERE manager_id=? AND untriaged=1`)
      .all(managerId, managerId)
      .map((row) => String(row.issue_id))
  }
  /** 本经理全部未结束的 X-n（经理回合起止、线批量变化时）。 */
  touchOpen(managerId: string): void {
    const ids = this.db
      .prepare("SELECT issue_id FROM issue_state WHERE manager_id=? AND base<>'ended'")
      .all(managerId)
      .map((row) => String(row.issue_id))
    this.touch(managerId, ids)
  }
  /** 合并保留来源 issue 已学到的参与事实（对象可能已经挪走）。 */
  mergeParticipation(managerId: string, from: string, into: string): void {
    const at = this.row(managerId, from)?.userInvolvedAt
    if (at == null) return
    this.db
      .prepare(`UPDATE issue_state SET user_involved=1,
      user_involved_at=min(coalesce(user_involved_at,:at),:at)
      WHERE manager_id=:m AND issue_id=:id`)
      .run({ m: managerId, id: into, at })
  }
  /** 重建推导字段时保留已记下的参与事实；已不存在的 issue 行才删除。 */
  rebuild(managerId: string): void {
    const ctx = this.context(managerId)
    const ids = this.db
      .prepare('SELECT id FROM issues WHERE manager_id=? ORDER BY rowid')
      .all(managerId)
      .map((row) => String(row.id) as ManagerIssueNumber)
    this.store.transaction(() => {
      const pending = this.db
        .prepare('SELECT object_id FROM manager_chat_pending_items WHERE manager_id=?')
        .all(managerId)
      if (pending.length) {
        const wanted = new Set(pending.map(({ object_id }) => String(object_id)))
        const inherited: Record<string, { issueId: string; title: string }> = {}
        for (const proposal of ctx.proposals()) {
          const id = `S-${proposal.id}`
          if (!wanted.has(id)) continue
          const issueId = ctx.proposalIssue(proposal, this.owner.issueMembers.owner(managerId, id))
          if (issueId && issueId !== 'none') inherited[id] = { issueId, title: proposal.title }
        }
        if (Object.keys(inherited).length)
          backfillManagerItemDiscussions(this.db, managerId, undefined, inherited)
        this.db.prepare('DELETE FROM manager_chat_pending_items WHERE manager_id=?').run(managerId)
      }
      this.db
        .prepare(`DELETE FROM issue_state WHERE manager_id=:m AND NOT EXISTS
        (SELECT 1 FROM issues WHERE manager_id=:m AND id=issue_state.issue_id)`)
        .run({ m: managerId })
      const participation = new Map(
        this.db
          .prepare(`SELECT issue_id,user_involved_at FROM issue_state
        WHERE manager_id=? AND user_involved=1`)
          .all(managerId)
          .map((row) => [String(row.issue_id), Number(row.user_involved_at)]),
      )
      for (const id of ids) {
        const row = this.compute(ctx, id, participation.get(id) ?? null)
        if (row) this.save(managerId, row)
      }
    })
  }
  /** 当前全部行（性质测试比对增量与全量用）。 */
  rows(managerId: string): IssueIndexRow[] {
    return this.db
      .prepare('SELECT * FROM issue_state WHERE manager_id=? ORDER BY num')
      .all(managerId)
      .map(rowFromDb)
  }
  /** 立即发出积攒的 state 通知（测试与关闭前用）。 */
  flush(): void {
    this.flushScheduled = false
    const pending = [...this.changed]
    this.changed.clear()
    if (this.owner.isClosed) return
    for (const [managerId, ids] of pending) {
      if (!this.store.manager(managerId)) continue
      for (const head of this.heads(managerId, [...ids]))
        this.owner.issues.announceHead(managerId, head, 'state')
    }
  }
  headOf(managerId: string, row: IssueIndexRow, now: number): ManagerIssueHeadV2 {
    const resolved = stateAt(row.base, row.why, row.since, row.lastActivity, now)
    const head = row.head
    return {
      id: row.issueId,
      title: head.title,
      author: head.author,
      origin: isManagerIssueOrigin(head.origin) ? head.origin : row.origin,
      revision: head.revision,
      createdAt: head.createdAt,
      updatedAt: row.endedAt ?? row.lastActivity,
      unread: this.store.issueUnread(managerId, row.issueId, 'user'),
      sources: head.sources,
      replyOwed: head.replyOwed,
      todos: head.todos,
      state: resolved.state,
      stateWhy: resolved.why,
      stateSince: resolved.since,
      summary: head.summary,
      latest: head.latest,
      userInvolved: row.userInvolvedAt !== null,
      needs: head.needs,
      lines: head.lines,
      ...(head.wait ? { wait: head.wait } : {}),
      ...(head.capture ? { capture: head.capture } : {}),
      ...(head.outcome ? { outcome: head.outcome } : {}),
      ...(head.mergedInto ? { mergedInto: head.mergedInto } : {}),
      ...(head.ended ? { ended: head.ended } : {}),
    }
  }
  heads(managerId: string, ids: readonly string[], now = managerNow()): ManagerIssueHeadV2[] {
    return ids.flatMap((id) => {
      const row = this.row(managerId, id)
      return row ? [this.headOf(managerId, row, now)] : []
    })
  }
  /** 第一版排序和筛选只要状态；完整的列表头留到切页后再读。 */
  legacyListStates(
    managerId: string,
    now: number,
  ): Map<string, Pick<ManagerIssueHeadV2, 'state' | 'stateWhy' | 'stateSince' | 'outcome'>> {
    const rows = this.db
      .prepare(
        'SELECT issue_id, base, why, since, last_activity, outcome FROM issue_state WHERE manager_id=?',
      )
      .all(managerId)
    return new Map(
      rows.map((row) => {
        const resolved = stateAt(
          row.base as IssueIndexRow['base'],
          row.why as IssueIndexRow['why'],
          row.since as number | null,
          Number(row.last_activity),
          now,
        )
        return [
          String(row.issue_id),
          {
            state: resolved.state,
            stateWhy: resolved.why,
            stateSince: resolved.since,
            ...(row.outcome ? { outcome: row.outcome as ManagerIssueOutcome } : {}),
          },
        ]
      }),
    )
  }
  /** 最近活跃的未结束 X-n（错误提示里的候选）。 */
  recent(managerId: string, limit: number): { id: ManagerIssueNumber; title: string }[] {
    return this.db
      .prepare(
        "SELECT issue_id, head FROM issue_state WHERE manager_id=? AND base<>'ended' ORDER BY last_activity DESC, num DESC LIMIT ?",
      )
      .all(managerId, limit)
      .map((row) => ({
        id: String(row.issue_id) as ManagerIssueNumber,
        title: (JSON.parse(String(row.head)) as StoredHead).title,
      }))
  }
  /** 概览：与列表计数同源。 */
  overview(managerId: string, now = managerNow()): ManagerIssueOverview {
    const rows = this.db
      .prepare("SELECT * FROM issue_state WHERE manager_id=? AND base<>'ended'")
      .all(managerId)
      .map(rowFromDb)
    const heads = rows.map((row) => this.headOf(managerId, row, now))
    const stuck = heads
      .filter((head) => head.state === 'stuck')
      .sort((a, b) => b.stateSince - a.stateSince || Number(a.id.slice(2)) - Number(b.id.slice(2)))
    return {
      waiting: heads.filter((head) => head.state === 'waiting').length,
      stuck: stuck.length,
      active: heads.filter((head) => head.state === 'active').length,
      endedLast7Days: Number(
        this.db
          .prepare(
            "SELECT count(*) AS n FROM issue_state WHERE manager_id=? AND base='ended' AND ended_at>=?",
          )
          .get(managerId, now - 7 * 86400)?.n ?? 0,
      ),
      stuckIssues: stuck.map((head) => ({
        id: head.id,
        title: head.title,
        stateWhy: head.stateWhy,
        since: head.stateSince,
      })),
    }
  }
}
