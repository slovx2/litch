import XCTest
@testable import LitchComputerUseCore

final class InputPolicyTests: XCTestCase {
  func testMenuShortcutRequiresExactKeyAndModifiers() {
    let combo = KeyCombo(keyCode: 0, flags: Keys.command)
    XCTAssertTrue(InputPolicy.menuShortcutMatches(keyCode: 0, modifiers: 0, combo: combo))
    for modifiers in [1, 2, 4, 8, 16, -1] {
      XCTAssertFalse(InputPolicy.menuShortcutMatches(keyCode: 0, modifiers: modifiers, combo: combo))
    }
    XCTAssertFalse(InputPolicy.menuShortcutMatches(keyCode: 1, modifiers: 0, combo: combo))
    XCTAssertTrue(InputPolicy.menuShortcutMatches(keyCode: 0, modifiers: 7,
      combo: KeyCombo(keyCode: 0, flags: Keys.command | Keys.shift | Keys.option | Keys.control)))
  }
  func testMouseRecipientUsesTheEventWindowNotAnOverlappingWindow() {
    let owners: [UInt32: Int32] = [10: 100, 20: 200]
    XCTAssertEqual(InputPolicy.mouseRecipient(windowIDs: [10, 10, 10], owner: { owners[$0] }), 100)
    XCTAssertEqual(InputPolicy.mouseRecipient(windowIDs: [0, 10], owner: { owners[$0] }), 100)
  }
  func testMouseRecipientRejectsInvalidOrMissingWindowIdentifiers() {
    var queried: [UInt32] = []
    XCTAssertNil(InputPolicy.mouseRecipient(windowIDs: [-1, 0, Int64(UInt32.max) + 1, 12, 12], owner: {
      queried.append($0); return nil
    }))
    XCTAssertEqual(queried, [12])
  }
  func testCommandShortcutsAndWindowlessKeysUseGuardedForeground() {
    XCTAssertTrue(InputPolicy.keyboardNeedsForeground(hasWindow: false, flags: 0))
    XCTAssertTrue(InputPolicy.keyboardNeedsForeground(hasWindow: true, flags: Keys.command))
    XCTAssertTrue(InputPolicy.keyboardNeedsForeground(hasWindow: true, flags: Keys.command | Keys.shift))
    XCTAssertFalse(InputPolicy.keyboardNeedsForeground(hasWindow: true, flags: 0))
    XCTAssertFalse(InputPolicy.keyboardNeedsForeground(hasWindow: true, flags: Keys.shift))
  }
  func testForegroundScrollDirection() {
    for delta in [Int32(-3), 0, 3] {
      XCTAssertEqual(InputPolicy.systemScrollDelta(delta, natural: true), -delta)
      XCTAssertEqual(InputPolicy.systemScrollDelta(delta, natural: false), delta)
    }
  }
  func testNoKeyboardPrivateRoute() {
    for action in ["typeText", "pressKey", "setValue", "selectText"] {
      XCTAssertFalse(InputPolicy.needsForeground(action: action, chromium: true, mouseReady: false))
    }
  }
  func testMouseCoverage() {
    XCTAssertTrue(InputPolicy.needsForeground(action: "click", chromium: true, mouseReady: true))
    XCTAssertFalse(InputPolicy.needsForeground(action: "click", chromium: true, mouseReady: true, syntheticFocusReady: true))
    XCTAssertTrue(InputPolicy.needsForeground(action: "click", chromium: true, mouseReady: true, syntheticFocusReady: true, isOverlay: true))
    XCTAssertTrue(InputPolicy.needsForeground(action: "click", chromium: true, mouseReady: false, syntheticFocusReady: true))
    XCTAssertFalse(InputPolicy.needsForeground(action: "scroll", chromium: true, mouseReady: true))
    XCTAssertTrue(InputPolicy.needsForeground(action: "scroll", chromium: false, mouseReady: false))
    XCTAssertFalse(InputPolicy.needsForeground(action: "click", chromium: false, mouseReady: true))
    XCTAssertTrue(InputPolicy.needsForeground(action: "drag", chromium: false, mouseReady: true))
    XCTAssertTrue(InputPolicy.needsForeground(action: "drag", chromium: true, mouseReady: true, syntheticFocusReady: true))
    XCTAssertTrue(InputPolicy.needsForeground(action: "drag", chromium: false, mouseReady: false))
  }
  func testChromiumAXPressWhitelist() {
    for role in ["AXButton", "AXLink", "AXCheckBox", "AXRadioButton", "AXMenuItem", "AXTab"] {
      XCTAssertTrue(InputPolicy.canUseAXPress(chromium: true, role: role, actions: ["AXPress", "AXShowMenu"]))
      XCTAssertFalse(InputPolicy.canUseAXPress(chromium: true, role: role, actions: ["AXShowMenu"]))
    }
    for role in ["AXTextArea", "AXGroup", "AXImage", "AXStaticText", "AXWebArea", nil] as [String?] {
      XCTAssertFalse(InputPolicy.canUseAXPress(chromium: true, role: role, actions: ["AXPress"]))
    }
    XCTAssertTrue(InputPolicy.canUseAXPress(chromium: false, role: "AXGroup", actions: []))
    // 已发出的 AXPress 无论返回超时(-25204)、失败(-25200)还是动作不支持(-25206)，都禁止再补发鼠标点击。
    for code in [Int32(-25204), -25200, -25205, -25206, -25208, -1] {
      XCTAssertFalse(InputPolicy.dispatchedAXPressAllowsMouseFallback(axError: code))
    }
  }
  func testUserActivityMakesMouseSelfTestRetryable() {
    XCTAssertEqual(InputPolicy.mouseSelfTestResult(clicked: true, scrolled: true,
      frontStable: true, cursorStable: false, userActive: true), "interrupted")
    XCTAssertEqual(InputPolicy.mouseSelfTestResult(clicked: false, scrolled: false,
      frontStable: false, cursorStable: false, userActive: true), "interrupted")
    XCTAssertEqual(InputPolicy.mouseSelfTestResult(clicked: true, scrolled: true,
      frontStable: true, cursorStable: true, userActive: false), "available")
    XCTAssertEqual(InputPolicy.mouseSelfTestResult(clicked: true, scrolled: true,
      frontStable: true, cursorStable: false, userActive: false), "unavailable")
  }
  func testSyntheticFocusSelfTestRequiresInactiveAppAndStableDesktop() {
    XCTAssertEqual(InputPolicy.syntheticFocusSelfTestResult(
      clicked: true, appRemainedInactive: true, frontStable: true, cursorStable: true, userActive: false), "available")
    XCTAssertEqual(InputPolicy.syntheticFocusSelfTestResult(
      clicked: true, appRemainedInactive: false, frontStable: true, cursorStable: true, userActive: false), "unavailable")
    XCTAssertEqual(InputPolicy.syntheticFocusSelfTestResult(
      clicked: false, appRemainedInactive: true, frontStable: true, cursorStable: true, userActive: false), "unavailable")
    XCTAssertEqual(InputPolicy.syntheticFocusSelfTestResult(
      clicked: false, appRemainedInactive: false, frontStable: false, cursorStable: false, userActive: true), "interrupted")
  }
  func testForegroundBurstQuietWindowAndSafeRestoration() {
    XCTAssertEqual(InputPolicy.foregroundBlockReason(held: true, composing: false, keyboardIdle: 5, pointerIdle: 5), "held")
    XCTAssertEqual(InputPolicy.foregroundBlockReason(held: false, composing: true, keyboardIdle: 5, pointerIdle: 5), "composing")
    XCTAssertEqual(InputPolicy.foregroundBlockReason(held: false, composing: false, keyboardIdle: 0.2, pointerIdle: 5), "typing")
    XCTAssertEqual(InputPolicy.foregroundBlockReason(held: false, composing: false, keyboardIdle: 5, pointerIdle: 0.3), "pointer")
    XCTAssertNil(InputPolicy.foregroundBlockReason(held: false, composing: false, keyboardIdle: 0.6, pointerIdle: 0.6))

    XCTAssertTrue(InputPolicy.shouldRestoreForeground(raised: true, targetStillFrontmost: true, targetCollided: false, userTyped: false, userClicked: false))
    XCTAssertFalse(InputPolicy.shouldRestoreForeground(raised: false, targetStillFrontmost: true, targetCollided: false, userTyped: false, userClicked: false))
    XCTAssertFalse(InputPolicy.shouldRestoreForeground(raised: true, targetStillFrontmost: false, targetCollided: false, userTyped: false, userClicked: false))
    XCTAssertFalse(InputPolicy.shouldRestoreForeground(raised: true, targetStillFrontmost: true, targetCollided: true, userTyped: false, userClicked: false))
    XCTAssertFalse(InputPolicy.shouldRestoreForeground(raised: true, targetStillFrontmost: true, targetCollided: false, userTyped: true, userClicked: false))
    XCTAssertFalse(InputPolicy.shouldRestoreForeground(raised: true, targetStillFrontmost: true, targetCollided: false, userTyped: false, userClicked: true))

    XCTAssertTrue(InputPolicy.shouldRestoreCursor(userMovedPointer: false, userClicked: false))
    XCTAssertFalse(InputPolicy.shouldRestoreCursor(userMovedPointer: true, userClicked: false))
    XCTAssertFalse(InputPolicy.shouldRestoreCursor(userMovedPointer: false, userClicked: true))
  }
  func testBoundedIdleAndCancellation() {
    XCTAssertEqual(InputPolicy.waitResult(elapsed: 1, blocked: true, cancelled: false), "waiting")
    XCTAssertEqual(InputPolicy.waitResult(elapsed: 8, blocked: true, cancelled: false), "userActive")
    XCTAssertEqual(InputPolicy.waitResult(elapsed: 8, blocked: false, cancelled: false), "ready")
    XCTAssertEqual(InputPolicy.waitResult(elapsed: 0, blocked: false, cancelled: true), "cancelled")
  }
}
