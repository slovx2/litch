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

export class IssueEvents {
  readonly store: ManagerStore
  constructor(store: ManagerStore) {
    this.store = store
  }
  private get db() {
    return this.store.db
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
  latest(managerId: string, scope: IssueEventScope): ManagerIssueEvent | null {
    // 三路各走索引取最大 seq（合成一个 OR 会整表扫，全量重建时是平方级）
    const [issues, owned, related, kinds] = this.where(scope).args
    const top = this.db
      .prepare(
        `SELECT max(seq) AS seq FROM (
          SELECT max(seq) AS seq FROM issue_events WHERE manager_id=:m AND issue_id IN (SELECT value FROM json_each(:issues))
          UNION ALL SELECT max(seq) FROM issue_events WHERE manager_id=:m AND object_id IN (SELECT value FROM json_each(:owned))
          UNION ALL SELECT max(seq) FROM issue_events WHERE manager_id=:m AND object_id IN (SELECT value FROM json_each(:related))
            AND kind IN (SELECT value FROM json_each(:kinds)))`,
      )
      .get({
        m: managerId,
        issues: String(issues),
        owned: String(owned),
        related: String(related),
        kinds: String(kinds),
      })
    return top?.seq == null ? null : this.bySeq(managerId, Number(top.seq), scope)
  }
  bySeq(managerId: string, seq: number, scope?: IssueEventScope): ManagerIssueEvent | null {
    const row = this.db
      .prepare('SELECT * FROM issue_events WHERE manager_id=? AND seq=?')
      .get(managerId, seq)
    return row ? this.event(row, scope) : null
  }
  /** 新在前分页；cursor 是上一页最后一条的 seq（字符串）。 */
  page(
    managerId: string,
    scope: IssueEventScope,
    cursor?: string,
    limit = 30,
    filter: 'all' | 'talk' = 'all',
  ): ManagerIssueTimelinePage {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      invalid('Timeline limit must be between 1 and 100.')
    const before = cursor === undefined ? null : Number(cursor)
    if (before !== null && (!Number.isSafeInteger(before) || before < 1))
      invalid('Invalid timeline cursor. Reload the timeline.')
    const where = this.where(scope)
    const talk = filter === 'talk' ? ' AND kind IN (SELECT value FROM json_each(?))' : ''
    const rows = this.db
      .prepare(
        `SELECT * FROM issue_events WHERE manager_id=? AND ${where.sql}${talk}
         ${before !== null ? 'AND seq<?' : ''} ORDER BY seq DESC LIMIT ?`,
      )
      .all(
        managerId,
        ...where.args,
        ...(talk ? [JSON.stringify(MANAGER_ISSUE_TALK_EVENT_KINDS)] : []),
        ...(before !== null ? [before] : []),
        limit + 1,
      )
    const entries = rows.slice(0, limit).map((row) => this.event(row, scope))
    return {
      entries,
      nextCursor: rows.length > limit ? String(entries.at(-1)?.seq) : null,
    }
  }
  /** 某 seq 之后的事件（现状过时判定、过时原因）。 */
  since(
    managerId: string,
    scope: IssueEventScope,
    afterSeq: number,
    kinds: readonly ManagerIssueEventKind[],
    limit = 20,
  ): ManagerIssueEvent[] {
    const where = this.where(scope)
    return this.db
      .prepare(
        `SELECT * FROM issue_events WHERE manager_id=? AND ${where.sql} AND seq>?
         AND kind IN (SELECT value FROM json_each(?)) ORDER BY seq DESC LIMIT ?`,
      )
      .all(managerId, ...where.args, afterSeq, JSON.stringify(kinds), limit)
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
