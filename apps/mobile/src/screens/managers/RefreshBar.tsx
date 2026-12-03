// 看板已有内容时的后台重读：页签行下沿一条细进度条，浮在内容上、不占位置、不接触摸。
// 短于 300ms 的读取不显示，免得一闪；偏好减少动态时是一条不动的淡色线。
import { useEffect, useRef, useState } from 'react'
import { Animated, Easing, StyleSheet, View } from 'react-native'
import { useT } from '../../ui/i18n'
import { useTheme } from '../../ui/theme'
import { motionReduced } from './card-motion'

const DELAY_MS = 300

export function RefreshBar({ active }: { active: boolean }) {
  const t = useT()
  const { c } = useTheme()
  const [shown, setShown] = useState(false)
  const [width, setWidth] = useState(0)
  const run = useRef(new Animated.Value(0)).current
  useEffect(() => {
    if (!active) {
      setShown(false)
      return
    }
    const timer = setTimeout(() => setShown(true), DELAY_MS)
    return () => clearTimeout(timer)
  }, [active])
  const still = motionReduced()
  useEffect(() => {
    if (!shown || still) return
    run.setValue(0)
    const loop = Animated.loop(
      Animated.timing(run, {
        toValue: 1,
        duration: 1200,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      }),
    )
    loop.start()
    return () => loop.stop()
  }, [shown, still, run])
  if (!shown) return null
  const segment = width * 0.3
  return (
    <View
      pointerEvents="none"
      testID="manager-refreshing"
      role="progressbar"
      aria-label={t('manager.refreshing')}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={styles.bar}
    >
      {still ? (
        <View style={[styles.fill, { backgroundColor: c.accent, opacity: 0.5 }]} />
      ) : (
        <Animated.View
          style={[
            styles.segment,
            {
              width: segment,
              backgroundColor: c.accent,
              transform: [
                {
                  translateX: run.interpolate({
                    inputRange: [0, 1],
                    outputRange: [-segment, width],
                  }),
                },
              ],
            },
          ]}
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 2,
    overflow: 'hidden',
    zIndex: 1,
  },
  fill: { flex: 1 },
  segment: { position: 'absolute', top: 0, bottom: 0, left: 0 },
})
