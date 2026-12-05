// 经理对话里被归纳过的用户消息：气泡下方右侧一个小标记“→ X-12 · D-40”（71 号 12.4、12.8），
// 点了打开看板上的 issue 详情或条目卡。标记来自核心的 managerChatMarks 订阅（只在经理自己的会话里订），
// 按回合号与回合内第几条用户消息（或客户端消息号）挂到气泡上，由核心的 managerChatMarksByItem 对应。
import {
  type ItemView,
  keys,
  type ManagerChatMark,
  type ManagerChatMarksView,
  type ManagerView,
  managerChatMarksByItem,
  managerMark,
  type SessionSummary,
  type TurnView,
} from '@litch/core'
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react'
import { useT } from '../app/appearance.ts'
import { useKey, useServices } from '../app/services.tsx'

interface ChatMarks {
  deviceId: string
  managerId: string
  threadId: string
  entries: ManagerChatMark[]
  open(id: string): void
}
const ChatMarksContext = createContext<ChatMarks | null>(null)

/** 经理会话的对话区外面包一层：订阅这个会话的归纳标记 */
export function ChatMarksScope({
  deviceId,
  sessionId,
  onOpen,
  children,
}: {
  deviceId: string
  sessionId: string
  onOpen?: ((selection: { deviceId: string; sessionId: string }) => void) | undefined
  children: ReactNode
}) {
  const { channel } = useServices()
  const summary = useKey<SessionSummary>(keys.summary(deviceId, sessionId))
  const managerId = summary ? managerMark(summary)?.managerId : undefined
  const manager = useKey<ManagerView>(keys.manager(deviceId, managerId ?? ''))
  // 只有经理自己的会话（不是它的工作线）才有用户亲手发给经理的消息
  const own = Boolean(managerId) && manager?.threadId === sessionId
  const [view, setView] = useState<ManagerChatMarksView | null>(null)
  useEffect(() => {
    setView(null)
    if (!own || !managerId) return
    return channel.subscribe(
      { kind: 'managerChatMarks', deviceId, managerId, threadId: sessionId },
      { snapshot: setView, delta: () => {}, error: () => setView(null) },
    )
  }, [channel, own, deviceId, managerId, sessionId])
  const value = useMemo<ChatMarks | null>(
    () =>
      own && managerId && view?.available && view.entries.length
        ? {
            deviceId,
            managerId,
            threadId: sessionId,
            entries: view.entries,
            open: (id) => {
              // 不在经理页（单独看这个会话）时先切到经理页，再让看板打开
              onOpen?.({ deviceId, sessionId })
              setTimeout(
                () =>
                  window.dispatchEvent(
                    new CustomEvent('litch-manager-issue', { detail: { managerId, id } }),
                  ),
                0,
              )
            },
          }
        : null,
    [own, managerId, view, deviceId, sessionId, onOpen],
  )
  return <ChatMarksContext.Provider value={value}>{children}</ChatMarksContext.Provider>
}

/** 一条用户消息下方的标记；这条没被归纳过就什么都不画 */
export function UserMessageMarks({ itemId, turn }: { itemId: string; turn: TurnView | undefined }) {
  const t = useT()
  const marks = useContext(ChatMarksContext)
  const { replica } = useServices()
  if (!marks || !turn) return null
  const inTurn = marks.entries.filter((mark) => mark.turnId === turn.id)
  if (!inTurn.length) return null
  const items: Record<string, ItemView> = {}
  for (const id of turn.itemIds) {
    const item = replica.store.get<ItemView>(keys.item(marks.deviceId, marks.threadId, id))
    if (item) items[id] = item
  }
  const mark = managerChatMarksByItem(
    { sessionId: marks.threadId, turns: [turn], items },
    inTurn,
  ).get(itemId)
  if (!mark?.targets.length) return null
  return (
    <div className="umsg-marks" data-chat-mark={mark.id}>
      <span aria-hidden="true">→</span>
      {mark.targets.map((target, index) => (
        <span key={target.id} className="umsg-mark-item">
          {index ? <span aria-hidden="true">·</span> : null}
          <button
            type="button"
            className="umsg-mark"
            data-act="chat-mark"
            data-chat-target={target.id}
            title={t('iv2.mark.tip', { id: target.id, title: target.title })}
            aria-label={`${t('iv2.mark.label')} ${t('iv2.mark.tip', { id: target.id, title: target.title })}`}
            onClick={() => marks.open(target.id)}
          >
            {target.id}
          </button>
        </span>
      ))}
    </div>
  )
}
