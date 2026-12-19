// Computer Use 按回合/上下文注入的应用白名单校验。
// 支持 Bundle ID、AUMID、完整可执行路径、应用显示名与进程名的规范化精确匹配，禁止子串模糊匹配。

export type ComputerAppAllowlist = readonly string[]

export interface ComputerAppTarget {
  /** 调用方原始传入的 app 参数 */
  requested?: string | null
  /** 系统显示名（如 TextEdit / Notepad） */
  name?: string | null
  /** macOS .app 文件名去掉 .app 后缀 */
  fileName?: string | null
  /** macOS Bundle Identifier（如 com.apple.TextEdit） */
  bundleId?: string | null
  /** Windows appId（AUMID 或完整 exe 路径） */
  appId?: string | null
  /** Windows exe 完整路径 */
  exe?: string | null
  /** Windows 打包应用 AUMID */
  aumid?: string | null
}

export interface AppAllowlistErrorDetail {
  readonly code: 'app_not_allowed'
  readonly app: string
  readonly allowed: readonly string[]
  readonly message: string
}

export class AppNotAllowedError extends Error {
  readonly code = 'app_not_allowed' as const
  readonly detail: AppAllowlistErrorDetail

  constructor(app: string, allowed: readonly string[]) {
    const normalizedAllowed = normalizeAllowlist(allowed)
    const message =
      normalizedAllowed.length > 0
        ? `Application "${app}" is not in the active appAllowlist. Allowed: ${normalizedAllowed.join(', ')}. The action was not executed.`
        : `Application "${app}" is not allowed because the active appAllowlist is empty. The action was not executed.`
    super(message)
    this.name = 'AppNotAllowedError'
    this.detail = {
      code: 'app_not_allowed',
      app,
      allowed: normalizedAllowed,
      message,
    }
  }
}

type RuleKind = 'path' | 'aumid' | 'bundleId' | 'name'

interface NormalizedRule {
  kind: RuleKind
  exact: string
  /** 仅 name 类型有效：去掉单层 .exe / .app 后的规范进程/应用名 */
  bare?: string
}

/** 规范化单个应用标识字符串（去空白、小写、统一路径分隔符） */
export function normalizeAppIdentifier(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  // 统一路径分隔符以便跨平台/大小写一致比较；去掉末尾多余斜杠
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    return trimmed.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
  }
  return trimmed.toLowerCase()
}

function basenameOf(path: string): string {
  const normalized = path.replaceAll('\\', '/').replace(/\/+$/, '')
  const index = normalized.lastIndexOf('/')
  return (index >= 0 ? normalized.slice(index + 1) : normalized).trim().toLowerCase()
}

function stripAppSuffix(name: string): string {
  if (name.endsWith('.exe')) return name.slice(0, -4)
  if (name.endsWith('.app')) return name.slice(0, -4)
  return name
}

function classifyRule(raw: string): NormalizedRule | null {
  const exact = normalizeAppIdentifier(raw)
  if (!exact) return null
  if (exact.includes('/')) return { kind: 'path', exact }
  if (exact.includes('!')) return { kind: 'aumid', exact }
  if (exact.endsWith('.exe') || exact.endsWith('.app')) {
    const bare = stripAppSuffix(exact)
    if (!bare) return null
    return { kind: 'name', exact, bare }
  }
  // 类似 com.apple.textedit 的反向域名视为 Bundle ID，严格全等匹配
  if (exact.includes('.')) return { kind: 'bundleId', exact }
  return { kind: 'name', exact, bare: exact }
}

/** 过滤并去重白名单列表，保留规范化后的条目 */
export function normalizeAllowlist(allowlist: ComputerAppAllowlist): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of allowlist) {
    if (typeof item !== 'string') continue
    const normalized = normalizeAppIdentifier(item)
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    result.push(normalized)
  }
  return result
}

function collectCandidateFields(target: ComputerAppTarget) {
  const hasResolved =
    Boolean(target.bundleId?.trim()) ||
    Boolean(target.appId?.trim()) ||
    Boolean(target.name?.trim()) ||
    Boolean(target.fileName?.trim()) ||
    Boolean(target.exe?.trim()) ||
    Boolean(target.aumid?.trim())

  const paths = new Set<string>()
  const aumids = new Set<string>()
  const bundleIds = new Set<string>()
  const exactNames = new Set<string>()
  const bareNames = new Set<string>()

  const addPath = (value: string | null | undefined) => {
    if (!value) return
    const norm = normalizeAppIdentifier(value)
    if (!norm) return
    if (norm.includes('/')) {
      paths.add(norm)
      const base = basenameOf(norm)
      if (base) {
        exactNames.add(base)
        const bare = stripAppSuffix(base)
        if (bare) bareNames.add(bare)
      }
    }
  }

  const addName = (value: string | null | undefined) => {
    if (!value) return
    const norm = normalizeAppIdentifier(value)
    if (!norm || norm.includes('/')) return
    exactNames.add(norm)
    const bare = stripAppSuffix(norm)
    if (bare) bareNames.add(bare)
  }

  const addBundleOrId = (value: string | null | undefined) => {
    if (!value) return
    const norm = normalizeAppIdentifier(value)
    if (!norm) return
    if (norm.includes('/')) {
      addPath(norm)
    } else if (norm.includes('!')) {
      aumids.add(norm)
    } else {
      bundleIds.add(norm)
    }
  }

  if (hasResolved) {
    // 已有宿主解析出的真实应用元数据时，仅基于真实元数据判定，不采信未经核验的 requested 字符串
    addBundleOrId(target.bundleId)
    addBundleOrId(target.appId)
    if (target.aumid) {
      const norm = normalizeAppIdentifier(target.aumid)
      if (norm) aumids.add(norm)
    }
    addPath(target.exe)
    addName(target.name)
    addName(target.fileName)
  } else if (target.requested) {
    const norm = normalizeAppIdentifier(target.requested)
    if (norm.includes('/')) {
      addPath(norm)
    } else if (norm.includes('!')) {
      aumids.add(norm)
    } else if (norm.endsWith('.exe') || norm.endsWith('.app')) {
      addName(norm)
    } else if (norm.includes('.')) {
      bundleIds.add(norm)
    } else {
      addName(norm)
    }
  }

  return { paths, aumids, bundleIds, exactNames, bareNames }
}

/** 判定目标应用是否命中白名单（空数组表示全部拒绝） */
export function isAppAllowed(
  target: ComputerAppTarget,
  allowlist: ComputerAppAllowlist,
): boolean {
  const rules = allowlist
    .filter((entry): entry is string => typeof entry === 'string')
    .map(classifyRule)
    .filter((rule): rule is NormalizedRule => rule !== null)
  if (rules.length === 0) return false

  const fields = collectCandidateFields(target)
  for (const rule of rules) {
    switch (rule.kind) {
      case 'path':
        if (fields.paths.has(rule.exact)) return true
        break
      case 'aumid':
        if (fields.aumids.has(rule.exact)) return true
        break
      case 'bundleId':
        if (fields.bundleIds.has(rule.exact) || fields.exactNames.has(rule.exact)) return true
        break
      case 'name':
        if (
          fields.exactNames.has(rule.exact) ||
          (rule.bare !== undefined && fields.bareNames.has(rule.bare))
        )
          return true
        break
    }
  }
  return false
}

/** 校验多份白名单（同时生效时取交集，全部满足才放行）；未配置白名单时不拦截 */
export function assertAppAllowed(
  appLabel: string,
  target: ComputerAppTarget,
  allowlists: readonly (ComputerAppAllowlist | undefined)[],
): void {
  for (const allowlist of allowlists) {
    if (allowlist === undefined) continue
    if (!isAppAllowed(target, allowlist)) {
      throw new AppNotAllowedError(appLabel, allowlist)
    }
  }
}
