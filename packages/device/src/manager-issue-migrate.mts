// 升级到 issue 第二版的一次性数据迁移：只依赖库内事实，不调模型，在 manager-store 的迁移事务里执行。
// 规则：X-n 的旧状态转成结束结果或外部等待；D/R/P/S 按关系定归属与相关；I-n 就地改写成待办；
// 与 X-n 有关系的线写归属；X-n 的旧历史与挂上条目的创建、结局回填成时间线。会话树不在这个库里，
// 未归类的线和建议卡、迁移一次性事件由设备启动时补（issue_v2_pending）。
import type { DatabaseSync } from 'node:sqlite'
import type {
  ManagerIssueEventActor,
  ManagerIssueEventBodies,
  ManagerIssueEventKind,
  ManagerIssueItemResult,
  ManagerIssueMemberId,
  ManagerIssueNumber,
  ManagerTodo,
} from '../../protocol/src/manager-issue-v2.mjs'
import { resolveIssueOrigin } from './manager-issue-facts.mjs'
import {
  MANAGER_ISSUE_CHAT_TABLES,
  MANAGER_ISSUE_ORIGIN_TABLES,
  MANAGER_ISSUE_V2_TABLES,
} from './manager-issue-schema.mjs'

type Row = Record<string, unknown>
type Json = Record<string, unknown>
interface Relation {
  from: { kind: string; target: string }
  to: { kind: string; target: string }
  kind: 'derived' | 'related'
  at: number
  by?: 'user' | 'manager' | 'projection'
}
interface PendingEvent {
  issueId: string
  objectId: string | null
  at: number
  kind: ManagerIssueEventKind
  actor: ManagerIssueEventActor
  body: unknown
  order: number
}

/** 迁移后留给设备启动时补完的一次性事件输入（不含要读会话树的未归类线和卡）。 */
export interface ManagerIssueV2PendingInput {
  decisions: string[]
  requests: string[]
  todos: string[]
  waitingOnUser: ManagerIssueNumber[]
  followUpResumed: ManagerIssueNumber[]
  blocked: ManagerIssueNumber[]
  todosLostNotes: string[]
}

const parse = (row: Row | undefined, field = 'body'): Json =>
  row ? (JSON.parse(String(row[field])) as Json) : {}
const isIssue = (id: string) => /^X-[1-9][0-9]*$/.test(id)
const isPost = (id: string) => /^(?:[DRP]-[1-9][0-9]*|S-.+)$/.test(id)
const isTodo = (id: string) => /^I-[1-9][0-9]*$/.test(id)
const actorOf = (by: unknown): ManagerIssueEventActor => ({
  kind:
    by === 'user' || by === 'user-conversation' ? 'user' : by === 'device' ? 'device' : 'manager',
})
const preview = (text: unknown) =>
  Array.from(String(text ?? ''))
    .slice(0, 160)
    .join('')

/** 每个对象按关系定归属与相关：对象 source 是 X-n > X-n 的 source 是对象 > related；同档取最早。 */
function ownership(relations: Relation[]): Map<string, { owner: string; related: string[] }> {
  const ranked = new Map<string, { tier: number; at: number; order: number; issue: string }[]>()
  relations.forEach((relation, order) => {
    const { from, to } = relation
    let object: string | null = null
    let issue: string | null = null
    let tier = 3
    if (isIssue(to.target) && !isIssue(from.target)) {
      object = from.target
      issue = to.target
      tier = relation.kind === 'derived' ? 1 : 3
    } else if (isIssue(from.target) && !isIssue(to.target)) {
      object = to.target
      issue = from.target
      tier = relation.kind === 'derived' ? 2 : 3
    }
    if (!object || !issue) return
    const key = from.kind === 'thread' || to.kind === 'thread' ? `thread:${object}` : object
    if (!isPost(key) && !isTodo(key) && !key.startsWith('thread:')) return
    ranked.set(key, [...(ranked.get(key) ?? []), { tier, at: relation.at, order, issue }])
  })
  const result = new Map<string, { owner: string; related: string[] }>()
  for (const [object, entries] of ranked) {
    const sorted = [...entries].sort((a, b) => a.tier - b.tier || a.at - b.at || a.order - b.order)
    const owner = sorted[0]?.issue as string
    result.set(object, {
      owner,
      related: [...new Set(sorted.map((entry) => entry.issue))].filter((one) => one !== owner),
    })
  }
  return result
}

const decisionResult = (status: unknown): ManagerIssueItemResult | null =>
  status === 'answered' || status === 'ignored' || status === 'withdrawn' || status === 'expired'
    ? status
    : null
const requestResult = (body: Json): ManagerIssueItemResult | null => {
  if (body.status === 'cancelled') return 'cancelled'
  if (body.status === 'delivered') return 'delivered'
  if (body.status === 'replied')
    return (body.response as Json | null)?.ignored === true ? 'ignored' : 'replied'
  return null
}

/** 在已开的迁移事务里执行：建表并迁移全部经理的数据。 */
export function migrateManagerIssueV2(db: DatabaseSync, now: number): void {
  db.exec(MANAGER_ISSUE_V2_TABLES)
  const managers = db.prepare('SELECT id, body FROM managers ORDER BY rowid').all()
  for (const manager of managers) migrateManager(db, String(manager.id), parse(manager), now)
}

function migrateManager(db: DatabaseSync, managerId: string, manager: Json, now: number): void {
  const relations = db
    .prepare('SELECT body FROM manager_relations WHERE manager_id=? ORDER BY rowid')
    .all(managerId)
    .map((row) => parse(row) as unknown as Relation)
  const owners = ownership(relations)
  const events: PendingEvent[] = []
  let order = 0
  const push = <K extends ManagerIssueEventKind>(
    issueId: string,
    objectId: string | null,
    at: number,
    kind: K,
    actor: ManagerIssueEventActor,
    body: ManagerIssueEventBodies[K],
  ) => events.push({ issueId, objectId, at, kind, actor, body, order: order++ })
  const member = db.prepare(
    'INSERT OR IGNORE INTO issue_members(manager_id,object_id,issue_id,role,at,by) VALUES(?,?,?,?,?,?)',
  )
  const input: ManagerIssueV2PendingInput = {
    decisions: [],
    requests: [],
    todos: [],
    waitingOnUser: [],
    followUpResumed: [],
    blocked: [],
    todosLostNotes: [],
  }
  const issueIds = new Set<string>()

  // 2 X-n：旧状态 → 结束结果或外部等待；跟进开关与“等谁”丢弃；旧历史回填时间线
  const history = db
    .prepare('SELECT seq, body FROM issue_history WHERE manager_id=? ORDER BY seq')
    .all(managerId)
    .map((row) => parse(row))
  const refs = new Set(
    db
      .prepare(
        "SELECT DISTINCT issue_id FROM external_refs WHERE manager_id=? AND provider='github'",
      )
      .all(managerId)
      .map((row) => String(row.issue_id)),
  )
  for (const row of db
    .prepare('SELECT id, body FROM issues WHERE manager_id=? ORDER BY rowid')
    .all(managerId)) {
    const id = String(row.id) as ManagerIssueNumber
    issueIds.add(id)
    const issue = parse(row)
    const meta = parse(
      db
        .prepare('SELECT body FROM issue_meta WHERE manager_id=? AND issue_id=?')
        .get(managerId, id),
    )
    const own = history.filter((entry) => entry.objectId === id)
    const status = String(issue.status)
    const ended = status === 'resolved' || status === 'closed'
    const statusChanges = own.filter(
      (entry) => Array.isArray(entry.fields) && (entry.fields as string[]).includes('status'),
    )
    const lastStatus = statusChanges.at(-1)
    if (ended) {
      issue.outcome = status === 'resolved' ? 'done' : 'dropped'
      issue.endedAt = Number(lastStatus?.at ?? issue.updatedAt)
      issue.endedBy = lastStatus?.by === 'user' ? 'user' : 'manager'
      issue.endReason = null
    } else if (status === 'blocked') {
      const blockedAt = [...statusChanges]
        .reverse()
        .find((entry) => (entry.after as Json | null)?.status === 'blocked')
      const reason =
        String(issue.blockedReason ?? '').trim() ||
        String(blockedAt?.why ?? '').trim() ||
        'Blocked before the upgrade'
      issue.wait = {
        on: refs.has(id) ? 'github' : 'other',
        what: Array.from(reason).slice(0, 500).join(''),
        checkAt: now,
        at: now,
      }
      input.blocked.push(id)
    }
    delete issue.blockedReason
    const follow = (meta.followUp as Json | undefined) ?? (issue.followUp as Json | undefined)
    if (!ended && follow?.state === 'off') input.followUpResumed.push(id)
    if (!ended && (meta.waitingOn as Json | undefined)?.on === 'user') input.waitingOnUser.push(id)
    delete meta.waitingOn
    if (meta.followUp) delete meta.followUp
    issue.followUp = {
      state: 'on',
      changedAt: (issue.followUp as Json | undefined)?.changedAt ?? issue.createdAt,
      changedBy: (issue.followUp as Json | undefined)?.changedBy ?? 'manager',
    }
    meta.revision = Number(meta.revision ?? 0) + 1
    meta.updatedAt = Math.max(Number(meta.updatedAt ?? 0), Number(issue.updatedAt ?? 0))
    db.prepare('UPDATE issues SET body=? WHERE manager_id=? AND id=?').run(
      JSON.stringify(issue),
      managerId,
      id,
    )
    db.prepare(
      'INSERT INTO issue_meta(manager_id,issue_id,body) VALUES(?,?,?) ON CONFLICT(manager_id,issue_id) DO UPDATE SET body=excluded.body',
    ).run(managerId, id, JSON.stringify(meta))
    const created = (entry: Json) => !entry.before && (entry.after as Json | null)?.id === id
    for (const entry of own) {
      const at = Number(entry.at)
      const actor = actorOf(entry.by)
      const after = (entry.after as Json | null) ?? {}
      const fields = Array.isArray(entry.fields) ? (entry.fields as string[]) : []
      // 旧评论新建与 issue 新建的 before 都是 null；按评论编号与议题编号区分。
      if (typeof after.commentId === 'string') {
        push(id, null, at, 'comment', actor, {
          commentId: after.commentId,
          preview: preview(after.body),
        })
      } else if (created(entry)) {
        push(id, null, at, 'created', actor, {
          title: String(after.title ?? issue.title),
          via: actor.kind === 'user' ? 'user' : 'manager',
        })
      } else {
        const changed = (['title', 'body', 'status'] as const).filter((field) =>
          fields.includes(field),
        )
        if (changed.length) push(id, null, at, 'edited', actor, { fields: changed })
      }
    }
    if (!own.some(created))
      push(id, null, Number(issue.createdAt), 'created', actorOf(issue.author), {
        title: String(issue.title),
        via: (issue.author as Json | undefined)?.kind === 'user' ? 'user' : 'manager',
      })
  }
  const known = (issue: string | undefined) => (issue && issueIds.has(issue) ? issue : null)
  const assign = (object: string, at: number) => {
    const found = owners.get(object)
    const owner = known(found?.owner)
    if (!owner) return null
    member.run(managerId, object, owner, 'owner', at, 'migration')
    for (const related of found?.related ?? [])
      if (known(related)) member.run(managerId, object, related, 'related', at, 'migration')
    return owner
  }

  // 3 决策、请你做：归属、创建与结局
  for (const row of db
    .prepare("SELECT id, body FROM objects WHERE manager_id=? AND (id LIKE 'D-%' OR id LIKE 'R-%')")
    .all(managerId)) {
    const id = String(row.id) as `D-${number}` | `R-${number}`
    const object = parse(row)
    const decision = id.startsWith('D-')
    const owner = assign(id, now)
    const result = decision ? decisionResult(object.status) : requestResult(object)
    if (!owner) {
      if (!result) (decision ? input.decisions : input.requests).push(id)
      continue
    }
    const title = String(object.title)
    const kind = decision ? 'decision' : 'request'
    push(
      owner,
      id,
      Number(object.createdAt),
      'item_created',
      { kind: 'manager' },
      { id, kind, title },
    )
    if (result) {
      const closed = object.closed as Json | null
      const answer = object.answer as Json | null
      const response = object.response as Json | null
      const cancelled = object.cancelled as Json | null
      const at = Number(
        answer?.at ?? closed?.at ?? response?.at ?? cancelled?.at ?? object.updatedAt,
      )
      push(
        owner,
        id,
        at,
        'item_resolved',
        { kind: result === 'expired' || result === 'withdrawn' ? 'manager' : 'user' },
        { id, kind, title, result },
      )
    }
  }
  // 报告：归属与发布
  for (const row of db
    .prepare('SELECT id, body FROM manager_reports WHERE manager_id=?')
    .all(managerId)) {
    const id = String(row.id) as `P-${number}`
    const report = parse(row)
    const owner = assign(id, now)
    if (owner)
      push(
        owner,
        id,
        Number(report.createdAt),
        'report_posted',
        { kind: 'manager' },
        {
          id,
          title: String(report.title),
        },
      )
  }
  // 建议卡：显式关系定归属；没有关系的跟线（读时继承），设备启动时再列未归类
  for (const object of owners.keys()) if (object.startsWith('S-')) assign(object, now)
  // 5 线
  for (const object of owners.keys()) if (object.startsWith('thread:')) assign(object, now)

  // 4 I-n → 待办
  const deferReasons = new Map<string, string>()
  for (const row of db
    .prepare(
      "SELECT body FROM changes WHERE manager_id=? AND json_extract(body,'$.objectId') LIKE 'I-%' ORDER BY seq",
    )
    .all(managerId)) {
    const change = parse(row)
    if ((change.after as Json | null)?.status === 'deferred' && typeof change.why === 'string')
      deferReasons.set(String(change.objectId), change.why)
  }
  for (const row of db
    .prepare("SELECT id, body FROM objects WHERE manager_id=? AND id LIKE 'I-%'")
    .all(managerId)) {
    const id = String(row.id) as `I-${number}`
    const item = parse(row)
    const status = String(item.status)
    const state: ManagerTodo['state'] =
      status === 'done' ? 'done' : status === 'deferred' ? 'dropped' : 'open'
    const owner = item.owner as ManagerTodo['owner']
    const todo: Omit<ManagerTodo, 'issue'> = {
      id,
      title: Array.from(String(item.title)).slice(0, 120).join(''),
      state,
      owner:
        owner?.kind === 'line' ? { kind: 'line', threadId: owner.threadId } : { kind: 'manager' },
      links: Array.isArray(item.links) ? (item.links as ManagerTodo['links']) : [],
      ...(state === 'dropped' ? { closedReason: deferReasons.get(id) ?? '旧事项已推迟' } : {}),
      revision: Number(item.revision ?? 1) + 1,
      createdAt: Number(item.createdAt),
      updatedAt: now,
      ...(state === 'open' ? {} : { closedAt: Number(item.updatedAt ?? item.createdAt) }),
    }
    db.prepare('UPDATE objects SET body=? WHERE manager_id=? AND id=?').run(
      JSON.stringify(todo),
      managerId,
      id,
    )
    let issue = known(owners.get(id)?.owner)
    if (!issue && todo.owner.kind === 'line')
      issue = known(owners.get(`thread:${todo.owner.threadId}`)?.owner)
    if (issue) member.run(managerId, id, issue, 'owner', now, 'migration')
    else if (state === 'open') input.todos.push(id)
    const lost =
      String(item.why ?? '').trim() !== '' ||
      (Array.isArray(item.unverified) && item.unverified.length > 0)
    if (state === 'open' && lost) input.todosLostNotes.push(id)
  }

  // 旧图上的关联曾显示在议题时间线。回填能识别的看板对象，外部链接仍留在原记录里。
  for (const relation of relations) {
    for (const [side, peer] of [
      [relation.from, relation.to],
      [relation.to, relation.from],
    ]) {
      if (!side || !peer || !issueIds.has(side.target)) continue
      const issue = side.target as ManagerIssueNumber
      const object = (
        peer.kind === 'thread' ? `thread:${peer.target}` : peer.target
      ) as ManagerIssueMemberId
      if (!isIssue(object) && !isPost(object) && !isTodo(object) && !object.startsWith('thread:'))
        continue
      push(
        issue,
        isIssue(object) ? null : object,
        relation.at,
        'related_changed',
        actorOf(relation.by === 'projection' ? 'device' : relation.by),
        {
          object,
          added: [issue],
          removed: [],
        },
      )
    }
  }

  // 7 时间线：按时间先后写入，seq 与时间同序
  const insert = db.prepare(
    'INSERT INTO issue_events(manager_id,issue_id,object_id,at,kind,actor,body,migrated) VALUES(?,?,?,?,?,?,?,1)',
  )
  for (const event of events.sort((a, b) => a.at - b.at || a.order - b.order))
    insert.run(
      managerId,
      event.issueId,
      event.objectId,
      event.at,
      event.kind,
      JSON.stringify(event.actor),
      JSON.stringify(event.body),
    )

  // 8 一次性事件：设备启动时补上会话树里的未归类线与卡再投递；已结束的经理只迁数据
  if (manager.status !== 'ended')
    db.prepare('INSERT INTO issue_v2_pending VALUES(?,?)').run(managerId, JSON.stringify(input))
}

/** 条目没有归属或归属已经结束时，不把旧讨论补进时间线。 */
export function migrateManagerIssueChat(db: DatabaseSync): void {
  db.exec(MANAGER_ISSUE_CHAT_TABLES)
  backfillManagerItemDiscussions(db)
  // 线派出的卡可能没有自己的成员行；启动后从会话库补齐这批旧卡的归属。
  db.exec(`INSERT INTO manager_chat_pending_items
    SELECT manager_id,object_id FROM (
      SELECT manager_id,decision_id AS object_id FROM questions WHERE decision_id GLOB 'S-*'
      UNION SELECT manager_id,issue_id FROM issue_comments WHERE issue_id GLOB 'S-*'
    ) q WHERE NOT EXISTS (
      SELECT 1 FROM issue_members m WHERE m.manager_id=q.manager_id AND m.object_id=q.object_id
        AND m.role IN ('owner','none')
    )`)
}

/** 旧版归档导入也复用；可限于本次新增的条目，避免重复补目标看板的历史。 */
export function backfillManagerItemDiscussions(
  db: DatabaseSync,
  managerId?: string,
  imported?: readonly string[],
  inherited?: Readonly<Record<string, { issueId: string; title: string }>>,
): void {
  const members = inherited
    ? `(SELECT ? AS manager_id,key AS object_id,
    json_extract(value,'$.issueId') AS issue_id,json_extract(value,'$.title') AS title
    FROM json_each(?))`
    : `(SELECT manager_id,object_id,issue_id,NULL AS title
    FROM issue_members WHERE role='owner')`
  const entries = (table: 'questions' | 'issue_comments', key: string) =>
    db
      .prepare(`SELECT q.manager_id, q.${key} AS id, q.body, m.issue_id,
      coalesce(m.title, json_extract(o.body,'$.title'), json_extract(p.body,'$.title'),
        json_extract(s.body,'$.title'), json_extract(i.body,'$.title'), q.${key}) AS title
      FROM ${table} q
      JOIN ${members} m ON m.manager_id=q.manager_id AND m.object_id=q.${key}
      JOIN issues x ON x.manager_id=m.manager_id AND x.id=m.issue_id AND json_extract(x.body,'$.outcome') IS NULL
      LEFT JOIN objects o ON o.manager_id=q.manager_id AND o.id=q.${key}
      LEFT JOIN manager_reports p ON p.manager_id=q.manager_id AND p.id=q.${key}
      LEFT JOIN manager_board_archived_suggestions s ON s.manager_id=q.manager_id AND s.id=q.${key}
      LEFT JOIN issues i ON i.manager_id=q.manager_id AND i.id=q.${key}
      ${managerId !== undefined && !inherited ? `WHERE q.manager_id=? AND q.${key} IN (SELECT value FROM json_each(?))` : ''}`)
      .all(
        ...(managerId === undefined
          ? []
          : [managerId, JSON.stringify(inherited ?? imported ?? [])]),
      )
  const insert =
    db.prepare(`INSERT INTO issue_events (manager_id,issue_id,object_id,at,kind,actor,body,migrated)
    VALUES(?,?,?,?,'item_discussed',?,?,1)`)
  const add = (
    row: Row,
    entryId: unknown,
    at: unknown,
    role: ManagerIssueEventBodies['item_discussed']['role'],
    actor: ManagerIssueEventActor['kind'],
  ) => {
    const id = String(row.id)
    if (!isPost(id) || typeof entryId !== 'string' || !Number.isSafeInteger(at)) return
    const kind = { D: 'decision', R: 'request', P: 'report', S: 'suggestion' }[id[0] ?? '']
    insert.run(
      String(row.manager_id),
      String(row.issue_id),
      id,
      Number(at),
      JSON.stringify({ kind: actor }),
      JSON.stringify({ id, kind, title: row.title, entryId, role }),
    )
  }
  for (const row of entries('questions', 'decision_id')) {
    const messages = (parse(row).discussion as { messages?: Json[] } | undefined)?.messages ?? []
    for (const q of messages) {
      if (q.mode === 'distilled') {
        add(row, q.id, q.at, 'distilled', 'user')
        continue
      }
      if (typeof q.question === 'string' && q.question.trim())
        add(row, q.id, q.at, 'question', 'user')
      if (q.status === 'completed' && typeof q.answer === 'string' && q.answer.trim())
        add(row, q.id, q.answeredAt, 'answer', q.mode === 'temporary' ? 'question' : 'manager')
    }
  }
  for (const row of entries('issue_comments', 'issue_id')) {
    const comment = parse(row)
    const kind = (comment.author as Json | undefined)?.kind
    add(row, comment.id, comment.createdAt, 'comment', kind === 'user' ? 'user' : 'manager')
  }
}

/** 给 issue_state 补 origin 列并按历史事实回填索引与 head；不篡改历史 issues.body。 */
export function migrateManagerIssueOrigin(db: DatabaseSync): void {
  db.exec(MANAGER_ISSUE_ORIGIN_TABLES)
  const githubAtStmt = db.prepare(
    `SELECT min(coalesce(json_extract(body,'$.createdAt'), ${Number.MAX_SAFE_INTEGER})) AS at
     FROM external_refs WHERE manager_id=? AND issue_id=? AND provider='github'`,
  )
  const feishuAtStmt = db.prepare(
    'SELECT min(at) AS at FROM feishu_issue_threads WHERE manager_id=? AND issue_id=?',
  )
  const update = db.prepare(
    'UPDATE issue_state SET origin=?, head=? WHERE manager_id=? AND issue_id=?',
  )
  const rows = db
    .prepare(
      `SELECT s.manager_id, s.issue_id, s.head, i.body
       FROM issue_state s
       LEFT JOIN issues i ON i.manager_id=s.manager_id AND i.id=s.issue_id`,
    )
    .all()
  for (const row of rows) {
    const managerId = String(row.manager_id)
    const issueId = String(row.issue_id)
    const body = row.body ? (JSON.parse(String(row.body)) as Json) : {}
    const head = JSON.parse(String(row.head)) as Json
    const githubRow = githubAtStmt.get(managerId, issueId)
    const feishuRow = feishuAtStmt.get(managerId, issueId)
    const origin = resolveIssueOrigin({
      storedOrigin: body.origin,
      authorKind: String((body.author as Json | undefined)?.kind ?? head.author ?? ''),
      hasCapture: Boolean(body.capture ?? head.capture),
      githubAt: githubRow?.at == null ? null : Number(githubRow.at),
      feishuAt: feishuRow?.at == null ? null : Number(feishuRow.at),
    })
    head.origin = origin
    update.run(origin, JSON.stringify(head), managerId, issueId)
  }
}
