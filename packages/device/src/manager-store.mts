// 经理看板不能重建：迁移只往后加，审计记录只追加。对象和事件在同一事务内提交。

import { randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  Manager,
  ManagerActor,
  ManagerChange,
  ManagerDecision,
  ManagerObjectId,
  ManagerRequest,
  ManagerResetOperation,
  ManagerSituation,
} from '../../protocol/src/manager.mjs'
import type { ManagerIdleCompactRecord } from '../../protocol/src/manager-idle-compact.mjs'
import type { ManagerTodo } from '../../protocol/src/manager-issue-v2.mjs'
import { assertStoreFormat, initializeStoreFormat } from '../../shared/src/store-format.mjs'
import { ensureParent } from '../../shared/src/util.mjs'
import {
  DINGTALK_MANAGEMENT_MIGRATION,
  DINGTALK_MIGRATION,
  DINGTALK_MULTIBOT_MIGRATION,
} from './dingtalk/store.mjs'
import {
  EXTERNAL_ISSUE_STATUS_MIGRATION,
  EXTERNAL_RESULT_REPLY_MIGRATION,
  EXTERNAL_THREAD_REPLIES_MIGRATION,
} from './external-result-replies.mjs'
import { EXTERNAL_STORE_MIGRATION } from './external-store-schema.mjs'
import { FEISHU_BINDINGS_MIGRATION } from './feishu/bindings.mjs'
import { FEISHU_CHATS_MIGRATION } from './feishu/chats.mjs'
import { FEISHU_INBOX_MIGRATION, FEISHU_REACTION_MIGRATION } from './feishu/inbox.mjs'
import { FEISHU_ISSUE_THREADS_MIGRATION } from './feishu/issue-threads.mjs'
import { FEISHU_OUTBOX_MIGRATION } from './feishu/outbox.mjs'
import { SPEECH_POLICIES_MIGRATION } from './feishu/speech-policy.mjs'
import { FEISHU_APPS_MIGRATION, FEISHU_SERVICES_MIGRATION } from './feishu/store.mjs'
import { FEISHU_GRANTS_MIGRATION } from './feishu/user-grants.mjs'
import { MANAGER_BOARD_TRANSFER_MIGRATION } from './manager-board-transfer.mjs'
import {
  migrateManagerIssueChat,
  migrateManagerIssueOrigin,
  migrateManagerIssueV2,
} from './manager-issue-migrate.mjs'
import { REVIEWS_MIGRATION } from './reviews.mjs'

const MIGRATIONS = [
  `CREATE TABLE managers(id TEXT PRIMARY KEY, thread_id TEXT NOT NULL UNIQUE, body TEXT NOT NULL);
   CREATE TABLE objects(manager_id TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(manager_id,id));
   CREATE TABLE counters(manager_id TEXT NOT NULL, kind TEXT NOT NULL, value INTEGER NOT NULL, PRIMARY KEY(manager_id,kind));
   CREATE TABLE situations(manager_id TEXT PRIMARY KEY, body TEXT NOT NULL);
   CREATE TABLE changes(seq INTEGER PRIMARY KEY AUTOINCREMENT, manager_id TEXT NOT NULL, body TEXT NOT NULL);
   CREATE INDEX changes_manager ON changes(manager_id,seq);
   CREATE TABLE deliveries(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, manager_id TEXT NOT NULL, text TEXT NOT NULL);
   CREATE TABLE reports(thread_id TEXT PRIMARY KEY, body TEXT NOT NULL);`,
  // 收尾回合与投递事件一起留存；重启后按事件原文找回回合，不能把普通回合误认作收尾。
  `CREATE TABLE endings(manager_id TEXT PRIMARY KEY, event_id TEXT NOT NULL, text TEXT NOT NULL, turn_id TEXT);`,
  `CREATE TABLE questions(manager_id TEXT NOT NULL, decision_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(manager_id,decision_id));`,
  `CREATE TABLE suggestion_reviews(proposal_id TEXT PRIMARY KEY, manager_id TEXT NOT NULL, body TEXT NOT NULL);`,
  `CREATE TABLE manager_reports(manager_id TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(manager_id,id));
   CREATE TABLE manager_suggestion_versions(manager_id TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(manager_id,id));`,
  `CREATE TABLE manager_relations(manager_id TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(manager_id,id));`,
  `CREATE TABLE manager_resets(manager_id TEXT PRIMARY KEY, body TEXT NOT NULL);
   CREATE TABLE manager_history(thread_id TEXT PRIMARY KEY, manager_id TEXT NOT NULL);`,
  `CREATE TABLE issues(manager_id TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(manager_id,id));
   CREATE TABLE issue_comments(manager_id TEXT NOT NULL, issue_id TEXT NOT NULL, comment_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(manager_id,comment_id));
   CREATE TABLE issue_notifications(manager_id TEXT NOT NULL, event_id TEXT NOT NULL, issue_id TEXT NOT NULL, recipient TEXT NOT NULL, body TEXT NOT NULL, seen_at INTEGER, PRIMARY KEY(manager_id,event_id));
   CREATE TABLE issue_idempotency(manager_id TEXT NOT NULL, idem_key TEXT NOT NULL, kind TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(manager_id,idem_key));
   CREATE TABLE issue_meta(manager_id TEXT NOT NULL, issue_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(manager_id,issue_id));
   CREATE TABLE issue_history(seq INTEGER PRIMARY KEY AUTOINCREMENT, manager_id TEXT NOT NULL, body TEXT NOT NULL);
   CREATE INDEX issue_comments_issue ON issue_comments(manager_id,issue_id);
   CREATE INDEX issue_notifications_unread ON issue_notifications(manager_id,issue_id,recipient,seen_at);
   CREATE INDEX issue_history_manager ON issue_history(manager_id,seq);`,
  `CREATE TABLE manager_reset_requests(manager_id TEXT NOT NULL, request_id TEXT NOT NULL, body TEXT NOT NULL,
   PRIMARY KEY(manager_id,request_id));`,
  EXTERNAL_STORE_MIGRATION,
  MANAGER_BOARD_TRANSFER_MIGRATION,
  EXTERNAL_RESULT_REPLY_MIGRATION,
  EXTERNAL_ISSUE_STATUS_MIGRATION,
  `CREATE TABLE manager_idle_compact(thread_id TEXT PRIMARY KEY, body TEXT NOT NULL);`,
  FEISHU_APPS_MIGRATION,
  FEISHU_CHATS_MIGRATION + SPEECH_POLICIES_MIGRATION,
  FEISHU_INBOX_MIGRATION,
  REVIEWS_MIGRATION + FEISHU_OUTBOX_MIGRATION,
  FEISHU_BINDINGS_MIGRATION,
  FEISHU_GRANTS_MIGRATION,
  FEISHU_REACTION_MIGRATION,
  // issue 第二版：建表并在同一事务里迁移旧数据（manager-issue-migrate.mts）
  (db: DatabaseSync) => migrateManagerIssueV2(db, managerNow()),
  FEISHU_ISSUE_THREADS_MIGRATION + EXTERNAL_THREAD_REPLIES_MIGRATION,
  migrateManagerIssueChat,
  DINGTALK_MIGRATION,
  DINGTALK_MULTIBOT_MIGRATION,
  FEISHU_SERVICES_MIGRATION,
  DINGTALK_MANAGEMENT_MIGRATION,
  migrateManagerIssueOrigin,
] as const satisfies readonly (string | ((db: DatabaseSync) => void))[]
const runMigration = (db: DatabaseSync, step: (typeof MIGRATIONS)[number]) =>
  typeof step === 'string' ? db.exec(step) : step(db)
export const MANAGER_SCHEMA_VERSION = MIGRATIONS.length
export const managerNow = () => Math.floor(Date.now() / 1000)
/** 经理待办（I-n）落库的样子：归属不在对象里，在 issue_members。 */
export type StoredTodo = Omit<ManagerTodo, 'issue'>
export type BoardObject = ManagerDecision | StoredTodo | ManagerRequest
export interface ManagerDelivery {
  id: string
  managerId: string
  text: string
}
export interface ManagerIdleCompactState {
  attempted: string | null
  last?: ManagerIdleCompactRecord
}
export interface ManagerEnding {
  eventId: string
  text: string
  turnId: string | null
}
export interface QuestionState {
  managerId: string
  decisionId: import('../../protocol/src/manager-posts.mjs').ManagerPostId
  discussion: import('../../protocol/src/manager.mjs').ManagerDiscussion
  threadId: string | null
  /** 退休分叉的身份仍保留，迟到调用和重启都不能恢复写权限。 */
  threads: string[]
  threadHarnesses?: Record<string, string>
  retiredThreads?: string[]
  source: string
  revision: number
}
export interface ManagerHead {
  id: string
  threadId: string
}
export interface LineReport {
  text: string
  at: number
  turnId: string
  status: string
}
export interface ResetRecord {
  managerId: string
  oldThreadId: string
  phase: import('../../protocol/src/manager.mjs').ManagerResetState['phase']
  applied: string | null
  error?: string
  /** 已提交的换绑意图；跨库重放幂等，不声称 WAL 跨库原子。 */
  committed?: { manager: Manager; input: string }
  sourceArchived?: boolean
  summaryTurnId?: string
  oldTools?: unknown[]
  operation?: ManagerResetOperation
  plan?: import('./manager-create-validation.mjs').ManagerResetPlan
  requestHash?: string
  candidate?: { thread: Record<string, unknown> }
  /** start 尚无确定结果时不盲目重发，避免超时或重启生成第二候选。 */
  candidateStarting?: boolean
  summaryStarting?: boolean
  cleanup?: { harness: string; threadIds: string[] }[]
  handoverEventId?: string
  handoverTurnId?: string
  handoverSettled?: boolean
  /** 仅 agy：当前绑定的会话以空底座创建，支持 TurnOverlay 原地热更与原地 refresh。 */
  agyOverlay?: boolean
}

/** VACUUM INTO 读取一致快照（含未 checkpoint 的 WAL），并保留升级前的版本标记。 */
function snapshotManagerDatabase(db: DatabaseSync, path: string, version: number): void {
  const destination = `${path}.before-v${version + 1}`
  const temp = `${destination}.${randomUUID()}.tmp`
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      db.prepare('VACUUM INTO ?').run(temp)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temp, destination)
  } finally {
    if (existsSync(temp)) unlinkSync(temp)
  }
}

function assertManagerFilePrivacy(path: string): void {
  if (process.platform === 'win32') return
  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat) continue
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.())
      throw new Error('经理库或 WAL 文件不是仅当前用户可访问的普通文件')
  }
}

export function openManagerDatabase(stateDir: string): DatabaseSync {
  const path = join(stateDir, 'manager.sqlite')
  ensureParent(path)
  assertManagerFilePrivacy(path)
  if (existsSync(path) && statSync(path).size > 0) assertStoreFormat(path)
  if (!existsSync(path)) closeSync(openSync(path, 'a', 0o600))
  const db = new DatabaseSync(path)
  try {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
    if (version > MANAGER_SCHEMA_VERSION)
      throw new Error(`经理库版本 ${version} 高于支持的 ${MANAGER_SCHEMA_VERSION}，拒绝打开`)
    if (version > 0 && version < MANAGER_SCHEMA_VERSION) snapshotManagerDatabase(db, path, version)
    if (version === 0) initializeStoreFormat(db)
    db.exec('PRAGMA journal_mode=WAL')
    // SQLite 根据数据库权限创建 WAL/SHM；检查已有文件及本次打开后出现的文件。
    assertManagerFilePrivacy(path)
    for (let step = version; step < MANAGER_SCHEMA_VERSION; step++) {
      db.exec('BEGIN IMMEDIATE')
      try {
        runMigration(db, MIGRATIONS[step] as (typeof MIGRATIONS)[number])
        db.exec(`PRAGMA user_version=${step + 1}`)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

/** 只供外部来源预览；复用实际规则和索引，预览的事件和授权不会写入设备账本。 */
export function openPreviewManagerDatabase(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  for (const migration of MIGRATIONS) runMigration(db, migration)
  return db
}

const body = <T,>(row: Record<string, unknown> | undefined): T | null =>
  row ? (JSON.parse(String(row.body)) as T) : null

export class ManagerStore {
  readonly db: DatabaseSync
  /** 关于某些 X-n 的投递送达后（事务内）：issue 状态可能从“经理处理中”变了 */
  onIssueDelivered: ((managerId: string, issueIds: string[]) => void) | null = null
  /** 决策、请你做、待办落库后（事务内）：结局写时间线、重算所属 issue */
  onExternalIssueChanged: ((managerId: string, issueId: string) => void) | null = null
  onObjectSaved:
    | ((managerId: string, before: BoardObject | null, after: BoardObject) => void)
    | null = null
  constructor(db: DatabaseSync) {
    this.db = db
  }
  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  /** 已在事务里就直接做，否则开一个。 */
  atomic<T>(work: () => T): T {
    return this.db.isTransaction ? work() : this.transaction(work)
  }
  managers(): Manager[] {
    return this.db
      .prepare('SELECT body FROM managers ORDER BY rowid')
      .all()
      .map((row) => body<Manager>(row) as Manager)
  }
  /** 只要编号和主会话时，不读出、不解析经理正文 */
  managerHeads(): ManagerHead[] {
    return this.db
      .prepare('SELECT id, thread_id FROM managers ORDER BY rowid')
      .all()
      .map((row) => ({ id: String(row.id), threadId: String(row.thread_id) }))
  }
  manager(id: string): Manager | null {
    return body(this.db.prepare('SELECT body FROM managers WHERE id=?').get(id))
  }
  forThread(threadId: string): Manager | null {
    return body(this.db.prepare('SELECT body FROM managers WHERE thread_id=?').get(threadId))
  }
  saveManager(manager: Manager): void {
    this.db
      .prepare(
        'INSERT INTO managers VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body',
      )
      .run(manager.id, manager.threadId, JSON.stringify(manager))
  }
  idleCompact(threadId: string): ManagerIdleCompactState {
    return (
      body<ManagerIdleCompactState>(
        this.db.prepare('SELECT body FROM manager_idle_compact WHERE thread_id=?').get(threadId),
      ) ?? { attempted: null }
    )
  }
  saveIdleCompact(threadId: string, state: ManagerIdleCompactState): void {
    this.db
      .prepare(
        'INSERT INTO manager_idle_compact VALUES(?,?) ON CONFLICT(thread_id) DO UPDATE SET body=excluded.body',
      )
      .run(threadId, JSON.stringify(state))
  }
  reset(id: string): ResetRecord | null {
    return body(this.db.prepare('SELECT body FROM manager_resets WHERE manager_id=?').get(id))
  }
  saveReset(record: ResetRecord): void {
    if (!this.db.isTransaction) {
      this.transaction(() => this.saveReset(record))
      return
    }
    this.db
      .prepare(
        'INSERT INTO manager_resets VALUES(?,?) ON CONFLICT(manager_id) DO UPDATE SET body=excluded.body',
      )
      .run(record.managerId, JSON.stringify(record))
    if (record.operation) {
      this.db
        .prepare(
          'INSERT INTO manager_reset_requests VALUES(?,?,?) ON CONFLICT(manager_id,request_id) DO UPDATE SET body=excluded.body',
        )
        .run(record.managerId, record.operation.requestId, JSON.stringify(record))
      // 请求日志有界；源线程保护仍使过期确认无法再次换绑。
      this.db
        .prepare(
          'DELETE FROM manager_reset_requests WHERE manager_id=? AND rowid NOT IN (SELECT rowid FROM manager_reset_requests WHERE manager_id=? ORDER BY rowid DESC LIMIT 32)',
        )
        .run(record.managerId, record.managerId)
    }
  }
  resetRequest(id: string, requestId: string): ResetRecord | null {
    return body(
      this.db
        .prepare('SELECT body FROM manager_reset_requests WHERE manager_id=? AND request_id=?')
        .get(id, requestId),
    )
  }
  historical(threadId: string): Manager | null {
    const row = this.db
      .prepare('SELECT manager_id FROM manager_history WHERE thread_id=?')
      .get(threadId)
    return row ? this.manager(String(row.manager_id)) : null
  }
  history(id: string): string[] {
    return this.db
      .prepare('SELECT thread_id FROM manager_history WHERE manager_id=? ORDER BY rowid')
      .all(id)
      .map((row) => String(row.thread_id))
  }
  /** 会话树已按提交意图重放后，一笔事务更新索引、正文、临时追问和接班事件。 */
  finishRebind(record: ResetRecord): void {
    const committed = record.committed
    if (!committed) throw new Error('Missing committed manager rebind')
    this.transaction(() => {
      const after = committed.manager
      if (
        this.forThread(after.threadId)?.id === after.id &&
        this.historical(record.oldThreadId)?.id === after.id
      )
        return
      this.db
        .prepare('INSERT OR IGNORE INTO manager_history VALUES(?,?)')
        .run(record.oldThreadId, after.id)
      this.db
        .prepare('UPDATE managers SET thread_id=?, body=? WHERE id=?')
        .run(after.threadId, JSON.stringify(after), after.id)
      for (const state of this.questions(after.id)) {
        state.threadId = null
        this.saveQuestion(state)
      }
      // 接班提示必须是新经理首轮，重置期间用户答复等既有事件保持原顺序随后投递。
      this.db
        .prepare(
          'INSERT INTO deliveries(seq,id,manager_id,text) VALUES((SELECT coalesce(min(seq),1)-1 FROM deliveries),?,?,?)',
        )
        .run(record.handoverEventId ?? randomUUID(), after.id, committed.input)
      this.record(
        after.id,
        'manager',
        'user',
        { threadId: record.oldThreadId, harness: record.operation?.source.harness },
        after,
        'Manager session reset',
      )
      this.saveReset(
        record.operation
          ? { ...record, phase: 'ready', operation: { ...record.operation, committed: true } }
          : {
              managerId: after.id,
              oldThreadId: after.threadId,
              phase: 'ready',
              applied: record.applied,
              ...(record.agyOverlay ? { agyOverlay: true } : {}),
              ...(record.cleanup?.length ? { cleanup: record.cleanup } : {}),
            },
      )
    })
  }
  objects(managerId: string): BoardObject[] {
    return this.db
      .prepare('SELECT body FROM objects WHERE manager_id=? ORDER BY rowid')
      .all(managerId)
      .map((row) => body<BoardObject>(row) as BoardObject)
  }
  object(managerId: string, id: string): BoardObject | null {
    return body(
      this.db.prepare('SELECT body FROM objects WHERE manager_id=? AND id=?').get(managerId, id),
    )
  }
  saveObject(managerId: string, object: BoardObject): void {
    const before = this.onObjectSaved ? this.object(managerId, object.id) : null
    this.db
      .prepare(
        'INSERT INTO objects VALUES(?,?,?) ON CONFLICT(manager_id,id) DO UPDATE SET body=excluded.body',
      )
      .run(managerId, object.id, JSON.stringify(object))
    this.onObjectSaved?.(managerId, before, object)
  }
  suggestionReview(
    managerId: string,
    proposalId: string,
  ): import('../../protocol/src/suggestion-inbox.mjs').SuggestionReview | null {
    return body(
      this.db
        .prepare('SELECT body FROM suggestion_reviews WHERE proposal_id=? AND manager_id=?')
        .get(proposalId, managerId),
    )
  }
  saveSuggestionReview(
    managerId: string,
    proposalId: string,
    review: import('../../protocol/src/suggestion-inbox.mjs').SuggestionReview,
  ): void {
    this.db
      .prepare(
        'INSERT INTO suggestion_reviews VALUES(?,?,?) ON CONFLICT(proposal_id) DO UPDATE SET manager_id=excluded.manager_id, body=excluded.body',
      )
      .run(proposalId, managerId, JSON.stringify(review))
  }
  relations(managerId: string): import('../../protocol/src/manager-posts.mjs').ManagerRelation[] {
    return this.db
      .prepare('SELECT body FROM manager_relations WHERE manager_id=? ORDER BY rowid')
      .all(managerId)
      .map((row) => JSON.parse(String(row.body)))
  }
  saveRelation(
    managerId: string,
    relation: import('../../protocol/src/manager-posts.mjs').ManagerRelation,
  ): void {
    this.db
      .prepare(
        'INSERT INTO manager_relations VALUES(?,?,?) ON CONFLICT(manager_id,id) DO UPDATE SET body=excluded.body',
      )
      .run(managerId, relation.id, JSON.stringify(relation))
  }
  publishedReports(
    managerId: string,
  ): import('../../protocol/src/manager-posts.mjs').ManagerReport[] {
    return this.db
      .prepare('SELECT body FROM manager_reports WHERE manager_id=? ORDER BY rowid')
      .all(managerId)
      .map((row) => JSON.parse(String(row.body)))
  }
  publishedReport(
    managerId: string,
    id: string,
  ): import('../../protocol/src/manager-posts.mjs').ManagerReport | null {
    return body(
      this.db
        .prepare('SELECT body FROM manager_reports WHERE manager_id=? AND id=?')
        .get(managerId, id),
    )
  }
  savePublishedReport(
    managerId: string,
    report: import('../../protocol/src/manager-posts.mjs').ManagerReport,
  ): void {
    this.db
      .prepare(
        'INSERT INTO manager_reports VALUES(?,?,?) ON CONFLICT(manager_id,id) DO UPDATE SET body=excluded.body',
      )
      .run(managerId, report.id, JSON.stringify(report))
  }
  suggestionVersion(managerId: string, id: string): { revision: number; updatedAt: number } | null {
    return body(
      this.db
        .prepare('SELECT body FROM manager_suggestion_versions WHERE manager_id=? AND id=?')
        .get(managerId, id),
    )
  }
  saveSuggestionVersion(managerId: string, id: string, revision: number): void {
    this.db
      .prepare(
        'INSERT INTO manager_suggestion_versions VALUES(?,?,?) ON CONFLICT(manager_id,id) DO UPDATE SET body=excluded.body',
      )
      .run(managerId, id, JSON.stringify({ revision, updatedAt: managerNow() }))
  }
  questions(managerId?: string): QuestionState[] {
    return this.db
      .prepare(`SELECT body FROM questions ${managerId ? 'WHERE manager_id=?' : ''}`)
      .all(...(managerId ? [managerId] : []))
      .map((row) => body<QuestionState>(row) as QuestionState)
  }
  question(managerId: string, decisionId: string): QuestionState | null {
    return body(
      this.db
        .prepare('SELECT body FROM questions WHERE manager_id=? AND decision_id=?')
        .get(managerId, decisionId),
    )
  }
  saveQuestion(state: QuestionState): void {
    this.db
      .prepare(
        'INSERT INTO questions VALUES(?,?,?) ON CONFLICT(manager_id,decision_id) DO UPDATE SET body=excluded.body',
      )
      .run(state.managerId, state.decisionId, JSON.stringify(state))
  }
  nextId(managerId: string, kind: 'D' | 'I' | 'R' | 'P'): ManagerObjectId {
    const row = this.db
      .prepare(
        'INSERT INTO counters VALUES(?,?,1) ON CONFLICT(manager_id,kind) DO UPDATE SET value=value+1 RETURNING value',
      )
      .get(managerId, kind)
    return `${kind}-${Number(row?.value)}`
  }
  nextIssueId(managerId: string): `X-${number}` {
    const row = this.db
      .prepare(
        "INSERT INTO counters(manager_id,kind,value) VALUES(?, 'issue', 1) ON CONFLICT(manager_id,kind) DO UPDATE SET value=value+1 RETURNING value",
      )
      .get(managerId)
    return `X-${Number(row?.value)}`
  }
  issue(managerId: string, id: string): unknown | null {
    return body(
      this.db.prepare('SELECT body FROM issues WHERE manager_id=? AND id=?').get(managerId, id),
    )
  }
  issues(managerId: string): unknown[] {
    return this.db
      .prepare('SELECT body FROM issues WHERE manager_id=? ORDER BY rowid')
      .all(managerId)
      .map((row) => JSON.parse(String(row.body)))
  }
  saveIssue(managerId: string, id: string, value: unknown): void {
    this.db
      .prepare(
        'INSERT INTO issues VALUES(?,?,?) ON CONFLICT(manager_id,id) DO UPDATE SET body=excluded.body',
      )
      .run(managerId, id, JSON.stringify(value))
  }
  issueHasComments(managerId: string, issueId: string): boolean {
    return !!this.db
      .prepare('SELECT 1 FROM issue_comments WHERE manager_id=? AND issue_id=? LIMIT 1')
      .get(managerId, issueId)
  }
  issueComments(managerId: string, issueId: string): unknown[] {
    return this.db
      .prepare('SELECT body FROM issue_comments WHERE manager_id=? AND issue_id=? ORDER BY rowid')
      .all(managerId, issueId)
      .map((row) => JSON.parse(String(row.body)))
  }
  saveIssueComment(managerId: string, issueId: string, commentId: string, value: unknown): void {
    this.db
      .prepare(
        'INSERT INTO issue_comments VALUES(?,?,?,?) ON CONFLICT(manager_id,comment_id) DO UPDATE SET body=excluded.body',
      )
      .run(managerId, issueId, commentId, JSON.stringify(value))
  }
  issueMeta(managerId: string, issueId: string): unknown | null {
    return body(
      this.db
        .prepare('SELECT body FROM issue_meta WHERE manager_id=? AND issue_id=?')
        .get(managerId, issueId),
    )
  }
  saveIssueMeta(managerId: string, issueId: string, value: unknown): void {
    this.db
      .prepare(
        'INSERT INTO issue_meta VALUES(?,?,?) ON CONFLICT(manager_id,issue_id) DO UPDATE SET body=excluded.body',
      )
      .run(managerId, issueId, JSON.stringify(value))
  }
  saveIssueNotification(
    managerId: string,
    eventId: string,
    issueId: string,
    recipient: string,
    value: string,
  ): void {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO issue_notifications(manager_id,event_id,issue_id,recipient,body,seen_at) VALUES(?,?,?,?,?,NULL)',
      )
      .run(managerId, eventId, issueId, recipient, value)
  }
  markIssueSeen(managerId: string, issueId: string, at: number): boolean {
    const result = this.db
      .prepare(
        'UPDATE issue_notifications SET seen_at=? WHERE manager_id=? AND issue_id=? AND recipient=? AND seen_at IS NULL',
      )
      .run(at, managerId, issueId, 'user')
    return Number(result.changes) > 0
  }
  issueUnread(managerId: string, issueId: string, recipient: string): boolean {
    return (
      Number(
        this.db
          .prepare(
            'SELECT count(*) AS n FROM issue_notifications WHERE manager_id=? AND issue_id=? AND recipient=? AND seen_at IS NULL',
          )
          .get(managerId, issueId, recipient)?.n ?? 0,
      ) > 0
    )
  }
  idempotency(managerId: string, key: string, kind: string): unknown | null {
    const row = this.db
      .prepare('SELECT result FROM issue_idempotency WHERE manager_id=? AND idem_key=? AND kind=?')
      .get(managerId, key, kind)
    return row ? JSON.parse(String(row.result)) : null
  }
  saveIdempotency(managerId: string, key: string, kind: string, result: unknown): void {
    this.db
      .prepare('INSERT INTO issue_idempotency VALUES(?,?,?,?)')
      .run(managerId, key, kind, JSON.stringify(result))
  }
  situation(managerId: string): ManagerSituation | null {
    return body(this.db.prepare('SELECT body FROM situations WHERE manager_id=?').get(managerId))
  }
  saveSituation(managerId: string, situation: ManagerSituation): void {
    this.db
      .prepare(
        'INSERT INTO situations VALUES(?,?) ON CONFLICT(manager_id) DO UPDATE SET body=excluded.body',
      )
      .run(managerId, JSON.stringify(situation))
  }
  changes(managerId: string): ManagerChange[] {
    return this.db
      .prepare('SELECT body FROM changes WHERE manager_id=? ORDER BY seq DESC')
      .all(managerId)
      .map((row) => body<ManagerChange>(row) as ManagerChange)
      .filter((change) => !String(change.objectId).startsWith('X-'))
  }
  issueChanges(managerId: string): ManagerChange[] {
    return this.db
      .prepare('SELECT body FROM issue_history WHERE manager_id=? ORDER BY seq')
      .all(managerId)
      .map((row) => JSON.parse(String(row.body)))
  }
  /**
   * “下一步在谁”要的历史摘要（manager-issue-waiting.mts）：每条 X-n 用户最后一次说话、经理最后一次动作、
   * 最近一条记录。说话 = 新建、评论（含改评论）、改标题或正文。只取几个小字段，正文在库里解析。
   */
  issueWaitingHistory(
    managerId: string,
    issueId?: string,
  ): Map<
    string,
    {
      lastUserTalk: { seq: number; at: number } | null
      lastManager: { seq: number; at: number } | null
      lastAny: number | null
    }
  > {
    const rows = this.db
      .prepare(`SELECT seq, json_extract(body,'$.objectId') AS id, json_extract(body,'$.by') AS who,
        json_extract(body,'$.at') AS at,
        (json_type(body,'$.before') IS NULL OR json_type(body,'$.before') = 'null'
          OR json_extract(body,'$.after.commentId') IS NOT NULL
          OR EXISTS (SELECT 1 FROM json_each(body,'$.fields') WHERE value IN ('title','body'))) AS talk
      FROM issue_history
      WHERE manager_id=? AND json_extract(body,'$.objectId') LIKE ?
      ORDER BY seq`)
      .all(managerId, issueId ?? 'X-%')
    const facts = new Map<
      string,
      {
        lastUserTalk: { seq: number; at: number } | null
        lastManager: { seq: number; at: number } | null
        lastAny: number | null
      }
    >()
    for (const row of rows) {
      const id = String(row.id)
      const mark = { seq: Number(row.seq), at: Number(row.at) }
      const one = facts.get(id) ?? { lastUserTalk: null, lastManager: null, lastAny: null }
      one.lastAny = Math.max(one.lastAny ?? 0, mark.at)
      if (row.who === 'manager') one.lastManager = mark
      else if (row.who === 'user' && Number(row.talk)) one.lastUserTalk = mark
      facts.set(id, one)
    }
    return facts
  }
  /** 只查当前页需要的议题。用库内顺序选择最后一次转为受阻，不误取之后的编辑或旧周期。 */
  issueBlockedReasons(managerId: string, issueIds: readonly string[]): Map<string, string> {
    if (!issueIds.length) return new Map()
    const rows = this.db
      .prepare(`SELECT json_extract(h.body,'$.objectId') AS id, json_extract(h.body,'$.why') AS why
      FROM issue_history h
      JOIN (
        SELECT MAX(seq) AS seq FROM issue_history
        WHERE manager_id=? AND json_extract(body,'$.objectId') IN (SELECT value FROM json_each(?))
        AND json_extract(body,'$.before.status') <> 'blocked'
        AND json_extract(body,'$.after.status') = 'blocked'
        GROUP BY json_extract(body,'$.objectId')
      ) latest ON latest.seq=h.seq`)
      .all(managerId, JSON.stringify(issueIds))
    const reasons = new Map<string, string>()
    for (const { id, why } of rows) {
      const reason = typeof why === 'string' ? why.trim() : ''
      if (typeof id === 'string' && reason)
        reasons.set(id, Array.from(reason).slice(0, 500).join(''))
    }
    return reasons
  }
  recordIssue(
    managerId: string,
    objectId: import('../../protocol/src/manager-issues.mjs').ManagerIssueId,
    by: ManagerActor,
    before: object | null,
    after: object | null,
    why: string,
  ): void {
    const previous = before as Record<string, unknown> | null
    const next = after as Record<string, unknown> | null
    const fields = [
      ...new Set([...Object.keys(previous ?? {}), ...Object.keys(next ?? {})]),
    ].filter((key) => JSON.stringify(previous?.[key]) !== JSON.stringify(next?.[key]))
    this.db.prepare('INSERT INTO issue_history(manager_id,body) VALUES(?,?)').run(
      managerId,
      JSON.stringify({
        id: randomUUID(),
        objectId,
        by,
        at: managerNow(),
        fields,
        before,
        after,
        why,
      }),
    )
  }
  record(
    managerId: string,
    objectId: ManagerChange['objectId'],
    by: ManagerActor,
    before: object | null,
    after: object | null,
    why: string,
  ): void {
    const previous = before as Record<string, unknown> | null
    const next = after as Record<string, unknown> | null
    const fields = [
      ...new Set([...Object.keys(previous ?? {}), ...Object.keys(next ?? {})]),
    ].filter((key) => JSON.stringify(previous?.[key]) !== JSON.stringify(next?.[key]))
    const change: ManagerChange = {
      id: randomUUID(),
      objectId,
      by,
      at: managerNow(),
      fields,
      before: previous,
      after: next,
      why,
    }
    this.db
      .prepare('INSERT INTO changes(manager_id,body) VALUES(?,?)')
      .run(managerId, JSON.stringify(change))
  }
  enqueue(managerId: string, text: string): string {
    const id = randomUUID()
    this.db
      .prepare('INSERT INTO deliveries(id,manager_id,text) VALUES(?,?,?)')
      .run(id, managerId, text)
    return id
  }
  /** 压入队首（用于接班首轮与显式重试接班），保持后续用户答复与回报的既有顺序。 */
  enqueueFront(managerId: string, id: string, text: string): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO deliveries(seq,id,manager_id,text) VALUES((SELECT coalesce(min(seq),1)-1 FROM deliveries),?,?,?)',
      )
      .run(id, managerId, text)
  }
  /** 仅移除指定未投递事件，不触发接班已接受等投递成功副作用。 */
  dropDelivery(id: string): void {
    this.db.prepare('DELETE FROM deliveries WHERE id=?').run(id)
  }
  deliveries(managerId?: string): ManagerDelivery[] {
    return this.db
      .prepare(`SELECT * FROM deliveries ${managerId ? 'WHERE manager_id=?' : ''} ORDER BY seq`)
      .all(...(managerId ? [managerId] : []))
      .map((row) => ({
        id: String(row.id),
        managerId: String(row.manager_id),
        text: String(row.text),
      }))
  }
  hasDelivery(managerId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM deliveries WHERE manager_id=? LIMIT 1').get(managerId)
  }
  delivered(id: string): void {
    if (!this.db.isTransaction) {
      this.transaction(() => this.delivered(id))
      return
    }
    const delivery = this.db.prepare('SELECT manager_id FROM deliveries WHERE id=?').get(id)
    const record = delivery ? this.reset(String(delivery.manager_id)) : null
    if (record?.operation && record.handoverEventId === id) {
      delete record.error
      record.operation.handover = 'accepted'
      this.saveReset(record)
    }
    this.db.prepare('DELETE FROM deliveries WHERE id=?').run(id)
    const issues = this.db
      .prepare('DELETE FROM issue_deliveries WHERE delivery_id=? RETURNING manager_id, issue_id')
      .all(id)
    if (issues.length)
      this.onIssueDelivered?.(
        String(issues[0]?.manager_id),
        issues.map((row) => String(row.issue_id)),
      )
  }
  report(threadId: string): LineReport | null {
    return body(this.db.prepare('SELECT body FROM reports WHERE thread_id=?').get(threadId))
  }
  saveReport(threadId: string, report: LineReport): void {
    this.db
      .prepare(
        'INSERT INTO reports VALUES(?,?) ON CONFLICT(thread_id) DO UPDATE SET body=excluded.body',
      )
      .run(threadId, JSON.stringify(report))
  }
  beginEnding(managerId: string, eventId: string, text: string): void {
    this.db.prepare('INSERT INTO endings VALUES(?,?,?,NULL)').run(managerId, eventId, text)
  }
  ending(managerId: string): ManagerEnding | null {
    const row = this.db.prepare('SELECT * FROM endings WHERE manager_id=?').get(managerId)
    return row
      ? {
          eventId: String(row.event_id),
          text: String(row.text),
          turnId: row.turn_id === null ? null : String(row.turn_id),
        }
      : null
  }
  setEndingTurn(managerId: string, turnId: string): void {
    this.db.prepare('UPDATE endings SET turn_id=? WHERE manager_id=?').run(turnId, managerId)
  }
  close(): void {
    this.db.close()
  }
}
