// 经理对话里被经理归纳过的用户消息：气泡下方右侧一行“→ X-12 · D-40”，点了打开 issue 或条目卡。
// 经理页订阅核心的 managerChatMarks（只在设备声明了对话归纳时），按回合与序号把标记挂到气泡上（managerChatMarksByItem）。
import {
  type ManagerChatMark,
  type ManagerChatMarksView,
  managerChatMarksByItem,
} from '@litch/core'
import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { SessionStore } from '../core/session-store'
import { useChannel } from '../shell/services'
import { useT } from '../ui/i18n'
import { useTheme } from '../ui/theme'

export interface ChatMarks {
  byItem: ReadonlyMap<string, ManagerChatMark>
  open(id: string): void
}

export const ChatMarksContext = createContext<ChatMarks | null>(null)

export interface ChatMarksSource {
  managerId: string
  open(id: string): void
}

/** 订阅一段经理会话的标记；source 为 null（不是经理页、设备没有对话归纳）时不订 */
export function useChatMarks(
  store: SessionStore,
  source: ChatMarksSource | null,
  /** 对话区的快照：换了就重新对一遍（新加载的回合里也可能有标记） */
  revision: unknown,
): ChatMarks | null {
  const channel = useChannel()
  const managerId = source?.managerId ?? null
  const [entries, setEntries] = useState<ManagerChatMark[]>([])
  useEffect(() => {
    setEntries([])
    if (!managerId) return
    return channel.subscribe(
      {
        kind: 'managerChatMarks',
        deviceId: store.deviceId,
        managerId,
        threadId: store.sessionId,
      },
      {
        snapshot: (value: ManagerChatMarksView) => setEntries(value.entries),
        delta: () => {},
        error: () => setEntries([]),
      },
    )
  }, [channel, store, managerId])
  const open = source?.open
  // biome-ignore lint/correctness/useExhaustiveDependencies: 快照换了才重算，视图从仓库现取
  return useMemo(() => {
    const view = store.currentView()
    if (!open || !entries.length || !view) return null
    return { byItem: managerChatMarksByItem(view, entries), open }
  }, [store, entries, open, revision])
}

/** 气泡下方的一行标记；这条消息没被归纳过时不画 */
export function ChatMarkLine({ itemId }: { itemId: string }) {
  const marks = useContext(ChatMarksContext)
  const t = useT()
  const { c, font } = useTheme()
  const mark = marks?.byItem.get(itemId)
  if (!marks || !mark?.targets.length) return null
  return (
    <View style={styles.line} testID={`chat-mark:${mark.id}`}>
      <Text style={{ color: c.ink3, fontSize: font.size.small }}>→</Text>
      {mark.targets.map((target, index) => (
        <View key={target.id} style={styles.target}>
          {index ? <Text style={{ color: c.ink3, fontSize: font.size.small }}>·</Text> : null}
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={t('mgr.x.mark.open', { id: target.id, title: target.title })}
            hitSlop={8}
            testID={`chat-mark-open:${target.id}`}
            onPress={() => marks.open(target.id)}
          >
            <Text style={{ color: c.ink2, fontSize: font.size.small, fontFamily: font.mono }}>
              {target.id}
            </Text>
          </Pressable>
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  line: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 16,
    marginTop: -2,
    paddingBottom: 4,
  },
  target: { flexDirection: 'row', alignItems: 'center', gap: 4 },
})
