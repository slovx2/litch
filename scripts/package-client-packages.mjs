// 将 @litch/protocol 与 @litch/core 打包为外部宿主可消费的 tarball，并输出 SHA-256 清单与发布清单。
//
//   node scripts/package-client-packages.mjs [--out 目录] [--only protocol|core|chat-ui] [--with-chat] [--no-build]
//
// 产物：
//   litch-protocol-<版本>.tgz
//   litch-core-<版本>.tgz
//   litch-client-packages-SHA256SUMS.txt     sha256sum -c 可直接校验
//   litch-client-packages-manifest.json      版本号、提交 SHA、各包文件名/大小/SHA-256/导出入口
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildChatPackage, chatPackage } from './build-chat-ui.mjs'
import { buildClientPackages, CLIENT_PACKAGES } from './build-client-packages.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))

export const CLIENT_PACKAGES_CHECKSUMS = 'litch-client-packages-SHA256SUMS.txt'
export const CLIENT_PACKAGES_MANIFEST = 'litch-client-packages-manifest.json'

async function sha256Of(file) {
  const hash = createHash('sha256')
  await pipeline(createReadStream(file), hash)
  return hash.digest('hex')
}

function readCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()
  } catch {
    return null
  }
}

function npmCommand() {
  if (process.env.npm_execpath) {
    return { command: process.execPath, prefix: [process.env.npm_execpath] }
  }
  return { command: process.platform === 'win32' ? 'npm.cmd' : 'npm', prefix: [] }
}

/** 用隔离的 HOME / npm 缓存打包单个 tarball，避免触碰本机用户配置。 */
function packOne(spec, outDir) {
  const scratch = mkdtempSync(join(tmpdir(), 'litch-client-pack-'))
  try {
    const home = join(scratch, 'home')
    mkdirSync(home)
    const { command, prefix } = npmCommand()
    const raw = execFileSync(
      command,
      [...prefix, 'pack', '--ignore-scripts', '--json', '--pack-destination', outDir],
      {
        cwd: spec.dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'inherit'],
        env: {
          ...process.env,
          HOME: home,
          npm_config_cache: join(scratch, 'npm-cache'),
          npm_config_userconfig: join(home, '.npmrc'),
        },
      },
    )
    const parsed = JSON.parse(raw)
    const item = Array.isArray(parsed) ? parsed[0] : parsed
    if (!item?.filename) {
      throw new Error(`${spec.name} npm pack 未返回文件名`)
    }
    return item
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export async function packageClientPackages({
  outDir = join(repo, '.artifacts', 'client-packages'),
  only,
  skipBuild = false,
  withChat = false,
} = {}) {
  const resolvedOut = resolve(outDir)
  mkdirSync(resolvedOut, { recursive: true })
  const rootManifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))
  const available = [...CLIENT_PACKAGES, chatPackage]
  const specs = only
    ? available.filter((spec) => spec.key === only || spec.name === only)
    : withChat
      ? available
      : CLIENT_PACKAGES
  if (specs.length === 0) {
    throw new Error(`不认识的包名：${only}（可选 protocol、core、chat-ui）`)
  }
  if (!skipBuild) {
    if (specs.some((spec) => spec !== chatPackage)) buildClientPackages({ only })
    if (specs.includes(chatPackage)) buildChatPackage()
  }

  const packages = []
  for (const spec of specs) {
    const pkg = JSON.parse(readFileSync(join(spec.dir, 'package.json'), 'utf8'))
    if (pkg.version !== rootManifest.version) {
      throw new Error(
        `${spec.name} 版本号（${pkg.version}）与根 package.json（${rootManifest.version}）不一致`,
      )
    }
    const packed = packOne(spec, resolvedOut)
    const file = join(resolvedOut, packed.filename)
    const bytes = lstatSync(file).size
    const sha256 = await sha256Of(file)
    packages.push({
      name: pkg.name,
      version: pkg.version,
      filename: packed.filename,
      file,
      bytes,
      sha256,
      integrity: packed.integrity ?? null,
      fileCount: Array.isArray(packed.files) ? packed.files.length : null,
      files: Array.isArray(packed.files) ? packed.files.map((entry) => entry.path).sort() : [],
      exports: pkg.exports ?? {},
      localFilePath: relative(repo, spec.dir).replaceAll('\\', '/'),
    })
  }

  const checksumLines = packages
    .map((item) => `${item.sha256}  ${item.filename}`)
    .sort((a, b) => (a.slice(66) < b.slice(66) ? -1 : 1))
  const checksumsFile = join(resolvedOut, CLIENT_PACKAGES_CHECKSUMS)
  writeFileSync(checksumsFile, `${checksumLines.join('\n')}\n`)

  const manifest = {
    schema: 1,
    version: rootManifest.version,
    commit: readCommit(),
    packages: packages.map(({ file: _file, files: _files, ...summary }) => summary),
  }
  const manifestFile = join(resolvedOut, CLIENT_PACKAGES_MANIFEST)
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`)

  return {
    outDir: resolvedOut,
    version: rootManifest.version,
    packages,
    checksumsFile,
    manifestFile,
    manifest,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const option = (name) => {
    const at = process.argv.indexOf(name)
    return at > 0 ? process.argv[at + 1] : undefined
  }
  const result = await packageClientPackages({
    outDir: option('--out') ?? join(repo, '.artifacts', 'client-packages'),
    only: option('--only'),
    withChat: process.argv.includes('--with-chat'),
    skipBuild: process.argv.includes('--no-build'),
  })
  for (const item of result.packages) {
    console.log(`${item.filename}  ${(item.bytes / 1024).toFixed(1)} KB  (${item.fileCount} files)`)
    console.log(`  sha256 ${item.sha256}`)
  }
  console.log(
    `客户端包已产出：${result.outDir}（${CLIENT_PACKAGES_CHECKSUMS}、${CLIENT_PACKAGES_MANIFEST}）`,
  )
}
