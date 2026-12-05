// 经理对话里定位一条用户消息（issue 时间线的“原文 ↗”）：详情页记下要找哪条再切到经理对话页签（requestChatReveal），
// 对话区看到这个会话的请求就拿走、在已排出的历史里找（resolveManagerChatMessage），找到滚到中间、气泡闪一下；
// 找不到交给经理页弹出设备保存的原文（useChatRevealMissing）。
import type { ManagerChatMessageRef } from '@litch/core'
import { useSyncExternalStore } from 'react'

let pending: { deviceId: string; ref: ManagerChatMessageRef } | null = null
let missing: { deviceId: string; ref: ManagerChatMessageRef } | null = null
let flashed: string | null = null
const listeners = new Set<() => void>()
const notify = () => {
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function requestChatReveal(deviceId: string, ref: ManagerChatMessageRef): void {
  pending = { deviceId, ref }
  notify()
}

/** 有这个会话的请求就拿走（只拿一次） */
export function takeChatReveal(deviceId: string, sessionId: string): ManagerChatMessageRef | null {
  if (pending?.deviceId !== deviceId || pending.ref.threadId !== sessionId) return null
  const { ref } = pending
  pending = null
  return ref
}

export const useChatRevealWaiting = (deviceId: string, sessionId: string): boolean =>
  useSyncExternalStore(
    subscribe,
    () => pending?.deviceId === deviceId && pending.ref.threadId === sessionId,
  )

/** 对话里没找到：经理页据此读原文 */
export function reportChatMissing(deviceId: string, ref: ManagerChatMessageRef): void {
  missing = { deviceId, ref }
  notify()
}

export function useChatRevealMissing(deviceId: string): ManagerChatMessageRef | null {
  return useSyncExternalStore(subscribe, () =>
    missing?.deviceId === deviceId ? missing.ref : null,
  )
}

export function clearChatMissing(): void {
  missing = null
  notify()
}

/** 找到的那条气泡闪一下，1.6 秒后拿掉 */
export function flashMessage(itemId: string): void {
  flashed = itemId
  notify()
  setTimeout(() => {
    if (flashed !== itemId) return
    flashed = null
    notify()
  }, 1600)
}

export const useFlashedMessage = (itemId: string): boolean =>
  useSyncExternalStore(subscribe, () => flashed === itemId)
