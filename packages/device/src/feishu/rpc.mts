// litch/feishu/* 方法：校验声明、管理员权限和参数形状，再交给 DeviceFeishuService。
import {
  FEISHU_EXTENSION,
  FEISHU_PUBLIC_READS,
  type FeishuMethod,
  type FeishuRequests,
  FEISHU_METHOD as M,
} from '../../../protocol/src/feishu.mjs'
import { isFeishuMethod, isFeishuMethodParams } from '../../../protocol/src/feishu-validation.mjs'
import { ProtocolError } from '../../../shared/src/protocol-contract.mjs'
import { DeviceError } from '../wire.mjs'
import type { DeviceFeishuService } from './service.mjs'

export class DeviceFeishuRpc {
  private readonly service: DeviceFeishuService
  constructor(service: DeviceFeishuService) {
    this.service = service
  }

  async call(
    method: string,
    raw: unknown,
    access: { declared: boolean; admin: boolean },
  ): Promise<unknown> {
    if (!access.declared)
      throw new DeviceError('extensionRequired', `${method} requires ${FEISHU_EXTENSION}`, {
        method,
        required: [FEISHU_EXTENSION],
      })
    if (!isFeishuMethod(method)) throw new ProtocolError(-32601, 'Unknown Feishu method')
    if (!access.admin && !FEISHU_PUBLIC_READS.has(method))
      throw new DeviceError('deviceAdminRequired', 'This operation requires a device administrator')
    const args = <K extends FeishuMethod>(type: K): FeishuRequests[K]['params'] => {
      const params = raw === undefined ? {} : raw
      if (!isFeishuMethodParams(type, params))
        throw new ProtocolError(-32602, 'Invalid Feishu request parameters')
      return params
    }
    const service = this.service
    if (!(await service.available()))
      throw new ProtocolError(-32000, 'external_private_acl_unavailable')
    switch (method) {
      case M.routeGet:
        return { route: service.route(args(method).appId) }
      case M.routeSet: {
        const { appId, expectedRevision, target, hostBrand } = args(method)
        if (target?.targetKind === 'restricted_service')
          service.services.get(appId, target.defaultServiceId)
        service.setTarget(appId, expectedRevision, target, false, hostBrand)
        return { route: service.route(appId) }
      }
      case M.routeGroupSet: {
        const { appId, expectedRevision, chatId, serviceId } = args(method)
        if (serviceId !== null) service.services.get(appId, serviceId)
        service.setGroupRouteOverride(appId, expectedRevision, chatId, serviceId)
        return { route: service.route(appId) }
      }
      case M.serviceList:
        return { services: service.services.list(args(method).appId) }
      case M.serviceRegister: {
        const input = args(method)
        return { service: service.services.save(input.appId, input.service) }
      }
      case M.serviceUpdate: {
        const input = args(method)
        return {
          service: service.services.save(input.appId, input.service, input.expectedRevision),
        }
      }
      case M.serviceRemove: {
        const input = args(method)
        service.services.remove(input.appId, input.serviceId, input.expectedRevision)
        return {}
      }
      case M.testSend: {
        const { appId, operationId, openId } = args(method)
        return { receipt: await service.probes.send(appId, operationId, openId) }
      }
      case M.testGet: {
        const { appId, operationId } = args(method)
        return { receipt: service.probes.get(appId, operationId) }
      }
      case M.appList:
        args(method)
        return { apps: service.apps(), admin: access.admin, supportsPairingCopy: true }
      case M.appGet:
        return { app: service.app(args(method).appId) }
      case M.appRegisterBegin: {
        const input = args(method)
        return {
          registration: await service.registerBegin(input.name, input.operationId, input.hostBrand),
        }
      }
      case M.appRegisterGet:
        return { registration: service.registerGet(args(method).registrationId) }
      case M.appRegisterCancel:
        return { registration: service.registerCancel(args(method).registrationId) }
      case M.appConfigure: {
        const input = args(method)
        return {
          app: await service.configure(
            input.appId,
            input.appSecret,
            input.operationId,
            input.hostBrand,
          ),
        }
      }
      case M.appRotate: {
        const input = args(method)
        return {
          app: await service.rotate(
            input.appId,
            input.appSecret,
            input.expectedGeneration,
            input.operationId,
          ),
        }
      }
      case M.appUpdate:
        return { app: service.update(args(method)) }
      case M.appRemove: {
        const input = args(method)
        service.remove(input.appId, input.expectedRevision)
        return {}
      }
      case M.appCheck:
        return { app: await service.check(args(method).appId) }
      case M.appUpgrade: {
        const input = args(method)
        return { app: await service.upgrade(input.appId, input.operationId) }
      }
      case M.chatList: {
        const input = args(method)
        service.app(input.appId)
        return await service.chats.list(input.appId, input.refresh === true)
      }
      case M.chatGet: {
        const input = args(method)
        return { chat: service.chats.get(input.appId, input.chatId) }
      }
      case M.chatMembers: {
        const input = args(method)
        return await service.chats.memberList(input.appId, input.chatId, input.refresh === true)
      }
      case M.chatAccess:
        return { chat: await service.chats.access(args(method)) }
      case M.chatUpdate:
        return { chat: await service.chats.update(args(method)) }
      case M.chatUnaccess: {
        const input = args(method)
        return {
          chat: service.chats.unaccess(
            input.appId,
            input.chatId,
            input.expectedRevision,
            input.deleteRecords,
          ),
        }
      }
      case M.chatBackfill: {
        const input = args(method)
        service.records.backfill(input.appId, input.chatId, input.start, input.end)
        return { chat: service.chats.get(input.appId, input.chatId) }
      }
      case M.inboxList: {
        const input = args(method)
        return service.inboxPage(
          input.managerId,
          input.statuses ?? ['queued', 'notified', 'processed'],
          input.limit ?? 50,
          input.before,
        )
      }
      case M.inboxGet: {
        const entry = service.inbox.entry(args(method).inboxId) ?? fail('feishu_inbox_not_found')
        return { entry, message: service.inboxMessage(entry) }
      }
      case M.outboxList: {
        const input = args(method)
        return service.outboxPage(input.appId, input.states, input.limit ?? 50, input.before)
      }
      case M.outboxCancel: {
        const input = args(method)
        return { entry: service.outboxCancel(input.appId, input.operationId) }
      }
      case M.grantList:
        return { grants: service.grantList(args(method).appId) }
      case M.grantInvite: {
        const input = args(method)
        return { grant: await service.grantInvite(input.appId, input.openId, input.operationId) }
      }
      case M.grantRevoke: {
        const input = args(method)
        return { grant: service.grantRevoke(input.appId, input.openId) }
      }
      case M.bindingList:
        return { bindings: service.bindingList(args(method).appId) }
      case M.bindingLookup: {
        const input = args(method)
        return { pairing: service.bindingLookup(input.appId, input.code) }
      }
      case M.bindingApprove: {
        const input = args(method)
        return { binding: await service.bindingApprove(input.appId, input.code, input.hostBrand) }
      }
      case M.bindingRevoke: {
        const input = args(method)
        return {
          binding: service.bindingRevoke(input.appId, input.openId, input.expectedRevision),
        }
      }
      case M.bindingUpdate: {
        const input = args(method)
        return {
          binding: service.bindingUpdate(input.appId, input.openId, input.expectedRevision, {
            ...(input.approver === undefined ? {} : { approver: input.approver }),
            ...(input.retentionDays === undefined ? {} : { retentionDays: input.retentionDays }),
          }),
        }
      }
    }
  }
}

const fail = (reason: string): never => {
  throw new ProtocolError(-32602, reason)
}
