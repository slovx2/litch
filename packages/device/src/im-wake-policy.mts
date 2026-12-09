import type { Manager } from '../../protocol/src/manager.mjs'

// 私聊与群聊的外部来源共用叫醒节奏与额度。
export const IM_WAKE_QUIET = 20
export const IM_WAKE_MAX_WAIT = 60
export const IM_WAKE_RATE_WINDOW = 900
export const IM_WAKE_RATE_LIMIT = 10

export const imWakeAt = (first: number, last: number) =>
  Math.min(last + IM_WAKE_QUIET, first + IM_WAKE_MAX_WAIT)

export interface ImPrepared {
  text: string
  eventId: string
}

export type ImSendResult =
  | { outcome: 'confirmed'; turnId: string }
  | { outcome: 'not_sent' | 'unknown' }

export interface ImWakeHost {
  manager(managerId: string): Manager | null
  /** 能投时返回 null，否则给出不含消息内容的原因代码 */
  deliveryBlock(manager: Manager): string | null
  /** 经理会话里装没装该来源的工具 */
  toolsInstalled(manager: Manager): boolean
  /**
   * 没装时自动排一次原地刷新装上：pending 表示刷新在排队或进行中，这次先不投、等装好再送；
   * unavailable（要换会话的引擎、上次重置失败）照常投递，正文里提示经理请用户重置
   */
  installTools(manager: Manager): 'pending' | 'unavailable'
  /** 引擎发出前同步调用 beforeSend，返回 false 则取消 */
  send(input: {
    manager: Manager
    prepare(): ImPrepared | null
    beforeSend(prepared: ImPrepared): boolean
    onBlocked(reason: string): void
  }): Promise<ImSendResult>
}
