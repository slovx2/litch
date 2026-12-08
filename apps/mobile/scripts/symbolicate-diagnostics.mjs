// 在本机读解密后的 manifest 和源映射。堆栈及源码不会发给服务。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const [diagnostic, directory] = process.argv.slice(2)
assert.ok(
  diagnostic && directory,
  '用法：symbolicate-diagnostics.mjs <复制的诊断.json> <产物解包目录>',
)
const { environment, stack } = JSON.parse(readFileSync(diagnostic, 'utf8'))
const map = join(directory, 'hermes.map')
const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'))
assert.equal(environment.platform, manifest.platform, '诊断平台不匹配')
assert.equal(environment.version, manifest.version, '诊断版本不匹配')
assert.equal(environment.build, manifest.build, '诊断构建号不匹配')
assert.equal(
  createHash('sha256').update(readFileSync(map)).digest('hex'),
  manifest.sourceMapSHA256,
  '源映射摘要不匹配',
)
assert.ok(typeof stack === 'string' && stack.trim(), '诊断中没有可符号化的 Hermes 堆栈')
const require = createRequire(import.meta.url)
const symbolicator = require.resolve('metro-symbolicate')
const output = execFileSync(process.execPath, [symbolicator, map], {
  input: stack,
  encoding: 'utf8',
})
process.stdout.write(output)
