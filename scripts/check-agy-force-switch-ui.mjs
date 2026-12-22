// Antigravity 切号“停止并切换”两端 UI 验收：
// 隔离 HOME + 模拟核心 + 隐藏 Electron（桌面）+ 独立空闲端口 RN Web 预览（手机），不占用 Android 模拟器。
// 用法：node scripts/check-agy-force-switch-ui.mjs [--desktop-only] [--mobile-only]
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createServer } from '../packages/ui/node_modules/vite/dist/node/index.js'
import { withChromiumTestArgs } from '../third_party/litch-automation/scripts/chromium-test-args.mjs'
import { removeTestTree } from './ci/remove-test-tree.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(join(root, 'apps/desktop/package.json'))
const desktopOnly = process.argv.includes('--desktop-only')
const mobileOnly = process.argv.includes('--mobile-only')
const output = resolve(
  process.env.LITCH_AGY_FORCE_OUTPUT ?? join(root, '.artifacts/agy-force-switch-ui'),
)

const PREVIEW_HTML = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Agy Force Switch Preview</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/@agy-force-preview.tsx"></script>
  </body>
</html>`

const PREVIEW_ENTRY = `
import './src/styles/index.css'
import { ChannelError, type CoreChannel, connectChannel, createMockCore, createPortPair, createReplica, serveChannel } from '@litch/core'
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { setAppearance } from './src/app/appearance.ts'
import type { Lang } from './src/i18n/index.ts'
import { ServicesProvider } from './src/app/services.tsx'
import { browserClock } from './src/boot/channel.ts'
import { AgyAccounts } from './src/devices/hconfig/AgyAccounts.tsx'

const WORK = 'a0000000-0000-4000-8000-000000000002'
const params = new URLSearchParams(location.search)
const lang: Lang = params.get('lang') === 'en' ? 'en' : 'zh-CN'
const theme = params.get('theme') === 'light' ? 'light' : 'dark'
const skin = params.get('skin') === 'human' ? 'human' : 'retro'
const scenario = params.get('scenario') ?? 'busy'

setAppearance({ lang, theme, skin })

const [uiPort, corePort] = createPortPair()
serveChannel(corePort, createMockCore({ clock: browserClock, lang }), { clock: browserClock })
const baseChannel = connectChannel(uiPort)

const calls: Array<{ name: string; params: unknown }> = []
;(window as unknown as { __agyDesktopCalls: typeof calls }).__agyDesktopCalls = calls

let recheckState: 'mismatch' | 'ready' = 'mismatch'
let recheckCurrent: string = WORK

const channel: CoreChannel = {
  ...baseChannel,
  async command(name, payload) {
    if (name.startsWith('agy.accounts.') || name.startsWith('acp.auth.')) {
      calls.push({ name, params: payload })
    }
    if (name === 'agy.accounts.list') {
      const roster = await baseChannel.command('agy.accounts.list', payload as never)
      const withCap =
        scenario === 'legacy-busy'
          ? { ...roster, forceSelect: false }
          : { ...roster, forceSelect: true }
      if (scenario !== 'recheck-busy') return withCap as never
      return {
        ...withCap,
        current: recheckCurrent,
        accounts: withCap.accounts.map((item) =>
          item.id === 'default' ? { ...item, state: recheckState } : item,
        ),
      } as never
    }
    if (name === 'agy.accounts.select') {
      const p = payload as { litchAgyAccountId?: string; force?: boolean }
      if (
        scenario === 'busy' ||
        scenario === 'legacy-busy' ||
        scenario === 'recheck-busy' ||
        scenario === 'force-fail' ||
        scenario === 'force-unsupported'
      ) {
        if (p.force !== true) {
          throw new ChannelError('busy', 'Antigravity 正忙', undefined, { key: 'agyAccountIdle' })
        }
        if (scenario === 'force-unsupported') {
          throw new ChannelError('unsupported', '旧设备不支持强切', undefined, {
            key: 'agyAccountForceUnsupported',
          })
        }
        if (scenario === 'force-fail') {
          throw new ChannelError('rejected', '未能停止运行中的 Antigravity，请稍后重试')
        }
        if (scenario === 'recheck-busy') {
          recheckState = 'ready'
          recheckCurrent = p.litchAgyAccountId ?? 'default'
          return { current: recheckCurrent } as never
        }
      }
    }
    if (scenario === 'logout-busy' && name === 'acp.auth.logout') {
      throw new ChannelError('busy', 'Antigravity 正忙', undefined, { key: 'agyAccountIdle' })
    }
    if (scenario === 'relogin-busy' && name === 'acp.auth.authenticate') {
      throw new ChannelError('busy', 'Antigravity 正忙', undefined, { key: 'agyAccountIdle' })
    }
    return baseChannel.command(name, payload as never)
  },
}

const replica = createReplica(channel)
replica.start()

function Host() {
  const [mounted, setMounted] = useState(true)
  ;(window as unknown as { __unmountAgy?: () => void }).__unmountAgy = () => setMounted(false)
  return (
    <div style={{ padding: 20, maxWidth: 920, margin: '0 auto' }}>
      {mounted ? <AgyAccounts deviceId="local" /> : <div data-unmounted>unmounted</div>}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ServicesProvider value={{ channel, replica, shell: 'browser' }}>
      <Host />
    </ServicesProvider>
  </StrictMode>,
)
`

function agyPreviewPlugin() {
  return {
    name: 'litch:agy-force-preview',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        if (url.pathname === '/agy-force-preview.html') {
          const html = await server.transformIndexHtml(
            req.url ?? '/agy-force-preview.html',
            PREVIEW_HTML,
          )
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end(html)
          return
        }
        next()
      })
    },
    resolveId(id) {
      const target = join(root, 'packages/ui/@agy-force-preview.tsx')
      if (id === '/@agy-force-preview.tsx' || id === target) return target
      return null
    },
    load(id) {
      if (id === join(root, 'packages/ui/@agy-force-preview.tsx')) return PREVIEW_ENTRY
      return null
    },
  }
}

async function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close((err) => (err ? reject(err) : resolvePort(port)))
    })
  })
}

async function waitHttp(url, timeoutMs = 120_000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      // 服务尚未就绪
    }
    await delay(250)
  }
  throw new Error(`等待预览服务超时：${url}`)
}

const home = await mkdtemp(join(tmpdir(), 'litch-agy-force-ui-'))
await mkdir(output, { recursive: true })

let viteServer = null
let mobileProc = null

try {
  let desktopUrl = ''
  if (!mobileOnly) {
    viteServer = await createServer({
      root: join(root, 'packages/ui'),
      configFile: join(root, 'packages/ui/vite.config.ts'),
      plugins: [agyPreviewPlugin()],
      server: { host: '127.0.0.1', port: 0, strictPort: false },
    })
    await viteServer.listen()
    desktopUrl = `http://127.0.0.1:${viteServer.httpServer.address().port}/agy-force-preview.html`
  }

  let mobileUrl = ''
  if (!desktopOnly) {
    const port = await freePort()
    const mobileRoot = join(root, 'apps/mobile')
    const cli = join(mobileRoot, 'node_modules/expo/bin/cli')
    mobileProc = spawn(
      process.execPath,
      [cli, 'start', '--web', '--offline', '--port', String(port)],
      {
        cwd: mobileRoot,
        detached: process.platform !== 'win32',
        env: {
          ...process.env,
          HOME: home,
          EXPO_NO_TELEMETRY: '1',
          EXPO_NO_DOTENV: '1',
          EXPO_NO_TYPESCRIPT_SETUP: '1',
          EXPO_PUBLIC_LITCH_E2E: '1',
          BROWSER: 'none',
          FORCE_COLOR: '0',
          CI: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    let mobileLogs = ''
    mobileProc.stdout.on('data', (chunk) => {
      mobileLogs += String(chunk)
    })
    mobileProc.stderr.on('data', (chunk) => {
      mobileLogs += String(chunk)
    })
    mobileUrl = `http://127.0.0.1:${port}`
    try {
      await waitHttp(mobileUrl, 90_000)
    } catch (error) {
      console.error(mobileLogs.slice(-3000))
      throw error
    }
  }

  const child = spawn(
    require('electron'),
    withChromiumTestArgs([join(root, 'scripts/agy-force-switch-electron.mjs')]),
    {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        CODEX_HOME: join(home, '.codex'),
        CLAUDE_CONFIG_DIR: join(home, '.claude'),
        LITCH_LOG_DIR: join(home, 'logs'),
        LITCH_AGY_FORCE_OUTPUT: output,
        ...(desktopUrl ? { LITCH_AGY_DESKTOP_URL: desktopUrl } : {}),
        ...(mobileUrl ? { LITCH_AGY_MOBILE_URL: mobileUrl } : {}),
      },
      stdio: 'inherit',
    },
  )
  const timer = setTimeout(() => child.kill('SIGKILL'), 240_000)
  try {
    const code = await new Promise((done, reject) => {
      child.once('error', reject)
      child.once('exit', done)
    })
    if (code !== 0) throw new Error(`Antigravity 停止并切换 UI 验收失败：${code}`)
  } finally {
    clearTimeout(timer)
  }
} finally {
  if (mobileProc?.pid) {
    try {
      process.kill(process.platform === 'win32' ? mobileProc.pid : -mobileProc.pid, 'SIGTERM')
    } catch {}
    await delay(300)
    if (mobileProc.exitCode === null) {
      try {
        process.kill(process.platform === 'win32' ? mobileProc.pid : -mobileProc.pid, 'SIGKILL')
      } catch {}
    }
  }
  if (viteServer) await viteServer.close()
  removeTestTree(home)
}
