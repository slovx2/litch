import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { exportPlist, releaseOptions, verifyApp } from '../../apps/mobile/scripts/archive-ios.mjs'
import {
  checkProfile,
  parseProfilePlist,
  readAppInfo,
  readSigningEntitlements,
} from '../../apps/mobile/scripts/ios-profile.mjs'

const env = {
  LITCH_IOS_TEAM_ID: 'ABCD123456',
  LITCH_IOS_BUILD_NUMBER: '1.0.1',
  LITCH_IOS_PROFILE_PATH: '/tmp/test.mobileprovision',
}
const signingProfile = {
  UUID: '12345678-1234-1234-1234-123456789ABC',
  certificateSHA1: 'A'.repeat(40),
  TeamIdentifier: ['ABCD123456'],
  ExpirationDate: '2099-01-01',
  Entitlements: { 'get-task-allow': false, 'application-identifier': 'ABCD123456.dev.litch.app' },
}
test('签名参数拒绝开发包、仓库内描述文件和无效构建号', () => {
  assert.equal(releaseOptions(env).build, '1.0.1')
  for (const patch of [
    { LITCH_MOBILE_DEV: '1' },
    { LITCH_IOS_TEAM_ID: '' },
    { LITCH_IOS_BUILD_NUMBER: '12345' },
    { LITCH_IOS_BUILD_NUMBER: '1.100.1' },
    { LITCH_IOS_PROFILE_PATH: '' },
  ])
    assert.throws(() => releaseOptions({ ...env, ...patch }))
  assert.throws(
    () =>
      releaseOptions({
        ...env,
        LITCH_IOS_PROFILE_PATH: new URL('../../private.mobileprovision', import.meta.url).pathname,
      }),
    /不能放在仓库/,
  )
  assert.ok(
    exportPlist(env.LITCH_IOS_TEAM_ID, signingProfile).includes(
      '<key>manageAppVersionAndBuildNumber</key><false/>',
    ),
  )
})

test('分发描述文件拒绝错误团队、包名、证书和非商店分发', () => {
  checkProfile(signingProfile, env.LITCH_IOS_TEAM_ID)
  for (const patch of [
    { certificateSHA1: '' },
    { UUID: 'invalid' },
    { TeamIdentifier: ['OTHERTEAM1'] },
    { ProvisionedDevices: ['device'] },
    { ProvisionsAllDevices: true },
    { ExpirationDate: '2020-01-01' },
    { Entitlements: { ...signingProfile.Entitlements, 'get-task-allow': true } },
    {
      Entitlements: {
        ...signingProfile.Entitlements,
        'application-identifier': 'ABCD123456.dev.litch.app.dev',
      },
    },
  ])
    assert.throws(() => checkProfile({ ...signingProfile, ...patch }, env.LITCH_IOS_TEAM_ID))
  const xml = exportPlist(env.LITCH_IOS_TEAM_ID, signingProfile)
  assert.match(xml, /<key>signingStyle<\/key><string>manual<\/string>/)
  assert.ok(xml.includes('<key>testFlightInternalTestingOnly</key><false/>'))
  assert.ok(
    exportPlist(env.LITCH_IOS_TEAM_ID, signingProfile, true).includes(
      '<key>testFlightInternalTestingOnly</key><true/>',
    ),
  )
  assert.ok(xml.includes(signingProfile.UUID))
  assert.ok(xml.includes(signingProfile.certificateSHA1))
})

test('系统 plist 解码器：商店描述文件只含一张证书，允许省略设备和企业分发字段', {
  skip: process.platform !== 'darwin',
}, () => {
  const cert = '<data>YWJj</data>'
  const profile = (certs = cert, extra = '') => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>UUID</key><string>${signingProfile.UUID}</string>
  <key>Name</key><string>Store test</string>
  <key>DeveloperCertificates</key><array>${certs}</array>
  <key>Entitlements</key><dict>
    <key>get-task-allow</key><false/>
    <key>application-identifier</key><string>ABCD123456.dev.litch.app</string>
    <key>unrelated-binary-entitlement</key><data>YWJj</data>
  </dict>
  <key>TeamIdentifier</key><array><string>ABCD123456</string></array>
  <key>ExpirationDate</key><date>2099-01-01T00:00:00Z</date>
  ${extra}
</dict></plist>`
  const parsed = parseProfilePlist(profile())
  checkProfile(parsed, env.LITCH_IOS_TEAM_ID)
  assert.equal(parsed.certificateSHA1, 'A9993E364706816ABA3E25717850C26C9CD0D89D')
  assert.equal(parsed.ProvisionedDevices, undefined)
  assert.equal(parsed.ProvisionsAllDevices, undefined)
  for (const certs of ['', cert + cert]) {
    assert.throws(() => parseProfilePlist(profile(certs)), /必须只绑定一张证书/)
  }
  const read = (extra) =>
    checkProfile(parseProfilePlist(profile(cert, extra)), env.LITCH_IOS_TEAM_ID)
  assert.throws(
    () => read('<key>ProvisionedDevices</key><array><string>device</string></array>'),
    /ad-hoc/,
  )
  assert.throws(() => read('<key>ProvisionsAllDevices</key><true/>'), /企业/)
  assert.throws(() => read('<key>ProvisionsAllDevices</key><string>invalid</string>'))
  read('<key>ProvisionsAllDevices</key><false/>')
})

test('系统 plist 解码器：只提取签名校验需要的权限字段', {
  skip: process.platform !== 'darwin',
}, () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>com.apple.developer.team-identifier</key><string>ABCD123456</string>
  <key>application-identifier</key><string>ABCD123456.dev.litch.app</string>
  <key>keychain-access-groups</key><array><string>ABCD123456.dev.litch.app</string></array>
  <key>get-task-allow</key><false/>
  <key>unrelated-binary-entitlement</key><data>YWJj</data>
</dict></plist>`
  assert.deepEqual(readSigningEntitlements(xml), {
    'com.apple.developer.team-identifier': 'ABCD123456',
    'application-identifier': 'ABCD123456.dev.litch.app',
    'keychain-access-groups': ['ABCD123456.dev.litch.app'],
    'get-task-allow': false,
  })
  assert.throws(() => readSigningEntitlements(xml.replace('<false/>', '<string>false</string>')))
})

test('系统 plist 解码器：读取 app-info 含 UIApplicationSceneManifest', {
  skip: process.platform !== 'darwin',
}, () => {
  const dir = mkdtempSync(join(tmpdir(), 'litch-ios-info-'))
  try {
    const plistPath = join(dir, 'Info.plist')
    writeFileSync(
      plistPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>dev.litch.app</string>
  <key>CFBundleShortVersionString</key><string>0.56.0</string>
  <key>CFBundleVersion</key><string>1.0.21</string>
  <key>CFBundleExecutable</key><string>Litch</string>
  <key>DTSDKName</key><string>iphoneos27.0</string>
  <key>UIApplicationSceneManifest</key><dict>
    <key>UIApplicationSupportsMultipleScenes</key><false/>
    <key>UISceneConfigurations</key><dict>
      <key>UIWindowSceneSessionRoleApplication</key><array><dict>
        <key>UISceneConfigurationName</key><string>Default Configuration</string>
        <key>UISceneDelegateClassName</key><string>EXExpoAppSceneDelegate</string>
      </dict></array>
    </dict>
  </dict>
</dict></plist>`,
    )
    const parsed = readAppInfo(plistPath)
    assert.equal(parsed.DTSDKName, 'iphoneos27.0')
    assert.equal(
      parsed.UIApplicationSceneManifest?.UISceneConfigurations
        ?.UIWindowSceneSessionRoleApplication?.[0]?.UISceneDelegateClassName,
      'EXExpoAppSceneDelegate',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('IPA 校验拒绝错误团队、开发签名、ad-hoc、企业、过期、错版本、错 SDK 和缺少 Scene 清单', () => {
  const info = {
    CFBundleIdentifier: 'dev.litch.app',
    CFBundleShortVersionString: '0.33.0',
    CFBundleVersion: '1.0.1',
    DTSDKName: 'iphoneos27.0',
    UIApplicationSceneManifest: {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: 'Default Configuration',
            UISceneDelegateClassName: 'EXExpoAppSceneDelegate',
          },
        ],
      },
    },
  }
  const entitlements = {
    'com.apple.developer.team-identifier': 'ABCD123456',
    'get-task-allow': false,
    'application-identifier': 'ABCD123456.dev.litch.app',
    'keychain-access-groups': ['ABCD123456.dev.litch.app'],
  }
  const profile = {
    TeamIdentifier: ['ABCD123456'],
    ExpirationDate: '2099-01-01',
    Entitlements: {
      'get-task-allow': false,
      'application-identifier': entitlements['application-identifier'],
    },
  }
  const expected = { version: '0.33.0', build: '1.0.1', team: 'ABCD123456', sdk: 'iphoneos27.0' }
  verifyApp(info, entitlements, profile, expected)
  for (const patch of [
    { ProvisionedDevices: ['device'] },
    { ProvisionsAllDevices: true },
    { ExpirationDate: '2020-01-01' },
    { TeamIdentifier: ['WRONGTEAM1'] },
  ])
    assert.throws(() => verifyApp(info, entitlements, { ...profile, ...patch }, expected))
  assert.throws(() =>
    verifyApp(info, { ...entitlements, 'get-task-allow': true }, profile, expected),
  )
  assert.throws(() =>
    verifyApp(
      { ...info, CFBundleIdentifier: 'dev.litch.app.dev' },
      entitlements,
      profile,
      expected,
    ),
  )
  assert.throws(() => verifyApp({ ...info, CFBundleVersion: '2' }, entitlements, profile, expected))
  assert.throws(
    () => verifyApp({ ...info, DTSDKName: 'iphoneos26.3' }, entitlements, profile, expected),
    /iOS SDK/,
  )
  assert.throws(
    () =>
      verifyApp(
        { ...info, UIApplicationSceneManifest: undefined },
        entitlements,
        profile,
        expected,
      ),
    /UIApplicationSceneManifest/,
  )
  assert.throws(
    () =>
      verifyApp(
        {
          ...info,
          UIApplicationSceneManifest: {
            UIApplicationSupportsMultipleScenes: false,
            UISceneConfigurations: { UIWindowSceneSessionRoleApplication: [{}] },
          },
        },
        entitlements,
        profile,
        expected,
      ),
    /UIApplicationSceneManifest/,
  )
})

test('TestFlight 不能绕过已封存候选或换 SHA，上传同一 IPA', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/release.yml', import.meta.url),
    'utf8',
  )
  const job = workflow.split('\n  ios-testflight:\n')[1].split('\n  seal:\n')[0]
  assert.match(job, /needs: \[candidate, seal\]/)
  assert.match(job, /!inputs.bypass-gate/)
  assert.match(job, /needs.seal.result == 'success'/)
  assert.match(job, /ref: \$\{\{ needs.candidate.outputs.sha \}\}/)
  assert.doesNotMatch(job, /continue-on-error/)
  const artifact = job.split(/uses: actions\/upload-artifact@[^\n]+\n/)
  assert.equal(artifact.length, 2, 'iOS 只上传独立的诊断产物')
  assert.doesNotMatch(artifact[1], /\bif:/)
  assert.match(artifact[1], /retention-days: 90\n/)
  assert.match(artifact[1], /path: \$\{\{ runner\.temp \}\}\/ios-diagnostics\n/)
  assert.doesNotMatch(artifact[1], /\.ipa\b|\.xcarchive\b|\.dSYM\b|\.map\b/)
  const script = readFileSync(new URL('./ios-testflight.mjs', import.meta.url), 'utf8')
  assert.match(script, /assert.equal\(sha, process.env.CANDIDATE_SHA/)
  assert.match(script, /result.ipa/)
})
