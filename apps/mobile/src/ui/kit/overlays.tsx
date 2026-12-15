// 浮层：底部动作单（长按一行出来的菜单）、确认框、单行输入框（改名）。都用 RN 自带的 Modal，
// 系统返回键关掉。系统的 Alert 样式改不了、也不跟主题，所以不用它。
import { type ReactNode, useEffect, useRef, useState } from 'react'
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ModalConsentHost } from '../../privacy/ConsentPresentation'
import { useT } from '../i18n'
import { useTheme } from '../theme'
import { Button, sectionFont } from './controls'
import { KeyboardCardScrollView } from './KeyboardCardScrollView'
import { ModalKeyboardArea } from './ModalKeyboardArea'
import { ChoiceMark } from './marks'

export interface SheetAction {
  label: string
  onPress(): void
  danger?: boolean
  testID?: string
  /** 开关那样的一项：给了就在前面画勾选记号，点一下换、动作单照样收起 */
  checked?: boolean
  /** 几项里选一项（排序、条数、分钟数）：给了就画单选记号，读屏角色是 radio；与 checked 不同时用 */
  selected?: boolean
  /** 禁用的原因，随菜单项显示。 */
  disabled?: string
  /** 这一项现在的值（模型名、档位）：靠右写着，读屏名称里也带上 */
  value?: string
  /** 菜单名称前的非交互状态图形，读屏名称仍来自 label/value。 */
  leading?: ReactNode
  /** 点了不收起（一张单里逐个勾几项时） */
  stay?: boolean
  /** iOS 原生选择器要等动作单真正关闭后再打开；Sheet 需保持挂载到 onDismiss。 */
  afterDismiss?: boolean
}

/** 底部动作单。visible 为 false 时什么都不画 */
export function Sheet({
  visible,
  title,
  note,
  actions,
  scrollable = false,
  onClose,
}: {
  visible: boolean
  title?: string
  /** 标题下的一句说明：选项各是什么意思、选了有什么不明显的后果 */
  note?: string
  actions: SheetAction[]
  /** 长菜单在小屏上允许滚动，不让排在前面的动作移出窗口。 */
  scrollable?: boolean
  onClose(): void
}) {
  const insets = useSafeAreaInsets()
  const theme = useTheme()
  const t = useT()
  const { c } = theme
  const Surface = scrollable ? ScrollView : View
  const pending = useRef<(() => void) | null>(null)
  useEffect(
    () => () => {
      pending.current = null
    },
    [],
  )
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      onDismiss={() => {
        const action = pending.current
        pending.current = null
        action?.()
      }}
    >
      <Pressable style={styles.scrim} onPress={onClose} testID="sheet:scrim" />
      <Surface
        {...(scrollable ? { keyboardShouldPersistTaps: 'handled' as const } : {})}
        style={[
          styles.sheet,
          scrollable && { maxHeight: '100%' },
          {
            backgroundColor: c.raised,
            borderColor: c.line3,
            borderTopLeftRadius: theme.radius.l,
            borderTopRightRadius: theme.radius.l,
            paddingBottom: insets.bottom + 8,
          },
        ]}
      >
        {title ? (
          <Text
            numberOfLines={2}
            style={[styles.sheetTitle, sectionFont(theme), { color: c.ink2 }]}
          >
            {title}
          </Text>
        ) : null}
        {note ? (
          <Text
            style={[
              styles.sheetNote,
              title ? styles.sheetNoteTitled : null,
              { color: c.ink3, fontSize: theme.font.size.meta },
            ]}
          >
            {note}
          </Text>
        ) : null}
        {actions.map((action) => (
          <Pressable
            key={action.label}
            role={
              action.selected !== undefined
                ? 'radio'
                : action.checked !== undefined
                  ? 'checkbox'
                  : 'button'
            }
            aria-checked={action.selected ?? action.checked}
            aria-disabled={action.disabled !== undefined}
            {...(action.value !== undefined
              ? { 'aria-label': t('app.valued', { name: action.label, value: action.value }) }
              : {})}
            disabled={action.disabled !== undefined}
            testID={action.testID}
            onPress={() => {
              if (pending.current) return
              // UIKit 会把即将关闭的 Modal 上新呈现的相册一起关闭；不能只等 JS setState。
              if (!action.stay && action.afterDismiss && Platform.OS === 'ios') {
                pending.current = action.onPress
                onClose()
                return
              }
              if (!action.stay) onClose()
              action.onPress()
            }}
            style={({ pressed }) => [
              styles.sheetRow,
              action.value !== undefined ? styles.sheetValued : null,
              {
                minHeight: theme.hit + 4,
                borderTopColor: c.line1,
                backgroundColor: pressed ? c.press : 'transparent',
              },
            ]}
          >
            <View style={[styles.sheetLabel, action.value !== undefined ? styles.sheetGrow : null]}>
              {action.leading}
              {action.selected !== undefined ? (
                <ChoiceMark kind="radio" state={action.selected ? 'on' : 'off'} />
              ) : action.checked !== undefined ? (
                <ChoiceMark kind="check" state={action.checked ? 'on' : 'off'} />
              ) : null}
              <Text
                style={[
                  styles.sheetText,
                  { color: action.disabled ? c.ink3 : action.danger ? c.err : c.ink },
                ]}
              >
                {action.label}
              </Text>
            </View>
            {action.value !== undefined ? (
              <Text numberOfLines={1} style={[styles.sheetValue, { color: c.ink2 }]}>
                {action.value}
              </Text>
            ) : null}
            {action.disabled ? (
              <Text style={{ color: c.ink3, fontSize: theme.font.size.meta }}>
                {action.disabled}
              </Text>
            ) : null}
          </Pressable>
        ))}
        <Pressable
          accessibilityRole="button"
          onPress={onClose}
          style={[styles.sheetRow, { minHeight: theme.hit + 4, borderTopColor: c.line2 }]}
        >
          <Text style={[styles.sheetText, { color: c.ink2 }]}>{t('app.cancel')}</Text>
        </Pressable>
      </Surface>
    </Modal>
  )
}

export function Dialog({
  visible,
  onClose,
  onRequestClose = onClose,
  onShow,
  onDismiss,
  consentHost = true,
  footer,
  children,
}: {
  visible: boolean
  onClose(): void
  /** 系统返回可先收键盘；遮罩与明确取消仍走 onClose。 */
  onRequestClose?(): void
  /** 对话框出来以后（安卓上这时才拿得到窗口焦点，输入框此时拿焦点键盘才会出来） */
  onShow?(): void
  /** iOS 原生窗口关闭完成后回调。 */
  onDismiss?(): void
  /** 同意框自身不能再次注册承载点；其他弹窗中的发送复用最上层原生窗口。 */
  consentHost?: boolean
  /** 长表单的操作区固定在滚动内容之外。 */
  footer?: ReactNode
  children: ReactNode
}) {
  const theme = useTheme()
  const { c } = theme
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onRequestClose}
      onShow={onShow}
      onDismiss={onDismiss}
    >
      <Pressable style={styles.scrim} onPress={onClose} />
      <ModalKeyboardArea style={styles.center}>
        <View
          style={[
            styles.dialog,
            { backgroundColor: c.raised, borderColor: c.line3, borderRadius: theme.radius.l },
          ]}
        >
          <KeyboardCardScrollView
            trackInputs
            style={styles.dialogScroll}
            contentContainerStyle={styles.dialogBody}
            keyboardShouldPersistTaps="handled"
          >
            {children}
          </KeyboardCardScrollView>
          {footer ? (
            <View style={[styles.dialogFooter, { borderTopColor: c.line2 }]}>{footer}</View>
          ) : null}
        </View>
      </ModalKeyboardArea>
      {consentHost ? <ModalConsentHost active={visible} /> : null}
    </Modal>
  )
}

export function Confirm({
  visible,
  title,
  detail,
  confirmLabel,
  danger,
  fixedActions = false,
  onConfirm,
  onClose,
}: {
  visible: boolean
  title: string
  detail?: string
  confirmLabel: string
  danger?: boolean
  fixedActions?: boolean
  onConfirm(): void
  onClose(): void
}) {
  const theme = useTheme()
  const { c } = theme
  const t = useT()
  const actions = (
    <View style={styles.dialogButtons}>
      <Button kind={fixedActions ? 'quiet' : 'plain'} label={t('app.cancel')} onPress={onClose} />
      <Button
        kind={danger ? 'danger' : 'solid'}
        label={confirmLabel}
        testID="confirm:ok"
        onPress={() => {
          onClose()
          onConfirm()
        }}
      />
    </View>
  )
  return (
    <Dialog visible={visible} onClose={onClose} footer={fixedActions ? actions : undefined}>
      <Text style={[styles.dialogTitle, { color: c.ink, fontFamily: theme.font.ui }]}>{title}</Text>
      {detail ? <Text style={[styles.dialogDetail, { color: c.ink2 }]}>{detail}</Text> : null}
      {fixedActions ? null : actions}
    </Dialog>
  )
}

/** 单行输入：改名之类。initial 是打开时的值；提交空的等于取消 */
export function Prompt({
  visible,
  title,
  initial,
  allowUnchanged = false,
  placeholder,
  note,
  maxLength,
  submitLabel,
  onSubmit,
  onClose,
}: {
  visible: boolean
  title: string
  initial: string
  /** 添加时可直接采用预填的名称；重命名仍需改动。 */
  allowUnchanged?: boolean
  placeholder?: string
  /** 输入框下的一句说明：存在哪里、有什么不明显的后果 */
  note?: string
  maxLength?: number
  submitLabel: string
  onSubmit(value: string): void
  onClose(): void
}) {
  const theme = useTheme()
  const { c } = theme
  const t = useT()
  const [value, setValue] = useState(initial)
  useEffect(() => {
    if (visible) setValue(initial)
  }, [visible, initial])
  const submit = () => {
    const trimmed = value.trim()
    onClose()
    if (trimmed && (allowUnchanged || trimmed !== initial)) onSubmit(trimmed)
  }
  return (
    <Dialog visible={visible} onClose={onClose}>
      <Text style={[styles.dialogTitle, { color: c.ink, fontFamily: theme.font.ui }]}>{title}</Text>
      <TextInput
        autoFocus
        value={value}
        onChangeText={setValue}
        placeholder={placeholder}
        placeholderTextColor={c.ink3}
        maxLength={maxLength}
        onSubmitEditing={submit}
        // 填的是路径、目录、名字：不许输入法自作主张改字、改大小写（Gboard 曾把 …/s/work 改成 …/s/works ）
        autoCorrect={false}
        autoCapitalize="none"
        spellCheck={false}
        testID="prompt:input"
        style={[
          styles.promptInput,
          {
            color: c.ink,
            borderColor: c.line2,
            borderRadius: theme.radius.m,
            backgroundColor: c.panel,
            minHeight: theme.hit,
          },
        ]}
      />
      {note ? (
        <Text testID="prompt:note" style={{ color: c.ink3, fontSize: theme.font.size.meta }}>
          {note}
        </Text>
      ) : null}
      <View style={styles.dialogButtons}>
        <Button kind="plain" label={t('app.cancel')} onPress={onClose} />
        <Button label={submitLabel} testID="prompt:ok" onPress={submit} />
      </View>
    </Dialog>
  )
}

const styles = StyleSheet.create({
  scrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopWidth: 1 },
  sheetTitle: { fontSize: 12, paddingHorizontal: 16, paddingVertical: 12 },
  sheetRow: {
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sheetNote: { paddingHorizontal: 16, paddingVertical: 12, lineHeight: 18 },
  sheetNoteTitled: { paddingTop: 0 },
  sheetLabel: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  sheetText: { fontSize: 16, flexShrink: 1 },
  sheetValued: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
    gap: 12,
  },
  sheetGrow: { flexShrink: 0 },
  sheetValue: { flex: 1, fontSize: 15, textAlign: 'right' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  dialog: { alignSelf: 'stretch', borderWidth: 1, maxHeight: '100%' },
  dialogScroll: { flexGrow: 0 },
  dialogFooter: { flexShrink: 0, paddingHorizontal: 20, paddingVertical: 12, borderTopWidth: 1 },
  dialogBody: { padding: 20, gap: 14 },
  dialogTitle: { fontSize: 17, fontWeight: '600' },
  dialogDetail: { fontSize: 14, lineHeight: 20 },
  dialogButtons: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 10 },
  promptInput: { borderWidth: 1, paddingHorizontal: 12, fontSize: 15 },
})
