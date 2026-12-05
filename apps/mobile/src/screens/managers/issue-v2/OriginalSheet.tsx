// “原文 ↗”在经理对话里找不到那条消息（更早的历史没加载、经理重置后旧会话已删）时：底部弹层显示设备保存的原文。
// 设备只保留 90 天，过了就写“设备上已没有这条消息”。
import { useEffect, useState } from 'react'
import { ScrollView, StyleSheet, Text } from 'react-native'
import type { ManagerChatMessageRef } from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import type { ManagerChatOriginal } from '../../../../../../packages/protocol/src/manager-issue-chat.mts'
import { useT } from '../../../ui/i18n'
import { useTheme } from '../../../ui/theme'
import { BottomSheet } from './BottomSheet'
import { errorText, type IssueV2Commands } from './data'

export function OriginalSheet({
  target,
  commands,
  onClose,
}: {
  target: ManagerChatMessageRef
  commands: IssueV2Commands
  onClose(): void
}) {
  const t = useT()
  const { c, font, radius } = useTheme()
  const [state, setState] = useState<
    | { kind: 'loading' }
    | { kind: 'done'; value: ManagerChatOriginal | null }
    | { kind: 'failed'; reason: string }
  >({ kind: 'loading' })
  useEffect(() => {
    setState({ kind: 'loading' })
    let live = true
    commands.original(target.threadId, target.id).then(
      (value) => live && setState({ kind: 'done', value }),
      (cause) => live && setState({ kind: 'failed', reason: errorText(cause) }),
    )
    return () => {
      live = false
    }
  }, [commands, target])
  const meta = { color: c.ink3, fontSize: font.size.meta }
  return (
    <BottomSheet
      title={`${t('mgr.x.original.title')} · ${target.id}`}
      ratio={0.5}
      onClose={onClose}
      testID="iv2-original"
    >
      <ScrollView contentContainerStyle={styles.body}>
        {state.kind === 'loading' ? (
          <Text style={meta}>{t('manager.loading')}</Text>
        ) : state.kind === 'failed' ? (
          <Text style={{ color: c.err, fontSize: font.size.meta }}>{state.reason}</Text>
        ) : state.value === null ? (
          <Text style={meta}>{t('mgr.x.original.gone')}</Text>
        ) : (
          <>
            <Text style={meta}>{t('mgr.x.original.saved')}</Text>
            {state.value.text ? (
              <Text
                selectable
                testID="iv2-original-text"
                style={[
                  styles.quote,
                  {
                    color: c.ink,
                    fontSize: font.size.body,
                    borderColor: c.line2,
                    borderRadius: radius.m,
                    backgroundColor: c.sunken,
                  },
                ]}
              >
                {state.value.text}
              </Text>
            ) : null}
            {state.value.originalLength ? (
              <Text style={meta}>{t('mgr.x.original.cut', { n: state.value.originalLength })}</Text>
            ) : null}
            {state.value.attachments ? (
              <Text style={meta}>{t('mgr.x.original.files', { n: state.value.attachments })}</Text>
            ) : null}
          </>
        )}
      </ScrollView>
    </BottomSheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: 10, paddingHorizontal: 14, paddingBottom: 16 },
  quote: { padding: 12, borderWidth: 1, lineHeight: 22 },
})
