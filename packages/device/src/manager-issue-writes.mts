// issue 第二版的写入：新建（含快速记录与 newIssue）、归属参数校验、结束、重开、合并、移动、相关。
// 都在调用方的事务里执行；写事实的同时写时间线并 touch 受影响的 X-n，通知在事务提交后由索引统一发。
import { LITCH_TOOL_REASON } from '../../protocol/src/client-tools.mjs'
import { type ExternalIssueId, externalSubjectKey } from '../../protocol/src/external-sources.mjs'
import {
  isManagerIssueNumber,
  isManagerIssueOrigin,
  MANAGER_ISSUE_CAPTURE_TITLE_LIMIT,
  MANAGER_ISSUE_RECENT_CANDIDATES,
  MANAGER_ISSUE_SUMMARY_LIMIT,
  MANAGER_ISSUE_V2_ERROR,
  type ManagerIssueCloseOutcome,
  type ManagerIssueEventActor,
  type ManagerIssueEventBodies,
  type ManagerIssueMemberId,
  type ManagerIssueNumber,
  type ManagerIssueOrigin,
  type ManagerIssuePlace,
  type ManagerIssueWait,
  type ManagerTodoId,
  managerIssueErrorText,
  managerIssueMemberKind,
  managerIssueNoteText,
  managerThreadMemberId,
} from '../../protocol/src/manager-issue-v2.mjs'
import type { ManagerPost } from '../../protocol/src/manager-posts.mjs'
import { githubIssueRef } from './external/issue-events.mjs'
import { ExternalStore } from './external-store.mjs'
import type { DeviceManagers } from './manager.mjs'
import type { IssueBodyV2 } from './manager-issue-facts.mjs'
import { managerNow } from './manager-store.mjs'
import { fields, invalid, ManagerError, text } from './manager-validate.mjs'
import { isObject } from './wire.mjs'

export type IssueActor = 'user' | 'manager'
const ERR = MANAGER_ISSUE_V2_ERROR
export const issueFail = (
  code: string,
  message: string,
  detail: Record<string, unknown> = {},
): never => {
  throw new ManagerError(code, message, detail)
}
const actorOf = (actor: IssueActor): ManagerIssueEventActor => ({ kind: actor })

/** 归属参数的校验结果；不写库。 */
export type OwnershipPlan =
  | { kind: 'issue'; issue: ManagerIssueNumber; note?: string; related: ManagerIssueNumber[] }
  | {
      kind: 'new'
      title: string
      summary?: string
      origin?: ManagerIssueOrigin
      related: ManagerIssueNumber[]
    }
  | { kind: 'none'; related: ManagerIssueNumber[] }

export interface NewIssueInput {
  title: string
  body?: string
  origin?: ManagerIssueOrigin
  summary?: string
  relatedIssues?: ManagerIssueNumber[]
  wait?: ManagerIssueWait
  via: 'user' | 'manager' | 'capture' | 'external'
  capture?: { raw: string; from: 'quick' | 'composer' }
}

/** 来源分类：严格限制为五类枚举。 */
export function validOrigin(value: unknown): ManagerIssueOrigin {
  if (!isManagerIssueOrigin(value))
    return issueFail(ERR.invalidIssueField, managerIssueErrorText.invalidOrigin)
  return value
}

/** 现状：一行纯文本。 */
export function validSummary(value: unknown): string {
  const summary = text(value, 'summary')
  const length = Array.from(summary).length
  if (length > MANAGER_ISSUE_SUMMARY_LIMIT || /[\r\n]/.test(summary))
    issueFail(ERR.invalidIssueField, managerIssueErrorText.summaryTooLong(length), {
      toolReason: LITCH_TOOL_REASON.issueSummary,
    })
  return summary.trim()
}
export function validWait(value: unknown, at: number): ManagerIssueWait {
  const wait = fields(value)
  if (
    !['github', 'feishu', 'other'].includes(String(wait.on)) ||
    typeof wait.what !== 'string' ||
    !wait.what.trim() ||
    !Number.isSafeInteger(wait.checkAt) ||
    Object.keys(wait).some((key) => !['on', 'what', 'checkAt'].includes(key))
  )
    issueFail(ERR.invalidIssueField, managerIssueErrorText.waitIncomplete, {
      toolReason: LITCH_TOOL_REASON.issueWait,
    })
  return {
    on: wait.on as ManagerIssueWait['on'],
    what: Array.from(String(wait.what).trim()).slice(0, 500).join(''),
    checkAt: Number(wait.checkAt),
    at,
  }
}
/** related 证据链接里的 X-n 也算相关 issue。 */
export const linkedIssues = (given: Record<string, unknown>): ManagerIssueNumber[] =>
  Array.isArray(given.related)
    ? given.related.flatMap((one) =>
        isObject(one) && isManagerIssueNumber(one.target) ? [one.target] : [],
      )
    : []
export class ManagerIssueWrites {
  readonly owner: DeviceManagers
  constructor(owner: DeviceManagers) {
    this.owner = owner
  }
  private get store() {
    return this.owner.store
  }
  private get members() {
    return this.owner.issueMembers
  }
  private get events() {
    return this.owner.issueEvents
  }
  body(managerId: string, id: string): IssueBodyV2 | null {
    return isManagerIssueNumber(id) ? (this.store.issue(managerId, id) as IssueBodyV2 | null) : null
  }
  saveBody(managerId: string, body: IssueBodyV2, bump = true): void {
    this.store.saveIssue(managerId, body.id, body)
    if (!bump) return
    const meta = (this.store.issueMeta(managerId, body.id) as {
      revision?: number
      updatedAt?: number
    } | null) ?? { revision: 0 }
    this.store.saveIssueMeta(managerId, body.id, {
      ...meta,
      revision: Number(meta.revision ?? 0) + 1,
      updatedAt: managerNow(),
    })
  }
  /** X-n 列表；格式不对的给 5.2 的错误文本和候选。 */
  issueList(managerId: string, value: unknown, field: string): ManagerIssueNumber[] {
    if (value === undefined) return []
    if (!Array.isArray(value)) invalid(`${field} must be a list of X-n, such as ["X-12"].`, field)
    const bad = value.find((one) => !isManagerIssueNumber(one))
    if (bad !== undefined)
      issueFail(
        ERR.unknownIssue,
        managerIssueErrorText.notAnIssue(String(bad), this.candidates(managerId)),
      )
    return [...new Set(value as ManagerIssueNumber[])]
  }
  candidates(managerId: string) {
    return this.owner.issueIndex.recent(managerId, MANAGER_ISSUE_RECENT_CANDIDATES)
  }
  /** 已并入的 X-m 沿 mergedInto 改写到最终目标；不存在时报错并列候选。 */
  target(managerId: string, id: string): { id: ManagerIssueNumber; note?: string } {
    let current = this.body(managerId, id)
    if (!current)
      return issueFail(
        ERR.unknownIssue,
        managerIssueErrorText.notAnIssue(id, this.candidates(managerId)),
      )
    const seen = new Set<string>()
    while (current?.mergedInto && !seen.has(current.id)) {
      seen.add(current.id)
      const next = this.body(managerId, current.mergedInto)
      if (!next) break
      current = next
    }
    const final = current as IssueBodyV2
    return final.id === id
      ? { id: final.id }
      : {
          id: final.id,
          note: managerIssueNoteText.mergedRewrite(id as ManagerIssueNumber, final.id),
        }
  }
  /** 能挂新条目的 X-n：存在、未结束（已并入的自动改写）。 */
  openTarget(managerId: string, id: string): { id: ManagerIssueNumber; note?: string } {
    const found = this.target(managerId, id)
    const body = this.body(managerId, found.id) as IssueBodyV2
    if (body.outcome)
      issueFail(
        ERR.issueEnded,
        managerIssueErrorText.issueEnded(body.id, body.outcome, body.endedAt ?? body.updatedAt),
      )
    return found
  }
  /** 校验 issue/newIssue/noIssue/relatedIssues；line=true 时允许 noIssue。不写库。 */
  plan(managerId: string, given: Record<string, unknown>, line = false): OwnershipPlan {
    const related = [
      ...new Set([
        ...this.issueList(managerId, given.relatedIssues, 'relatedIssues'),
        ...linkedIssues(given),
      ]),
    ]
    for (const issue of related) this.target(managerId, issue)
    const has = (key: string) =>
      given[key] !== undefined && given[key] !== null && given[key] !== false
    const count = ['issue', 'newIssue', 'noIssue'].filter(has).length
    if (has('noIssue') && !line)
      issueFail(ERR.ownershipConflict, managerIssueErrorText.noIssueOnlyForLines)
    if (count > 1) issueFail(ERR.ownershipConflict, managerIssueErrorText.onlyOneOwnership(line))
    if (!count)
      issueFail(
        ERR.issueRequired,
        line
          ? managerIssueErrorText.lineIssueRequired(this.candidates(managerId))
          : managerIssueErrorText.issueRequired(this.candidates(managerId)),
      )
    if (has('noIssue')) {
      if (given.noIssue !== true) invalid('noIssue must be true.', 'noIssue')
      return { kind: 'none', related }
    }
    if (has('newIssue')) {
      const fresh = fields(given.newIssue)
      for (const key of Object.keys(fresh))
        if (key !== 'title' && key !== 'summary' && key !== 'origin')
          invalid(`Unknown field: newIssue.${key}.`)
      return {
        kind: 'new',
        title: text(fresh.title, 'newIssue.title').trim(),
        ...(fresh.summary !== undefined ? { summary: validSummary(fresh.summary) } : {}),
        ...(fresh.origin !== undefined ? { origin: validOrigin(fresh.origin) } : {}),
        related,
      }
    }
    if (!isManagerIssueNumber(given.issue))
      return issueFail(
        ERR.unknownIssue,
        managerIssueErrorText.notAnIssue(String(given.issue), this.candidates(managerId)),
      )
    const found = this.openTarget(managerId, given.issue)
    return { kind: 'issue', issue: found.id, ...(found.note ? { note: found.note } : {}), related }
  }
  /** 按计划落归属（事务内）：newIssue 当场新建；返回归属与附注。 */
  apply(
    managerId: string,
    objectId: ManagerIssueMemberId,
    plan: OwnershipPlan,
    actor: IssueActor,
  ): { issue: ManagerIssueNumber | 'none'; note?: string } {
    const owner =
      plan.kind === 'none'
        ? 'none'
        : plan.kind === 'issue'
          ? plan.issue
          : this.create(
              managerId,
              {
                title: plan.title,
                ...(plan.summary !== undefined ? { summary: plan.summary } : {}),
                ...(plan.origin !== undefined ? { origin: plan.origin } : {}),
                via: 'manager',
              },
              actor,
            )
    this.members.setOwner(managerId, objectId, owner, actor)
    if (plan.related.length) {
      const related = plan.related.map((one) => this.target(managerId, one).id)
      this.members.relate(managerId, objectId, related, [], actor)
    }
    if (owner !== 'none') this.triaged(managerId, owner, actor)
    this.owner.issueIndex.touch(managerId, [owner === 'none' ? null : owner, ...plan.related])
    return { issue: owner, ...(plan.kind === 'issue' && plan.note ? { note: plan.note } : {}) }
  }
  /** 新建 X-n（事务内）。 */
  create(managerId: string, input: NewIssueInput, actor: IssueActor): ManagerIssueNumber {
    const at = managerNow()
    const id = this.store.nextIssueId(managerId)
    const origin: ManagerIssueOrigin =
      input.origin ?? (input.via === 'capture' || actor === 'user' ? 'user' : 'manager')
    const body: IssueBodyV2 & Record<string, unknown> = {
      id,
      kind: 'ordinary',
      title: input.title,
      body: input.body ?? '',
      author: { kind: actor },
      origin,
      revision: 1,
      createdAt: at,
      updatedAt: at,
      followUp: { state: 'on', changedAt: at, changedBy: actor },
      discussion: { comments: [], questions: [], summary: null },
      relations: [],
      timeline: [],
      quick: {},
      unread: false,
      ...(input.wait ? { wait: input.wait } : {}),
      ...(input.capture ? { capture: { ...input.capture, at, triagedAt: null } } : {}),
    }
    this.store.saveIssue(managerId, id, body)
    this.store.recordIssue(managerId, id, actor, null, body, 'Issue created')
    this.events.append(managerId, id, null, 'created', actorOf(actor), {
      title: input.title,
      via: input.via,
      origin,
      ...(input.capture ? { from: input.capture.from } : {}),
    })
    if (input.summary !== undefined) this.setSummary(managerId, id, input.summary, actor, false)
    if (input.wait)
      this.events.append(managerId, id, null, 'wait', actorOf(actor), { wait: input.wait })
    const related = (input.relatedIssues ?? []).map((one) => this.target(managerId, one).id)
    if (related.length) this.relate(managerId, id, related, [], actor)
    this.owner.issueIndex.touch(managerId, [id])
    return id
  }
  setSummary(
    managerId: string,
    id: ManagerIssueNumber,
    summary: string,
    actor: IssueActor,
    bump = true,
  ): void {
    const body = this.body(managerId, id) as IssueBodyV2
    const seq = this.events.append(managerId, id, null, 'summary', actorOf(actor), {
      text: summary,
    })
    body.summary = { text: summary, at: managerNow(), seq }
    this.saveBody(managerId, body, bump)
  }
  /** 经理在快速记录之后动过它：置整理完成。 */
  triaged(managerId: string, id: ManagerIssueNumber, actor: IssueActor | 'question'): void {
    if (actor !== 'manager') return
    const body = this.body(managerId, id)
    if (!body?.capture || body.capture.triagedAt !== null) return
    body.capture = { ...body.capture, triagedAt: managerNow() }
    this.saveBody(managerId, body, false)
    this.owner.issueIndex.touch(managerId, [id])
  }
  /** 快速记录：首行作标题（超长截断，整行进正文），其余进正文。 */
  capture(managerId: string, raw: string, from: 'quick' | 'composer'): ManagerIssueNumber {
    const lines = raw.replace(/\r\n?/g, '\n').split('\n')
    const firstIndex = lines.findIndex((line) => line.trim())
    if (firstIndex < 0) invalid('text must be nonempty text.', 'text')
    const first = (lines[firstIndex] as string).trim()
    const chars = Array.from(first)
    const truncated = chars.length > MANAGER_ISSUE_CAPTURE_TITLE_LIMIT
    const rest = lines
      .slice(firstIndex + 1)
      .join('\n')
      .trim()
    const body = [truncated ? first : '', rest].filter(Boolean).join('\n\n')
    return this.create(
      managerId,
      {
        title: truncated
          ? `${chars.slice(0, MANAGER_ISSUE_CAPTURE_TITLE_LIMIT - 1).join('')}…`
          : first,
        body,
        origin: 'user',
        via: 'capture',
        capture: { raw, from },
      },
      'user',
    )
  }
  /** 与列表的 replyOwed 共用原帖回复门槛。 */
  owedReplies(managerId: string, id: string) {
    return new ExternalStore(this.store).resultReplies.owed(managerId, id)
  }
  /** 结束：拦归属的等你条目、在跑的线、未回原帖；连带放弃未完成的待办。 */
  close(
    managerId: string,
    id: string,
    outcome: ManagerIssueCloseOutcome,
    reason: string | undefined,
    noReply: string | undefined,
    actor: IssueActor,
  ): { droppedTodos: ManagerTodoId[]; note?: string } {
    if (outcome !== 'done' && outcome !== 'dropped') invalid('outcome must be done or dropped.')
    if (outcome === 'dropped' && !reason?.trim())
      invalid('reason is required when dropping an issue.')
    const body = this.body(managerId, id)
    if (!body)
      return issueFail(
        ERR.unknownIssue,
        managerIssueErrorText.notAnIssue(id, this.candidates(managerId)),
      )
    if (body.outcome)
      issueFail(
        ERR.issueEnded,
        managerIssueErrorText.issueEnded(body.id, body.outcome, body.endedAt ?? body.updatedAt),
      )
    const ctx = this.owner.issueIndex.context(managerId)
    const pending = this.owner.issueReads.ownedPending(ctx, body.id)
    if (pending.length)
      issueFail(ERR.issueHasPending, managerIssueErrorText.closePending(body.id, pending), {
        pending,
      })
    const running = [...ctx.lines().values()].find(
      (line) => line.issue === body.id && !line.archived && line.running,
    )
    if (running)
      issueFail(
        ERR.issueLineRunning,
        managerIssueErrorText.closeLineRunning(body.id, running.title),
      )
    const external = new ExternalStore(this.store)
    const owed = this.owedReplies(managerId, body.id).map(({ subject }) => ({
      subject,
      ref: githubIssueRef(subject.url, externalSubjectKey(subject).replace(/^github\//, '')),
    }))
    const waiver = noReply?.trim()
    if (owed.length && !waiver)
      issueFail(
        ERR.issueReplyOwed,
        managerIssueErrorText.closeReplyOwed(
          body.id,
          owed.map((one) => one.ref),
        ),
      )
    const at = managerNow()
    const droppedTodos: ManagerTodoId[] = []
    for (const member of this.members.membersOf(managerId, body.id))
      if (member.role === 'owner' && managerIssueMemberKind(member.objectId) === 'todo') {
        const todo = this.store.object(managerId, member.objectId) as unknown as Record<
          string,
          unknown
        > | null
        if (todo?.state !== 'open') continue
        const after = {
          ...todo,
          state: 'dropped',
          closedReason: 'issue 已结束',
          closedAt: at,
          updatedAt: at,
          revision: Number(todo.revision) + 1,
        }
        this.store.saveObject(managerId, after as never)
        this.store.record(managerId, member.objectId as never, actor, todo, after, 'Issue ended')
        droppedTodos.push(member.objectId as ManagerTodoId)
      }
    const stale = this.owner.issueIndex.row(managerId, body.id)?.summaryStale === 1
    body.outcome = outcome
    body.endedAt = at
    body.endedBy = actor
    body.endReason = reason?.trim() || null
    const noReplies = waiver
      ? owed.map(({ subject, ref }) => {
          external.resultReplies.waive(managerId, body.id, subject)
          external.appendAudit({
            at,
            managerId,
            issueId: body.id,
            subject: externalSubjectKey(subject),
            action: 'result_reply_waived',
            actorId: actor,
            reason: waiver,
          })
          return { ref, reason: waiver }
        })
      : []
    if (noReplies.length) body.noReply = [...(body.noReply ?? []), ...noReplies]
    if (body.capture && body.capture.triagedAt === null && actor === 'manager')
      body.capture = { ...body.capture, triagedAt: at }
    this.saveBody(managerId, body)
    this.store.recordIssue(
      managerId,
      body.id,
      actor,
      null,
      { outcome, reason, ...(noReplies.length ? { noReply: noReplies } : {}) },
      reason ?? 'Issue ended',
    )
    this.events.append(managerId, body.id, null, 'ended', actorOf(actor), {
      outcome,
      reason: body.endReason,
      droppedTodos,
      ...(noReplies.length ? { noReply: noReplies } : {}),
    })
    external.stopIssueDeliveries(managerId, body.id as ExternalIssueId, at, 'terminal_issue')
    external.resultReplies.finish(managerId, body.id)
    external.resultReplies.issueStatusChanged(managerId, body.id)
    this.owner.issueIndex.touch(managerId, [
      body.id,
      ...this.members.relatedIssues(managerId, body.id),
    ])
    const notes = [
      ...(stale ? [managerIssueNoteText.closeSummaryStale(body.id)] : []),
      ...(droppedTodos.length ? [managerIssueNoteText.todosDropped(droppedTodos)] : []),
    ]
    return { droppedTodos, ...(notes.length ? { note: notes.join(' ') } : {}) }
  }
  reopen(managerId: string, id: string, reason: string | undefined, actor: IssueActor): void {
    const body = this.body(managerId, id)
    if (!body)
      throw new ManagerError(
        ERR.unknownIssue,
        managerIssueErrorText.notAnIssue(id, this.candidates(managerId)),
      )
    if (!body.outcome) invalid(`${body.id} is not ended.`)
    const previousMergedInto = body.mergedInto
    delete body.outcome
    delete body.endedAt
    delete body.endedBy
    delete body.endReason
    delete body.mergedInto
    this.saveBody(managerId, body)
    this.store.recordIssue(
      managerId,
      body.id,
      actor,
      null,
      { reopened: true },
      reason ?? 'Issue reopened',
    )
    this.events.append(managerId, body.id, null, 'reopened', actorOf(actor), {
      reason: reason?.trim() || null,
    })
    const replies = new ExternalStore(this.store).resultReplies
    replies.issueStatusChanged(managerId, body.id)
    replies.reopen(managerId, body.id)
    this.owner.issueIndex.touch(managerId, [
      body.id,
      previousMergedInto,
      ...this.members.relatedIssues(managerId, body.id),
    ])
  }
  merge(
    managerId: string,
    from: string,
    into: string,
    why: string | undefined,
    actor: IssueActor,
  ): ManagerIssueNumber {
    const source = this.body(managerId, from)
    if (!source)
      return issueFail(
        ERR.unknownIssue,
        managerIssueErrorText.notAnIssue(from, this.candidates(managerId)),
      )
    const target = this.target(managerId, into)
    if (target.id === source.id)
      issueFail(ERR.invalidMerge, managerIssueErrorText.mergeSelf(source.id))
    const dest = this.body(managerId, target.id) as IssueBodyV2
    if (dest.outcome) issueFail(ERR.invalidMerge, managerIssueErrorText.mergeIntoEnded(dest.id))
    if (source.outcome)
      issueFail(
        ERR.issueEnded,
        managerIssueErrorText.issueEnded(
          source.id,
          source.outcome,
          source.endedAt ?? source.updatedAt,
        ),
      )
    const at = managerNow()
    const related = new Set([
      ...this.members.relatedIssues(managerId, source.id),
      ...this.members.relatedIssues(managerId, dest.id),
    ])
    this.owner.issueIndex.mergeParticipation(managerId, source.id, dest.id)
    this.members.merge(managerId, source.id, dest.id, actor)
    const db = this.store.db
    new ExternalStore(this.store).mergeIssueBindings(managerId, source.id, dest.id)
    db.prepare('UPDATE feishu_issue_threads SET issue_id=? WHERE manager_id=? AND issue_id=?').run(
      dest.id,
      managerId,
      source.id,
    )
    db.prepare(
      'UPDATE OR IGNORE issue_deliveries SET issue_id=? WHERE manager_id=? AND issue_id=?',
    ).run(dest.id, managerId, source.id)
    source.outcome = 'merged'
    source.mergedInto = dest.id
    source.endedAt = at
    source.endedBy = actor
    source.endReason = why?.trim() || null
    this.saveBody(managerId, source)
    this.store.recordIssue(
      managerId,
      source.id,
      actor,
      null,
      { mergedInto: dest.id },
      why ?? 'Merged',
    )
    this.events.append(managerId, dest.id, null, 'merged', actorOf(actor), {
      from: source.id,
      into: dest.id,
      title: source.title,
      body: Array.from(source.body ?? '')
        .slice(0, 2000)
        .join(''),
    })
    this.events.append(managerId, source.id, null, 'merged', actorOf(actor), {
      from: source.id,
      into: dest.id,
    })
    this.triaged(managerId, dest.id, actor)
    this.owner.issueIndex.touch(managerId, [source.id, dest.id, ...related])
    return dest.id
  }
  /** 讨论正文留在原条目；此处只写引用，并强制失效较早事件涉及的时间线。 */
  itemDiscussed(
    managerId: string,
    post: Pick<ManagerPost, 'id' | 'kind' | 'title'>,
    entryId: string,
    role: ManagerIssueEventBodies['item_discussed']['role'],
    actor: 'user' | 'manager' | 'question',
    at: number,
  ): void {
    const place = this.place(managerId, post.id)
    if (!isManagerIssueNumber(place)) return
    this.events.append(
      managerId,
      place,
      post.id,
      'item_discussed',
      { kind: actor },
      { id: post.id, kind: post.kind, title: post.title, entryId, role },
      at,
    )
    this.owner.issueIndex.touch(
      managerId,
      [place, ...this.members.related(managerId, post.id)],
      undefined,
      true,
    )
  }
  /** 对象现在的位置（线、卡按继承算）。 */
  place(managerId: string, object: string): ManagerIssuePlace {
    const kind = managerIssueMemberKind(object)
    const own = this.members.owner(managerId, object)
    if (own !== undefined) return own
    const ctx = this.owner.issueIndex.context(managerId)
    if (kind === 'line') {
      const line = ctx.lines().get(object.slice('thread:'.length))
      return line?.issue ?? null
    }
    if (kind === 'suggestion') {
      const proposal = this.owner.tree.store.proposal(object.slice(2))
      const line = proposal ? ctx.lines().get(proposal.threadId) : null
      return line?.issue ?? null
    }
    return null
  }
  /** 改归属：写成员行，新旧两个 issue 各记一条；线带着自己待开始的卡走。 */
  move(
    managerId: string,
    object: string,
    to: string,
    actor: IssueActor,
  ): { issue: ManagerIssueNumber | 'none'; note?: string; title: string; from: ManagerIssuePlace } {
    const kind = managerIssueMemberKind(object)
    if (!kind || kind === 'issue')
      invalid('object must be D-n, R-n, P-n, S-<proposal id>, I-n or thread:<threadId>.')
    const title = this.owner.issueReads.objectTitle(managerId, object)
    if (to === 'none' && kind !== 'line')
      issueFail(ERR.ownershipConflict, managerIssueErrorText.noIssueOnlyForLines)
    const target = to === 'none' ? null : this.openTarget(managerId, to)
    const dest: ManagerIssueNumber | 'none' = target ? target.id : 'none'
    const from = this.place(managerId, object)
    this.members.setOwner(managerId, object, dest, actor)
    const body = { object: object as never, title, from, to: dest }
    if (from && from !== 'none')
      this.events.append(
        managerId,
        from,
        object as ManagerIssueMemberId,
        'item_moved',
        actorOf(actor),
        body,
      )
    if (dest !== 'none')
      this.events.append(
        managerId,
        dest,
        object as ManagerIssueMemberId,
        'item_moved',
        actorOf(actor),
        body,
      )
    const touched: (string | null)[] = [
      from === 'none' ? null : from,
      dest === 'none' ? null : dest,
    ]
    if (kind === 'line') {
      // 线的待开始建议卡跟着线走：去掉它们自己的行，读时继承线
      const threadId = object.slice('thread:'.length)
      for (const proposal of this.owner.tree.store.pending(threadId))
        this.members.setOwner(managerId, `S-${proposal.id}`, null, actor)
    }
    if (dest !== 'none') this.triaged(managerId, dest, actor)
    touched.push(...this.members.related(managerId, object))
    this.owner.issueIndex.touch(managerId, touched)
    return { issue: dest, ...(target?.note ? { note: target.note } : {}), title, from }
  }
  relate(
    managerId: string,
    object: string,
    add: readonly ManagerIssueNumber[],
    remove: readonly ManagerIssueNumber[],
    actor: IssueActor,
  ): { added: ManagerIssueNumber[]; removed: ManagerIssueNumber[] } {
    const kind = managerIssueMemberKind(object)
    if (kind === 'todo') issueFail(ERR.invalidTodo, managerIssueErrorText.todoNotRelatable)
    if (!kind) invalid('object must be D-n, R-n, P-n, S-<proposal id>, thread:<threadId> or X-n.')
    const resolvedAdd = add.map((one) => this.target(managerId, one).id)
    const change = this.members.relate(managerId, object, resolvedAdd, remove, actor)
    if (!change.added.length && !change.removed.length) return change
    const place = kind === 'issue' ? (object as ManagerIssueNumber) : this.place(managerId, object)
    const body = { object: object as ManagerIssueMemberId, ...change }
    const issues = new Set<ManagerIssueNumber>([...change.added, ...change.removed])
    if (place && place !== 'none') issues.add(place)
    for (const issue of issues)
      this.events.append(
        managerId,
        issue,
        kind === 'issue' ? null : (object as ManagerIssueMemberId),
        'related_changed',
        actorOf(actor),
        body,
      )
    for (const issue of change.added) this.triaged(managerId, issue, actor)
    this.owner.issueIndex.touch(managerId, issues)
    return change
  }
  /** 线的待开始卡（经理自己提的另有行）归属；线开始时写。 */
  lineStarted(
    managerId: string,
    threadId: string,
    title: string,
    branch: string | null,
    plan: OwnershipPlan | null,
    actor: IssueActor,
  ): { issue: ManagerIssueNumber | 'none' | null; note?: string } {
    const object = managerThreadMemberId(threadId)
    const applied = plan ? this.apply(managerId, object, plan, actor) : null
    const issue = applied?.issue ?? this.place(managerId, object)
    if (issue && issue !== 'none' && !this.events.hasLineStarted(managerId, threadId))
      this.events.append(
        managerId,
        issue,
        object,
        'line_started',
        plan ? actorOf(actor) : { kind: 'device' },
        {
          threadId,
          title,
          branch,
        },
      )
    if (issue && issue !== 'none') this.owner.issueIndex.touch(managerId, [issue])
    return { issue, ...(applied?.note ? { note: applied.note } : {}) }
  }
  /** 线的回合结束带回报：记回报首行与“没验”条数；失败另记一条。 */
  lineReported(managerId: string, threadId: string, report: string, status: string): void {
    const ctx = this.owner.issueIndex.context(managerId)
    const line = ctx.lines().get(threadId)
    const issue = line?.issue
    if (!line || !issue || issue === 'none') return
    const object = managerThreadMemberId(threadId)
    const actor = { kind: 'line' as const, threadId, title: line.title }
    if (status === 'failed')
      this.events.append(managerId, issue, object, 'line_failed', actor, {
        threadId,
        title: line.title,
        error: report.trim()
          ? Array.from(report.trim().split(/\r?\n/)[0] ?? '')
              .slice(0, 160)
              .join('')
          : null,
      })
    else
      this.events.append(managerId, issue, object, 'line_reported', actor, {
        threadId,
        title: line.title,
        firstLine: Array.from(report.trim().split(/\r?\n/)[0] ?? '')
          .slice(0, 160)
          .join(''),
        unverified: report.split(/\r?\n/).filter((one) => /^(没验：|Unverified:)/.test(one)).length,
      })
    this.owner.issueIndex.touch(managerId, [issue], ctx)
  }
  lineArchived(managerId: string, threadId: string): void {
    const ctx = this.owner.issueIndex.context(managerId)
    const line = ctx.lines().get(threadId)
    const issue = line?.issue
    if (!line || !issue || issue === 'none') return
    this.events.append(
      managerId,
      issue,
      managerThreadMemberId(threadId),
      'line_archived',
      { kind: 'device' },
      {
        threadId,
        title: line.title,
      },
    )
    this.owner.issueIndex.touch(managerId, [issue], ctx)
  }
  /** 报告发布或改版：在归属 X-n 记 report_posted / report_edited。 */
  reportEvent(
    managerId: string,
    report: { id: string; title: string; revision: number },
    edited: boolean,
  ): void {
    const owner = this.members.owner(managerId, report.id)
    if (!owner || owner === 'none') return
    const id = report.id as `P-${number}`
    if (edited)
      this.events.append(
        managerId,
        owner,
        id,
        'report_edited',
        { kind: 'manager' },
        {
          id,
          title: report.title,
          revision: report.revision,
        },
      )
    else
      this.events.append(
        managerId,
        owner,
        id,
        'report_posted',
        { kind: 'manager' },
        { id, title: report.title },
      )
    this.owner.issueIndex.touch(managerId, [owner])
  }
  /** 经理新建决策、请你做之后：在归属 X-n 记 item_created。 */
  itemCreated(managerId: string, id: string, kind: 'decision' | 'request', title: string): void {
    const owner = this.members.owner(managerId, id)
    if (!owner || owner === 'none') return
    this.events.append(
      managerId,
      owner,
      id as ManagerIssueMemberId,
      'item_created',
      { kind: 'manager' },
      {
        id: id as never,
        kind,
        title,
      },
    )
    this.owner.issueIndex.touch(managerId, [owner])
  }
  /** 待办的归属 X-n；无归属给 null。 */
  todoIssue(managerId: string, id: string): ManagerIssueNumber | null {
    const owner = this.members.owner(managerId, id)
    return owner && owner !== 'none' ? owner : null
  }
  /** 待办加入或改了完成状态：记 todo_added / todo_closed（重开记成 todo_added）。 */
  todoEvent(
    managerId: string,
    issue: ManagerIssueNumber,
    todo: { id: string; title: string; state: 'open' | 'done' | 'dropped'; closedReason?: string },
  ): void {
    const id = todo.id as ManagerIssueMemberId
    if (todo.state === 'open')
      this.events.append(
        managerId,
        issue,
        id,
        'todo_added',
        { kind: 'manager' },
        {
          id: todo.id as never,
          title: todo.title,
        },
      )
    else
      this.events.append(
        managerId,
        issue,
        id,
        'todo_closed',
        { kind: 'manager' },
        {
          id: todo.id as never,
          title: todo.title,
          state: todo.state,
          reason: todo.closedReason ?? null,
        },
      )
    this.owner.issueIndex.touch(managerId, [issue])
  }
  /** 决策、请你做落库：从待处理变成结局时记 item_resolved；状态变了就重算归属与相关的 X-n。 */
  objectSaved(
    managerId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown>,
  ): void {
    const id = String(after.id)
    const kind = managerIssueMemberKind(id)
    if (kind !== 'decision' && kind !== 'request') return
    const status = (object: Record<string, unknown> | null) =>
      !object
        ? null
        : kind === 'request' &&
            object.status === 'replied' &&
            (object.response as { ignored?: boolean } | null)?.ignored
          ? 'ignored'
          : String(object.status)
    const was = status(before)
    const now = status(after)
    if (was === now) return
    const owner = this.members.owner(managerId, id)
    if (before && was === 'open' && now !== 'open' && owner && owner !== 'none') {
      const result = (
        now === 'replied' ||
        now === 'delivered' ||
        now === 'answered' ||
        now === 'ignored' ||
        now === 'withdrawn' ||
        now === 'expired' ||
        now === 'cancelled'
          ? now
          : null
      ) as import('../../protocol/src/manager-issue-v2.mjs').ManagerIssueItemResult | null
      if (result)
        this.events.append(
          managerId,
          owner,
          id as ManagerIssueMemberId,
          'item_resolved',
          { kind: ['withdrawn', 'expired', 'cancelled'].includes(result) ? 'manager' : 'user' },
          { id: id as never, kind, title: String(after.title), result },
        )
    }
    this.owner.issueIndex.touch(managerId, [
      owner === 'none' ? null : owner,
      ...this.members.related(managerId, id),
    ])
  }
  /** 建议卡变了：了结时在归属 issue 记一条结局（只记一次），重算归属与相关的 X-n。 */
  proposalsChanged(
    managerId: string,
    proposals: readonly import('../../protocol/src/session-tree.mjs').SessionProposal[],
  ): void {
    const ctx = this.owner.issueIndex.context(managerId)
    const touched: (string | null)[] = []
    for (const proposal of proposals) {
      if (proposal.offer) continue
      const id = `S-${proposal.id}`
      const issue = ctx.proposalIssue(proposal, this.members.owner(managerId, id))
      const result =
        proposal.status === 'started' || proposal.status === 'here'
          ? 'started'
          : proposal.status === 'dismissed' || proposal.status === 'withdrawn'
            ? 'dismissed'
            : proposal.status === 'expired'
              ? 'expired'
              : null
      if (
        result &&
        issue &&
        issue !== 'none' &&
        !this.store.db
          .prepare(
            "SELECT 1 FROM issue_events WHERE manager_id=? AND object_id=? AND kind='item_resolved' LIMIT 1",
          )
          .get(managerId, id)
      )
        this.events.append(
          managerId,
          issue,
          id as ManagerIssueMemberId,
          'item_resolved',
          { kind: result === 'expired' ? 'device' : 'user' },
          { id: id as never, kind: 'suggestion', title: proposal.title, result },
        )
      touched.push(issue === 'none' ? null : issue, ...this.members.related(managerId, id))
      // 卡开成的线跟卡走：卡有归属、线还没有自己的行时，记到线上
      if (proposal.status === 'started' && proposal.startedThreadId && issue) {
        const line = managerThreadMemberId(proposal.startedThreadId)
        if (this.members.owner(managerId, line) === undefined)
          this.members.setOwner(managerId, line, issue, 'user')
        this.lineStarted(managerId, proposal.startedThreadId, proposal.title, null, null, 'user')
      }
    }
    this.owner.issueIndex.touch(managerId, touched, ctx)
  }
}
