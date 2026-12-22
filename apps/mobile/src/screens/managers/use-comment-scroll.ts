// 评论滚动区的上下文跟随：正序时间线（完整讨论页与讨论抽屉）在键盘弹起、多行输入框长高、
// 切入讨论或发出新评论时，保持最新回复贴在评论栏上方可见；用户手动往上翻看历史正文或回复时不抢滚动。
import { type RefObject, useCallback, useEffect, useRef } from 'react'
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import type { KeyboardAwareScrollViewRef } from 'react-native-keyboard-controller'
import { isNearCommentBottom, nextCommentScrollOffset } from './comment-scroll'

export function useCommentScrollFollow({
  scroll,
  follow = true,
  stickOnEnable = false,
  revealTrigger = 0,
}: {
  scroll: RefObject<KeyboardAwareScrollViewRef | null>
  /** 是否在底部附近自动跟随视口变矮与内容增长 */
  follow?: boolean
  /** 从 false 切到 true（或首次挂载即为 true）时先滚到底部 */
  stickOnEnable?: boolean
  /** 外部递增触发一次强制滚到底（例如抽屉内提交新评论） */
  revealTrigger?: number
}) {
  const offsetY = useRef(0)
  const viewportHeight = useRef(0)
  const contentHeight = useRef(0)
  const pendingEnd = useRef(stickOnEnable && follow)
  const wasFollow = useRef(follow)
  const prevTrigger = useRef(revealTrigger)

  const applyScroll = useCallback(
    (target: number) => {
      offsetY.current = target
      scroll.current?.scrollTo({ y: target, animated: false })
    },
    [scroll],
  )

  const revealEndNow = useCallback(() => {
    pendingEnd.current = true
    const target = nextCommentScrollOffset({
      offsetY: offsetY.current,
      prevViewportHeight: viewportHeight.current,
      nextViewportHeight: viewportHeight.current,
      prevContentHeight: contentHeight.current,
      nextContentHeight: contentHeight.current,
      follow: true,
      forceEnd: true,
    })
    if (target !== null) applyScroll(target)
  }, [applyScroll])

  useEffect(() => {
    if (stickOnEnable && follow && !wasFollow.current) {
      revealEndNow()
    } else if (!follow) {
      pendingEnd.current = false
    }
    wasFollow.current = follow
  }, [follow, stickOnEnable, revealEndNow])

  useEffect(() => {
    if (revealTrigger !== prevTrigger.current) {
      prevTrigger.current = revealTrigger
      revealEndNow()
    }
  }, [revealTrigger, revealEndNow])

  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const nextHeight = event.nativeEvent.layout.height
      const prevHeight = viewportHeight.current
      viewportHeight.current = nextHeight
      const force = pendingEnd.current && contentHeight.current > 0
      const target = nextCommentScrollOffset({
        offsetY: offsetY.current,
        prevViewportHeight: prevHeight,
        nextViewportHeight: nextHeight,
        prevContentHeight: contentHeight.current,
        nextContentHeight: contentHeight.current,
        follow,
        forceEnd: force,
      })
      if (force) pendingEnd.current = false
      if (target !== null) applyScroll(target)
    },
    [follow, applyScroll],
  )

  const onContentSizeChange = useCallback(
    (_width: number, nextHeight: number) => {
      const prevHeight = contentHeight.current
      contentHeight.current = nextHeight
      const force = pendingEnd.current && viewportHeight.current > 0
      const target = nextCommentScrollOffset({
        offsetY: offsetY.current,
        prevViewportHeight: viewportHeight.current,
        nextViewportHeight: viewportHeight.current,
        prevContentHeight: prevHeight,
        nextContentHeight: nextHeight,
        follow,
        forceEnd: force,
      })
      if (force) pendingEnd.current = false
      if (target !== null) applyScroll(target)
    },
    [follow, applyScroll],
  )

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = event.nativeEvent.contentOffset.y
    offsetY.current = y
    if (
      pendingEnd.current &&
      viewportHeight.current > 0 &&
      contentHeight.current > 0 &&
      !isNearCommentBottom({
        offsetY: y,
        viewportHeight: viewportHeight.current,
        contentHeight: contentHeight.current,
      })
    ) {
      pendingEnd.current = false
    }
  }, [])

  return { onLayout, onContentSizeChange, onScroll, scrollToEnd: revealEndNow }
}
