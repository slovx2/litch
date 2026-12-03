// 经理对话输入框的“发成 issue”（71 号 8.5）：经理页把“这段文字建成 issue”的做法放进上下文，
// 只有第二版设备上的经理会话才有；输入框拿到就在发送键旁显示按钮并接 ⌘↵ / Ctrl+Enter。
import { createContext, useContext } from 'react'

/** 把文字建成 issue；成功返回 true（输入框清空），失败返回 false（文字留着，错误由经理页提示） */
export type IssueCapture = (text: string) => Promise<boolean>

export const IssueCaptureContext = createContext<IssueCapture | null>(null)
export const useIssueCapture = () => useContext(IssueCaptureContext)
