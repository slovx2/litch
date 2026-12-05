// 只记录设备直接接收、引擎已接受的用户输入。归纳写入时间线或讨论，不向经理投递。
import { randomUUID } from 'node:crypto'
import {
  isManagerChatMessageId,
  MANAGER_CHAT_DISTILL_MAX,
  MANAGER_CHAT_LIST_EXCERPT_MAX,
  MANAGER_CHAT_LIST_MAX,
  MANAGER_CHAT_TEXT_MAX,
  type ManagerChatListedMessage,
  managerChatErrorText,
} from '../../protocol/src/client-tools-manager-chat.mjs'
import { EXTENSION } from '../../protocol/src/device.mjs'
import { legacyManagerChatQuestion, type ManagerQuestion } from '../../protocol/src/manager.mjs'
import {
  MANAGER_ISSUE_CHAT_METHOD,
  MANAGER_ISSUE_CHAT_NOTIFICATION,
  type ManagerChatChanged,
  type ManagerChatMarksPage,
  type ManagerChatOriginal,
  type ManagerChatTarget,
} from '../../protocol/src/manager-issue-chat.mjs'
import {
  isManagerIssueNumber,
  type ManagerChatMessageId,
  type ManagerChatMessageRef,
} from '../../protocol/src/manager-issue-v2.mjs'
import {
  parseSessionEvent,
  type SessionChatRoutingCheck,
} from '../../protocol/src/session-tree.mjs'
import type { DeviceToolCall } from './device-tools.mjs'
import type { DeviceManagers } from './manager.mjs'
import { isChatIssueEvent } from './manager-issue-events.mjs'
import type { QuestionState } from './manager-store.mjs'
import { fields, invalid, keys, text } from './manager-validate.mjs'
import { isObject } from './wire.mjs'

const RETENTION = 90 * 86400_000
const seconds = (time: unknown) => Math.floor(Number(time) / 1_000)
const MARKS_PAGE = 50
const clip = (value: string, max: number) => [...value].slice(0, max).join('')
type Row = Record<string, unknown>

const REF = (row: Row): ManagerChatMessageRef => ({
  id: String(row.id) as ManagerChatMessageId,
  at: seconds(row.at),
  threadId: String(row.thread_id),
  turnId: String(row.turn_id),
  ordinal: Number(row.ordinal),
  ...(typeof row.client_message_id === 'string' ? { clientMessageId: row.client_message_id } : {}),
})
const targets = (row: Row): ManagerChatTarget[] =>
  JSON.parse(String(row.targets)) as ManagerChatTarget[]

function ids(value: unknown): ManagerChatMessageId[] {
  if (!Array.isArray(value) || !value.length || !value.every(isManagerChatMessageId))
    return invalid('messages must contain user message numbers (U-n).', 'messages')
  return [...new Set(value)]
}

interface ChatSubmission {
  turnId: string | null
  clientId: string | null
  opening: boolean
  record(turnId: string): void
}

export class ManagerChat {
  private lastPruned = 0
  private readonly submissions = new Map<string, Set<ChatSubmission>>()
  private readonly completions = new Map<string, Map<string, () => void>>()
  private readonly retentionTimer: NodeJS.Timeout
  private readonly owner: DeviceManagers
  constructor(owner: DeviceManagers) {
    this.owner = owner
    this.prune()
    this.retentionTimer = setInterval(() => this.prune(), 3600_000)
    this.retentionTimer.unref()
  }
  close(): void {
    clearInterval(this.retentionTimer)
  }
  private get db() {
    return this.owner.store.db
  }
  prune(now = Date.now()): void {
    if (now - this.lastPruned < 3600_000) return
    this.db.prepare('DELETE FROM manager_chat_messages WHERE at<?').run(now - RETENTION)
    this.lastPruned = now
  }
  /** 在出站转发时截取原始参数；成功前只放内存，不占 U-n。 */
  input(threadId: string, given: Record<string, unknown>) {
    const manager = this.owner.store.forThread(threadId)
    if (manager?.status !== 'active' || !Array.isArray(given.input) || given.litchPeer) return null
    const parts = given.input.filter(isObject)
    if (parts.some((part) => part.litchPeer)) return null
    const lines = parts.flatMap((part) =>
      part.type === 'text' && typeof part.text === 'string' ? [part.text] : [],
    )
    // 自发事件即使从客户端桥到设备，也不能当成用户亲手发的字。
    if (lines.some((line) => parseSessionEvent(line).event)) return null
    const attachments = parts.filter(({ type }) =>
      ['image', 'localImage', 'audio', 'localAudio', 'file', 'localFile'].includes(String(type)),
    ).length
    const raw = lines.join('\n')
    const chars = raw.trim() ? [...raw] : []
    if (!chars.length && !attachments) return null
    const input = chars.slice(0, MANAGER_CHAT_TEXT_MAX).join('')
    const originalLength = chars.length > MANAGER_CHAT_TEXT_MAX ? chars.length : null
    const at = Date.now()
    const clientId =
      typeof given.clientUserMessageId === 'string' ? given.clientUserMessageId : null
    let recorded = false
    return (turnId: string): void => {
      if (recorded) return
      recorded = true
      if (this.owner.store.forThread(threadId)?.id !== manager.id) return
      this.prune()
      this.owner.store.atomic(() => {
        if (
          clientId &&
          this.db
            .prepare(`SELECT 1 FROM manager_chat_messages WHERE manager_id=?
          AND thread_id=? AND client_message_id=? LIMIT 1`)
            .get(manager.id, threadId, clientId)
        )
          return
        const counter = this.db
          .prepare(`INSERT INTO counters VALUES(?, 'U', 1)
          ON CONFLICT(manager_id,kind) DO UPDATE SET value=value+1 RETURNING value`)
          .get(manager.id)
        const num = Number(counter?.value)
        this.db
          .prepare(`INSERT INTO manager_chat_messages(
          manager_id,id,num,thread_id,turn_id,ordinal,client_message_id,at,text,original_length,attachments)
          VALUES(:m,:id,:num,:thread,:turn,
            (SELECT coalesce(max(ordinal)+1,0) FROM manager_chat_messages
              WHERE manager_id=:m AND thread_id=:thread AND turn_id=:turn),
            :client,:at,:text,:len,:attachments)`)
          .run({
            m: manager.id,
            id: `U-${num}`,
            num,
            thread: threadId,
            turn: turnId,
            client: clientId,
            at,
            text: input,
            len: originalLength,
            attachments,
          })
      })
    }
  }
  /**
   * 先登记正在发送的输入。响应、开始通知和已接受的用户条目都可能先到；
   * 结束通知也可能先于应答，此时等应答确认输入后再交给收尾检查。
   */
  submit(threadId: string, method: string, given: Row) {
    const record = this.input(threadId, given)
    if (!record) return null
    const opening = method === 'turn/start'
    const current = this.owner.tree.activeTurn(threadId)
    const submission: ChatSubmission = {
      opening,
      turnId:
        !opening && typeof given.expectedTurnId === 'string'
          ? given.expectedTurnId
          : opening
            ? null
            : current,
      clientId: typeof given.clientUserMessageId === 'string' ? given.clientUserMessageId : null,
      record,
    }
    const requests = this.submissions.get(threadId) ?? new Set()
    requests.add(submission)
    this.submissions.set(threadId, requests)
    const finish = (result?: unknown) => {
      const turn = isObject(result) && isObject(result.turn) ? result.turn : null
      const turnId = turn?.id ?? (isObject(result) ? result.turnId : undefined)
      if (!requests.delete(submission)) return
      if (!requests.size) this.submissions.delete(threadId)
      try {
        if (typeof turnId === 'string') record(turnId)
      } finally {
        // Relay 会在同一栈稍后把成功的应答标为用户回合。
        queueMicrotask(() => this.flushCompletions(threadId))
      }
    }
    return { finish, fail: () => finish() }
  }
  observeInput(method: string, params: Row): void {
    if (typeof params.threadId !== 'string') return
    const waiting = this.submissions.get(params.threadId)
    if (!waiting?.size) return
    const turn = isObject(params.turn) ? params.turn : null
    const item = isObject(params.item) ? params.item : null
    if (
      method === 'turn/started' &&
      typeof turn?.id === 'string' &&
      (turn.litchOrigin === undefined || turn.litchOrigin === 'user') &&
      !this.owner.tree.activeTurn(params.threadId)
    ) {
      const starts = [...waiting].filter((one) => one.opening && one.turnId === null)
      if (starts.length === 1) {
        const [start] = starts
        if (!start) return
        start.turnId = turn.id
        start.record(turn.id)
      }
    } else if (
      (method === 'item/started' || method === 'item/completed') &&
      typeof params.turnId === 'string' &&
      item?.type === 'userMessage' &&
      !item.litchPeer
    ) {
      const clientId = item.clientId ?? item.clientUserMessageId
      for (const one of waiting)
        if (
          one.clientId &&
          one.clientId === clientId &&
          (!one.turnId || one.turnId === params.turnId)
        ) {
          one.turnId = params.turnId
          one.record(params.turnId)
        }
    }
  }
  private isAwaiting(threadId: string, turnId: string): boolean {
    return [...(this.submissions.get(threadId) ?? [])].some(
      (one) => !one.turnId || one.turnId === turnId,
    )
  }
  private flushCompletions(threadId: string): void {
    const completions = this.completions.get(threadId)
    if (!completions) return
    for (const [turnId, deliver] of completions) {
      if (this.isAwaiting(threadId, turnId)) continue
      completions.delete(turnId)
      if (!this.owner.isClosed) deliver()
    }
    if (!completions.size) this.completions.delete(threadId)
  }
  deferCompletion(threadId: string, turnId: string, deliver: () => void): boolean {
    if (!this.isAwaiting(threadId, turnId)) return false
    const completions = this.completions.get(threadId) ?? new Map()
    if (!completions.has(turnId)) completions.set(turnId, deliver)
    this.completions.set(threadId, completions)
    return true
  }
  pending(managerId: string) {
    const row = this.db
      .prepare(`SELECT count(*) AS n,min(at) AS at FROM manager_chat_messages
      WHERE manager_id=? AND status='pending' AND at>=?`)
      .get(managerId, Date.now() - RETENTION)
    return { count: Number(row?.n ?? 0), oldestAt: row?.at == null ? null : seconds(row.at) }
  }
  unrouted(threadId: string, turnId: string): SessionChatRoutingCheck['messages'] {
    const manager = this.owner.store.forThread(threadId)
    if (manager?.status !== 'active') return []
    return this.db
      .prepare(`SELECT id, at, text FROM manager_chat_messages
      WHERE manager_id=:m AND thread_id=:thread AND status='pending' AND reminded_at IS NULL
        AND at>=:cutoff AND num<=(SELECT max(num) FROM manager_chat_messages
          WHERE manager_id=:m AND thread_id=:thread AND turn_id=:turn)
      ORDER BY num`)
      .all({ m: manager.id, thread: threadId, turn: turnId, cutoff: Date.now() - RETENTION })
      .map((row) => ({
        id: String(row.id) as ManagerChatMessageId,
        at: seconds(row.at),
        excerpt: clip(String(row.text), 120),
      }))
  }
  markReminded(threadId: string, ids: readonly ManagerChatMessageId[]): void {
    const manager = this.owner.store.forThread(threadId)
    if (!manager || !ids.length) return
    this.db
      .prepare(`UPDATE manager_chat_messages SET reminded_at=?
      WHERE manager_id=? AND thread_id=? AND status='pending' AND reminded_at IS NULL
      AND id IN (SELECT value FROM json_each(?))`)
      .run(Date.now(), manager.id, threadId, JSON.stringify(ids))
  }
  read(method: string, given: unknown): ManagerChatMarksPage | ManagerChatOriginal | null {
    const p = fields(given)
    const managerId = text(p.managerId, 'managerId')
    const threadId = text(p.threadId, 'threadId')
    const cutoff = Date.now() - RETENTION
    if (method === MANAGER_ISSUE_CHAT_METHOD.original) {
      keys(p, ['managerId', 'threadId', 'id'])
      if (!isManagerChatMessageId(p.id)) invalid('id must be a user message number (U-n).')
      const row = this.db
        .prepare(`SELECT text, attachments, original_length FROM manager_chat_messages
        WHERE manager_id=? AND thread_id=? AND id=? AND at>=?`)
        .get(managerId, threadId, String(p.id), cutoff)
      return row
        ? {
            text: String(row.text),
            attachments: Number(row.attachments),
            ...(row.original_length != null ? { originalLength: Number(row.original_length) } : {}),
          }
        : null
    }
    keys(p, ['managerId', 'threadId', 'cursor'])
    let before = Number.MAX_SAFE_INTEGER
    if (p.cursor !== undefined) {
      const cursor = text(p.cursor, 'cursor')
      before = Number(cursor)
      if (!/^[1-9][0-9]*$/.test(cursor) || !Number.isSafeInteger(before))
        invalid('Invalid chat marks cursor.')
    }
    const rows = this.db
      .prepare(`SELECT * FROM manager_chat_messages
      WHERE manager_id=? AND thread_id=? AND status='distilled' AND num<? AND at>=?
      ORDER BY num DESC LIMIT ?`)
      .all(managerId, threadId, before, cutoff, MARKS_PAGE + 1)
    const page = rows.slice(0, MARKS_PAGE)
    return {
      entries: page.map((row) => {
        const { id, turnId, ordinal, clientMessageId } = REF(row)
        return {
          id,
          turnId,
          ordinal,
          ...(clientMessageId ? { clientMessageId } : {}),
          targets: this.destinations(managerId, row),
        }
      }),
      nextCursor: rows.length > MARKS_PAGE ? String(page.at(-1)?.num) : null,
    }
  }
  private destinations(managerId: string, row: Row): ManagerChatTarget[] {
    const result = new Map<string, ManagerChatTarget>()
    for (const saved of targets(row)) {
      let target = saved
      try {
        if (isManagerIssueNumber(saved.id)) {
          const { id } = this.owner.issueWrites.target(managerId, saved.id)
          const body = this.owner.issueWrites.body(managerId, id)
          if (body) target = { id, title: body.title }
        } else {
          const post = this.owner.posts.current(managerId, saved.id)
          target = { id: post.id, title: post.title }
        }
      } catch {
        // 归纳时的去处仍可显示，即使原条目后来已不能读取。
      }
      result.set(target.id, target)
    }
    return [...result.values()]
  }
  private messages(
    managerId: string,
    status: 'pending' | 'all',
    limit: number,
  ): ManagerChatListedMessage[] {
    return this.db
      .prepare(`SELECT * FROM manager_chat_messages WHERE manager_id=? AND at>=?
      ${status === 'pending' ? "AND status='pending'" : ''}
      ORDER BY num DESC LIMIT ?`)
      .all(managerId, Date.now() - RETENTION, limit)
      .map((row) => ({
        id: String(row.id) as ManagerChatMessageId,
        at: seconds(row.at),
        excerpt: clip(String(row.text), MANAGER_CHAT_LIST_EXCERPT_MAX),
        status: row.status as ManagerChatListedMessage['status'],
        targets: this.destinations(managerId, row),
      }))
  }
  private checked(managerId: string, messages: readonly ManagerChatMessageId[]): Row[] {
    const rows = this.db
      .prepare(`SELECT * FROM manager_chat_messages
      WHERE manager_id=? AND at>=? AND id IN (SELECT value FROM json_each(?))`)
      .all(managerId, Date.now() - RETENTION, JSON.stringify(messages))
    const byId = new Map(rows.map((row) => [row.id, row]))
    return messages.map((id) => byId.get(id) ?? invalid(managerChatErrorText.invalidMessage(id)))
  }
  private changed(managerId: string, rows: readonly Row[]): void {
    const byThread = new Map<string, ManagerChatChanged['ids']>()
    for (const row of rows) {
      const { id, threadId } = REF(row)
      const list = byThread.get(threadId) ?? []
      list.push(id)
      byThread.set(threadId, list)
    }
    for (const [threadId, ids] of byThread)
      this.owner.tree.host.announce(
        MANAGER_ISSUE_CHAT_NOTIFICATION.changed,
        { managerId, threadId, ids },
        EXTENSION.managerIssueChat,
      )
  }

  tool(managerId: string, call: DeviceToolCall): unknown {
    const manager = this.owner.store.forThread(call.threadId)
    if (manager?.id !== managerId || manager.status !== 'active')
      invalid('These tools require the active manager conversation.')
    this.prune()
    const p = fields(call.arguments)
    if (call.tool === 'chat_messages') {
      keys(p, ['status', 'limit'])
      const status = p.status ?? 'pending'
      const limit = p.limit ?? MANAGER_CHAT_LIST_MAX
      if (status !== 'pending' && status !== 'all') return invalid('Invalid message status.')
      if (!Number.isInteger(limit) || Number(limit) < 1 || Number(limit) > MANAGER_CHAT_LIST_MAX)
        invalid(`Message limit must be between 1 and ${MANAGER_CHAT_LIST_MAX}.`)
      return { messages: this.messages(managerId, status, Number(limit)) }
    }
    if (call.tool === 'chat_skip') {
      keys(p, ['messages', 'reason'])
      const reason = text(p.reason, 'reason')
      const rows = this.checked(managerId, ids(p.messages)).filter(
        (row) => row.status !== 'distilled',
      )
      const skipped = rows.map((row) => REF(row).id)
      this.db
        .prepare(`UPDATE manager_chat_messages SET status='skipped', skip_reason=?
        WHERE manager_id=? AND id IN (SELECT value FROM json_each(?))`)
        .run(reason, managerId, JSON.stringify(skipped))
      this.changed(managerId, rows)
      return { skipped }
    }
    if (call.tool !== 'chat_distill') return invalid(`Unknown litch_manager tool: ${call.tool}.`)
    keys(p, ['target', 'text', 'messages', 'why'])
    const input = text(p.text, 'text').trim()
    if ([...input].length > MANAGER_CHAT_DISTILL_MAX)
      invalid(`text must be at most ${MANAGER_CHAT_DISTILL_MAX} characters.`)
    if (p.why !== undefined) text(p.why, 'why')
    const id = text(p.target, 'target')
    const rows =
      p.messages !== undefined
        ? this.checked(managerId, ids(p.messages))
        : this.db
            .prepare(`SELECT * FROM manager_chat_messages
        WHERE manager_id=? AND thread_id=? AND turn_id=? AND at>=? ORDER BY ordinal`)
            .all(managerId, call.threadId, call.turnId, Date.now() - RETENTION)
    if (!rows.length)
      invalid(managerChatErrorText.noTurnMessages(this.messages(managerId, 'pending', 10)))
    const refs = rows.map(REF)
    const at = Math.max(...refs.map((ref) => ref.at))
    const post = isManagerIssueNumber(id) ? null : this.owner.posts.current(managerId, id)
    const place = post ? this.owner.issueWrites.place(managerId, post.id) : id
    const issue = isManagerIssueNumber(place)
      ? this.owner.issueWrites.target(managerId, place)
      : null
    const body = issue ? this.owner.issueWrites.body(managerId, issue.id) : null
    if (body?.outcome) invalid(managerChatErrorText.issueEnded(body.id))
    const destination = post ?? body ?? invalid('target must be an issue or item of this manager.')
    const target: ManagerChatTarget = { id: destination.id, title: destination.title }
    this.owner.store.atomic(() => {
      if (post) {
        const state: QuestionState = this.owner.store.question(managerId, post.id) ?? {
          managerId,
          decisionId: post.id,
          threadId: null,
          threads: [],
          source: '',
          revision: 0,
          discussion: { messages: [], light: false, summary: null, forwarded: 0 },
        }
        const entry: ManagerQuestion = {
          id: randomUUID(),
          mode: 'distilled',
          question: input,
          answer: null,
          status: 'completed',
          refreshed: false,
          at,
          messages: refs,
        }
        state.discussion.messages.push(entry)
        this.owner.store.saveQuestion(state)
        this.owner.issueWrites.itemDiscussed(managerId, post, entry.id, 'distilled', 'user', at)
      } else if (body) {
        this.owner.issueEvents.append(
          managerId,
          body.id,
          null,
          'user_words',
          { kind: 'user' },
          { text: input, messages: refs, distilledBy: 'manager' },
          at,
        )
        this.owner.issueIndex.touch(managerId, [body.id], undefined, true)
      }
      const save = this.db.prepare(`UPDATE manager_chat_messages SET status='distilled',
        skip_reason=NULL, targets=? WHERE manager_id=? AND id=?`)
      for (const row of rows) {
        const destinations = [
          ...targets(row).filter((existing) => existing.id !== target.id),
          target,
        ]
        save.run(JSON.stringify(destinations), managerId, REF(row).id)
      }
    })
    this.changed(managerId, rows)
    if (post) this.owner.changed(managerId)
    return {
      target,
      messages: refs.map(({ id }) => id),
      ...(issue?.note ? { note: issue.note } : {}),
    }
  }
}

/** 旧连接看不到本扩展字段，并使用旧 seq 顺序的 latest。 */
export function projectLegacyManagerChat(
  value: unknown,
  owner?: DeviceManagers,
  managerId?: string,
): unknown {
  if (Array.isArray(value))
    return value.map((one) => projectLegacyManagerChat(one, owner, managerId))
  if (!isObject(value)) return value
  if (value.mode === 'distilled' && typeof value.question === 'string' && 'answer' in value)
    return legacyManagerChatQuestion(value as unknown as ManagerQuestion)
  const manager = typeof value.managerId === 'string' ? value.managerId : managerId
  const result: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(value)) {
    if (key === 'userInvolved') continue
    if (key === 'staleBy' && Array.isArray(field))
      result[key] = field.filter((event) => !isChatIssueEvent(event))
    else if (key === 'latest' && isManagerIssueNumber(value.id)) {
      result[key] =
        manager && owner
          ? (owner.issueIndex.row(manager, value.id)?.head.legacyLatest ??
            (isChatIssueEvent(field) ? null : field))
          : isChatIssueEvent(field)
            ? null
            : field
    } else result[key] = projectLegacyManagerChat(field, owner, manager)
  }
  return result
}
