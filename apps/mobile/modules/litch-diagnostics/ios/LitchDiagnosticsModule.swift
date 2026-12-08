import ExpoModulesCore
import Foundation

public final class LitchDiagnosticsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LitchDiagnostics")
    Function("metadata") { () -> [String: String] in
      var info = utsname()
      uname(&info)
      let hardware = withUnsafeBytes(of: info.machine) { bytes in
        String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
      }
      let bundle = Bundle.main
      return [
        "platform": "ios",
        "version": bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
        "build": bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "",
        "model": ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? hardware,
        "os": ProcessInfo.processInfo.operatingSystemVersionString
      ]
    }
    Function("read") {
      let file = try Self.file()
      guard FileManager.default.fileExists(atPath: file.path) else { return "" }
      return try String(contentsOf: file, encoding: .utf8)
    }
    Function("write") { (json: String, summary: String?) in
      let data = Data(json.utf8)
      guard data.count <= 128 * 1024 else { throw RecordTooLarge() }
      let file = try Self.file()
      var directory = file.deletingLastPathComponent()
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try directory.setResourceValues(values)
      // 写完才把同一份安全摘要交给原生 fatal handler。
      try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      if let summary {
        LitchArmJSFatal(summary)
      }
    }
  }

  private static func file() throws -> URL {
    try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
      appropriateFor: nil, create: false)
      .appendingPathComponent("LitchDiagnostics", isDirectory: true)
      .appendingPathComponent("records.json")
  }
}

private final class RecordTooLarge: Exception, @unchecked Sendable {
  override var reason: String { "Diagnostic history exceeds local storage limit" }
}
