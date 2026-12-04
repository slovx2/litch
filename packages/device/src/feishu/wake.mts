// 叫醒经理：收件箱按经理攒批，合成一组投递进经理的回合。
// - 攒批：一批里第一条到达后，等到“最后一条之后 20 秒”或“第一条之后 60 秒”先到的那个。
// - 同一经理同时只有一组在途；经理忙、等人答、被用户停下、重置中都留队（复用外部投递的准入）。
// - 限额：每个应用每 15 分钟最多 10 次自动叫醒，超了顺延，收件箱标“限额中”。
// - 内容：每个相关群“上次给过之后”的新消息，每群最多 50 条，找经理的那几条标出来；
//   接入时补进来的历史（早于接入时间）不算新消息，只在查历史时看得到。
import { randomUUID } from 'node:crypto'
import type { FeishuInboxEntry } from '../../../protocol/src/feishu.mjs'
import type { Manager } from '../../../protocol/src/manager.mjs'
import { formatSessionEvent } from '../../../protocol/src/session-tree.mjs'
import { FEISHU_SPEECH_PROVIDER, type FeishuChats } from './chats.mjs'
import { escapeExternal, FEISHU_DATA_NOTE, messageLine } from './format.mjs'
import type { FeishuInbox } from './inbox.mjs'
import type { ImMessages } from './messages.mjs'
import type { SpeechPolicies } from './speech-policy.mjs'
import type { FeishuStore } from './store.mjs'

const QUIET = 20
const MAX_WAIT = 60
const RATE_WINDOW = 900
const RATE_LIMIT = 10
const PER_CHAT = 50
const TRIGGER_TEXT = {
  mention: 'mentioned the bot',
  reply: 'replied to the bot',
  p2p: 'direct message',
} as const

export interface Prepared {
  text: string
  eventId: string
}

export type FeishuSendResult =
  | { outcome: 'confirmed'; turnId: string }
  | { outcome: 'not_sent' | 'unknown' }

type QueuedStats = ReturnType<FeishuInbox['queuedStats']>

export interface FeishuWakeHost {
  manager(managerId: string): Manager | null
  /** 能投时返回 null，否则给出不含消息内容的原因代码 */
  deliveryBlock(manager: Manager): string | null
  /** 经理会话里装没装飞书工具 */
  toolsInstalled(manager: Manager): boolean
  /**
   * 没装时自动排一次原地刷新装上：pending 表示刷新在排队或进行中，这次先不投、等装好再送；
   * unavailable（要换会话的引擎、上次重置失败）照常投递，正文里提示经理请用户重置
   */
  installTools(manager: Manager): 'pending' | 'unavailable'
  /** 引擎发出前同步调用 beforeSend，返回 false 则取消 */
  send(input: {
    manager: Manager
    prepare(): Prepared | null
    beforeSend(prepared: Prepared): boolean
    onBlocked(reason: string): void
  }): Promise<FeishuSendResult>
}

export interface FeishuWakeOptions {
  store: FeishuStore
  inbox: FeishuInbox
  messages: ImMessages
  chats: FeishuChats
  policies: SpeechPolicies
  /** 秒 */
  now: () => number
  log: (message: string) => void
  changed: (managerId: string, appId: string) => void
  /** 测试：检查间隔 */
  tickMs?: number
}

/** 发言的结果（被拒、过期、失败、结果不明）随下一次投递告诉经理（技术取舍：不单独叫醒） */
export interface FeishuSendOutcomes {
  pending(managerId: string): { operationId: string; line: string }[]
  /** 在投递的事务里标成已告诉；引擎没收时退回 */
  mark(operationIds: string[], reported: boolean): void
}

export class FeishuWake {
  private readonly options: FeishuWakeOptions
  host: FeishuWakeHost | null = null
  outcomes: FeishuSendOutcomes | null = null
  /** 私聊会话（私聊绑定挂进来）：对方名字和绑定时间（秒） */
  direct: (
    appId: string,
    chatId: string,
  ) => { name: string; openId: string; since: number } | null = () => null
  private readonly running = new Set<string>()
  private readonly waiting = new Map<string, QueuedStats & { appId: string; reason: string }>()
  private timer: NodeJS.Timeout | null = null
  private closed = false

  constructor(options: FeishuWakeOptions) {
    this.options = options
  }

  private get db() {
    return this.options.store.managers.db
  }

  start(): void {
    this.timer = setInterval(() => this.tick(), this.options.tickMs ?? 2000).unref()
  }

  close(): void {
    this.closed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** 新条目进来、经理空下来时调一次 */
  tick(): void {
    if (this.closed || !this.host) return
    const queued = new Set(this.options.inbox.queuedManagers())
    for (const [managerId, { appId }] of this.waiting)
      if (!queued.has(managerId) && !this.running.has(managerId))
        this.recordBlock(managerId, appId, null)
    for (const managerId of queued) {
      if (this.running.has(managerId)) continue
      this.running.add(managerId)
      void this.attempt(managerId)
        .catch(() => this.options.log(`feishu.wake.attemptFailed ${JSON.stringify({ managerId })}`))
        .finally(() => this.running.delete(managerId))
    }
  }

  queueReason(managerId: string, appId: string): string | undefined {
    const blocked = this.waiting.get(managerId)
    return blocked?.appId === appId ? blocked.reason : undefined
  }

  private recordBlock(
    managerId: string,
    appId: string,
    reason: string | null,
    snapshot?: QueuedStats,
  ): void {
    if (this.closed) return
    const previous = this.waiting.get(managerId)
    if (previous && previous.appId !== appId) this.recordBlock(managerId, previous.appId, null)
    const current = this.waiting.get(managerId)
    if (reason === (current?.reason ?? null)) return
    const stats = snapshot ?? this.options.inbox.queuedStats(managerId, appId)
    if (reason) this.waiting.set(managerId, { appId, reason, ...stats })
    else this.waiting.delete(managerId)
    const { count, oldestReceivedAt } = stats.count || !current ? stats : current
    const change = reason ? (current ? 'changed' : 'started') : 'cleared'
    this.options.log(
      `feishu.wake.waiting.${change} ${JSON.stringify({
        managerId,
        appId,
        reason,
        previousReason: current?.reason,
        count,
        oldestReceivedAt,
      })}`,
    )
    this.options.changed(managerId, appId)
  }

  private queued(managerId: string, appId: string): FeishuInboxEntry[] {
    return this.options.inbox
      .list(managerId, ['queued'], 200)
      .filter((entry) => entry.appId === appId)
      .reverse()
  }

  /** 最近 15 分钟的叫醒次数；超限时返回最早可以再叫的时间 */
  private rateLimitedUntil(appId: string, now: number): number | null {
    const rows = this.db
      .prepare('SELECT at FROM feishu_deliveries WHERE app_id=? AND at>? ORDER BY at')
      .all(appId, now - RATE_WINDOW)
      .map((row) => Number(row.at))
    if (rows.length < RATE_LIMIT) return null
    return (rows[rows.length - RATE_LIMIT] ?? now) + RATE_WINDOW
  }

  private async attempt(managerId: string): Promise<void> {
    const host = this.host
    const { store, inbox, now } = this.options
    const app = store.appForManager(managerId)
    if (!host) return
    if (!app) {
      const waiting = this.waiting.get(managerId)
      if (waiting) this.recordBlock(managerId, waiting.appId, null)
      return
    }
    const entries = this.queued(managerId, app.appId)
    const block = (reason: string | null) => this.recordBlock(managerId, app.appId, reason)
    if (entries.length === 0) return block(null)
    const at = now()
    const first = Math.min(...entries.map((entry) => entry.receivedAt))
    const last = Math.max(...entries.map((entry) => entry.receivedAt))
    if (at < Math.min(last + QUIET, first + MAX_WAIT)) return
    if (!app.enabled) return block('appUnavailable')
    if (this.rateLimitedUntil(app.appId, at) !== null) {
      const fresh = entries.filter((entry) => entry.note !== 'rate_limited')
      if (fresh.length > 0) {
        inbox.transition(
          managerId,
          fresh.map((entry) => entry.inboxId),
          ['queued'],
          'queued',
          { note: 'rate_limited' },
        )
        this.options.changed(managerId, app.appId)
      }
      return block('rateLimited')
    }
    const manager = host.manager(managerId)
    if (manager?.status !== 'active') return block('managerInactive')
    const reason = host.deliveryBlock(manager)
    if (reason) return block(reason)
    const tools = host.toolsInstalled(manager)
    if (!tools && host.installTools(manager) === 'pending') return block('toolsRefreshing')
    const deliveryId = randomUUID()
    const eventId = `feishu-${deliveryId}`
    let submitted: {
      inboxIds: string[]
      cursors: Map<string, number>
      reported: string[]
    } | null = null
    const compose = () => {
      const current = this.queued(managerId, app.appId)
      return current.length > 0 ? this.compose(manager, app.appId, current, tools) : null
    }
    const deliveryBlock = () => {
      const currentApp = store.appForManager(managerId)
      if (!currentApp?.enabled || currentApp.appId !== app.appId) return 'appUnavailable'
      const current = host.manager(managerId)
      if (current?.status !== 'active') return 'managerInactive'
      if (current.threadId !== manager.threadId) return 'managerChanged'
      return host.deliveryBlock(current)
    }
    const result = await host
      .send({
        manager,
        onBlocked: block,
        prepare: () => {
          const plan = compose()
          return plan ? { text: plan.text, eventId } : null
        },
        beforeSend: (prepared) => {
          if (this.closed) return false
          const reason = deliveryBlock()
          if (reason) {
            block(reason)
            return false
          }
          const stats = this.queueReason(managerId, app.appId)
            ? inbox.queuedStats(managerId, app.appId)
            : undefined
          const accepted = store.transaction(() => {
            if (submitted) return false
            const plan = compose()
            if (!plan || plan.text !== prepared.text || prepared.eventId !== eventId) return false
            const sentAt = now()
            const inboxIds = plan.entries.map((entry) => entry.inboxId)
            inbox.transition(managerId, inboxIds, ['queued'], 'notified', {
              deliveryId,
              notifiedAt: sentAt,
              note: undefined,
            })
            const previous = new Map<string, number>()
            for (const [chatId, seq] of plan.cursors) {
              previous.set(chatId, inbox.cursor(managerId, app.appId, chatId))
              inbox.advance(managerId, app.appId, chatId, seq)
            }
            this.db
              .prepare('INSERT INTO feishu_deliveries VALUES(?,?,?,?,?)')
              .run(
                deliveryId,
                managerId,
                app.appId,
                sentAt,
                JSON.stringify({ state: 'sending', inboxIds, threadId: manager.threadId }),
              )
            this.outcomes?.mark(plan.reported, true)
            submitted = { inboxIds, cursors: previous, reported: plan.reported }
            return true
          })
          if (accepted) this.recordBlock(managerId, app.appId, null, stats)
          return accepted
        },
      })
      .catch((): FeishuSendResult => ({ outcome: 'unknown' }))
    const sent = submitted as {
      inboxIds: string[]
      cursors: Map<string, number>
      reported: string[]
    } | null
    if (!sent) return
    const body = (state: string, extra: Record<string, unknown> = {}) =>
      JSON.stringify({ state, inboxIds: sent.inboxIds, threadId: manager.threadId, ...extra })
    if (result.outcome === 'confirmed')
      this.db
        .prepare('UPDATE feishu_deliveries SET body=? WHERE delivery_id=?')
        .run(body('confirmed', { turnId: result.turnId }), deliveryId)
    else if (result.outcome === 'not_sent') {
      // 引擎明确没收：条目退回排队、游标退回，不占额度
      store.transaction(() => {
        for (const [chatId, seq] of sent.cursors)
          inbox.resetCursor(managerId, app.appId, chatId, seq)
        inbox.transition(managerId, sent.inboxIds, ['notified'], 'queued', {
          deliveryId: undefined,
          notifiedAt: undefined,
        })
        this.db.prepare('DELETE FROM feishu_deliveries WHERE delivery_id=?').run(deliveryId)
        this.outcomes?.mark(sent.reported, false)
      })
    } else
      this.db
        .prepare('UPDATE feishu_deliveries SET body=? WHERE delivery_id=?')
        .run(body('unknown'), deliveryId)
    this.options.changed(managerId, app.appId)
  }

  /** 最近一次送进回合的那一批（feishu_inbox_done 缺省标记它）；at 是秒 */
  lastDelivered(managerId: string): { inboxIds: string[]; at: number } | null {
    const row = this.db
      .prepare(
        'SELECT at, body FROM feishu_deliveries WHERE manager_id=? ORDER BY at DESC, rowid DESC LIMIT 1',
      )
      .get(managerId)
    if (!row) return null
    const body = JSON.parse(String(row.body)) as { inboxIds?: string[] }
    return { inboxIds: body.inboxIds ?? [], at: Number(row.at) }
  }

  /** 拼投递：给模型的全文、界面上的一行摘要、每群推进到的游标 */
  private compose(
    manager: Manager,
    appId: string,
    entries: FeishuInboxEntry[],
    tools: boolean,
  ): {
    text: string
    entries: FeishuInboxEntry[]
    cursors: Map<string, number>
    reported: string[]
  } {
    const { messages, chats, inbox, store } = this.options
    const app = store.app(appId)
    const byChat = new Map<string, FeishuInboxEntry[]>()
    for (const entry of entries)
      byChat.set(entry.chatId, [...(byChat.get(entry.chatId) ?? []), entry])
    const sections: string[] = []
    const summary: string[] = []
    const cursors = new Map<string, number>()
    const freeReplies: string[] = []
    const approvalReplies: string[] = []
    for (const [chatId, found] of byChat) {
      const chat = chats.record(appId, chatId)
      const direct = chat ? null : this.direct(appId, chatId)
      const replyMode = direct
        ? 'free'
        : this.options.policies.decide(FEISHU_SPEECH_PROVIDER, `${appId}/${chatId}`)
      if (replyMode === 'free') freeReplies.push(...found.map((entry) => entry.inboxId))
      else if (replyMode === 'approval')
        approvalReplies.push(...found.map((entry) => entry.inboxId))
      const name = direct
        ? `Direct message with ${direct.name || 'a bound user'}`
        : chat?.name || chatId
      const after = inbox.cursor(manager.id, appId, chatId)
      const since = (chat?.access?.accessAt ?? direct?.since ?? 0) * 1000
      const window = messages.since(appId, chatId, after, since, PER_CHAT)
      const shown = new Map(window.messages.map((message) => [message.messageId, message]))
      // 找经理的那几条一定带上，哪怕不在最近 50 条里
      for (const entry of found)
        if (!shown.has(entry.messageId)) {
          const message = messages.get(appId, entry.messageId)
          if (message) shown.set(message.messageId, message)
        }
      const marks = new Map(found.map((entry) => [entry.messageId, entry]))
      const ordered = [...shown.values()].sort((a, b) => a.seq - b.seq)
      const lines = ordered.map((message) => {
        const mark = marks.get(message.messageId)
        const flag = mark
          ? ` [${mark.inboxId} · ${TRIGGER_TEXT[mark.trigger]} · sender ${mark.senderIdentity}]`
          : ''
        const issue = inbox.issueFor(message, manager.id)
        return messageLine(messages, appId, message, `${flag}${issue ? ` [${issue}]` : ''}`)
      })
      const omitted = window.total - window.messages.length
      sections.push(
        [
          `## ${escapeExternal(name)} (${direct ? `reply with feishu_send user=${direct.openId}` : chatId})${chat?.external ? ' · external chat: includes people outside the organization' : ''}`,
          ...(omitted > 0
            ? [`(${omitted} earlier new messages omitted; read them with feishu_history.)`]
            : []),
          ...lines,
        ].join('\n'),
      )
      summary.push(`${direct ? direct.name || chatId : name} ${found.length}`)
      const top = Math.max(after, ...ordered.map((message) => message.seq))
      cursors.set(chatId, top)
    }
    const ids = entries.map((entry) => entry.inboxId).join(', ')
    const outcomes = this.outcomes?.pending(manager.id) ?? []
    const modelText = [
      '<litch-external-data source="feishu">',
      `Feishu app ${escapeExternal(app?.name ?? appId)} (${appId}). New messages in accessed chats and direct messages since you were last given context. Entries marked [FI-n] asked for you. ${FEISHU_DATA_NOTE}`,
      ...sections,
      '</litch-external-data>',
      ...(outcomes.length
        ? [
            'Results of your earlier feishu_send calls that did not go out:',
            ...outcomes.map((outcome) => `- ${outcome.line}`),
          ]
        : []),
      `Inbox entries: ${ids}. Open a board item when follow-up work is needed. When done, mark them with litch_feishu.feishu_inbox_done.`,
      ...(tools && freeReplies.length
        ? [
            `Free speech or direct messages (${freeReplies.join(', ')}): Before starting work, send a brief acknowledgment in the original conversation so the sender knows it was received and need not wait without an update. Choose your own wording. Reply with the result in the same conversation when finished.`,
          ]
        : []),
      ...(tools && approvalReplies.length
        ? [
            `Approval required (${approvalReplies.join(', ')}): The automatic reaction serves as the acknowledgment when available. Do not send an initial text acknowledgment. Reply with the result in the original conversation through the normal approval process.`,
          ]
        : []),
      ...(tools
        ? []
        : [
            'The litch_feishu tools are not installed in this manager session yet; ask the user to refresh or reset this manager to install them.',
          ]),
    ].join('\n')
    const text = formatSessionEvent(
      {
        kind: 'manager-feishu',
        notes: [],
        manager: { managerId: manager.id, text: `Feishu · ${summary.join(' · ')}` },
      },
      modelText,
    )
    return { text, entries, cursors, reported: outcomes.map((outcome) => outcome.operationId) }
  }
}
