import { DINGTALK_EXTENSION } from '../../protocol/src/dingtalk.mjs'
import {
  isRestrictedAuthorizerParams,
  RESTRICTED_AUTHORIZER_EXTENSION,
  RESTRICTED_AUTHORIZER_METHOD,
} from '../../protocol/src/restricted-authorizer.mjs'
import type { DeviceDingTalkService } from './dingtalk/service.mjs'
import type { RestrictedAuthorizer } from './restricted-authorizer.mjs'
// 聚合面上的一条客户端连接：握手、路由、它专属的那一组上游连接。

import { randomUUID } from 'node:crypto'
import { AGY_ACCOUNT_FIELD, AGY_ACCOUNTS } from '../../protocol/src/agy-accounts.mjs'
import { BACKGROUND_TASKS_NOTIFICATION } from '../../protocol/src/background-tasks.mjs'
import { APPROVAL_PREFIX } from '../../protocol/src/client-approvals.mjs'
import {
  CLIENT_TOOL_METHOD,
  CLIENT_TOOLS_CAPABILITY,
  type ClientToolsDesktopInfo,
} from '../../protocol/src/client-tools.mjs'
import { sessionTools } from '../../protocol/src/client-tools-sessions.mjs'
import { prepareSpeed } from '../../protocol/src/codex-speeds.mjs'
import {
  type DeviceInfo,
  type DeviceRuntimeInfo,
  EXTENSION,
  EXTENSIONS_CAPABILITY,
  HARNESS_STATUS_CHANGED,
  type HarnessInfo,
  type HarnessUnavailable,
} from '../../protocol/src/device.mjs'
import {
  DEVICE_AUTOSTART_EXTENSION,
  DEVICE_AUTOSTART_METHOD,
} from '../../protocol/src/device-autostart.mjs'
import {
  DEVICE_COMPUTER_USE_CONFIGURE,
  DEVICE_COMPUTER_USE_OPEN_SETTINGS,
  DEVICE_COMPUTER_USE_PREFIX,
  DEVICE_COMPUTER_USE_RECHECK,
  DEVICE_COMPUTER_USE_STATUS,
} from '../../protocol/src/device-computer-use.mjs'
import { DEVICE_PAIR_ERROR } from '../../protocol/src/device-pairing.mjs'
import { DEVICE_POWER_READ } from '../../protocol/src/device-power.mjs'
import {
  DEVICE_SETTINGS_CHANGED,
  type DeviceSettingsChangedNotification,
} from '../../protocol/src/device-settings.mjs'
import {
  DIRECT_WS_INFO,
  DIRECT_WS_PREFIX,
  type DirectWsEndpointInfo,
  type DirectWsPrincipal,
} from '../../protocol/src/direct-ws.mjs'
import {
  EXTERNAL_NOTIFICATION,
  EXTERNAL_SOURCES_EXTENSION,
  projectExternalManagerPayload,
} from '../../protocol/src/external-sources.mjs'
import { FEISHU_EXTENSION } from '../../protocol/src/feishu.mjs'
import {
  ATTACHMENT_STATUS_METHOD,
  ATTACHMENT_WATCH_METHOD,
} from '../../protocol/src/file-attachments.mjs'
import type { HarnessConfigChangedNotification } from '../../protocol/src/harness-config.mjs'
import { PROJECT_PERMISSION } from '../../protocol/src/harness-project-permissions.mjs'
import { MANAGER_BOARD_TRANSFER_METHOD } from '../../protocol/src/manager.mjs'
import { managerInputMethod } from '../../protocol/src/manager-idle-compact.mjs'
import {
  MANAGER_ISSUE_CHAT_METHOD,
  MANAGER_ISSUE_CHAT_NOTIFICATION,
} from '../../protocol/src/manager-issue-chat.mjs'
import { supportsNativeBackground } from '../../protocol/src/native-background-wake.mjs'
import {
  REMOTE_CHROME_CONFIGURE,
  REMOTE_CHROME_PENDING_PREFIX,
  REMOTE_CHROME_PREFIX,
  REMOTE_CHROME_STATUS,
} from '../../protocol/src/remote-chrome.mjs'
import { REVIEWS_EXTENSION } from '../../protocol/src/reviews.mjs'
import { SESSION_TREE_METHOD } from '../../protocol/src/session-tree.mjs'
import { SUGGESTIONS_LIST } from '../../protocol/src/suggestion-inbox.mjs'
import { localTaskTimeZone } from '../../protocol/src/task-schedule.mjs'
import { THREAD_READ_STATE } from '../../protocol/src/thread-read-state.mjs'
import {
  MANAGER_TIMED_APPROVAL,
  MANAGER_TIMED_APPROVALS_EXTENSION,
  TIMED_APPROVALS_EXTENSION,
} from '../../protocol/src/timed-approvals.mjs'
import {
  RECOVERY_CONTINUE,
  RECOVERY_DISMISS,
  RECOVERY_READ,
} from '../../protocol/src/turn-recovery.mjs'
import {
  clientToolNamespaces,
  type DeclaredClientTools,
  NO_CLIENT_TOOLS,
} from '../../shared/src/client-tool-executor.mjs'
import { errorText, paramFields } from '../../shared/src/log-file.mjs'
import { ProtocolError, requiredString } from '../../shared/src/protocol-contract.mjs'
import {
  CODEX_PROTOCOL_VERSION,
  codexUserAgent,
  platformFamily,
  platformOs,
} from '../../shared/src/runtime-version.mjs'
import type { DeviceApprovals } from './approvals.mjs'
import type { AttachmentRetention } from './attachment-retention.mjs'
import type { DeviceBackground } from './background.mjs'
import type { ClientToolInvoker } from './client-tool-invoke.mjs'
import type { ClientToolPeer, ClientToolRouter } from './client-tools.mjs'
import { readCodexHistory, readsCodexHistory } from './codex-history.mjs'
import type { CodexTitles } from './codex-titles.mjs'
import type { ManagedHarness } from './control.mjs'
import type { DeviceTrace } from './device.mjs'
import type { DeviceAutostart, DeviceAutostartReply } from './device-autostart.mjs'
import type { DeviceComputerUseRuntime } from './device-computer-use-runtime.mjs'
import { DeviceCalls, type DeviceLayer } from './device-layer.mjs'
import { type DeviceTools, declareDeviceTools } from './device-tools.mjs'
import { formatAuditScopes, maskPrincipalSub } from './direct-ws-auth.mjs'
import type { DeviceExternalRpc } from './external/device-rpc.mjs'
import type { DeviceFeishuRpc } from './feishu/rpc.mjs'
import {
  HarnessConfigError,
  type HarnessConfigTranslator,
  INSTRUCTIONS_METHODS,
  isHarnessConfigMethod,
  text,
} from './harness-config.mjs'
import { describeHarness, type HarnessCatalog, REQUIRED_EXTENSIONS } from './harness-info.mjs'
import { instructionsCall } from './instructions.mjs'
import { listThreads } from './list-threads.mjs'
import { type LoopWatch, rpcLoopOperation } from './loop-watch.mjs'
import type { DeviceMachineApprovals } from './machine-approvals.mjs'
import { managedCodexInput, originalModel } from './managed-provider.mjs'
import { type DeviceManagement, MANAGEMENT_PREFIX } from './management.mjs'
import { type DeviceManagers, managerResetProjection } from './manager.mjs'
import { projectLegacyManagerChat } from './manager-chat.mjs'
import { projectManagerIssueV2Payload } from './manager-issue-projection.mjs'
import { MANAGER_CHAT_VIEW } from './manager-issues.mjs'
import type { NativeBackgroundWake } from './native-background-wake.mjs'
import { dialectFor, NATIVE_CODEX_DIALECT } from './native-codex.mjs'
import { type DevicePairing, PAIR_PREFIX, PairingError } from './pairing.mjs'
import type { PowerActivity } from './power-activity.mjs'
import type { RecoveryActions } from './recovery-actions.mjs'
import { Relay } from './relay.mjs'
import type { DeviceChromeRuntime } from './remote-chrome-runtime.mjs'
import type { RestartResume } from './restart-resume.mjs'
import { restrictedRules } from './restricted-rules.mjs'
import {
  assertWithinRestrictedCwd,
  parseRestrictedSessionSpec,
  RESTRICTED_SESSION_FIELD,
  type RestrictedSessionRegistry,
  type RestrictedSessionSpec,
  TURN_PRINCIPAL_POLICY_FIELD,
} from './restricted-session.mjs'
import type { DeviceReviewsRpc } from './reviews.mjs'
import { classify } from './routes.mjs'
import { describeDevice } from './service-info.mjs'
import type { SessionArchives } from './session-archive.mjs'
import { reserveSessionWork } from './session-capacity.mjs'
import { sessionTreeCall } from './session-methods.mjs'
import {
  requireSupportedPermission,
  requiresPermissionConfirmation,
  restrictedSessionPermissions,
  workbuddyAssistantModes,
} from './session-permissions.mjs'
import type { SessionTree } from './session-tree.mjs'
import { DEVICE_TASK_PREFIX, type DeviceTasks } from './tasks.mjs'
import type { ThreadIndex } from './thread-index.mjs'
import {
  PrincipalPolicyError,
  parseTurnPrincipalPolicy,
  type TurnPrincipalRegistry,
} from './turn-principal-policy.mjs'
import type { TurnRecoveryObserver } from './turn-recovery.mjs'
import { unattendedReply } from './unattended.mjs'
import { type ForwardedRequest, INTERNAL_ID_PREFIX, UpstreamLink } from './upstream.mjs'
import {
  type Connector,
  DeviceError,
  type Frame,
  idKey,
  isObject,
  type RpcId,
  toRpcError,
  UpstreamRpcError,
  type Wire,
} from './wire.mjs'
import type { Workspaces } from './workspaces.mjs'
import type { WorktreeLife } from './worktree-life.mjs'
import { type Worktrees, worktreeCwd, worktreeFrom } from './worktrees.mjs'

export interface UpstreamConfig {
  id: string
  connect: Connector
  /** 这个运行时是原生的 codex，不是适配器（native-codex.mts）。有适配器主进程管着时以它说的为准 */
  native?: boolean
}

export interface SessionTiming {
  retryMs: number[]
  handshakeTimeoutMs: number
  /** 握手应答最多等上游多久。到点还没连上的 harness 先报成不可用，连上了再发通知 */
  settleMs: number
  listTimeoutMs: number
  probeTimeoutMs: number
  /**
   * 带工作区的新建（或分叉）等上游应答的工夫里，这个上游的会话开始通知最多扣多久。
   * 到点还没等到应答就放出去，不再扣（见 relay.mts）。
   */
  startedHoldMs: number
  /** 原生 codex 的客户端工具调用挑不出执行方时，等其余几份到齐的工夫（毫秒），见 client-tools.mts */
  clientToolGraceMs: number
  /** 子会话里的审批、提问挂了这么久没人答，算它停下来在等用户（session-tree.mts） */
  needsUserMs: number
  /** 父会话最后一个回合结束超过这么久不再主动唤醒（session-tree.mts 的 wake） */
  wakeIdleMs: number
  /** 会话树的连接订阅着、又用不着了的会话，隔这么久退订（session-tree.mts 的 releaseLater） */
  releaseMs: number
}

/** 这台设备上的一个 harness：怎么连它的运行时，以及适配器主进程眼里它的状态 */
export interface HarnessSource extends UpstreamConfig {
  /** null：没有主进程告诉我们它起没起来，只能自己去连了看 */
  managed: ManagedHarness | null
}

/** 设备进程里各条连接共用的东西 */
export interface SessionHost {
  loopWatch?: LoopWatch
  resumeTools: import('./resume-tools.mjs').ResumeTools
  attachments?: AttachmentRetention

  prepareSession(
    params: Record<string, unknown>,
    harness: string,
    runtime: Record<string, unknown> | null,
    native: boolean,
    chromeRouting: boolean,
    computerRouting?: boolean,
    restricted?: boolean,
  ): Record<string, unknown>
  restrictedSessions?: RestrictedSessionRegistry
  turnPolicies?: TurnPrincipalRegistry

  turnNotices?: import('./turn-notices.mjs').TurnNotices
  readStates?: import('./thread-read-state.mjs').ThreadReadStates
  restart?: RestartResume
  recovery?: TurnRecoveryObserver
  recoveryActions?: RecoveryActions
  power(): PowerActivity | null
  powerLost?(harness: string): void
  /** 这台设备上现在已知的全部 harness，顺序就是对外报告的顺序。名单和状态会变 */
  harnesses(): HarnessSource[]
  /** 设备配置接口（设置、重启、诊断、日志） */
  management: DeviceManagement
  stateDir: string
  info: DeviceInfo
  /** 正在运行的那份适配器服务的来历（service-info.mts）。没有主进程在管、它没报，都是 null */
  service(): DeviceInfo['service'] | null
  activity?(): Promise<{
    turns: string[]
    processes: number
    tasks: number
    background: number
    backgroundNames: string[]
  }>
  index: ThreadIndex
  /** 设备级的工作区、会话归属、分区与置顶 */
  workspaces: Workspaces
  catalog: HarnessCatalog
  layer: DeviceLayer
  timing: SessionTiming
  /** 运行日志 */
  log(line: string): void
  /** 结构化的摘要（logs/device.jsonl）。没有就不记 */
  trace?: DeviceTrace
  closed(session: ClientSession): void
  /** 这条连接连上了一个 harness 的运行时：它现有的项目还没导入过的话，现在可以去读了 */
  reachable(harness: string): void
  /** 正在进行的那一次“从引擎导入现有的项目”结束。没有在导入就立刻结束 */
  importing(): Promise<void>
  /** 原生 codex 的客户端工具调用由这里挑执行方（各连接共用） */
  clientTools: ClientToolRouter
  /** 命令行经聚合面发来的客户端工具调用（litch/clientTool/invoke），由这里转给一台 Litch */
  clientInvoke: ClientToolInvoker
  /** 定时任务（deviceTasks 扩展）。任务库打不开时是 null，设备上就没有这项扩展 */
  tasks: DeviceTasks | null
  managers?: DeviceManagers
  autostart?: DeviceAutostart
  external?: DeviceExternalRpc
  feishu?: DeviceFeishuRpc
  dingtalk?: DeviceDingTalkService
  restrictedAuthorizer: RestrictedAuthorizer
  reviews?: DeviceReviewsRpc
  /** 由设备进程自己执行的 litch_ 命名空间：替每条上游连接声明，调用落到哪条上就在那里拦（device-tools.mts） */
  deviceTools: DeviceTools
  /** 会话树（session-tree.mts） */
  modelRanking?: import('./model-ranking.mjs').DeviceModelRanking
  sessionTree: SessionTree
  /** 设置里“会话编排”开着 */
  sessionTreeOn(): boolean
  /** 扫码绑定手机（devicePairing）。设备进程没给配置时是 null */
  pairing: DevicePairing | null
  /** 手机上批准（clientApprovals）：桌面端挂的卡片、手机的答复，各连接共用 */
  approvals: DeviceApprovals
  /** 限时授权（timedApprovals）：按会话和类别放行审批，各连接共用 */
  timedApprovals?: import('./timed-approvals.mjs').TimedApprovals
  chrome?: DeviceChromeRuntime | null
  computerUse?: DeviceComputerUseRuntime | null
  directWsInfo?(): DirectWsEndpointInfo | null
  /** harness 详情设置经设备进程的翻译改了配置：告诉所有声明过 harnessConfig 的连接 */
  harnessConfigChanged(params: HarnessConfigChangedNotification): void
  /** 设备设置里 `harness.<id>.env` 填了哪些变量名。没有设置功能时是空的 */
  harnessEnvNames(harness: string): string[]
  /** 原生 codex 自带的模型目录（主进程跑 `codex debug models --bundled`，控制命令 codex.models）。没有主进程时抛错 */
  codexCatalog(): Promise<unknown>
  /** 原生 codex 会话的自动起名（codex-titles.mts） */
  titles: CodexTitles
  /** 每个会话的后台任务（background.mts，各连接共用） */
  background: DeviceBackground
  machineApprovals: DeviceMachineApprovals
  nativeBackground?: NativeBackgroundWake
  /** 设备层的工作树（worktrees.mts）。这台机器上没有 git 时是 null，设备上就没有这项扩展 */
  worktrees: Worktrees | null
  /** 工作树跟着会话的归档、删除、重新打开走（worktree-life.mts）。没有 git 时是 null */
  worktreeLife: WorktreeLife | null
  /** 归档时子会话跟着走、设备进程替模型归档（session-archive.mts） */
  archives: SessionArchives
}

/** 请求已经有着落：转给上游了（应答由上游来），或者已经自己答过了 */
const HANDLED = Symbol('handled')
/** 超过这么大的帧单独记交付耗时 */
const LARGE_FRAME = 256 * 1024

/** `thread/metadata/update` 里归设备层管、不带给引擎的字段（isPinned 不在协议里，是适配器的引擎多认的） */
const DEVICE_METADATA = new Set(['harness', 'projectId', 'isPinned'])

/** 握手时 Litch 报的“我是哪台桌面端”。没报、形状不对是 null */
function desktopOf(capabilities: Record<string, unknown>): ClientToolsDesktopInfo | null {
  const declared = capabilities[CLIENT_TOOLS_CAPABILITY]
  const desktop = isObject(declared) ? declared.desktop : null
  if (!isObject(desktop) || typeof desktop.hostname !== 'string' || !desktop.hostname) return null
  return {
    hostname: desktop.hostname,
    ...(typeof desktop.name === 'string' && desktop.name ? { name: desktop.name } : {}),
  }
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

export class ClientSession implements ClientToolPeer {
  readonly id = randomUUID()
  private readonly host: SessionHost
  private readonly wire: Wire
  private readonly links = new Map<string, UpstreamLink>()
  private readonly relay: Relay
  private readonly calls: DeviceCalls
  private state: 'new' | 'initializing' | 'ready' | 'closed' = 'new'
  /** 握手应答发出去之前，要发给客户端的帧先攒在这里 */
  private gate: string[] | null = []
  private optOut = new Set<string>()
  /** 客户端握手时声明认识的扩展 */
  private declared = new Set<string>()
  /** 握手时客户端给的参数，之后才出现的 harness 也用它去握手 */
  private initializeParams: unknown = null
  /** 握手时声明能执行的客户端工具命名空间（clientTools 扩展） */
  remoteChrome = false
  chromeTargetRouting = false
  deviceComputerUse = false
  computerTargetRouting = false
  clientToolNamespaces: DeclaredClientTools = NO_CLIENT_TOOLS
  /** 经直连 WSS EdDSA JWS 核验的连接主体；非直连 WSS 连接为 null（预留给受限会话/权限策略消费） */
  readonly principal: DirectWsPrincipal | null
  /** 握手时报的桌面端信息（声明了 litch_machine 的 Litch 带） */
  desktop: ClientToolsDesktopInfo | null = null
  /** 每个 harness 上一次报给客户端的声明，用来判断状态是不是真的变了 */
  private readonly announced = new Map<string, string>()
  private readonly probes = new Map<string, Promise<string | null>>()
  /** 替不认识 litch/harness/* 的上游（原生 codex）答这些方法的翻译器，每个 harness 一个，用到才建 */
  private readonly translators = new Map<string, HarnessConfigTranslator>()
  private readonly chatSubmissions = new Set<() => void>()
  /** 记摘要用：客户端发来、还没应答的请求（键是请求号），见 traced */
  private readonly started = new Map<string, { method: string; at: number; ids: object }>()
  private readonly powerPending = new Set<() => void>()
  private readonly powerAvailable = new Set<string>()

  private readonly deviceAdmin: boolean
  constructor(
    host: SessionHost,
    wire: Wire,
    deviceAdmin = false,
    principal: DirectWsPrincipal | null = null,
  ) {
    this.host = host
    this.wire = wire
    this.deviceAdmin = deviceAdmin
    this.principal = principal
    if (this.deviceAdmin && this.principal) {
      const sub = maskPrincipalSub(this.principal.sub)
      const scopes = formatAuditScopes(this.principal.scopes)
      host.log(
        `${this.tag} 远端直连授予设备管理员权限：remote=true sub=${sub} role=${this.principal.role} scopes=${scopes}`,
      )
      host.trace?.('audit.remoteAdmin.grant', {
        conn: this.id.slice(0, 8),
        remote: true,
        sub,
        role: this.principal.role,
        scopes: [...this.principal.scopes],
      })
    }
    this.relay = new Relay({
      prepareMedia: async (link, frame, request) => {
        if (frame.id != null && typeof frame.method === 'string') return false
        return (
          host.layer.toolImages?.decorate(
            frame.params ?? frame.result,
            `${link.harness}:${request?.threadId ?? ''}`,
          ) ?? false
        )
      },
      send: (text) => this.send(text),
      optedOut: (method) => this.optOut.has(method),
      declares: (extension) => this.declared.has(extension),
      index: host.index,
      shelf: (harness, threadId, archived) => host.archives.observe(harness, threadId, archived),
      ...(host.timedApprovals ? { timedApprovals: host.timedApprovals } : {}),
      workspaces: host.workspaces,
      startedHoldMs: host.timing.startedHoldMs,
      log: (line) => host.log(`${this.tag} ${line}`),
      answered: (link, id, error) => this.traced(id, error, link.harness),
      deviceTools: host.deviceTools,
      unattended: (method, params) =>
        unattendedReply((id) => host.sessionTree.unattended(id), method, params),
      decorateNative: (link, _method, value, threadId) => {
        const background = this.declared.has(EXTENSION.backgroundTasks)
        const native = this.declared.has(EXTENSION.nativeBackgroundWake)
        const owned = background && host.machineApprovals.decorate(threadId ?? '', value)
        const observed =
          link.dialect.clientToolsByDevice === true && (background || native)
            ? (host.nativeBackground?.decorate(threadId ?? '', value, native, background) ?? false)
            : false
        return owned || observed
      },
      observe: (link, method, params) => {
        if (method === 'item/started' || method === 'item/completed')
          host.managers?.issues.chat.observeInput(method, params)
        this.host.resumeTools.observe(method, params)
        this.host.attachments?.observe(link.harness, params)
        this.host.turnNotices?.observe(method, params)
        this.host.readStates?.observe(link.harness, method, params)
        this.host.restart?.observe(method, params)
        this.host.managers?.observe(method, params)
        if (method === 'thread/name/updated') this.host.sessionTree.suggestions.changed()
        this.host.recovery?.observe(link.harness, method, params)
        this.host.power()?.notification(link.harness, method, params)
        this.translators.get(link.harness)?.notification(method, params)
      },
      sessions: {
        clientAnswered: (harness, threadId, requestId) =>
          host.sessionTree.pending.clientAnswered(harness, threadId, requestId),
        clientTurn: (harness, turnId) => host.sessionTree.clientTurn(harness, turnId),
        turnEvent: (harness, method, params) => {
          host.sessionTree.turnEvent(harness, method, params)
        },
        itemEvent: (params) => host.sessionTree.itemEvent(params),
        decorate: (thread) => host.sessionTree.decorate(thread, this.remoteChrome),
        deleted: (threadId) => {
          host.sessionTree.deleted(threadId)
          host.timedApprovals?.threadDeleted(threadId)
        },
      },
      worktrees: {
        decorate: (thread) => host.worktrees?.decorate(thread),
        adopt: (thread) => host.worktrees?.adopt(String(thread.id), thread.cwd),
      },
      background: {
        notification: (link, method, params) => {
          if (link.dialect.clientToolsByDevice)
            host.nativeBackground?.observe(link.harness, method, params)
          if (method === BACKGROUND_TASKS_NOTIFICATION.changed) {
            host.background.reportedChanged(params)
          } else if (link.dialect.clientToolsByDevice)
            host.background.codexNotification(method, params)
        },
        mergeDesktop: (threadId, params) => host.background.mergeDesktop(threadId, params),
        decorate: (thread) => this.decorateBackground(thread),
        resumed: (link, thread) => {
          if (!link.dialect.clientToolsByDevice) return
          const candidates = host.background.codexResumed(thread)
          if (candidates.length === 0) return
          const threadId = String(thread.id)
          // 原生 codex 重启过的话历史里的 inProgress 命令早没了：拿后台终端的列表核一遍，问不到就照历史算
          link
            .request('thread/backgroundTerminals/list', { threadId }, host.timing.probeTimeoutMs)
            .then(
              (result) =>
                isObject(result) && Array.isArray(result.data)
                  ? new Set(
                      result.data.flatMap((entry) =>
                        isObject(entry) && typeof entry.itemId === 'string' ? [entry.itemId] : [],
                      ),
                    )
                  : null,
              () => null,
            )
            .then((listed) => host.background.codexConfirmed(threadId, candidates, listed))
        },
      },
      clientTools: {
        threadClosed: (harness, threadId) => host.clientTools.threadClosed(harness, threadId),
        threadEvent: (harness, method, params) =>
          host.clientTools.threadEvent(harness, method, params),
        offer: (link, frame, upstreamId) => host.clientTools.offer(this, link, frame, upstreamId),
        resolved: (link, requestId) => host.clientTools.resolved(link, requestId),
        subscribed: (link, threadId) => host.clientTools.subscribed(this, link.harness, threadId),
        turnStarted: (link, turnId) => host.clientTools.turnStarted(this, link.harness, turnId),
        turnBegan: (link, threadId, turnId) =>
          host.clientTools.turnBegan(link.harness, threadId, turnId),
        turnEnded: (link, turnId) => host.clientTools.turnEnded(link.harness, turnId),
      },
    })
    // 设备层（终端输出、文件变化、找文件的结果）经它把通知发回这条连接
    this.calls = new DeviceCalls(host.layer, {
      id: this.id,
      send: (message, flushed) => {
        if ('method' in message && this.optOut.has(message.method)) return
        this.send(JSON.stringify(message), flushed)
      },
      close: () => this.wire.close(),
      declares: (extension) => this.declared.has(extension),
      // 进程输出的流量控制看的是这条连接的发送积压
      backlog: () => this.wire.backlog?.() ?? 0,
    })
  }

  /** 客户端发来的一帧 */
  receive(raw: string): void {
    if (this.state === 'closed') return
    let frame: unknown
    try {
      frame = JSON.parse(raw)
    } catch {
      this.wire.send(JSON.stringify({ id: null, error: { code: -32700, message: 'Parse error' } }))
      return
    }
    if (!isObject(frame)) return
    if (typeof frame.method === 'string') {
      // 客户端的通知只有 initialized；和上游的握手是设备进程自己做的，不用转
      if (frame.id != null) this.request(frame.id as RpcId, frame.method, frame as Frame, raw)
    } else if (frame.id != null) this.relay.answer(frame as Frame, raw)
  }

  /** 新授予了限时授权：这条连接上同一会话里还在等的同类原生审批一并代答 */
  timedApprovalGranted(
    grant: import('../../protocol/src/timed-approvals.mjs').TimedApproval,
  ): void {
    this.relay.timedApprovalGranted(grant)
  }

  /** 客户端断开：这一组上游连接一起断，它开的终端和文件监听一起清掉 */
  close(): void {
    for (const release of this.powerPending) release()
    this.powerPending.clear()
    if (this.state === 'closed') return
    const greeted = this.state === 'ready'
    this.state = 'closed'
    this.host.restrictedAuthorizer.unregister(this.relay)
    for (const link of this.links.values()) link.stop()
    for (const translator of this.translators.values()) translator.close()
    this.translators.clear()
    for (const cancel of this.chatSubmissions) cancel()
    this.relay.close()
    this.calls.close()
    this.host.attachments?.left(this.id)
    this.host.clientTools.left(this)
    this.host.clientInvoke.callerLeft(this)
    this.host.clientInvoke.peerLeft(this)
    this.host.approvals.left(this)
    this.host.machineApprovals.left(this)
    this.host.closed(this)
    if (greeted) this.host.log(`${this.tag} 断开`)
    this.host.trace?.('peer.close', {
      conn: this.id.slice(0, 8),
      ...(this.started.size ? { unanswered: this.started.size } : {}),
    })
    this.started.clear()
  }

  /**
   * 一个客户端请求有了结果：记一条摘要（方法、连接、请求号、标识字段、成败、耗时、错误原文）。
   * 转发给上游的由 Relay 在应答回来时调（harness 是转去的那个）；设备进程自己答的在 request 里调
   */
  private traced(id: RpcId, error: unknown, harness?: string): void {
    const trace = this.host.trace
    if (!trace) return
    const key = idKey(id)
    const entry = this.started.get(key)
    if (!entry) return
    this.started.delete(key)
    const failed = error !== null && error !== undefined
    trace(
      'rpc',
      {
        method: entry.method,
        conn: this.id.slice(0, 8),
        id,
        ...(harness ? { harness } : {}),
        ...entry.ids,
        ok: !failed,
        ms: Date.now() - entry.at,
        ...(failed ? { error: errorText(error) } : {}),
      },
      failed ? 'warn' : 'info',
    )
  }

  deliverClientTool(harness: string, frame: Frame, onAnswer: (reply: Frame) => void): RpcId {
    return this.relay.deliver(harness, frame, onAnswer)
  }

  withdrawClientTool(facingId: RpcId, threadId: string | null): void {
    this.relay.withdraw(facingId, threadId)
  }

  /** 这个 harness 发来的这条请求（上游的请求号）是不是转给了这条连接的客户端、还在等它答 */
  holdsServerRequest(harness: string, requestId: RpcId): boolean {
    return this.state !== 'closed' && this.relay.holds(harness, requestId)
  }

  upstream(harness: string): UpstreamLink | null {
    return this.links.get(harness) ?? null
  }

  /** 日志里认这条连接用的短名字 */
  private get tag(): string {
    return `连接 ${this.id.slice(0, 8)}`
  }

  /** detail：系统给的原文（里面有套接字的路径），只写在日志里，不给客户端 */
  private note(info: HarnessInfo, detail: string | null): void {
    const state = info.unavailable
      ? `不可用（${info.unavailable.kind}）：${info.unavailable.message}${detail ? `｜${detail}` : ''}`
      : `可用${info.version ? `，版本 ${info.version}` : ''}`
    this.host.log(`${this.tag} ${info.id} ${state}`)
  }

  /** flushed：这一帧已经交给系统了（握手完成之前攒着的帧不带它，那时候还没有进程的输出） */
  private send(text: string, flushed?: () => void): void {
    if (this.state === 'closed') return
    // relay 的会话通知和应答在实际投递连接处补标记，独立于 sessionTree 声明。
    if (this.host.managers && text.includes('"thread"')) {
      const frame = JSON.parse(text)
      const envelope = isObject(frame.result)
        ? frame.result
        : isObject(frame.params)
          ? frame.params
          : null
      if (isObject(envelope?.thread)) {
        const thread = envelope.thread
        if (this.declared.has(EXTENSION.manager)) this.host.managers.decorate(thread)
        else delete thread.litchManager
        text = JSON.stringify(frame)
      }
    }
    if (this.gate) this.gate.push(text)
    else this.deliver(text, flushed)
  }

  /**
   * 交给连接。大帧记一条 send.large：字节数、交出前连接上已积压的字节、交给系统用了多久。
   * 和 rpc 的耗时（设备算了多久）对照，能分出是服务端慢、输出积压还是对面收得慢
   */
  private deliver(text: string, flushed?: () => void): void {
    if (text.length < LARGE_FRAME || !this.host.trace) {
      this.wire.send(text, flushed)
      return
    }
    const at = Date.now()
    const backlog = this.wire.backlog?.() ?? 0
    const id = /^\{"id":(\d+|"[^"]{0,64}")/.exec(text)?.[1]
    this.wire.send(text, () => {
      flushed?.()
      this.host.trace?.('send.large', {
        conn: this.id.slice(0, 8),
        ...(id ? { id: JSON.parse(id) } : {}),
        bytes: Buffer.byteLength(text),
        backlog,
        flushMs: Date.now() - at,
      })
    })
  }

  private request(id: RpcId, method: string, frame: Frame, raw: string): void {
    if (this.host.trace)
      this.started.set(idKey(id), { method, at: Date.now(), ids: paramFields(frame.params) })
    const fail = (error: unknown) => {
      this.traced(id, error)
      if (this.state !== 'closed') this.wire.send(JSON.stringify({ id, error: toRpcError(error) }))
    }
    let outcome: unknown
    try {
      const watch = this.host.loopWatch
      outcome = watch
        ? watch.measure(rpcLoopOperation(method), () => this.dispatch(id, method, frame, raw))
        : this.dispatch(id, method, frame, raw)
    } catch (error) {
      fail(error)
      return
    }
    // 能立刻转发的请求在上面已经同步发走了，先后顺序和客户端发来的一致
    if (outcome === HANDLED) return
    Promise.resolve(outcome).then((result) => {
      if (result === HANDLED) return
      this.traced(id, null)
      if (this.state === 'closed') return
      if (method.startsWith('litch/device/autostart/')) {
        const reply = result as DeviceAutostartReply
        this.wire.send(JSON.stringify({ id, result: reply.result }), reply.afterReply)
      } else
        this.deliver(
          JSON.stringify({
            id,
            result:
              method === MANAGER_ISSUE_CHAT_METHOD.original ? (result ?? null) : (result ?? {}),
          }),
        )
    }, fail)
  }

  private get localAdmin(): boolean {
    return this.deviceAdmin && this.principal === null && this.wire.localDeviceSocket === true
  }

  /** 直连 WSS 非管理员连接调用设备管理类 RPC 时 fail-closed 拒绝 */
  private requireRemoteAdmin(message: string): void {
    if (this.principal !== null && !this.deviceAdmin)
      throw new DeviceError('deviceAdminRequired', message)
  }

  /** 远端直连拥有者调用管理员 RPC 时记录脱敏审计日志（绝不打印令牌、密钥或参数正文） */
  private auditRemoteAdmin(method: string): void {
    if (!this.deviceAdmin || !this.principal) return
    const sub = maskPrincipalSub(this.principal.sub)
    const scopes = formatAuditScopes(this.principal.scopes)
    this.host.log(
      `${this.tag} 远端管理员审计：remote=true method=${method} sub=${sub} role=${this.principal.role} scopes=${scopes}`,
    )
    this.host.trace?.('audit.remoteAdmin', {
      conn: this.id.slice(0, 8),
      remote: true,
      method,
      sub,
      role: this.principal.role,
      scopes: [...this.principal.scopes],
    })
  }

  private directWsInfo(): DirectWsEndpointInfo {
    const info = this.host.directWsInfo?.()
    if (!info) throw new DeviceError('unsupported', 'Direct WSS endpoint is unavailable')
    return info
  }

  private dispatch(id: RpcId, method: string, frame: Frame, raw: string): unknown {
    if (method === 'litch/internal/power/activity')
      throw new ProtocolError(-32601, 'Method not found')
    if (method === 'initialize') return this.initialize(id, frame.params)
    // 仅本机 device.sock 可用新连接探活，不建立上游连接，也不改变握手状态。
    if (method === DIRECT_WS_INFO && this.state === 'new' && this.localAdmin)
      return this.directWsInfo()
    if (
      method === CLIENT_TOOL_METHOD.invoke &&
      this.host.computerUse &&
      isObject(frame.params) &&
      frame.params.namespace === 'litch_computer'
    ) {
      if (!this.deviceAdmin)
        throw new DeviceError(
          'deviceAdminRequired',
          'Computer Use requires an authorized desktop turn.',
        )
      this.auditRemoteAdmin(method)
    }
    // 命令行（litch-machine）的两个方法不用握手：握手要为它连一遍每个 harness 的运行时
    if (method === CLIENT_TOOL_METHOD.desktops && this.state !== 'closed')
      return this.host.clientInvoke.desktops()
    if (method === CLIENT_TOOL_METHOD.invoke && this.state !== 'closed')
      if (
        isObject(frame.params) &&
        typeof frame.params.threadId === 'string' &&
        (this.host.managers?.resets.refusal(frame.params.threadId) ||
          (this.host.managers &&
            !this.host.managers.resets.toolsAllowed(frame.params.threadId, null, null)))
      )
        throw new ProtocolError(
          -32600,
          this.host.managers?.resets.refusal(frame.params.threadId) ??
            'Manager reset is in progress.',
        )
    if (method === CLIENT_TOOL_METHOD.invoke && this.state !== 'closed')
      return this.host.clientInvoke.invoke(this, frame.params).then((outcome) => {
        if ('error' in outcome) throw new UpstreamRpcError(outcome.error)
        return outcome.result
      })
    // 扫码绑定手机的方法也不用握手：设备上的命令行 pair、pair-enroll 直接连 device.sock 调
    if (method.startsWith(PAIR_PREFIX) && this.state !== 'closed') {
      this.requireRemoteAdmin('Device pairing requires a device administrator.')
      this.auditRemoteAdmin(method)
      if (!this.host.pairing)
        throw new PairingError(DEVICE_PAIR_ERROR.unsupported, '这台设备不支持扫码绑定手机')
      const result = this.host.pairing.call(method, frame.params)
      if (method !== `${PAIR_PREFIX}start` || this.declared.has(EXTENSION.devicePairing))
        return result
      return Promise.resolve(result).then((value) => {
        if (!isObject(value)) return value
        // 方法仍允许旧 CLI 免握手调用；新增 IP 候选只交给声明过扩展的连接。
        const projected = { ...value }
        delete projected.tailnetAddresses
        return projected
      })
    }
    if (this.state !== 'ready') throw new ProtocolError(-32600, 'Not initialized')
    if (method.startsWith('managedProvider.')) throw new ProtocolError(-32601, 'Method not found')
    if (method === THREAD_READ_STATE.list || method === THREAD_READ_STATE.mark) {
      if (!this.declared.has(EXTENSION.threadReadState) || !this.host.readStates)
        throw new ProtocolError(-32601, 'Method not found')
      return method === THREAD_READ_STATE.list
        ? this.host.readStates.list(frame.params)
        : this.host.readStates.mark(frame.params)
    }
    if (method === 'litch/device/service/activity') {
      if (!this.declared.has(EXTENSION.serviceActivity) || !this.host.activity)
        throw new ProtocolError(-32601, 'Method not found')
      return this.host
        .activity()
        .then(({ turns, processes, tasks, background, backgroundNames }) => ({
          turns,
          processes,
          tasks,
          background,
          backgroundNames,
        }))
    }
    if (isObject(frame.params) && typeof frame.params.threadId === 'string') {
      const threadId = frame.params.threadId
      const manager = this.host.managers?.store.forThread(threadId)
      if (
        manager &&
        manager.status !== 'active' &&
        [
          'turn/start',
          'turn/steer',
          'thread/queue/add',
          'thread/queue/start',
          'thread/goal/set',
        ].includes(method)
      )
        throw new ProtocolError(
          -32600,
          'This manager is ending or has ended; its conversation is read-only.',
        )
      const readOnly = ['thread/read', 'thread/turns/list', 'thread/unsubscribe'].includes(method)
      const refusal = this.host.managers?.resets.refusal(threadId)
      if (refusal && !readOnly) throw new ProtocolError(-32600, refusal)
      this.host.managers?.resets.checkRequest(threadId, method)
    }
    // 旁问只由设备编排；普通客户端不能绕过卡片提升权限、发任意回合或复制成可写会话。
    if (
      isObject(frame.params) &&
      typeof frame.params.threadId === 'string' &&
      this.host.managers?.questions.managerFor(frame.params.threadId)
    )
      throw new ProtocolError(
        -32600,
        'Decision background sessions are controlled by the manager board.',
      )
    if (typeof id === 'string' && id.startsWith(INTERNAL_ID_PREFIX))
      throw new ProtocolError(-32600, `请求号不能以 ${INTERNAL_ID_PREFIX} 开头`)
    if (method.startsWith('litch/acp/') && !this.declared.has(EXTENSION.acpControls))
      throw new DeviceError('extensionRequired', `${method} requires acpControls`)
    if (
      (method.startsWith('litch/acp/accounts/') ||
        (isObject(frame.params) && AGY_ACCOUNT_FIELD in frame.params)) &&
      !this.declared.has(AGY_ACCOUNTS)
    )
      throw new DeviceError('extensionRequired', `${method} requires ${AGY_ACCOUNTS}`)
    const route = classify(method, frame.params)
    switch (route.kind) {
      case 'device':
        if (method === 'runtime/info') return this.runtimeInfo()
        if (method.startsWith('litch/restricted/')) {
          if (!this.localAdmin)
            throw new DeviceError('deviceAdminRequired', 'Local device administrator required')
          if (!this.declared.has(RESTRICTED_AUTHORIZER_EXTENSION))
            throw new DeviceError(
              'extensionRequired',
              `${method} requires ${RESTRICTED_AUTHORIZER_EXTENSION}`,
            )
          if (!isRestrictedAuthorizerParams(frame.params))
            throw new ProtocolError(-32602, 'Invalid authorizer parameters')
          if (method === RESTRICTED_AUTHORIZER_METHOD.register)
            this.host.restrictedAuthorizer.register(this.relay)
          else if (method === RESTRICTED_AUTHORIZER_METHOD.unregister)
            this.host.restrictedAuthorizer.unregister(this.relay)
          else throw new ProtocolError(-32601, 'Method not found')
          return {}
        }
        if (method.startsWith('litch/device/autostart/')) {
          if (!this.host.autostart)
            throw new DeviceError('unsupported', 'System autostart is unavailable')
          if (method !== DEVICE_AUTOSTART_METHOD.get && this.deviceAdmin)
            this.auditRemoteAdmin(method)
          return this.host.autostart.call(method, frame.params, {
            declared: this.declared.has(DEVICE_AUTOSTART_EXTENSION),
            canRead: true,
            canConfigure: this.deviceAdmin,
          })
        }
        if (method.startsWith('litch/external/')) {
          if (!this.host.external)
            throw new DeviceError('unsupported', 'External sources are unavailable')
          if (this.deviceAdmin) this.auditRemoteAdmin(method)
          return this.host.external.call(method, frame.params, {
            declared: this.declared.has(EXTERNAL_SOURCES_EXTENSION),
            admin: this.deviceAdmin,
          })
        }
        if (method.startsWith('litch/dingtalk/')) {
          if (!this.host.dingtalk) throw new DeviceError('unsupported', 'DingTalk is unavailable')
          if (this.deviceAdmin) this.auditRemoteAdmin(method)
          return this.host.dingtalk.call(method, frame.params, {
            declared: this.declared.has(DINGTALK_EXTENSION),
            admin: this.deviceAdmin,
          })
        }
        if (method.startsWith('litch/feishu/')) {
          if (!this.host.feishu) throw new DeviceError('unsupported', 'Feishu is unavailable')
          if (this.deviceAdmin) this.auditRemoteAdmin(method)
          return this.host.feishu.call(method, frame.params, {
            declared: this.declared.has(FEISHU_EXTENSION),
            admin: this.deviceAdmin,
          })
        }
        if (method.startsWith('litch/machineApproval/')) {
          if (this.deviceAdmin) this.auditRemoteAdmin(method)
          return this.host.machineApprovals.call(this, this.deviceAdmin, method, frame.params)
        }
        if (method.startsWith('litch/reviews/')) {
          if (!this.host.reviews) throw new DeviceError('unsupported', 'Reviews are unavailable')
          if (this.deviceAdmin) this.auditRemoteAdmin(method)
          return this.host.reviews.call(method, frame.params, {
            declared: this.declared.has(REVIEWS_EXTENSION),
            admin: this.deviceAdmin,
          })
        }
        if (method.startsWith(REMOTE_CHROME_PREFIX)) {
          if (!this.remoteChrome)
            throw new DeviceError('extensionRequired', 'remoteChrome must be declared')
          if (method === REMOTE_CHROME_CONFIGURE) {
            this.requireRemoteAdmin('Device Chrome configuration requires a device administrator.')
            if (this.host.chrome) {
              this.auditRemoteAdmin(method)
              return this.host.chrome.configure(frame.params)
            }
          }
          if (method !== REMOTE_CHROME_STATUS || !this.host.chrome)
            throw new DeviceError('unsupported', 'Device Chrome is unavailable')
          const chrome = this.host.chrome
          return chrome.refresh().then(() => chrome.status)
        }
        if (method.startsWith(DIRECT_WS_PREFIX)) {
          if (!this.declared.has(EXTENSION.directWs))
            throw new DeviceError('extensionRequired', 'directWs must be declared')
          if (method !== DIRECT_WS_INFO)
            throw new DeviceError('unsupported', 'Direct WSS endpoint is unavailable')
          return this.directWsInfo()
        }
        if (method.startsWith(DEVICE_COMPUTER_USE_PREFIX)) {
          if (!this.deviceComputerUse)
            throw new DeviceError('extensionRequired', 'deviceComputerUse must be declared')
          const runtime = this.host.computerUse
          if (!runtime) throw new DeviceError('unsupported', 'Device Computer Use is unavailable')
          if (method !== DEVICE_COMPUTER_USE_STATUS && !this.deviceAdmin)
            throw new DeviceError(
              'deviceAdminRequired',
              'Computer Use settings require a device administrator.',
            )
          if (method !== DEVICE_COMPUTER_USE_STATUS) this.auditRemoteAdmin(method)
          const p = frame.params === undefined ? {} : frame.params
          if (!isObject(p)) throw new ProtocolError(-32602, 'Expected an object')
          const count = Object.keys(p).length
          if (method === DEVICE_COMPUTER_USE_CONFIGURE) {
            if (count !== 1 || typeof p.enabled !== 'boolean')
              throw new ProtocolError(-32602, 'Expected {enabled: boolean}')
            return runtime.configure(p.enabled)
          }
          if (method === DEVICE_COMPUTER_USE_OPEN_SETTINGS) {
            if (count !== 1 || (p.pane !== 'accessibility' && p.pane !== 'screenRecording'))
              throw new ProtocolError(-32602, 'Invalid permission pane')
            return runtime.openSettings(p.pane)
          }
          if (method !== DEVICE_COMPUTER_USE_STATUS && method !== DEVICE_COMPUTER_USE_RECHECK)
            throw new ProtocolError(-32601, 'Method not found')
          if (count !== 0) throw new ProtocolError(-32602, 'Expected empty parameters')
          return runtime.refresh(method === DEVICE_COMPUTER_USE_RECHECK)
        }
        if (method === ATTACHMENT_WATCH_METHOD) {
          if (!this.declared.has(EXTENSION.fileAttachments))
            throw new ProtocolError(-32602, 'fileAttachments 扩展未声明')
          const p = frame.params
          if (
            !isObject(p) ||
            typeof p.threadId !== 'string' ||
            !p.threadId ||
            p.threadId.length > 4096 ||
            typeof p.open !== 'boolean'
          )
            throw new ProtocolError(-32602, '附件会话视图无效')
          this.host.attachments?.watch(this.id, p.threadId, p.open)
          return {}
        }
        if (method === ATTACHMENT_STATUS_METHOD) {
          if (!this.declared.has(EXTENSION.fileAttachments))
            throw new ProtocolError(-32602, 'fileAttachments 扩展未声明')
          if (!isObject(frame.params) || typeof frame.params.path !== 'string')
            throw new ProtocolError(-32602, '附件路径无效')
          return this.host.attachments?.status(frame.params.path) ?? { state: 'unknown' }
        }
        if (method.startsWith('litch/timedApproval/')) {
          if (!this.declared.has(TIMED_APPROVALS_EXTENSION))
            throw new DeviceError('extensionRequired', 'timedApprovals must be declared')
          if (
            (method === MANAGER_TIMED_APPROVAL.list ||
              method === MANAGER_TIMED_APPROVAL.grant ||
              method === MANAGER_TIMED_APPROVAL.resize) &&
            !this.declared.has(MANAGER_TIMED_APPROVALS_EXTENSION)
          )
            throw new DeviceError('extensionRequired', 'managerTimedApprovals must be declared')
          if (!this.host.timedApprovals)
            throw new DeviceError('unsupported', 'Timed approvals are unavailable')
          return this.host.timedApprovals.call(method, frame.params)
        }
        if (method.startsWith('litch/harnessProjectPermission/')) {
          if (!this.declared.has(EXTENSION.harnessProjectPermissions))
            throw new DeviceError('extensionRequired', 'harnessProjectPermissions must be declared')
          if (method !== PROJECT_PERMISSION.set)
            return this.host.workspaces.permissions.call(method, frame.params)
          const params = isObject(frame.params) ? frame.params : {}
          if (typeof params.harness !== 'string' || typeof params.permission !== 'string')
            throw new ProtocolError(-32602, '需要 harness 和 permission 字符串')
          const link = this.link(params.harness)
          const declaration = {
            native: link.dialect.clientToolsByDevice === true,
            runtime: link.facts.runtime,
          }
          requireSupportedPermission(declaration, params.permission)
          return this.host.workspaces.permissions.call(
            method,
            params,
            requiresPermissionConfirmation(declaration, params.permission),
          )
        }
        if ([RECOVERY_READ, RECOVERY_CONTINUE, RECOVERY_DISMISS].includes(method)) {
          if (!this.declared.has(EXTENSION.turnRecovery))
            throw new DeviceError('extensionRequired', `${method} requires turnRecovery`)
          if (method === RECOVERY_READ) return { notices: this.host.recovery?.list() ?? [] }
          if (method === RECOVERY_CONTINUE) {
            if (!this.host.recoveryActions)
              throw new DeviceError('unsupported', 'Recovery is unavailable')
            return this.host.recoveryActions.continue(frame.params)
          }
          const p = frame.params
          if (
            !isObject(p) ||
            typeof p.harness !== 'string' ||
            typeof p.threadId !== 'string' ||
            typeof p.turnId !== 'string'
          )
            throw new ProtocolError(-32602, 'Invalid recovery reference')
          this.host.recovery?.dismiss(p.harness, p.threadId, p.turnId)
          return {}
        }
        if (method === SUGGESTIONS_LIST) {
          if (!this.declared.has(EXTENSION.suggestionInbox))
            throw new DeviceError('extensionRequired', '请声明 suggestionInbox', { method })
          return this.host.sessionTree.suggestions.list()
        }
        if (
          method.startsWith('litch/session/') ||
          method.startsWith('litch/sessionProposal/') ||
          method === SESSION_TREE_METHOD.queuedNotesDeliver
        )
          return sessionTreeCall(
            this.host.sessionTree,
            this.host.sessionTreeOn(),
            method,
            frame.params,
            this.declared.has(EXTENSION.sessionTree),
          )
        if (method.startsWith(APPROVAL_PREFIX))
          return this.host.approvals.call(this, method, frame.params)
        if (method.startsWith('litch/worktree/')) {
          if (!this.host.worktrees)
            throw new DeviceError('unsupported', '这台设备上没有 git，用不了工作树', { method })
          return this.host.worktrees.call(method, frame.params)
        }
        // 统一模式（harnessConfig）：只是文件操作，设备进程自己做，不经主进程
        if (INSTRUCTIONS_METHODS.has(method)) {
          this.requireRemoteAdmin(
            'Device instructions configuration requires a device administrator.',
          )
          this.auditRemoteAdmin(method)
          return instructionsCall(method, frame.params)
        }
        if (method === DEVICE_POWER_READ && !this.declared.has(EXTENSION.devicePower))
          throw new DeviceError('extensionRequired', `${method} requires devicePower`)
        if (method.startsWith('litch/device/modelRanking/')) {
          if (!this.declared.has(EXTENSION.modelRanking))
            throw new DeviceError('extensionRequired', 'modelRanking must be declared')
          if (!this.host.modelRanking)
            throw new DeviceError('unsupported', 'Model ranking unavailable')
          if (method !== 'litch/device/modelRanking/read') {
            this.requireRemoteAdmin('Model ranking changes require a device administrator.')
            this.auditRemoteAdmin(method)
          }
          return this.host.modelRanking.call(method, frame.params)
        }
        if (method.startsWith(MANAGEMENT_PREFIX)) {
          this.requireRemoteAdmin('Device management requires a device administrator.')
          this.auditRemoteAdmin(method)
          return this.host.management.call(method, frame.params)
        }
        if (
          method === MANAGER_BOARD_TRANSFER_METHOD.export ||
          method === MANAGER_BOARD_TRANSFER_METHOD.import
        ) {
          if (!this.declared.has(EXTENSION.managerBoardTransfer))
            throw new DeviceError(
              'extensionRequired',
              'Declare litchManagerBoardTransfer to transfer a manager board.',
            )
          if (!this.deviceAdmin)
            throw new DeviceError(
              'deviceAdminRequired',
              'Board transfer requires a device administrator.',
            )
          if (!this.host.managers) throw new DeviceError('unsupported', 'Managers are unavailable.')
          this.auditRemoteAdmin(method)
          return this.host.managers.boardTransfer(method, frame.params)
        }
        if (
          method === MANAGER_ISSUE_CHAT_METHOD.marks ||
          method === MANAGER_ISSUE_CHAT_METHOD.original
        ) {
          if (!this.managerChatDeclared())
            throw new DeviceError(
              'extensionRequired',
              `${method} requires litchManagerIssueChat.`,
              {
                required: [
                  EXTENSION.managerIssues,
                  EXTENSION.managerIssueV2,
                  EXTENSION.managerIssueChat,
                ],
              },
            )
          return this.host.managers?.issues.chat.read(method, frame.params)
        }
        if (method.startsWith('litch/manager/'))
          return this.host.managers
            ?.call(
              method,
              this.managerChatDeclared() && isObject(frame.params)
                ? { ...frame.params, [MANAGER_CHAT_VIEW]: true }
                : frame.params,
              this.declared.has(EXTENSION.manager),
              this.declared.has(EXTENSION.managerPaging),
              this.declared.has(EXTENSION.managerIssues),
              this.declared.has(EXTENSION.managerIssueDiscussions),
              this.declared.has(EXTENSION.managerResetTarget),
              this.declared.has(EXTENSION.managerIssueWaiting),
              this.declared.has(EXTENSION.managerIssueV2),
            )
            .then((result) => this.managerPayload(result, frame.params))
        if (method.startsWith(DEVICE_TASK_PREFIX)) return this.tasks(method, frame.params)
        return this.calls.call(method, frame.params)
      case 'workspace':
        return this.workspace(method, frame.params)
      case 'unsupported':
        throw new DeviceError('unsupported', `聚合面不支持 ${method}：${route.hint}`, { method })
      case 'list':
        return listThreads(
          {
            observe: (harness, thread) =>
              this.host.readStates?.observe(harness, 'thread/snapshot', { thread }),
            // 歇着的（停用了、没装……）也交过去：它们的会话这一次列不出来，应答里要说明
            links: [...this.links.values()],
            link: (harness) => this.link(harness),
            index: this.host.index,
            workspaces: this.host.workspaces,
            timeoutMs: this.host.timing.listTimeoutMs,
            adopt: (row: Record<string, unknown>) =>
              this.host.worktrees?.adopt(String(row.id), row.cwd),
            decorate: (row: Record<string, unknown>) => {
              if (!this.declared.has(EXTENSION.threadCapabilities)) delete row.litchCapabilities
              if (this.declared.has(EXTENSION.manager)) this.host.managers?.decorate(row)
              if (this.declared.has(EXTENSION.sessionTree))
                this.host.sessionTree.decorate(row, this.remoteChrome)
              if (this.declared.has(EXTENSION.backgroundTasks)) this.decorateBackground(row)
              if (this.declared.has(EXTENSION.worktrees)) this.host.worktrees?.decorate(row)
            },
          },
          frame.params,
        )
      case 'harness':
        if (isHarnessConfigMethod(method)) {
          this.requireRemoteAdmin('Harness configuration requires a device administrator.')
          this.auditRemoteAdmin(method)
          return this.harnessConfig(route.harness, id, method, frame, raw)
        }
        return this.forward(this.link(route.harness), id, method, frame, raw)
      case 'thread': {
        // 归属和置顶归设备层，别的字段还是要到会话所属的引擎：拆开来做
        if (method === 'thread/metadata/update')
          return this.metadataUpdate(route.threadId, route.harness, frame.params)
        const owner = this.owner(route.threadId, route.harness)
        if (owner instanceof UpstreamLink) return this.forward(owner, id, method, frame, raw)
        return owner.then((link) => this.forward(link, id, method, frame, raw))
      }
    }
  }

  private link(harness: string): UpstreamLink {
    const link = this.links.get(harness)
    if (!link) throw new DeviceError('unknownHarness', `这台设备上没有配置 ${harness}`, { harness })
    return link
  }

  /**
   * harness 详情设置的方法（litch/harness/*）。适配器的引擎自己实现，原样转过去；
   * 原生 codex 不认识，交给设备进程替它整理的翻译器（native-codex.mts 的 dialect.harnessConfig）
   */
  private harnessConfig(
    harness: string,
    id: RpcId,
    method: string,
    frame: Frame,
    raw: string,
  ): unknown {
    const link = this.link(harness)
    if (!link.available)
      throw new HarnessConfigError(
        'unavailable',
        harness,
        text(
          `${harness} 现在不可用：${link.failure.message}`,
          `${harness} is not available right now`,
        ),
      )
    if (
      harness === 'codex' &&
      this.host.harnesses().find((h) => h.id === harness)?.managed?.provider?.id &&
      /^litch\/harness\/(providers|models|auth|mcp|config)\/(?!read$)/.test(method)
    )
      throw new HarnessConfigError(
        'readOnly',
        harness,
        text('请在宿主中切换托管服务商', 'Switch managed providers in the host.'),
      )
    const translator = this.translator(link)
    if (!translator) return this.forward(link, id, method, frame, raw, true)
    return translator.call(method, isObject(frame.params) ? frame.params : {})
  }

  private translator(link: UpstreamLink): HarnessConfigTranslator | null {
    const known = this.translators.get(link.harness)
    if (known) return known
    const made = link.dialect.harnessConfig?.({
      harness: link.harness,
      ask: (method, params, timeoutMs) => this.query(link, method, params, timeoutMs),
      home: () => link.facts.home ?? null,
      envNames: () => this.host.harnessEnvNames(link.harness),
      bundledCatalog: () => this.host.codexCatalog(),
      autoTitle: {
        enabled: () => this.host.titles.enabled(link.harness),
        set: (value) => this.host.titles.setEnabled(link.harness, value),
      },
      backgroundWake: {
        version: () => link.facts.runtime?.cliBuild,
        enabled: () => this.host.nativeBackground?.enabled(link.harness) ?? true,
        set: (value) => this.host.nativeBackground?.setEnabled(link.harness, value),
      },
      notify: (method, params) => {
        if (this.declared.has(EXTENSION.harnessConfig)) this.announce(method, params)
      },
      changed: (part) => this.host.harnessConfigChanged({ harness: link.harness, part }),
    })
    if (!made) return null
    this.translators.set(link.harness, made)
    return made
  }

  /** 会话所属的上游。索引里有的立刻给出；没有的向各上游问一遍 */
  private owner(threadId: string, hint: string | null): UpstreamLink | Promise<UpstreamLink> {
    const known = this.host.index.lookup(threadId)
    const link = known ? this.links.get(known) : undefined
    if (link) return link
    // 索引里没有、客户端又指了路的，照它说的转；应答里有会话对象时自然会记下来
    if (hint) return this.link(hint)
    return this.locate(threadId).then((harness) => this.link(harness))
  }

  private unavailable(link: UpstreamLink, method: string): DeviceError {
    return new DeviceError(
      'harnessUnavailable',
      `${link.harness} 现在不可用：${link.failure.message}`,
      { harness: link.harness, method },
    )
  }

  /**
   * keepHarness：harness 参数也带过去。harnessConfig 的方法参数里本来就有它（引擎声明过这项扩展，认识它），
   * 别的方法上它是聚合面的扩展参数，上游不认识
   */
  private forward(
    link: UpstreamLink,
    id: RpcId,
    method: string,
    frame: Frame,
    raw: string,
    keepHarness = false,
  ): typeof HANDLED | Promise<typeof HANDLED> {
    const threadId = isObject(frame.params) ? frame.params.threadId : null
    if (typeof threadId === 'string') {
      if (managerInputMethod(method) || method === 'thread/compact/start') {
        const wait = this.host.sessionTree.idleCompactWait(threadId)
        if (wait)
          return wait.then(() => this.forwardReady(link, id, method, frame, raw, keepHarness))
      }
    }
    if (method === 'thread/archive' && typeof threadId === 'string')
      return this.host.archives
        .assertChildrenStopped(threadId)
        .then(() => this.forwardReady(link, id, method, frame, raw, keepHarness))
    return this.forwardReady(link, id, method, frame, raw, keepHarness)
  }

  /** 归档检查完成后才允许记录用户停止、取消重启或转发请求。 */
  private forwardReady(
    link: UpstreamLink,
    id: RpcId,
    method: string,
    frame: Frame,
    raw: string,
    keepHarness: boolean,
  ): typeof HANDLED | Promise<typeof HANDLED> {
    const fields = isObject(frame.params) ? frame.params : null
    if (
      method === 'thread/resume' &&
      this.declared.has(EXTENSION.sessionTree) &&
      typeof fields?.threadId === 'string' &&
      this.host.index.archived(fields.threadId)
    )
      throw new DeviceError('sessionArchived', '会话已归档', { threadId: fields.threadId })
    if (fields && link.dialect.clientToolsByDevice)
      this.host.nativeBackground?.input(method, fields, true)
    // 新建会话带的工作区是设备层的，先摘下来，应答回来时再记
    const { expectation, withhold } = fields
      ? this.host.workspaces.outgoing(method, fields)
      : { expectation: null, withhold: [] }
    // 要在新工作树里建会话（worktrees 扩展的 litchWorktree）：设备层先建工作树、换掉 cwd，参数本身不带给引擎；
    // 没声明这项扩展的连接带了也当不认识的参数丢掉
    const wantsWorktree = method === 'thread/start' && fields !== null && 'litchWorktree' in fields
    const hasRestrictedField =
      method === 'thread/start' && fields !== null && RESTRICTED_SESSION_FIELD in fields
    const hasTurnPolicyField =
      method === 'turn/start' && fields !== null && TURN_PRINCIPAL_POLICY_FIELD in fields
    let restrictedSpec: RestrictedSessionSpec | null = null
    if (hasRestrictedField) {
      try {
        restrictedSpec = parseRestrictedSessionSpec(fields[RESTRICTED_SESSION_FIELD])
      } catch (error) {
        throw new ProtocolError(-32602, error instanceof Error ? error.message : String(error))
      }
      if (/^(feishu|dingtalk):/.test(restrictedSpec.routeKey ?? '') || restrictedSpec.imOnly)
        throw new ProtocolError(-32602, 'Feishu service routes are device-managed.')
      if (wantsWorktree)
        throw new ProtocolError(
          -32602,
          '[PRINCIPAL_POLICY_INVALID] Restricted sessions cannot create unmanaged worktrees.',
        )
    }
    // harness 是聚合面的扩展参数，上游没声明认识它，不能带过去
    const dropped = [
      ...(keepHarness ? [] : ['harness']),
      ...withhold,
      ...(wantsWorktree ? ['litchWorktree'] : []),
      ...(hasRestrictedField ? [RESTRICTED_SESSION_FIELD] : []),
      ...(hasTurnPolicyField ? [TURN_PRINCIPAL_POLICY_FIELD] : []),
    ]
    let params = fields
    if (fields && dropped.some((key) => key in fields))
      params = Object.fromEntries(Object.entries(fields).filter(([key]) => !dropped.includes(key)))
    const restored =
      typeof params?.threadId === 'string'
        ? this.host.restrictedSessions?.get(params.threadId)
        : null
    const bypass =
      method.startsWith('thread/queue/') ||
      [
        'thread/compact/start',
        'thread/settings/update',
        'thread/inject_items',
        'thread/goal/set',
      ].includes(method)
    if (restored?.imOnly && (bypass || method.startsWith('turn/') || method === 'thread/resume')) {
      throw new ProtocolError(
        -32600,
        '[PRINCIPAL_POLICY_IDENTITY_LOCKED] Feishu service turns are device-managed.',
      )
    }
    // 受限会话禁止通过 thread/fork 逃逸为普通会话，也禁止在运行中通过 turn/steer 插话。
    if (
      params &&
      method === 'thread/fork' &&
      typeof params.threadId === 'string' &&
      this.host.restrictedSessions?.isRestricted(params.threadId)
    ) {
      throw new ProtocolError(
        -32600,
        '[PRINCIPAL_POLICY_TOOL_FORBIDDEN] Restricted sessions cannot be forked into standard sessions.',
      )
    }
    if (
      params &&
      method === 'turn/steer' &&
      typeof params.threadId === 'string' &&
      this.host.restrictedSessions?.isRestricted(params.threadId)
    ) {
      throw new ProtocolError(
        -32600,
        '[PRINCIPAL_POLICY_IDENTITY_LOCKED] Interjecting via turn/steer into a restricted session turn is forbidden.',
      )
    }
    if (
      restored &&
      (restored.rules !== undefined || restored.skillDirs || restored.isolateUserSkills)
    ) {
      if (bypass) throw new ProtocolError(-32602, 'Restricted sessions require a verified turn.')
      if (
        params &&
        (method === 'thread/resume' || method === 'turn/start') &&
        ([
          'dynamicTools',
          'developerInstructions',
          'baseInstructions',
          'config',
          'collaborationMode',
          'sandbox',
          'sandboxPolicy',
          'permissions',
          'approvalPolicy',
          'cwd',
        ].some((key) => params?.[key] != null) ||
          (Array.isArray(params.input) && params.input.some((p) => p?.type === 'skill')))
      )
        throw new ProtocolError(
          -32602,
          'Restricted session settings and skills are device-managed.',
        )
    }
    if (restrictedSpec && params) {
      try {
        const safeCwd = assertWithinRestrictedCwd(
          restrictedSpec.cwd,
          typeof params.cwd === 'string' && params.cwd.trim() ? params.cwd : restrictedSpec.cwd,
        )
        const requestedPermission =
          typeof params.permissions === 'string' ? params.permissions : undefined
        const safePerm = restrictedSessionPermissions(requestedPermission, {
          native: link.dialect.clientToolsByDevice === true,
          runtime: link.facts.runtime,
        })
        if (safeCwd !== restrictedSpec.cwd) restrictedSpec = { ...restrictedSpec, cwd: safeCwd }
        params = { ...params, cwd: safeCwd, ...safePerm }
      } catch (error) {
        if (error instanceof PrincipalPolicyError) throw new ProtocolError(-32602, error.message)
        throw error
      }
    }
    // 普通分叉、侧聊均为普通会话，不能继承没有身份绑定的经理工具和规则。
    if (
      params &&
      method === 'thread/fork' &&
      typeof params.threadId === 'string' &&
      this.host.managers?.store.forThread(params.threadId)
    ) {
      if (link.dialect.clientToolsByDevice || link.facts.runtime?.engine !== 'claude-code')
        throw new ProtocolError(
          -32600,
          'This harness cannot replace manager tools when forking. Start a fresh conversation instead.',
        )
      const inherited = (this.host.sessionTree.store.tools(params.threadId) ?? []).filter(
        (tool) =>
          !isObject(tool) ||
          !['litch_manager', 'litch_sessions', 'litch_repository'].includes(String(tool.name)),
      )
      params = {
        ...params,
        dynamicTools: [
          ...inherited,
          ...(this.host.sessionTree.host.enabled()
            ? [
                sessionTools(
                  this.host.sessionTree.host.wrapUp(),
                  this.host.sessionTree.host.taskCards(link.harness),
                ),
              ]
            : []),
        ],
      }
    }
    // 客户端发起回合就是用户说了一句话：子会话的回报排着队的话，包好放在这句话前面（session-tree.mts）
    if (params && method === 'turn/start' && typeof params.threadId === 'string') {
      const input = this.host.sessionTree.beforeUserTurn(params.threadId, params.input)
      if (input) params = { ...params, input }
    }
    // 用户的话里 @ 了别的会话：记下来，两个会话之间从此可以互相发消息
    if (
      params &&
      (method === 'turn/start' || method === 'turn/steer') &&
      typeof params.threadId === 'string'
    )
      this.host.sessionTree.userMentioned(params.threadId, params.input)
    // 回合里插话、打断：模型在等用户选的 offer 卡当作在这里做
    if (params && method === 'turn/steer' && typeof params.threadId === 'string')
      this.host.sessionTree.userSpoke(params.threadId)
    // 插话属于正在运行的工作，保留原恢复资格和次数；重启准备和恢复期间的插话由发送屏障拦截。
    if (
      params &&
      typeof params.threadId === 'string' &&
      [
        'turn/interrupt',
        'thread/archive',
        'thread/delete',
        'thread/rollback',
        'thread/goal/set',
        'thread/queue/add',
        'thread/queue/start',
        'thread/backgroundTerminals/terminate',
        'thread/backgroundTerminals/clean',
      ].includes(method)
    )
      this.host.restart?.cancel(params.threadId, method === 'turn/interrupt')
    if (params && method === 'turn/interrupt' && typeof params.threadId === 'string') {
      this.host.clientTools.interrupt(link.harness, params.threadId, params.turnId)
      this.host.sessionTree.interrupted(params.threadId)
    }
    // 用户在后台任务页上停命令：原生 codex 派生的集合把它记成 stopped（不是 failed），子会话补的回报写明是用户停的
    if (
      params &&
      (method === 'thread/backgroundTerminals/terminate' ||
        method === 'thread/backgroundTerminals/clean') &&
      typeof params.threadId === 'string'
    ) {
      const processId =
        method === 'thread/backgroundTerminals/terminate' && typeof params.processId === 'string'
          ? params.processId
          : null
      this.host.background.userStopped(params.threadId, processId)
      this.host.sessionTree.backgroundStopped(params.threadId)
    }
    // 用户归档子会话：先记下来，归档打断的那个回合结束时就认得出是用户停的（引擎可能先发回合结束再应答）
    if (params && method === 'thread/archive' && typeof params.threadId === 'string')
      this.host.archives.userArchiving(params.threadId)
    if (params && method === 'thread/unarchive' && typeof params.threadId === 'string')
      this.host.archives.userUnarchiving(params.threadId)
    // 建会话带的 litch_sessions 换成设备进程按设置给的那份（“每回合收尾”开关、这个 harness 的“任务卡”开关，
    // session-tree.mts 的 currentSessionTools）；受限会话跳过 litch_sessions 替换，交由 prepareSession 硬裁剪。
    if (params && method === 'thread/start') {
      if (!restrictedSpec) {
        const tools = this.host.sessionTree.currentSessionTools(params.dynamicTools, link.harness)
        if (tools) params = { ...params, dynamicTools: tools }
      }
      if (
        !restrictedSpec &&
        link.dialect.clientToolsByDevice &&
        this.declared.has(EXTENSION.nativeBackgroundWake) &&
        supportsNativeBackground(link.facts.runtime?.cliBuild)
      )
        params = this.host.nativeBackground?.prepare(link.harness, method, params) ?? params
    }
    // 普通 Claude 分叉没有显式传工具时，先保留源会话的工具，再按新会话开关整理。
    if (
      params &&
      method === 'thread/fork' &&
      !Array.isArray(params.dynamicTools) &&
      !link.dialect.clientToolsByDevice &&
      link.facts.runtime?.engine === 'claude-code' &&
      params.ephemeral !== true &&
      typeof params.threadId === 'string'
    )
      params = { ...params, dynamicTools: this.host.sessionTree.store.tools(params.threadId) ?? [] }
    if (
      params &&
      (method === 'thread/start' ||
        (method === 'thread/fork' &&
          link.facts.runtime?.engine === 'claude-code' &&
          !link.dialect.clientToolsByDevice))
    )
      params = this.host.prepareSession(
        params,
        link.harness,
        link.facts.runtime,
        link.dialect.clientToolsByDevice === true,
        this.remoteChrome,
        this.deviceComputerUse,
        restrictedSpec !== null,
      )
    // 应答回来之后要记的（一个请求只有一个 after）；没成时要收拾的
    const afterwards: ((result: unknown) => void)[] = []
    const failures: (() => void)[] = []
    let appliedRules: string | undefined
    if (restrictedSpec) {
      const registeredSpec = restrictedSpec
      afterwards.push((result) => {
        const thread = isObject(result) ? result.thread : null
        if (isObject(thread) && typeof thread.id === 'string') {
          this.host.restrictedSessions?.register(
            thread.id,
            link.harness,
            registeredSpec,
            undefined,
            appliedRules,
          )
        }
      })
    }
    if (params && method === 'turn/start' && typeof params.threadId === 'string') {
      const restrictedThread = this.host.restrictedSessions?.get(params.threadId)
      // 授权只记在发起连接收到的成功应答上，订阅者、机器人唤醒和后续回合不能继承。
      if (this.deviceAdmin && this.host.computerUse) {
        const localEpoch =
          this.deviceComputerUse && this.host.computerUse.status.enabled
            ? this.host.computerUse.epoch
            : null
        const threadId = params.threadId
        afterwards.push((result) => {
          if (isObject(result) && isObject(result.turn) && typeof result.turn.id === 'string')
            this.host.clientTools.authorizeComputerUse(
              link.harness,
              threadId,
              result.turn.id,
              localEpoch,
            )
        })
      }
      if (restrictedThread) {
        const threadId = params.threadId
        if (!this.host.turnPolicies) {
          throw new ProtocolError(
            -32600,
            '[PRINCIPAL_POLICY_MISSING] Restricted turn policy registry is unavailable.',
          )
        }
        try {
          const policy = hasTurnPolicyField
            ? parseTurnPrincipalPolicy(fields?.[TURN_PRINCIPAL_POLICY_FIELD])
            : this.host.turnPolicies.requireTurnPolicy(threadId)
          this.host.turnPolicies.beginTurn(threadId, policy, undefined, restrictedThread.serviceId)
        } catch (error) {
          throw new ProtocolError(-32602, error instanceof Error ? error.message : String(error))
        }
        afterwards.push((result) => {
          const turn = isObject(result) && isObject(result.turn) ? result.turn : null
          if (typeof turn?.id === 'string') {
            this.host.turnPolicies?.attachTurnId(threadId, turn.id)
          }
        })
        failures.push(() => {
          this.host.turnPolicies?.endTurn(threadId)
        })
      }
    }
    if (params && link.dialect.clientToolsByDevice) {
      const given = params
      afterwards.push((result) => {
        if (method === 'thread/delete' && typeof given.threadId === 'string')
          this.host.nativeBackground?.forget(given.threadId)
        if (
          typeof given.threadId === 'string' &&
          (method === 'turn/start' || method === 'turn/steer')
        )
          this.host.nativeBackground?.accepted(given.threadId, result, true)
      })
    }
    // 原生 codex 不保存速度：客户端选过的记下来，恢复、分叉没带时补回（codex-speeds.mts）
    if (params && link.dialect === NATIVE_CODEX_DIALECT) {
      const sped = prepareSpeed(method, params, this.host.sessionTree.store)
      if (sped) {
        params = sped.params
        afterwards.push(sped.remember)
      }
    }
    // 和设备自己的连接共用登记入口，保存注入后的清单；分叉照 harness 的继承或替换语义。
    if (params && (method === 'thread/start' || method === 'thread/fork')) {
      const given = params
      afterwards.push((result) => {
        this.host.sessionTree.store.rememberCreatedTools(
          method,
          given,
          result,
          link.dialect.clientToolsByDevice === true,
        )
      })
    }
    // 经聚合面新建的原生 codex 会话（聚合面只认声明了 harness 扩展的客户端，也就是 Litch）：首条消息成功提交后起名
    if (method === 'thread/start' && link.dialect === NATIVE_CODEX_DIALECT)
      afterwards.push((result) => {
        const thread = isObject(result) ? result.thread : null
        if (isObject(thread)) this.host.titles.born(link.harness, thread)
      })
    // 只在主回合接受消息后启动命名，使用客户端原始输入，避开设备层追加的回报；不等待命名完成。
    if (method === 'turn/start' && link.dialect === NATIVE_CODEX_DIALECT && fields) {
      const submitted = fields
      afterwards.push(() => this.host.titles.submitted(link.harness, submitted))
    }
    // 工作树跟着会话走（worktree-life.mts）：归档、删了之后收拾，取消归档之后建回或接着用；
    // 归档了的会话已经停下的子会话跟着归档（session-archive.mts）
    const life = this.host.worktreeLife
    const subject = typeof fields?.threadId === 'string' ? fields.threadId : null
    if (subject && method === 'thread/archive')
      afterwards.push(() => void this.host.archives.archived(subject, 'user'))
    if (life && subject) {
      if (method === 'thread/unarchive') afterwards.push(() => void life.reopen(subject))
      else if (method === 'thread/delete') afterwards.push(() => void life.deleted(subject))
    }
    // 分叉出来的会话共用着源会话的工作树（应答没带目录时照源会话算）：记成共用者，源会话归档、删掉时转给它
    if (method === 'thread/fork' && subject && this.host.worktrees) {
      const worktrees = this.host.worktrees
      afterwards.push((result) => {
        const thread = isObject(result) ? result.thread : null
        if (isObject(thread) && typeof thread.id === 'string')
          worktrees.adopt(thread.id, thread.cwd, subject)
      })
    }
    const send = (
      ready: Record<string, unknown> | null,
    ): typeof HANDLED | Promise<typeof HANDLED> => {
      if (ready && link.dialect === NATIVE_CODEX_DIALECT) {
        const provider = () =>
          this.host.harnesses().find((h) => h.id === link.harness)?.managed?.provider
        if (provider()?.id && (method === 'thread/resume' || method === 'thread/fork'))
          return originalModel(ready, (threadId) =>
            this.query(link, 'thread/read', { threadId, includeTurns: false }),
          ).then((previous) => forward(managedCodexInput(provider(), method, ready, previous)))
        return forward(managedCodexInput(provider(), method, ready))
      }
      return forward(ready)
    }
    const forward = (
      ready: Record<string, unknown> | null,
    ): typeof HANDLED | Promise<typeof HANDLED> => {
      const threadId = typeof ready?.threadId === 'string' ? ready.threadId : null
      if (threadId && method === 'turn/start') {
        const token = this.host.restart?.input(link.harness, threadId)
        if (token) afterwards.push((result) => this.host.restart?.accepted(threadId, token, result))
      } else if (
        [
          'turn/steer',
          'thread/resume',
          'thread/queue/add',
          'thread/queue/start',
          'thread/compact/start',
        ].includes(method) &&
        this.host.restart?.blocked(link.harness, threadId ?? undefined)
      ) {
        throw new DeviceError('sessionRecovering', '设备正在重启或恢复此会话，请稍后重试', {
          method,
          harness: link.harness,
          ...(threadId ? { threadId } : {}),
        })
      }
      if (['turn/start', 'turn/steer', 'thread/queue/add'].includes(method))
        this.host.attachments?.observe(link.harness, ready)
      // 先准备参数，再拿短期工作来源；准备失败不能遗留保活。
      let outgoing = ready
      const questions = outgoing
        ? this.host.sessionTree.prepareQuestionInput(method, outgoing)
        : null
      if (questions) {
        outgoing = questions.params
        afterwards.push(questions.accepted)
      }
      if (outgoing) outgoing = link.dialect.outgoing(method, outgoing) ?? outgoing
      const text = outgoing === fields ? raw : JSON.stringify({ ...frame, params: outgoing })
      const release = method === 'turn/start' ? this.host.power()?.begin(link.harness) : undefined
      const done = () => {
        release?.()
        this.powerPending.delete(done)
      }
      if (release) {
        this.powerPending.add(done)
        afterwards.push(done)
        failures.push(done)
      }
      // owner、额度等异步等待期间也可能完成换绑；实际发给引擎前再核一次，不能迟到启动旧经理。
      if (
        typeof fields?.threadId === 'string' &&
        !['thread/read', 'thread/turns/list', 'thread/unsubscribe'].includes(method)
      ) {
        const refusal = this.host.managers?.resets.refusal(fields.threadId)
        if (refusal) {
          done()
          throw new ProtocolError(-32600, refusal)
        }
        try {
          this.host.managers?.resets.checkRequest(fields.threadId, method)
        } catch (error) {
          done()
          throw error
        }
      }
      // 用转发前的原始输入，避免把设备追加给模型的工作线回报误当用户的话。
      const chat =
        threadId && fields && (method === 'turn/start' || method === 'turn/steer')
          ? this.host.managers?.issues.chat.submit(threadId, method, fields)
          : null
      const cancelChat = () => {
        this.chatSubmissions.delete(cancelChat)
        chat?.fail()
      }
      if (chat) {
        this.chatSubmissions.add(cancelChat)
        afterwards.unshift((result) => {
          this.chatSubmissions.delete(cancelChat)
          chat.finish(result)
        })
        failures.push(cancelChat)
      }
      if (afterwards.length || failures.length)
        this.relay.after(
          id,
          (result) => {
            for (const work of afterwards) work(result)
          },
          failures.length
            ? () => {
                for (const work of failures) work()
              }
            : undefined,
        )
      const refreshTools =
        method === 'thread/resume' &&
        outgoing &&
        this.host.resumeTools.supports(link.harness, link.dialect.clientToolsByDevice === true)
      if (
        refreshTools ||
        (link.dialect === NATIVE_CODEX_DIALECT && readsCodexHistory(method, outgoing))
      ) {
        if (expectation) this.relay.expect(link, id, expectation)
        // 仍走同一条 relay：恢复的订阅记账、后台来源和扩展声明过滤都不能绕开。
        const respond = (response: Frame): typeof HANDLED => {
          this.relay.upstream(link, response, JSON.stringify(response), {
            id,
            method,
            ...(typeof outgoing?.threadId === 'string' ? { threadId: outgoing.threadId } : {}),
          })
          return HANDLED
        }
        // 大会话恢复可能远长于 probeTimeoutMs；沿用客户端转发原有的等待语义。
        const request = (asked: string, value: unknown) =>
          this.query(link, asked, value, Number.POSITIVE_INFINITY)
        return (
          refreshTools
            ? this.host.resumeTools.resume(link.harness, outgoing!, request)
            : request(method, outgoing)
        ).then(
          (result) => respond({ id, result }),
          (error) => respond({ id, error: toRpcError(error) }),
        )
      }
      if (
        !link.forward(
          id,
          method,
          text,
          typeof outgoing?.threadId === 'string' ? outgoing.threadId : undefined,
        )
      ) {
        done()
        cancelChat()
        throw this.unavailable(link, method)
      }
      // 退订不等应答：之后到的客户端工具调用不再按订阅者挑给它
      if (method === 'thread/unsubscribe')
        if (typeof fields?.threadId === 'string')
          this.host.clientTools.unsubscribed(this, link.harness, fields.threadId)
      if (expectation) this.relay.expect(link, id, expectation)
      return HANDLED
    }
    // 原生 codex 建会话、恢复、分叉：先补齐开发者指令（可能要先问它一句 config/read），再转（codex-instructions.mts）
    let nativeHeld = false
    const proceed = (
      given: Record<string, unknown> | null,
    ): typeof HANDLED | Promise<typeof HANDLED> => {
      if (
        !nativeHeld &&
        method === 'turn/start' &&
        typeof given?.threadId === 'string' &&
        link.dialect.clientToolsByDevice &&
        this.host.nativeBackground
      ) {
        nativeHeld = true
        return this.host.nativeBackground.acquire(given.threadId).then((release) => {
          const done = () => {
            release()
            this.powerPending.delete(done)
          }
          this.powerPending.add(done)
          afterwards.push(done)
          failures.push(done)
          return Promise.resolve()
            .then(() => proceed(given))
            .catch((error) => {
              done()
              throw error
            })
        })
      }
      if (method === 'turn/start' && typeof given?.threadId === 'string') {
        const threadId = given.threadId
        return reserveSessionWork(this.host.sessionTree, threadId, threadId).then((hold) => {
          afterwards.push((result) => {
            if (isObject(result) && isObject(result.turn))
              this.host.sessionTree.turnEvent(link.harness, 'turn/started', {
                threadId,
                turn: result.turn,
              })
            hold.release()
          })
          failures.push(() => hold.release())
          try {
            return send(given)
          } catch (error) {
            hold.release()
            throw error
          }
        })
      }
      const prepared = given
        ? link.dialect.instructions?.(method, given, {
            ask: (asked, more) => this.query(link, asked, more),
            store: this.host.sessionTree.store,
            log: (line) => this.host.log(`${this.tag} ${line}`),
          })
        : null
      if (!prepared) return send(given)
      return prepared.then(({ params: ready, remember }) => {
        afterwards.push(remember)
        return send(ready)
      })
    }
    const worktrees = this.host.worktrees
    if (
      !wantsWorktree ||
      !params ||
      !fields ||
      !worktrees ||
      !this.declared.has(EXTENSION.worktrees)
    ) {
      const policy =
        restrictedSpec ?? (method === 'thread/resume' || method === 'turn/start' ? restored : null)
      if (
        params &&
        policy &&
        (policy.rules !== undefined || policy.isolateUserSkills || policy.skillDirs)
      ) {
        const original = params
        return restrictedRules(
          policy,
          link.harness,
          link.dialect.clientToolsByDevice === true,
          (asked, more) => this.query(link, asked, more),
          link.facts.runtime,
        ).then(
          (snapshot) => {
            appliedRules = snapshot.fingerprint
            if (restored && restored.rulesFingerprint !== appliedRules) {
              for (const cleanup of failures) cleanup()
              throw new ProtocolError(
                -32602,
                'Restricted skills changed. Start a new restricted thread.',
              )
            }
            return proceed(
              method === 'turn/start'
                ? original
                : snapshot.apply(original, method === 'thread/resume'),
            )
          },
          (error) => {
            for (const cleanup of failures) cleanup()
            throw error
          },
        )
      }
      // 重新打开工作树已经删了的会话：先把目录建回来，引擎恢复会话要那个目录在
      if (method === 'thread/resume' && life && subject && life.waiting(subject))
        return life.reopen(subject).then(() => proceed(params))
      return proceed(params)
    }
    const ask = isObject(fields.litchWorktree) ? fields.litchWorktree : {}
    const cwd = typeof params.cwd === 'string' && params.cwd ? params.cwd : null
    if (!cwd) throw new ProtocolError(-32602, '要在新工作树里建会话得给 cwd')
    return worktrees
      .create({
        cwd,
        ...(isObject(ask.from) ? { from: worktreeFrom(ask.from) } : {}),
        ...(typeof ask.title === 'string' ? { title: ask.title } : {}),
      })
      .then(async (made): Promise<typeof HANDLED> => {
        afterwards.push((result) => {
          const thread = isObject(result) ? result.thread : null
          if (isObject(thread) && typeof thread.id === 'string') worktrees.own(made.id, thread.id)
        })
        failures.push(() => {
          void worktrees.abandon(made.id)
        })
        // 还没转出去就出错了（补开发者指令时、上游断了）：没人会认领这个工作树，删掉
        try {
          return await proceed({ ...params, cwd: worktreeCwd(made) })
        } catch (error) {
          void worktrees.abandon(made.id)
          throw error
        }
      })
  }

  /** 设备层自己向一个上游问一句，等它的应答 */
  private async query(
    link: UpstreamLink,
    method: string,
    params: unknown,
    timeoutMs = this.host.timing.probeTimeoutMs,
  ): Promise<unknown> {
    if (!link.available) throw this.unavailable(link, method)
    try {
      return await (link.dialect === NATIVE_CODEX_DIALECT
        ? readCodexHistory(method, params, timeoutMs, (remaining) =>
            link.request(method, params, remaining),
          )
        : link.request(method, params, timeoutMs))
    } catch (error) {
      // 上游明确回的错误原样带给客户端（和转发的请求一样，它那种“话”里意思不一样的才换）；
      // 等的时候它断开了的，照“不可用”报
      if (error instanceof UpstreamRpcError) {
        const { code, message, data } = error
        const replaced = link.dialect.rejection(link.harness, method, { code, message, data })
        throw replaced ? new UpstreamRpcError(replaced) : error
      }
      if (link.available) throw error
      throw this.unavailable(link, method)
    }
  }

  /**
   * 工作区、分区的方法由设备层处理。参数里提到的会话要是这台设备上真有的：
   * 索引里没有的先向各上游问一遍。
   */
  private async workspace(method: string, params: unknown): Promise<unknown> {
    const fields = isObject(params) ? params : {}
    const known = async (threadId: unknown): Promise<void> => {
      if (typeof threadId !== 'string' || !threadId) return
      if (this.host.index.lookup(threadId) === null) await this.locate(threadId)
    }
    if (method === 'thread/section/move') await known(fields.threadId)
    if (method === 'project/import' && Array.isArray(fields.threads))
      // 找不到的不在这里报：幂等键已经用过时照旧返回那个项目，没用过时由存储说“导入包含未知会话”
      await Promise.all(fields.threads.map((threadId) => known(threadId).catch(() => null)))
    return this.host.workspaces.call(method, params)
  }

  /**
   * `thread/metadata/update`：归属（projectId）和置顶（isPinned）记在设备层，其余字段（git 信息等）
   * 照旧交给会话所属的引擎。没有别的字段时不去动引擎，只向它要一份会话对象来答。
   */
  private async metadataUpdate(
    threadId: string,
    hint: string | null,
    params: unknown,
  ): Promise<unknown> {
    const fields = isObject(params) ? params : {}
    const { workspaces } = this.host
    // 写法照协议：不带或 null 是不改，空字符串是解除，别的是归到那个工作区
    const projectId =
      fields.projectId == null
        ? undefined
        : fields.projectId === ''
          ? null
          : requiredString(fields.projectId, 'projectId')
    if (projectId != null) workspaces.requireProject(projectId)
    const link = await this.owner(threadId, hint)
    const rest = Object.fromEntries(
      Object.entries(fields).filter(([key]) => !DEVICE_METADATA.has(key)),
    )
    const more = Object.keys(rest).some((key) => key !== 'threadId')
    const result = more
      ? await this.query(link, 'thread/metadata/update', rest)
      : await this.query(link, 'thread/read', { threadId, includeTurns: false })
    const thread = isObject(result) ? result.thread : null
    if (!isObject(thread) || thread.id !== threadId)
      throw new ProtocolError(-32603, `${link.harness} 没有给回这个会话`)
    // 上游认了这个会话，设备层才记
    this.host.index.see(
      { id: threadId, updatedAt: thread.updatedAt, ephemeral: thread.ephemeral },
      link.harness,
    )
    if (projectId !== undefined) workspaces.assign(threadId, projectId)
    if (typeof fields.isPinned === 'boolean') workspaces.pin(threadId, fields.isPinned)
    thread.harness = link.harness
    if (!this.declared.has(EXTENSION.threadCapabilities)) delete thread.litchCapabilities
    workspaces.decorate(threadId, thread)
    if (this.declared.has(EXTENSION.manager)) this.host.managers?.decorate(thread)
    if (this.declared.has(EXTENSION.sessionTree))
      this.host.sessionTree.decorate(thread, this.remoteChrome)
    if (this.declared.has(EXTENSION.backgroundTasks)) this.decorateBackground(thread)
    if (this.declared.has(EXTENSION.worktrees)) this.host.worktrees?.decorate(thread)
    return more ? result : { thread }
  }

  /** 不认识的会话向各上游问一遍再记下来（比如刚在命令行里开的） */
  private locate(threadId: string): Promise<string> {
    let probe = this.probes.get(threadId)
    if (!probe) {
      probe = this.ask(threadId).finally(() => this.probes.delete(threadId))
      this.probes.set(threadId, probe)
    }
    return probe.then((harness) => {
      if (harness) return harness
      const unavailable = [...this.links.values()]
        .filter((link) => !link.available && !link.parked)
        .map((link) => link.harness)
      throw new DeviceError(
        'unknownThread',
        unavailable.length
          ? `没有找到会话 ${threadId}（${unavailable.join('、')} 现在不可用，没有问到）`
          : `没有哪个 harness 认识会话 ${threadId}`,
        { threadId, unavailable },
      )
    })
  }

  private ask(threadId: string): Promise<string | null> {
    const ready = [...this.links.values()].filter((link) => link.available)
    return new Promise((resolve) => {
      let left = ready.length
      const miss = () => {
        if (--left === 0) resolve(null)
      }
      if (left === 0) resolve(null)
      for (const link of ready)
        link
          .request(
            'thread/read',
            { threadId, includeTurns: false },
            this.host.timing.probeTimeoutMs,
          )
          .then((result) => {
            const thread = isObject(result) ? result.thread : null
            if (!isObject(thread) || thread.id !== threadId) return miss()
            this.host.index.see(
              { id: threadId, updatedAt: thread.updatedAt, ephemeral: thread.ephemeral },
              link.harness,
            )
            resolve(link.harness)
          }, miss)
    })
  }

  private describe(link: UpstreamLink): HarnessInfo {
    const seen = link.facts.userAgent !== null || link.facts.runtime !== null
    let unavailable: HarnessUnavailable | null = link.available ? null : link.failure
    // 说明的两种语言版本是 deviceSettings 扩展的内容，只给声明过它的连接
    if (unavailable && !this.declared.has(EXTENSION.deviceSettings))
      unavailable = { kind: unavailable.kind, message: unavailable.message }
    const info = describeHarness(
      link.harness,
      seen ? link.facts : this.host.catalog.latest(link.harness),
      unavailable,
    )
    if (this.declared.has(EXTENSION.harnessRuntime)) {
      const cli = this.host.harnesses().find((source) => source.id === link.harness)?.managed?.cli
      if (cli) info.cli = { ...cli }
    }
    return info
  }

  /** 设备信息。会话编排开着才列 sessionTree：客户端按它决定带不带 litch_sessions、出不出派子会话的界面 */
  private deviceInfo(): DeviceInfo {
    const advertised = this.host.info
    const directWsEnabled = this.host.directWsInfo?.()?.enabled === true
    const hidden = new Set<string>()
    if (!this.remoteChrome) hidden.add(EXTENSION.remoteChrome)
    if (!this.deviceComputerUse) hidden.add(EXTENSION.deviceComputerUse)
    if (!this.declared.has(EXTENSION.directWs) || !directWsEnabled) hidden.add(EXTENSION.directWs)
    const baseExtensions = advertised.extensions.filter((name) => !hidden.has(name))
    if (this.localAdmin && this.declared.has(RESTRICTED_AUTHORIZER_EXTENSION))
      baseExtensions.push(RESTRICTED_AUTHORIZER_EXTENSION)
    if (
      directWsEnabled &&
      this.declared.has(EXTENSION.directWs) &&
      !baseExtensions.includes(EXTENSION.directWs)
    )
      baseExtensions.push(EXTENSION.directWs)
    const info = {
      ...advertised,
      extensions: baseExtensions,
      ...(this.deviceComputerUse && this.host.computerUse
        ? { computerUse: this.host.computerUse.status }
        : {}),
    }
    return this.host.sessionTreeOn()
      ? {
          ...info,
          extensions: [
            ...info.extensions,
            EXTENSION.sessionTree,
            EXTENSION.sessionQuestionIgnore,
            EXTENSION.sessionReportControl,
          ],
        }
      : info
  }

  private async runtimeInfo(): Promise<DeviceRuntimeInfo> {
    const harnesses: HarnessInfo[] = []
    for (const source of this.host.harnesses()) {
      const link = this.links.get(source.id)
      if (!link) continue
      const info = this.describe(link)
      if (this.declared.has(EXTENSION.manager) && link.harness === 'workbuddy' && link.available) {
        const runtime = await link
          .request(
            'runtime/info',
            { litchAssistantPermissionModes: true },
            this.host.timing.probeTimeoutMs,
          )
          .catch(() => null)
        if (isObject(runtime) && Array.isArray(runtime.permissionPresets)) {
          const modes = workbuddyAssistantModes(runtime)
          if (modes.length) {
            info.assistantPermissionModes = modes
            info.permissionPresets = runtime.permissionPresets
          }
        }
      }
      harnesses.push(info)
    }
    const service = this.host.service() ?? null
    const declared = this.declared.has(EXTENSION.deviceService)
    const device = describeDevice(this.deviceInfo(), service, declared)
    // 设备的时区属于 deviceTasks：声明了的连接才看得到（表单按它预览“下一次”）
    return {
      device: this.declared.has(EXTENSION.deviceTasks)
        ? { ...device, timezone: localTaskTimeZone() }
        : device,
      harnesses,
    }
  }

  /** 定时任务的方法。只给声明过 deviceTasks 的连接 */
  private tasks(method: string, params: unknown): unknown {
    const declared = this.declared.has(EXTENSION.deviceTasks)
    if (!this.host.tasks) {
      if (!declared)
        throw new DeviceError(
          'extensionRequired',
          `${method} 属于 ${EXTENSION.deviceTasks} 扩展，握手时在 capabilities.litchExtensions 里声明了它才能用`,
          { method, required: [EXTENSION.deviceTasks] },
        )
      throw new DeviceError('unsupported', `聚合面不支持 ${method}：这台设备上的定时任务不可用`, {
        method,
      })
    }
    return this.host.tasks.call(method, params, declared)
  }

  /** 给一个 harness 开一条上游连接。主进程说它没在跑的话先歇着，不去连 */
  private open(source: HarnessSource): UpstreamLink {
    const { timing } = this.host
    const link = new UpstreamLink({
      harness: source.id,
      connect: source.connect,
      // 对面是适配器的运行时还是原生的 codex：适配器主进程说了算，没有它管着的看启动配置
      dialect: dialectFor(source.managed ? source.managed.native : source.native),
      // 客户端声明的能力带给上游，包括它认识哪些扩展（原生 codex 不认识扩展键，握手时会摘掉）。
      // 设备进程自己执行的命名空间（litch_tasks、litch_sessions）也替这条连接声明上：适配器的入口挑执行方时挑得中它，
      // 调用落到这条连接上，设备进程在这里拦下（relay.mts）
      initializeParams: declareDeviceTools(
        this.initializeParams,
        this.host.deviceTools.namespaces(source.id),
        ['litch_browser', 'litch_computer', 'litch_machine'],
      ),
      retryMs: timing.retryMs,
      handshakeTimeoutMs: timing.handshakeTimeoutMs,
      frame: (from, frame, raw, request) => this.relay.upstream(from, frame, raw, request),
      status: (from) => this.status(from),
      dropped: (from, pending: ForwardedRequest[]) => this.relay.dropped(from, pending),
    })
    this.links.set(source.id, link)
    if (!source.managed || source.managed.state === 'running') link.start()
    else this.steer(link, source.managed)
    return link
  }

  /** 照主进程说的状态摆这条连接：起来了就去连，没在跑就歇着并照它给的原因报 */
  private steer(link: UpstreamLink, managed: ManagedHarness): void {
    if (managed.state === 'running') {
      link.resume()
      return
    }
    link.suspend({
      kind: managed.state,
      message: managed.text?.['zh-CN'] ?? '这个 harness 现在没有在运行',
      ...(managed.text ? { text: managed.text } : {}),
      ...(managed.repair ? { repair: managed.repair } : {}),
    })
  }

  /** 这台设备上的 harness 名单或者它们的状态变了（适配器主进程告诉设备进程的） */
  sync(): void {
    if (this.state !== 'initializing' && this.state !== 'ready') return
    for (const source of this.host.harnesses()) {
      const link = this.links.get(source.id)
      if (!link) this.open(source)
      else if (source.managed) this.steer(link, source.managed)
    }
  }

  /** 设置或者 SSH 入口的状况变了。只发给声明过 deviceSettings 的连接 */
  settingsChanged(params: DeviceSettingsChangedNotification): void {
    if (this.state !== 'ready' || !this.declared.has(EXTENSION.deviceSettings)) return
    if (this.optOut.has(DEVICE_SETTINGS_CHANGED)) return
    this.send(JSON.stringify({ method: DEVICE_SETTINGS_CHANGED, params }))
  }

  private readonly backgroundThreads = new Map<string, string>()

  /** 状态按当前连接声明生成；空集合也带工具可用性，旧会话不能被误认为已安装。 */
  private decorateBackground(thread: Record<string, unknown>): void {
    this.host.background.decorate(thread)
    if (!this.declared.has(EXTENSION.nativeBackgroundWake) || typeof thread.id !== 'string') return
    const harness =
      typeof thread.harness === 'string' ? thread.harness : this.host.index.lookup(thread.id)
    if (
      !harness ||
      !this.host
        .harnesses()
        .some((source) => source.id === harness && (source.managed?.native ?? source.native))
    )
      return
    const wake = this.host.nativeBackground
    if (!wake) return
    this.backgroundThreads.set(thread.id, harness)
    const facts = this.links.get(harness)?.facts ?? this.host.catalog.latest(harness)
    const version = typeof facts.runtime?.cliBuild === 'string' ? facts.runtime.cliBuild : null
    const base = isObject(thread.litchBackground)
      ? (thread.litchBackground as unknown as import('../../protocol/src/background-tasks.mjs').LitchBackground)
      : null
    thread.litchBackground = {
      ...(wake.decorateBackground(thread.id, base) ?? { tasks: [], wakesOnFinish: false }),
      nativeWake: {
        enabled: wake.enabled(harness),
        installed: wake.installed(thread.id),
        supported: supportsNativeBackground(version),
        version,
      },
    }
  }

  private refreshBackground(harness: string): void {
    for (const [threadId, owner] of this.backgroundThreads) {
      if (owner === harness)
        this.announce(
          BACKGROUND_TASKS_NOTIFICATION.changed,
          { threadId, tasks: [], wakesOnFinish: false },
          EXTENSION.backgroundTasks,
        )
    }
  }

  private managerChatDeclared(): boolean {
    return [EXTENSION.managerIssues, EXTENSION.managerIssueV2, EXTENSION.managerIssueChat].every(
      (extension) => this.declared.has(extension),
    )
  }
  private managerPayload(value: unknown, request?: unknown): unknown {
    const managerId =
      isObject(request) && typeof request.managerId === 'string' ? request.managerId : undefined
    const legacy = this.managerChatDeclared()
      ? value
      : projectLegacyManagerChat(value, this.host.managers, managerId)
    return projectManagerIssueV2Payload(
      projectExternalManagerPayload(
        managerResetProjection(legacy, this.declared.has(EXTENSION.managerResetTarget)),
        this.declared,
      ),
      this.declared,
    )
  }
  /** 握手时声明了这项扩展没有 */
  declares(extension: string): boolean {
    return this.declared.has(extension)
  }

  /** 握手已经完成、还没有断开 */
  get ready(): boolean {
    return this.state === 'ready'
  }

  /**
   * 设备层自己产生的通知（工作区、归属、分区变了）。握手完成之前的不发：
   * 客户端握手之后读到的就是最新的。extension 给了就只发给声明过它的连接。
   */
  announce(method: string, params: unknown, extension?: string): void {
    if (this.state !== 'ready') return
    if (extension !== undefined && !this.declared.has(extension)) return
    if (this.optOut.has(method)) return
    if (method === MANAGER_ISSUE_CHAT_NOTIFICATION.changed && !this.managerChatDeclared()) return
    if (method === EXTERNAL_NOTIFICATION.identityLoginChanged && !this.deviceAdmin) return
    if (
      !this.remoteChrome &&
      method === 'litch/thread/pending/changed' &&
      isObject(params) &&
      Array.isArray(params.litchPendingRequests)
    )
      params = {
        ...params,
        litchPendingRequests: params.litchPendingRequests.filter(
          (request) =>
            !isObject(request) ||
            typeof request.id !== 'string' ||
            !request.id.startsWith(REMOTE_CHROME_PENDING_PREFIX),
        ),
      }
    if (method.startsWith('litch/manager/')) params = this.managerPayload(params)
    if (
      method === BACKGROUND_TASKS_NOTIFICATION.changed &&
      this.declared.has(EXTENSION.nativeBackgroundWake) &&
      isObject(params) &&
      typeof params.threadId === 'string'
    ) {
      const thread: Record<string, unknown> = { id: params.threadId, litchBackground: params }
      this.decorateBackground(thread)
      if (isObject(thread.litchBackground)) params = { ...params, ...thread.litchBackground }
    }
    this.send(JSON.stringify({ method, params }))
    if (
      method === 'litch/harness/config/changed' &&
      isObject(params) &&
      typeof params.harness === 'string'
    )
      this.refreshBackground(params.harness)
  }

  /**
   * 设备进程自己建出来的会话（派出的子会话）：照引擎的样子发一条 thread/started，会话对象挂上 harness、
   * 设备层的归属，声明了 sessionTree 的再挂上 litchLineage。各条连接各自一份
   */
  threadStarted(harness: string, thread: Record<string, unknown>): void {
    if (
      this.state !== 'ready' ||
      this.optOut.has('thread/started') ||
      typeof thread.id !== 'string'
    )
      return
    const copy: Record<string, unknown> = { ...thread, harness }
    if (!this.declared.has(EXTENSION.threadCapabilities)) delete copy.litchCapabilities
    this.host.workspaces.decorate(thread.id, copy)
    if (this.declared.has(EXTENSION.sessionTree))
      this.host.sessionTree.decorate(copy, this.remoteChrome)
    if (this.declared.has(EXTENSION.backgroundTasks)) this.decorateBackground(copy)
    if (this.declared.has(EXTENSION.worktrees)) this.host.worktrees?.decorate(copy)
    this.send(JSON.stringify({ method: 'thread/started', params: { thread: copy } }))
  }

  /** 设备进程替模型归档、放回、跟着父会话归档的会话（session-archive.mts）：照标准通知告诉这条连接 */
  threadShelved(threadId: string, archived: boolean): void {
    const method = archived ? 'thread/archived' : 'thread/unarchived'
    if (this.state !== 'ready' || this.optOut.has(method)) return
    this.send(JSON.stringify({ method, params: { threadId } }))
  }

  /** 一个上游的状态变了：真的和上次报的不一样才通知客户端 */
  private status(link: UpstreamLink): void {
    if (!link.available && this.powerAvailable.delete(link.harness))
      this.host.powerLost?.(link.harness)
    if (link.available) {
      this.powerAvailable.add(link.harness)
      this.host.catalog.update(link.harness, link.facts)
      this.host.reachable(link.harness)
    }
    // 握手应答之前的变化不用通知，客户端从 runtime/info 里看到的就是最新的
    if (this.state !== 'ready') return
    const info = this.describe(link)
    const text = JSON.stringify(info)
    if (this.announced.get(link.harness) === text) return
    this.announced.set(link.harness, text)
    this.note(info, link.detail)
    this.refreshBackground(link.harness)
    if (this.optOut.has(HARNESS_STATUS_CHANGED)) return
    const params = { harness: link.harness, info }
    this.send(JSON.stringify({ method: HARNESS_STATUS_CHANGED, params }))
  }

  private async initialize(id: RpcId, params: unknown): Promise<typeof HANDLED> {
    if (this.state !== 'new') throw new ProtocolError(-32600, 'Already initialized')
    const fields = isObject(params) ? params : {}
    const capabilities = isObject(fields.capabilities) ? fields.capabilities : {}
    const declared = strings(capabilities[EXTENSIONS_CAPABILITY])
    if (REQUIRED_EXTENSIONS.some((name) => !declared.includes(name)))
      throw new DeviceError(
        'extensionRequired',
        `这是设备服务的聚合入口，要求客户端握手时在 capabilities.${EXTENSIONS_CAPABILITY} 里声明认识这些扩展：${REQUIRED_EXTENSIONS.join('、')}。只说标准 Codex 协议的客户端请连各个 harness 自己的入口`,
        { required: [...REQUIRED_EXTENSIONS], supported: [...this.deviceInfo().extensions] },
      )
    this.state = 'initializing'
    this.declared = new Set(declared)
    this.initializeParams = params
    this.remoteChrome = this.declared.has(EXTENSION.remoteChrome)
    this.deviceComputerUse = this.declared.has(EXTENSION.deviceComputerUse)
    this.clientToolNamespaces = clientToolNamespaces(params)
    this.chromeTargetRouting =
      this.remoteChrome &&
      this.clientToolNamespaces.has('litch_browser') &&
      isObject(capabilities.litchClientTools) &&
      capabilities.litchClientTools.chromeTargetRouting === 1
    this.computerTargetRouting =
      this.deviceComputerUse &&
      this.clientToolNamespaces.has('litch_computer') &&
      isObject(capabilities.litchClientTools) &&
      capabilities.litchClientTools.computerTargetRouting === 1
    this.desktop = this.clientToolNamespaces.size ? desktopOf(capabilities) : null
    // 退订名单在路由层生效：被退订的通知直接不转发
    this.optOut = new Set(strings(capabilities.optOutNotificationMethods))
    const { timing } = this.host
    for (const source of this.host.harnesses()) this.open(source)
    // 上游可以暂时连不上，握手不等它：到点没有结果的先报成不可用。
    // 正赶上设备层在从引擎导入现有的项目（第一次启用、某个 harness 刚连上）的话也等一等，
    // 这样客户端握手之后第一次读到的工作区就是全的；到点没完的，导入完了会有通知
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      Promise.all([...this.links.values()].map((link) => link.settled)).then(() =>
        this.host.importing(),
      ),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timing.settleMs)
      }),
    ])
    clearTimeout(timer)
    if (this.state !== 'initializing') return HANDLED
    const client = isObject(fields.clientInfo) ? fields.clientInfo : {}
    const result = {
      userAgent: codexUserAgent(
        typeof client.name === 'string' ? client.name : 'codex-app',
        typeof client.version === 'string' ? client.version : 'unknown',
        CODEX_PROTOCOL_VERSION,
        'codex-harness-adapter-device',
      ),
      codexHome: this.host.stateDir,
      platformFamily: platformFamily(),
      platformOs: platformOs(),
    }
    // 握手应答必须是客户端收到的第一帧：先发它，再放出这期间上游已经发来的通知
    this.deliver(JSON.stringify({ id, result }))
    // 名字和版本是客户端自己报的，原样进日志之前先转成一行
    this.host.log(`${this.tag} 握手完成：${JSON.stringify([client.name, client.version])}`)
    this.traced(id, null)
    this.host.trace?.('peer.ready', {
      conn: this.id.slice(0, 8),
      client: typeof client.name === 'string' ? client.name.slice(0, 100) : null,
      version: typeof client.version === 'string' ? client.version.slice(0, 100) : null,
      extensions: this.declared.size,
    })
    for (const link of this.links.values()) {
      const info = this.describe(link)
      this.announced.set(link.harness, JSON.stringify(info))
      this.note(info, link.detail)
    }
    const held = this.gate ?? []
    this.gate = null
    this.state = 'ready'
    this.host.clientTools.join(this)
    for (const text of held) this.deliver(text)
    if (this.host.external)
      this.announce(EXTERNAL_NOTIFICATION.accessChanged, {}, EXTERNAL_SOURCES_EXTENSION)
    // 有客户端连着了：没人连着时攒下的唤醒现在可以做了
    this.host.sessionTree.clientJoined()
    return HANDLED
  }
}
