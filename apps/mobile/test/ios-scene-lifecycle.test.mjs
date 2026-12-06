import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const mobileRoot = fileURLToPath(new URL('..', import.meta.url))
const appConfig = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'))
const mobilePkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
// CI 的 unit 作业只装根依赖，不装 apps/mobile/node_modules；full/mobile-build 和本地装了依赖后会完整运行插件转换用例。
const hasMobileDeps = existsSync(
  new URL('../node_modules/expo-build-properties/package.json', import.meta.url),
)

test('app.json 通过 expo-build-properties 启用 iOS UIScene 生命周期且依赖版本满足要求', () => {
  const entry = appConfig.expo.plugins.find(
    (plugin) => Array.isArray(plugin) && plugin[0] === 'expo-build-properties',
  )
  assert.ok(entry, 'app.json 必须包含 expo-build-properties 插件配置')
  assert.equal(entry[1]?.ios?.enableSceneSupport, true)
  const expoVersion = /^(\d+)\.(\d+)\.(\d+)$/.exec(mobilePkg.dependencies?.expo ?? '')
  assert.ok(expoVersion, 'apps/mobile/package.json 必须精确锁定 expo 版本')
  const [major, minor, patch] = expoVersion.slice(1).map(Number)
  assert.ok(
    major > 57 || (major === 57 && (minor > 0 || patch >= 23)),
    `ios.enableSceneSupport 要求 expo >= 57.0.23，当前为 ${mobilePkg.dependencies?.expo}`,
  )
  assert.match(
    mobilePkg.dependencies?.['expo-build-properties'] ?? '',
    /^\d+\.\d+\.\d+$/,
    'apps/mobile/package.json 必须精确锁定 expo-build-properties 版本',
  )
})

test('expo-build-properties 转换 Expo 模板的 AppDelegate 与 Info.plist 以适配 iOS 27 Scene 生命周期', {
  skip: !hasMobileDeps,
}, async () => {
  const { withBuildProperties } = require('expo-build-properties')
  const entry = appConfig.expo.plugins.find(
    (plugin) => Array.isArray(plugin) && plugin[0] === 'expo-build-properties',
  )
  const props = entry[1]

  const configured = withBuildProperties(
    {
      ...appConfig.expo,
      _internal: { projectRoot: mobileRoot },
    },
    props,
  )

  const templateTgz = require.resolve('expo/template.tgz')
  const templateAppDelegate = execFileSync(
    'tar',
    ['-xOzf', templateTgz, 'package/ios/HelloWorld/AppDelegate.swift'],
    { encoding: 'utf8' },
  )

  const appDelegateMod = configured.mods?.ios?.appDelegate
  const infoPlistMod = configured.mods?.ios?.infoPlist
  assert.equal(typeof appDelegateMod, 'function', '应注册 appDelegate 配置插件钩子')
  assert.equal(typeof infoPlistMod, 'function', '应注册 infoPlist 配置插件钩子')

  const nextAppDelegate = await appDelegateMod({
    ...configured,
    modRequest: {},
    modResults: { language: 'swift', contents: templateAppDelegate },
  })
  assert.match(
    nextAppDelegate.modResults.contents,
    /class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider \{/,
  )
  assert.doesNotMatch(
    nextAppDelegate.modResults.contents,
    /UIWindow\(frame: UIScreen\.main\.bounds\)/,
  )
  assert.doesNotMatch(nextAppDelegate.modResults.contents, /factory\.startReactNative\(/)

  const nextInfoPlist = await infoPlistMod({
    ...configured,
    modRequest: {},
    modResults: {},
  })
  assert.deepEqual(nextInfoPlist.modResults.UIApplicationSceneManifest, {
    UIApplicationSupportsMultipleScenes: false,
    UISceneConfigurations: {
      UIWindowSceneSessionRoleApplication: [
        {
          UISceneConfigurationName: 'Default Configuration',
          UISceneDelegateClassName: 'EXExpoAppSceneDelegate',
        },
      ],
    },
  })
})
