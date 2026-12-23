// 确需前台执行时等待物理按住、IME 组字及正在进行的连续键鼠活动短暂停顿；后台动作不受此限。
import AppKit
import ApplicationServices
import LitchComputerUseCore

enum ForegroundExcursion {
  static func run<T>(app: NSRunningApplication, window: AXUIElement?, check: () throws -> Void,
    notice: (String) -> Void, body: () throws -> T) throws -> T {
    let started = ProcessInfo.processInfo.systemUptime
    notice("waitingForIdle")
    waiting: while true {
      try check()
      let held = UserActivity.heldInput()
      let composing = UserActivity.isComposing
      let now = ProcessInfo.processInfo.systemUptime
      let blockReason = InputPolicy.foregroundBlockReason(
        held: held.blocked, composing: composing,
        keyboardIdle: UserActivity.keyboardIdleSeconds(now: now),
        pointerIdle: UserActivity.pointerIdleSeconds(now: now))
      switch InputPolicy.waitResult(elapsed: now - started,
        blocked: blockReason != nil, cancelled: false) {
      case "ready": break waiting
      case "userActive":
        let reason: String
        switch blockReason {
        case "held": reason = "A physical mouse button or key is currently held"
        case "composing": reason = "The currently focused control reports active IME composition"
        case "typing": reason = "Continuous keyboard input is currently active"
        default: reason = "Continuous pointer activity is currently active"
        }
        throw RPCError(.userActive, "\(reason). No foreground input was sent. Release the input or pause briefly, then call get_app_state and retry this step in the same turn; input state is checked again on every attempt. The session is not stopped.")
      default: break
      }
      Thread.sleep(forTimeInterval: 0.05)
    }
    try check()
    guard let previous = NSWorkspace.shared.frontmostApplication,
      previous.bundleIdentifier != "com.apple.loginwindow" else {
      throw RPCError(.userActive, "The desktop is locked or has no foreground app.")
    }
    let oldApp = AXReader.appElement(previous.processIdentifier)
    let oldWindow = AXReader.keyWindow(oldApp)
    let oldFocus: AXUIElement? = AXReader.copy(oldApp, kAXFocusedUIElementAttribute as String)
    let cursor = CGEvent(source: nil)?.location
    let keyboardRevision = UserActivity.keyboardRevision
    let pointerRevision = UserActivity.pointerRevision
    let motionRevision = UserActivity.pointerMotionRevision
    let targetRevision = UserActivity.targetRevision(pid: app.processIdentifier)
    var raised = false
    defer {
      // 用户已切到别处或开始按键/点击时尊重接管，不用恢复动作覆盖用户的新选择。
      let stillFront = NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier
      if InputPolicy.shouldRestoreForeground(
        raised: raised, targetStillFrontmost: stillFront,
        targetCollided: UserActivity.targetRevision(pid: app.processIdentifier) != targetRevision,
        userTyped: UserActivity.keyboardRevision != keyboardRevision,
        userClicked: UserActivity.pointerRevision != pointerRevision),
        !previous.isTerminated {
        do {
          try Apps.activate(previous, window: oldWindow)
          if InputPolicy.shouldRestoreForeground(
            raised: raised,
            targetStillFrontmost: NSWorkspace.shared.frontmostApplication?.processIdentifier == previous.processIdentifier,
            targetCollided: UserActivity.targetRevision(pid: app.processIdentifier) != targetRevision,
            userTyped: UserActivity.keyboardRevision != keyboardRevision,
            userClicked: UserActivity.pointerRevision != pointerRevision) {
            if let oldFocus { AXUIElementSetAttributeValue(oldFocus, kAXFocusedAttribute as CFString, kCFBooleanTrue) }
            // AX 调用返回成功也可能没有恢复焦点；分别核对窗口与元素，不把尝试当作成功。
            let windowOK = oldWindow.map { expected in
              AXReader.keyWindow(oldApp).map { CFEqual($0, expected) } == true
            } ?? true
            let focusOK = oldFocus.map { expected in
              let actual: AXUIElement? = AXReader.copy(oldApp, kAXFocusedUIElementAttribute as String)
              return actual.map { CFEqual($0, expected) } == true
            } ?? true
            // 用户移动过真实光标或点击过就保留其位置，避免拉扯指针，但不因此放弃恢复应用焦点。
            if InputPolicy.shouldRestoreCursor(
              userMovedPointer: UserActivity.pointerMotionRevision != motionRevision,
              userClicked: UserActivity.pointerRevision != pointerRevision),
              let cursor, CGEvent(source: nil)?.location != cursor {
              Input.move(to: cursor)
            }
            notice(windowOK && focusOK ? "restored" : "restoreFailed")
          } else { notice("yielded") }
        } catch { notice("restoreFailed") }
      } else if raised { notice("yielded") }
    }
    let restorePreviewInput = FloatingPreview.passThroughDuringInput()
    defer { restorePreviewInput() }
    // 目标本来就在前台时，没有借用其他应用的焦点，也不该在结束时重置目标自己的焦点。
    raised = previous.processIdentifier != app.processIdentifier
    try Apps.activate(app, window: window)
    if raised { notice("foreground") }
    try check()
    guard UserActivity.targetRevision(pid: app.processIdentifier) == targetRevision,
      UserActivity.keyboardRevision == keyboardRevision,
      UserActivity.pointerRevision == pointerRevision,
      !UserActivity.hasHeldInput, !UserActivity.isComposing else {
      throw RPCError(.userActive, "Input overlapped while activating the target app. Call get_app_state, then retry this step; the session is not stopped.")
    }
    return try body()
  }
}
