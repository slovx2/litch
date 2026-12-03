import type { FeishuAckReaction, FeishuInboxEntry } from '../../../protocol/src/feishu.mjs'
import { type FeishuApi, FeishuApiError } from './api.mjs'
import type { FeishuInbox } from './inbox.mjs'

const pathFor = (entry: FeishuInboxEntry) =>
  `/open-apis/im/v1/messages/${encodeURIComponent(entry.messageId)}/reactions`

/** 发回应要的：应用的接口和它设的表情（'none' 不加） */
export interface FeishuReactionTarget {
  api: FeishuApi
  emoji: FeishuAckReaction
}

/** 只给入箱消息做最佳努力的回应；不等待 HTTP，不走发件或审批。表情按应用的设置，默认敲键盘。 */
export class FeishuInboxReactions {
  private readonly adding = new Map<string, Promise<void>>()
  private readonly inbox: FeishuInbox
  private readonly target: (entry: FeishuInboxEntry) => FeishuReactionTarget | null
  private readonly log: (message: string) => void
  private closed = false

  constructor(
    inbox: FeishuInbox,
    target: (entry: FeishuInboxEntry) => FeishuReactionTarget | null,
    log: (message: string) => void,
  ) {
    this.inbox = inbox
    this.target = target
    this.log = log
  }

  close(): void {
    this.closed = true
  }

  queued(entry: FeishuInboxEntry): void {
    const pending = this.run(entry, 'add', async ({ api, emoji }) => {
      if (emoji === 'none') return
      const data = await api.data<{ reaction_id?: string }>('POST', pathFor(entry), {
        body: { reaction_type: { emoji_type: emoji } },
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
      // 去掉的是当初加上的那个（按记下的 ID），中途改了表情设置也不影响
      this.run(entry, 'remove', async ({ api }) => {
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
    request: (target: FeishuReactionTarget) => Promise<void>,
  ): Promise<void> {
    if (this.closed) return
    try {
      const target = this.target(entry)
      if (target) await request(target)
    } catch (error) {
      // 能力结果可能还没更新；飞书确认缺权限时也静默跳过。
      if (error instanceof FeishuApiError && error.kind === 'permission') return
      this.log(`飞书收件箱表情回应失败 (${action}, ${entry.inboxId}): ${String(error)}`)
    }
  }
}
