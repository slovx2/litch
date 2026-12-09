// 截图、预览和输入共用同一份 AX 窗口与 WindowServer 窗口的归属校验。
import ApplicationServices
import LitchComputerUseCore

struct NativeWindow {
  let pid: pid_t
  let id: CGWindowID
  let frame: CGRect
  let element: AXUIElement
  let axFrame: Rect
  let isOverlay: Bool

  static let recovery = "The target app's accessible window could not be matched to exactly one visible window. No screenshot or coordinate input was sent. Ask the user to bring the intended window forward and move it away from overlapping windows, or close the blocking dialog. Then call get_app_state again."

  static func resolve(_ pid: pid_t) throws -> NativeWindow? {
    let element = AXReader.keyWindow(AXReader.appElement(pid))
    return try resolve(pid, element: element, axFrame: element.flatMap { AXReader.frame(of: $0) })
  }

  static func resolve(_ pid: pid_t, element: AXUIElement?, axFrame: Rect?) throws -> NativeWindow? {
    guard let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
      as? [[String: Any]] else { throw RPCError(.stale, recovery) }
    let visible = candidates(rows, pid: pid)
    guard !visible.isEmpty else { return nil }
    guard let element, let axFrame, let window = match(visible, axFrame: axFrame),
      AXReader.copy(element, kAXMinimizedAttribute as String) as Bool? != true
    else { throw RPCError(.stale, recovery) }
    let target = try surface(visible, anchor: window)
    return NativeWindow(pid: pid, id: target.id, frame: target.frame, element: element,
      axFrame: axFrame, isOverlay: target.id != window.id)
  }

  struct Candidate {
    let id: CGWindowID
    let frame: CGRect
    let layer: Int
  }

  static func candidates(_ rows: [[String: Any]], pid: pid_t) -> [Candidate] {
    rows.compactMap { row in
      // 浮动面板可以在第 0 层以上；仍须同一进程、与当前 AX 窗口的位置和大小唯一对应。
      guard row[kCGWindowOwnerPID as String] as? pid_t == pid,
        let layer = row[kCGWindowLayer as String] as? Int, layer >= 0,
        let id = row[kCGWindowNumber as String] as? CGWindowID,
        let bounds = row[kCGWindowBounds as String] as? NSDictionary,
        let frame = CGRect(dictionaryRepresentation: bounds), frame.width > 1, frame.height > 1
      else { return nil }
      return Candidate(id: id, frame: frame, layer: layer)
    }
  }

  static func match(_ visible: [Candidate], axFrame: Rect) -> Candidate? {
    Geometry.matchingWindowIndex(frames: visible.map { Rect($0.frame) }, target: axFrame).map { visible[$0] }
  }

  /// 非激活浮层不接收 AX 焦点。仅从同进程、排在已核对窗口之前的浮动窗口里选取交叠的那一扇。
  static func surface(_ visible: [Candidate], anchor: Candidate) throws -> Candidate {
    let floating = Int(CGWindowLevelForKey(.floatingWindow))
    let overlays = visible.prefix { $0.id != anchor.id }.filter {
      // 未取得 AX 焦点的小提示或拖拽图标不应盖过主窗口。已精确匹配的 AX 窗口不受此限制。
      max($0.frame.width, $0.frame.height) >= 96
        && $0.layer >= max(floating, anchor.layer) && $0.frame.intersects(anchor.frame)
    }
    guard overlays.count <= 1 else { throw RPCError(.stale, recovery) }
    return overlays.first ?? anchor
  }

  func validate() throws {
    guard let now = try NativeWindow.resolve(pid), now.id == id, now.frame == frame,
      now.axFrame == axFrame, CFEqual(now.element, element) else {
      throw RPCError(.stale, "The target window moved or changed. Call get_app_state again.")
    }
  }
}

extension Rect {
  init(_ frame: CGRect) {
    self.init(x: frame.minX, y: frame.minY, width: frame.width, height: frame.height)
  }
}
