// issue V2 来源多选与详情编辑界面验收（X-37）：正式 UI + 模拟核心、隔离 HOME、隐藏 Electron 窗口，不连接真实设备。
// 用法：PATH="/opt/homebrew/opt/node@24/bin:$PATH" node scripts/check-issue-origin-ui.mjs
// 截图输出到 LITCH_ISSUE_ORIGIN_OUTPUT（默认 ../.local/issue-sources-preview/desktop-electron）。
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from '../packages/ui/node_modules/vite/dist/node/index.js'
import { withChromiumTestArgs } from '../third_party/litch-automation/scripts/chromium-test-args.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(join(root, 'apps/desktop/package.json'))
const home = await mkdtemp(join(tmpdir(), 'litch-issue-origin-ui-'))
const output = resolve(
  process.env.LITCH_ISSUE_ORIGIN_OUTPUT ??
    join(root, '../.local/issue-sources-preview/desktop-electron'),
)
await mkdir(output, { recursive: true })

const server = await createServer({
  root: join(root, 'packages/ui'),
  configFile: join(root, 'packages/ui/vite.config.ts'),
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false },
  logLevel: 'error',
})
await server.listen()

try {
  const child = spawn(
    require('electron'),
    withChromiumTestArgs([join(root, 'scripts/issue-origin-ui-electron.mjs')]),
    {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        CODEX_HOME: join(home, '.codex'),
        CLAUDE_CONFIG_DIR: join(home, '.claude'),
        LITCH_LOG_DIR: join(home, 'logs'),
        LITCH_ISSUE_ORIGIN_URL: `http://127.0.0.1:${server.httpServer.address().port}`,
        LITCH_ISSUE_ORIGIN_OUTPUT: output,
      },
      stdio: 'inherit',
    },
  )
  const timer = setTimeout(() => child.kill('SIGKILL'), 120_000)
  try {
    const code = await new Promise((done, reject) => {
      child.once('error', reject)
      child.once('exit', done)
    })
    if (code !== 0) throw new Error(`issue 来源 UI 验收失败：exit ${code}`)
  } finally {
    clearTimeout(timer)
  }
} finally {
  await server.close()
  await rm(home, { recursive: true, force: true }).catch(() => {})
}
