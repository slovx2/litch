// 远程传输心跳的单元测试（src/test/transport.test.mts）：回环上的 WebSocket，不连真实设备。
//   node scripts/test-transport.mjs
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const app = fileURLToPath(new URL('..', import.meta.url))
const directory = mkdtempSync(join(tmpdir(), 'litch-transport-tests-'))
try {
  const output = join(directory, 'transport.test.mjs')
  await build({
    entryPoints: [join(app, 'src/test/transport.test.mts')],
    outfile: output,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    // ws 是 CommonJS 包，打成 ESM 后它的 require 要有来处
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
  })
  const result = spawnSync(process.execPath, ['--test', '--test-timeout=10000', output], {
    stdio: 'inherit',
    env: { ...process.env, HOME: directory, CODEX_HOME: join(directory, 'codex') },
  })
  process.exitCode = result.status ?? 1
} finally {
  rmSync(directory, { recursive: true, force: true })
}
