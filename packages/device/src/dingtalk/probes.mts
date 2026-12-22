// batchSend 返回的是查询键，不是可引用的消息 ID。用一次性随机串关联指定成员的私聊回信。
import { randomBytes } from 'node:crypto'
import type { DingTalkTestReceipt } from '../../../protocol/src/dingtalk.mjs'
import { checkManagerDirectAccess } from '../im-dual-mode.mjs'
import { DingTalkError } from './api.mjs'
import type { DingTalkMessage } from './content.mjs'
import { type DeviceDingTalkService, dingTalkProblem } from './service.mjs'

export class DingTalkProbes {
  private readonly host: DeviceDingTalkService
  constructor(host: DeviceDingTalkService) {
    this.host = host
  }

  private read(scope: string, id: string): DingTalkTestReceipt | null {
    const row = this.host.store.db
      .prepare('SELECT body FROM dt_probes WHERE scope=? AND operation=?')
      .get(scope, id)
    return row ? (JSON.parse(String(row.body)) as DingTalkTestReceipt) : null
  }

  private save(scope: string, receipt: DingTalkTestReceipt): void {
    this.host.store.db
      .prepare('UPDATE dt_probes SET body=? WHERE scope=? AND operation=?')
      .run(JSON.stringify(receipt), scope, receipt.operationId)
  }

  get(botId: string, operationId: string): DingTalkTestReceipt {
    const config = this.host.store.bot(botId) ?? dingTalkProblem('dingtalk_not_configured')
    return this.read(config.scope, operationId) ?? dingTalkProblem('dingtalk_test_not_found')
  }

  async send(botId: string, operationId: string, userId: string): Promise<DingTalkTestReceipt> {
    const { store, services } = this.host
    const { scope } = store.bot(botId) ?? dingTalkProblem('dingtalk_not_configured')
    const existing = this.read(scope, operationId)
    if (existing) {
      if (existing.userId !== userId) return dingTalkProblem('dingtalk_operation_conflict')
      return existing
    }
    const api = this.host.botApi(botId)
    const signal = this.host.botSignal(botId)
    const allowed = () => {
      const bot = store.bot(botId)
      if (signal.aborted || !bot?.enabled || bot.scope !== scope || !bot.binding) return false
      if (bot.binding.targetKind === 'manager')
        return (
          !!bot.binding.ownerPrincipalId &&
          checkManagerDirectAccess(bot.binding, userId, 'p2p').allowed &&
          !!store.member(scope, userId)
        )
      const service = services.get(botId, bot.binding.defaultServiceId)
      return service.enabled && service.memberStaffIds.includes(userId)
    }
    if (!api || !store.bot(botId)?.enabled) return dingTalkProblem('dingtalk_bot_inactive')
    if (!allowed()) return dingTalkProblem('dingtalk_test_user_not_authorized')
    const code = `DT-TEST-${randomBytes(8).toString('hex')}`
    const receipt: DingTalkTestReceipt = { botId, userId, operationId, status: 'sending' }
    // 钉钉没有客户端幂等键，先占位，断线或进程重启后禁止自动重发。
    store.db
      .prepare('INSERT INTO dt_probes VALUES(?,?,?,?)')
      .run(scope, operationId, code, JSON.stringify(receipt))
    try {
      const result = await api.send(
        { group: false, conversation: '', userId },
        {
          title: '',
          format: 'text',
          mention: false,
          body: `钉钉连接测试。请在此私聊中回复以下验证码以确认收信：\n${code}`,
        },
        signal,
        allowed,
      )
      if (!result.receipt) throw new DingTalkError('unknown')
      receipt.status = 'sent'
      receipt.processQueryKey = result.receipt
      receipt.sentAt = this.host.now
    } catch (error) {
      receipt.status =
        error instanceof DingTalkError && error.kind !== 'unknown' ? 'failed' : 'unknown'
    }
    const reply = this.read(scope, operationId)?.reply
    if (reply) receipt.reply = reply
    this.save(scope, receipt)
    return receipt
  }

  received(scope: string, message: DingTalkMessage): boolean {
    if (!/^DT-TEST-[0-9a-f]{16}$/.test(message.text)) return false
    const row = this.host.store.db
      .prepare('SELECT body FROM dt_probes WHERE scope=? AND code=?')
      .get(scope, message.text)
    if (!row || message.group) return true
    const receipt = JSON.parse(String(row.body)) as DingTalkTestReceipt
    if (receipt.userId === message.userId && !receipt.reply && receipt.status !== 'failed') {
      receipt.reply = { messageId: message.id, receivedAt: this.host.now }
      this.save(scope, receipt)
    }
    return true
  }
}
