import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempDisposableSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { stageDiagnostics } from './mobile-diagnostics-artifact.mjs'

test('Android 产物保留同一构建的源映射与清单，隔离旁边的构建文件', () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'litch-mobile-symbols-'))
  const sourceMap = join(scratch.path, 'index.android.bundle.map')
  const directory = join(scratch.path, 'android-diagnostics')
  const contents = JSON.stringify({
    version: 3,
    sources: ['index.ts'],
    names: [],
    mappings: 'AAAA',
  })
  writeFileSync(sourceMap, contents)
  writeFileSync(join(scratch.path, 'app-release.apk'), '旁边的构建文件')
  const sha = 'a'.repeat(40)
  stageDiagnostics({
    directory,
    platform: 'android',
    sourceMap,
    sha,
    version: '0.57.0',
    build: 57000,
  })
  assert.deepEqual(readdirSync(directory).sort(), ['hermes.map', 'manifest.json'])
  assert.equal(readFileSync(join(directory, 'hermes.map'), 'utf8'), contents)
  assert.deepEqual(JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')), {
    platform: 'android',
    version: '0.57.0',
    build: '57000',
    sha,
    sourceMapSHA256: createHash('sha256').update(contents).digest('hex'),
  })
})

test('Android 发版独立上传符号，APK 仍留在原来的发版产物', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/release.yml', import.meta.url),
    'utf8',
  )
  const job = workflow.split('\n  android:\n')[1].split('\n  ios-testflight:\n')[0]
  const artifacts = job.split(/uses: actions\/upload-artifact@[^\n]+\n/)
  assert.equal(artifacts.length, 3)
  assert.match(artifacts[1], /name: android-diagnostics-/)
  assert.match(artifacts[1], /retention-days: 90\n/)
  assert.match(artifacts[1], /path: \$\{\{ runner\.temp \}\}\/android-diagnostics\n/)
  assert.doesNotMatch(artifacts[1], /\bif:/)
  assert.match(artifacts[2], /path: \$\{\{ runner\.temp \}\}\/android\n/)
})
