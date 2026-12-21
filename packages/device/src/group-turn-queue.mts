// 群聊串行排队（Group Turn Queue）：
// - 同一群聊受限会话严格串行执行：A 正在执行回合时，B 的消息进入 FIFO 队列，严禁插话进入 A 的当前回合，
//   也严禁把 A、B 的消息合并为同一批次；
// - 每条入队记录保留原始消息 ID、已核验发起人、回复目标与去重键，重复投递不重复执行；
// - 出队开启新回合前必须重新核验发起人策略与目标服务状态，再注入该条消息发起人的 TurnPrincipalPolicy。

import { randomUUID } from 'node:crypto'
import {
  PrincipalPolicyError,
  type PrincipalReplyTarget,
  type TurnPrincipalPolicy,
} from './turn-principal-policy.mjs'

export interface RestrictedImAttachmentRef {
  readonly index: number
  readonly name: string
  readonly kind: string
  readonly size?: number
  readonly fileKey?: string
  readonly downloadCode?: string
}

export interface GroupTurnQueueItem {
  readonly id: string
  readonly groupKey: string
  readonly dedupeKey: string
  readonly messageId: string
  readonly senderId: string
  readonly senderName?: string
  readonly replyTarget: PrincipalReplyTarget
  readonly text: string
  readonly quote?: { readonly messageId?: string; readonly text: string }
  readonly attachments?: readonly RestrictedImAttachmentRef[]
  readonly receivedAt: number
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface GroupTurnEnqueueInput {
  groupKey: string
  dedupeKey: string
  messageId: string
  senderId: string
  senderName?: string
  replyTarget: PrincipalReplyTarget
  text: string
  quote?: { messageId?: string; text: string }
  attachments?: readonly RestrictedImAttachmentRef[]
  receivedAt?: number
  metadata?: Record<string, unknown>
}

export type GroupTurnEnqueueResult =
  | { readonly accepted: true; readonly item: GroupTurnQueueItem; readonly position: number }
  | { readonly accepted: false; readonly reason: 'duplicate' | 'closed' }

export type GroupTurnReverifyResult =
  | { readonly ok: true; readonly policy: TurnPrincipalPolicy }
  | { readonly ok: false; readonly code: string; readonly reason: string }

export interface GroupTurnExecutor {
  /** 出队前重新核验发起人策略与目标服务状态。 */
  reverify(item: GroupTurnQueueItem): Promise<GroupTurnReverifyResult> | GroupTurnReverifyResult
  /** 在已核验策略下执行单条消息的独立回合；必须等到该回合结束后再返回。 */
  execute(item: GroupTurnQueueItem, policy: TurnPrincipalPolicy): Promise<void>
  /** 出队复核不通过或执行失败时的通知钩子（例如回报明确原因，不静默改派）。 */
  onRejected?(
    item: GroupTurnQueueItem,
    failure: { code: string; reason: string },
  ): Promise<void> | void
}

interface GroupLane {
  active: { readonly item: GroupTurnQueueItem; readonly policy: TurnPrincipalPolicy } | null
  running: boolean
  pending: GroupTurnQueueItem[]
}

const DEFAULT_DEDUPE_LIMIT = 10_000

export class GroupTurnQueue {
  private readonly executor: GroupTurnExecutor
  private readonly lanes = new Map<string, GroupLane>()
  private readonly seen = new Set<string>()
  private readonly seenOrder: string[] = []
  private readonly dedupeLimit: number
  private readonly idleWaiters = new Map<string, Set<() => void>>()
  private closed = false

  constructor(executor: GroupTurnExecutor, options: { dedupeLimit?: number } = {}) {
    this.executor = executor
    this.dedupeLimit = options.dedupeLimit ?? DEFAULT_DEDUPE_LIMIT
  }

  /** 将一条群聊消息入队；按 dedupeKey 幂等去重，绝不合并不同消息或插话到进行中回合。 */
  enqueue(input: GroupTurnEnqueueInput): GroupTurnEnqueueResult {
    if (this.closed) return { accepted: false, reason: 'closed' }
    const dedupeKey = input.dedupeKey.trim()
    if (!dedupeKey || this.seen.has(dedupeKey)) {
      return { accepted: false, reason: 'duplicate' }
    }
    this.recordSeen(dedupeKey)
    const item: GroupTurnQueueItem = Object.freeze({
      id: `gtq_${randomUUID()}`,
      groupKey: input.groupKey,
      dedupeKey,
      messageId: input.messageId,
      senderId: input.senderId,
      ...(input.senderName ? { senderName: input.senderName } : {}),
      replyTarget: Object.freeze({ ...input.replyTarget }),
      text: input.text,
      ...(input.quote ? { quote: Object.freeze({ ...input.quote }) } : {}),
      ...(input.attachments?.length
        ? { attachments: Object.freeze(input.attachments.map((one) => Object.freeze({ ...one }))) }
        : {}),
      receivedAt: input.receivedAt ?? Date.now(),
      ...(input.metadata ? { metadata: Object.freeze({ ...input.metadata }) } : {}),
    })
    const lane = this.laneOf(input.groupKey)
    lane.pending.push(item)
    const position = (lane.running ? 1 : 0) + lane.pending.length
    if (!lane.running) void this.drain(input.groupKey, lane)
    return { accepted: true, item, position }
  }

  /** 当前正在执行的条目与策略（没有在跑时返回 null）。 */
  active(
    groupKey: string,
  ): { readonly item: GroupTurnQueueItem; readonly policy: TurnPrincipalPolicy } | null {
    return this.lanes.get(groupKey)?.active ?? null
  }

  /** 正在排队的条目快照（按 FIFO 顺序）。 */
  queued(groupKey: string): readonly GroupTurnQueueItem[] {
    return [...(this.lanes.get(groupKey)?.pending ?? [])]
  }

  /** 判断该群聊会话此刻是否已有回合在执行（供外层拦截插话 / turn/steer）。 */
  isBusy(groupKey: string): boolean {
    return this.lanes.get(groupKey)?.running === true
  }

  /** 等待某群聊（或全部群聊）队列排空，主要供测试与优雅退出使用。 */
  async drainIdle(groupKey?: string): Promise<void> {
    if (groupKey !== undefined) {
      const lane = this.lanes.get(groupKey)
      if (!lane || (!lane.running && lane.pending.length === 0)) return
      await new Promise<void>((resolve) => {
        const set = this.idleWaiters.get(groupKey) ?? new Set<() => void>()
        set.add(resolve)
        this.idleWaiters.set(groupKey, set)
      })
      return
    }
    while ([...this.lanes.values()].some((lane) => lane.running || lane.pending.length > 0)) {
      const busyKeys = [...this.lanes.entries()]
        .filter(([, lane]) => lane.running || lane.pending.length > 0)
        .map(([key]) => key)
      await Promise.all(busyKeys.map((key) => this.drainIdle(key)))
    }
  }

  /** 清空某群聊尚未出队的排队项（例如目标改派或取消准入时停止旧投递）。 */
  clearPending(groupKey: string): GroupTurnQueueItem[] {
    const lane = this.lanes.get(groupKey)
    if (!lane) return []
    const dropped = lane.pending.splice(0)
    if (!lane.running) this.notifyIdle(groupKey)
    return dropped
  }

  clearPendingByPrefix(prefix: string): GroupTurnQueueItem[] {
    return [...this.lanes.keys()]
      .filter((key) => key.startsWith(prefix))
      .flatMap((key) => this.clearPending(key))
  }

  close(): void {
    this.closed = true
    for (const [key, lane] of this.lanes) {
      lane.pending.length = 0
      if (!lane.running) this.notifyIdle(key)
    }
  }

  private laneOf(groupKey: string): GroupLane {
    let lane = this.lanes.get(groupKey)
    if (!lane) {
      lane = { active: null, running: false, pending: [] }
      this.lanes.set(groupKey, lane)
    }
    return lane
  }

  private recordSeen(dedupeKey: string): void {
    this.seen.add(dedupeKey)
    this.seenOrder.push(dedupeKey)
    while (this.seenOrder.length > this.dedupeLimit) {
      const oldest = this.seenOrder.shift()
      if (oldest) this.seen.delete(oldest)
    }
  }

  private async drain(groupKey: string, lane: GroupLane): Promise<void> {
    if (lane.running) return
    lane.running = true
    try {
      while (!this.closed && lane.pending.length > 0) {
        const next = lane.pending.shift()
        if (!next) break
        let verified: GroupTurnReverifyResult
        try {
          verified = await this.executor.reverify(next)
        } catch (error) {
          const code =
            error instanceof PrincipalPolicyError ? error.code : 'GROUP_TURN_REVERIFY_FAILED'
          const reason = error instanceof Error ? error.message : String(error)
          verified = { ok: false, code, reason }
        }
        if (!verified.ok) {
          await Promise.resolve(
            this.executor.onRejected?.(next, { code: verified.code, reason: verified.reason }),
          ).catch(() => {})
          continue
        }
        lane.active = Object.freeze({ item: next, policy: verified.policy })
        try {
          await this.executor.execute(next, verified.policy)
        } catch (error) {
          const code =
            error instanceof PrincipalPolicyError ? error.code : 'GROUP_TURN_EXECUTION_FAILED'
          const reason = error instanceof Error ? error.message : String(error)
          await Promise.resolve(this.executor.onRejected?.(next, { code, reason })).catch(() => {})
        } finally {
          lane.active = null
        }
      }
    } finally {
      lane.running = false
      lane.active = null
      if (lane.pending.length === 0) {
        this.lanes.delete(groupKey)
        this.notifyIdle(groupKey)
      } else if (!this.closed) {
        void this.drain(groupKey, lane)
      }
    }
  }

  private notifyIdle(groupKey: string): void {
    const waiters = this.idleWaiters.get(groupKey)
    if (!waiters) return
    this.idleWaiters.delete(groupKey)
    for (const resolve of waiters) resolve()
  }
}
