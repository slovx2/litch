import type { EngineLink } from './engine-link.mjs'
import { isObject, UpstreamRpcError } from './wire.mjs'

/** 默认只读元数据；确需历史时按页消费，只有旧适配器明确缺少分页方法才保留整读。 */
export async function* historyPages(
  link: Pick<EngineLink, 'request'>,
  threadId: string,
  latest?: number,
  timeoutMs?: number,
): AsyncGenerator<Record<string, any>[]> {
  const seen = new Set<string>()
  let cursor: string | null = null
  let count = 0
  do {
    const page = await link.request(
      'thread/turns/list',
      {
        threadId,
        limit: latest === undefined ? 10 : Math.min(10, latest - count),
        sortDirection: 'desc',
        itemsView: 'full',
        ...(cursor === null ? {} : { cursor }),
      },
      timeoutMs === undefined ? undefined : { timeoutMs },
    )
    if (!isObject(page) || !Array.isArray(page.data)) throw new Error('历史分页应答缺少 data')
    const turns = page.data.filter(isObject)
    count += turns.length
    yield turns
    cursor = typeof page.nextCursor === 'string' ? page.nextCursor : null
    if (cursor !== null && seen.has(cursor)) throw new Error('历史分页游标重复，已停止读取')
    if (cursor !== null) seen.add(cursor)
  } while (cursor !== null && (latest === undefined || count < latest))
}

const lacksPages = (error: unknown) => error instanceof UpstreamRpcError && error.code === -32601

export async function sessionHistory(
  link: Pick<EngineLink, 'request' | 'native'>,
  threadId: string,
  includeTurns: boolean,
  latest?: number,
  timeoutMs?: number,
): Promise<Record<string, any>> {
  const result = await link.request(
    'thread/read',
    { threadId, includeTurns: false },
    timeoutMs === undefined ? undefined : { timeoutMs },
  )
  const thread = isObject(result) && isObject(result.thread) ? result.thread : null
  if (!thread) throw new Error(`没有给回会话 ${threadId}`)
  if (!includeTurns) return thread
  const turns: Record<string, unknown>[] = []
  let paged = false
  try {
    for await (const page of historyPages(link, threadId, latest, timeoutMs)) {
      paged = true
      turns.push(...page)
    }
  } catch (error) {
    // 旧对端明确没有分页方法才沿用整读；断线、坏页和超限不能触发更大的请求。
    if (link.native || paged || !lacksPages(error)) throw error
    const full = await link.request(
      'thread/read',
      { threadId, includeTurns: true },
      timeoutMs === undefined ? undefined : { timeoutMs },
    )
    if (!isObject(full?.thread)) throw new Error(`没有给回会话 ${threadId}`)
    if (latest === undefined) return full.thread
    return { ...full.thread, turns: (full.thread.turns ?? []).slice(-latest) }
  }
  return { ...thread, turns: turns.reverse() }
}

export interface HistoryWindow {
  thread: Record<string, any>
  /** 本窗口内按时间正序（旧 → 新）排列的回合 */
  turns: Record<string, any>[]
  /** 用于待答问题推导的最新一段回合（时间正序） */
  recentTurns: Record<string, any>[]
  hasMore: boolean
  nextCursor: string | null
  oldestTurnId: string | null
  totalTurns: number | null
  missingBeforeTurn?: boolean
}

/** 按需窗口读取回合：无 beforeTurn 时只拉最新 limit 轮；有 beforeTurn 时按页倒序定位后即停，不默认全量扫盘。 */
export async function sessionHistoryWindow(
  link: Pick<EngineLink, 'request' | 'native'>,
  threadId: string,
  limit: number,
  beforeTurn?: string,
  timeoutMs?: number,
): Promise<HistoryWindow> {
  const result = await link.request(
    'thread/read',
    { threadId, includeTurns: false },
    timeoutMs === undefined ? undefined : { timeoutMs },
  )
  const thread = isObject(result) && isObject(result.thread) ? result.thread : null
  if (!thread) throw new Error(`没有给回会话 ${threadId}`)
  const seen = new Set<string>()
  let cursor: string | null = null
  let paged = false
  let totalSeen = 0
  let reportedTotal: number | null = null
  let matched = beforeTurn === undefined
  let moreAvailable = false
  let exhausted = false
  const recentDesc: Record<string, any>[] = []
  const collectedDesc: Record<string, any>[] = []
  const recentCap = Math.max(limit, 10)
  try {
    let paging = true
    while (paging) {
      const remaining = beforeTurn === undefined ? limit + 1 - collectedDesc.length : 10
      const page = await link.request(
        'thread/turns/list',
        {
          threadId,
          limit: Math.min(10, Math.max(1, remaining)),
          sortDirection: 'desc',
          itemsView: 'full',
          ...(cursor === null ? {} : { cursor }),
        },
        timeoutMs === undefined ? undefined : { timeoutMs },
      )
      paged = true
      if (!isObject(page) || !Array.isArray(page.data)) throw new Error('历史分页应答缺少 data')
      if (typeof page.total === 'number' && Number.isInteger(page.total) && page.total >= 0)
        reportedTotal = page.total
      const turns = page.data.filter(isObject)
      cursor = typeof page.nextCursor === 'string' ? page.nextCursor : null
      if (cursor !== null && seen.has(cursor)) throw new Error('历史分页游标重复，已停止读取')
      if (cursor !== null) seen.add(cursor)
      for (const turn of turns) {
        totalSeen++
        if (recentDesc.length < recentCap) recentDesc.push(turn)
        if (!matched) {
          if (turn.id === beforeTurn) matched = true
          continue
        }
        if (collectedDesc.length < limit) collectedDesc.push(turn)
        else {
          moreAvailable = true
          break
        }
      }
      if (moreAvailable) paging = false
      else if (cursor === null) {
        exhausted = true
        paging = false
      } else if (matched && collectedDesc.length >= limit) {
        moreAvailable = true
        paging = false
      }
    }
  } catch (error) {
    if (link.native || paged || !lacksPages(error)) throw error
    const full = await link.request(
      'thread/read',
      { threadId, includeTurns: true },
      timeoutMs === undefined ? undefined : { timeoutMs },
    )
    if (!isObject(full?.thread)) throw new Error(`没有给回会话 ${threadId}`)
    const all: Record<string, any>[] = (
      Array.isArray(full.thread.turns) ? full.thread.turns : []
    ).filter(isObject)
    const recentTurns = all.slice(-recentCap)
    if (beforeTurn !== undefined) {
      const at = all.findIndex((turn) => turn.id === beforeTurn)
      if (at < 0)
        return {
          thread: full.thread,
          turns: [],
          recentTurns,
          hasMore: false,
          nextCursor: null,
          oldestTurnId: null,
          totalTurns: all.length,
          missingBeforeTurn: true,
        }
      const start = Math.max(0, at - limit)
      const slice = all.slice(start, at)
      const oldestTurnId = typeof slice[0]?.id === 'string' ? slice[0].id : null
      const hasMore = start > 0
      return {
        thread: full.thread,
        turns: slice,
        recentTurns,
        hasMore,
        nextCursor: hasMore ? oldestTurnId : null,
        oldestTurnId,
        totalTurns: all.length,
      }
    }
    const start = Math.max(0, all.length - limit)
    const slice = all.slice(start)
    const oldestTurnId = typeof slice[0]?.id === 'string' ? slice[0].id : null
    const hasMore = start > 0
    return {
      thread: full.thread,
      turns: slice,
      recentTurns,
      hasMore,
      nextCursor: hasMore ? oldestTurnId : null,
      oldestTurnId,
      totalTurns: all.length,
    }
  }
  const recentTurns = recentDesc.reverse()
  if (!matched)
    return {
      thread,
      turns: [],
      recentTurns,
      hasMore: false,
      nextCursor: null,
      oldestTurnId: null,
      totalTurns: reportedTotal ?? (exhausted ? totalSeen : null),
      missingBeforeTurn: true,
    }
  const turns = collectedDesc.reverse()
  const oldestTurnId = typeof turns[0]?.id === 'string' ? turns[0].id : null
  const hasMore = moreAvailable
  return {
    thread,
    turns,
    recentTurns,
    hasMore,
    nextCursor: hasMore ? oldestTurnId : null,
    oldestTurnId,
    totalTurns: reportedTotal ?? (exhausted ? totalSeen : null),
  }
}

/** 查一个确定回合时逐页找，找到就停，不在内存中攒整份历史。 */
export async function sessionTurn(
  link: Pick<EngineLink, 'request' | 'native'>,
  threadId: string,
  turnId: string,
) {
  let paged = false
  try {
    for await (const page of historyPages(link, threadId)) {
      paged = true
      const turn = page.find((entry) => entry.id === turnId)
      if (turn) return turn
    }
  } catch (error) {
    if (link.native || paged || !lacksPages(error)) throw error
    const thread = await sessionHistory(link, threadId, true)
    return (
      (Array.isArray(thread.turns) ? thread.turns : []).find((turn: any) => turn.id === turnId) ??
      null
    )
  }
  return null
}

/** 重连成功不代表坏会话已恢复；失败预算按会话保留，避免每次断链重置成第零次。 */
export class SessionRecoveryBudget {
  private readonly failures = new Map<string, { count: number; after: number }>()
  private readonly running = new Set<string>()
  private readonly delays: readonly number[]
  constructor(delays = [1000, 2000, 5000, 10_000, 30_000]) {
    this.delays = delays
  }
  begin(id: string, now = Date.now()): boolean {
    const state = this.failures.get(id)
    if (this.running.has(id) || (state && (state.count >= this.delays.length || now < state.after)))
      return false
    this.running.add(id)
    return true
  }
  finish(id: string, success: boolean, now = Date.now()): number | null {
    this.running.delete(id)
    if (success) {
      this.failures.delete(id)
      return null
    }
    const count = (this.failures.get(id)?.count ?? 0) + 1
    const delay = this.delays[count - 1] ?? 0
    this.failures.set(id, { count, after: now + delay })
    return count >= this.delays.length ? null : delay
  }
}
