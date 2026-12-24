package com.swmansion.enriched.markdown.segments

import android.app.Activity
import android.content.Context
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.widget.FrameLayout
import com.facebook.react.uimanager.RootView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [35])
class TableHorizontalScrollTest {
  private class TrackingParent(context: Context) : FrameLayout(context), RootView {
    var disallowIntercept = false
    var intercepted = false
    var interceptVerticalSlop = false
    var nativeGestureStarted = 0
    var nativeGestureEnded = 0
    private var downY = 0f
    private val slop = ViewConfiguration.get(context).scaledTouchSlop

    override fun onChildStartedNativeGesture(childView: View?, ev: MotionEvent) {
      nativeGestureStarted += 1
    }

    override fun onChildEndedNativeGesture(childView: View, ev: MotionEvent) {
      nativeGestureEnded += 1
    }

    override fun handleException(t: Throwable) {
      throw t
    }

    override fun requestDisallowInterceptTouchEvent(disallowIntercept: Boolean) {
      this.disallowIntercept = disallowIntercept
      super.requestDisallowInterceptTouchEvent(disallowIntercept)
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
      if (ev.actionMasked == MotionEvent.ACTION_DOWN) {
        disallowIntercept = false
        intercepted = false
        downY = ev.y
      }
      return super.dispatchTouchEvent(ev)
    }

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
      if (interceptVerticalSlop && ev.actionMasked == MotionEvent.ACTION_MOVE && kotlin.math.abs(ev.y - downY) > slop) {
        intercepted = true
        return true
      }
      return false
    }
  }

  private open class FixedSizeView(
    context: Context,
    private val fixedWidth: Int,
    private val fixedHeight: Int,
  ) : View(context) {
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(fixedWidth, fixedHeight)
    }
  }

  private fun event(downTime: Long, time: Long, action: Int, x: Float, y: Float): MotionEvent =
    MotionEvent.obtain(downTime, time, action, x, y, 0)

  @Test fun linkChildReleaseCannotUnlockParentDuringHorizontalDrag() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    val parent = TrackingParent(activity).apply { interceptVerticalSlop = true }
    val scroller = NestedHorizontalScrollView(activity)
    val slop = ViewConfiguration.get(activity).scaledTouchSlop
    var linkDownX = 0f
    var linkDownY = 0f
    // 模拟 CellTextView 处理链接点击：DOWN 时调用 requestDisallowInterceptTouchEvent(true)，
    // 移过 touchSlop 后在 reallowParentInterceptIfLinkReleased 调用 false。
    val linkChild = object : FixedSizeView(activity, 2400, 600) {
      override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
          MotionEvent.ACTION_DOWN -> {
            linkDownX = event.x
            linkDownY = event.y
            this.parent.requestDisallowInterceptTouchEvent(true)
          }
          MotionEvent.ACTION_MOVE -> {
            if (kotlin.math.abs(event.x - linkDownX) > slop || kotlin.math.abs(event.y - linkDownY) > slop) {
              this.parent.requestDisallowInterceptTouchEvent(false)
            }
          }
          MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_UP -> {
            this.parent.requestDisallowInterceptTouchEvent(false)
          }
        }
        return true
      }
    }
    scroller.addView(linkChild, FrameLayout.LayoutParams(2400, 600))
    parent.addView(scroller, FrameLayout.LayoutParams(1000, 600))
    activity.setContentView(parent)
    parent.measure(
      View.MeasureSpec.makeMeasureSpec(1000, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(600, View.MeasureSpec.EXACTLY),
    )
    parent.layout(0, 0, 1000, 600)
    scroller.scrollTo(600, 0)

    val down = 1000L
    parent.dispatchTouchEvent(event(down, down, MotionEvent.ACTION_DOWN, 200f, 300f))
    assertTrue("宽表按下应先禁止父级拦截", parent.disallowIntercept)
    // 斜向偏横：dx > dy 且 dy > slop，修前此处会因 linkChild 解除锁而被父列表抢走
    parent.dispatchTouchEvent(event(down, down + 16, MotionEvent.ACTION_MOVE, 200f, 300f))
    parent.dispatchTouchEvent(event(down, down + 32, MotionEvent.ACTION_MOVE, 200f + slop + 20f, 300f + slop + 6f))
    assertTrue("横向裁决后父级必须保持禁止拦截", parent.disallowIntercept)
    assertFalse("父级竖向列表不得抢走横滑", parent.intercepted)

    parent.dispatchTouchEvent(event(down, down + 48, MotionEvent.ACTION_MOVE, 200f + slop + 120f, 300f + slop + 30f))
    parent.dispatchTouchEvent(event(down, down + 64, MotionEvent.ACTION_MOVE, 200f + slop + 220f, 300f + slop + 50f))
    parent.dispatchTouchEvent(event(down, down + 80, MotionEvent.ACTION_UP, 200f + slop + 220f, 300f + slop + 50f))
    assertFalse("父级竖向列表全程不得拦截", parent.intercepted)
    assertEquals("横滑应通知 RN 取消外层 JS 手势一次", 1, parent.nativeGestureStarted)
    assertEquals("抬手应通知 RN 结束原生手势一次", 1, parent.nativeGestureEnded)
    assertTrue("向右拖动应减小 scrollX（实际=${scroller.scrollX}）", scroller.scrollX < 500)
    activity.finish()
  }

  @Test fun verticalDragHandsGestureBackToParent() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    val parent = TrackingParent(activity).apply { interceptVerticalSlop = true }
    val scroller = NestedHorizontalScrollView(activity)
    val child = FixedSizeView(activity, 2400, 600).apply { isClickable = true }
    val slop = ViewConfiguration.get(activity).scaledTouchSlop
    scroller.addView(child, FrameLayout.LayoutParams(2400, 600))
    parent.addView(scroller, FrameLayout.LayoutParams(1000, 600))
    activity.setContentView(parent)
    parent.measure(
      View.MeasureSpec.makeMeasureSpec(1000, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(600, View.MeasureSpec.EXACTLY),
    )
    parent.layout(0, 0, 1000, 600)
    scroller.scrollTo(400, 0)

    val down = 2000L
    parent.dispatchTouchEvent(event(down, down, MotionEvent.ACTION_DOWN, 500f, 300f))
    assertTrue(parent.disallowIntercept)
    parent.dispatchTouchEvent(event(down, down + 16, MotionEvent.ACTION_MOVE, 504f, 300f + slop + 20f))
    assertFalse("竖向主方向必须交还父级拦截权", parent.disallowIntercept)
    parent.dispatchTouchEvent(event(down, down + 32, MotionEvent.ACTION_MOVE, 506f, 300f + slop + 80f))
    assertTrue("父级应在下一帧接管竖向滚动", parent.intercepted)
    assertEquals("竖向拖动期间表格 scrollX 不变", 400, scroller.scrollX)
    activity.finish()
  }

  @Test fun narrowTableDoesNotBlockParentIntercept() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    val parent = TrackingParent(activity)
    val scroller = NestedHorizontalScrollView(activity)
    val child = FixedSizeView(activity, 600, 400).apply { isClickable = true }
    scroller.addView(child, FrameLayout.LayoutParams(600, 400))
    parent.addView(scroller, FrameLayout.LayoutParams(1000, 400))
    activity.setContentView(parent)
    parent.measure(
      View.MeasureSpec.makeMeasureSpec(1000, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY),
    )
    parent.layout(0, 0, 1000, 400)

    parent.dispatchTouchEvent(event(3000L, 3000L, MotionEvent.ACTION_DOWN, 300f, 200f))
    assertFalse("不可横滚的窄表不得禁止父级拦截", parent.disallowIntercept)
    activity.finish()
  }
}
