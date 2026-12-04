// issue 第二版的底部弹层（快速记录、issue 选择器）：凸起底色、顶部圆角，背后压暗，点暗处或系统返回关闭。
// 键盘弹起时整块上移（ModalKeyboardArea）。带把手的（快速记录）标题行右侧有 ✕，上拖把手到全屏、下拖收回或关闭；
// 不带把手的（选择器）只有一行标题。
import { type ReactNode, useRef, useState } from 'react'
import { Modal, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useT } from '../../../ui/i18n'
import { ModalKeyboardArea } from '../../../ui/kit/ModalKeyboardArea'
import { useTheme } from '../../../ui/theme'

/** 拖过这么远才换档，免得点把手时误触 */
const SNAP = 40

export function BottomSheet({
  title,
  ratio,
  handle,
  onClose,
  testID,
  children,
}: {
  title: string
  /** 默认档占屏高的比例 */
  ratio: number
  /** 顶上的把手和 ✕（快速记录） */
  handle?: boolean
  onClose(): void
  testID?: string
  children: ReactNode
}) {
  const t = useT()
  const { c, font, radius } = useTheme()
  const insets = useSafeAreaInsets()
  const [full, setFull] = useState(false)
  const state = useRef({ full, onClose })
  state.current = { full, onClose }
  const drag = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderRelease: (_, g) => {
        if (g.dy < -SNAP) setFull(true)
        else if (g.dy > SNAP) {
          if (state.current.full) setFull(false)
          else state.current.onClose()
        }
      },
    }),
  ).current
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <ModalKeyboardArea style={styles.bottom}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('manager.discussionClose')}
          onPress={onClose}
          style={[StyleSheet.absoluteFill, { backgroundColor: c.scrim }]}
        />
        <View
          testID={testID}
          style={[
            styles.sheet,
            {
              height: full ? '100%' : `${Math.round(ratio * 100)}%`,
              paddingTop: handle ? 0 : 10,
              paddingBottom: insets.bottom,
              borderTopLeftRadius: full ? 0 : radius.l,
              borderTopRightRadius: full ? 0 : radius.l,
              backgroundColor: c.raised,
            },
          ]}
        >
          {handle ? (
            <View {...drag.panHandlers} style={styles.grip} testID={`${testID}:grip`}>
              <View style={[styles.bar, { backgroundColor: c.line3 }]} />
            </View>
          ) : null}
          <View style={styles.head}>
            <Text
              style={{
                flex: 1,
                color: c.ink,
                fontSize: handle ? 16 : font.size.body,
                fontWeight: '600',
              }}
            >
              {title}
            </Text>
            {handle ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('manager.discussionClose')}
                hitSlop={10}
                testID={`${testID}:close`}
                onPress={onClose}
              >
                <Text style={{ color: c.ink2, fontSize: 18 }}>✕</Text>
              </Pressable>
            ) : null}
          </View>
          {children}
        </View>
      </ModalKeyboardArea>
    </Modal>
  )
}

const styles = StyleSheet.create({
  bottom: { justifyContent: 'flex-end' },
  sheet: { maxHeight: '100%' },
  grip: { alignItems: 'center', paddingTop: 8, paddingBottom: 6 },
  bar: { width: 40, height: 4, borderRadius: 2 },
  head: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingBottom: 8 },
})
