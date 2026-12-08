// 主仓库公开。发版作业仅保存给受控收件人加密的诊断产物，明文不进入 artifact 或 Release。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
} from 'node:crypto'
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const magic = Buffer.from('LITCHDIAG1')
const wrappedLength = 2
const nonceLength = 12
const tagLength = 16
const rsa = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')

export function sealDiagnostics(bytes, recipient) {
  const publicKey = createPublicKey(recipient)
  assert.equal(publicKey.asymmetricKeyType, 'rsa', '诊断产物需要 RSA 公钥')
  assert.ok(publicKey.asymmetricKeyDetails?.modulusLength >= 2048, 'RSA 公钥需至少 2048 位')
  const key = randomBytes(32)
  const nonce = randomBytes(nonceLength)
  const encryptedKey = publicEncrypt({ key: publicKey, ...rsa }, key)
  const size = Buffer.alloc(wrappedLength)
  size.writeUInt16BE(encryptedKey.length)
  const header = Buffer.concat([magic, size, encryptedKey, nonce])
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(header)
  const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()])
  return Buffer.concat([header, cipher.getAuthTag(), encrypted])
}

export function openDiagnostics(bytes, identity) {
  assert.ok(bytes.subarray(0, magic.length).equals(magic), '未知的诊断产物格式')
  const keyStart = magic.length + wrappedLength
  assert.ok(bytes.length > keyStart + nonceLength + tagLength)
  const nonceStart = keyStart + bytes.readUInt16BE(magic.length)
  const tagStart = nonceStart + nonceLength
  assert.ok(bytes.length > tagStart + tagLength)
  const key = privateDecrypt({ key: identity, ...rsa }, bytes.subarray(keyStart, nonceStart))
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(nonceStart, tagStart))
  decipher.setAAD(bytes.subarray(0, tagStart))
  decipher.setAuthTag(bytes.subarray(tagStart, tagStart + tagLength))
  return Buffer.concat([decipher.update(bytes.subarray(tagStart + tagLength)), decipher.final()])
}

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

export function sealDirectory(directory, output, recipient) {
  const bytes = execFileSync('tar', ['-czf', '-', '-C', directory, '.'], {
    maxBuffer: 256 * 1024 ** 2,
  })
  writeFileSync(output, sealDiagnostics(bytes, recipient), { flag: 'wx', mode: 0o600 })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [operation, input, output, identity] = process.argv.slice(2)
  if (operation === 'open' && input && output && identity) {
    const opened = openDiagnostics(readFileSync(input), readFileSync(identity))
    writeFileSync(output, opened, { flag: 'wx', mode: 0o600 })
  } else if (operation === 'android' && input && output) {
    const recipient = process.env.LITCH_DIAGNOSTICS_PUBLIC_KEY_PEM
    assert.ok(recipient, '缺少诊断产物加密公钥')
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    assert.equal(sha, process.env.CANDIDATE_SHA)
    const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
    const [major, minor, patch] = version.split('.').map(Number)
    const directory = join(process.env.RUNNER_TEMP, 'android-diagnostics-private')
    stageDiagnostics({
      directory,
      platform: 'android',
      sourceMap: input,
      sha,
      version,
      build: major * 1_000_000 + minor * 1_000 + patch,
    })
    sealDirectory(directory, output, recipient)
  } else
    throw new Error(
      '用法：mobile-diagnostics-artifact.mjs open <加密产物> <输出.tar.gz> <RSA 私钥>',
    )
}
