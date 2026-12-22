import {
  DINGTALK_EXTENSION,
  DINGTALK_PUBLIC_READS,
  type DingTalkBotState,
  type DingTalkMethod,
  type DingTalkRequests,
  type DingTalkRoute,
  DINGTALK_METHOD as M,
} from '../../../protocol/src/dingtalk.mjs'
import {
  isDingTalkMethod,
  isDingTalkMethodParams,
} from '../../../protocol/src/dingtalk-validation.mjs'
import { ProtocolError } from '../../../shared/src/protocol-contract.mjs'
import { DeviceError } from '../wire.mjs'
import { type DeviceDingTalkService, dingTalkProblem } from './service.mjs'

function route({ botId, revision, target }: DingTalkBotState): { route: DingTalkRoute } {
  return { route: { botId, revision, target } }
}

export async function dingTalkRpc(
  host: DeviceDingTalkService,
  method: string,
  raw: unknown,
  { declared, admin }: { declared: boolean; admin: boolean },
): Promise<unknown> {
  if (!declared)
    throw new DeviceError('extensionRequired', `This method requires ${DINGTALK_EXTENSION}`)
  if (!isDingTalkMethod(method)) throw new ProtocolError(-32601, 'Unknown DingTalk method')
  if (!admin && !DINGTALK_PUBLIC_READS.has(method))
    throw new DeviceError('deviceAdminRequired', 'This operation requires a device administrator')
  const args = <K extends DingTalkMethod>(key: K): DingTalkRequests[K]['params'] => {
    const value = raw === undefined ? {} : raw
    if (!isDingTalkMethodParams(key, value)) return dingTalkProblem('dingtalk_invalid_input')
    return value
  }
  const read = (botId: string) => {
    if (!host.store.bot(botId)) return dingTalkProblem('dingtalk_not_configured')
    return host.botState(botId, admin)
  }
  const checked = <T extends { botId: string; expectedRevision: number }>(input: T): T => {
    host.checkRevision(input.botId, input.expectedRevision)
    return input
  }
  try {
    switch (method) {
      case M.state:
        args(method)
        return host.state(admin)
      case M.update:
        await host.update(args(method))
        return host.state(admin)
      case M.botList:
        args(method)
        return { admin, bots: host.botsState(admin) }
      case M.botGet:
        return { bot: read(args(method).botId) }
      case M.botConfigure:
        return { bot: await host.configureBot(args(method), 'rpc') }
      case M.botEnable: {
        const input = checked(args(method))
        return { bot: host.setBotEnabled(input.botId, input.enabled) }
      }
      case M.botRemove:
        host.removeBot(checked(args(method)).botId)
        return {}
      case M.memberSet: {
        const input = checked(args(method))
        return { bot: host.upsertBotMember(input.botId, input) }
      }
      case M.groupSet: {
        const input = checked(args(method))
        return { bot: host.upsertBotGroup(input.botId, input) }
      }
      case M.routeGet:
        return route(read(args(method).botId))
      case M.routeSet: {
        const { botId, target } = checked(args(method))
        if (target?.targetKind === 'restricted_service')
          host.services.get(botId, target.defaultServiceId)
        return route(host.setBotTarget(botId, target))
      }
      case M.routeGroupSet: {
        const { botId, groupId, serviceId } = checked(args(method))
        if (serviceId !== null) host.services.get(botId, serviceId)
        return route(host.setBotGroupRouteOverride(botId, groupId, serviceId))
      }
      case M.serviceList:
        return { services: host.services.list(args(method).botId) }
      case M.serviceRegister: {
        const { botId, service } = args(method)
        const saved = host.services.save(botId, service)
        host.changed()
        return { service: saved }
      }
      case M.serviceUpdate: {
        const { botId, service, expectedRevision } = args(method)
        const saved = host.services.save(botId, service, expectedRevision)
        host.changed()
        return { service: saved }
      }
      case M.serviceRemove: {
        const { botId, serviceId, expectedRevision } = args(method)
        host.services.remove(botId, serviceId, expectedRevision)
        host.changed()
        return {}
      }
      case M.testSend: {
        const { botId, operationId, userId } = args(method)
        return { receipt: await host.probes.send(botId, operationId, userId) }
      }
      case M.testGet: {
        const { botId, operationId } = args(method)
        return { receipt: host.probes.get(botId, operationId) }
      }
    }
  } catch (error) {
    if (error instanceof ProtocolError) throw error
    throw new ProtocolError(-32000, 'dingtalk_configuration_failed')
  }
}
