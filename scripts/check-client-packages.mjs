// 验证 @litch/protocol 与 @litch/core 的干净构建、tarball 闭包、SHA-256 清单、
// 仓外 NodeNext/Bundler 类型检查、Node 运行时导入及本地 file: 联调。
//
//   node scripts/check-client-packages.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse } from '@babel/parser'
import {
  CLIENT_PACKAGES_CHECKSUMS,
  CLIENT_PACKAGES_MANIFEST,
  packageClientPackages,
} from './package-client-packages.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const tsc = join(repo, 'node_modules', 'typescript', 'bin', 'tsc')

function npmCommand() {
  if (process.env.npm_execpath) {
    return { command: process.execPath, prefix: [process.env.npm_execpath] }
  }
  return { command: process.platform === 'win32' ? 'npm.cmd' : 'npm', prefix: [] }
}

/** 用 AST 提取真实的 import/export 模块标识符，避免匹配到示例源码字符串字面量。 */
function extractSpecifiers(source, filename) {
  const ast = parse(source, {
    sourceType: 'module',
    plugins: filename.endsWith('.mjs') ? ['importAttributes'] : ['typescript', 'importAttributes'],
  })
  const found = []
  for (const node of ast.program.body) {
    if (
      (node.type === 'ImportDeclaration' ||
        node.type === 'ExportNamedDeclaration' ||
        node.type === 'ExportAllDeclaration') &&
      node.source?.value
    ) {
      found.push(node.source.value)
    }
  }
  return found
}

function checkTarballClosure(packed, rootVersion, tempDir) {
  const pkgDir = join(repo, packed.localFilePath)
  const pkgJson = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
  assert.equal(pkgJson.version, rootVersion, `${packed.name} 版本应与根包一致`)
  assert.equal(pkgJson.dependencies, undefined, `${packed.name} 不应声明运行依赖`)
  assert.ok(packed.files.includes('package.json'), `${packed.name} 缺少 package.json`)

  const unpacked = join(tempDir, `unpacked-${packed.name.replace('@', '').replace('/', '-')}`)
  mkdirSync(unpacked, { recursive: true })
  execFileSync('tar', ['-xzf', packed.file, '-C', unpacked], { stdio: 'inherit' })
  const root = join(unpacked, 'package')
  const fileSet = new Set(packed.files)

  for (const rel of packed.files) {
    assert.ok(!rel.includes('/test/'), `${packed.name} 不应打包测试文件：${rel}`)
    assert.ok(
      rel === 'package.json' || rel.startsWith('dist/'),
      `${packed.name} 包含非预期的打包路径：${rel}`,
    )
    if (!/\.(?:mjs|d\.mts|d\.ts)$/.test(rel)) continue
    const full = join(root, rel)
    const content = readFileSync(full, 'utf8')
    for (const specifier of extractSpecifiers(content, rel)) {
      if (rel.endsWith('.mjs')) {
        assert.ok(
          !isBuiltin(specifier),
          `${packed.name} 运行时产物不应依赖 Node 内置模块：${rel} -> ${specifier}`,
        )
        assert.ok(
          specifier.startsWith('.'),
          `${packed.name} 运行时产物存在未声明的外部依赖：${rel} -> ${specifier}`,
        )
      } else {
        assert.ok(
          specifier.startsWith('.'),
          `${packed.name} 类型声明存在未声明的外部依赖：${rel} -> ${specifier}`,
        )
      }
      const target = relative(root, resolve(dirname(full), specifier)).replaceAll('\\', '/')
      const exists =
        fileSet.has(target) ||
        (rel.endsWith('.d.mts') &&
          (fileSet.has(target.replace(/\.mjs$/, '.d.mts')) ||
            fileSet.has(target.replace(/\.js$/, '.d.ts')))) ||
        (rel.endsWith('.d.ts') && fileSet.has(target.replace(/\.js$/, '.d.ts')))
      assert.ok(exists, `${packed.name} tarball 缺少引用目标：${rel} -> ${specifier} (${target})`)
    }
  }
}

const CONSUMER_SOURCE = `import type {
  ClientInfo,
  DeviceRuntimeInfo,
  JsonRpcMessage,
  Thread,
} from '@litch/protocol'
import {
  CODEX_PROTOCOL_VERSION,
  EXTENSION,
  isRequest,
} from '@litch/protocol'
import { FEISHU_EXTENSION } from '@litch/protocol/feishu'
import { HARNESS_IDENTITY, harnessIdentity } from '@litch/protocol/harness-identity'
import type { CoreChannel, DeviceView, Replica } from '@litch/core'
import {
  connectChannel,
  createMockCore,
  createPortPair,
  createReplica,
  keys,
  phrase,
  serveChannel,
} from '@litch/core'

const clientInfo: ClientInfo = { name: 'external-host', title: null, version: '1.0.0' }
const sampleRpc: JsonRpcMessage = { id: 1, method: 'runtime/info', params: {} }
const runtimeCheck = (info: DeviceRuntimeInfo, thread: Thread): string =>
  \`\${info.device.os}:\${thread.id}\`
void runtimeCheck

if (!CODEX_PROTOCOL_VERSION) throw new Error('missing CODEX_PROTOCOL_VERSION')
if (!EXTENSION.harness) throw new Error('missing EXTENSION.harness')
if (!FEISHU_EXTENSION) throw new Error('missing FEISHU_EXTENSION')
if (!isRequest(sampleRpc)) throw new Error('isRequest failed')
if (!HARNESS_IDENTITY['claude-code'] || !harnessIdentity('pi')) {
  throw new Error('harnessIdentity failed')
}

const clock = {
  now: Date.now,
  setTimer(fn: () => void, ms: number) {
    const timer = setTimeout(fn, ms)
    return () => clearTimeout(timer)
  },
}
const mock = createMockCore({ clock, chunkMs: 0 })
const [clientPort, hostPort] = createPortPair()
const stopServe = serveChannel(hostPort, mock, { clock })
const channel: CoreChannel = connectChannel(clientPort)
const replica: Replica = createReplica(channel)
const stopReplica = replica.start()

const devices = await new Promise<DeviceView[] | undefined>((resolveValue) => {
  const existing = replica.store.get<DeviceView[]>(keys.devices)
  if (existing && existing.length > 0) {
    resolveValue(existing)
    return
  }
  const unsub = replica.store.subscribe(keys.devices, () => {
    const value = replica.store.get<DeviceView[]>(keys.devices)
    if (value && value.length > 0) {
      unsub()
      resolveValue(value)
    }
  })
})
if (!devices || devices.length === 0) throw new Error('mock core returned no devices')
const label = phrase('connect.noEntry')
if (label.key !== 'connect.noEntry') throw new Error('phrase mismatch')

stopReplica()
channel.close()
stopServe()
console.log(JSON.stringify({ ok: true, client: clientInfo.name, devices: devices.length }))
`

function verifyConsumer({ dir, deps, env, checkBundler = true }) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'package.json'),
    `${JSON.stringify({ private: true, type: 'module', dependencies: deps }, null, 2)}\n`,
  )
  const { command, prefix } = npmCommand()
  execFileSync(
    command,
    [
      ...prefix,
      'install',
      '--ignore-scripts',
      '--offline',
      '--no-audit',
      '--no-fund',
      '--package-lock=false',
    ],
    { cwd: dir, env, stdio: 'inherit' },
  )

  writeFileSync(join(dir, 'consumer.mts'), CONSUMER_SOURCE)
  writeFileSync(
    join(dir, 'tsconfig.nodenext.json'),
    `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2023',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          lib: ['ES2023'],
          strict: true,
          skipLibCheck: false,
          types: ['node'],
          typeRoots: [join(repo, 'node_modules', '@types')],
          outDir: 'out-nodenext',
        },
        include: ['consumer.mts'],
      },
      null,
      2,
    )}\n`,
  )
  execFileSync(process.execPath, [tsc, '-p', join(dir, 'tsconfig.nodenext.json')], {
    cwd: dir,
    env,
    stdio: 'inherit',
  })

  if (checkBundler) {
    writeFileSync(
      join(dir, 'tsconfig.bundler.json'),
      `${JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2023',
            module: 'ESNext',
            moduleResolution: 'Bundler',
            lib: ['ES2023'],
            strict: true,
            skipLibCheck: false,
            noEmit: true,
            types: ['node'],
            typeRoots: [join(repo, 'node_modules', '@types')],
          },
          include: ['consumer.mts'],
        },
        null,
        2,
      )}\n`,
    )
    execFileSync(process.execPath, [tsc, '-p', join(dir, 'tsconfig.bundler.json')], {
      cwd: dir,
      env,
      stdio: 'inherit',
    })
  }

  const out = execFileSync(process.execPath, [join(dir, 'out-nodenext', 'consumer.mjs')], {
    cwd: dir,
    env,
    encoding: 'utf8',
  }).trim()
  const parsed = JSON.parse(out)
  assert.equal(parsed.ok, true)
  assert.ok(parsed.devices >= 1)
  return parsed
}

export async function checkClientPackages() {
  const temp = mkdtempSync(join(tmpdir(), 'litch-client-packages-check-'))
  try {
    const outDir = join(temp, 'out')
    const home = join(temp, 'home')
    mkdirSync(home)
    const env = {
      ...process.env,
      HOME: home,
      CODEX_HOME: join(home, 'codex'),
      CLAUDE_CONFIG_DIR: join(home, 'claude'),
      CHA_STATE_DIR: join(home, 'adapter'),
      npm_config_cache: join(temp, 'npm-cache'),
      npm_config_userconfig: join(home, '.npmrc'),
    }

    const result = await packageClientPackages({ outDir })
    assert.equal(result.packages.length, 2, '应产出 @litch/protocol 与 @litch/core 两个包')

    // 校验 SHA256SUMS 与 manifest 一致
    const checksumText = readFileSync(join(outDir, CLIENT_PACKAGES_CHECKSUMS), 'utf8')
      .trim()
      .split('\n')
    const manifest = JSON.parse(readFileSync(join(outDir, CLIENT_PACKAGES_MANIFEST), 'utf8'))
    assert.equal(manifest.version, result.version)
    assert.equal(manifest.packages.length, 2)
    for (const item of result.packages) {
      const actualSha = createHash('sha256').update(readFileSync(item.file)).digest('hex')
      assert.equal(actualSha, item.sha256)
      assert.ok(
        checksumText.includes(`${actualSha}  ${item.filename}`),
        `${CLIENT_PACKAGES_CHECKSUMS} 缺少 ${item.filename}`,
      )
      const listed = manifest.packages.find((entry) => entry.name === item.name)
      assert.ok(listed, `${CLIENT_PACKAGES_MANIFEST} 缺少 ${item.name}`)
      assert.equal(listed.sha256, actualSha)
      assert.equal(listed.bytes, item.bytes)
      checkTarballClosure(item, result.version, temp)
    }

    const protocolPkg = result.packages.find((item) => item.name === '@litch/protocol')
    const corePkg = result.packages.find((item) => item.name === '@litch/core')
    assert.ok(protocolPkg && corePkg)

    // 1. 仓外 tarball 离线消费验证（NodeNext + Bundler + Node 运行时）
    const tarballResult = verifyConsumer({
      dir: join(temp, 'consumer-tarball'),
      deps: {
        '@litch/protocol': `file:${protocolPkg.file}`,
        '@litch/core': `file:${corePkg.file}`,
      },
      env,
      checkBundler: true,
    })

    // 2. 仓外本地 file: 目录联调消费验证
    const localResult = verifyConsumer({
      dir: join(temp, 'consumer-local'),
      deps: {
        '@litch/protocol': `file:${join(repo, 'packages', 'protocol')}`,
        '@litch/core': `file:${join(repo, 'packages', 'core')}`,
      },
      env,
      checkBundler: false,
    })

    // 3. 浏览器环境打包验证（若已安装桌面/UI 侧 esbuild，确认无 Node/Electron 泄漏）
    const esbuildCandidate = [
      join(repo, 'apps', 'desktop', 'node_modules', 'esbuild', 'lib', 'main.js'),
      join(repo, 'packages', 'ui', 'node_modules', 'esbuild', 'lib', 'main.js'),
    ].find((candidate) => existsSync(candidate))
    let browserBundle = false
    if (esbuildCandidate) {
      const { build } = await import(pathToFileURL(esbuildCandidate).href)
      await build({
        stdin: {
          contents:
            "import { CODEX_PROTOCOL_VERSION } from '@litch/protocol'; import { createMockCore, createReplica, keys } from '@litch/core'; globalThis.__check = { CODEX_PROTOCOL_VERSION, createMockCore, createReplica, keys };",
          resolveDir: join(temp, 'consumer-tarball'),
        },
        bundle: true,
        platform: 'browser',
        format: 'esm',
        target: 'es2023',
        write: false,
      })
      browserBundle = true
    }

    return {
      ok: true,
      version: result.version,
      packages: result.packages.map((item) => ({
        name: item.name,
        filename: item.filename,
        bytes: item.bytes,
        sha256: item.sha256,
      })),
      tarballResult,
      localResult,
      browserBundle,
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await checkClientPackages()
  console.log(JSON.stringify(report, null, 2))
}
