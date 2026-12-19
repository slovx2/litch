// 编译可被外部宿主直接消费的 @litch/protocol 与 @litch/core 产物（含 .mjs 与 .d.mts/.d.ts）。
//
//   node scripts/build-client-packages.mjs [--only protocol|core]
//
// 说明：
//   - @litch/protocol 输出到 packages/protocol/dist/
//   - @litch/core     输出到 packages/core/dist/pkg/（与测试用的 packages/core/dist/packages/core/test 隔离）
//   - 仓库内 packages/ui、apps/desktop、apps/mobile 仍沿用既有路径别名，不受影响。
//   - 产物中的 codex-app-server 声明文件会补齐相对路径的 .js 扩展名，JSON 类型导入补齐导入属性，
//     同时兼容外部宿主的 NodeNext 与 Bundler 模块解析。
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const tsc = join(repo, 'node_modules', 'typescript', 'bin', 'tsc')

export const CLIENT_PACKAGES = [
  {
    key: 'protocol',
    name: '@litch/protocol',
    dir: join(repo, 'packages', 'protocol'),
    tsconfig: join(repo, 'packages', 'protocol', 'tsconfig.json'),
    outDir: join(repo, 'packages', 'protocol', 'dist'),
    entry: 'packages/protocol/src/index.mjs',
    types: 'packages/protocol/src/index.d.mts',
  },
  {
    key: 'core',
    name: '@litch/core',
    dir: join(repo, 'packages', 'core'),
    tsconfig: join(repo, 'packages', 'core', 'tsconfig.pkg.json'),
    outDir: join(repo, 'packages', 'core', 'dist', 'pkg'),
    entry: 'packages/core/src/index.mjs',
    types: 'packages/core/src/index.d.mts',
  },
]

function walkFiles(dir, visit) {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, visit)
    else if (entry.isFile()) visit(full)
  }
}

/**
 * 清理并规范编译后的声明文件：
 *   1. protocol/codex-app-server 下只有纯类型定义，去掉 tsc 生成的空 .js 占位文件；
 *   2. 相对路径导入如果指向同目录下的 .d.ts 且缺少扩展名，补上 .js（NodeNext 要求显式扩展名）；
 *   3. .d.mts 里导入 .json 时补上 `with { type: 'json' }`（NodeNext 校验导入属性）。
 */
function normalizeDist(outDir) {
  const identitySrc = join(repo, 'packages', 'protocol', 'src', 'harness-identity.json')
  const identityDst = join(outDir, 'packages', 'protocol', 'src', 'harness-identity.json')
  if (!existsSync(identityDst)) {
    mkdirSync(dirname(identityDst), { recursive: true })
    cpSync(identitySrc, identityDst)
  }

  const codexDir = join(outDir, 'protocol', 'codex-app-server')
  walkFiles(codexDir, (file) => {
    if (file.endsWith('.js')) rmSync(file, { force: true })
  })

  walkFiles(outDir, (file) => {
    if (!file.endsWith('.d.ts') && !file.endsWith('.d.mts')) return
    const original = readFileSync(file, 'utf8')
    let updated = original.replace(
      /(\b(?:from|import)\s+['"])(\.[^'"]+)(['"])/g,
      (match, prefix, specifier, quote) => {
        if (/\.(?:[cm]?js|json)$/.test(specifier)) return match
        const targetDts = resolve(dirname(file), `${specifier}.d.ts`)
        if (existsSync(targetDts)) return `${prefix}${specifier}.js${quote}`
        const targetDmts = resolve(dirname(file), `${specifier}.d.mts`)
        if (existsSync(targetDmts)) return `${prefix}${specifier}.mjs${quote}`
        return match
      },
    )
    updated = updated.replace(
      /^(import\s+[^;\n]+?\s+from\s+['"][^'"]+\.json['"])(\s*;?)$/gm,
      (match, stmt, semi) =>
        stmt.includes(' with ') ? match : `${stmt} with { type: 'json' }${semi}`,
    )
    if (updated !== original) writeFileSync(file, updated)
  })
}

export function buildClientPackage(spec) {
  if (!existsSync(tsc)) {
    throw new Error('缺少 TypeScript 编译器，请先在仓库根目录运行 npm ci')
  }
  rmSync(spec.outDir, { recursive: true, force: true })
  execFileSync(process.execPath, [tsc, '-p', spec.tsconfig], {
    cwd: spec.dir,
    stdio: 'inherit',
  })
  normalizeDist(spec.outDir)
  const entry = join(spec.outDir, spec.entry)
  const types = join(spec.outDir, spec.types)
  if (!existsSync(entry) || !existsSync(types)) {
    throw new Error(`${spec.name} 构建产物不完整：缺少 ${spec.entry} 或 ${spec.types}`)
  }
  return { ...spec, entryPath: entry, typesPath: types }
}

export function buildClientPackages({ only } = {}) {
  const targets = only
    ? CLIENT_PACKAGES.filter((spec) => spec.key === only || spec.name === only)
    : CLIENT_PACKAGES
  if (targets.length === 0) {
    throw new Error(`不认识的包名：${only}（可选 protocol、core）`)
  }
  return targets.map(buildClientPackage)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const onlyIndex = process.argv.indexOf('--only')
  const only = onlyIndex > 0 ? process.argv[onlyIndex + 1] : undefined
  const built = buildClientPackages({ only })
  for (const item of built) {
    console.log(`已构建 ${item.name} → ${item.outDir}`)
  }
}
