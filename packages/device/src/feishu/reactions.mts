import type { FeishuInboxEntry } from '../../../protocol/src/feishu.mjs'
import { type FeishuApi, FeishuApiError } from './api.mjs'
import type { FeishuInbox } from './inbox.mjs'

const pathFor = (entry: FeishuInboxEntry) =>
  `/open-apis/im/v1/messages/${encodeURIComponent(entry.messageId)}/reactions`

/** 只给入箱消息做最佳努力的回应；不等待 HTTP，不走发件或审批。 */
export class FeishuInboxReactions {
  private readonly adding = new Map<string, Promise<void>>()
  private readonly inbox: FeishuInbox
  private readonly api: (entry: FeishuInboxEntry) => FeishuApi | null
  private readonly log: (message: string) => void
  private closed = false

  constructor(
    inbox: FeishuInbox,
    api: (entry: FeishuInboxEntry) => FeishuApi | null,
    log: (message: string) => void,
  ) {
    this.inbox = inbox
    this.api = api
    this.log = log
  }

  close(): void {
    this.closed = true
  }

  queued(entry: FeishuInboxEntry): void {
    const pending = this.run(entry, 'add', async (api) => {
      const data = await api.data<{ reaction_id?: string }>('POST', pathFor(entry), {
        body: { reaction_type: { emoji_type: 'OK' } },
        timeoutMs: 5000,
      })
      if (!data?.reaction_id) throw new Error('missing reaction_id')
      if (!this.closed) this.inbox.saveReactionId(entry, data.reaction_id)
    }).finally(() => this.adding.delete(entry.inboxId))
    this.adding.set(entry.inboxId, pending)
  }

  processed(entry: FeishuInboxEntry): void {
    // 先改库里的收件状态。处理很快时仍等正在发送的回应拿到 ID，再移除。
    const pending = this.adding.get(entry.inboxId) ?? Promise.resolve()
    void pending.then(() =>
      this.run(entry, 'remove', async (api) => {
        const id = this.inbox.reactionId(entry)
        if (!id) return
        await api.call('DELETE', `${pathFor(entry)}/${encodeURIComponent(id)}`, { timeoutMs: 5000 })
        if (!this.closed) this.inbox.saveReactionId(entry, null)
      }),
    )
  }

  private async run(
    entry: FeishuInboxEntry,
    action: 'add' | 'remove',
    request: (api: FeishuApi) => Promise<void>,
  ): Promise<void> {
    if (this.closed) return
    try {
      const api = this.api(entry)
      if (api) await request(api)
    } catch (error) {
      // 能力结果可能还没更新；飞书确认缺权限时也静默跳过。
      if (error instanceof FeishuApiError && error.kind === 'permission') return
      this.log(`飞书收件箱表情回应失败 (${action}, ${entry.inboxId}): ${String(error)}`)
    }
  }
}
