// 把 ACP 的 session/update 归并成 Codex 的回合与条目。实时（回合进行中）和回放（session/load）共用一套。
//
// ACP 的更新里没有回合：一次 session/prompt 从发出到应答是一个回合，由适配器建（begin）、按应答的
// stopReason 收尾（finish）。回放时没有 prompt，用户的话（user_message_chunk）开始一个新回合。

import { randomUUID } from 'node:crypto'
import type { LitchTurnOrigin } from '../../protocol/src/background-tasks.mjs'
import { isShellEventText } from '../../shared/src/background-shell.mjs'
import { canonical, type DynamicToolSpec } from './client-tools.mjs'
import {
  type AcpPlanStep,
  agyMcpCall,
  blockText,
  commandSummaryOf,
  contentText,
  diffChanges,
  exitCodeOf,
  fileChangeOf,
  isNormalizedTool,
  isUpdateSteps,
  itemStatus,
  mcpResult,
  normalizedToolTitle,
  planStepsFromUpdate,
  rawCommandOf,
  rawOutputText,
  terminalIds,
  toolInputSnapshot,
  toolItem,
  webSearchQueryOf,
} from './tools.mjs'

export interface AcpThread {
  id: string
  cwd: string
  name: string | null
  preview: string
  createdAt: number
  updatedAt: number
  forkedFromId: string | null
  // 临时线程只存在于适配器内存里，没有对应的 agent 会话。
  ephemeral: boolean
}
export interface AcpTurn {
  id: string
  items: any[]
  status: 'inProgress' | 'completed' | 'interrupted' | 'failed'
  error: { message: string; codexErrorInfo: null; additionalDetails: null } | null
  startedAt: number
  completedAt: number | null
  durationMs: number | null
}
export type Notify = (method: string, params: any) => void

/** 只从保留的首条输入取预览，不沿用原生会话的标题或截断后的内容。 */
export function firstPreview(turns: AcpTurn[]): string {
  const first = turns[0]?.items[0]
  if (first?.type !== 'userMessage') return ''
  return first.content
    .filter((part: any) => part?.type === 'text')
    .map((part: any) => part.text)
    .join('\n')
    .slice(0, 200)
}

/** 一次更新改了会话层面的什么：设置（模式、配置项）、命令清单、名字 */
export type SessionChange = 'settings' | 'commands' | 'name' | null

/** 回合怎么结束的：agent 应答的 stopReason，或者出错、被适配器收尾 */
export type TurnOutcome =
  | { stopReason: string; usage?: any }
  | { error: string }
  | { interrupted: true }

interface ToolState {
  item: any
  turn: AcpTurn
  startedMs: number
  declined: boolean
  /** 经 fs/write_text_file 写的、挂在这个调用上的改动（按路径） */
  writes: Map<string, any>
  /** 动态工具的条目已经对上了一次 MCP 调用（client-tools.mts），不再给别的调用认领 */
  claimed: boolean
  /** 首帧或更新帧捕获的 ACP 工具名（如 read_file、invoke_subagent） */
  name: string | null
  /** 首帧捕获的 ACP 工具大类（如 read、execute） */
  kind: string | null
  /** 条目是否已收尾（供 webSearch 等没有 status 字段的条目使用） */
  finished: boolean
}

/** 工具条目上的参数：agy 的 call_mcp_tool 只取 Arguments，外层的服务名、工具名不算参数 */
function toolArguments(update: any): unknown {
  const lazy = agyMcpCall(update)
  return lazy ? lazy.arguments : toolInputSnapshot(update)
}

/** 动态工具的条目，照上游的 dynamicToolCall（和别的入口一样） */
function dynamicItem(id: string, spec: DynamicToolSpec, args: unknown): any {
  return {
    type: 'dynamicToolCall',
    id,
    namespace: spec.namespace,
    tool: spec.tool,
    arguments: args ?? {},
    status: 'inProgress',
    contentItems: null,
    success: null,
    durationMs: null,
  }
}

type Breakdown = {
  totalTokens: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
}
const zero = (): Breakdown => ({
  totalTokens: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningOutputTokens: 0,
})

export class Projection {
  readonly thread: AcpThread
  readonly turns: AcpTurn[] = []
  active: AcpTurn | null = null
  /** agent 报的模式、配置项、模型（会话层面的设置，见 envelope.mts 的 settings） */
  modes: { currentModeId: string; availableModes: any[] } | null = null
  configOptions: any[] | null = null
  models: { currentModelId: string; availableModels: any[] } | null = null
  /** agent 报的斜杠命令（available_commands_update） */
  commands: any[] = []
  /** 用户改过名字（thread/name/set）之后，agent 报的标题不再盖掉它 */
  userNamed = false
  /**
   * 不是用户发起的回合是谁开的（backgroundTasks 扩展的 litchOrigin）：后台 shell 结束时适配器开的那一轮。
   * 不放在回合对象上（没声明扩展的连接不该看到），和回合一起存进库（AcpServer.saveTurns）
   */
  readonly origins = new Map<string, LitchTurnOrigin>()
  /** 各回合最新的步骤清单（原生 plan 更新与 agy update_steps 共用，供历史回放还原 turn/plan/updated） */
  readonly plans = new Map<string, AcpPlanStep[]>()
  /** agy 回合结尾的原生消息号。与回合一起保存，不作为客户端条目或回合字段发送。 */
  readonly forkAnchors = new Map<string, string>()
  /** 已被映射为计划更新并静默的工具调用（toolCallId -> 所属回合），同回合后续更新不生成噪音条目 */
  private readonly planTools = new Map<string, AcpTurn>()
  /** 回放中：用户的话开始新回合，不发通知 */
  private replaying = false
  // 正在流的那一段话或思考：别的条目一来就收尾
  private current: { item: any; messageId: string | null } | null = null
  // WorkBuddy 的整段定稿可能晚于工具开始，此时 current 已关闭。
  private workbuddyStream: { id: string; text: string } | null = null
  /** 回放时刚认出的后台结果那段话：紧跟着来的同一条消息的分块接着吞掉，中间隔了别的更新就不算了 */
  private eventChunk: { messageId: string | null } | null = null
  private readonly sessionMessages = new Map<string, any>()
  private counter = 0
  private readonly tools = new Map<string, ToolState>()
  private readonly startedMs = new Map<string, number>()
  // 正在等用户的审批，一件一个记号（见 waiting）
  private readonly approving = new Map<symbol, 'waitingOnApproval' | 'waitingOnUserInput'>()
  contextWindow: number | null = null
  private readonly total = zero()
  private last: Breakdown | null = null
  /** 回放时按 agent 收到的那句话找客户端当初发来的样子（AcpServer.remember） */
  private readonly recorded: (text: string) => { content: any[]; clientId: string | null } | null

  constructor(
    thread: AcpThread,
    recorded: (text: string) => { content: any[]; clientId: string | null } | null = () => null,
  ) {
    this.thread = thread
    this.recorded = recorded
  }

  /** 线程现在的状态，照上游 thread_status.rs：有回合在跑或者有审批在等是 active */
  status(): any {
    const activeFlags = [...new Set(this.approving.values())]
    return this.active || activeFlags.length ? { type: 'active', activeFlags } : { type: 'idle' }
  }

  /** 等用户审批的这段时间（work）线程标着在等，等完改回来 */
  async waiting<T>(
    notify: Notify,
    work: () => Promise<T>,
    kind: 'waitingOnApproval' | 'waitingOnUserInput' = 'waitingOnApproval',
  ): Promise<T> {
    const mark = Symbol('approval')
    this.approving.set(mark, kind)
    notify('thread/status/changed', { status: this.status() })
    try {
      return await work()
    } finally {
      if (this.approving.delete(mark)) notify('thread/status/changed', { status: this.status() })
    }
  }

  tool(toolCallId: string): ToolState | undefined {
    return this.tools.get(toolCallId)
  }

  hasActiveTools(): boolean {
    return [...this.tools.values()].some(
      (tool) =>
        tool.turn === this.active &&
        (tool.item.type === 'webSearch' ? !tool.finished : tool.item.status === 'inProgress'),
    )
  }

  /** 有界回读得到的后台观察快照：原地更新同一回合/条目，不把已读部分重新追加。 */
  backgroundSnapshot(id: string, updates: readonly unknown[], notify: Notify): void {
    const scratch = new Projection({ ...this.thread }, this.recorded)
    scratch.server = this.server
    const quiet: Notify = () => {}
    const time = Date.now()
    const turn = scratch.begin(quiet, time, 'backgroundTask', id)
    for (const update of updates) scratch.update(update, quiet)
    scratch.finish({ stopReason: 'end_turn' }, quiet, time, true)
    const index = this.turns.findIndex((existing) => existing.id === id)
    const before = this.turns[index]
    if (before) turn.startedAt = before.startedAt
    this.origins.set(id, 'backgroundTask')
    if (index < 0) {
      this.turns.push(turn)
      notify('turn/started', { turn: { ...turn, status: 'inProgress', items: [] } })
    } else this.turns[index] = turn
    for (const item of turn.items) {
      const previous = before?.items.find((existing) => existing.id === item.id)
      if (JSON.stringify(previous) === JSON.stringify(item)) continue
      if (!previous) notify('item/started', { turnId: id, item })
      notify('item/completed', { turnId: id, item })
    }
    for (const [key, tool] of scratch.tools) this.tools.set(key, tool)
    this.thread.updatedAt = Math.max(this.thread.updatedAt, Math.floor(time / 1000))
    // 完成的是这次观察，不是臆断原生任务完成；独立监视器继续显示不确定状态。
    notify('turn/completed', { turn })
  }

  /** 开一个回合。实时的由适配器在发 prompt 之前开；回放的由用户的话开。origin：不是用户发起的，谁开的 */
  begin(notify: Notify, time = Date.now(), origin?: LitchTurnOrigin, id?: string): AcpTurn {
    if (this.active) this.finish({ interrupted: true }, notify, time)
    const turn: AcpTurn = {
      id: id ?? `turn:${this.turns.length + 1}`,
      items: [],
      status: 'inProgress',
      error: null,
      startedAt: Math.floor(time / 1000),
      completedAt: null,
      durationMs: null,
    }
    this.startedMs.set(turn.id, time)
    if (origin) this.origins.set(turn.id, origin)
    this.turns.push(turn)
    this.active = turn
    this.last = null
    notify('turn/started', { turn })
    notify('thread/status/changed', { status: this.status() })
    return turn
  }

  /** 实时回合不能按历史条数编号：进行中的回合不进快照，重启后会重用编号。回放仍保留确定的编号。 */
  beginLive(notify: Notify, time = Date.now(), origin?: LitchTurnOrigin): AcpTurn {
    return this.begin(notify, time, origin, randomUUID())
  }

  /** 回合里用户的那句话：content 是客户端发来的样子，preview 取其中的字 */
  userMessage(content: any[], clientId: string | null, notify: Notify): void {
    const turn = this.active
    if (!turn) return
    const text = content
      .filter((part) => part?.type === 'text')
      .map((part) => part.text)
      .join('\n')
    if (!this.thread.preview) this.thread.preview = text.slice(0, 200)
    this.put(turn, { type: 'userMessage', id: `${turn.id}:user`, content, clientId }, true, notify)
  }

  /**
   * 手动压缩的回合（agy-compact.mts）：回合开头放一个压缩条目，回合正常结束时完成；
   * 失败、被打断的不发完成，客户端按“没压成”画
   */
  compaction(notify: Notify): void {
    const turn = this.active
    if (!turn) return
    this.put(turn, { type: 'contextCompaction', id: `${turn.id}:compaction` }, false, notify)
  }

  /** 进行中的回合是不是手动压缩 */
  compacting(): boolean {
    return this.active?.items[0]?.type === 'contextCompaction'
  }

  /** 插话：进行中的回合里再加一条用户的话，之后的正文另起一段 */
  steerMessage(content: any[], clientId: string | null, notify: Notify): void {
    const turn = this.active
    if (!turn) return
    this.closeCurrent(notify, false)
    this.put(
      turn,
      { type: 'userMessage', id: this.nextId(turn, 'user'), content, clientId },
      true,
      notify,
    )
  }

  private nextId(turn: AcpTurn, kind: string): string {
    return `${turn.id}:${kind}${++this.counter}`
  }

  private put(turn: AcpTurn, item: any, complete: boolean, notify: Notify): any {
    const index = turn.items.findIndex((entry) => entry.id === item.id)
    if (index < 0) {
      turn.items.push(item)
      notify('item/started', {
        turnId: turn.id,
        item:
          item.type === 'reasoning'
            ? { ...item, summary: [], content: [] }
            : item.type === 'agentMessage'
              ? { ...item, text: '' }
              : item,
      })
      if (item.type === 'reasoning')
        notify('item/reasoning/summaryPartAdded', {
          turnId: turn.id,
          itemId: item.id,
          summaryIndex: 0,
        })
    } else turn.items[index] = item
    if (complete) notify('item/completed', { turnId: turn.id, item })
    return item
  }

  // 收尾正在流的那一段。话后面还有别的（工具、思考、插话）是过程说明，回合结束时还开着的是最终回答。
  closeCurrent(notify: Notify, final: boolean): void {
    const current = this.current
    this.current = null
    const turn = this.active
    if (!current || !turn) return
    if (current.item.type === 'agentMessage')
      current.item.phase = final ? 'final_answer' : 'commentary'
    notify('item/completed', { turnId: turn.id, item: current.item })
  }

  private stream(kind: 'message' | 'thought', chunk: any, notify: Notify): void {
    const turn = this.active
    const text = blockText(chunk?.content)
    if (!turn || !text) return
    if (
      this.server === 'workbuddy' &&
      kind === 'message' &&
      chunk.content?.type === 'text' &&
      this.workbuddyEcho(chunk._meta, text)
    )
      return
    const messageId = typeof chunk.messageId === 'string' ? chunk.messageId : null
    const type = kind === 'message' ? 'agentMessage' : 'reasoning'
    const current = this.current
    const continues =
      current?.item.type === type &&
      (messageId === null || current.messageId === null || current.messageId === messageId)
    if (!continues) {
      this.closeCurrent(notify, false)
      const id = this.nextId(turn, kind === 'message' ? 'msg' : 'think')
      const item =
        type === 'agentMessage'
          ? { type, id, text: '', phase: 'final_answer', memoryCitation: null }
          : { type, id, summary: [''], content: [] }
      this.put(turn, item, false, notify)
      this.current = { item, messageId }
    }
    const item = (this.current as { item: any }).item
    if (type === 'agentMessage') {
      item.text += text
      notify('item/agentMessage/delta', { turnId: turn.id, itemId: item.id, delta: text })
      if (!this.replaying && text.trim()) this.onAgentText?.(turn.id)
    } else {
      item.summary[0] += text
      notify('item/reasoning/summaryTextDelta', {
        turnId: turn.id,
        itemId: item.id,
        summaryIndex: 0,
        delta: text,
      })
    }
  }

  // 2.191.6 的 v1 出口把增量和完整 agent_message 都转为 chunk，只有定稿带时间戳。
  // 仅跳过同一模型消息逐字相同的定稿，不按内容合并相邻增量或历史里的独立消息。
  private workbuddyEcho(meta: any, text: string): boolean {
    const id = meta?.['codebuddy.ai/llmMessageId']
    if (typeof id !== 'string' || !id) return false
    if (typeof meta['codebuddy.ai/timestamp'] === 'string') {
      const previous = this.workbuddyStream
      if (previous?.id !== id) return false
      this.workbuddyStream = null
      return previous.text === text
    }
    if (this.workbuddyStream?.id === id) this.workbuddyStream.text += text
    else this.workbuddyStream = { id, text }
    return false
  }

  // 回放时用户的话：上一回合 agent 已经答过了就收尾、另起一回合；话分几块来的接在一起
  private replayUser(chunk: any): void {
    const text = blockText(chunk?.content)
    const turn = this.active
    const last = turn?.items.at(-1)
    const quiet: Notify = () => {}
    const messageId = typeof chunk?.messageId === 'string' ? chunk.messageId : null
    // 后台 shell 结束时适配器交给 agent 的那段话：另起一轮，记成后台任务唤醒的，不画成用户的话。
    // 分几块来的，紧跟着的后几块也吞掉（带消息号的要同一条）；之后来的是用户真说的话
    const event = this.eventChunk
    this.eventChunk = null
    if (
      event &&
      (event.messageId === null || messageId === null || event.messageId === messageId)
    ) {
      this.eventChunk = event
      return
    }
    if (isShellEventText(text)) {
      if (turn) this.finish({ stopReason: 'end_turn' }, quiet, this.thread.updatedAt * 1000)
      this.begin(quiet, this.thread.updatedAt * 1000, 'backgroundTask')
      this.eventChunk = { messageId }
      return
    }
    if (turn && last?.type === 'userMessage' && turn.items.length === 1) {
      last.content[0].text += text
      return
    }
    if (turn) this.finish({ stopReason: 'end_turn' }, quiet, this.thread.updatedAt * 1000)
    this.begin(quiet, this.thread.updatedAt * 1000)
    this.userMessage([{ type: 'text', text, text_elements: [] }], null, quiet)
  }

  // 回放的用户消息定稿：照 agent 收到的那句话找客户端当初发来的样子
  private settleReplayedUser(turn: AcpTurn | null): void {
    const user = turn?.items[0]
    if (user?.type !== 'userMessage' || user.clientId !== null) return
    const recorded = this.recorded(String(user.content[0]?.text ?? ''))
    if (!recorded) return
    user.content = recorded.content
    user.clientId = recorded.clientId
  }

  /** 开始回放：之后的更新按历史来，不发通知，用户的话开新回合 */
  startReplay(): void {
    this.replaying = true
  }

  /** 回放完：最后一个回合收尾，用户消息换回客户端发来的样子，预览按头一句重算 */
  endReplay(): void {
    const quiet: Notify = () => {}
    if (this.active) this.finish({ stopReason: 'end_turn' }, quiet, this.thread.updatedAt * 1000)
    for (const turn of this.turns) {
      this.settleReplayedUser(turn)
      // 历史里没收尾的工具调用不会再有下文
      for (const item of turn.items) if (item.status === 'inProgress') item.status = 'completed'
    }
    this.thread.preview = firstPreview(this.turns) || this.thread.preview
    this.replaying = false
  }

  /** session/update 的一条。返回改了会话层面的什么（由 AcpServer 去通知） */
  update(update: any, notify: Notify): SessionChange {
    const kind = update?.sessionUpdate
    const quiet: Notify = () => {}
    const send = this.replaying ? quiet : notify
    if (kind !== 'user_message_chunk') this.eventChunk = null
    switch (kind) {
      case 'session_message':
      case 'session_message_chunk': {
        if (typeof update.messageId !== 'string') return null
        const before = this.sessionMessages.get(update.messageId) ?? { content: [] }
        const message =
          kind === 'session_message'
            ? { ...before, ...update }
            : { ...before, content: [...(before.content ?? []), update.content] }
        this.sessionMessages.set(update.messageId, message)
        const turn = this.active ?? this.turns.at(-1)
        if (turn)
          this.put(
            turn,
            {
              type: 'agentMessage',
              id: `acp-session-message:${update.messageId}`,
              text: `[${message.senderSessionId ?? '?'} → ${message.recipientSessionId ?? '?'}]\n${(message.content ?? []).map(blockText).join('')}`,
              phase: 'commentary',
              memoryCitation: null,
            },
            true,
            send,
          )
        return null
      }
      case 'user_message_chunk':
        // 实时回合里用户的话是适配器自己放的（客户端发来的样子），agent 回显的不再要
        if (this.replaying) this.replayUser(update)
        return null
      case 'agent_message_chunk':
        this.stream('message', update, send)
        return null
      case 'agent_thought_chunk':
        this.stream('thought', update, send)
        return null
      case 'tool_call':
      case 'tool_call_update':
        this.toolUpdate(update, send)
        return null
      case 'plan':
        if (this.active) {
          const plan: AcpPlanStep[] = (Array.isArray(update.entries) ? update.entries : []).map(
            (entry: any) => ({
              step: String(entry?.content ?? ''),
              status:
                entry?.status === 'in_progress'
                  ? 'inProgress'
                  : entry?.status === 'completed'
                    ? 'completed'
                    : 'pending',
            }),
          )
          this.recordPlan(this.active, plan, send)
        }
        return null
      case 'usage_update':
        this.usageUpdate(update, send)
        return null
      case 'available_commands_update':
        this.commands = Array.isArray(update.availableCommands) ? update.availableCommands : []
        return 'commands'
      case 'current_mode_update':
        if (this.modes && typeof update.currentModeId === 'string')
          this.modes.currentModeId = update.currentModeId
        return 'settings'
      case 'config_option_update':
        if (Array.isArray(update.configOptions)) this.configOptions = update.configOptions
        return 'settings'
      case 'session_info_update': {
        const updatedAt = Date.parse(String(update.updatedAt ?? ''))
        if (Number.isFinite(updatedAt))
          this.thread.updatedAt = Math.max(this.thread.updatedAt, Math.floor(updatedAt / 1000))
        if (typeof update.title !== 'string' || !update.title || this.userNamed) return null
        if (update.title === this.thread.name) return null
        this.thread.name = update.title
        return 'name'
      }
      default:
        return null
    }
  }

  /** 记录回合最新计划并在非回放时发送 turn/plan/updated */
  private recordPlan(turn: AcpTurn, plan: AcpPlanStep[], notify: Notify): void {
    if (plan.length > 0) this.plans.set(turn.id, plan)
    else this.plans.delete(turn.id)
    if (!this.replaying)
      notify('turn/plan/updated', {
        turnId: turn.id,
        explanation: null,
        plan,
      })
  }

  private toolUpdate(update: any, notify: Notify): void {
    const id = typeof update.toolCallId === 'string' ? update.toolCallId : null
    if (!id) return
    const trackedPlanTurn = this.planTools.get(id)
    if (
      (trackedPlanTurn && (!this.active || trackedPlanTurn === this.active)) ||
      isUpdateSteps(update)
    ) {
      const turn = trackedPlanTurn ?? this.active
      if (turn) {
        this.planTools.set(id, turn)
        const plan = planStepsFromUpdate(update)
        if (plan !== null) this.recordPlan(turn, plan, notify)
      }
      return
    }
    let state = this.tools.get(id)
    // 调用号只在一个回合里认：别的回合用过的同一个号（有的 agent 每回合从头数）是新的调用
    if (state && this.active && state.turn !== this.active) state = undefined
    const isNew = !state
    if (!state) {
      const turn = this.active
      if (!turn) return
      this.closeCurrent(notify, false)
      const itemId = `${turn.id}:tool:${id}`
      const spec = this.dynamicTool(update)
      const item = spec
        ? dynamicItem(itemId, spec, toolArguments(update))
        : toolItem(itemId, update, this.thread.cwd, this.server)
      // 历史可能只回放一帧 completed；仍先登记调用，再由 mergeTool 提取这帧的结果。
      if (item.type !== 'webSearch') item.status = 'inProgress'
      state = {
        item,
        turn,
        startedMs: Date.now(),
        declined: false,
        writes: new Map(),
        claimed: false,
        name: typeof update.name === 'string' ? update.name : null,
        kind: typeof update.kind === 'string' ? update.kind : null,
        finished: false,
      }
      this.tools.set(id, state)
      this.put(turn, item, false, notify)
      this.toolAdded()
    }
    const wasInProgress = state.item.status === 'inProgress'
    this.mergeTool(state, update, notify)
    if (!this.replaying && (isNew || wasInProgress))
      this.onToolUpdate?.({
        turnId: state.turn.id,
        toolCallId: id,
        item: state.item,
        update,
        startedMs: state.startedMs,
        isNew,
        declined: state.declined,
      })
  }

  /** 认出会话的动态工具（AcpServer 设，见 client-tools.mts 的 matchDynamicTool） */
  dynamicTool: (toolCall: any) => DynamicToolSpec | null = () => null
  /** 有了新的工具条目（AcpServer 设）：等着认领的 MCP 调用再找一遍 */
  toolAdded: () => void = () => {}
  /** 非回放回合收到工具创建或更新后通知（仅 agy 用于跟踪原生后台化工具） */
  onToolUpdate?: (event: {
    turnId: string
    toolCallId: string
    item: any
    update: any
    startedMs: number
    isNew: boolean
    declined: boolean
  }) => void
  /** 非回放回合输出新正文文本后通知 */
  onAgentText?: (turnId: string) => void
  /** 未识别条目被认领为动态工具时通知 */
  onToolClaimedDynamic?: (itemId: string) => void
  /** 回合收尾残留条目之后、发送 turn/completed 之前通知 */
  onTurnFinished?: (turnId: string, status: 'completed' | 'interrupted' | 'failed') => void

  /** harness 标识：MCP 条目的 server 记成它（AcpServer 设） */
  server = 'acp'

  // 一次 tool_call_update 并进条目。完成或失败时发 item/completed；命令的输出能接上的发增量。
  private mergeTool(state: ToolState, update: any, notify: Notify): void {
    const { item, turn } = state
    const done = update.status === 'completed' || update.status === 'failed'
    if (typeof update.name === 'string' && !state.name) state.name = update.name
    if (typeof update.kind === 'string' && !state.kind) state.kind = update.kind
    // 收过尾的不再改（有的 agent 收尾之后还会再推一遍）
    if (item.type === 'webSearch' ? state.finished : item.status !== 'inProgress') return
    if (item.type === 'webSearch') {
      const query = webSearchQueryOf(update)
      if (query) {
        item.query = query
        item.action = { type: 'search', query, queries: null }
      }
      if (!done) return
      state.finished = true
      notify('item/completed', { turnId: turn.id, item })
      return
    }
    // ACP 的更新可以只含 status，不能用末帧的缺省 content 擦掉先前收到的图片。
    if (item.type === 'mcpToolCall' && Array.isArray(update.content))
      item.result = mcpResult(update)
    if (item.type === 'mcpToolCall') {
      const mergedInput =
        update.rawInput !== undefined || update.args !== undefined
          ? toolArguments(update)
          : item.arguments
      const context = {
        ...update,
        name: update.name ?? state.name,
        kind: update.kind ?? state.kind,
        rawInput: mergedInput,
      }
      if (isNormalizedTool(context)) {
        const title = normalizedToolTitle(context)
        if (title && (title !== 'Read' || item.tool === 'Read')) {
          // 已有带行号的 Read 标题，不被后续不含行号的普通更新降级覆盖
          if (!(item.tool.includes(' #L') && !title.includes(' #L'))) item.tool = title
        }
      } else if (typeof update.title === 'string' && update.title !== `MCP Tool ${item.tool}`) {
        // agy 的 call_mcp_tool 标题是“MCP Tool <工具名>”，条目上的工具名已取自 rawInput，不拿标题覆盖。
        item.tool = update.title
      }
    }
    if ((update.rawInput !== undefined || update.args !== undefined) && item.type === 'mcpToolCall')
      item.arguments = toolArguments(update)
    if (
      (update.rawInput !== undefined || update.args !== undefined) &&
      item.type === 'dynamicToolCall' &&
      !state.claimed
    )
      item.arguments = toolArguments(update)
    if (item.type === 'commandExecution') {
      const command = rawCommandOf(update)
      if (command) item.command = command
      const summary = commandSummaryOf(update)
      if (summary) item.litchSummary = summary
      this.linkTerminals(state, update.content, notify)
      const text = contentText(update.content) || rawOutputText(update.rawOutput)
      if (text) this.commandOutput(item, turn, text, notify)
    } else if (item.type === 'fileChange' && Array.isArray(update.content)) {
      const changes = diffChanges(update.content, update.kind === 'delete')
      if (changes.length) item.changes = changes
    }
    if (!done) return
    state.finished = true
    const failed = update.status === 'failed'
    // 标准 MCP 条目只有 failed，没有命令和文件条目的 declined。
    item.status = state.declined
      ? item.type === 'mcpToolCall'
        ? 'failed'
        : 'declined'
      : itemStatus(update.status)
    if (item.type === 'commandExecution') {
      if (state.declined) Object.assign(item, { aggregatedOutput: null, exitCode: null })
      else {
        item.exitCode = item.exitCode ?? exitCodeOf(update.rawOutput, failed)
        if (item.exitCode !== 0) item.status = 'failed'
        item.durationMs = Math.max(0, Date.now() - state.startedMs)
      }
    } else if (item.type === 'fileChange') {
      if (!item.changes.length) item.changes = [...state.writes.values()]
    } else if (item.type === 'dynamicToolCall') {
      // 正常是 MCP 调用答完时就收了尾（finishDynamic）；到这里的是没调到我们这里就结束的（agent 取消了、出错了）
      const text = contentText(update.content)
      item.success = !failed
      item.contentItems = text ? [{ type: 'inputText', text }] : []
      item.durationMs = Math.max(0, Date.now() - state.startedMs)
    } else {
      item.result = Array.isArray(update.content) || !item.result ? mcpResult(update) : item.result
      item.error = state.declined
        ? { message: '工具调用未获允许' }
        : failed
          ? { message: contentText(update.content) || '工具调用失败' }
          : null
      item.durationMs = Math.max(0, Date.now() - state.startedMs)
    }
    // 回放的时长不是真的（调用和结果是一口气回放过来的）
    if (this.replaying && item.type !== 'fileChange') item.durationMs = null
    notify('item/completed', { turnId: turn.id, item })
  }

  // agent 每次推的多半是到现在为止的全部输出：能接上前一份的发新增的那段，接不上的只换掉
  //（协议的增量只能往后接，完成时的条目以全文为准）。
  private commandOutput(item: any, turn: AcpTurn, text: string, notify: Notify): void {
    const before = item.aggregatedOutput ?? ''
    if (text === before) return
    item.aggregatedOutput = text
    if (text.startsWith(before))
      notify('item/commandExecution/outputDelta', {
        turnId: turn.id,
        itemId: item.id,
        delta: text.slice(before.length),
      })
  }

  /** 我们的终端吐了一段输出：挂着这个终端、还在跑的命令条目接上 */
  terminalOutput(terminalId: string, delta: string, notify: Notify): void {
    for (const state of this.tools.values()) {
      const { item } = state
      if (item.status !== 'inProgress' || !this.linked.get(terminalId)?.has(item.id)) continue
      item.aggregatedOutput = (item.aggregatedOutput ?? '') + delta
      notify('item/commandExecution/outputDelta', { turnId: state.turn.id, itemId: item.id, delta })
    }
  }

  /** 终端到现在为止的输出（AcpServer 设）：命令条目刚挂上终端时先补上之前的那段 */
  terminalSoFar: (terminalId: string) => string = () => ''

  // 终端和命令条目的对应：工具内容里挂着终端时记下
  private readonly linked = new Map<string, Set<string>>()
  private linkTerminals(state: ToolState, content: unknown, notify: Notify): void {
    for (const terminalId of terminalIds(content)) {
      const items = this.linked.get(terminalId) ?? new Set<string>()
      if (items.has(state.item.id)) continue
      items.add(state.item.id)
      this.linked.set(terminalId, items)
      const before = this.terminalSoFar(terminalId)
      if (!before) continue
      state.item.aggregatedOutput = (state.item.aggregatedOutput ?? '') + before
      notify('item/commandExecution/outputDelta', {
        turnId: state.turn.id,
        itemId: state.item.id,
        delta: before,
      })
    }
  }

  /**
   * 权限请求里带的工具调用：已经有条目的并进去，还没有的照它建一个（有的 agent 先问再报调用）。
   * 返回它的状态，没有回合时是 undefined。
   */
  ensureTool(update: any, notify: Notify): ToolState | undefined {
    if (typeof update?.toolCallId !== 'string' || !this.active) return undefined
    const known = this.tools.get(update.toolCallId)
    if (known?.turn !== this.active) this.toolUpdate({ ...update, status: 'pending' }, notify)
    else this.mergeTool(known, { ...update, status: undefined }, notify)
    return this.tools.get(update.toolCallId)
  }

  /**
   * 一次动态工具的 MCP 调用进来了：在这一回合里找 agent 为它报的那条 tool_call，找到了就是这次调用的条目
   *（条目号就是交给执行方的 callId）。先找认出是这个工具的；再找没认出、但参数一样的普通工具条目
   *（Gemini CLI 在参数里有字符串 command 时拿命令当标题），找到的改画成 dynamicToolCall。都按报的先后取最早的。
   * 认领时把参数换成 MCP 调用带来的那份（有的 agent 不报参数），条目变了重发一次 item/started。没有返回 null。
   */
  claimDynamic(spec: DynamicToolSpec, args: unknown, notify: Notify): any | null {
    const turn = this.active
    if (!turn) return null
    const open = [...this.tools.values()].filter(
      (state) => state.turn === turn && !state.claimed && state.item.status === 'inProgress',
    )
    const wanted = canonical(args)
    const command = (args as any)?.command
    const state =
      open.find(
        ({ item }) =>
          item.type === 'dynamicToolCall' &&
          item.namespace === spec.namespace &&
          item.tool === spec.tool,
      ) ??
      open.find(
        ({ item }) =>
          item.type === 'mcpToolCall' &&
          // 报出了真实服务名的（agy 的 call_mcp_tool）是别的服务的调用，不按参数认领
          item.server === this.server &&
          ((wanted !== '{}' && canonical(item.arguments) === wanted) ||
            (typeof command === 'string' && command !== '' && item.tool === command)),
      )
    if (!state) return null
    state.claimed = true
    const before = JSON.stringify(state.item)
    if (state.item.type !== 'dynamicToolCall') {
      const index = turn.items.indexOf(state.item)
      state.item = dynamicItem(state.item.id, spec, args)
      if (index >= 0) turn.items[index] = state.item
      this.onToolClaimedDynamic?.(state.item.id)
    } else state.item.arguments = args ?? {}
    if (JSON.stringify(state.item) !== before)
      notify('item/started', { turnId: turn.id, item: state.item })
    return state.item
  }

  /** 认领不到 agent 报的 tool_call：这次调用另起一个条目。没有回合时返回 null */
  addDynamic(spec: DynamicToolSpec, args: unknown, notify: Notify): any | null {
    const turn = this.active
    if (!turn) return null
    this.closeCurrent(notify, false)
    const item = dynamicItem(this.nextId(turn, 'litch'), spec, args)
    this.tools.set(`litch:${item.id}`, {
      item,
      turn,
      startedMs: Date.now(),
      declined: false,
      writes: new Map(),
      claimed: true,
      name: null,
      kind: null,
      finished: false,
    })
    this.put(turn, item, false, notify)
    return item
  }

  /** 动态工具的调用答完了：条目照执行方的答复收尾（agent 之后报的完成不再改它） */
  finishDynamic(
    item: any,
    response: { success: boolean; contentItems: any[] },
    durationMs: number,
    notify: Notify,
  ): void {
    if (item.status !== 'inProgress') return
    const state = [...this.tools.values()].find((entry) => entry.item === item)
    if (!state) return
    item.status = response.success ? 'completed' : 'failed'
    item.success = response.success
    item.contentItems = response.contentItems
    item.durationMs = durationMs
    notify('item/completed', { turnId: state.turn.id, item })
  }

  /**
   * agent 经 fs/write_text_file 写了一个文件：挂到这一回合里还没收尾的改文件调用上（照路径对，对不上就是最近的那个）；
   * 没有这样的调用时单独记一个改文件条目。oldText 为 null 是新建的文件。
   */
  fileWritten(path: string, oldText: string | null, newText: string, notify: Notify): void {
    const turn = this.active
    if (!turn) return
    const change = fileChangeOf(path, oldText, newText)
    const open = [...this.tools.values()].filter(
      (state) =>
        state.turn === turn &&
        state.item.type === 'fileChange' &&
        state.item.status === 'inProgress',
    )
    const owner =
      open.find((state) => state.item.changes.some((entry: any) => entry.path === path)) ??
      open.at(-1)
    if (owner) {
      owner.writes.set(path, change)
      return
    }
    this.closeCurrent(notify, false)
    const item = {
      type: 'fileChange',
      id: this.nextId(turn, 'write'),
      status: 'completed',
      changes: [change],
    }
    this.put(turn, item, false, notify)
    notify('item/completed', { turnId: turn.id, item })
  }

  // usage_update：上下文里现在有多少词元、窗口多大。客户端拿 last.totalTokens 除以窗口算占用。
  private usageUpdate(update: any, notify: Notify): void {
    if (typeof update.size === 'number' && update.size > 0) this.contextWindow = update.size
    if (typeof update.used !== 'number') return
    this.last = { ...zero(), totalTokens: update.used, inputTokens: update.used }
    this.reportUsage(notify)
  }

  private reportUsage(notify: Notify): void {
    const turn = this.active ?? this.turns.at(-1)
    if (!turn || !this.last) return
    notify('thread/tokenUsage/updated', {
      turnId: turn.id,
      tokenUsage: {
        total: { ...this.total },
        last: { ...this.last },
        modelContextWindow: this.contextWindow,
      },
    })
  }

  // session/prompt 应答里的用量（这一回合一共用的）：累进总数；没收到过 usage_update 的回合拿它当这一次的
  private promptUsage(usage: any, notify: Notify): void {
    if (!usage || typeof usage.totalTokens !== 'number') return
    const turn: Breakdown = {
      totalTokens: usage.totalTokens,
      inputTokens:
        (usage.inputTokens ?? 0) + (usage.cachedReadTokens ?? 0) + (usage.cachedWriteTokens ?? 0),
      cachedInputTokens: usage.cachedReadTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      reasoningOutputTokens: usage.thoughtTokens ?? 0,
    }
    for (const key of Object.keys(turn) as Array<keyof Breakdown>) this.total[key] += turn[key]
    // 压缩回合的用量是写摘要那一次请求的，不是压完之后上下文里的；压完的占用等 agent 的 usage_update
    if (!this.compacting()) this.last ??= turn
    this.reportUsage(notify)
  }

  /** 用户拒绝了；命令没跑，MCP 工具按标准记为失败。 */
  decline(toolCallId: string): void {
    const state = this.tools.get(toolCallId)
    if (state) state.declined = true
  }

  /** 回合收尾：按 agent 的 stopReason（cancelled 是被打断），或者出错、被适配器收尾 */
  finish(outcome: TurnOutcome, notify: Notify, time = Date.now(), preserveTools = false): void {
    const turn = this.active
    if (!turn) return
    // 工具或插话会关闭之前的流，不能拿中途的思考或说明当作回合终点。
    const anchor = this.current?.messageId
    this.workbuddyStream = null
    this.closeCurrent(notify, true)
    if ('usage' in outcome) this.promptUsage(outcome.usage, notify)
    turn.status =
      'error' in outcome
        ? 'failed'
        : 'interrupted' in outcome || outcome.stopReason === 'cancelled'
          ? 'interrupted'
          : 'completed'
    if (this.server === 'agy' && turn.status === 'completed' && anchor && /^step-\d+$/.test(anchor))
      this.forkAnchors.set(turn.id, anchor)
    if ('error' in outcome)
      turn.error = { message: outcome.error, codexErrorInfo: null, additionalDetails: null }
    const compaction = turn.items[0]
    if (compaction?.type === 'contextCompaction' && turn.status === 'completed' && !this.replaying)
      notify('item/completed', { turnId: turn.id, item: compaction })
    for (const state of this.tools.values()) {
      const open =
        state.item.type === 'webSearch' ? !state.finished : state.item.status === 'inProgress'
      if (state.turn !== turn || !open) continue
      if (preserveTools) continue
      state.finished = true
      if (state.item.type === 'webSearch') {
        notify('item/completed', { turnId: turn.id, item: state.item })
        continue
      }
      state.item.status = state.declined
        ? state.item.type === 'mcpToolCall'
          ? 'failed'
          : 'declined'
        : turn.status === 'completed' && this.replaying
          ? 'completed'
          : 'failed'
      if (state.item.type === 'fileChange' && !state.item.changes.length)
        state.item.changes = [...state.writes.values()]
      if (state.item.type === 'dynamicToolCall') state.item.success ??= false
      if (state.item.type === 'mcpToolCall' && state.declined)
        state.item.error = { message: '工具调用未获允许' }
      notify('item/completed', { turnId: turn.id, item: state.item })
    }
    if (!this.replaying && !preserveTools) this.onTurnFinished?.(turn.id, turn.status)
    turn.completedAt = Math.floor(time / 1000)
    turn.durationMs = this.replaying
      ? null
      : Math.max(0, time - (this.startedMs.get(turn.id) ?? time))
    this.thread.updatedAt = Math.max(this.thread.updatedAt, turn.completedAt)
    this.active = null
    this.approving.clear()
    notify('turn/completed', { turn })
    notify('thread/status/changed', { status: this.status() })
  }

  /** 存进适配器库里的那一份（agent 回放不了历史时靠它，见 AcpServer.open） */
  snapshot(): AcpTurn[] {
    return this.turns.filter((turn) => turn.status !== 'inProgress')
  }

  /** 从库里存的那一份摆回来 */
  restore(
    turns: AcpTurn[],
    origins: Record<string, LitchTurnOrigin> = {},
    plans: Record<string, AcpPlanStep[]> = {},
    forkAnchors: Record<string, string> = {},
  ): void {
    this.turns.push(...turns)
    // 分叉只恢复留下的回合；来源、计划和下一次分叉的锚点也按同一边界截断。
    for (const { id } of turns) {
      const origin = origins[id]
      const plan = plans[id]
      const anchor = forkAnchors[id]
      if (origin) this.origins.set(id, origin)
      if (Array.isArray(plan) && plan.length > 0) this.plans.set(id, plan)
      if (typeof anchor === 'string' && /^step-\d+$/.test(anchor)) this.forkAnchors.set(id, anchor)
    }
  }
}
