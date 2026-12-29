/** 官方 Antigravity ACP 保存的账号。ID 属于设备，显示名可改；从不包含凭据。 */
export const AGY_ACCOUNTS = 'litchAgyAccounts'
export const AGY_DEFAULT_ACCOUNT = 'default'
export const AGY_ACCOUNT_FIELD = 'litchAgyAccountId'
/** 设备需要核验订阅后端能力时才在 runtime/info 中显式请求启动 CLI。 */
export const AGY_PROBE_CAPABILITIES = 'litchProbeAgyCapabilities'
/** 只在尚未执行、尚未消费授权码时返回。发起界面等待空闲时可重试原请求。 */
export const AGY_ACCOUNT_BUSY = -32071
export interface AgyAccountGuard {
  expectedCurrent?: string | undefined
}
export const AGY_ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export function isAgyAccountId(value: unknown): value is string {
  return value === AGY_DEFAULT_ACCOUNT || (typeof value === 'string' && AGY_ACCOUNT_ID.test(value))
}

export type AgyAcpBackend = 'acp' | `acp:@${string}`

export function agyAccountOf(threadId: string): string | undefined {
  if (!threadId.startsWith('agy:acp:')) return undefined
  const rest = threadId.slice('agy:acp:'.length)
  if (!rest.startsWith('@')) return AGY_DEFAULT_ACCOUNT
  const id = rest.slice(1, rest.indexOf(':'))
  return AGY_ACCOUNT_ID.test(id) && rest.indexOf(':') < rest.length - 1 ? id : undefined
}

export function isAgyMode(value: unknown): value is string {
  return typeof value === 'string' && /^acp:mode:[a-zA-Z0-9_-]+$/.test(value)
}

export type AgyAccountState = 'ready' | 'signedOut' | 'mismatch' | 'unavailable' | 'deleted'
export interface AgyAccount {
  id: string
  label: string | null
  state: AgyAccountState
  identityVerified: boolean
  verificationRequired?: true
  /** 最近一次已确认的 Google 邮箱，可能缺。 */
  email?: string
  /** 旧独立目录保留的只读会话数，没有时不给。 */
  sessions?: number
}

export interface AgyAccountSelection {
  litchAgyAccountId?: string | undefined
}

export const AGY_ACCOUNT_HANDOVER = 'litch/session/agyAccountHandover'
export interface AgyAccountHandover {
  threadId: string
  litchAgyAccountId: string
  /** 用户确认过的正文；设备不自动附带旧会话或附件。 */
  summary: string
}
