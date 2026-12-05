// 看板读取没成时的出错条（控制台顶上、条目详情）：与正文区分开的淡红底细框，前面一个小圆标，
// 后面是“重试”按钮。对人只说发生了什么，原始错误折叠着，点文字展开（手机上没有悬停）。
import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { boardErrorText } from '../../../../../packages/ui/src/manager/board-error.ts'
import { useT } from '../../ui/i18n'
import { Button } from '../../ui/kit/controls'
import { useTheme } from '../../ui/theme'

export function BoardError({
  error,
  onRetry,
  testID,
}: {
  error: unknown
  /** 有就给一个“重试”按钮 */
  onRetry?: () => void
  testID?: string
}) {
  const t = useT()
  const { c, font, radius, skin, space } = useTheme()
  const [open, setOpen] = useState(false)
  const { text, detail } = boardErrorText(error, t)
  const retro = skin === 'retro'
  return (
    <View
      accessibilityRole="alert"
      testID={testID}
      style={[
        styles.bar,
        {
          gap: space(1),
          borderRadius: radius.m,
          borderColor: retro ? c.err : `${c.err}66`,
          borderStyle: retro ? 'dashed' : 'solid',
          backgroundColor: retro ? 'transparent' : `${c.err}12`,
        },
      ]}
    >
      <View style={styles.head}>
        <View
          style={[styles.mark, { backgroundColor: c.err, borderRadius: retro ? 0 : 8 }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Text style={[styles.markText, { color: c.raised, fontFamily: font.mono }]}>!</Text>
        </View>
        <Pressable
          style={styles.text}
          disabled={!detail}
          accessibilityRole={detail ? 'button' : 'text'}
          accessibilityState={detail ? { expanded: open } : undefined}
          onPress={() => setOpen((value) => !value)}
        >
          <Text style={{ color: c.ink, fontSize: font.size.body, fontFamily: font.ui }}>
            {text}
          </Text>
        </Pressable>
        {onRetry ? (
          <Button
            kind="plain"
            label={t('manager.paging.retry')}
            onPress={onRetry}
            testID={testID ? `${testID}:retry` : undefined}
          />
        ) : null}
      </View>
      {open && detail ? (
        <Text selectable style={{ color: c.ink3, fontSize: font.size.meta, fontFamily: font.mono }}>
          {detail}
        </Text>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  bar: {
    borderWidth: 1,
    paddingVertical: 6,
    paddingLeft: 12,
    paddingRight: 6,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  mark: { width: 16, height: 16, alignItems: 'center', justifyContent: 'center' },
  markText: { fontSize: 11, fontWeight: '700', lineHeight: 14 },
  text: { flex: 1, minWidth: 0 },
})
