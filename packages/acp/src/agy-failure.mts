import type { AcpError } from './connection.mjs'

type Kind = 'verification' | 'authentication' | 'quota' | 'other'
export type AgyFailure = { kind: Kind; text: string; beforeOutput?: true }

const VERIFICATION_HELP = 'https://support.google.com/accounts?p=al_alert'
const WEB_URL = /https?:\/\/[^\s<>"'\x60()[\]，。；！？]+/gi
const CREDENTIAL =
  /^(?:access.?token|refresh.?token|id.?token|oauth.?token|token|auth.?token|authorization.?code|verification.?code|code|api.?key|key|client.?secret|credential(?:s)?|password|secret|cookie|authorization|session.?(?:id|token)|state|nonce|signature|sig|otp|ticket|plt)$/i
const TOKEN = /\b(?:ya29\.[\w.-]+|AIza[\w-]{30,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/

function safeUrl(raw: string, depth = 0): boolean {
  try {
    const url = new URL(raw)
    if (url.username || url.password || !/^https?:$/.test(url.protocol)) return false
    for (const query of [url.searchParams, new URLSearchParams(url.hash.slice(1))]) {
      for (const [key, value] of query) {
        // 跳转地址也可能把令牌藏在一个普通命名的参数里。
        if (
          CREDENTIAL.test(key) ||
          TOKEN.test(value) ||
          (/^https?:\/\//i.test(value) && (depth >= 2 || !safeUrl(value, depth + 1)))
        )
          return false
      }
    }
    return (
      !TOKEN.test(decodeURIComponent(url.pathname)) && !TOKEN.test(decodeURIComponent(url.hash))
    )
  } catch {
    return false
  }
}

function publicText(raw: string): string {
  return raw
    .replace(WEB_URL, (url) => (safeUrl(url.replace(/[.,;:!?]+$/, '')) ? url : '[link redacted]'))
    .replace(/\b(Bearer|Basic)\s+[-\w.+/=]+/gi, '$1 [redacted]')
    .replace(
      /(["']?)([a-z_][\w-]*)\1\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;}]+)/gi,
      (field, _quote, name: string) => (CREDENTIAL.test(name) ? `${name}=[redacted]` : field),
    )
    .replace(new RegExp(TOKEN.source, 'g'), '[redacted]')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
    .trim()
}

const CONTENT = [
  'message',
  'detail',
  'description',
  'instructions',
  'hint',
  'validation_error_message',
]
const LINKS = [
  ['url', 'description'],
  ['verificationUrl', 'verificationLinkText'],
  ['verification_url', 'verification_link_text'],
  ['validation_url', 'validation_url_link_text'],
  ['validation_learn_more_url', 'validation_learn_more_link_text'],
] as const
const GROUPS = ['error', 'data', '_meta', 'details', 'metadata', 'links', 'help', 'verification']

/** 只取已知的提示和链接字段；不要把 agent 的诊断对象或私有元数据直接写进历史。 */
function failure(message: string, payloads: unknown[], code?: number): AgyFailure {
  const parts = new Set<string>()
  const reasons: string[] = []
  const urls = new Set<string>()
  let nodes = 0
  const add = (value: unknown) => {
    if (typeof value !== 'string' || !value.trim() || value.length > 8_000 || parts.size >= 16)
      return
    const clean = publicText(value)
    if (!clean) return
    for (const url of clean.match(WEB_URL) ?? []) urls.add(url.replace(/[.,;:!?]+$/, ''))
    parts.add(clean)
  }
  const visit = (value: unknown, depth: number) => {
    if (++nodes > 64 || depth > 6) return
    if (typeof value === 'string') {
      if (depth === 0) add(value)
    } else if (Array.isArray(value)) {
      for (const entry of value.slice(0, 16)) visit(entry, depth + 1)
    } else if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>
      for (const key of ['reason', 'status', 'code']) {
        const reason = record[key]
        if (typeof reason === 'string' || typeof reason === 'number') reasons.push(String(reason))
      }
      for (const key of CONTENT) {
        if (key !== 'description' || typeof record.url !== 'string') add(record[key])
      }
      for (const [key, label] of LINKS) {
        const url = record[key]
        if (
          typeof url === 'string' &&
          /^https?:\/\/[^\s<>]+$/i.test(url) &&
          !urls.has(url) &&
          safeUrl(url)
        ) {
          const name = record[label]
          add(typeof name === 'string' ? `${name}: ${url}` : url)
        }
      }
      for (const key of GROUPS) {
        const entry = record[key]
        if (key === 'details' && typeof entry === 'string') add(entry)
        else visit(entry, depth + 1)
      }
    }
  }
  add(message)
  for (const payload of payloads) visit(payload, 0)
  const signals = [message, ...parts, ...reasons].join('\n')
  const kind =
    /\b(?:VALIDATION_REQUIRED|VERIFICATION_REQUIRED|verification required|verify your account)\b/i.test(
      signals,
    )
      ? 'verification'
      : code === -32000 ||
          code === 401 ||
          /\b(?:401|UNAUTHENTICATED|Authentication required)\b/i.test(signals)
        ? 'authentication'
        : code === 429 || /\b(?:429|RESOURCE_EXHAUSTED)\b/i.test(signals)
          ? 'quota'
          : 'other'
  if (
    kind === 'verification' &&
    [...urls].every((url) => /^https:\/\/support\.google\.com\//i.test(url))
  ) {
    parts.add(
      'Verify your account to continue. Follow the verification prompt in Antigravity CLI using the same Google account.',
    )
    if (urls.size === 0) parts.add(`Learn more: ${VERIFICATION_HELP}`)
  }
  const text = kind === 'other' ? publicText(message) : [...parts].join('\n')
  return { kind, text: text || 'Antigravity ACP request failed.' }
}

export function agyRpcFailure(error: AcpError): AgyFailure {
  return failure(error.message, [error.data, error.meta], error.code)
}

// agy 报模型服务错误的独立帧：API key 走的接口报 Error <码>、Message、Status、Details；
// Google 账号走的服务报 `<STATUS> (code <码>): <说明>`；
// 构造执行器阶段失败（例如模型目录缺失导致 unknown model key）报 `failed to construct executor: <说明>`。
const EXECUTOR_ERROR =
  /^⚠ agent executor error: generating and executing: Error ([45]\d\d), Message: (.*), Status: ([A-Z][A-Z_]*), Details: (\[[\s\S]*\])$/
const SERVICE_ERROR = /^⚠ ([A-Z][A-Z_]*) \(code ([45]\d\d)\): (.+)$/
const CONSTRUCT_ERROR = /^\r?\n⚠ (failed to construct executor: [^\r\n]+)\r?\n$/

/** 原生模型服务可能发一整条错误正文，然后以 end_turn 结束。只认 agy 的独立错误帧。 */
export function agyTerminalFailure(text: string, ...payloads: unknown[]): AgyFailure | undefined {
  if (!/^\r?\n⚠ /.test(text)) return undefined
  const construct = CONSTRUCT_ERROR.exec(text)
  if (construct?.[1]) return { ...failure(construct[1], payloads), beforeOutput: true }
  const warning = text.trim()
  const verification =
    /^⚠\s+((?:Verification Required|Verify your account to continue)\b[\s\S]*)$/i.exec(warning)
  if (verification?.[1]) return failure(verification[1], payloads)
  const executor = EXECUTOR_ERROR.exec(warning)
  const service = executor ? null : SERVICE_ERROR.exec(warning)
  if (!executor && !service) return undefined
  const [code, message, status, details] = executor
    ? [executor[1], executor[2], executor[3], executor[4]]
    : [service?.[2], service?.[3], service?.[1], undefined]
  if (
    (code === '401' && status !== 'UNAUTHENTICATED') ||
    (code === '429' && status !== 'RESOURCE_EXHAUSTED')
  )
    return undefined
  try {
    if (details) payloads.push(JSON.parse(details))
  } catch {
    // CLI 的 Details 也可能只是供日志使用的 Go 格式；不要把不受约束的诊断对象交给界面。
  }
  const result = failure(message ?? '', payloads, Number(code))
  if (code === '403' && (status !== 'PERMISSION_DENIED' || result.kind !== 'verification'))
    return undefined
  return { ...result, text: `${code} ${status}: ${result.text}` }
}
