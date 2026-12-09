// 钉钉试点只配置一个设备应用。凭据为只写字段。
export const DINGTALK_EXTENSION = 'litchDingtalk'
export const DINGTALK_STATE = 'litch/dingtalk/state'
export const DINGTALK_UPDATE = 'litch/dingtalk/update'
export const DINGTALK_CHANGED = 'litch/dingtalk/changed'

export type DingTalkSpeech = 'approval' | 'free'
export interface DingTalkMember {
  userId: string
  name: string
}
export interface DingTalkGroup {
  id: string
  name: string
  mode: DingTalkSpeech
}
export type DingTalkConnection =
  | 'disabled'
  | 'connecting'
  | 'online'
  | 'offline'
  | 'authentication'
  | 'rateLimited'
export interface DingTalkState {
  admin: boolean
  configured: boolean
  enabled: boolean
  corpId: string
  managerId: string
  members: DingTalkMember[]
  groups: DingTalkGroup[]
  managers: { id: string; name: string }[]
  connection: DingTalkConnection
  connectedAt: number | null
  gaps: { from: number; to: number | null }[]
  limited: boolean
  pendingChecks: number
}
export type DingTalkUpdate =
  | {
      action: 'configure'
      appKey: string
      appSecret: string
      robotCode: string
      corpId: string
      managerId: string
    }
  | { action: 'enable'; enabled: boolean }
  | { action: 'member'; userId: string; name: string; remove?: boolean }
  | { action: 'group'; id: string; name: string; mode: DingTalkSpeech; remove?: boolean }

export interface DingTalkRequests {
  [DINGTALK_STATE]: { params: Record<string, never>; result: DingTalkState }
  [DINGTALK_UPDATE]: { params: DingTalkUpdate; result: DingTalkState }
}

export const dingTalkId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_=:+./$-]{1,256}$/.test(value)

export function isDingTalkUpdate(value: unknown): value is DingTalkUpdate {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const p = value as Record<string, unknown>
  const optionalRemove = p.remove === undefined || typeof p.remove === 'boolean'
  const name = typeof p.name === 'string' && p.name.trim().length > 0 && p.name.length <= 120
  const fields = (...keys: string[]) => Object.keys(p).every((key) => keys.includes(key))
  switch (p.action) {
    case 'configure':
      return (
        fields('action', 'appKey', 'appSecret', 'robotCode', 'corpId', 'managerId') &&
        dingTalkId(p.appKey) &&
        dingTalkId(p.robotCode) &&
        dingTalkId(p.corpId) &&
        dingTalkId(p.managerId) &&
        typeof p.appSecret === 'string' &&
        /^[!-~]{1,512}$/.test(p.appSecret)
      )
    case 'enable':
      return fields('action', 'enabled') && typeof p.enabled === 'boolean'
    case 'member':
      return (
        fields('action', 'userId', 'name', 'remove') &&
        dingTalkId(p.userId) &&
        !p.userId.startsWith('$:') &&
        name &&
        optionalRemove
      )
    case 'group':
      return (
        fields('action', 'id', 'name', 'mode', 'remove') &&
        dingTalkId(p.id) &&
        name &&
        optionalRemove &&
        (p.mode === 'approval' || p.mode === 'free')
      )
    default:
      return false
  }
}
