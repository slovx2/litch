// 经理对话归纳（litchManagerIssueChat，依赖 litchManagerIssueV2）。时间一律为 Unix 秒。
import type { ManagerChatMessageRef, ManagerIssueNumber } from './manager-issue-v2.mjs'
import type { ManagerPostId } from './manager-posts.mjs'

export const MANAGER_ISSUE_CHAT_EXTENSION = 'litchManagerIssueChat'
export const MANAGER_ISSUE_CHAT_METHOD = {
  marks: 'litch/manager/chat/marks',
  original: 'litch/manager/chat/original',
} as const
export const MANAGER_ISSUE_CHAT_NOTIFICATION = {
  changed: 'litch/manager/chat/changed',
} as const

export type ManagerChatMessageStatus = 'pending' | 'distilled' | 'skipped'
export type ManagerChatTargetId = ManagerIssueNumber | ManagerPostId

export interface ManagerChatTarget {
  id: ManagerChatTargetId
  title: string
}

export interface ManagerChatMark
  extends Pick<ManagerChatMessageRef, 'id' | 'turnId' | 'ordinal' | 'clientMessageId'> {
  targets: ManagerChatTarget[]
}

export interface ManagerChatMarksParams {
  managerId: string
  threadId: string
  /** 分页时原样回传上一页的 nextCursor。 */
  cursor?: string
}

export interface ManagerChatMarksPage {
  entries: ManagerChatMark[]
  nextCursor: string | null
}

/** 原会话或消息不在历史里时，按时间线引用读取一条设备保存的原文。 */
export interface ManagerChatOriginalParams {
  managerId: string
  threadId: string
  id: ManagerChatMessageRef['id']
}

export interface ManagerChatOriginal {
  text: string
  /** 只有原文截断时才有。 */
  originalLength?: number
  attachments: number
}

export interface ManagerChatChanged {
  managerId: string
  threadId: string
  ids: ManagerChatMessageRef['id'][]
}

export interface ManagerIssueChatRequests {
  [MANAGER_ISSUE_CHAT_METHOD.marks]: {
    params: ManagerChatMarksParams
    result: ManagerChatMarksPage
  }
  [MANAGER_ISSUE_CHAT_METHOD.original]: {
    params: ManagerChatOriginalParams
    /** 消息已过保留期、不存在或不属于指定经理和会话时返回 null。 */
    result: ManagerChatOriginal | null
  }
}

export interface ManagerIssueChatNotifications {
  [MANAGER_ISSUE_CHAT_NOTIFICATION.changed]: ManagerChatChanged
}
