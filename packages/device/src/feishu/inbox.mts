// 飞书收件箱：群里和私聊里谁找了经理。
// 私聊：已绑定的人发的每一条都进收件箱（没绑定的人的私聊根本不落库）。
// 群：消息落库后同步判定（处理函数返回、SDK 回 ACK 之前就写进收件箱），条件是：
// 1. 找的是机器人：@ 了机器人（按 open_id 精确比较），或回复的是机器人发的消息；
// 2. 发送人在本群的叫醒名单里：手选的成员，加上开关开着时本应用全部已绑定用户。
// 回复的那条本地没有时先标“待分拣”，后台回源读一次再判；设备重启时把待分拣的重新判一遍。
// 收件箱只存消息 ID 和判定结果，不存正文；正文在消息库里，进了收件箱的消息过保留期只清正文。
import type { FeishuInboxEntry, FeishuInboxTrigger } from '../../../protocol/src/feishu.mjs'
import { checkManagerDirectAccess } from '../im-dual-mode.mjs'
import type { FeishuChats } from './chats.mjs'
import type { FeishuIssueThreads } from './issue-threads.mjs'
import type { ImMessages, MessageSource, StoredMessage } from './messages.mjs'
import type { FeishuRecords } from './records.mjs'
import { effectiveTarget, type FeishuAppRecord, type FeishuStore } from './store.mjs'

export const FEISHU_INBOX_MIGRATION = `
CREATE TABLE feishu_inbox(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, app_id TEXT NOT NULL, message_id TEXT NOT NULL,
  manager_id TEXT NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(app_id, message_id)
);
CREATE INDEX feishu_inbox_manager ON feishu_inbox(manager_id, status, seq);
CREATE TABLE feishu_context_cursor(
  manager_id TEXT NOT NULL, app_id TEXT NOT NULL, chat_id TEXT NOT NULL, last_seq INTEGER NOT NULL,
  PRIMARY KEY(manager_id, app_id, chat_id)
);
CREATE TABLE feishu_deliveries(
  delivery_id TEXT PRIMARY KEY, manager_id TEXT NOT NULL, app_id TEXT NOT NULL, at INTEGER NOT NULL,
  body TEXT NOT NULL
);
CREATE INDEX feishu_deliveries_app ON feishu_deliveries(app_id, at);
`

export const FEISHU_REACTION_MIGRATION = 'ALTER TABLE feishu_inbox ADD COLUMN ack_reaction_id TEXT;'

/** 补缺口补到的找机器人的消息，只有 24 小时内的进收件箱 */
const GAP_INBOX_WINDOW = 86_400

export interface FeishuInboxOptions {
  store: FeishuStore
  messages: ImMessages
  chats: FeishuChats
  records: FeishuRecords
  issueThreads: FeishuIssueThreads
  /** 秒 */
  now: () => number
  log: (message: string) => void
  /** 收件箱变了（新条目、送达、处理完） */
  changed: (managerId: string, appId: string) => void
}

/** 已绑定用户（私聊绑定挂进来）；没绑定的是 null */
export type FeishuBoundLookup = (appId: string, openId: string) => { name: string } | null

type InboxBody = Omit<FeishuInboxEntry, 'inboxId' | 'status'>

export class FeishuInbox {
  private readonly options: FeishuInboxOptions
  /** 每条进收件箱后通知投递（排定叫醒时间） */
  private readonly queuedHooks: ((entry: FeishuInboxEntry) => void)[] = []
  bound: FeishuBoundLookup = () => null
  /** 绑定受限服务的应用来信直通受限分发器，完全绕开经理收件箱与攒批。 */
  onRestrictedMessage:
    | ((app: FeishuAppRecord, message: StoredMessage, trigger: FeishuInboxTrigger) => void)
    | null = null
  /** 直连私人助手未确认对外开放时拦截非本人来信的审计回调。 */
  onManagerOthersBlocked:
    | ((
        app: FeishuAppRecord,
        message: Pick<StoredMessage, 'chatId' | 'chatKind' | 'senderId' | 'messageId'>,
      ) => void)
    | null = null

  constructor(options: FeishuInboxOptions) {
    this.options = options
  }

  private get db() {
    return this.options.store.managers.db
  }

  onQueued(hook: (entry: FeishuInboxEntry) => void): void {
    this.queuedHooks.push(hook)
  }

  // —— 存取 ——

  private entryOf(row: Record<string, unknown>): FeishuInboxEntry {
    return {
      inboxId: `FI-${Number(row.seq)}`,
      status: String(row.status) as FeishuInboxEntry['status'],
      ...(JSON.parse(String(row.body)) as InboxBody),
    }
  }

  entry(inboxId: string): FeishuInboxEntry | null {
    const seq = /^FI-([1-9][0-9]*)$/.exec(inboxId)?.[1]
    if (!seq) return null
    const row = this.db.prepare('SELECT * FROM feishu_inbox WHERE seq=?').get(Number(seq))
    return row ? this.entryOf(row) : null
  }

  reactionId(entry: FeishuInboxEntry): string | undefined {
    const row = this.db
      .prepare('SELECT ack_reaction_id FROM feishu_inbox WHERE app_id=? AND message_id=?')
      .get(entry.appId, entry.messageId)
    return typeof row?.ack_reaction_id === 'string' ? row.ack_reaction_id : undefined
  }

  saveReactionId(entry: FeishuInboxEntry, reactionId: string | null): void {
    this.db
      .prepare('UPDATE feishu_inbox SET ack_reaction_id=? WHERE app_id=? AND message_id=?')
      .run(reactionId, entry.appId, entry.messageId)
  }

  list(
    managerId: string,
    statuses: FeishuInboxEntry['status'][],
    limit = 100,
    beforeSeq?: number,
  ): FeishuInboxEntry[] {
    if (statuses.length === 0) return []
    return this.db
      .prepare(
        `SELECT * FROM feishu_inbox WHERE manager_id=? AND status IN (${statuses.map(() => '?').join(',')})
         ${beforeSeq === undefined ? '' : 'AND seq<?'} ORDER BY seq DESC LIMIT ?`,
      )
      .all(managerId, ...statuses, ...(beforeSeq === undefined ? [] : [beforeSeq]), limit)
      .map((row) => this.entryOf(row))
  }

  /** 有排队条目的经理 */
  queuedManagers(): string[] {
    return this.db
      .prepare("SELECT DISTINCT manager_id FROM feishu_inbox WHERE status='queued'")
      .all()
      .map((row) => String(row.manager_id))
  }

  /** 日志按整个应用的队列计数，不受每批投递条数上限影响。 */
  queuedStats(
    managerId: string,
    appId: string,
  ): { count: number; oldestReceivedAt: number | null } {
    const row = this.db
      .prepare(`SELECT count(*) AS count, min(json_extract(body, '$.receivedAt')) AS oldest
        FROM feishu_inbox WHERE manager_id=? AND status='queued' AND app_id=?`)
      .get(managerId, appId)
    return {
      count: Number(row?.count ?? 0),
      oldestReceivedAt: typeof row?.oldest === 'number' ? row.oldest : null,
    }
  }

  /** 改状态；只改给定经理名下、当前在 from 里的那些，返回改了的 */
  transition(
    managerId: string,
    inboxIds: string[],
    from: FeishuInboxEntry['status'][],
    to: FeishuInboxEntry['status'],
    /** 值为 undefined 的键表示去掉 */
    patch: { [K in keyof InboxBody]?: InboxBody[K] | undefined } = {},
  ): FeishuInboxEntry[] {
    const changed: FeishuInboxEntry[] = []
    for (const inboxId of inboxIds) {
      const current = this.entry(inboxId)
      if (!current || current.managerId !== managerId || !from.includes(current.status)) continue
      const { inboxId: _id, status: _status, ...body } = current
      const merged: Record<string, unknown> = { ...body, ...patch }
      for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key]
      const next = merged as InboxBody
      this.db
        .prepare('UPDATE feishu_inbox SET status=?, body=? WHERE seq=?')
        .run(to, JSON.stringify(next), Number(inboxId.slice(3)))
      changed.push({ ...next, inboxId, status: to })
    }
    return changed
  }

  // —— 判定 ——

  /** 消息落库后的钩子：判要不要进收件箱 */
  stored(message: StoredMessage, source: MessageSource): void {
    if (source !== 'event' && source !== 'gap') return
    if (message.senderType !== 'user') return
    const wake =
      source !== 'gap' || message.createTime >= (this.options.now() - GAP_INBOX_WINDOW) * 1000
    this.options.store.transaction(() => {
      if (message.chatKind === 'p2p') this.direct(message, wake)
      else this.judge(message, wake)
    })
  }

  issueFor(message: StoredMessage, managerId: string) {
    return this.options.issueThreads.issueFor(message, managerId)
  }

  /** 私聊先判再落库，防止被拒的正文经历史窗口带进以后的回合。 */
  acceptsDirect(
    appId: string,
    message: Pick<StoredMessage, 'chatId' | 'chatKind' | 'senderId' | 'messageId'>,
  ): boolean {
    const app = this.options.store.app(appId)
    if (!app?.enabled) return false
    const target = effectiveTarget(app)
    if (
      target?.targetKind !== 'manager' ||
      checkManagerDirectAccess(target, message.senderId, 'p2p').allowed
    )
      return true
    this.onManagerOthersBlocked?.(app, message)
    return false
  }

  /** 私聊：受限服务直通受限分发器；私人助手检查非本人风险确认闸后再进收件箱。 */
  private direct(message: StoredMessage, wake: boolean): void {
    const app = this.options.store.app(message.appId)
    if (!app?.enabled) return
    if (app.binding?.targetKind === 'restricted_service') {
      if (wake) this.onRestrictedMessage?.(app, message, 'p2p')
      return
    }
    if (!app.managerId || !this.acceptsDirect(message.appId, message)) return
    const bound = this.bound(message.appId, message.senderId)
    if (bound) {
      this.options.issueThreads.received(message, app.managerId, bound.name || message.senderId)
      if (wake) this.enqueue(message, app.managerId, 'p2p', bound)
    }
  }

  private judge(message: StoredMessage, wake = true): void {
    const { store, chats, messages } = this.options
    const app = store.app(message.appId)
    const chat = chats.record(message.appId, message.chatId)
    if (!app?.enabled || !chat?.access) return
    const restricted = app.binding?.targetKind === 'restricted_service'
    if (!restricted && !app.managerId) return
    const target = effectiveTarget(app)
    if (target?.targetKind === 'manager') {
      const access = checkManagerDirectAccess(target, message.senderId, 'group')
      if (!access.allowed) {
        this.onManagerOthersBlocked?.(app, message)
        return
      }
    }
    const paired = this.bound(message.appId, message.senderId)
    const listed = chat.access.wakers.some((waker) => waker.openId === message.senderId)
    if (!restricted && app.managerId && this.issueFor(message, app.managerId)) {
      const member = messages.presentMemberName(message.appId, message.chatId, message.senderId)
      if (member !== null || listed || paired)
        this.options.issueThreads.received(
          message,
          app.managerId,
          paired?.name || member || message.senderId,
        )
    }
    if (!wake) return
    let trigger: FeishuInboxTrigger | null = null
    if (message.mentions.some((mention) => mention.openId === app.botOpenId)) trigger = 'mention'
    else if (message.parentId) {
      const parent = messages.get(message.appId, message.parentId)
      if (!parent) {
        if (message.triage === 'pending') return
        // 回复的那条本地没有：先挂着，回源读到再判
        messages.setTriage(message.appId, message.messageId, 'pending')
        void this.resolve(message)
        return
      }
      if (parent.senderType === 'app' && parent.senderId === message.appId) trigger = 'reply'
    }
    if (!trigger) return
    if (restricted) {
      this.onRestrictedMessage?.(app, message, trigger)
      return
    }
    const bound = chat.access.wakeBound ? paired : null
    if (!listed && !bound) return
    this.enqueue(message, app.managerId as string, trigger, bound)
  }

  private async resolve(message: StoredMessage): Promise<void> {
    const { messages, records, log } = this.options
    try {
      if (message.parentId) await records.fetchMessage(message.appId, message.parentId)
    } catch (error) {
      log(`飞书回复对象回源失败：${(error as Error).message}`)
    }
    const current = messages.get(message.appId, message.messageId)
    if (!current || current.triage !== 'pending') return
    messages.setTriage(message.appId, message.messageId, 'done')
    const parent = message.parentId ? messages.get(message.appId, message.parentId) : null
    // 读不到回复对象就不算找机器人
    if (parent) this.judge(current)
  }

  /** 应用连上时：上次没判完的重新判 */
  recover(appId: string): void {
    for (const message of this.options.messages.pending())
      if (message.appId === appId) void this.resolve(message)
  }

  private enqueue(
    message: StoredMessage,
    managerId: string,
    trigger: FeishuInboxTrigger,
    bound: { name: string } | null,
  ): void {
    const { messages } = this.options
    const member = messages.memberName(message.appId, message.chatId, message.senderId)
    const body: InboxBody = {
      appId: message.appId,
      managerId,
      chatId: message.chatId,
      chatKind: message.chatKind,
      messageId: message.messageId,
      senderOpenId: message.senderId,
      ...(bound?.name || member ? { senderName: bound?.name || member || '' } : {}),
      senderIdentity: bound ? 'bound' : member ? 'member' : 'unknown',
      trigger,
      createdAt: Math.floor(message.createTime / 1000),
      receivedAt: this.options.now(),
    }
    const result = this.db
      .prepare(
        `INSERT INTO feishu_inbox(app_id, message_id, manager_id, status, body)
         VALUES(?,?,?,'queued',?) ON CONFLICT(app_id, message_id) DO NOTHING`,
      )
      .run(message.appId, message.messageId, managerId, JSON.stringify(body))
    if (Number(result.changes) === 0) return
    messages.pin(message.appId, message.messageId)
    this.options.changed(managerId, message.appId)
    for (const hook of this.queuedHooks)
      hook({ ...body, inboxId: `FI-${result.lastInsertRowid}`, status: 'queued' })
  }

  // —— 上下文游标 ——

  cursor(managerId: string, appId: string, chatId: string): number {
    const row = this.db
      .prepare(
        'SELECT last_seq FROM feishu_context_cursor WHERE manager_id=? AND app_id=? AND chat_id=?',
      )
      .get(managerId, appId, chatId)
    return row ? Number(row.last_seq) : 0
  }

  advance(managerId: string, appId: string, chatId: string, seq: number): void {
    this.db
      .prepare(
        `INSERT INTO feishu_context_cursor VALUES(?,?,?,?)
         ON CONFLICT(manager_id, app_id, chat_id)
         DO UPDATE SET last_seq=max(last_seq, excluded.last_seq)`,
      )
      .run(managerId, appId, chatId, seq)
  }

  /** 投递没送出时把游标退回原值 */
  resetCursor(managerId: string, appId: string, chatId: string, seq: number): void {
    this.db
      .prepare(
        `INSERT INTO feishu_context_cursor VALUES(?,?,?,?)
         ON CONFLICT(manager_id, app_id, chat_id) DO UPDATE SET last_seq=excluded.last_seq`,
      )
      .run(managerId, appId, chatId, seq)
  }
}
