package dev.litch.scroll

import android.app.Activity
import android.content.Context
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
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
class NestedHorizontalScrollGuardTest {
  /** 模拟外层 Pressable（JSResponder 在按下后很快生效并尝试拦截任何 MOVE）以及外层竖向列表。 */
  private class SimulatedPressableParent(context: Context) : FrameLayout(context) {
    var disallowIntercept = false
    var pressableIntercepted = false
    var jsResponderActive = false

    override fun requestDisallowInterceptTouchEvent(disallowIntercept: Boolean) {
      this.disallowIntercept = disallowIntercept
      super.requestDisallowInterceptTouchEvent(disallowIntercept)
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
      if (ev.actionMasked == MotionEvent.ACTION_DOWN) {
        disallowIntercept = false
        pressableIntercepted = false
        jsResponderActive = false
      }
      return super.dispatchTouchEvent(ev)
    }

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
      if (jsResponderActive && ev.actionMasked != MotionEvent.ACTION_UP) {
        pressableIntercepted = true
        return true
      }
      return false
    }
  }

  private fun event(downTime: Long, time: Long, action: Int, x: Float, y: Float): MotionEvent =
    MotionEvent.obtain(downTime, time, action, x, y, 0)

  private class FixedSizeView(
    context: Context,
    private val fixedWidth: Int,
    private val fixedHeight: Int,
  ) : View(context) {
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(fixedWidth, fixedHeight)
    }
  }

  private class TestGuardHost(context: Context) : FrameLayout(context) {
    private val guard = HorizontalScrollGuardDelegate(this)

    override fun requestDisallowInterceptTouchEvent(disallowIntercept: Boolean) {
      if (guard.shouldSwallowDisallowIntercept(disallowIntercept)) return
      super.requestDisallowInterceptTouchEvent(disallowIntercept)
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean =
      guard.dispatchTouchEvent(ev) { super.dispatchTouchEvent(it) }

    override fun onTouchEvent(ev: MotionEvent): Boolean =
      if (guard.isVerticalHandoff()) true else super.onTouchEvent(ev)
  }

  private fun buildWideTable(activity: Activity, contentWidth: Int): Triple<SimulatedPressableParent, TestGuardHost, HorizontalScrollView> {
    val parent = SimulatedPressableParent(activity)
    val guard = TestGuardHost(activity)
    val hsv = HorizontalScrollView(activity)
    val content = FixedSizeView(activity, contentWidth, 800).apply { isClickable = true }
    hsv.addView(content, FrameLayout.LayoutParams(contentWidth, 800))
    guard.addView(hsv, FrameLayout.LayoutParams(984, 800))
    parent.addView(guard, FrameLayout.LayoutParams(984, 800))
    activity.setContentView(parent)
    parent.measure(
      View.MeasureSpec.makeMeasureSpec(984, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY),
    )
    parent.layout(0, 0, 984, 800)
    hsv.measure(
      View.MeasureSpec.makeMeasureSpec(984, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY),
    )
    hsv.layout(0, 0, 984, 800)
    return Triple(parent, guard, hsv)
  }

  @Test fun realFingerDwellSwipesInMiddleBeatPressableJsResponder() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    val (parent, _, hsv) = buildWideTable(activity, 1980)
    hsv.scrollTo(680, 0)

    // 重放真实手指 swipe 2（起手 56ms 停顿，期间 JSResponder 生效；随后左滑 -329px、竖偏 +59px）
    val t1 = 1000L
    parent.dispatchTouchEvent(event(t1, t1, MotionEvent.ACTION_DOWN, 684f, 400f))
    assertTrue("可横滚宽表按下时必须立即禁止外层 Pressable 拦截", parent.disallowIntercept)
    parent.jsResponderActive = true
    val swipe2 = listOf(
      Triple(8L, 684f, 400f),
      Triple(16L, 684f, 400f),
      Triple(56L, 684f, 400f),
      Triple(72L, 672f, 401f),
      Triple(81L, 657f, 403f),
      Triple(89L, 639f, 405f),
      Triple(105L, 607f, 411f),
      Triple(137L, 547f, 427f),
      Triple(170L, 473f, 446f),
      Triple(218L, 355f, 459f),
    )
    for ((dt, x, y) in swipe2) {
      parent.dispatchTouchEvent(event(t1, t1 + dt, MotionEvent.ACTION_MOVE, x, y))
    }
    parent.dispatchTouchEvent(event(t1, t1 + 220L, MotionEvent.ACTION_UP, 355f, 459f))
    assertFalse("外层 Pressable 不得拦截横滑", parent.pressableIntercepted)
    assertTrue("左滑后 scrollX 应增大到右侧列（实际=${hsv.scrollX}）", hsv.scrollX > 900)

    // 紧接着重放 swipe 1（起手 16ms 停顿，右滑 +331px，竖偏 +18px）：往回可滑且无弹回
    val afterLeft = hsv.scrollX
    val t2 = 2000L
    parent.dispatchTouchEvent(event(t2, t2, MotionEvent.ACTION_DOWN, 506f, 400f))
    parent.jsResponderActive = true
    val swipe1 = listOf(
      Triple(16L, 506f, 400f),
      Triple(32L, 533f, 399f),
      Triple(48L, 561f, 396f),
      Triple(145L, 653f, 400f),
      Triple(226L, 731f, 403f),
      Triple(769L, 837f, 418f),
    )
    for ((dt, x, y) in swipe1) {
      parent.dispatchTouchEvent(event(t2, t2 + dt, MotionEvent.ACTION_MOVE, x, y))
    }
    parent.dispatchTouchEvent(event(t2, t2 + 770L, MotionEvent.ACTION_UP, 837f, 418f))
    assertFalse("外层 Pressable 不得拦截往回横滑", parent.pressableIntercepted)
    assertTrue("右滑后 scrollX 应明显回退（before=$afterLeft after=${hsv.scrollX}）", hsv.scrollX < afterLeft - 200)
    activity.finish()
  }

  @Test fun verticalDragReleasesParentDisallow() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    val (parent, _, hsv) = buildWideTable(activity, 1980)
    val slop = ViewConfiguration.get(activity).scaledTouchSlop
    hsv.scrollTo(500, 0)

    val t = 3000L
    parent.dispatchTouchEvent(event(t, t, MotionEvent.ACTION_DOWN, 500f, 400f))
    assertTrue(parent.disallowIntercept)
    parent.dispatchTouchEvent(event(t, t + 16, MotionEvent.ACTION_MOVE, 504f, 400f + slop + 20f))
    assertFalse("竖滑主方向必须释放父级拦截权", parent.disallowIntercept)
    assertEquals("竖滑不改变横向偏移", 500, hsv.scrollX)
    activity.finish()
  }

  @Test fun narrowTableLeavesParentUnblocked() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    val (parent, _, _) = buildWideTable(activity, 600)
    parent.dispatchTouchEvent(event(4000L, 4000L, MotionEvent.ACTION_DOWN, 300f, 300f))
    assertFalse("窄表不可横滚时不得禁止父级拦截", parent.disallowIntercept)
    activity.finish()
  }
}
