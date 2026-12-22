// RPC 注册的服务只接受所属平台、机器人和成员名单内的消息。
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, parse } from 'node:path'
import type { ImServiceConfig } from '../../protocol/src/restricted-rules.mjs'
import type { ImPlatform, RestrictedServiceDefinition } from './im-dual-mode.mjs'
import { parseRestrictedRules } from './restricted-session.mjs'
import { createTurnPrincipalPolicy } from './turn-principal-policy.mjs'

export function validRoot(cwd: string): boolean {
  try {
    return (
      isAbsolute(cwd) &&
      cwd !== parse(cwd).root &&
      realpathSync(cwd) === cwd &&
      statSync(cwd).isDirectory()
    )
  } catch {
    return false
  }
}

export function imService(
  platform: ImPlatform,
  botId: string,
  memberIds: string[],
  record: ImServiceConfig,
  generation: string,
): RestrictedServiceDefinition {
  const { serviceId, cwd, harness, enabled, model, effort } = record
  const members = new Set(memberIds)
  return {
    serviceId,
    cwd,
    harness,
    enabled,
    generation,
    requireExternalAuthorizer: record.requireExternalAuthorizer ?? false,
    ...parseRestrictedRules({ ...record, revision: undefined }),
    permission: record.permission ?? ':read-only',
    allowedTools: record.allowedTools ?? [],
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    available: () => validRoot(cwd),
    resolvePrincipalPolicy: ({ platform: source, botId: bot, senderId }) =>
      source === platform && bot === botId && members.has(senderId)
        ? createTurnPrincipalPolicy({
            serviceId,
            principalId: senderId,
            role: 'member',
            workspaceRoot: cwd,
            allowedApps: record.allowedApps ?? [],
            allowedDomains: record.allowedDomains ?? [],
            canUseControllerDevice: false,
          })
        : null,
  }
}
