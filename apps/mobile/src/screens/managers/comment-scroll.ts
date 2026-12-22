/**
 * 评论页与讨论抽屉的键盘避让纯逻辑：
 * 1. 底部评论栏或抽屉在键盘弹出时去掉系统底栏安全区，避免在键盘上方多出空白条；
 * 2. 视口因键盘弹出/输入框增高变矮，或新回复到达使内容变高时，若用户原本在底部附近（或要求贴底），
 *    计算新的滚动位置以保持最新上下文与回复留在评论栏正上方可见。
 */

export function commentBottomPadding(
  basePadding: number,
  bottomInset: number,
  keyboardShown: boolean,
): number {
  const base = Math.max(0, basePadding)
  const inset = Math.max(0, bottomInset)
  return keyboardShown ? base : base + inset
}

export function isNearCommentBottom({
  offsetY,
  viewportHeight,
  contentHeight,
  threshold = 48,
}: {
  offsetY: number
  viewportHeight: number
  contentHeight: number
  threshold?: number
}): boolean {
  if (viewportHeight <= 0) return false
  return contentHeight - (offsetY + viewportHeight) <= Math.max(0, threshold)
}

export function nextCommentScrollOffset({
  offsetY,
  prevViewportHeight,
  nextViewportHeight,
  prevContentHeight,
  nextContentHeight,
  follow,
  forceEnd = false,
  threshold = 48,
}: {
  offsetY: number
  prevViewportHeight: number
  nextViewportHeight: number
  prevContentHeight: number
  nextContentHeight: number
  /** 是否允许在原本位于底部附近时自动贴底跟随 */
  follow: boolean
  /** 刚切入讨论或刚发出新评论：直接滚到底显示最新上下文 */
  forceEnd?: boolean
  threshold?: number
}): number | null {
  if (nextViewportHeight <= 0 || nextContentHeight <= 0) return null
  const maxOffset = Math.max(0, nextContentHeight - nextViewportHeight)
  if (forceEnd) return Math.abs(maxOffset - offsetY) > 1 ? maxOffset : null
  if (!follow) return null

  const viewportShrank = prevViewportHeight > 0 && nextViewportHeight < prevViewportHeight - 1
  const contentGrew = prevContentHeight > 0 && nextContentHeight > prevContentHeight + 1
  if (!viewportShrank && !contentGrew) return null

  const wasAtBottom = isNearCommentBottom({
    offsetY,
    viewportHeight: prevViewportHeight > 0 ? prevViewportHeight : nextViewportHeight,
    contentHeight: prevContentHeight > 0 ? prevContentHeight : nextContentHeight,
    threshold,
  })
  if (!wasAtBottom) return null
  return Math.abs(maxOffset - offsetY) > 1 ? maxOffset : null
}
