import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  BACKGROUND_TASKS_NOTIFICATION,
  orderBackgroundTasks,
} from '../../protocol/src/background-tasks.mjs'
import { AGY_EXTERNAL_NAMESPACE } from '../../protocol/src/client-tools-agy-external.mjs'
import { EXTENSION } from '../../protocol/src/device.mjs'
import {
  type IdleCompactSnapshot,
  isIdleCompactTurnId,
  MANAGER_IDLE_COMPACT_EXTENSION,
} from '../../protocol/src/manager-idle-compact.mjs'
import { isolatedSkills } from '../../protocol/src/restricted-rules.mjs'
import { RESUME_TOOLS_CHANGED, type ResumeToolsSnapshot } from '../../protocol/src/resume-tools.mjs'
import type { AgyStartupGuard } from '../../shared/src/agy-account-proof.mjs'
import {
  type BackgroundReport,
  notificationWithBackground,
  notificationWithOrigin,
} from '../../shared/src/background-report.mjs'
import {
  BackgroundShells,
  backgroundShellEnabled,
  formatShellEvent,
  type ShellTask,
  shellEnv,
  withStopNotice,
} from '../../shared/src/background-shell.mjs'
import {
  AGY_ACP_SHELL_ENVIRONMENT,
  deviceAgyShellScope,
  deviceGithubConfigured,
  deviceGithubInjected,
  THREAD_ID_FILE_VARIABLE,
} from '../../shared/src/device-github-environment.mjs'
import { FilesystemRpc } from '../../shared/src/filesystem-rpc.mjs'
import { FuzzyFileSearch, FuzzySearchSessions } from '../../shared/src/fuzzy-session.mjs'
import type { JsonlLog } from '../../shared/src/log-file.mjs'
import { PowerObserver, powerThreads } from '../../shared/src/power-observer.mjs'
import { ProcessRpc } from '../../shared/src/process-rpc.mjs'
import { ProjectStore } from '../../shared/src/project-store.mjs'
import {
  BROADCAST_THREAD_NOTIFICATIONS,
  ProtocolError,
  ThreadNotFound,
} from '../../shared/src/protocol-contract.mjs'
import { QueueStore } from '../../shared/src/queue-store.mjs'
import { ServerRequests } from '../../shared/src/server-requests.mjs'
import type { RpcPeer, WireMessage } from '../../shared/src/types.mjs'
import { sleep } from '../../shared/src/util.mjs'
import { type AcpAgentId, agentId, BACKGROUND_SHELL_AGENTS } from './agent.mjs'
import { AGY_MAX_REPLAY_BYTES, AgyBackgroundWatch, agyNeedsReadback } from './agy-background.mjs'
import { AgyCatalog } from './agy-catalog.mjs'
import {
  AGY_COMMANDS_META,
  AGY_COMPACT_COMMAND,
  AGY_CONTEXT_META,
  type AgyContextUsage,
  hasCompactCommand,
  readContextUsage,
} from './agy-compact.mjs'
import { type AgyFailure, agyRpcFailure, agyTerminalFailure } from './agy-failure.mjs'
import { AgyNativeBackground } from './agy-native-background.mjs'
import { AGY_WAIT_RULE } from './agy-shell.mjs'
import { allowOnce, reportedMcpTool, requestPermission } from './approvals.mjs'
import {
  type Catalog,
  currentEffort,
  currentMode,
  currentModel,
  efforts,
  hasMode,
  models,
  modes,
  planMode,
  setEffort,
  setMode,
  setModel,
} from './catalog.mjs'
import { readTextFile, Terminals, writeTextFile } from './client-side.mjs'
import {
  AGY_MANAGER_BRIDGE,
  AgyBridgeListTimeoutError,
  ClientTools,
  dynamicToolSpecs,
  toolInstructions,
} from './client-tools.mjs'
import { AcpError, HandlerError, type RequestTiming } from './connection.mjs'
import { readAgentAuth, readAuth } from './controls.mjs'
import { present } from './declaration.mjs'
import { elicit } from './elicitation.mjs'
import { settings } from './envelope.mjs'
import { forkPoint, verifyFork } from './fork.mjs'
import { type AcpThread, type AcpTurn, firstPreview, Projection } from './projection.mjs'
import { dispatch } from './protocol.mjs'
import { AcpRuntime, type AgentHandle } from './runtime.mjs'
import { SessionAgents } from './session-agents.mjs'
import {
  SYSTEM_PROMPT_META,
  SYSTEM_PROMPT_OVERLAY,
  systemPromptMeta,
} from './session-instructions.mjs'
import { sessionOptions } from './session-options.mjs'
import { AcpStore } from './store.mjs'
import { TerminalLogin } from './terminal-login.mjs'
import { echoContent, promptContent, withStopNoticeBlocks } from './turn.mjs'
import { TurnTiming, timeAgentRequest, turnTimingLog } from './turn-timing.mjs'

// 调试用：CHA_ACP_TRACE 指向文件时逐行记录与客户端往来的协议消息，默认关闭。
const tracePath = process.env.CHA_ACP_TRACE
const trace = (direction: 'in' | 'out', message: unknown) => {
  if (tracePath) appendFileSync(tracePath, `${JSON.stringify({ direction, message })}\n`)
}

const EPHEMERAL_PREFIX = 'ephemeral-'
const AGY_SHELL_JOURNAL = 'backgroundShell'
const AGY_SHELL_RULE = 'backgroundShellRule'
/** 回合被打断时撤回挂着的审批用的原因 */
export const TURN_STOPPED = '回合已停止'

/** 打断之后等 agent 回 session/prompt 的时限，到点由适配器收尾 */
const INTERRUPT_WAIT_MS = 10_000
/** 强切账号停止旧工作时的总超时与单轮 cancel 宽限（可通过环境变量在测试中收紧）。 */
const agyForceSwitchTimeoutMs = (env: NodeJS.ProcessEnv): number => {
  const given = Number(env.CHA_AGY_FORCE_SWITCH_TIMEOUT_MS)
  return Number.isFinite(given) && given > 0 ? given : 25_000
}
const agyForceSwitchCancelGraceMs = (env: NodeJS.ProcessEnv): number => {
  const given = Number(env.CHA_AGY_FORCE_SWITCH_CANCEL_GRACE_MS)
  return Number.isFinite(given) && given >= 0 ? given : 3_000
}
const AGY_MEMORY_BACKGROUND_METHODS = new Set([
  'thread/backgroundTerminals/list',
  'thread/backgroundTerminals/terminate',
  'thread/backgroundTerminals/clean',
])
const ACCOUNT_STOP_BLOCKED_METHODS = new Set([
  'thread/start',
  'thread/fork',
  'turn/start',
  'turn/steer',
  'thread/compact/start',
  'litch/thread/compact/start',
  'thread/settings/update',
  'turn/settings/update',
  'thread/delete',
  'thread/backgroundTerminals/list',
  'thread/backgroundTerminals/terminate',
  'thread/backgroundTerminals/clean',
  'model/list',
  'config/read',
  'litch/acp/config/set',
  'litch/acp/auth/authenticate',
  'litch/acp/auth/continue',
  'litch/acp/auth/logout',
])

export interface LiveThread {
  projection: Projection
  /** 仅 agy：用户显式选了完全访问，所有工具审批按单次允许代答。 */
  agyFullAccess?: boolean
  /** 用户选了本会话允许的文件操作种类，只在会话打开期间记在 Litch。 */
  agyFileApprovals?: Set<string>
  /** 会话在第几个 agent 进程里接上了（runtime.mts 的 generation）；0 是还没接上 */
  generation: number
  /** 换了、还没交给 agent 的设置：下一回合开始前交 */
  pending: {
    model: string | null
    effort: string | null
    mode: 'plan' | 'default' | null
    agentMode?: string
    /** 切换成功才开始代答。用请求标识防止回合启动时的迟到应答覆盖后来的权限选择。 */
    grantAgyFullAccess?: symbol
  }
  /** 本进程里受理过的提交标识：同一条消息再发一遍回的是同一个回合 */
  submitted: Map<string, AcpTurn>
  /** 进行中的回合：提示词交没交给 agent、有没有被打断，done 在回合收尾（不管成败）时兑现 */
  running: Running | null
  /** 进计划模式之前的模式，出计划模式时换回去 */
  previousMode: string | null
  /** 发起当前回合的连接：客户端工具的调用先交给它（client-tools.mts） */
  starter: { turnId: string; peerId: string } | null
  /** 仅 agy 空底座会话：忙时收到的规则/工具更新，留待回合结束或下轮前应用。 */
  pendingOverlayRefresh?: 'overlay' | 'relaunch'
}

/** agy 的这些请求最多等多久（毫秒）。session/load 要回放整段历史、session/prompt 要等回合结束，不在其中 */
const AGY_REQUEST_TIMEOUT_MS = 60_000
const AGY_BOUNDED_METHODS = new Set([
  'session/new',
  'session/resume',
  'session/list',
  'session/set_config_option',
  'session/set_model',
  'session/set_mode',
])
/**
 * 交出提示词后多久一点动静都没有（没有更新、没有审批、没有应答），就去查 agy 的登录状态（毫秒）。
 * agy 平时几秒内就开始回思考或工具调用；登录失效的常驻进程会一直不回，回合永远等不到结束
 */
const agySilenceMs = (): number => {
  const given = Number(process.env.CHA_AGY_SILENCE_MS)
  return Number.isFinite(given) && given > 0 ? given : 90_000
}

/**
 * 收到 agy 独立错误帧后等待 session/prompt 正常返回的宽限时长（毫秒）。
 * 插话后若撞上上游模型报错，agy acp 可能让挂起的后续 session/prompt 永不返回；超时后主动取消并回收进程。
 */
const agyErrorGraceMs = (env: NodeJS.ProcessEnv): number => {
  const given = Number(env.CHA_AGY_ERROR_GRACE_MS)
  return Number.isFinite(given) && given > 0 ? given : 5_000
}

/** agy 接回阶段单次确认 MCP 工具清单的超时上限（默认 5 秒，绝不放宽默认等待）。 */
const agyBridgeConfirmMs = (env: NodeJS.ProcessEnv): number => {
  const given = Number(env.CHA_AGY_BRIDGE_TIMEOUT_MS)
  return Number.isFinite(given) && given > 0 ? Math.min(given, 5_000) : 5_000
}

/** agy 首次接回未广告模型目录时，发 prompt 前原地重探一次的短等待（毫秒）。 */
const agyCatalogRetryDelayMs = (env: NodeJS.ProcessEnv): number => {
  const given = Number(env.CHA_AGY_CATALOG_RETRY_DELAY_MS)
  return Number.isFinite(given) && given >= 0 ? Math.min(given, 2_000) : 300
}

/** 当前回合在最近一次用户输入或压缩起始条目之后，是否已经产生助手输出或工具条目。 */
function hasTurnOutputSincePrompt(turn: AcpTurn): boolean {
  const last = turn.items.at(-1)?.type
  return last !== undefined && last !== 'userMessage' && last !== 'contextCompaction'
}

/** 会话对外暴露的模型、强度、模式与可选清单摘要，用来判断接回是否改变了客户端可见设置。 */
function catalogSnapshot(catalog: Catalog): string {
  return JSON.stringify([
    currentModel(catalog),
    currentEffort(catalog),
    currentMode(catalog),
    models(catalog),
    efforts(catalog),
    modes(catalog),
  ])
}

const hasCatalogFields = (response: any): boolean =>
  Array.isArray(response?.configOptions) ||
  Boolean(response?.models && typeof response.models === 'object') ||
  Boolean(response?.modes && typeof response.modes === 'object')

/**
 * agy 接回阶段（未发送 prompt 前）的有限退避重试策略：
 * - turn：回合执行路径（不在会话锁内），覆盖普通消息、后台唤醒、定时触发与压缩，默认最多 4 次（750ms/2s/4s + ±15% 抖动），总预算 30s；
 * - control：持有会话锁的控制请求，短退避最多 2 次（500ms），总预算 12s，避免长时间占锁；
 * - none：后台只读回读，不重试。
 */
const AGY_TURN_RETRY_DELAYS_MS = [750, 2_000, 4_000]
const AGY_CONTROL_RETRY_DELAYS_MS = [500]
const AGY_TURN_RETRY_BUDGET_MS = 30_000
const AGY_CONTROL_RETRY_BUDGET_MS = 12_000

export interface AttachOptions {
  signal?: AbortSignal
  aborted?: () => boolean
  timing?: TurnTiming
  retry?: 'turn' | 'control' | 'none'
  unsubmittedKind?: 'userMessage' | 'turn'
  stats?: { attempts: number; resumeMs: number; confirmMs: number; totalMs: number }
}

interface AttachRetryPolicy {
  maxAttempts: number
  delaysMs: number[]
  jitter: boolean
  budgetMs: number
  confirmMs: number
}

function agyRetryPolicy(
  env: NodeJS.ProcessEnv,
  mode: 'turn' | 'control' | 'none',
): AttachRetryPolicy {
  const confirmMs = agyBridgeConfirmMs(env)
  if (mode === 'none')
    return { maxAttempts: 1, delaysMs: [], jitter: false, budgetMs: confirmMs, confirmMs }
  const customDelays = env.CHA_AGY_BRIDGE_RETRY_DELAYS_MS?.split(',')
    .map((part) => Number(part.trim()))
    .filter((value) => Number.isFinite(value) && value >= 0)
  const customBudget = Number(env.CHA_AGY_BRIDGE_RETRY_BUDGET_MS)
  if (mode === 'control') {
    const delaysMs = customDelays?.length ? customDelays.slice(0, 1) : AGY_CONTROL_RETRY_DELAYS_MS
    const budgetMs =
      Number.isFinite(customBudget) && customBudget > 0
        ? Math.min(customBudget, AGY_CONTROL_RETRY_BUDGET_MS)
        : AGY_CONTROL_RETRY_BUDGET_MS
    return {
      maxAttempts: 1 + delaysMs.length,
      delaysMs,
      jitter: !customDelays?.length,
      budgetMs,
      confirmMs,
    }
  }
  const delaysMs = customDelays?.length ? customDelays : AGY_TURN_RETRY_DELAYS_MS
  const budgetMs =
    Number.isFinite(customBudget) && customBudget > 0 ? customBudget : AGY_TURN_RETRY_BUDGET_MS
  return {
    maxAttempts: 1 + delaysMs.length,
    delaysMs,
    jitter: !customDelays?.length,
    budgetMs,
    confirmMs,
  }
}

function withJitter(ms: number, jitter: boolean): number {
  if (!jitter || ms <= 0) return ms
  const factor = 0.85 + Math.random() * 0.3
  return Math.max(1, Math.round(ms * factor))
}

function sleepWithSignal(
  ms: number,
  signal: AbortSignal,
  registerClose?: (wake: () => void) => () => void,
): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    let settled = false
    let unregisterClose: (() => void) | null = null
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      unregisterClose?.()
      resolve()
    }
    const timer = setTimeout(done, ms)
    timer.unref?.()
    signal.addEventListener('abort', done, { once: true })
    if (registerClose) unregisterClose = registerClose(done)
  })
}

function formatBridgeFailure(
  attempts: number,
  totalMs: number,
  unsubmittedKind?: 'userMessage' | 'turn',
): string {
  const duration = totalMs >= 1000 ? `${(totalMs / 1000).toFixed(1)}s` : `${Math.round(totalMs)}ms`
  if (unsubmittedKind === 'userMessage')
    return `Antigravity device tools are unavailable: Antigravity did not read the Litch MCP tool list after ${attempts} attempts (${duration}); your message was not sent.`
  if (unsubmittedKind === 'turn')
    return `Antigravity device tools are unavailable: Antigravity did not read the Litch MCP tool list after ${attempts} attempts (${duration}); the turn was not sent to Antigravity.`
  if (attempts > 1)
    return `Antigravity device tools are unavailable: Antigravity did not read the Litch MCP tool list after ${attempts} attempts (${duration}).`
  return 'Antigravity device tools are unavailable: Antigravity did not read the Litch MCP tool list.'
}

interface AgyErrorWatch {
  failed: Promise<never>
  error: Error | null
  arm(issue: AgyFailure): void
  clear(): void
  stop(): void
}

/** 算作 agent 在做这一回合的更新（命令清单、标题、模式这些会话层面的通知不算） */
const PROGRESS_UPDATES = new Set([
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan',
])

interface Running {
  timing: TurnTiming
  turn: AcpTurn
  abort: AbortController
  sent: boolean
  stopped: boolean
  done: Promise<void>
  /** 提示词交给 agent 之后兑现 true；没交出去就收尾的兑现 false。插话要等它 */
  accepted: Promise<boolean>
  /** 接上的 agent 进程和最近交出的一条 session/prompt：回合按最后这一条的应答收尾（插话见 steer） */
  agent: AgentHandle | null
  prompt: Promise<any> | null
  /** 交出提示词后 agent 有过动静（更新、反向请求）：agy 的静默看门狗据此不再追究 */
  heard: boolean
  agyModelError?: AgyFailure | undefined
  errorWatch?: AgyErrorWatch | null
  agyContext?: AgyContextUsage | undefined
}

/** 适配器库里记的会话摘要（经这个入口建过、打开过的会话） */
interface SessionRecord {
  id: string
  cwd: string
  name: string | null
  preview: string
  createdAt: number
  updatedAt: number
  forkedFromId: string | null
  /** 起过回合：没说过话的会话不进线程列表 */
  spoken: boolean
  userNamed: boolean
}

/** 会话发过话（有收了尾的回合）：Gemini 这时才把它写盘，换了进程才接得回来（session-agents.mts） */
const spoken = (live: LiveThread): boolean =>
  live.projection.turns.some((turn) => turn.status !== 'inProgress')

export class AcpServer {
  private readonly powerObserver = new PowerObserver()
  readonly agentId: AcpAgentId
  readonly store: AcpStore
  readonly projects: ProjectStore
  readonly queue: QueueStore
  readonly files = new FilesystemRpc()
  readonly processes = new ProcessRpc((command) => command)
  readonly search = new FuzzyFileSearch()
  readonly searches = new FuzzySearchSessions((peer, message) => peer.send(message))
  readonly peers = new Map<string, RpcPeer>()
  readonly subscriptions = new Map<string, Set<string>>()
  readonly live = new Map<string, LiveThread>()
  // 临时线程（客户端生成标题、摘要时用）：只在内存里，没有 agent 会话，无人订阅即卸载。
  readonly ephemeral = new Map<string, LiveThread>()
  readonly runtime: AcpRuntime
  private readonly agyManaged: AcpRuntime | null
  private readonly agyIsolated: AcpRuntime | null
  private readonly agyDeviceSocket: string
  private readonly agyThreadPrefix: string
  private readonly agyCatalog: AgyCatalog | null
  private readonly agyVerification = new Map<number, string>()
  /** 会话自己的 agent 进程（只用于 Gemini：新会话的第一回合和已注入的会话，见 session-agents.mts） */
  readonly agents: SessionAgents
  readonly terminals: Terminals
  /** 动态工具（含 Litch 的客户端工具）：按会话挂给 agent 的 MCP 桥 */
  readonly clientTools: ClientTools
  /**
   * 注入的后台 shell（shared/src/background-shell.mts）：给通用 ACP 和 agy。
   * 对应 harness 的 backgroundShell 关着时是 null；运行时退出会收掉它启动的命令。
   */
  readonly shells: BackgroundShells | null
  /** 后台任务的集合、回合的来历怎么加到给声明过 backgroundTasks 的连接的应答和通知上 */
  readonly report: BackgroundReport
  readonly agyBackground: AgyBackgroundWatch | null
  readonly agyNativeBackground: AgyNativeBackground | null
  private readonly backgroundReplays = new Map<
    string,
    { updates: any[]; bytes: number; overflow: boolean }
  >()
  private readonly unsolicited = new Map<
    string,
    { turn: AcpTurn; timer?: ReturnType<typeof setTimeout> }
  >()
  private readonly stoppedUnsolicited = new Set<string>()
  /** agy 忙时的各批完成合并，回合空闲后只启动一次接续。 */
  private readonly agyShellWake = new Map<string, ShellTask[]>()
  /** 会话即使已经取消订阅，仍可能有刚结束、尚在等日志落盘和合批的命令。 */
  private readonly agyPendingWake = new Set<string>()
  /** 各连接握手时声明认识的扩展：服务端主动给的扩展内容只发给声明过的连接 */
  readonly declared = new Map<string, Set<string>>()
  /** 本适配器进程的工具清单实例号与逐会话版本（对齐 ResumeTools 协议） */
  private readonly toolsInstance = randomUUID()
  private readonly toolsRevisions = new Map<string, number>()
  private readonly resumeToolsPeers = new Set<RpcPeer>()
  private closed = false
  private readonly closing = new AbortController()
  private accountStopping = false
  private accountStopPromise: Promise<void> | null = null
  private readonly accountStopAbort = new AbortController()
  private readonly loading = new Map<string, Promise<LiveThread>>()
  private readonly locks = new Map<string, Promise<unknown>>()
  /** 独立于协议请求锁的接回串行队列：防止后台 drive.attach 与并发 resume/settings 交错改写同一会话的桥。 */
  private readonly attachLocks = new Map<string, Promise<unknown>>()
  /** 按 agent 代次登记的退避唤醒回调：进程退出时立即唤醒正在该代次退避等待的重试，不继续起新进程。 */
  private readonly generationCloseWaiters = new Map<number, Set<() => void>>()
  private readonly terminalLogin = new TerminalLogin(() => this.runtime.terminalLogin())
  // 正在 session/load 回放的会话：这期间的更新归到这里
  private readonly replays = new Map<string, Projection>()
  /** ACP 草案的父子关联只在当前连接有效；子会话不能自行恢复或接收用户提示词。 */
  readonly children = new Map<string, { parent: string; generation: number; cancel: boolean }>()
  // agent 的会话清单，最近一次问来的（见 sessions）
  known = new Map<string, AcpThread>()
  // 问过技能清单的连接：命令清单变了给它们发 skills/changed
  private readonly skillPeers = new Map<string, RpcPeer>()
  // 发给客户端并等回答的请求（审批）：发给会话的全部订阅连接，先答的生效。
  private readonly requests = new ServerRequests((threadId, method, params) =>
    this.notify(threadId, method, params),
  )
  private readonly timingLog: JsonlLog | null
  private accountGuard?: AgyStartupGuard
  private readonly env: NodeJS.ProcessEnv

  constructor(
    home: string,
    env: NodeJS.ProcessEnv = process.env,
    timingLog: JsonlLog | null = turnTimingLog,
    agyThreadPrefix = 'agy:acp:',
    historyOnly = false,
  ) {
    this.timingLog = timingLog
    this.env = env
    this.agentId = agentId(env)
    this.agyDeviceSocket = env.LITCH_DEVICE_SOCKET ?? ''
    this.agyThreadPrefix = agyThreadPrefix
    this.store = new AcpStore(home, historyOnly)
    this.projects = new ProjectStore(this.store.db, {
      find: (id) => this.thread(id),
      recency: (ids) => {
        const times = ids.flatMap((id) => {
          const thread = this.thread(id)
          const archived = this.store.getMeta('thread', id)?.archived === true
          return thread && !thread.ephemeral && !archived ? [thread.updatedAt] : []
        })
        return times.length ? Math.max(...times) : null
      },
    })
    this.queue = new QueueStore(this.store.db)
    this.terminals = new Terminals(
      (sessionId, terminalId, delta) =>
        this.live
          .get(sessionId)
          ?.projection.terminalOutput(terminalId, delta, (method, params) =>
            this.notify(sessionId, method, params),
          ),
      this.agentId === 'agy' ? env : process.env,
    )
    this.shells =
      BACKGROUND_SHELL_AGENTS.has(this.agentId) && backgroundShellEnabled(env)
        ? new BackgroundShells(
            join(home, 'background-shell'),
            {
              changed: (threadId) => this.publishBackground(threadId),
              finished: (threadId, tasks) => this.shellFinished(threadId, tasks),
              ...(this.agentId === 'agy'
                ? {
                    environment: (threadId: string) => ({
                      ...shellEnv(threadId),
                      [AGY_ACP_SHELL_ENVIRONMENT]:
                        this.currentAgyAgent(threadId)?.managedAgyShell === false ? 'host' : '1',
                    }),
                  }
                : {}),
            },
            Date.now,
            this.agentId === 'agy'
              ? {
                  read: (id) => this.store.getMeta(AGY_SHELL_JOURNAL, id),
                  write: (id, tasks) => {
                    if (tasks.some((task) => task.continuation?.state === 'registered'))
                      this.agyPendingWake.add(id)
                    else this.agyPendingWake.delete(id)
                    if (tasks.length) this.store.setMeta(AGY_SHELL_JOURNAL, id, tasks)
                    else this.store.deleteMeta(AGY_SHELL_JOURNAL, id)
                  },
                }
              : undefined,
          )
        : null
    this.agyBackground =
      this.agentId === 'agy'
        ? new AgyBackgroundWatch({
            allowed: (id) => {
              const live = this.live.get(id)
              return (
                !this.closed &&
                !this.accountStopping &&
                !!live &&
                !live.running &&
                !live.projection.active &&
                this.subscribers(id).length > 0 &&
                this.store.getMeta('thread', id)?.archived !== true
              )
            },
            replay: (id) =>
              this.serial(id, async () => {
                const live = this.live.get(id)
                if (
                  this.closed ||
                  this.accountStopping ||
                  !live ||
                  live.running ||
                  live.projection.active ||
                  !this.agyBackground?.tasks(id).length
                )
                  return []
                const agent = await this.attach(live, { retry: 'none' })
                if (
                  this.closed ||
                  this.accountStopping ||
                  live.running ||
                  live.projection.active ||
                  !this.agyBackground?.tasks(id).length
                )
                  return []
                if (!agent.caps.loadSession) return null
                const capture = { updates: [] as any[], bytes: 0, overflow: false }
                this.backgroundReplays.set(id, capture)
                try {
                  const environment = sessionOptions(
                    this.store.getMeta('environment', id),
                    agent.caps,
                  )
                  const { servers, meta } = await this.equip(agent, id, this.clientTools.raw(id))
                  if (
                    this.closed ||
                    this.accountStopping ||
                    live.running ||
                    live.projection.active ||
                    !this.agyBackground?.tasks(id).length
                  )
                    return []
                  await this.ask(agent, 'session/load', {
                    sessionId: id,
                    cwd: live.projection.thread.cwd,
                    ...environment,
                    mcpServers: [...environment.mcpServers, ...servers],
                    ...meta,
                  })
                  if (
                    this.closed ||
                    this.accountStopping ||
                    live.running ||
                    live.projection.active ||
                    !this.agyBackground?.tasks(id).length
                  )
                    return []
                  return capture.overflow ? null : capture.updates
                } finally {
                  this.backgroundReplays.delete(id)
                }
              }),
            append: (id, updates, sourceTurnId) => {
              const live = this.live.get(id)
              if (
                this.closed ||
                this.accountStopping ||
                !live ||
                live.running ||
                live.projection.active ||
                !this.agyBackground?.tasks(id).length
              )
                return
              live.projection.backgroundSnapshot(
                `agy-background:${sourceTurnId}`,
                updates,
                (method, params) => this.notify(id, method, params),
              )
              this.save(live, true)
              this.saveTurns(live)
            },
            changed: (id) => this.publishBackground(id),
            expired: (id) =>
              this.notify(id, 'warning', { message: '未收到后台结果，可发消息询问' }),
          })
        : null
    this.agyNativeBackground =
      this.agentId === 'agy' ? new AgyNativeBackground((id) => this.publishBackground(id)) : null
    this.report = {
      declared: (peerId) => this.declared.get(peerId)?.has(EXTENSION.backgroundTasks) === true,
      tasks: (threadId) =>
        orderBackgroundTasks([
          ...(this.shells?.collection(threadId) ?? []),
          ...(this.agyBackground?.tasks(threadId) ?? []),
          ...(this.agyNativeBackground?.tasks(threadId) ?? []),
        ]),
      origin: (threadId, turnId) => this.live.get(threadId)?.projection.origins.get(turnId),
      wakes: true,
      ...(this.agentId === 'agy'
        ? {
            wakesFor: (threadId) =>
              !this.shellWakeBlocked(threadId) &&
              ((this.shells?.hasPendingWake(threadId) ?? false) ||
                (this.agyBackground?.tasks(threadId).length ?? 0) > 0),
          }
        : {}),
    }
    this.clientTools = new ClientTools(this)
    // own：会话自己的进程，退出时只收它那几个会话的终端
    const events = (own: boolean) => ({
      requestTiming: (id: string | number, method: string, params: any, agent: AgentHandle) => {
        const threadId = params?.sessionId
        const live = this.live.get(threadId)
        const permission = method === 'session/request_permission'
        const toolCallId = permission ? params?.toolCall?.toolCallId : undefined
        const fields = {
          requestId: id,
          method,
          generation: agent.generation,
          ...(typeof toolCallId === 'string' ? { toolCallId } : {}),
        }
        const timing =
          live?.generation === agent.generation ? live.running?.timing.request(fields) : undefined
        if (timing) return timing
        const log = this.timingLog
        if (!log || this.agentId !== 'agy' || !permission || typeof threadId !== 'string') return
        // 自发的审批也有记录，但已经收到 prompt 应答时不再归到原回合。
        const turnId =
          live?.generation === agent.generation && !live.running
            ? (live.projection.active?.id ?? null)
            : null
        return timeAgentRequest((event, details) => {
          log.write(`acp.${event}`, { harness: this.agentId, threadId, turnId, ...details })
        }, fields)
      },
      request: (method: string, params: any, agent: AgentHandle, signal: AbortSignal) =>
        this.agentRequest(method, params, agent, signal),
      notification: (method: string, params: any, agent: AgentHandle) =>
        this.agentNotification(method, params, agent),
      closed: (error: Error, agent: AgentHandle) => this.agentClosed(error, agent, own),
      retirable: (agent: AgentHandle) => this.idleIn(agent),
      beforeStart: (profile?: string) => {
        const check = this.accountGuard?.(profile)
        if (!check) return
        return async (candidate: AgentHandle) => {
          const proof = await readAgentAuth(this, candidate, () => !candidate.connection.closed)
          check(proof)
        }
      },
      ...(this.agentId === 'agy' ? { account: () => this.agyCatalog?.account() ?? '' } : {}),
    })
    const generations = { value: 0 }
    this.runtime = new AcpRuntime(home, events(this.agentId === 'agy'), env, generations)
    // 原生 run_command 继承进程环境，但不带会话号。同一账号的普通会话与经理树各共用一个进程。
    this.agyManaged =
      this.agentId === 'agy'
        ? new AcpRuntime(home, events(true), env, generations, false, true)
        : null
    // AGY 的自定义内容开关是进程级的。单独起受管进程，普通会话和经理保留原来的加载行为。
    const catalog =
      this.agentId === 'agy'
        ? new AgyCatalog(home, env, (agent, error) => this.failure(agent, error))
        : null
    this.agyCatalog = catalog
    this.agyIsolated = catalog
      ? new AcpRuntime(home, events(true), env, generations, false, true, () =>
          catalog.isolatedProfile(),
        )
      : null
    this.agents = new SessionAgents(this.runtime, {
      enabled: this.agentId === 'gemini',
      directory: join(home, 'session-agents'),
      create: (file) =>
        new AcpRuntime(
          home,
          events(true),
          { ...env, [THREAD_ID_FILE_VARIABLE]: file },
          generations,
        ),
      injected: (threadId) =>
        deviceGithubInjected(
          env.LITCH_DEVICE_GITHUB_HARNESS ?? '',
          threadId,
          env.LITCH_DEVICE_SOCKET ?? '',
        ),
      configured: () => deviceGithubConfigured(env.LITCH_DEVICE_SOCKET ?? ''),
    })
  }

  /** 已知的会话：打开着的、库里记着的、agent 清单里有的 */
  thread(id: string): AcpThread | null {
    const loaded = this.live.get(id) ?? this.ephemeral.get(id)
    if (loaded) return loaded.projection.thread
    const record = this.record(id)
    return record ? threadOf(record) : (this.known.get(id) ?? null)
  }

  record(id: string): SessionRecord | null {
    return this.store.getMeta('session', id)
  }

  /** 会话摘要记进库里：打开着的照内存里的写 */
  save(live: LiveThread, spoken?: boolean): void {
    const { thread, userNamed } = live.projection
    if (thread.ephemeral) return
    const before = this.record(thread.id)
    const record: SessionRecord = {
      id: thread.id,
      cwd: thread.cwd,
      name: thread.name,
      preview: thread.preview,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      forkedFromId: thread.forkedFromId,
      spoken: spoken ?? before?.spoken ?? false,
      userNamed,
    }
    if (JSON.stringify(before) !== JSON.stringify(record))
      this.store.setMeta('session', thread.id, record)
  }

  async handle(peer: RpcPeer, message: WireMessage): Promise<void> {
    if (
      this.powerObserver.handle(peer, message, (ids) =>
        powerThreads(
          ids,
          () => [
            ...this.live.keys(),
            ...this.ephemeral.keys(),
            ...(this.shells?.runningThreadIds() ?? []),
          ],
          (id) => {
            const live = this.live.get(id) ?? this.ephemeral.get(id)
            return {
              active: live?.projection.status().type === 'active',
              background: Boolean(
                this.shells?.collection(id).some((task) => task.status === 'running'),
              ),
            }
          },
        ),
      )
    )
      return
    if (tracePath && !this.peers.has(peer.id)) {
      const send = peer.send.bind(peer)
      peer.send = (outgoing) => {
        trace('out', outgoing)
        send(outgoing)
      }
    }
    trace('in', message)
    this.peers.set(peer.id, peer)
    if (!('method' in message)) {
      this.requests.answer(peer, message as any)
      return
    }
    if (!('id' in message)) return
    try {
      const params =
        message.params && typeof message.params === 'object' ? (message.params as any) : {}
      const bypassSerial =
        this.agentId === 'agy' && AGY_MEMORY_BACKGROUND_METHODS.has(message.method)
      if (this.closed) throw new ProtocolError(-32004, 'ACP 适配器已关闭')
      if (this.accountStopping && ACCOUNT_STOP_BLOCKED_METHODS.has(message.method))
        throw new ProtocolError(-32004, 'Antigravity 正在强制切换账号，旧账号工作已停止')
      const work = () => {
        if (this.closed) throw new ProtocolError(-32004, 'ACP 适配器已关闭')
        if (this.accountStopping && ACCOUNT_STOP_BLOCKED_METHODS.has(message.method))
          throw new ProtocolError(-32004, 'Antigravity 正在强制切换账号，旧账号工作已停止')
        return dispatch(this, peer, message.method, params)
      }
      const threadId = typeof params.threadId === 'string' ? params.threadId : null
      // 先撤销回读，再等同一会话的锁；已经在途的 load 必须排空后才交新 prompt。
      if (
        threadId &&
        [
          'turn/start',
          'thread/archive',
          'thread/delete',
          'thread/unsubscribe',
          'turn/interrupt',
          'thread/settings/update',
          'turn/settings/update',
        ].includes(message.method)
      )
        this.agyBackground?.stop(threadId)
      // 插话要等回合的提示词先交出去（AcpServer.steer），不占会话锁，免得挡住同时到的打断；
      // agy 的后台终端列表与停止是纯同步内存操作，绕开会话串行锁以免被阻塞回读挡住。
      const result =
        threadId && message.method !== 'turn/steer' && !bypassSerial
          ? await this.serial(threadId, work)
          : await work()
      peer.send({ id: message.id, result: this.shape(peer.id, result) } as any)
    } catch (error) {
      const code = error instanceof ProtocolError ? error.code : -32603
      const text = error instanceof Error ? error.message : String(error)
      // 会话不在这里不记：那是正常的应答（官方桌面端找置顶会话在哪台机器上时，拿别处的会话号向每个入口都问）
      if (!(error instanceof ThreadNotFound))
        console.error(`[${this.agentId}] ${message.method} 失败（${code}）: ${text}`)
      // 预览错误详情只返回给声明了该扩展的读取请求，其他错误保持原样。
      const data =
        error instanceof ProtocolError &&
        message.method === 'fs/readFile' &&
        this.declared.get(peer.id)?.has(EXTENSION.filePreview) &&
        'data' in error
          ? { data: error.data }
          : {}
      peer.send({ id: message.id, error: { code, message: text, ...data } } as any)
    } finally {
      // 这次请求可能让这条连接订阅了某个会话：把还在等人回答的请求补送给它
      this.requests.replay((threadId) => this.subscribers(threadId))
    }
  }

  private async serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(id) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(work)
    this.locks.set(id, next)
    try {
      return await next
    } finally {
      if (this.locks.get(id) === next) this.locks.delete(id)
    }
  }

  private async serialAttach<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.attachLocks.get(id) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(work)
    this.attachLocks.set(id, next)
    try {
      return await next
    } finally {
      if (this.attachLocks.get(id) === next) this.attachLocks.delete(id)
    }
  }

  subscribe(peer: RpcPeer, id: string): void {
    const ids = this.subscriptions.get(id) ?? new Set<string>()
    ids.add(peer.id)
    this.subscriptions.set(id, ids)
  }

  /** 只裁剪协议承载的 thread/turn/item 外壳，不碰消息正文和工具结果里的同名字段。 */
  private shape(peerId: string, value: any): any {
    const declared = this.declared.get(peerId)
    const keepCaps = declared?.has(EXTENSION.threadCapabilities) === true
    const keepSummary = declared?.has(EXTENSION.acpControls) === true
    if ((keepCaps && keepSummary) || !value || typeof value !== 'object') return value
    return this.shapeNode(value, keepCaps, keepSummary)
  }

  private shapeNode(value: any, keepCaps: boolean, keepSummary: boolean): any {
    if (!value || typeof value !== 'object') return value
    if (Array.isArray(value))
      return value.map((entry) => this.shapeNode(entry, keepCaps, keepSummary))
    const result = { ...value }
    if (!keepCaps && 'litchCapabilities' in result) delete result.litchCapabilities
    if (!keepSummary && result.type === 'commandExecution' && 'litchSummary' in result)
      delete result.litchSummary
    for (const key of ['thread', 'threadSettings', 'data', 'turns', 'turn', 'items', 'item'])
      if (key in result) result[key] = this.shapeNode(result[key], keepCaps, keepSummary)
    return result
  }

  notify(threadId: string | null, method: string, params: any): void {
    if (method === 'item/started') params = { startedAtMs: Date.now(), ...params }
    if (method === 'item/completed')
      params = { startedAtMs: null, completedAtMs: Date.now(), ...params }
    // 会话的新建、状态、改名、归档这些和上游一样发给所有连接；临时线程的除外
    const everyone =
      threadId === null ||
      (BROADCAST_THREAD_NOTIFICATIONS.has(method) && !threadId.startsWith(EPHEMERAL_PREFIX))
    for (const peer of this.peers.values())
      if (
        everyone ||
        (threadId !== null &&
          this.subscribers(threadId).some((subscriber) => subscriber.id === peer.id))
      ) {
        // 回合的来历与内嵌会话对象的后台任务只给声明了 backgroundTasks 的连接（另拷一份）
        const shaped = notificationWithBackground(
          this.report,
          peer.id,
          notificationWithOrigin(this.report, peer.id, threadId, method, params),
        )
        peer.send({
          method,
          params: this.shape(peer.id, threadId ? { threadId, ...shaped } : shaped),
        })
      }
  }

  /** 后台 shell 的集合变了：整份发给所有声明过 backgroundTasks 的连接（不只是订阅者，侧栏要标没打开的会话） */
  publishBackground(threadId: string): void {
    if (this.closed) return
    const params = {
      threadId,
      tasks: this.report.tasks(threadId),
      wakesOnFinish: this.report.wakesFor?.(threadId) ?? this.report.wakes,
    }
    for (const peer of this.peers.values())
      if (this.report.declared(peer.id))
        peer.send({ method: BACKGROUND_TASKS_NOTIFICATION.changed, params })
  }

  /** 订阅着这个线程、还连着的连接，按订阅的先后 */
  subscribers(threadId: string): RpcPeer[] {
    const ids = new Set(this.subscriptions.get(threadId) ?? [])
    const parent = this.children.get(threadId)?.parent
    if (parent) for (const peer of this.subscribers(parent)) ids.add(peer.id)
    return [...ids].flatMap((id) => this.peers.get(id) ?? [])
  }

  /** 只发给 targets 的反向请求（动态工具的调用）：有副作用，不补送给后来订阅的连接 */
  askClient(
    targets: RpcPeer[],
    threadId: string,
    method: string,
    params: unknown,
    signal: AbortSignal,
  ): Promise<any> {
    return this.requests.send(targets, threadId, method, () => params, {
      signal,
      replayable: false,
    })
  }

  // 向订阅了该线程的全部客户端发起反向请求（审批），先答的生效；signal 中止时撤回。
  call(threadId: string, method: string, params: any, signal?: AbortSignal): Promise<any> {
    return this.requests.send(
      this.subscribers(threadId),
      threadId,
      method,
      () => ({ threadId, turnId: this.live.get(threadId)?.projection.active?.id ?? '', ...params }),
      { signal, replayable: true },
    )
  }

  // ---------- 发给 agent ----------

  /** 向 agent 发请求；agent 回的错误换成协议错误，带上是哪个 agent 说的 */
  async ask(
    agent: AgentHandle,
    method: string,
    params: unknown,
    timing?: RequestTiming,
  ): Promise<any> {
    // agy 建会话、接回会话、改设置都很快；登录状态不对时它可能一直不应答，到点按失败报，不让新建会话一直转圈
    const limit =
      this.agentId === 'agy' && AGY_BOUNDED_METHODS.has(method) ? AGY_REQUEST_TIMEOUT_MS : undefined
    try {
      return await agent.connection.request(method, params, limit, timing)
    } catch (error) {
      throw this.failure(agent, error)
    }
  }

  private failure(agent: AgentHandle, error: unknown): ProtocolError {
    if (error instanceof ProtocolError) return error
    const name = agent.resolved.spec.displayName
    if (!(error instanceof AcpError))
      return new ProtocolError(-32603, error instanceof Error ? error.message : String(error))
    const issue = this.agentId === 'agy' ? agyRpcFailure(error) : null
    if (issue?.kind === 'verification') {
      this.noteAgyVerification(agent, issue.text)
      return new ProtocolError(-32603, `${name}：${issue.text}`)
    }
    // ACP 的 -32000 是“要先登录”：适配器不代为登录（会弹浏览器、要用户的账号），请用户在终端里登一次
    if (error.code === -32000) {
      const methods = (agent.caps.authMethods ?? [])
        .map((method: any) => method?.name ?? method?.id)
        .filter(Boolean)
        .join('、')
      // agy 在 Litch 里有登录入口（harness 设置的“账号”页）
      if (this.agentId === 'agy')
        return new ProtocolError(
          -32600,
          `${name} 未登录或登录已失效：请在 ${name} 设置的“账号”页登录，或在终端运行 agy acp --login。原话：${issue?.text ?? error.message}`,
        )
      return new ProtocolError(
        -32600,
        `${name} 需要先登录：请在终端里运行它完成登录${methods ? `（它支持：${methods}）` : ''}。原话：${error.message}`,
      )
    }
    const code = error.code === -32602 || error.code === -32601 ? error.code : -32603
    return new ProtocolError(code, `${name}：${issue?.text ?? error.message}`)
  }

  // ---------- agent 那边来的 ----------

  // 还没对上会话的更新（session/new 的应答之前就到了的那几条），会话建好后补上
  private readonly early = new Map<string, any[]>()

  /** 这个会话在跑的回合收到了 agent 的动静（看门狗见 watchSilence） */
  private heardFrom(sessionId: string, agent: AgentHandle): void {
    const running = this.live.get(sessionId)?.running
    if (running && running.agent === agent) running.heard = true
  }

  private clearAgyModelError(running: Running): void {
    running.agyModelError = undefined
    running.errorWatch?.clear()
  }

  private agyFailureUpdate(patch: any): AgyFailure | undefined {
    if (
      this.agentId === 'agy' &&
      patch?.sessionUpdate === 'agent_message_chunk' &&
      patch.content?.type === 'text' &&
      typeof patch.content.text === 'string'
    )
      return agyTerminalFailure(patch.content.text, patch._meta, patch.content._meta)
  }

  private agentNotification(method: string, params: any, agent: AgentHandle): void {
    if (method !== 'session/update') return
    const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : null
    if (!sessionId) return
    if (PROGRESS_UPDATES.has(params.update?.sessionUpdate)) this.heardFrom(sessionId, agent)
    const patch = params.update
    const rawIssue = this.agyFailureUpdate(patch)
    const live = this.live.get(sessionId)
    // 构造执行器阶段的独立警告只可能出现在本次 prompt 产出正文/思考/工具之前；
    // 助手回复中途引用的同名独立行仍按普通正文保留。
    const issue =
      rawIssue?.beforeOutput &&
      live &&
      live.generation === agent.generation &&
      live.running?.sent &&
      hasTurnOutputSincePrompt(live.running.turn)
        ? undefined
        : rawIssue
    // 历史回放没有实时 prompt 应答；保留说明，但仍不能把原始诊断带进正文。
    const safeUpdate = issue
      ? { sessionUpdate: patch.sessionUpdate, content: { type: 'text', text: issue.text } }
      : patch
    const capture = this.backgroundReplays.get(sessionId)
    if (capture) {
      capture.bytes += Buffer.byteLength(JSON.stringify(safeUpdate))
      if (capture.bytes <= AGY_MAX_REPLAY_BYTES) capture.updates.push(safeUpdate)
      else {
        capture.overflow = true
        capture.updates.length = 0
      }
      return
    }
    const scratch = this.replays.get(sessionId)
    if (scratch) {
      scratch.update(safeUpdate, () => {})
      return
    }
    if (!live || live.generation !== agent.generation) {
      const queued = this.early.get(sessionId) ?? []
      if (queued.length < 50) queued.push(safeUpdate)
      this.early.set(sessionId, queued)
      return
    }
    if (issue && live.running?.sent) {
      // 失败原因由回合收尾广播和保存；原始帧可能含凭据。
      live.running.timing.update(patch)
      live.running.agyModelError = issue
      live.running.errorWatch?.arm(issue)
    } else this.apply(live, safeUpdate)
  }

  private apply(live: LiveThread, update: unknown): void {
    const id = live.projection.thread.id
    const patch = update as any
    const running = live.running
    running?.timing.update(patch)
    if (
      this.agentId === 'agy' &&
      patch?.sessionUpdate === 'usage_update' &&
      running?.sent &&
      running.turn === live.projection.active
    )
      running.agyContext = readContextUsage(patch, running.turn.id, currentModel(live.projection))
    const content = ['agent_message_chunk', 'agent_thought_chunk'].includes(patch?.sessionUpdate)
    const newTool =
      ['tool_call', 'tool_call_update'].includes(patch?.sessionUpdate) &&
      typeof patch.toolCallId === 'string' &&
      !live.projection.tool(patch.toolCallId)
    if (
      this.agentId === 'agy' &&
      running?.sent &&
      running.agyModelError &&
      ((content &&
        patch.content?.type === 'text' &&
        typeof patch.content.text === 'string' &&
        patch.content.text.trim()) ||
        ((patch?.sessionUpdate === 'tool_call' || newTool) &&
          patch.status !== 'failed' &&
          patch.status !== 'cancelled'))
    ) {
      // 同一回合继续给出正文、思考或新工具进展时，说明 agent 已自己恢复。
      this.clearAgyModelError(running)
    }
    if (live.running) this.agyBackground?.observe(id, patch)
    // v1 没有自发回合的结束帧：仅对收到的正文/新工具建立回合，静默后收尾。
    // 元数据不触发回合；未来 v2 的 state_update/background 在此接显式状态，不靠静默判断。
    if (
      !live.projection.active &&
      !live.running &&
      !this.stoppedUnsolicited.has(id) &&
      (content || newTool)
    )
      this.beginUnsolicited(live)
    if (patch?.sessionUpdate === 'subagent_update') {
      this.childUpdate(live, patch)
      return
    }
    const compactable = hasCompactCommand(live.projection.commands)
    const previousModel =
      this.agentId === 'agy' && patch?.sessionUpdate === 'config_option_update'
        ? currentModel(live.projection)
        : undefined
    const change = live.projection.update(update, (method, params) =>
      this.notify(id, method, params),
    )
    if (change === 'settings') {
      if (previousModel !== undefined) this.checkAgyContextModel(live, previousModel)
      this.saveCatalog(live)
      this.notify(id, 'thread/settings/updated', { threadSettings: settings(this, live) })
    } else if (change === 'commands') {
      this.store.setMeta('commands', live.projection.thread.cwd, live.projection.commands)
      this.saveAgyCommands(live)
      // agy 能不能压缩跟着命令清单走（declaration.mts）：变了让客户端重读会话能力
      if (this.agentId === 'agy' && hasCompactCommand(live.projection.commands) !== compactable)
        this.notify(id, 'thread/settings/updated', { threadSettings: settings(this, live) })
      for (const peer of this.skillPeers.values())
        peer.send({ method: 'skills/changed', params: {} } as any)
    } else if (change === 'name') {
      this.save(live)
      this.notify(id, 'thread/name/updated', { threadName: live.projection.thread.name })
    }
    const spontaneous = this.unsolicited.get(id)
    if (spontaneous) {
      clearTimeout(spontaneous.timer)
      spontaneous.timer = setTimeout(() => {
        if (!live.projection.hasActiveTools()) this.finishUnsolicited(id)
      }, 250)
      spontaneous.timer.unref()
    }
    // 旧回合的晚到工具结果也要保存，否则重开会话会退回旧快照。
    if (!live.running && !live.projection.active) this.saveTurns(live)
  }

  private beginUnsolicited(live: LiveThread): void {
    const id = live.projection.thread.id
    if (this.store.getMeta('thread', id)?.archived) return
    this.agyBackground?.stop(id)
    const turn = live.projection.beginLive(
      (method, params) => this.notify(id, method, params),
      Date.now(),
      'backgroundTask',
    )
    this.unsolicited.set(id, { turn })
  }

  private finishUnsolicited(id: string, interrupted = false): void {
    const state = this.unsolicited.get(id)
    if (!state) return
    clearTimeout(state.timer)
    this.unsolicited.delete(id)
    const live = this.live.get(id)
    if (!live || live.projection.active !== state.turn) return
    live.projection.finish(
      interrupted ? { interrupted: true } : { stopReason: 'end_turn' },
      (method, params) => this.notify(id, method, params),
    )
    this.save(live, true)
    this.saveTurns(live)
  }

  private childUpdate(parent: LiveThread, update: any): void {
    const id = update.sessionId
    if (typeof id !== 'string' || !id || id === parent.projection.thread.id) return
    const previous = this.children.get(id)
    // 首次声明不得夺走已打开的普通会话，也不得改写其他父会话的归属。
    if (previous ? previous.parent !== parent.projection.thread.id : this.live.has(id)) return
    let ancestor: string | undefined = parent.projection.thread.id
    while (ancestor) {
      if (ancestor === id) return
      ancestor = this.children.get(ancestor)?.parent
    }
    const relation = previous ?? {
      parent: parent.projection.thread.id,
      generation: parent.generation,
      cancel: false,
    }
    relation.generation = parent.generation
    if ('capabilities' in update) relation.cancel = present(update.capabilities?.cancel)
    this.children.set(id, relation)
    let child = this.live.get(id)
    if (!child) {
      child = this.fresh({
        ...parent.projection.thread,
        id,
        name: null,
        preview: '',
        forkedFromId: null,
      })
      child.generation = parent.generation
      this.live.set(id, child)
      this.store.setMeta('thread', id, {
        parentThreadId: relation.parent,
        canAcceptDirectInput: false,
      })
    }
    child.generation = parent.generation
    if ('title' in update)
      child.projection.thread.name = typeof update.title === 'string' ? update.title : null
    if ('cwd' in update)
      child.projection.thread.cwd =
        typeof update.cwd === 'string' ? update.cwd : parent.projection.thread.cwd
    const notify = (method: string, params: any) => this.notify(id, method, params)
    if (['running', 'requires_action'].includes(update.state?.state) && !child.projection.active)
      child.projection.beginLive(notify)
    if (update.state?.state === 'idle' && child.projection.active) {
      child.projection.finish({ stopReason: update.state.stopReason ?? 'end_turn' }, notify)
      this.requests.reject((threadId) => threadId === id, TURN_STOPPED)
    }
    this.save(child, true)
    this.saveTurns(child)
    this.notify(id, 'thread/started', { thread: settings(this, child).thread })
  }

  private async agentRequest(
    method: string,
    params: any,
    agent: AgentHandle,
    signal: AbortSignal,
  ): Promise<unknown> {
    const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : ''
    this.heardFrom(sessionId, agent)
    const live = this.live.get(sessionId)
    if (this.agentId === 'agy' && live?.running?.sent && live.running.agent === agent)
      this.clearAgyModelError(live.running)
    const attached = live && live.generation === agent.generation ? live : null
    const notify = (name: string, value: any) => this.notify(sessionId, name, value)
    if (
      attached &&
      this.children.has(sessionId) &&
      !attached.projection.active &&
      ['session/request_permission', 'elicitation/create'].includes(method)
    )
      attached.projection.beginLive(notify)
    if (
      agent === this.agyIsolated?.current() &&
      (method.startsWith('terminal/') || method.startsWith('fs/'))
    )
      throw new ProtocolError(-32602, '受限 AGY 不提供写入与终端')
    switch (method) {
      case 'elicitation/create':
        if (!attached) return { action: 'cancel' }
        return elicit(this, attached, params, agent.resolved.spec.displayName, signal)
      case 'session/request_permission': {
        // 回放、或者会话不在这里打开着：没有人能答，当取消
        if (!attached || signal.aborted || this.stoppedUnsolicited.has(sessionId))
          return { outcome: { outcome: 'cancelled' } }
        // 设备或客户端工具的审批由执行方负责；这里只同意启动 MCP 调用本身。
        const deviceTool = this.clientTools.detectPermission(sessionId, params?.toolCall)
        const commandTool =
          deviceTool?.namespace === AGY_EXTERNAL_NAMESPACE && deviceTool.tool !== 'feishu'
        if (deviceTool && !commandTool) {
          // agy 的后台 start 在 MCP 执行入口另问实际的命令和目录。
          const once = allowOnce(params?.options)
          if (once === null) return { outcome: { outcome: 'cancelled' } }
          if (attached.projection.active) attached.projection.ensureTool(params.toolCall, notify)
          return { outcome: { outcome: 'selected', optionId: once } }
        }
        if (agent === this.agyIsolated?.current()) return { outcome: { outcome: 'cancelled' } }
        const mcp = commandTool
          ? { server: AGY_EXTERNAL_NAMESPACE, tool: deviceTool.tool }
          : reportedMcpTool(params?.toolCall, this.agentId === 'agy')
        if (this.children.has(sessionId) && params.toolCall)
          params = {
            ...params,
            toolCall: {
              ...params.toolCall,
              title: `[${attached.projection.thread.name ?? sessionId}] ${params.toolCall.title ?? ''}`,
            },
          }
        return requestPermission(this, attached, params, signal, mcp)
      }
      case 'fs/read_text_file':
        return readTextFile(params)
      case 'fs/write_text_file': {
        const written = await writeTextFile(params)
        attached?.projection.fileWritten(written.path, written.before, written.after, notify)
        return null
      }
      case 'terminal/create':
        return this.terminals.create(
          params,
          this.agentId === 'agy' ? (agent.managedAgyShell ? '1' : 'host') : undefined,
        )
      case 'terminal/output':
        return this.terminals.output(params)
      case 'terminal/wait_for_exit':
        return this.terminals.waitForExit(params)
      case 'terminal/kill':
        return this.terminals.kill(params)
      case 'terminal/release':
        return this.terminals.release(params)
      default:
        throw new HandlerError(-32601, `Method not found: ${method}`)
    }
  }

  probeAccount() {
    return readAuth(this)
  }

  accountBusy(): boolean {
    // 后台命令退出到唤醒开回合之间也不能关掉运行时。
    return (
      !!this.shells?.runningCount() ||
      !!this.agyPendingWake.size ||
      !!this.agyShellWake.size ||
      [...this.live.values()].some(
        (live) =>
          !!live.running ||
          !!live.projection.active ||
          !!this.agyBackground?.tasks(live.projection.thread.id).length,
      )
    )
  }

  /**
   * 仅由显式强制切换账号调用：先同步立起停止屏障并抑制任何续跑/唤醒，再在有界超时内停止
   * 当前共享账号的全部 agy 回合（普通、受管、隔离、自发与子会话）、后台看护、后台命令、
   * 模型目录探测与 ACP 进程，并确认它们已退出。失败时抛 ProtocolError(-32004)。
   */
  stopForAccountSwitch(
    options: { timeoutMs?: number; cancelGraceMs?: number } = {},
  ): Promise<void> {
    if (this.closed) return Promise.resolve()
    if (this.accountStopPromise) return this.accountStopPromise
    const timeoutMs =
      options.timeoutMs && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : agyForceSwitchTimeoutMs(this.env)
    const cancelGraceMs =
      options.cancelGraceMs !== undefined &&
      Number.isFinite(options.cancelGraceMs) &&
      options.cancelGraceMs >= 0
        ? options.cancelGraceMs
        : agyForceSwitchCancelGraceMs(this.env)
    const deadline = Date.now() + timeoutMs
    const remaining = () => Math.max(0, deadline - Date.now())
    const bounded = async <T,>(work: Promise<T>, label: string): Promise<T> => {
      const left = remaining()
      if (left <= 0) throw new ProtocolError(-32004, `停止 Antigravity ${label}超时，未切换账号`)
      let timer: NodeJS.Timeout | undefined
      try {
        return await Promise.race([
          work,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new ProtocolError(-32004, `停止 Antigravity ${label}超时，未切换账号`)),
              left,
            )
            timer.unref?.()
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
    }

    // 同步建立停止屏障，防止在首个 await 之前再接受新回合、后台唤醒或回读。
    this.accountStopping = true
    this.accountStopAbort.abort()
    this.agyBackground?.close()
    this.requests.reject(() => true, TURN_STOPPED)

    const cancelRegisteredShellWakes = () => {
      const shellThreads = new Set<string>([
        ...this.agyPendingWake,
        ...this.agyShellWake.keys(),
        ...this.live.keys(),
        ...(this.shells?.runningThreadIds() ?? []),
      ])
      for (const threadId of shellThreads) {
        this.stoppedUnsolicited.add(threadId)
        const pending = this.agyShellWake.get(threadId)
        if (pending) pending.length = 0
        if (this.shells) {
          for (const task of this.shells.list(threadId)) {
            if (task.continuation?.state === 'registered') this.shells.cancelWake(threadId, task.id)
          }
        }
      }
      this.agyShellWake.clear()
      this.agyPendingWake.clear()
    }

    cancelRegisteredShellWakes()
    if (this.shells) {
      for (const threadId of this.shells.runningThreadIds())
        this.shells.stopThread(threadId, 'user')
    }
    for (const id of [...this.unsolicited.keys()]) {
      this.stoppedUnsolicited.add(id)
      this.currentAgyAgent(id)?.connection.notify('session/cancel', { sessionId: id })
      this.finishUnsolicited(id, true)
    }

    const runningTurns: Promise<void>[] = []
    for (const [id, live] of this.live) {
      this.stoppedUnsolicited.add(id)
      const running = live.running
      if (running) {
        running.stopped = true
        running.abort.abort()
        running.errorWatch?.stop()
        const agent = this.currentAgyAgent(id)
        if (running.sent && agent && live.generation === agent.generation)
          agent.connection.notify('session/cancel', { sessionId: id })
        runningTurns.push(running.done.catch(() => {}))
      } else if (live.projection.active) {
        const child = this.children.get(id)
        const agent = child ? this.currentAgyAgent(child.parent) : this.currentAgyAgent(id)
        if (agent && (!child || (child.cancel && agent.generation === child.generation)))
          agent.connection.notify('session/cancel', { sessionId: id })
        live.projection.finish({ interrupted: true }, (method, params) =>
          this.notify(id, method, params),
        )
        this.saveTurns(live)
      }
    }

    const run = (async () => {
      if (runningTurns.length) {
        const grace = Math.min(cancelGraceMs, remaining())
        if (grace > 0) await within(Promise.allSettled(runningTurns), grace)
      }

      const stopSteps: Array<Promise<unknown>> = [
        this.terminalLogin.close(),
        this.shells?.close() ?? Promise.resolve(),
        this.agyCatalog?.close(false) ?? Promise.resolve(),
        this.agents.close(false),
        this.runtime.close(false, true),
        this.agyManaged?.close(false, true) ?? Promise.resolve(),
        this.agyIsolated?.close(false, true) ?? Promise.resolve(),
        this.terminals.closeAll(),
      ]
      try {
        await bounded(Promise.all(stopSteps), '旧账号工作')
      } catch (error) {
        if (error instanceof ProtocolError) throw error
        throw new ProtocolError(
          -32004,
          error instanceof Error ? error.message : '停止 Antigravity 旧账号工作失败',
        )
      }

      if (this.shells?.runningCount())
        throw new ProtocolError(-32004, '未能确认 Antigravity 后台命令已停止，未切换账号')

      this.agyCatalog?.flushRefresh()

      const drainTurns = [...this.live.values()].flatMap((live) =>
        live.running ? [live.running.done.catch(() => {})] : [],
      )
      if (drainTurns.length) await bounded(Promise.allSettled(drainTurns), '旧账号回合收尾')

      const inFlightLocks = [
        ...this.locks.values(),
        ...this.attachLocks.values(),
        ...this.loading.values(),
      ].map((p) => p.catch(() => {}))
      if (inFlightLocks.length) await bounded(Promise.allSettled(inFlightLocks), '会话状态排空')

      for (const [id, live] of this.live) {
        this.agyNativeBackground?.agentClosed(id)
        if (live.projection.active) {
          live.projection.finish({ interrupted: true }, (method, params) =>
            this.notify(id, method, params),
          )
          this.saveTurns(live)
        }
      }
      cancelRegisteredShellWakes()
      await bounded(this.clientTools.close(), '工具连接清理')

      if (this.accountBusy())
        throw new ProtocolError(-32004, '未能确认 Antigravity 旧账号工作全部停止，未切换账号')
    })()

    this.accountStopPromise = run
    return run
  }

  setAccountGuard(guard: AgyStartupGuard): void {
    this.accountGuard = guard
  }

  async ensureAccount(): Promise<void> {
    await this.runtime.agent()
  }

  /** 本机和远程统一使用 agy acp --login，不调用 ACP authenticate。 */
  async startTerminalLogin(methodId: string) {
    if (this.agentId !== 'agy' || methodId !== 'oauth-personal')
      throw new ProtocolError(-32602, 'agy 登录仅支持 Google 账号复制链接流程')
    return this.terminalLogin.start()
  }

  async continueTerminalLogin(attemptId: string, authorizationCode: string): Promise<void> {
    await this.terminalLogin.submit(attemptId, authorizationCode)
    this.accountChanged()
  }

  /**
   * 登录、退出之后：模型目录重新探测，常驻的 agent 进程闲下来就换新的。agy 只在启动时读登录状态，
   * 不换的话目录（新进程探测）给的是新账号的模型，会话（旧进程）却只认旧账号的，新建会话报“没有模型”
   */
  accountChanged(): void {
    this.agyVerification.clear()
    this.agyCatalog?.invalidate()
    this.store.deleteMeta('catalog', '')
    this.runtime.retire()
    this.agyManaged?.retire()
    this.agyIsolated?.retire()
  }

  private noteAgyVerification(agent: AgentHandle, text: string): void {
    if (this.agyRuntime(agent).isCurrentAccount(agent))
      this.agyVerification.set(agent.generation, text)
  }

  verificationFor(agent: AgentHandle): string | undefined {
    if (this.agyRuntime(agent).isCurrentAccount(agent))
      return this.agyVerification.get(agent.generation)
  }

  private agyRuntime(agent: AgentHandle): AcpRuntime {
    if (this.agyIsolated?.current() === agent) return this.agyIsolated
    return agent.managedAgyShell && this.agyManaged ? this.agyManaged : this.runtime
  }

  currentAgyAgent(threadId: string): AgentHandle | null {
    const generation = this.live.get(threadId)?.generation
    const isolated = this.agyIsolated?.current()
    if (isolated && isolated.generation === generation) return isolated
    const managed = this.agyManaged?.current()
    if (managed && managed.generation === generation) return managed
    const host = this.runtime.current()
    return host?.generation === generation ? host : null
  }

  async agyAgentFor(threadId: string): Promise<AgentHandle> {
    const current = this.currentAgyAgent(threadId)
    if (current) return current
    return (this.agyManaged ? await this.pickAgyRuntime(threadId) : this.runtime).agent()
  }

  /** 这个 agent 进程里没有在跑的回合、没有看着的后台任务：换掉它不影响谁 */
  private idleIn(agent: AgentHandle): boolean {
    for (const live of this.live.values()) {
      if (live.generation !== agent.generation) continue
      // 正在接上会话、还没交出提示词的回合不算占着：它接下来就用新进程。agy 自己开的回合（没有 running）算
      if (live.running ? live.running.sent : live.projection.active) return false
      if (this.agyBackground?.tasks(live.projection.thread.id).length) return false
    }
    return true
  }

  cancelTerminalLogin(attemptId: string): void {
    this.terminalLogin.cancel(attemptId)
  }

  // agent 进程退出了：在跑的回合按失败收尾，会话都要重新接上（下一回合时，见 attach）
  private agentClosed(error: Error, agent: AgentHandle, own: boolean): void {
    const closeWaiters = this.generationCloseWaiters.get(agent.generation)
    if (closeWaiters) {
      this.generationCloseWaiters.delete(agent.generation)
      for (const wake of [...closeWaiters]) wake()
    }
    this.agyVerification.delete(agent.generation)
    this.clientTools.clearGeneration(agent.generation)
    if (!own) void this.terminals.closeAll()
    for (const [id, live] of this.live) {
      if (live.generation !== agent.generation) continue
      live.running?.errorWatch?.stop()
      if (own) void this.terminals.closeAll(id)
      this.agyBackground?.stop(id)
      this.agyNativeBackground?.agentClosed(id)
      const spontaneous = this.unsolicited.get(id)
      clearTimeout(spontaneous?.timer)
      this.unsolicited.delete(id)
      live.generation = 0
      this.requests.reject((threadId) => threadId === id, error.message)
      if (live.projection.active) {
        live.projection.finish(
          this.accountStopping || live.running?.stopped
            ? { interrupted: true }
            : { error: `${agent.resolved.spec.displayName} 进程已退出：${error.message}` },
          (method, params) => this.notify(id, method, params),
        )
        this.saveTurns(live)
      }
    }
  }

  // ---------- 会话的打开、接上 ----------

  private fresh(thread: AcpThread): LiveThread {
    const projection = new Projection(thread, (text) => this.recall(thread.id, text))
    projection.terminalSoFar = (terminalId) => this.terminals.soFar(terminalId)
    projection.server = this.agentId
    projection.dynamicTool = (toolCall) => this.clientTools.detect(thread.id, toolCall)
    projection.toolAdded = () => this.clientTools.wake()
    if (this.agyNativeBackground) {
      const native = this.agyNativeBackground
      projection.onToolUpdate = (event) => native.toolUpdate(thread.id, event)
      projection.onAgentText = (turnId) => native.agentText(thread.id, turnId)
      projection.onToolClaimedDynamic = (itemId) => native.toolClaimedDynamic(thread.id, itemId)
      projection.onTurnFinished = (turnId, status) => native.turnFinished(thread.id, turnId, status)
    }
    return {
      agyFullAccess:
        this.agentId === 'agy' && this.store.getMeta('agyApproval', thread.id) === true,
      projection,
      generation: 0,
      pending: { model: null, effort: null, mode: null },
      submitted: new Map(),
      running: null,
      previousMode: null,
      starter: null,
    }
  }

  /** 打开会话（不订阅）。打开着的直接给；库里记着的照库里的摆回来，不起 agent；agent 清单里有的用 session/load 回放 */
  load(id: string): Promise<LiveThread> {
    const loaded = this.live.get(id) ?? this.ephemeral.get(id)
    if (loaded) return Promise.resolve(loaded)
    if (id.startsWith(EPHEMERAL_PREFIX)) return Promise.reject(new ThreadNotFound(id))
    const loading =
      this.loading.get(id) ??
      this.open(id).finally(() => {
        this.loading.delete(id)
      })
    this.loading.set(id, loading)
    return loading
  }

  private async open(id: string): Promise<LiveThread> {
    const record = this.record(id)
    if (record) {
      const live = this.fresh(threadOf(record))
      live.projection.userNamed = record.userNamed
      live.projection.restore(
        this.store.getMeta('turns', id) ?? [],
        this.store.getMeta('turnOrigins', id) ?? {},
        this.store.getMeta('turnPlans', id) ?? {},
        this.store.getMeta('forkAnchors', id) ?? {},
      )
      Object.assign(live.projection, this.store.getMeta('catalog', id) ?? {})
      live.projection.commands =
        (this.agentId === 'agy'
          ? this.store.getMeta(AGY_COMMANDS_META, id)?.commands
          : this.store.getMeta('commands', record.cwd)) ?? []
      this.live.set(id, live)
      return live
    }
    // 不是经这里建的会话：只认 agent 清单里有的（别的 harness 的会话号不为它去起 agent）
    let listed = this.known.get(id)
    if (!listed && this.runtime.current()?.caps.list) {
      // 清单查不出来时还不能断定会话不存在，保留 agent 的错误。
      await this.refreshAgentSessions(await this.runtime.agent(), false)
      listed = this.known.get(id)
    }
    if (!listed) throw new ThreadNotFound(id)
    const agent = await (this.agyManaged ? await this.pickAgyRuntime(id) : this.runtime).agent()
    const live = this.fresh({ ...listed })
    if (agent.caps.loadSession) {
      // 回放出历史；回放完会话就在这个 agent 进程里接上了
      const response = await this.replay(agent, live.projection, [])
      this.catalogFrom(live, response)
      live.generation = agent.generation
    }
    if (this.agentId !== 'agy')
      live.projection.commands = this.store.getMeta('commands', listed.cwd) ?? []
    this.live.set(id, live)
    return live
  }

  // session/load：agent 把历史以 session/update 一条条发回来，回放进 projection
  private async replay(
    agent: AgentHandle,
    projection: Projection,
    mcpServers: unknown[],
    meta: { _meta?: unknown } = {},
    environment = sessionOptions(
      this.store.getMeta('environment', projection.thread.id),
      agent.caps,
    ),
  ): Promise<any> {
    const { id, cwd } = projection.thread
    projection.startReplay()
    this.replays.set(id, projection)
    try {
      return await this.ask(agent, 'session/load', {
        sessionId: id,
        cwd,
        ...environment,
        mcpServers,
        ...meta,
      })
    } finally {
      this.replays.delete(id)
      projection.endReplay()
    }
  }

  private watchGenerationClose(generation: number, wake: () => void): () => void {
    let waiters = this.generationCloseWaiters.get(generation)
    if (!waiters) {
      waiters = new Set()
      this.generationCloseWaiters.set(generation, waiters)
    }
    waiters.add(wake)
    return () => {
      const current = this.generationCloseWaiters.get(generation)
      current?.delete(wake)
      if (current && !current.size) this.generationCloseWaiters.delete(generation)
    }
  }

  /**
   * 会话要在现在这个 agent 进程里接上（发提示词、改设置之前）。进程换过的：有 session/resume 的接回去，
   * 只有 session/load 的回放一遍（历史以适配器记的为准，回放的丢掉），都没有的接不上。
   */
  async attach(live: LiveThread, options: AttachOptions = {}): Promise<AgentHandle> {
    const id = live.projection.thread.id
    const policy = agyRetryPolicy(this.env, options.retry ?? 'control')
    const baseSignal = AbortSignal.any([this.closing.signal, this.accountStopAbort.signal])
    const signal = options.signal ? AbortSignal.any([baseSignal, options.signal]) : baseSignal
    const isStopped = () =>
      this.closed || this.accountStopping || signal.aborted || options.aborted?.() === true
    const startedAt = Date.now()
    const minNextAttemptMs = Math.min(1_500, policy.confirmMs)
    let lastFailed: {
      agent: AgentHandle
      error: AgyBridgeListTimeoutError
      attempts: number
    } | null = null

    const abortRetryOnDisconnect = (failed: NonNullable<typeof lastFailed>): never => {
      const totalMs = Date.now() - startedAt
      options.timing?.mark('attach.failed', {
        generation: failed.agent.generation,
        attempts: failed.attempts,
        maxAttempts: policy.maxAttempts,
        totalMs,
        outcome: 'disconnected',
      })
      throw new ProtocolError(-32603, 'Antigravity 进程已退出，未能确认工具清单。')
    }

    const abortRetryOnBudget = (failed: NonNullable<typeof lastFailed>): never => {
      const totalMs = Date.now() - startedAt
      options.timing?.mark('attach.failed', {
        generation: failed.agent.generation,
        attempts: failed.attempts,
        maxAttempts: policy.maxAttempts,
        totalMs,
        outcome: 'timeout',
      })
      throw new AgyBridgeListTimeoutError(
        formatBridgeFailure(failed.attempts, totalMs, options.unsubmittedKind),
        failed.error.closedEarly,
      )
    }

    for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
      if (isStopped()) throw new ProtocolError(-32603, '接回会话已取消。')
      if (attempt > 1 && lastFailed) {
        if (lastFailed.agent.connection.closed) abortRetryOnDisconnect(lastFailed)
        if (policy.budgetMs - (Date.now() - startedAt) < minNextAttemptMs)
          abortRetryOnBudget(lastFailed)
      }
      const outcome = await this.serialAttach(id, async () => {
        if (isStopped()) throw new ProtocolError(-32603, '接回会话已取消。')
        if (attempt > 1 && this.live.get(id) !== live)
          throw new ProtocolError(-32603, '会话已卸载，停止接回。')
        // 退避或排队等待后，发起新尝试前必须重检上次进程断连与重试预算：
        // 断连或停止绝不因重试起新进程；预算已过期则不再开始新的 session/resume。
        if (attempt > 1 && lastFailed) {
          if (lastFailed.agent.connection.closed) abortRetryOnDisconnect(lastFailed)
          if (policy.budgetMs - (Date.now() - startedAt) < minNextAttemptMs)
            abortRetryOnBudget(lastFailed)
        }
        let agent: AgentHandle
        try {
          if (this.closed || this.accountStopping) throw new Error('适配器正在关闭')
          const runtime = this.agyManaged
            ? await this.pickAgyRuntime(id)
            : await this.agents.pick(id, spoken(live))
          // pick 可能在等待前一个进程退出；关闭、停止或上次重试进程已断连时不再启动 agent。
          if (this.closed || this.accountStopping || isStopped()) throw new Error('接回会话已取消')
          if (attempt > 1 && lastFailed?.agent.connection.closed) abortRetryOnDisconnect(lastFailed)
          agent = await runtime.agent()
        } catch (error) {
          if (error instanceof ProtocolError) throw error
          throw new ProtocolError(-32603, error instanceof Error ? error.message : String(error))
        }
        if (attempt > 1 && lastFailed) {
          if (isStopped()) throw new ProtocolError(-32603, '接回会话已取消。')
          if (lastFailed.agent.connection.closed) abortRetryOnDisconnect(lastFailed)
          if (policy.budgetMs - (Date.now() - startedAt) < minNextAttemptMs)
            abortRetryOnBudget(lastFailed)
        }
        if (
          agent === this.agyIsolated?.current() &&
          (!agent.caps.systemPromptAppend || !agent.caps.resume)
        )
          throw new ProtocolError(-32602, 'AGY 无法恢复受限技能')
        if (live.generation === agent.generation && live.pendingOverlayRefresh !== 'relaunch') {
          if (live.pendingOverlayRefresh === 'overlay') {
            await this.refreshOverlayUnlocked(live, agent, undefined, signal)
            delete live.pendingOverlayRefresh
          } else if (
            this.agentId === 'agy' &&
            options.retry !== 'none' &&
            agent.caps.resume &&
            !agent.connection.closed &&
            models(live.projection).length === 0 &&
            !live.running?.sent
          ) {
            // 上一次同进程接回未拿到模型清单时，下一次回合发 prompt 前原地重探一次目录。
            await this.refreshCatalogUnlocked(live, agent, signal)
          }
          if (options.stats) {
            options.stats.attempts = attempt - 1
            options.stats.totalMs = Date.now() - startedAt
          }
          return { done: true as const, agent, retryEmptyCatalog: false }
        }
        if (this.store.getMeta('thread', id)?.parentThreadId)
          throw new ProtocolError(-32004, '子会话由父 agent 管理，不能单独恢复')
        const { thread } = live.projection
        const toolsRevision = this.toolsRevisions.get(thread.id) ?? 0
        // 会话的动态工具每次接上都要重新挂（新的 agent 进程里没有上一次的 MCP 服务）
        const raw = this.clientTools.raw(thread.id)
        const tools = this.clientTools.withAgyExternal(raw)
        const environment = sessionOptions(this.store.getMeta('environment', thread.id), agent.caps)
        const attemptStart = Date.now()
        let resumeMs = 0
        let confirmMs = 0
        const { servers, key, meta } = await this.equip(agent, thread.id, tools)
        try {
          const resumeStart = Date.now()
          let response: any
          if (agent.caps.resume)
            response = await this.ask(agent, 'session/resume', {
              sessionId: thread.id,
              cwd: thread.cwd,
              ...environment,
              mcpServers: [...environment.mcpServers, ...servers],
              ...meta,
            })
          else if (agent.caps.loadSession)
            response = await this.replay(
              agent,
              this.fresh({ ...thread }).projection,
              [...environment.mcpServers, ...servers],
              meta,
            )
          else
            throw new ProtocolError(
              -32600,
              `${agent.resolved.spec.displayName} 不支持接回旧会话（没有 session/resume，也没有 session/load）。它的进程重启过，这个会话不能再继续，请新建会话`,
            )
          resumeMs = Date.now() - resumeStart
          const confirmStart = Date.now()
          const remainingBudget = policy.budgetMs - (Date.now() - startedAt)
          const confirmLimitMs =
            attempt === 1
              ? policy.confirmMs
              : Math.min(policy.confirmMs, Math.max(1, remainingBudget))
          await this.clientTools.confirmManagerBridge(key, {
            signal,
            timeoutMs: confirmLimitMs,
          })
          confirmMs = Date.now() - confirmStart
          if (attempt > 1)
            options.timing?.mark('attach.attempt.ended', {
              attempt,
              maxAttempts: policy.maxAttempts,
              generation: agent.generation,
              outcome: 'ok',
              resumeMs,
              confirmMs,
              attemptMs: Date.now() - attemptStart,
            })
          if (options.stats) {
            options.stats.attempts = attempt
            options.stats.resumeMs = resumeMs
            options.stats.confirmMs = confirmMs
            options.stats.totalMs = Date.now() - startedAt
          }
          if (tools !== raw) this.clientTools.remember(thread.id, tools)
          const catalogChanged = this.catalogFrom(live, response)
          live.generation = agent.generation
          if (
            (this.toolsRevisions.get(thread.id) ?? 0) === toolsRevision &&
            (live.pendingOverlayRefresh === 'overlay' || live.pendingOverlayRefresh === 'relaunch')
          )
            delete live.pendingOverlayRefresh
          for (const update of this.early.get(thread.id) ?? []) this.apply(live, update)
          this.early.delete(thread.id)
          if (catalogChanged)
            this.notify(thread.id, 'thread/settings/updated', {
              threadSettings: settings(this, live),
            })
          return {
            done: true as const,
            agent,
            retryEmptyCatalog:
              this.agentId === 'agy' &&
              options.retry === 'turn' &&
              agent.caps.resume &&
              !live.running?.sent &&
              hasCatalogFields(response) &&
              models(live.projection).length === 0,
          }
        } catch (error) {
          this.clientTools.bind(key, null)
          const attemptMs = Date.now() - attemptStart
          if (!resumeMs) resumeMs = attemptMs
          else if (!confirmMs) confirmMs = Math.max(0, attemptMs - resumeMs)
          if (error instanceof AgyBridgeListTimeoutError) {
            options.timing?.mark('attach.attempt.ended', {
              attempt,
              maxAttempts: policy.maxAttempts,
              generation: agent.generation,
              outcome: 'timeout',
              resumeMs,
              confirmMs,
              attemptMs,
              bridgeClosedEarly: error.closedEarly,
            })
            return {
              done: false as const,
              agent,
              error,
            }
          }
          options.timing?.mark('attach.attempt.ended', {
            attempt,
            maxAttempts: policy.maxAttempts,
            generation: agent.generation,
            outcome: isStopped() ? 'aborted' : 'error',
            resumeMs,
            confirmMs,
            attemptMs,
          })
          throw error
        }
      })
      if (outcome.done) {
        // agy 首次接回若因瞬时断流未广告模型清单，在发 prompt 前最多短等后同进程重探一次。
        if (
          outcome.retryEmptyCatalog &&
          !isStopped() &&
          !outcome.agent.connection.closed &&
          !live.running?.sent
        ) {
          await sleepWithSignal(agyCatalogRetryDelayMs(this.env), signal, (wake) => {
            if (outcome.agent.connection.closed) {
              wake()
              return () => {}
            }
            return this.watchGenerationClose(outcome.agent.generation, wake)
          })
          if (!isStopped() && !outcome.agent.connection.closed && !live.running?.sent)
            await this.serialAttach(id, async () => {
              if (
                this.closed ||
                isStopped() ||
                outcome.agent.connection.closed ||
                this.currentAgyAgent(id) !== outcome.agent ||
                this.live.get(id) !== live ||
                live.generation !== outcome.agent.generation ||
                live.running?.sent ||
                models(live.projection).length > 0
              )
                return
              await this.refreshCatalogUnlocked(live, outcome.agent, signal)
            })
        }
        return outcome.agent
      }
      lastFailed = { agent: outcome.agent, error: outcome.error, attempts: attempt }
      // 锁外决定是否退避重试：避免退避等待占住接回锁，并在停止/断连/卸载/超预算时立刻收口。
      const elapsedMs = Date.now() - startedAt
      const rawDelay = policy.delaysMs[attempt - 1]
      const delayMs = rawDelay === undefined ? 0 : withJitter(rawDelay, policy.jitter)
      const remainingAfterDelay = policy.budgetMs - elapsedMs - delayMs
      const canRetry =
        this.agentId === 'agy' &&
        outcome.agent.caps.resume &&
        attempt < policy.maxAttempts &&
        !isStopped() &&
        !outcome.agent.connection.closed &&
        this.live.get(id) === live &&
        remainingAfterDelay >= minNextAttemptMs
      if (!canRetry) {
        if (isStopped()) {
          options.timing?.mark('attach.failed', {
            generation: outcome.agent.generation,
            attempts: attempt,
            maxAttempts: policy.maxAttempts,
            totalMs: Date.now() - startedAt,
            outcome: 'aborted',
          })
          throw new ProtocolError(-32603, '接回会话已取消。')
        }
        if (outcome.agent.connection.closed) abortRetryOnDisconnect(lastFailed)
        abortRetryOnBudget(lastFailed)
      }
      options.timing?.mark('attach.retry.scheduled', {
        attempt,
        nextAttempt: attempt + 1,
        maxAttempts: policy.maxAttempts,
        delayMs,
        elapsedMs,
        budgetMs: policy.budgetMs,
      })
      await sleepWithSignal(delayMs, signal, (wake) => {
        if (outcome.agent.connection.closed) {
          wake()
          return () => {}
        }
        return this.watchGenerationClose(outcome.agent.generation, wake)
      })
    }
    throw new AgyBridgeListTimeoutError(
      formatBridgeFailure(policy.maxAttempts, Date.now() - startedAt, options.unsubmittedKind),
    )
  }

  private async pickAgyRuntime(id: string): Promise<AcpRuntime> {
    if (!this.agyManaged) return this.runtime
    if (this.agyIsolated && isolatedSkills(this.clientTools.raw(id))) return this.agyIsolated
    const previous = this.currentAgyAgent(id)
    // 原生子会话由父 agent 管理，必须留在父会话的进程里。
    const child = this.children.get(id)
    if (child) return previous ? this.agyRuntime(previous) : this.agyManaged
    const scope = await deviceAgyShellScope(`${this.agyThreadPrefix}${id}`, this.agyDeviceSocket)
    // 新会话在设备登记之前，沿用创建路径给的范围；设备失联时不放开受管入口。
    const managed = scope === 'pending' ? (previous?.managedAgyShell ?? true) : scope !== 'host'
    const runtime = managed ? this.agyManaged : this.runtime
    if (previous && this.agyRuntime(previous) !== runtime && previous.caps.close) {
      await this.ask(previous, 'session/close', { sessionId: id })
      await this.terminals.closeAll(id)
      const live = this.live.get(id)
      if (live?.generation === previous.generation) live.generation = 0
    }
    return runtime
  }

  /** 该会话以空底座创建（未在 session/new 落盘旧提示），支持 TurnOverlay 原地热更与换进程重挂 MCP。 */
  isOverlaySession(id: string): boolean {
    return (
      this.agentId === 'agy' &&
      this.store.getMeta(SYSTEM_PROMPT_OVERLAY, id) === true &&
      this.store.getMeta(SYSTEM_PROMPT_META, id) !== true
    )
  }

  /**
   * 一次 session/new、load、resume、fork 要挂的 MCP 桥，和要带的规矩（session-instructions.mts）：
   * agent 声明了追加系统提示的，规矩放进 _meta、桥不带；会话建时已经存下的（SYSTEM_PROMPT_META）接上时不再带。
   * omitMeta 为真时用于空底座建会话/分叉：底座不落盘指令，随后立刻经 session/resume 注入 TurnOverlay。
   */
  private async equip(
    agent: AgentHandle,
    threadId: string | null,
    raw: unknown,
    inheritsShellRule = false,
    omitMeta = false,
  ): Promise<{
    servers: unknown[]
    key: string | null
    meta: ReturnType<typeof systemPromptMeta>
  }> {
    const append = agent.caps.systemPromptAppend
    const { servers, key } = await this.clientTools.mount(threadId, raw, !append, agent.generation)
    if (omitMeta || !append) return { servers, key, meta: {} }
    const stored = threadId !== null && this.store.getMeta(SYSTEM_PROMPT_META, threadId) === true
    const hasShellRule =
      inheritsShellRule || (threadId !== null && this.store.getMeta(AGY_SHELL_RULE, threadId))
    const instructions = [
      // 空底座会话与旧版未落盘会话每次接回均带完整指令；改造前已落盘底座的旧会话只补缺失的后台规则。
      ...(this.agentId === 'agy' && !isolatedSkills(raw) && !hasShellRule
        ? [`# Tool instructions: litch_shell\n${AGY_WAIT_RULE}`]
        : []),
      ...(!stored ? [toolInstructions(raw, this.agentId)] : []),
    ].filter(Boolean)
    return { servers, key, meta: systemPromptMeta(instructions.join('\n\n')) }
  }

  /** 同进程向空底座会话调用一次 session/resume 覆写 TurnOverlay（不重建 MCP 桥）。 */
  private async refreshOverlayInPlace(
    live: LiveThread,
    agent: AgentHandle,
    raw: unknown = this.clientTools.raw(live.projection.thread.id),
  ): Promise<void> {
    await this.serialAttach(live.projection.thread.id, () =>
      this.refreshOverlayUnlocked(live, agent, raw),
    )
  }

  private async resumeInPlaceUnlocked(
    live: LiveThread,
    agent: AgentHandle,
    raw: unknown,
    signal: AbortSignal,
  ): Promise<void> {
    const { thread } = live.projection
    const tools = this.clientTools.withAgyExternal(raw)
    const { servers, key, meta } = await this.equip(agent, thread.id, tools)
    const environment = sessionOptions(this.store.getMeta('environment', thread.id), agent.caps)
    try {
      const response = await this.ask(agent, 'session/resume', {
        sessionId: thread.id,
        cwd: thread.cwd,
        ...environment,
        mcpServers: [...environment.mcpServers, ...servers],
        ...meta,
      })
      await this.clientTools.confirmManagerBridge(key, {
        signal,
        timeoutMs: agyBridgeConfirmMs(this.env),
      })
      if (this.catalogFrom(live, response))
        this.notify(thread.id, 'thread/settings/updated', { threadSettings: settings(this, live) })
    } catch (error) {
      this.clientTools.bind(key, null)
      throw error
    }
  }

  private async refreshOverlayUnlocked(
    live: LiveThread,
    agent: AgentHandle,
    raw: unknown = this.clientTools.raw(live.projection.thread.id),
    signal: AbortSignal = this.closing.signal,
  ): Promise<void> {
    if (!agent.caps.resume || !agent.caps.systemPromptAppend) return
    await this.resumeInPlaceUnlocked(live, agent, raw, signal)
  }

  /** 同进程发一次 session/resume 重新拉取模型与配置清单，供空目录恢复使用。 */
  private async refreshCatalogUnlocked(
    live: LiveThread,
    agent: AgentHandle,
    signal: AbortSignal = this.closing.signal,
  ): Promise<void> {
    if (!agent.caps.resume) return
    await this.resumeInPlaceUnlocked(
      live,
      agent,
      this.clientTools.raw(live.projection.thread.id),
      signal,
    )
  }

  /** 广播当前会话最新动态工具与递增版本，供设备进程同步 thread_tools。 */
  private announceResumeTools(threadId: string): void {
    const revision = (this.toolsRevisions.get(threadId) ?? 0) + 1
    this.toolsRevisions.set(threadId, revision)
    const raw = this.clientTools.raw(threadId)
    const dynamicTools = Array.isArray(raw) ? raw : []
    for (const peer of this.resumeToolsPeers)
      if (this.peers.has(peer.id) && this.declared.get(peer.id)?.has(EXTENSION.clientTools))
        peer.send({
          method: RESUME_TOOLS_CHANGED,
          params: {
            threadId,
            dynamicTools,
            instance: this.toolsInstance,
            revision,
          },
        })
  }

  /**
   * 仅 agy：处理 thread/resume({ dynamicTools }) 原地热更。
   * - 无变化直接返回，不产生额外 RPC 或前缀缓存失效；
   * - 存量落盘旧会话拒绝原地覆写（由设备层引导更换会话）；
   * - 仅指令变化：空闲时同进程 session/resume 覆写 TurnOverlay，忙时延后至回合结束/下轮前；
   * - 工具集或 schema 变化：安全 retire() 当前承载进程换新进程重挂同名 MCP 桥并刷新 TurnOverlay，
   *   同进程有其他会话运行中时不强杀，待空闲后自动切换。
   */
  async updateDynamicTools(live: LiveThread, rawDynamicTools: unknown): Promise<void> {
    if (this.agentId !== 'agy') return
    if (!Array.isArray(rawDynamicTools)) throw new ProtocolError(-32602, 'dynamicTools 必须是数组')
    dynamicToolSpecs(rawDynamicTools)
    const id = live.projection.thread.id
    const prevRaw = this.clientTools.raw(id)
    if (isolatedSkills(prevRaw) !== isolatedSkills(rawDynamicTools))
      throw new ProtocolError(-32602, '不能更改会话技能隔离模式')
    const nextRaw = this.clientTools.withAgyExternal(rawDynamicTools)
    const toolsChanged =
      this.clientTools.mcpSignature(prevRaw) !== this.clientTools.mcpSignature(nextRaw)
    const instructionsChanged =
      toolInstructions(prevRaw, this.agentId) !== toolInstructions(nextRaw, this.agentId)
    if (!toolsChanged && !instructionsChanged) return
    if (!this.isOverlaySession(id))
      throw new ProtocolError(
        -32004,
        '当前 Antigravity 会话创建时已固化系统指令，不支持原地更新；请更换会话',
      )
    const busy = Boolean(live.running || live.projection.active)
    if (busy) {
      this.clientTools.remember(id, nextRaw)
      live.pendingOverlayRefresh =
        toolsChanged || live.pendingOverlayRefresh === 'relaunch' ? 'relaunch' : 'overlay'
      if (toolsChanged) {
        const current = this.currentAgyAgent(id)
        const runtime = current
          ? this.agyRuntime(current)
          : this.agyManaged
            ? await this.pickAgyRuntime(id)
            : this.runtime
        if (runtime.current()) runtime.retire('动态工具已更新')
      }
      this.announceResumeTools(id)
      return
    }
    if (!toolsChanged) {
      const agent = this.currentAgyAgent(id)
      if (agent && live.generation === agent.generation)
        await this.refreshOverlayInPlace(live, agent, nextRaw)
      this.clientTools.remember(id, nextRaw)
      if (live.pendingOverlayRefresh === 'overlay') delete live.pendingOverlayRefresh
      this.announceResumeTools(id)
      return
    }
    const previousRuntime = this.currentAgyAgent(id)
    const runtime = previousRuntime
      ? this.agyRuntime(previousRuntime)
      : this.agyManaged
        ? await this.pickAgyRuntime(id)
        : this.runtime
    const running = runtime.current()
    this.clientTools.remember(id, nextRaw)
    if (!running || this.idleIn(running)) {
      if (running) runtime.retire('动态工具已更新')
      live.generation = 0
      try {
        await this.attach(live)
      } catch (error) {
        this.clientTools.remember(id, prevRaw)
        throw error
      }
      delete live.pendingOverlayRefresh
      this.announceResumeTools(id)
      return
    }
    // 同进程仍有其他活跃会话：不强杀，预约退休，待空闲后下轮自动换新进程重挂同名 MCP 桥。
    runtime.retire('动态工具已更新')
    live.generation = 0
    live.pendingOverlayRefresh = 'relaunch'
    this.announceResumeTools(id)
  }

  /** 回合结束后若仍有待生效的 TurnOverlay 刷新，在空闲且仍附着进程时就地补发。 */
  private async applyPendingOverlayRefresh(live: LiveThread): Promise<void> {
    if (this.closed || this.accountStopping || live.running || live.projection.active) return
    if (live.pendingOverlayRefresh !== 'overlay') return
    const id = live.projection.thread.id
    const agent = this.currentAgyAgent(id)
    if (!agent || live.generation !== agent.generation) {
      delete live.pendingOverlayRefresh
      return
    }
    await this.refreshOverlayInPlace(live, agent)
    delete live.pendingOverlayRefresh
  }

  /**
   * 仅 agy：返回工具清单快照（对齐 ResumeTools 协议）及空底座/权限/经理桥确认状态。
   * verifyManager 为真时（接班换绑核验），要求接上进程并严格确认经理桥与规则。
   */
  async resumeToolsSnapshot(
    peer: RpcPeer,
    id: string,
    verifyManager = false,
  ): Promise<ResumeToolsSnapshot> {
    if (this.agentId !== 'agy')
      throw new ProtocolError(-32601, 'Manager takeover verification requires Antigravity ACP.')
    this.resumeToolsPeers.add(peer)
    const live = await this.load(id)
    const overlay = this.isOverlaySession(id)
    const legacyPersisted = this.store.getMeta(SYSTEM_PROMPT_META, id) === true
    if (verifyManager) await this.attach(live)
    const managerConfirmed =
      live.generation > 0 &&
      this.clientTools.managerToolsListed(id, live.generation) &&
      (overlay || legacyPersisted)
    if (verifyManager && !managerConfirmed)
      throw new ProtocolError(
        -32603,
        'Antigravity did not confirm the manager tools and persisted rules.',
      )
    const raw = this.clientTools.raw(id)
    const { activePermissionProfile, approvalPolicy } = settings(this, live)
    return {
      dynamicTools: Array.isArray(raw) ? raw : [],
      restricted: live.projection.thread.ephemeral || !overlay,
      instance: this.toolsInstance,
      revision: this.toolsRevisions.get(id) ?? 0,
      overlay,
      managerConfirmed,
      activePermissionProfile,
      approvalPolicy,
    }
  }

  /** session/new、load、resume、fork 的应答里带的模型、模式、配置项 */
  private catalogFrom(live: LiveThread, response: any): boolean {
    const { projection } = live
    const before = catalogSnapshot(projection)
    const previousModel = currentModel(projection)
    if (this.agentId === 'agy') {
      const hasConfig = Array.isArray(response?.configOptions)
      const hasModels = Boolean(response?.models && typeof response.models === 'object')
      const hasModes = Boolean(response?.modes && typeof response.modes === 'object')
      // agy 应答携带任意目录段落时整体替换旧快照，避免省略 models/configOptions 时
      // 沿用旧进程或上一账号的过期可选列表；整包 {}（无任何目录字段）不盲目清空既有状态。
      if (hasConfig || hasModels || hasModes) {
        projection.configOptions = hasConfig ? response.configOptions : null
        projection.models = hasModels
          ? {
              ...response.models,
              availableModels: Array.isArray(response.models.availableModels)
                ? response.models.availableModels
                : [],
            }
          : null
        projection.modes = hasModes
          ? {
              ...response.modes,
              availableModes: Array.isArray(response.modes.availableModes)
                ? response.modes.availableModes
                : [],
            }
          : null
      }
    } else {
      // 其他 ACP 引擎保持增量覆盖：只返 modes 或部分配置时保留原模型清单。
      if (Array.isArray(response?.configOptions)) projection.configOptions = response.configOptions
      if (response?.models && Array.isArray(response.models.availableModels))
        projection.models = response.models
      if (response?.modes && Array.isArray(response.modes.availableModes))
        projection.modes = response.modes
    }
    if (Array.isArray(response?.availableCommands)) {
      projection.commands = response.availableCommands
      this.saveAgyCommands(live)
    }
    this.checkAgyContextModel(live, previousModel)
    this.saveCatalog(live)
    return catalogSnapshot(projection) !== before
  }

  private checkAgyContextModel(live: LiveThread, previousModel: string | null): void {
    if (this.agentId !== 'agy' || currentModel(live.projection) === previousModel) return
    this.store.deleteMeta(AGY_CONTEXT_META, live.projection.thread.id)
    if (live.running) live.running.agyContext = undefined
  }

  private saveAgyCommands(live: LiveThread): void {
    if (this.agentId !== 'agy' || live.projection.thread.ephemeral) return
    this.store.setMeta(AGY_COMMANDS_META, live.projection.thread.id, {
      commands: live.projection.commands,
      build: this.agyBuild(live.projection.thread.id),
    })
  }

  private saveCatalog(live: LiveThread): void {
    const { projection } = live
    if (projection.thread.ephemeral) return
    const catalog = {
      configOptions: projection.configOptions,
      models: projection.models,
      modes: projection.modes,
    }
    if (!catalog.configOptions && !catalog.models && !catalog.modes) return
    this.store.setMeta('catalog', projection.thread.id, catalog)
    // 最近一次见到的：还没有会话时 model/list、config/read 照它报；agy 暂空的模型目录不覆盖已有全局目录
    if (this.agentId !== 'agy' || models(catalog).length > 0 || !this.store.getMeta('catalog', ''))
      this.store.setMeta('catalog', '', catalog)
  }

  persistCatalog(live: LiveThread): void {
    this.saveCatalog(live)
  }

  /** 报模型清单用的那一份：打开着的会话里最近的，没有就是库里最近一次见到的 */
  latestCatalog(): Catalog | null {
    const opened = [...this.live.values()]
      .filter(
        (live) => live.projection.configOptions || live.projection.models || live.projection.modes,
      )
      .sort((a, b) => b.projection.thread.updatedAt - a.projection.thread.updatedAt)[0]
    return opened?.projection ?? this.store.getMeta('catalog', '') ?? null
  }

  /** 订阅的新建页跟随当前 CLI 和账号，不用任何已有会话的目录。并发查询共用一次探测。 */
  freshAgyCatalog(): Promise<{ catalog: Catalog; image: boolean }> {
    if (!this.agyCatalog || this.closed) throw new ProtocolError(-32603, '模型目录查询不可用')
    return this.agyCatalog.read()
  }

  /** 首次还没有真实会话时，用一个临时 ACP 会话取得模型与强度目录。 */
  async warmCatalog(): Promise<void> {
    if (this.latestCatalog()) return
    const agent = await this.attachable()
    const response = await this.ask(agent, 'session/new', {
      cwd: process.cwd(),
      mcpServers: [],
    })
    const sessionId = typeof response?.sessionId === 'string' ? response.sessionId : null
    if (!sessionId) return
    const live = this.fresh({
      id: `ephemeral-catalog-${sessionId}`,
      cwd: process.cwd(),
      name: null,
      preview: '',
      createdAt: 0,
      updatedAt: 0,
      forkedFromId: null,
      ephemeral: true,
    })
    this.catalogFrom(live, response)
    if (live.projection.configOptions || live.projection.models || live.projection.modes)
      this.store.setMeta('catalog', '', {
        configOptions: live.projection.configOptions,
        models: live.projection.models,
        modes: live.projection.modes,
      })
    if (agent.caps.close) await this.ask(agent, 'session/close', { sessionId }).catch(() => null)
  }

  saveTurns(live: LiveThread): void {
    if (live.projection.thread.ephemeral) return
    const id = live.projection.thread.id
    this.store.setMeta('turns', id, live.projection.snapshot())
    const { origins, plans, forkAnchors } = live.projection
    if (forkAnchors.size) this.store.setMeta('forkAnchors', id, Object.fromEntries(forkAnchors))
    if (origins.size) this.store.setMeta('turnOrigins', id, Object.fromEntries(origins))
    if (plans.size) this.store.setMeta('turnPlans', id, Object.fromEntries(plans))
    else this.store.deleteMeta('turnPlans', id)
  }

  // 客户端发来的输入记一份，按会话和交给 agent 的那段文字：session/load 回放出的用户消息是 agent 收到的样子，
  // 照这一份换回客户端发来的样子（技能、提到的文件、提交标识）
  remember(threadId: string, text: string, input: any[], clientId: string | null): void {
    this.store.setMeta('input', `${threadId}:${digest(text)}`, {
      content: echoContent(input),
      clientId,
    })
  }

  private recall(
    threadId: string,
    text: string,
  ): { content: any[]; clientId: string | null } | null {
    return this.store.getMeta('input', `${threadId}:${digest(text)}`) ?? null
  }

  // ---------- 会话清单、新建、分叉 ----------

  /**
   * 线程列表：agent 的会话清单（有 session/list 才问，翻完所有页）并上适配器库里记的。
   * 经这里建了、一句话都没说过的会话不列（和上游一样，没有内容的会话不进列表）。
   */
  async sessions(archived = false, localOnly = false): Promise<AcpThread[]> {
    // 握过手、知道它不能列会话的，不为列清单去起它
    const known = this.runtime.known
    const agent =
      localOnly || (known && !known.list) ? null : await this.runtime.agent().catch(() => null)
    if (agent) await this.refreshAgentSessions(agent, archived)
    const rows = new Map<string, AcpThread>()
    for (const [id, thread] of this.known) rows.set(id, thread)
    for (const record of this.store.listMeta('session') as SessionRecord[]) {
      if (record.spoken) rows.set(record.id, threadOf(record))
      else rows.delete(record.id)
    }
    for (const [id, live] of this.live)
      if (rows.has(id) || this.record(id)?.spoken) rows.set(id, live.projection.thread)
    return [...rows.values()]
  }

  private async refreshAgentSessions(agent: AgentHandle, archived: boolean): Promise<void> {
    if (!agent.caps.list) return
    const known = new Map<string, AcpThread>()
    let cursor: string | null = null
    for (let page = 0; page < 100; page++) {
      const response: any = await this.ask(agent, 'session/list', {
        ...(cursor !== null ? { cursor } : {}),
        ...(agent.caps.archive ? { archived } : {}),
      })
      for (const entry of Array.isArray(response?.sessions) ? response.sessions : []) {
        if (typeof entry?.sessionId !== 'string') continue
        if (agent.caps.archive)
          this.store.setMeta('thread', entry.sessionId, {
            ...(this.store.getMeta('thread', entry.sessionId) ?? {}),
            archived: entry.archived ?? archived,
          })
        const updated = Date.parse(String(entry.updatedAt ?? ''))
        const time = Number.isFinite(updated) ? Math.floor(updated / 1000) : 0
        const title = typeof entry.title === 'string' && entry.title ? entry.title : null
        known.set(entry.sessionId, {
          id: entry.sessionId,
          cwd: typeof entry.cwd === 'string' ? entry.cwd : '',
          name: title,
          preview: title ?? '',
          createdAt: time,
          updatedAt: time,
          forkedFromId: null,
          ephemeral: false,
        })
      }
      cursor = typeof response?.nextCursor === 'string' ? response.nextCursor : null
      if (cursor === null) break
    }
    // agy 没有原生删除能力。校验失败或校验中异常退出的副本不能通过清单重新导入。
    if (this.agentId === 'agy')
      for (const id of this.store.listMeta('unverifiedFork')) known.delete(id)
    this.known = known
  }

  /** thread/start：agent 那边建一个会话（session/new），在这个进程里接上；带了动态工具的挂上 MCP 桥 */
  async create(
    cwd: string,
    dynamicTools: unknown,
    options?: unknown,
    managedAgyShell = false,
  ): Promise<LiveThread> {
    dynamicTools = this.clientTools.withAgyExternal(dynamicTools)
    // 设备开着注入时，Gemini 的新会话先在自己的进程里建（session-agents.mts）
    const incubated = await this.agents.incubate()
    let agent: AgentHandle
    try {
      agent = await (isolatedSkills(dynamicTools) && this.agyIsolated
        ? this.agyIsolated
        : managedAgyShell && this.agyManaged
          ? this.agyManaged
          : incubated.runtime
      ).agent()
    } catch (error) {
      await incubated.discard()
      throw new ProtocolError(-32603, error instanceof Error ? error.message : String(error))
    }
    if (isolatedSkills(dynamicTools) && (!agent.caps.systemPromptAppend || !agent.caps.resume))
      throw new ProtocolError(-32602, '受限技能需要支持系统指令和恢复的 AGY')
    const environment = sessionOptions(options, agent.caps)
    const overlay = this.agentId === 'agy' && agent.caps.systemPromptAppend && agent.caps.resume
    let key: string | null = null
    let meta: { _meta?: unknown }
    let servers: unknown[] = []
    let response: any
    try {
      const equipped = await this.equip(agent, null, dynamicTools, false, overlay)
      key = equipped.key
      meta = equipped.meta
      servers = equipped.servers
      response = await this.ask(agent, 'session/new', {
        cwd,
        ...environment,
        mcpServers: [...environment.mcpServers, ...servers],
        ...meta,
      })
      await this.clientTools.confirmManagerBridge(key, {
        signal: this.closing.signal,
        timeoutMs: agyBridgeConfirmMs(this.env),
      })
    } catch (error) {
      this.clientTools.bind(key, null)
      await incubated.discard()
      throw error
    }
    if (typeof response?.sessionId !== 'string') {
      this.clientTools.bind(key, null)
      await incubated.discard()
      throw new ProtocolError(
        -32603,
        `${agent.resolved.spec.displayName} 的 session/new 没有回会话号`,
      )
    }
    incubated.bind(response.sessionId)
    this.clientTools.bind(key, response.sessionId)
    this.store.setMeta('environment', response.sessionId, environment)
    this.clientTools.remember(response.sessionId, dynamicTools)
    let resumed: any = null
    if (overlay) {
      // 空底座建会话：session/new 不落盘指令，建好后立刻经 session/resume 注入完整 TurnOverlay。
      this.store.setMeta(SYSTEM_PROMPT_OVERLAY, response.sessionId, true)
      const initial = await this.equip(agent, response.sessionId, dynamicTools)
      if (initial.meta._meta) {
        try {
          resumed = await this.ask(agent, 'session/resume', {
            sessionId: response.sessionId,
            cwd,
            ...environment,
            mcpServers: [...environment.mcpServers, ...initial.servers],
            ...initial.meta,
          })
        } catch (error) {
          this.store.deleteMeta(SYSTEM_PROMPT_OVERLAY, response.sessionId)
          this.store.deleteMeta('environment', response.sessionId)
          this.store.deleteMeta('dynamicTools', response.sessionId)
          this.clientTools.release(response.sessionId)
          throw error
        }
      }
    } else if (meta._meta) {
      // agent 把建会话时带的规矩存进了会话，之后接上不再带（session-instructions.mts）
      if (toolInstructions(dynamicTools, this.agentId))
        this.store.setMeta(SYSTEM_PROMPT_META, response.sessionId, true)
      if (this.agentId === 'agy') this.store.setMeta(AGY_SHELL_RULE, response.sessionId, true)
    }
    const now = Math.floor(Date.now() / 1000)
    const live = this.fresh({
      id: response.sessionId,
      cwd,
      name: null,
      preview: '',
      createdAt: now,
      updatedAt: now,
      forkedFromId: null,
      ephemeral: false,
    })
    live.generation = agent.generation
    this.catalogFrom(live, response)
    if (resumed) this.catalogFrom(live, resumed)
    if (this.agentId !== 'agy' && !Array.isArray(response.availableCommands))
      live.projection.commands = this.store.getMeta('commands', cwd) ?? []
    this.live.set(live.projection.thread.id, live)
    this.save(live)
    for (const update of this.early.get(response.sessionId) ?? []) this.apply(live, update)
    this.early.delete(response.sessionId)
    return live
  }

  /** thread/fork：标准 ACP 只从末尾分；agy 可指定原生回合终点，回读核对后才发布。 */
  async fork(
    source: LiveThread,
    lastTurnId?: unknown,
    beforeTurnId?: unknown,
  ): Promise<LiveThread> {
    const agent = this.agyManaged ? await this.attach(source) : await this.attachable()
    if (!agent.caps.fork)
      throw new ProtocolError(
        -32004,
        `${agent.resolved.spec.displayName} 不支持分叉会话（没有 session/fork）`,
      )
    const { thread } = source.projection
    const { turns, messageId } = forkPoint(source.projection, agent.caps, lastTurnId, beforeTurnId)
    // 分叉出来的会话带着原会话的动态工具
    const tools = this.clientTools.raw(thread.id)
    const environment = sessionOptions(this.store.getMeta('environment', thread.id), agent.caps)
    // 分叉出来的会话：源是空底座时同样空底座分叉，随后立刻经 session/resume 注入 TurnOverlay。
    const overlay =
      this.agentId === 'agy' &&
      agent.caps.systemPromptAppend &&
      agent.caps.resume &&
      this.isOverlaySession(thread.id)
    const inheritedShellRule = this.store.getMeta(AGY_SHELL_RULE, thread.id) === true
    const inheritedPrompt = this.store.getMeta(SYSTEM_PROMPT_META, thread.id) === true
    const { servers, key, meta } = await this.equip(
      agent,
      null,
      tools,
      inheritedShellRule,
      overlay || inheritedPrompt,
    )
    const mcpServers = [...environment.mcpServers, ...servers]
    const response = await this.ask(agent, 'session/fork', {
      sessionId: thread.id,
      cwd: thread.cwd,
      ...environment,
      mcpServers,
      ...(messageId
        ? { _meta: { ...meta._meta, jetbrains: { air: { fork: { messageId } } } } }
        : meta),
    }).catch((error) => {
      this.clientTools.bind(key, null)
      throw error
    })
    if (
      typeof response?.sessionId !== 'string' ||
      !response.sessionId ||
      response.sessionId === thread.id
    ) {
      this.clientTools.bind(key, null)
      throw new ProtocolError(
        -32603,
        `${agent.resolved.spec.displayName} 的 session/fork 没有返回新的会话号`,
      )
    }
    if (messageId) {
      const id = response.sessionId
      this.store.setMeta('unverifiedFork', id, id)
      this.known.delete(id)
      const replay = new Projection({ ...thread, id, preview: '' })
      replay.server = this.agentId
      try {
        await this.replay(agent, replay, mcpServers, meta, environment)
        verifyFork(source.projection, turns, replay)
      } catch (error) {
        this.clientTools.bind(key, null)
        if (agent.caps.close)
          await this.ask(agent, 'session/close', { sessionId: id }).catch(() => null)
        this.early.delete(id)
        throw error
      }
    }
    this.clientTools.bind(key, response.sessionId)
    this.store.setMeta('environment', response.sessionId, environment)
    if (tools) this.clientTools.remember(response.sessionId, tools)
    let resumed: any = null
    if (overlay) {
      this.store.setMeta(SYSTEM_PROMPT_OVERLAY, response.sessionId, true)
      const initial = await this.equip(agent, response.sessionId, tools)
      if (initial.meta._meta) {
        resumed = await this.ask(agent, 'session/resume', {
          sessionId: response.sessionId,
          cwd: thread.cwd,
          ...environment,
          mcpServers: [...environment.mcpServers, ...initial.servers],
          ...initial.meta,
        })
      }
    } else {
      if (inheritedPrompt) this.store.setMeta(SYSTEM_PROMPT_META, response.sessionId, true)
      if (inheritedShellRule || (this.agentId === 'agy' && meta._meta))
        this.store.setMeta(AGY_SHELL_RULE, response.sessionId, true)
    }
    const now = Math.floor(Date.now() / 1000)
    const live = this.fresh({
      ...thread,
      id: response.sessionId,
      preview: messageId ? firstPreview(turns) : thread.preview,
      name: null,
      createdAt: now,
      updatedAt: now,
      forkedFromId: thread.id,
    })
    live.projection.restore(
      structuredClone(turns),
      Object.fromEntries(source.projection.origins),
      structuredClone(Object.fromEntries(source.projection.plans)),
      Object.fromEntries(source.projection.forkAnchors),
    )
    live.generation = agent.generation
    Object.assign(live.projection, {
      configOptions: structuredClone(source.projection.configOptions),
      models: structuredClone(source.projection.models),
      modes: structuredClone(source.projection.modes),
    })
    this.catalogFrom(live, response)
    if (resumed) this.catalogFrom(live, resumed)
    if (this.agentId !== 'agy') live.projection.commands = source.projection.commands
    this.live.set(live.projection.thread.id, live)
    this.save(live, true)
    this.saveTurns(live)
    if (messageId) this.store.deleteMeta('unverifiedFork', response.sessionId)
    this.early.delete(response.sessionId)
    return live
  }

  private async attachable(): Promise<AgentHandle> {
    try {
      return await this.runtime.agent()
    } catch (error) {
      throw new ProtocolError(-32603, error instanceof Error ? error.message : String(error))
    }
  }

  // 临时线程（客户端生成标题、摘要用）：只在内存里，不建 agent 会话，线程列表里没有
  openEphemeral(peer: RpcPeer, cwd: string): LiveThread {
    const now = Math.floor(Date.now() / 1000)
    const live = this.fresh({
      id: `${EPHEMERAL_PREFIX}${randomUUID()}`,
      cwd,
      name: null,
      preview: '',
      createdAt: now,
      updatedAt: now,
      forkedFromId: null,
      ephemeral: true,
    })
    const latest = this.latestCatalog()
    if (latest) Object.assign(live.projection, structuredClone({ ...latest }))
    this.ephemeral.set(live.projection.thread.id, live)
    this.subscribe(peer, live.projection.thread.id)
    return live
  }

  // 无人订阅的临时线程立即卸载；返回卸载前它是否存在
  releaseEphemeral(id: string): boolean {
    if (!this.ephemeral.has(id)) return false
    if (!this.subscriptions.get(id)?.size) {
      this.ephemeral.delete(id)
      this.subscriptions.delete(id)
    }
    return true
  }

  /** 问过技能清单的连接，命令清单变了要告诉它 */
  watchSkills(peer: RpcPeer): void {
    this.skillPeers.set(peer.id, peer)
  }

  // ---------- 回合 ----------

  /** turn/start：回合先回给客户端，接上会话、交设置、交提示词随后在后台做；出错按失败收尾 */
  start(peer: RpcPeer, live: LiveThread, params: any): AcpTurn {
    const sessionId = live.projection.thread.id
    this.agyBackground?.stop(sessionId)
    this.stoppedUnsolicited.delete(sessionId)
    if (!live.projection.hasActiveTools()) this.finishUnsolicited(sessionId)
    if (this.store.getMeta('thread', live.projection.thread.id)?.parentThreadId)
      throw new ProtocolError(-32004, '子会话由父 agent 管理，不能直接输入')
    const { projection } = live
    const clientId: string | null = params.clientUserMessageId ?? params.clientMessageId ?? null
    const submitted = clientId
      ? (live.submitted.get(clientId) ??
        projection.turns.find((turn) =>
          turn.items.some((item) => item.type === 'userMessage' && item.clientId === clientId),
        ))
      : undefined
    if (submitted) return submitted
    const input = checkedInput(params.input)
    // agent 没声明收图片的，带图片的回合直接拒绝（还没握过手的不知道，交的时候再查）
    const known = this.runtime.known
    if (known && !known.image && input.some((item) => /^(image|localImage)$/.test(item?.type)))
      throw new ProtocolError(-32602, `${this.agentName()} 不收图片`)
    if (projection.thread.ephemeral) return this.helperTurn(peer, live, params, input, clientId)
    if (params.outputSchema != null)
      throw new ProtocolError(-32602, 'ACP agent 不支持严格结构化输出（outputSchema）')
    if (projection.active) throw new ProtocolError(-32009, '会话已有活动回合')
    this.applySettings(live, params, false)
    const threadId = projection.thread.id
    const notify = (method: string, value: any) => this.notify(threadId, method, value)
    this.subscribe(peer, threadId)
    const turn = projection.beginLive(notify)
    live.starter = { turnId: turn.id, peerId: peer.id }
    projection.userMessage(echoContent(input), clientId, notify)
    if (clientId) live.submitted.set(clientId, turn)
    this.save(live, true)
    this.drive(
      live,
      turn,
      async (agent) => {
        const prompt = await promptContent(input, agent.caps)
        // 上一轮之后用户停掉的后台 shell 接在这句话后面（不另开回合，只交一次）。记下的是 agent 收到的整句，
        // 回放时照它找回客户端发来的样子，接上的那段不画出来
        const { blocks, text } = withStopNoticeBlocks(
          prompt,
          this.shells?.takeStopNotice(threadId) ?? null,
        )
        this.remember(threadId, text, input, clientId)
        return blocks
      },
      undefined,
      'userMessage',
    )
    return turn
  }

  requireIdleCompact(peer: RpcPeer): void {
    if (this.agentId !== 'agy' || !this.declared.get(peer.id)?.has(MANAGER_IDLE_COMPACT_EXTENSION))
      throw new ProtocolError(-32601, '未声明经理空闲压缩能力')
  }

  private hasAgyCompact(id: string): boolean {
    const advertised = this.store.getMeta(AGY_COMMANDS_META, id)
    return advertised?.build === this.agyBuild(id) && hasCompactCommand(advertised?.commands)
  }

  private agyBuild(id: string): string | null {
    return (
      this.currentAgyAgent(id)?.caps.agentInfo?.version ??
      this.runtime.known?.agentInfo?.version ??
      this.agyManaged?.known?.agentInfo?.version ??
      null
    )
  }

  private compactBackgroundBusy(id: string): boolean {
    return (
      (this.shells?.runningCount(id) ?? 0) > 0 ||
      this.shells?.hasPendingWake(id) === true ||
      this.agyShellWake.has(id) ||
      (this.agyBackground?.tasks(id).length ?? 0) > 0
    )
  }

  async idleCompactSnapshot(peer: RpcPeer, id: string): Promise<IdleCompactSnapshot> {
    this.requireIdleCompact(peer)
    // 探测只读适配器记录，不为探测载入原生会话。
    if (!this.record(id)) throw new ThreadNotFound(id)
    return this.compactSnapshot(await this.load(id))
  }

  private compactSnapshot(live: LiveThread): IdleCompactSnapshot {
    const { projection } = live
    const id = projection.thread.id
    if (!this.hasAgyCompact(id))
      throw new ProtocolError(-32601, '这个 Antigravity 会话未声明 compact 命令')
    const meta = this.store.getMeta('thread', id)
    const latest = projection.turns.at(-1)
    const work = projection.turns.findLast((turn) => turn.items[0]?.type !== 'contextCompaction')
    const saved: AgyContextUsage | null = this.store.getMeta(AGY_CONTEXT_META, id)
    const usage =
      saved &&
      latest?.status === 'completed' &&
      saved.turnId === latest.id &&
      saved.model === currentModel(projection)
        ? saved
        : null
    return {
      idle:
        !projection.thread.ephemeral &&
        !meta?.archived &&
        !meta?.parentThreadId &&
        !live.running &&
        projection.status().type === 'idle' &&
        !this.compactBackgroundBusy(id) &&
        this.queue.list(id).length === 0,
      lastTurnId: work?.id ?? null,
      lastTurnActivityAt: work ? Math.max(work.startedAt, work.completedAt ?? 0) * 1000 : null,
      usageTurnId: usage?.turnId ?? null,
      usedTokens: usage?.usedTokens ?? null,
      windowTokens: usage?.windowTokens ?? null,
    }
  }

  /** 通过会话的 /compact 命令压缩；自动模式还要用当前快照核对。 */
  compact(
    peer: RpcPeer,
    live: LiveThread,
    snapshot?: unknown,
    requestTurnId?: unknown,
  ): { turnId?: string } {
    const { projection } = live
    const threadId = projection.thread.id
    if (this.agentId !== 'agy' || !this.hasAgyCompact(threadId))
      throw new ProtocolError(-32601, `${this.agentName()} 不支持手动压缩`)
    if (projection.thread.ephemeral) throw new ProtocolError(-32004, '临时线程没有 agent 会话')
    const unattended = snapshot !== undefined
    const requested = unattended ? requestTurnId : undefined
    let sampled: string | null = null
    if (unattended) {
      this.requireIdleCompact(peer)
      const current = this.compactSnapshot(live)
      if (
        !current.idle ||
        !current.usageTurnId ||
        current.usageTurnId !== current.lastTurnId ||
        !isDeepStrictEqual(current, snapshot)
      )
        throw new ProtocolError(-32009, '自动压缩之前会话状态已改变或用量未知')
      sampled = current.usageTurnId
    } else if (!projection.hasActiveTools()) this.finishUnsolicited(threadId)
    if (
      requested !== undefined &&
      (!isIdleCompactTurnId(requested) || projection.turns.some((turn) => turn.id === requested))
    )
      throw new ProtocolError(-32602, '自动压缩回合号无效或已使用')
    if (projection.active) throw new ProtocolError(-32009, '会话已有活动回合')
    // 什么都没有时 agy 会把“/compact”当普通的话交给模型
    if (!projection.turns.some((turn) => turn.status === 'completed'))
      throw new ProtocolError(-32600, '会话里还没有可压缩的内容')
    this.agyBackground?.stop(threadId)
    this.stoppedUnsolicited.delete(threadId)
    const notify = (method: string, value: any) => this.notify(threadId, method, value)
    this.subscribe(peer, threadId)
    // 先占用回合，等应答交给设备认领 turnId 再发维护回合通知。
    const staged: Array<() => void> = []
    const announce = unattended
      ? (method: string, value: any) => staged.push(() => notify(method, value))
      : notify
    const turn = projection.begin(announce, Date.now(), undefined, requested ?? randomUUID())
    live.starter = { turnId: turn.id, peerId: peer.id }
    projection.compaction(announce)
    this.save(live, true)
    const gate = unattended
      ? new Promise<void>((resolve) => {
          setImmediate(() => {
            for (const emit of staged) emit()
            resolve()
          })
        })
      : undefined
    this.drive(
      live,
      turn,
      async () => {
        if (
          unattended &&
          (!this.hasAgyCompact(threadId) ||
            this.compactBackgroundBusy(threadId) ||
            this.store.getMeta(AGY_CONTEXT_META, threadId)?.turnId !== sampled)
        )
          throw new Error('自动压缩之前会话能力、后台任务或用量已改变')
        return [{ type: 'text', text: `/${AGY_COMPACT_COMMAND}` }]
      },
      gate,
    )
    return unattended ? { turnId: turn.id } : {}
  }

  /**
   * agy 交出提示词后一直没有动静：查一次登录状态（用新起的进程探测，常驻进程的看法可能是旧的）。
   * 没登录或登录已失效：先 session/cancel，本回合报登录错误，换新进程。
   * 登录正常（或查不出是没登录）：模型可能在长时间思考、等一个慢工具，不停回合，只在回合里提示一句，
   * 用户可以自己停；常驻进程作废，等这个回合结束或被停下之后才换。有过任何动静就不管
   */
  private watchSilence(
    threadId: string,
    running: Running,
    agent: AgentHandle,
  ): { failed: Promise<never>; error: Error | null; stop(): void } {
    let fail: (error: Error) => void = () => {}
    const watch = {
      failed: new Promise<never>((_, reject) => {
        fail = reject
      }),
      error: null as Error | null,
      stop: () => clearTimeout(timer),
    }
    watch.failed.catch(() => {})
    const quiet = () => !running.heard && !running.stopped
    const waited = agySilenceMs()
    const check = async () => {
      if (!quiet()) return
      let signedOut: string | null = null
      try {
        await this.freshAgyCatalog()
      } catch (error) {
        // 登录问题由探测报成 -32600（failure）；探测本身出了别的错，不当作没登录
        if (error instanceof ProtocolError && error.code === -32600) signedOut = error.message
      }
      if (!quiet()) return
      // 换进程只在它闲下来以后（idleIn：没有已交出提示词的回合）
      this.agyRuntime(agent).retire()
      if (signedOut) {
        agent.connection.notify('session/cancel', { sessionId: threadId })
        watch.error = new Error(signedOut)
        fail(watch.error)
        return
      }
      this.notify(threadId, 'warning', {
        threadId,
        message: `${this.agentName()} 已 ${Math.round(waited / 1000)} 秒没有回应，可能仍在思考或等待工具；需要时可停止这个回合`,
      })
    }
    const timer = setTimeout(() => void check(), waited)
    timer.unref?.()
    return watch
  }

  /**
   * 收到 agy 独立错误帧后短宽限等待 session/prompt 正常返回：
   * 插话（turn/steer / steerShellWake）撞上上游模型报错时，agy acp 可能让挂起的后续 session/prompt 永不返回。
   * 宽限期内若未收到正常返回、也未被新正文/思考/工具进展或新一轮插话清除，则主动 session/cancel、
   * 按真实错误收尾回合，并 retire() 对应进程避免残留坏状态。
   */
  private watchAgyError(threadId: string, running: Running, agent: AgentHandle): AgyErrorWatch {
    let timer: ReturnType<typeof setTimeout> | undefined
    let closed = false
    let fail: (error: Error) => void = () => {}
    const watch: AgyErrorWatch = {
      failed: new Promise<never>((_, reject) => {
        fail = reject
      }),
      error: null,
      arm: (issue) => {
        clearTimeout(timer)
        timer = undefined
        if (closed || running.stopped) return
        timer = setTimeout(() => {
          timer = undefined
          if (closed || running.stopped || running.agyModelError !== issue) return
          const live = this.live.get(threadId)
          if (!live || live.running !== running || live.projection.active !== running.turn) return
          running.timing.mark('agyError.timeout', {
            generation: agent.generation,
            kind: issue.kind,
          })
          // 换进程只在它闲下来以后（idleIn：没有已交出提示词的回合）
          const runtime = this.agyRuntime(agent)
          if (runtime.current() === agent) runtime.retire()
          this.requests.reject((id) => id === threadId, TURN_STOPPED)
          agent.connection.notify('session/cancel', { sessionId: threadId })
          watch.error = new Error(`${this.agentName()}：${issue.text}`)
          fail(watch.error)
        }, agyErrorGraceMs(this.env))
        timer.unref?.()
      },
      clear: () => {
        clearTimeout(timer)
        timer = undefined
      },
      stop: () => {
        closed = true
        clearTimeout(timer)
        timer = undefined
      },
    }
    watch.failed.catch(() => {})
    return watch
  }

  /**
   * 回合开了之后在后台做的：接上会话、交设置、交提示词（prompt 给出要交的内容），按 agent 的应答收尾；
   * 出错按失败收尾，被打断的按打断
   */
  private drive(
    live: LiveThread,
    turn: AcpTurn,
    prompt: (agent: AgentHandle) => Promise<unknown[]>,
    announce?: Promise<void>,
    unsubmittedKind: 'userMessage' | 'turn' = 'turn',
  ): void {
    const { projection } = live
    const grant = live.pending.grantAgyFullAccess
    const threadId = projection.thread.id
    const notify = (method: string, value: any) => this.notify(threadId, method, value)
    const timing = new TurnTiming(this.timingLog, {
      harness: this.agentId,
      threadId,
      turnId: turn.id,
    })
    let accept: (sent: boolean) => void = () => {}
    const running: Running = {
      turn,
      timing,
      abort: new AbortController(),
      sent: false,
      stopped: false,
      done: Promise.resolve(),
      accepted: new Promise<boolean>((resolve) => {
        accept = resolve
      }),
      agent: null,
      prompt: null,
      heard: false,
    }
    live.running = running
    running.done = (async () => {
      let endedNormally = false
      let silence: ReturnType<AcpServer['watchSilence']> | null = null
      let errorWatch: AgyErrorWatch | null = null
      try {
        if (announce) await announce
        if (running.stopped || projection.active !== turn) return
        timing.mark('attach.started')
        const attachStats = { attempts: 0, resumeMs: 0, confirmMs: 0, totalMs: 0 }
        const agent = await this.attach(live, {
          signal: running.abort.signal,
          aborted: () => running.stopped || projection.active !== turn,
          timing,
          retry: 'turn',
          unsubmittedKind,
          stats: attachStats,
        })
        const seenVerification = this.agyVerification.get(agent.generation)
        timing.mark('attach.ended', {
          generation: agent.generation,
          ...(attachStats.attempts > 0
            ? {
                attempts: attachStats.attempts,
                resumeMs: attachStats.resumeMs,
                confirmMs: attachStats.confirmMs,
                totalMs: attachStats.totalMs,
              }
            : {}),
        })
        timing.mark('flush.started')
        await this.flush(live, agent)
        timing.mark('flush.ended')
        const blocks = await prompt(agent)
        // 接上会话的这会儿被打断了：提示词不交
        if (running.stopped || projection.active !== turn) return
        running.sent = true
        running.agent = agent
        running.prompt = this.ask(
          agent,
          'session/prompt',
          { sessionId: threadId, prompt: blocks },
          timing.prompt(agent.generation),
        )
        running.prompt.catch(() => {})
        silence = this.agentId === 'agy' ? this.watchSilence(threadId, running, agent) : null
        errorWatch = this.agentId === 'agy' ? this.watchAgyError(threadId, running, agent) : null
        running.errorWatch = errorWatch
        accept(true)
        // 插话又交了一条：前一条的应答（agy 回 end_turn）不算回合结束，等最后一条
        let response: any
        for (;;) {
          const current: Promise<any> | null = running.prompt
          const racers: Promise<any>[] = [current]
          if (silence) racers.push(silence.failed)
          if (errorWatch) racers.push(errorWatch.failed)
          try {
            response = await (racers.length > 1 ? Promise.race(racers) : current)
          } catch (error) {
            if (
              running.prompt === current ||
              error === silence?.error ||
              error === errorWatch?.error
            )
              throw error
            continue
          }
          if (running.prompt === current) break
        }
        endedNormally = response?.stopReason === 'end_turn'
        if (projection.active === turn) {
          const compactError =
            announce &&
            response?.stopReason !== 'cancelled' &&
            (!endedNormally || turn.items.some((item) => item.type === 'agentMessage'))
              ? 'Antigravity 未正常完成 /compact。'
              : undefined
          const issue = running.agyModelError
          const error = issue ? `${this.agentName()}：${issue.text}` : compactError
          projection.finish(
            running.stopped
              ? { interrupted: true }
              : error && response?.stopReason !== 'cancelled'
                ? { error }
                : {
                    stopReason: String(response?.stopReason ?? 'end_turn'),
                    usage: response?.usage,
                  },
            notify,
          )
          if (turn.status === 'failed' && issue?.kind === 'verification')
            this.noteAgyVerification(agent, issue.text)
          else if (
            endedNormally &&
            turn.status === 'completed' &&
            seenVerification === this.agyVerification.get(agent.generation)
          )
            this.agyVerification.delete(agent.generation)
        }
      } catch (error) {
        if (projection.active === turn)
          projection.finish(
            running.stopped
              ? { interrupted: true }
              : { error: error instanceof Error ? error.message : String(error) },
            notify,
          )
      } finally {
        silence?.stop()
        if (grant && live.pending.grantAgyFullAccess === grant)
          delete live.pending.grantAgyFullAccess
        errorWatch?.stop()
        running.errorWatch = null
        accept(false)
        timing.finish(running.stopped ? 'interrupted' : turn.status)
        if (live.running === running) live.running = null
        this.save(live, true)
        this.saveTurns(live)
        if (endedNormally && turn.status === 'completed' && running.agyContext)
          this.store.setMeta(AGY_CONTEXT_META, threadId, running.agyContext)
        if (
          endedNormally &&
          turn.status === 'completed' &&
          !running.stopped &&
          !this.accountStopping &&
          turn.items[0]?.type !== 'contextCompaction' &&
          agyNeedsReadback(running.agent?.caps.agentInfo?.version)
        )
          this.agyBackground?.start(threadId, turn.id)
        else this.agyBackground?.stop(threadId)
        if (!this.closed && !this.accountStopping)
          void this.serial(threadId, async () => {
            await this.applyPendingOverlayRefresh(live).catch(() => {})
            await this.release(threadId)
          }).catch(() => {})
      }
    })()
  }

  /**
   * turn/steer，仅 agy（declaration.mts 只给它声明）：回合进行中再交一条 session/prompt。agy 在当前步骤之后
   * 把这句话并进同一轮，前一条 prompt 随即回 end_turn，剩下的输出和最终应答都归新这条（drive 等最后一条）。
   * 用户的话先进本回合，不等 agent；同一个 clientUserMessageId 再发回原回合。
   */
  async steer(live: LiveThread, params: any): Promise<{ turnId: string }> {
    if (this.agentId !== 'agy')
      throw new ProtocolError(-32601, `${this.agentName()} 不支持往进行中的回合里插话`)
    const { projection } = live
    const clientId: string | null = params.clientUserMessageId ?? params.clientMessageId ?? null
    const submitted = clientId ? live.submitted.get(clientId) : undefined
    if (submitted) return { turnId: submitted.id }
    const input = checkedInput(params.input)
    const known = this.runtime.known
    if (known && !known.image && input.some((item) => /^(image|localImage)$/.test(item?.type)))
      throw new ProtocolError(-32602, `${this.agentName()} 不收图片`)
    const running = live.running
    const stale = () =>
      !running ||
      running.stopped ||
      projection.active !== running.turn ||
      running.turn.id !== params.expectedTurnId
    if (stale()) throw new ProtocolError(-32009, '指定回合与活动回合不一致')
    // 压缩不是对话：这时交的话会被 agy 当成压缩之后的新一轮，留给压完之后的回合
    if (projection.compacting())
      throw new ProtocolError(-32009, '正在压缩上下文，请等压缩结束后再发送')
    const current = running as Running
    // 回合刚开、提示词还没交给 agent：等它交出去再插，交不出去就是回合已经收尾
    if (!(await current.accepted) || stale() || !current.agent)
      throw new ProtocolError(-32009, '指定回合与活动回合不一致')
    const agent = current.agent
    const threadId = projection.thread.id
    const notify = (method: string, value: any) => this.notify(threadId, method, value)
    const { blocks, text } = await promptContent(input, agent.caps)
    if (stale()) throw new ProtocolError(-32009, '指定回合与活动回合不一致')
    projection.steerMessage(echoContent(input), clientId, notify)
    if (clientId) live.submitted.set(clientId, current.turn)
    this.remember(threadId, text, input, clientId)
    this.save(live, true)
    this.clearAgyModelError(current)
    const prompt = this.ask(
      agent,
      'session/prompt',
      { sessionId: threadId, prompt: blocks },
      current.timing.prompt(agent.generation),
    )
    // 前面那条还在等时这条先失败：由 drive 的循环取到，这里只防未处理的拒绝
    prompt.catch(() => {})
    current.prompt = prompt
    current.timing.mark('steer.sent', { generation: agent.generation })
    return { turnId: current.turn.id }
  }

  /**
   * 后台 shell 自己结束了（shared/src/background-shell.mts）：空闲时把结果作为一句话交给 agent，另开一轮并记成
   * 后台任务唤醒（不画成用户的话）。agy 存在可插话的活跃回合时直接走 session/prompt 并入当前回合；其余情况
   * （非 agy、正在 /compact 或回合已停）仍等回合收尾后再处理。
   */
  private shellFinished(threadId: string, tasks: ShellTask[]): void {
    if (this.closed || this.accountStopping) return
    const agy = this.agentId === 'agy'
    const queued = agy ? this.agyShellWake.get(threadId) : undefined
    if (queued) {
      queued.push(...tasks)
      return
    }
    const batch = tasks.slice()
    if (agy) this.agyShellWake.set(threadId, batch)
    void this.wake(threadId, batch)
      .catch((error) => {
        if (agy) batch.length = 0
        this.notify(threadId, 'warning', {
          message: `后台命令结束后没能叫醒 ${this.agentName()}：${error instanceof Error ? error.message : String(error)}`,
        })
      })
      .finally(() => {
        if (!agy) return
        this.agyShellWake.delete(threadId)
        if (batch.length) this.shellFinished(threadId, batch)
      })
  }

  /**
   * agy 活跃回合内将后台 shell 退出事件直接作为插话注入当前回合（分段输出、不生成用户消息气泡）。
   * 返回 true 表示当前这批已处理（已插话或均已被消费）；返回 false 表示不可插话或状态已变，留待外层回落。
   */
  private async steerShellWake(
    live: LiveThread,
    busy: Running,
    tasks: ShellTask[],
  ): Promise<boolean> {
    const threadId = live.projection.thread.id
    const canSteer = () =>
      !this.closed &&
      !this.accountStopping &&
      !this.shellWakeBlocked(threadId) &&
      live.running === busy &&
      !busy.stopped &&
      live.projection.active === busy.turn &&
      !live.projection.compacting()
    if (!canSteer()) return false
    if (!(await busy.accepted) || !canSteer() || !busy.agent) return false
    const isPending = (task: ShellTask) =>
      !task.stoppedBy && task.continuation?.state === 'registered'
    const dropProcessed = (handled: ReadonlySet<ShellTask>) => {
      for (let i = tasks.length - 1; i >= 0; i--) {
        const task = tasks[i]
        if (task && (handled.has(task) || !isPending(task))) tasks.splice(i, 1)
      }
    }
    for (;;) {
      const seen = new Set<string>()
      const snapshot: ShellTask[] = []
      for (const task of tasks) {
        if (!isPending(task) || seen.has(task.id)) continue
        seen.add(task.id)
        snapshot.push(task)
      }
      if (!snapshot.length) {
        dropProcessed(new Set())
        return true
      }
      const eventText = await formatShellEvent(snapshot)
      if (!canSteer() || !busy.agent) return false
      if (snapshot.some((task) => !isPending(task))) {
        dropProcessed(new Set())
        continue
      }
      const batch = this.shells?.claimWake(threadId, snapshot) ?? []
      dropProcessed(new Set(snapshot))
      if (!batch.length) continue
      const agent = busy.agent
      const notify = (method: string, value: any) => this.notify(threadId, method, value)
      const text = withStopNotice(eventText, this.shells?.takeStopNotice(threadId) ?? null)
      live.projection.closeCurrent(notify, false)
      this.save(live, true)
      this.clearAgyModelError(busy)
      const prompt = this.ask(
        agent,
        'session/prompt',
        {
          sessionId: threadId,
          prompt: [{ type: 'text', text }],
        },
        busy.timing.prompt(agent.generation),
      )
      // 前面那条还在等时这条先失败：由 drive 的循环取到，这里只防未处理的拒绝
      prompt.catch(() => {})
      busy.prompt = prompt
      busy.timing.mark('shellWake.steered', { generation: agent.generation })
      return true
    }
  }

  async wake(threadId: string, tasks: ShellTask[]): Promise<void> {
    const managed = this.agentId === 'agy'
    for (let attempt = 0; attempt < 600; attempt++) {
      if (this.closed) return
      if (managed && this.shellWakeBlocked(threadId)) {
        for (const task of tasks.splice(0)) this.shells?.cancelWake(threadId, task.id)
        return
      }
      const live = await this.load(threadId)
      const busy = live.running
      if (busy) {
        if (managed) {
          if (await this.steerShellWake(live, busy, tasks)) return
          if (this.closed) return
          if (this.shellWakeBlocked(threadId)) {
            for (const task of tasks.splice(0)) this.shells?.cancelWake(threadId, task.id)
            return
          }
          if (live.running === busy) await busy.done.catch(() => {})
          continue
        }
        await busy.done.catch(() => {})
        continue
      }
      const started = await this.serial(threadId, async () => {
        if (live.running || live.projection.active) return false
        if (this.closed || (managed && this.shellWakeBlocked(threadId))) return false
        const batch = managed ? (this.shells?.claimWake(threadId, tasks.splice(0)) ?? []) : tasks
        if (!batch.length) return true
        const notify = (method: string, value: any) => this.notify(threadId, method, value)
        const turn = live.projection.beginLive(notify, Date.now(), 'backgroundTask')
        live.starter = null
        this.save(live, true)
        this.drive(live, turn, async () => [
          {
            type: 'text',
            text: withStopNotice(
              await formatShellEvent(batch),
              this.shells?.takeStopNotice(threadId) ?? null,
            ),
          },
        ])
        return true
      })
      if (started) return
      await sleep(100)
    }
    if (managed) tasks.length = 0
  }

  private shellWakeBlocked(threadId: string): boolean {
    return (
      this.accountStopping ||
      this.stoppedUnsolicited.has(threadId) ||
      this.store.getMeta('thread', threadId)?.archived === true
    )
  }

  // 临时线程上的回合：没有 agent 会话。带输出结构的（标题、摘要）以空结果正常结束，客户端走自己的回退；普通回合拒绝
  private helperTurn(
    peer: RpcPeer,
    live: LiveThread,
    params: any,
    input: any[],
    clientId: string | null,
  ): AcpTurn {
    const { projection } = live
    if (params.outputSchema == null)
      throw new ProtocolError(-32602, 'ACP 入口的临时线程没有 agent 会话，不能运行普通回合')
    if (projection.active) throw new ProtocolError(-32009, '会话已有活动回合')
    const threadId = projection.thread.id
    const notify = (method: string, value: any) => this.notify(threadId, method, value)
    this.subscribe(peer, threadId)
    const turn = projection.beginLive(notify)
    if (clientId) live.submitted.set(clientId, turn)
    setImmediate(() => {
      projection.userMessage(
        echoContent(input.filter((part) => part?.type === 'text')),
        clientId,
        notify,
      )
      projection.finish({ stopReason: 'end_turn' }, notify)
    })
    return turn
  }

  /**
   * 客户端换的模型、强度、计划模式先记下（pending），会话接上时交给 agent（flush）。
   * agent 报了清单的，不在清单里的值拒绝（-32602）；agent 根本没报模型或强度的，客户端带来的值不管
   *（桌面端每个回合都带着它记得的模型、强度）。lenient：新建会话允许回退时，不认识的值也不管。
   */
  applySettings(live: LiveThread, params: any, lenient: boolean, requireCatalog = false): void {
    const catalog: Catalog = live.projection
    if (typeof params.permissions === 'string' && params.permissions.startsWith('acp:mode:')) {
      const value = params.permissions.slice('acp:mode:'.length)
      if (!modes(catalog).some((entry) => entry.value === value))
        throw new ProtocolError(-32602, `ACP agent 没有模式 ${value}`)
      live.pending.agentMode = value
      live.pending.mode = null
    } else if (params.permissions && params.permissions !== ':danger-full-access') {
      throw new ProtocolError(-32602, 'ACP 入口不提供此沙箱权限档')
    } else if (this.agentId === 'agy' && params.permissions === ':danger-full-access') {
      // 接回会话时原生模式可能变化；等 flush 拿到实际清单再决定是否需要切换。
      delete live.pending.agentMode
      live.pending.mode = null
    }
    const mode = params.collaborationMode?.mode
    const model = nonEmpty(params.model) ?? nonEmpty(params.collaborationMode?.settings?.model)
    const effort =
      nonEmpty(params.effort) ?? nonEmpty(params.collaborationMode?.settings?.reasoning_effort)
    const reject = (message: string) => {
      if (!lenient) throw new ProtocolError(-32602, message)
    }
    const choices = models(catalog)
    if (model && (choices.length || requireCatalog)) {
      if (choices.some((choice) => choice.value === model)) live.pending.model = model
      else reject(`${this.agentName()} 没有模型 ${model}`)
    }
    const levels = efforts(catalog)
    if (effort && (levels.length || requireCatalog)) {
      if (levels.some((choice) => choice.value === effort)) live.pending.effort = effort
      else reject(`${this.agentName()} 没有强度 ${effort}`)
    }
    if (!live.pending.agentMode && (mode === 'plan' || mode === 'default')) {
      if (mode === 'plan' && !planMode(catalog)) reject(`${this.agentName()} 没有计划模式`)
      else live.pending.mode = mode
    }
    if (this.agentId === 'agy' && typeof params.permissions === 'string') {
      const full = params.permissions === ':danger-full-access'
      if (live.projection.thread.ephemeral) live.agyFullAccess = full
      else if (full) live.pending.grantAgyFullAccess = Symbol()
      else {
        // 撤销不等原生模式切换，切换失败也不能继续代答。
        delete live.pending.grantAgyFullAccess
        live.agyFullAccess = false
        this.store.setMeta('agyApproval', live.projection.thread.id, false)
      }
    }
  }

  /**
   * 新建会话时客户端带来的（或记着的默认）模型、强度这个会话的 agent 不给：agent 升级后改了名、
   * 换了账号或档位。不让建会话失败，去掉这一项改用 agent 的默认，返回给用户的一句说明；都给的是 null
   */
  dropUnavailable(
    live: LiveThread,
    selection: { model?: unknown; effort?: unknown },
  ): string | null {
    const catalog: Catalog = live.projection
    const notes: string[] = []
    const model = nonEmpty(selection.model)
    const offered = models(catalog)
    if (model && offered.length && !offered.some((choice) => choice.value === model)) {
      selection.model = undefined
      const fallback = currentModel(catalog)
      const name = offered.find((choice) => choice.value === fallback)?.name ?? fallback
      notes.push(`没有模型 ${model}，已改用${name ? ` ${name}` : '默认模型'}`)
    }
    const effort = nonEmpty(selection.effort)
    const levels = efforts(catalog)
    if (effort && levels.length && !levels.some((choice) => choice.value === effort)) {
      selection.effort = undefined
      notes.push(`没有强度 ${effort}，已改用默认强度`)
    }
    return notes.length ? `${this.agentName()} ${notes.join('；')}` : null
  }

  agentName(): string {
    return (
      (this.runtime.current() ?? this.agyManaged?.current())?.resolved.spec.displayName ??
      this.agentId
    )
  }

  /** 记下的设置交给 agent（会话已经接上） */
  async flush(live: LiveThread, agent: AgentHandle): Promise<void> {
    const { projection, pending } = live
    const id = projection.thread.id
    const send = (method: string, params: unknown) => this.ask(agent, method, params)
    const { model, effort, mode, grantAgyFullAccess: grant } = pending
    pending.model = pending.effort = pending.mode = null
    if (pending.agentMode) {
      const target = pending.agentMode
      try {
        await setMode(send, id, projection, target)
      } catch (error) {
        // 撤销完全访问后，即使 agy 拒绝目标模式，也不能把失败的选择显示为已生效或在下一轮重试。
        if (this.agentId === 'agy' && pending.agentMode === target) delete pending.agentMode
        throw error
      }
      if (pending.agentMode === target) delete pending.agentMode
    }
    if (model && model !== currentModel(projection)) {
      const previousModel = currentModel(projection)
      await setModel(send, id, projection, model)
      this.checkAgyContextModel(live, previousModel)
    }
    if (effort && effort !== currentEffort(projection))
      await setEffort(send, id, projection, effort)
    const plan = planMode(projection)
    const now = currentMode(projection)
    const keepPlan = mode === 'plan' || (!mode && !grant && plan && now === plan)
    if (mode === 'plan' && plan && now !== plan) {
      live.previousMode = now
      await setMode(send, id, projection, plan)
    } else if ((live.agyFullAccess || grant) && !keepPlan) {
      // Auto 在转交审批前还会做原生审查。旧会话、定时任务和后台唤醒可能不再传权限，
      // 同样在交出提示词前切回本会话的 Default，不改共享进程的权限。
      if (now !== 'default' && (now || modes(projection).length)) {
        if (!hasMode(projection, 'default'))
          throw new ProtocolError(-32602, 'Antigravity 未提供 Default 模式')
        await setMode(send, id, projection, 'default')
        if (currentMode(projection) !== 'default')
          throw new ProtocolError(-32602, 'Antigravity 未切换到 Default 模式')
      }
      live.previousMode = null
    } else if (mode === 'default' && plan && now === plan) {
      const back =
        live.previousMode ?? modes(projection).find((choice) => choice.value !== plan)?.value
      live.previousMode = null
      if (back) await setMode(send, id, projection, back)
    }
    this.saveCatalog(live)
    if (grant && pending.grantAgyFullAccess === grant) {
      this.store.setMeta('agyApproval', id, true)
      live.agyFullAccess = true
      delete pending.grantAgyFullAccess
    }
  }

  /** 改设置：新授权要等原生设置成功；其他设置还没接上的等下一回合。 */
  async updateSettings(live: LiveThread, params: any): Promise<void> {
    const id = live.projection.thread.id
    const agent = this.agyManaged ? this.currentAgyAgent(id) : this.agents.host(id).current()
    const wantsModelOrEffort = Boolean(
      nonEmpty(params.model) ??
        nonEmpty(params.collaborationMode?.settings?.model) ??
        nonEmpty(params.effort) ??
        nonEmpty(params.collaborationMode?.settings?.reasoning_effort),
    )
    if (
      this.agentId === 'agy' &&
      !live.projection.thread.ephemeral &&
      !live.running &&
      wantsModelOrEffort &&
      models(live.projection).length === 0 &&
      agent &&
      !agent.connection.closed &&
      live.generation === agent.generation &&
      agent.caps.resume
    ) {
      // 模型目录此前暂空时，显式改模型或强度前先在同进程重取一次清单，仍为空则照常拒绝。
      // 进入接回锁后重新检查回合与进程状态，避免等待锁期间新回合已启动导致中途 resume。
      await this.serialAttach(id, async () => {
        if (
          this.closed ||
          live.running ||
          agent.connection.closed ||
          this.currentAgyAgent(id) !== agent ||
          this.live.get(id) !== live ||
          live.generation !== agent.generation ||
          models(live.projection).length > 0
        )
          return
        await this.refreshCatalogUnlocked(live, agent, this.closing.signal)
      })
    }
    this.applySettings(live, params, false, this.agentId === 'agy')
    if (live.projection.thread.ephemeral || (live.running && this.agentId !== 'agy')) return
    const currentAgent = this.agyManaged ? this.currentAgyAgent(id) : this.agents.host(id).current()
    const grant = live.pending.grantAgyFullAccess
    try {
      if (currentAgent && live.generation === currentAgent.generation)
        await this.flush(live, currentAgent)
      else if (grant) await this.flush(live, await this.attach(live))
    } finally {
      if (grant && live.pending.grantAgyFullAccess === grant) delete live.pending.grantAgyFullAccess
    }
  }

  async interrupt(id: string): Promise<void> {
    this.agyBackground?.stop(id)
    this.stoppedUnsolicited.add(id)
    if (this.unsolicited.has(id)) {
      this.currentAgyAgent(id)?.connection.notify('session/cancel', { sessionId: id })
      this.requests.reject((threadId) => threadId === id, TURN_STOPPED)
      this.finishUnsolicited(id, true)
    }
    const child = this.children.get(id)
    if (child) {
      const agent = this.agyManaged
        ? this.currentAgyAgent(child.parent)
        : this.agents.host(child.parent).current()
      if (!child.cancel || agent?.generation !== child.generation)
        throw new ProtocolError(-32004, 'agent 没有授权取消这个子会话')
      this.requests.reject((threadId) => threadId === id, TURN_STOPPED)
      agent.connection.notify('session/cancel', { sessionId: id })
      return
    }
    const live = this.live.get(id)
    const running = live?.running
    if (!live || !running || live.projection.active !== running.turn) return
    running.stopped = true
    running.abort.abort()
    running.errorWatch?.stop()
    // 挂着的审批撤回（回 agent “取消”，见 approvals.mts）
    this.requests.reject((threadId) => threadId === id, TURN_STOPPED)
    const agent = this.agyManaged ? this.currentAgyAgent(id) : this.agents.host(id).current()
    if (running.sent && agent && live.generation === agent.generation)
      agent.connection.notify('session/cancel', { sessionId: id })
    await within(running.done, INTERRUPT_WAIT_MS)
    // agent 迟迟不回 session/prompt 的，由适配器收尾
    if (live.projection.active === running.turn) {
      running.timing.finish('interrupted')
      live.projection.finish({ interrupted: true }, (method, params) =>
        this.notify(id, method, params),
      )
      this.saveTurns(live)
    }
  }

  /** 关闭会话只释放 agent 内存；历史留在 agent。最后一个订阅退出后才能关闭。 */
  async release(id: string): Promise<void> {
    const live = this.live.get(id)
    // 会话自己的进程：没人看、也没在跑就关掉，下次接上时再起
    if (
      live &&
      this.agents.owns(id) &&
      spoken(live) &&
      !live.running &&
      !live.projection.active &&
      !this.subscriptions.get(id)?.size
    ) {
      live.generation = 0
      await this.agents.drop(id)
    }
    const agent = this.agyManaged ? this.currentAgyAgent(id) : this.runtime.current()
    if (
      !live ||
      live.running ||
      live.projection.active ||
      this.subscriptions.get(id)?.size ||
      !agent?.caps.close ||
      this.store.getMeta('thread', id)?.parentThreadId
    )
      return
    if (live.generation === agent.generation)
      await this.ask(agent, 'session/close', { sessionId: id })
    this.save(live)
    this.saveTurns(live)
    live.generation = 0
    await this.terminals.closeAll(id)
    this.clientTools.release(
      id,
      this.agentId === 'agy' && this.store.getMeta('thread', id)?.archived !== true,
    )
    this.live.delete(id)
  }

  async deleteSession(id: string): Promise<void> {
    const agent =
      this.currentAgyAgent(id) ??
      (await (this.agyManaged ? await this.pickAgyRuntime(id) : this.runtime).agent())
    if (!agent.caps.delete) throw new ProtocolError(-32601, 'ACP agent 没有声明 session/delete')
    await this.interrupt(id)
    if (this.live.get(id)?.running)
      throw new ProtocolError(-32009, 'agent 尚未确认回合结束，暂不能删除会话')
    try {
      await agent.connection.request('session/delete', { sessionId: id })
    } catch (error) {
      if (!(error instanceof AcpError) || error.code !== -32002) throw this.failure(agent, error)
    }
    this.requests.reject((threadId) => threadId === id, '会话已删除')
    this.agyNativeBackground?.deleteThread(id)
    await this.agents.drop(id)
    await this.terminals.closeAll(id)
    this.clientTools.release(id)
    if (this.thread(id)) this.projects.assignThread(id, null)
    for (const scope of [
      'session',
      'thread',
      'catalog',
      'turns',
      'turnOrigins',
      'turnPlans',
      'forkAnchors',
      AGY_COMMANDS_META,
      AGY_CONTEXT_META,
      'agyApproval',
      'environment',
      'dynamicTools',
      AGY_MANAGER_BRIDGE,
      SYSTEM_PROMPT_META,
      SYSTEM_PROMPT_OVERLAY,
    ])
      this.store.deleteMeta(scope, id)
    this.store.deleteInputs(id)
    this.live.delete(id)
    this.known.delete(id)
    this.notify(id, 'thread/deleted', {})
    this.subscriptions.delete(id)
  }

  closePeer(peer: RpcPeer): void {
    if (this.powerObserver.close(peer)) return
    this.peers.delete(peer.id)
    this.declared.delete(peer.id)
    this.resumeToolsPeers.delete(peer)
    this.skillPeers.delete(peer.id)
    this.clientTools.drop(peer.id)
    this.files.closePeer(peer.id)
    this.processes.closePeer(peer.id)
    for (const [id, ids] of this.subscriptions) {
      ids.delete(peer.id)
      if (!this.subscribers(id).length) {
        this.agyBackground?.stop(id)
        this.finishUnsolicited(id)
      }
      if (!this.closed) void this.serial(id, () => this.release(id)).catch(() => {})
    }
    for (const id of [...this.ephemeral.keys()]) this.releaseEphemeral(id)
    this.requests.dropPeer(peer.id, '客户端已断开')
  }

  // signalled：是被结束信号要求退出的，交给 AcpRuntime.close 定怎么关 agent
  async close(signalled = false): Promise<void> {
    this.closed = true
    this.closing.abort()
    this.agyBackground?.close()
    this.agyNativeBackground?.close()
    for (const id of this.unsolicited.keys()) this.finishUnsolicited(id, true)
    await this.terminalLogin.close()
    this.requests.reject(() => true, '适配器正在关闭')
    await this.shells?.close()
    for (const live of this.live.values()) {
      live.running?.abort.abort()
      live.running?.errorWatch?.stop()
      if (live.projection.active) {
        live.projection.finish({ interrupted: true }, () => {})
        this.saveTurns(live)
      }
    }
    await Promise.all([
      this.agents.close(signalled),
      this.runtime.close(signalled, true),
      this.agyManaged?.close(signalled, true),
      this.agyIsolated?.close(signalled, true),
      this.agyCatalog?.close(signalled),
    ])
    this.agyCatalog?.flushRefresh()
    // agent 退出后，接回途中或正在收尾的回合仍可能写本地历史。
    await Promise.allSettled(
      [...this.live.values()].flatMap((live) => (live.running ? [live.running.done] : [])),
    )
    await this.clientTools.close()
    await this.terminals.closeAll()
    this.files.close()
    await this.processes.close()
    this.store.close()
  }
}

/** 等 work，最多等 ms；计时器用完就清掉，不拖住进程退出 */
async function within(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([work, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))])
  } finally {
    clearTimeout(timer)
  }
}

const nonEmpty = (value: unknown): string | null =>
  typeof value === 'string' && value ? value : null

const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32)

const INPUT_TYPES = new Set(['text', 'skill', 'mention', 'image', 'localImage'])

/** 输入先查一遍类型：回合开出来之前就拒绝认不得的 */
function checkedInput(input: unknown): any[] {
  if (!Array.isArray(input)) throw new ProtocolError(-32602, 'input 必须是数组')
  for (const item of input)
    if (!INPUT_TYPES.has(item?.type))
      throw new ProtocolError(-32602, `不支持输入类型: ${item?.type}`)
  return input
}

function threadOf(record: SessionRecord): AcpThread {
  return {
    id: record.id,
    cwd: record.cwd,
    name: record.name,
    preview: record.preview,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    forkedFromId: record.forkedFromId,
    ephemeral: false,
  }
}
