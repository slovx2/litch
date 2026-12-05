// 首屏只读摘要；工作线的引擎读取独立进行，历史在用户展开时按 seq 取页。
import type {
  Manager,
  ManagerActivity,
  ManagerChange,
  ManagerLine,
  ManagerObjectId,
} from '../../protocol/src/manager.mjs'
import { isManagerIssueNumber } from '../../protocol/src/manager-issue-v2.mjs'
import {
  MANAGER_PAGING_METHOD,
  type ManagerBoardCounts,
  type ManagerBoardSummary,
  type ManagerLinesPage,
  type ManagerObjectDetail,
  type ManagerObjectPage,
  type ManagerPageParams,
} from '../../protocol/src/manager-paging.mjs'
import type { DeviceManagers } from './manager.mjs'
import { isDecision, isTodo, legacyBoardItem } from './manager-board.mjs'
import { archivedBoardSuggestions } from './manager-board-transfer.mjs'
import {
  ManagerPageQueryStore,
  type ManagerPagingSuggestion,
  type PageNarrow,
} from './manager-page-query.mjs'
import { projectedLineRelations, projectedRelations } from './manager-relations.mjs'
import { fields, invalid, keys, ManagerError, text } from './manager-validate.mjs'

export class ManagerPaging {
  readonly owner: DeviceManagers
  readonly queries: ManagerPageQueryStore
  private readonly refreshing = new Map<string, Promise<ManagerLinesPage>>()
  constructor(owner: DeviceManagers) {
    this.owner = owner
    this.queries = new ManagerPageQueryStore(owner.store)
  }
  private managerRecord(id: string): Manager {
    const manager = this.owner.store.manager(id)
    if (!manager) throw new ManagerError('unknownManager', 'This manager does not exist.')
    return manager
  }
  suggestions(id: string): ManagerPagingSuggestion[] {
    const manager = this.managerRecord(id)
    const history = this.owner.store.history(id)
    const threads = new Set([manager.threadId, ...history])
    for (const line of this.owner.lines.children(id)) threads.add(line.threadId)
    const archived = archivedBoardSuggestions(this.owner.store, id)
    const archivedIds = new Set<string>(archived.map((suggestion) => suggestion.id))
    const live = this.owner.tree.store.suggestionHeads([...threads]).flatMap((proposal) => {
      if (archivedIds.has(`S-${proposal.id}`)) return []
      const version = this.owner.store.suggestionVersion(id, `S-${proposal.id}`)
      const review = this.owner.store.suggestionReview(id, proposal.id)
      const own = proposal.threadId === manager.threadId || history.includes(proposal.threadId)
      const status =
        proposal.status === 'pending' && !own && review?.state !== 'endorsed'
          ? review?.state === 'dismissed'
            ? 'dismissed'
            : 'review'
          : proposal.status
      return [
        {
          id: `S-${proposal.id}` as const,
          serial: proposal.serial,
          kind: 'suggestion' as const,
          title: proposal.title,
          preview: proposal.preview,
          status,
          pending: status === 'pending' || status === 'review',
          revision: version?.revision ?? 1,
          createdAt: proposal.createdAt,
          updatedAt: version?.updatedAt ?? proposal.createdAt,
        },
      ]
    })
    return [
      ...live,
      ...archived.map(
        (entry, index): ManagerPagingSuggestion => ({
          id: entry.id,
          serial: -index - 1,
          createdAt: entry.createdAt,
          updatedAt: entry.updatedAt,
          revision: entry.revision,
          title: entry.title,
          preview: entry.body.slice(0, 240),
          kind: 'suggestion',
          status: 'withdrawn',
          pending: false,
        }),
      ),
    ]
  }
  /** found：调用方已经取好的工作线（看板摘要里快照和动态共用一份） */
  snapshot(id: string, found: ManagerLine[] = this.owner.lines.lines(id)): ManagerLinesPage {
    const lines = found.map(({ report, unverified, ...line }) => ({
      ...line,
      reportPreview: report?.text.slice(0, 240) ?? null,
      unverifiedCount: unverified.length,
      checkedAt: this.owner.lines.checkedAt.get(line.threadId) ?? null,
    }))
    const times = lines.map((line) => line.checkedAt)
    return {
      lines,
      checkedAt:
        times.length && times.every((at) => at !== null) ? Math.min(...(times as number[])) : null,
      failed: 0,
    }
  }
  async lines(id: string): Promise<ManagerLinesPage> {
    const existing = this.refreshing.get(id)
    if (existing) return existing
    const refresh = (async () => {
      const failed = await this.owner.lines.refresh(id)
      return { ...this.snapshot(id), failed }
    })()
    this.refreshing.set(id, refresh)
    try {
      return await refresh
    } finally {
      this.refreshing.delete(id)
    }
  }
  activities(
    id: string,
    limit: number,
    found: ManagerLine[] = this.owner.lines.lines(id),
  ): ManagerActivity[] {
    // 只从索引末端取少量字段，不解析 before/after 大对象。
    const rows = this.owner.store.db
      .prepare(`SELECT json_extract(body,'$.id') AS id,
      json_extract(body,'$.objectId') AS objectId, json_extract(body,'$.by') AS actor,
      json_extract(body,'$.at') AS at, json_extract(body,'$.why') AS why
      FROM changes WHERE manager_id=? ORDER BY seq DESC LIMIT ?`)
      .all(id, limit)
    const result: ManagerActivity[] = rows.map((row) => {
      const objectId = String(row.objectId)
      return {
        id: String(row.id),
        at: Number(row.at),
        text: String(row.why),
        source: {
          kind:
            row.actor === 'manager'
              ? 'manager'
              : row.actor === 'user' || row.actor === 'user-conversation'
                ? 'user'
                : 'system',
        },
        kind:
          objectId === 'manager'
            ? 'manager'
            : objectId === 'status'
              ? 'status'
              : objectId.startsWith('D-')
                ? 'decision'
                : objectId.startsWith('R-')
                  ? 'request'
                  : 'item',
        objectId:
          objectId === 'manager' || objectId === 'status' ? null : (objectId as ManagerObjectId),
        threadId: null,
        changeId: String(row.id),
      }
    })
    for (const line of found)
      if (line.report)
        result.push({
          id: `report:${line.threadId}:${this.owner.store.report(line.threadId)?.turnId}`,
          kind: 'report',
          source: { kind: 'line', threadId: line.threadId, title: line.title },
          at: line.report.at,
          text: line.report.text,
          objectId: null,
          threadId: line.threadId,
          changeId: null,
        })
    return result.sort((a, b) => b.at - a.at).slice(0, limit)
  }
  manager(
    id: string,
    counts?: ManagerBoardCounts,
    lines?: ManagerLinesPage,
    activity?: ManagerActivity[],
  ): Manager {
    const manager = this.managerRecord(id)
    const totals = counts ?? this.queries.counts(id, this.suggestions(id))
    const snapshot = lines ?? this.snapshot(id)
    const latest = (activity ?? this.activities(id, 1))[0] ?? null
    return {
      ...manager,
      reset: this.owner.resets.state(manager),
      historyThreadIds: this.owner.store.history(id),
      pendingDecisions: totals.decision.pending ?? 0,
      pendingRequests: totals.request.pending ?? 0,
      pendingReports: totals.report.unread ?? 0,
      pendingSuggestions: totals.suggestion.pending ?? 0,
      runningLines: snapshot.lines.filter((line) => line.running).length,
      latestActivity: latest ? { ...latest, text: latest.text.slice(0, 400) } : null,
      updatedAt: Math.max(manager.updatedAt, latest?.at ?? 0),
    }
  }
  summary(id: string): ManagerBoardSummary {
    const suggestions = this.suggestions(id)
    const counts = this.queries.counts(id, suggestions)
    const found = this.owner.lines.lines(id)
    const lines = this.snapshot(id, found)
    const activities = this.activities(id, 10, found)
    const references = new Map<string, Set<ManagerObjectId>>()
    for (const relation of projectedLineRelations(this.owner.store, id)) {
      const thread = relation.from.kind === 'thread' ? relation.from : relation.to
      const object = relation.from.kind === 'thread' ? relation.to : relation.from
      if (object.kind !== 'issue' && object.kind !== 'item') continue
      const ids = references.get(thread.target) ?? new Set<ManagerObjectId>()
      ids.add(object.target as ManagerObjectId)
      references.set(thread.target, ids)
    }
    return {
      lineReferences: Object.fromEntries(
        [...references].map(([thread, ids]) => [thread, [...ids]]),
      ),
      manager: this.manager(id, counts, lines, activities),
      counts,
      situation: this.owner.store.situation(id),
      lines,
      activities: activities.map((activity) => ({
        ...activity,
        text: activity.text.slice(0, 400),
      })),
      initial: this.queries.page({
        managerId: id,
        kind: 'decision',
        status: 'open',
        order: 'newest',
      }),
    }
  }
  /** 条目页；第二版连接上补归属与组头标题，并支持按 issue 筛选、分组。 */
  page(
    managerId: string,
    params: ManagerPageParams,
    issueV2: boolean,
    options?: { todo?: true; suggestions?: ManagerPagingSuggestion[] },
  ): ManagerObjectPage {
    if (
      params.issue !== undefined &&
      params.issue !== 'none' &&
      !isManagerIssueNumber(params.issue)
    )
      invalid('issue must be an X-n number or none.', 'issue')
    if (params.groupBy !== undefined && params.groupBy !== 'issue')
      invalid('groupBy must be issue.', 'groupBy')
    const reads = this.owner.issueReads
    const ctx = issueV2 ? this.owner.issueIndex.context(managerId) : null
    const narrow: PageNarrow = options?.todo ? { todo: true } : {}
    if (ctx && params.issue !== undefined) {
      if (params.issue !== 'none') this.owner.issueWrites.target(managerId, params.issue)
      narrow.ids = reads.pageFilter(ctx, params.kind, params.issue)
    }
    if (ctx && narrow.todo && params.status === 'orphaned') {
      const orphaned = reads.orphanTodoIds(ctx)
      const ids = narrow.ids
      narrow.ids = ids ? new Set([...orphaned].filter((id) => ids.has(id))) : orphaned
    }
    if (ctx && params.groupBy === 'issue')
      narrow.group = (ids) => {
        const owners = this.owner.issueMembers.owners(managerId, ids)
        return new Map(
          ids.map((id) => {
            const issue = reads.membership(ctx, id, owners.get(id), []).issue
            return [id, issue && issue !== 'none' ? issue : 'none']
          }),
        )
      }
    const page = this.queries.page(
      params,
      params.kind === 'suggestion' ? (options?.suggestions ?? this.suggestions(managerId)) : [],
      narrow,
    )
    return ctx ? { ...page, entries: reads.decorate(ctx, page.entries) } : page
  }
  detail(managerId: string, id: string): ManagerObjectDetail {
    const object =
      id.startsWith('P-') || id.startsWith('S-') ? null : this.owner.writer.object(managerId, id)
    const post = id.startsWith('I-') ? null : this.owner.posts.current(managerId, id)
    const decision = object && isDecision(object) ? object : null
    const question = decision ? this.owner.store.question(managerId, id) : null
    const row =
      decision?.status === 'open'
        ? this.owner.store.db
            .prepare(`SELECT body FROM changes
      WHERE manager_id=? AND json_extract(body,'$.objectId')=?
      AND json_extract(body,'$.before.status') != json_extract(body,'$.after.status') ORDER BY seq DESC LIMIT 1`)
            .get(managerId, id)
        : undefined
    const change = row ? (JSON.parse(String(row.body)) as ManagerChange) : null
    const closed = change?.before?.closed as ManagerObjectDetail['previousClosed']
    // 待办：旧连接看旧事项形状，额外带上待办字段与归属（未声明的连接投影时去掉归属）
    const todo = object && isTodo(object) ? this.owner.issueReads.todo(managerId, object.id) : null
    return {
      object: todo
        ? ({
            ...todo,
            ...legacyBoardItem(todo),
            relatedIssues: this.owner.issueMembers.related(managerId, todo.id),
          } as ManagerObjectDetail['object'])
        : decision && question
          ? { ...decision, discussion: question.discussion }
          : (object as ManagerObjectDetail['object']),
      post,
      relations: projectedRelations(this.owner.store, managerId).filter(
        (r) => r.from.target === id || r.to.target === id,
      ),
      previousClosed:
        change?.after?.status === 'open' &&
        ['expired', 'withdrawn'].includes(String(change.before?.status))
          ? (closed ?? null)
          : null,
      reopened:
        change?.after?.status === 'open' &&
        change.before?.status === 'ignored' &&
        change.by === 'manager'
          ? { by: change.by, at: change.at, reason: change.why }
          : null,
    }
  }
  async call(method: string, given: unknown, issueV2 = false): Promise<unknown> {
    const params = fields(given ?? {})
    if (method === MANAGER_PAGING_METHOD.catalog) {
      keys(params, [])
      return { managers: this.owner.store.managers().map((manager) => this.manager(manager.id)) }
    }
    const managerId = text(params.managerId, 'managerId')
    this.managerRecord(managerId)
    switch (method) {
      case MANAGER_PAGING_METHOD.summary:
        keys(params, ['managerId'])
        return { summary: this.summary(managerId) }
      case MANAGER_PAGING_METHOD.page:
        keys(params, [
          'managerId',
          'kind',
          'status',
          'order',
          'limit',
          'cursor',
          'issue',
          'groupBy',
        ])
        return this.page(managerId, params as unknown as ManagerPageParams, issueV2)
      case MANAGER_PAGING_METHOD.detail:
        keys(params, ['managerId', 'id'])
        return this.detail(managerId, text(params.id, 'id'))
      case MANAGER_PAGING_METHOD.history: {
        keys(params, ['managerId', 'id', 'cursor', 'limit'])
        const id = text(params.id, 'id')
        if (id.startsWith('P-') || id.startsWith('S-')) this.owner.posts.current(managerId, id)
        else this.owner.writer.object(managerId, id)
        return this.queries.history(
          managerId,
          id,
          params.cursor as string | undefined,
          params.limit as number | undefined,
        )
      }
      case MANAGER_PAGING_METHOD.lines:
        keys(params, ['managerId', 'refresh'])
        if (params.refresh !== undefined && typeof params.refresh !== 'boolean')
          throw new ManagerError('invalidManager', 'refresh must be a boolean.')
        return params.refresh ? this.lines(managerId) : this.snapshot(managerId)
      default:
        throw new ManagerError('methodNotFound', `Unknown manager paging method: ${method}`)
    }
  }
}
