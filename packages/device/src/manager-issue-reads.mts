// issue 第二版的读取：条目列表头（带归属）、X-n 详情的对象集、不属于任何 issue 分组、全局待处理计数。

import type { ManagerObjectId } from '../../protocol/src/manager.mjs'
import { managerRequestStatus } from '../../protocol/src/manager.mjs'
import {
  MANAGER_ISSUE_DETAIL_EVENTS,
  MANAGER_ISSUE_STALE_EVENT_KINDS,
  type ManagerIssueContents,
  type ManagerIssueMembership,
  type ManagerIssueNeed,
  type ManagerIssueNumber,
  type ManagerIssueUnassignedEntry,
  type ManagerIssueUnassignedPage,
  type ManagerTodo,
  managerIssueMemberKind,
} from '../../protocol/src/manager-issue-v2.mjs'
import type { ManagerObjectHead, ManagerPageKind } from '../../protocol/src/manager-paging.mjs'
import type { SessionProposal } from '../../protocol/src/session-tree.mjs'
import { feishuIssueThreads } from './feishu/issue-threads.mjs'
import type { DeviceManagers } from './manager.mjs'
import type { IssueBodyV2, IssueFactContext } from './manager-issue-facts.mjs'
import type { IssueOwnerRow } from './manager-issue-members.mjs'
import { headPending } from './manager-page-query.mjs'
import type { StoredTodo } from './manager-store.mjs'
import { invalid } from './manager-validate.mjs'

const unassignedNeeds = (entry: ManagerIssueUnassignedEntry) =>
  (entry.kind === 'object' && entry.head.pending) || entry.kind === 'lineRequest'

export class ManagerIssueReads {
  readonly owner: DeviceManagers
  constructor(owner: DeviceManagers) {
    this.owner = owner
  }
  private get store() {
    return this.owner.store
  }
  issueTitle(managerId: string, id: string | null | undefined): string | null {
    if (!id || id === 'none') return null
    return (this.store.issue(managerId, id) as IssueBodyV2 | null)?.title ?? null
  }
  /** 对象的归属与相关（线、卡按继承）。 */
  membership(
    ctx: IssueFactContext,
    id: string,
    own: IssueOwnerRow = this.owner.issueMembers.owner(ctx.managerId, id),
    related = this.owner.issueMembers.related(ctx.managerId, id),
  ): ManagerIssueMembership {
    return this.projectMembership(ctx, id, own, related)
  }
  private projectMembership(
    ctx: IssueFactContext,
    id: string,
    own: IssueOwnerRow,
    related: ManagerIssueNumber[],
  ): ManagerIssueMembership {
    const kind = managerIssueMemberKind(id)
    let issue: ManagerIssueMembership['issue'] = own === undefined ? null : own
    if (own === undefined && kind === 'line')
      issue = ctx.lines().get(id.slice('thread:'.length))?.issue ?? null
    if (own === undefined && kind === 'suggestion') {
      const proposal = this.owner.tree.store.proposal(id.slice(2))
      issue = proposal ? ctx.proposalIssue(proposal, undefined) : null
    }
    if (kind !== 'line' && issue === 'none') issue = null
    return { issue, relatedIssues: related }
  }
  /** 一批条目头补上归属与组头标题。 */
  decorate<T extends { id: string }>(
    ctx: IssueFactContext,
    heads: T[],
  ): (T & ManagerIssueMembership & { issueTitle: string | null })[] {
    const ids = heads.map((head) => head.id)
    const owners = this.owner.issueMembers.owners(ctx.managerId, ids)
    const related = this.owner.issueMembers.relatedMany(ctx.managerId, ids)
    const titles = new Map<string, string | null>()
    return heads.map((head) => {
      // 批量结果没有该编号就没有归属行，无需再逐条查一次。
      const membership = this.projectMembership(
        ctx,
        head.id,
        owners.get(head.id),
        related.get(head.id) ?? [],
      )
      const issue = membership.issue
      if (issue && issue !== 'none' && !titles.has(issue))
        titles.set(issue, this.issueTitle(ctx.managerId, issue))
      return {
        ...head,
        ...membership,
        issueTitle: issue && issue !== 'none' ? (titles.get(issue) ?? null) : null,
      }
    })
  }
  objectTitle(managerId: string, id: string): string {
    const kind = managerIssueMemberKind(id)
    if (kind === 'line') {
      const line = this.owner.lines.lines(managerId).find((one) => `thread:${one.threadId}` === id)
      if (!line) invalid('The line does not belong to this manager.')
      return line.title
    }
    if (kind === 'suggestion') {
      const proposal = this.owner.tree.store.proposal(id.slice(2))
      const line = proposal ? this.owner.lines.mark(proposal.threadId) : null
      if (!proposal || proposal.offer || line?.managerId !== managerId)
        invalid('This suggestion does not belong to this manager.')
      return proposal.title
    }
    if (kind === 'report') {
      const report = this.store.publishedReport(managerId, id)
      if (!report) invalid('Unknown report.')
      return report.title
    }
    if (kind === 'decision' || kind === 'request' || kind === 'todo') {
      const object = this.store.object(managerId, id)
      if (!object) invalid('This object does not belong to this board.')
      return object.title
    }
    return invalid('Unknown object.')
  }
  /** 条目列表头（D/R/P/S），不带归属。 */
  objectHead(managerId: string, id: string): ManagerObjectHead | null {
    const kind = managerIssueMemberKind(id)
    if (kind === 'decision' || kind === 'request') {
      const object = this.store.object(managerId, id) as unknown as Record<string, unknown> | null
      if (!object) return null
      const status =
        kind === 'request' ? managerRequestStatus(object as never) : String(object.status)
      return {
        id: id as ManagerObjectId,
        kind,
        title: String(object.title),
        preview: String(kind === 'decision' ? object.background : object.description).slice(0, 160),
        status,
        pending: headPending(kind, status),
        revision: Number(object.revision),
        createdAt: Number(object.createdAt),
        updatedAt: Number(object.updatedAt),
      }
    }
    if (kind === 'report') {
      const report = this.store.publishedReport(managerId, id)
      if (!report) return null
      const status = report.readRevision === report.revision ? 'read' : 'unread'
      return {
        id: report.id as never,
        kind: 'report',
        title: report.title,
        preview: report.body.slice(0, 160),
        status,
        pending: status === 'unread',
        revision: report.revision,
        createdAt: report.createdAt,
        updatedAt: report.updatedAt,
      }
    }
    if (kind === 'suggestion') {
      const head = this.owner.paging.suggestions(managerId).find((one) => one.id === id)
      if (!head) return null
      const { serial: _serial, ...rest } = head
      return rest
    }
    return null
  }
  private heads(
    ctx: IssueFactContext,
    ids: string[],
  ): (ManagerObjectHead & ManagerIssueMembership)[] {
    const found = ids.flatMap((id) => this.objectHead(ctx.managerId, id) ?? [])
    return this.decorate(ctx, found)
  }
  /** 归属与相关到本 issue 的对象编号（含线提的、跟线的卡）。 */
  objectsOf(ctx: IssueFactContext, issueId: ManagerIssueNumber) {
    const members = this.owner.issueMembers.membersOf(ctx.managerId, issueId)
    const owned = members.filter((row) => row.role === 'owner').map((row) => row.objectId as string)
    const related = members
      .filter((row) => row.role === 'related')
      .map((row) => row.objectId as string)
    const own = this.owner.issueMembers.owners(
      ctx.managerId,
      ctx.proposals().map((proposal) => `S-${proposal.id}`),
    )
    for (const proposal of ctx.proposals())
      if (!own.has(`S-${proposal.id}`) && ctx.proposalIssue(proposal, undefined) === issueId)
        owned.push(`S-${proposal.id}`)
    return { owned, related }
  }
  /** 归属本 issue、还在等用户的条目（结束前必须先处理）。 */
  ownedPending(ctx: IssueFactContext, issueId: ManagerIssueNumber): string[] {
    const { owned } = this.objectsOf(ctx, issueId)
    return owned.filter((id) => {
      const kind = managerIssueMemberKind(id)
      if (kind === 'decision' || kind === 'request')
        return (
          (this.store.object(ctx.managerId, id) as { status?: string } | null)?.status === 'open'
        )
      if (kind === 'suggestion') {
        const proposal = this.owner.tree.store.proposal(id.slice(2))
        return !!proposal && ctx.proposalPending(proposal)
      }
      return false
    })
  }
  todosOf(managerId: string, issueId: ManagerIssueNumber): ManagerTodo[] {
    return this.owner.issueMembers
      .membersOf(managerId, issueId)
      .filter((row) => row.role === 'owner' && managerIssueMemberKind(row.objectId) === 'todo')
      .flatMap((row) => {
        const todo = this.store.object(managerId, row.objectId) as unknown as StoredTodo | null
        return todo ? [{ ...todo, issue: issueId }] : []
      })
      .sort(
        (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id, 'en', { numeric: true }),
      )
  }
  todo(managerId: string, id: string): ManagerTodo | null {
    const todo = this.store.object(managerId, id) as unknown as StoredTodo | null
    if (!todo || !id.startsWith('I-')) return null
    const own = this.owner.issueMembers.owner(managerId, id)
    return { ...todo, issue: own && own !== 'none' ? own : null }
  }
  /** 负责线已不存在、归档或失败的未完成待办。只读编号与负责线，分页后再取标题等字段。 */
  orphanTodoIds(ctx: IssueFactContext): Set<string> {
    const lines = ctx.lines()
    const rows = this.store.db
      .prepare(`SELECT id, json_extract(body,'$.owner.threadId') AS threadId FROM objects
        WHERE manager_id=? AND id LIKE 'I-%' AND json_extract(body,'$.state')='open'
        AND json_extract(body,'$.owner.kind')='line'`)
      .all(ctx.managerId)
    return new Set(
      rows
        .filter(({ threadId }) => {
          const line = lines.get(String(threadId))
          return !line || line.archived || line.failed
        })
        .map(({ id }) => String(id)),
    )
  }
  contents(
    ctx: IssueFactContext,
    issueId: ManagerIssueNumber,
    chat: boolean,
  ): ManagerIssueContents {
    const managerId = ctx.managerId
    const { owned, related } = this.objectsOf(ctx, issueId)
    const posts = [...owned, ...related].filter((id) => {
      const kind = managerIssueMemberKind(id)
      return kind === 'decision' || kind === 'request' || kind === 'suggestion' || kind === 'report'
    })
    const heads = this.heads(ctx, posts).sort((a, b) => a.createdAt - b.createdAt)
    const relatedSet = new Set(related)
    const needs: ManagerIssueNeed[] = []
    const items: ManagerObjectHead[] = []
    const reports: ManagerObjectHead[] = []
    for (const head of [
      ...heads.filter((one) => !relatedSet.has(one.id)),
      ...heads.filter((one) => relatedSet.has(one.id)),
    ]) {
      if (head.kind === 'report') reports.push(head)
      else if (head.pending) needs.push({ kind: 'object', head, related: relatedSet.has(head.id) })
      else items.push(head)
    }
    const lines = [...ctx.lines().values()].filter((line) => line.issue === issueId)
    for (const line of lines)
      if (!line.archived && line.waitingUser && line.request)
        needs.push({
          kind: 'line',
          threadId: line.threadId,
          title: line.title,
          request: line.request,
        })
    const body = this.store.issue(managerId, issueId) as IssueBodyV2
    const scope = this.owner.issueIndex.scope(ctx, issueId)
    const staleBy = body.summary
      ? this.owner.issueEvents.staleSince(
          managerId,
          scope,
          body.summary,
          chat
            ? MANAGER_ISSUE_STALE_EVENT_KINDS
            : MANAGER_ISSUE_STALE_EVENT_KINDS.filter(
                (kind) => kind !== 'item_discussed' && kind !== 'user_words',
              ),
        )
      : []
    return {
      needs,
      items,
      reports,
      todos: this.todosOf(managerId, issueId),
      lines: lines.map((line) => ctx.issueLine(line)),
      related: this.owner.issueMembers.relatedIssues(managerId, issueId).flatMap((id) => {
        const head = this.owner.issueIndex.heads(managerId, [id])[0]
        return head ? [{ id, title: head.title, state: head.state, stateWhy: head.stateWhy }] : []
      }),
      mergedFrom: this.owner.issueIndex.mergedFrom(managerId, issueId),
      timeline: this.owner.issueEvents.page(
        managerId,
        scope,
        undefined,
        MANAGER_ISSUE_DETAIL_EVENTS,
        'all',
        chat,
      ),
      staleBy,
      feishuThreads: feishuIssueThreads(this.store, managerId, issueId),
      noReply: body.noReply ?? [],
    }
  }
  /** 不属于任何 issue：迁移遗留的未完成条目、待办、线，以及显式不挂 issue 的线带出的卡和待答请求。 */
  unassignedEntries(ctx: IssueFactContext): ManagerIssueUnassignedEntry[] {
    const managerId = ctx.managerId
    const db = this.store.db
    const objects: ManagerIssueUnassignedEntry[] = []
    const candidates = db
      .prepare(`SELECT id FROM objects WHERE manager_id=? AND (id LIKE 'D-%' OR id LIKE 'R-%')
        AND json_extract(body,'$.status')='open'
        AND NOT EXISTS (SELECT 1 FROM issue_members m WHERE m.manager_id=objects.manager_id
          AND m.object_id=objects.id AND m.role='owner')`)
      .all(managerId)
      .map((row) => String(row.id))
    for (const head of this.heads(ctx, candidates))
      objects.push({ kind: 'object', head, origin: 'migrated' })
    const own = this.owner.issueMembers.owners(
      managerId,
      ctx.proposals().map((proposal) => `S-${proposal.id}`),
    )
    const cards: SessionProposal[] = ctx
      .proposals()
      .filter((proposal) => !own.has(`S-${proposal.id}`) && ctx.proposalPending(proposal))
      .filter((proposal) => ctx.proposalIssue(proposal, undefined) === null)
    for (const proposal of cards) {
      const [head] = this.heads(ctx, [`S-${proposal.id}`])
      if (!head) continue
      const line = ctx.lines().get(proposal.threadId)
      objects.push({
        kind: 'object',
        head,
        origin: line?.issue === 'none' ? 'noIssueLine' : 'migrated',
      })
    }
    objects.sort((a, b) =>
      b.kind === 'object' && a.kind === 'object' ? b.head.createdAt - a.head.createdAt : 0,
    )
    const todos: ManagerIssueUnassignedEntry[] = db
      .prepare(`SELECT id FROM objects WHERE manager_id=? AND id LIKE 'I-%'
        AND json_extract(body,'$.state')='open'
        AND NOT EXISTS (SELECT 1 FROM issue_members m WHERE m.manager_id=objects.manager_id
          AND m.object_id=objects.id AND m.role='owner')`)
      .all(managerId)
      .flatMap((row) => {
        const todo = this.todo(managerId, String(row.id))
        return todo ? [{ kind: 'todo' as const, todo, origin: 'migrated' as const }] : []
      })
      .sort((a, b) => b.todo.createdAt - a.todo.createdAt)
    const lines: ManagerIssueUnassignedEntry[] = []
    const requests: ManagerIssueUnassignedEntry[] = []
    for (const line of [...ctx.lines().values()].sort(
      (a, b) => (b.line.startedAt ?? 0) - (a.line.startedAt ?? 0),
    )) {
      if (line.archived) continue
      if (line.issue === null)
        lines.push({ kind: 'line', line: ctx.issueLine(line), origin: 'migrated' })
      else if (line.issue === 'none') {
        if (line.ownRow)
          lines.push({ kind: 'line', line: ctx.issueLine(line), origin: 'noIssueLine' })
        if (line.waitingUser && line.request)
          requests.push({
            kind: 'lineRequest',
            threadId: line.threadId,
            title: line.title,
            request: line.request,
            origin: 'noIssueLine',
          })
      }
    }
    return [...objects, ...todos, ...lines, ...requests]
  }
  /** 不属于任何 issue 分组的总数与其中需要你处理的数。 */
  unassignedCounts(ctx: IssueFactContext): { total: number; needs: number } {
    const all = this.unassignedEntries(ctx)
    return { total: all.length, needs: all.filter(unassignedNeeds).length }
  }
  unassigned(ctx: IssueFactContext, cursor?: string, limit = 30): ManagerIssueUnassignedPage {
    const all = this.unassignedEntries(ctx)
    const offset = cursor === undefined ? 0 : Number(cursor)
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      invalid('Invalid page cursor or limit.')
    return {
      entries: all.slice(offset, offset + limit),
      total: all.length,
      needs: all.filter(unassignedNeeds).length,
      nextCursor: offset + limit < all.length ? String(offset + limit) : null,
    }
  }
  /** 全经理需要你的对象数：待答决策、待处理请你做、待开始建议、线的待答请求；按对象去重。 */
  needsYou(ctx: IssueFactContext): number {
    const objects = Number(
      this.store.db
        .prepare(
          "SELECT count(*) AS n FROM objects WHERE manager_id=? AND (id LIKE 'D-%' OR id LIKE 'R-%') AND json_extract(body,'$.status')='open'",
        )
        .get(ctx.managerId)?.n ?? 0,
    )
    const cards = ctx.proposals().filter((proposal) => ctx.proposalPending(proposal)).length
    const lines = [...ctx.lines().values()].filter(
      (line) => !line.archived && line.waitingUser,
    ).length
    return objects + cards + lines
  }
  /** 条目页筛选：归属或相关到 X-n 的对象编号；none 为无归属。 */
  pageFilter(
    ctx: IssueFactContext,
    kind: ManagerPageKind,
    issue: ManagerIssueNumber | 'none',
  ): Set<string> {
    if (issue !== 'none') {
      const { owned, related } = this.objectsOf(ctx, issue)
      return new Set([...owned, ...related])
    }
    const prefix =
      kind === 'decision'
        ? 'D-'
        : kind === 'request'
          ? 'R-'
          : kind === 'report'
            ? 'P-'
            : kind === 'suggestion'
              ? 'S-'
              : 'I-'
    const ids =
      kind === 'suggestion'
        ? this.owner.paging.suggestions(ctx.managerId).map((head) => head.id as string)
        : this.store.db
            .prepare(
              `SELECT id FROM ${kind === 'report' ? 'manager_reports' : 'objects'} WHERE manager_id=? AND id LIKE ?`,
            )
            .all(ctx.managerId, `${prefix}%`)
            .map((row) => String(row.id))
    const owners = this.owner.issueMembers.owners(ctx.managerId, ids)
    return new Set(
      ids.filter((id) => {
        const membership = this.membership(ctx, id, owners.get(id), [])
        return membership.issue === null || membership.issue === 'none'
      }),
    )
  }
}
