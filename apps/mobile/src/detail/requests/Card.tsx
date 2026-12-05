// 请求卡片共用的部分：答复（session.respond，发出去到卡片消失之间不能再点第二次）、卡片的外框、
// 底下那一行（没答复成的原因、后面还排着几个）。卡片排在输入区上面，最高到 maxHeight：
// 内容多的在里面自己滚；空间充足时按钮贴底，短卡片把按钮也放进滚动区，优先露出输入框。
import type { RequestView } from '@litch/core'
import { createContext, type ReactNode, useContext, useRef, useState } from 'react'
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native'
import { whyNot } from '../../../../../packages/ui/src/app/errors.ts'
import { useChannel } from '../../shell/services'
import { useT } from '../../ui/i18n'
import { Icon } from '../../ui/kit/Icon'
import { KeyboardCardScrollView } from '../../ui/kit/KeyboardCardScrollView'
import { StatusShape } from '../../ui/kit/marks'
import { useTheme } from '../../ui/theme'

export interface CardProps<R extends RequestView = RequestView> {
  deviceId: string
  sessionId: string
  request: R
  /** 这个请求后面还排着几个 */
  waiting: number
}

export interface Choice {
  optionId?: string
  /** 附在决定上的一句说明 */
  note?: string
  answers?: Record<string, string[]>
  values?: Record<string, unknown>
}

/** 卡片最高多少（外面按屏幕和键盘算好给进来） */
export const CardHeight = createContext(320)

/** 卡片套在另一张等待色的卡片里（父会话里的“子会话待处理”）：不画自己的外框和底色，不套两层 */
export const CardNested = createContext(false)

export function showGoneRequest(error: unknown, t: ReturnType<typeof useT>): boolean {
  if ((error as { text?: { key?: string } } | null)?.text?.key !== 'request.gone') return false
  Alert.alert(t('request.gone'))
  return true
}

export function useRespond({ deviceId, sessionId, request }: CardProps) {
  const channel = useChannel()
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 发出去了还没有结果。busy 要等重画才变，这里当场就记下：定时前进和手指挤在一起也只发一次 */
  const sending = useRef(false)
  const begin = () => {
    if (sending.current) return false
    sending.current = true
    setBusy(true)
    setError(null)
    return true
  }
  const end = () => {
    sending.current = false
    setBusy(false)
  }
  const respond = (choice: Choice) => {
    if (!begin()) return
    channel
      .command('session.respond', { deviceId, sessionId, requestId: request.id, ...choice })
      .catch((failure: unknown) => {
        // 成功的话卡片会随着请求一起消失，不用把 busy 放开
        end()
        if (showGoneRequest(failure, t)) return
        setError(t('request.failed', { reason: whyNot(failure, t) }))
      })
  }
  return { busy, error, setError, respond, begin, end }
}

export function Card({
  title,
  right,
  children,
  actions,
  waiting,
  error,
  testID,
}: {
  title: string
  /** 标题行右边的小字（第几题共几题） */
  right?: string
  children: ReactNode
  /** 底下那排按钮 */
  actions: ReactNode
  waiting: number
  error: string | null
  testID: string
}) {
  const theme = useTheme()
  const t = useT()
  const maxHeight = useContext(CardHeight)
  const nested = useContext(CardNested)
  const [headHeight, setHeadHeight] = useState(40)
  const [actionsHeight, setActionsHeight] = useState(60)
  const [footHeight, setFootHeight] = useState(0)
  // 按钮在窄屏会折成多行；短卡片若仍固定它们，正文可能连一行输入框都放不下。
  const scrollActions =
    maxHeight - headHeight - actionsHeight - (error || waiting > 0 ? footHeight : 0) <
    theme.hit * 2 + 16
  const { c } = theme
  const buttons = (
    <View
      onLayout={(event) => setActionsHeight(event.nativeEvent.layout.height)}
      style={[styles.actions, { borderTopColor: c.line1 }]}
    >
      {actions}
    </View>
  )
  return (
    <View
      testID={testID}
      style={[
        styles.card,
        nested
          ? [styles.nested, { maxHeight, borderTopColor: c.line1 }]
          : {
              maxHeight,
              backgroundColor: c.raised,
              borderColor: c.wait,
              borderRadius: theme.radius.l,
            },
      ]}
    >
      <View
        testID={`${testID}:head`}
        onLayout={(event) => setHeadHeight(event.nativeEvent.layout.height)}
        style={[styles.head, { borderBottomColor: c.line1 }]}
      >
        <StatusShape status="waiting" size={12} />
        <Text numberOfLines={2} style={[styles.title, { color: c.ink }]}>
          {title}
        </Text>
        {right ? (
          <Text style={[styles.right, { color: c.ink3, fontFamily: theme.font.mono }]}>
            {right}
          </Text>
        ) : null}
      </View>
      <KeyboardCardScrollView
        testID={`${testID}:body`}
        style={styles.body}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
      >
        <View style={styles.bodyIn}>{children}</View>
        {scrollActions ? buttons : null}
      </KeyboardCardScrollView>
      {scrollActions ? null : buttons}
      {error || waiting > 0 ? (
        <View
          testID={`${testID}:foot`}
          onLayout={(event) => setFootHeight(event.nativeEvent.layout.height)}
          style={styles.foot}
        >
          {error ? (
            <Text testID={`${testID}:error`} style={[styles.footText, { color: c.err }]}>
              {error}
            </Text>
          ) : null}
          {waiting > 0 ? (
            <Text style={[styles.footText, { color: c.ink3 }]}>
              {t('request.more', { count: waiting })}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

/** 卡片上的按钮。primary 实心（主要动作），danger 红框（拒绝并停下），别的只有边框 */
export function CardButton({
  label,
  symbol,
  onPress,
  onLongPress,
  kind = 'plain',
  disabled,
  testID,
}: {
  label: string
  symbol?: 'check' | 'close' | 'clock'
  onPress(): void
  onLongPress?(): void
  kind?: 'primary' | 'plain' | 'danger' | 'ghost'
  disabled?: boolean
  testID?: string
}) {
  const theme = useTheme()
  const { c } = theme
  const bg = kind === 'primary' ? c.accentSolid : 'transparent'
  const fg =
    kind === 'primary' ? c.onAccent : kind === 'danger' ? c.err : kind === 'ghost' ? c.ink2 : c.ink
  const border = kind === 'danger' ? c.err : kind === 'ghost' ? c.line1 : c.line3
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      testID={testID}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [
        styles.button,
        {
          minHeight: theme.hit - 4,
          backgroundColor: bg,
          borderColor: border,
          borderRadius: theme.radius.m,
          opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
        },
      ]}
    >
      {symbol ? <Icon name={symbol} size={14} color={fg} /> : null}
      <Text style={[styles.buttonText, { color: fg }]}>{label}</Text>
    </Pressable>
  )
}

/** 卡片里一段等宽的原文：命令、参数、网址。折行显示，长的随卡片一起滚 */
export function Well({ children }: { children: string }) {
  const theme = useTheme()
  return (
    <View
      style={[
        styles.well,
        {
          backgroundColor: theme.c.sunken,
          borderColor: theme.c.line1,
          borderRadius: theme.radius.l,
        },
      ]}
    >
      <Text
        selectable
        style={[styles.wellText, { color: theme.c.ink, fontFamily: theme.font.mono }]}
      >
        {children}
      </Text>
    </View>
  )
}

/** 一行“名目：值” */
export function Meta({ label, value }: { label: string; value: string }) {
  const theme = useTheme()
  return (
    <Text style={[styles.meta, { color: theme.c.ink2 }]}>
      {label} <Text style={{ color: theme.c.ink, fontFamily: theme.font.mono }}>{value}</Text>
    </Text>
  )
}

export function Why({ children, tone }: { children: string; tone?: 'err' }) {
  const { c } = useTheme()
  return <Text style={[styles.why, { color: tone === 'err' ? c.err : c.ink2 }]}>{children}</Text>
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 8,
    marginBottom: 6,
    borderWidth: 1,
    borderLeftWidth: 3,
    overflow: 'hidden',
  },
  nested: {
    marginHorizontal: 0,
    marginBottom: 0,
    borderWidth: 0,
    borderLeftWidth: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { flex: 1, fontSize: 14, fontWeight: '600' },
  right: { fontSize: 11 },
  body: { flexGrow: 0, flexShrink: 1 },
  bodyIn: { paddingHorizontal: 12, paddingVertical: 8, gap: 8 },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  foot: { paddingHorizontal: 12, paddingBottom: 8, gap: 2 },
  footText: { fontSize: 12 },
  button: {
    paddingHorizontal: 12,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: { fontSize: 14, fontWeight: '600' },
  well: { borderWidth: 1 },
  wellText: { fontSize: 12, lineHeight: 17, padding: 8 },
  meta: { fontSize: 13 },
  why: { fontSize: 13, lineHeight: 19 },
})
