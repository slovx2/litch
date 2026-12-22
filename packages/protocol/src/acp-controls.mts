import type { AgyAccount, AgyAccountGuard, AgyAccountSelection } from './agy-accounts.mjs'

/** 命令条目上的可选可读摘要字段（仅向声明 acpControls 的连接发送）。 */
export interface CommandExecutionSummaryField {
  litchSummary?: string
}

/** 从协议命令条目提取非空摘要；不存在或为空白返回 null。 */
export function commandExecutionSummary(item: unknown): string | null {
  const value = (item as CommandExecutionSummaryField | null | undefined)?.litchSummary
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

/** ACP 专用控制，不携带登录凭据。只能在声明 acpControls 的连接上使用。 */
export interface AcpAuthMethod {
  id: string
  name: string
  description: string | null
  type: string
  args?: string[]
}

export interface AcpAuthView {
  methods: AcpAuthMethod[]
  logout: boolean
  instruction: string | null
  /** agy 的只读会话查询验证鉴权；其他 agent 没有状态接口时保持 unknown。 */
  status?: 'signedIn' | 'signedOut' | 'unknown'
  /** agent 给出的可操作提示；只有经筛选的说明和网页链接。 */
  issue?: { kind: 'verificationRequired' | 'authenticationRequired'; text: string }
}

/** agy 无浏览器登录的第一步：设备侧进程已等待用户粘贴回调 URL 或授权码。 */
export interface AcpAuthLogin {
  attemptId: string
  url: string
  prompt: { id: 'authorizationCode'; title: string; secret: false }
}

export interface AcpControlsRequests {
  'litch/acp/accounts/list': {
    params: { harness: 'agy' }
    /** current：本设备所有 Litch Antigravity 订阅会话的生效账号；forceSelect：服务端支持 select 的 force 强切 */
    result: {
      accounts: AgyAccount[]
      subscription: boolean
      current: string
      forceSelect?: boolean
    }
  }
  'litch/acp/accounts/select': {
    params: AgyAccountGuard & {
      harness: 'agy'
      litchAgyAccountId: string
      /** 显式强切：仅 true 生效，必须绑定 expectedCurrent；先停止当前设备共享该账号的 agy 工作再切换。 */
      force?: boolean | undefined
    }
    result: { current: string }
  }
  'litch/acp/accounts/add': {
    params: { harness: 'agy'; label: string }
    result: { account: AgyAccount }
  }
  'litch/acp/accounts/rename': {
    params: { harness: 'agy'; litchAgyAccountId: string; label: string }
    result: { account: AgyAccount }
  }
  'litch/acp/accounts/delete': {
    params: AgyAccountGuard & { harness: 'agy'; litchAgyAccountId: string }
    result: { account: AgyAccount }
  }
  'litch/acp/auth/read': {
    params: AgyAccountSelection & { harness?: string }
    result: AcpAuthView
  }
  'litch/acp/auth/authenticate': {
    params: AgyAccountSelection & AgyAccountGuard & { harness?: string; methodId: string }
    result: { login?: AcpAuthLogin }
  }
  'litch/acp/auth/continue': {
    params: AgyAccountSelection & { harness?: string; attemptId: string; authorizationCode: string }
    result: Record<string, never>
  }
  'litch/acp/auth/cancel': {
    params: AgyAccountSelection & { harness?: string; attemptId: string }
    result: Record<string, never>
  }
  'litch/acp/auth/logout': {
    params: AgyAccountSelection & AgyAccountGuard & { harness?: string }
    result: Record<string, never>
  }
  'litch/acp/config/read': {
    params: { threadId: string }
    result: { configOptions: Record<string, unknown>[] }
  }
  'litch/acp/config/set': {
    params: { threadId: string; configId: string; value: string | boolean }
    result: { configOptions: Record<string, unknown>[] }
  }
}
