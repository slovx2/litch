// 快速记录（71 号 8.5、8.6）：经理页顶栏“＋”拉起的大底部弹层（约 85% 屏高，可拖到全屏），
// 多行输入自增高、打开即弹键盘；底部只有“新建 issue”主按钮，只建新 issue。下拉或点外侧关闭。
// 草稿按设备 + 经理存本机（与会话输入框草稿同一存储），关掉再开、重启都在，提交成功才清空；失败留着并显示原因。
import { useEffect, useRef, useState } from 'react'
import { StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native'
import type { ManagerIssueNumber } from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import { draftKey, loadDraft, saveDraft } from '../../../detail/composer/drafts'
import { useT } from '../../../ui/i18n'
import { Button } from '../../../ui/kit/controls'
import { useTheme } from '../../../ui/theme'
import { DiscussionDrawer } from '../DiscussionDrawer'
import { errorText, type IssueV2Commands, once } from './data'

const RATIO = 0.85

/** 快速记录草稿在本机草稿存储里的键：与会话草稿同一份文件，按设备 + 经理分 */
export const captureDraftKey = (deviceId: string, managerId: string) =>
  draftKey(deviceId, `issue-capture:${managerId}`)

export function CaptureSheet({
  deviceId,
  managerId,
  commands,
  disabled,
  onClose,
  onCaptured,
}: {
  deviceId: string
  managerId: string
  commands: IssueV2Commands
  /** 不能提交的原因（离线、经理已结束）；有值时按钮置灰并写出原因 */
  disabled: string | null
  onClose(): void
  onCaptured(id: ManagerIssueNumber): void
}) {
  const t = useT()
  const { c, font, radius } = useTheme()
  const { height } = useWindowDimensions()
  const storeKey = captureDraftKey(deviceId, managerId)
  const [text, setText] = useState(() => loadDraft(storeKey))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // 同一段文字的重试沿用同一个提交标识；改了文字换新的
  const key = useRef<{ text: string; key: string } | null>(null)
  const input = useRef<TextInput>(null)
  useEffect(() => {
    const timer = setTimeout(() => input.current?.focus(), 300)
    return () => clearTimeout(timer)
  }, [])
  const empty = !text.trim()
  const submit = async () => {
    if (empty || busy || disabled) return
    if (key.current?.text !== text) key.current = { text, key: once() }
    setBusy(true)
    setError('')
    try {
      const { id } = await commands.capture(text, 'quick', key.current.key)
      saveDraft(storeKey, '')
      key.current = null
      onCaptured(id)
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <DiscussionDrawer
      visible
      id=""
      title={t('mgr.x.capture')}
      backLabel={t('app.cancel')}
      testID="iv2-capture-sheet"
      stickToEnd={false}
      ratio={RATIO}
      onClose={onClose}
      onBack={onClose}
      footer={
        <View style={styles.foot}>
          {error || disabled ? (
            <Text
              accessibilityRole={error ? 'alert' : undefined}
              style={[styles.reason, { color: error ? c.err : c.ink3, fontSize: font.size.meta }]}
            >
              {error || disabled}
            </Text>
          ) : (
            <View style={styles.reason} />
          )}
          <Button
            label={t('mgr.x.capture')}
            busy={busy}
            disabled={empty || Boolean(disabled)}
            testID="iv2-capture-submit"
            onPress={() => void submit()}
          />
        </View>
      }
    >
      <TextInput
        ref={input}
        value={text}
        onChangeText={(value) => {
          setText(value)
          saveDraft(storeKey, value)
        }}
        multiline
        placeholder={t('mgr.x.capture.placeholder')}
        placeholderTextColor={c.ink3}
        accessibilityLabel={t('mgr.x.capture')}
        testID="iv2-capture-input"
        textAlignVertical="top"
        style={[
          styles.input,
          {
            minHeight: Math.max(160, Math.round(height * RATIO) - 190),
            color: c.ink,
            borderColor: c.line2,
            borderRadius: radius.s,
            backgroundColor: c.sunken,
            fontSize: font.size.body,
          },
        ]}
      />
    </DiscussionDrawer>
  )
}

const styles = StyleSheet.create({
  input: { borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10 },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  reason: { flex: 1 },
})
