// 旁问由设备持有连接与记录，窗口关闭不丢问答；分叉不登记为工作线。
import { randomUUID } from 'node:crypto'
import type { Manager } from '../../protocol/src/manager.mjs'
import type { ManagerPost, ManagerPostId } from '../../protocol/src/manager-posts.mjs'
import {
  forwardedManagerQuestion,
  managerQuestionRules,
  managerQuestionToolAllowed,
  managerQuestionTools,
} from '../../protocol/src/manager-question.mjs'
import type { EngineLink } from './engine-link.mjs'
import type { DeviceManagers } from './manager.mjs'
import { managerNow, type QuestionState } from './manager-store.mjs'
import { fields, invalid, ManagerError } from './manager-validate.mjs'
import { sessionHistory, sessionTurn } from './session-history.mjs'
import { lastAnswer } from './session-tree.mjs'
import { isObject } from './wire.mjs'

function currentQuestion(state: QuestionState) {
  const entry = state.discussion.messages.at(-1)
  if (!entry) throw new Error('The background question is missing.')
  return entry
}

export function questionSnapshot(turns: Record<string, unknown>[]) {
  const running = turns.find((turn) => turn.status === 'inProgress')
  const completed = (running ? turns.slice(0, turns.indexOf(running)) : turns).at(-1)
  return {
    source: typeof completed?.id === 'string' ? completed.id : '',
    position: running
      ? { beforeTurnId: running.id }
      : completed
        ? { lastTurnId: completed.id }
        : {},
  }
}

export class ManagerQuestions {
  readonly owner: DeviceManagers
  private readonly links = new Map<string, Promise<EngineLink>>()
  private readonly jobs = new Map<string, Promise<void>>()
  private readonly restricted = new Map<string, string>()
  private readonly activeTurns = new Map<string, string>()
  private readonly releasing = new Set<string>()
  private readonly retired = new Set<string>()
  private closed = false

  constructor(owner: DeviceManagers) {
    this.owner = owner
    // 临时分叉不能跨设备进程恢复；问答原文留下，下次重新建分叉并附引文。
    for (const state of owner.store.questions()) {
      for (const id of state.threads) this.restricted.set(id, state.managerId)
      state.threadId = null
      for (const entry of state.discussion.messages)
        if (entry.status === 'running' && entry.mode !== 'manager') entry.status = 'failed'
      owner.store.saveQuestion(state)
    }
  }
  managerFor(threadId: string): string | undefined {
    return this.restricted.get(threadId)
  }
  busy(managerId: string): boolean {
    return [...this.jobs.keys()].some((key) => key.startsWith(`${managerId}/`))
  }
  async retire(managerId: string): Promise<void> {
    const manager = this.owner.store.manager(managerId)
    if (!manager) return
    for (const group of this.retirement(managerId, manager.harness))
      await this.retireOwned(group.harness, group.threadIds)
  }
  /** 提交前耐久记录归属；换绑后释放时绝不从新经理反推旧分叉的引擎。 */
  retirement(managerId: string, sourceHarness: string): { harness: string; threadIds: string[] }[] {
    const groups = new Map<string, string[]>()
    for (const state of this.owner.store.questions(managerId)) {
      state.threadHarnesses ??= {}
      for (const id of state.threads) {
        if (state.retiredThreads?.includes(id)) continue
        const harness = state.threadHarnesses[id] ?? sourceHarness
        state.threadHarnesses[id] = harness
        const ids = groups.get(harness) ?? []
        ids.push(id)
        groups.set(harness, ids)
      }
      this.owner.store.saveQuestion(state)
    }
    return [...groups].map(([harness, threadIds]) => ({ harness, threadIds }))
  }
  async retireOwned(harness: string, ids: string[]): Promise<void> {
    for (const id of ids) this.retired.add(id)
    if (!ids.length) return
    const link = await this.link({ harness })
    await Promise.all(ids.map((id) => this.disposeThread(id, link, true)))
    for (const state of this.owner.store.questions()) {
      const retired = ids.filter((id) => state.threads.includes(id))
      if (!retired.length) continue
      state.retiredThreads = [...new Set([...(state.retiredThreads ?? []), ...retired])]
      this.owner.store.saveQuestion(state)
    }
  }
  allowed(threadId: string, namespace: unknown, tool: unknown): boolean {
    return (
      !this.restricted.has(threadId) ||
      (this.active(threadId) && managerQuestionToolAllowed(namespace, tool))
    )
  }
  private active(threadId: string): boolean {
    const managerId = this.restricted.get(threadId)
    return (
      !!managerId &&
      !this.retired.has(threadId) &&
      this.owner.store.manager(managerId)?.status === 'active' &&
      this.owner.store.questions(managerId).some((state) => state.threadId === threadId)
    )
  }
  /** null 表示普通会话；空集合表示已失效的临时会话，绝不能回落成全设备读取。 */
  readableSessions(threadId: string): Set<string> | null {
    const managerId = this.restricted.get(threadId)
    if (!managerId) return null
    const result = new Set<string>()
    if (!this.active(threadId)) return result
    return this.ownedSessions(managerId)
  }
  ownedSessions(managerId: string): Set<string> {
    const result = new Set<string>()
    const manager = this.owner.manager(managerId)
    result.add(manager.threadId)
    const visit = (parent: string) => {
      for (const child of this.owner.tree.store.childrenOf(parent)) {
        // 嵌套的另一位经理及其子树有独立归属，不能因为仍有祖先关系而越界。
        if (result.has(child.threadId) || this.owner.store.forThread(child.threadId)) continue
        if (this.restricted.has(child.threadId)) continue
        result.add(child.threadId)
        visit(child.threadId)
      }
    }
    visit(manager.threadId)
    return result
  }
  validateWrite(threadId: string, tool: string, given: unknown): void {
    if (!['update', 'close', 'post_reply'].includes(tool)) return
    const managerId = this.restricted.get(threadId)
    const state = this.owner.store.questions(managerId).find((one) => one.threadId === threadId)
    const args = fields(given)
    if (
      !state ||
      this.retired.has(threadId) ||
      (tool !== 'post_reply' && args.kind !== 'decision') ||
      args.id !== state.decisionId
    )
      invalid('A temporary question may change only its own decision while its session is active.')
    if (tool === 'post_reply' && (args.text !== undefined || args.questionId !== undefined))
      invalid('Temporary conversations may only update the original post; return replies normally.')
    if (
      tool === 'update' &&
      Object.keys(fields(args.patch)).some(
        (key) => !['title', 'background', 'options', 'recommend'].includes(key),
      )
    )
      invalid('Temporary questions may update only title, background, options and recommend.')
    if (tool === 'close' && !['expired', 'withdrawn'].includes(String(args.status)))
      invalid('Temporary questions may only expire or withdraw their own decision.')
  }
  noteChange(threadId: string, result: unknown): void {
    const managerId = this.restricted.get(threadId)
    if (!managerId) return
    const manager = this.owner.manager(managerId)
    const object = fields(fields(result).post ?? fields(result).object)
    // 不调用 check/wake；未唤醒的普通备注在经理下一回合开始时带入。
    this.owner.tree.store.addNote(
      manager.threadId,
      {
        threadId,
        title: `Issue ${object.id} updated in a temporary question`,
        status: 'completed',
        excerpt: `The user’s temporary conversation changed ${object.id}. Read litch_manager.post_get for the current post and history. ${JSON.stringify(object)}`,
      },
      false,
    )
  }
  private async link(manager: Pick<Manager, 'harness'>): Promise<EngineLink> {
    let pending = this.links.get(manager.harness)
    if (!pending) {
      pending = this.owner.tree.host.openEngineLink(manager.harness)
      this.links.set(manager.harness, pending)
      pending.then(
        (link) => {
          link.onClose(() => {
            this.links.delete(manager.harness)
            if (this.closed) return
            for (const state of this.owner.store.questions()) {
              if (
                !state.threadId ||
                (state.threadHarnesses?.[state.threadId] ??
                  this.owner.store.manager(state.managerId)?.harness) !== manager.harness
              )
                continue
              state.threadId = null
              this.owner.store.saveQuestion(state)
            }
          })
        },
        () => this.links.delete(manager.harness),
      )
    }
    return pending
  }
  private decision(managerId: string, id: ManagerPostId): ManagerPost {
    this.owner.writer.active(managerId)
    return this.owner.posts.get(managerId, id)
  }
  async ask(managerId: string, id: ManagerPostId, revision: number, question: string) {
    if (this.owner.resets.held(this.owner.store.manager(managerId)?.threadId ?? ''))
      throw new ManagerError(
        'invalidManager',
        'Wait for the manager reset before asking a temporary question.',
      )
    const decision = this.decision(managerId, id)
    if (decision.revision !== revision)
      throw new ManagerError('invalidManager', 'The decision changed; read it before asking again.')
    const key = `${managerId}/${id}`
    if (
      this.jobs.has(key) ||
      this.owner.store
        .question(managerId, id)
        ?.discussion.messages.some((entry) => entry.status === 'running')
    )
      throw new ManagerError('invalidManager', 'A background answer is still running.')
    if (question.length > 20000)
      throw new ManagerError('invalidManager', 'The question is too long.')
    const state: QuestionState = this.owner.store.question(managerId, id) ?? {
      managerId,
      decisionId: id,
      threadId: null,
      threads: [],
      source: '',
      revision: 0,
      discussion: { messages: [], light: false, summary: null, forwarded: 0 },
    }
    state.discussion.messages.push({
      id: randomUUID(),
      mode: 'temporary',
      question,
      answer: null,
      status: 'running',
      refreshed: false,
      at: managerNow(),
    })
    state.discussion.summary = null
    this.owner.store.saveQuestion(state)
    const job = this.run(state, decision)
      .catch(async (error) => {
        const entry = currentQuestion(state)
        entry.status = 'failed'
        entry.answer = error instanceof Error ? error.message : String(error)
        const link = await this.links.get(this.owner.manager(managerId).harness)?.catch(() => null)
        if (link) await this.release(state, link)
        else state.threadId = null
        this.save(state)
      })
      .finally(() => {
        this.jobs.delete(key)
        this.releaseClosed(managerId)
      })
    this.jobs.set(key, job)
    this.owner.changed(managerId)
    return { discussion: state.discussion }
  }
  // 临时回合在等待引擎时，经理仍可能把用户的话归纳到同一条目。
  private saveCurrentQuestion(state: QuestionState): void {
    const saved = this.owner.store.question(state.managerId, state.decisionId)
    const entry = currentQuestion(state)
    const messages = saved?.discussion.messages ?? state.discussion.messages
    this.owner.store.saveQuestion({
      ...state,
      discussion: {
        ...state.discussion,
        messages: messages.map((msg) => (msg.id === entry.id ? entry : msg)),
      },
    })
  }
  private save(state: QuestionState, decision?: ManagerPost): void {
    if (this.closed) return
    this.owner.store.transaction(() => {
      this.saveCurrentQuestion(state)
      const entry = currentQuestion(state)
      if (decision) {
        this.owner.issueWrites.itemDiscussed(
          state.managerId,
          decision,
          entry.id,
          'question',
          'user',
          entry.at,
        )
        if (entry.answer?.trim())
          this.owner.issueWrites.itemDiscussed(
            state.managerId,
            decision,
            entry.id,
            'answer',
            'question',
            entry.answeredAt ?? entry.at,
          )
      }
      this.owner.store.record(
        state.managerId,
        state.decisionId,
        'device',
        null,
        { discussion: state.discussion },
        'Decision background conversation updated',
      )
    })
    this.owner.changed(state.managerId)
  }
  private async run(state: QuestionState, decision: ManagerPost): Promise<void> {
    const manager = this.owner.manager(state.managerId)
    const link = await this.link(manager)
    const features = isObject(link.runtime?.features) ? link.runtime.features : {}
    // 没有可强制的工具边界时拒绝，不能用提示词假装已限制会话访问。
    if (!link.native && features.managerQuestions !== true)
      throw new Error(
        'This harness cannot enforce scoped background questions. Ask the manager in chat.',
      )
    const thread = await sessionHistory(link, manager.threadId, true, 2)
    const turns = Array.isArray(thread.turns) ? thread.turns : []
    const snapshot = questionSnapshot(turns)
    const fork = link.native || features.ephemeralFork === true
    const previous = state.discussion.messages.slice(0, -1)
    const { discussion: _discussion, ...backgroundDecision } = decision
    const entry = currentQuestion(state)
    const replace =
      !state.threadId ||
      (fork && (state.revision !== decision.revision || state.source !== snapshot.source))
    let prompt = entry.question
    const assistant = manager.profile === 'assistant'
    if (replace) {
      entry.refreshed =
        previous.length > 0 &&
        (state.revision !== decision.revision || (fork && state.source !== snapshot.source))
      await this.release(state, link)
      const tools = managerQuestionTools(decision.id, manager.threadId, manager.profile)
      const rules = managerQuestionRules(decision.id, manager.threadId, manager.profile)
      const nativeConfig = link.native ? await this.nativeConfig(link, manager.cwd) : undefined
      const created = await link.request(fork ? 'thread/fork' : 'thread/start', {
        ...(fork ? { threadId: manager.threadId, ...snapshot.position } : { cwd: manager.cwd }),
        ...(manager.model ? { model: manager.model } : {}),
        ephemeral: true,
        excludeTurns: true,
        dynamicTools: tools,
        sandbox: 'read-only',
        approvalPolicy: 'never',
        ...(nativeConfig
          ? {
              config: nativeConfig,
              developerInstructions: rules,
            }
          : {}),
      })
      if (typeof created?.thread?.id !== 'string')
        throw new Error('No background session was created.')
      state.threadId = created.thread.id
      state.threads.push(created.thread.id)
      ;(state.threadHarnesses ??= {})[created.thread.id] = manager.harness
      this.restricted.set(created.thread.id, manager.id)
      state.source = snapshot.source
      state.revision = decision.revision
      state.discussion.light = !fork
      this.saveCurrentQuestion(state)
      prompt = [
        rules,
        assistant
          ? `主对话：${manager.threadId}`
          : fork
            ? ''
            : 'You have no inherited manager history. Use litch_sessions.read with the manager threadId above to retrieve it; say when the available snapshot is insufficient.',
        `${assistant ? '事项背景，仅供参考：' : 'Decision and board context (reference only):'}\n${JSON.stringify(
          {
            decision: backgroundDecision,
            situation: this.owner.store.situation(manager.id),
            objects: fork
              ? undefined
              : this.owner.store.objects(manager.id).map((object) => {
                  const { discussion: _history, ...fields } = object as unknown as ManagerPost
                  return fields
                }),
          },
        )}`,
        previous.length
          ? `${assistant ? '此前问答，仅供参考：' : 'Earlier questions and answers (quoted reference):'}\n${JSON.stringify(previous)}`
          : '',
        `${assistant ? '当前问题：' : 'Current question:'}\n${entry.question}`,
      ]
        .filter(Boolean)
        .join('\n\n')
    } else if (state.revision !== decision.revision) {
      entry.refreshed = true
      state.revision = decision.revision
      prompt = `${assistant ? '更新后的事项，仅供参考：' : 'Updated decision (reference only):'}\n${JSON.stringify(backgroundDecision)}\n\n${entry.question}`
      this.saveCurrentQuestion(state)
    }
    this.decision(state.managerId, state.decisionId)
    const threadId = state.threadId
    if (!threadId) throw new Error('The background session is no longer available. Try again.')
    entry.answer = await this.turn(link, threadId, prompt, manager.effort)
    if (JSON.stringify(state.discussion.messages).length > 12000) {
      state.discussion.summary = await this.turn(
        link,
        threadId,
        assistant
          ? '简要归纳本次问答，保留不确定之处，不代替用户决定或执行。'
          : 'Summarize this decision background Q&A in a few lines for the manager. Preserve uncertainty. Do not answer the decision or take action.',
        manager.effort,
      ).catch(() => null)
    }
    entry.status = 'completed'
    entry.answeredAt = managerNow()
    this.save(state, decision)
  }
  private async nativeConfig(link: EngineLink, cwd: string): Promise<Record<string, unknown>> {
    const read = await link.request('config/read', { cwd })
    const servers = isObject(read?.config?.mcp_servers) ? Object.keys(read.config.mcp_servers) : []
    return {
      'features.apps': false,
      'features.plugins': false,
      'features.hooks': false,
      'features.memories': false,
      'features.multi_agent': false,
      'features.image_generation': false,
      'features.request_permissions_tool': false,
      'features.shell_snapshot': false,
      'skills.include_instructions': false,
      web_search: 'disabled',
      mcp_servers: Object.fromEntries(servers.map((name) => [name, { enabled: false }])),
    }
  }
  private async turn(
    link: EngineLink,
    threadId: string,
    prompt: string,
    effort: string | null,
  ): Promise<string> {
    if (link.closed) throw new Error('Background connection closed. Try again.')
    return new Promise<string>((resolve, reject) => {
      let turnId: string | null = null
      let settled = false
      const done = (error: Error | null, answer = '') => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        unlisten()
        unclose()
        this.activeTurns.delete(threadId)
        error ? reject(error) : resolve(answer)
      }
      const unlisten = link.onNotification((method, params) => {
        if (method !== 'turn/completed' || params.threadId !== threadId) return
        const turn = params.turn
        if (turnId && turn?.id !== turnId) return
        if (turn?.status !== 'completed')
          return done(new Error('The background answer did not complete. Try again.'))
        const answer = lastAnswer(turn)
        if (answer !== null) done(null, answer)
        else
          void sessionTurn(link, threadId, turn.id).then(
            (found) => done(null, lastAnswer(found) ?? ''),
            (error) => done(error),
          )
      })
      const unclose = link.onClose(() =>
        done(new Error('Background connection closed. Try again.')),
      )
      const timer = setTimeout(() => {
        if (turnId) void link.request('turn/interrupt', { threadId, turnId }).catch(() => {})
        done(new Error('The background answer timed out. Try again.'))
      }, 180000)
      void link
        .request('turn/start', {
          threadId,
          input: [{ type: 'text', text: prompt }],
          ...(effort ? { effort } : {}),
          sandboxPolicy: { type: 'readOnly', networkAccess: false },
          approvalPolicy: 'never',
        })
        .then(
          (result) => {
            turnId = result?.turn?.id ?? null
            if (turnId && (this.closed || this.retired.has(threadId))) {
              void link.request('turn/interrupt', { threadId, turnId }).catch(() => {})
              done(new Error('The background session was closed.'))
              return
            }
            if (turnId && !settled) this.activeTurns.set(threadId, turnId)
          },
          (error) => done(error),
        )
    })
  }
  async release(state: QuestionState, link: EngineLink): Promise<void> {
    if (!state.threadId) return
    const id = state.threadId
    state.threadId = null
    const current = this.owner.store.question(state.managerId, state.decisionId)
    if (current?.threadId === id) {
      current.threadId = null
      this.owner.store.saveQuestion(current)
    }
    await this.disposeThread(id, link)
  }
  private async disposeThread(id: string, link: EngineLink, strict = false): Promise<void> {
    this.retired.add(id)
    const turnId = this.activeTurns.get(id)
    if (turnId) await link.request('turn/interrupt', { threadId: id, turnId }).catch(() => {})
    await link.request('thread/unsubscribe', { threadId: id }).catch((error) => {
      if (strict) throw error
    })
  }
  releaseClosed(managerId: string): void {
    const manager = this.owner.store.manager(managerId)
    if (!manager) return
    for (const state of this.owner.store.questions(managerId)) {
      const id = state.threadId
      if (
        !id ||
        this.releasing.has(id) ||
        (manager.status === 'active' && this.jobs.has(`${managerId}/${state.decisionId}`))
      )
        continue
      const decision = (() => {
        try {
          return this.owner.posts.get(managerId, state.decisionId)
        } catch {
          return null
        }
      })()
      if (manager.status === 'active' && decision?.revision === state.revision) continue
      this.releasing.add(id)
      state.threadId = null
      this.owner.store.saveQuestion(state)
      void this.link(manager)
        .then((link) => this.disposeThread(id, link))
        .catch((error) => {
          this.owner.tree.host.log(`释放旁问失败：${String(error)}`)
        })
        .finally(() => this.releasing.delete(id))
    }
  }
  forward(managerId: string, id: ManagerPostId): { queued: boolean } {
    const decision = this.decision(managerId, id)
    const state = this.owner.store.question(managerId, id)
    if (!state || state.discussion.messages.some((entry) => entry.status === 'running'))
      throw new ManagerError(
        'invalidManager',
        'Wait for a completed background conversation before forwarding.',
      )
    if (state.discussion.forwarded === state.discussion.messages.length) return { queued: false }
    this.owner.store.transaction(() => {
      this.owner.store.enqueue(
        managerId,
        this.owner.store.manager(managerId)?.profile === 'assistant'
          ? `请继续解答「${decision.title}」的相关问题。以下问答仅供参考，不代表用户确认或执行授权。\n${JSON.stringify(state.discussion.messages)}`
          : forwardedManagerQuestion(id, decision.title, state.discussion),
      )
      state.discussion.forwarded = state.discussion.messages.length
      this.owner.store.saveQuestion(state)
    })
    this.owner.changed(managerId)
    this.owner.kick(managerId)
    return { queued: true }
  }
  async close(): Promise<void> {
    this.closed = true
    for (const pending of this.links.values()) {
      const link = await pending.catch(() => null)
      if (!link) continue
      await Promise.allSettled(
        this.owner.store
          .questions()
          .filter((state) => this.owner.store.manager(state.managerId)?.harness === link.harness)
          .map((state) => this.release(state, link)),
      )
      link.close()
    }
    await Promise.allSettled(this.jobs.values())
  }
}
