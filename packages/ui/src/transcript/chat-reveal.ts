// 从看板跳到经理对话里的一条用户消息（issue 时间线的“原文 ↗”）：显示着这个会话的对话区接下请求，
// 定位到那条消息、闪一下，告诉发起方找没找到。没有对话区接（会话没显示）就是没找到。
import {
  type CoreChannel,
  type ItemView,
  keys,
  type ManagerChatMessageRef,
  type Replica,
  resolveManagerChatMessage,
  type SessionHistory,
  type TurnView,
} from '@litch/core'

export interface ChatRevealRequest {
  deviceId: string
  sessionId: string
  ref: ManagerChatMessageRef
  /** 定位完成（true）或这个会话里找不到（false） */
  done(found: boolean): void
}

type Listener = (request: ChatRevealRequest) => boolean
const listeners = new Set<Listener>()

/** 对话区登记；返回 true 表示这个请求归它处理（之后必须调 done） */
export function onChatReveal(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function requestChatReveal(
  deviceId: string,
  sessionId: string,
  ref: ManagerChatMessageRef,
): Promise<boolean> {
  return new Promise((resolve) => {
    const request = { deviceId, sessionId, ref, done: resolve }
    for (const listener of listeners) if (listener(request)) return
    resolve(false)
  })
}

type Store = Replica['store']
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/**
 * 那条消息在这个会话里的回合与条目。回合还没读到（在更早的历史里）就往前补读，
 * 补到头或补了几页还没有就算找不到
 */
export async function locateChatMessage(
  store: Store,
  channel: CoreChannel,
  deviceId: string,
  sessionId: string,
  ref: ManagerChatMessageRef,
): Promise<{ turnId: string; itemId: string } | null> {
  if (ref.threadId !== sessionId) return null
  for (let tries = 0; tries < 40; tries++) {
    const ids = store.get<string[]>(keys.turnIds(deviceId, sessionId)) ?? []
    const turn = store.get<TurnView>(keys.turn(deviceId, sessionId, ref.turnId))
    if (ids.includes(ref.turnId) && turn) {
      const items: Record<string, ItemView> = {}
      for (const id of turn.itemIds) {
        const item = store.get<ItemView>(keys.item(deviceId, sessionId, id))
        if (item) items[id] = item
      }
      return resolveManagerChatMessage({ sessionId, turns: [turn], items }, ref)
    }
    if (!ids.includes(ref.turnId)) {
      const history = store.get<SessionHistory>(keys.history(deviceId, sessionId))
      if (!history?.hasMore || history.error) return null
      if (!history.loading)
        await channel.command('session.loadOlder', { deviceId, sessionId }).catch(() => {})
    }
    await wait(120)
  }
  return null
}
