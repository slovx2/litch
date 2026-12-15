// 标题旁的问号（同桌面 app/InfoTip.tsx）：设置页里“重要但不显眼”的说明放这里，不再常驻一行灰字。
// 手机上没有悬停，点一下弹出说明框，点遮罩、系统返回或“关闭”收起。读屏名称是“说明”，提示里带上说明原文。
// SetupSheet：要动手配一下的功能（连 Chrome、授权、绑定、登录），页面上只留一行，步骤放进这里。
import { type ReactNode, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { useT } from '../i18n'
import { useTheme } from '../theme'
import { Button } from './controls'
import { IconButton } from './Icon'
import { Dialog } from './overlays'

export function InfoTip({
  text,
  title,
  testID,
}: {
  text: string
  /** 说明框的标题，一般就是旁边那个标题 */
  title?: string
  testID?: string
}) {
  const [open, setOpen] = useState(false)
  const t = useT()
  return (
    <>
      <IconButton
        icon="help"
        size={15}
        label={title ? `${title} · ${t('help.label')}` : t('help.label')}
        expanded={open}
        testID={testID ?? 'info-tip'}
        style={styles.mark}
        onPress={() => setOpen(true)}
      />
      <SetupSheet visible={open} title={title} onClose={() => setOpen(false)}>
        <InfoText>{text}</InfoText>
      </SetupSheet>
    </>
  )
}

/** 说明框、配置框里的一段正文 */
export function InfoText({ children }: { children: string }) {
  const { c } = useTheme()
  return <Text style={[styles.text, { color: c.ink2 }]}>{children}</Text>
}

export function SetupSheet({
  visible,
  title,
  onClose,
  closeLabel,
  children,
}: {
  visible: boolean
  closeLabel?: string
  title?: string
  onClose(): void
  children: ReactNode
}) {
  const theme = useTheme()
  const t = useT()
  return (
    <Dialog
      visible={visible}
      onClose={onClose}
      footer={
        <View style={styles.buttons}>
          <Button
            kind="plain"
            label={closeLabel ?? t('help.close')}
            testID="setup:close"
            onPress={onClose}
          />
        </View>
      }
    >
      {title ? (
        <Text style={[styles.title, { color: theme.c.ink, fontFamily: theme.font.ui }]}>
          {title}
        </Text>
      ) : null}
      {children}
    </Dialog>
  )
}

const styles = StyleSheet.create({
  // 标题行很矮：问号的点按区上下伸进标题的内边距里，不把标题行撑高
  mark: { minHeight: 36, minWidth: 36, marginVertical: -12 },
  title: { fontSize: 17, fontWeight: '600' },
  text: { fontSize: 14, lineHeight: 20 },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10 },
})
