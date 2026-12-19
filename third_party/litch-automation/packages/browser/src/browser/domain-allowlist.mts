// 浏览器按回合/会话注入的严格域名白名单。
// 规则支持：
//   - 精确域名：example.com（仅匹配 example.com，不匹配 sub.example.com 或 evil-example.com）
//   - 子域名通配：*.example.com（仅匹配 *.example.com 子域名，不匹配裸域 example.com 或 evil-example.com）
//   - 含裸域子域名：.example.com（匹配 example.com 与 *.example.com，不匹配 evil-example.com）
//   - 可选端口锁定：example.com:8443 / *.example.com:8443 / [::1]:8080（未指定端口时允许该主机任意 HTTP/HTTPS 端口）
// 严格白名单激活时，优先级高于 trustAll、历史永久允许与 localhost 免审。

import { BLANK, parseUrl } from './url.mjs'

export type StrictDomainAllowlist = readonly string[]

export interface StrictDomainRule {
  readonly raw: string
  /** exact: 精确主机名；subdomain: *.domain 仅子域；domainAndSubdomains: .domain 含裸域与子域 */
  readonly kind: 'exact' | 'subdomain' | 'domainAndSubdomains'
  /** 小写 ASCII/punycode 主机名（不含首尾点与方括号） */
  readonly host: string
  /** 若规则显式指定端口则为有效端口号字符串（如 "8443"），否则为 null */
  readonly port: string | null
}

export interface DomainAllowlistErrorDetail {
  readonly code: 'domain_not_allowed'
  readonly url: string
  readonly hostname: string | null
  readonly allowed: readonly string[]
  readonly message: string
}

function defaultPortOf(protocol: string): string {
  return protocol === 'https:' ? '443' : protocol === 'http:' ? '80' : ''
}

function normalizeHost(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
}

function effectivePortOf(url: URL): string {
  return url.port || defaultPortOf(url.protocol)
}

/**
 * 解析单条白名单规则。畸形规则（如 "*"、"*.*"、"*example.com"、中间通配符、空白）一律返回 null 拒绝，
 * 避免意外放宽匹配范围。
 */
export function parseStrictDomainRule(input: string): StrictDomainRule | null {
  const trimmed = input.trim()
  if (!trimmed || /\s/.test(trimmed)) return null

  // 禁止协议非 http/https 的完整 URL
  let body = trimmed
  const implicitSchemePort: string | null = null
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(body)) {
    const parsed = parseUrl(body)
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return null
    if (parsed.username || parsed.password) return null
    const host = normalizeHost(parsed.hostname)
    if (!host || host.includes('*')) return null
    // 若显式写了端口（例如 https://example.com:8443 或 https://example.com:443），保留端口约束
    const authority = body.slice(body.indexOf('://') + 3).split(/[/?#]/)[0] ?? ''
    const explicitPortMatch = /:(\d+)$/.exec(authority)
    const port = explicitPortMatch?.[1] ?? (parsed.port || null)
    return { raw: trimmed, kind: 'exact', host, port }
  }

  // 不允许带路径、查询串、userinfo（若不带协议）
  if (body.includes('@') || body.includes('/') || body.includes('?') || body.includes('#')) {
    return null
  }

  let kind: StrictDomainRule['kind'] = 'exact'
  if (body.startsWith('*.')) {
    kind = 'subdomain'
    body = body.slice(2)
  } else if (body.startsWith('.')) {
    kind = 'domainAndSubdomains'
    body = body.slice(1)
  }

  // 其余位置不得再出现通配符，防止 *example.com 或 a.*.com
  if (!body || body.includes('*')) return null

  let hostPart = body
  let port: string | null = null
  if (body.startsWith('[')) {
    const close = body.indexOf(']')
    if (close < 0) return null
    hostPart = body.slice(0, close + 1)
    const rest = body.slice(close + 1)
    if (rest) {
      const match = /^:(\d+)$/.exec(rest)
      if (!match?.[1]) return null
      const num = Number(match[1])
      if (!Number.isInteger(num) || num < 1 || num > 65535) return null
      port = String(num)
    }
  } else {
    const colon = body.lastIndexOf(':')
    if (colon >= 0) {
      const maybePort = body.slice(colon + 1)
      if (!/^\d+$/.test(maybePort)) return null
      const num = Number(maybePort)
      if (!Number.isInteger(num) || num < 1 || num > 65535) return null
      port = String(num)
      hostPart = body.slice(0, colon)
    }
  }

  // 通配/子域名规则不允许用于裸 IPv4/IPv6 或空主机名
  const parsed = parseUrl(`https://${hostPart}${port ? `:${port}` : ''}`)
  if (!parsed) return null
  const host = normalizeHost(parsed.hostname)
  if (!host || host.includes('*')) return null
  if (
    kind !== 'exact' &&
    (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':') || !host.includes('.'))
  ) {
    return null
  }
  return { raw: trimmed, kind, host, port: port ?? implicitSchemePort }
}

/** 解析整份白名单，忽略空白与畸形条目并去重 */
export function compileStrictDomainAllowlist(allowlist: StrictDomainAllowlist): StrictDomainRule[] {
  const rules: StrictDomainRule[] = []
  const seen = new Set<string>()
  for (const item of allowlist) {
    if (typeof item !== 'string') continue
    const rule = parseStrictDomainRule(item)
    if (!rule) continue
    const key = `${rule.kind}|${rule.host}|${rule.port ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    rules.push(rule)
  }
  return rules
}

/** 规范化可展示的白名单条目字符串 */
export function formatStrictDomainRule(rule: StrictDomainRule): string {
  const host = rule.host.includes(':') ? `[${rule.host}]` : rule.host
  const prefix = rule.kind === 'subdomain' ? '*.' : rule.kind === 'domainAndSubdomains' ? '.' : ''
  return `${prefix}${host}${rule.port ? `:${rule.port}` : ''}`
}

/** 判定单个 URL 是否落在严格域名白名单内（about:blank 视选项决定是否放行） */
export function isUrlAllowedByStrictDomainAllowlist(
  url: string,
  allowlist: StrictDomainAllowlist | readonly StrictDomainRule[],
  options: { allowBlank?: boolean } = {},
): boolean {
  if (url === BLANK) return options.allowBlank !== false
  const parsed = parseUrl(url)
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return false
  const host = normalizeHost(parsed.hostname)
  if (!host) return false
  const port = effectivePortOf(parsed)
  const rules =
    allowlist.length > 0 && typeof allowlist[0] === 'string'
      ? compileStrictDomainAllowlist(allowlist as StrictDomainAllowlist)
      : (allowlist as readonly StrictDomainRule[])

  for (const rule of rules) {
    if (rule.port !== null && rule.port !== port) continue
    if (rule.kind === 'exact') {
      if (host === rule.host) return true
    } else if (rule.kind === 'subdomain') {
      if (host.length > rule.host.length + 1 && host.endsWith(`.${rule.host}`)) return true
    } else if (rule.kind === 'domainAndSubdomains') {
      if (
        host === rule.host ||
        (host.length > rule.host.length + 1 && host.endsWith(`.${rule.host}`))
      )
        return true
    }
  }
  return false
}

/** 生成结构化的域名拒绝详情，便于执行器返回清晰错误 */
export function domainNotAllowedDetail(
  url: string,
  allowlist: StrictDomainAllowlist,
): DomainAllowlistErrorDetail {
  const parsed = parseUrl(url)
  const hostname =
    parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      ? normalizeHost(parsed.hostname)
      : null
  const allowed = compileStrictDomainAllowlist(allowlist).map(formatStrictDomainRule)
  const target = hostname ?? url
  const message =
    allowed.length > 0
      ? `Access to "${target}" (${url}) is blocked by strictDomainAllowlist. Allowed domains: ${allowed.join(', ')}. Do not bypass this restriction via redirects, popups, links or scripts.`
      : `Access to "${target}" (${url}) is blocked because strictDomainAllowlist is empty. Do not bypass this restriction.`
  return {
    code: 'domain_not_allowed',
    url,
    hostname,
    allowed,
    message,
  }
}
