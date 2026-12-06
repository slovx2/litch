import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const mobileRoot = fileURLToPath(new URL('..', import.meta.url))
const appConfig = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'))

test('app.json 通过 expo-build-properties 启用 iOS UIScene 生命周期', () => {
  const entry = appConfig.expo.plugins.find(
    (plugin) => Array.isArray(plugin) && plugin[0] === 'expo-build-properties',
  )
  assert.ok(entry, 'app.json 必须包含 expo-build-properties 插件配置')
  assert.equal(entry[1]?.ios?.enableSceneSupport, true)
})

test('expo-build-properties 转换 Expo 模板的 AppDelegate 与 Info.plist 以适配 iOS 27 Scene 生命周期', async () => {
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
