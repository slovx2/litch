import { bool, list, obj, pattern, str } from './im-validation.mjs'

export const RESTRICTED_AUTHORIZER_EXTENSION = 'restrictedAuthorizer'
export const RESTRICTED_AUTHORIZER_METHOD = {
  register: 'litch/restricted/authorizer/register',
  unregister: 'litch/restricted/authorizer/unregister',
  authorizeTurn: 'litch/restricted/authorizeTurn',
} as const

export interface EnterpriseSender {
  readonly tenantKey?: string
  readonly senderOpenId?: string
  readonly senderUnionId?: string
  readonly senderUserId?: string
  readonly corpId?: string
  readonly unionId?: string
  readonly staffId?: string
}

export interface TurnAuthorizationRequest extends EnterpriseSender {
  readonly platform: 'feishu' | 'dingtalk'
  readonly botId: string
  readonly serviceId: string
  readonly chatId: string
  readonly chatKind: 'p2p' | 'group'
  readonly senderOpenId: string
}

export interface TurnAuthorization {
  readonly allowed: boolean
  readonly denialMessage?: string
  readonly rules?: string
  readonly revision?: string | number
  readonly skillDirs?: readonly string[]
}

type Empty = Record<string, never>
export interface RestrictedAuthorizerRequests {
  [RESTRICTED_AUTHORIZER_METHOD.register]: { params: Empty; result: Empty }
  [RESTRICTED_AUTHORIZER_METHOD.unregister]: { params: Empty; result: Empty }
}
export interface RestrictedAuthorizerServerRequests {
  [RESTRICTED_AUTHORIZER_METHOD.authorizeTurn]: {
    params: TurnAuthorizationRequest
    result: TurnAuthorization
  }
}

const empty = obj()
export function isRestrictedAuthorizerParams(value: unknown): value is Empty {
  return empty(value)
}

const id = pattern(/\S/)
const request = obj(
  {
    platform: (v) => v === 'feishu' || v === 'dingtalk',
    botId: id,
    serviceId: id,
    chatId: id,
    senderOpenId: id,
    chatKind: (v) => v === 'p2p' || v === 'group',
  },
  { tenantKey: id, senderUnionId: id, senderUserId: id, corpId: id, unionId: id, staffId: id },
)
export function isTurnAuthorizationRequest(value: unknown): value is TurnAuthorizationRequest {
  return request(value)
}

// 线上只校验路径形状；设备还要按本机文件系统校验真实目录及其边界。
const absoluteDir = pattern(/^(?!.*[\\/]\.\.(?:[\\/]|$))(?:\/|[A-Za-z]:[\\/])[^\x00-\x1f]*$/)
const result = obj(
  { allowed: bool },
  {
    denialMessage: str(4000, 0),
    rules: str(65536, 0),
    revision: (v) => typeof v === 'string' || Number.isFinite(v),
    skillDirs: list((v) => str(4096)(v) && absoluteDir(v), 32),
  },
)
export function isTurnAuthorization(value: unknown): value is TurnAuthorization {
  return result(value)
}
