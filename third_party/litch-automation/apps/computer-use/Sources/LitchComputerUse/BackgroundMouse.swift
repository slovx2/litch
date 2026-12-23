// 最小私有鼠标窗口路由与按需合成激活。键盘不经过路由字段；合成激活通过公开 appKitDefined
// 通知加窗口外安全点击完成，并在发目标点击前核对 AXFrontmost 与 AXMain，绝不盲目重试。
import AppKit
import ApplicationServices
import Darwin
import LitchComputerUseCore

enum BackgroundMouse {
  typealias Location = @convention(c) (CGEvent, CGPoint) -> Void
  typealias Field = @convention(c) (CGEvent, UInt32, Int64) -> Void
  private static let library = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_NOW)
  private static let location = dlsym(library, "CGEventSetWindowLocation").map { unsafeBitCast($0, to: Location.self) }
  private static let field = dlsym(library, "SLEventSetIntegerValueField").map { unsafeBitCast($0, to: Field.self) }
  private static let source = CGEventSource(stateID: .privateState)
  private static let lock = NSLock()
  private static var state = "pending"
  private static var syntheticFocusState = "pending"
  /// 按会话记录合成激活过的目标 PID，便于回合结束、停止、接管或断连时干净清理。
  private static var syntheticOwners: [pid_t: Set<String>] = [:]

  static var status: String { lock.lock(); defer { lock.unlock() }; return state }
  static var syntheticFocusStatus: String { lock.lock(); defer { lock.unlock() }; return syntheticFocusState }
  static var available: Bool { status == "available" }
  static var syntheticFocusAvailable: Bool { status == "available" && syntheticFocusStatus == "available" }

  static func finish(_ result: String, syntheticFocus: String? = nil) {
    lock.lock()
    state = result
    syntheticFocusState = syntheticFocus ?? result
    lock.unlock()
  }

  /// 首个动作不能把 pending 当作不可用而抢前台，污染仍在采样的自测。
  /// 在请求线程等待，保留主线程处理自测事件与控制面处理取消的机会。
  static func waitForSelfTest(check: () throws -> Void) throws {
    let deadline = ProcessInfo.processInfo.systemUptime + 2
    while status == "pending" || status == "interrupted" {
      try check()
      lock.lock()
      let retry = state == "interrupted"
      if retry {
        state = "pending"
        syntheticFocusState = "pending"
      }
      lock.unlock()
      if retry { DispatchQueue.main.async { startSelfTest() } }
      guard ProcessInfo.processInfo.systemUptime < deadline else {
        throw RPCError(.failed, "The input self-test has not completed; no input was sent. Retry after startup.")
      }
      Thread.sleep(forTimeInterval: 0.01)
    }
    try check()
  }

  static func route(_ event: CGEvent, pid: pid_t, window: CGWindowID, frame: CGRect) throws {
    guard let location, let field else { throw RPCError(.failed, "Background mouse symbols unavailable.") }
    event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(window))
    event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(window))
    field(event, 51, Int64(window))
    location(event, CGPoint(x: event.location.x - frame.minX, y: event.location.y - frame.minY))
    Input.mark(event)
    event.postToPid(pid)
  }

  private static func postAppKitActivation(pid: pid_t, window: CGWindowID, active: Bool) {
    let flags: NSEvent.ModifierFlags = active ? NSEvent.ModifierFlags(rawValue: 0xc0000) : []
    guard let event = NSEvent.otherEvent(
      with: .appKitDefined, location: .zero, modifierFlags: flags, timestamp: 0,
      windowNumber: active ? Int(window) : 0, context: nil,
      subtype: active ? 1 : 2, data1: 0, data2: 0
    )?.cgEvent else { return }
    Input.mark(event)
    event.postToPid(pid)
  }

  private static func postOffContentActivationClick(pid: pid_t, window: CGWindowID, frame: CGRect) throws {
    // 窗口内容外 5pt 仅用于唤醒应用内部窗口焦点，不落入标题栏按钮或页面 DOM。
    let point = CGPoint(x: frame.minX - 5, y: frame.minY - 5)
    for type in [CGEventType.leftMouseDown, .leftMouseUp] {
      guard let event = CGEvent(mouseEventSource: source, mouseType: type,
        mouseCursorPosition: point, mouseButton: .left) else {
        throw RPCError(.failed, "Could not create synthetic activation event.")
      }
      event.flags = []
      event.setIntegerValueField(.mouseEventClickState, value: 1)
      event.setIntegerValueField(.mouseEventButtonNumber, value: 0)
      event.setIntegerValueField(.mouseEventNumber, value: Input.nextMouseEventNumber())
      try route(event, pid: pid, window: window, frame: frame)
      Thread.sleep(forTimeInterval: 0.01)
    }
  }

  /// 通过公开 AX 属性核对目标进程是否认为自己已激活且目标窗口为主窗口，零业务副作用。
  static func hasSyntheticFocus(pid: pid_t, axWindow: AXUIElement) -> Bool {
    let app = AXReader.appElement(pid)
    let frontmost: Bool = AXReader.copy(app, kAXFrontmostAttribute as String) ?? false
    let main: Bool = AXReader.copy(axWindow, kAXMainAttribute as String) ?? false
    return frontmost && main
  }

  /// 确保 Chromium/Electron 窗口在后台具备可接收定向点击/聚焦的内部焦点态。
  /// 未确认到位前返回 false，上层可直接回退前台且绝不向目标坐标重复发点击。
  static func ensureSyntheticFocus(pid: pid_t, window: NativeWindow, session: String,
    check: () throws -> Void) throws -> Bool {
    guard syntheticFocusAvailable, !window.isOverlay else { return false }
    // 目标本身就在系统真前台时无需合成激活，也不登记清理以免误失活用户前台应用。
    if NSWorkspace.shared.frontmostApplication?.processIdentifier == pid { return true }
    if hasSyntheticFocus(pid: pid, axWindow: window.element) {
      rememberSyntheticOwner(pid: pid, session: session)
      return true
    }
    try check()
    postAppKitActivation(pid: pid, window: window.id, active: true)
    Thread.sleep(forTimeInterval: 0.015)
    try postOffContentActivationClick(pid: pid, window: window.id, frame: window.frame)
    let deadline = ProcessInfo.processInfo.systemUptime + 0.16
    while ProcessInfo.processInfo.systemUptime < deadline {
      try check()
      if hasSyntheticFocus(pid: pid, axWindow: window.element) {
        rememberSyntheticOwner(pid: pid, session: session)
        return true
      }
      Thread.sleep(forTimeInterval: 0.015)
    }
    if NSWorkspace.shared.frontmostApplication?.processIdentifier != pid {
      postAppKitActivation(pid: pid, window: 0, active: false)
    }
    return false
  }

  private static func rememberSyntheticOwner(pid: pid_t, session: String) {
    lock.lock()
    syntheticOwners[pid, default: []].insert(session)
    lock.unlock()
  }

  /// 释放指定会话持有的后台合成激活；若目标当前已在系统真前台，只清记录不发失活事件。
  static func deactivateSyntheticFocus(session: String) {
    var release: [pid_t] = []
    lock.lock()
    for (pid, var owners) in syntheticOwners {
      if owners.remove(session) != nil {
        if owners.isEmpty {
          syntheticOwners.removeValue(forKey: pid)
          release.append(pid)
        } else {
          syntheticOwners[pid] = owners
        }
      }
    }
    lock.unlock()
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    for pid in release where pid != front {
      postAppKitActivation(pid: pid, window: 0, active: false)
    }
  }

  /// 释放指定前缀（如整条连接）持有的后台合成激活。
  static func deactivateSyntheticFocus(prefix: String) {
    var release: [pid_t] = []
    lock.lock()
    for (pid, owners) in syntheticOwners {
      let remaining = owners.filter { !$0.hasPrefix(prefix) }
      if remaining.count != owners.count {
        if remaining.isEmpty {
          syntheticOwners.removeValue(forKey: pid)
          release.append(pid)
        } else {
          syntheticOwners[pid] = remaining
        }
      }
    }
    lock.unlock()
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    for pid in release where pid != front {
      postAppKitActivation(pid: pid, window: 0, active: false)
    }
  }

  /// 每个助手进程只测一次自有窗口的实际事件；符号存在不等于路由或合成激活可用。
  static func startSelfTest() {
    guard Permissions.accessibility(), location != nil, field != nil else {
      finish("unavailable"); return
    }
    let window = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 32, height: 32),
      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    let view = MouseTestView(frame: NSRect(x: 0, y: 0, width: 32, height: 32))
    window.contentView = view
    window.isOpaque = false
    window.backgroundColor = .clear
    window.hasShadow = false
    window.sharingType = .none
    window.orderBack(nil)

    let focusWindow = NSWindow(contentRect: NSRect(x: 40, y: 0, width: 40, height: 40),
      styleMask: [.borderless], backing: .buffered, defer: false)
    let focusView = SyntheticFocusTestView(frame: NSRect(x: 0, y: 0, width: 40, height: 40))
    focusWindow.contentView = focusView
    focusWindow.isOpaque = false
    focusWindow.backgroundColor = .clear
    focusWindow.hasShadow = false
    focusWindow.sharingType = .none
    focusWindow.orderBack(nil)

    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let cursor = CGEvent(source: nil)?.location
    let activityRevision = UserActivity.revision
    let top = NSScreen.screens.first?.frame.maxY ?? 0
    let frame = CGRect(x: window.frame.minX, y: top - window.frame.maxY, width: 32, height: 32)
    let focusFrame = CGRect(x: focusWindow.frame.minX, y: top - focusWindow.frame.maxY, width: 40, height: 40)
    let id = CGWindowID(window.windowNumber)
    let focusID = CGWindowID(focusWindow.windowNumber)
    let started = Date()
    DispatchQueue.global().async {
      let point = CGPoint(x: frame.midX, y: frame.midY)
      do {
        for type in [CGEventType.leftMouseDown, .leftMouseUp] {
          guard let event = CGEvent(mouseEventSource: source, mouseType: type,
            mouseCursorPosition: point, mouseButton: .left) else { throw RPCError(.failed, "event") }
          try route(event, pid: getpid(), window: id, frame: frame)
          Thread.sleep(forTimeInterval: 0.04)
        }
        guard let scroll = CGEvent(scrollWheelEvent2Source: source, units: .pixel,
          wheelCount: 1, wheel1: -20, wheel2: 0, wheel3: 0) else { throw RPCError(.failed, "event") }
        scroll.location = point
        try route(scroll, pid: getpid(), window: id, frame: frame)

        // 自测合成激活路径：acceptsFirstMouse=false 的自有窗口需先经安全激活才能收到点击。
        postAppKitActivation(pid: getpid(), window: focusID, active: true)
        Thread.sleep(forTimeInterval: 0.02)
        try postOffContentActivationClick(pid: getpid(), window: focusID, frame: focusFrame)
        Thread.sleep(forTimeInterval: 0.03)
        let focusPoint = CGPoint(x: focusFrame.midX, y: focusFrame.midY)
        for type in [CGEventType.leftMouseDown, .leftMouseUp] {
          guard let event = CGEvent(mouseEventSource: source, mouseType: type,
            mouseCursorPosition: focusPoint, mouseButton: .left) else { throw RPCError(.failed, "event") }
          event.setIntegerValueField(.mouseEventClickState, value: 1)
          event.setIntegerValueField(.mouseEventButtonNumber, value: 0)
          event.setIntegerValueField(.mouseEventNumber, value: Input.nextMouseEventNumber())
          try route(event, pid: getpid(), window: focusID, frame: focusFrame)
          Thread.sleep(forTimeInterval: 0.03)
        }
        postAppKitActivation(pid: getpid(), window: 0, active: false)
      } catch {
        postAppKitActivation(pid: getpid(), window: 0, active: false)
        finish("unavailable")
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
        let frontStable = NSWorkspace.shared.frontmostApplication?.processIdentifier == front
        let cursorStable = CGEvent(source: nil)?.location == cursor
        let userActive = UserActivity.revision != activityRevision
        // 人在使用电脑时，前台/光标变化不能证明定向事件失败。
        // 保留为可重测状态；不能因此让此进程余下的所有鼠标动作改走前台。
        let mouseResult = InputPolicy.mouseSelfTestResult(clicked: view.clicked, scrolled: view.scrolled,
          frontStable: frontStable, cursorStable: cursorStable, userActive: userActive)
        let focusResult = InputPolicy.syntheticFocusSelfTestResult(
          clicked: focusView.clicked, appRemainedInactive: !NSApp.isActive,
          frontStable: frontStable, cursorStable: cursorStable, userActive: userActive)
        finish(mouseResult, syntheticFocus: focusResult)
        window.orderOut(nil)
        focusWindow.orderOut(nil)
        Log.write("后台鼠标启动自测：mouse=\(status) syntheticFocus=\(syntheticFocusStatus)；click=\(view.clicked) scroll=\(view.scrolled) focusClick=\(focusView.clicked) appInactive=\(!NSApp.isActive) frontStable=\(frontStable) cursorStable=\(cursorStable) elapsedMs=\(Int(Date().timeIntervalSince(started) * 1000))；SIP 开启未验")
      }
    }
  }
}

private final class MouseTestView: NSView {
  var clicked = false
  var scrolled = false
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) { clicked = true }
  override func scrollWheel(with event: NSEvent) { scrolled = true }
}

private final class SyntheticFocusTestView: NSView {
  var clicked = false
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { false }
  override func mouseDown(with event: NSEvent) { clicked = true }
}
