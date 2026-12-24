package dev.litch.scroll

import android.content.Context
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.abs

/**
 * 水平滚动手势仲裁核心：纯 Android View 逻辑，供 ExpoView 包装层与原生单元测试共用。
 *
 * React Native 的 ReactHorizontalScrollView 在 ACTION_DOWN 时不会禁止父级拦截：
 * 真实手指起手存在 16–56ms 未超过 touchSlop 的停顿/微动，外层 Pressable 在 JS 线程
 * 成为 JSResponder 后会拦截后续 MOVE 并取消横向滚动；同时轻微斜滑也会被外层竖向列表抢走。
 * 这里在子视图可横向滚动时于 ACTION_DOWN 先禁止父级拦截，直到位移超过 touchSlop 后按主方向裁决：
 * 竖向交还父列表并取消子视图，横向锁定父级，保留子 ScrollView 原生滚动、惯性与 RN 通知。
 */
internal class HorizontalScrollGuardDelegate(
  private val host: ViewGroup,
) {
  private val touchSlop = ViewConfiguration.get(host.context).scaledTouchSlop
  private var activePointerId = MotionEvent.INVALID_POINTER_ID
  private var downX = 0f
  private var downY = 0f
  private var deciding = false
  private var horizontal = false
  private var vertical = false

  fun shouldSwallowDisallowIntercept(disallowIntercept: Boolean): Boolean {
    if (deciding || horizontal) {
      if (disallowIntercept) host.parent?.requestDisallowInterceptTouchEvent(true)
      return true
    }
    return false
  }

  fun dispatchTouchEvent(
    ev: MotionEvent,
    superDispatch: (MotionEvent) -> Boolean,
  ): Boolean {
    when (ev.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        activePointerId = ev.getPointerId(0)
        downX = ev.x
        downY = ev.y
        horizontal = false
        vertical = false
        deciding = hasHorizontalScroller(host)
        if (deciding) host.parent?.requestDisallowInterceptTouchEvent(true)
      }

      MotionEvent.ACTION_MOVE -> {
        if (vertical) return true
        if (deciding) {
          val index = ev.findPointerIndex(activePointerId)
          if (index >= 0) {
            val dx = abs(ev.getX(index) - downX)
            val dy = abs(ev.getY(index) - downY)
            if (dx > touchSlop || dy > touchSlop) {
              deciding = false
              if (dy > dx) {
                vertical = true
                host.parent?.requestDisallowInterceptTouchEvent(false)
                // 父级要到下一次 MOVE 才接管；先取消子视图，避免横向滚动容器或单元格误触发。
                val cancel = MotionEvent.obtain(ev).apply { action = MotionEvent.ACTION_CANCEL }
                superDispatch(cancel)
                cancel.recycle()
                return true
              } else {
                horizontal = true
                host.parent?.requestDisallowInterceptTouchEvent(true)
              }
            }
          }
        }
      }

      MotionEvent.ACTION_POINTER_UP -> {
        val pointerIndex = ev.actionIndex
        if (ev.getPointerId(pointerIndex) == activePointerId) {
          val nextIndex = if (pointerIndex == 0) 1 else 0
          if (nextIndex < ev.pointerCount) {
            activePointerId = ev.getPointerId(nextIndex)
            downX = ev.getX(nextIndex)
            downY = ev.getY(nextIndex)
          }
        }
      }

      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        deciding = false
        horizontal = false
        vertical = false
        activePointerId = MotionEvent.INVALID_POINTER_ID
      }
    }
    return superDispatch(ev)
  }

  fun isVerticalHandoff(): Boolean = vertical

  private fun hasHorizontalScroller(group: ViewGroup): Boolean {
    for (i in 0 until group.childCount) {
      val child: View = group.getChildAt(i)
      if (child.canScrollHorizontally(1) || child.canScrollHorizontally(-1)) return true
      if (child is ViewGroup && hasHorizontalScroller(child)) return true
    }
    return false
  }
}

/** 包在 HTML 表格的横向 ScrollView 外层的原生视图。 */
class NestedHorizontalScrollGuardView(
  context: Context,
  appContext: AppContext,
) : ExpoView(context, appContext) {
  private val guard = HorizontalScrollGuardDelegate(this)

  // 子节点由 React Native/Yoga 决定尺寸与位置；不让 ExpoView 基类 LinearLayout 二次测量或重排子节点。
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    // React Native 已逐个布局子节点。
  }

  override fun requestDisallowInterceptTouchEvent(disallowIntercept: Boolean) {
    if (guard.shouldSwallowDisallowIntercept(disallowIntercept)) return
    super.requestDisallowInterceptTouchEvent(disallowIntercept)
  }

  override fun dispatchTouchEvent(ev: MotionEvent): Boolean =
    guard.dispatchTouchEvent(ev) { super.dispatchTouchEvent(it) }

  override fun onTouchEvent(ev: MotionEvent): Boolean =
    if (guard.isVerticalHandoff()) true else super.onTouchEvent(ev)
}
