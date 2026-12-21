// 连接探针只发固定文本，平台接受与对方回信分开记，不把测试回复交给模型。
import { createHash } from 'node:crypto'
import type { FeishuTestReceipt } from '../../../protocol/src/feishu.mjs'
import { ProtocolError } from '../../../shared/src/protocol-contract.mjs'
import { isObject } from '../wire.mjs'
import { FeishuApiError } from './api.mjs'
import type { DeviceFeishuService } from './service.mjs'

function fail(code: string): never {
  throw new ProtocolError(-32602, code)
}

export class FeishuProbes {
  private readonly host: DeviceFeishuService
  private readonly pending = new Map<string, Promise<FeishuTestReceipt>>()
  constructor(host: DeviceFeishuService) {
    this.host = host
  }

  get(appId: string, operationId: string): FeishuTestReceipt {
    this.host.app(appId)
    return (
      this.host.store.operation<FeishuTestReceipt>(`probe:${appId}`, operationId) ??
      fail('feishu_test_not_found')
    )
  }

  async send(appId: string, operationId: string, openId: string): Promise<FeishuTestReceipt> {
    const host = this.host
    const app = host.app(appId)
    const key = `${appId}:${operationId}`
    const cached = host.store.operation<FeishuTestReceipt>(`probe:${appId}`, operationId)
    const pending = this.pending.get(key)
    if (cached || pending) {
      const existing = cached ?? (await pending)
      if (!existing) fail('feishu_test_not_found')
      if (existing.openId !== openId) fail('feishu_operation_conflict')
      return existing
    }
    const target = host.targetOf(appId)
    const authorized =
      target?.targetKind === 'restricted_service'
        ? host.services.get(appId, target.defaultServiceId).memberOpenIds.includes(openId)
        : host.bindings.bound(appId, openId)
    if (!authorized) fail('feishu_test_user_not_authorized')
    const api = host.api(appId)
    if (!api || !app.enabled) fail('feishu_app_inactive')
    const work = (async () => {
      try {
        const uuid = createHash('sha256')
          .update(`probe:${key}:${openId}`)
          .digest('hex')
          .slice(0, 40)
        const { data } = await api.call('POST', '/open-apis/im/v1/messages', {
          query: { receive_id_type: 'open_id' },
          body: {
            receive_id: openId,
            msg_type: 'text',
            content: JSON.stringify({ text: '飞书连接测试。请引用回复本条消息以确认收信。' }),
            uuid,
          },
        })
        if (!isObject(data) || typeof data.message_id !== 'string' || !data.message_id)
          fail('feishu_test_missing_receipt')
        const receipt = {
          appId,
          operationId,
          openId,
          messageId: data.message_id,
          sentAt: host.now(),
        }
        host.store.transaction(() => {
          host.store.saveOperation(`probe:${appId}`, operationId, receipt)
          host.store.saveOperation(`probe-parent:${appId}`, receipt.messageId, operationId)
          host.store.audit(appId, receipt.sentAt, {
            action: 'test_sent',
            by: 'admin',
            detail: { operationId, openId, messageId: receipt.messageId },
          })
        })
        return receipt
      } catch (error) {
        if (error instanceof FeishuApiError) throw new ProtocolError(-32000, error.message)
        throw error
      }
    })()
    this.pending.set(key, work)
    try {
      return await work
    } finally {
      this.pending.delete(key)
    }
  }

  received(appId: string, openId: string, parentId: string, messageId: string): boolean {
    const { store, now } = this.host
    const id = store.operation<string>(`probe-parent:${appId}`, parentId)
    if (!id) return false
    const receipt = this.get(appId, id)
    if (receipt.openId !== openId || receipt.messageId !== parentId) return false
    if (!receipt.reply)
      store.saveOperation(`probe:${appId}`, id, {
        ...receipt,
        reply: { messageId, receivedAt: now() },
      })
    return true
  }
}
