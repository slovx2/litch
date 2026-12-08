// 单独整理同一构建的源映射、符号和清单，供发版作业保存为 CI 产物。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')

function uuid(path) {
  const output = execFileSync('xcrun', ['dwarfdump', '--uuid', path], { encoding: 'utf8' })
  const values = [...output.matchAll(/^UUID: ([0-9A-F-]+) \(([^)]+)\)/gm)].map((entry) => ({
    uuid: entry[1],
    arch: entry[2],
  }))
  assert.ok(values.length, '二进制缺少 UUID')
  return values.sort((a, b) => a.arch.localeCompare(b.arch))
}

export function stageDiagnostics({
  directory,
  platform,
  sourceMap,
  sha,
  version,
  build,
  nativeSymbols,
  binary,
}) {
  assert.ok(platform === 'ios' || platform === 'android')
  assert.match(sha, /^[0-9a-f]{40}$/)
  const bytes = readFileSync(sourceMap)
  assert.equal(JSON.parse(bytes).version, 3, '找不到有效的 Hermes 组合源映射')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  copyFileSync(sourceMap, join(directory, 'hermes.map'))
  const manifest = {
    platform,
    version,
    build: String(build),
    sha,
    sourceMapSHA256: hash(bytes),
  }
  if (platform === 'ios') {
    assert.ok(nativeSymbols && binary, '需要同一个 iOS 构建的 dSYM 和二进制')
    const image = uuid(binary)
    assert.deepEqual(uuid(nativeSymbols), image, 'dSYM 与发行二进制 UUID 不一致')
    manifest.nativeImages = image
    cpSync(nativeSymbols, join(directory, 'Litch.app.dSYM'), { recursive: true })
  }
  writeFileSync(join(directory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600,
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [platform, sourceMap, directory] = process.argv.slice(2)
  assert.ok(
    platform === 'android' && sourceMap && directory,
    '用法：mobile-diagnostics-artifact.mjs android <Hermes 源映射> <产物目录>',
  )
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  assert.equal(sha, process.env.CANDIDATE_SHA)
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  const [major, minor, patch] = version.split('.').map(Number)
  stageDiagnostics({
    directory,
    platform,
    sourceMap,
    sha,
    version,
    build: major * 1_000_000 + minor * 1_000 + patch,
  })
}
