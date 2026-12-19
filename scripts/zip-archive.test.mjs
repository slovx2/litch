// ZIP 确定性读写与 package-adapter 目标/命名契约单元测试。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  archiveExtension,
  archiveName,
  CHECKSUMS,
  TARGETS,
  writeChecksums,
} from './package-adapter.mjs'
import { extractZipEntries, listZipEntries, writeZipDirectory } from './zip-archive.mjs'

function makeTemp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'litch-zip-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('TARGETS 正式包含 win32-x64，归档扩展名与校验和清单格式对齐', (t) => {
  assert.ok(TARGETS.includes('win32-x64'))
  assert.equal(archiveExtension('linux-x64'), 'tar.gz')
  assert.equal(archiveExtension('linux-arm64'), 'tar.gz')
  assert.equal(archiveExtension('darwin-arm64'), 'tar.gz')
  assert.equal(archiveExtension('win32-x64'), 'zip')
  assert.equal(archiveName('0.61.1', 'win32-x64'), 'codex-harness-adapter-0.61.1-win32-x64.zip')
  assert.equal(archiveName('0.61.1', 'linux-x64'), 'codex-harness-adapter-0.61.1-linux-x64.tar.gz')

  const dir = makeTemp(t)
  const file = writeChecksums(dir, [
    { name: 'codex-harness-adapter-0.61.1-win32-x64.zip', sha256: 'b'.repeat(64) },
    { name: 'codex-harness-adapter-0.61.1-linux-x64.tar.gz', sha256: 'a'.repeat(64) },
  ])
  assert.equal(file, join(dir, CHECKSUMS))
  assert.equal(
    readFileSync(file, 'utf8'),
    `${'a'.repeat(64)}  codex-harness-adapter-0.61.1-linux-x64.tar.gz\n${'b'.repeat(64)}  codex-harness-adapter-0.61.1-win32-x64.zip\n`,
  )
})

test('writeZipDirectory 与 extractZipEntries 保持确定性并校验 CRC-32', (t) => {
  const dir = makeTemp(t)
  const src = join(dir, 'src')
  mkdirSync(join(src, 'bin'), { recursive: true })
  mkdirSync(join(src, 'nested'), { recursive: true })
  writeFileSync(join(src, 'bin', 'app.cmd'), '@echo off\r\necho hello\r\n')
  writeFileSync(join(src, 'nested', '数据.txt'), 'Litch 确定性 ZIP 测试内容\n'.repeat(50))
  writeFileSync(join(src, 'empty.txt'), '')

  const zipA = join(dir, 'a.zip')
  const zipB = join(dir, 'b.zip')
  writeZipDirectory(src, 'pkg-1.0.0', zipA, { mtime: 1700000000, level: 9 })
  writeZipDirectory(src, 'pkg-1.0.0', zipB, { mtime: 1700000000, level: 9 })

  const hashA = createHash('sha256').update(readFileSync(zipA)).digest('hex')
  const hashB = createHash('sha256').update(readFileSync(zipB)).digest('hex')
  assert.equal(hashA, hashB, '相同输入与 mtime 应产出字节完全一致的 ZIP')

  const { items } = listZipEntries(zipA)
  assert.deepEqual(
    items.map((item) => item.name),
    [
      'pkg-1.0.0/',
      'pkg-1.0.0/bin/',
      'pkg-1.0.0/bin/app.cmd',
      'pkg-1.0.0/empty.txt',
      'pkg-1.0.0/nested/',
      'pkg-1.0.0/nested/数据.txt',
    ],
  )

  const out = join(dir, 'out')
  extractZipEntries(zipA, {
    'pkg-1.0.0/bin/app.cmd': join(out, 'app.cmd'),
    'pkg-1.0.0/nested/数据.txt': join(out, 'data.txt'),
    'pkg-1.0.0/empty.txt': join(out, 'empty.txt'),
  })
  assert.equal(readFileSync(join(out, 'app.cmd'), 'utf8'), '@echo off\r\necho hello\r\n')
  assert.equal(
    readFileSync(join(out, 'data.txt'), 'utf8'),
    'Litch 确定性 ZIP 测试内容\n'.repeat(50),
  )
  assert.equal(readFileSync(join(out, 'empty.txt'), 'utf8'), '')

  assert.throws(
    () => extractZipEntries(zipA, { 'pkg-1.0.0/missing.txt': join(out, 'missing.txt') }),
    /缺少必需条目/,
  )
})
