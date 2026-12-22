// 多机器人管理；旧版 state/update 仍提供单机器人视图。凭据仅写入。
import type { ImServiceConfig } from './restricted-rules.mjs'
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
      ownerPrincipalId?: string
      allowOthersConfirmed?: boolean
    }
  | { action: 'enable'; enabled: boolean }
  | { action: 'member'; userId: string; name: string; remove?: boolean }
  | { action: 'group'; id: string; name: string; mode: DingTalkSpeech; remove?: boolean }

export const DINGTALK_METHOD = {
  state: DINGTALK_STATE,
  update: DINGTALK_UPDATE,
  botList: 'litch/dingtalk/bot/list',
  botGet: 'litch/dingtalk/bot/get',
  botConfigure: 'litch/dingtalk/bot/configure',
  botEnable: 'litch/dingtalk/bot/enable',
  botRemove: 'litch/dingtalk/bot/remove',
  memberSet: 'litch/dingtalk/member/set',
  groupSet: 'litch/dingtalk/group/set',
  routeGet: 'litch/dingtalk/route/get',
  routeSet: 'litch/dingtalk/route/set',
  routeGroupSet: 'litch/dingtalk/route/group/set',
  serviceList: 'litch/dingtalk/service/list',
  serviceRegister: 'litch/dingtalk/service/register',
  serviceUpdate: 'litch/dingtalk/service/update',
  serviceRemove: 'litch/dingtalk/service/remove',
  testSend: 'litch/dingtalk/test/send',
  testGet: 'litch/dingtalk/test/get',
} as const

export type DingTalkMethod = (typeof DINGTALK_METHOD)[keyof typeof DINGTALK_METHOD]
export const DINGTALK_PUBLIC_READS: ReadonlySet<DingTalkMethod> = new Set([
  DINGTALK_STATE,
  DINGTALK_METHOD.botList,
  DINGTALK_METHOD.botGet,
])

type ManagerTarget = {
  targetKind: 'manager'
  managerId: string
  ownerPrincipalId: string
  allowOthersConfirmed?: boolean
}
type RestrictedTarget = { targetKind: 'restricted_service'; defaultServiceId: string }
export type DingTalkRouteInput = ManagerTarget | RestrictedTarget | null
export type DingTalkRouteTarget =
  | {
      targetKind: 'manager'
      managerId: string
      ownerPrincipalId?: string
      allowOthersConfirmed: boolean
    }
  | (RestrictedTarget & { groupRouteOverrides?: Readonly<Record<string, string>> })
export interface DingTalkRoute {
  botId: string
  revision: number
  target: DingTalkRouteTarget | null
}
export interface DingTalkBotState extends DingTalkState, DingTalkRoute {
  name?: string
}
export interface DingTalkBotConfigureInput {
  botId: string
  name?: string
  appKey: string
  appSecret: string
  robotCode: string
  corpId: string
  enabled?: boolean
  target: DingTalkRouteInput
  /** 新建时省略，覆盖既有配置必须提供当前版本。 */
  expectedRevision?: number
}
export interface DingTalkServiceConfig extends ImServiceConfig {
  memberStaffIds: string[]
}
export interface DingTalkService extends DingTalkServiceConfig {
  botId: string
  revision: number
}
export interface DingTalkTestReceipt {
  botId: string
  operationId: string
  userId: string
  status: 'sending' | 'sent' | 'unknown' | 'failed'
  processQueryKey?: string
  sentAt?: number
  reply?: { messageId: string; receivedAt: number }
}
type BotRef = { botId: string }
type Versioned = BotRef & { expectedRevision: number }
type Probe = BotRef & { operationId: string }
type Empty = Record<string, never>
type Request<P, R> = { params: P; result: R }
type BotResult = { bot: DingTalkBotState }
type RouteResult = { route: DingTalkRoute }
export interface DingTalkRequests {
  [DINGTALK_METHOD.botList]: Request<Empty, { bots: DingTalkBotState[]; admin: boolean }>
  [DINGTALK_METHOD.botGet]: Request<BotRef, BotResult>
  [DINGTALK_METHOD.botConfigure]: Request<DingTalkBotConfigureInput, BotResult>
  [DINGTALK_METHOD.botEnable]: Request<Versioned & { enabled: boolean }, BotResult>
  [DINGTALK_METHOD.botRemove]: Request<Versioned, Empty>
  [DINGTALK_METHOD.memberSet]: Request<Versioned & DingTalkMember & { remove?: boolean }, BotResult>
  [DINGTALK_METHOD.groupSet]: Request<Versioned & DingTalkGroup & { remove?: boolean }, BotResult>
  [DINGTALK_METHOD.routeGet]: Request<BotRef, RouteResult>
  [DINGTALK_METHOD.routeSet]: Request<Versioned & { target: DingTalkRouteInput }, RouteResult>
  [DINGTALK_METHOD.routeGroupSet]: Request<
    Versioned & { groupId: string; serviceId: string | null },
    RouteResult
  >
  [DINGTALK_METHOD.serviceList]: Request<BotRef, { services: DingTalkService[] }>
  [DINGTALK_METHOD.serviceRegister]: Request<
    BotRef & { service: DingTalkServiceConfig },
    { service: DingTalkService }
  >
  [DINGTALK_METHOD.serviceUpdate]: Request<
    Versioned & { service: DingTalkServiceConfig },
    { service: DingTalkService }
  >
  [DINGTALK_METHOD.serviceRemove]: Request<Versioned & { serviceId: string }, Empty>
  [DINGTALK_METHOD.testSend]: Request<Probe & { userId: string }, { receipt: DingTalkTestReceipt }>
  [DINGTALK_METHOD.testGet]: Request<Probe, { receipt: DingTalkTestReceipt }>
  [DINGTALK_STATE]: { params: Record<string, never>; result: DingTalkState }
  [DINGTALK_UPDATE]: { params: DingTalkUpdate; result: DingTalkState }
}

export const dingTalkId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_=:+./$-]{1,256}$/.test(value)

export const dingTalkUserId = (value: unknown): value is string =>
  dingTalkId(value) && !value.startsWith('$:')

export function isDingTalkUpdate(value: unknown): value is DingTalkUpdate {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const p = value as Record<string, unknown>
  const optionalRemove = p.remove === undefined || typeof p.remove === 'boolean'
  const name = typeof p.name === 'string' && p.name.trim().length > 0 && p.name.length <= 120
  const fields = (...keys: string[]) => Object.keys(p).every((key) => keys.includes(key))
  switch (p.action) {
    case 'configure':
      return (
        fields(
          'action',
          'appKey',
          'appSecret',
          'robotCode',
          'corpId',
          'managerId',
          'ownerPrincipalId',
          'allowOthersConfirmed',
        ) &&
        (p.ownerPrincipalId === undefined
          ? p.allowOthersConfirmed === undefined
          : dingTalkUserId(p.ownerPrincipalId)) &&
        (p.allowOthersConfirmed === undefined || typeof p.allowOthersConfirmed === 'boolean') &&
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
