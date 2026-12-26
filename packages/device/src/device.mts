import { homedir } from 'node:os'
import { DINGTALK_TOOLS_NAMESPACE } from '../../protocol/src/client-tools-dingtalk.mjs'
import { FEISHU_TOOLS_NAMESPACE } from '../../protocol/src/client-tools-feishu.mjs'
import {
  deviceMachineEnabled,
  deviceToolSwitches,
} from '../../protocol/src/client-tools-settings.mjs'
import { DINGTALK_EXTENSION } from '../../protocol/src/dingtalk.mjs'
import { MANAGER_NOTIFICATION } from '../../protocol/src/manager.mjs'
import { MODEL_RANKING_ENABLED } from '../../protocol/src/model-ranking.mjs'
import { PATH_PICKER_EXTENSION } from '../../protocol/src/path-picker.mjs'
import { THREAD_READ_STATE } from '../../protocol/src/thread-read-state.mjs'
import { protectedAttachmentOwners } from './attachment-active.mjs'
import { AttachmentRetention } from './attachment-retention.mjs'
import { registerAutomationGuide } from './automation-guide.mjs'
import { DeviceDingTalkService, type DingTalkOptions } from './dingtalk/service.mjs'
import { DingTalkTools } from './dingtalk/tools.mjs'
import { RestrictedImDispatcher } from './im-dual-mode.mjs'
import type { ImWakeHost } from './im-wake-policy.mjs'
import { DeviceModelRanking } from './model-ranking.mjs'
import type { AuthorizeTurn } from './restricted-authorization.mjs'
import { RestrictedAuthorizer } from './restricted-authorizer.mjs'
import { ResumeTools } from './resume-tools.mjs'
import { reserveSessionWork } from './session-capacity.mjs'
import { prepareSessionTools } from './session-client-tools.mjs'
import { ThreadReadStates } from './thread-read-state.mjs'
// 设备进程的主体：一台机器上的多个 harness 运行时收在一个入口（聚合面）后面。
// 这里只管各条客户端连接共用的东西；一条连接上的事在 session.mts。

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { BACKGROUND_TASKS_NOTIFICATION } from '../../protocol/src/background-tasks.mjs'
import { CLIENT_TOOL_NAMESPACE, clientToolFailure } from '../../protocol/src/client-tools.mjs'
import { AGY_EXTERNAL_NAMESPACE } from '../../protocol/src/client-tools-agy-external.mjs'
import { REPOSITORY_NAMESPACE } from '../../protocol/src/client-tools-repository.mjs'
import { EXTENSION } from '../../protocol/src/device.mjs'
import {
  DEVICE_AUTOSTART_CHANGED,
  DEVICE_AUTOSTART_EXTENSION,
} from '../../protocol/src/device-autostart.mjs'
import { DEVICE_COMPUTER_USE_CHANGED } from '../../protocol/src/device-computer-use.mjs'
import { HARNESS_INSTALL_NOTIFICATION } from '../../protocol/src/device-harness-install.mjs'
import { DEVICE_POWER_CHANGED } from '../../protocol/src/device-power.mjs'
import type { DeviceSettingsSnapshot } from '../../protocol/src/device-settings.mjs'
import type { DirectWsEndpointInfo, DirectWsPrincipal } from '../../protocol/src/direct-ws.mjs'
import { EXTERNAL_SOURCES_EXTENSION } from '../../protocol/src/external-sources.mjs'
import { FEISHU_EXTENSION } from '../../protocol/src/feishu.mjs'
import { HARNESS_CONFIG_NOTIFICATION } from '../../protocol/src/harness-config.mjs'
import {
  MACHINE_APPROVAL_CONTROLS,
  MACHINE_APPROVAL_SIGNING,
  MACHINE_APPROVALS,
} from '../../protocol/src/machine-approvals.mjs'
import { managerInputMethod } from '../../protocol/src/manager-idle-compact.mjs'
import {
  NATIVE_BACKGROUND_NAMESPACE,
  supportsNativeBackground,
} from '../../protocol/src/native-background-wake.mjs'
import {
  REMOTE_CHROME_CHANGED,
  REMOTE_CHROME_PENDING_PREFIX,
} from '../../protocol/src/remote-chrome.mjs'
import { REVIEWS_EXTENSION } from '../../protocol/src/reviews.mjs'
import { taskCardsSettingKey } from '../../protocol/src/session-tree.mjs'
import { SUGGESTION_RETENTION_SETTING } from '../../protocol/src/suggestion-inbox.mjs'
import {
  MANAGER_TIMED_APPROVALS_EXTENSION,
  TIMED_APPROVALS_EXTENSION,
} from '../../protocol/src/timed-approvals.mjs'
import { TOOL_IMAGES_SETTING } from '../../protocol/src/tool-images.mjs'
import { TURN_NOTICE } from '../../protocol/src/turn-notices.mjs'
import { RECOVERY_CHANGED } from '../../protocol/src/turn-recovery.mjs'
import { WORKTREE_DEFAULTS, WORKTREE_SETTING } from '../../protocol/src/worktrees.mjs'
import { PINNED_SECTION_ID } from '../../shared/src/thread-sections.mjs'
import { DeviceApprovals } from './approvals.mjs'
import { DeviceBackground } from './background.mjs'
import { ClientToolInvoker } from './client-tool-invoke.mjs'
import { ClientToolRouter } from './client-tools.mjs'
import { CodexTitles } from './codex-titles.mjs'
import { ComputerUseRouter } from './computer-use-routing.mjs'
import type { ControlChannel, ControlState } from './control.mjs'
import { DeviceAutostart } from './device-autostart.mjs'
import {
  type DeviceComputerUseOptions,
  DeviceComputerUseRuntime,
} from './device-computer-use-runtime.mjs'
import { DeviceLayer } from './device-layer.mjs'
import type { ProcessLimits } from './device-processes.mjs'
import { DeviceTools } from './device-tools.mjs'
import { connectEngineLink, type EngineLink, EngineUnavailable } from './engine-link.mjs'
import { agyExternalTool } from './external/agy-external-tools.mjs'
import { DeviceExternalRpc } from './external/device-rpc.mjs'
import { type DeviceExternalOptions, DeviceExternalService } from './external/device-service.mjs'
import { FeishuManagerTools } from './feishu/manager-tools.mjs'
import { DeviceFeishuRpc } from './feishu/rpc.mjs'
import { type DeviceFeishuOptions, DeviceFeishuService } from './feishu/service.mjs'
import type { FlowLimits } from './flow.mjs'
import { deviceInfo, deviceVersion, HarnessCatalog } from './harness-info.mjs'
import { WorkspaceImporter } from './importer.mjs'
import type { LoopWatch } from './loop-watch.mjs'
import { DeviceMachineApprovals } from './machine-approvals.mjs'
import { managedCodexInput, originalModel } from './managed-provider.mjs'
import { DeviceManagement } from './management.mjs'
import { DeviceManagers } from './manager.mjs'
import { managerNow } from './manager-store.mjs'
import { NativeBackgroundStore } from './native-background-store.mjs'
import { NativeBackgroundWake } from './native-background-wake.mjs'
import { dialectFor } from './native-codex.mjs'
import { DevicePairing, type PairingConfig } from './pairing.mjs'
import { PowerActivity } from './power-activity.mjs'
import { providerIdle } from './power-probe.mjs'
import { hasActiveTurn } from './probe.mjs'
import { RecoveryActions } from './recovery-actions.mjs'
import { RemoteChromeRouter } from './remote-chrome-routing.mjs'
import { DeviceChromeRuntime } from './remote-chrome-runtime.mjs'
import { RepositoryTools } from './repository-tools.mjs'
import { RestartResume } from './restart-resume.mjs'
import { RestartStore } from './restart-store.mjs'
import {
  RESTRICTED_IM_TOOLS_NAMESPACE,
  RESTRICTED_SESSION_FIELD,
  RestrictedSessionRegistry,
} from './restricted-session.mjs'
import { DeviceReviews, DeviceReviewsRpc } from './reviews.mjs'
import { ACTIVITY_METHOD, type DeviceActivity, serviceInfo } from './service-info.mjs'
import {
  ClientSession,
  type HarnessSource,
  type SessionHost,
  type SessionTiming,
  type UpstreamConfig,
} from './session.mjs'
import { SessionArchives } from './session-archive.mjs'
import { sessionHistory } from './session-history.mjs'
import { currentPermission } from './session-permissions.mjs'
import { openSessionDatabase, SessionStore } from './session-store.mjs'
import { sessionToolsHandler } from './session-tools.mjs'
import { SessionTree } from './session-tree.mjs'
import { openDeviceStore } from './store.mjs'
import { DEFAULT_TASK_TIMING, type TaskTiming } from './task-run.mjs'
import { DEFAULT_TASK_SETTINGS, type TaskClock, type TaskSettings } from './task-scheduler.mjs'
import { DeviceTasks } from './tasks.mjs'
import { registerTasksTool } from './tasks-tool.mjs'
import { ThreadIndex } from './thread-index.mjs'
import { TimedApprovals } from './timed-approvals.mjs'
import { ToolImages } from './tool-images.mjs'
import { TurnNotices } from './turn-notices.mjs'
import { TurnPrincipalRegistry } from './turn-principal-policy.mjs'
import { TurnRecoveryObserver } from './turn-recovery.mjs'
import { unattendedReply } from './unattended.mjs'
import {
  type Connector,
  isObject,
  UpstreamRpcError,
  type Wire,
  type WireHandlers,
} from './wire.mjs'
import { Workspaces } from './workspaces.mjs'
import { gitVersion } from './worktree-git.mjs'
import { WorktreeLife } from './worktree-life.mjs'
import { openWorktreeDatabase, type WorktreeSettings, Worktrees } from './worktrees.mjs'

/** 记一条结构化的摘要：事件名和少量字段（不带正文、内容、密钥） */
export type DeviceTrace = (
  event: string,
  fields: Record<string, unknown>,
  level?: 'info' | 'warn' | 'error',
) => void

export interface DeviceOptions {
  authorizeTurn?: AuthorizeTurn
  external?: Pick<DeviceExternalOptions, 'deviceSocket' | 'fixture'>
  /** 飞书来源；生产与 external 同时开，测试经 fixture 指向回环假服务端 */
  feishu?: Pick<DeviceFeishuOptions, 'fixture' | 'cliBinary'>
  dingtalk?: Pick<DingTalkOptions, 'fixture'>
  managerIdleCompactClock?: () => number
  /** 隔离验收的附件主目录；生产取系统 home。 */
  attachmentHome?: string
  /** 隔离测试可开启暂时隐藏的模型等级排序。 */
  modelRankingEnabled?: boolean

  /** 无控制进程的隔离夹具使用；生产开关来自设备设置。 */
  clientToolSettings?: Record<string, boolean>

  /** 设备进程自己的状态目录，设备库 device.sqlite 放在里面 */
  stateDir: string
  chromeBinary?: string
  /** 可选的工作机本地 Computer Use 运行时配置；不传时保持默认关闭 */
  computerUse?: Omit<DeviceComputerUseOptions, 'stateDir' | 'onChanged' | 'log'>
  /** 可选的只读直连 WSS 端点信息查询钩子（默认关闭） */
  directWsInfo?: () => DirectWsEndpointInfo | null
  /**
   * 设备级的工作区第一次启用时，要不要从各引擎现有的项目导入。
   * 默认要。只有测试会关：和导入无关的测试不想让设备进程自己另开连接去读上游。
   */
  importExisting?: boolean
  /** 启动时就知道的上游。有控制通道时，主进程给的名单排在前面，这里有而那边没有的排在后面 */
  upstreams: UpstreamConfig[]
  /**
   * 和适配器主进程之间的控制通道。有它才有设置功能，这台设备上全部已知的 harness（包括没起来的）
   * 和它们没起来的原因也是它给的。没有时只知道 upstreams 里的那几个，连得上就算可用。
   */
  control?: ControlChannel
  /** 按套接字地址（unix://路径）连一个运行时：主进程给的名单里、不在 upstreams 里的 harness 用它 */
  dial?(socket: string): Connector
  version?: string
  timing?: Partial<SessionTiming>
  /** 属于设备的进程（可重连的终端）的上限和期限。没给的用默认值，见 device-processes.mts */
  processes?: Partial<ProcessLimits>
  /** 进程输出的流量控制看发送积压的两条线。只有测试会改 */
  flow?: Partial<FlowLimits>
  /** 运行日志：连接的建立与断开、harness 的可用状态变化。不给就不记 */
  log?(line: string): void
  /** 结构化的摘要（logs/device.jsonl）：连接、每个客户端请求的成败和耗时。不给就不记 */
  trace?: DeviceTrace
  loopWatch?: LoopWatch
  /** 定时任务的时钟和时限。只有测试会改 */
  tasks?: { clock?: TaskClock; timing?: Partial<TaskTiming>; maxTimerMs?: number }
  /** 内部连接替引擎看着没人拿的请求：先等多久、隔多久再看（毫秒），见 engine-link.mts。只有测试会改 */
  engineLinks?: { heldGraceMs?: number; heldRecheckMs?: number }
  /**
   * 扫码绑定手机（devicePairing）：钥匙文件、主机钥匙、适配器命令行在哪。main.mts 按这台机器给；
   * 不给就没有这项扩展，也不碰任何钥匙文件（和配对无关的测试都不给）
   */
  pairing?: PairingConfig
  /** 没有主进程在管设置时要不要每回合收尾（设置键 sessions.wrapUp），缺省要。只有夹具会关 */
  wrapUp?: boolean
  /** 没有主进程在管设置时提不提醒收尾（设置键 sessions.wrapUpReminder），缺省提醒。只有夹具会关 */
  wrapUpReminder?: boolean
}

/**
 * 有主进程在管时，等它把设置送过来再开始排定时任务，最多等这么久（毫秒）：
 * 总开关关着的话，刚起来就不该把错过的补跑了
 */
const TASK_SETTINGS_WAIT_MS = 10_000
/** 主进程跑一次 `codex debug models --bundled` 最多等多久（它那边自己等 20 秒） */
const CODEX_CATALOG_TIMEOUT_MS = 30_000

/** 主进程推来的定时任务设置（settings_tasks.go）。没有、不成样子的项用默认值 */
export function taskSettings(state: ControlState | null): TaskSettings {
  const given = state?.tasks
  const settings = { ...DEFAULT_TASK_SETTINGS }
  if (isObject(given)) {
    if (typeof given.enabled === 'boolean') settings.enabled = given.enabled
    if (Number.isInteger(given.maxConcurrent) && (given.maxConcurrent as number) >= 1)
      settings.maxConcurrent = given.maxConcurrent as number
    if (
      Number.isInteger(given.approvalTimeoutMinutes) &&
      (given.approvalTimeoutMinutes as number) >= 1
    )
      settings.approvalTimeoutMinutes = given.approvalTimeoutMinutes as number
  }
  return settings
}

const DEFAULT_TIMING: SessionTiming = {
  retryMs: [500, 1000, 2000, 5000],
  handshakeTimeoutMs: 10_000,
  settleMs: 3000,
  // Pi 每次列表都要扫描原生会话目录，dsh 每次都要问一遍它的后台进程，给得宽一些
  listTimeoutMs: 60_000,
  probeTimeoutMs: 15_000,
  // 和客户端等一个请求的默认时限（packages/core 的 rpc.mts，30 秒）一样长：
  // 再久，发起新建的那一头自己都已经不等了
  startedHoldMs: 30_000,
  // 原生 codex 发给各条连接的几份客户端工具调用前后只差几毫秒，见 client-tools.mts
  clientToolGraceMs: 50,
  // 子会话里的审批、提问挂了这么久没人答，算它停下来在等用户（会话树的唤醒看它）
  needsUserMs: 10_000,
  // 父会话最后一个回合结束超过这么久，子会话的回报不再主动唤醒它，等用户发话或“立即处理”
  wakeIdleMs: 24 * 3600_000,
  // 会话树为读设置、开提醒或唤醒回合订阅的会话，用不着了隔这么久退订：原生 codex 只卸载没人订阅的会话，
  // 卸载了才放开写入锁，ChatGPT.app 等别的应用才打得开
  releaseMs: 5000,
}

/** 设备设置里的工作树那一组（Go 层 settings_worktrees.go 声明）。没写、写坏了的用默认值；根目录默认在状态目录下 */
export function worktreeSettings(
  values: Record<string, unknown> | undefined,
  stateDir: string,
): WorktreeSettings {
  const root = values?.[WORKTREE_SETTING.root]
  const prefix = values?.[WORKTREE_SETTING.branchPrefix]
  const fetch = values?.[WORKTREE_SETTING.fetchFirst]
  const clean = values?.[WORKTREE_SETTING.autoCleanup]
  const count = (key: string, fallback: number, least: number, most: number) => {
    const value = values?.[key]
    return typeof value === 'number' && Number.isInteger(value) && value >= least && value <= most
      ? value
      : fallback
  }
  return {
    root: typeof root === 'string' && root.trim() ? root.trim() : join(stateDir, 'worktrees'),
    branchPrefix: typeof prefix === 'string' ? prefix.trim() : WORKTREE_DEFAULTS.branchPrefix,
    fetchFirst: typeof fetch === 'boolean' ? fetch : WORKTREE_DEFAULTS.fetchFirst,
    autoCleanup: typeof clean === 'boolean' ? clean : WORKTREE_DEFAULTS.autoCleanup,
    keepCount: count(WORKTREE_SETTING.keepCount, WORKTREE_DEFAULTS.keepCount, 1, 200),
    keptDays: count(WORKTREE_SETTING.keptDays, WORKTREE_DEFAULTS.keptDays, 7, 365),
  }
}

/**
 * 设置里“会话编排”的开关（Go 层的 settings_sessions.go 声明）。没有主进程在管（没有设置功能）时按开着算
 */
export const SESSION_TREE_SETTING = 'sessions.enabled'

/**
 * 设置里“每回合收尾”的总开关（同在 settings_sessions.go）：开着时新会话的 litch_sessions 带 wrap_up，规则要求
 * 每回合先收尾再写最终回答；关掉时新会话不带 wrap_up、规则里不提收尾，也不提醒。没有主进程在管时看
 * DeviceOptions.wrapUp，缺省开着
 */
export const WRAP_UP_SETTING = 'sessions.wrapUp'

/**
 * 设置里“提醒收尾”的开关（同在 settings_sessions.go）：用户发起的回合结束时模型没调 litch_sessions.wrap_up，
 * 替它开一个回合提醒。没有主进程在管时看 DeviceOptions.wrapUpReminder，缺省开着
 */
export const WRAP_UP_REMINDER_SETTING = 'sessions.wrapUpReminder'

export class DeviceServer {
  private readonly resumeTools = new ResumeTools(
    () => this.control?.state?.snapshot.values ?? this.options.clientToolSettings,
    { setTools: (id, tools) => this.sessionTree.store.setTools(id, tools) },
    (id) => {
      const manager = this.managers.store.forThread(id)
      // agy 经理会话不随普通恢复悄悄替换工具以免未经确认触发前缀缓存失效；规则热更与原地 refresh 走 replaceTools=true。
      return (
        this.restrictedSessions.isRestricted(id) ||
        manager?.status === 'ended' ||
        manager?.harness === 'agy' ||
        this.managers.resets.refusal(id) !== null
      )
    },
    () => this.tasks !== null,
    () =>
      this.computerUse?.status.enabled === true && this.computerUse.status.helperPresent === true,
  )
  private prepareSession(
    params: Record<string, unknown>,
    harness: string,
    runtime: Record<string, unknown> | null,
    native: boolean,
    chromeRouting = true,
    computerRouting = true,
    restricted = false,
  ): Record<string, unknown> {
    const values = this.control?.state?.snapshot.values ?? this.options.clientToolSettings
    return prepareSessionTools(params, harness, runtime, native, values, {
      tasks: this.tasks !== null,
      deviceChrome: chromeRouting && this.chrome?.status.enabled === true,
      deviceComputerUse:
        computerRouting &&
        this.computerUse?.status.enabled === true &&
        this.computerUse.status.helperPresent === true,
      restricted,
      desktopNamespaces: restricted
        ? []
        : this.host.clientTools.executors(null).flatMap((peer) => [...peer.clientToolNamespaces]),
    })
  }

  private readonly turnNotices = new TurnNotices((notice) =>
    this.announce(TURN_NOTICE, notice, EXTENSION.turnNotices),
  )
  private readonly host: SessionHost
  private readonly sessions = new Set<ClientSession>()
  private readonly db: DatabaseSync
  /** 会话树的库（sessions.sqlite），带迁移，和 device.sqlite 分开 */
  private readonly sessionsDb: DatabaseSync
  private readonly index: ThreadIndex
  private readonly workspaces: Workspaces
  private readonly importer: WorkspaceImporter | null
  readonly attachments: AttachmentRetention
  private readonly readStates: ThreadReadStates
  private readonly layer: DeviceLayer
  private readonly options: DeviceOptions
  private readonly control: ControlChannel | null
  private power: PowerActivity | null = null
  private readonly recovery: TurnRecoveryObserver
  private readonly recoveryActions: RecoveryActions
  private readonly powerDisconnected = new Set<string>()
  private readonly powerRunning = new Map<string, boolean>()
  private lastPower = ''
  private readonly version: string
  /** 定时任务。任务库打不开时是 null */
  private readonly tasks: DeviceTasks | null
  private tasksWait: NodeJS.Timeout | null = null
  private readonly taskTiming: TaskTiming
  /** 设备进程自己开着的引擎连接：设备进程关的时候一起关 */
  private readonly engineLinks = new Set<EngineLink>()
  /** 主进程给的名单里的 harness 怎么连，按套接字地址记着 */
  private readonly dialed = new Map<string, Connector>()
  /** 上一次发给客户端的设置快照（起步时是主进程给的第一份现状），用来判断是不是真的变了 */
  private lastSnapshot: string | null = null
  /** 有几次写入正在进行。大于 0 时设置变化的通知先攒着，见 holdSettings */
  private settling = 0
  /** 还没告诉客户端的那些变化动过的设置键 */
  private readonly unannounced = new Set<string>()
  private closed = false
  /** 由设备进程自己执行的 litch_ 命名空间（litch_tasks、litch_sessions），见 device-tools.mts */
  readonly deviceTools: DeviceTools
  /** 会话树：父子关系、提案、回报与唤醒（session-tree.mts） */
  readonly modelRanking: DeviceModelRanking
  readonly sessionTree: SessionTree
  readonly restrictedSessions: RestrictedSessionRegistry
  readonly turnPolicies: TurnPrincipalRegistry
  readonly restrictedIm: RestrictedImDispatcher
  readonly managers: DeviceManagers
  readonly external: DeviceExternalService | null
  readonly feishu: DeviceFeishuService | null
  readonly dingtalk: DeviceDingTalkService | null
  /** 外部发言的审批；由来源冻结动作，审批结果在经理库里一起提交。 */
  readonly reviews: DeviceReviews | null
  private readonly stopAutostartWatch: () => void
  /** 原生 codex 会话的自动起名 */
  readonly titles: CodexTitles
  /** 每个会话的后台任务（backgroundTasks 扩展） */
  readonly background: DeviceBackground
  private readonly machineApprovals: DeviceMachineApprovals
  readonly nativeBackground: NativeBackgroundWake
  readonly restart: RestartResume
  /** 上一次看到的“会话编排”开关，变了才动 */
  private orchestrating: boolean
  /** 扫码绑定手机。没给配置时是 null */
  private readonly pairing: DevicePairing | null
  /** 手机上批准：桌面端挂的卡片（只在内存） */
  private readonly approvals: DeviceApprovals
  private readonly timedApprovals: TimedApprovals
  private readonly chrome: DeviceChromeRuntime | null
  readonly computerUse: DeviceComputerUseRuntime | null
  readonly computerUseRouter: ComputerUseRouter | null
  private directWsInfoProvider: (() => DirectWsEndpointInfo | null) | null = null
  /** 设备层的工作树。这台机器上没有 git 时是 null */
  readonly worktrees: Worktrees | null
  readonly worktreeLife: WorktreeLife | null
  readonly archives: SessionArchives
  private readonly worktreesDb: DatabaseSync | null

  constructor(options: DeviceOptions) {
    mkdirSync(options.stateDir, { recursive: true, mode: 0o700 })
    const modelRankingEnabled = options.modelRankingEnabled ?? MODEL_RANKING_ENABLED
    this.options = options
    this.control = options.control ?? null
    this.version = options.version ?? deviceVersion()
    this.db = openDeviceStore(options.stateDir)
    // 先建索引（它把上一次留下的临时会话清掉），再建工作区
    this.index = new ThreadIndex(this.db)
    this.readStates = new ThreadReadStates(this.db, this.index, (state) =>
      this.announce(THREAD_READ_STATE.changed, state, EXTENSION.threadReadState),
    )
    this.readStates.log = options.log ?? (() => {})
    this.readStates.latest = async (harness, threadId) => {
      const params = {
        threadId,
        limit: 20,
        sortDirection: 'desc',
        itemsView: 'summary',
      }
      // 优先复用会话树现成的常驻引擎连接，省掉新开连接握手（如 agy 的 runtime/info）的超时风险。
      const existing = this.sessionTree.existingLink(harness)
      if (existing) {
        try {
          const link = await existing
          if (!link.closed)
            return await link.request('thread/turns/list', params, { timeoutMs: 15000 })
        } catch {
          // 现成连接刚断或不可用时退回临时连接
        }
      }
      const link = await this.openEngineLink(harness, {
        handshakeTimeoutMs: 15000,
        observeSnapshots: false,
      })
      try {
        return await link.request('thread/turns/list', params, { timeoutMs: 15000 })
      } finally {
        link.close()
      }
    }
    this.workspaces = new Workspaces(this.db, (method, params, extension) =>
      this.announce(method, params, extension),
    )
    this.timedApprovals = new TimedApprovals(this.db, (method, params, extension) =>
      this.announce(method, params, extension),
    )
    this.timedApprovals.onGranted = (grant) => {
      // 每条连接只遍历一次待答请求；没有审批的工作线不参与代答。
      for (const session of this.sessions) session.timedApprovalGranted(grant)
      for (const link of this.engineLinks) link.timedApprovalGranted?.(grant)
    }
    this.background = new DeviceBackground({
      announce: (method, params, extension) => this.announce(method, params, extension),
    })
    const info = deviceInfo(this.version)
    info.extensions.push(
      EXTENSION.filePreview,
      EXTENSION.fileBrowser,
      EXTENSION.shortMedia,
      EXTENSION.fileRealpath,
    )
    info.extensions.push(EXTENSION.mediaImages, EXTENSION.browserUpload)
    info.extensions.push(EXTENSION.toolImages)
    info.extensions.push(EXTENSION.fileDownload)
    info.extensions.push(EXTENSION.fileAttachments)
    info.extensions.push(EXTENSION.turnRecovery)
    info.extensions.push(EXTENSION.turnNotices, EXTENSION.threadReadState)
    this.recovery = new TurnRecoveryObserver({
      check: async (harness, threadId, includeTurns) => {
        const deadline = Date.now() + 5000
        const link = await this.openEngineLink(harness, {
          handshakeTimeoutMs: 5000,
          observeSnapshots: false,
        })
        try {
          return {
            thread: await sessionHistory(
              link,
              threadId,
              includeTurns,
              1,
              Math.max(1, deadline - Date.now()),
            ),
          }
        } finally {
          link.close()
        }
      },
      announce: (notice) => this.announce(RECOVERY_CHANGED, notice, EXTENSION.turnRecovery),
      ...(options.trace ? { trace: options.trace } : {}),
    })
    this.recoveryActions = new RecoveryActions(this.recovery, (harness) =>
      this.openEngineLink(harness, { handshakeTimeoutMs: 5000 }),
    )
    this.recovery.resumed(this.control?.state?.wake)
    this.recovery.start()
    // 设置功能要有适配器主进程在管才有：客户端看这份列表决定出不出设置界面
    if (this.control) info.extensions.push(EXTENSION.deviceSettings)
    if (this.control && modelRankingEnabled) info.extensions.push(EXTENSION.modelRanking)
    if (this.control) info.extensions.push(EXTENSION.harnessRuntime)
    // 服务的来历也是主进程给的：有它在管，声明过的客户端才问得到“在跑的是哪一份”
    if (this.control) info.extensions.push(EXTENSION.serviceActivity)
    if (this.control) info.extensions.push(EXTENSION.deviceService)
    if (this.control) info.extensions.push(EXTENSION.devicePower)
    // 给设备装 harness：装的事在主进程里做（登记表、用户的环境、装完重启它），也是有它在管才有
    if (this.control) info.extensions.push(EXTENSION.harnessInstall)
    // 可重连的终端：进程可以属于设备
    info.extensions.push(EXTENSION.deviceProcesses)
    // harness 详情设置：统一模式（只是文件操作）由设备进程做，原生 codex 的 litch/harness/* 由设备进程替它翻译。
    // 各引擎自己支不支持看它们各自的声明
    info.extensions.push(EXTENSION.harnessConfig)
    const log = options.log ?? (() => {})
    // 扫码绑定手机：一起来就清掉上次留下的一次性钥匙行；拿不到适配器命令行、Windows 管理员账号时不列这项扩展
    this.pairing = options.pairing
      ? new DevicePairing(options.pairing, {
          announce: (method, params, extension) => this.announce(method, params, extension),
          log,
        })
      : null
    if (this.pairing?.available) info.extensions.push(EXTENSION.devicePairing)
    // 手机上批准只是转交，设备上什么都不要
    this.approvals = new DeviceApprovals({
      changed: (id) => this.sessionTree?.clientRequestsChanged(id),
      announce: (method, params, extension) => this.announce(method, params, extension),
      log,
    })
    info.extensions.push(EXTENSION.clientApprovals)
    info.extensions.push(MACHINE_APPROVALS, MACHINE_APPROVAL_SIGNING, MACHINE_APPROVAL_CONTROLS)
    this.chrome =
      options.chromeBinary && process.platform === 'linux'
        ? new DeviceChromeRuntime(
            options.stateDir,
            this.version,
            (status) => this.announce(REMOTE_CHROME_CHANGED, status, EXTENSION.remoteChrome),
            log,
            options.chromeBinary,
          )
        : null
    if (this.chrome) info.extensions.push(EXTENSION.remoteChrome)
    this.directWsInfoProvider = options.directWsInfo ?? null
    this.computerUse = options.computerUse
      ? new DeviceComputerUseRuntime({
          ...options.computerUse,
          toolSettings: () => {
            const values = this.control?.state?.snapshot.values ?? options.clientToolSettings
            return {
              computer: deviceToolSwitches(values, null).computer,
              harnesses: Object.fromEntries(
                this.harnesses().map(({ id }) => [id, deviceToolSwitches(values, id).computer]),
              ),
            }
          },
          stateDir: options.stateDir,
          onChanged: (status) =>
            this.announce(DEVICE_COMPUTER_USE_CHANGED, status, EXTENSION.deviceComputerUse),
          log,
        })
      : null
    this.computerUseRouter = this.computerUse ? new ComputerUseRouter(this.computerUse) : null
    if (this.computerUse) info.extensions.push(EXTENSION.deviceComputerUse)
    const taskTiming = { ...DEFAULT_TASK_TIMING, ...options.tasks?.timing }
    this.taskTiming = taskTiming
    this.deviceTools = new DeviceTools(log)
    registerAutomationGuide(
      this.deviceTools,
      () => this.chrome?.status.enabled === true,
      () =>
        this.computerUse?.status.enabled === true && this.computerUse.status.helperPresent === true,
    )
    // litch_tasks 是第一个注册者：调用从哪条连接来都由设备进程答
    registerTasksTool(this.deviceTools, {
      tasks: () => this.tasks,
      workspaces: this.workspaces,
      openEngineLink: (harness) => this.openEngineLink(harness),
    })
    this.tasks = DeviceTasks.open({
      stateDir: options.stateDir,
      harnesses: () => this.harnesses(),
      index: this.index,
      workspaces: this.workspaces,
      announce: (method, params, extension) => this.announce(method, params, extension),
      log,
      version: this.version,
      timing: taskTiming,
      // 对准已有会话的任务回合：带上排着的子会话回报，并将回合的开始和结束通知会话树
      turnHooks: {
        input: (threadId, input) => this.sessionTree.beforeDeviceTurn(threadId, input),
        started: (harness, threadId, turnId) =>
          this.sessionTree.turnEvent(harness, 'turn/started', { threadId, turn: { id: turnId } }),
        ended: (harness, threadId, turnId, status) =>
          this.sessionTree.turnEvent(harness, 'turn/completed', {
            threadId,
            turn: { id: turnId, status: status === 'timedOut' ? 'interrupted' : status },
          }),
      },
      ...(options.tasks?.clock ? { clock: options.tasks.clock } : {}),
      ...(options.tasks?.maxTimerMs ? { maxTimerMs: options.tasks.maxTimerMs } : {}),
      // harness 正在起（比如服务刚重启、错过的运行正要补跑）时等它一会儿
      openEngineLink: (harness) =>
        this.openEngineLink(harness, { waitMs: taskTiming.harnessWaitMs }),
      backgroundTasks: (threadId) => this.background.tasks(threadId),
      backgroundWakes: (threadId) => this.background.wakes(threadId),
      heldTarget: (threadId) => this.managers?.resets.holdsTaskTarget(threadId) ?? false,
      continuationPending: (threadId) => this.nativeBackground?.pending(threadId) ?? false,
      // 工作树在下面才建好，用的时候再取
      worktrees: () => this.worktrees,
    })
    // 定时任务：任务存在设备上，到点由设备进程自己连上 harness 去跑
    if (this.tasks) info.extensions.push(EXTENSION.deviceTasks)
    this.layer = new DeviceLayer({
      ...(options.processes ? { processes: options.processes } : {}),
      ...(options.flow ? { flow: options.flow } : {}),
      // 设备上这类进程多了少了，告诉所有声明过这项扩展的连接：别的窗口的终端列表跟着变
      announce: (method, params, extension) => this.announce(method, params, extension),
      log,
    })
    this.layer.toolImages = new ToolImages(
      join(options.stateDir, 'media'),
      () =>
        (this.control?.state?.snapshot.values ?? options.clientToolSettings)?.[
          TOOL_IMAGES_SETTING
        ] !== false,
      log,
    )
    if (this.control) {
      // 已经到了的那一份是现状，之后和它不一样才算变化
      if (this.control.state) {
        this.lastSnapshot = JSON.stringify(this.control.state.snapshot)
        this.applyProcessLimits(this.control.state)
      }
      this.control.onState = (state) => this.controlChanged(state)
      this.control.onAsk = (method) => this.asked(method)
      // 安装任务的进度：只发给握手时声明了 harnessInstall 的连接
      this.control.onInstall = (job) =>
        this.announce(HARNESS_INSTALL_NOTIFICATION.changed, job, EXTENSION.harnessInstall)
    }
    this.sessionsDb = openSessionDatabase(options.stateDir)
    // 工作树：要有 git 才列这项扩展
    this.worktreesDb = gitVersion() ? openWorktreeDatabase(options.stateDir) : null
    this.worktrees = this.worktreesDb
      ? new Worktrees(this.worktreesDb, {
          settings: () => this.worktreeSettings(),
          announce: (method, params, extension) => this.announce(method, params, extension),
          log,
        })
      : null
    info.extensions.push(EXTENSION.harnessProjectPermissions, PATH_PICKER_EXTENSION)
    info.extensions.push(TIMED_APPROVALS_EXTENSION, MANAGER_TIMED_APPROVALS_EXTENSION)
    if (this.worktrees) info.extensions.push(EXTENSION.worktrees)
    this.orchestrating = this.sessionTreeOn()
    this.sessionTree = new SessionTree({
      ...(modelRankingEnabled ? { modelRanking: () => this.modelRanking.config() } : {}),
      toolsBusy: (threadId) => this.deviceTools.busy(threadId),
      clientRequests: (threadId) =>
        this.approvals.list(threadId, true).map((card) => ({
          id:
            card.kind === 'browserSite' && card.summary.location === 'sessionDevice'
              ? `${REMOTE_CHROME_PENDING_PREFIX}${card.id}`
              : `client:${card.id}`,
          threadId,
          harness: this.index.lookup(threadId) ?? '',
          turnId: null,
          kind: 'clientApproval',
          createdAt: card.openedAt,
          // 标题只放网站名，可以为空：客户端按 kind 写成本地语言的“登录 某网站”
          title:
            card.kind === 'computerSelf'
              ? 'Litch'
              : card.kind === 'browserSite'
                ? card.summary.location === 'sessionDevice'
                  ? `Chrome · ${card.summary.device}`
                  : card.summary.origin
                : card.summary.site.trim(),
          summary:
            card.kind === 'computerSelf' || card.kind === 'browserSite'
              ? card.summary.origin
              : [card.summary.origin, card.summary.reason].filter(Boolean).join('\n'),
          canRespond: false,
          reason: 'executor_required',
        })),
      inheritClientTools: (parentId, childId) => this.host.clientTools.inherit(parentId, childId),
      harnesses: () => this.harnesses(),
      openEngineLink: (harness) => this.openEngineLink(harness),
      index: this.index,
      workspaces: this.workspaces,
      store: new SessionStore(this.sessionsDb),
      pendingChanged: (threadId) => this.nativeBackground?.schedule(threadId),
      worktrees: this.worktrees,
      enabled: () => this.sessionTreeOn(),
      tasksEnabled: () => this.tasks !== null,
      refreshClientTools: (harness, tools) => this.resumeTools.tools(harness, tools),
      managerResetEnvironment: () => ({
        settings: this.control?.state?.snapshot.values ?? this.options.clientToolSettings ?? {},
        backgroundWake: this.nativeBackground.enabled('codex'),
        executors: [
          ...new Set(
            this.host.clientTools.executors(null).flatMap((peer) => [...peer.clientToolNamespaces]),
          ),
        ].sort(),
      }),
      managerResetTasks: (threadId, transfer) => {
        if (!this.tasks) throw new Error('The scheduled task store is unavailable.')
        const tasks = this.tasks.store.tasks()
        const blocked = new Map(
          tasks
            .filter(
              (task) =>
                !transfer && task.target.kind === 'thread' && task.target.threadId === threadId,
            )
            .map((task) => [task.id, { id: task.id, name: task.name }]),
        )
        for (const run of this.tasks.store.runsIn(['queued', 'running']))
          if (
            run.threadId === threadId &&
            (!transfer || run.status === 'running' || this.tasks.isExecuting(run.id))
          ) {
            const task = tasks.find((task) => task.id === run.taskId)
            blocked.set(run.taskId, { id: run.taskId, name: task?.name ?? run.taskId })
          }
        return [...blocked.values()]
      },
      rebindManagerTasks: (from, to, harness) => {
        if (!this.tasks) throw new Error('The scheduled task store is unavailable.')
        this.tasks.rebindManagerTarget(from, to, harness)
      },
      resumeManagerTasks: () => this.tasks?.resumeManagerTargets(),
      announce: (method, params, extension) => this.announce(method, params, extension),
      machineLineageChanged: () => this.machineApprovals?.lineageChanged(),
      threadStarted: (harness, thread) => {
        for (const session of this.sessions) session.threadStarted(harness, thread)
      },
      timeoutMs: options.timing?.listTimeoutMs ?? DEFAULT_TIMING.listTimeoutMs,
      needsUserMs: options.timing?.needsUserMs ?? DEFAULT_TIMING.needsUserMs,
      wakeIdleMs: options.timing?.wakeIdleMs ?? DEFAULT_TIMING.wakeIdleMs,
      releaseMs: options.timing?.releaseMs ?? DEFAULT_TIMING.releaseMs,
      taskTurn: (threadId, turnId) => this.tasks?.isTaskTurn(threadId, turnId) ?? false,
      backgroundWorking: (threadId) =>
        this.nativeBackground?.working(threadId) ?? this.background.running(threadId),
      continuationPending: (threadId) => this.nativeBackground?.pending(threadId) ?? false,
      restarting: (id) => this.restart?.blocked(this.index.lookup(id) ?? '', id) ?? false,
      restartInterrupted: (id, turn) => this.restart?.interrupting(id, turn) ?? false,
      backgroundRunning: (threadId) => this.background.running(threadId),
      backgroundTasks: (threadId) => this.background.tasks(threadId),
      backgroundWakes: (threadId) => this.background.wakes(threadId),
      wrapUp: () => {
        const value = this.control?.state?.snapshot.values[WRAP_UP_SETTING]
        return this.control ? value !== false : options.wrapUp !== false
      },
      wrapUpReminder: () => {
        const value = this.control?.state?.snapshot.values[WRAP_UP_REMINDER_SETTING]
        return this.control ? value !== false : options.wrapUpReminder !== false
      },
      // 任务卡按 harness 的开关（settings_sessions.go 的 taskCardsSetting）：没写过、没有主进程在管都按开着算
      taskCards: (harness) =>
        this.control?.state?.snapshot.values[taskCardsSettingKey(harness)] !== false,
      log,
    })
    this.nativeBackground = new NativeBackgroundWake({
      store: new NativeBackgroundStore(this.sessionsDb),
      sessions: this.sessionTree.store,
      link: (harness) => this.sessionTree.link(harness),
      watch: (harness, threadId) => this.sessionTree.watch(harness, threadId),
      confirmIdle: (threadId) => this.sessionTree.idle(threadId),
      canContinue: (threadId, allowActive) =>
        this.sessionTree.canAutoContinue(threadId, allowActive),
      blockedReason: (threadId, allowActive) =>
        this.sessionTree.autoContinueBlock(threadId, allowActive),
      changed: (threadId) => {
        this.background.refresh(threadId)
        if (!this.nativeBackground.pending(threadId) && !this.sessionTree.isActive(threadId))
          this.sessionTree.backgroundSettled(threadId, this.background.tasks(threadId))
      },
      log,
    })
    this.background.continuation = (id) => this.nativeBackground.working(id)
    this.deviceTools.register(
      NATIVE_BACKGROUND_NAMESPACE,
      (call) => this.nativeBackground.tool(call),
      { declare: false },
    )
    this.sessionTree.onTurnEnded((id) => this.nativeBackground.schedule(id))
    info.extensions.push(EXTENSION.nativeBackgroundWake)
    this.modelRanking = new DeviceModelRanking(this.sessionTree, this.control)
    const openManagers = () =>
      new DeviceManagers(
        this.sessionTree,
        options.stateDir,
        (harness, thread) => {
          this.titles?.born(harness, thread)
        },
        options.managerIdleCompactClock,
      )
    this.managers = options.loopWatch
      ? options.loopWatch.measure('manager.startup', openManagers)
      : openManagers()
    this.sessionTree.managers = this.managers
    this.restrictedSessions = new RestrictedSessionRegistry(this.sessionTree.store)
    this.turnPolicies = new TurnPrincipalRegistry()
    this.sessionTree.restricted = this.restrictedSessions
    this.sessionTree.turnPolicies = this.turnPolicies
    const restrictedAuthorizer = new RestrictedAuthorizer()
    this.restrictedIm = new RestrictedImDispatcher({
      externalAuthorizer: () => restrictedAuthorizer.current,
      ...(options.authorizeTurn ? { authorizeTurn: options.authorizeTurn } : {}),
      restrictedSessions: this.restrictedSessions,
      turnPolicies: this.turnPolicies,
      openEngineLink: (harness) => this.openEngineLink(harness),
      seeThread: (thread, harness) => {
        if (typeof thread.id === 'string') {
          this.index.see(
            { id: thread.id, updatedAt: thread.updatedAt, ephemeral: thread.ephemeral },
            harness,
          )
        }
      },
      rememberTools: (threadId, tools) => this.sessionTree.store.setTools(threadId, tools),
      log,
    })
    this.timedApprovals.managerRoot = (id) => this.managers.store.forThread(id)?.id
    // 遇到另一位经理的主会话就止步，不能因两棵树有祖先关系把授权扩到另一位经理。
    const timedOwner = (id: string, roots: ReadonlyMap<string, string>) => {
      const seen = new Set<string>()
      let current: string | undefined = id
      while (current && !seen.has(current)) {
        const owner = roots.get(current)
        if (owner) return owner
        seen.add(current)
        current = this.sessionTree.store.parentOf(current)?.parentThreadId
      }
      return undefined
    }
    const timedRoots = () =>
      new Map(this.managers.store.managerHeads().map(({ threadId, id }) => [threadId, id]))
    this.timedApprovals.managerOwner = (id) => timedOwner(id, timedRoots())
    this.timedApprovals.managerChildren = (managerId) => {
      const roots = timedRoots()
      return this.sessionTree.store
        .children()
        .flatMap(({ threadId }) =>
          !roots.has(threadId) && timedOwner(threadId, roots) === managerId ? [threadId] : [],
        )
    }
    this.external = options.external
      ? new DeviceExternalService({
          ...options.external,
          stateDirectory: options.stateDir,
          managers: this.managers,
          log,
          announce: (method, params) => this.announce(method, params, EXTERNAL_SOURCES_EXTENSION),
        })
      : null
    this.managers.external = this.external
    if (this.external) info.extensions.push(EXTERNAL_SOURCES_EXTENSION)
    this.reviews =
      options.feishu || options.dingtalk
        ? new DeviceReviews({
            managers: this.managers.store,
            now:
              options.feishu?.fixture?.now ??
              (options.dingtalk?.fixture?.now
                ? () => Math.floor((options.dingtalk?.fixture?.now?.() ?? Date.now()) / 1000)
                : managerNow),
            log,
            announce: (method, params) => this.announce(method, params, REVIEWS_EXTENSION),
          })
        : null
    this.feishu = options.feishu
      ? new DeviceFeishuService({
          ...options.feishu,
          stateDirectory: options.stateDir,
          managers: this.managers.store,
          reviews: this.reviews,
          log,
          announce: (method, params) => this.announce(method, params, FEISHU_EXTENSION),
        })
      : null
    this.dingtalk =
      options.dingtalk && this.reviews
        ? new DeviceDingTalkService({
            ...options.dingtalk,
            stateDirectory: options.stateDir,
            managers: this.managers.store,
            reviews: this.reviews,
            log,
            announce: (method, params) => this.announce(method, params, DINGTALK_EXTENSION),
          })
        : null
    if (this.external?.agent || this.feishu) {
      const feishu = this.feishu
      const feishuTools =
        feishu &&
        new FeishuManagerTools(feishu, {
          manager: (call) => {
            const mark = this.managers.lines.mark(call.threadId)
            const manager = mark && this.managers.store.manager(mark.managerId)
            if (
              manager?.status !== 'active' ||
              !this.sessionTree.isCurrentExternalTurn(call.threadId, call.turnId)
            )
              return null
            if (
              mark?.role === 'line' &&
              isObject(call.arguments) &&
              typeof call.arguments.operationId === 'string'
            ) {
              const record = feishu.outbox.get(call.arguments.operationId)
              if (record && record.threadId !== call.threadId) return null
            }
            return manager
          },
        })
      this.deviceTools.register(
        AGY_EXTERNAL_NAMESPACE,
        agyExternalTool(
          this.sessionTree,
          () => this.external?.agent ?? null,
          (call, context) =>
            feishuTools?.handle(call, context) ??
            Promise.resolve(clientToolFailure('disabled', 'Feishu is disabled on this device.')),
        ),
        { harness: 'agy' },
      )
    }
    if (this.feishu) info.extensions.push(FEISHU_EXTENSION)
    if (this.dingtalk) info.extensions.push(DINGTALK_EXTENSION)
    if (this.reviews) info.extensions.push(REVIEWS_EXTENSION)
    const autostart = new DeviceAutostart(this.control, log)
    if (this.control) info.extensions.push(DEVICE_AUTOSTART_EXTENSION)
    this.stopAutostartWatch = autostart.watch(options.stateDir, (params) =>
      this.announce(DEVICE_AUTOSTART_CHANGED, params, DEVICE_AUTOSTART_EXTENSION),
    )
    this.deviceTools.allowed = (threadId, namespace, tool) =>
      this.managers.questions.allowed(threadId, namespace, tool) &&
      this.managers.resets.toolsAllowed(threadId, namespace, tool) &&
      this.restrictedSessions.isToolAllowed(threadId, namespace) &&
      (!this.restrictedSessions.isRestricted(threadId) || this.turnPolicies.hasPolicy(threadId))
    this.deviceTools.refusal = (threadId) => {
      if (this.restrictedSessions.isRestricted(threadId)) {
        if (!this.turnPolicies.hasPolicy(threadId)) {
          return `[PRINCIPAL_POLICY_MISSING] Restricted session "${threadId}" has no verified turn principal policy.`
        }
        return `[PRINCIPAL_POLICY_TOOL_FORBIDDEN] Tool call is blocked by restricted session "${threadId}" boundary.`
      }
      return this.managers.resets.refusal(threadId)
    }
    info.extensions.push(
      EXTENSION.manager,
      EXTENSION.managerResetTarget,
      EXTENSION.managerBoardTransfer,
      EXTENSION.managerFeedback,
      EXTENSION.managerPosts,
      EXTENSION.managerIgnore,
      EXTENSION.managerRequestIgnore,
      EXTENSION.managerPaging,
      EXTENSION.managerIssues,
      EXTENSION.managerIssueDiscussions,
      EXTENSION.managerIssueWaiting,
      EXTENSION.managerIssueV2,
      EXTENSION.managerIssueChat,
      EXTENSION.suggestionInbox,
    )
    this.index.onChanged = () => this.sessionTree.suggestions.changed()
    this.deviceTools.register(CLIENT_TOOL_NAMESPACE.manager, (call) => this.managers.tool(call))
    this.deviceTools.register(REPOSITORY_NAMESPACE, new RepositoryTools(this.managers).handle)
    if (this.feishu) this.wireFeishu(this.feishu)
    if (this.dingtalk) this.wireDingTalk(this.dingtalk)
    if (this.feishu || this.dingtalk)
      this.deviceTools.register(RESTRICTED_IM_TOOLS_NAMESPACE, this.restrictedIm.toolHandler)
    // 以前删会话时没删它带的动态工具（每个几十 KB）：设备不认识的会话的那一行清一次。
    // 索引是空的（device.sqlite 刚建、刚换过）时分不出哪些会话还在，留到下次启动
    const sessionStore = this.sessionTree.store
    if (sessionStore.chore('pruneThreadTools') && !this.index.empty()) {
      const dropped = sessionStore.pruneTools((threadId) => this.index.lookup(threadId) !== null)
      sessionStore.choreDone('pruneThreadTools')
      if (dropped > 0) log(`清掉了 ${dropped} 个已删会话留下的动态工具`)
    }
    // 归档时子会话跟着走、模型的 litch_sessions.archive（session-archive.mts）
    this.archives = new SessionArchives({
      tree: this.sessionTree,
      worktreeLife: () => this.worktreeLife,
      pinned: (threadId) =>
        this.workspaces.sections.placement(threadId)?.section.id === PINNED_SECTION_ID,
      shelved: (threadId, archived) => {
        this.managers.observe(archived ? 'thread/archived' : 'thread/unarchived', { threadId })
        for (const session of this.sessions) session.threadShelved(threadId, archived)
      },
      log,
    })
    this.deviceTools.register(
      CLIENT_TOOL_NAMESPACE.sessions,
      sessionToolsHandler(this.sessionTree, this.archives),
    )
    // 工作树跟着会话的归档、删除、重新打开走，定时清理（worktree-life.mts）
    this.worktreeLife = this.worktrees
      ? new WorktreeLife(this.worktrees, {
          known: (threadId) => this.index.recent(threadId),
          pinned: (threadId) =>
            this.workspaces.sections.placement(threadId)?.section.id === PINNED_SECTION_ID,
          running: (threadId) => this.sessionTree.isActive(threadId),
          roots: () =>
            this.workspaces.projects
              .list()
              .flatMap((project) => project.roots.map((root) => root.path)),
          log,
        })
      : null
    this.worktreeLife?.start()
    // 重新跟踪还在跑的子会话，并检查排队的回报是否该唤醒父会话；无客户端连接也照常唤醒
    this.sessionTree.restoreSource = (id) => this.archives.unarchive(id)
    this.sessionTree.setSuggestionRetention(
      this.control?.state?.snapshot.values[SUGGESTION_RETENTION_SETTING],
    )
    this.sessionTree.started()
    this.readStates.follow = (threadId) => this.sessionTree.follow(threadId)
    // 子会话的后台任务跑完后，如果引擎不会自行续跑，由会话树补一条回报
    this.background.onSettled((threadId, tasks) =>
      this.sessionTree.backgroundSettled(threadId, tasks),
    )
    // 有后台任务在跑的会话：设备进程的连接跟着它，跑完以后引擎自己续跑的回合里调设备工具（收尾、任务卡）有执行方
    this.background.onBusy((threadId) => this.sessionTree.follow(threadId))
    const managerBoardChanged = (threadId: string) => {
      const manager = this.managers.lines.managerFor(threadId)
      if (manager) this.managers.changed(manager.id)
    }
    this.background.onBusy(managerBoardChanged)
    this.background.onSettled(managerBoardChanged)
    this.background.onBusy(() => this.power?.changed())
    this.background.onSettled(() => this.power?.changed())
    this.titles = new CodexTitles({
      openEngineLink: (harness) => this.openEngineLink(harness),
      store: this.sessionTree.store,
      log,
    })
    const chrome = this.chrome
    const computerUseRouter = this.computerUseRouter
    const router = new ClientToolRouter({
      timedApproval: (threadId, category) =>
        this.timedApprovals.active(threadId, category) !== null,
      ...(computerUseRouter ? { computerUse: computerUseRouter } : {}),
      ...(chrome
        ? {
            remoteChrome: new RemoteChromeRouter(chrome),
            chromeHostLabel: () => chrome.status.hostLabel,
            projectChromeApproval: (prompt) => this.approvals.openChrome(prompt),
            chromeFullAccess: async (harness, threadId) => {
              try {
                const link = await this.openEngineLink(harness, { observeSnapshots: false })
                try {
                  const config = await link.request(
                    'thread/resume',
                    { threadId, excludeTurns: true },
                    { timeoutMs: 5000 },
                  )
                  return currentPermission(config) === ':danger-full-access'
                } finally {
                  link.close()
                }
              } catch {
                return false
              }
            },
          }
        : {}),
      enabled: (harness, namespace) => {
        const switches = deviceToolSwitches(
          this.control?.state?.snapshot.values ?? this.options.clientToolSettings,
          harness,
        )
        return namespace === 'litch_browser'
          ? switches.browser
          : namespace === 'litch_computer'
            ? switches.computer
            : namespace === 'litch_machine'
              ? deviceMachineEnabled(
                  this.control?.state?.snapshot.values ?? this.options.clientToolSettings,
                )
              : true
      },
      unattended: (threadId) => this.sessionTree.unattended(threadId),
      restrictedPolicy: (threadId, turnId) => ({
        restricted: this.restrictedSessions.isRestricted(threadId),
        imOnly: this.restrictedSessions.get(threadId)?.imOnly === true,
        policy: this.turnPolicies.getTurnPolicy(threadId, turnId),
      }),
      graceMs: options.timing?.clientToolGraceMs ?? DEFAULT_TIMING.clientToolGraceMs,
      log,
    })
    const clientInvoke = new ClientToolInvoker({
      router,
      index: this.index,
      isRestricted: (threadId) => this.restrictedSessions.isRestricted(threadId),
      log,
    })
    this.machineApprovals = new DeviceMachineApprovals({
      db: this.sessionsDb,
      line: (threadId) => {
        const roots = timedRoots()
        if (roots.has(threadId)) return
        const owner = timedOwner(threadId, roots)
        const manager = owner ? this.managers.store.manager(owner) : null
        const child = this.sessionTree.store.parentOf(threadId)
        if (
          manager &&
          manager.status !== 'ended' &&
          child &&
          !this.index.archived(manager.threadId)
        )
          return { managerThreadId: manager.threadId, title: child.title }
      },
      source: (peer, threadId, callId, namespace) =>
        router.ownsApprovalCall(peer, threadId, callId, namespace) ||
        clientInvoke.ownsApprovalCall(peer, threadId, callId, namespace),
      allowed: (threadId, namespace) =>
        !this.index.archived(threadId) &&
        this.sessionTree.unattended(threadId) !== null &&
        (namespace !== 'litch_machine' ||
          deviceMachineEnabled(
            this.control?.state?.snapshot.values ?? this.options.clientToolSettings,
          )),
      announce: (method, params, extension) => this.announce(method, params, extension),
      task: (threadId, task) => this.background.desktopTask(threadId, task),
      deliver: (threadId, text, id, onDispatch) =>
        this.sessionTree.deliverMachineResult(threadId, text, id, onDispatch),
      log,
    })
    this.machineApprovals.schedule()
    this.attachments = new AttachmentRetention({
      home: options.attachmentHome ?? homedir(),
      stateDir: options.stateDir,
      log,
      inUse: (owner) =>
        router.hasSubscribers(owner.harness, owner.threadId) ||
        this.sessionTree.isActive(owner.threadId) ||
        this.background.running(owner.threadId) > 0,
      protectedOwners: (owners) =>
        protectedAttachmentOwners(
          owners,
          this.harnesses().map((source) => ({
            id: source.id,
            connect: source.connect,
            running: source.managed ? ['running', 'starting'].includes(source.managed.state) : true,
            native: source.managed ? source.managed.native === true : source.native === true,
          })),
          this.version,
        ),
    })
    this.restart = new RestartResume({
      store: new RestartStore(this.db),
      service: () => {
        const service = this.control?.state?.service
        return service ? JSON.stringify([service.pid, service.startedAt]) : ''
      },
      open: (harness) => this.openEngineLink(harness, { waitMs: 20000, restarting: true }),
      excluded: (id) =>
        this.index.recent(id)?.archived === true ||
        (this.managers.store.forThread(id)?.status ?? 'active') !== 'active' ||
        this.managers.resets.held(id) ||
        this.managers.resets.refusal(id) !== null ||
        this.sessionTree.pending.list(id).length > 0 ||
        this.approvals.list(id, true).length > 0,
      background: (id) => this.nativeBackground.restartTasks(id, this.background.tasks(id)),
      resumed: (_harness, id) => this.sessionTree.restartContinuing(id),
      settled: () => this.sessionTree.checkAll(),
      event: (harness, method, params) => {
        if (method === 'turn/started' || method === 'turn/completed')
          this.sessionTree.turnEvent(harness, method, params)
      },
      log,
    })
    this.host = {
      attachments: this.attachments,
      turnNotices: this.turnNotices,
      readStates: this.readStates,
      restart: this.restart,
      power: () => this.power,
      recovery: this.recovery,
      recoveryActions: this.recoveryActions,
      ...(options.loopWatch ? { loopWatch: options.loopWatch } : {}),
      ...(options.trace ? { trace: options.trace } : {}),
      harnesses: () => this.harnesses(),
      management: new DeviceManagement({
        control: this.control,
        restart: this.restart,
        busy: (harness) => this.busy(harness),
        settling: () => this.holdSettings(),
        log,
      }),
      stateDir: options.stateDir,
      info,
      service: () => serviceInfo(this.control?.state ?? null),
      activity: () => this.activity(),
      index: this.index,
      workspaces: this.workspaces,
      catalog: new HarnessCatalog(),
      layer: this.layer,
      timing: { ...DEFAULT_TIMING, ...options.timing },
      log,
      closed: (session) => {
        this.sessions.delete(session)
        this.sessionTree.clientLeft(
          this.harnesses()
            .filter((source) => !source.managed || source.managed.state === 'running')
            .map((source) => source.id),
        )
      },
      prepareSession: (
        params,
        harness,
        runtime,
        native,
        chromeRouting,
        computerRouting,
        restricted,
      ) =>
        this.prepareSession(
          params,
          harness,
          runtime,
          native,
          chromeRouting,
          computerRouting,
          restricted,
        ),
      restrictedSessions: this.restrictedSessions,
      turnPolicies: this.turnPolicies,
      resumeTools: this.resumeTools,
      clientTools: router,
      clientInvoke,
      restrictedAuthorizer,
      tasks: this.tasks,
      managers: this.managers,
      ...(this.external ? { external: new DeviceExternalRpc(this.external, autostart) } : {}),
      ...(this.feishu ? { feishu: new DeviceFeishuRpc(this.feishu) } : {}),
      ...(this.dingtalk ? { dingtalk: this.dingtalk } : {}),
      ...(this.reviews ? { reviews: new DeviceReviewsRpc(this.reviews) } : {}),
      autostart,
      deviceTools: this.deviceTools,
      ...(this.sessionTree.host.modelRanking ? { modelRanking: this.modelRanking } : {}),
      sessionTree: this.sessionTree,
      sessionTreeOn: () => this.sessionTreeOn(),
      pairing: this.pairing,
      approvals: this.approvals,
      timedApprovals: this.timedApprovals,
      chrome: this.chrome,
      computerUse: this.computerUse,
      directWsInfo: () => this.directWsInfo(),
      harnessConfigChanged: (params) =>
        this.announce(HARNESS_CONFIG_NOTIFICATION.changed, params, EXTENSION.harnessConfig),
      harnessEnvNames: (harness) => this.harnessEnvNames(harness),
      titles: this.titles,
      background: this.background,
      machineApprovals: this.machineApprovals,
      nativeBackground: this.nativeBackground,
      worktrees: this.worktrees,
      worktreeLife: this.worktreeLife,
      archives: this.archives,
      codexCatalog: () =>
        this.control
          ? this.control.request('codex.models', {}, CODEX_CATALOG_TIMEOUT_MS)
          : Promise.reject(new Error('没有主进程，问不到 codex 自带的模型目录')),
      powerLost: (harness) => this.powerDisconnected.add(harness),
      reachable: (harness) => {
        this.powerReconnected(harness)
        this.importer?.kick()
      },
      importing: () => {
        this.importer?.kick()
        return this.importer?.idle() ?? Promise.resolve()
      },
    }
    this.importer =
      options.importExisting === false
        ? null
        : new WorkspaceImporter({
            db: this.db,
            index: this.index,
            workspaces: this.workspaces,
            harnesses: () => this.harnesses(),
            version: this.version,
            timeoutMs: this.host.timing.listTimeoutMs,
            log,
          })
    // 运行时已经在跑的话现在就导入，不等第一个客户端连进来
    this.importer?.kick()
    this.syncPower()
    void this.restart.recover()
    this.external?.start()
    this.feishu?.start()
    this.dingtalk?.start()
    if (!this.control) this.tasks?.begin()
    else if (this.control.state) this.tasks?.begin(taskSettings(this.control.state))
    else if (this.tasks) {
      this.tasksWait = setTimeout(() => {
        log('适配器主进程一直没有送来设置，定时任务按默认的设置开始')
        this.tasks?.begin()
      }, TASK_SETTINGS_WAIT_MS)
      this.tasksWait.unref()
    }
  }

  /**
   * 设备层的数据变了：告诉所有聚合面连接，发起变更的那条也收，和引擎里的做法一样。
   * 变更都是在处理某个请求的时候发生的，通知排到那个请求的应答后面再发。
   * 发给谁按变更发生的这一刻算：这之后才握手完成的连接，握手之后读到的已经是变更后的，不用再通知
   * （第一次导入时会有成百上千条，不该追着刚连上的客户端发）。
   */
  private announce(method: string, params: unknown, extension?: string): void {
    if (method === 'litch/thread/lineage/updated' || method === MANAGER_NOTIFICATION.changed)
      this.timedApprovals?.topologyChanged()
    if (method === MANAGER_NOTIFICATION.changed) this.nativeBackground?.schedulePending()
    if (method === 'thread/project/updated' || method === 'project/changed')
      this.sessionTree?.suggestions.changed()
    const audience = [...this.sessions].filter((session) => session.ready)
    if (audience.length === 0) return
    setImmediate(() => {
      for (const session of audience) session.announce(method, params, extension)
    })
  }

  /** 这台设备上现在已知的全部 harness */
  private harnesses(): HarnessSource[] {
    const sources: HarnessSource[] = []
    const seen = new Set<string>()
    for (const managed of this.control?.state?.harnesses ?? []) {
      const configured = this.options.upstreams.find((upstream) => upstream.id === managed.id)
      sources.push({
        id: managed.id,
        connect: configured?.connect ?? this.dial(managed.socket),
        managed,
      })
      seen.add(managed.id)
    }
    for (const upstream of this.options.upstreams)
      if (!seen.has(upstream.id)) sources.push({ ...upstream, managed: null })
    return sources
  }

  private dial(socket: string): Connector {
    let connect = this.dialed.get(socket)
    if (!connect) {
      connect =
        this.options.dial?.(socket) ?? (() => Promise.reject(new Error(`不知道怎么连 ${socket}`)))
      this.dialed.set(socket, connect)
    }
    return connect
  }

  /** 设备设置里 `harness.<id>.env` 填了哪些变量名（值是密钥的读不到，名字够了） */
  private harnessEnvNames(harness: string): string[] {
    const entries = this.control?.state?.snapshot.values[`harness.${harness}.env`]
    const names = Array.isArray(entries)
      ? entries.flatMap((entry) => (typeof entry?.name === 'string' ? [entry.name] : []))
      : []
    if (
      harness === 'codex' &&
      this.control?.state?.harnesses.find((h) => h.id === harness)?.provider?.id
    )
      names.push('LITCH_MANAGED_API_KEY')
    return names
  }

  /** 设置里“会话编排”开着没有。没有设置功能（没有主进程在管）时按开着算 */
  private worktreeSettings(): WorktreeSettings {
    return worktreeSettings(this.control?.state?.snapshot.values, this.options.stateDir)
  }

  private sessionTreeOn(): boolean {
    return this.control?.state?.snapshot.values[SESSION_TREE_SETTING] !== false
  }

  /** 主进程推来了新的状态：各条连接跟着调整上游，设置真的变了就通知声明过的客户端 */
  private controlChanged(state: ControlState): void {
    this.computerUse?.settingsChanged()
    void this.restart?.recover()
    this.recovery.resumed(state.wake)
    this.syncPower()
    this.applyProcessLimits(state)
    if (this.tasksWait) clearTimeout(this.tasksWait)
    this.tasksWait = null
    this.tasks?.setSettings(taskSettings(state))
    this.sessionTree?.setSuggestionRetention(state.snapshot.values[SUGGESTION_RETENTION_SETTING])
    const orchestrating = this.sessionTreeOn()
    // 会话编排刚打开：关着时攒下的回报现在可以唤醒了
    if (orchestrating && !this.orchestrating) this.sessionTree.checkAll()
    this.orchestrating = orchestrating
    for (const session of this.sessions) session.sync()
    // 刚起来的 harness，它现有的项目还没导入过的话现在去读
    this.importer?.kick()
    for (const key of state.keys) this.unannounced.add(key)
    // 有写入正在进行：这一条多半是途中的样子，等写入有了结果再说
    if (this.settling === 0) this.announceSettings()
  }

  /** 归属是服务持久配置，手机用 SSH、桌面退出都不会改变它。 */
  private syncPower(): void {
    const control = this.control
    const status = control?.state?.power
    if (control && status?.supported && status.configuredForLocalService) {
      if (!this.power) {
        this.power = new PowerActivity({
          harnesses: () =>
            this.harnesses().map((source) => ({
              id: source.id,
              connect: source.connect,
              running: source.managed?.state === 'running',
              native: source.managed ? source.managed.native === true : source.native === true,
            })),
          report: (report) => control.request('power.activity', report, 5000),
          background: () =>
            this.background.runningThreads().flatMap((threadId) => {
              const harness = this.index.lookup(threadId)
              return harness ? [{ harness, threadId }] : []
            }),
          tasks: () => this.tasks?.running ?? 0,
          version: this.version,
          ...(this.options.log ? { log: this.options.log } : {}),
        })
        for (const source of this.harnesses())
          this.powerRunning.set(source.id, source.managed?.state === 'running')
        this.power.start()
      }
    } else {
      this.power?.close()
      this.power = null
    }
    for (const source of this.harnesses()) {
      const running = source.managed?.state === 'running'
      if (running && this.powerRunning.get(source.id) === false)
        void this.power?.reconnected(source.id)
      this.powerRunning.set(source.id, running)
    }
    const next = JSON.stringify(status ?? null)
    if (next !== this.lastPower) {
      this.lastPower = next
      if (status) this.announce(DEVICE_POWER_CHANGED, status, EXTENSION.devicePower)
    }
  }

  /** 设置的现状和上一次告诉客户端的不一样，或者有改了的键还没说：发一条通知 */
  private announceSettings(): void {
    const state = this.control?.state
    if (!state) return
    const snapshot = JSON.stringify(state.snapshot)
    const first = this.lastSnapshot === null
    const same = snapshot === this.lastSnapshot
    this.lastSnapshot = snapshot
    const keys = [...this.unannounced]
    this.unannounced.clear()
    // 第一条是连上时的现状，不算变化
    if (keys.length === 0 && (first || same)) return
    for (const session of this.sessions) session.settingsChanged({ keys, snapshot: state.snapshot })
  }

  /**
   * 一次写入开始了，设置变化的通知先攒着。写入途中主进程推来的现状是一步一步的：先把 harness 标成待重启，
   * 重新应用时摘掉，它的 SSH 入口没了又回来——这些转眼就作废，发出去只会让界面跟着闪。
   * 返回的函数在写入有了结果时调用：攒着的并成一条发出去（在写入的应答之前），返回这时候的现状。
   * harness 自己的状态变化（litch/harness/status/changed）不归这里管，照常当时就发。
   * 两次写入叠在一起时等后一次也有了结果才发，先结束的那一次拿到的现状里可能带着另一次途中的样子。
   */
  private holdSettings(): () => DeviceSettingsSnapshot | null {
    this.settling++
    let released = false
    return () => {
      if (!released) {
        released = true
        this.settling--
        if (this.settling === 0 && !this.closed) this.announceSettings()
      }
      return this.control?.state?.snapshot ?? null
    }
  }

  /** 可重连的终端的上限和期限跟着设置走：不重启设备进程，当场换，只管之后的事 */
  private applyProcessLimits(state: ControlState): void {
    if (isObject(state.processes)) this.layer.deviceProcesses.setLimits(state.processes)
  }

  /** 这个 harness 是不是有回合在跑。判断不了的时候返回 true，宁可不重启也不打断回合 */
  private async busy(harness: string): Promise<boolean> {
    const source = this.harnesses().find((item) => item.id === harness)
    if (!source?.managed) return true
    // 运行时没在跑，也就没有回合
    if (source.managed.state !== 'running') return false
    return hasActiveTurn(source.connect, this.host.timing.probeTimeoutMs, this.version)
  }

  /** 托管切换先封住派发，再完整查询已加载的会话，不依赖历史列表排序。 */
  private asked(method: string): Promise<unknown> {
    const provider = /^provider\.(prepare|release)\.(codex|workbuddy)$/.exec(method)
    if (provider?.[2]) {
      const id = provider[2]
      if (provider[1] === 'release') {
        this.restart.releaseProvider(id)
        for (const part of ['models', 'providers', 'config'] as const)
          this.host.harnessConfigChanged({ harness: id, part })
        return Promise.resolve(true)
      }
      if (!this.restart.holdProvider(id)) return Promise.resolve(false)
      const source = this.harnesses().find((item) => item.id === id)
      if (!source?.managed || source.managed.state === 'starting') return Promise.resolve(false)
      if (source.managed.state !== 'running') return Promise.resolve(true)
      return providerIdle(
        { id, connect: source.connect, running: true, native: source.managed.native === true },
        this.host.timing.probeTimeoutMs,
        this.version,
      )
    }
    if (method === ACTIVITY_METHOD) return this.activity()
    if (method === 'restart.prepare') return this.restart.prepare()
    if (method === 'restart.cancel') {
      this.restart.stop()
      return Promise.resolve({})
    }
    return Promise.reject(new Error(`不认识 ${method}`))
  }

  /**
   * 这台设备现在忙不忙（device-stop --if-idle 停服务之前要看）：哪些 harness 有回合在跑、
   * 有几个属于设备的终端在跑、聚合面上连着几个客户端。回合去问每个在跑的运行时，几个一起问；
   * 问不出来的按有算。连接开的终端随连接走，有连接在就已经算忙，不另数。
   */
  private async activity(): Promise<DeviceActivity> {
    const running = this.harnesses().filter((source) => source.managed?.state === 'running')
    const busy = await Promise.all(running.map((source) => this.busy(source.id)))
    const background = this.background
      .runningThreads()
      .flatMap((id) => this.background.tasks(id).filter((task) => task.status === 'running'))
    return {
      turns: running.filter((_, index) => busy[index]).map((source) => source.id),
      processes: this.layer.deviceProcesses.running,
      connections: this.sessions.size,
      tasks: this.tasks?.running ?? 0,
      background: background.length,
      backgroundNames: background.slice(0, 8).map((task) => task.title.slice(0, 160)),
    }
  }

  /** 绑定或更新只读直连 WSS 端点查询源 */
  setDirectWsInfo(provider: (() => DirectWsEndpointInfo | null) | null): void {
    this.directWsInfoProvider = provider
  }

  /** 查询当前直连 WSS 端点只读信息（未开启时返回 null） */
  directWsInfo(): DirectWsEndpointInfo | null {
    return this.directWsInfoProvider?.() ?? null
  }

  /** 查询当前已接入连接绑定的直连主体列表（只读，供上层策略与测试核验） */
  connectedPrincipals(): readonly (DirectWsPrincipal | null)[] {
    return [...this.sessions].map((session) => session.principal)
  }

  /** 聚合面上进来了一条客户端连接。返回值接在这条连接的接收端上 */
  attach(
    wire: Wire,
    deviceAdmin = false,
    principal: DirectWsPrincipal | null = null,
  ): WireHandlers {
    if (this.closed) {
      wire.close()
      return { message() {}, close() {} }
    }
    const session = new ClientSession(this.host, wire, deviceAdmin, principal)
    this.sessions.add(session)
    return {
      message: (text) => session.receive(text),
      close: () => session.close(),
    }
  }

  /**
   * 设备进程自己开一条到某个 harness 的连接（不对应任何客户端连接），握手完成才返回。
   * harness 没配、不在 running、连不上抛 EngineUnavailable（code 是 harnessUnavailable）。
   * waitMs：它正在起、暂时连不上时最多等多久，默认不等。用完调 close；设备进程关的时候一起关掉
   */
  /** 飞书接到经理上：叫醒投递、经理工具、无人值守 */
  private wireFeishu(feishu: DeviceFeishuService): void {
    const managers = this.managers
    managers.feishu = feishu
    feishu.restrictedDispatcher = this.restrictedIm
    feishu.services.restore(this.restrictedIm)
    // lark-cli 的租约经设备的命令入口（和 gh、git 同一个）发出
    const agent = this.external?.agent
    if (agent) {
      agent.feishu = feishu.cli
      feishu.cli.current = (actor) => agent.current(actor)
    }
    const { bound, host } = this.imWakeHost(FEISHU_TOOLS_NAMESPACE, { allowOverlay: true })
    feishu.managerBound = bound
    feishu.wake.host = host
    const tools = new FeishuManagerTools(feishu, {
      issueWrites: managers.issueWrites,
      manager: (call) => {
        const manager = managers.store.forThread(call.threadId)
        return manager?.threadId === call.threadId &&
          manager.harness === call.harness &&
          manager.status === 'active'
          ? manager
          : null
      },
    })
    // 经理空下来由叫醒的定时检查接着送，不另挂回合结束的钩子
    this.deviceTools.register(FEISHU_TOOLS_NAMESPACE, tools.handle)
  }

  private imWakeHost(
    namespace: string,
    autoRefreshOptions: { allowOverlay?: boolean; allowReplace?: boolean } = {},
  ) {
    const managers = this.managers
    const installed = (managerId: string) => {
      const manager = managers.store.manager(managerId)
      return (
        !!manager &&
        (managers.tree.store.tools(manager.threadId) ?? []).some(
          (spec) => isObject(spec) && spec.name === namespace,
        )
      )
    }
    const bound = (managerId: string) => {
      if (!installed(managerId)) managers.resets.autoRefresh(managerId, autoRefreshOptions)
    }
    const host: ImWakeHost = {
      manager: (managerId) => managers.store.manager(managerId),
      deliveryBlock: (manager) => managers.tree.externalDeliveryBlock(manager.threadId, true),
      toolsInstalled: (manager) => installed(manager.id),
      installTools: (manager) => managers.resets.autoRefresh(manager.id, autoRefreshOptions),
      send: async ({ manager, prepare, beforeSend, onBlocked }) => {
        let turnId: string | undefined
        try {
          await managers.tree.deliverManagerEvent(manager.threadId, '', '', {
            prepare,
            external: { human: true, beforeSend, onBlocked },
            onStarted: (id) => {
              turnId = id
            },
          })
        } catch (error) {
          if (error instanceof UpstreamRpcError && [-32601, -32602].includes(error.code))
            return { outcome: 'not_sent' }
        }
        return turnId ? { outcome: 'confirmed', turnId } : { outcome: 'unknown' }
      },
    }
    return { bound, host }
  }

  private wireDingTalk(service: DeviceDingTalkService): void {
    const managers = this.managers
    managers.dingtalk = service
    service.restrictedDispatcher = this.restrictedIm
    service.services.restore(this.restrictedIm)
    const { bound, host } = this.imWakeHost(DINGTALK_TOOLS_NAMESPACE, {
      allowOverlay: true,
      allowReplace: true,
    })
    service.host = host
    service.managerBound = bound
    const attachedLine = (managerId: string, threadId: string) => {
      const line = managers.lines.mark(threadId)
      return line?.managerId === managerId && line.role === 'line' && !this.index.archived(threadId)
    }
    service.attachedLine = attachedLine
    const tools = new DingTalkTools(service, {
      attachedLine,
      actor: (call) => {
        if (!this.sessionTree.isCurrentExternalTurn(call.threadId, call.turnId)) return null
        const mark = managers.lines.mark(call.threadId)
        const manager = mark && managers.store.manager(mark.managerId)
        if (!mark || manager?.status !== 'active') return null
        if (mark.role === 'manager' && manager.threadId !== call.threadId) return null
        return { managerId: manager.id, role: mark.role }
      },
    })
    this.deviceTools.register(DINGTALK_TOOLS_NAMESPACE, tools.handle)
  }

  async openEngineLink(
    harness: string,
    options: {
      waitMs?: number
      handshakeTimeoutMs?: number
      observeSnapshots?: boolean
      restarting?: boolean
    } = {},
  ): Promise<EngineLink> {
    const deadline = Date.now() + (options.waitMs ?? 0)
    for (;;) {
      if (this.closed) throw new EngineUnavailable(harness, 'the device service is shutting down')
      const source = this.harnesses().find((item) => item.id === harness)
      if (!source)
        throw new EngineUnavailable(
          harness,
          `${harness} is not configured on this device`,
          'unknownHarness',
        )
      const state = source.managed?.state
      if (state && state !== 'running' && state !== 'starting')
        throw new EngineUnavailable(harness, `${harness} is not running (${state})`)
      let failure: EngineUnavailable | null = null
      if (state === 'starting')
        failure = new EngineUnavailable(harness, `${harness} is still starting`)
      else
        try {
          return this.keep(
            await connectEngineLink({
              harness,
              connect: source.connect,
              dialect: dialectFor(source.managed ? source.managed.native : source.native),
              modelRankingEnabled: Boolean(this.sessionTree.host.modelRanking),
              version: this.version,
              handshakeTimeoutMs: options.handshakeTimeoutMs ?? this.taskTiming.handshakeTimeoutMs,
              requestTimeoutMs: this.taskTiming.requestTimeoutMs,
              tools: this.deviceTools,
              ...(this.options.trace ? { trace: this.options.trace } : {}),
              clientTools: this.host.clientTools,
              deviceChrome: this.chrome !== null,
              prepareQuestionInput: (method, params) =>
                this.sessionTree.prepareQuestionInput(method, params),
              unattended: (method, params) =>
                unattendedReply((id) => this.sessionTree.unattended(id), method, params),
              reserveTurn: async (threadId, backgroundWake) => {
                const hold = await reserveSessionWork(
                  this.sessionTree,
                  threadId,
                  threadId,
                  backgroundWake,
                )
                return () => hold.release()
              },
              turnStarted: (harness, threadId, turn) =>
                this.sessionTree.turnEvent(harness, 'turn/started', { threadId, turn }),
              instructions: this.sessionTree.store,
              speeds: this.sessionTree.store,
              log: (line) => this.options.log?.(`[${harness}] ${line}`),
              timedApprovals: this.timedApprovals,
              ...this.options.engineLinks,
              // 真正的客户端拿着，或者设备进程的另一条连接接过去了（定时任务回合里的审批）
              held: (from, requestId) =>
                [...this.sessions].some((session) => session.holdsServerRequest(from, requestId)) ||
                [...this.engineLinks].some(
                  (link) => link.harness === from && link.claimed(requestId),
                ),
            }),
            options.observeSnapshots,
            options.restarting,
          )
        } catch (error) {
          failure =
            error instanceof EngineUnavailable
              ? error
              : new EngineUnavailable(harness, String(error))
        }
      if (Date.now() >= deadline) throw failure
      await new Promise((resolve) => setTimeout(resolve, 1000).unref())
    }
  }

  private powerReconnected(harness: string): void {
    const disconnected = this.powerDisconnected.delete(harness)
    if (disconnected || this.power?.needsRecovery(harness)) void this.power?.reconnected(harness)
  }

  private keep(link: EngineLink, observeSnapshots = true, restarting = false): EngineLink {
    if (this.closed) {
      link.close()
      throw new EngineUnavailable(link.harness, 'the device service is shutting down')
    }
    this.engineLinks.add(link)
    this.powerReconnected(link.harness)
    let deliberate = false
    const close = link.close.bind(link)
    link.close = () => {
      deliberate = true
      close()
    }
    link.onClose(() => {
      this.engineLinks.delete(link)
      if (!deliberate) this.powerDisconnected.add(link.harness)
      if (!deliberate && link.native) this.nativeBackground.disconnected(link.harness)
    })
    // 设备进程自己的连接上看到的也算：没有客户端连着时跑的定时任务、子会话，回报里也要数得出后台任务
    link.onNotification((method, params) => {
      if (this.closed) return
      if (!params || typeof params !== 'object') return
      if (
        (method === 'thread/archived' || method === 'thread/unarchived') &&
        typeof params.threadId === 'string'
      )
        this.archives.observe(link.harness, params.threadId, method === 'thread/archived')
      if (method === 'item/completed' && this.layer.toolImages?.enabled()) {
        // 无界面连接的定时任务、子会话也保存当时的图；不能改写交给编排器的原始帧。
        void this.layer.toolImages
          .decorate(structuredClone(params), `${link.harness}:`)
          .catch(() => this.options.log?.('后台工具图片保存失败'))
      }
      this.resumeTools.observe(method, params)
      this.attachments.observe(link.harness, params)
      this.turnNotices.observe(method, params)
      this.readStates.observe(link.harness, method, params)
      this.restart?.observe(method, params)
      if (link.native) {
        this.nativeBackground.observe(link.harness, method, params)
        this.nativeBackground.decorate(
          typeof params.threadId === 'string' ? params.threadId : '',
          params,
        )
      }
      this.recovery.observe(link.harness, method, params)
      this.power?.notification(link.harness, method, params)
      if (method === BACKGROUND_TASKS_NOTIFICATION.changed) this.background.reportedChanged(params)
      else if (link.native) this.background.codexNotification(method, params)
    })
    const request = link.request.bind(link)
    link.onServerRequest((method, params) => {
      if (this.closed) return
      if (isObject(params)) this.recovery.observe(link.harness, method, params)
    })
    link.request = async (method, params, options) => {
      if (this.closed)
        throw new EngineUnavailable(link.harness, 'the device service is shutting down')
      if (link.native && isObject(params)) {
        const provider = () =>
          this.control?.state?.harnesses.find((h) => h.id === link.harness)?.provider
        const previous =
          provider()?.id && (method === 'thread/resume' || method === 'thread/fork')
            ? await originalModel(params, (threadId) =>
                request(
                  'thread/read',
                  { threadId, includeTurns: false },
                  { timeoutMs: this.host.timing.probeTimeoutMs },
                ),
              )
            : undefined
        params = managedCodexInput(provider(), method, params, previous)
      }
      const restrictedStart =
        method === 'thread/start' && isObject(params) && RESTRICTED_SESSION_FIELD in params
      this.managers.resets.checkInternalInput(method, params)
      if (['turn/start', 'turn/steer', 'thread/queue/add'].includes(method))
        this.attachments.observe(link.harness, params)
      // 定时任务和设备工具也使用内部连接，结束后的经理不能从这里重新开工。
      if (
        isObject(params) &&
        typeof params.threadId === 'string' &&
        [
          'turn/start',
          'turn/steer',
          'thread/queue/add',
          'thread/queue/start',
          'thread/goal/set',
        ].includes(method) &&
        this.managers.store.forThread(params.threadId)?.status === 'ended'
      )
        throw new Error('This manager has ended; its conversation is read-only.')
      if (
        isObject(params) &&
        (method === 'thread/start' ||
          (method === 'thread/fork' && !link.native && link.runtime?.engine === 'claude-code'))
      ) {
        const isRestrictedStart =
          (method === 'thread/start' && RESTRICTED_SESSION_FIELD in params) ||
          (method === 'thread/fork' &&
            typeof params.threadId === 'string' &&
            this.restrictedSessions.isRestricted(params.threadId))
        const cleaned =
          RESTRICTED_SESSION_FIELD in params
            ? Object.fromEntries(
                Object.entries(params).filter(([key]) => key !== RESTRICTED_SESSION_FIELD),
              )
            : params
        // 受管飞书服务的工具清单已按服务白名单生成，不能再合入设备常驻工具。
        const spec = params[RESTRICTED_SESSION_FIELD]
        params =
          isObject(spec) && spec.imOnly === true
            ? cleaned
            : this.prepareSession(
                cleaned,
                link.harness,
                link.runtime,
                link.native,
                true,
                true,
                isRestrictedStart,
              )
      }
      if (
        !restarting &&
        (method === 'turn/start' || method === 'thread/resume') &&
        this.restart?.blocked(
          link.harness,
          isObject(params) ? String(params.threadId ?? '') : undefined,
        )
      )
        throw new Error('设备正在准备重启，暂不启动工作')
      const threadId =
        isObject(params) && typeof params.threadId === 'string' ? params.threadId : null
      if (threadId && managerInputMethod(method)) {
        const wait = this.sessionTree.idleCompactWait(
          threadId,
          isObject(params) ? params.input : null,
        )
        if (wait) await wait
        this.managers.resets.checkInternalInput(method, params)
      }
      if (!restarting && threadId && method === 'turn/interrupt') this.restart?.cancel(threadId)
      const token =
        !restarting && threadId && method === 'turn/start' && options?.restartable
          ? this.restart?.input(link.harness, threadId)
          : undefined
      // 配额等待期间也可能开始重启；真正写协议前再查，不能让已排队的经理事件越过屏障。
      const guarded = [
        'turn/start',
        'turn/steer',
        'thread/resume',
        'thread/queue/start',
        'thread/queue/add',
        'thread/compact/start',
      ].includes(method)
        ? {
            ...options,
            beforeSend: () => {
              if (
                this.restart?.switching(link.harness) ||
                (!restarting && this.restart?.blocked(link.harness, threadId ?? undefined))
              )
                throw new Error('设备正在准备重启，暂不启动工作')
              this.managers.resets.checkInternalInput(method, params)
              options?.beforeSend?.()
              if (
                link.native &&
                threadId &&
                options?.explicitSessionMessage &&
                (method === 'turn/start' || method === 'turn/steer')
              ) {
                this.sessionTree.beforeExplicitSessionMessage(threadId)
                this.nativeBackground.input(method, { threadId }, true)
              }
            },
          }
        : options
      const release = method === 'turn/start' ? this.power?.begin(link.harness) : undefined
      try {
        const ready =
          !restrictedStart &&
          link.native &&
          supportsNativeBackground(link.runtime?.cliBuild) &&
          isObject(params)
            ? this.nativeBackground.prepare(link.harness, method, params)
            : params
        const result = link.native
          ? await this.nativeBackground.request(method, ready, (value, backgroundWake) =>
              request(method, value, backgroundWake ? { ...guarded, backgroundWake } : guarded),
            )
          : method === 'thread/resume' &&
              isObject(ready) &&
              !this.managers.resets.readingSettings(params) &&
              this.resumeTools.supports(link.harness, link.native)
            ? await this.resumeTools.resume(
                link.harness,
                ready,
                (asked, value) => request(asked, value, guarded),
                Array.isArray(ready.dynamicTools) &&
                  (this.managers.resets.held(String(ready.threadId)) ||
                    this.managers.updatingRules(ready)),
              )
            : await request(method, ready, guarded)
        if (this.closed)
          throw new EngineUnavailable(link.harness, 'the device service is shutting down')
        if (token && threadId) this.restart.accepted(threadId, token, result)
        if (isObject(ready))
          this.sessionTree.store.rememberCreatedTools(method, ready, result, link.native)
        if (link.native && isObject(ready)) {
          if (method === 'thread/delete' && typeof ready.threadId === 'string')
            this.nativeBackground.forget(ready.threadId)
          if (isObject(result))
            this.nativeBackground.decorate(
              typeof ready.threadId === 'string' ? ready.threadId : '',
              result,
            )
        }
        if (isObject(result) && isObject(result.thread)) {
          this.attachments.observe(link.harness, result)
          this.readStates.observe(link.harness, 'thread/snapshot', result)
        }
        if (observeSnapshots && isObject(result) && isObject(result.thread))
          this.recovery.snapshot(link.harness, result.thread)
        return result
      } finally {
        release?.()
      }
    }
    return link
  }

  get connections(): number {
    return this.sessions.size
  }

  /** 设备层现在还活着的进程数（各条连接开的终端和命令，加上属于设备的进程） */
  get processes(): number {
    return this.layer.processes.activeCount
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.stopAutostartWatch()
    const externalClose = this.external?.close()
    const feishuClose = this.feishu?.close()
    this.dingtalk?.close()
    this.restrictedIm.close()
    this.resumeTools.close()
    this.restart.close()
    this.nativeBackground.close()
    this.recovery.close()
    this.power?.close()
    this.power = null
    if (this.control) {
      this.control.onState = null
      this.control.onAsk = null
    }
    if (this.tasksWait) clearTimeout(this.tasksWait)
    // 先停任务、关内部连接：等着的回合当场醒来，运行留着 running，下次起来去查
    this.readStates.close()
    this.timedApprovals.close()
    this.tasks?.close()
    this.pairing?.close()
    this.approvals.shutdown()
    this.machineApprovals.shutdown()
    for (const link of [...this.engineLinks]) link.close()
    for (const session of [...this.sessions]) session.close()
    this.sessionTree.close()
    this.deviceTools.close()
    // 先同步关闭所有输入，再等待清理；不能在 await 期间继续接收引擎消息或新客户端。
    await this.chrome?.close()
    await this.attachments.close()
    await externalClose
    // 经理先关（在途的重置当场取消、留着等下次起来续做），再等飞书收尾：
    // 飞书的命令行收尾要一会儿，先等它的话，重置会在这段空档里撞上“设备正在关闭”被记成失败
    await this.managers.close()
    if (this.computerUse) await this.computerUse.close()
    await feishuClose
    this.worktreeLife?.stop()
    this.titles.close()
    await this.importer?.close()
    await this.layer.close()
    this.db.close()
    this.sessionsDb.close()
    this.worktreesDb?.close()
  }
}
