// 经理工具里 issue 第二版的部分：旧会话的旧参数在 schema 校验前拦下并给改法，issue_* 与 todo_* 的执行，
// summary 的新形状。工具不收 managerId，调用会话决定看板。
import type { ManagerIssueSummaryRow } from '../../protocol/src/client-tools-manager.mjs'
import {
  isManagerIssueNumber,
  legacyToolIssueStatus,
  MANAGER_ISSUE_STALE_EVENT_KINDS,
  type ManagerIssueCandidate,
  type ManagerIssueNumber,
  managerIssueErrorText,
  managerIssueEventBrief,
  managerIssueMemberKind,
  managerIssueNoteText,
  managerIssueStaleHint,
  managerIssueUntriagedHint,
  MANAGER_ISSUE_V2_METHOD as V2,
} from '../../protocol/src/manager-issue-v2.mjs'
import { MANAGER_ISSUE_METHOD } from '../../protocol/src/manager-issues.mjs'
import type { DeviceManagers } from './manager.mjs'
import type { IssueBodyV2 } from './manager-issue-facts.mjs'
import { invalid, ManagerError } from './manager-validate.mjs'
import { isObject } from './wire.mjs'

const refuse = (message: string): never => invalid(message)
const isItemId = (value: unknown) => typeof value === 'string' && /^I-[1-9][0-9]*$/.test(value)

/**
 * 旧会话（工具刷新前）的旧参数：事项工具、跟进、waitingOn、status、决策 blocks。schema 已经不认这些字段，
 * 交给 ajv 只会得到含糊的“多余字段”，这里先给出能一次改对的错误。返回 issue_update 改写后的调用。
 */
export function legacyToolCall(
  tool: string,
  given: unknown,
): { tool: string; args: Record<string, unknown>; note?: string } | null {
  const args = isObject(given) ? given : {}
  if (tool === 'issue_follow') refuse(managerIssueErrorText.followUpRemoved)
  if (
    ['add', 'update', 'close', 'verify'].includes(tool) &&
    (args.kind === 'item' || isItemId(args.id))
  )
    refuse(managerIssueErrorText.itemsBecameTodos)
  if (tool === 'add' && isObject(args.decision) && 'blocks' in args.decision)
    refuse(managerIssueErrorText.blocksRemoved)
  if (tool === 'update' && isObject(args.patch) && 'blocks' in args.patch)
    refuse(managerIssueErrorText.blocksRemoved)
  if (tool === 'issue_create' && 'followUp' in args) refuse(managerIssueErrorText.followUpRemoved)
  if (tool === 'issue_update' && isObject(args.patch)) {
    const patch = args.patch
    if ('waitingOn' in patch) refuse(managerIssueErrorText.waitingOnRemoved)
    if ('followUp' in patch) refuse(managerIssueErrorText.followUpRemoved)
    if ('status' in patch) {
      const mapped = legacyToolIssueStatus(String(patch.status))
      if (mapped.action === 'reject') refuse(managerIssueErrorText.statusDerived)
      const { status: _status, ...rest } = patch
      if (Object.keys(rest).length)
        refuse(`${managerIssueErrorText.statusDerived} Update the other fields separately.`)
      if (mapped.action === 'close')
        return {
          tool: 'issue_close',
          args: {
            id: args.id,
            outcome: mapped.outcome,
            reason: typeof args.why === 'string' && args.why.trim() ? args.why : 'Ended',
          },
          note: managerIssueNoteText.statusDerived,
        }
    }
  }
  return null
}

/** issue_* 工具：读、建、改、评论走第一版方法；结束、重开、合并、移动、相关走第二版方法。 */
export function issueTool(
  owner: DeviceManagers,
  managerId: string,
  tool: string,
  args: Record<string, unknown>,
  callKey: string,
): unknown {
  const call = (method: string, params: Record<string, unknown>) =>
    owner.issues.call(method, { ...params, managerId }, 'manager')
  switch (tool) {
    case 'issue_get':
      return call(MANAGER_ISSUE_METHOD.read, args)
    case 'issue_create':
      return call(MANAGER_ISSUE_METHOD.create, {
        ...args,
        idempotencyKey: args.idempotencyKey ?? callKey,
      })
    case 'issue_update':
      return call(MANAGER_ISSUE_METHOD.update, args)
    case 'issue_comment':
      return call(MANAGER_ISSUE_METHOD.comment, {
        ...args,
        idempotencyKey: args.idempotencyKey ?? callKey,
      })
    case 'issue_close':
    case 'issue_reopen':
    case 'issue_merge': {
      const method =
        tool === 'issue_close' ? V2.close : tool === 'issue_reopen' ? V2.reopen : V2.merge
      const { why, ...rest } = args
      const result = call(method, {
        ...rest,
        ...(tool === 'issue_merge' ? { why } : {}),
        idempotencyKey: callKey,
      }) as { note?: string; droppedTodos?: string[] }
      const id = String(tool === 'issue_merge' ? args.into : args.id)
      const detail = call(MANAGER_ISSUE_METHOD.read, {
        id: isManagerIssueNumber(id) ? owner.issueWrites.target(managerId, id).id : id,
      }) as Record<string, unknown>
      return {
        ...detail,
        ...(result.note ? { note: result.note } : {}),
        ...(tool === 'issue_close' ? { droppedTodos: result.droppedTodos ?? [] } : {}),
      }
    }
    case 'issue_move':
    case 'issue_relate': {
      const result = call(tool === 'issue_move' ? V2.move : V2.relate, {
        ...args,
        idempotencyKey: callKey,
      }) as { membership?: unknown; note?: string }
      return {
        object: args.object,
        membership: result.membership,
        ...(result.note ? { note: result.note } : {}),
      }
    }
    default:
      throw new ManagerError('invalidManager', `Unknown litch_manager tool: ${tool}.`)
  }
}

/** summary 工具：每个未结束 X-n 一行，加无 issue 分组计数、负责线已归档或失败的未完成待办、未整理的快速记录。 */
export function issueSummary(owner: DeviceManagers, managerId: string) {
  const ctx = owner.issueIndex.context(managerId)
  const rows = owner.issueIndex.rows(managerId).filter((row) => row.base !== 'ended')
  const heads = owner.issueIndex.heads(
    managerId,
    rows.map((row) => row.issueId),
  )
  const rank = { waiting: 0, stuck: 1, active: 2, ended: 3 }
  const scopeEvents = (id: ManagerIssueNumber, seq: number) =>
    owner.issueEvents
      .since(managerId, owner.issueIndex.scope(ctx, id), seq, [
        'item_created',
        'item_resolved',
        'report_posted',
        'line_started',
        'line_reported',
        'line_failed',
        'line_merged',
        'external',
        'comment',
        'ended',
        'reopened',
      ])
      .filter((event) => event.kind !== 'comment' || event.actor.kind === 'user')
  const issues: ManagerIssueSummaryRow[] = heads
    .sort(
      (a, b) =>
        rank[a.state] - rank[b.state] ||
        b.stateSince - a.stateSince ||
        Number(a.id.slice(2)) - Number(b.id.slice(2)),
    )
    .map((head) => {
      const body = owner.store.issue(managerId, head.id) as IssueBodyV2
      const stale = !!head.summary?.stale && !!body.summary
      return {
        id: head.id,
        title: head.title,
        state: head.state,
        stateWhy: head.stateWhy,
        summary: head.summary?.text ?? null,
        summaryStale: stale,
        ...(stale
          ? { staleBy: scopeEvents(head.id, body.summary?.seq ?? 0).map(managerIssueEventBrief) }
          : {}),
        needs: head.needs.count,
        lines: { running: head.lines.running, total: head.lines.total },
        todos: head.todos,
        ...(head.wait ? { wait: head.wait } : {}),
        ...(head.capture && !head.capture.triaged ? { untriaged: true as const } : {}),
      }
    })
  const unassigned = owner.issueReads.unassigned(ctx, undefined, 100)
  const lines = ctx.lines()
  const orphanTodos = owner.store
    .objects(managerId)
    .filter((object) => managerIssueMemberKind(object.id) === 'todo')
    .flatMap((object) => {
      const todo = owner.issueReads.todo(managerId, object.id)
      if (!todo || todo.state !== 'open' || todo.owner.kind !== 'line') return []
      const line = lines.get(todo.owner.threadId)
      return !line || line.archived || line.failed ? [todo] : []
    })
  const untriaged: ManagerIssueCandidate[] = heads
    .filter((head) => head.capture && !head.capture.triaged)
    .sort((a, b) => (a.capture?.at ?? 0) - (b.capture?.at ?? 0))
    .map((head) => ({ id: head.id, title: head.title }))
  return {
    issues,
    unassigned: { total: unassigned.total, needs: unassigned.needs },
    orphanTodos,
    untriaged,
  }
}

/**
 * 投递给经理的事件末尾搭车的提示：现状过时的未结束 X-n（按过时时长，最早过时的在前）、未整理的快速记录（按时间）。
 * 不单独唤醒；没有就返回空数组。
 */
export function issueDeliveryHints(
  owner: DeviceManagers,
  managerId: string,
  deliveryId?: string,
): string[] {
  const db = owner.store.db
  // 本次投递涉及的 X-n 排在最前，其余按过时早晚
  const involved = new Set(
    deliveryId
      ? db
          .prepare('SELECT issue_id FROM issue_deliveries WHERE delivery_id=?')
          .all(deliveryId)
          .map((row) => String(row.issue_id))
      : [],
  )
  const ctx = owner.issueIndex.context(managerId)
  const stale = db
    .prepare(
      "SELECT issue_id FROM issue_state WHERE manager_id=? AND base<>'ended' AND summary_stale=1",
    )
    .all(managerId)
    .flatMap((row) => {
      const id = String(row.issue_id) as ManagerIssueNumber
      const body = owner.store.issue(managerId, id) as IssueBodyV2 | null
      if (!body?.summary) return []
      const [first] = owner.issueEvents
        .since(
          managerId,
          owner.issueIndex.scope(ctx, id),
          body.summary.seq,
          MANAGER_ISSUE_STALE_EVENT_KINDS,
          20,
        )
        .filter((event) => event.kind !== 'comment' || event.actor.kind === 'user')
      return first ? [{ id, because: managerIssueEventBrief(first), at: first.at }] : []
    })
    .sort(
      (a, b) =>
        Number(involved.has(b.id)) - Number(involved.has(a.id)) ||
        a.at - b.at ||
        Number(a.id.slice(2)) - Number(b.id.slice(2)),
    )
  const untriaged = db
    .prepare(
      `SELECT issue_id, json_extract(head,'$.title') AS title, json_extract(head,'$.capture.at') AS at
       FROM issue_state WHERE manager_id=? AND untriaged=1 ORDER BY at ASC, num ASC`,
    )
    .all(managerId)
    .map((row) => ({
      id: String(row.issue_id) as ManagerIssueNumber,
      title: String(row.title ?? ''),
    }))
  return [managerIssueStaleHint(stale), managerIssueUntriagedHint(untriaged)].filter(Boolean)
}
