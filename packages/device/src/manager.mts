import { execFile } from 'node:child_process'
// litchManager 的设备入口：建会话、读看板、投递持久事件，以及只向声明过的连接广播。
import { createHash, randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  CLIENT_TOOL_NAMESPACE,
  type ClientToolCallResponse,
  clientToolFailure,
  LITCH_TOOL_REASON,
} from '../../protocol/src/client-tools.mjs'
import { DINGTALK_TOOLS_NAMESPACE } from '../../protocol/src/client-tools-dingtalk.mjs'
import { FEISHU_TOOLS_NAMESPACE } from '../../protocol/src/client-tools-feishu.mjs'
import type { ManagerBoardListArguments } from '../../protocol/src/client-tools-manager.mjs'
import {
  assistantSettings,
  managerEndText,
  managerOpenText,
  managerRulesText,
} from '../../protocol/src/client-tools-manager.mjs'
import { MANAGER_CHAT_TOOL } from '../../protocol/src/client-tools-manager-chat.mjs'
import { ruledNamespaces } from '../../protocol/src/codex-developer-instructions.mjs'
import { EXTENSION } from '../../protocol/src/device.mjs'
import {
  MANAGER_BOARD_TRANSFER_METHOD,
  MANAGER_METHOD,
  MANAGER_NOTIFICATION,
  type Manager,
  type ManagerActivity,
  type ManagerBoard,
  type ManagerObjectId,
} from '../../protocol/src/manager.mjs'
import {
  DEFAULT_MANAGER_IDLE_COMPACT,
  idleCompactSupports,
} from '../../protocol/src/manager-idle-compact.mjs'
import { MANAGER_ISSUE_V2_METHOD } from '../../protocol/src/manager-issue-v2.mjs'
import { MANAGER_ISSUE_METHOD } from '../../protocol/src/manager-issues.mjs'
import { MANAGER_PAGING_METHOD } from '../../protocol/src/manager-paging.mjs'
import { MANAGER_POST_METHOD, type ManagerPostId } from '../../protocol/src/manager-posts.mjs'
import { AGY_MANAGER_TAKEOVER, RESUME_TOOLS_READ } from '../../protocol/src/resume-tools.mjs'
import {
  formatSessionEvent,
  parseSessionEvent,
  type SessionProposal,
} from '../../protocol/src/session-tree.mjs'
import { proposalSummary, shortObjectId } from '../../protocol/src/suggestion-summary.mjs'
import { AGY_MANAGED_SHELL_FIELD } from '../../shared/src/device-github-environment.mjs'
import type { DeviceToolCall } from './device-tools.mjs'
import { DEVICE_EXTERNAL_MANAGER_TOOLS } from './external/device-manager-tools.mjs'
import type { DeviceExternalService } from './external/device-service.mjs'
import { isDecision, isTodo, legacyBoardItem, ManagerBoardWriter } from './manager-board.mjs'
import { boardWriteReceipt } from './manager-board-receipt.mjs'
import {
  boardSuggestions,
  exportManagerBoard,
  importManagerBoard,
} from './manager-board-transfer.mjs'
import { validateManagerRuntime } from './manager-create-validation.mjs'
import { ManagerEndings } from './manager-ending.mjs'
import { submitManagerFeedback } from './manager-feedback.mjs'
import { ManagerIdleCompact } from './manager-idle-compact.mjs'
import { IssueEvents } from './manager-issue-events.mjs'
import { ManagerIssueIndex } from './manager-issue-index.mjs'
import { IssueMembers } from './manager-issue-members.mjs'
import { ManagerIssueReads } from './manager-issue-reads.mjs'
import { issueDeliveryHints, issueTool, legacyToolCall } from './manager-issue-tools.mjs'
import { ManagerIssueWrites } from './manager-issue-writes.mjs'
import { ManagerIssues } from './manager-issues.mjs'
import { ManagerLines } from './manager-lines.mjs'
import { ManagerPaging } from './manager-paging.mjs'
import { ManagerPosts } from './manager-posts.mjs'
import { ManagerQuestions } from './manager-questions.mjs'
import { projectedRelations } from './manager-relations.mjs'
import { isRequest } from './manager-requests.mjs'
import { ManagerResets } from './manager-reset.mjs'
import {
  externalManagerUpgrade,
  installedManagerBundle,
  managerBundle,
  managerFingerprint,
  managerRulesHaveExternalTools,
  managerTools,
  updateInstalledManagerRules,
} from './manager-rules.mjs'
import { ManagerStore, managerNow, openManagerDatabase } from './manager-store.mjs'
import { managerToolBoardList, managerToolSummary } from './manager-summary.mjs'
import {
  fields,
  invalidSetting,
  keys,
  ManagerError,
  text,
  validateCreate,
  validatePatch,
  validateTool,
} from './manager-validate.mjs'
import {
  readWorkbuddyModes,
  requireSupportedPermission,
  supportedPermissions,
  supportsAgyCapability,
  workbuddyApprovalMode,
} from './session-permissions.mjs'
import { rulesChanged, rulesResume } from './session-rules.mjs'
import type { SessionTree } from './session-tree.mjs'
import type { UnattendedRole } from './unattended.mjs'
import { DeviceError, isObject } from './wire.mjs'

/** 按实际接收连接过滤；分页摘要、直接应答和广播共用。 */
export function managerResetProjection(value: unknown, declared: boolean): unknown {
  if (declared || !isObject(value)) return value
  const result = { ...value }
  if (isObject(result.reset)) {
    const { operation: _operation, ...reset } = result.reset
    result.reset = reset
  }
  for (const key of ['manager', 'summary'])
    if (isObject(result[key])) result[key] = managerResetProjection(result[key], false)
  if (Array.isArray(result.managers))
    result.managers = result.managers.map((manager) => managerResetProjection(manager, false))
  return result
}

export interface ManagerFeishuHook {
  hasApp(managerId: string): boolean
  unattended(managerId: string): boolean
}

export class DeviceManagers {
  private readonly boardBackupDir: string
  readonly store: ManagerStore
  readonly lines: ManagerLines
  readonly endings: ManagerEndings
  readonly writer: ManagerBoardWriter
  readonly posts: ManagerPosts
  readonly issues: ManagerIssues
  readonly issueMembers: IssueMembers
  readonly issueEvents: IssueEvents
  readonly issueIndex: ManagerIssueIndex
  readonly issueWrites: ManagerIssueWrites
  readonly issueReads: ManagerIssueReads
  readonly idleCompact: ManagerIdleCompact
  readonly questions: ManagerQuestions
  readonly resets: ManagerResets
  readonly paging: ManagerPaging
  external: DeviceExternalService | null = null
  /** 飞书来源（feishu/service.mts）：哪些经理绑了应用、哪些会被飞书自己叫醒 */
  feishu: ManagerFeishuHook | null = null
  dingtalk: ManagerFeishuHook | null = null
  private readonly draining = new Map<string, Promise<void>>()
  /** 正在由 managers.update 原地热更空底座 agy 规则的 thread/resume 参数标记。 */
  private readonly ruleUpdates = new WeakSet<object>()
  /** 先持久入队，再留一个固定的小窗口合并连发卡片；不会因持续提卡无限延后。 */
  private readonly suggestionTimers = new Map<string, NodeJS.Timeout>()
  private readonly timer: NodeJS.Timeout
  private closed = false
  /** 关闭后排在 setImmediate 里的索引通知不再读库 */
  get isClosed(): boolean {
    return this.closed
  }
  updatingRules(value: unknown): boolean {
    return isObject(value) && this.ruleUpdates.has(value)
  }
  private readonly unlisten: () => void
  readonly tree: SessionTree
  readonly born: (harness: string, thread: Record<string, unknown>) => void
  constructor(
    tree: SessionTree,
    stateDir: string,
    born: (harness: string, thread: Record<string, unknown>) => void = () => {},
    idleCompactClock?: () => number,
  ) {
    this.tree = tree
    this.born = born
    this.store = new ManagerStore(openManagerDatabase(stateDir))
    this.boardBackupDir = join(stateDir, 'board-backups')
    this.lines = new ManagerLines(this.store, tree)
    this.endings = new ManagerEndings(this.store, tree, (id) => this.changed(id))
    this.writer = new ManagerBoardWriter(
      this.store,
      (managerId, threadId) =>
        this.lines.mark(threadId)?.managerId === managerId &&
        this.lines.mark(threadId)?.role === 'line',
      (managerId, id) => {
        const proposal = this.tree.store.proposal(id)
        return !!proposal && this.lines.mark(proposal.threadId)?.managerId === managerId
      },
    )
    this.posts = new ManagerPosts(this)
    this.questions = new ManagerQuestions(this)
    this.resets = new ManagerResets(this)
    this.paging = new ManagerPaging(this)
    this.issueMembers = new IssueMembers(this.store)
    this.issueEvents = new IssueEvents(this.store)
    this.issueIndex = new ManagerIssueIndex(this)
    this.issueWrites = new ManagerIssueWrites(this)
    this.writer.issues = this.issueWrites
    this.issueReads = new ManagerIssueReads(this)
    this.issues = new ManagerIssues(this)
    this.tree.turnEndChecks.register({
      name: 'chatRouting',
      collect: ({ threadId, turnId, userDriven }) => {
        const manager = userDriven && this.activeChatManager(threadId)
        if (!manager || manager.profile === 'assistant') return []
        return this.issues.chat.unrouted(threadId, turnId).map((message) => ({
          key: `chatRouting:${message.id}`,
          check: { name: 'chatRouting', messages: [message] },
        }))
      },
      sent: (threadId, findings) =>
        this.issues.chat.markReminded(
          threadId,
          findings.flatMap(({ check }) =>
            check.name === 'chatRouting' ? check.messages.map(({ id }) => id) : [],
          ),
        ),
    })
    this.store.onExternalIssueChanged = (managerId, id) => this.issueIndex.touch(managerId, [id])
    this.store.onIssueDelivered = (managerId, ids) => this.issueIndex.touch(managerId, ids)
    this.store.onObjectSaved = (managerId, before, after) =>
      this.issueWrites.objectSaved(
        managerId,
        before as unknown as Record<string, unknown> | null,
        after as unknown as Record<string, unknown>,
      )
    this.idleCompact = new ManagerIdleCompact(this, idleCompactClock)
    this.unlisten = tree.onTurnEnded((threadId) => {
      const manager = this.lines.managerFor(threadId)
      if (manager) {
        this.resets.tick(manager.id)
        this.changed(manager.id)
        this.kick(manager.id)
      }
    })
    this.timer = setInterval(() => {
      for (const manager of this.store.managers()) this.resets.tick(manager.id)
      for (const id of new Set([
        ...this.store.deliveries().map((event) => event.managerId),
        ...this.store
          .managers()
          .filter((manager) => manager.status === 'ending')
          .map((manager) => manager.id),
      ]))
        this.kick(id)
      this.idleCompact.tick()
    }, 1000)
    this.timer.unref()
    // 推导索引在启动、迁移后全量重建一次；迁移留下的一次性事件这时补上会话树里的未归类再投递
    for (const manager of this.store.managers()) {
      try {
        this.issueIndex.rebuild(manager.id)
        this.issues.finishMigration(manager.id)
      } catch (error) {
        this.tree.host.log(`经理 issue 索引重建失败：${String(error)}`)
      }
    }
    // 持久化的 waiting 不依赖客户端重订阅；构造完成即可续做。
    queueMicrotask(() => {
      if (this.closed) return
      for (const manager of this.store.managers()) this.resets.tick(manager.id)
    })
  }
  manager(id: string): Manager {
    const saved = this.store.manager(id)
    if (!saved) throw new ManagerError('unknownManager', 'This manager does not exist.')
    const { idleCompact, ...manager } = saved
    const board = this.board(id)
    const compact = idleCompactSupports(manager.harness)
      ? this.store.idleCompact(manager.threadId).last
      : undefined
    return {
      ...manager,
      idleCompact: idleCompact ?? DEFAULT_MANAGER_IDLE_COMPACT,
      ...(compact ? { idleCompactLast: compact } : {}),
      reset: this.resets.state(manager),
      historyThreadIds: this.store.history(id),
      pendingDecisions: board.decisions.filter((decision) => decision.status === 'open').length,
      pendingRequests: (board.requests ?? []).filter((request) => request.status === 'open').length,
      pendingReports:
        board.posts?.filter((post) => post.kind === 'report' && post.unread).length ?? 0,
      pendingSuggestions: (board.posts ?? []).filter(
        (post) => post.kind === 'suggestion' && post.fields.status === 'pending',
      ).length,
      runningLines: board.lines.filter((line) => line.running).length,
      latestActivity: board.activities[0] ?? null,
      updatedAt: Math.max(manager.updatedAt, board.activities[0]?.at ?? 0),
    }
  }
  board(id: string): ManagerBoard {
    if (!this.store.manager(id))
      throw new ManagerError('unknownManager', 'This manager does not exist.')
    const objects = this.store.objects(id)
    const changes = this.store.changes(id)
    const lines = this.lines.lines(id)
    const activities: ManagerActivity[] = changes.map((change) => ({
      id: change.id,
      source: {
        kind:
          change.by === 'manager'
            ? 'manager'
            : ['user', 'user-conversation'].includes(change.by)
              ? 'user'
              : 'system',
      },
      kind:
        change.objectId === 'manager'
          ? 'manager'
          : change.objectId === 'status'
            ? 'status'
            : change.objectId.startsWith('D-')
              ? 'decision'
              : change.objectId.startsWith('R-')
                ? 'request'
                : 'item',
      at: change.at,
      text: change.why,
      objectId:
        change.objectId === 'manager' || change.objectId === 'status' ? null : change.objectId,
      threadId: null,
      changeId: change.id,
    }))
    for (const line of lines)
      if (line.report)
        activities.push({
          id: `report:${line.threadId}:${this.store.report(line.threadId)?.turnId}`,
          kind: 'report',
          source: { kind: 'line', threadId: line.threadId, title: line.title },
          at: line.report.at,
          text: line.report.text,
          objectId: null,
          threadId: line.threadId,
          changeId: null,
        })
    activities.sort((a, b) => b.at - a.at)
    return {
      managerId: id,
      posts: this.posts.list(id, changes),
      relations: projectedRelations(this.store, id).filter(
        (r) => !r.from.target.startsWith('X-') && !r.to.target.startsWith('X-'),
      ),
      situation: this.store.situation(id),
      decisions: objects.filter(isDecision).map((decision) => {
        const state = this.store.question(id, decision.id)
        return state ? { ...decision, discussion: state.discussion } : decision
      }),
      // 旧连接看按旧事项形状投影的待办，新连接看 todos（投影层按声明去掉 todos）
      items: objects.filter(isTodo).map(legacyBoardItem),
      todos: objects
        .filter(isTodo)
        .map((todo) => this.issueReads.todo(id, todo.id) ?? { ...todo, issue: null }),
      requests: objects.filter(isRequest),
      lines,
      activities,
      changes,
    }
  }
  async boardTransfer(method: string, given: unknown): Promise<unknown> {
    const input = fields(given)
    const id = text(input.managerId, 'managerId')
    const manager = this.store.manager(id)
    if (!manager) throw new ManagerError('unknownManager', 'This manager does not exist.')
    if (method === MANAGER_BOARD_TRANSFER_METHOD.export) {
      keys(input, ['managerId'])
      const sourceDevice = hostname()
      return exportManagerBoard(
        this.store,
        id,
        boardSuggestions(this.store, this.tree.store, id, sourceDevice),
        sourceDevice,
      )
    }
    if (method !== MANAGER_BOARD_TRANSFER_METHOD.import)
      throw new ManagerError('methodNotFound', 'Unknown manager board transfer method.')
    keys(input, ['managerId', 'archive', 'preview', 'verifiedUnreferenced'])
    if (input.preview !== undefined && typeof input.preview !== 'boolean')
      throw new ManagerError('invalidManagerBoard', 'preview must be a boolean.')
    if (
      input.verifiedUnreferenced !== undefined &&
      (!Array.isArray(input.verifiedUnreferenced) ||
        !input.verifiedUnreferenced.every(
          (value) => typeof value === 'string' && /^[DIRPX]-[1-9]\d{0,8}$/.test(value),
        ))
    )
      throw new ManagerError(
        'invalidManagerBoard',
        'verifiedUnreferenced must contain only numbered board IDs.',
      )
    const options = {
      verifiedUnreferenced: (input.verifiedUnreferenced ?? []) as string[],
      backupDir: this.boardBackupDir,
      liveSuggestions: boardSuggestions(this.store, this.tree.store, id).map(
        (suggestion) => suggestion.id,
      ),
    }
    const preview = importManagerBoard(this.store, id, input.archive, { ...options, preview: true })
    if (input.preview || preview.alreadyImported) return preview
    {
      const threadId = manager.threadId
      const { thread } = await this.tree.read(threadId, false)
      const link = await this.tree.link(manager.harness)
      const queue = await link.request('thread/queue/list', { threadId })
      if (
        manager.status !== 'active' ||
        !isObject(thread.status) ||
        thread.status.type !== 'idle' ||
        !isObject(queue) ||
        !Array.isArray(queue.data) ||
        queue.data.length > 0 ||
        this.tree.occupiesSlot(threadId) ||
        this.tree.pendingRequests(threadId).length > 0 ||
        this.questions.busy(id) ||
        this.resets.held(threadId) ||
        this.store.manager(id)?.threadId !== threadId
      )
        throw new ManagerError(
          'managerBoardBusy',
          'Wait for the manager and its input queue to become idle.',
        )
    }
    const result = importManagerBoard(this.store, id, input.archive, {
      ...options,
      liveSuggestions: boardSuggestions(this.store, this.tree.store, id).map(
        (suggestion) => suggestion.id,
      ),
    })
    if (!result.alreadyImported) {
      // 导入和目标改号后由索引重建统一清理和刷新。
      this.issueIndex.rebuild(id)
      this.changed(id)
    }
    return result
  }
  changed(id: string): void {
    if (this.closed) return
    this.issues?.specialChanged(id)
    this.questions.releaseClosed(id)
    this.external?.managerChanged(id)
    this.tree.host.announce(
      MANAGER_NOTIFICATION.changed,
      { manager: this.manager(id) },
      EXTENSION.manager,
    )
    this.tree.host.announce(MANAGER_NOTIFICATION.boardChanged, { managerId: id }, EXTENSION.manager)
  }
  /** 会话事件里推导要的事实变了：线的回合起止、归档；经理回合起止与出错。 */
  private issueFacts(managerId: string, threadId: string, method: string): void {
    const manager = this.store.manager(managerId)
    if (!manager) return
    try {
      if (manager.threadId !== threadId) {
        if (method === 'thread/archived')
          this.store.atomic(() => this.issueWrites.lineArchived(managerId, threadId))
        // 线派出的子线继承归属；经理自己派的线在 start 里带着归属记，这里按 line_started 去重
        if (method === 'thread/started') {
          const line = this.lines.lines(managerId).find((one) => one.threadId === threadId)
          this.store.atomic(() =>
            this.issueWrites.lineStarted(
              managerId,
              threadId,
              line?.title ?? threadId,
              line?.branch ?? null,
              null,
              'manager',
            ),
          )
        }
        this.issueIndex.touchLine(managerId, threadId)
        return
      }
      // 经理回合结束：清掉本回合动过的记号
      if (method === 'turn/completed') {
        const touched = [...(this.issueIndex.touchedInTurn.get(managerId)?.keys() ?? [])]
        this.issueIndex.touchedInTurn.delete(managerId)
        this.issueIndex.touch(managerId, touched)
      }
      if (method === 'thread/status/changed' || method === 'turn/completed')
        this.issueIndex.touch(managerId, this.issueIndex.queuedIssues(managerId))
    } catch (error) {
      this.tree.host.log(`经理 issue 状态更新失败：${String(error)}`)
    }
  }
  decorate(thread: Record<string, unknown>): void {
    delete thread.litchManager
    if (typeof thread.id !== 'string') return
    const mark = this.lines.mark(thread.id)
    if (mark) thread.litchManager = mark
  }
  observe(method: string, params: Record<string, unknown>): void {
    if (this.closed) return
    if (
      ![
        'turn/started',
        'turn/completed',
        'thread/started',
        'thread/status/changed',
        'thread/name/updated',
        'thread/archived',
        'thread/unarchived',
      ].includes(method)
    )
      return
    this.lines.observe(method, params)
    const thread = isObject(params.thread) ? params.thread : null
    const threadId =
      typeof params.threadId === 'string'
        ? params.threadId
        : typeof thread?.id === 'string'
          ? thread.id
          : null
    if (!threadId) return
    const manager = this.lines.managerFor(threadId)
    if (!manager) return
    this.issueFacts(manager.id, threadId, method)
    if (method === 'turn/completed' && manager.threadId === threadId)
      this.resets.onTurnCompleted(manager.id, threadId, params.turn)
    const name =
      typeof params.threadName === 'string'
        ? params.threadName
        : typeof thread?.name === 'string'
          ? thread.name
          : null
    if (manager.threadId === threadId && name !== null && name !== manager.name) {
      this.store.transaction(() => {
        const after = { ...manager, name, updatedAt: managerNow() }
        this.store.saveManager(after)
        this.store.record(manager.id, 'manager', 'device', manager, after, 'Thread renamed')
      })
    }
    this.changed(manager.id)
  }
  report(threadId: string, turnId: string, report: string, status: string): void {
    if (this.closed) return
    const mark = this.lines.mark(threadId)
    if (mark?.role !== 'line') return
    this.store.atomic(() => {
      this.store.saveReport(threadId, { text: report, turnId, status, at: managerNow() })
      this.issueWrites.lineReported(mark.managerId, threadId, report, status)
    })
    this.changed(mark.managerId)
  }
  async call(
    method: string,
    given: unknown,
    declared: boolean,
    pagingDeclared = false,
    issuesDeclared = false,
    issueDiscussionsDeclared = false,
    resetTargetDeclared = false,
    issueWaitingDeclared = false,
    issueV2Declared = false,
  ): Promise<unknown> {
    const v2Required = () =>
      new DeviceError('extensionRequired', `${method} requires litchManagerIssueV2.`, {
        required: [EXTENSION.managerIssues, EXTENSION.managerIssueV2],
      })
    if ((Object.values(MANAGER_ISSUE_V2_METHOD) as string[]).includes(method)) {
      if (!issuesDeclared || !issueV2Declared) throw v2Required()
      return this.issues.call(method, given)
    }
    if ((Object.values(MANAGER_ISSUE_METHOD) as string[]).includes(method)) {
      const v2Params = fields(given ?? {})
      const v2Patch = method === MANAGER_ISSUE_METHOD.update ? fields(v2Params.patch ?? {}) : {}
      if (
        !issueV2Declared &&
        (['issue', 'groupBy', 'summary', 'relatedIssues', 'wait'].some((key) => key in v2Params) ||
          ['summary', 'wait', 'ackFailure'].some((key) => key in v2Patch))
      )
        throw v2Required()
      if (!issuesDeclared)
        throw new DeviceError('extensionRequired', `${method} requires litchManagerIssues.`, {
          required: [EXTENSION.managerIssues],
        })
      const params = fields(given)
      if (
        !issueDiscussionsDeclared &&
        ('discussionsOnly' in params ||
          (method === MANAGER_ISSUE_METHOD.update && 'discussionOpened' in fields(params.patch)))
      )
        throw new DeviceError(
          'extensionRequired',
          `${method} requires litchManagerIssueDiscussions.`,
          {
            required: [EXTENSION.managerIssueDiscussions],
          },
        )
      if (
        !issueWaitingDeclared &&
        ('waiting' in params ||
          (method === MANAGER_ISSUE_METHOD.update && 'waitingOn' in fields(params.patch)))
      )
        throw new DeviceError('extensionRequired', `${method} requires litchManagerIssueWaiting.`, {
          required: [EXTENSION.managerIssueWaiting],
        })
      let result: unknown =
        method === MANAGER_ISSUE_METHOD.seen
          ? await this.issues.seen(given)
          : this.issues.call(method, given)
      // 只有声明新能力的连接能收到“下一步在谁”；其它字段照旧。
      if (!issueWaitingDeclared && result && typeof result === 'object') {
        type Issue = import('../../protocol/src/manager-issues.mjs').ManagerIssue
        type Page = import('../../protocol/src/manager-issues.mjs').ManagerIssuePage
        const plain = <T extends { waiting?: unknown }>(one: T): T => {
          const { waiting: _waiting, ...rest } = one
          return rest as T
        }
        const shaped = result as { issue?: Issue; page?: Page }
        if (shaped.issue) result = { ...shaped, issue: plain(shaped.issue) }
        else if (shaped.page)
          result = { ...shaped, page: { ...shaped.page, entries: shaped.page.entries.map(plain) } }
      }
      // 只有声明新能力的连接能收到开启标记；其它 issue 数据继续按原合同返回。
      if (!issueDiscussionsDeclared && result && typeof result === 'object' && 'issue' in result) {
        const issue = (
          result as { issue: import('../../protocol/src/manager-issues.mjs').ManagerIssue }
        ).issue
        const { opened: _opened, ...discussion } = issue.discussion
        return { ...result, issue: { ...issue, discussion } }
      }
      return result
    }
    if (!declared)
      throw new DeviceError(
        'extensionRequired',
        `${method} requires litchManager. Declare it in capabilities.litchExtensions.`,
        { method, required: [EXTENSION.manager] },
      )
    if (method === MANAGER_METHOD.create) return this.create(given)
    if ((Object.values(MANAGER_PAGING_METHOD) as string[]).includes(method)) {
      if (!pagingDeclared)
        throw new DeviceError('extensionRequired', `${method} requires litchManagerPaging.`, {
          method,
          required: [EXTENSION.managerPaging],
        })
      const paged = fields(given ?? {})
      if (!issueV2Declared && ('issue' in paged || 'groupBy' in paged)) throw v2Required()
      return this.paging.call(method, given, issueV2Declared)
    }
    const params = fields(given ?? {})
    if (
      !resetTargetDeclared &&
      (method === MANAGER_METHOD.resetPreview ||
        method === MANAGER_METHOD.resetRetryHandover ||
        method === MANAGER_METHOD.resetDismissHandover ||
        ['target', 'expectedThreadId', 'expectedSettingsHash', 'requestId'].some(
          (key) => key in params,
        ))
    )
      throw new DeviceError('extensionRequired', `${method} requires litchManagerResetTarget.`, {
        required: [EXTENSION.manager, EXTENSION.managerResetTarget],
      })
    if (method === MANAGER_METHOD.list) {
      keys(params, [])
      await Promise.all(this.store.managers().map((manager) => this.lines.refresh(manager.id)))
      return { managers: this.store.managers().map((manager) => this.manager(manager.id)) }
    }
    // 标准的“方法不存在”：客户端据此提示设备服务比应用旧，不当成参数错误或经理不存在
    if (!(Object.values(MANAGER_METHOD) as string[]).includes(method))
      throw new ManagerError('methodNotFound', `Unknown manager method: ${method}.`)
    const id = text(params.managerId, 'managerId')
    // 路由这里只校验身份。构造完整经理摘要会额外读取一次整板及历史。
    if (!this.store.manager(id))
      throw new ManagerError('unknownManager', 'This manager does not exist.')
    switch (method) {
      case MANAGER_METHOD.reset: {
        keys(params, [
          'managerId',
          'boardOnly',
          'target',
          'expectedThreadId',
          'expectedSettingsHash',
          'requestId',
        ])
        const record = await this.resets.requestTarget(params)
        const manager = this.manager(id)
        return {
          manager,
          ...(record?.operation
            ? {
                operation: {
                  ...record.operation,
                  committed: !!record.committed || record.operation.committed,
                },
              }
            : {}),
        }
      }
      case MANAGER_METHOD.resetPreview:
        keys(params, ['managerId', 'target'])
        return this.resets.preview(id, params.target)
      case MANAGER_METHOD.resetCancel:
        keys(params, ['managerId'])
        this.resets.cancel(id)
        return { manager: this.manager(id) }
      case MANAGER_METHOD.resetRetryHandover:
        keys(params, ['managerId'])
        await this.resets.retryHandover(id)
        return { manager: this.manager(id) }
      case MANAGER_METHOD.resetDismissHandover:
        keys(params, ['managerId'])
        this.resets.dismissHandover(id)
        return { manager: this.manager(id) }
      case MANAGER_POST_METHOD.question: {
        keys(params, ['managerId', 'id', 'revision', 'question', 'mode'])
        const postId = text(params.id, 'id') as ManagerPostId
        const revision = typeof params.revision === 'number' ? params.revision : NaN
        const question = text(params.question, 'question')
        if (params.mode === 'manager') return this.posts.ask(id, postId, revision, question)
        if (params.mode !== 'temporary')
          throw new ManagerError('invalidManager', 'Invalid question mode.')
        await this.questions.ask(id, postId, revision, question)
        return { post: this.posts.get(id, postId) }
      }
      case MANAGER_POST_METHOD.reference: {
        keys(params, ['managerId', 'reference'])
        const reference = text(params.reference, 'reference')
        const cwd = this.store.manager(id)?.cwd
        const run = promisify(execFile)
        const options = {
          cwd,
          encoding: 'utf8' as const,
          timeout: 15000,
          maxBuffer: 2 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
        }
        const resolved = await run(
          'git',
          ['rev-parse', '--verify', '--end-of-options', `${reference}^{commit}`],
          options,
        )
        const sha = resolved.stdout.trim()
        if (!/^[0-9a-f]{40,64}$/.test(sha))
          throw new ManagerError('invalidManager', 'Invalid repository reference.')
        const shown = await run(
          'git',
          [
            '--no-pager',
            'show',
            '--no-ext-diff',
            '--no-textconv',
            '--format=fuller',
            '--stat',
            '--patch',
            sha,
            '--',
          ],
          options,
        )
        return { text: shown.stdout }
      }
      case MANAGER_POST_METHOD.forward:
        keys(params, ['managerId', 'id'])
        return this.questions.forward(id, text(params.id, 'id') as ManagerPostId)
      case MANAGER_POST_METHOD.read:
        keys(params, ['managerId', 'id', 'revision'])
        return this.posts.read(id, text(params.id, 'id'), Number(params.revision))
      case MANAGER_METHOD.questionAsk:
        keys(params, ['managerId', 'decisionId', 'revision', 'question'])
        return this.questions.ask(
          id,
          text(params.decisionId, 'decisionId') as `D-${number}`,
          typeof params.revision === 'number' ? params.revision : Number.NaN,
          text(params.question, 'question'),
        )
      case MANAGER_METHOD.questionForward:
        keys(params, ['managerId', 'decisionId'])
        return this.questions.forward(id, text(params.decisionId, 'decisionId') as `D-${number}`)
      case MANAGER_METHOD.boardRead:
        keys(params, ['managerId'])
        await this.lines.refresh(id)
        return { board: this.board(id) }
      case MANAGER_METHOD.update: {
        if (this.resets.held(this.store.manager(id)?.threadId ?? ''))
          throw new ManagerError(
            'invalidManager',
            'Wait for the manager reset to finish before changing settings.',
          )
        this.writer.active(id)
        const { managerId: _id, ...givenPatch } = params
        const patch = validatePatch(givenPatch)
        if (
          patch.dispatch?.harness &&
          !this.tree.host.harnesses().some((source) => source.id === patch.dispatch?.harness)
        )
          invalidSetting({
            field: 'dispatch.harness',
            reason: 'unavailableHarness',
            message: 'The default line harness is not configured.',
          })
        const before = this.store.manager(id) as Manager
        if (
          patch.dispatch?.litchAgyAccountId &&
          (patch.dispatch.harness ?? before.harness) !== 'agy'
        )
          invalidSetting({
            field: 'dispatch.litchAgyAccountId',
            reason: 'choice',
            message: 'The default line account requires the Antigravity harness.',
          })
        const after = { ...before, ...patch, updatedAt: managerNow() }
        const agyOverlay = this.resets.isAgyOverlay(before)
        const promptChanged = rulesChanged(before, after)
        let updatedAgyTools: unknown[] | null = null
        if (agyOverlay && promptChanged) {
          // 空底座 agy 经理改自定义规则/范围：仅原地热更 TurnOverlay，不改动已安装的工具集合。
          const installed = this.tree.store.tools(after.threadId)
          const baseTools = installed && installed.length ? installed : this.bundle(after, false)
          const nextTools = updateInstalledManagerRules(
            baseTools,
            after,
            this.tree.host.taskCards(after.harness),
          )
          const link = await this.tree.link(after.harness)
          const resumeParams = rulesResume(after.threadId, nextTools)
          this.ruleUpdates.add(resumeParams)
          try {
            await link.request('thread/resume', resumeParams)
          } finally {
            this.ruleUpdates.delete(resumeParams)
          }
          updatedAgyTools = nextTools
        }
        this.store.transaction(() => {
          this.store.saveManager(after)
          this.store.record(id, 'manager', 'user', before, after, 'Manager settings updated')
          // agy 存量旧会话的追加系统提示随底座持久化；空底座会话已直接热更 TurnOverlay，均不另发规则事件。
          if (after.harness !== 'agy' && promptChanged)
            this.store.enqueue(
              id,
              formatSessionEvent(
                {
                  kind: 'manager-rules',
                  notes: [],
                  manager: {
                    managerId: id,
                    text:
                      after.profile === 'assistant'
                        ? `以下设定替换原服务范围和自定义要求，未填写的旧设定不再生效。\n${assistantSettings(after.scope, after.rules)}`
                        : managerRulesText(after.scope, after.rules),
                  },
                },
                undefined,
                after.profile,
              ),
            )
        })
        if (updatedAgyTools) {
          this.tree.store.setTools(after.threadId, updatedAgyTools)
          const resetRecord = this.store.reset(id)
          if (resetRecord) {
            const expected = this.bundle(after, false)
            const matched = installedManagerBundle(expected, updatedAgyTools)
            if (matched.every((entry) => entry !== null)) {
              const fp = managerFingerprint(matched)
              if (fp === managerFingerprint(expected))
                this.store.saveReset({ ...resetRecord, applied: fp })
            }
          }
        }
        if (after.harness !== 'agy' && Object.keys(patch).some((field) => field !== 'idleCompact'))
          this.rememberRules(after)
        this.kick(id)
        if (patch.idleCompact) this.idleCompact.tick(id)
        if (patch.name !== undefined) {
          const link = await this.tree.link(after.harness)
          await link
            .request('thread/name/set', { threadId: after.threadId, name: after.name })
            .catch((error) =>
              this.tree.host.log(`经理名称已保存，引擎名称同步失败：${String(error)}`),
            )
        }
        this.changed(id)
        return { manager: this.manager(id) }
      }
      case MANAGER_METHOD.end: {
        if (this.resets.held(this.store.manager(id)?.threadId ?? ''))
          throw new ManagerError(
            'invalidManager',
            'Wait for the manager reset to finish before ending it.',
          )
        keys(params, ['managerId'])
        const before = this.store.manager(id) as Manager
        if (before.status === 'active') {
          this.store.transaction(() => {
            const after: Manager = {
              ...before,
              status: 'ending',
              endedAt: null,
              updatedAt: managerNow(),
            }
            this.store.saveManager(after)
            this.store.record(
              id,
              'manager',
              'user',
              before,
              after,
              'Manager finalization requested',
            )
            const message = formatSessionEvent(
              {
                kind: 'manager-end',
                notes: [],
                manager: {
                  managerId: id,
                  text:
                    before.profile === 'assistant'
                      ? '请简要汇报已完成的工作、未完成的事项和待确认内容，保存最终进度，不再创建事项或安排子任务。'
                      : managerEndText(before.template),
                },
              },
              undefined,
              before.profile,
            )
            const eventId = this.store.enqueue(id, message)
            this.store.beginEnding(id, eventId, message)
          })
          this.tree.turnEndChecks.discard(before.threadId)
          this.changed(id)
          this.kick(id)
        }
        return { manager: this.manager(id) }
      }
      case MANAGER_METHOD.feedbackSubmit: {
        keys(params, ['managerId', 'answers', 'questions', 'requests'])
        const result = submitManagerFeedback(
          this.writer,
          id,
          params.answers,
          params.questions,
          params.requests ?? [],
        )
        if (result.delivery === 'queued') {
          this.changed(id)
          this.kick(id)
        }
        return result
      }
      case MANAGER_METHOD.answersSubmit: {
        keys(params, ['managerId', 'answers'])
        const result = this.writer.answers(id, params.answers)
        if (result.accepted.length) {
          this.changed(id)
          this.kick(id)
        }
        return result
      }
      case MANAGER_METHOD.decisionIgnore: {
        keys(params, ['managerId', 'decisionId', 'revision', 'reason'])
        const decision = this.writer.ignore(
          id,
          text(params.decisionId, 'decisionId') as ManagerObjectId,
          params.revision,
          params.reason,
        )
        // 不唤醒：事件留在队列里，等经理有回合在跑或下一条开回合的事件（drain）
        this.changed(id)
        return { decision }
      }
      case MANAGER_METHOD.decisionReopen: {
        keys(params, ['managerId', 'decisionId'])
        const decision = this.writer.reopen(
          id,
          text(params.decisionId, 'decisionId') as ManagerObjectId,
        )
        this.changed(id)
        return { decision }
      }
      default:
        throw new ManagerError('methodNotFound', `Unknown manager method: ${method}.`)
    }
  }
  private async create(given: unknown): Promise<unknown> {
    const params = validateCreate(given)
    for (const [field, harness] of [
      ['harness', params.harness],
      ['dispatch.harness', params.dispatch.harness],
    ] as const)
      if (harness && !this.tree.host.harnesses().some((source) => source.id === harness))
        invalidSetting({
          field,
          reason: 'unavailableHarness',
          message: `Harness ${harness} is not configured.`,
        })
    const { firstTask, litchAgyAccountId: _account, ...settings } = params
    await validateManagerRuntime(this.tree, params)
    const manager: Manager = {
      ...settings,
      id: randomUUID(),
      threadId: '',
      status: 'active',
      createdAt: managerNow(),
      updatedAt: managerNow(),
      endedAt: null,
      pendingDecisions: 0,
      runningLines: 0,
      latestActivity: null,
    }
    const link = await this.tree.link(params.harness)
    const modes =
      params.profile === 'assistant' && params.harness === 'workbuddy'
        ? await readWorkbuddyModes(link)
        : null
    // 项目记忆只有内置沙箱档位，不能把记住的完全访问当成助手授权。
    let permission = params.permission
    if (modes) {
      permission ??= 'acp:mode:default'
      if (!modes.length || (permission !== ':danger-full-access' && !modes.includes(permission)))
        invalidSetting({
          field: 'permission',
          reason: 'unsupportedPermission',
          message: 'Choose an available WorkBuddy assistant approval mode.',
        })
    } else if (!permission) {
      const remembered = this.tree.host.workspaces.permissions.read(
        params.cwd,
        params.harness,
      ).permission
      if (remembered && supportedPermissions(link).includes(remembered)) permission = remembered
    }
    if (permission && !modes?.includes(permission)) {
      try {
        requireSupportedPermission(link, permission)
      } catch (error) {
        invalidSetting({
          field: 'permission',
          reason: 'unsupportedPermission',
          message: String(error),
        })
      }
      manager.permission = permission
    }
    const tools = this.bundle(manager, link.native)
    const created = await link.request('thread/start', {
      cwd: params.cwd,
      ...(params.harness === 'agy' ? { [AGY_MANAGED_SHELL_FIELD]: true } : {}),
      ...(params.litchAgyAccountId ? { litchAgyAccountId: params.litchAgyAccountId } : {}),
      ...(permission ? { permissions: permission } : {}),
      ...(params.model ? { model: params.model } : {}),
      ...(params.effort ? { config: { model_reasoning_effort: params.effort } } : {}),
      dynamicTools: tools,
    })
    const thread = isObject(created) && isObject(created.thread) ? created.thread : null
    if (typeof thread?.id !== 'string')
      throw new Error('The harness did not return a manager thread.')
    if (modes) {
      const actual = workbuddyApprovalMode(created)
      if (
        !actual ||
        !modes.includes(actual) ||
        (permission !== ':danger-full-access' && actual !== permission)
      ) {
        await link.request('thread/archive', { threadId: thread.id }).catch(() => {})
        invalidSetting({
          field: 'permission',
          reason: 'unsupportedPermission',
          message: 'WorkBuddy did not confirm the selected approval mode.',
        })
      }
      manager.permission = actual
    }
    manager.threadId = thread.id
    this.tree.host.index.see(
      { id: thread.id, updatedAt: thread.updatedAt, ephemeral: thread.ephemeral },
      params.harness,
    )
    this.tree.noteSubscribed(params.harness, thread.id)
    let agyOverlay = false
    if (
      params.harness === 'agy' &&
      (await supportsAgyCapability(link.runtime, AGY_MANAGER_TAKEOVER, (method, params) =>
        link.request(method, params),
      ))
    ) {
      const snapshot = await link
        .request(RESUME_TOOLS_READ, { threadId: thread.id })
        .catch(() => null)
      agyOverlay = isObject(snapshot) && snapshot.overlay === true
    }
    this.store.transaction(() => {
      this.store.saveManager(manager)
      this.store.saveReset({
        managerId: manager.id,
        oldThreadId: manager.threadId,
        phase: 'idle',
        applied: managerFingerprint(tools),
        ...(agyOverlay ? { agyOverlay: true } : {}),
      })
      this.store.record(manager.id, 'manager', 'user', null, manager, 'Manager created')
      if (firstTask.trim()) this.store.enqueue(manager.id, firstTask)
      else if (manager.profile !== 'assistant')
        this.store.enqueue(
          manager.id,
          formatSessionEvent({
            kind: 'manager-open',
            notes: [],
            manager: { managerId: manager.id, text: managerOpenText(manager.scope) },
          }),
        )
    })
    if (manager.name)
      await link
        .request('thread/name/set', { threadId: thread.id, name: manager.name })
        .catch((error) => this.tree.host.log(`经理起名失败：${String(error)}`))
    else if (link.native) this.born(manager.harness, thread)
    this.tree.host.threadStarted(params.harness, thread)
    this.changed(manager.id)
    this.kick(manager.id)
    return { manager: this.manager(manager.id), threadId: thread.id }
  }

  bundle(
    manager: Manager,
    native = manager.harness === 'codex',
    feishu = this.feishu?.hasApp(manager.id) === true,
    dingtalk = this.dingtalk?.hasApp(manager.id) === true,
  ) {
    return managerBundle(
      manager,
      native,
      this.tree.host.taskCards(manager.harness),
      this.external ? DEVICE_EXTERNAL_MANAGER_TOOLS : undefined,
      feishu,
      dingtalk,
    )
  }

  /**
   * 无人值守（unattended.mts）：会话是某位经理本身或它子树里的会话（工作线、工作线再派的，没脱离的那几层），
   * 这位经理还没结束，并且外部来源会自己唤醒它。不在任何经理树里、经理已结束、没有生效的来源都是 null
   */
  unattended(threadId: string): UnattendedRole | null {
    const { external, feishu, dingtalk } = this
    if (this.closed || (!external && !feishu && !dingtalk)) return null
    const mark = this.lines.mark(threadId)
    if (!mark) return null
    const manager = this.store.manager(mark.managerId)
    if (
      !manager ||
      manager.status === 'ended' ||
      !(
        external?.unattended(manager.id) ||
        feishu?.unattended(manager.id) ||
        dingtalk?.unattended(manager.id)
      )
    )
      return null
    return mark.role
  }

  externalReady(manager: Manager) {
    const record = this.store.reset(manager.id)
    const fingerprint = record?.applied ?? null
    const installed = this.tree.store.tools(manager.threadId)
    // GitHub 投递只看已装的那几组：绑了飞书但还没装上飞书工具，不挡 GitHub 的投递
    const feishu =
      this.feishu?.hasApp(manager.id) === true &&
      (installed ?? []).some((spec) => isObject(spec) && spec.name === FEISHU_TOOLS_NAMESPACE)
    return externalManagerUpgrade(
      manager,
      record && { threadId: record.committed?.manager.threadId ?? record.oldThreadId, fingerprint },
      this.bundle(
        manager,
        undefined,
        feishu,
        (installed ?? []).some((spec) => isObject(spec) && spec.name === DINGTALK_TOOLS_NAMESPACE),
      ),
      installed,
      this.resets.canRefresh(manager, record),
    )
  }

  private rememberRules(manager: Manager): void {
    const record = this.tree.store.instructions(manager.threadId)
    if (record) {
      // 设置更新没有重新安装工具；只替换已登记的经理规则，保留后台接续等其他命名空间。
      const recorded = record.namespaces.find(({ name }) => name === CLIENT_TOOL_NAMESPACE.manager)
      const hasExternal = managerRulesHaveExternalTools(recorded?.instructions)
      const updated = ruledNamespaces(
        managerTools(
          manager,
          this.tree.host.taskCards(manager.harness),
          hasExternal ? DEVICE_EXTERNAL_MANAGER_TOOLS : undefined,
        ),
      )
      this.tree.store.setInstructions(manager.threadId, {
        ...record,
        namespaces: record.namespaces.map(
          (namespace) => updated.find((one) => one.name === namespace.name) ?? namespace,
        ),
      })
    }
  }
  async tool(given: DeviceToolCall): Promise<ClientToolCallResponse> {
    let call = given
    try {
      const refusal = this.resets.refusal(call.threadId)
      if (refusal) throw new ManagerError('invalidManager', refusal)
      const questionManager = this.questions.managerFor(call.threadId)
      const manager = questionManager
        ? this.store.manager(questionManager)
        : this.store.forThread(call.threadId)
      if (!this.questions.allowed(call.threadId, call.namespace, call.tool))
        throw new ManagerError(
          'invalidManager',
          'This operation is not available in a temporary decision conversation.',
        )
      if (!manager || manager.harness !== call.harness)
        throw new ManagerError(
          'invalidManager',
          'litch_manager is available only in its owning manager session.',
        )
      let result: unknown
      // 旧会话的旧参数先拦下给改法；issue_update 的 status=resolved/closed 改走结束
      const legacy = legacyToolCall(call.tool, call.arguments)
      if (legacy) call = { ...call, tool: legacy.tool, arguments: legacy.args }
      if (this.external?.handles(call.tool, call.arguments)) {
        if (questionManager)
          throw new ManagerError(
            'invalidManager',
            'External tools require the owning manager thread.',
          )
        result = await this.external.managerTool(
          {
            managerId: manager.id,
            threadId: call.threadId,
            harness: call.harness,
            turnId: call.turnId,
          },
          call.tool,
          call.arguments,
        )
        if (call.tool === 'answer') this.changed(manager.id)
      } else if (
        call.tool === MANAGER_CHAT_TOOL.chatDistill ||
        call.tool === MANAGER_CHAT_TOOL.chatSkip ||
        call.tool === MANAGER_CHAT_TOOL.chatMessages
      ) {
        if (questionManager || manager.status !== 'active')
          throw new ManagerError(
            'invalidManager',
            'Chat tools require the active owning manager conversation.',
          )
        result = this.issues.chat.tool(manager.id, call)
        if (call.tool !== MANAGER_CHAT_TOOL.chatMessages) this.changed(manager.id)
      } else if (call.tool.startsWith('issue_')) {
        const args = validateTool(call.tool, call.arguments)
        if (questionManager) {
          const state = this.store.questions(manager.id).find((q) => q.threadId === call.threadId)
          if (call.tool !== 'issue_get' || !state || text(args.id, 'id') !== state.decisionId)
            throw new ManagerError(
              'invalidManager',
              'Temporary conversations may only read their current issue.',
            )
        }
        result = issueTool(
          this,
          manager.id,
          call.tool,
          args,
          `${call.harness}:${call.threadId}:${call.callId}`,
        )
        if (legacy?.note) result = { ...(result as object), note: legacy.note }
        if (call.tool !== 'issue_get') this.changed(manager.id)
      } else if (call.tool === 'todo_add' || call.tool === 'todo_update') {
        if (questionManager)
          throw new ManagerError(
            'invalidManager',
            'This operation is not available in a temporary decision conversation.',
          )
        result = this.writer.todoTool(manager.id, call.tool, call.arguments, call.turnId)
        this.changed(manager.id)
      } else if (['report', 'post_get', 'post_reply', 'relate'].includes(call.tool)) {
        if (questionManager) this.questions.validateWrite(call.threadId, call.tool, call.arguments)
        result = this.posts.tool(
          manager.id,
          call.tool,
          call.arguments,
          questionManager ? 'question' : 'manager',
        )
        if (questionManager && call.tool === 'post_reply')
          this.questions.noteChange(call.threadId, result)
        if (call.tool !== 'post_get') this.changed(manager.id)
      } else if (call.tool === 'endorse' || call.tool === 'dismiss') {
        this.writer.active(manager.id)
        const args = validateTool(call.tool, call.arguments)
        const proposalId = text(args.proposalId, 'proposalId')
        const proposal = this.tree.pendingProposal(proposalId)
        const mark = this.lines.mark(proposal.threadId)
        if (proposal.offer || mark?.managerId !== manager.id || mark.role !== 'line')
          throw new ManagerError(
            'invalidManager',
            'Only pending suggestions from your own workline subtree can be reviewed.',
          )
        if (this.tree.accepting.has(proposalId))
          throw new ManagerError('invalidManager', 'This suggestion is already starting.')
        const reason =
          call.tool === 'dismiss'
            ? text(args.reason, 'reason')
            : typeof args.reason === 'string'
              ? args.reason
              : null
        const review = {
          state: call.tool === 'endorse' ? ('endorsed' as const) : ('dismissed' as const),
          reason,
          at: managerNow(),
        }
        this.store.transaction(() => {
          const before = this.store.suggestionReview(manager.id, proposalId)
          this.store.saveSuggestionReview(manager.id, proposalId, review)
          this.store.record(
            manager.id,
            'manager',
            'manager',
            before,
            { proposalId, ...review },
            `${call.tool === 'dismiss' ? '经理忽略' : '经理审核'}：${proposal.title}${reason ? ` · ${reason}` : ''}`,
          )
          if (call.tool === 'dismiss') this.tree.settleProposal(proposalId, 'dismissed', null)
        })
        this.tree.suggestions.changed()
        this.changed(manager.id)
        result = { proposalId, review }
      } else if (call.tool === 'summary') {
        validateTool(call.tool, call.arguments)
        await this.lines.refresh(manager.id)
        result = managerToolSummary(this, manager.id, Boolean(questionManager))
      } else if (call.tool === 'board_list') {
        const args = validateTool(call.tool, call.arguments) as unknown as ManagerBoardListArguments
        result = managerToolBoardList(this, manager.id, args)
      } else {
        if (
          manager.status === 'ending' &&
          call.tool !== 'get' &&
          !(await this.endings.canWrite(manager, call.turnId))
        )
          throw new ManagerError(
            'managerEnded',
            'Only the manager-end finalization turn can write while this manager is ending.',
          )
        if (questionManager) this.questions.validateWrite(call.threadId, call.tool, call.arguments)
        result = this.writer.tool(
          manager.id,
          call.tool,
          call.arguments,
          call.turnId,
          questionManager ? 'question' : 'manager',
        )
        if (questionManager && ['update', 'close'].includes(call.tool))
          this.questions.noteChange(call.threadId, result)
        if (call.tool !== 'get') this.changed(manager.id)
      }
      return {
        success: true,
        contentItems: [
          {
            type: 'inputText',
            text: JSON.stringify(boardWriteReceipt(manager.id, call.tool, call.arguments, result)),
          },
        ],
      }
    } catch (error) {
      const reason = error instanceof ManagerError ? error.data.toolReason : undefined
      return clientToolFailure(
        error instanceof ManagerError ? 'invalid' : 'failed',
        error instanceof Error ? error.message : String(error),
        reason === LITCH_TOOL_REASON.issueSummary || reason === LITCH_TOOL_REASON.issueWait
          ? reason
          : undefined,
      )
    }
  }
  /** 会话树里的提案变了（新提、改、了结）。 */
  proposalsChanged(threadId: string, proposals: SessionProposal[]): void {
    if (this.closed) return
    const mark = this.lines.mark(threadId)
    const managerId = mark?.managerId ?? this.store.historical(threadId)?.id
    if (!managerId) return
    try {
      this.store.atomic(() => this.issueWrites.proposalsChanged(managerId, proposals))
    } catch (error) {
      this.tree.host.log(`经理 issue 状态更新失败：${String(error)}`)
    }
  }
  suggestionProposed(proposal: SessionProposal): void {
    const mark = this.lines.mark(proposal.threadId)
    if (mark?.role !== 'line') return
    const manager = this.store.manager(mark.managerId)
    if (manager?.status !== 'active') return
    const snapshot = this.lines.snapshots.get(proposal.threadId)
    const sourceTitle =
      typeof snapshot?.name === 'string' && snapshot.name.trim()
        ? snapshot.name
        : (this.tree.store.parentOf(proposal.threadId)?.title ?? proposal.threadId)
    this.store.enqueue(
      manager.id,
      formatSessionEvent({
        kind: 'manager-suggestions',
        notes: [],
        manager: {
          managerId: manager.id,
          text:
            manager.profile === 'assistant'
              ? `${JSON.stringify(proposal.title)} (proposalId: ${proposal.id})\n来自子任务：${JSON.stringify(sourceTitle)}\n${proposalSummary(proposal.background, proposal.prompt)}\n请核对是否重复，按需推荐或撤销并说明理由。建议不是用户授权。`
              : `${shortObjectId(`S-${proposal.id}`)} ${JSON.stringify(proposal.title)} (proposalId: ${proposal.id})\nBackground: ${proposalSummary(proposal.background, proposal.prompt)}\nSource: ${JSON.stringify(sourceTitle)} (${proposal.threadId})\n请对照已合入的提交和事项查重，然后用 endorse 推荐或 dismiss 撤掉并写理由。 Check landed commits and manager items for duplicates, then use litch_manager.endorse or dismiss with a reason; do not leave this unreviewed.`,
        },
      }),
    )
    if (this.suggestionTimers.has(manager.id)) return
    const timer = setTimeout(() => {
      this.suggestionTimers.delete(manager.id)
      this.kick(manager.id)
    }, 250)
    timer.unref()
    this.suggestionTimers.set(manager.id, timer)
  }
  private activeChatManager(threadId: string): Manager | null {
    if (this.closed || this.tree.host.index.archived(threadId) || this.resets.refusal(threadId))
      return null
    const manager = this.store.forThread(threadId)
    return manager?.status === 'active' ? manager : null
  }

  turnEndHints(threadId: string): string | undefined {
    const manager = this.activeChatManager(threadId)
    return manager ? issueDeliveryHints(this, manager.id).join('\n') : undefined
  }

  /** 单独保留的忽略事件不会叫醒经理；外部批次由自己的投递服务调度。 */
  hasTurnEndDelivery(threadId: string): boolean {
    const manager = this.activeChatManager(threadId)
    if (!manager || !this.store.hasDelivery(manager.id)) return false
    return this.store.deliveries(manager.id).some((event) => {
      const kind = parseSessionEvent(event.text).event?.kind
      return (
        kind !== 'manager-ignored' &&
        kind !== 'manager-end' &&
        !this.external?.store.queue.deliveryGroupForDelivery(event.id)
      )
    })
  }

  kick(id: string): void {
    if (
      this.closed ||
      this.draining.has(id) ||
      this.resets.held(this.store.manager(id)?.threadId ?? '')
    )
      return
    const pending = this.drain(id)
      .catch((error) => this.tree.host.log(`经理事件留待重试：${String(error)}`))
      .finally(() => {
        this.draining.delete(id)
        if (this.closed) return
        const threadId = this.store.manager(id)?.threadId
        if (threadId && this.tree.turnEndChecks.peek(threadId)) this.tree.check(threadId)
      })
    this.draining.set(id, pending)
  }
  private async drain(id: string): Promise<void> {
    const manager = this.store.manager(id)
    if (!manager) return
    if (manager.status === 'ended') return
    if (manager.status === 'ending') await this.endings.recover(id)
    const deliveries = this.store.deliveries(id)
    let suggestionsVisited = false
    for (const [index, event] of deliveries.entries()) {
      if (this.closed || this.resets.held(manager.threadId)) return
      const reset = this.store.reset(id)
      if (
        reset?.operation?.target.harness === 'agy' &&
        reset.handoverEventId !== event.id &&
        this.resets.handoverPending(manager.threadId)
      )
        return
      if (this.external?.store.queue.deliveryGroupForDelivery(event.id)) continue
      const parsed = parseSessionEvent(event.text)
      if (parsed.event?.kind === 'manager-issue' && manager.status !== 'active') continue
      const statusCheck = parsed.event?.externalIssueStatusCheck
      const issueCheck = statusCheck ?? parsed.event?.externalResultReplies?.[0]
      if (parsed.event?.kind === 'manager-issue' && issueCheck) {
        const kind = statusCheck ? 'status' : 'reply'
        const { issueId } = issueCheck
        const reminders = this.external?.store.resultReplies
        if (!reminders) continue
        const current = () => reminders.reminderCurrent(id, issueId, event.id, kind)
        const target = reminders.reminderTarget(id, event.id, kind)
        if (
          !current() ||
          (target && (await this.tree.externalDeliveryTurn(target, event.id, event.text)))
        ) {
          this.store.delivered(event.id)
          continue
        }
        if (!this.external?.prepareManagerTools(manager)) continue
        const sent = await this.tree.deliverManagerEvent(manager.threadId, '', '', {
          automatic: true,
          withTurnEndChecks: true,
          prepare: () => {
            const latest = this.store.manager(id)
            return current() &&
              latest?.threadId === manager.threadId &&
              this.externalReady(latest).ready
              ? { text: event.text, eventId: event.id }
              : null
          },
          onDispatch: () => reminders.attemptingReminder(id, event.id, manager.threadId, kind),
        })
        if (sent || !current()) this.store.delivered(event.id)
        continue
      }
      if (parsed.event?.kind === 'manager-suggestions') {
        if (suggestionsVisited || this.suggestionTimers.has(id)) continue
        suggestionsVisited = true
        // 独立于普通回报，避免同一来源的后续回报覆盖或截断卡片；重置后沿经理 ID 投递。
        const batch = deliveries.filter(
          (next) => parseSessionEvent(next.text).event?.kind === 'manager-suggestions',
        )
        let currentBatch: typeof batch = []
        const prepare = () => {
          currentBatch = batch.filter((entry) => {
            const body = parseSessionEvent(entry.text).event?.manager?.text ?? ''
            // 单卡持久事件的首行固定带完整 proposalId；只读此标记，不从标题或背景推断身份。
            const proposalId = /\(proposalId: ([0-9a-f-]+)\)$/.exec(body.split('\n')[0] ?? '')?.[1]
            const proposal = proposalId ? this.tree.proposal(proposalId) : null
            const pending =
              proposal &&
              proposal.status === 'pending' &&
              !proposal.offer &&
              !this.tree.accepting.has(proposal.id) &&
              !this.store.suggestionReview(id, proposal.id)
            if (!pending) this.store.delivered(entry.id)
            return Boolean(pending)
          })
          if (!currentBatch.length) return null
          return {
            text: formatSessionEvent(
              {
                kind: 'manager-suggestions',
                notes: [],
                manager: {
                  managerId: id,
                  text: currentBatch
                    .map((entry) => parseSessionEvent(entry.text).event?.manager?.text ?? '')
                    .join('\n\n'),
                },
              },
              undefined,
              manager.profile,
            ),
            // 过滤后仍保留稳定身份；重试时新增或已处理的卡改变批次，不能被旧 ID 去重。
            eventId: `litch-suggestions-${createHash('sha256')
              .update(currentBatch.map((entry) => entry.id).join('\n'))
              .digest('hex')}`,
          }
        }
        const sent =
          manager.status === 'active' &&
          (await this.tree.deliverManagerEvent(manager.threadId, '', '', {
            automatic: true,
            withTurnEndChecks: true,
            prepare,
          }))
        if (this.closed) return
        if (sent) for (const entry of currentBatch) this.store.delivered(entry.id)
        // 唤醒被保护规则阻止时仍允许后面的用户答复投递，不能堵住用户。
        continue
      }
      // 结束回合单独开，避免结束请求把当前回合冒充成收尾回合。
      if (parsed.event?.kind === 'manager-end' && this.tree.isActive(manager.threadId)) return
      let text = event.text
      if (
        manager.profile === 'assistant' &&
        parsed.event?.kind === 'manager-answers' &&
        parsed.event.manager
      )
        text = formatSessionEvent(
          {
            ...parsed.event,
            manager: {
              ...parsed.event.manager,
              text: '请核实助手看板中的答复，按需更新事项并回复追问。追问本身不代表用户确认或授权。',
            },
          },
          undefined,
          manager.profile,
        )
      if (parsed.event?.kind === 'manager-ignored' && parsed.event.manager) {
        // 忽略事件不开回合：经理闲着、后面也没有要开回合的事件就先留着
        const later = deliveries
          .slice(index + 1)
          .some(
            (next) =>
              !['manager-ignored', 'manager-suggestions'].includes(
                parseSessionEvent(next.text).event?.kind ?? '',
              ),
          )
        if (!later && !this.tree.isActive(manager.threadId)) continue
        // 交出前已撤销忽略或被重开的条目不再告诉经理
        const board = this.store.objects(id)
        const ignored = (parsed.event.manager.ignored ?? []).filter((entry) =>
          board.some((object) => object.id === entry.decisionId && object.status === 'ignored'),
        )
        if (!ignored.length) {
          this.store.delivered(event.id)
          continue
        }
        text = formatSessionEvent(
          {
            ...parsed.event,
            manager: {
              ...parsed.event.manager,
              ignored,
              ...(manager.profile === 'assistant'
                ? { text: '用户已忽略这些待确认事项，请勿重复提醒。' }
                : {}),
            },
          },
          undefined,
          manager.profile,
        )
      }
      // 提示留在事件内，避免在客户端被解析成用户正文；保留外部来源已写好的模型说明。
      if (manager.profile !== 'assistant' && parsed.event && parsed.event.kind !== 'manager-end') {
        const hints = issueDeliveryHints(this, id, event.id)
        const payload = text.lastIndexOf('\n<!-- {')
        if (hints.length && payload !== -1)
          text = `${text.slice(0, payload)}\n\n${hints.join('\n')}${text.slice(payload)}`
      }
      let sent: boolean
      try {
        sent =
          (await this.resets.reconcileHandover(manager, event.id, text)) ||
          (await this.tree.deliverManagerEvent(
            manager.threadId,
            text,
            event.id,
            parsed.event?.kind === 'manager-end'
              ? { startOnly: true, onStarted: (turnId) => this.endings.started(id, turnId) }
              : {
                  // ACP 插话的应答早于 agy 实际收到输入；看板事件等空闲另开一轮。
                  startOnly: manager.harness === 'agy',
                  withTurnEndChecks: reset?.handoverEventId !== event.id,
                  ...(reset?.handoverEventId === event.id && manager.harness === 'agy'
                    ? { expectedAgyAccount: reset.operation?.target.litchAgyAccountId }
                    : {}),
                  onStarted: (turnId) => this.resets.handoverStarted(id, event.id, turnId),
                },
          ))
      } catch (error) {
        this.resets.handoverFailed(id, event.id, error)
        throw error
      }
      if (this.closed || !sent) return
      this.store.delivered(event.id)
      if (this.store.reset(id)?.handoverEventId === event.id) {
        this.changed(id)
        this.tree.check(manager.threadId)
      }
      if (parsed.event?.kind === 'manager-end') await this.endings.recover(id)
    }
  }
  async close(): Promise<void> {
    this.closed = true
    this.idleCompact.close()
    this.issues.close()
    clearInterval(this.timer)
    for (const timer of this.suggestionTimers.values()) clearTimeout(timer)
    this.suggestionTimers.clear()
    this.unlisten()
    await this.resets.close()
    await this.questions.close()
    await Promise.allSettled(this.draining.values())
    await this.tree.settleIdleCompacts()
    this.store.close()
  }
  async settleDeliveries(id: string): Promise<void> {
    await this.draining.get(id)
  }
}
