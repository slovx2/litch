import { randomUUID } from 'node:crypto'
import { CLIENT_TOOL_NAMESPACE } from '../../protocol/src/client-tools.mjs'
import {
  ATTACHMENT_STATUS_METHOD,
  ATTACHMENT_WATCH_METHOD,
} from '../../protocol/src/file-attachments.mjs'
import type {
  Manager,
  ManagerResetPreview,
  ManagerResetState,
} from '../../protocol/src/manager.mjs'
import { questionsOfHistory } from '../../protocol/src/pending-history.mjs'
import { RESUME_TOOLS_READ } from '../../protocol/src/resume-tools.mjs'
import { parseSessionEvent } from '../../protocol/src/session-tree.mjs'
import { AGY_MANAGED_SHELL_FIELD } from '../../shared/src/device-github-environment.mjs'
import type { DeviceManagers } from './manager.mjs'
import {
  agyMode,
  type ManagerResetPlan,
  managerResetPlan,
  managerResetScheduleIssues,
  resetTarget,
  transfersManagerTasks,
} from './manager-create-validation.mjs'
import { issueSummary } from './manager-issue-tools.mjs'
import {
  type HandoverTranscriptEntry,
  installedManagerBundle,
  MANAGER_HANDOVER_PROMPT,
  managerCapabilities,
  managerFingerprint,
  managerHandoverIndex,
  managerHandoverTranscript,
} from './manager-rules.mjs'
import type { ResetRecord } from './manager-store.mjs'
import { managerNow } from './manager-store.mjs'
import { ManagerError, text } from './manager-validate.mjs'
import {
  childPermissions,
  currentPermission,
  readWorkbuddyModes,
  workbuddyApprovalMode,
} from './session-permissions.mjs'
import { parentSettings } from './session-start.mjs'
import { lastAnswer } from './session-tree.mjs'
import { isObject } from './wire.mjs'

/** 只有用户 RPC 能排入重置。提交意图先耐久保存，跨库的路由更新随后幂等重放。 */
export class ManagerResets {
  private readonly jobs = new Map<string, Promise<void>>()
  private readonly revisions = new Map<string, number>()
  private readonly settingsReads = new WeakSet<object>()
  private closed = false
  readonly owner: DeviceManagers
  constructor(owner: DeviceManagers) {
    this.owner = owner
    for (const manager of owner.store.managers()) {
      const record = owner.store.reset(manager.id)
      if (record?.committed) {
        try {
          this.finish(record)
        } catch (error) {
          owner.tree.host.log(`经理换绑等待向前恢复：${String(error)}`)
        }
      }
    }
  }
  /** 该 agy 经理当前绑定的是空底座新会话（支持 TurnOverlay 原地热更与原地 refresh）。 */
  isAgyOverlay(
    manager: Pick<Manager, 'id' | 'harness' | 'threadId'>,
    record = this.owner.store.reset(manager.id),
  ): boolean {
    if (manager.harness !== 'agy' || !record?.agyOverlay) return false
    const bound = (record.committed?.manager.threadId ?? record.oldThreadId) === manager.threadId
    return bound
  }
  /** 当前会话是否支持不换线程的原地刷新（Claude Code 或空底座 agy 经理）。 */
  canRefresh(
    manager: Pick<Manager, 'id' | 'harness' | 'threadId'>,
    record = this.owner.store.reset(manager.id),
  ): boolean {
    return manager.harness === 'claude-code' || this.isAgyOverlay(manager, record)
  }
  state(manager: Manager): ManagerResetState {
    const record = this.owner.store.reset(manager.id)
    const bundle = this.owner.bundle(manager)
    const bound = (record?.committed?.manager.threadId ?? record?.oldThreadId) === manager.threadId
    const agyOverlay = this.isAgyOverlay(manager, record)
    const { current, applied } = managerCapabilities(
      bundle,
      bound ? this.owner.tree.store.tools(manager.threadId) : null,
      bound ? (record?.applied ?? null) : null,
      manager.harness === 'agy' && !agyOverlay,
    )
    const activePlanMode =
      record && ['waiting', 'summarizing', 'applying', 'summaryFailed'].includes(record.phase)
        ? record.plan?.mode
        : undefined
    return {
      mode: activePlanMode ?? (this.canRefresh(manager, record) ? 'refresh' : 'replace'),
      current,
      applied,
      outdated: current !== applied,
      phase: record?.phase ?? 'idle',
      ...(record?.error ? { error: record.error } : {}),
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
  held(threadId: string): boolean {
    const manager = this.owner.store.forThread(threadId)
    return (
      !!manager &&
      ['waiting', 'summarizing', 'applying'].includes(
        this.owner.store.reset(manager.id)?.phase ?? '',
      )
    )
  }
  /** 活跃重置已建出候选线程但尚未完成换绑前，仍按受管经理会话识别。 */
  isCandidate(threadId: string): boolean {
    return this.owner.store.managers().some(({ id }) => {
      const record = this.owner.store.reset(id)
      return (
        !!record &&
        ['waiting', 'summarizing', 'applying'].includes(record.phase) &&
        record.candidate?.thread.id === threadId
      )
    })
  }
  /** 接班输入确认之前，子线回报不得抢先开启新经理首轮；失败时由界面显示错误。 */
  handoverPending(threadId: string): boolean {
    const manager = this.owner.store.forThread(threadId)
    const record = manager ? this.owner.store.reset(manager.id) : null
    return record?.operation?.committed === true && record.operation.handover === 'pending'
  }
  holdsTaskTarget(threadId: string): boolean {
    const manager = this.owner.store.forThread(threadId)
    if (!manager) {
      // 跨库提交可能已改了任务目标而尚未换绑经理。恢复前不能启动候选线程上的任务。
      return this.owner.store.managers().some(({ id }) => {
        const record = this.owner.store.reset(id)
        return record?.phase === 'applying' && record.committed?.manager.threadId === threadId
      })
    }
    const plan = this.owner.store.reset(manager.id)?.plan
    return (
      !!plan &&
      plan.mode === 'replace' &&
      transfersManagerTasks(plan.source.harness, plan.target.harness) &&
      (this.held(threadId) || this.handoverPending(threadId))
    )
  }
  /** 等待阶段及升级前残留的 summaryFailed 可取消；进入 applying 后不可取消。 */
  cancel(id: string): void {
    const record = this.owner.store.reset(id)
    if (!record || !['waiting', 'summarizing', 'applying', 'summaryFailed'].includes(record.phase))
      return
    if (record.phase !== 'waiting' && record.phase !== 'summaryFailed')
      throw new ManagerError(
        'managerResetBusy',
        'Manager reset has started and cannot be cancelled.',
      )
    this.revisions.set(id, (this.revisions.get(id) ?? 0) + 1)
    const { error: _error, ...rest } = record
    this.owner.store.saveReset({ ...rest, phase: 'idle' })
    this.owner.changed(id)
    this.owner.kick(id)
    this.owner.tree.check(record.oldThreadId)
    this.owner.tree.host.resumeManagerTasks?.()
  }
  /** 所有引擎的等待阶段都可取消；摘要和提交开始后仍保留写入边界。 */
  beforeInput(threadId: string): void {
    const manager = this.owner.store.forThread(threadId)
    if (manager && this.owner.store.reset(manager.id)?.phase === 'waiting') this.cancel(manager.id)
  }
  busyError(): ManagerError {
    return new ManagerError(
      'managerResetBusy',
      'Manager reset is applying; try again when it finishes.',
    )
  }
  checkRequest(threadId: string, method: string): void {
    if (['turn/start', 'turn/steer', 'thread/queue/add', 'thread/queue/start'].includes(method))
      this.beforeInput(threadId)
    if (!this.held(threadId)) return
    // 订阅和附件观察不冻结；否则重连会把临时等待固化为只读视图。
    if (
      [
        'thread/read',
        'thread/turns/list',
        'thread/unsubscribe',
        'thread/resume',
        'thread/goal/get',
        'thread/queue/list',
        'turn/interrupt',
        ATTACHMENT_WATCH_METHOD,
        ATTACHMENT_STATUS_METHOD,
      ].includes(method)
    )
      return
    throw this.busyError()
  }
  refusal(threadId: string): string | null {
    const current = this.owner.store.historical(threadId)
    if (current)
      return `This manager conversation is read-only. The current manager session is ${current.threadId}.`
    for (const manager of this.owner.store.managers()) {
      const record = this.owner.store.reset(manager.id)
      if (record?.candidate?.thread.id === threadId && manager.threadId !== threadId)
        return 'This candidate manager conversation is read-only until handover is committed.'
    }
    return null
  }
  toolsAllowed(threadId: string, namespace: unknown, tool: unknown): boolean {
    if (this.refusal(threadId)) return false
    const manager = this.owner.store.forThread(threadId)
    const phase = manager && this.owner.store.reset(manager.id)?.phase
    if (phase !== 'summarizing' && phase !== 'applying') return true
    return (
      (namespace === 'litch_manager' &&
        ['summary', 'board_list', 'get', 'post_get'].includes(String(tool))) ||
      (namespace === 'litch_sessions' && ['read', 'list', 'options'].includes(String(tool)))
    )
  }
  /** 内部自动入口与外部 RPC 共享冻结/历史边界。 */
  checkInternalInput(method: string, value: unknown): void {
    if (
      !isObject(value) ||
      typeof value.threadId !== 'string' ||
      ![
        'turn/start',
        'turn/steer',
        'thread/queue/add',
        'thread/queue/start',
        'thread/goal/set',
        'thread/resume',
      ].includes(method)
    )
      return
    // 仅允许接班流程自己生成的只读设置查询，外部 resume 不能改写候选。
    if (method === 'thread/resume' && this.readingSettings(value)) return
    const refusal = this.refusal(value.threadId)
    if (refusal) throw new ManagerError('managerReadOnly', refusal)
    if (method === 'thread/resume') return
    if (this.held(value.threadId)) throw this.busyError()
  }
  readingSettings(value: unknown): boolean {
    return isObject(value) && this.settingsReads.has(value)
  }
  async readSettings(
    manager: Pick<Manager, 'harness' | 'threadId'>,
  ): Promise<Record<string, unknown>> {
    const link = await this.owner.tree.link(manager.harness)
    const params = { threadId: manager.threadId, excludeTurns: true }
    this.settingsReads.add(params)
    try {
      const result = await link.request('thread/resume', params)
      if (!isObject(result)) throw new Error('The source manager settings are unavailable.')
      this.owner.tree.noteSubscribed(manager.harness, manager.threadId)
      this.owner.tree.releaseLater(manager.harness, manager.threadId)
      return result
    } finally {
      this.settingsReads.delete(params)
    }
  }
  async preview(id: string, given?: unknown): Promise<ManagerResetPreview> {
    const manager = this.owner.store.manager(id)
    if (!manager) throw new ManagerError('unknownManager', 'This manager does not exist.')
    const plan = await managerResetPlan(
      this.owner.tree,
      manager,
      given === undefined ? undefined : resetTarget(given),
    )
    const {
      sourceConfig: _sourceConfig,
      managerSnapshot: _snapshot,
      targetConfig: _targetConfig,
      ...preview
    } = plan
    return preview
  }
  private requestHash(given: Record<string, unknown>, plan: ManagerResetPlan): string {
    const target = resetTarget(given.target)
    return managerFingerprint({
      target: {
        ...target,
        model: target.model ?? plan.target.model,
        effort: target.effort ?? plan.target.effort,
        dispatch: target.dispatch ?? plan.managerSnapshot.dispatch,
      },
      expectedThreadId: given.expectedThreadId,
      expectedSettingsHash: given.expectedSettingsHash,
    })
  }
  async requestTarget(given: Record<string, unknown>): Promise<ResetRecord | undefined> {
    const id = text(given.managerId, 'managerId')
    if (given.target === undefined) {
      if (
        ['requestId', 'expectedThreadId', 'expectedSettingsHash'].some(
          (key) => given[key] !== undefined,
        )
      )
        throw new ManagerError(
          'invalidManager',
          'Target settings are required with reset confirmation fields.',
        )
      this.request(id, given.boardOnly === true)
      return
    }
    const target = resetTarget(given.target)
    const requestId = text(given.requestId, 'requestId')
    text(given.expectedThreadId, 'expectedThreadId')
    text(given.expectedSettingsHash, 'expectedSettingsHash')
    const prior = () => {
      const previous = this.owner.store.resetRequest(id, requestId)
      if (!previous?.plan) return null
      if (previous.requestHash !== this.requestHash(given, previous.plan))
        throw new ManagerError(
          'managerResetConflict',
          'This requestId was already used with another reset plan.',
        )
      return previous
    }
    let previous = prior()
    if (previous) {
      if (given.boardOnly === true && previous.phase === 'summaryFailed') {
        const current = this.owner.store.reset(id)
        if (current?.operation?.requestId !== requestId) throw this.busyError()
        this.request(id, true, previous.plan, previous)
        return this.owner.store.reset(id) ?? undefined
      }
      return previous
    }
    if (given.boardOnly === true)
      throw new ManagerError(
        'invalidManager',
        'Board-only takeover must retry the original failed summary request.',
      )
    const manager = this.owner.store.manager(id)
    if (!manager) throw new ManagerError('unknownManager', 'This manager does not exist.')
    if (this.held(manager.threadId)) throw this.busyError()
    const plan = await managerResetPlan(this.owner.tree, manager, target)
    previous = prior()
    if (previous) return previous
    if (this.held(manager.threadId)) throw this.busyError()
    if (
      JSON.stringify(manager) !== JSON.stringify(this.owner.store.manager(id)) ||
      given.expectedThreadId !== manager.threadId ||
      given.expectedSettingsHash !== plan.expectedSettingsHash
    )
      throw new ManagerError(
        'managerResetConflict',
        'Manager settings changed; preview and confirm again.',
      )
    if (!plan.canSubmit)
      throw new ManagerError(
        'managerResetUnavailable',
        'The target cannot take over this manager.',
        { reasons: plan.reasons },
      )
    const previousReset = this.owner.store.reset(id)
    this.request(id, given.boardOnly === true, plan, {
      managerId: id,
      oldThreadId: manager.threadId,
      phase: 'waiting',
      applied: previousReset?.applied ?? null,
      ...(previousReset?.agyOverlay ? { agyOverlay: true } : {}),
      plan,
      requestHash: this.requestHash(given, plan),
      operation: {
        requestId,
        source: { ...plan.source, threadId: manager.threadId },
        target: plan.target,
        expectedSettingsHash: plan.expectedSettingsHash,
        candidateThreadId: null,
        committed: false,
        handover: 'pending',
      },
    })
    return this.owner.store.reset(id) ?? undefined
  }
  request(id: string, boardOnly: boolean, plan?: ManagerResetPlan, intent?: ResetRecord): void {
    const manager = this.owner.store.manager(id)
    if (manager?.status !== 'active')
      throw new ManagerError('managerEnded', 'Only an active manager can be reset.')
    if (this.held(manager.threadId)) return
    const previous = this.owner.store.reset(id)
    if (!plan && manager.harness === 'agy' && !this.isAgyOverlay(manager, previous))
      throw new ManagerError(
        'managerResetUnavailable',
        'Preview and confirm a new Antigravity manager session.',
      )
    if ((plan?.mode ?? (this.canRefresh(manager, previous) ? 'refresh' : 'replace')) === 'replace')
      this.checkSchedule(manager, plan?.target.harness)
    if (
      previous?.committed &&
      previous.plan &&
      transfersManagerTasks(previous.plan.source.harness, previous.plan.target.harness) &&
      (!previous.sourceArchived || this.handoverPending(manager.threadId))
    )
      throw new ManagerError(
        'managerResetBusy',
        'The previous manager handover is still finishing.',
      )
    if (!plan && previous?.operation && ['summaryFailed', 'failed'].includes(previous.phase))
      throw new ManagerError(
        'managerResetConflict',
        'Retry this reset with the original target and requestId, or cancel it first.',
      )
    if (boardOnly && previous?.phase !== 'summaryFailed')
      throw new ManagerError(
        'invalidManager',
        'Board-only takeover is available only after summary failure.',
      )
    this.revisions.set(id, (this.revisions.get(id) ?? 0) + 1)
    const { error: _error, ...cleanIntent } = intent ?? {}
    this.owner.store.saveReset({
      ...cleanIntent,
      managerId: id,
      oldThreadId: manager.threadId,
      applied: previous?.applied ?? null,
      ...(previous?.agyOverlay ? { agyOverlay: true } : {}),
      phase: 'waiting',
      ...(plan ? { plan } : {}),
      ...(boardOnly ? { summaryStarting: false } : {}),
      ...(boardOnly ? { summaryTurnId: 'board-only' } : {}),
    })
    this.owner.changed(id)
    this.tick(id)
  }
  /**
   * 设备发现经理缺了该有的工具（如刚绑上钉钉/飞书应用）时自动排一次刷新或安全接班，和用户手动重置走同一条路：
   * 等经理空下来再换，不打断在跑的回合。默认仅 Claude Code 自动做（agy 原地刷新会使前缀缓存失效，
   * 换新会话接班默认留待用户确认）；显式开启 allowOverlay / allowReplace 时，空底座 agy 可原地刷新，
   * Codex 等需换线程的引擎也可在空闲满足 safe() 边界时自动重建带新工具的线程并交接上下文。
   * pending：刷新在排队或进行中，调用方等它结束再投递。上次重置失败的不自动重试，留给用户处理。
   */
  autoRefresh(
    id: string,
    options: { allowOverlay?: boolean; allowReplace?: boolean } = {},
  ): 'pending' | 'unavailable' {
    const manager = this.owner.store.manager(id)
    if (this.closed || !manager || manager.status !== 'active') return 'unavailable'
    const record = this.owner.store.reset(id)
    const phase = record?.phase ?? 'idle'
    if (this.held(manager.threadId)) return 'pending'
    if (manager.harness === 'claude-code') {
      // Claude Code 原地刷新始终允许自动执行。
    } else if (this.isAgyOverlay(manager, record)) {
      if (!options.allowOverlay) return 'unavailable'
    } else if (!options.allowReplace) {
      return 'unavailable'
    }
    if (phase === 'failed' || phase === 'summaryFailed') return 'unavailable'
    try {
      this.request(id, false)
    } catch (error) {
      this.owner.tree.host.log(`经理工具自动更新没排上：${String(error)}`)
      return 'unavailable'
    }
    this.owner.tree.host.log(`经理 ${id} 缺工具，已自动排入重置`)
    return 'pending'
  }
  tick(id: string): void {
    if (this.closed || this.jobs.has(id)) return
    const record = this.owner.store.reset(id)
    if (record?.phase === 'ready' && (record.operation || record.cleanup?.length)) {
      const job = this.afterCommit(record)
        .catch((error) => this.owner.tree.host.log(`经理接班恢复待重试：${String(error)}`))
        .finally(() => {
          this.jobs.delete(id)
          if (!this.closed) this.owner.tree.host.resumeManagerTasks?.()
        })
      this.jobs.set(id, job)
      return
    }
    if (!record || !['waiting', 'summarizing', 'applying'].includes(record.phase)) return
    const revision = this.revisions.get(id)
    const cancelled = () => this.closed || this.revisions.get(id) !== revision
    const job = this.run(record, cancelled)
      .catch(async (error: unknown) => {
        if (cancelled()) return
        const latest = this.owner.store.reset(id)
        // 提交后只向前恢复，绝不能再启第二个候选经理。
        if (record.phase === 'applying' && record.oldTools) return
        if (latest?.committed) {
          this.owner.store.saveReset({ ...latest, error: String(error), phase: 'applying' })
          this.owner.changed(id)
          this.owner.tree.host.log(`经理换绑待恢复：${String(error)}`)
          return
        }
        const { committed: _uncommitted, ...failed } = record
        this.owner.store.saveReset({
          ...failed,
          applied: latest?.applied ?? null,
          phase: 'failed',
          error: error instanceof Error ? error.message : String(error),
        })
        this.owner.changed(id)
        this.owner.kick(id)
        if (record.candidate && record.plan) {
          try {
            const target = await this.owner.tree.link(record.plan.target.harness)
            if (
              transfersManagerTasks(record.plan.source.harness, record.plan.target.harness) &&
              record.candidate.thread.id !== record.oldThreadId
            )
              await target.request('thread/archive', { threadId: record.candidate.thread.id })
            await target.request('thread/unsubscribe', { threadId: record.candidate.thread.id })
          } catch (cleanupError) {
            this.owner.tree.host.log(`未提交候选退订待人工核对：${String(cleanupError)}`)
          }
        }
      })
      .finally(() => {
        this.jobs.delete(id)
        if (!this.closed) this.owner.tree.host.resumeManagerTasks?.()
      })
    this.jobs.set(id, job)
  }
  private async safe(manager: Manager, record?: ResetRecord): Promise<boolean> {
    const tree = this.owner.tree
    // 原地刷新（Claude Code 与空底座 agy）只替换工具/指令，不换线程；后台任务、旁问和目标不需要停下。
    if (
      (record?.plan?.mode ?? (this.canRefresh(manager, record) ? 'refresh' : 'replace')) ===
      'refresh'
    )
      return this.turnSettled(manager)
    this.checkSchedule(manager, record?.plan?.target.harness)
    const link = await tree.link(manager.harness)
    const features = isObject(link.runtime?.features) ? link.runtime.features : {}
    if (features.goals === true) {
      const result = await link.request('thread/goal/get', { threadId: manager.threadId })
      if (result.goal && !['complete', 'cleared', 'paused'].includes(result.goal.status))
        throw new Error('Pause or complete the manager goal before resetting its session.')
    }
    if (
      this.owner.questions.busy(manager.id) ||
      tree.pendingRequests(manager.threadId).length ||
      tree.host.toolsBusy?.(manager.threadId) ||
      tree.store.childStarts().some((child) => child.parentId === manager.threadId) ||
      tree.host.backgroundRunning(manager.threadId) > 0 ||
      tree.host.continuationPending?.(manager.threadId)
    )
      return false
    return this.turnSettled(manager)
  }
  private async turnSettled(manager: Manager): Promise<boolean> {
    const tree = this.owner.tree
    const { thread } = await tree.read(manager.threadId, true)
    const turns = Array.isArray(thread.turns) ? thread.turns : []
    return (
      isObject(thread.status) &&
      thread.status.type !== 'active' &&
      !turns.some((turn) => isObject(turn) && turn.status === 'inProgress') &&
      !tree.isActive(manager.threadId)
    )
  }
  private async run(record: ResetRecord, cancelled: () => boolean): Promise<void> {
    if (record.committed) {
      this.finish(record)
      const after = record.committed.manager
      this.publishRebind(after)
      if (record.candidate)
        this.owner.tree.host.threadStarted(after.harness, record.candidate.thread)
      await this.afterCommit(this.owner.store.reset(record.managerId) ?? record)
      return
    }
    const manager = this.owner.store.manager(record.managerId)
    if (manager?.status !== 'active') throw new Error('Manager is no longer active.')
    const tree = this.owner.tree
    await this.owner.settleDeliveries(manager.id)
    await tree.settleManagerQueue(manager.threadId)
    if (cancelled() || !(await this.safe(manager, record)) || cancelled()) return
    const link = await tree.link(manager.harness)
    if (cancelled()) return
    if (record.plan) await this.revalidate(manager, record)
    if (cancelled()) return
    const targetHarness = record.plan?.target.harness ?? manager.harness
    const targetLink = targetHarness === manager.harness ? link : await tree.link(targetHarness)
    if (cancelled()) return
    const targetManager = record.plan
      ? {
          ...manager,
          ...record.plan.target,
          dispatch: record.plan.target.dispatch ?? manager.dispatch,
        }
      : manager
    const bundle = this.owner.bundle(targetManager, targetLink.native)
    const names = new Set(bundle.map((spec) => spec.name))
    const known = new Set<string>(Object.values(CLIENT_TOOL_NAMESPACE))
    // 重置与恢复按同一份设备设置补齐或移除常驻工具；回滚仍原样恢复旧定义。
    const tools = tree.host.refreshClientTools(targetHarness, [
      ...(targetHarness === manager.harness
        ? (tree.store.tools(manager.threadId) ?? [])
        : []
      ).filter(
        (spec) => isObject(spec) && known.has(String(spec.name)) && !names.has(String(spec.name)),
      ),
      ...bundle,
    ])
    const expected = managerFingerprint(bundle)
    const confirmedFingerprint = (snapshot: readonly unknown[] | null): string => {
      const actual = snapshot && managerFingerprint(installedManagerBundle(bundle, snapshot))
      if (actual !== expected)
        throw new Error('The installed manager tools do not match this reset; reset again.')
      return actual
    }
    if (
      (record.plan?.mode ?? (this.canRefresh(manager, record) ? 'refresh' : 'replace')) ===
      'refresh'
    ) {
      const oldTools = record.oldTools ?? tree.store.tools(manager.threadId)
      if (!oldTools) throw new Error('The installed manager tool snapshot is unavailable.')
      // 重启时看到 applying 表示此前尚未确认，先恢复旧定义，不能把写过文件当作成功。
      if (record.phase === 'applying') {
        await link.request('thread/resume', {
          threadId: manager.threadId,
          excludeTurns: true,
          dynamicTools: oldTools,
        })
        tree.store.setTools(manager.threadId, oldTools)
        record.phase = 'failed'
        throw new Error(
          'The interrupted refresh was restored; reset again to apply the new capabilities.',
        )
      }
      record.phase = 'applying'
      record.oldTools = oldTools
      this.owner.store.saveReset(record)
      this.owner.changed(manager.id)
      try {
        await link.request('thread/resume', {
          threadId: manager.threadId,
          excludeTurns: true,
          dynamicTools: tools,
        })
        // 恢复应答只是接受请求；以引擎当前清单确认替换已经生效。
        const snapshot: unknown = await link.request(RESUME_TOOLS_READ, {
          threadId: manager.threadId,
        })
        const installed =
          isObject(snapshot) && Array.isArray(snapshot.dynamicTools) ? snapshot.dynamicTools : null
        const fingerprint = confirmedFingerprint(installed)
        if (installed) tree.store.setTools(manager.threadId, installed)
        this.owner.store.transaction(() => {
          this.owner.store.saveReset({
            ...(record.operation
              ? {
                  ...record,
                  operation: { ...record.operation, committed: true, handover: 'accepted' },
                }
              : {}),
            managerId: manager.id,
            oldThreadId: manager.threadId,
            phase: 'ready',
            applied: fingerprint,
            ...(record.agyOverlay ? { agyOverlay: true } : {}),
          })
          this.owner.store.record(
            manager.id,
            'manager',
            'device',
            null,
            { capabilityFingerprint: fingerprint },
            'Manager tools refreshed; applies on the next turn',
          )
        })
      } catch (error) {
        try {
          await link.request('thread/resume', {
            threadId: manager.threadId,
            excludeTurns: true,
            dynamicTools: oldTools,
          })
        } catch (restoreError) {
          this.owner.tree.host.log(
            `经理刷新旧定义恢复未确认，保留冻结并重试：${String(restoreError)}`,
          )
          return
        }
        tree.store.setTools(manager.threadId, oldTools)
        record.phase = 'failed'
        throw error
      }
      this.owner.changed(manager.id)
      this.owner.kick(manager.id)
      tree.check(manager.threadId)
      return
    }
    // 直接由 waiting（或升级前残留的 summarizing）进入 applying，不再向旧 harness 跑默认摘要回合。
    record.phase = 'applying'
    record.summaryStarting = false
    this.owner.store.saveReset(record)
    this.owner.changed(manager.id)
    const { config } = record.plan
      ? { config: record.plan.sourceConfig }
      : await parentSettings(tree, manager.threadId, manager.harness)
    const selectedPermission = record.plan?.target.permission
    const workbuddyAssistant =
      manager.profile === 'assistant' &&
      manager.harness === 'workbuddy' &&
      targetHarness === 'workbuddy'
    const permissions: ReturnType<typeof childPermissions> =
      manager.harness === 'agy' &&
      targetHarness === 'agy' &&
      selectedPermission &&
      agyMode(selectedPermission)
        ? { permissions: selectedPermission }
        : childPermissions(
            config,
            { permission: selectedPermission },
            targetLink,
            workbuddyAssistant
              ? { workbuddyModes: await readWorkbuddyModes(targetLink) }
              : undefined,
          )
    if (record.plan && manager.harness !== targetHarness) delete permissions.approvalPolicy
    const model =
      record.plan?.target.model ??
      (typeof config?.model === 'string' ? config.model : manager.model)
    const effort = record.plan
      ? record.plan.target.effort
      : typeof config?.reasoningEffort === 'string'
        ? config.reasoningEffort
        : manager.effort
    const account = record.plan?.target.litchAgyAccountId
    if (targetHarness === 'agy' && !account)
      throw new Error('Confirm the Antigravity account and preview the handover again.')
    if (!record.candidate && record.candidateStarting)
      throw new Error(
        'Candidate creation has an unknown result; this request will not create another thread.',
      )
    if (!record.candidate) {
      record.candidateStarting = true
      this.owner.store.saveReset(record)
      const start = {
        cwd: manager.cwd,
        ...(targetHarness === 'agy' ? { [AGY_MANAGED_SHELL_FIELD]: true } : {}),
        ...(account ? { litchAgyAccountId: account, expectedCurrent: account } : {}),
        dynamicTools: tools,
        ...(model ? { model } : {}),
        ...(effort ? { config: { model_reasoning_effort: effort } } : {}),
        ...permissions,
        ...(record.plan
          ? record.plan.targetConfig
          : {
              ...(typeof config?.modelProvider === 'string'
                ? { modelProvider: config.modelProvider }
                : {}),
              ...(typeof config?.serviceTier === 'string'
                ? { serviceTier: config.serviceTier }
                : {}),
            }),
      }
      const created = await targetLink.request('thread/start', start)
      if (typeof created?.thread?.id !== 'string' || created.thread.id === manager.threadId)
        throw new Error('The harness did not return a new manager thread.')
      record.candidate = {
        thread: created.thread,
        ...(workbuddyAssistant ? { approvalMode: workbuddyApprovalMode(created) } : {}),
      }
      record.candidateStarting = false
      if (record.operation) record.operation.candidateThreadId = created.thread.id
      // 候选身份先于命名、复核和提交持久化；重启复用它，不重复 start。
      this.owner.store.saveReset(record)
    }
    const thread = record.candidate.thread
    const newId = String(thread.id)
    if (workbuddyAssistant && record.candidate.approvalMode !== permissions.permissions)
      throw new Error('新会话未保留原审批模式。')
    if (!workbuddyAssistant || manager.name)
      await targetLink.request('thread/name/set', { threadId: newId, name: manager.name })
    const buildHandover = await this.handoverPackage(record, manager, newId, {
      sourceThreadId: manager.threadId,
      sourceHarness: manager.harness,
      targetHarness,
      model,
      effort,
      permission: permissions.permissions,
    })
    let installed = tree.store.tools(newId)
    let nextAgyOverlay = false
    if (targetHarness === 'agy') {
      const snapshot: unknown = await targetLink.request(RESUME_TOOLS_READ, {
        threadId: newId,
        verifyManager: true,
      })
      if (!isObject(snapshot) || snapshot.litchAgyAccountId !== account)
        throw new Error('The Antigravity session did not confirm the selected account.')
      if (
        snapshot.managerConfirmed !== true ||
        currentPermission(snapshot) !== permissions.permissions ||
        snapshot.approvalPolicy !==
          (permissions.permissions === ':danger-full-access' ? 'never' : 'on-request')
      )
        throw new Error('The Antigravity session did not confirm the selected permission.')
      installed = Array.isArray(snapshot.dynamicTools) ? snapshot.dynamicTools : null
      nextAgyOverlay = snapshot.overlay === true
    }
    if (this.closed || !(await this.safe(manager, record)))
      throw new Error('Manager became busy before reset commit.')
    if (record.plan) await this.revalidate(manager, record)
    if (workbuddyAssistant) {
      // 重启后会复用候选，不能仅凭创建时持久化的模式换绑。
      const actual = await this.readSettings({ harness: targetHarness, threadId: newId })
      if (workbuddyApprovalMode(actual) !== permissions.permissions)
        throw new Error('新会话未保留原审批模式。')
      if (
        !record.plan &&
        workbuddyApprovalMode(await this.readSettings(manager)) !== permissions.permissions
      )
        throw new Error('原会话审批模式已改变，请重新接班。')
    }
    if (JSON.stringify(this.owner.store.manager(manager.id)) !== JSON.stringify(manager))
      throw new Error('Manager settings changed before reset commit; retry.')
    const after = {
      ...manager,
      ...(record.plan ? { harness: targetHarness, dispatch: targetManager.dispatch } : {}),
      model,
      effort,
      permission: permissions.permissions,
      threadId: newId,
      updatedAt: managerNow(),
    }
    tree.host.index.see({ ...thread, id: newId }, targetHarness)
    tree.noteSubscribed(targetHarness, newId)
    // 跨重启复用候选时，不能拿本次的期望值替早先建好的会话声明已安装。
    if (managerFingerprint(this.owner.bundle(targetManager, targetLink.native)) !== expected)
      throw new Error('The manager tools changed before reset commit; preview again.')
    record.applied = confirmedFingerprint(installed)
    if (nextAgyOverlay) record.agyOverlay = true
    else delete record.agyOverlay
    if (installed) tree.store.setTools(newId, installed)
    record.cleanup = this.owner.questions.retirement(manager.id, manager.harness)
    record.handoverEventId ??= `litch-manager-handover-${record.operation?.requestId ?? newId}`
    record.committed = {
      manager: after,
      input: buildHandover(record.handoverEventId),
    }
    this.checkSchedule(manager, targetHarness)
    // 唯一提交点。此前任何失败都不改变经理绑定、看板、工作线与队列。
    this.owner.store.saveReset(record)
    this.finish(record)
    this.publishRebind(after)
    tree.host.threadStarted(targetHarness, thread)
    await this.afterCommit(this.owner.store.reset(manager.id) ?? record)
  }
  private publishRebind(manager: Manager): void {
    const { tree } = this.owner
    tree.publishLineages(tree.store.childrenOf(manager.threadId).map((child) => child.threadId))
    this.owner.changed(manager.id)
    this.owner.kick(manager.id)
    tree.suggestions.changed()
  }
  private finish(record: ResetRecord): void {
    const after = record.committed?.manager
    if (!after || this.owner.store.forThread(after.threadId)?.id === after.id) return
    this.owner.tree.host.index.see(
      { ...record.candidate?.thread, id: after.threadId, updatedAt: after.updatedAt },
      after.harness,
    )
    if (record.plan && transfersManagerTasks(record.plan.source.harness, after.harness))
      this.owner.tree.host.rebindManagerTasks?.(record.oldThreadId, after.threadId, after.harness)
    this.owner.tree.store.rebindManager(record.oldThreadId, after.threadId)
    this.owner.store.finishRebind(record)
  }
  private async revalidate(manager: Manager, record: ResetRecord): Promise<void> {
    if (!record.plan) return
    const plan = await managerResetPlan(this.owner.tree, manager, record.plan.target)
    if (!plan.canSubmit || plan.expectedSettingsHash !== record.plan.expectedSettingsHash)
      throw new ManagerError(
        'managerResetConflict',
        'Source or target settings changed after confirmation; preview again.',
        { reasons: plan.reasons },
      )
  }
  private checkSchedule(manager: Manager, target = manager.harness): void {
    const reasons = managerResetScheduleIssues(
      this.owner.tree,
      manager.threadId,
      transfersManagerTasks(manager.harness, target),
    )
    if (reasons.length)
      throw new ManagerError(
        'managerResetUnavailable',
        reasons.map((reason) => reason.message).join('\n'),
        { reasons },
      )
  }
  /**
   * 构造设备侧确定性结构化交接包（统一用于跨 harness、换模型与同引擎换线程）：
   * 1. 权威看板索引（~2000 token 预算）；
   * 2. 旧经理最后 8 轮对话原文摘录（~5000 token 预算，读取失败优雅降级绝不阻断换绑）；
   * 3. 完整 manager_history 历史线程列表与 litch_sessions.read 向前翻页指针。
   */
  private async handoverPackage(
    record: ResetRecord,
    manager: Manager,
    newId: string,
    meta: {
      sourceThreadId: string
      sourceHarness: string
      targetHarness: string
      model: string | null
      effort: string | null
      permission: string | null
    },
  ): Promise<(eventId: string) => string> {
    const tree = this.owner.tree
    await this.owner.lines.refresh(manager.id)
    const lines = this.owner.board(manager.id).lines
    const sampled = new Set(lines.slice(0, 16).map((line) => line.threadId))
    const questions: Record<string, unknown>[] = []
    const checked = new Set<string>()
    let transcriptBlock: {
      available: boolean
      included: number
      oldestTurnId: string | null
      hasMore: boolean
      text: string
      reason?: string
    } = {
      available: false,
      included: 0,
      oldestTurnId: null,
      hasMore: false,
      text: '',
    }
    const readTranscript = async () => {
      try {
        const window = await tree.readWindow(meta.sourceThreadId, 8)
        const entries: HandoverTranscriptEntry[] = window.turns.map((turn) => {
          const items = Array.isArray(turn.items) ? turn.items : []
          const input = items
            .filter((item) => isObject(item) && item.type === 'userMessage')
            .flatMap((item) => (Array.isArray(item.content) ? item.content : []))
            .filter(
              (part) => isObject(part) && part.type === 'text' && typeof part.text === 'string',
            )
            .map((part) => parseSessionEvent(String(part.text)).rest || String(part.text))
            .join('\n')
          const status = typeof turn.status === 'string' ? turn.status : 'completed'
          const answer = status === 'inProgress' ? null : lastAnswer(turn)
          return {
            turnId: typeof turn.id === 'string' && turn.id ? turn.id : null,
            status,
            input,
            answer,
          }
        })
        const built = managerHandoverTranscript(entries, {
          maxTurns: 8,
          tokenBudget: 5000,
          hasMoreBefore: window.hasMore,
        })
        transcriptBlock = {
          available: true,
          included: built.included,
          oldestTurnId: built.oldestTurnId,
          hasMore: built.hasMore,
          text: built.text,
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        tree.host.log(`旧经理历史摘录读取失败，降级为仅看板索引与历史指针：${reason}`)
        transcriptBlock = {
          available: false,
          included: 0,
          oldestTurnId: null,
          hasMore: false,
          text: '',
          reason,
        }
      }
    }
    await Promise.all([
      readTranscript(),
      ...lines.slice(0, 16).map(async (line) => {
        try {
          const { thread } = await tree.read(line.threadId, true, 10)
          checked.add(line.threadId)
          for (const question of questionsOfHistory(
            thread,
            tree.store.ignoredQuestions(line.threadId),
            [],
            tree.store.questionSettlements(line.threadId),
          ))
            questions.push({
              threadId: line.threadId,
              questionId: question.sourceIds[0],
              title: question.title.slice(0, 40),
              status: '需读取该线核对',
            })
        } catch {
          questions.push({ threadId: line.threadId, status: '未知；需读取该线核对' })
        }
      }),
    ])
    return (eventId: string) => {
      const board = this.owner.board(manager.id)
      const deliveries = this.owner.store.deliveries(manager.id)
      const head = (entry: { id: string; title: string; status?: unknown; revision?: number }) => ({
        id: entry.id,
        title: entry.title.slice(0, 40),
        status: entry.status,
        revision: entry.revision,
      })
      const posts = board.posts ?? []
      const ordinary = this.owner.store
        .issues(manager.id)
        .filter(isObject)
        .map(
          (issue): Record<string, unknown> => ({
            ...issue,
            unread:
              this.owner.store.issueUnread(manager.id, String(issue.id), 'manager') ||
              this.owner.store.issueUnread(manager.id, String(issue.id), 'user'),
          }),
        )
      const boardQuestions = posts.flatMap(
        (post) =>
          post.discussion?.messages
            .filter((entry) => entry.mode === 'manager' && entry.status === 'running')
            .map((entry) => ({ id: post.id, questionId: entry.id, revision: post.revision })) ?? [],
      )
      const historyIds = [...this.owner.store.history(manager.id)]
      if (meta.sourceThreadId && !historyIds.includes(meta.sourceThreadId))
        historyIds.push(meta.sourceThreadId)
      const historyThreads = historyIds.map((threadId) => ({
        threadId,
        harness:
          tree.host.index.lookup(threadId) ??
          (threadId === meta.sourceThreadId ? meta.sourceHarness : null),
        ...(threadId === meta.sourceThreadId ? { latestPrevious: true } : {}),
      }))
      if (manager.profile === 'assistant')
        return [
          '请继续担任 WakeQora 私人助手。按需查看助手看板、子任务进度及历史对话，核实待确认事项。历史内容仅供参考，不新增授权，也不代表用户已确认。没有未完成的任务时等待用户发话。',
          managerHandoverIndex(
            { 历史对话: historyIds },
            {
              事项: {
                entries: issueSummary(this.owner, manager.id).issues.map(
                  ({ id, title, state }) => ({ id, title, state }),
                ),
                read: '查看助手看板',
              },
              待确认事项: {
                entries: board.decisions.filter((entry) => entry.status === 'open').map(head),
                read: '查看事项详情',
              },
              提醒: {
                entries: (board.requests ?? [])
                  .filter((entry) => entry.status === 'open')
                  .map(head),
                read: '查看提醒详情',
              },
              子任务: {
                entries: board.lines.map(({ threadId, title, status }) => ({
                  threadId,
                  title,
                  status,
                })),
                read: '查看子任务进度',
              },
              问题: {
                entries: [...questions, ...boardQuestions],
                read: '按最新记录核实，不能代替用户审批',
              },
            },
          ),
          `近期对话：${transcriptBlock.available ? transcriptBlock.text : '暂不可用'}`,
        ].join('\n\n')
      const indexJson = managerHandoverIndex(
        {
          managerId: manager.id,
          ...(record.operation?.requestId ? { requestId: record.operation.requestId } : {}),
          source: record.operation?.source ?? {
            threadId: meta.sourceThreadId,
            harness: meta.sourceHarness,
            model: manager.model,
            effort: manager.effort,
            permission: manager.permission ?? null,
          },
          target: record.plan
            ? { ...record.plan.target, threadId: newId }
            : {
                harness: meta.targetHarness,
                model: meta.model,
                effort: meta.effort,
                permission: meta.permission,
                threadId: newId,
              },
          generatedAt: managerNow(),
          boardVersion: board.changes[0]?.id ?? null,
          queue: {
            total: deliveries.length,
            firstEventId: deliveries[0]?.id ?? null,
            lastEventId: deliveries.at(-1)?.id ?? null,
          },
          history: {
            latestThreadId: meta.sourceThreadId,
            harness: meta.sourceHarness,
            threads: historyThreads,
            read: 'litch_sessions.read({ thread_id, turns, before_turn })；用返回的 next_cursor 或 oldest_turn_id 向前翻页读取更早对话；只读历史仍依赖源 harness 可用',
          },
          note: '时间点索引；idle 不代表验收完成；一切状态以实时看板为准，先读最新看板和工作线。子线审批须重新 read 后取得当前请求身份；此索引不携带执行器 requestId。',
        },
        {
          lines: {
            entries: board.lines.map((line) => ({
              threadId: line.threadId,
              title: line.title.slice(0, 40),
              status: checked.has(line.threadId) ? line.status : '未知',
              acceptance: '需核对',
              checkedAt: this.owner.lines.checkedAt.get(line.threadId) ?? null,
              pendingRequests: tree.pendingRequests(line.threadId).length,
            })),
            read: 'litch_sessions.list/read；litch_manager.summary',
          },
          // 未结束的 X-n：状态、现状首段与待办计数；待办本身在 issue_get 里
          issues: {
            entries: issueSummary(this.owner, manager.id).issues.map((row) => ({
              id: row.id,
              title: row.title.slice(0, 40),
              state: row.state,
              summary: row.summary ? Array.from(row.summary).slice(0, 60).join('') : null,
              todos: row.todos,
            })),
            read: 'litch_manager.summary/issue_get(id)',
          },
          decisions: {
            entries: board.decisions.filter((entry) => entry.status === 'open').map(head),
            read: 'litch_manager.summary/get(id)',
          },
          requests: {
            entries: (board.requests ?? []).filter((entry) => entry.status === 'open').map(head),
            read: 'litch_manager.summary/get(id)',
          },
          answeredPending: {
            entries: [...board.decisions, ...(board.requests ?? [])]
              .filter(
                (entry) =>
                  ['answered', 'replied', 'delivered'].includes(entry.status) &&
                  deliveries.some((event) => event.text.includes(entry.id)),
              )
              .map(head),
            read: 'litch_manager.get(id)；随后队列仍按顺序投递，勿重复执行业务指令',
          },
          suggestions: {
            entries: posts
              .filter((entry) => entry.kind === 'suggestion' && entry.fields.status === 'pending')
              .map(head),
            read: 'litch_manager.summary/post_get(id)',
          },
          unread: {
            entries: [
              ...posts.filter((entry) => entry.kind === 'report' && entry.unread).map(head),
              ...ordinary
                .filter(
                  (entry) =>
                    entry.unread || (entry.status !== 'closed' && entry.status !== 'resolved'),
                )
                .map((entry) => ({
                  id: entry.id,
                  title: String(entry.title).slice(0, 40),
                  status: entry.status,
                  revision: entry.revision,
                  unread: entry.unread,
                })),
            ],
            read: 'litch_manager.summary/issue_get(id)/post_get(id)',
          },
          questions: {
            entries: [
              ...questions,
              ...boardQuestions,
              ...board.lines
                .filter((line) => !sampled.has(line.threadId))
                .map((line) => ({ threadId: line.threadId, status: '未展开；需读取该线核对' })),
            ],
            read: 'litch_sessions.read(thread_id)；litch_manager.post_get(id)',
          },
        },
      )
      const transcriptSection = !transcriptBlock.available
        ? `Previous manager recent transcript (unavailable: ${transcriptBlock.reason ?? 'unknown'}).\nUse the live manager board and litch_sessions.read({ thread_id: "${meta.sourceThreadId}" }) once the source harness is available.`
        : transcriptBlock.included === 0
          ? `Previous manager recent transcript (${meta.sourceThreadId}): no prior turns.`
          : [
              `Previous manager recent transcript (${meta.sourceThreadId}, last ${transcriptBlock.included} turns${transcriptBlock.oldestTurnId ? `, oldest_turn_id=${transcriptBlock.oldestTurnId}` : ''}${transcriptBlock.hasMore && transcriptBlock.oldestTurnId ? `; call litch_sessions.read({ thread_id: "${meta.sourceThreadId}", turns: 8, before_turn: "${transcriptBlock.oldestTurnId}" }) to read earlier turns` : ''}):`,
              transcriptBlock.text,
            ].join('\n')
      return `${MANAGER_HANDOVER_PROMPT}\n\n[litch-manager-handover:${eventId}]\n${indexJson}\n\n${transcriptSection}`
    }
  }
  private async afterCommit(record: ResetRecord): Promise<void> {
    if (
      record.committed &&
      record.plan &&
      !record.sourceArchived &&
      transfersManagerTasks(record.plan.source.harness, record.plan.target.harness)
    ) {
      try {
        const source = await this.owner.tree.link(record.plan.source.harness)
        await source.request('thread/archive', { threadId: record.oldThreadId })
        const latest = this.owner.store.reset(record.managerId)
        if (!latest || latest.operation?.requestId !== record.operation?.requestId) return
        latest.sourceArchived = true
        this.owner.store.saveReset(latest)
      } catch (error) {
        this.owner.tree.host.log(`旧经理归档待重试：${String(error)}`)
      }
    }
    for (const group of record.cleanup ?? []) {
      try {
        await this.owner.questions.retireOwned(group.harness, group.threadIds)
        const latest = this.owner.store.reset(record.managerId)
        if (!latest || latest.operation?.requestId !== record.operation?.requestId) return
        latest.cleanup = (latest.cleanup ?? []).filter((one) => one.harness !== group.harness)
        this.owner.store.saveReset(latest)
      } catch (error) {
        this.owner.tree.host.log(`旧经理旁问释放待重试（${group.harness}）：${String(error)}`)
      }
    }
    if (record.handoverTurnId && !record.handoverSettled && record.committed) {
      const result = await this.owner.tree
        .read(record.committed.manager.threadId, true)
        .catch((error) => {
          this.owner.tree.host.log(`接班回合状态暂不可核对：${String(error)}`)
          return null
        })
      if (!result) return
      const { thread } = result
      const turn = (Array.isArray(thread.turns) ? thread.turns : []).find(
        (one) => isObject(one) && one.id === record.handoverTurnId,
      )
      if (!isObject(turn) || !['completed', 'failed', 'interrupted'].includes(String(turn.status)))
        return
      const latest = this.owner.store.reset(record.managerId)
      if (!latest?.operation || latest.operation.requestId !== record.operation?.requestId) return
      latest.handoverSettled = true
      latest.operation.handover = turn.status === 'completed' ? 'accepted' : 'failed'
      if (turn.status !== 'completed')
        latest.error =
          'The manager binding changed, but the handover turn failed or was interrupted.'
      else delete latest.error
      this.owner.store.saveReset(latest)
      this.owner.changed(record.managerId)
      this.owner.kick(record.managerId)
    }
  }
  /** 新经理完成任意一轮非原失败回合的成功回合时，自动消解残留的接班失败告警。 */
  onTurnCompleted(managerId: string, threadId: string, turn: unknown): void {
    const manager = this.owner.store.manager(managerId)
    if (!manager || manager.threadId !== threadId) return
    const record = this.owner.store.reset(managerId)
    if (!record?.operation?.committed || record.operation.handover !== 'failed') return
    if (
      !isObject(turn) ||
      turn.status !== 'completed' ||
      typeof turn.id !== 'string' ||
      !turn.id ||
      turn.id === record.handoverTurnId
    )
      return
    const previousError = record.error
    const oldEventId = record.handoverEventId
    this.owner.store.transaction(() => {
      const latest = this.owner.store.reset(managerId)
      if (!latest?.operation?.committed || latest.operation.handover !== 'failed') return
      const next: ResetRecord = {
        ...latest,
        handoverSettled: true,
        operation: { ...latest.operation, handover: 'accepted' },
      }
      delete next.error
      if (oldEventId) this.owner.store.dropDelivery(oldEventId)
      this.owner.store.saveReset(next)
      this.owner.store.record(
        managerId,
        'manager',
        'device',
        { handover: 'failed', ...(previousError ? { error: previousError } : {}) },
        { handover: 'accepted', resolvedByTurnId: turn.id },
        'Manager handover alert cleared after a completed turn',
      )
    })
    this.owner.changed(managerId)
    this.owner.kick(managerId)
    this.owner.tree.host.resumeManagerTasks?.()
  }
  /** 显式重跑接班首轮：不新建线程、不改变经理绑定，基于当前实时看板与交接包重新入队。 */
  async retryHandover(id: string): Promise<void> {
    const manager = this.owner.store.manager(id)
    if (!manager) throw new ManagerError('unknownManager', 'This manager does not exist.')
    if (manager.status !== 'active')
      throw new ManagerError('managerEnded', 'Only an active manager can retry handover.')
    if (this.held(manager.threadId)) throw this.busyError()
    const record = this.owner.store.reset(id)
    if (!record?.operation?.committed || record.operation.handover !== 'failed')
      throw new ManagerError('invalidManager', 'There is no failed handover to retry.')
    const buildHandover = await this.handoverPackage(record, manager, manager.threadId, {
      sourceThreadId: record.oldThreadId,
      sourceHarness: record.operation.source.harness,
      targetHarness: manager.harness,
      model: manager.model,
      effort: manager.effort,
      permission: manager.permission ?? null,
    })
    const nextEventId = `litch-manager-handover-retry-${randomUUID()}`
    const input = buildHandover(nextEventId)
    let updated = false
    this.owner.store.transaction(() => {
      const current = this.owner.store.manager(id)
      const latest = this.owner.store.reset(id)
      if (
        !current ||
        current.status !== 'active' ||
        current.threadId !== manager.threadId ||
        !latest?.operation?.committed ||
        latest.operation.handover !== 'failed'
      )
        return
      if (latest.handoverEventId) this.owner.store.dropDelivery(latest.handoverEventId)
      this.owner.store.enqueueFront(id, nextEventId, input)
      const next: ResetRecord = {
        ...latest,
        handoverEventId: nextEventId,
        handoverSettled: false,
        operation: { ...latest.operation, handover: 'pending' },
        ...(latest.committed ? { committed: { ...latest.committed, input } } : {}),
      }
      delete next.handoverTurnId
      delete next.error
      this.owner.store.saveReset(next)
      this.owner.store.record(
        id,
        'manager',
        'user',
        { handover: 'failed', ...(latest.error ? { error: latest.error } : {}) },
        { handover: 'pending', handoverEventId: nextEventId },
        'Manager handover retried',
      )
      updated = true
    })
    if (!updated) throw new ManagerError('invalidManager', 'There is no failed handover to retry.')
    this.owner.changed(id)
    this.owner.kick(id)
  }
  /** 显式忽略接班失败告警：清除错误并消解顶栏红字与红点，幂等。 */
  dismissHandover(id: string): void {
    const manager = this.owner.store.manager(id)
    if (!manager) throw new ManagerError('unknownManager', 'This manager does not exist.')
    const record = this.owner.store.reset(id)
    if (!record?.operation?.committed || record.operation.handover !== 'failed') return
    const previousError = record.error
    const oldEventId = record.handoverEventId
    this.owner.store.transaction(() => {
      const latest = this.owner.store.reset(id)
      if (!latest?.operation?.committed || latest.operation.handover !== 'failed') return
      const next: ResetRecord = {
        ...latest,
        handoverSettled: true,
        operation: { ...latest.operation, handover: 'accepted' },
      }
      delete next.error
      if (oldEventId) this.owner.store.dropDelivery(oldEventId)
      this.owner.store.saveReset(next)
      this.owner.store.record(
        id,
        'manager',
        'user',
        { handover: 'failed', ...(previousError ? { error: previousError } : {}) },
        { handover: 'accepted', dismissed: true },
        'Manager handover alert dismissed',
      )
    })
    this.owner.changed(id)
    this.owner.kick(id)
    this.owner.tree.host.resumeManagerTasks?.()
  }
  handoverStarted(managerId: string, eventId: string, turnId: string): void {
    const record = this.owner.store.reset(managerId)
    if (!record?.operation || record.handoverEventId !== eventId) return
    record.handoverTurnId = turnId
    this.owner.store.saveReset(record)
  }
  handoverFailed(managerId: string, eventId: string, error: unknown): void {
    const record = this.owner.store.reset(managerId)
    if (!record?.operation || record.handoverEventId !== eventId) return
    record.operation.handover = 'failed'
    record.error = `The manager binding changed, but handover delivery failed: ${String(error)}`
    this.owner.store.saveReset(record)
    this.owner.changed(managerId)
    this.owner.tree.host.resumeManagerTasks?.()
  }
  /** 应答可能丢失；先核对稳定输入身份，不能把超时等同于未执行。 */
  async reconcileHandover(manager: Manager, eventId: string, text: string): Promise<boolean> {
    const record = this.owner.store.reset(manager.id)
    if (!record?.operation || record.handoverEventId !== eventId) return false
    const { thread } = await this.owner.tree.read(manager.threadId, true)
    const turn = (Array.isArray(thread.turns) ? thread.turns : []).find(
      (one) =>
        isObject(one) &&
        Array.isArray(one.items) &&
        one.items.some(
          (item) =>
            isObject(item) &&
            item.type === 'userMessage' &&
            Array.isArray(item.content) &&
            item.content.some(
              (part) => isObject(part) && part.type === 'text' && part.text === text,
            ),
        ),
    )
    if (!isObject(turn) || typeof turn.id !== 'string') return false
    this.handoverStarted(manager.id, eventId, turn.id)
    return true
  }
  async close(): Promise<void> {
    this.closed = true
    await Promise.allSettled(this.jobs.values())
  }
}
