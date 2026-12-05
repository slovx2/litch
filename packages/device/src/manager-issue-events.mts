import type { StatementSync } from 'node:sqlite'
// 时间线（issue_events）：设备在写事实的同一事务里追加，只放结构化摘要和引用。
// 读一个 X-n 的时间线 = 写在它名下的事件 + 现在归属它的对象的事件（对象事件不搬家，跟着对象走）
// + 相关对象的条目类事件（via.related）+ 已并入它的 X-m 的事件（via.mergedFrom）。
import {
  MANAGER_ISSUE_RELATED_EVENT_KINDS,
  MANAGER_ISSUE_TALK_EVENT_KINDS,
  type ManagerIssueEvent,
  type ManagerIssueEventActor,
  type ManagerIssueEventBodies,
  type ManagerIssueEventKind,
  type ManagerIssueMemberId,
  type ManagerIssueNumber,
  type ManagerIssueTimelinePage,
  parseManagerIssueChatTimelineCursor,
} from '../../protocol/src/manager-issue-v2.mjs'
import type { ManagerStore } from './manager-store.mjs'
import { managerNow } from './manager-store.mjs'
import { invalid } from './manager-validate.mjs'

/** 一个 X-n 的读取范围：调用方按成员表和线的继承算好。 */
export interface IssueEventScope {
  issueId: ManagerIssueNumber
  /** 现在归属本 issue 的对象（含继承到的线） */
  owned: readonly string[]
  /** 相关到本 issue 的对象 → 它们的归属 issue */
  related: ReadonlyMap<string, ManagerIssueNumber | null>
  /** 已并入本 issue 的 X-m */
  mergedFrom: readonly ManagerIssueNumber[]
}

const preview = (text: string) => Array.from(text).slice(0, 160).join('')
export const eventPreview = preview

const RELATED_KINDS = JSON.stringify(MANAGER_ISSUE_RELATED_EVENT_KINDS)

export const isChatIssueEvent = (event: unknown): boolean =>
  event != null &&
  typeof event === 'object' &&
  'kind' in event &&
  (event.kind === 'item_discussed' || event.kind === 'user_words')

const LEGACY_EVENTS = "kind NOT IN ('item_discussed','user_words')"
const USER_ACTOR = "json_extract(actor,'$.kind')='user'"

export class IssueEvents {
  readonly store: ManagerStore
  private readonly queries = new Map<string, StatementSync>()
  constructor(store: ManagerStore) {
    this.store = store
  }
  private get db() {
    return this.store.db
  }
  private query(sql: string): StatementSync {
    let statement = this.queries.get(sql)
    if (!statement) {
      statement = this.db.prepare(sql)
      this.queries.set(sql, statement)
    }
    return statement
  }
  append<K extends ManagerIssueEventKind>(
    managerId: string,
    issueId: ManagerIssueNumber,
    objectId: ManagerIssueMemberId | null,
    kind: K,
    actor: ManagerIssueEventActor,
    body: ManagerIssueEventBodies[K],
    at = managerNow(),
  ): number {
    const result = this.db
      .prepare(
        'INSERT INTO issue_events(manager_id,issue_id,object_id,at,kind,actor,body) VALUES(?,?,?,?,?,?,?)',
      )
      .run(managerId, issueId, objectId, at, kind, JSON.stringify(actor), JSON.stringify(body))
    return Number(result.lastInsertRowid)
  }
  private where(scope: IssueEventScope): { sql: string; args: (string | number)[] } {
    const relatedIds = [...scope.related.keys()]
    return {
      sql: `(issue_id IN (SELECT value FROM json_each(?))
        OR object_id IN (SELECT value FROM json_each(?))
        OR (object_id IN (SELECT value FROM json_each(?)) AND kind IN (SELECT value FROM json_each(?))))`,
      args: [
        JSON.stringify([scope.issueId, ...scope.mergedFrom]),
        JSON.stringify(scope.owned),
        JSON.stringify(relatedIds),
        RELATED_KINDS,
      ],
    }
  }
  private event(row: Record<string, unknown>, scope?: IssueEventScope): ManagerIssueEvent {
    const issueId = String(row.issue_id) as ManagerIssueNumber
    const objectId = row.object_id === null ? null : (String(row.object_id) as ManagerIssueMemberId)
    const event = {
      seq: Number(row.seq),
      issueId,
      objectId,
      at: Number(row.at),
      actor: JSON.parse(String(row.actor)) as ManagerIssueEventActor,
      kind: String(row.kind) as ManagerIssueEventKind,
      body: JSON.parse(String(row.body)),
      ...(Number(row.migrated) ? { migrated: true as const } : {}),
    } as ManagerIssueEvent
    if (scope) {
      const ownedHere = objectId !== null && scope.owned.includes(objectId)
      if (objectId !== null && !ownedHere && scope.related.has(objectId)) {
        const owner = scope.related.get(objectId)
        if (owner) event.via = { related: owner }
      } else if (issueId !== scope.issueId && scope.mergedFrom.includes(issueId))
        event.via = { mergedFrom: issueId }
    }
    return event
  }
  /**
   * 各路分别取一页，合并去重。单归属用等值命中时间索引；
   * 已写在本 issue 的对象事件也会经 object_id 读到，不能重复。
   */
  private ordered(
    managerId: string,
    scope: IssueEventScope,
    chat: boolean,
    limit: number,
    filter: 'all' | 'talk',
    before: readonly number[] | null,
  ): Record<string, unknown>[] {
    const order = chat ? 'at DESC, seq DESC' : 'seq DESC'
    const gates = [
      ...(!chat ? [LEGACY_EVENTS] : []),
      ...(filter === 'talk' ? ['kind IN (SELECT value FROM json_each(:talk))'] : []),
      ...(before ? [chat ? '(at,seq)<(:at,:seq)' : 'seq<:seq'] : []),
    ]
    const branches: string[] = []
    const bind: Record<string, string | number> = { manager: managerId, limit }
    if (filter === 'talk') bind.talk = JSON.stringify(MANAGER_ISSUE_TALK_EVENT_KINDS)
    if (before) {
      bind.seq = before.at(-1) as number
      if (chat) bind.at = before[0] as number
    }
    const branch = (column: string, ids: readonly string[], key: string, related = false) => {
      if (!ids.length) return
      const inSet = ids.length === 1 ? `=:${key}` : ` IN (SELECT value FROM json_each(:${key}))`
      bind[key] = ids.length === 1 ? (ids[0] as string) : JSON.stringify(ids)
      if (related) bind.kinds = RELATED_KINDS
      const where = [
        'manager_id=:manager',
        column + inSet,
        ...gates,
        ...(related ? ['kind IN (SELECT value FROM json_each(:kinds))'] : []),
      ].join(' AND ')
      branches.push(`SELECT * FROM issue_events WHERE ${where} ORDER BY ${order} LIMIT :limit`)
    }
    branch('issue_id', [scope.issueId, ...scope.mergedFrom], 'issues')
    branch('object_id', scope.owned, 'owned')
    branch('object_id', [...scope.related.keys()], 'related', true)
    const sql =
      branches.length === 1
        ? (branches[0] as string)
        : `${branches.map((branch) => `SELECT * FROM (${branch})`).join(' UNION ')} ORDER BY ${order} LIMIT :limit`
    return this.query(sql).all(bind)
  }
  latest(managerId: string, scope: IssueEventScope, chat = true): ManagerIssueEvent | null {
    const row = this.ordered(managerId, scope, chat, 1, 'all', null)[0]
    return row ? this.event(row, scope) : null
  }
  /** 只看本 issue、并入的 issue、归属对象；相关对象不算参与。 */
  firstUserParticipation(managerId: string, scope: IssueEventScope): number | null {
    const allowed = `${USER_ACTOR} AND (kind IN ('comment','user_words','item_discussed') OR
      (kind='item_resolved' AND json_extract(body,'$.result') IN ('answered','replied','delivered','started')))`
    const result = this.query(`SELECT min(at) AS at FROM (
      SELECT min(at) AS at FROM issue_events WHERE manager_id=:m AND issue_id IN (SELECT value FROM json_each(:x))
        AND ${allowed}
      UNION ALL SELECT min(at) FROM issue_events WHERE manager_id=:m AND object_id IN (SELECT value FROM json_each(:owned))
        AND ${allowed})`).get({
      m: managerId,
      x: JSON.stringify([scope.issueId, ...scope.mergedFrom]),
      owned: JSON.stringify(scope.owned),
    })
    return result?.at == null ? null : Number(result.at)
  }
  bySeq(managerId: string, seq: number, scope?: IssueEventScope): ManagerIssueEvent | null {
    const row = this.db
      .prepare('SELECT * FROM issue_events WHERE manager_id=? AND seq=?')
      .get(managerId, seq)
    return row ? this.event(row, scope) : null
  }
  /** 同一页只给出现过的 D/R/P/S 计数，条目本身不必仍然挂在本 issue。 */
  private discussions(managerId: string, entries: readonly ManagerIssueEvent[]) {
    const ids = [
      ...new Set(
        entries.flatMap(({ objectId }) =>
          objectId && /^(?:[DRP]-[1-9][0-9]*|S-.+)$/.test(objectId) ? [objectId] : [],
        ),
      ),
    ]
    if (!ids.length) return {}
    const rows = this.db
      .prepare(`SELECT value AS id,
      (SELECT count(*) FROM json_each(json_extract(q.body,'$.discussion.messages')) entry
        WHERE length(trim(coalesce(json_extract(entry.value,'$.question'),'')))>0) +
      (SELECT count(*) FROM json_each(json_extract(q.body,'$.discussion.messages')) entry
        WHERE json_extract(entry.value,'$.status')='completed'
        AND length(trim(coalesce(json_extract(entry.value,'$.answer'),'')))>0) +
      (SELECT count(*) FROM issue_comments c WHERE c.manager_id=:m AND c.issue_id=ids.value) AS n
      FROM json_each(:ids) ids
      LEFT JOIN questions q ON q.manager_id=:m AND q.decision_id=ids.value`)
      .all({ m: managerId, ids: JSON.stringify(ids) })
    return Object.fromEntries(rows.map((row) => [String(row.id), Number(row.n)]))
  }
  page(
    managerId: string,
    scope: IssueEventScope,
    cursor?: string,
    limit = 30,
    filter: 'all' | 'talk' = 'all',
    chat = true,
  ): ManagerIssueTimelinePage {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      invalid('Timeline limit must be between 1 and 100.')
    const before =
      cursor === undefined
        ? null
        : chat
          ? parseManagerIssueChatTimelineCursor(cursor)
          : /^[1-9][0-9]*$/.test(cursor) && Number.isSafeInteger(Number(cursor))
            ? [Number(cursor)]
            : null
    if (cursor !== undefined && before === null)
      invalid('Invalid timeline cursor. Reload the timeline.')
    const rows = this.ordered(managerId, scope, chat, limit + 1, filter, before)
    const entries = rows.slice(0, limit).map((row) => this.event(row, scope))
    const last = rows.length > limit ? entries.at(-1) : undefined
    return {
      entries,
      nextCursor: last ? (chat ? JSON.stringify([last.at, last.seq]) : String(last.seq)) : null,
      ...(chat ? { discussions: this.discussions(managerId, entries) } : {}),
    }
  }
  /** 在 SQL 内先排除非过时事件，不能让它们挤掉真正使现状过时的较早事件。 */
  staleSince(
    managerId: string,
    scope: IssueEventScope,
    summary: { seq: number; at: number },
    kinds: readonly ManagerIssueEventKind[],
    limit = 20,
  ): ManagerIssueEvent[] {
    const where = this.where(scope)
    return this.db
      .prepare(
        `SELECT * FROM issue_events WHERE manager_id=? AND ${where.sql} AND seq>?
         AND kind IN (SELECT value FROM json_each(?))
         AND (kind NOT IN ('comment','item_discussed') OR ${USER_ACTOR})
         AND (at>? OR (kind<>'user_words' AND
           (kind<>'item_discussed' OR json_extract(body,'$.role')<>'distilled')))
         ORDER BY seq DESC LIMIT ?`,
      )
      .all(managerId, ...where.args, summary.seq, JSON.stringify(kinds), summary.at, limit)
      .map((row) => this.event(row, scope))
  }
  /** 本线最近一次经理确认失败（line_ack）的时间。 */
  lastAck(managerId: string, threadId: string): number | null {
    const row = this.db
      .prepare(
        "SELECT max(at) AS at FROM issue_events WHERE manager_id=? AND object_id=? AND kind='line_ack'",
      )
      .get(managerId, `thread:${threadId}`)
    return row?.at === null || row?.at === undefined ? null : Number(row.at)
  }
  /** 这条线是否已经写过开始事件。 */
  hasLineStarted(managerId: string, threadId: string): boolean {
    return !!this.db
      .prepare(
        "SELECT 1 FROM issue_events WHERE manager_id=? AND object_id=? AND kind='line_started' LIMIT 1",
      )
      .get(managerId, `thread:${threadId}`)
  }
}
