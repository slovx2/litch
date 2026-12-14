// 跟踪 Antigravity 活跃回合内被原生后台化的工具（如 run_command、invoke_subagent），
// 以只读条目纳入 backgroundTasks 集合，让用户及时看到仍在拖住当前回合的原生后台任务。
import {
  AGY_NATIVE_BACKGROUND_PREFIX,
  type BackgroundTaskKind,
  type BackgroundTaskStatus,
  type LitchBackgroundTask,
  orderBackgroundTasks,
} from '../../protocol/src/background-tasks.mjs'
import { agyMcpCall, contentText, rawOutputText } from './tools.mjs'

/** 工具更新中明确表示已被 Antigravity 转为后台任务的标记 */
const BACKGROUND_MARKER =
  /\b(?:tool is running as a background task|running as a background task)\b/i

/** 常规只读/思考类工具不会仅因同一步并行工具调用就判定后台化，仅在出现显式标记时纳入 */
const PASSIVE_KINDS = new Set(['read', 'search', 'fetch', 'think', 'switch_mode'])

export interface NativeToolEvent {
  turnId: string
  toolCallId: string
  item: any
  update: any
  startedMs: number
  isNew: boolean
  declined: boolean
}

interface TrackedTool {
  taskId: string
  toolCallId: string
  turnId: string
  itemId: string
  kind: BackgroundTaskKind
  title: string
  startedAt: number
  markerOnly: boolean
  promoted: boolean
}

const singleLine = (value: unknown): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''

function isAgySubagent(update: any, item: any): boolean {
  const name = typeof update?.name === 'string' ? update.name.toLowerCase() : ''
  if (name === 'invoke_subagent' || name.includes('subagent')) return true
  const kind = typeof update?.kind === 'string' ? update.kind.toLowerCase() : ''
  if (kind === 'agent' || kind === 'subagent') return true
  const tool = typeof item?.tool === 'string' ? item.tool.toLowerCase() : ''
  return (
    tool === 'invoke_subagent' || tool.startsWith('invoke_subagent') || tool.startsWith('subagent')
  )
}

export function hasAgyBackgroundMarker(update: any): boolean {
  if (!update || typeof update !== 'object') return false
  const raw = update.rawOutput
  if (raw && typeof raw === 'object' && (raw.isBackground === true || raw.background === true))
    return true
  const texts = [
    contentText(update.content),
    rawOutputText(raw),
    typeof raw?.message === 'string' ? raw.message : '',
    typeof raw?.status === 'string' ? raw.status : '',
  ]
  return texts.some((text) => text && BACKGROUND_MARKER.test(text))
}

function nativeKind(update: any, item: any): BackgroundTaskKind | null {
  if (!item || typeof item !== 'object') return null
  // 排除由 Litch 管理的动态工具（含 litch_shell）、文件写入及第三方 MCP 工具调用
  if (item.type === 'dynamicToolCall' || item.type === 'fileChange') return null
  if (agyMcpCall(update)) return null
  if (item.type === 'commandExecution') return 'shell'
  if (item.type === 'mcpToolCall' && item.server === 'agy') {
    return isAgySubagent(update, item) ? 'agent' : 'other'
  }
  return null
}

function titleOf(kind: BackgroundTaskKind, update: any, item: any): string {
  if (kind === 'shell') {
    return singleLine(item?.command) || singleLine(update?.title) || 'Command'
  }
  if (kind === 'agent') {
    const role = singleLine(update?.rawInput?.Role ?? update?.rawInput?.role)
    const raw = singleLine(update?.title) || singleLine(item?.tool) || singleLine(update?.name)
    if (role && (!raw || raw.toLowerCase() === 'invoke_subagent'))
      return `invoke_subagent · ${role}`
    return raw || role || 'Subagent'
  }
  return singleLine(item?.tool) || singleLine(update?.title) || singleLine(update?.name) || 'Task'
}

function terminalStatus(item: any, declined: boolean): BackgroundTaskStatus {
  if (declined || item?.status === 'declined') return 'stopped'
  if (item?.status === 'completed') return 'completed'
  return 'failed'
}

export class AgyNativeBackground {
  private readonly tracked = new Map<string, Map<string, TrackedTool>>()
  private readonly records = new Map<string, Map<string, LitchBackgroundTask>>()
  private readonly changed: (threadId: string) => void
  private readonly now: () => number

  constructor(changed: (threadId: string) => void, now: () => number = Date.now) {
    this.changed = changed
    this.now = now
  }

  /** 返回该会话当前可见的原生后台任务（副本，按运行中在前、已结束在后排序） */
  tasks(threadId: string): LitchBackgroundTask[] {
    const map = this.records.get(threadId)
    if (!map?.size) return []
    return orderBackgroundTasks(map.values()).map((task) => ({ ...task }))
  }

  /** 活跃回合内收到工具创建或更新（仅非回放调用） */
  toolUpdate(threadId: string, event: NativeToolEvent): void {
    let dirty = false
    const { turnId, toolCallId, item, update, startedMs, isNew, declined } = event
    const active = this.tracked.get(threadId)

    // 信号 (a)：本回合在先前原生工具仍未完成时发起了新的工具调用，说明先前工具已被原生后台化
    if (isNew && active) {
      for (const candidate of active.values()) {
        if (candidate.turnId !== turnId || candidate.toolCallId === toolCallId) continue
        if (candidate.promoted || candidate.markerOnly) continue
        if (this.promote(threadId, candidate)) dirty = true
      }
    }

    let entry = active?.get(toolCallId)
    if (entry && entry.turnId !== turnId) {
      active?.delete(toolCallId)
      entry = undefined
    }

    if (isNew && !entry && item?.status === 'inProgress') {
      const kind = nativeKind(update, item)
      if (kind !== null) {
        const updateKind = typeof update?.kind === 'string' ? update.kind.toLowerCase() : ''
        const markerOnly = kind === 'other' && PASSIVE_KINDS.has(updateKind)
        entry = {
          taskId: `${AGY_NATIVE_BACKGROUND_PREFIX}${toolCallId}`,
          toolCallId,
          turnId,
          itemId: String(item.id ?? ''),
          kind,
          title: titleOf(kind, update, item),
          startedAt: startedMs,
          markerOnly,
          promoted: false,
        }
        const bucket = active ?? new Map<string, TrackedTool>()
        bucket.set(toolCallId, entry)
        if (!active) this.tracked.set(threadId, bucket)
      }
    }

    if (entry) {
      const nextTitle = titleOf(entry.kind, update, item)
      if (nextTitle && nextTitle !== entry.title) {
        entry.title = nextTitle
        if (entry.promoted) {
          const existing = this.records.get(threadId)?.get(entry.taskId)
          if (existing && existing.status === 'running' && existing.title !== nextTitle) {
            existing.title = nextTitle
            dirty = true
          }
        }
      }

      // 信号 (b)：工具自身输出/更新明确包含后台化标记
      if (!entry.promoted && item?.status === 'inProgress' && hasAgyBackgroundMarker(update)) {
        if (this.promote(threadId, entry)) dirty = true
      }

      // 工具完成：从在途移除；已晋升的同步转为终态
      if (item?.status !== 'inProgress') {
        this.tracked.get(threadId)?.delete(toolCallId)
        if (entry.promoted) {
          const status = terminalStatus(item, declined)
          if (this.settleTask(threadId, entry.taskId, status)) dirty = true
        }
      }
    }

    if (dirty) this.changed(threadId)
  }

  /** 信号 (a)：活跃回合在原生工具仍未完成时输出了新的正文文本 */
  agentText(threadId: string, turnId: string): void {
    const active = this.tracked.get(threadId)
    if (!active?.size) return
    let dirty = false
    for (const candidate of active.values()) {
      if (candidate.turnId !== turnId || candidate.promoted || candidate.markerOnly) continue
      if (this.promote(threadId, candidate)) dirty = true
    }
    if (dirty) this.changed(threadId)
  }

  /** 原先未识别的工具条目被认领为 Litch 动态工具（含 litch_shell）时撤销跟踪 */
  toolClaimedDynamic(threadId: string, itemId: string): void {
    let dirty = false
    const active = this.tracked.get(threadId)
    if (active) {
      for (const [callId, entry] of active) {
        if (entry.itemId !== itemId) continue
        active.delete(callId)
        if (entry.promoted && this.records.get(threadId)?.delete(entry.taskId)) dirty = true
      }
    }
    if (dirty) this.changed(threadId)
  }

  /** 回合结束或被中断时收尾本回合残留的运行态，避免僵尸项（须在 turn/completed 之前调用） */
  turnFinished(
    threadId: string,
    turnId: string,
    turnStatus: 'completed' | 'interrupted' | 'failed',
  ): void {
    const active = this.tracked.get(threadId)
    if (active) {
      for (const [callId, entry] of active) {
        if (entry.turnId === turnId) active.delete(callId)
      }
      if (!active.size) this.tracked.delete(threadId)
    }
    const map = this.records.get(threadId)
    if (!map?.size) return
    const endStatus: BackgroundTaskStatus = turnStatus === 'failed' ? 'failed' : 'stopped'
    let dirty = false
    for (const task of map.values()) {
      if (task.turnId === turnId && task.status === 'running') {
        if (this.settleTask(threadId, task.id, endStatus)) dirty = true
      }
    }
    if (dirty) this.changed(threadId)
  }

  /** agent 进程异常退出时将残留运行态统一收尾为 stopped */
  agentClosed(threadId: string): void {
    this.tracked.delete(threadId)
    const map = this.records.get(threadId)
    if (!map?.size) return
    let dirty = false
    for (const task of map.values()) {
      if (task.status === 'running' && this.settleTask(threadId, task.id, 'stopped')) dirty = true
    }
    if (dirty) this.changed(threadId)
  }

  /** 会话删除后清理内存记录 */
  deleteThread(threadId: string): void {
    this.tracked.delete(threadId)
    if (this.records.delete(threadId)) this.changed(threadId)
  }

  close(): void {
    this.tracked.clear()
    this.records.clear()
  }

  private promote(threadId: string, entry: TrackedTool): boolean {
    if (entry.promoted) return false
    entry.promoted = true
    const map = this.records.get(threadId) ?? new Map<string, LitchBackgroundTask>()
    const task: LitchBackgroundTask = {
      id: entry.taskId,
      kind: entry.kind,
      title: entry.title,
      status: 'running',
      ...(entry.itemId ? { itemId: entry.itemId } : {}),
      turnId: entry.turnId,
      startedAt: entry.startedAt,
    }
    map.set(task.id, task)
    this.records.set(threadId, map)
    this.prune(threadId)
    return true
  }

  private settleTask(threadId: string, taskId: string, status: BackgroundTaskStatus): boolean {
    const map = this.records.get(threadId)
    const task = map?.get(taskId)
    if (task?.status !== 'running') return false
    task.status = status
    task.endedAt = this.now()
    this.prune(threadId)
    return true
  }

  private prune(threadId: string): void {
    const map = this.records.get(threadId)
    if (!map) return
    const kept = orderBackgroundTasks(map.values())
    if (kept.length >= map.size) return
    const ids = new Set(kept.map((task) => task.id))
    for (const id of map.keys()) {
      if (!ids.has(id)) map.delete(id)
    }
  }
}
