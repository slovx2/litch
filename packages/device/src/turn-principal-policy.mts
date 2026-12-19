// 受限会话的每回合发起人策略（Per-Turn Principal Policy）：
// - 每个回合启动前由核验后的发起人生成不可变快照，禁止无有效策略时静默降级为默认全权限；
// - 派生出的子任务、后台任务或恢复执行强制继承并锁死原回合的策略快照，不随后续发言人切换；
// - 预留干净的自动化白名单上下文接口（allowedApps / allowedDomains / canUseControllerDevice=false），
//   供工具层与本地自动化执行层透传校验。

import { randomUUID } from 'node:crypto'
import { isAbsolute, relative, resolve } from 'node:path'

export type PrincipalRole = 'owner' | 'member' | 'external' | 'service'

export type DerivedWorkKind = 'subtask' | 'background' | 'resume'

export interface PrincipalReplyTarget {
  readonly platform: 'feishu' | 'dingtalk' | 'direct'
  readonly botId: string
  readonly conversationKind: 'p2p' | 'group'
  readonly conversationId: string
  readonly messageId?: string
  readonly senderId?: string
}

/** 每回合经核验的发起人策略快照；在受限会话中始终冻结不可变。 */
export interface TurnPrincipalPolicy {
  readonly policyId: string
  readonly serviceId: string
  readonly principalId: string
  readonly principalName?: string
  readonly role: PrincipalRole
  readonly workspaceRoot: string
  readonly allowedApps?: readonly string[]
  readonly allowedDomains?: readonly string[]
  readonly canUseControllerDevice: false
  readonly replyTarget?: PrincipalReplyTarget
  readonly issuedAt: number
  readonly sourceTurnId?: string
  readonly lockedFromWorkId?: string
}

export interface TurnPrincipalPolicyInput {
  policyId?: string
  serviceId: string
  principalId: string
  principalName?: string
  role: PrincipalRole
  workspaceRoot: string
  allowedApps?: readonly string[]
  allowedDomains?: readonly string[]
  /** 受限会话硬约束：必须为 false，传 true 直接拒绝。 */
  canUseControllerDevice?: boolean
  replyTarget?: PrincipalReplyTarget
  issuedAt?: number
  sourceTurnId?: string
  lockedFromWorkId?: string
}

/** 透传给本地工具与自动化白名单执行层的精简上下文。 */
export interface AutomationPrincipalContext {
  readonly policyId: string
  readonly serviceId: string
  readonly principalId: string
  readonly role: PrincipalRole
  readonly workspaceRoot: string
  readonly allowedApps: readonly string[]
  readonly allowedDomains: readonly string[]
  readonly canUseControllerDevice: false
}

export type PrincipalPolicyErrorCode =
  | 'PRINCIPAL_POLICY_MISSING'
  | 'PRINCIPAL_POLICY_INVALID'
  | 'PRINCIPAL_POLICY_CONTROLLER_FORBIDDEN'
  | 'PRINCIPAL_POLICY_WORKSPACE_OUT_OF_BOUNDS'
  | 'PRINCIPAL_POLICY_APP_FORBIDDEN'
  | 'PRINCIPAL_POLICY_DOMAIN_FORBIDDEN'
  | 'PRINCIPAL_POLICY_TOOL_FORBIDDEN'
  | 'PRINCIPAL_POLICY_IDENTITY_LOCKED'
  | 'PRINCIPAL_POLICY_SERVICE_MISMATCH'

export interface StructuredPolicyError {
  readonly code: PrincipalPolicyErrorCode
  readonly message: string
  readonly details?: Record<string, unknown>
}

export class PrincipalPolicyError extends Error {
  readonly code: PrincipalPolicyErrorCode
  readonly details?: Record<string, unknown>

  constructor(code: PrincipalPolicyErrorCode, message: string, details?: Record<string, unknown>) {
    super(`[${code}] ${message}`)
    this.name = 'PrincipalPolicyError'
    this.code = code
    if (details) this.details = details
  }

  toStructured(): StructuredPolicyError {
    return {
      code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
    }
  }
}

const VALID_ROLES: ReadonlySet<string> = new Set(['owner', 'member', 'external', 'service'])
const VALID_PLATFORMS: ReadonlySet<string> = new Set(['feishu', 'dingtalk', 'direct'])

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_INVALID',
      `${field} must be a non-empty string.`,
    )
  }
  return value.trim()
}

function normalizeStringList(
  values: readonly string[] | undefined,
  field: string,
): readonly string[] | undefined {
  if (values === undefined) return undefined
  if (!Array.isArray(values)) {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_INVALID',
      `${field} must be an array of strings.`,
    )
  }
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of values) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new PrincipalPolicyError(
        'PRINCIPAL_POLICY_INVALID',
        `${field} entries must be non-empty strings.`,
      )
    }
    const normalized = item.trim().toLowerCase()
    if (!seen.has(normalized)) {
      seen.add(normalized)
      result.push(normalized)
    }
  }
  return Object.freeze(result)
}

function freezeReplyTarget(
  target: PrincipalReplyTarget | undefined,
): PrincipalReplyTarget | undefined {
  if (target === undefined) return undefined
  if (!VALID_PLATFORMS.has(target.platform)) {
    throw new PrincipalPolicyError('PRINCIPAL_POLICY_INVALID', 'replyTarget.platform is invalid.')
  }
  if (target.conversationKind !== 'p2p' && target.conversationKind !== 'group') {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_INVALID',
      'replyTarget.conversationKind is invalid.',
    )
  }
  return Object.freeze({
    platform: target.platform,
    botId: nonEmpty(target.botId, 'replyTarget.botId'),
    conversationKind: target.conversationKind,
    conversationId: nonEmpty(target.conversationId, 'replyTarget.conversationId'),
    ...(target.messageId ? { messageId: nonEmpty(target.messageId, 'replyTarget.messageId') } : {}),
    ...(target.senderId ? { senderId: nonEmpty(target.senderId, 'replyTarget.senderId') } : {}),
  })
}

/** 校验并生成深度冻结的回合发起人策略快照；禁止开启控制端设备权限。 */
export function createTurnPrincipalPolicy(input: TurnPrincipalPolicyInput): TurnPrincipalPolicy {
  if (input.canUseControllerDevice === true) {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_CONTROLLER_FORBIDDEN',
      'Restricted turns cannot enable controller device access.',
    )
  }
  if (!VALID_ROLES.has(input.role)) {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_INVALID',
      `Unsupported principal role: ${String(input.role)}.`,
    )
  }
  const serviceId = nonEmpty(input.serviceId, 'serviceId')
  const principalId = nonEmpty(input.principalId, 'principalId')
  const rawRoot = nonEmpty(input.workspaceRoot, 'workspaceRoot')
  if (!isAbsolute(rawRoot)) {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_INVALID',
      'workspaceRoot must be an absolute path.',
    )
  }
  const workspaceRoot = resolve(rawRoot)
  const allowedApps = normalizeStringList(input.allowedApps, 'allowedApps')
  const allowedDomains = normalizeStringList(input.allowedDomains, 'allowedDomains')
  const replyTarget = freezeReplyTarget(input.replyTarget)
  const policy: TurnPrincipalPolicy = {
    policyId: input.policyId?.trim() || `pol_${randomUUID()}`,
    serviceId,
    principalId,
    ...(input.principalName?.trim() ? { principalName: input.principalName.trim() } : {}),
    role: input.role,
    workspaceRoot,
    ...(allowedApps !== undefined ? { allowedApps } : {}),
    ...(allowedDomains !== undefined ? { allowedDomains } : {}),
    canUseControllerDevice: false,
    ...(replyTarget ? { replyTarget } : {}),
    issuedAt:
      typeof input.issuedAt === 'number' && Number.isFinite(input.issuedAt)
        ? input.issuedAt
        : Date.now(),
    ...(input.sourceTurnId?.trim() ? { sourceTurnId: input.sourceTurnId.trim() } : {}),
    ...(input.lockedFromWorkId?.trim() ? { lockedFromWorkId: input.lockedFromWorkId.trim() } : {}),
  }
  return Object.freeze(policy)
}

/** 校验未知对象并构造冻结快照，不合法时抛出结构化策略错误。 */
export function parseTurnPrincipalPolicy(value: unknown): TurnPrincipalPolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PrincipalPolicyError('PRINCIPAL_POLICY_MISSING', 'Turn principal policy is required.')
  }
  return createTurnPrincipalPolicy(value as TurnPrincipalPolicyInput)
}

/** 校验目标路径是否在策略允许的工作目录边界内（防 .. 逃逸）。 */
export function assertWorkspacePathAllowed(
  policy: TurnPrincipalPolicy,
  targetPath: string,
): string {
  const resolved = resolve(policy.workspaceRoot, targetPath)
  const rel = relative(policy.workspaceRoot, resolved)
  if (rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_WORKSPACE_OUT_OF_BOUNDS',
      `Path "${targetPath}" escapes the restricted workspace root.`,
      { workspaceRoot: policy.workspaceRoot, targetPath: resolved },
    )
  }
  return resolved
}

/** 校验应用白名单：未配置或空名单一律拒绝，不回退到放行。 */
export function assertAppAllowed(policy: TurnPrincipalPolicy, appName: string): void {
  const normalized = appName.trim().toLowerCase()
  if (!normalized || !policy.allowedApps?.includes(normalized)) {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_APP_FORBIDDEN',
      `Application "${appName}" is not permitted for principal "${policy.principalId}".`,
      { principalId: policy.principalId, appName },
    )
  }
}

/** 从 URL 或主机名中提取规范化小写域名；无效输入返回 null。 */
function extractHost(urlOrHost: string): string | null {
  const raw = urlOrHost.trim()
  if (!raw) return null
  try {
    const parsed = raw.includes('://') ? new URL(raw) : new URL(`https://${raw}`)
    return parsed.hostname.toLowerCase().replace(/\.$/, '') || null
  } catch {
    return null
  }
}

/** 校验域名及子域名白名单：example.com 匹配 example.com 与 *.example.com，不匹配 evil-example.com。 */
export function assertDomainAllowed(policy: TurnPrincipalPolicy, urlOrHost: string): void {
  const host = extractHost(urlOrHost)
  const allowed = policy.allowedDomains ?? []
  const matched =
    host !== null &&
    allowed.some((rule) => {
      const clean = rule.replace(/^\*\./, '').replace(/\.$/, '')
      return Boolean(clean) && (host === clean || host.endsWith(`.${clean}`))
    })
  if (!matched) {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_DOMAIN_FORBIDDEN',
      `Domain "${urlOrHost}" is not permitted for principal "${policy.principalId}".`,
      { principalId: policy.principalId, domain: host ?? urlOrHost },
    )
  }
}

/** 生成传给工具与自动化白名单执行层的策略上下文。 */
export function toAutomationPrincipalContext(
  policy: TurnPrincipalPolicy,
): AutomationPrincipalContext {
  return Object.freeze({
    policyId: policy.policyId,
    serviceId: policy.serviceId,
    principalId: policy.principalId,
    role: policy.role,
    workspaceRoot: policy.workspaceRoot,
    allowedApps: Object.freeze([...(policy.allowedApps ?? [])]),
    allowedDomains: Object.freeze([...(policy.allowedDomains ?? [])]),
    canUseControllerDevice: false,
  })
}

export interface DerivedWorkPolicyRecord {
  readonly workId: string
  readonly kind: DerivedWorkKind
  readonly parentThreadId: string
  readonly sourceTurnId?: string
  readonly policy: TurnPrincipalPolicy
  readonly lockedAt: number
}

interface ActiveTurnEntry {
  readonly turnId: string | null
  readonly policy: TurnPrincipalPolicy
}

const turnKey = (threadId: string, turnId: string) => `${threadId}\u0000${turnId}`

/**
 * 每回合发起人策略登记表：
 * - 按 threadId / (threadId, turnId) 绑定当前回合策略；
 * - 派生任务（子会话、后台任务、恢复执行）一旦锁死原发起人策略，绝不随后续发言人变更。
 */
export class TurnPrincipalRegistry {
  private readonly activeByThread = new Map<string, ActiveTurnEntry>()
  private readonly byTurn = new Map<string, TurnPrincipalPolicy>()
  private readonly derived = new Map<string, DerivedWorkPolicyRecord>()

  /** 在回合发起前绑定策略（turnId 尚未知时先绑定到 thread 级活跃槽位，随后 attachTurnId 补齐）。 */
  beginTurn(
    threadId: string,
    policy: TurnPrincipalPolicy,
    turnId?: string,
    expectedServiceId?: string,
  ): TurnPrincipalPolicy {
    if (expectedServiceId && policy.serviceId !== expectedServiceId) {
      throw new PrincipalPolicyError(
        'PRINCIPAL_POLICY_SERVICE_MISMATCH',
        `Policy service "${policy.serviceId}" does not match restricted session service "${expectedServiceId}".`,
        { expectedServiceId, actualServiceId: policy.serviceId },
      )
    }
    const frozen = createTurnPrincipalPolicy({
      ...policy,
      ...(turnId ? { sourceTurnId: turnId } : {}),
    })
    this.activeByThread.set(threadId, { turnId: turnId ?? null, policy: frozen })
    if (turnId) this.byTurn.set(turnKey(threadId, turnId), frozen)
    return frozen
  }

  /** 上游返回真实 turnId 后，把当前活跃槽位精确关联到该 turnId。 */
  attachTurnId(threadId: string, turnId: string): TurnPrincipalPolicy | null {
    const active = this.activeByThread.get(threadId)
    if (!active) return null
    const updated = createTurnPrincipalPolicy({ ...active.policy, sourceTurnId: turnId })
    this.activeByThread.set(threadId, { turnId, policy: updated })
    this.byTurn.set(turnKey(threadId, turnId), updated)
    return updated
  }

  /** 回合结束：清理该回合的活跃绑定，不影响已锁死的派生任务策略。 */
  endTurn(threadId: string, turnId?: string): void {
    if (turnId) this.byTurn.delete(turnKey(threadId, turnId))
    const active = this.activeByThread.get(threadId)
    if (!active) return
    if (!turnId || active.turnId === null || active.turnId === turnId) {
      this.activeByThread.delete(threadId)
    }
  }

  /** 查询当前或指定回合的策略，不存在则返回 null。 */
  getTurnPolicy(threadId: string, turnId?: string): TurnPrincipalPolicy | null {
    if (turnId) {
      const exact = this.byTurn.get(turnKey(threadId, turnId))
      if (exact) return exact
      // 允许衍生工作（例如子会话 threadId 本身作为 workId 锁死身份）解析锁死策略
      const locked = this.derived.get(threadId)
      if (locked) return locked.policy
      const active = this.activeByThread.get(threadId)
      if (active && (active.turnId === null || active.turnId === turnId)) return active.policy
      return null
    }
    const active = this.activeByThread.get(threadId)
    if (active) return active.policy
    return this.derived.get(threadId)?.policy ?? null
  }

  /** 强制要求存在有效回合策略；缺失时直接抛 PRINCIPAL_POLICY_MISSING，禁止静默降级。 */
  requireTurnPolicy(threadId: string, turnId?: string): TurnPrincipalPolicy {
    const policy = this.getTurnPolicy(threadId, turnId)
    if (!policy) {
      throw new PrincipalPolicyError(
        'PRINCIPAL_POLICY_MISSING',
        `No verified principal policy is bound to restricted session "${threadId}"${turnId ? ` (turn ${turnId})` : ''}.`,
        { threadId, ...(turnId ? { turnId } : {}) },
      )
    }
    return policy
  }

  hasPolicy(threadId: string, turnId?: string): boolean {
    return this.getTurnPolicy(threadId, turnId) !== null
  }

  /**
   * 锁死派生工作（子任务、后台任务、恢复执行）的发起人策略：
   * - 快照来源回合策略并冻结；
   * - 同一 workId 已锁死给其他发起人/策略时直接拒绝，防止后续发言人篡改身份。
   */
  lockDerivedWork(
    workId: string,
    kind: DerivedWorkKind,
    source: { threadId: string; turnId?: string; policy?: TurnPrincipalPolicy },
  ): DerivedWorkPolicyRecord {
    const id = nonEmpty(workId, 'workId')
    const base = source.policy ?? this.requireTurnPolicy(source.threadId, source.turnId)
    const existing = this.derived.get(id)
    if (existing) {
      if (
        existing.policy.principalId !== base.principalId ||
        existing.policy.policyId !== base.policyId
      ) {
        throw new PrincipalPolicyError(
          'PRINCIPAL_POLICY_IDENTITY_LOCKED',
          `Derived work "${id}" is already locked to principal "${existing.policy.principalId}" and cannot switch to "${base.principalId}".`,
          {
            workId: id,
            lockedPrincipalId: existing.policy.principalId,
            requestedPrincipalId: base.principalId,
          },
        )
      }
      return existing
    }
    const lockedPolicy = createTurnPrincipalPolicy({
      ...base,
      ...(source.turnId ? { sourceTurnId: source.turnId } : {}),
      lockedFromWorkId: base.lockedFromWorkId ?? id,
    })
    const record: DerivedWorkPolicyRecord = Object.freeze({
      workId: id,
      kind,
      parentThreadId: source.threadId,
      ...((source.turnId ?? lockedPolicy.sourceTurnId)
        ? { sourceTurnId: source.turnId ?? lockedPolicy.sourceTurnId }
        : {}),
      policy: lockedPolicy,
      lockedAt: Date.now(),
    })
    this.derived.set(id, record)
    return record
  }

  getDerivedWork(workId: string): DerivedWorkPolicyRecord | null {
    return this.derived.get(workId) ?? null
  }

  requireDerivedPolicy(workId: string): TurnPrincipalPolicy {
    const record = this.derived.get(workId)
    if (!record) {
      throw new PrincipalPolicyError(
        'PRINCIPAL_POLICY_MISSING',
        `Derived work "${workId}" has no locked principal policy.`,
        { workId },
      )
    }
    return record.policy
  }

  releaseDerivedWork(workId: string): void {
    this.derived.delete(workId)
  }

  /** 会话彻底删除时清理其活跃槽位；已锁死的独立后台任务仍按自身 workId 保留策略直至结束。 */
  forgetThread(threadId: string): void {
    this.activeByThread.delete(threadId)
    const prefix = `${threadId}\u0000`
    for (const key of [...this.byTurn.keys()]) {
      if (key.startsWith(prefix)) this.byTurn.delete(key)
    }
    this.derived.delete(threadId)
  }
}
