// 看板已有内容时的后台重读：内容区右上角一个很小的呼吸点，浮在内容上、不占位置、不接触摸。
// 读取超过 400ms 才出现，远程设备上频繁的短读取不闪；呼吸跟运行记号同一个钟，偏好减少动态时不动。
import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useT } from '../../ui/i18n'
import { Breathe } from '../../ui/kit/marks'
import { useTheme } from '../../ui/theme'

const DELAY_MS = 400

export function RefreshDot({ active }: { active: boolean }) {
  const t = useT()
  const { c } = useTheme()
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!active) {
      setShown(false)
      return
    }
    const timer = setTimeout(() => setShown(true), DELAY_MS)
    return () => clearTimeout(timer)
  }, [active])
  if (!shown) return null
  return (
    <View
      pointerEvents="none"
      testID="manager-refreshing"
      role="progressbar"
      aria-label={t('manager.refreshing')}
      style={styles.box}
    >
      <Breathe active>
        <View style={[styles.dot, { backgroundColor: c.accent }]} />
      </Breathe>
    </View>
  )
}

const styles = StyleSheet.create({
  box: { position: 'absolute', top: 2, right: 3, zIndex: 1 },
  dot: { width: 6, height: 6, borderRadius: 3 },
})
