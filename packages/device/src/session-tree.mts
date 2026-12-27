// 会话树（sessionTree 扩展，protocol/extensions/session-tree.json）在设备进程里的主体：
// 父子关系、提案、回报队列、唤醒。派子会话的做法在 session-start.mts，模型用的 litch_sessions 在 session-tools.mts。
//
// 设备进程自己对每个 harness 开一条引擎连接（engine-link.mts，按需开、断了下次再开），用它建子会话、发回合、
// 读会话，并订阅它建的子会话：子会话一回合结束，哪怕没有客户端开着它，设备进程也收得到。
// 回合的开始与结束还从各条客户端连接的上游上看（relay.mts 调 turnEvent），两边按回合号去重。
//
// 回报：子会话一回合结束，取最后一条回答前 2000 字（长回答标明截断）进父会话的队列（sessions.sqlite）。父会话有回合在跑的，当场把排着的
// 包成 kind=notes 的一段插进那个回合（steerNotes，turn/steer），插成了就出队列；插不进（回合正在收尾、引擎不会插话）的
// 留着，父会话下一个由客户端发起的回合把它们放在用户消息前面（beforeUserTurn），或者唤醒时交出去。
// 队列一变就发 litch/thread/queuedNotes/updated，客户端不等交给模型就把排着的回报画在父会话对话区的末尾。
// 唤醒：有客户端连着、开关开着、父会话闲着、它没脱离的直接子会话都停下了（在等用户答的挂满 needsUserMs 也算停下）、
// 队列里有该唤醒的回报、上一条用户消息之后唤醒不到 50 次，设备进程替父会话发一个 kind=wake 的回合。
// 出错、被打断的回合，用户自己、定时任务发起的回合，用户停下的子会话，回报都不算该唤醒的。
// 收尾检查：回合成功结束时收集，空闲时开 remind 回合或并进下一条经理投递。提醒和唤醒共用串行队列，
// 用户再次发话、打断或归档时清掉待发提示；调 wrap_up 只清掉对应的收尾提醒。
// offer 卡（litch_sessions.start 的 initiation offer）：模型那次调用一直等着（offers），用户在卡上选了（answerOffer）、
// 又发了话（turn/start、turn/steer）、打断了回合、回合结束了，都让它了结；选了新会话的（chosen）等模型 accept 补简报，
// 回合结束还没补的当作在这里做。设备进程重启时上一次还在等的一律当作在这里做。
// 普通提案卡上的“在这里做”（proposalHere）：提案记 here，往父会话发一条用户消息，父会话在跑就排到回合结束后
//（check 里先发它，再提醒、唤醒）。任务卡按 harness 关着（host.taskCards）时，新会话挑没有建议的那组工具
//（currentSessionTools），已经带着 wrap_up 的会话也不再提醒。

import { randomUUID } from 'node:crypto'
import type { LitchBackgroundTask } from '../../protocol/src/background-tasks.mjs'
import { CLIENT_TOOL_NAMESPACE } from '../../protocol/src/client-tools.mjs'
import { SESSION_TOOL, sessionTools } from '../../protocol/src/client-tools-sessions.mjs'
import { EXTENSION } from '../../protocol/src/device.mjs'
import { REMOTE_CHROME_PENDING_PREFIX } from '../../protocol/src/remote-chrome.mjs'
import { parseSessionMentions } from '../../protocol/src/session-mentions.mjs'
import type {
  SessionDelegatedResponse,
  SessionPendingRequest,
} from '../../protocol/src/session-pending.mjs'
import {
  formatSessionChatRoutingCheck,
  formatSessionEvent,
  parseSessionEvent,
  SESSION_TREE_LIMITS,
  SESSION_TREE_NOTIFICATION,
  type SessionEvent,
  type SessionEventNote,
  type SessionLineage,
  type SessionProposal,
  type SessionQueuedNote,
  sessionNoteExcerpt,
} from '../../protocol/src/session-tree.mjs'
import { suggestionExpiry } from '../../protocol/src/suggestion-inbox.mjs'
import { ProtocolError } from '../../shared/src/protocol-contract.mjs'
import type { EngineLink } from './engine-link.mjs'
import type { DeviceManagers } from './manager.mjs'
import { projectedRelations } from './manager-relations.mjs'
import type { RestrictedSessionRegistry } from './restricted-session.mjs'
import type { HarnessSource } from './session.mjs'
import {
  type HistoryWindow,
  SessionRecoveryBudget,
  sessionHistory,
  sessionHistoryWindow,
} from './session-history.mjs'
import { isUserRequest, pendingRequestExcerpt, SessionPending } from './session-pending.mjs'
import { SessionQuestions } from './session-questions.mjs'
import type { QueuedNote, SessionStore } from './session-store.mjs'
import { SuggestionInbox } from './suggestion-inbox.mjs'
import type { ThreadIndex } from './thread-index.mjs'
import { remindChecks, TurnEndChecks } from './turn-end-checks.mjs'
import type { TurnPrincipalRegistry } from './turn-principal-policy.mjs'
import type { UnattendedRole } from './unattended.mjs'
import { DeviceError, isObject, UpstreamRpcError } from './wire.mjs'
import type { Workspaces } from './workspaces.mjs'
import type { Worktrees } from './worktrees.mjs'

export interface SessionTreeHost {
  machineLineageChanged?(): void
  modelRanking?(): Promise<import('../../protocol/src/model-ranking.mjs').ModelRankingConfig>
  harnesses(): HarnessSource[]
  openEngineLink(harness: string): Promise<EngineLink>
  inheritClientTools?(parentId: string, childId: string): void
  index: ThreadIndex
  workspaces: Workspaces
  store: SessionStore
  /** 设备层的工作树。没有 git 时是 null：子会话一律共用父会话的目录 */
  worktrees: Worktrees | null
  /** 设置里“会话编排”开着 */
  enabled(): boolean
  /** 设备已提供定时任务；子会话按本设备能力挂载，不依赖父会话是否带过。 */
  tasksEnabled?(): boolean
  /** 按设备当前设置整理常驻工具；与普通恢复共用协调器。 */
  refreshClientTools(harness: string, tools: unknown[]): unknown[]
  /** 重置确认包含设备开关；远端设备自行给出，客户端不能代填。 */
  managerResetEnvironment?(): unknown
  managerResetTasks?(threadId: string, transfer: boolean): { id: string; name: string }[]
  rebindManagerTasks?(from: string, to: string, harness: string): void
  resumeManagerTasks?(): void
  /** 发给全部声明了 extension 的客户端连接 */
  announce(method: string, params: unknown, extension: string): void
  pendingChanged?(threadId: string): void
  /** 设备进程建出来的会话：给每条客户端连接发一条标准的 thread/started（各自挂上 harness、工作区、litchLineage） */
  threadStarted(harness: string, thread: Record<string, unknown>): void
  clientRequests?(threadId: string): SessionPendingRequest[]
  timeoutMs: number
  /** 子会话里的审批、提问挂了这么久没人答，算它停下来在等用户 */
  needsUserMs: number
  /** 父会话最后一个回合结束超过这么久，不再主动唤醒它 */
  wakeIdleMs: number
  /** 会话树的连接订阅着、又用不着了的会话，隔这么久退订 */
  releaseMs: number
  /** 这个回合是定时任务发起的：只进回报，不唤醒父会话 */
  taskTurn(threadId: string, turnId: string): boolean
  /** 会话里还有几个后台任务在跑（background.mts） */
  backgroundRunning(threadId: string): number
  backgroundWorking?(threadId: string): number
  toolsBusy?(threadId: string): boolean
  continuationPending?(threadId: string): boolean
  restarting?(threadId: string): boolean
  restartInterrupted?(threadId: string, turnId: string): boolean
  /** 会话的后台任务集合（background.mts） */
  backgroundTasks(threadId: string): LitchBackgroundTask[]
  /** 后台任务跑完了引擎会不会自己接着做（background.mts 的 wakes） */
  backgroundWakes(threadId: string): boolean
  /** 设置里“每回合收尾”开着（sessions.wrapUp）：关掉时新会话的 litch_sessions 里没有 wrap_up，也不提醒 */
  wrapUp(): boolean
  /** 设置里“提醒收尾”开着（sessions.wrapUpReminder） */
  wrapUpReminder(): boolean
  /**
   * 这个 harness 的“任务卡”开着（harness.<id>.taskCards，默认开）：关着时新会话的 litch_sessions 是没有建议的那一份，
   * 已有会话的建议当场不落提案、offer 当在这里做、不提醒收尾
   */
  taskCards(harness: string): boolean
  log(line: string): void
}

/** 会话对象上的一段文字，掐成 limit 个字以内：留头留尾，中间换成省略号（和客户端附摘录时用同一份） */
export { trimText } from '../../protocol/src/session-mentions.mjs'

/** 一个回合里最后一条回答的正文。没有是 null */
export function lastAnswer(turn: unknown): string | null {
  const items = isObject(turn) && Array.isArray(turn.items) ? turn.items : []
  for (let at = items.length - 1; at >= 0; at--) {
    const item = items[at]
    if (isObject(item) && item.type === 'agentMessage' && typeof item.text === 'string')
      return item.text
  }
  return null
}

const now = () => Math.floor(Date.now() / 1000)

/** 记着的“已经结束的回合”最多这么多个，满了清掉重来（只用来认出迟到的“开始”） */
const ENDED_LIMIT = 10_000
const TURN_END_CHECKS_CHANGED = Symbol('turnEndChecksChanged')
const TURN_END_CHECK_SECTION =
  /\n\n<litch-chat-routing-check>\n[\s\S]*?\n<\/litch-chat-routing-check>(?=\n<!-- \{)/

/** 设备进程到某个 harness 的连接断了之后，隔多久重开（毫秒），一次比一次久 */
const REWATCH_MS = [1000, 2000, 5000, 10_000, 30_000]

/** offer 卡怎么了结的：用户选的（answered）、用户没选又发了话（spoke）、回合被打断（interrupted）、回合结束了（ended） */
export interface OfferOutcome {
  choice: 'session' | 'here'
  reason: 'answered' | 'spoke' | 'interrupted' | 'ended'
}

/** 一张在等用户选的 offer 卡：那次 start 调用在等它 */
interface OfferWait {
  threadId: string
  turnId: string
  resolve: (outcome: OfferOutcome) => void
}

export class SessionTree {
  managers: DeviceManagers | null = null
  restricted: RestrictedSessionRegistry | null = null
  turnPolicies: TurnPrincipalRegistry | null = null
  readonly suggestions = new SuggestionInbox(this)
  restoreSource: ((threadId: string) => Promise<void>) | null = null
  private retentionDays = '7'

  setSuggestionRetention(value: unknown): void {
    const days =
      typeof value === 'string' && ['1', '3', '7', '14', '30', 'never'].includes(value)
        ? value
        : '7'
    this.retentionDays = days
    const changed = new Map<string, SessionProposal[]>()
    for (const proposal of this.store.allSuggestions()) {
      const expiresAt = suggestionExpiry(proposal.createdAt, days)
      if (proposal.expiresAt === expiresAt) continue
      this.store.suggestionExpiry(proposal.id, expiresAt)
      changed.set(proposal.threadId, [
        ...(changed.get(proposal.threadId) ?? []),
        { ...proposal, expiresAt },
      ])
    }
    this.expire()
    for (const [id, proposals] of changed)
      this.proposalsChanged(
        id,
        proposals.map((p) => this.store.proposal(p.id) ?? p),
      )
    this.scheduleExpiry()
  }

  expireSuggestions(): void {
    this.expire()
  }
  private readonly questions = new SessionQuestions()
  readonly host: SessionTreeHost
  private readonly links = new Map<string, Promise<EngineLink>>()
  /** 每条引擎连接订阅了哪些会话 */
  private readonly subscribed = new Map<string, Set<string>>()
  private readonly watching = new Map<string, Promise<Record<string, unknown> | null>>()
  /** 等着看要不要退订的会话 → 计时器 */
  private readonly releasing = new Map<string, NodeJS.Timeout>()
  /** 正在退订的会话：这时要再订阅的先等它退完，免得引擎把两个请求倒过来处理 */
  private readonly unsubscribing = new Map<string, Promise<void>>()
  /** 在跑的回合：会话 → 回合 */
  private readonly active = new Map<string, string>()
  /** 通过 thread/resume 快照或 thread/status/changed 观测到处于 active 的会话（可能尚未收到 turn/started） */
  private readonly activeStatus = new Set<string>()
  /**
   * 上一个回合被打断、出错的会话：不唤醒它，等用户先说话（同 Claude 桌面端的 lastTurnCutShort）。
   * 下一个回合正常做完、用户又发了话时去掉
   */
  private readonly cutShort: Set<string>
  /** 会话最近一个回合结束的时刻（毫秒）。设备进程重启后没有的，取引擎报的会话更新时刻 */
  private readonly turnEndedAt = new Map<string, number>()
  /** 自动恢复预算按会话保留，不能在共享连接重建时归零。 */
  private readonly recoveryBudget = new SessionRecoveryBudget()
  private readonly rewatching = new Set<string>()
  /** 客户端用 turn/start 发起回合（harness + 回合）：只有它们算用户发起的 */
  private readonly clientTurns = new Set<string>()
  /**
   * 用户亲手停下的子会话（客户端的 turn/interrupt、归档）：会话 → 怎么停的。它在跑的回合结束时取走，
   * 那条回报注明是用户停的、不唤醒父会话。模型用 litch_sessions 打断的走设备进程自己的连接，不经过这里
   */
  private readonly userStops = new Map<string, 'interrupted' | 'archived'>()
  /** 模型用 litch_sessions 归档的会话（session-archive.mts）：引擎发回的 thread/archived 不算用户归档 */
  readonly modelArchived = new Set<string>()
  /** 原阻塞 RPC 的内存登记表，负责快照、显式代答与失效。 */
  readonly pending = new SessionPending((threadId) => this.pendingChanged(threadId))
  /** 已通知过的请求集合版本；同一回合的新请求仍可提醒。 */
  private readonly askedOnce = new Set<string>()
  /**
   * 已经结束的回合（会话 + 回合）。同一个回合的通知从好几条连接各来一份，各走各的套接字：
   * 一条连接上的“开始”可能排在另一条连接上的“结束”后面到，认出来的就不再当它在跑
   */
  private readonly ended = new Set<string>()
  /** 调过 litch_sessions.wrap_up 的回合（会话 + 回合）：回合结束时看一眼就删 */
  private readonly wrapped = new Set<string>()
  readonly turnEndChecks = new TurnEndChecks()
  /** 提醒回合（会话 + 回合）→ 它替哪个用户回合提醒：一回合几张提案的门槛把两个回合合起来算 */
  private readonly remindedFor = new Map<string, string>()
  /**
   * 上一次回报写了还有后台任务在跑的子会话：跑完了要再报一次。值是回报时在跑的那几个任务，
   * byUser 是这之后用户在后台任务页上停过它的命令（客户端的 thread/backgroundTerminals/terminate、clean）
   */
  private readonly backgroundOwed = new Map<string, { tasks: Set<string>; byUser: boolean }>()
  /** 回合结束时要叫醒的（wait 工具在等） */
  private readonly listeners = new Set<(threadId: string) => void>()
  /** 每个父会话的唤醒检查排成一条，免得一次结束触发两个唤醒 */
  private readonly checks = new Map<string, Promise<void>>()
  /** 已排进会话串行队列的经理投递（包括由外部来源直接排进来的）。 */
  private readonly managerCheckDeliveries = new Map<string, number>()
  private readonly wakeSkips = new Map<string, string>()
  private readonly idleCompacts = new Map<
    string,
    { wait: Promise<void>; turnId: string | null; inputWaiting: boolean }
  >()
  private readonly timers = new Set<NodeJS.Timeout>()
  /** 在等用户选的 offer 卡：提案 → 等它的那次调用 */
  private readonly offers = new Map<string, OfferWait>()
  /** 提案卡上点了“在这里做”、还没发出去的用户消息：会话 → 按先后排的几条（会话在跑时排到回合结束后发） */
  private readonly heres = new Map<string, string[]>()
  /** markHere 了结的提案交回去的那句话（设备进程活着时重复问回同一句） */
  private readonly marked = new Map<string, string>()
  /** 回报插话不认识 turn/steer 的 harness（-32601）：这次运行里不再去插，回报照旧排着 */
  private readonly noSteer = new Set<string>()
  /**
   * 回报插话的消息号：litch-sessions-<这次运行的记号>-<序号>。入口按“会话 + 消息号”永久记账，
   * 只用序号的话设备进程重启后会撞上以前用过的号（同客户端的做法）
   */
  private readonly runMark = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  private steerSeq = 0
  private expiry: NodeJS.Timeout | null = null
  private recovered = false
  private closed = false

  constructor(host: SessionTreeHost) {
    this.host = host
    this.cutShort = new Set(host.store.cutShortThreads())
    this.turnEndChecks.register({
      name: 'wrapUp',
      collect: ({ threadId, harness, turnId, userDriven, wrapped }) =>
        userDriven && !wrapped && this.canRemindWrapUp(threadId, harness)
          ? [{ key: `wrapUp:${turnId}`, check: { name: 'wrapUp' } }]
          : [],
    })
    // 上一次设备进程里还在等的 offer 卡：等它的那次调用跟着进程没了，模型那边已经拿到失败，当作在这里做
    const settled = host.store.settleOffers()
    if (settled > 0) host.log(`上一次还在等的 ${settled} 张 offer 卡当作在这里做了结`)
    this.scheduleExpiry()
  }

  /** 这个会话在无人值守经理的树里（unattended.mts）：要人答的东西不等人，当场拒绝 */
  unattended(threadId: string): UnattendedRole | null {
    return this.managers?.unattended(threadId) ?? null
  }

  /** 经理的线在会话编排总开关关闭时仍有自己的授权。 */
  enabledFor(threadId: string): boolean {
    return this.host.enabled() || Boolean(this.managers?.lines.mark(threadId))
  }

  get store(): SessionStore {
    return this.host.store
  }

  // ---------- 引擎连接 ----------

  /** 设备进程到这个 harness 的那条连接。断了的下次再开 */
  link(harness: string): Promise<EngineLink> {
    let pending = this.links.get(harness)
    if (!pending) {
      pending = this.host.openEngineLink(harness).then((link) => {
        const threads = new Set<string>()
        this.subscribed.set(harness, threads)
        link.onNotification((method, params) => {
          if (
            method === 'serverRequest/resolved' &&
            (typeof params.requestId === 'string' || typeof params.requestId === 'number')
          )
            this.pending.resolve(link, params.requestId)
          this.engineEvent(harness, method, params)
        })
        link.onServerRequest((method, params, id) => {
          if (!isUserRequest(method)) return
          this.pending.add(harness, link, method, params, id)
          if (typeof params.threadId === 'string') this.asked(params.threadId)
        })
        link.claimRequests(
          (method, params) => typeof params.threadId === 'string' && isUserRequest(method),
        )
        link.onClose(() => {
          this.questions.clear()
          this.pending.closed(link)
          for (const id of threads) this.activeStatus.delete(id)
          if (this.links.get(harness) === pending) this.links.delete(harness)
          if (this.subscribed.get(harness) === threads) this.subscribed.delete(harness)
          // 订阅跟着连接没了：这个 harness 上在跑的子会话要重新盯上，不然收不到它们的回合结束
          if (!this.closed) this.rewatch(harness, 0)
        })
        if (this.closed) link.close()
        return link
      })
      const opened = pending
      opened.catch(() => {
        if (this.links.get(harness) === opened) this.links.delete(harness)
      })
      this.links.set(harness, opened)
    }
    return pending
  }

  /** 返回该 harness 已经建立的常驻引擎连接（不主动建新连接），供只读补查复用。 */
  existingLink(harness: string): Promise<EngineLink> | null {
    return this.links.get(harness) ?? null
  }

  /** 这条连接订阅着这个会话了（新建、分叉出来的，或者刚恢复过） */
  noteSubscribed(harness: string, threadId: string): void {
    this.subscribed.get(harness)?.add(threadId)
  }

  /** 让设备进程的连接订阅这个会话（收它的回合通知）。返回 thread/resume 的应答，已经订阅过的是 null */
  async watch(harness: string, threadId: string): Promise<Record<string, unknown> | null> {
    this.keep(threadId)
    await this.unsubscribing.get(threadId)
    const link = await this.link(harness)
    if (this.subscribed.get(harness)?.has(threadId)) return null
    const key = JSON.stringify([harness, threadId])
    const pending = this.watching.get(key)
    if (pending) return pending
    // 未读观察与编排可能同时订阅；复用正在进行的恢复，不能发两次 thread/resume。
    const work = link.request('thread/resume', { threadId, excludeTurns: true }).then((result) => {
      this.noteSubscribed(harness, threadId)
      const thread = isObject(result) && isObject(result.thread) ? result.thread : null
      const status = isObject(thread?.status) ? thread.status : null
      if (status?.type === 'active') this.activeStatus.add(threadId)
      else if (status) this.activeStatus.delete(threadId)
      return isObject(result) ? result : null
    })
    this.watching.set(key, work)
    try {
      return await work
    } finally {
      if (this.watching.get(key) === work) this.watching.delete(key)
    }
  }

  /**
   * 过 releaseMs 看一眼：设备进程的连接订阅着这个会话、又用不着了（没有回合在跑、不欠后台任务的回报、
   * 没有挂着的请求），就退订。不退的话引擎一直装着它：原生 codex 只卸载没人订阅的会话，卸载了才放开
   * 写入锁，设备进程常驻，ChatGPT.app 等别的应用就一直打不开这个会话
   */
  releaseLater(harness: string, threadId: string): void {
    if (this.closed || !this.subscribed.get(harness)?.has(threadId)) return
    this.keep(threadId)
    const timer = setTimeout(() => {
      this.releasing.delete(threadId)
      if (!this.closed) this.release(harness, threadId)
    }, this.host.releaseMs)
    timer.unref()
    this.releasing.set(threadId, timer)
  }

  /** 又要用这个会话了：不退订 */
  private keep(threadId: string): void {
    const timer = this.releasing.get(threadId)
    if (timer === undefined) return
    clearTimeout(timer)
    this.releasing.delete(threadId)
  }

  private release(harness: string, threadId: string): void {
    const threads = this.subscribed.get(harness)
    const pending = this.links.get(harness)
    if (!threads?.has(threadId) || !pending) return
    if (
      this.active.has(threadId) ||
      this.activeStatus.has(threadId) ||
      this.backgroundOwed.has(threadId) ||
      this.pendingRequests(threadId).length > 0 ||
      this.host.continuationPending?.(threadId) ||
      this.host.backgroundRunning(threadId) > 0
    )
      return
    threads.delete(threadId)
    this.questions.clear(threadId)
    const done = pending
      .then((link) => link.request('thread/unsubscribe', { threadId }))
      .then(
        () => {},
        (error: unknown) =>
          this.host.log(`退订会话 ${threadId}（${harness}）没成：${String(error)}`),
      )
      .finally(() => {
        if (this.unsubscribing.get(threadId) === done) this.unsubscribing.delete(threadId)
      })
    this.unsubscribing.set(threadId, done)
  }

  /**
   * 设备进程的连接跟着这个会话（订阅着），模型调设备工具（litch_sessions、litch_tasks）时总有执行方：
   * 引擎只把调用交给发起回合的连接或订阅着会话的连接，客户端断开（桌面合上、手机切走）、或者引擎自己开的回合
   * 没有客户端订阅着时一条都挑不出来，调用当场失败，任务卡、收尾发不出来。
   * 回合结束、后台任务也跑完以后照常退订（release）
   */
  follow(threadId: string): void {
    if (this.closed) return
    void (async () => {
      const harness = await this.owner(threadId)
      await this.watch(harness, threadId)
      this.releaseLater(harness, threadId)
    })().catch((error: unknown) => this.host.log(`跟着会话 ${threadId} 没成：${String(error)}`))
  }

  /** 会话在哪个 harness 上：索引里有的直接给，没有的挨个问 */
  async owner(threadId: string): Promise<string> {
    const known = this.host.index.lookup(threadId)
    if (known) return known
    for (const source of this.host.harnesses()) {
      try {
        const link = await this.link(source.id)
        const result = await link.request('thread/read', { threadId, includeTurns: false })
        const thread = isObject(result) ? result.thread : null
        if (isObject(thread) && thread.id === threadId) {
          this.host.index.see(
            { id: threadId, updatedAt: thread.updatedAt, ephemeral: thread.ephemeral },
            source.id,
          )
          return source.id
        }
      } catch {
        // 这个 harness 不认识它，或者现在不可用：问下一个
      }
    }
    throw new DeviceError('unknownThread', `没有哪个 harness 认识会话 ${threadId}`, { threadId })
  }

  /** 读一个会话（thread/read） */
  async read(
    threadId: string,
    includeTurns: boolean,
    latest?: number,
  ): Promise<{ harness: string; thread: Record<string, unknown> }> {
    const harness = await this.owner(threadId)
    const link = await this.link(harness)
    // 历史连接不订阅、不复用编排连接；单个回合过大或读取失败不能断掉其他线的 send/watch。
    const reader = includeTurns ? await this.host.openEngineLink(harness) : link
    try {
      const thread = await sessionHistory(reader, threadId, includeTurns, latest)
      return { harness, thread }
    } finally {
      if (reader !== link) reader.close()
    }
  }

  /** 按需窗口读取一个会话的回合（支持 beforeTurn 向前翻页）。 */
  async readWindow(
    threadId: string,
    limit: number,
    beforeTurn?: string,
  ): Promise<{ harness: string } & HistoryWindow> {
    const harness = await this.owner(threadId)
    const link = await this.link(harness)
    const reader = await this.host.openEngineLink(harness)
    try {
      const window = await sessionHistoryWindow(reader, threadId, limit, beforeTurn)
      return { harness, ...window }
    } finally {
      if (reader !== link) reader.close()
    }
  }

  // ---------- 回合与请求 ----------

  /** 客户端发起回合或插话成功：用户输入的归属保持到该回合结束 */
  clientTurn(harness: string, turnId: string): void {
    // 回合结束时删；没看到结束的（这条连接没订阅那个会话）不能一直攒着
    if (this.clientTurns.size >= ENDED_LIMIT) this.clientTurns.clear()
    this.clientTurns.add(`${harness}\u0000${turnId}`)
  }

  /** 这个回合里有没有客户端成功送入的用户输入（设备回报与引擎续跑不算） */
  isUserTurn(harness: string, turnId: string): boolean {
    return this.clientTurns.has(`${harness}\u0000${turnId}`)
  }

  /** 会话现在有没有回合在跑（按看到的通知） */
  isActive(threadId: string): boolean {
    return this.active.has(threadId)
  }

  /** 经理配额按回合和待答计数；启动占位由派线入口另计。 */
  occupiesTurnSlot(threadId: string): boolean {
    const status = this.managers?.lines.snapshots.get(threadId)?.status
    return (
      this.isActive(threadId) ||
      status === 'active' ||
      (isObject(status) &&
        (status.type === 'active' ||
          (Array.isArray(status.activeFlags) && status.activeFlags.length > 0))) ||
      this.pendingRequests(threadId).length > 0
    )
  }

  /** 普通会话树还把后台任务和已排定的接续计入并发。 */
  occupiesSlot(threadId: string): boolean {
    return (
      this.occupiesTurnSlot(threadId) ||
      this.host.backgroundRunning(threadId) > 0 ||
      this.host.continuationPending?.(threadId) === true
    )
  }

  /** 原生后台接续不属于用户回合；停止、失败、待答与经理暂停仍然约束它。 */
  canAutoContinue(threadId: string, allowActive = false): boolean {
    return this.autoContinueBlock(threadId, allowActive) === null
  }

  autoContinueBlock(threadId: string, allowActive = false): string | null {
    const manager =
      this.managers?.store.forThread(threadId) ?? this.managers?.lines.managerFor(threadId)
    if (this.closed) return 'closed'
    if (this.cutShort.has(threadId)) return 'stopped'
    if (!allowActive && this.active.has(threadId)) return 'active'
    if (this.pendingRequests(threadId).length > 0) return 'pending-request'
    if (manager && manager.status !== 'active') return 'manager-inactive'
    return null
  }

  activeTurn(threadId: string): string | null {
    return this.active.get(threadId) ?? null
  }

  /** 回合结束时叫一声。返回取消 */
  onTurnEnded(listener: (threadId: string) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private engineEvent(harness: string, method: string, params: Record<string, unknown>): void {
    this.managers?.observe(method, params)
    if (method === 'thread/name/updated') this.suggestions.changed()
    this.questions.event(method, params)
    const threadId = typeof params.threadId === 'string' ? params.threadId : null
    if (method === 'turn/started' || method === 'turn/completed')
      this.turnEvent(harness, method, params)
    else if (method === 'thread/status/changed' && threadId && isObject(params.status)) {
      if (params.status.type === 'active') {
        this.activeStatus.add(threadId)
        this.keep(threadId)
      } else if (this.activeStatus.delete(threadId)) {
        this.releaseLater(harness, threadId)
      }
    } else if (method === 'item/started' || method === 'item/completed') this.itemEvent(params)
    // 别处（官方桌面端等直连引擎的客户端）归档、删掉的，只能从引擎的通知上看到
    else if (method === 'thread/archived' && threadId) {
      this.store.dropDirectStarts(threadId)
      this.store.dropChildStart(threadId)
      this.archived(threadId)
    } else if (method === 'thread/deleted' && threadId) this.deleted(threadId)
  }

  private asked(threadId: string): void {
    this.later(this.host.needsUserMs + 10, () => this.stillWaiting(threadId))
  }

  async ignoreQuestions(threadId: string, sourceIds: string[]) {
    this.store.ignoreQuestions(threadId, sourceIds)
    const ignoredQuestions = this.store.ignoredQuestions(threadId)
    this.host.announce(
      'litch/thread/questions/changed',
      { threadId, ignoredQuestions },
      EXTENSION.sessionTree,
    )
    return { ignoredQuestions }
  }

  questionsChanged(threadId: string): void {
    this.host.announce(
      'litch/thread/questionSettlements/changed',
      {
        threadId,
        questionSettlements: this.store.questionSettlements(threadId),
      },
      EXTENSION.sessionTree,
    )
  }

  // 只认可设备实际装入的回报，用户消息中自行写的标签不参与去重。
  private readonly reportInputs = new WeakSet<unknown[]>()
  private readonly compactWakeInputs = new WeakMap<unknown[], string>()

  private reportInput(input: unknown[]): unknown[] {
    this.reportInputs.add(input)
    return input
  }

  private reportText(threadId: string, event: SessionEvent) {
    return formatSessionEvent(event, undefined, this.managers?.lines.managerFor(threadId)?.profile)
  }

  private reportResultHints(threadId: string, notes: readonly SessionEventNote[]) {
    const owner = this.managers
    const manager = owner?.store.forThread(threadId)
    const replies = owner?.external?.store.resultReplies
    if (!owner || !manager || !replies || !owner.externalReady(manager).ready) return []
    const edges = projectedRelations(owner.store, manager.id).flatMap(({ from, to }) => [
      [from, to] as const,
      [to, from] as const,
    ])
    const references = new Set<string>()
    for (const note of notes) {
      if (!note.turnId) continue
      // 子工作线交回的结果也能沿显式绑定找到其上级工作。
      const chain = new Set<string>()
      for (let id: string | undefined = note.threadId; id && id !== threadId && !chain.has(id); ) {
        chain.add(id)
        id = this.store.parentOf(id)?.parentThreadId
      }
      for (const [from, work] of edges) {
        if (from.kind !== 'thread' || !chain.has(from.target)) continue
        if (work.kind === 'issue') references.add(work.target)
        if (work.kind === 'item') {
          for (const [item, to] of edges)
            if (item.kind === 'item' && item.target === work.target && to.kind === 'issue')
              references.add(to.target)
        }
      }
    }
    return [...references].flatMap((id) => replies.reportHint(manager.id, id) ?? []).slice(0, 20)
  }

  /** 在实际发送前取待投递记录，失败保留；下一次用户回合、设备回合或唤醒都能收到。 */
  prepareQuestionInput(method: string, params: Record<string, unknown>) {
    if (
      !['turn/start', 'turn/steer'].includes(method) ||
      typeof params.threadId !== 'string' ||
      !Array.isArray(params.input)
    )
      return null
    const records = this.store.questionSettlements(params.threadId, true)
    const input = params.input
    const fromReport = this.reportInputs.has(input)
    if (!records.length && !fromReport) return null
    const at = input.findIndex((item) => isObject(item) && item.type === 'text')
    const first = at >= 0 ? input[at] : null
    const original = typeof first?.text === 'string' ? first.text : ''
    const { event, rest } = parseSessionEvent(original)
    const hints =
      fromReport && event?.notes.length ? this.reportResultHints(params.threadId, event.notes) : []
    if (!records.length && !hints.length) return null
    const prefix = this.reportText(params.threadId, {
      ...(event ?? { kind: 'notes', notes: [] }),
      ...(records.length ? { questionSettlements: records } : {}),
      ...(hints.length ? { externalResultReplies: hints } : {}),
    })
    const text = `${prefix}\n${rest}`
    const shift = Buffer.byteLength(text) - Buffer.byteLength(original)
    const part = {
      ...first,
      type: 'text',
      text,
      text_elements: Array.isArray(first?.text_elements)
        ? first.text_elements.map((element: unknown) => shifted(element, shift))
        : [],
    }
    return {
      params: {
        ...params,
        input:
          at >= 0 ? input.map((item, index) => (index === at ? part : item)) : [part, ...input],
      },
      accepted: () => {
        if (records.length) this.store.deliveredQuestions(records.map((record) => record.id))
        this.managers?.external?.store.resultReplies.reportDelivered(hints)
      },
    }
  }

  private async unanswered(threadId: string) {
    try {
      const questions = await this.questions.read(
        threadId,
        async () => (await this.read(threadId, true)).thread,
      )
      const ignored = new Set(this.store.ignoredQuestions(threadId))
      const settled = new Set(
        this.store.questionSettlements(threadId).flatMap((record) => record.sourceIds),
      )
      return questions
        .filter((q) => !q.sourceIds.every((id) => settled.has(id)))
        .map(({ title, options, sourceIds }) => ({
          title,
          options,
          ignored: sourceIds.every((id) => ignored.has(id)),
        }))
    } catch (error) {
      this.host.log(`会话 ${threadId} 未答题读取失败，跳过注入：${String(error)}`)
      return []
    }
  }

  /** 有没答、也没被忽略的异步提问；读不到历史时按在等算，宁可不做自动维护。 */
  async awaitingAnswer(threadId: string): Promise<boolean> {
    try {
      const questions = await this.questions.read(
        threadId,
        async () => (await this.read(threadId, true)).thread,
      )
      const ignored = new Set(this.store.ignoredQuestions(threadId))
      const settled = new Set(
        this.store.questionSettlements(threadId).flatMap((record) => record.sourceIds),
      )
      return questions.some(
        ({ sourceIds }) =>
          !sourceIds.every((id) => settled.has(id)) && !sourceIds.every((id) => ignored.has(id)),
      )
    } catch {
      return true
    }
  }

  pendingRequests(threadId: string): SessionPendingRequest[] {
    return [...this.pending.list(threadId), ...(this.host.clientRequests?.(threadId) ?? [])]
  }

  clientRequestsChanged(threadId: string): void {
    this.pendingChanged(threadId)
    if (this.pendingRequests(threadId).length) this.asked(threadId)
  }

  pendingChanged(threadId: string): void {
    this.host.pendingChanged?.(threadId)
    const manager = this.managers?.lines.managerFor(threadId)
    if (manager) this.managers?.changed(manager.id)
    const parent = this.store.parentOf(threadId)
    if (parent) this.notesChanged(parent.parentThreadId)
    this.host.announce(
      'litch/thread/pending/changed',
      {
        threadId,
        litchPendingRequests: this.pendingRequests(threadId),
        litchDelegatedResponses: this.store.responses(threadId),
      },
      EXTENSION.sessionTree,
    )
  }

  recordResponse(record: SessionDelegatedResponse): void {
    this.store.recordResponse(record)
    this.pendingChanged(record.threadId)
  }

  private pendingNote(note: SessionEventNote): SessionEventNote[] {
    if (this.store.parentOf(note.threadId)?.reportParent === false) return []
    if (note.status !== 'needsUser') return [publicNote(note)]
    const pending = this.pendingRequests(note.threadId)
    return pending.length
      ? [
          {
            ...publicNote(note),
            pending,
            excerpt: pending.map(pendingRequestExcerpt).join('; ').slice(0, 400),
          },
        ]
      : []
  }

  /** 子会话的请求挂满了 needsUserMs：进一条“在等用户”的回报，看看能不能唤醒父会话 */
  private stillWaiting(threadId: string): void {
    const lineage = this.store.parentOf(threadId)
    const turnId = this.active.get(threadId) ?? ''
    if (!lineage?.reportParent || !this.waitingOnUser(threadId)) return
    const key = JSON.stringify([
      threadId,
      lineage.reportEpoch,
      turnId,
      this.pendingRequests(threadId).map((p) => p.id),
    ])
    if (!this.askedOnce.has(key) && this.enabledFor(threadId)) {
      if (this.askedOnce.size >= ENDED_LIMIT) this.askedOnce.clear()
      this.askedOnce.add(key)
      this.store.addNote(
        lineage.parentThreadId,
        { threadId, title: lineage.title, status: 'needsUser', excerpt: '' },
        !this.host.taskTurn(threadId, turnId),
      )
      this.notesChanged(lineage.parentThreadId)
    }
    this.check(lineage.parentThreadId)
  }

  /** 子会话里有挂满 needsUserMs、还没人答的请求 */
  waitingOnUser(threadId: string): boolean {
    const requests = this.pendingRequests(threadId)
    if (!requests.length) return false
    const since = Math.min(...requests.map((r) => r.createdAt))
    return Date.now() - since >= this.host.needsUserMs
  }

  /** 一个回合开始或结束了（各条客户端连接的上游、设备进程自己的连接都会报，同一个回合会来好几次） */
  turnEvent(harness: string, method: string, params: Record<string, unknown>): void {
    const threadId = typeof params.threadId === 'string' ? params.threadId : null
    const turn = isObject(params.turn) ? params.turn : null
    if (!threadId || typeof turn?.id !== 'string') return
    const key = `${threadId}\u0000${turn.id}`
    if (this.ended.has(key)) return
    const maintenance = this.store.isIdleCompactTurn(threadId, turn.id)
    // 内部引擎连接也会先收到结束；等客户端应答登记完输入和用户回合再计算收尾。
    const chat = this.managers?.issues.chat
    if (!maintenance && method === 'turn/started') chat?.observeInput(method, params)
    if (
      !maintenance &&
      method === 'turn/completed' &&
      chat?.deferCompletion(threadId, turn.id, () => this.turnEvent(harness, method, params))
    )
      return
    this.store.dropChildStart(threadId)
    this.managers?.lines.observe(method, params)
    if (method === 'turn/started') {
      if (this.restricted?.isRestricted(threadId))
        this.turnPolicies?.attachTurnId(threadId, turn.id)
      if (!maintenance && this.active.get(threadId) !== turn.id)
        this.managers?.idleCompact.activity(harness, threadId, turn.startedAt)
      this.active.set(threadId, turn.id)
      const manager = this.managers?.lines.managerFor(threadId)
      if (manager) this.managers?.changed(manager.id)
      // 回合开始时已经排着回报的（提醒收尾的回合、定时任务回合开始后才到的）：插进去
      if (this.store.notes(threadId).length) this.check(threadId)
      return
    }
    // 空闲压缩是维护，不算用户活动、截断或唤醒预算，也不产生收尾提醒。
    if (maintenance) {
      if (turn.status !== 'completed' || turn.error) this.turnEndChecks.discard(threadId)
      if (this.ended.size >= ENDED_LIMIT) this.ended.clear()
      this.ended.add(key)
      if (this.active.get(threadId) === turn.id) this.active.delete(threadId)
      this.activeStatus.delete(threadId)
      this.pending.ended(threadId, turn.id)
      if (!this.idleCompacts.has(threadId)) this.recheckParentReports(threadId)
      this.releaseLater(harness, threadId)
      return
    }
    // 计划中断不是工作的终点，不产生失败回报、经理收尾或用户停止屏障。
    // 新进程也按持久票识别，避免旧回合的迟到快照盖住已经恢复的状态。
    if (turn.status === 'interrupted' && this.host.restartInterrupted?.(threadId, turn.id)) {
      this.turnEndChecks.discard(threadId)
      if (this.ended.size >= ENDED_LIMIT) this.ended.clear()
      this.ended.add(key)
      if (this.active.get(threadId) === turn.id) this.active.delete(threadId)
      this.activeStatus.delete(threadId)
      this.pending.ended(threadId, turn.id)
      this.clientTurns.delete(`${harness}\u0000${turn.id}`)
      this.wrapped.delete(key)
      this.releaseLater(harness, threadId)
      return
    }
    // 定时任务的回合超时、出错不算（不是用户打断的，也不是父会话自己走岔了）
    if (!this.host.taskTurn(threadId, turn.id))
      this.setCutShort(threadId, turn.status === 'interrupted' || turn.status === 'failed')
    if (this.ended.size >= ENDED_LIMIT) this.ended.clear()
    this.ended.add(key)
    this.turnEndedAt.set(threadId, Date.now())
    this.managers?.idleCompact.activity(harness, threadId, turn.completedAt)
    if (this.active.get(threadId) === turn.id) this.active.delete(threadId)
    this.activeStatus.delete(threadId)
    this.managers?.endings.completed(threadId, turn.id)
    this.pending.ended(threadId, turn.id)
    if (this.restricted?.isRestricted(threadId)) this.turnPolicies?.endTurn(threadId, turn.id)
    const userDriven = this.clientTurns.delete(`${harness}\u0000${turn.id}`)
    const stop = this.userStops.get(threadId)
    this.userStops.delete(threadId)
    // 用户点了停止、回合却是自己先做完的，不算用户停的；归档的不管回合怎么结束都算
    const userStopped =
      stop === 'archived' || (stop === 'interrupted' && turn.status === 'interrupted')
        ? stop
        : undefined
    const wrapped = this.wrapped.delete(key)
    this.offersEnded(threadId, turn.id)
    if (this.remindedFor.size >= ENDED_LIMIT) this.remindedFor.clear()
    try {
      this.turnEndChecks.note({
        harness,
        threadId,
        turnId: turn.id,
        userDriven,
        wrapped,
        status: turn.status,
        error: turn.error,
        stopped: stop !== undefined,
      })
    } catch (error) {
      this.host.log(`检查 ${threadId} 的回合 ${turn.id} 收尾失败：${String(error)}`)
    }
    for (const listener of [...this.listeners]) listener(threadId)
    const lineage = this.store.parentOf(threadId)
    if (lineage && this.enabledFor(threadId) && this.store.markReported(threadId, turn.id))
      void this.report(
        harness,
        threadId,
        turn,
        !userDriven && !userStopped && !this.host.taskTurn(threadId, turn.id),
        userStopped,
      ).catch((error: unknown) => {
        this.host.log(`子会话 ${threadId} 的回报没取到：${String(error)}`)
        this.recheckParentReports(threadId)
      })
    else this.recheckParentReports(threadId)
    // 父会话自己的回合结束了：它的子会话也许早就停了，看看要不要唤醒；有提醒、“在这里做”在等的，现在可以发了
    if (
      this.store.childrenOf(threadId).length ||
      this.turnEndChecks.peek(threadId) ||
      this.heres.has(threadId)
    )
      this.check(threadId)
    this.releaseLater(harness, threadId)
  }

  // ---------- 提醒收尾 ----------

  /** 模型在这个回合里调了 litch_sessions.wrap_up（参数对）。还没发出去的提醒跟着作废 */
  wrappedUp(threadId: string, turnId: string): void {
    if (!turnId) return
    if (this.wrapped.size >= ENDED_LIMIT) this.wrapped.clear()
    this.wrapped.add(`${threadId}\u0000${turnId}`)
    this.turnEndChecks.discard(threadId, 'wrapUp')
  }

  /** 这个回合里已经调过收尾了没有 */
  isWrappedUp(threadId: string, turnId: string): boolean {
    return turnId !== '' && this.wrapped.has(`${threadId}\u0000${turnId}`)
  }

  /** 这个回合（连同它替之提醒的那个用户回合）里已经提了几张提案 */
  proposalsInTurn(threadId: string, turnId: string): number {
    const count = this.store.countInTurn(threadId, turnId)
    const origin = this.remindedFor.get(`${threadId}\u0000${turnId}`)
    return origin === undefined ? count : count + this.store.countInTurn(threadId, origin)
  }

  /** 这个回合是设备进程替它开的提醒回合 */
  isReminderTurn(threadId: string, turnId: string): boolean {
    return this.remindedFor.has(`${threadId}\u0000${turnId}`)
  }

  /**
   * 会话建的时候带的 litch_sessions 里有没有 wrap_up。建会话时按“每回合收尾”的开关定（currentSessionTools），
   * 之后改开关不影响已有的会话：工具是建会话时交给引擎的
   */
  hasWrapUp(threadId: string): boolean {
    const tools = this.store.tools(threadId) ?? []
    return tools.some(
      (spec) =>
        isObject(spec) &&
        spec.name === CLIENT_TOOL_NAMESPACE.sessions &&
        Array.isArray(spec.tools) &&
        spec.tools.some((tool) => isObject(tool) && tool.name === SESSION_TOOL.wrapUp),
    )
  }

  /**
   * 客户端建会话时带的 litch_sessions 换成设备进程按“每回合收尾”开关和这个 harness 的“任务卡”开关给的那份
   *（工具、说明、规则都跟着换）。没带 litch_sessions 的、不是数组的返回 null，照原样转
   */
  currentSessionTools(tools: unknown, harness: string): unknown[] | null {
    if (!Array.isArray(tools)) return null
    if (!tools.some((spec) => isObject(spec) && spec.name === CLIENT_TOOL_NAMESPACE.sessions))
      return null
    const wanted = sessionTools(this.host.wrapUp(), this.host.taskCards(harness))
    return tools.map((spec) =>
      isObject(spec) && spec.name === CLIENT_TOOL_NAMESPACE.sessions ? wanted : spec,
    )
  }

  private canRemindWrapUp(threadId: string, harness: string): boolean {
    if (!this.host.enabled() || !this.host.wrapUp() || !this.host.wrapUpReminder()) return false
    // 避免只为提醒再跑一次可能需要人工审批的 ACP prompt。
    if (harness === 'agy' && threadId.startsWith('agy:acp:')) return false
    return (
      this.host.taskCards(harness) &&
      this.hasWrapUp(threadId) &&
      this.managers?.lines.managerFor(threadId)?.profile !== 'assistant'
    )
  }

  /** 有提醒在等、会话闲着：替它开一个 kind=remind 的回合 */
  private async remind(threadId: string): Promise<void> {
    const pending = this.turnEndChecks.peek(threadId)
    if (!pending || this.closed) return
    const hasChatRouting = pending.findings.some(({ check }) => check.name === 'chatRouting')
    const canSend = () =>
      !this.closed &&
      this.turnEndChecks.peek(threadId) === pending &&
      !this.active.has(threadId) &&
      !this.managerTurnBlock(threadId) &&
      (!hasChatRouting ||
        (!this.managerCheckDeliveries.has(threadId) &&
          !this.managers?.hasTurnEndDelivery(threadId)))
    if (!canSend() || !this.turnEndChecks.current(pending).length) return
    // 还有回合在跑（唤醒回合、刚好又来的回合）：等它结束，turnEvent 会再查一遍
    if (!(await this.idle(threadId))) return
    const harness = await this.owner(threadId)
    await this.watch(harness, threadId)
    if (!canSend()) return
    const pendingQuestions = await this.unanswered(threadId)
    const link = await this.link(harness)
    if (!canSend()) return
    const findings = this.turnEndChecks.current(pending)
    if (!findings.length) return
    const checks = remindChecks(findings)
    const hints = checks.some(({ name }) => name === 'chatRouting')
      ? this.managers?.turnEndHints(threadId)
      : undefined
    const text = formatSessionEvent(
      {
        kind: 'remind',
        notes: [],
        checks,
        ...(pendingQuestions.length ? { pendingQuestions } : {}),
      },
      hints,
    )
    const result = await link
      .request(
        'turn/start',
        { threadId, input: [{ type: 'text', text, text_elements: [] }] },
        {
          beforeSend: () => {
            if (!canSend() || !this.turnEndChecks.matches(pending, findings))
              throw TURN_END_CHECKS_CHANGED
          },
        },
      )
      .catch((error: unknown) => {
        if (error === TURN_END_CHECKS_CHANGED) {
          if (canSend()) this.check(threadId)
          return null
        }
        if (this.turnEndChecks.peek(threadId) === pending) this.turnEndChecks.discard(threadId)
        throw error
      })
    const turn = isObject(result) && isObject(result.turn) ? result.turn : null
    if (typeof turn?.id === 'string') {
      if (!this.active.has(threadId) && !this.ended.has(`${threadId}\u0000${turn.id}`))
        this.active.set(threadId, turn.id)
      this.remindedFor.set(`${threadId}\u0000${turn.id}`, pending.origin.turnId)
      this.turnEndChecks.sent(pending, findings)
      this.host.log(`会话 ${threadId}（${harness}）开了提醒回合，来源 ${pending.origin.turnId}`)
    }
  }

  /**
   * 子会话一回合结束：取最后一条回答的开头，失败、被打断的再带上回合的错误，进父会话的队列。
   * userStopped：用户亲手停下的（这时 wakeable 已经是假）
   */
  private async report(
    harness: string,
    threadId: string,
    turn: Record<string, unknown>,
    wakeable: boolean,
    userStopped?: SessionEventNote['userStopped'],
  ): Promise<void> {
    const lineage = this.store.parentOf(threadId)
    if (!lineage?.reportParent) return
    const reportEpoch = lineage.reportEpoch
    const status: SessionEventNote['status'] =
      turn.status === 'failed'
        ? 'failed'
        : turn.status === 'interrupted'
          ? 'interrupted'
          : 'completed'
    let answer = lastAnswer(turn)
    let error = status === 'completed' ? null : turnError(turn)
    if (answer === null || (status !== 'completed' && error === null)) {
      // 回合结束的通知里多半不带条目（有的也不带错误）：读一遍会话，找这个回合
      const { thread } = await this.read(threadId, true).catch(() => ({ thread: null }))
      const turns = isObject(thread) && Array.isArray(thread.turns) ? thread.turns : []
      const full = turns.find((one) => isObject(one) && one.id === turn.id)
      answer ??= lastAnswer(full)
      if (status !== 'completed') error ??= turnError(full)
    }
    // 读取期间关闭、甚至关闭后又开启，都不能把停止回报时丢弃的结果重新送出去。
    const current = this.store.parentOf(threadId)
    if (!current?.reportParent || current.reportEpoch !== reportEpoch) return
    this.managers?.report(threadId, String(turn.id), answer ?? '', String(turn.status))
    // 回合刚结束、还在读的工夫里用户把它归档了（archived 那时还没有这条回报可改）：一样不唤醒
    if (!userStopped && this.host.index.archived(threadId) && !this.modelArchived.has(threadId)) {
      userStopped = 'archived'
      wakeable = false
    }
    // 后台任务还在跑时，仍算这一回合结束，并在回报里注明；后台跑完、引擎自己续跑的那一回合结束时再报一次
    const background = this.host.backgroundRunning(threadId)
    const note: SessionEventNote = {
      threadId,
      title: lineage.title,
      status,
      turnId: String(turn.id),
      excerpt: sessionNoteExcerpt(answer ?? ''),
      ...((answer?.length ?? 0) > SESSION_TREE_LIMITS.noteChars ? { truncated: true } : {}),
      ...(background > 0 ? { backgroundTasks: background } : {}),
      ...(error ? { error: sessionNoteExcerpt(error) } : {}),
      ...(userStopped ? { userStopped } : {}),
    }
    // 出错、被打断的回合不唤醒（同 Claude 桌面端：被截断的回合不算），等父会话下一回合带上，
    // 或者别的子会话的回报唤醒父会话时一起交出去。父会话正在跑的话不分结局都当场插进去（check 里的 steerNotes）
    this.store.addNote(current.parentThreadId, note, wakeable && status === 'completed')
    this.notesChanged(current.parentThreadId)
    this.host.log(`子会话 ${threadId}（${harness}）的回合 ${String(turn.id)} 已进父会话的回报队列`)
    if (background > 0) {
      const running = this.host
        .backgroundTasks(threadId)
        .filter((task) => task.status === 'running')
        .map((task) => task.id)
      this.backgroundOwed.set(threadId, { tasks: new Set(running), byUser: false })
      // 跑完以后的事（自发回合、集合变化）要看得到：盯上这个子会话
      void this.watch(harness, threadId).catch((error: unknown) =>
        this.host.log(`盯子会话 ${threadId} 的后台任务没成：${String(error)}`),
      )
    } else this.backgroundOwed.delete(threadId)
    this.check(current.parentThreadId)
  }

  /** 用户在后台任务页上停了这个会话的命令（客户端的 thread/backgroundTerminals/terminate、clean） */
  backgroundStopped(threadId: string): void {
    const owed = this.backgroundOwed.get(threadId)
    if (owed) owed.byUser = true
  }

  /**
   * 子会话的后台任务全部结束了（background.mts 的 onSettled）。引擎会自己接着做、也真有任务是自己跑完的，
   * 等那一回合结束照常回报；不会接着做的（原生 codex），或者一个都不是自己跑完的（都被停了，引擎不续跑），
   * 这里补一条回报，摘录写各任务的结局。全是用户停的任务时，注明由用户停止，回报只进队列，不唤醒父会话
   */
  backgroundSettled(threadId: string, tasks: LitchBackgroundTask[]): void {
    // 跟着它（follow）只为了后台任务的：跑完了，引擎接着做的那一回合结束时也会退订
    const harness = this.host.index.lookup(threadId)
    if (harness) this.releaseLater(harness, threadId)
    // 后台任务在跑时挡着唤醒（wake）：引擎会接着做的（有任务是自己跑完的），排着的回报等那一回合开始时插进去
    // （turnEvent 的 turn/started），子会话那一回合结束时照常回报；不会接着做的现在就再查一遍
    const selfDone = tasks.some((task) => task.status === 'completed' || task.status === 'failed')
    if (!(selfDone && this.host.backgroundWakes(threadId))) {
      if (this.store.notes(threadId).length) this.check(threadId)
      const up = this.store.parentOf(threadId)
      if (up && this.store.notes(up.parentThreadId).length) this.check(up.parentThreadId)
    }
    const owed = this.backgroundOwed.get(threadId)
    if (!owed) return
    const ended = tasks.filter((task) => owed.tasks.has(task.id) && task.status !== 'running')
    const finished = ended.some((task) => task.status === 'completed' || task.status === 'failed')
    if (finished && this.host.backgroundWakes(threadId)) return
    this.backgroundOwed.delete(threadId)
    const lineage = this.store.parentOf(threadId)
    if (!lineage?.reportParent || !this.enabledFor(threadId)) return
    const byUser = owed.byUser && ended.some((task) => task.status === 'stopped')
    const outcome = (task: LitchBackgroundTask) =>
      task.status === 'stopped' && byUser ? 'stopped by the user' : task.status
    const outcomes = (ended.length ? ended : tasks.filter((task) => task.status !== 'running'))
      .slice(0, 5)
      .map((task) => `${task.title} (${outcome(task)})`)
      .join('; ')
    const note: SessionEventNote = {
      threadId,
      title: lineage.title,
      status: 'completed',
      excerpt: `Background tasks finished: ${outcomes}`.slice(0, SESSION_TREE_LIMITS.noteChars),
    }
    const allByUser = byUser && !finished
    this.store.addNote(lineage.parentThreadId, note, !allByUser)
    this.notesChanged(lineage.parentThreadId)
    this.host.log(`子会话 ${threadId} 的后台任务跑完了，补了一条回报`)
    this.check(lineage.parentThreadId)
  }

  // ---------- 唤醒 ----------

  /** 用户控制自动回报；不改变子会话本身的运行、审批或父子关系。 */
  setReportParent(
    threadId: string,
    reportParent: boolean,
  ): { threadId: string; reportParent: boolean } {
    const previous = this.store.parentOf(threadId)
    if (!previous)
      throw new DeviceError('unknownThread', '只有 Litch 子会话可以设置回报', { threadId })
    const changed = previous.reportParent !== reportParent
    const row = this.store.setReportParent(threadId, reportParent)
    if (!row) throw new DeviceError('unknownThread', '子会话已变化', { threadId })
    if (changed) {
      this.lineageChanged(threadId)
      this.notesChanged(row.parentThreadId)
      if (reportParent) this.stillWaiting(threadId)
      this.check(row.parentThreadId)
    }
    return { threadId, reportParent }
  }

  /** 开关只控制自动唤醒，不改回报原有的资格，也不阻止回报入队和插话。 */
  setWakeParent(threadId: string, wake: boolean): void {
    const row = this.store.setWakeParent(threadId, wake)
    if (!row) return
    this.lineageChanged(threadId)
    if (wake) this.check(row.parentThreadId)
  }

  private hasWakeNote(parentId: string): boolean {
    return this.wakeNoteVersion(parentId) !== 0
  }

  wakeNoteVersion(parentId: string): number {
    return this.store.notes(parentId).findLast((note) => this.wakesParent(note, parentId))?.seq ?? 0
  }

  private recheckParentReports(threadId: string): void {
    if (this.closed) return
    const parent = this.store.parentOf(threadId)
    if (parent && this.hasWakeNote(parent.parentThreadId)) this.check(parent.parentThreadId)
  }

  private wakesParent(note: QueuedNote, parentId: string): boolean {
    const lineage = this.store.parentOf(note.threadId)
    return Boolean(
      note.wake &&
        lineage?.parentThreadId === parentId &&
        lineage.reportParent &&
        lineage.wakeParent,
    )
  }

  /**
   * 看看要不要把回报插进在跑的回合、发“在这里做”、提醒收尾、唤醒这个会话。同一个会话的检查排成一条，检查途中又来的再查一遍。
   * 会话在跑时只有插话这一样做得了；停着时先发用户点出来的那句话（它是用户的话，提醒跟着作废、回报跟着交出去），
   * 再提醒，最后唤醒：前一样开出回合之后会话就不闲了，后面的等它结束（turnEvent 再查）
   */
  check(parentId: string): void {
    const blocked = this.managerTurnBlock(parentId)
    if (blocked) {
      if (this.store.notes(parentId).length) this.skipWake(parentId, blocked)
      return
    }
    const previous = this.checks.get(parentId) ?? Promise.resolve()
    const next = previous
      .then(() =>
        this.steerNotes(parentId).catch((error: unknown) =>
          this.host.log(`往 ${parentId} 在跑的回合里插回报没成：${String(error)}`),
        ),
      )
      .then(() =>
        this.sendHere(parentId).catch((error: unknown) =>
          this.host.log(`往 ${parentId} 发“在这里做”没成：${String(error)}`),
        ),
      )
      .then(() =>
        this.remind(parentId).catch((error: unknown) =>
          this.host.log(`提醒 ${parentId} 收尾没成：${String(error)}`),
        ),
      )
      .then(async () => {
        await this.wake(parentId)
      })
      .catch((error: unknown) => this.host.log(`唤醒 ${parentId} 没成：${String(error)}`))
      .finally(() => {
        if (this.checks.get(parentId) === next) this.checks.delete(parentId)
      })
    this.checks.set(parentId, next)
  }

  /** 本机操作结果复用后台完成格式与自动唤醒；期限独立于子会话回报的空闲时长。 */
  async deliverMachineResult(
    threadId: string,
    text: string,
    eventId: string,
    onDispatch: () => void,
  ): Promise<boolean> {
    const eligible = () =>
      this.canAutoContinue(threadId) &&
      !this.userStops.has(threadId) &&
      !this.host.index.archived(threadId)
    if (!eligible()) return false
    return this.deliverManagerEvent(threadId, text, eventId, {
      automatic: true,
      startOnly: true,
      backgroundResult: true,
      prepare: () => (eligible() ? { text, eventId } : null),
      onDispatch,
    })
  }

  /** 经理持久事件与普通唤醒共用串行队列；投递成功才由经理库出队。 */
  async deliverManagerEvent(
    threadId: string,
    text: string,
    eventId: string,
    options: {
      startOnly?: boolean
      automatic?: boolean
      backgroundResult?: boolean
      withTurnEndChecks?: boolean
      /** 交接包只能投递给已确认的订阅账号。 */
      expectedAgyAccount?: string | undefined
      /** 确认事件所在回合：新建回合或成功插话后调用。 */
      onStarted?: (turnId: string) => void
      onDispatch?: () => void
      /** 完成引擎状态/恢复等等待后，在最终发送前同步重建；null 表示事件已失效。 */
      prepare?: () => { text: string; eventId: string } | null
      external?: {
        human: boolean
        onBlocked?(reason: string): void
        beforeSend(prepared: { text: string; eventId: string }): unknown
      }
    } = {},
  ): Promise<boolean> {
    let sent = false
    const carriesTurnEndChecks = options.withTurnEndChecks || options.external !== undefined
    const externalBlocked = (reason?: string | null): boolean => {
      const external = options.external
      if (!external) return false
      const block = this.externalDeliveryBlock(threadId, external.human) ?? reason
      if (!block) return false
      external.onBlocked?.(block)
      return true
    }
    const beforeSend = (prepared: { text: string; eventId: string }) => () => {
      if (options.external) {
        if (externalBlocked() || !options.external.beforeSend(prepared))
          throw new Error('外部提醒已过期或当前不能投递')
        return
      }
      if (options.prepare) {
        const current = options.prepare()
        if (!current || current.text !== prepared.text || current.eventId !== prepared.eventId)
          throw new Error('经理事件在引擎请求排队期间已变化，保留仍有效的通知重新投递')
      }
      options.onDispatch?.()
    }
    const attachTurnEndChecks = (prepared: { text: string; eventId: string }) => {
      const validate = beforeSend(prepared)
      const unmodified = { text: prepared.text, beforeSend: validate, accepted: () => {} }
      if (!carriesTurnEndChecks) return unmodified
      const pending = this.turnEndChecks.peek(threadId)
      const payload = prepared.text.lastIndexOf('\n<!-- {')
      if (!pending || payload === -1) return unmodified
      const findings = this.turnEndChecks
        .current(pending)
        .filter((f) => f.check.name === 'chatRouting')
      const check = remindChecks(findings).find((item) => item.name === 'chatRouting')
      if (!check) return unmodified
      const hint = formatSessionChatRoutingCheck(check)
      // 仍是一条设备事件；原事件的隐藏 JSON 和投递标识照旧。
      return {
        text: `${prepared.text.slice(0, payload)}\n\n<litch-chat-routing-check>\n${hint}\n</litch-chat-routing-check>${prepared.text.slice(payload)}`,
        beforeSend: () => {
          if (!this.turnEndChecks.matches(pending, findings, 'chatRouting'))
            throw new Error('经理收尾提示已变化，保留原事件重新投递')
          validate()
        },
        accepted: () => {
          try {
            this.turnEndChecks.sent(pending, findings)
          } catch (error) {
            this.host.log(`记录 ${threadId} 已送出的收尾提示失败：${String(error)}`)
          }
        },
      }
    }
    if (carriesTurnEndChecks)
      this.managerCheckDeliveries.set(
        threadId,
        (this.managerCheckDeliveries.get(threadId) ?? 0) + 1,
      )
    const previous = this.checks.get(threadId) ?? Promise.resolve()
    const next = previous
      .catch(() => {})
      .then(async () => {
        if (
          externalBlocked() ||
          this.closed ||
          (options.automatic && this.host.index.archived(threadId)) ||
          this.host.restarting?.(threadId) ||
          this.managers?.resets.held(threadId) ||
          this.managers?.resets.refusal(threadId)
        )
          return
        const harness = await this.owner(threadId)
        await this.watch(harness, threadId)
        const link = await this.link(harness)
        // 先核对引擎状态，设备重启后不能把正在跑的经理误当空闲。
        const idleReason = await this.idleBlock(threadId)
        const idle = idleReason === null
        if (externalBlocked(options.external?.human ? idleReason : null)) return
        if (!idle && !this.active.has(threadId)) {
          const { thread } = await this.read(threadId, true, 1)
          const turns = Array.isArray(thread.turns) ? thread.turns : []
          const active = turns.findLast((turn) => isObject(turn) && turn.status === 'inProgress')
          if (isObject(active)) this.turnEvent(harness, 'turn/started', { threadId, turn: active })
        }
        const running = this.active.get(threadId)
        if (running) {
          if (options.startOnly || options.external?.human) return
          if (this.noSteer.has(harness)) return
          const prepared = options.prepare ? options.prepare() : { text, eventId }
          if (!prepared) return
          const delivery = attachTurnEndChecks(prepared)
          try {
            await link.request(
              'turn/steer',
              {
                threadId,
                expectedTurnId: running,
                clientUserMessageId: prepared.eventId,
                input: [{ type: 'text', text: delivery.text, text_elements: [] }],
              },
              { beforeSend: delivery.beforeSend },
            )
            delivery.accepted()
            options.onStarted?.(running)
            sent = true
          } catch (error) {
            if (error instanceof UpstreamRpcError && error.code === -32601)
              this.noSteer.add(harness)
            if (options.external) throw error
            this.host.log(`经理事件未插入当前回合，保留重试：${String(error)}`)
          }
        } else if (idle) {
          // 提卡审核不等待工作线结束，但沿用经理本身的自动唤醒保护与预算。
          if (
            options.automatic &&
            !options.external &&
            (!this.canAutoWake(threadId) ||
              (!options.backgroundResult && (await this.longIdle(threadId))))
          )
            return
          // 恢复只负责装载线程。起回合时沿用引擎的最新设置，不能把恢复应答里的旧快照再写回去：
          // 应答在途或回合请求排队时，用户仍可能修改型号、强度等参数。
          const resumed = await link.request('thread/resume', { threadId, excludeTurns: true })
          const resumedBusy =
            options.external?.human && isObject(resumed?.thread) && busy(resumed.thread)
          if (externalBlocked(resumedBusy ? 'activeTurn' : null)) return
          if (options.automatic && (!this.canAutoWake(threadId) || this.active.has(threadId)))
            return
          const prepared = options.prepare ? options.prepare() : { text, eventId }
          if (!prepared) return
          const delivery = attachTurnEndChecks(prepared)
          const result = await link.request(
            'turn/start',
            {
              threadId,
              ...(options.expectedAgyAccount
                ? { expectedCurrent: options.expectedAgyAccount }
                : {}),
              ...((options.external || options.onDispatch) && !link.native
                ? { clientUserMessageId: prepared.eventId }
                : {}),
              input: [{ type: 'text', text: delivery.text, text_elements: [] }],
            },
            {
              restartable: !options.startOnly && !options.external,
              beforeSend: delivery.beforeSend,
            },
          )
          if (isObject(result?.turn) && typeof result.turn.id === 'string') {
            delivery.accepted()
            if (options.automatic) this.store.setWakes(threadId, this.store.wakes(threadId) + 1)
            options.onStarted?.(result.turn.id)
            this.turnEvent(harness, 'turn/started', { threadId, turn: result.turn })
            sent = true
          }
        }
      })
    this.checks.set(threadId, next)
    try {
      await next
      return sent
    } finally {
      if (this.checks.get(threadId) === next) this.checks.delete(threadId)
      if (carriesTurnEndChecks) {
        const remaining = (this.managerCheckDeliveries.get(threadId) ?? 1) - 1
        if (remaining) this.managerCheckDeliveries.set(threadId, remaining)
        else {
          this.managerCheckDeliveries.delete(threadId)
          if (!this.closed && this.turnEndChecks.peek(threadId)) this.check(threadId)
        }
      }
    }
  }

  /** 全部有回报在排队的父会话都查一遍（有客户端连上来时） */
  checkAll(): void {
    if (this.closed) return
    for (const parentId of this.store.noteParents()) this.check(parentId)
  }

  /**
   * 父会话有回合在跑：把排着的回报（每个子会话最新一条，合成一段）当场插进这个回合（turn/steer），
   * 模型在同一回合里就看到，不用等回合结束、也不多开回合（同 Claude 桌面端）。出错、被打断的也插：插话不开回合，没有唤醒的代价。
   * 插成了从队列里拿掉，界面上它是回合里一条只有回报的用户消息（核心认出 <litch-session-event>，画成“子会话的回报”）；
   * 回合正好在收尾、引擎不会插话的，留在队列里照旧等下一回合或唤醒
   */
  private async steerNotes(parentId: string): Promise<void> {
    if (this.managers?.resets.handoverPending(parentId)) return
    if (this.managers?.resets.held(parentId) || this.managers?.resets.refusal(parentId)) return
    if (this.closed || !this.enabledFor(parentId) || this.userStops.has(parentId)) return
    const running = this.active.get(parentId)
    // 审批或提问还在等用户时，插话可能抢占那个回合；先保留回报。
    if (
      running === undefined ||
      this.pendingRequests(parentId).length ||
      this.store.notes(parentId).length === 0
    )
      return
    const harness = await this.owner(parentId)
    if (this.noSteer.has(harness)) return
    // 设备进程的连接要订阅着它才插得进（有的引擎只认装着这个会话的连接），回合结束时 turnEvent 退订
    await this.watch(harness, parentId)
    const link = await this.link(harness)
    const notes = this.store
      .notes(parentId)
      .filter((note) => !this.managers?.questions.managerFor(note.threadId))
    if (
      notes.length === 0 ||
      this.active.get(parentId) !== running ||
      this.userStops.has(parentId) ||
      this.pendingRequests(parentId).length
    )
      return
    const latest = latestPerSession(notes)
    const current = latest.flatMap((note) => this.pendingNote(note))
    if (current.length === 0) {
      this.store.dropNoteSequences(
        parentId,
        notes.map((note) => note.seq),
      )
      this.notesChanged(parentId)
      return
    }
    const text = this.reportText(parentId, {
      kind: 'notes',
      notes: current,
    })
    try {
      await link.request('turn/steer', {
        threadId: parentId,
        expectedTurnId: running,
        clientUserMessageId: `litch-sessions-${this.runMark}-${++this.steerSeq}`,
        input: this.reportInput([{ type: 'text', text, text_elements: [] }]),
      })
    } catch (error) {
      if (error instanceof UpstreamRpcError && error.code === -32601) this.noSteer.add(harness)
      this.host.log(
        `回报没插进 ${parentId}（${harness}）在跑的回合，留着等下一回合：${String(error)}`,
      )
      return
    }
    this.store.dropNoteSequences(
      parentId,
      notes.map((note) => note.seq),
    )
    this.notesChanged(parentId)
    this.host.log(`把 ${latest.length} 条回报插进了 ${parentId}（${harness}）在跑的回合 ${running}`)
  }

  /**
   * 没有客户端连着也照样唤醒（同 Claude 桌面端），用设备进程自己的引擎连接。
   * 父会话上一回合被打断、出错的不唤醒，等用户先说话；父会话有后台任务在跑的不唤醒（同 Claude），
   * 回报等它跑完：引擎接着做的那一回合开始时插进去，不接着做的跑完时再查（backgroundSettled）；
   * 父会话最后一个回合结束超过 wakeIdleMs（24 小时）的不再主动唤醒。这几种都等用户发话、定时任务回合或“立即处理”带上
   */
  private async wake(parentId: string, beforeCompact = false): Promise<boolean> {
    if (!this.store.notes(parentId).length) {
      this.wakeSkips.delete(parentId)
      return false
    }
    const block = this.autoWakeBlock(parentId)
    if (block) return this.skipWake(parentId, block)
    if (!this.hasWakeNote(parentId)) return this.skipWake(parentId, 'noWakeableReport')
    const workers = await this.workingChildren(parentId)
    if (workers.length) return this.skipWake(parentId, 'childrenWorking', workers)
    const parentBusy = await this.idleBlock(parentId)
    if (parentBusy) return this.skipWake(parentId, parentBusy)
    if (await this.longIdle(parentId)) return this.skipWake(parentId, 'pastWakeDeadline')
    // 等引擎应答时，用户可能已经带走回报或开启了新回合。
    if (!this.hasWakeNote(parentId)) return this.skipWake(parentId, 'reportsChanged')
    if (this.active.has(parentId)) return this.skipWake(parentId, 'turnStartedDuringRead')
    const changed = this.autoWakeBlock(parentId)
    if (changed) return this.skipWake(parentId, changed)
    if (!(await this.startWake(parentId, 0, true, undefined, beforeCompact)))
      return this.skipWake(parentId, 'dispatchChanged')
    this.wakeSkips.delete(parentId)
    this.store.setWakes(parentId, this.store.wakes(parentId) + 1)
    return true
  }

  private skipWake(
    threadId: string,
    reason: string,
    workers: { threadId: string; reason: string }[] = [],
  ): false {
    const details = workers.length
      ? { workerCount: workers.length, workers: workers.slice(0, 8) }
      : {}
    const key = JSON.stringify({ reason, ...details })
    if (this.wakeSkips.get(threadId) !== key) {
      this.wakeSkips.set(threadId, key)
      this.host.log(`sessionTree.wake.skipped ${JSON.stringify({ threadId, reason, ...details })}`)
    }
    return false
  }

  /** 已占用父会话串行队列时，先试着投递能立即投递的回报。不能自动投递的原样保留。 */
  wakeBeforeIdleCompact(threadId: string): Promise<boolean> {
    return this.wake(threadId, true)
  }

  private managerTurnBlock(threadId: string): string | null {
    if (this.host.restarting?.(threadId)) return 'restarting'
    if (this.managers?.resets.held(threadId)) return 'managerReset'
    if (this.managers?.resets.refusal(threadId)) return 'readOnly'
    if (this.managers?.resets.handoverPending(threadId)) return 'handoverPending'
    return null
  }

  /** 自动回合共用的保护；用户答复等有明确授权的经理事件不套此限制。 */
  private canAutoWake(threadId: string): boolean {
    return this.autoWakeBlock(threadId) === null
  }

  private automaticTurnBlock(threadId: string): string | null {
    if (this.closed) return 'closed'
    if (!this.enabledFor(threadId)) return 'sessionTreeDisabled'
    const manager = this.managers?.store.forThread(threadId)
    if (manager && manager.status !== 'active') return 'managerInactive'
    if (this.host.index.archived(threadId)) return 'archived'
    return this.managerTurnBlock(threadId)
  }

  private setCutShort(threadId: string, blocked: boolean): void {
    if (this.cutShort.has(threadId) === blocked) return
    this.store.setCutShort(threadId, blocked)
    if (blocked) this.cutShort.add(threadId)
    else this.cutShort.delete(threadId)
  }

  private autoWakeBlock(threadId: string): string | null {
    const block = this.automaticTurnBlock(threadId)
    if (block) return block
    if (this.store.wakes(threadId) >= SESSION_TREE_LIMITS.wakesPerUserMessage) return 'wakeBudget'
    if (this.cutShort.has(threadId)) return 'previousTurnCutShort'
    return this.backgroundWakeBlock(threadId)
  }

  private backgroundWakeBlock(threadId: string): string | null {
    if ((this.host.backgroundWorking?.(threadId) ?? this.host.backgroundRunning(threadId)) > 0)
      return 'parentBackgroundWorking'
    return null
  }

  externalDeliveryBlock(threadId: string, human: boolean): string | null {
    const block = this.automaticTurnBlock(threadId)
    if (block) return block
    if (this.userStops.has(threadId)) return 'userStopped'
    if (this.cutShort.has(threadId)) return 'previousTurnCutShort'
    if (this.idleCompacts.has(threadId)) return 'idleCompacting'
    if (this.pendingRequests(threadId).length) return 'pendingRequest'
    if (this.host.continuationPending?.(threadId)) return 'continuationPending'
    // 真人消息等下一个空闲回合；仍在等待结果的 shell 不占用这个回合。
    if (human) return this.active.has(threadId) ? 'activeTurn' : null
    return this.backgroundWakeBlock(threadId)
  }

  idleCompactWait(threadId: string, input?: unknown): Promise<void> | undefined {
    // 仅持锁预检自己生成的这次投递不等待锁；用户、外部事件和其他内部回合仍需等待。
    if (Array.isArray(input) && this.compactWakeInputs.get(input) === threadId) return undefined
    const lock = this.idleCompacts.get(threadId)
    if (lock) lock.inputWaiting = true
    return lock?.wait
  }

  /** 回报由串行队列先尝试唤醒，等工作线或用户的回报不算当前活动。 */
  idleCompactBlock(threadId: string): string | null {
    if (this.closed) return 'closed'
    if (this.host.index.archived(threadId)) return 'archived'
    const block = this.managerTurnBlock(threadId)
    if (block) return block
    if (this.idleCompacts.get(threadId)?.inputWaiting) return 'inputWaiting'
    if (this.pendingRequests(threadId).length) return 'pendingRequest'
    if (this.host.backgroundRunning(threadId) > 0) return 'backgroundRunning'
    if (this.host.continuationPending?.(threadId)) return 'continuationPending'
    if (this.turnEndChecks.peek(threadId)) return 'reminderPending'
    if (this.heres.has(threadId)) return 'herePending'
    return null
  }

  /** 与经理事件、工作线回报共用队列。先占位再查引擎，检查期间进来的事件仍可持久入队。 */
  runIdleCompact(
    threadId: string,
    run: (started: (turnId: string) => void) => Promise<void>,
  ): boolean {
    if (this.checks.has(threadId) || this.closed) return false
    const lock = { turnId: null as string | null, wait: Promise.resolve(), inputWaiting: false }
    lock.wait = Promise.resolve()
      .then(() =>
        run((turnId) => {
          this.store.recordIdleCompactTurn(threadId, turnId)
          lock.turnId = turnId
        }),
      )
      .catch((error) => this.host.log(`经理空闲压缩失败：${threadId}：${String(error)}`))
      .finally(() => {
        this.idleCompacts.delete(threadId)
        if (this.checks.get(threadId) === lock.wait) this.checks.delete(threadId)
        if (!this.closed) {
          if (this.store.notes(threadId).length) this.check(threadId)
          // 维护回合不新增回报，但它刚解除一条工作线的忙碌状态。
          if (lock.turnId !== null) this.recheckParentReports(threadId)
        }
      })
    this.idleCompacts.set(threadId, lock)
    this.checks.set(threadId, lock.wait)
    return true
  }

  async settleIdleCompacts(): Promise<void> {
    await Promise.allSettled([...this.idleCompacts.values()].map(({ wait }) => wait))
  }

  isCurrentExternalTurn(threadId: string, turnId: string): boolean {
    return (
      this.activeTurn(threadId) === turnId &&
      !this.closed &&
      !this.host.index.archived(threadId) &&
      !this.userStops.has(threadId) &&
      !this.host.restarting?.(threadId) &&
      !this.managers?.resets.held(threadId) &&
      !this.managers?.resets.refusal(threadId)
    )
  }

  async externalDeliveryTurn(
    threadId: string,
    eventId: string,
    text: string,
  ): Promise<string | null> {
    const { thread } = await this.read(threadId, true, 24)
    const turns = Array.isArray(thread.turns) ? thread.turns : []
    for (const turn of turns) {
      if (!isObject(turn) || typeof turn.id !== 'string' || !Array.isArray(turn.items)) continue
      if (
        turn.items.some(
          (item) =>
            isObject(item) &&
            item.type === 'userMessage' &&
            (item.clientId === eventId ||
              (Array.isArray(item.content) &&
                item.content.length === 1 &&
                isObject(item.content[0]) &&
                item.content[0].type === 'text' &&
                typeof item.content[0].text === 'string' &&
                (item.content[0].text === text ||
                  item.content[0].text.replace(TURN_END_CHECK_SECTION, '') === text))),
        )
      )
        return turn.id
    }
    return null
  }

  /** 直接子会话里还在干活的有几个（在等用户答、挂满一阵的不算；回合停了、后台任务还在跑的算） */
  private async working(parentId: string): Promise<number> {
    return (await this.workingChildren(parentId)).length
  }

  private async workingChildren(parentId: string): Promise<{ threadId: string; reason: string }[]> {
    const workers: { threadId: string; reason: string }[] = []
    const children = this.store.childrenOf(parentId)[Symbol.iterator]()
    // 只读元数据，最多四个在途请求；子线多时不串行累加往返，也不一次压满引擎。
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (const child of children) {
          if (!child.reportParent || this.waitingOnUser(child.threadId)) continue
          const threadId = child.threadId
          if (
            (this.host.backgroundWorking?.(threadId) ?? this.host.backgroundRunning(threadId)) > 0
          )
            workers.push({ threadId, reason: 'backgroundWorking' })
          else {
            const reason = await this.idleBlock(threadId)
            if (reason) workers.push({ threadId, reason })
          }
        }
      }),
    )
    return workers.sort((a, b) => a.threadId.localeCompare(b.threadId))
  }

  /** 会话最后一个回合结束超过 wakeIdleMs 了。设备进程没见过它的回合结束的，看引擎报的会话更新时刻（秒） */
  private async longIdle(threadId: string): Promise<boolean> {
    let at = this.turnEndedAt.get(threadId)
    if (at === undefined) {
      const { thread } = await this.read(threadId, false).catch(() => ({ thread: null }))
      if (typeof thread?.updatedAt === 'number') at = thread.updatedAt * 1000
    }
    return at !== undefined && Date.now() - at > this.host.wakeIdleMs
  }

  /** 替父会话开一个唤醒回合，带着排着的全部回报。working 是还在干活的子会话数，写进给模型的话里 */
  private async startWake(
    parentId: string,
    working: number,
    automatic = false,
    mark: (stage: string) => void = () => {},
    beforeCompact = false,
  ): Promise<boolean> {
    const harness = await this.owner(parentId)
    await this.watch(harness, parentId)
    const link = await this.link(harness)
    mark('watch')
    // 订阅期间队列可能已被取走，避免为已取消的投递读取整段历史。
    if (this.store.notes(parentId).length === 0) return false
    const pendingQuestions = await this.unanswered(parentId)
    mark('questions')
    if (this.closed || this.active.has(parentId)) return false
    const fresh = this.store.notes(parentId)
    if (fresh.length === 0) return false
    const latest = latestPerSession(fresh)
    const current = latest.flatMap((note) => this.pendingNote(note))
    if (current.length === 0) {
      this.store.dropNotes(parentId, Math.max(...fresh.map((note) => note.seq)))
      this.notesChanged(parentId)
      return false
    }
    // 读历史期间模型可能关掉开关；用户点“立即处理”仍然绕过自动唤醒限制。
    if (automatic && (!this.enabledFor(parentId) || !this.hasWakeNote(parentId))) return false
    const text = this.reportText(parentId, {
      kind: 'wake',
      ...(pendingQuestions.length ? { pendingQuestions } : {}),
      notes: current,
      ...(working > 0 ? { working } : {}),
    })
    const input = this.reportInput([{ type: 'text', text, text_elements: [] }])
    if (beforeCompact) this.compactWakeInputs.set(input, parentId)
    let deferred = false
    const result = await link
      .request(
        'turn/start',
        { threadId: parentId, input },
        beforeCompact
          ? {
              beforeSend: () => {
                if (
                  !this.idleCompactBlock(parentId) &&
                  !this.active.has(parentId) &&
                  !this.autoWakeBlock(parentId) &&
                  this.hasWakeNote(parentId)
                )
                  return
                deferred = true
                throw new Error('回报优先投递前状态已改变')
              },
            }
          : undefined,
      )
      .catch((error: unknown) => {
        if (!deferred) throw error
        return null
      })
    if (deferred) return false
    mark('startAck')
    const turn = isObject(result) && isObject(result.turn) ? result.turn : null
    if (typeof turn?.id === 'string' && !this.active.has(parentId))
      this.active.set(parentId, turn.id)
    this.store.dropNotes(parentId, Math.max(...fresh.map((note) => note.seq)))
    this.notesChanged(parentId)
    this.host.log(`替会话 ${parentId}（${harness}）开了一个唤醒回合，带着 ${latest.length} 条回报`)
    return true
  }

  /**
   * 用户在排着的回报上点了“立即处理”（litch/thread/queuedNotes/deliver）：父会话在跑就插进去，停着就开一个唤醒回合，
   * 不看兄弟子会话、回报该不该唤醒、次数上限和上一回合的结局。算用户的动作，唤醒计数清零。
   * 返回怎么交出去的；队列空了、插不进去的是 none
   */
  async deliver(parentId: string): Promise<'steered' | 'woken' | 'none'> {
    const startedAt = Date.now()
    const started = performance.now()
    let last = started
    const stages: Record<string, number> = {}
    const mark = (stage: string) => {
      const now = performance.now()
      stages[stage] = Math.round(now - last)
      last = now
    }
    let outcome: 'steered' | 'woken' | 'none' = 'none'
    let ok = false
    const previous = this.checks.get(parentId) ?? Promise.resolve()
    const next = previous.then(async () => {
      mark('queue')
      if (this.store.notes(parentId).length === 0) return
      if (this.store.wakes(parentId) > 0) this.store.setWakes(parentId, 0)
      this.setCutShort(parentId, false)
      const active = this.active.has(parentId) || !(await this.idle(parentId))
      mark('idle')
      if (active) {
        await this.steerNotes(parentId)
        mark('steerAck')
        if (this.store.notes(parentId).length === 0) outcome = 'steered'
        return
      }
      const working = await this.working(parentId)
      mark('children')
      if (await this.startWake(parentId, working, false, mark)) outcome = 'woken'
    })
    const settled = next.catch(() => {})
    this.checks.set(parentId, settled)
    void settled.finally(() => {
      if (this.checks.get(parentId) === settled) this.checks.delete(parentId)
    })
    try {
      await next
      ok = true
      return outcome
    } finally {
      // 只记标识、阶段和耗时，不记回报正文、问题或引擎配置。
      this.host.log(
        `queuedNotes.deliver.timing ${JSON.stringify({
          startedAt,
          parentId,
          ok,
          outcome,
          totalMs: Math.round(performance.now() - started),
          stages,
        })}`,
      )
    }
  }

  /**
   * 会话停着没有。看到的通知和引擎说的都要是停着；引擎说停着、通知还记着在跑的，是漏了结束的通知
   * （设备进程的连接断过、重启过），以引擎为准。读不到的只看通知
   */
  async idle(threadId: string): Promise<boolean> {
    return (await this.idleBlock(threadId)) === null
  }

  private async idleBlock(threadId: string): Promise<string | null> {
    if (this.managers?.resets.held(threadId)) return 'managerReset'
    if (this.managers?.resets.refusal(threadId)) return 'readOnly'
    const before = this.active.get(threadId)
    const { thread } = await this.read(threadId, false).catch(() => ({ thread: null }))
    if (thread === null) return before !== undefined ? 'activeThreadReadFailed' : null
    if (busy(thread)) return 'activeTurn'
    if (before !== undefined && this.active.get(threadId) === before) this.active.delete(threadId)
    return this.active.has(threadId) ? 'turnStartedDuringRead' : null
  }
  async settleManagerQueue(threadId: string): Promise<void> {
    await this.checks.get(threadId)
  }

  /**
   * 一个条目开始或结束了（各条客户端连接的上游、设备进程自己的连接都会报）：别的 Litch 会话经 harness 自己的
   * 收件箱发来的消息（Claude 的 SendMessage，peerMessages 扩展：用户消息条目上的 litchPeer 是发送方，
   * 发送方那条工具条目上的是收件方）也算两边发过消息，之后可以互相用 litch_sessions.send
   */
  itemEvent(params: Record<string, unknown>): void {
    const threadId = typeof params.threadId === 'string' ? params.threadId : null
    const item = isObject(params.item) ? params.item : null
    const peer = isObject(item?.litchPeer) ? item.litchPeer : null
    if (threadId && typeof peer?.thread === 'string') this.store.addContact(threadId, peer.thread)
  }

  /**
   * 用户在这个会话里发的话（发起回合、回合里插话）@ 了别的会话（末尾的 <litch-session-mentions>）：算两边发过消息，
   * 之后这两个会话之间一直可以互相发（session-tools.mts 的 writable）
   */
  userMentioned(threadId: string, input: unknown): void {
    if (!Array.isArray(input)) return
    const ids = input.flatMap((item) =>
      isObject(item) && item.type === 'text' && typeof item.text === 'string'
        ? (parseSessionMentions(item.text)?.mentions.map((mention) => mention.threadId) ?? [])
        : [],
    )
    for (const id of ids) this.store.addContact(threadId, id)
  }

  /**
   * 客户端要给一个会话发起回合（turn/start）：这是用户的一句话。唤醒计数清零；有回报在排队的话，
   * 包成 kind=notes 的一段放在用户消息前面一起交给引擎，返回新的输入。没有要附的返回 null。
   */
  beforeUserTurn(threadId: string, input: unknown): unknown[] | null {
    this.userSpoke(threadId)
    if (this.store.wakes(threadId) > 0) this.store.setWakes(threadId, 0)
    this.setCutShort(threadId, false)
    return this.withNotes(threadId, input)
  }

  /** 上级明确发来消息，可以继续后台任务；它仍然是设备消息。 */
  beforeExplicitSessionMessage(threadId: string): void {
    this.setCutShort(threadId, false)
  }

  /** 计划重启的新回合延续原工作；清除中断屏障，不重置用户唤醒预算或重发收尾。 */
  restartContinuing(threadId: string): void {
    this.setCutShort(threadId, false)
    this.turnEndChecks.discard(threadId)
  }

  /** 设备回合带上排队回报，但不清零用户的唤醒预算。 */
  beforeDeviceTurn(threadId: string, input: unknown[]): unknown[] {
    // 冻结或历史线程先拒绝，不能先取走回报再让内部 turn/start 失败。
    this.managers?.resets.checkInternalInput('turn/start', { threadId })
    // 设备输入稍后会等压缩完成，这里不能把持久回报预先取出。
    if (this.idleCompacts.has(threadId)) return input
    return this.withNotes(threadId, input) ?? input
  }

  private withNotes(threadId: string, input: unknown): unknown[] | null {
    if (!this.enabledFor(threadId) || !Array.isArray(input)) return null
    const notes = this.store.notes(threadId)
    if (notes.length === 0) return null
    this.store.dropNotes(threadId, Math.max(...notes.map((note) => note.seq)))
    this.notesChanged(threadId)
    const current = latestPerSession(notes).flatMap((note) => this.pendingNote(note))
    if (current.length === 0) return null
    const event = this.reportText(threadId, {
      kind: 'notes',
      notes: current,
    })
    const at = input.findIndex((item) => isObject(item) && item.type === 'text')
    if (at < 0)
      return this.reportInput([{ type: 'text', text: event, text_elements: [] }, ...input])
    const first = input[at] as Record<string, unknown>
    const original = typeof first.text === 'string' ? first.text : ''
    // 用户的话前面多了一段，原来按字节位置标的元素（@ 提及等）跟着往后挪
    const shift = Buffer.byteLength(`${event}\n`)
    const elements = Array.isArray(first.text_elements)
      ? first.text_elements.map((element) => shifted(element, shift))
      : first.text_elements
    const merged = {
      ...first,
      text: `${event}\n${original}`,
      ...(elements === undefined ? {} : { text_elements: elements }),
    }
    return this.reportInput(input.map((item, index) => (index === at ? merged : item)))
  }

  // ---------- 会话对象、父子关系 ----------

  /**
   * 会话对象经过聚合面、发给声明了 sessionTree 的连接时：有父会话的挂上 litchLineage；
   * 记着建会话时带的动态工具的，挂上其中 litch_ 开头的命名空间（litchToolNamespaces）
   */
  decorate(thread: Record<string, unknown>, remoteChrome = false): void {
    if (typeof thread.id !== 'string') return
    delete thread.litchArchived
    if (this.host.index.archived(thread.id)) thread.litchArchived = true
    thread.litchIgnoredQuestions = this.store.ignoredQuestions(thread.id)
    thread.litchQuestionSettlements = this.store.questionSettlements(thread.id)
    thread.litchPendingRequests = this.pendingRequests(thread.id).filter(
      (request) => remoteChrome || !request.id.startsWith(REMOTE_CHROME_PENDING_PREFIX),
    )
    thread.litchDelegatedResponses = this.store.responses(thread.id)
    const lineage = this.lineage(thread.id)
    if (lineage) thread.litchLineage = lineage
    const queued = this.queuedNotes(thread.id)
    if (queued.length) thread.litchQueuedNotes = queued
    const tools = this.store.toolHeads(thread.id)
    if (tools) {
      thread.litchToolNamespaces = tools.flatMap((spec) =>
        spec.type === 'namespace' && spec.name.startsWith('litch_') ? [spec.name] : [],
      )
    }
  }

  /** 会话对外的 litchLineage。没有父会话（或者脱离了）是 null */
  lineage(threadId: string): SessionLineage | null {
    const row = this.store.parentOf(threadId)
    if (!row) return null
    return {
      parentThreadId: row.parentThreadId,
      kind: row.kind,
      origin: row.origin,
      title: row.title,
      wakeParent: row.wakeParent,
      reportParent: row.reportParent,
      createdAt: row.createdAt,
      ...(row.proposalId ? { proposalId: row.proposalId } : {}),
    }
  }

  /** 父子关系变了：告诉声明了 sessionTree 的连接 */
  lineageChanged(threadId: string): void {
    this.host.machineLineageChanged?.()
    this.suggestions.changed()
    for (const manager of this.managers?.store.managers() ?? []) this.managers?.changed(manager.id)
    this.announceLineage(threadId)
  }

  /** 一次关系提交只刷新机器清单一次；逐条送现有通知，旧客户端照常更新。 */
  publishLineages(threadIds: readonly string[]): void {
    if (!threadIds.length) return
    this.host.machineLineageChanged?.()
    for (const threadId of threadIds) this.announceLineage(threadId)
  }

  private announceLineage(threadId: string): void {
    this.host.announce(
      SESSION_TREE_NOTIFICATION.lineageUpdated,
      { threadId, lineage: this.lineage(threadId) },
      EXTENSION.sessionTree,
    )
  }

  /** 这个会话现在排着、还没交给模型的回报：每个子会话最新的一条，次序同交出去时 */
  queuedNotes(threadId: string): SessionQueuedNote[] {
    return latestPerSession(this.store.notes(threadId)).flatMap((note) =>
      this.pendingNote(note).map((safe) => ({ ...safe, at: note.at })),
    )
  }

  /** 回报队列变了：告诉声明了 sessionTree 的连接，父会话的对话区当场画出来 */
  private notesChanged(threadId: string): void {
    this.host.announce(
      SESSION_TREE_NOTIFICATION.queuedNotesUpdated,
      { threadId, notes: this.queuedNotes(threadId) },
      EXTENSION.sessionTree,
    )
  }

  /** 脱离成独立会话 */
  detach(threadId: string): void {
    if (!this.store.detach(threadId))
      throw new DeviceError('unknownThread', `会话 ${threadId} 不是谁的子会话`, { threadId })
    this.lineageChanged(threadId)
  }

  // ---------- 提案 ----------

  /** 正在开始的提案（用户点了“开始”、模型调了 accept）：同一个提案只起一个，撤回、不要要等它起完 */
  readonly accepting = new Map<string, Promise<{ threadId: string; harness: string }>>()

  propose(
    fields: Omit<
      SessionProposal,
      'id' | 'status' | 'createdAt' | 'expiresAt' | 'startedThreadId' | 'settledAt'
    >,
  ): SessionProposal {
    const createdAt = now()
    // 经理与任意层级工作线的卡片初值统一跟经理；用户之后在卡片上的选择另存，不在开始时覆盖。
    const manager = this.managers?.lines.managerFor(fields.threadId)
    const proposal = this.store.addProposal({
      ...fields,
      ...(manager
        ? { worktree: manager.dispatch.worktree, worktreeDefault: manager.dispatch.worktree }
        : {}),
      id: randomUUID(),
      createdAt,
      expiresAt: fields.offer
        ? createdAt + SESSION_TREE_LIMITS.proposalTtlSeconds
        : suggestionExpiry(createdAt, this.retentionDays),
    })
    this.proposalsChanged(fields.threadId, [proposal])
    if (!fields.offer) this.managers?.suggestionProposed(proposal)
    this.scheduleExpiry()
    return proposal
  }

  /**
   * 一个会话上的提案（先把到期的收掉）。缺省只给 pending 的、先提的在前；
   * includeSettled 时连了结的一起，新的在前，最多 proposalListMax 条
   */
  proposals(threadId: string, includeSettled = false): SessionProposal[] {
    this.expire()
    const proposals = includeSettled
      ? this.store.recent(threadId, SESSION_TREE_LIMITS.proposalListMax)
      : this.store.pending(threadId)
    return proposals.map((proposal) => this.proposalForClient(proposal))
  }

  /** 来源身份由经理登记决定，不信任调用参数，也不把工作线误当经理。 */
  proposalForClient(proposal: SessionProposal): SessionProposal {
    return {
      ...proposal,
      sourceIsManager: Boolean(
        this.managers?.store.forThread(proposal.threadId) ??
          this.managers?.store.historical(proposal.threadId),
      ),
    }
  }

  private requireProposalHere(proposal: SessionProposal): void {
    if (this.proposalForClient(proposal).sourceIsManager)
      throw new ProtocolError(
        -32602,
        '经理的建议不能在经理会话中执行，请选择“开始”创建工作线，或“忽略”。 Manager suggestions cannot run here; start a workline or dismiss the suggestion.',
      )
  }

  assertProposalHere(proposalId: string): void {
    const proposal = this.proposal(proposalId)
    if (proposal) this.requireProposalHere(proposal)
  }

  /** 拿一个提案（先把到期的收掉）。没有是 null */
  proposal(proposalId: string): SessionProposal | null {
    this.expire()
    const proposal = this.store.proposal(proposalId)
    return proposal ? this.proposalForClient(proposal) : null
  }

  /**
   * 拿一个状态是 status 的提案（缺省 pending；模型给 offer 卡补简报开始时是 chosen）。
   * 没有、状态不对（已经开始、不要了、撤回了、过期了……）都抛错
   */
  pendingProposal(proposalId: string, status: Status = 'pending'): SessionProposal {
    const proposal = this.proposal(proposalId)
    if (!proposal) throw new ProtocolError(-32602, `没有提案 ${proposalId}`)
    if (proposal.status !== status)
      throw new ProtocolError(-32602, `提案 ${proposalId} ${STATUS_WORD[proposal.status]}`)
    return proposal
  }

  /** 把提案从 from（缺省 pending）里的状态改成 status，通知声明过的连接。已经不在 from 里了返回 null */
  settleProposal(
    proposalId: string,
    status: Status,
    threadId: string | null,
    from: readonly Status[] = ['pending'],
  ): SessionProposal | null {
    if (!this.store.moveProposal(proposalId, from, status, threadId)) return null
    const settled = this.store.proposal(proposalId)
    if (settled) this.proposalsChanged(settled.threadId, [settled])
    return settled
  }

  /**
   * 普通提案卡上用户点了“在这里做”（litch/sessionProposal/here）：只收 pending 的，提案记 here，往父会话发一条用户消息
   *（lead 加标题，空一行再是任务原文，不带背景）。父会话闲着当场发，在跑就排到回合结束后（check 里先发它）；
   * 设备进程关掉时还没发出的丢掉，提案仍是 here。send 为 false（litch/sessionProposal/markHere）时只了结、
   * 不发，那句话交回给客户端自己排进输入队列。返回那句话
   */
  proposalHere(proposalId: string, lead?: string, send = true): string {
    this.assertProposalHere(proposalId)
    // markHere 的应答丢了（超时）客户端会再问一遍：已经由 markHere 了结的回同一句话
    const marked = send ? undefined : this.marked.get(proposalId)
    if (marked !== undefined) return marked
    if (this.accepting.has(proposalId))
      throw new ProtocolError(-32602, `提案 ${proposalId} 正在开始`)
    const proposal = this.pendingProposal(proposalId)
    if (!this.settleProposal(proposalId, 'here', null, ['pending']))
      throw new ProtocolError(-32602, `提案 ${proposalId} 已经了结了`)
    const text = `${lead ?? 'Do it here: '}${proposal.title}\n\n${proposal.prompt}`
    if (!send) {
      this.marked.set(proposalId, text)
      return text
    }
    this.heres.set(proposal.threadId, [...(this.heres.get(proposal.threadId) ?? []), text])
    this.check(proposal.threadId)
    return text
  }

  /**
   * 会话闲着、有“在这里做”在排队：发最早的那条，当作用户说的一句话（同客户端的 turn/start：攒着的回报放在前面，
   * 唤醒计数清零、没发的提醒作废；这个回合算用户发起的，能直接派子会话、会被提醒收尾）。发不出去的留着，下次再试
   */
  private async sendHere(threadId: string): Promise<void> {
    const text = this.heres.get(threadId)?.[0]
    if (text === undefined || this.closed) return
    if (!(await this.idle(threadId))) return
    const harness = await this.owner(threadId)
    await this.watch(harness, threadId)
    if (this.active.has(threadId) || this.heres.get(threadId)?.[0] !== text) return
    const said = [{ type: 'text', text, text_elements: [] }]
    const input = this.beforeUserTurn(threadId, said) ?? said
    const link = await this.link(harness)
    const result = await link.request('turn/start', { threadId, input })
    const queued = this.heres.get(threadId) ?? []
    queued.shift()
    if (queued.length === 0) this.heres.delete(threadId)
    const turn = isObject(result) && isObject(result.turn) ? result.turn : null
    if (typeof turn?.id === 'string') {
      if (!this.active.has(threadId)) this.active.set(threadId, turn.id)
      this.clientTurn(harness, turn.id)
    }
    this.host.log(`替会话 ${threadId}（${harness}）发了提案卡上点的“在这里做”`)
  }

  // ---------- offer 卡 ----------

  /**
   * 等一张刚落下的 offer 卡（offered）了结。signal 作废（回合结束、设备进程要关）时当作在这里做；
   * 设备进程在关的时候不再改库，重启时统一了结（构造函数）
   */
  waitOffer(proposal: SessionProposal, signal: AbortSignal): Promise<OfferOutcome> {
    return new Promise((resolve) => {
      const aborted = () => this.offerHere(proposal.id, 'ended')
      this.offers.set(proposal.id, {
        threadId: proposal.threadId,
        turnId: proposal.turnId ?? '',
        resolve: (outcome) => {
          signal.removeEventListener('abort', aborted)
          resolve(outcome)
        },
      })
      if (signal.aborted) aborted()
      else signal.addEventListener('abort', aborted, { once: true })
    })
  }

  /**
   * 用户在 offer 卡上选了（litch/sessionProposal/answer）：session 改成 chosen（等模型补简报），here 了结成 here，
   * 在等的那次调用拿到选择。不是 offer 卡、已经选过（或者别的原因了结了）的抛错
   */
  answerOffer(proposalId: string, choice: 'session' | 'here', worktree?: boolean): void {
    const proposal = this.proposal(proposalId)
    if (!proposal) throw new ProtocolError(-32602, `没有提案 ${proposalId}`)
    if (choice === 'here') this.requireProposalHere(proposal)
    if (!proposal.offer)
      throw new ProtocolError(-32602, `提案 ${proposalId} 不是“新会话 / 在这里做”的卡`)
    if (proposal.status !== 'offered')
      throw new ProtocolError(-32602, `提案 ${proposalId} ${STATUS_WORD[proposal.status]}`)
    const wait = this.offers.get(proposalId)
    if (!wait) {
      // 等它的那次调用已经不在了（按说不会：落卡和开始等是同一步）。当作在这里做了结，免得卡一直挂着
      this.settleProposal(proposalId, 'here', null, ['offered'])
      throw new ProtocolError(-32602, `提案 ${proposalId} 那次调用已经结束了`)
    }
    const status = choice === 'session' ? 'chosen' : 'here'
    // 卡上的工作树开关：模型补简报开起来时照它
    if (choice === 'session' && worktree !== undefined)
      this.store.setProposalWorktree(proposalId, worktree)
    if (!this.settleProposal(proposalId, status, null, ['offered']))
      throw new ProtocolError(-32602, `提案 ${proposalId} 已经了结了`)
    this.offers.delete(proposalId)
    wait.resolve({ choice, reason: 'answered' })
  }

  /**
   * 选了新会话的 offer 卡（chosen），模型补的简报要开到收不紧沙箱的 harness 上：不开，降成一张带简报的普通提案
   *（pending、带 widerSandbox，offer 仍为真），用户在卡上看过再决定开不开。已经不是 chosen 了（回合结束当作在这里做了）返回 null
   */
  holdOffer(
    proposalId: string,
    brief: Pick<
      SessionProposal,
      | 'title'
      | 'prompt'
      | 'background'
      | 'harness'
      | 'model'
      | 'effort'
      | 'cwd'
      | 'kind'
      | 'permission'
    > & { widerSandbox: string },
  ): SessionProposal | null {
    const expiresAt = now() + SESSION_TREE_LIMITS.proposalTtlSeconds
    if (!this.store.holdOffer(proposalId, { ...brief, expiresAt })) return null
    const held = this.store.proposal(proposalId)
    if (!held) return null
    this.proposalsChanged(held.threadId, [held])
    this.scheduleExpiry()
    return held
  }

  /** 一张在等的 offer 卡不等了：当作在这里做（还没选的才改库），在等的那次调用拿到 here */
  private offerHere(proposalId: string, reason: OfferOutcome['reason']): void {
    const wait = this.offers.get(proposalId)
    if (!wait) return
    this.offers.delete(proposalId)
    if (!this.closed) this.settleProposal(proposalId, 'here', null, ['offered'])
    wait.resolve({ choice: 'here', reason })
  }

  /** 用户在这个会话里又发了话（turn/start、turn/steer）：在等的 offer 卡当作在这里做 */
  userSpoke(threadId: string): void {
    this.turnEndChecks.discard(threadId)
    for (const [id, wait] of [...this.offers])
      if (wait.threadId === threadId) this.offerHere(id, 'spoke')
  }

  /**
   * 用户打断了这个会话的回合（客户端的 turn/interrupt）：在等的 offer 卡当作在这里做；
   * 是子会话、正在跑的话记下是用户停的
   */
  interrupted(threadId: string): void {
    this.turnEndChecks.discard(threadId)
    for (const [id, wait] of [...this.offers])
      if (wait.threadId === threadId) this.offerHere(id, 'interrupted')
    if (
      (this.store.parentOf(threadId) || this.managers?.store.forThread(threadId)) &&
      this.active.has(threadId)
    )
      this.userStops.set(threadId, 'interrupted')
  }

  /**
   * 子会话被归档了（客户端发的 thread/archive，或引擎的 thread/archived 通知）：用户不要它了。
   * 在跑的回合结束时的回报、已经排着的回报都不再唤醒父会话，注明已归档
   */
  archived(threadId: string): void {
    this.turnEndChecks.discard(threadId)
    const lineage = this.store.parentOf(threadId)
    if (!lineage || this.modelArchived.has(threadId)) return
    if (this.active.has(threadId)) this.userStops.set(threadId, 'archived')
    this.store.muteNotes(threadId, 'archived')
    this.notesChanged(lineage.parentThreadId)
  }

  /** 会话删掉了：它带的动态工具、记下的速度跟着删 */
  deleted(threadId: string): void {
    this.activeStatus.delete(threadId)
    this.setCutShort(threadId, false)
    this.turnEndChecks.discard(threadId)
    for (const proposal of this.store.pending(threadId))
      if (proposal.status === 'pending' && !proposal.offer)
        this.settleProposal(proposal.id, 'withdrawn', null)
    this.questions.clear(threadId)
    this.pending.ended(threadId)
    this.store.dropIgnoredQuestions(threadId)
    this.store.dropQuestionSettlements(threadId)
    this.store.dropResponses(threadId)
    this.store.dropDirectStarts(threadId)
    this.store.dropChildStart(threadId)
    this.store.dropIdleCompactTurns(threadId)
    this.store.dropTools(threadId)
    this.store.setSpeed(threadId, null)
    this.store.dropContacts(threadId)
    this.restricted?.forget(threadId)
    this.turnPolicies?.forgetThread(threadId)
  }

  /**
   * 一个回合结束了：这一回合里还在等用户选的 offer 卡当作在这里做；用户选了新会话、模型到回合结束都没补简报开起来的
   * （chosen，正在开始的除外）也当作在这里做
   */
  private offersEnded(threadId: string, turnId: string): void {
    for (const [id, wait] of [...this.offers])
      if (wait.threadId === threadId && wait.turnId === turnId) this.offerHere(id, 'ended')
    for (const proposal of this.store.pending(threadId))
      if (
        proposal.status === 'chosen' &&
        proposal.turnId === turnId &&
        !this.accepting.has(proposal.id)
      )
        this.settleProposal(proposal.id, 'here', null, ['chosen'])
  }

  /** 提案变了：带上这个会话现在全部 pending 的，和刚变的那几条 */
  proposalsChanged(threadId: string, changed: SessionProposal[]): void {
    this.managers?.proposalsChanged(threadId, changed)
    this.suggestions.changed()
    const manager = this.managers?.lines.managerFor(threadId)
    if (manager) this.managers?.changed(manager.id)
    this.host.announce(
      SESSION_TREE_NOTIFICATION.proposalChanged,
      {
        threadId,
        proposals: this.store.pending(threadId).map((proposal) => this.proposalForClient(proposal)),
        changed: changed.map((proposal) => this.proposalForClient(proposal)),
      },
      EXTENSION.sessionTree,
    )
  }

  /** 到期的提案收掉，按会话各通知一次 */
  private expire(): void {
    const touched = new Map<string, SessionProposal[]>()
    for (const proposal of this.store.expiring(now())) {
      if (!this.store.settleProposal(proposal.id, 'expired', null)) continue
      const settled = this.store.proposal(proposal.id) ?? proposal
      touched.set(proposal.threadId, [...(touched.get(proposal.threadId) ?? []), settled])
    }
    for (const [threadId, changed] of touched) this.proposalsChanged(threadId, changed)
  }

  private scheduleExpiry(): void {
    if (this.expiry) clearTimeout(this.expiry)
    this.expiry = null
    const at = this.store.nextExpiry()
    if (at === null || this.closed) return
    // 定时器最多等 24 天多一点，到期还远的先等一阵再看
    const ms = Math.min(Math.max(0, at * 1000 - Date.now()) + 50, 2_000_000_000)
    this.expiry = setTimeout(() => {
      this.expiry = null
      this.expire()
      this.scheduleExpiry()
    }, ms)
    this.expiry.unref()
  }

  // ---------- 客户端来去、收尾 ----------

  /**
   * 设备进程起来了：不等客户端连上，把在跑的子会话重新盯上、看停着的最后一回合报过没有，再查一遍排着的回报
   *（没人连着也唤醒）。引擎还在起的，隔一阵再试（rewatch）
   */
  started(): void {
    if (this.recovered || this.closed) return
    this.recovered = true
    for (const harness of new Set(this.store.children().map((child) => child.harness)))
      this.rewatch(harness, 0)
    this.checkAll()
  }

  /** 一条客户端连接握手完成：设备进程起来时没做成的重新盯子会话现在做，再查一遍排着的回报 */
  clientJoined(): void {
    if (!this.recovered) {
      this.recovered = true
      void this.recover()
    }
    this.checkAll()
  }

  /**
   * 设备进程重启过：上一次在跑的子会话重新订阅（不然收不到它们的回合结束），停着的看看最后一个回合报过没有。
   * 只看最近派的这些，旧的子会话早就报完了
   */
  private async recover(harness?: string): Promise<void> {
    if (this.closed) return
    const recent = this.store
      .children()
      .filter((child) => harness === undefined || child.harness === harness)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 50)
    const restore = async (child: (typeof recent)[number]) => {
      if (!this.recoveryBudget.begin(child.threadId)) return
      try {
        const { harness, thread } = await this.read(child.threadId, true, 1)
        if (this.closed) return
        if (busy(thread)) {
          await this.watch(harness, child.threadId)
          this.recoveryBudget.finish(child.threadId, true)
          return
        }
        const turns = Array.isArray(thread.turns) ? thread.turns : []
        const tail = turns.at(-1)
        const maintenance =
          isObject(tail) &&
          typeof tail.id === 'string' &&
          this.store.isIdleCompactTurn(child.threadId, tail.id)
        // 最近一轮若是维护，向前补读尚未回报的工作。压缩本身不推进回报游标。
        const earlier = maintenance ? (await this.read(child.threadId, true, 2)).thread.turns : null
        if (this.closed) return
        const work =
          maintenance && Array.isArray(earlier)
            ? earlier.findLast(
                (row) =>
                  isObject(row) &&
                  typeof row.id === 'string' &&
                  !this.store.isIdleCompactTurn(child.threadId, row.id),
              )
            : tail
        if (
          isObject(work) &&
          typeof work.id === 'string' &&
          work.status !== 'inProgress' &&
          (!maintenance || work.id !== this.store.parentOf(child.threadId)?.reportedTurn)
        )
          this.turnEvent(harness, 'turn/completed', { threadId: child.threadId, turn: work })
        this.recoveryBudget.finish(child.threadId, true)
      } catch (error) {
        if (this.closed) return
        const retry = this.recoveryBudget.finish(child.threadId, false)
        this.host.log(
          `重新盯子会话 ${child.threadId} 没成：${String(error)}${retry === null ? '；已达重试上限，停止自动恢复' : ''}`,
        )
        if (retry !== null)
          this.later(retry, () => {
            void this.recover(child.harness)
          })
      }
    }
    let next = 0
    await Promise.all(
      Array.from({ length: Math.min(4, recent.length) }, async () => {
        while (next < recent.length && !this.closed) {
          const child = recent[next++]
          if (child) await restore(child)
        }
      }),
    )
  }

  /**
   * 一条客户端连接断了：在跑的会话由设备进程的连接接着订阅（follow），这一回合里再调设备工具照样有执行方，
   * 不用等客户端回来。harnesses（在跑的那些）各留一条设备进程的连接：引擎自己开的回合（Claude 收到别的会话
   * 发来的消息）没人订阅时，引擎按 anyThread 把设备工具的调用交给它
   */
  clientLeft(harnesses: readonly string[]): void {
    for (const threadId of new Set([...this.active.keys(), ...this.activeStatus]))
      this.follow(threadId)
    for (const harness of harnesses)
      this.link(harness).catch((error: unknown) =>
        this.host.log(`留一条到 ${harness} 的连接没成：${String(error)}`),
      )
  }

  /** 到这个 harness 的连接断了：隔一阵重开、把它上面的子会话重新盯上。运行时一时起不来就再等等，几次之后放弃 */
  private rewatch(harness: string, attempt: number): void {
    if (
      this.closed ||
      this.rewatching.has(harness) ||
      attempt >= REWATCH_MS.length ||
      this.store.children().every((child) => child.harness !== harness)
    )
      return
    this.rewatching.add(harness)
    this.later(REWATCH_MS[attempt] as number, () => {
      this.rewatching.delete(harness)
      this.link(harness).then(
        () => this.recover(harness).then(() => this.checkAll()),
        () => this.rewatch(harness, attempt + 1),
      )
    })
  }

  close(): void {
    this.suggestions.close()
    this.closed = true
    this.activeStatus.clear()
    this.turnEndChecks.clear()
    this.wakeSkips.clear()
    if (this.expiry) clearTimeout(this.expiry)
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    for (const timer of this.releasing.values()) clearTimeout(timer)
    this.releasing.clear()
    for (const pending of this.links.values())
      void pending.then(
        (link) => link.close(),
        () => {},
      )
    this.links.clear()
  }

  private later(ms: number, work: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      if (!this.closed) work()
    }, ms)
    timer.unref()
    this.timers.add(timer)
  }
}

type Status = SessionProposal['status']

/** 提案状态不对时的说明（接在“提案 xxx ”后面） */
const STATUS_WORD: Record<Status, string> = {
  pending: '还在等用户点',
  offered: '还在等用户选新会话还是在这里做',
  chosen: '用户已经选了新会话、在等模型补简报',
  here: '已经当作在这里做了结了',
  started: '已经开始了',
  dismissed: '已经被用户拒绝了',
  withdrawn: '已经撤回了',
  expired: '已经过期了',
}

/** 会话对象上的状态说它有回合在跑（等着用户答请求也算在跑） */
function busy(thread: unknown): boolean {
  const status = isObject(thread) && isObject(thread.status) ? thread.status : null
  return status?.type === 'active'
}

/** 队列里的回报去掉库里才有的字段 */
/**
 * 同一个子会话排了几条回报（父会话忙着的时候它又跑了几回合）只交最新的一条：旧的失败、半截的结果已经过时，
 * 列在一起像是前后矛盾。次序按各子会话最新那条进队列的先后
 */
function latestPerSession<T extends SessionEventNote & { seq: number }>(notes: T[]): T[] {
  const latest = new Map<string, T>()
  for (const note of [...notes].sort((a, b) => a.seq - b.seq)) {
    latest.delete(note.threadId)
    latest.set(note.threadId, note)
  }
  return [...latest.values()]
}

function publicNote(note: SessionEventNote): SessionEventNote {
  return {
    threadId: note.threadId,
    title: note.title,
    status: note.status,
    excerpt: note.excerpt,
    ...(note.turnId ? { turnId: note.turnId } : {}),
    ...(note.truncated ? { truncated: true } : {}),
    ...(note.backgroundTasks ? { backgroundTasks: note.backgroundTasks } : {}),
    ...(note.error ? { error: note.error } : {}),
    ...(note.userStopped ? { userStopped: note.userStopped } : {}),
  }
}

/** 回合上的错误原文（turn.error.message）。没有是 null */
function turnError(turn: unknown): string | null {
  const error = isObject(turn) && isObject(turn.error) ? turn.error : null
  return typeof error?.message === 'string' && error.message.trim() ? error.message : null
}

/** 用户消息里标出来的一个元素（按 UTF-8 字节位置），整体往后挪 shift 个字节 */
function shifted(element: unknown, shift: number): unknown {
  if (!isObject(element) || !isObject(element.byteRange)) return element
  const range = element.byteRange
  const start = typeof range.start === 'number' ? range.start + shift : range.start
  const end = typeof range.end === 'number' ? range.end + shift : range.end
  return { ...element, byteRange: { ...range, start, end } }
}
