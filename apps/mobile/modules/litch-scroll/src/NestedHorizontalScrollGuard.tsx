import { requireNativeViewManager } from 'expo-modules-core'
import type { ReactNode } from 'react'
import { Platform, type ViewProps } from 'react-native'

export interface NestedHorizontalScrollGuardProps extends ViewProps {
  children: ReactNode
}

const AndroidGuard =
  Platform.OS === 'android'
    ? requireNativeViewManager<NestedHorizontalScrollGuardProps>('LitchScroll')
    : null

/** Android 上保护宽 HTML 表格的横向 ScrollView 不被外层 Pressable 或竖向列表抢走手势。 */
export function NestedHorizontalScrollGuard({
  children,
  ...props
}: NestedHorizontalScrollGuardProps) {
  if (!AndroidGuard) return <>{children}</>
  return <AndroidGuard {...props}>{children}</AndroidGuard>
}
