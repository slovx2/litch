// 后台能力与临时前台执行的纯决策，系统接口在可执行目标中。
public enum InputPolicy {
  public static let waitSeconds: Double = 8
  /// 确需切前台时等待连续键鼠活动短暂停顿的窗口（秒）；后台动作不受此限制。
  public static let foregroundBurstQuietSeconds: Double = 0.6

  /// Chromium/Electron 经实测可通过公开 AXPress 后台触发且不抬窗的语义控件角色。
  public static let chromiumAXPressRoles: Set<String> = [
    "AXButton", "AXLink", "AXCheckBox", "AXRadioButton", "AXMenuItem", "AXTab",
  ]

  /// AX 菜单默认包含 Command；位 3 表示不含 Command，其他三位为 Shift/Option/Control。
  public static func menuShortcutMatches(keyCode: Int, modifiers: Int, combo: KeyCombo) -> Bool {
    guard keyCode == Int(combo.keyCode), modifiers >= 0, modifiers & ~15 == 0 else { return false }
    let flags = (modifiers & 8 == 0 ? Keys.command : 0)
      | (modifiers & 1 != 0 ? Keys.shift : 0)
      | (modifiers & 2 != 0 ? Keys.option : 0)
      | (modifiers & 4 != 0 ? Keys.control : 0)
    return flags == combo.flags
  }

  public static func mouseSelfTestResult(clicked: Bool, scrolled: Bool, frontStable: Bool,
    cursorStable: Bool, userActive: Bool) -> String {
    if userActive { return "interrupted" }
    return clicked && scrolled && frontStable && cursorStable ? "available" : "unavailable"
  }

  public static func syntheticFocusSelfTestResult(clicked: Bool, appRemainedInactive: Bool,
    frontStable: Bool, cursorStable: Bool, userActive: Bool) -> String {
    if userActive { return "interrupted" }
    return clicked && appRemainedInactive && frontStable && cursorStable ? "available" : "unavailable"
  }

  /// Chromium 仅对白名单内且显式声明 AXPress 的语义控件走后台 AXPress，避免空返成功。
  public static func canUseAXPress(chromium: Bool, role: String?, actions: [String]) -> Bool {
    if !chromium { return true }
    guard let role, chromiumAXPressRoles.contains(role) else { return false }
    return actions.contains("AXPress")
  }

  /// Chromium 语义 AXPress 一旦发出，任何非 0 返回（含超时/不确定错误）都不能再补发鼠标点击，避免重复副作用。
  public static func dispatchedAXPressAllowsMouseFallback(axError: Int32) -> Bool {
    _ = axError
    return false
  }

  /// 事件携带的实际接收窗口优先；屏幕矩形重叠不能证明窗口接收了点击。
  public static func mouseRecipient(windowIDs: [Int64], owner: (UInt32) -> Int32?) -> Int32? {
    var seen = Set<UInt32>()
    for value in windowIDs where value > 0 && value <= Int64(UInt32.max) {
      let id = UInt32(value)
      guard seen.insert(id).inserted else { continue }
      if let pid = owner(id), pid > 0 { return pid }
    }
    return nil
  }

  /// AppKit 的菜单快捷键在后台可能被忽略；窗口缺失或使用 Command 时在受控前台发送。
  public static func keyboardNeedsForeground(hasWindow: Bool, flags: UInt64, remoteFocus: Bool = false) -> Bool {
    remoteFocus || !hasWindow || flags & Keys.command != 0
  }

  public static func systemScrollDelta(_ delta: Int32, natural: Bool) -> Int32 {
    natural ? -delta : delta
  }

  public static func needsForeground(action: String, chromium: Bool, mouseReady: Bool,
    syntheticFocusReady: Bool = false, isOverlay: Bool = false) -> Bool {
    switch action {
    case "drag": return true
    case "click":
      if !mouseReady { return true }
      // Chromium 浮动层无法用主窗口 AXMain 校验焦点，保守回退到受保护前台。
      if chromium { return isOverlay || !syntheticFocusReady }
      return false
    case "scroll": return !mouseReady
    default: return false
    }
  }

  /// 进入受保护前台前的阻塞判定：除物理按住和 IME 组字外，避让正在连续进行的打字与鼠标活动。
  public static func foregroundBlockReason(held: Bool, composing: Bool,
    keyboardIdle: Double, pointerIdle: Double) -> String? {
    if held { return "held" }
    if composing { return "composing" }
    if keyboardIdle < foregroundBurstQuietSeconds { return "typing" }
    if pointerIdle < foregroundBurstQuietSeconds { return "pointer" }
    return nil
  }

  /// 前台动作结束后，仅在目标仍为前台且用户未接管/点击/按键时才恢复原应用和焦点。
  public static func shouldRestoreForeground(raised: Bool, targetStillFrontmost: Bool,
    targetCollided: Bool, userTyped: Bool, userClicked: Bool) -> Bool {
    raised && targetStillFrontmost && !targetCollided && !userTyped && !userClicked
  }

  /// 仅在用户未移动真实鼠标且未点击时恢复光标位置，避免拉扯正在移动的指针。
  public static func shouldRestoreCursor(userMovedPointer: Bool, userClicked: Bool) -> Bool {
    !userMovedPointer && !userClicked
  }

  public static func waitResult(elapsed: Double, blocked: Bool, cancelled: Bool) -> String {
    if cancelled { return "cancelled" }
    if !blocked { return "ready" }
    return elapsed >= waitSeconds ? "userActive" : "waiting"
  }
}
