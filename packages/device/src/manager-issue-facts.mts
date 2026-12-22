// 推导要的事实：线的归属（含继承）、线的运行事实、每个 X-n 的对象集。只读，不写库。
// 一批 touch 共用一个 IssueFactContext，线列表和提案只取一次。
import type { ManagerLine } from '../../protocol/src/manager.mjs'
import {
  isManagerIssueOrigin,
  type ManagerIssueCaptureMark,
  type ManagerIssueLine,
  type ManagerIssueNumber,
  type ManagerIssueOrigin,
  type ManagerIssueOutcome,
  type ManagerIssueWait,
  managerThreadMemberId,
} from '../../protocol/src/manager-issue-v2.mjs'
import type { SessionProposal } from '../../protocol/src/session-tree.mjs'
import type { DeviceManagers } from './manager.mjs'
import type { IssueOwnerRow } from './manager-issue-members.mjs'
import type { IssueLineFact } from './manager-issue-state.mjs'
import { isObject } from './wire.mjs'

/** issues.body 里第二版的字段（第一版字段原样保留）。 */
export interface IssueBodyV2 {
  id: ManagerIssueNumber
  title: string
  body: string
  author: { kind: 'user' | 'manager' }
  origin?: ManagerIssueOrigin
  revision: number
  createdAt: number
  updatedAt: number
  outcome?: ManagerIssueOutcome
  endedAt?: number
  endedBy?: 'user' | 'manager'
  endReason?: string | null
  mergedInto?: ManagerIssueNumber
  /** seq：写现状时那条 summary 事件，之后的事件判过时 */
  summary?: { text: string; at: number; seq: number }
  wait?: ManagerIssueWait
  capture?: { raw: string; from: 'quick' | 'composer'; at: number; triagedAt: number | null }
  noReply?: { ref: string; reason: string }[]
}

/**
 * 推导一条 X-n 的单一来源分类：
 * 1) 已显式保存（新建写入或人工改过）的合法 origin 始终优先；
 * 2) 历史无 origin 旧行：用户直接创建或快记归 user；有外部关联归对应平台（双平台取最早绑定）；
 * 3) 历史无依据（尤其无法区分经理自主还是代建的旧经理记录）归 other。
 */
export function resolveIssueOrigin(input: {
  storedOrigin?: unknown
  authorKind?: string | undefined
  hasCapture: boolean
  githubAt: number | null
  feishuAt: number | null
}): ManagerIssueOrigin {
  if (isManagerIssueOrigin(input.storedOrigin)) return input.storedOrigin
  if (input.authorKind === 'user' || input.hasCapture) return 'user'
  if (input.githubAt !== null && input.feishuAt !== null)
    return input.feishuAt < input.githubAt ? 'feishu' : 'github'
  if (input.githubAt !== null) return 'github'
  if (input.feishuAt !== null) return 'feishu'
  return 'other'
}

export const captureMark = (body: IssueBodyV2): ManagerIssueCaptureMark | undefined =>
  body.capture
    ? {
        raw: body.capture.raw,
        from: body.capture.from,
        at: body.capture.at,
        triaged: body.capture.triagedAt !== null,
      }
    : undefined

/** 一条线：归属（自己的行，或继承最近有行的祖先线）与运行事实。 */
export interface IssueLineInfo extends IssueLineFact {
  title: string
  parentThreadId: string
  /** 归属来自自己的成员行；false 为继承或无归属 */
  ownRow: boolean
  request: 'approval' | 'input' | 'question' | null
  line: ManagerLine
}

export class IssueFactContext {
  readonly managerId: string
  readonly owner: DeviceManagers
  private linesCache: Map<string, IssueLineInfo> | null = null
  private proposalsCache: SessionProposal[] | null = null
  private mergedCache: Map<string, ManagerIssueNumber[]> | null = null
  constructor(owner: DeviceManagers, managerId: string) {
    this.owner = owner
    this.managerId = managerId
  }
  /** 并入某个 X-n 的 X-m（一次读全，全量重建时不逐个扫表）。 */
  mergedFrom(issueId: ManagerIssueNumber): ManagerIssueNumber[] {
    if (!this.mergedCache) {
      this.mergedCache = new Map()
      for (const row of this.owner.store.db
        .prepare(
          "SELECT id, json_extract(body,'$.mergedInto') AS into_id FROM issues WHERE manager_id=? AND json_extract(body,'$.mergedInto') IS NOT NULL ORDER BY rowid",
        )
        .all(this.managerId)) {
        const into = String(row.into_id)
        this.mergedCache.set(into, [
          ...(this.mergedCache.get(into) ?? []),
          String(row.id) as ManagerIssueNumber,
        ])
      }
    }
    return this.mergedCache.get(issueId) ?? []
  }
  /** 本经理的全部线（含已归档），按 threadId。 */
  lines(): Map<string, IssueLineInfo> {
    if (this.linesCache) return this.linesCache
    const lines = this.owner.lines.lines(this.managerId)
    const ids = lines.map((line) => managerThreadMemberId(line.threadId))
    const rows = this.owner.issueMembers.owners(this.managerId, ids)
    const manager = this.owner.store.manager(this.managerId)
    const byId = new Map(lines.map((line) => [line.threadId, line]))
    const resolve = (threadId: string, seen = new Set<string>()): IssueOwnerRow => {
      const own = rows.get(managerThreadMemberId(threadId))
      if (own !== undefined) return own
      const parent = byId.get(threadId)?.parentThreadId
      if (!parent || parent === manager?.threadId || seen.has(parent) || !byId.has(parent))
        return undefined
      seen.add(threadId)
      return resolve(parent, seen)
    }
    const result = new Map<string, IssueLineInfo>()
    for (const line of lines) {
      const resolved = resolve(line.threadId)
      const requests = this.owner.tree.pendingRequests(line.threadId)
      const status = this.owner.lines.snapshots.get(line.threadId)?.status
      const flags =
        isObject(status) && Array.isArray(status.activeFlags)
          ? (status.activeFlags as unknown[])
          : []
      const first = requests[0]
      const activity = this.owner.lines.activity(line.threadId)
      const report = this.owner.store.report(line.threadId)
      const failedAt =
        !line.running && line.status === 'error'
          ? report?.status === 'failed'
            ? report.at
            : (activity.lastActive ?? 0)
          : null
      const ack =
        failedAt === null ? null : this.owner.issueEvents.lastAck(this.managerId, line.threadId)
      result.set(line.threadId, {
        threadId: line.threadId,
        parentThreadId: line.parentThreadId,
        title: line.title,
        issue: resolved === undefined ? null : resolved,
        ownRow: rows.has(managerThreadMemberId(line.threadId)),
        archived: line.archived === true,
        running: line.running,
        waitingUser:
          requests.length || flags.length
            ? {
                at: Math.min(
                  ...requests.map((one) => one.createdAt),
                  activity.lastActive ?? Infinity,
                ),
              }
            : null,
        request: first
          ? first.kind === 'approval' || first.kind === 'clientApproval'
            ? 'approval'
            : first.kind === 'question'
              ? 'question'
              : 'input'
          : flags.length
            ? 'input'
            : null,
        failed: failedAt !== null && (ack === null || ack < failedAt) ? { at: failedAt } : null,
        lastActive: activity.lastActive,
        line,
      })
      const info = result.get(line.threadId) as IssueLineInfo
      if (info.waitingUser && !Number.isFinite(info.waitingUser.at))
        info.waitingUser = { at: line.startedAt ?? 0 }
    }
    this.linesCache = result
    return result
  }
  /** 本经理的线派出的、还在等用户开始的建议卡（经理自己提的另有成员行）。 */
  proposals(): SessionProposal[] {
    if (this.proposalsCache) return this.proposalsCache
    const manager = this.owner.store.manager(this.managerId)
    const threads = new Set([manager?.threadId ?? '', ...this.owner.store.history(this.managerId)])
    for (const threadId of this.lines().keys()) threads.add(threadId)
    this.proposalsCache = this.owner.tree.store
      .allSuggestions()
      .filter((proposal) => !proposal.offer && threads.has(proposal.threadId))
    return this.proposalsCache
  }
  /** 建议卡的归属：自己的行，否则跟提卡的线。 */
  proposalIssue(proposal: SessionProposal, own: IssueOwnerRow): ManagerIssueNumber | 'none' | null {
    if (own !== undefined) return own === 'none' ? null : own
    const line = this.lines().get(proposal.threadId)
    return line?.issue && line.issue !== 'none' ? line.issue : null
  }
  /** 与侧栏“待处理”同一判定：待开始、经理没撤掉、没在开始。 */
  proposalPending(proposal: SessionProposal): boolean {
    return (
      proposal.status === 'pending' &&
      !this.owner.tree.accepting.has(proposal.id) &&
      this.owner.store.suggestionReview(this.managerId, proposal.id)?.state !== 'dismissed'
    )
  }
  issueLine(info: IssueLineInfo): ManagerIssueLine {
    return {
      threadId: info.threadId,
      title: info.title,
      status: info.line.status,
      running: info.running,
      failed: info.failed !== null,
      branch: info.line.branch,
      ahead: info.line.ahead,
      merged: info.line.merged,
      ...(info.archived ? { archived: true as const } : {}),
      reportPreview: info.line.report?.text.slice(0, 240) ?? null,
      unverifiedCount: info.line.unverified.length,
    }
  }
}
