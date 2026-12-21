// 在工作机用户会话中只读查询 WindowServer；权限仍由实际接收请求的助手报告。
import CoreGraphics
import Foundation

func desktopStatus() -> String {
  guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return "unknown" }
  if session["CGSSessionScreenIsLocked"] as? Bool == true { return "locked" }
  guard session[kCGSessionOnConsoleKey as String] as? Bool == true,
        session[kCGSessionLoginDoneKey as String] as? Bool == true else { return "unavailable" }
  let display = CGMainDisplayID()
  guard display != kCGNullDirectDisplay else { return "unknown" }
  return CGDisplayIsAsleep(display) != 0 ? "asleep" : "interactive"
}

print(desktopStatus())
