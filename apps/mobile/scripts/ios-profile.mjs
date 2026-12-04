// 只解析并校验分发所需字段；证书和描述文件内容不输出。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function readProfile(path) {
  const xml = execFileSync('/usr/bin/security', ['cms', '-D', '-i', path], { encoding: 'utf8' })
  return parseProfilePlist(xml)
}

function plistReader(xml) {
  return (key, { format = 'json', expect, optional = false } = {}) => {
    try {
      const args = ['-extract', key, format, ...(expect ? ['-expect', expect] : []), '-o', '-', '-']
      const value = execFileSync('/usr/bin/plutil', args, {
        input: xml,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      return format === 'json' ? JSON.parse(value) : value.trim()
    } catch (error) {
      // 托管 Xcode 镜像的 plutil 会把缺字段诊断写到 stdout。
      const absent = `No value at that key path or invalid key path: ${key}`
      if (
        optional &&
        error.status === 1 &&
        [error.stdout, error.stderr].some((output) => String(output).trimEnd().endsWith(absent))
      ) {
        return undefined
      }
      throw error
    }
  }
}

const raw = { format: 'raw' }
const readString = (field, key) => field(key, { ...raw, expect: 'string' })
const readBool = (field, key, optional = false) => {
  const value = field(key, { ...raw, expect: 'bool', optional })
  return value === undefined ? undefined : JSON.parse(value)
}

// 描述文件和签名可能带有 plist 专有类型。读取要核对的字段，避免把整份权限字典转成 JSON。
export function readSigningEntitlements(xml) {
  const field = plistReader(xml)
  return {
    'com.apple.developer.team-identifier': readString(
      field,
      'com\\.apple\\.developer\\.team-identifier',
    ),
    'application-identifier': readString(field, 'application-identifier'),
    'get-task-allow': readBool(field, 'get-task-allow'),
    'keychain-access-groups': field('keychain-access-groups', { expect: 'array' }),
  }
}

export function parseProfilePlist(xml) {
  const field = plistReader(xml)
  assert.equal(
    field('DeveloperCertificates', { ...raw, expect: 'array' }),
    '1',
    '专用描述文件必须只绑定一张证书',
  )
  return {
    UUID: readString(field, 'UUID'),
    Name: readString(field, 'Name'),
    Entitlements: {
      'get-task-allow': readBool(field, 'Entitlements.get-task-allow'),
      'application-identifier': readString(field, 'Entitlements.application-identifier'),
    },
    TeamIdentifier: field('TeamIdentifier', { expect: 'array' }),
    ExpirationDate: field('ExpirationDate', { ...raw, expect: 'date' }),
    ProvisionedDevices: field('ProvisionedDevices', { expect: 'array', optional: true }),
    ProvisionsAllDevices: readBool(field, 'ProvisionsAllDevices', true),
    certificateSHA1: createHash('sha1')
      .update(Buffer.from(field('DeveloperCertificates.0', { ...raw, expect: 'data' }), 'base64'))
      .digest('hex')
      .toUpperCase(),
  }
}

export function checkProfile(profile, team) {
  assert.match(profile.UUID, /^[A-F0-9-]{36}$/i)
  assert.match(profile.certificateSHA1, /^[A-F0-9]{40}$/)
  assert.ok(profile.TeamIdentifier.includes(team))
  assert.equal(profile.Entitlements['get-task-allow'], false)
  assert.ok(profile.Entitlements['application-identifier'].endsWith('.dev.litch.app'))
  assert.ok(!profile.ProvisionedDevices, '不能使用开发或 ad-hoc 描述文件')
  assert.ok(!profile.ProvisionsAllDevices, '不能使用企业描述文件')
  assert.ok(Date.parse(profile.ExpirationDate) > Date.now(), '描述文件已过期')
}

export function withInstalledProfile(source, profile, action) {
  const dir = join(homedir(), 'Library/Developer/Xcode/UserData/Provisioning Profiles')
  mkdirSync(dir, { recursive: true })
  const destination = join(dir, `${profile.UUID}.mobileprovision`)
  const existed = existsSync(destination)
  const data = readFileSync(source)
  if (existed) assert.ok(readFileSync(destination).equals(data), '拒绝覆盖同 UUID 的其他描述文件')
  else writeFileSync(destination, data, { mode: 0o600 })
  try {
    return action()
  } finally {
    if (!existed) rmSync(destination)
  }
}
