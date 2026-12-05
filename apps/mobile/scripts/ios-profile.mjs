// 只解析并校验分发所需字段；证书和描述文件内容不输出。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export function readProfile(path) {
  return parseProfilePlist(execFileSync('/usr/bin/security', ['cms', '-D', '-i', path]))
}

function decodePlist(input, kind) {
  const script = fileURLToPath(new URL('./read-signing-plist.swift', import.meta.url))
  return JSON.parse(
    execFileSync('/usr/bin/swift', [script, kind], {
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }),
  )
}

export function readSigningEntitlements(xml) {
  return decodePlist(xml, 'entitlements')
}

export function readAppInfo(path) {
  return decodePlist(readFileSync(path), 'app-info')
}

export function parseProfilePlist(data) {
  const { DeveloperCertificates, ...profile } = decodePlist(data, 'profile')
  assert.equal(DeveloperCertificates.length, 1, '专用描述文件必须只绑定一张证书')
  const certificate = Buffer.from(DeveloperCertificates[0], 'base64')
  assert.ok(certificate.length > 0, '分发描述文件中的证书为空')
  return {
    ...profile,
    certificateSHA1: createHash('sha1').update(certificate).digest('hex').toUpperCase(),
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
