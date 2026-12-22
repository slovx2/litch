// 设备端一等公民受限会话（Restricted Session）：
// - 声明受限执行面（sessionMode='restricted'、serviceId、受限工作目录 cwd、静态方法/守则挂载边界）；
// - 安全红线：在工具注入期与调用期双层硬裁剪越权命名空间（litch_sessions、litch_manager、
//   litch_machine、全局全量 IM 工具等），彻底阻断从受限会话跳转到私人助手或读取私人会话/目录的链路；
// - 持久化登记到 sessions.sqlite，重启后仍保持受限边界。

import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { CLIENT_TOOL_NAMESPACE } from '../../protocol/src/client-tools.mjs'
import { AGY_EXTERNAL_NAMESPACE } from '../../protocol/src/client-tools-agy-external.mjs'
import { DINGTALK_TOOLS_NAMESPACE } from '../../protocol/src/client-tools-dingtalk.mjs'
import { FEISHU_TOOLS_NAMESPACE } from '../../protocol/src/client-tools-feishu.mjs'
import { REPOSITORY_NAMESPACE } from '../../protocol/src/client-tools-repository.mjs'
import { PrincipalPolicyError } from './turn-principal-policy.mjs'
import { isObject } from './wire.mjs'

export type SessionMode = 'standard' | 'restricted'

/** 受限会话专属的最小权限 IM 工具命名空间（仅读当前单条消息/引用/附件 + 仅回原应用原会话）。 */
export const RESTRICTED_IM_TOOLS_NAMESPACE = 'litch_restricted_im'

/** thread/start 参数里声明受限会话的设备侧字段名（转发给引擎前摘掉）。 */
export const RESTRICTED_SESSION_FIELD = 'litchRestricted'

/** turn/start 参数里携带回合策略的设备侧字段名（转发给引擎前摘掉）。 */
export const TURN_PRINCIPAL_POLICY_FIELD = 'litchPrincipalPolicy'

/**
 * 受限会话无条件硬裁剪与硬拒绝的工具命名空间：
 * 禁止访问跨会话历史、私人经理/看板、跨机桌面控制、全局 IM 列表/群发、外部代理与设备定时任务。
 */
export const RESTRICTED_FORBIDDEN_NAMESPACES: ReadonlySet<string> = new Set([
  CLIENT_TOOL_NAMESPACE.sessions,
  CLIENT_TOOL_NAMESPACE.manager,
  'litch_machine',
  FEISHU_TOOLS_NAMESPACE,
  DINGTALK_TOOLS_NAMESPACE,
  AGY_EXTERNAL_NAMESPACE,
  REPOSITORY_NAMESPACE,
  CLIENT_TOOL_NAMESPACE.tasks,
])

export interface RestrictedRules {
  readonly rules?: string
  readonly skillDirs?: readonly string[]
  readonly isolateUserSkills?: boolean
  readonly revision?: string | number
}

export interface RestrictedSessionSpec extends RestrictedRules {
  readonly sessionMode: 'restricted'
  readonly serviceId: string
  readonly cwd: string
  readonly mountedMethods?: readonly string[]
  readonly mountedRules?: readonly string[]
  readonly routeKey?: string
  /** 仅设备分发器可启动回合；不能注入任何通用动态工具。 */
  readonly imOnly?: boolean
  readonly conversationKind?: 'p2p' | 'group'
}

export interface RestrictedSessionRecord extends RestrictedSessionSpec {
  readonly rulesFingerprint?: string
  readonly threadId: string
  readonly harness: string
  readonly createdAt: number
}

export interface RestrictedSessionStore {
  getRestrictedSession(threadId: string): RestrictedSessionRecord | null
  listRestrictedSessions(): RestrictedSessionRecord[]
  saveRestrictedSession(record: RestrictedSessionRecord): void
  deleteRestrictedSession(threadId: string): void
  findRestrictedSessionByRoute(routeKey: string): RestrictedSessionRecord | null
}

function normalizeMountList(values: unknown, field: string): readonly string[] | undefined {
  if (values === undefined) return undefined
  if (!Array.isArray(values) || !values.every((one) => typeof one === 'string' && one.trim())) {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_INVALID',
      `${field} must be an array of non-empty strings.`,
    )
  }
  return Object.freeze([...new Set(values.map((one) => one.trim()))])
}

function within(root: string, path: string): boolean {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

export function parseRestrictedRules(value: Record<string, unknown>): RestrictedRules {
  const { rules, revision, isolateUserSkills } = value
  if (
    (rules !== undefined && (typeof rules !== 'string' || rules.length > 65536)) ||
    (revision !== undefined &&
      typeof revision !== 'string' &&
      !(typeof revision === 'number' && Number.isFinite(revision))) ||
    (isolateUserSkills !== undefined && typeof isolateUserSkills !== 'boolean')
  )
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_INVALID',
      'Invalid restricted rules, revision or isolateUserSkills.',
    )
  const skillDirs = normalizeMountList(value.skillDirs, 'skillDirs')
  if (skillDirs) {
    try {
      if (skillDirs.length > 32) throw new Error()
      const privateRoots = [
        join(homedir(), '.agents', 'skills'),
        join(homedir(), '.codex', 'skills'),
        join(homedir(), '.claude', 'skills'),
        join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'skills'),
        join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'skills'),
      ]
      const cwd = typeof value.cwd === 'string' && skillDirs.length ? realpathSync(value.cwd) : null
      for (const dir of skillDirs) {
        if (
          resolve(dir) === parse(dir).root ||
          (cwd && within(cwd, dir)) ||
          privateRoots.some((root) => within(root, dir))
        )
          throw new Error()
        if (!isAbsolute(dir) || realpathSync(dir) !== resolve(dir) || !statSync(dir).isDirectory())
          throw new Error()
        accessSync(dir, constants.R_OK | constants.X_OK)
      }
    } catch {
      throw new PrincipalPolicyError(
        'PRINCIPAL_POLICY_INVALID',
        'skillDirs must be absolute, readable, non-symlink directories outside the workspace and personal skill roots.',
      )
    }
  }
  return Object.freeze({
    ...(typeof rules === 'string' ? { rules } : {}),
    ...(typeof revision === 'string' || typeof revision === 'number' ? { revision } : {}),
    ...(skillDirs ? { skillDirs } : {}),
    ...(typeof isolateUserSkills === 'boolean' ? { isolateUserSkills } : {}),
  })
}

/** 解析并校验受限会话声明；非法声明直接抛出结构化错误，不静默降级为普通会话。 */
export function parseRestrictedSessionSpec(value: unknown): RestrictedSessionSpec {
  if (!isObject(value)) {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_INVALID',
      'Restricted session spec must be an object.',
    )
  }
  if (value.sessionMode !== 'restricted') {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_INVALID',
      'Restricted session spec must declare sessionMode="restricted".',
    )
  }
  if (typeof value.serviceId !== 'string' || !value.serviceId.trim()) {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_INVALID',
      'Restricted session requires a non-empty serviceId.',
    )
  }
  if (typeof value.cwd !== 'string' || !value.cwd.trim() || !isAbsolute(value.cwd.trim())) {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_INVALID',
      'Restricted session requires an absolute cwd.',
    )
  }
  const mountedMethods = normalizeMountList(value.mountedMethods, 'mountedMethods')
  const mountedRules = normalizeMountList(value.mountedRules, 'mountedRules')
  const conversationKind =
    value.conversationKind === 'p2p' || value.conversationKind === 'group'
      ? value.conversationKind
      : undefined
  if (value.conversationKind !== undefined && !conversationKind) {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_INVALID',
      'conversationKind must be p2p or group.',
    )
  }
  const routeKey =
    typeof value.routeKey === 'string' && value.routeKey.trim() ? value.routeKey.trim() : undefined
  return Object.freeze({
    ...parseRestrictedRules(value),
    sessionMode: 'restricted',
    serviceId: value.serviceId.trim(),
    cwd: resolve(value.cwd.trim()),
    ...(mountedMethods ? { mountedMethods } : {}),
    ...(mountedRules ? { mountedRules } : {}),
    ...(routeKey ? { routeKey } : {}),
    ...(value.imOnly === true ? { imOnly: true } : {}),
    ...(conversationKind ? { conversationKind } : {}),
  })
}

/** 校验给定目录是否在受限会话允许的工作目录边界内。 */
export function assertWithinRestrictedCwd(boundaryCwd: string, candidateCwd: string): string {
  const root = resolve(boundaryCwd)
  const resolved = resolve(root, candidateCwd)
  const rel = relative(root, resolved)
  if (rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
    throw new PrincipalPolicyError(
      'PRINCIPAL_POLICY_WORKSPACE_OUT_OF_BOUNDS',
      `Directory "${candidateCwd}" escapes restricted session cwd "${root}".`,
      { boundaryCwd: root, candidateCwd: resolved },
    )
  }
  return resolved
}

/** 判断工具命名空间是否属于受限会话硬裁剪黑名单。 */
export function isRestrictedForbiddenNamespace(namespace: unknown): boolean {
  return typeof namespace === 'string' && RESTRICTED_FORBIDDEN_NAMESPACES.has(namespace)
}

/**
 * 工具硬裁剪（注入层）：
 * 从 dynamicTools 列表中彻底移除所有越权命名空间（litch_sessions、litch_manager、litch_machine、
 * 全局 IM 工具等），确保受限会话在模型侧既不可见也不可调用。
 */
export function pruneRestrictedDynamicTools(tools: readonly unknown[]): unknown[] {
  return tools.filter((spec) => {
    if (!isObject(spec)) return true
    const name = typeof spec.name === 'string' ? spec.name : ''
    return !RESTRICTED_FORBIDDEN_NAMESPACES.has(name)
  })
}

/** 受限会话登记表：内存缓存 + SQLite 持久存储，负责工具调用准入与路由索引。 */
export class RestrictedSessionRegistry {
  private readonly store: RestrictedSessionStore | null
  private readonly records = new Map<string, RestrictedSessionRecord>()
  private readonly byRoute = new Map<string, string>()

  constructor(store: RestrictedSessionStore | null = null) {
    this.store = store
    if (store) {
      for (const record of store.listRestrictedSessions()) {
        this.records.set(record.threadId, record)
        if (record.routeKey) this.byRoute.set(record.routeKey, record.threadId)
      }
    }
  }

  register(
    threadId: string,
    harness: string,
    spec: RestrictedSessionSpec,
    createdAt = Math.floor(Date.now() / 1000),
    rulesFingerprint?: string,
  ): RestrictedSessionRecord {
    const validated = parseRestrictedSessionSpec(spec)
    const record: RestrictedSessionRecord = Object.freeze({
      ...validated,
      ...(rulesFingerprint ? { rulesFingerprint } : {}),
      threadId,
      harness,
      createdAt,
    })
    // 换代只摘旧线程的路由；保留受限登记，历史线程绝不能重新变成普通线程。
    const old = record.routeKey && this.findByRoute(record.routeKey)
    if (old && old.threadId !== threadId) {
      const { routeKey: _routeKey, ...detached } = old
      this.store?.saveRestrictedSession(detached)
      this.records.set(old.threadId, Object.freeze(detached))
    }
    this.records.set(threadId, record)
    if (record.routeKey) this.byRoute.set(record.routeKey, threadId)
    this.store?.saveRestrictedSession(record)
    return record
  }

  get(threadId: string): RestrictedSessionRecord | null {
    const cached = this.records.get(threadId)
    if (cached) return cached
    const stored = this.store?.getRestrictedSession(threadId) ?? null
    if (stored) {
      this.records.set(threadId, stored)
      if (stored.routeKey) this.byRoute.set(stored.routeKey, threadId)
    }
    return stored
  }

  isRestricted(threadId: string): boolean {
    return this.get(threadId) !== null
  }

  modeOf(threadId: string): SessionMode {
    return this.isRestricted(threadId) ? 'restricted' : 'standard'
  }

  findByRoute(routeKey: string): RestrictedSessionRecord | null {
    const threadId = this.byRoute.get(routeKey)
    if (threadId) {
      const record = this.get(threadId)
      if (record && record.routeKey === routeKey) return record
    }
    const stored = this.store?.findRestrictedSessionByRoute(routeKey) ?? null
    if (stored) {
      this.records.set(stored.threadId, stored)
      this.byRoute.set(routeKey, stored.threadId)
    }
    return stored
  }

  list(): RestrictedSessionRecord[] {
    return [...this.records.values()]
  }

  forget(threadId: string): void {
    const existing = this.records.get(threadId)
    if (existing?.routeKey && this.byRoute.get(existing.routeKey) === threadId) {
      this.byRoute.delete(existing.routeKey)
    }
    this.records.delete(threadId)
    this.store?.deleteRestrictedSession(threadId)
  }

  /**
   * 运行时工具硬拦截：
   * 返回 null 表示放行；返回结构化拒绝原因字符串表示必须硬拒绝。
   */
  toolRefusal(threadId: string, namespace: unknown): string | null {
    const record = this.get(threadId)
    if (!record) return null
    if (
      (record.imOnly && namespace !== RESTRICTED_IM_TOOLS_NAMESPACE) ||
      isRestrictedForbiddenNamespace(namespace)
    ) {
      return `[PRINCIPAL_POLICY_TOOL_FORBIDDEN] Tool namespace "${String(namespace)}" is permanently disabled in restricted session "${threadId}" (service "${record.serviceId}").`
    }
    return null
  }

  isToolAllowed(threadId: string, namespace: unknown): boolean {
    return this.toolRefusal(threadId, namespace) === null
  }
}
