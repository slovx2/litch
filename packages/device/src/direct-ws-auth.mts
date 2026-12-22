// 设备端直连 WSS 的设备身份持久化、自签名 TLS 证书与 EdDSA (Ed25519) JWS 短令牌验签。
// 依赖纯 Node 内置 crypto/fs/os，不引入外部二进制或三方依赖。
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  randomUUID,
  sign,
  verify,
  X509Certificate,
} from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import {
  DIRECT_WS_MAX_TTL_SECONDS,
  type DirectWsAuthErrorCode,
  type DirectWsPrincipal,
} from '../../protocol/src/direct-ws.mjs'
import { isObject } from './wire.mjs'

export interface DirectWsIdentity {
  readonly device_id: string
  /** 32 字节原始 Ed25519 公钥的 base64url 编码（与 RFC 8037 OKP JWK x 字段一致） */
  readonly device_public_key: string
  /** 自签名 TLS 证书 DER 的小写 64 位 SHA-256 十六进制指纹 */
  readonly tls_cert_sha256: string
  readonly tlsCertPem: string
  readonly tlsKeyPem: string
}

export interface Ed25519Jwk {
  readonly kty: 'OKP'
  readonly crv: 'Ed25519'
  readonly x: string
  readonly kid?: string
  readonly use?: string
  readonly alg?: string
}

export interface DirectWsIssuerKeyInput {
  /** 可选密钥标识；若 JWS 头部带 kid，则严格按 kid 匹配 */
  readonly kid?: string
  /** 可选签发者绑定；若设置，则仅接受该 iss */
  readonly iss?: string
  /** 支持 KeyObject、SPKI PEM、32 字节 base64url 公钥或 RFC 8037 OKP Ed25519 JWK */
  readonly publicKey: KeyObject | string | Ed25519Jwk
}

export interface DirectWsAuthOptions {
  /** 本机稳定设备标识，必须与 JWS 的 aud 字段严格相等 */
  readonly deviceId: string
  /** 静态配置的 issuer Ed25519 公钥列表 */
  readonly issuerKeys?: readonly DirectWsIssuerKeyInput[]
  /** 可选的允许签发者集合；为空时不按静态白名单限制 iss，仅校非空字符串 */
  readonly allowedIssuers?: readonly string[]
  /** 可选 JWKS 远端刷新地址 */
  readonly jwksUrl?: string
  /** 可选自定义 JWKS 拉取器（用于测试或受控网络栈） */
  readonly fetchJwks?: (signal: AbortSignal) => Promise<unknown>
  /** JWKS 刷新最小冷却间隔（毫秒，默认 30_000） */
  readonly jwksRefreshMinIntervalMs?: number
  /** JWKS 请求超时（毫秒，默认 5_000） */
  readonly jwksTimeoutMs?: number
  /** 允许的时钟偏差（秒，默认 5） */
  readonly clockSkewSec?: number
  /** 最大令牌 TTL（秒，强制不超过 120） */
  readonly maxTtlSec?: number
  /** 必须包含的最小 scopes */
  readonly requiredScopes?: readonly string[]
  /**
   * 允许赋予远端拥有者设备管理员权限（deviceAdmin = true）的 scope 白名单。
   * 默认为空数组（fail-closed）：未显式配置时，任何直连 WSS 连接一律保持 deviceAdmin = false。
   */
  readonly adminScopes?: readonly string[]
  /** 测试用时钟（毫秒） */
  readonly now?: () => number
}

/** 直连 WSS 连接的设备管理员授权判定结果 */
export interface DirectWsAdminGrant {
  readonly deviceAdmin: boolean
  readonly matchedScopes: readonly string[]
}

/** 判断单个 scope 是否属于受限会话通道（受限通道绝不可获得设备管理员权限） */
export function isRestrictedDirectWsScope(scope: string): boolean {
  const normalized = scope.trim().toLowerCase()
  return (
    normalized === 'restricted' ||
    normalized.startsWith('restricted:') ||
    normalized.endsWith(':restricted')
  )
}

/** 规范化配置的 adminScopes（支持逗号分隔、去空白、去重、过滤空项） */
export function normalizeDirectWsAdminScopes(scopes?: readonly string[]): string[] {
  if (!scopes || scopes.length === 0) return []
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const raw of scopes) {
    for (const part of raw.split(',')) {
      const scope = part.trim()
      if (!scope || seen.has(scope)) continue
      seen.add(scope)
      normalized.push(scope)
    }
  }
  return normalized
}

/**
 * 判定已验签的直连 WSS 主体是否可获得设备管理员权限（fail-closed）：
 * 1. adminScopes 非空（未显式配置时一律拒绝）；
 * 2. 连接不属于受限会话通道（restricted/session_mode/受限 scope 一律拒绝）；
 * 3. 主体 role 严格为 'owner'；
 * 4. 主体 scopes 包含至少一个已配置的非受限 adminScope。
 */
export function evaluateDirectWsDeviceAdmin(
  principal: DirectWsPrincipal,
  adminScopes?: readonly string[],
): DirectWsAdminGrant {
  const configured = normalizeDirectWsAdminScopes(adminScopes).filter(
    (scope) => !isRestrictedDirectWsScope(scope),
  )
  if (configured.length === 0) return { deviceAdmin: false, matchedScopes: [] }
  if (
    principal.restricted === true ||
    principal.session_mode?.trim().toLowerCase() === 'restricted' ||
    principal.scopes.some(isRestrictedDirectWsScope)
  ) {
    return { deviceAdmin: false, matchedScopes: [] }
  }
  if (principal.role !== 'owner') return { deviceAdmin: false, matchedScopes: [] }
  const matchedScopes = configured.filter((scope) => principal.scopes.includes(scope))
  if (matchedScopes.length === 0) return { deviceAdmin: false, matchedScopes: [] }
  return { deviceAdmin: true, matchedScopes }
}

/** 审计日志中对 principal.sub / userId 脱敏，并剥离控制字符防止日志注入 */
export function maskPrincipalSub(sub: string): string {
  const clean = sub.replace(/[\x00-\x1f\x7f]+/g, '').trim()
  if (!clean || clean.length <= 2) return '***'
  if (clean.length <= 6) return `${clean[0]}***${clean[clean.length - 1]}`
  return `${clean.slice(0, 3)}***${clean.slice(-3)}`
}

/** 格式化审计日志中的 scope 列表（仅输出清洗后的能力名，绝不含令牌或密钥） */
export function formatAuditScopes(scopes: readonly string[]): string {
  const clean = scopes
    .map((scope) => scope.replace(/[\x00-\x1f\x7f]+/g, '').trim())
    .filter(Boolean)
    .slice(0, 16)
  return clean.length > 0 ? clean.join(',') : '(none)'
}

export class DirectWsAuthError extends Error {
  readonly code: DirectWsAuthErrorCode
  readonly httpStatus: number
  readonly wsCloseCode: number

  constructor(code: DirectWsAuthErrorCode, message: string) {
    super(message)
    this.name = 'DirectWsAuthError'
    this.code = code
    if (code === 'aud_mismatch') {
      this.httpStatus = 403
      this.wsCloseCode = 4403
    } else if (code === 'token_replayed') {
      this.httpStatus = 409
      this.wsCloseCode = 4409
    } else {
      this.httpStatus = 401
      this.wsCloseCode = 4401
    }
  }
}

// ---------- 最小 ASN.1 DER 编码（RFC 5280 自签名 X.509 v3 P-256 证书） ----------

function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length])
  const bytes: number[] = []
  let rest = length
  while (rest > 0) {
    bytes.unshift(rest & 0xff)
    rest >>= 8
  }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function derTag(tag: number, value: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(value.length), value])
}

function derSeq(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items))
}

function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items))
}

function derInt(value: Buffer | number): Buffer {
  let buf = typeof value === 'number' ? Buffer.from([value]) : Buffer.from(value)
  while (buf.length > 1 && buf[0] === 0) buf = buf.subarray(1)
  if ((buf[0] ?? 0) & 0x80) buf = Buffer.concat([Buffer.from([0]), buf])
  return derTag(0x02, buf)
}

function derBitString(bytes: Buffer, unusedBits = 0): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([unusedBits]), bytes]))
}

function derOctetString(bytes: Buffer): Buffer {
  return derTag(0x04, bytes)
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number)
  const out: number[] = [(parts[0] ?? 0) * 40 + (parts[1] ?? 0)]
  for (const arc of parts.slice(2)) {
    if (arc < 0x80) {
      out.push(arc)
      continue
    }
    const encoded: number[] = [arc & 0x7f]
    let rest = arc >> 7
    while (rest > 0) {
      encoded.unshift((rest & 0x7f) | 0x80)
      rest >>= 7
    }
    out.push(...encoded)
  }
  return derTag(0x06, Buffer.from(out))
}

function derTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, '0')
  const year = date.getUTCFullYear()
  const rest =
    `${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  if (year >= 1950 && year <= 2049) {
    return derTag(0x17, Buffer.from(`${pad(year % 100)}${rest}`, 'ascii'))
  }
  return derTag(0x18, Buffer.from(`${year}${rest}`, 'ascii'))
}

function derExtension(oid: string, value: Buffer, critical = false): Buffer {
  return derSeq(
    derOid(oid),
    ...(critical ? [derTag(0x01, Buffer.from([0xff]))] : []),
    derOctetString(value),
  )
}

function toPem(label: string, der: Buffer): string {
  const base64 = der.toString('base64')
  const lines = base64.match(/.{1,64}/g) ?? []
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`
}

/** 生成用于本机 WSS 的自签名 X.509 v3 P-256 证书，带 SAN（localhost / 127.0.0.1 / ::1） */
function generateSelfSignedTlsCert(deviceId: string): { certPem: string; keyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' })
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

  const serial = randomBytes(16)
  serial[0] = (serial[0] ?? 0) & 0x7f
  if (serial.every((b) => b === 0)) serial[15] = 1

  const sigAlg = derSeq(derOid('1.2.840.10045.4.3.2')) // ecdsa-with-SHA256
  const cn = `litch-device-${deviceId}`
  const name = derSeq(derSet(derSeq(derOid('2.5.4.3'), derTag(0x0c, Buffer.from(cn, 'utf8')))))

  const notBefore = new Date(Date.now() - 5 * 60_000)
  const notAfter = new Date(Date.now() + 10 * 365 * 24 * 3600_000)
  const validity = derSeq(derTime(notBefore), derTime(notAfter))

  const san = derSeq(
    derTag(0x82, Buffer.from('localhost', 'ascii')),
    derTag(0x82, Buffer.from('litch-device', 'ascii')),
    derTag(0x87, Buffer.from([127, 0, 0, 1])),
    derTag(0x87, Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1])),
  )
  const extensions = derTag(
    0xa3,
    derSeq(
      derExtension('2.5.29.19', derSeq(), true), // BasicConstraints CA:FALSE
      derExtension('2.5.29.15', derBitString(Buffer.from([0x80]), 7), true), // KeyUsage digitalSignature
      derExtension('2.5.29.37', derSeq(derOid('1.3.6.1.5.5.7.3.1')), false), // EKU serverAuth
      derExtension('2.5.29.17', san, false), // SubjectAltName
    ),
  )

  const tbs = derSeq(
    derTag(0xa0, derInt(2)), // v3
    derInt(serial),
    sigAlg,
    name,
    validity,
    name,
    spkiDer,
    extensions,
  )
  const signature = sign('sha256', tbs, privateKey)
  const certDer = derSeq(tbs, sigAlg, derBitString(signature))
  const certPem = toPem('CERTIFICATE', certDer)
  // 用 Node 原生 X509Certificate 复验生成的证书合法
  new X509Certificate(certPem)
  return { certPem, keyPem }
}

/** 计算证书 DER 或 PEM 的小写 64 位 SHA-256 指纹 */
export function certSha256(cert: string | Buffer): string {
  const x509 = new X509Certificate(cert)
  return createHash('sha256').update(x509.raw).digest('hex')
}

/** 规范化外部传入的证书指纹（去除 sha256: 前缀与冒号并转小写） */
export function normalizeCertSha256(fingerprint: string): string {
  return fingerprint
    .trim()
    .toLowerCase()
    .replace(/^sha256:/, '')
    .replaceAll(':', '')
}

function writeAtomicPrivate(file: string, content: string): void {
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  writeFileSync(tmp, content, { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, file)
}

function rawEd25519PublicKeyBase64Url(publicKey: KeyObject): string {
  const jwk = publicKey.export({ format: 'jwk' })
  if (typeof jwk.x !== 'string' || !jwk.x) {
    throw new Error('无法导出 Ed25519 公钥')
  }
  return jwk.x
}

/**
 * 在 adapterHome/direct-ws 下读取或生成并持久化设备身份（稳定 device_id、Ed25519 公私钥、自签名 TLS 证书与 SHA-256 指纹）。
 */
export function loadOrCreateDirectWsIdentity(adapterHome: string): DirectWsIdentity {
  const dir = join(adapterHome, 'direct-ws')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    chmodSync(dir, 0o700)
  } catch {
    // Windows 忽略 chmod
  }

  const identityFile = join(dir, 'identity.json')
  const identityKeyFile = join(dir, 'identity-ed25519.key')
  const tlsCertFile = join(dir, 'tls-cert.pem')
  const tlsKeyFile = join(dir, 'tls-key.pem')

  let deviceId: string | null = null
  let devicePublicKey: string | null = null

  if (existsSync(identityFile) && existsSync(identityKeyFile)) {
    try {
      const parsed = JSON.parse(readFileSync(identityFile, 'utf8')) as {
        version?: unknown
        device_id?: unknown
        device_public_key?: unknown
      }
      const privKey = createPrivateKey(readFileSync(identityKeyFile, 'utf8'))
      const derivedPub = rawEd25519PublicKeyBase64Url(createPublicKey(privKey))
      if (
        parsed.version === 1 &&
        typeof parsed.device_id === 'string' &&
        parsed.device_id.trim().length > 0 &&
        parsed.device_public_key === derivedPub
      ) {
        deviceId = parsed.device_id
        devicePublicKey = derivedPub
      }
    } catch {
      // 文件损坏时重建（保持 fail-closed）
    }
  }

  if (!deviceId || !devicePublicKey) {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    deviceId = randomUUID()
    devicePublicKey = rawEd25519PublicKeyBase64Url(publicKey)
    writeAtomicPrivate(
      identityKeyFile,
      privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    )
    writeAtomicPrivate(
      identityFile,
      `${JSON.stringify(
        {
          version: 1,
          device_id: deviceId,
          device_public_key: devicePublicKey,
          created_at: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
    )
  }

  let tlsCertPem: string | null = null
  let tlsKeyPem: string | null = null
  if (existsSync(tlsCertFile) && existsSync(tlsKeyFile)) {
    try {
      const certText = readFileSync(tlsCertFile, 'utf8')
      const keyText = readFileSync(tlsKeyFile, 'utf8')
      const x509 = new X509Certificate(certText)
      const priv = createPrivateKey(keyText)
      // 校验公私钥配对、未过期、且 CN 仍绑定当前 device_id
      const validTo = Date.parse(x509.validTo)
      if (
        x509.checkPrivateKey(priv) &&
        Number.isFinite(validTo) &&
        validTo > Date.now() + 24 * 3600_000 &&
        x509.subject.includes(`litch-device-${deviceId}`)
      ) {
        tlsCertPem = certText
        tlsKeyPem = keyText
      }
    } catch {
      // 证书损坏或不匹配时重新签发
    }
  }

  if (!tlsCertPem || !tlsKeyPem) {
    const generated = generateSelfSignedTlsCert(deviceId)
    tlsCertPem = generated.certPem
    tlsKeyPem = generated.keyPem
    writeAtomicPrivate(tlsKeyFile, tlsKeyPem)
    writeAtomicPrivate(tlsCertFile, tlsCertPem)
  }

  return {
    device_id: deviceId,
    device_public_key: devicePublicKey,
    tls_cert_sha256: certSha256(tlsCertPem),
    tlsCertPem,
    tlsKeyPem,
  }
}

/**
 * 枚举本地网卡候选 IP 列表（只读 os.networkInterfaces，不做任何局域网扫描）。
 * 当 bind 为环回地址时仅返回该环回地址；否则返回非链路本地的非环回 IPv4/IPv6 地址。
 */
export function listLocalCandidateIps(bind?: string): string[] {
  const normalizedBind = bind?.trim().replace(/^\[|\]$/g, '') ?? ''
  if (normalizedBind === '127.0.0.1' || normalizedBind === 'localhost') return ['127.0.0.1']
  if (normalizedBind === '::1') return ['::1']
  if (
    normalizedBind &&
    normalizedBind !== '0.0.0.0' &&
    normalizedBind !== '::' &&
    isIP(normalizedBind)
  ) {
    return [normalizedBind]
  }

  const ipv4: string[] = []
  const ipv6: string[] = []
  const seen = new Set<string>()
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (!entry || entry.internal) continue
      const addr = entry.address.split('%')[0] ?? ''
      if (!addr || seen.has(addr)) continue
      if (entry.family === 'IPv4' || isIP(addr) === 4) {
        if (addr.startsWith('169.254.')) continue
        seen.add(addr)
        ipv4.push(addr)
      } else if (entry.family === 'IPv6' || isIP(addr) === 6) {
        if (addr.toLowerCase().startsWith('fe80:')) continue
        seen.add(addr)
        ipv6.push(addr)
      }
    }
  }
  ipv4.sort()
  ipv6.sort()
  return [...ipv4, ...ipv6]
}

// ---------- EdDSA (Ed25519) JWS 密钥解析、签名与验签 ----------

interface ResolvedIssuerKey {
  readonly kid?: string
  readonly iss?: string
  readonly key: KeyObject
}

/** 将 PEM / 原始 32 字节 base64url / OKP Ed25519 JWK 规范化为 Node Ed25519 KeyObject */
export function parseEd25519PublicKey(input: KeyObject | string | Ed25519Jwk): KeyObject {
  if (typeof input === 'object' && input !== null && 'asymmetricKeyType' in input) {
    const keyObj = input as KeyObject
    if (keyObj.type !== 'public' || keyObj.asymmetricKeyType !== 'ed25519') {
      throw new Error('仅支持 Ed25519 公钥')
    }
    return keyObj
  }
  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (trimmed.startsWith('-----BEGIN ')) {
      const keyObj = createPublicKey(trimmed)
      if (keyObj.asymmetricKeyType !== 'ed25519') throw new Error('PEM 不是 Ed25519 公钥')
      return keyObj
    }
    const raw = Buffer.from(trimmed, 'base64url')
    if (raw.length !== 32) throw new Error('Ed25519 原始公钥必须是 32 字节 base64url')
    return createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') },
      format: 'jwk',
    })
  }
  if (
    isObject(input) &&
    input.kty === 'OKP' &&
    input.crv === 'Ed25519' &&
    typeof input.x === 'string'
  ) {
    const raw = Buffer.from(input.x, 'base64url')
    if (raw.length !== 32) throw new Error('Ed25519 JWK x 字段必须是 32 字节')
    return createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: input.x },
      format: 'jwk',
    })
  }
  throw new Error('不支持的 Ed25519 公钥格式')
}

function parseJwksDocument(raw: unknown): ResolvedIssuerKey[] {
  if (!isObject(raw) || !Array.isArray(raw.keys)) return []
  const resolved: ResolvedIssuerKey[] = []
  for (const item of raw.keys) {
    if (!isObject(item)) continue
    if (item.kty !== 'OKP' || item.crv !== 'Ed25519' || typeof item.x !== 'string') continue
    if (item.use !== undefined && item.use !== 'sig') continue
    if (item.alg !== undefined && item.alg !== 'EdDSA') continue
    try {
      const key = parseEd25519PublicKey(item as unknown as Ed25519Jwk)
      resolved.push({
        ...(typeof item.kid === 'string' && item.kid ? { kid: item.kid } : {}),
        ...(typeof item.iss === 'string' && item.iss ? { iss: item.iss } : {}),
        key,
      })
    } catch {
      // 跳过单条非法 JWK，不影响同集合内有效密钥
    }
  }
  return resolved
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) return null
  try {
    const decoded: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'))
    return isObject(decoded) ? decoded : null
  } catch {
    return null
  }
}

const MAX_REPLAY_CACHE = 65_536

export class DirectWsTokenVerifier {
  private readonly deviceId: string
  private readonly staticKeys: ResolvedIssuerKey[]
  private jwksKeys: ResolvedIssuerKey[] = []
  private readonly allowedIssuers: ReadonlySet<string> | null
  private readonly requiredScopes: readonly string[]
  private readonly adminScopes: readonly string[]
  private readonly jwksUrl: string | undefined
  private readonly fetchJwks: ((signal: AbortSignal) => Promise<unknown>) | undefined
  private readonly jwksCooldownMs: number
  private readonly jwksTimeoutMs: number
  private readonly clockSkewSec: number
  private readonly maxTtlSec: number
  private readonly now: () => number
  private lastJwksRefreshMs = -Infinity
  private refreshing: Promise<void> | null = null
  /** jti 短期防重放缓存：key = `${iss}\0${jti}`，value = 过期时间戳（毫秒） */
  private readonly seenJti = new Map<string, number>()

  constructor(options: DirectWsAuthOptions) {
    if (!options.deviceId.trim()) throw new Error('deviceId 不能为空')
    this.deviceId = options.deviceId
    this.staticKeys = (options.issuerKeys ?? []).map((entry) => ({
      ...(entry.kid ? { kid: entry.kid } : {}),
      ...(entry.iss ? { iss: entry.iss } : {}),
      key: parseEd25519PublicKey(entry.publicKey),
    }))
    this.allowedIssuers =
      options.allowedIssuers && options.allowedIssuers.length > 0
        ? new Set(options.allowedIssuers)
        : null
    this.requiredScopes = options.requiredScopes ?? []
    this.adminScopes = normalizeDirectWsAdminScopes(options.adminScopes).filter(
      (scope) => !isRestrictedDirectWsScope(scope),
    )
    this.jwksUrl = options.jwksUrl
    this.fetchJwks = options.fetchJwks
    this.jwksCooldownMs = options.jwksRefreshMinIntervalMs ?? 30_000
    this.jwksTimeoutMs = options.jwksTimeoutMs ?? 5_000
    this.clockSkewSec = Math.max(0, options.clockSkewSec ?? 5)
    // 强制 TTL 上限不超过 120 秒
    this.maxTtlSec = Math.min(
      DIRECT_WS_MAX_TTL_SECONDS,
      Math.max(1, options.maxTtlSec ?? DIRECT_WS_MAX_TTL_SECONDS),
    )
    this.now = options.now ?? Date.now
  }

  private allKeys(): ResolvedIssuerKey[] {
    return [...this.staticKeys, ...this.jwksKeys]
  }

  /** 按当前配置的 adminScopes 判定已验签主体是否获得设备管理员权限（默认关闭） */
  evaluateDeviceAdmin(principal: DirectWsPrincipal): DirectWsAdminGrant {
    return evaluateDirectWsDeviceAdmin(principal, this.adminScopes)
  }

  private candidatesFor(kid: string | undefined, iss: string): ResolvedIssuerKey[] {
    return this.allKeys().filter((entry) => {
      if (kid !== undefined && entry.kid !== kid) return false
      if (entry.iss !== undefined && entry.iss !== iss) return false
      return true
    })
  }

  /** 主动或按需刷新 JWKS（带冷却防抖） */
  async refreshJwks(force = false): Promise<void> {
    if (!this.fetchJwks && !this.jwksUrl) return
    const current = this.now()
    if (!force && current - this.lastJwksRefreshMs < this.jwksCooldownMs) return
    if (this.refreshing) return this.refreshing
    const work = (async () => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), this.jwksTimeoutMs).unref()
      try {
        let payload: unknown
        if (this.fetchJwks) {
          payload = await this.fetchJwks(controller.signal)
        } else if (this.jwksUrl) {
          const response = await fetch(this.jwksUrl, {
            signal: controller.signal,
            headers: { accept: 'application/json' },
          })
          if (!response.ok) throw new Error(`JWKS HTTP ${response.status}`)
          payload = await response.json()
        }
        const parsed = parseJwksDocument(payload)
        if (parsed.length > 0) this.jwksKeys = parsed
        this.lastJwksRefreshMs = this.now()
      } catch {
        // 刷新失败时记录冷却时间避免高频重试，并保持已有有效密钥
        this.lastJwksRefreshMs = this.now()
      } finally {
        clearTimeout(timer)
      }
    })()
    this.refreshing = work.finally(() => {
      this.refreshing = null
    })
    return this.refreshing
  }

  private pruneReplay(nowMs: number): void {
    for (const [key, expiresAt] of this.seenJti) {
      if (expiresAt <= nowMs) this.seenJti.delete(key)
    }
    while (this.seenJti.size >= MAX_REPLAY_CACHE) {
      const oldest = this.seenJti.keys().next().value
      if (oldest === undefined) break
      this.seenJti.delete(oldest)
    }
  }

  /** 完整校验 EdDSA JWS，返回已核验主体；任何异常一律抛 DirectWsAuthError 绝不降级 */
  async verify(token: string): Promise<DirectWsPrincipal> {
    if (typeof token !== 'string' || !token.trim()) {
      throw new DirectWsAuthError('missing_token', 'Missing authentication token.')
    }
    const parts = token.trim().split('.')
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      throw new DirectWsAuthError('invalid_token', 'Malformed JWS compact token.')
    }
    const [headerSeg, payloadSeg, sigSeg] = parts
    const header = decodeBase64UrlJson(headerSeg)
    if (!header || header.alg !== 'EdDSA') {
      throw new DirectWsAuthError('invalid_token', 'Unsupported JWS algorithm; EdDSA is required.')
    }
    if (header.kid !== undefined && (typeof header.kid !== 'string' || !header.kid.trim())) {
      throw new DirectWsAuthError('invalid_token', 'Invalid JWS kid header.')
    }
    const kid = typeof header.kid === 'string' ? header.kid : undefined

    const payload = decodeBase64UrlJson(payloadSeg)
    if (!payload) {
      throw new DirectWsAuthError('invalid_token', 'Malformed JWS payload.')
    }

    if (!/^[A-Za-z0-9_-]+$/.test(sigSeg)) {
      throw new DirectWsAuthError('invalid_signature', 'Malformed JWS signature encoding.')
    }
    const signature = Buffer.from(sigSeg, 'base64url')
    if (signature.length !== 64) {
      throw new DirectWsAuthError('invalid_signature', 'Invalid Ed25519 signature length.')
    }

    const iss = typeof payload.iss === 'string' ? payload.iss.trim() : ''
    const sub = typeof payload.sub === 'string' ? payload.sub.trim() : ''
    const tenantId = typeof payload.tenant_id === 'string' ? payload.tenant_id.trim() : ''
    const aud = typeof payload.aud === 'string' ? payload.aud : ''
    const role = typeof payload.role === 'string' ? payload.role.trim() : ''
    const jti = typeof payload.jti === 'string' ? payload.jti.trim() : ''
    const iat = payload.iat
    const exp = payload.exp
    const rawScopes = payload.scopes
    const rawSessionModeSnake = payload.session_mode
    const rawSessionModeCamel = payload.sessionMode
    const rawRestricted = payload.restricted

    if (!iss || !sub || !tenantId || !aud || !role || !jti || jti.length > 256) {
      throw new DirectWsAuthError(
        'invalid_token',
        'Token is missing required claims (iss, sub, tenant_id, aud, role, jti).',
      )
    }
    if (
      rawSessionModeSnake !== undefined &&
      (typeof rawSessionModeSnake !== 'string' || !rawSessionModeSnake.trim())
    ) {
      throw new DirectWsAuthError(
        'invalid_token',
        'Token session_mode claim must be a non-empty string.',
      )
    }
    if (
      rawSessionModeCamel !== undefined &&
      (typeof rawSessionModeCamel !== 'string' || !rawSessionModeCamel.trim())
    ) {
      throw new DirectWsAuthError(
        'invalid_token',
        'Token sessionMode claim must be a non-empty string.',
      )
    }
    const sessionModeSnake =
      typeof rawSessionModeSnake === 'string' ? rawSessionModeSnake.trim() : undefined
    const sessionModeCamel =
      typeof rawSessionModeCamel === 'string' ? rawSessionModeCamel.trim() : undefined
    if (sessionModeSnake && sessionModeCamel && sessionModeSnake !== sessionModeCamel) {
      throw new DirectWsAuthError(
        'invalid_token',
        'Token session_mode and sessionMode claims must match.',
      )
    }
    const sessionMode = sessionModeSnake ?? sessionModeCamel
    if (rawRestricted !== undefined && typeof rawRestricted !== 'boolean') {
      throw new DirectWsAuthError('invalid_token', 'Token restricted claim must be a boolean.')
    }
    const restricted = rawRestricted === true
    if (
      !Array.isArray(rawScopes) ||
      rawScopes.some((item) => typeof item !== 'string' || !item.trim())
    ) {
      throw new DirectWsAuthError(
        'invalid_token',
        'Token scopes must be an array of non-empty strings.',
      )
    }
    const scopes = rawScopes as string[]
    if (
      typeof iat !== 'number' ||
      !Number.isInteger(iat) ||
      typeof exp !== 'number' ||
      !Number.isInteger(exp)
    ) {
      throw new DirectWsAuthError(
        'invalid_token',
        'Token iat and exp must be integer Unix timestamps.',
      )
    }
    if (this.allowedIssuers && !this.allowedIssuers.has(iss)) {
      throw new DirectWsAuthError('invalid_issuer', `Untrusted token issuer "${iss}".`)
    }

    // 1. 优先核验 Ed25519 签名（支持 kid 缺失或未命中时触发 JWKS 刷新）
    const signingInput = Buffer.from(`${headerSeg}.${payloadSeg}`, 'ascii')
    let candidates = this.candidatesFor(kid, iss)
    if (candidates.length === 0 && (this.fetchJwks || this.jwksUrl)) {
      await this.refreshJwks(false)
      candidates = this.candidatesFor(kid, iss)
    }
    if (candidates.length === 0) {
      throw new DirectWsAuthError(
        'unknown_key',
        kid
          ? `No matching Ed25519 issuer key for kid "${kid}".`
          : 'No Ed25519 issuer keys configured.',
      )
    }
    let verified = candidates.some((entry) => verify(null, signingInput, entry.key, signature))
    if (!verified && (this.fetchJwks || this.jwksUrl)) {
      await this.refreshJwks(false)
      const refreshed = this.candidatesFor(kid, iss)
      verified = refreshed.some((entry) => verify(null, signingInput, entry.key, signature))
    }
    if (!verified) {
      throw new DirectWsAuthError('invalid_signature', 'EdDSA signature verification failed.')
    }

    // 2. 严格核验 aud === 本机 device_id（防局域网 IP 冲突串连到另一台设备）
    if (aud !== this.deviceId) {
      throw new DirectWsAuthError(
        'aud_mismatch',
        `Token audience "${aud}" does not match this device "${this.deviceId}".`,
      )
    }

    // 3. 核验 TTL <= 120 秒及时间窗
    if (exp <= iat || exp - iat > this.maxTtlSec) {
      throw new DirectWsAuthError(
        'ttl_exceeded',
        `Token TTL (${exp - iat}s) exceeds maximum allowed ${this.maxTtlSec}s.`,
      )
    }
    const nowMs = this.now()
    const nowSec = Math.floor(nowMs / 1000)
    if (iat > nowSec + this.clockSkewSec) {
      throw new DirectWsAuthError('token_not_yet_valid', 'Token iat is in the future.')
    }
    if (nowSec >= exp) {
      throw new DirectWsAuthError('token_expired', 'Token has expired.')
    }

    // 4. 核验必选 scopes
    for (const required of this.requiredScopes) {
      if (!scopes.includes(required)) {
        throw new DirectWsAuthError(
          'invalid_token',
          `Token is missing required scope "${required}".`,
        )
      }
    }

    // 5. jti 短期防重放校验与登记
    this.pruneReplay(nowMs)
    const replayKey = `${iss}\u0000${jti}`
    const existing = this.seenJti.get(replayKey)
    if (existing !== undefined && existing > nowMs) {
      throw new DirectWsAuthError('token_replayed', 'Token jti has already been used.')
    }
    this.seenJti.set(replayKey, (exp + this.clockSkewSec) * 1000)

    return {
      iss,
      sub,
      tenant_id: tenantId,
      role,
      scopes: [...scopes],
      jti,
      iat,
      exp,
      ...(sessionMode ? { session_mode: sessionMode } : {}),
      ...(restricted ? { restricted: true } : {}),
    }
  }
}

/** 签发一条标准 EdDSA (Ed25519) JWS 短令牌（供测试与本地控制面集成使用） */
export function signDirectWsToken(
  claims: Record<string, unknown>,
  privateKey: KeyObject,
  header: { kid?: string; alg?: string; typ?: string } = {},
): string {
  const headerObj: Record<string, unknown> = {
    alg: header.alg ?? 'EdDSA',
    typ: header.typ ?? 'JWT',
    ...(header.kid ? { kid: header.kid } : {}),
  }
  const headerSeg = Buffer.from(JSON.stringify(headerObj), 'utf8').toString('base64url')
  const payloadSeg = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')
  const signingInput = Buffer.from(`${headerSeg}.${payloadSeg}`, 'ascii')
  const sig = sign(null, signingInput, privateKey).toString('base64url')
  return `${headerSeg}.${payloadSeg}.${sig}`
}
