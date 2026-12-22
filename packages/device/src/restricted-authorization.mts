import type { RestrictedIncomingMessage, RestrictedServiceDefinition } from './im-dual-mode.mjs'
import { parseRestrictedRules, type RestrictedRules } from './restricted-session.mjs'

export interface EnterpriseSender {
  readonly tenantKey?: string
  readonly senderOpenId?: string
  readonly senderUnionId?: string
  readonly senderUserId?: string
  readonly corpId?: string
  readonly unionId?: string
  readonly staffId?: string
}

export type TurnAuthorizationRequest = EnterpriseSender &
  Pick<RestrictedIncomingMessage, 'platform' | 'botId' | 'serviceId' | 'chatId' | 'chatKind'> & {
    readonly senderOpenId: string
  }

export interface TurnAuthorization extends Omit<RestrictedRules, 'isolateUserSkills'> {
  readonly allowed: boolean
  readonly denialMessage?: string
}

export type AuthorizeTurn = (
  request: TurnAuthorizationRequest,
  signal: AbortSignal,
) => Promise<TurnAuthorization>

const denied = (reason: string) => ({ ok: false as const, code: 'IM_TURN_DENIED', reason })

// 每次出队重新核验，绝不从同群上一条消息继承授权或动态覆盖。超时即使回调忽略取消也会结束等待。
export async function authorizeRestrictedTurn(
  incoming: RestrictedIncomingMessage,
  service: RestrictedServiceDefinition,
  deviceHook?: AuthorizeTurn,
) {
  const {
    platform,
    botId,
    serviceId,
    chatId,
    chatKind,
    tenantKey,
    senderUnionId,
    senderUserId,
    corpId,
    unionId,
    staffId,
  } = incoming
  const request: TurnAuthorizationRequest = Object.freeze({
    platform,
    botId,
    serviceId,
    chatId,
    chatKind,
    senderOpenId: incoming.senderId,
    ...(tenantKey ? { tenantKey } : {}),
    ...(senderUnionId || unionId ? { senderUnionId: senderUnionId || unionId } : {}),
    ...(senderUserId || staffId ? { senderUserId: senderUserId || staffId } : {}),
    ...(corpId ? { corpId } : {}),
    ...(unionId ? { unionId } : {}),
    ...(staffId ? { staffId } : {}),
  })
  try {
    if (
      (incoming.senderOpenId !== undefined && incoming.senderOpenId !== incoming.senderId) ||
      (staffId !== undefined && staffId !== incoming.senderId)
    )
      return denied('发起人身份不一致，本条消息未办理。')
    let rules = parseRestrictedRules({ ...service })
    const revisions: (string | number | undefined)[] = []
    for (const hook of new Set([deviceHook, service.authorizeTurn])) {
      if (hook === undefined) continue
      const controller = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('timeout'))
            controller.abort()
          }, service.authorizeTimeoutMs ?? 5000)
        })
        const result = await Promise.race([timeout, hook(request, controller.signal)])
        if (result?.allowed !== true)
          return denied(
            typeof result?.denialMessage === 'string' && result.denialMessage.trim()
              ? result.denialMessage.trim().slice(0, 4000)
              : '你暂无权限使用此服务，本条消息未办理。',
          )
        const overlay = parseRestrictedRules({
          cwd: service.cwd,
          rules: result.rules,
          revision: result.revision,
          skillDirs: result.skillDirs,
        })
        rules = { ...rules, ...overlay }
        revisions.push(overlay.revision)
      } finally {
        clearTimeout(timer)
      }
    }
    if (revisions.length > 1) rules = { ...rules, revision: JSON.stringify(revisions) }
    return { ok: true as const, rules }
  } catch {
    return denied('暂时无法核验权限，本条消息未办理，请稍后重试。')
  }
}
