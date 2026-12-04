// 看板对象的原子修改和状态流转；不接受模型写入运行事实。新建的决策、请你做和待办必须归属一个 X-n。

import {
  MANAGER_ANSWERS_TEXT,
  MANAGER_IGNORED_TEXT,
  MANAGER_TODO_NOTE,
} from '../../protocol/src/client-tools-manager.mjs'
import type { ExternalAnswerSource } from '../../protocol/src/external-sources.mjs'
import { isExternalAnswerSource } from '../../protocol/src/external-validation.mjs'
import type {
  ManagerActor,
  ManagerAnswersSubmitResponse,
  ManagerDecision,
  ManagerDecisionId,
  ManagerItem,
  ManagerItemId,
  ManagerObjectId,
  ManagerSubmittedAnswer,
} from '../../protocol/src/manager.mjs'
import {
  legacyItemStatus,
  MANAGER_ISSUE_V2_ERROR,
  MANAGER_TODO_TITLE_LIMIT,
  type ManagerTodo,
  managerIssueErrorText,
} from '../../protocol/src/manager-issue-v2.mjs'
import { formatSessionEvent } from '../../protocol/src/session-tree.mjs'
import type { ManagerIssueWrites, OwnershipPlan } from './manager-issue-writes.mjs'
import { addRelations } from './manager-relations.mjs'
import { isRequest, requestTool } from './manager-requests.mjs'
import {
  type BoardObject,
  type ManagerStore,
  managerNow,
  type StoredTodo,
} from './manager-store.mjs'
import { fields, invalid, ManagerError, text, validateTool } from './manager-validate.mjs'

export const isDecision = (object: BoardObject): object is ManagerDecision =>
  object.id.startsWith('D-')
export const isTodo = (object: BoardObject): object is StoredTodo => object.id.startsWith('I-')
/** 旧连接的 board.items：待办按旧事项形状投影，状态用 legacyItemStatus。 */
export const legacyBoardItem = (todo: StoredTodo): ManagerItem => ({
  id: todo.id as ManagerItemId,
  title: todo.title,
  status: legacyItemStatus(todo),
  owner: todo.owner,
  blockedBy: [],
  why: todo.closedReason ?? '',
  links: todo.links,
  basis: [],
  unverified: [],
  revision: todo.revision,
  checked: null,
  createdAt: todo.createdAt,
  updatedAt: todo.updatedAt,
})
export class ManagerBoardWriter {
  readonly store: ManagerStore
  /** 设备里接上：归属参数校验与落库。单独构造（只测存储时）不校验归属 */
  issues: ManagerIssueWrites | null = null
  /** 结束回合里允许写的经理（调用期间） */
  readonly finalizing = new Set<string>()
  readonly suggestionBelongs: (managerId: string, id: string) => boolean
  readonly belongs: (managerId: string, threadId: string) => boolean
  constructor(
    store: ManagerStore,
    belongs: (managerId: string, threadId: string) => boolean,
    suggestionBelongs: (managerId: string, id: string) => boolean = () => false,
  ) {
    this.store = store
    this.belongs = belongs
    this.suggestionBelongs = suggestionBelongs
  }
  active(managerId: string): void {
    const manager = this.store.manager(managerId)
    if (!manager) throw new ManagerError('unknownManager', 'This manager does not exist.')
    if (manager.status === 'ending' && this.finalizing.has(managerId)) return
    if (manager.status !== 'active')
      throw new ManagerError(
        'managerEnded',
        manager.status === 'ending'
          ? 'This manager is ending; only its finalization turn can write to the board.'
          : 'This manager has ended; its board is read-only.',
      )
  }
  object(managerId: string, id: unknown): BoardObject {
    const object = this.store.object(managerId, text(id, 'id'))
    if (!object)
      throw new ManagerError('unknownDecision', 'This object does not belong to this board.')
    return object
  }
  private validate(managerId: string, object: BoardObject): void {
    text(object.title, 'title')
    const reference = (id: string, prefix: string) => {
      if (!id.startsWith(prefix) || !this.store.object(managerId, id))
        invalid(`Unknown board reference: ${id}.`)
    }
    if (isDecision(object)) {
      const ids = new Set<string>()
      for (const option of object.options) {
        text(option.id, 'options.id')
        text(option.label, 'options.label')
        if (ids.has(option.id)) invalid('Option ids must be unique.')
        ids.add(option.id)
      }
      if (object.recommend !== null && !ids.has(object.recommend))
        invalid('recommend must refer to an existing option.')
      if (object.default.kind === 'option' && !ids.has(object.default.optionId))
        invalid('default must refer to an existing option.')
      // 已答复的选项是历史事实，不能被后续修改删掉。
      if (object.answer?.optionId && !ids.has(object.answer.optionId))
        invalid('The answered option cannot be removed.')
      for (const id of object.blocks) reference(id, 'I-')
    } else if (isTodo(object)) {
      if (object.owner.kind === 'line' && !this.belongs(managerId, object.owner.threadId))
        invalid('owner must be a line of this manager.')
    }
  }
  private save(
    managerId: string,
    before: BoardObject | null,
    after: BoardObject,
    by: ManagerActor,
    why: string,
  ): BoardObject {
    this.validate(managerId, after)
    this.store.saveObject(managerId, after)
    this.store.record(managerId, after.id, by, before, after, why)
    return after
  }
  private change(
    managerId: string,
    before: BoardObject,
    patch: object,
    by: ManagerActor,
    why: string,
  ): BoardObject {
    return this.save(
      managerId,
      before,
      { ...before, ...patch, revision: before.revision + 1, updatedAt: managerNow() },
      by,
      why,
    )
  }
  tool(
    managerId: string,
    tool: string,
    given: unknown,
    turnId?: string,
    actor: ManagerActor = 'manager',
    verifiedAnswerSource?: ExternalAnswerSource,
  ): unknown {
    const args = validateTool(tool, given)
    if (tool === 'get') {
      const found = this.object(managerId, args.id)
      const discussion = isDecision(found)
        ? this.store.question(managerId, found.id)?.discussion
        : undefined
      const object = discussion ? { ...found, discussion } : found
      return {
        object,
        changes: this.store.changes(managerId).filter((change) => change.objectId === object.id),
      }
    }
    const manager = this.store.manager(managerId)
    if (manager?.status === 'ending' && turnId && this.store.ending(managerId)?.turnId === turnId) {
      if (!['status', 'close', 'update', 'verify'].includes(tool))
        invalid('During finalization, only status, close, update and verify are available.')
      if (
        tool === 'update' &&
        args.kind === 'decision' &&
        Object.keys(fields(args.patch)).some((key) => key !== 'landed')
      )
        invalid('During finalization, decision updates may only record landed locations.')
    } else this.active(managerId)
    // 归属参数在写之前校验（缺 issue 时给候选）；单独构造的 writer 不接 issue
    const plan: OwnershipPlan | null =
      tool === 'add' && this.issues ? this.issues.plan(managerId, args) : null
    const owned = (id: string) =>
      plan && this.issues ? this.issues.apply(managerId, id as never, plan, 'manager') : null
    return this.store.transaction(() => {
      if (tool === 'status') {
        const situation = { text: text(args.text, 'text'), at: managerNow() }
        this.store.record(
          managerId,
          'status',
          'manager',
          this.store.situation(managerId),
          situation,
          'Situation updated',
        )
        this.store.saveSituation(managerId, situation)
        return { situation }
      }
      if ((tool === 'add' && args.kind === 'request') || String(args.id).startsWith('R-')) {
        const result = requestTool(this.store, managerId, tool, args, actor)
        if (tool !== 'add') return result
        addRelations(
          this.store,
          managerId,
          result.object.id,
          args,
          (threadId) => this.belongs(managerId, threadId),
          (id) => this.suggestionBelongs(managerId, id),
        )
        const owner = owned(result.object.id)
        this.issues?.itemCreated(managerId, result.object.id, 'request', result.object.title)
        return {
          ...result,
          ...(owner ? { issue: owner.issue } : {}),
          ...(owner?.note ? { note: owner.note } : {}),
        }
      }
      if (tool === 'add') {
        const at = managerNow()
        const object = {
          title: '',
          background: '',
          options: [],
          recommend: null,
          default: { kind: 'ask' },
          blocks: [],
          links: [],
          basis: [],
          landed: [],
          ...fields(args.decision),
          revision: 1,
          checked: null,
          createdAt: at,
          updatedAt: at,
          id: this.store.nextId(managerId, 'D') as ManagerDecisionId,
          status: 'open',
          answer: null,
          closed: null,
        } as ManagerDecision
        this.save(managerId, null, object, 'manager', 'Object added')
        addRelations(
          this.store,
          managerId,
          object.id,
          args,
          (threadId) => this.belongs(managerId, threadId),
          (id) => this.suggestionBelongs(managerId, id),
        )
        const owner = owned(object.id)
        this.issues?.itemCreated(managerId, object.id, 'decision', object.title)
        const notes = [
          owner?.note,
          object.basis.length === 0
            ? 'Decision basis is empty; use update to add the files, commits, branches or sessions it relies on.'
            : undefined,
        ].filter(Boolean)
        return {
          id: object.id,
          object,
          ...(owner ? { issue: owner.issue } : {}),
          ...(notes.length ? { note: notes.join(' ') } : {}),
        }
      }
      const before = this.object(managerId, args.id)
      if (args.kind && (args.kind === 'decision') !== isDecision(before))
        invalid('kind does not match the object id.')
      let patch: object
      let why: string
      let by: ManagerActor = actor
      switch (tool) {
        case 'update':
          patch = fields(args.patch)
          if (!Object.keys(patch).length) invalid('patch must not be empty.')
          why = text(args.why, 'why')
          break
        case 'verify':
          patch = { checked: { commit: args.commit, at: managerNow() } }
          why = text(args.why, 'why')
          break
        case 'close':
          why = text(args.reason, 'reason')
          if (isDecision(before) && before.status !== 'open')
            invalid('Only open decisions can be closed.')
          patch = {
            status: args.status,
            ...(isDecision(before) ? { closed: { reason: why, by, at: managerNow() } } : {}),
          }
          break
        case 'reply': {
          if (!isDecision(before) || before.revision !== args.revision)
            invalid('The decision changed; read get and use the current revision before replying.')
          const state = this.store.question(managerId, before.id)
          const pending =
            state?.discussion.messages.filter(
              (entry) => entry.mode === 'manager' && entry.status === 'running',
            ) ?? []
          if (!state || !pending.length) invalid('This decision has no pending manager questions.')
          const answer = text(args.text, 'text')
          for (const entry of pending) {
            entry.answeredAt = managerNow()
            entry.answer = answer
            entry.status = 'completed'
          }
          state.discussion.summary = null
          this.store.saveQuestion(state)
          patch = { discussion: state.discussion }
          why = 'Manager replied to user follow-up questions'
          break
        }
        case 'reopen':
          // 经理只能重开用户忽略的决策，理由必填并原样给用户看（变更的 why）
          if (!isDecision(before) || before.status !== 'ignored')
            invalid('Only decisions the user ignored can be reopened.')
          why = text(args.reason, 'reason')
          patch = { status: 'open', closed: null }
          break
        case 'answer': {
          if (!isDecision(before)) invalid('Only decisions can be answered.')
          if (before.status === 'ignored')
            invalid(
              'The user ignored this decision. Reopen it with litch_manager.reopen and a reason before recording an answer.',
            )
          const error = this.answerFailure(before, {
            decisionId: before.id,
            revision: before.revision,
            optionId: args.optionId as string | null,
            text: args.text as string,
          })
          if (error) invalid(error)
          by = 'user-conversation'
          why = verifiedAnswerSource
            ? 'Verified GitHub owner answer'
            : 'User answered in conversation'
          patch = {
            status: 'answered',
            closed: null,
            answer: {
              optionId: args.optionId,
              text: args.text,
              by,
              at: managerNow(),
              ...(verifiedAnswerSource ? { answerSource: verifiedAnswerSource } : {}),
            },
          }
          break
        }
        default:
          invalid(`Unknown write operation: ${tool}.`)
      }
      return { object: this.change(managerId, before, patch, by, why) }
    })
  }
  /** 经理待办：todo_add 必须归属一个 X-n；todo_update 改标题、负责者、链接或完成/放弃。 */
  todoTool(managerId: string, tool: string, given: unknown, turnId?: string): unknown {
    const args = validateTool(tool, given)
    const manager = this.store.manager(managerId)
    const finalizing =
      manager?.status === 'ending' && !!turnId && this.store.ending(managerId)?.turnId === turnId
    if (finalizing && tool === 'todo_add')
      invalid('During finalization, todos can only be updated.')
    if (!finalizing) this.active(managerId)
    const title = (value: unknown) => {
      const line = text(value, 'title').trim()
      const length = Array.from(line).length
      if (length > MANAGER_TODO_TITLE_LIMIT || /[\r\n]/.test(line))
        throw new ManagerError(
          MANAGER_ISSUE_V2_ERROR.invalidTodo,
          managerIssueErrorText.todoTitle(length),
        )
      return line
    }
    const owner = (value: unknown): ManagerTodo['owner'] => {
      const given = value === undefined ? { kind: 'manager' } : fields(value)
      if (given.kind === 'line') {
        const threadId = text(given.threadId, 'owner.threadId')
        if (!this.belongs(managerId, threadId)) invalid('owner must be a line of this manager.')
        return { kind: 'line', threadId }
      }
      return { kind: 'manager' }
    }
    if (tool === 'todo_add') {
      const plan = this.issues?.plan(managerId, args)
      return this.store.transaction(() => {
        const at = managerNow()
        const todo: StoredTodo = {
          id: this.store.nextId(managerId, 'I') as ManagerItemId,
          title: title(args.title),
          state: 'open',
          owner: owner(args.owner),
          links: (args.links as StoredTodo['links'] | undefined) ?? [],
          revision: 1,
          createdAt: at,
          updatedAt: at,
        }
        this.save(managerId, null, todo, 'manager', 'Todo added')
        const placed =
          plan && this.issues ? this.issues.apply(managerId, todo.id, plan, 'manager') : null
        if (placed && placed.issue !== 'none') this.issues?.todoEvent(managerId, placed.issue, todo)
        return {
          ...(placed ? { issue: placed.issue } : {}),
          note: [placed?.note, MANAGER_TODO_NOTE].filter(Boolean).join(' '),
          todo: { ...todo, issue: placed && placed.issue !== 'none' ? placed.issue : null },
        }
      })
    }
    if (tool !== 'todo_update') invalid(`Unknown todo tool: ${tool}.`)
    const before = this.object(managerId, args.id)
    if (!isTodo(before)) invalid('todo_update only edits todos (I-n).')
    if (before.revision !== args.revision)
      invalid('The todo changed; read issue_get and use its current revision.')
    const patch = fields(args.patch)
    if (!Object.keys(patch).length) invalid('patch must not be empty.')
    const state = patch.state as ManagerTodo['state'] | undefined
    const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : null
    if (state === 'dropped' && !reason)
      throw new ManagerError(
        MANAGER_ISSUE_V2_ERROR.invalidTodo,
        managerIssueErrorText.todoDropReason,
      )
    return this.store.transaction(() => {
      const at = managerNow()
      const after: StoredTodo = {
        ...before,
        ...(patch.title !== undefined ? { title: title(patch.title) } : {}),
        ...(patch.owner !== undefined ? { owner: owner(patch.owner) } : {}),
        ...(patch.links !== undefined ? { links: patch.links as StoredTodo['links'] } : {}),
        revision: before.revision + 1,
        updatedAt: at,
      }
      if (state !== undefined && state !== before.state) {
        after.state = state
        if (state === 'open') {
          delete after.closedAt
          delete after.closedReason
        } else {
          after.closedAt = at
          if (reason) after.closedReason = reason
          else delete after.closedReason
        }
      }
      this.save(managerId, before, after, 'manager', reason ?? 'Todo updated')
      const issue = this.issues?.todoIssue(managerId, after.id) ?? null
      if (issue && state !== undefined && state !== before.state)
        this.issues?.todoEvent(managerId, issue, after)
      return { todo: { ...after, issue } }
    })
  }
  /** 设备外部工具先独立复取评论、校验 owner；普通工具入参不能提交来源对象。 */
  answerFromExternal(
    managerId: string,
    answer: unknown,
    expectedRevision: number,
    source: ExternalAnswerSource,
    turnId: string,
  ): unknown {
    this.active(managerId)
    const args = validateTool('answer', answer)
    const decision = this.object(managerId, args.id)
    if (!isDecision(decision) || decision.revision !== expectedRevision)
      throw new ManagerError(
        'decisionConflict',
        'The decision changed; review the owner answer again.',
      )
    if (!isExternalAnswerSource(source)) invalid('Invalid verified owner answer source.')
    return this.tool(managerId, 'answer', args, turnId, 'manager', source)
  }
  private answerFailure(decision: ManagerDecision, answer: ManagerSubmittedAnswer): string | null {
    if (
      typeof answer.text !== 'string' ||
      (answer.optionId !== null && typeof answer.optionId !== 'string')
    )
      return 'Provide optionId (or null) and text.'
    if (
      answer.optionId !== null &&
      !decision.options.some((option) => option.id === answer.optionId)
    )
      return 'The chosen option does not exist.'
    if (answer.optionId === null && !answer.text.trim())
      return 'Choose an option or enter an answer.'
    return null
  }
  answers(managerId: string, given: unknown, enqueue = true): ManagerAnswersSubmitResponse {
    this.active(managerId)
    if (!Array.isArray(given) || !given.length) invalid('answers must be a nonempty array.')
    const answers = given.map((value) => fields(value))
    for (const answer of answers)
      if (!/^D-[1-9][0-9]*$/.test(text(answer.decisionId, 'decisionId')))
        invalid('Invalid decisionId.')
    const counts = new Map<string, number>()
    for (const answer of answers)
      counts.set(String(answer.decisionId), (counts.get(String(answer.decisionId)) ?? 0) + 1)
    const apply = () => {
      const result: ManagerAnswersSubmitResponse = { accepted: [], rejected: [], delivery: 'none' }
      for (const raw of answers) {
        const answer = raw as unknown as ManagerSubmittedAnswer
        const found = this.store.object(managerId, answer.decisionId)
        const decision = found && isDecision(found) ? found : null
        const discussion = this.store.question(managerId, answer.decisionId)?.discussion
        const asking = this.store
          .question(managerId, answer.decisionId)
          ?.discussion.messages.some(
            (entry) => entry.status === 'running' && entry.mode !== 'manager',
          )
        const code =
          asking || counts.get(answer.decisionId) !== 1
            ? 'invalidAnswer'
            : !decision
              ? 'unknownDecision'
              : !Number.isSafeInteger(answer.revision) || answer.revision < 1
                ? 'invalidAnswer'
                : answer.revision !== decision.revision
                  ? 'decisionConflict'
                  : this.answerFailure(decision, answer)
                    ? 'invalidAnswer'
                    : null
        if (code || !decision) {
          result.rejected.push({
            decisionId: answer.decisionId,
            code: code ?? 'unknownDecision',
            message: asking
              ? 'Wait for the background answer before submitting this decision.'
              : code === 'decisionConflict'
                ? 'The decision changed; read it and confirm again.'
                : code === 'unknownDecision'
                  ? 'Unknown decision.'
                  : 'Invalid or duplicate answer; choose an existing option or enter text.',
            decision,
          })
          continue
        }
        result.accepted.push(
          this.change(
            managerId,
            decision,
            {
              status: 'answered',
              closed: null,
              ...(discussion ? { discussion } : {}),
              answer: {
                optionId: answer.optionId,
                text: answer.text,
                by: 'user',
                at: managerNow(),
              },
            },
            'user',
            'Board answer submitted',
          ) as ManagerDecision,
        )
      }
      if (enqueue && result.accepted.length) {
        this.store.enqueue(
          managerId,
          formatSessionEvent({
            kind: 'manager-answers',
            notes: [],
            manager: {
              managerId,
              text: MANAGER_ANSWERS_TEXT,
              answers: result.accepted.map((decision) => ({
                decisionId: decision.id,
                title: decision.title,
                optionId: decision.answer?.optionId ?? null,
                optionLabel:
                  decision.options.find((option) => option.id === decision.answer?.optionId)
                    ?.label ?? null,
                text: decision.answer?.text ?? '',
                ...(decision.discussion ? { discussion: decision.discussion } : {}),
              })),
            },
          }),
        )
        result.delivery = 'queued'
      }
      return result
    }
    // 混合提交已持有事务；单独交答复仍由这里开启事务。
    return enqueue ? this.store.transaction(apply) : apply()
  }
  /** 用户忽略一条待定决策：记下理由，排一条不开回合的 manager-ignored 事件（见 Managers.drain） */
  ignore(
    managerId: string,
    id: ManagerObjectId,
    revision: unknown,
    reason: unknown,
  ): ManagerDecision {
    this.active(managerId)
    if (reason !== undefined && typeof reason !== 'string') invalid('reason must be a string.')
    const before = this.object(managerId, id)
    if (!isDecision(before)) throw new ManagerError('unknownDecision', 'Unknown decision.')
    if (before.status !== 'open')
      throw new ManagerError('decisionNotOpen', 'Only open decisions can be ignored.', {
        decision: before,
      })
    if (revision !== before.revision)
      throw new ManagerError('decisionConflict', 'The decision changed; read it and try again.', {
        decision: before,
      })
    const why = (reason ?? '').trim()
    return this.store.transaction(() => {
      const after = this.change(
        managerId,
        before,
        { status: 'ignored', closed: { reason: why, by: 'user', at: managerNow() } },
        'user',
        'Decision ignored',
      ) as ManagerDecision
      this.store.enqueue(
        managerId,
        formatSessionEvent({
          kind: 'manager-ignored',
          notes: [],
          manager: {
            managerId,
            text: MANAGER_IGNORED_TEXT,
            ignored: [{ decisionId: after.id, title: after.title, reason: why }],
          },
        }),
      )
      return after
    })
  }
  reopen(managerId: string, id: ManagerObjectId): ManagerDecision {
    this.active(managerId)
    const before = this.object(managerId, id)
    if (!isDecision(before) || !['expired', 'withdrawn', 'ignored'].includes(before.status))
      throw new ManagerError(
        'decisionNotClosed',
        'Only expired, withdrawn or ignored decisions can be reopened.',
      )
    return this.store.transaction(
      () =>
        this.change(
          managerId,
          before,
          { status: 'open', closed: null },
          'user',
          'Decision reopened',
        ) as ManagerDecision,
    )
  }
}
