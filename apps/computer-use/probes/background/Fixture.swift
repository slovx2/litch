// 自有 AppKit 夹具：真实文本控件、按钮和滚动区；只记录这个窗口收到的事件。
import AppKit
import Foundation

let args = CommandLine.arguments
func argument(_ key: String) -> String {
  guard let index = args.firstIndex(of: key), args.indices.contains(index + 1) else { fatalError(key) }
  return args[index + 1]
}
let folder = URL(fileURLWithPath: argument("--directory"), isDirectory: true)
let role = argument("--role")
try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
let app = NSApplication.shared
app.setActivationPolicy(.regular)
var buttonCount = 0
var events: [[String: Any]] = []
var commandID = ""

let window = NSWindow(
  contentRect: NSRect(x: 80, y: 120, width: 620, height: 430),
  styleMask: [.titled, .closable], backing: .buffered, defer: false)
window.title = "Litch M0 \(role) — 仅测试内容"
let content = NSView(frame: NSRect(x: 0, y: 0, width: 620, height: 430))
window.contentView = content
let label = NSTextField(labelWithString: role == "guard" ? "前台守卫：后台测试不应抢走此窗口焦点" : "后台 AppKit 目标")
label.frame = NSRect(x: 20, y: 390, width: 580, height: 24)
content.addSubview(label)
let text = NSTextView(frame: NSRect(x: 20, y: 270, width: 580, height: 105))
text.isRichText = false
text.font = .systemFont(ofSize: 18)
text.setAccessibilityIdentifier("probe-text")
content.addSubview(text)
final class ButtonAction: NSObject {
  @objc func clicked() { buttonCount += 1 }
}
let action = ButtonAction()
let button = NSButton(title: "计数按钮", target: action, action: #selector(ButtonAction.clicked))
button.frame = NSRect(x: 20, y: 220, width: 160, height: 32)
button.setAccessibilityIdentifier("probe-button")
content.addSubview(button)
let scroll = NSScrollView(frame: NSRect(x: 20, y: 20, width: 580, height: 180))
scroll.hasVerticalScroller = true
scroll.borderType = .bezelBorder
let document = NSTextView(frame: NSRect(x: 0, y: 0, width: 550, height: 2500))
document.isEditable = false
document.string = (1...100).map { "滚动行 \($0) · background input probe" }.joined(separator: "\n")
document.font = .systemFont(ofSize: 16)
scroll.documentView = document
content.addSubview(scroll)
window.makeFirstResponder(text)
let menu = NSMenu()
let applicationItem = NSMenuItem()
applicationItem.submenu = NSMenu(title: "Fixture")
menu.addItem(applicationItem)
let editItem = NSMenuItem(title: "Edit", action: nil, keyEquivalent: "")
let editMenu = NSMenu(title: "Edit")
editMenu.autoenablesItems = false
let selectAll = NSMenuItem(title: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
selectAll.target = text
editMenu.addItem(selectAll)
editItem.submenu = editMenu
menu.addItem(editItem)
app.mainMenu = menu
window.orderFront(nil)

// 第 0 层的两个普通窗口和浮动层的无标题对话框同时可见。
var extraWindow: NSWindow?
var popup: NSWindow?
let popupButton = NSButton(title: "弹窗计数按钮", target: action, action: #selector(ButtonAction.clicked))
var popupClickCount = 0
final class PopupAction: NSObject {
  @objc func clicked() { popupClickCount += 1 }
}
let popupAction = PopupAction()
final class PopupTextView: NSTextView {
  let suggestions = NSPopover()
  private(set) var suggestionClicks = 0

  @objc func chooseSuggestion() {
    suggestionClicks += 1
    suggestions.close()
  }

  override func keyDown(with event: NSEvent) {
    super.keyDown(with: event)
    // 模拟以物理键码触发的候选菜单；注入 Unicode "@" 本身不等于按下 Shift+2。
    guard event.keyCode == 19, event.modifierFlags.contains(.shift) else { return }
    let controller = NSViewController()
    controller.view = NSButton(title: "测试候选人", target: self, action: #selector(chooseSuggestion))
    suggestions.contentViewController = controller
    suggestions.contentSize = NSSize(width: 140, height: 32)
    suggestions.animates = false
    suggestions.show(relativeTo: bounds, of: self, preferredEdge: .maxY)
  }
}
let popupText = PopupTextView(frame: NSRect(x: 20, y: 102, width: 260, height: 30))
if role == "popup" {
  let extra = NSWindow(contentRect: NSRect(x: 160, y: 160, width: 510, height: 320),
    styleMask: [.titled, .closable], backing: .buffered, defer: false)
  extra.title = "另一扇普通窗口"
  extra.orderFront(nil)
  extraWindow = extra

  let dialog = NSWindow(contentRect: NSRect(x: 240, y: 190, width: 300, height: 150),
    styleMask: [.titled, .closable], backing: .buffered, defer: false)
  dialog.level = .floating
  dialog.setAccessibilitySubrole(.dialog)
  popupButton.target = popupAction
  popupButton.action = #selector(PopupAction.clicked)
  popupButton.frame = NSRect(x: 70, y: 55, width: 160, height: 40)
  dialog.contentView?.addSubview(popupButton)
  dialog.contentView?.addSubview(popupText)
  dialog.makeFirstResponder(popupText)
  dialog.makeKeyAndOrderFront(nil)
  dialog.makeMain()
  popup = dialog
}

func point(_ view: NSView, local: NSPoint? = nil) -> [String: Double] {
  let local = local ?? NSPoint(x: view.bounds.midX, y: view.bounds.midY)
  let screen = (view.window ?? window).convertPoint(toScreen: view.convert(local, to: nil))
  let top = NSScreen.screens.first?.frame.maxY ?? 0
  return ["x": screen.x, "y": top - screen.y]
}
func save() {
  var body: [String: Any] = [
    "kind": "appkit", "pid": getpid(), "role": role, "windowId": window.windowNumber,
    "bundleId": Bundle.main.bundleIdentifier ?? "", "active": app.isActive,
    "keyWindow": window.isKeyWindow, "text": text.string, "clicks": buttonCount,
    "selection": ["location": text.selectedRange().location, "length": text.selectedRange().length],
    "scrollY": scroll.contentView.bounds.origin.y,
    "points": ["text": point(text), "button": point(button), "scroll": point(scroll),
      "textStart": point(text, local: NSPoint(x: 5, y: 10)),
      "textEnd": point(text, local: NSPoint(x: 100, y: 10))],
    "frame": ["x": window.frame.minX, "y": (NSScreen.screens.first?.frame.maxY ?? 0) - window.frame.maxY,
              "width": window.frame.width, "height": window.frame.height],
    "events": events, "commandID": commandID,
  ]
  if let popup {
    let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0)
      as? [[String: Any]] ?? []
    let ownRows = rows.filter { $0[kCGWindowOwnerPID as String] as? pid_t == getpid() }
    let suggestionID = popupText.suggestions.contentViewController?.view.window?.windowNumber ?? 0
    let suggestionFrame = ownRows.first { $0[kCGWindowNumber as String] as? Int == suggestionID }?[kCGWindowBounds as String]
    body["popup"] = ["id": popup.windowNumber, "title": popup.title, "clicks": popupClickCount,
      "text": popupText.string, "suggestions": popupText.suggestions.isShown,
      "suggestionWindowId": suggestionID, "suggestionFrame": suggestionFrame ?? [:],
      "suggestionClicks": popupText.suggestionClicks,
      "marked": popupText.hasMarkedText(),
      "point": point(popupButton), "frame": [
        "x": popup.frame.minX, "y": (NSScreen.screens.first?.frame.maxY ?? 0) - popup.frame.maxY,
        "width": popup.frame.width, "height": popup.frame.height]]
    body["visibleWindowLayers"] = ownRows.compactMap { $0[kCGWindowLayer as String] as? Int }
  }
  if let data = try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys]) {
    try? data.write(to: folder.appendingPathComponent("state.json"), options: .atomic)
  }
}
let monitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp, .leftMouseDown, .leftMouseUp, .leftMouseDragged, .rightMouseDown, .rightMouseUp, .scrollWheel]) { event in
  // 只留测试窗口事件，不监视别的应用，也不记录系统全局键盘内容。
  if event.windowNumber == window.windowNumber {
    let keyboard = event.type == .keyDown || event.type == .keyUp
    events.append(["type": event.type.rawValue, "chars": keyboard ? (event.characters ?? "") : "",
      "keyCode": keyboard ? event.keyCode : 0, "window": event.windowNumber, "time": event.timestamp,
      "localX": event.locationInWindow.x, "localY": event.locationInWindow.y,
      "scrollDeltaY": event.type == .scrollWheel ? event.scrollingDeltaY : 0,
      "scrollInverted": event.type == .scrollWheel ? event.isDirectionInvertedFromDevice : false])
    if events.count > 200 { events.removeFirst(events.count - 200) }
  }
  return event
}
var timer: Timer? = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
  if let data = try? Data(contentsOf: folder.appendingPathComponent("command.json")),
    let command = (try? JSONSerialization.jsonObject(with: data)) as? [String: String],
    let id = command["id"], id != commandID {
    commandID = id
    switch command["action"] {
    case "activate": window.makeKeyAndOrderFront(nil); app.activate(ignoringOtherApps: true)
    case "reset":
      text.string = ""; buttonCount = 0; events.removeAll()
      scroll.contentView.scroll(to: .zero); scroll.reflectScrolledClipView(scroll.contentView)
    case "focusText": window.makeFirstResponder(text)
    case "focusPopupText": popup?.makeFirstResponder(popupText)
    case "startPopupComposition":
      popupText.setMarkedText("ce", selectedRange: NSRange(location: 2, length: 0),
        replacementRange: NSRange(location: NSNotFound, length: 0))
    case "finishPopupComposition": popupText.unmarkText()
    case "closePopup": popup?.orderOut(nil); window.makeKeyAndOrderFront(nil)
    case "quit": app.terminate(nil)
    default: break
    }
  }
  save()
}
save()
app.run()
