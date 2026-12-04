// 看板后台重读的提示：右上角一个很小的呼吸点，不占布局高度。
// 读取持续超过 APPEAR_MS 才淡入；结束后再留 LINGER_MS 才淡出，
// 远程设备上接连的短刷新合成一次，不会一闪一闪。
import { useEffect, useState } from 'react'
import { useT } from '../app/appearance.ts'

/** 读取要持续这么久才出现 */
const APPEAR_MS = 400
/** 读取结束后再亮多久：这段时间里又开始读，就当同一次 */
const LINGER_MS = 800

export function RefreshDot({ active }: { active: boolean }) {
  const t = useT()
  const [on, setOn] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setOn(active), active ? APPEAR_MS : LINGER_MS)
    return () => clearTimeout(timer)
  }, [active])
  return (
    <span
      className="mg-refresh-dot"
      data-on={on || undefined}
      role="status"
      aria-label={on ? t('manager.refreshing') : undefined}
      title={t('manager.refreshing')}
    >
      <i aria-hidden="true" />
    </span>
  )
}
