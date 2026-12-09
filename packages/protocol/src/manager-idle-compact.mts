/** 经理设备设置和引擎内部压缩入口共用的形状。 */
export const MANAGER_IDLE_COMPACT_EXTENSION = 'litchManagerIdleCompact'
export const IDLE_COMPACT_READ = 'litch/thread/idleCompact/read'
export const IDLE_COMPACT_TURN_PREFIX = 'codex-harness-adapter:'

export function isIdleCompactTurnId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^codex-harness-adapter:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      value,
    )
  )
}

export interface ManagerIdleCompactSettings {
  enabled: boolean
  idleMinutes: number
  contextPercent: number
}

/**
 * 引擎有带条件的压缩入口（idleCompact/read、thread/compact/start 带快照）的 harness。
 * 设置对所有经理开放；经理本身只在这些 harness 上压缩，子会话也只压这些 harness 的。
 */
export const IDLE_COMPACT_HARNESSES: readonly string[] = ['claude-code', 'pi', 'agy']
export const idleCompactSupports = (harness: string): boolean =>
  IDLE_COMPACT_HARNESSES.includes(harness)

export const DEFAULT_MANAGER_IDLE_COMPACT: ManagerIdleCompactSettings = {
  enabled: true,
  idleMinutes: 50,
  contextPercent: 70,
}

export const IDLE_COMPACT_MINUTES = { min: 5, max: 55 } as const
export const IDLE_COMPACT_PERCENT = { min: 1, max: 99 } as const

export function idleCompactInteger(
  value: unknown,
  range: { min: number; max: number },
): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= range.min &&
    value <= range.max
  )
}

/**
 * at 为毫秒；占用是百分比，after=null 表示引擎没报告压缩后用量。
 * afterEstimated：after 是压缩边界上的估计（只算摘要，不含工具定义、系统提示），不是实际请求的占用。
 */
export interface ManagerIdleCompactRecord {
  at: number
  before: number
  after: number | null
  afterEstimated?: true
}

export interface IdleCompactSnapshot {
  idle: boolean
  /** 独立的 /compact 不开始新的工作周期。 */
  lastTurnId: string | null
  /** 普通回合开始或结束（取较晚），Unix 毫秒。 */
  lastTurnActivityAt: number | null
  usageTurnId: string | null
  usedTokens: number | null
  windowTokens: number | null
  /** usedTokens 是压缩后的估计、之后还没有实际请求（Claude Code）；不报的引擎没有这种情况。 */
  usageEstimated?: boolean
}

export const managerInputMethod = (method: string) =>
  method === 'turn/start' ||
  method === 'turn/steer' ||
  method === 'thread/queue/add' ||
  method === 'thread/queue/start'
