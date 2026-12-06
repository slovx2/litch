import Foundation

// 用系统的 plist 解码器读取签名检查需要的字段，忽略其他类型。
struct SceneConfiguration: Codable {
    let UISceneConfigurationName: String?
    let UISceneDelegateClassName: String?
}

struct SceneConfigurations: Codable {
    let UIWindowSceneSessionRoleApplication: [SceneConfiguration]?
}

struct SceneManifest: Codable {
    let UIApplicationSupportsMultipleScenes: Bool?
    let UISceneConfigurations: SceneConfigurations?
}

struct AppInfo: Codable {
    let CFBundleIdentifier: String
    let CFBundleShortVersionString: String
    let CFBundleVersion: String
    let DTSDKName: String?
    let CFBundleExecutable: String
    let UIApplicationSceneManifest: SceneManifest?
}

struct AppEntitlements: Codable {
    let team: String
    let appID: String
    let debug: Bool
    let keychainGroups: [String]

    enum CodingKeys: String, CodingKey {
        case team = "com.apple.developer.team-identifier"
        case appID = "application-identifier"
        case debug = "get-task-allow"
        case keychainGroups = "keychain-access-groups"
    }
}

struct ProfileEntitlements: Codable {
    let appID: String
    let debug: Bool

    enum CodingKeys: String, CodingKey {
        case appID = "application-identifier"
        case debug = "get-task-allow"
    }
}

struct StoreProfile: Codable {
    let UUID: String
    let Name: String
    let Entitlements: ProfileEntitlements
    let TeamIdentifier: [String]
    let ExpirationDate: Date
    let ProvisionedDevices: [String]?
    let ProvisionsAllDevices: Bool?
    let DeveloperCertificates: [Data]
}

let input = FileHandle.standardInput.readDataToEndOfFile()
let decoder = PropertyListDecoder()
let encoder = JSONEncoder()
encoder.dateEncodingStrategy = .iso8601
let kind = CommandLine.arguments.last
do {
    let output: Data
    switch kind {
    case "profile":
        output = try encoder.encode(decoder.decode(StoreProfile.self, from: input))
    case "entitlements":
        output = try encoder.encode(decoder.decode(AppEntitlements.self, from: input))
    case "app-info":
        output = try encoder.encode(decoder.decode(AppInfo.self, from: input))
    default:
        exit(2)
    }
    FileHandle.standardOutput.write(output)
} catch {
    // 只报告字段位置；不要把描述文件或证书打印到日志。
    let path: [CodingKey]
    switch error {
    case DecodingError.keyNotFound(let key, let context):
        path = context.codingPath + [key]
    case DecodingError.typeMismatch(_, let context),
         DecodingError.valueNotFound(_, let context),
         DecodingError.dataCorrupted(let context):
        path = context.codingPath
    default:
        path = []
    }
    let field = path.map(\.stringValue).joined(separator: ".")
    FileHandle.standardError.write(Data("iOS 签名 plist 无法读取字段：\(field.isEmpty ? "(根)" : field)\n".utf8))
    exit(1)
}
