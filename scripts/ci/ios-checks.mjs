// iOS只编译模拟器并跑单测；不启动Maestro，不创建签名归档或上传商店。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { goEnvironment } from './go-toolchains.mjs'

// Expo要求Swift tools 6.2；只给iOS子命令选固定Xcode，不改变同job的其他Mac检查。
export function iosEnvironment(env = process.env) {
  return goEnvironment('mobile', {
    ...env,
    CI: '1',
    ...(env.GITHUB_ACTIONS === 'true'
      ? { DEVELOPER_DIR: '/Applications/Xcode_26.3.app/Contents/Developer' }
      : {}),
  })
}

// 仅 Android 补原生能力的模块（图片选择器、横向滚动手势保护），iOS 使用 Expo/系统默认实现。
// 若开始声明 Apple 平台，仍按常规模块检查。
const ANDROID_ONLY_MODULES = {
  'litch-images': 'dev.litch.images.LitchImagesModule',
  'litch-scroll': 'dev.litch.scroll.LitchScrollModule',
}

function checkAndroidOnlyModule(name, dir, config, moduleClass) {
  assert.deepEqual(config.platforms, ['android'], `${name} 必须明确声明 Android 单平台`)
  assert.ok(
    Array.isArray(config.android?.modules) && config.android.modules.includes(moduleClass),
    `${name} 缺少 Android 模块声明`,
  )
  assert.ok(!('ios' in config || 'apple' in config), `${name} 存在未声明的 Apple 配置`)
  const files = readdirSync(dir, { recursive: true })
  assert.ok(
    !files.some((path) =>
      /(^|[\\/])(ios|apple)([\\/]|$)|\.(podspec(?:\.json)?|swift|m|mm)$/i.test(path),
    ),
    `${name} 存在未声明的 Apple 源码或 podspec`,
  )
}

export function iosReadiness(root = fileURLToPath(new URL('../../apps/mobile/', import.meta.url))) {
  const names = []
  const declared = []
  for (const name of readdirSync(join(root, 'modules'))) {
    if (!name.startsWith('litch-')) continue
    const dir = join(root, 'modules', name)
    const config = JSON.parse(readFileSync(join(dir, 'expo-module.config.json')))
    if (config.platforms?.some((platform) => ['ios', 'apple'].includes(platform))) {
      declared.push(name)
    } else if (Object.hasOwn(ANDROID_ONLY_MODULES, name)) {
      checkAndroidOnlyModule(name, dir, config, ANDROID_ONLY_MODULES[name])
      continue
    }
    names.push(name)
  }
  assert.ok(names.length > 0, '缺少本地原生模块目录')
  if (!declared.length) {
    assert.ok(
      names.every((name) => {
        const dir = join(root, 'modules', name, 'ios')
        return !existsSync(dir) || readdirSync(dir).length === 0
      }),
      '已有iOS源码但未声明平台，禁止跳过构建',
    )
    return { ready: false, reason: 'iOS原生模块尚未合入；只执行手机单测与类型检查' }
  }
  assert.deepEqual(declared, names, 'iOS原生模块只合入了一部分，禁止静默跳过')
  for (const name of names) {
    const dir = join(root, 'modules', name, 'ios')
    assert.ok(
      existsSync(dir) && readdirSync(dir).some((file) => file.endsWith('.podspec')),
      `缺少${name}的iOS podspec`,
    )
  }
  return { ready: true }
}

export function iosCommands(root = 'apps/mobile') {
  const state = iosReadiness(root)
  const commands = [
    ['go', ['test', './...'], 'mobile'],
    ['npm', ['ci', '--prefix', root, '--no-audit', '--no-fund']],
    ['npm', ['run', 'mobile:test']],
    ['npm', ['run', 'typecheck', '--prefix', root]],
    ['npm', ['run', 'mobile:test:markdown']],
  ]
  if (state.ready) {
    commands.push(
      ['npm', ['run', 'web:build'], root],
      // podspec引用生成的Go桥与许可，必须在pod install之前准备。
      ['bash', ['scripts/build-ssh-ios.sh'], root],
      [
        'npx',
        ['--no-install', 'expo', 'prebuild', '--platform', 'ios', '--clean', '--no-install'],
        root,
      ],
      ['gem', ['install', 'cocoapods', '--version', '1.16.2', '--no-document']],
      ['pod', ['_1.16.2_', 'install'], join(root, 'ios')],
      [
        'xcodebuild',
        [
          '-workspace',
          'Litch.xcworkspace',
          '-scheme',
          'Litch',
          '-configuration',
          'Release',
          '-sdk',
          'iphonesimulator',
          '-destination',
          'generic/platform=iOS Simulator',
          '-derivedDataPath',
          resolve(root, '.ci-ios-build'),
          // Go桥只提供Apple Silicon模拟器切片，与本地构建脚本保持一致。
          'ARCHS=arm64',
          'CODE_SIGNING_ALLOWED=NO',
          'build',
        ],
        join(root, 'ios'),
      ],
    )
    const scripts = JSON.parse(readFileSync(join(root, 'package.json'))).scripts
    if (scripts['test:ios']) commands.push(['npm', ['run', 'test:ios'], root])
  }
  return { state, commands }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.equal(process.platform, 'darwin')
  const gems = join(process.env.HOME, '.ci-gems')
  process.env.GEM_HOME = gems
  process.env.GEM_PATH = gems
  process.env.PATH = `${join(gems, 'bin')}:${process.env.PATH}`
  const { state, commands } = iosCommands()
  const env = iosEnvironment()
  if (state.ready)
    assert.equal(
      execFileSync('ruby', ['-e', 'print RUBY_VERSION'], { encoding: 'utf8' }),
      '3.4.7',
      'iOS构建要求Ruby 3.4.7',
    )
  console.log(`IOS_BUILD_SCOPE ${JSON.stringify(state)}`)
  if (state.ready)
    console.log(
      `IOS_XCODE ${execFileSync('xcodebuild', ['-version'], { env, encoding: 'utf8' }).trim()}`,
    )
  const manifest = 'apps/mobile/package.json'
  const before = readFileSync(manifest, 'utf8')
  try {
    for (const [command, args, cwd] of commands) {
      execFileSync(command, args, {
        cwd,
        env,
        stdio: 'inherit',
      })
      if (command === 'npx') {
        // Expo会补run:ios等脚本；允许生成工程，但不允许悄悄改动锁定的依赖。
        const original = JSON.parse(before)
        const generated = JSON.parse(readFileSync(manifest, 'utf8'))
        for (const field of ['dependencies', 'devDependencies', 'overrides'])
          assert.deepEqual(generated[field], original[field], 'Expo改变了依赖，须先在源码里锁定')
      }
    }
  } finally {
    writeFileSync(manifest, before)
  }
}
