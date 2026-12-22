// 独立适配器的原生组件。正式桌面助手只信任 Electron 主程序，不能拿来给 Node 直接复用。
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildHelper, signHelper } from '../apps/computer-use/build-app.mjs'
import { LITCH_HOST_IDENTITY } from '../apps/computer-use/host-identity.mjs'
import { WIN_HELPER_EXE, winHelperPath } from '../apps/desktop/scripts/win-helper.mjs'
import { nativeTarget } from './adapter-stage.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const identity = {
  ...LITCH_HOST_IDENTITY,
  helperId: 'io.github.slovx2.litch.device-computer-use',
  helperName: 'Litch Device Computer Use',
  allowedPeerIds: ['io.github.slovx2.litch.device-node'],
}
const app = `${identity.helperName}.app`

export function computerUseFiles(target) {
  if (target === 'win32-x64') return [WIN_HELPER_EXE, 'desktop-status.exe']
  if (target === 'darwin-arm64' || target === 'darwin-x64')
    return [`${app}/Contents/MacOS/LitchComputerUse`, 'desktop-status']
  if (target === 'linux-x64' || target === 'linux-arm64') return []
  throw new Error(`不支持的 Computer Use 平台：${target}`)
}

export function checkComputerUse(dir, target) {
  for (const file of computerUseFiles(target)) {
    const path = join(dir, file)
    if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`缺少原生组件：${path}`)
    const actual = nativeTarget(path)
    if (!actual || `${actual.platform}-${actual.arch}` !== target)
      throw new Error(`原生组件不是 ${target}：${path}`)
    if (target.startsWith('darwin-') && !(statSync(path).mode & 0o111))
      throw new Error(`原生组件不可执行：${path}`)
  }
  if (target.startsWith('darwin-')) {
    const plist = readFileSync(join(dir, app, 'Contents/Info.plist'), 'utf8')
    if (!plist.includes(`<string>${identity.helperId}</string>`))
      throw new Error('不是工作机专用的 Computer Use 助手')
  }
}

export function stageComputerUse(
  root,
  target,
  prebuilt = process.env.LITCH_ADAPTER_COMPUTER_USE_ROOT,
) {
  if (!computerUseFiles(target).length) return
  const dir = join(root, 'computer-use')
  const [, arch] = target.split('-')
  if (prebuilt) {
    const source = resolve(prebuilt, target)
    checkComputerUse(source, target)
    mkdirSync(dir, { recursive: true })
    for (const file of target === 'win32-x64' ? computerUseFiles(target) : [app, 'desktop-status'])
      cpSync(join(source, file), join(dir, file), { recursive: true })
  } else if (target === 'win32-x64') {
    const exe = winHelperPath()
    if (!existsSync(exe))
      throw new Error(
        '缺少 Windows 助手；在 Windows 运行 node apps/desktop/scripts/build-computer-use-win.mjs，或设置 LITCH_COMPUTER_USE_WIN_HELPER',
      )
    mkdirSync(dir, { recursive: true })
    cpSync(exe, join(dir, WIN_HELPER_EXE))
    execFileSync(
      'go',
      ['build', '-trimpath', '-o', resolve(dir, 'desktop-status.exe'), './cmd/computer-use-status'],
      {
        cwd: repo,
        env: { ...process.env, GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' },
        stdio: 'inherit',
      },
    )
  } else {
    if (process.platform !== 'darwin')
      throw new Error(
        'macOS 助手需要 Swift 和 codesign，交叉打包请设置 LITCH_ADAPTER_COMPUTER_USE_ROOT',
      )
    mkdirSync(dir, { recursive: true })
    const helper = buildHelper({ out: dir, arch, hostIdentity: identity, appName: app })
    // 仅供独立集成开发：原生助手按同用户、启动令牌验证；不改正式桌面签名或 peer 校验。
    signHelper(helper)
    const probe = join(dir, 'desktop-status')
    execFileSync(
      'xcrun',
      [
        'swiftc',
        '-O',
        '-target',
        `${arch === 'x64' ? 'x86_64' : arch}-apple-macosx14.0`,
        join(repo, 'apps/computer-use/desktop-status.swift'),
        '-o',
        probe,
      ],
      { stdio: 'inherit' },
    )
    execFileSync('codesign', ['--force', '--sign', '-', probe], { stdio: 'inherit' })
  }
  checkComputerUse(dir, target)
}
