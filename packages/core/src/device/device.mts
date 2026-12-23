import {
  AGY_ACCOUNT_HANDOVER,
  type AgyAccountHandover,
  agyAccountOf,
} from '../../../protocol/src/agy-accounts.mjs'
import { clientToolFailure } from '../../../protocol/src/client-tools.mjs'
import { sessionClientTools } from '../../../protocol/src/client-tools-session.mjs'
import {
  deviceMachineEnabled,
  deviceToolSwitches,
} from '../../../protocol/src/client-tools-settings.mjs'
import type {
  DeviceSettingsReadResponse,
  DeviceSettingsSnapshot,
} from '../../../protocol/src/device-settings.mjs'
import { DINGTALK_EXTENSION } from '../../../protocol/src/dingtalk.mjs'
import {
  isMachinePhoneAnswer,
  MACHINE_APPROVAL_METHOD as MACHINE,
  MACHINE_APPROVAL_CONTROLS,
  MACHINE_APPROVAL_SIGNING,
  MACHINE_APPROVALS,
  MACHINE_APPROVAL_NOTIFICATION as MACHINE_NOTICE,
  MACHINE_TASK_PREFIX,
  type MachineApprovalCard,
  type MachineApprovalKey,
  type MachinePhoneAnswer,
  type MachinePhoneReceipt,
} from '../../../protocol/src/machine-approvals.mjs'
import {
  MODEL_RANKING,
  MODEL_RANKING_ENABLED,
  type ModelRankingSnapshot,
} from '../../../protocol/src/model-ranking.mjs'
import { PATH_PICKER_EXTENSION } from '../../../protocol/src/path-picker.mjs'
import {
  REMOTE_CHROME_APPROVAL,
  REMOTE_CHROME_CHANGED,
  REMOTE_CHROME_STATUS,
  type RemoteChromeStatus,
} from '../../../protocol/src/remote-chrome.mjs'
import {
  type ThreadCapabilities,
  threadCapabilities,
} from '../../../protocol/src/thread-capabilities.mjs'
import {
  THREAD_READ_BATCH,
  THREAD_READ_STATE,
  type ThreadReadState,
} from '../../../protocol/src/thread-read-state.mjs'
import {
  MANAGER_TIMED_APPROVALS_EXTENSION,
  TIMED_APPROVALS_EXTENSION,
  type TimedApproval,
} from '../../../protocol/src/timed-approvals.mjs'
import {
  normalizeUiLanguage,
  UI_LANGUAGE_FIELD,
  type UiLanguage,
  type UiLanguageSelection,
  withToolSummaryLanguage,
} from '../../../protocol/src/tool-summary-language.mjs'
import { assertArchiveChildrenStopped } from '../archive.mjs'
import type { TitleSearchResult } from '../search/model.mjs'
import { matchTitles } from '../search/titles.mjs'
import { createAcpAuth } from './acp-auth.mjs'
import { createDingTalkDevice, type DingTalkDevice } from './dingtalk.mjs'
import { abilitiesOf } from './harness.mjs'
import { createProjectPermissions, type ProjectPermissions } from './project-permissions.mjs'
import type { SavedToolSwitches, ToolSwitchChange } from './remote.mjs'
import { createTimedApprovals, type TimedApprovalsStore } from './timed-approvals.mjs'
import { migrateToolSettings, toolSettingEdits } from './tool-settings.mjs'
// 一台设备：一条连接，加上连上之后要做的事。
// 对面有两种：
// - 一个普通的 Codex 服务（原生 codex，或适配器的一个入口）：单 harness 模式，这是基础层；
// - 设备服务的聚合面，一条连接里有多个 harness：完整模式，在基础层上多了 harness 这个维度——
//   每个会话记着自己属于哪个 harness；不带会话标识的请求要指明发给哪个；某个 harness 可以单独不可用、
//   单独恢复，恢复之后它的会话列表要补取、它上面打开着的会话要重新订阅。
// 握手之后问 runtime/info 来认。对面没声明的扩展连参数都不带。
// 数据流的纪律：通知按白名单路由；连接健康时通知是唯一的数据来源；
// 只在刚连上、重连之后、手动刷新这三个时机做全量对账。

import type {
  ClientToolCallResponse,
  ClientToolsDesktopInfo,
} from '../../../protocol/src/client-tools.mjs'
import { CONFIG_NAMESPACE } from '../../../protocol/src/client-tools-config.mjs'
import type { MachineSpecContext } from '../../../protocol/src/client-tools-machine.mjs'
import { clientToolSpecs } from '../../../protocol/src/client-tools-specs.mjs'
import { DEVICE_AUTOSTART_EXTENSION } from '../../../protocol/src/device-autostart.mjs'
import {
  DEVICE_POWER_CHANGED,
  type DevicePowerStatus,
} from '../../../protocol/src/device-power.mjs'
import { EXTERNAL_SOURCES_EXTENSION } from '../../../protocol/src/external-sources.mjs'
import { FEISHU_EXTENSION } from '../../../protocol/src/feishu.mjs'
import { HARNESS_CONFIG_NOTIFICATION } from '../../../protocol/src/harness-config.mjs'
import {
  CLIENT_TOOL_NAMESPACE,
  type ClientInfo,
  DEVICE_SETTINGS_CHANGED,
  type DeviceRuntimeInfo,
  type DeviceSettingsChangedNotification,
  EXTENSION,
  isUnknownMethodError,
  type LitchBackground,
  type Model,
  type ModelListResponse,
  PINNED_SECTION_ID,
  type Project,
  type ProjectListResponse,
  type RuntimeInfoResponse,
  SESSION_TREE_METHOD,
  type ServerNotificationMethod,
  type ServerNotifications,
  type SessionTreeThreadFields,
  type Thread,
  type ThreadListSkippedHarness,
  type ThreadSectionListResponse,
  type ThreadTurnsListResponse,
  type Turn,
} from '../../../protocol/src/index.mjs'
import type { ManagerThreadFields } from '../../../protocol/src/manager.mjs'
import { REVIEWS_EXTENSION } from '../../../protocol/src/reviews.mjs'
import { taskCardsSettingKey } from '../../../protocol/src/session-tree.mjs'
import type { ThreadWorktree, WorktreeFrom } from '../../../protocol/src/worktrees.mjs'
import { ChannelError, type Clock, type SidebarOp } from '../channel/protocol.mjs'
import type { HostSink } from '../channel/server.mjs'
import { createLink, type LinkState } from '../connection/link.mjs'
import { RpcError } from '../connection/rpc.mjs'
import type { TransportOpener } from '../connection/transport.mjs'
import {
  MACHINE_DISABLED,
  type MachineDeviceLink,
  type MachineSessionAsk,
} from '../machine-wiring.mjs'
import type {
  ComposeOptions,
  ConnectFailureView,
  ConnectGuide,
  ConnectionState,
  DeviceView,
  HarnessAbilities,
  HarnessId,
  HarnessSwitches,
  HarnessView,
  OutgoingMessage,
  RemoteTarget,
  SectionView,
  SessionDefaults,
  SessionPeek,
  SessionSettings,
  SessionSummary,
  SidebarView,
  ToolSwitches,
  WireColor,
  WorkspaceView,
} from '../model.mjs'
import type { ToolAnswer, ToolInvocation } from '../model-client-tools.mjs'
import type { GoalChange } from '../model-goal.mjs'
import type { MachineAccessView } from '../model-machine.mjs'
import type {
  DiagnosticsView,
  HarnessRestartResult,
  LogSource,
  LogTailView,
  SettingEditView,
  SettingsWriteResult,
  SshConfigView,
} from '../model-manage.mjs'
import type {
  DeviceServiceView,
  ServiceRestartSession,
  ServiceUpgradeReport,
  ServiceUpgradeView,
} from '../model-service.mjs'
import type {
  AgentThreadView,
  LineageKind,
  OfferChoice,
  ProposalOverrides,
  SandboxLevel,
} from '../model-tree.mjs'
import { describeText, phrase, sameText, type Text } from '../phrase.mjs'
import { outgoing } from '../projection/outgoing.mjs'
import { peekOf } from '../projection/peek.mjs'
import type { RequestChoice } from '../projection/requests.mjs'
import { projectService, projectUpgrade } from '../projection/service.mjs'
import {
  isAgentThread,
  parentOf,
  projectSummary,
  projectTurn,
  threadTitle,
} from '../projection/session.mjs'
import { composeOptions, projectDefaults } from '../projection/settings.mjs'
import type { SkillCatalog } from '../projection/skills.mjs'
import { pathTwin, samePath } from '../text/paths.mjs'
import type { ToolHub } from '../tool-hub.mjs'
import { type CoreTrace, traceError, traceWith } from '../trace.mjs'
import { type AccountLimits, createAccountLimits } from './account-limits.mjs'
import { createAgentThreads } from './agents.mjs'
import { type Approvals, createApprovals } from './approvals.mjs'
import { collectThreads, type Listing, mergeListing } from './catalog.mjs'
import { type CodexThreadNotesStore, createDirectInstructions } from './codex-instructions.mjs'
import { createComposeAids } from './compose.mjs'
import { createDiffs, type Diffs } from './diffs.mjs'
import { createExec } from './exec.mjs'
import { createExternalDevice, type ExternalDevice } from './external.mjs'
import { channelFailure, lacksMethod, listNames } from './faults.mjs'
import { createFeishuDevice, type FeishuDevice } from './feishu.mjs'
import { createFiles, type Files } from './files.mjs'
import {
  codexHarness,
  type HarnessTerms,
  harnessFromInfo,
  harnessFromRuntimeInfo,
  isDeviceRuntime,
  stampedHarness,
  termsOf,
} from './harness.mjs'
import {
  type AuthForwardPlatform,
  createHarnessConfig,
  type HarnessConfig,
} from './harness-config.mjs'
import { lacksPaging } from './history.mjs'
import { createInstall, type Install } from './install.mjs'
import { createLiveSessions } from './live.mjs'
import type { MachineFacts } from './machine/types.mjs'
import { createManagement } from './manage.mjs'
import { createManagers, type Managers } from './manager.mjs'
import {
  MENTION_READ_MS,
  type MentionHost,
  mentionsSessions,
  readsSessions,
  withMentionRefs,
} from './mentions.mjs'
import { createOrganizer, looseDirectories, type Organizer } from './organize.mjs'
import { createPairing, type Pairing, type PairingPlatform } from './pairing.mjs'
import { createPathPicker } from './path-picker.mjs'
import { createPeekCache } from './peek-cache.mjs'
import type { RemoteUpgradePlatform } from './remote.mjs'
import {
  createServiceRestarter,
  type RestartMode,
  type ServiceStopper,
} from './service-restart.mjs'
import { createServiceUpgrader, type UpgradeMode } from './service-upgrade.mjs'
import type { SnapshotStore } from './snapshot.mjs'
import { createSuggestions, type Suggestions } from './suggestions.mjs'
import { createTasks, type Tasks } from './tasks.mjs'
import type { TerminalNotesStore } from './terminal-launch.mjs'
import { createTerminals, type Terminals } from './terminals.mjs'
import {
  type ConfigCallInput,
  clientAskOptions,
  createToolCalls,
  type MachineCallInput,
  type ToolAskPlace,
  type ToolCallsHost,
} from './tool-calls.mjs'
import type { ViewStore } from './view-store.mjs'
import { projectWorkspaces, resolveWorkspace } from './workspaces.mjs'
import { createWorktrees, type Worktrees } from './worktrees.mjs'

export type { DeviceSnapshot, SnapshotStore } from './snapshot.mjs'

export interface DeviceConfig {
  id: string
  name: Text
  /** 给人看的主机标识 */
  host: string
  kind: 'local' | 'ssh'
  /** 远程设备的连接配置，只用来显示和编辑；真正怎么连在 open 里 */
  target: RemoteTarget | null
  wire: WireColor
  open: TransportOpener
  /**
   * 本机设备：最近一次打开传输时，对“在跑的设备服务和应用自带的是不是同一版”做了什么（外壳给的，
   * 形状见 model-service.mts 的 ServiceUpgradeReport）。每次连上之后核心来取一次，放进设备的显示数据里。
   * 不给，或者返回 null，就是没有这回事：远程设备、另外指定了入口的本机
   */
  upgrade?: () => ServiceUpgradeReport | null
  /**
   * 请这台设备上的服务停下（重启设备服务的第一步，service-restart.mts）。外壳给的：本机执行自带的 device-stop，
   * 远程经 ssh 执行那台机器上的。不给就没有“重启设备服务”：另外指定了入口的本机、外壳没有这项能力的远程设备
   */
  stopService?: ServiceStopper
}

export interface DeviceHooks {
  /** 设备的显示数据变了 */
  device(view: DeviceView): void
  /** 侧栏整体换了一份：全量对账之后，或工作区变了之后 */
  sidebar(view: SidebarView): void
  sidebarOps(ops: SidebarOp[]): void
}

export interface DeviceOptions {
  clock: Clock
  clientInfo: ClientInfo
  hooks: DeviceHooks
  snapshot?: SnapshotStore
  /** 终端的两样记在这台电脑上的东西（改过的名字、留在设备上不看的）存在哪。不给就不记 */
  terminalNotes?: TerminalNotesStore
  /** 直连原生 codex 时，哪些会话带了哪几个命名空间的规则，记在这台电脑上的哪（codex-instructions.mts）。不给就只记在内存里 */
  codexThreads?: CodexThreadNotesStore
  /** 会话视图存在这台电脑上的哪（view-store.mts）：打开时先摆出来。不给就不存 */
  views?: ViewStore
  pendingInputs?: import('./pending-inputs.mjs').PendingInputStore
  /** 通往主进程的客户端工具那一头（tool-hub.mts）。不给就是这台桌面什么都执行不了 */
  tools?: ToolHub
  /**
   * 升级前保存在桌面的工具开关。
   * 旧桌面本地值只用于一次性迁移，迁移后删除；日常读写全部走设备设置。
   */
  legacyToolSwitches?(): SavedToolSwitches | undefined
  clearLegacyToolSwitches?(): void
  /** litch_machine：远程设备上的会话操作这台电脑。只有远程设备、核心有执行器时给 */
  machine?: DeviceMachine
  deferredTools?: NonNullable<ToolCallsHost['deferredAccess']> & {
    verify(answer: unknown): Promise<boolean>
    stop(key: MachineApprovalKey): void
    disconnect(): void
  }
  /** 扫码绑定手机要碰 ssh、文件、端口的那几样（外壳给）。不给就出不了码，已绑定的手机照样能看、能撤 */
  pairing?: PairingPlatform
  /** harness 登录的回调要经 ssh 转到远程设备时用（外壳给）。不给就转不了，界面照实说 */
  forward?: AuthForwardPlatform
  /**
   * litch_config：本机 harness 里跑的 litch config 经设备进程交过来的调用（核心的执行器，config/executor.mts）。
   * 只有本机设备给：握手时声明这个命名空间，但不放进建会话的 dynamicTools
   */
  config?(input: ConfigCallInput): Promise<ClientToolCallResponse>
  /** 握手时报的这台桌面端（本机设备声明 litch_config 时用；远程设备的在 machine.desktop 里） */
  desktop?: ClientToolsDesktopInfo
  /**
   * 远程设备服务的一键升级（service-upgrade.mts）：应用的版本，和外壳在那台机器上动手的那份能力。
   * 只有远程设备给；platform 是 null（手机端）时只显示“比应用旧”
   */
  remoteUpgrade?: { version: string; platform: RemoteUpgradePlatform | null }
  /** 界面当前生效语言（桌面与手机外壳注入，用于按需附带 litchUiLanguage）。 */
  uiLanguage?(): UiLanguage | null
  log?(line: string): void
  /** 摘要：对这台设备的请求、它发来的请求、连接状态的变化。每条都添上设备的标识 */
  trace?: CoreTrace
}

/** 一台远程设备上 litch_machine 的那几样，由核心给（machine-wiring.mts 的接线） */
export interface DeviceMachine {
  /** 设备设置页上“操作这台电脑”一项的现值 */
  view(): MachineAccessView
  /** 握手时报给对面的这台桌面端；system 是建会话时写进说明的 */
  desktop: ClientToolsDesktopInfo & { system: string }
  projectTimedGrant?(grant: TimedApproval): TimedApproval | null
  /** 一次调用。session：放进会话对话里的卡片，找不到会话是 null */
  call(input: MachineCallInput, session: MachineSessionAsk | null): Promise<ClientToolCallResponse>
  turnEnded(threadId: string, turnId: string): void
  /** 连上了、断开了（断开太久执行器会结束这台设备发起的进程） */
  presence(online: boolean): void
  verifyDeferred?(answer: unknown): Promise<boolean>
  stopDeferred?(key: MachineApprovalKey): void
  disabled?(): void
}

export { DEFAULT_TOOL_SWITCHES } from './remote.mjs'

/** 建会话时、调用时按开关管的两个命名空间，各对应开关里的哪一项 */
const SWITCHED: Record<string, 'browser' | 'computer'> = {
  [CLIENT_TOOL_NAMESPACE.browser]: 'browser',
  [CLIENT_TOOL_NAMESPACE.computer]: 'computer',
}

/** 给执行器的 ssh 目标：别名原样；主机写成 user@host，带端口时用 ssh 认的 ssh://user@host:端口 */
const sshTarget = (target: RemoteTarget | null): string | null => {
  if (!target) return null
  if (target.kind === 'alias') return target.alias
  const at = target.user ? `${target.user}@${target.host}` : target.host
  return target.port ? `ssh://${at}:${target.port}` : at
}

export interface Device {
  searchTitles(query: string, limit?: number, untitled?: string): TitleSearchResult
  readonly view: DeviceView
  readonly sidebar: SidebarView
  readonly online: boolean
  start(): void
  stop(): void
  setConnectionPaused(paused: boolean): void
  /** 立刻重连。连着的时候是丢掉现在这条连接、从头再连一次 */
  retry(): void
  /** 只读忙闲；旧服务未声明能力时为 null，不猜为空闲。 */
  serviceActivity(): Promise<import('../model-service.mjs').ServiceBusyView[] | null>
  /** 远程升级、重试与取消等待。做不了的抛 ChannelError。 */
  upgradeService(mode: UpgradeMode): void
  /** 重启设备服务：先空闲时停、确认过之后直接停、收起结果。做不了的抛 ChannelError */
  restartService(mode: RestartMode): void
  /** 现在重启会打断的会话（在跑回合的、停下来等人的、有后台任务在跑的） */
  restartSessions(): ServiceRestartSession[]
  /** 改显示名、线色。怎么连不在这里改：那要换一条连接，由核心重建这台设备 */
  update(patch: { name?: Text; wire?: WireColor }): void
  setToolSwitches(change: ToolSwitchChange): Promise<void>
  machineEnabled(): boolean
  /** 手动刷新：重新做一次全量对账 */
  refresh(): Promise<void>
  /** 打开一个会话：载入并订阅它。先给快照，之后给增量；返回关闭函数 */
  openSession(sessionId: string, sink: HostSink): () => void
  /**
   * 建一个会话并发出第一条消息，返回会话标识。
   * harness：完整模式下建在哪个 harness 上，不给就用第一个可用的；单 harness 模式下不看它。
   * workspaceId：建在哪个工作区里。对面有工作区这组方法时随请求带过去，会话从一开始就归在那里
   * （不带的话只能按工作目录去认，工作目录在两个工作区里都算得上时会认错）
   */
  create(
    cwd: string | null,
    message: OutgoingMessage,
    settings: Partial<SessionSettings>,
    harness?: HarnessId,
    workspaceId?: string,
    /** message 的文字是持续目标：建好后设下目标，不发消息（live.mts 的 create） */
    asGoal?: boolean,
    /** 在新工作树里建（worktrees 扩展） */
    worktree?: { from?: WorktreeFrom },
    account?: string,
  ): Promise<string>
  /** 整理侧栏：工作区的增删改和排序、把会话移到别的工作区、置顶 */
  readonly organize: Organizer
  /** 加工作区时可以直接挑的目录：还没归进任何工作区的会话的工作目录，最近用过的在前 */
  rootCandidates(): string[]
  configure(sessionId: string, settings: Partial<SessionSettings>): Promise<void>
  /** 执行计划：退出计划模式，并以 text 这句话发起一个回合 */
  implementPlan(sessionId: string, text: string): Promise<void>
  ignoreQuestions(sessionId: string, sourceIds: string[]): Promise<void>
  rename(sessionId: string, title: string): Promise<void>
  /** 归档：从列表里收起来，内容还在设备上 */
  archive(sessionId: string): Promise<void>
  /** 把归档了的会话放回列表里 */
  unarchive(sessionId: string): Promise<void>
  /** 删除：设备上的会话记录一起删掉 */
  remove(sessionId: string): Promise<void>
  /** 去取已归档的会话。取到之后放在侧栏的数据里，之后跟着变 */
  loadArchived(): Promise<void>
  /**
   * 发消息时能选的模型和权限预设。一次连接只问一遍；
   * 完整模式下每个 harness 各问一遍、各记各的，harness 说要哪一份，不给就是第一个可用的
   */
  composeOptions(harness?: HarnessId, sessionId?: string, account?: string): Promise<ComposeOptions>
  /**
   * 在这个 harness 上不带设置新建会话（在 cwd 下）时对面会用的模型、强度、权限档。不记着，每次现问：
   * 别处改了配置、dsh 在别的会话里选了模型，都会让它变
   */
  newSessionDefaults(
    harness: HarnessId | undefined,
    cwd: string | null,
    account?: string,
  ): Promise<SessionDefaults>
  /** 这个 harness 在 cwd 这个工作目录下能用的技能。它带不了技能、对面不认识这个方法时抛 unsupported */
  skills(harness: HarnessId | undefined, cwd: string | null): Promise<SkillCatalog>
  /** now：有回合在进行时直接插进去，插不进去就照常排队 */
  send(
    sessionId: string,
    message: OutgoingMessage,
    now?: boolean,
    pending?: 'include' | 'only',
  ): Promise<void>
  resumeQueue(sessionId: string, messageId?: string): Promise<void>
  steer(sessionId: string, messageId: string): Promise<void>
  interrupt(sessionId: string): Promise<void>
  loadOlder(sessionId: string): Promise<void>
  recover(sessionId: string, turnId: string, text?: string): Promise<void>
  /** 停掉会话的一个后台命令（session.stopBackground） */
  stopBackground(sessionId: string, taskId: string, itemId: string | null): Promise<void>
  unqueue(sessionId: string, messageId: string): void
  timedRequestThread: import('./live.mjs').LiveSessions['timedRequestThread']
  respond(sessionId: string, requestId: string, choice: RequestChoice): void
  /** itemId：切在这个回合里插进去的那条用户消息之前（界面里的条目标识） */
  fork(sessionId: string, turnId: string, itemId?: string): Promise<string>
  /** 侧聊：临时分出一个会话（live.mts 的 sideChat） */
  sideChat(sessionId: string): Promise<string>
  rollback(sessionId: string, turnId: string, itemId?: string): Promise<void>
  compact(sessionId: string, thenConfigure?: Partial<SessionSettings>): Promise<void>
  /** 设、改、清持续目标（live.mts 的 setGoal、clearGoal） */
  setGoal(sessionId: string, change: GoalChange): Promise<void>
  clearGoal(sessionId: string): Promise<void>
  markRead(sessionId: string): void
  /**
   * 会话眼下的情况，系统通知的正文用：开着的从核心自己的视图取，没开的向对面要最近一个回合。
   * 设备没连着、要不到时抛错（界面退回到不带内容的那句）
   */
  peek(sessionId: string, turnId?: string): Promise<SessionPeek>
  /**
   * 订阅这台设备的管理数据（设置的结构和现在的值）。先给快照，之后给增量；返回退订函数。
   * 对面没有设置接口时抛 unsupported；设备还没连上时订阅照样成立，连上之后才有快照
   */
  openManage(sink: HostSink): () => void
  /** 执行设备上的等级配置，读写后更新管理订阅。 */
  modelRanking(action: 'read' | 'write' | 'reset', params?: unknown): Promise<ModelRankingSnapshot>
  /** 改设置。全有或全无；别处先改过了以 conflict 结束，什么都没写 */
  writeSettings(
    expectedVersion: number,
    edits: readonly SettingEditView[],
  ): Promise<SettingsWriteResult>
  /** 重启一个 harness。它有回合在跑、又没说照做（force）时以 busy 结束 */
  restartHarness(
    harness: HarnessId,
    force: boolean,
    repair?: 'codexControlPermissions',
  ): Promise<HarnessRestartResult>
  runDiagnostics(harness?: HarnessId): Promise<DiagnosticsView>
  readLogs(source: LogSource, harness?: HarnessId, maxBytes?: number): Promise<LogTailView>
  readSshConfig(): Promise<SshConfigView>
  /** 这台设备上的终端会话：订阅、开、写、关都经它（terminals.mts） */
  readonly terminals: Terminals
  /** 这台设备上的文件：列目录、读文件、找文件（files.mts） */
  readonly files: Files
  readonly pathPicker: ReturnType<typeof createPathPicker>
  /** 这台设备上的差异：没提交的改动、暂存和还原（diffs.mts） */
  readonly diffs: Diffs
  /** 这台设备上的定时任务：订阅、建、改、删、立即运行、运行记录（tasks.mts） */
  readonly tasks: Tasks
  readonly external: ExternalDevice
  readonly feishu: FeishuDevice
  readonly dingtalk: DingTalkDevice
  /** 设备上的普通待处理建议。 */
  readonly suggestions: Suggestions
  /** 设备上的经理列表与按需订阅的看板。 */
  readonly projectPermissions: ProjectPermissions
  /** 限时授权：会话所在设备上生效的名单（timed-approvals.mts） */
  readonly timedApprovals: TimedApprovalsStore
  readonly managers: Managers
  /** 这台设备上的扫码绑定手机：出码、确认、已绑定的手机（pairing.mts） */
  readonly pairing: Pairing
  /** 这台设备上的手机批准：桌面端挂登录卡片、转回手机的答复，手机取和答（approvals.mts） */
  readonly approvals: Approvals
  machineApprovalAvailable(): boolean
  machineApprovalSigningAvailable(): boolean
  machineApprovalControlsAvailable(): boolean
  answerMachineApproval(answer: MachinePhoneAnswer): Promise<MachinePhoneReceipt>
  openMachineApprovals(sink: HostSink): () => void
  /** 这台设备上给 harness 安装：版本、安装任务（install.mts） */
  readonly install: Install
  /** 这台设备上设备层建的工作树：列表、分支、删、恢复（worktrees.mts） */
  readonly worktrees: Worktrees
  /** 这台设备上各 harness 的详情设置：配置项、账号与 provider、MCP、指令文件（harness-config.mts） */
  readonly acpAuth: ReturnType<typeof createAcpAuth>
  agyAccountQuota(
    accountId: string,
  ): Promise<import('../../../protocol/src/codex.mjs').GetAccountRateLimitsResponse>
  agyAccountHandover(request: AgyAccountHandover): Promise<string>
  readonly harnessConfig: HarnessConfig
  /** 这台设备上各 harness 的账号额度（account-limits.mts） */
  readonly accountLimits: AccountLimits
  /** litch_machine 把这台设备当作一台能操作的机器时用的：它的连接 */
  readonly machineLink: MachineDeviceLink
  /** 现查这台设备的情况（主机名、系统、用户、主目录、shell），缓存一会儿。没连着时抛错 */
  machineFacts(): Promise<MachineFacts>
  /** litch_machine 的开关关掉了：进行中的调用都回失败，挂着的卡片撤掉 */
  stopMachine(response: ClientToolCallResponse): void
  /** 会话树：在 parentId 下面派一个 Litch 子会话，返回它的标识。设备没有会话树时抛 unsupported */
  spawn(request: SpawnRequest): Promise<string>
  /** 会话树：把子会话脱离成独立会话 */
  detach(sessionId: string): Promise<void>
  setReportParent(sessionId: string, reportParent: boolean): Promise<void>
  /** 只读预检提案的实际启动目录，供卡片的工作树开关使用。 */
  checkProposalWorktree(
    sessionId: string,
    proposalId: string,
    cwd?: string,
  ): Promise<{ available: boolean }>
  /** 会话树：提案上点了“开始”（overrides 是“改了再开始”改过的那几项），返回起出来的子会话 */
  acceptProposal(
    sessionId: string,
    proposalId: string,
    overrides?: ProposalOverrides,
  ): Promise<string>
  /** 会话树：提案上点了“不要” */
  dismissProposal(sessionId: string, proposalId: string): Promise<void>
  /** 用户在 offer 卡上选了“新会话”（session）或“在这里做”（here） */
  /** worktree：选新会话时卡上的工作树开关 */
  answerProposal(
    sessionId: string,
    proposalId: string,
    choice: OfferChoice,
    worktree?: boolean,
  ): Promise<void>
  /** 普通提案卡上的“在这里做”：“在这里做：标题”加任务当用户的话进输入队列（在跑就排到回合后，同 Claude 桌面端） */
  hereProposal(sessionId: string, proposalId: string, lead?: string): Promise<void>
  /** 排着的子会话回报上点了“立即处理” */
  deliverQueuedNotes(sessionId: string): Promise<'steered' | 'woken' | 'none'>
  /** 这个会话下面引擎自己的子代理线程（直接的子女） */
  agents(sessionId: string): Promise<AgentThreadView[]>
}

/** 用户在界面上派子会话时选的（channel 上 session.spawn 的参数去掉设备） */
export interface SpawnRequest {
  litchAgyAccountId?: string | undefined
  parentId: string
  harness?: string
  /** 经理根手动 fresh 传 '' 表示本次目标默认；未传（undefined）则继承。 */
  model?: string
  /** 经理根手动 fresh 传 '' 表示本次目标默认；未传（undefined）则继承。 */
  effort?: string
  /** 手动派出已锁定父会话项目，显式传入会被拒绝；仅保留签名兼容旧调用方。 */
  workspaceId?: string
  /** 手动派出已锁定父会话目录，显式传入会被拒绝；仅保留签名兼容旧调用方。 */
  cwd?: string
  kind: LineageKind
  title: string
  prompt: string
  /** 任务之前的背景（全新开始时才用；带上下文的不用）。空的不带 */
  background?: string
  wakeParent: boolean
  permission?: string
  sandbox?: SandboxLevel
  /** 要不要自己的工作树。不给照设备的缺省（经理取 dispatch.worktree，普通父会话在设备层工作树里就开新的） */
  worktree?: boolean
}

/** 沙箱档配的审批策略（和内置的三档权限预设一样：完全访问不问，别的按需问） */
const sandboxParams = (sandbox: SandboxLevel | undefined) => (sandbox ? { sandbox } : {})

// —— litch_machine：现查一台设备的情况（08 号 2.4 的 machines、说明开头那两句） ——

/** 一行一项：主机名、内核、架构、用户、主目录、shell、macOS 的版本号（别的系统是空行） */
const FACTS_SCRIPT = [
  'hostname 2>/dev/null || uname -n',
  'uname -s',
  'uname -m',
  'id -un 2>/dev/null || whoami',
  'printf "%s\\n" "$HOME"',
  'printf "%s\\n" "${SHELL:-}"',
  'sw_vers -productVersion 2>/dev/null || echo',
].join('\n')
const FACTS_TIMEOUT_MS = 5000
/** 查到的记多久 */
const FACTS_TTL_MS = 60_000

/** 给人看的主机标识里去掉用户名，剩下的当主机名 */
const hostOf = (label: string): string => label.slice(label.lastIndexOf('@') + 1)

/** 握手时知道的系统（macos、linux、windows）换成给模型看的写法 */
const osName = (os: string | null): string =>
  os === 'macos' ? 'macOS' : os === 'linux' ? 'Linux' : os === 'windows' ? 'Windows' : (os ?? '')

/** 比如 macOS 26.5 arm64、Linux x86_64 */
const systemOf = (kernel: string, release: string, arch: string): string => {
  if (!kernel) return ''
  const base = kernel === 'Darwin' ? `macOS${release ? ` ${release}` : ''}` : kernel
  return arch ? `${base} ${arch}` : base
}

const PAGE = 100
/** 翻页的上限。对面的游标出问题时不至于一直翻下去 */
const MAX_PAGES = 500
const IDENTIFY_RETRY_MS = 1000
const IDENTIFY_RETRY_MAX_MS = 30_000
/**
 * 设备服务声明了报自己的来历、这次却没给时，隔多久再问、最多再问几次。
 * 第 n 次等 n 个这么久：加起来十来秒，够设备进程从主进程那里拿到第一条状态
 */
const SERVICE_ASK_MS = 1000
const SERVICE_ASKS = 4
/** 子代理的会话状态说不在跑了、记着的回合还在跑：等这么久还没收到回合结束的通知，再问它最近的回合 */
const AGENT_RECHECK_MS = 2000
/** 系统通知要写内容时向对面要最近一个回合最多等多久：等不到就发不带内容的那句，通知不能拖太久 */
const PEEK_TIMEOUT_MS = 3000

/**
 * 会话目录这一层处理的通知：会话和工作区的增减改。harness 状态独立处理，不参与目录积压。
 * 回合、条目、上下文占用、历史被改写那些只有订阅了会话才收得到的，归 live.mts
 */
type DirectoryMethod = Exclude<
  Extract<
    ServerNotificationMethod,
    | `thread/${string}`
    | `project/${string}`
    | `litch/harness/${string}`
    | `litch/thread/${string}`
    | `litch/threadSection/${string}`
  >,
  | 'thread/tokenUsage/updated'
  | 'thread/reverted'
  | 'thread/settings/updated'
  // 持续目标设了、改了、清了：上游发给每条连接，这一版只给打开着的那个会话（live.mts），侧栏不标
  | 'thread/goal/updated'
  | 'thread/goal/cleared'
  // 导进来的会话被别处占上、放开：只关系打开着的那个会话能不能写（live.mts）
  | 'litch/thread/nativeOwner/changed'
  | 'litch/thread/questions/changed'
  | 'litch/thread/questionSettlements/changed'
  // harness 详情设置的通知不归会话目录（harness-config.mts）
  | 'litch/harness/config/changed'
  | 'litch/harness/auth/updated'
  | 'litch/harness/status/changed'
>
type Routes = { [M in DirectoryMethod]: (params: ServerNotifications[M]) => void }

/** 会话对象上的后台任务集合（对面不报的没有） */
const backgroundOf = (thread: Thread | undefined): LitchBackground | undefined =>
  (thread as { litchBackground?: LitchBackground } | undefined)?.litchBackground

/** 会话对象上在跑的后台任务有几个 */
const backgroundRunning = (thread: Thread | undefined): number =>
  backgroundOf(thread)?.tasks.filter((task) => task.status === 'running').length ?? 0

/** 诊断里记的集合摘要：在跑几个、一共几个，前 10 个任务的标识、种类、状态（不记标题，标题是命令） */
const backgroundDigest = (thread: Thread | undefined) => {
  const tasks = backgroundOf(thread)?.tasks ?? []
  return {
    running: backgroundRunning(thread),
    total: tasks.length,
    tasks: tasks
      .slice(0, 10)
      .map((task) => ({ id: task.id, kind: task.kind, status: task.status })),
  }
}

export function createDevice(config: DeviceConfig, options: DeviceOptions): Device {
  const { hooks } = options
  const peeks = createPeekCache()
  let readStateSupported = false
  let uiLanguageSupported = false
  const singleAgyLangs = new Map<string, UiLanguage>()
  const uiLanguageField = (): UiLanguageSelection => {
    if (!uiLanguageSupported) return {}
    const lang = normalizeUiLanguage(options.uiLanguage?.())
    return lang ? { [UI_LANGUAGE_FIELD]: lang } : {}
  }
  const readStates = new Map<string, ThreadReadState>()
  let turnNotices = false
  const log = (line: string) => options.log?.(`[${config.id}] ${line}`)
  const trace = options.trace ? traceWith(options.trace, { device: config.id }) : null
  let name = config.name
  let wire = config.wire
  /** 对面是哪一种。认出来之前、对面不是设备服务时都是 single */
  let mode: DeviceView['mode'] = 'single'
  /** 对面是原生 codex 自己（不认识 runtime/info）：开发者指令由核心补（codex-instructions.mts） */
  let nativeDirect = false
  /** 这台设备上的 harness。单 harness 模式下只有对面那一个；完整模式下是设备服务声明的，带着各自的状态 */
  let harnesses: HarnessView[] = []
  const tracedHarnesses = new Map<string, string>()
  const traceHarnesses = () => {
    if (!trace) return
    for (const entry of harnesses) {
      const state = `${entry.state}:${entry.down ?? ''}`
      if (tracedHarnesses.get(entry.id) === state) continue
      tracedHarnesses.set(entry.id, state)
      trace('harness.state', { harness: entry.id, state: entry.state, reason: entry.down })
    }
  }
  // 身份识别尚未完成时，只保留每个运行时的最新状态；目录对账不能阻塞可用性。
  const pendingHarnesses = new Map<
    HarnessId,
    ServerNotifications['litch/harness/status/changed']['info']
  >()
  /** 对面有没有设备配置接口（deviceSettings 扩展）。认出来之前、对面不是设备服务时都是没有 */
  let manageable = false
  const attachmentViews = new Map<string, number>()
  const watchAttachments = (threadId: string, open: boolean) => {
    if (online && fileAttachmentsSupported)
      void link.request('litch/attachments/watch', { threadId, open }).catch(() => {})
  }
  let fileAttachmentsSupported = false
  let fileDownloadSupported = false
  let realpathSupported = false
  let shortMediaSupported = false
  let fileBrowserSupported = false
  let filePreviewSupported = false
  let browserUploadSupported = false
  let remoteChromeSupported = false
  let remoteChrome: RemoteChromeStatus | undefined
  let mediaImagesSupported = false
  let modelRankingSupported = false
  let powerSupported = false
  let recoverySupported = false
  /** 对面有没有可重连的终端（deviceProcesses 扩展）。认出来之前、对面不是设备服务时都是没有 */
  let reattachable = false
  /** 对面支不支持定时任务（deviceTasks 扩展）。认出来之前、对面不是设备服务时都是不支持 */
  let schedulable = false
  let externalSourcesSupported = false
  let feishuSupported = false
  let dingtalkSupported = false
  let reviewsSupported = false
  let autostartSupported = false
  let suggestionsOn = false
  let pathsSupported = false
  let projectPermissionsOn = false
  let timedApprovalsOn = false
  let managerTimedApprovalsOn = false
  /** 对面声明 litchManager 后才读取看板、接受经理通知与会话标记。 */
  let managersOn = false
  /** 设备宣告的后加经理能力；没宣告的是比应用旧的设备服务 */
  let managerFeatures: import('../model-manager.mjs').ManagerFeaturesView = {
    feedback: false,
    posts: false,
    ignore: false,
    paging: false,
    requestIgnore: false,
  }
  /**
   * 对面有没有会话树（sessionTree 扩展：Litch 子会话、提案、litch_sessions）。认出来之前、对面不是设备服务时都是没有；
   * 断开之后留着断开前知道的
   */
  let sessionTree = false
  let ignoreQuestions = false
  let reportControl = false
  /** 对面支不支持扫码绑定手机（devicePairing 扩展）。断开之后留着断开前知道的 */
  let pairable = false
  /** 对面转不转手机批准（clientApprovals 扩展）。断开之后留着断开前知道的 */
  let approvalsOn = false
  let machineApprovalsOn = false
  let machineApprovalSigningOn = false
  let machineApprovalControlsOn = false
  const machineCardSinks = new Set<HostSink>()
  const machineCards = new Map<string, MachineApprovalCard[]>()
  let machineCardVersion = 0
  /** 对面支不支持给 harness 安装（harnessInstall 扩展）。断开之后留着断开前知道的 */
  let installable = false
  /** 对面能不能建工作树（worktrees 扩展）。断开之后留着断开前知道的 */
  let worktreesOn = false
  /** 对面支不支持 harness 详情设置（harnessConfig 扩展，设备那一级）。断开之后留着断开前知道的 */
  let configurable = false
  /**
   * 对面在跑的那份设备服务的来历（deviceService 扩展）。对面不是设备服务、它没报，都是 null。
   * 断开之后留着断开前知道的，和 manageable 一样
   */
  let service: DeviceServiceView | null = null
  /** 本机设备：最近一次连上时换版本的结果，外壳给的。没有这回事是 null */
  let upgrade: ServiceUpgradeView | null = null
  /** 等着补问“服务的来历”的那个定时器：取消函数。没在等是 null */
  let askingService: (() => void) | null = null
  /** 对面说了会报服务的来历，这一次却还没给：这时在跑的是哪一版还不知道 */
  let serviceDue = false
  let activitySupported = false
  /**
   * 远程设备服务的一键升级：在跑的比应用旧时设备详情里那个“升级”背后的状态（service-upgrade.mts）。
   * 本机设备、核心没给这项能力时没有
   */
  const upgrader =
    config.kind === 'ssh' && config.target && options.remoteUpgrade
      ? createServiceUpgrader({
          clock: options.clock,
          version: options.remoteUpgrade.version,
          target: config.target,
          platform: options.remoteUpgrade.platform,
          changed: () => hooks.device(view()),
          reconnect: () => retry(),
          log,
        })
      : null
  /** 把现在的连接状态告诉一键升级那一头。guide：没连上时该给哪一份“怎么办” */
  function tellUpgrader(guide: ConnectGuide | null = null) {
    upgrader?.seen({
      online,
      full: mode === 'full',
      // 断开之后 service 留着断开前知道的；一键升级只认连着时的
      service: online ? service : null,
      serviceDue: online && serviceDue,
      guide: online ? null : guide,
    })
    tellRestarter()
  }
  /**
   * 重启设备服务（service-restart.mts）：外壳给了怎么停才有。
   * 重启成了，force 时在跑的那些会话记下重启的时刻（restarted），对话末尾据此说一句
   */
  const restarter = config.stopService
    ? createServiceRestarter({
        clock: options.clock,
        stop: config.stopService,
        changed: () => hooks.device(view()),
        reconnect: () => retry(),
        sessions: () => restartSessions(),
        interrupted(ids) {
          const at = options.clock.now()
          const ops: SidebarOp[] = []
          for (const id of ids) {
            restarted.set(id, at)
            const thread = threads.get(id)
            if (thread) ops.push({ op: 'session.upsert', session: summaryOf(thread) })
          }
          if (ops.length > 0) hooks.sidebarOps(ops)
        },
        log,
      })
    : null
  /** 把现在的连接状态告诉重启那一头 */
  function tellRestarter() {
    // 其他客户端已换上目标版本时撤销本机排队，避免再次重启同一版本。
    if (
      online &&
      upgrade &&
      restarter?.view().autoUpgrade &&
      !(upgrade.action === 'kept' && ['older', 'rebuilt', 'unknown'].includes(upgrade.order))
    ) {
      restarter.run('cancel')
    }
    const step = upgrader?.view()?.phase.step
    restarter?.seen({
      online,
      full: mode === 'full',
      service: online ? service : null,
      failure,
      upgrading: step === 'installing' || step === 'stopping' || step === 'reconnecting',
      swappable:
        upgrade?.autostart === true &&
        upgrade.action === 'kept' &&
        ['older', 'rebuilt', 'unknown'].includes(upgrade.order),
    })
  }
  /** 设备的主目录和系统。主目录只有设备服务会报 */
  let home: string | null = null
  let platform: string | null = null
  let connection: ConnectionState = 'offline'
  /** 连着但设备忙（见 DeviceView.busy） */
  let busy = false
  /** 已握手，但还没重新确认对方的身份；上一次的目录和能力继续保留。 */
  let identificationSlow = false
  let retryIdentification: (() => void) | null = null
  let note: Text | null = null
  /** 现在用不了、而侧栏里还留着它上次的会话的 harness。连着并且对过账之后才有 */
  let stranded: HarnessId[] = []
  let failure: ConnectFailureView | null = null
  let everConnected = false
  let workspaces: WorkspaceView[] = []
  /** 工作区在协议里的原样（项目）。改名字、换颜色时要拿它带着别的键一起发；上次留下的快照里没有 */
  let rawProjects: Project[] = []
  /** 这台设备上的组（自定义分区，不含置顶），按建的先后 */
  let sections: SectionView[] = []
  /**
   * 各个 harness 的声明里核心自己要用的部分（认识哪些扩展、有哪几档权限预设）。没有声明的不在里面。
   * 只在连着的时候有：断线重连、它掉线又回来之后重新记
   */
  const terms = new Map<HarnessId, HarnessTerms>()
  const sessionCapabilities = new Map<string, ThreadCapabilities | null>()
  const rememberCapabilities = (thread: Thread) => {
    const caps = threadCapabilities(thread)
    sessionCapabilities.set(thread.id, caps)
  }
  const capabilitiesFor = (id?: string) =>
    id
      ? sessionCapabilities.has(id)
        ? sessionCapabilities.get(id)
        : threadCapabilities(threads.get(id) ?? archived?.get(id))
      : null
  /** 能不能整理侧栏。连着、对过账、对面有“项目”这组方法才是 true */
  let organizable = false
  /** 会话目录：只留元数据，不带回合 */
  const threads = new Map<string, Thread>()
  /** 目录是上次留下的那份，还没和对面对过 */
  let stale = false
  /**
   * 没人看着的时候跑完了回合的会话。这是这台电脑自己记的，对面没有这回事：跟着侧栏的快照存，重启之后还在。
   * 只留目录里有的会话（removeThread、setThreads 时清）
   */
  const unread = new Set<string>()
  /**
   * 直连原生 codex 时按会话记的速度（codex 不保存，恢复、分叉时补回，protocol 包的 codex-speeds.mts）。
   * 也是这台电脑自己记的，跟着侧栏的快照存。会话目录、已归档的表里都没有了才清（归档再放回来还在）
   */
  const speeds = new Map<string, string>()
  // 上次留下的侧栏先摆上。会话当时在跑也好、在等也好，现在都不知道了，一律当成没载入
  const remembered = options.snapshot?.load() ?? null
  if (remembered) {
    mode = remembered.mode
    harnesses = remembered.harnesses
    workspaces = remembered.workspaces
    sections = remembered.sections
    for (const thread of remembered.threads) {
      threads.set(thread.id, { ...thread, turns: [], status: { type: 'notLoaded' } })
    }
    for (const id of remembered.unread) if (threads.has(id)) unread.add(id)
    for (const [id, speed] of Object.entries(remembered.speeds ?? {})) speeds.set(id, speed)
    stale = true
  }
  /** 对面有没有“项目”这组方法：null 是还不知道 */
  let hasProjects: boolean | null = null
  // 每次连上换一个代号；对账途中连接断了，回来的结果按代号作废
  let session = 0
  let online = false
  /** 取目录期间到达的目录通知先攒着，取完再处理，免得被旧的列表结果盖掉 */
  let held: (() => void)[] | null = null
  /** 正在取目录的有几处（全量对账，或者某个 harness 恢复之后的补取）。都取完了才放攒着的通知 */
  let holders = 0
  const unknownNotes = new Set<string>()
  /** 完整模式：最近一次取目录时没有包含进来的 harness，和各自的原因。取到了就从这里拿掉 */
  const gaps = new Map<HarnessId, ThreadListSkippedHarness>()
  /** 最近一次全量对账整个没成的原因。成了就清掉 */
  let catalogError: Text | null = null
  /** 设备服务报的主机名（runtime/info 的 device.hostname）。单个入口不报，是 null */
  let deviceHostname: string | null = null
  /** 设备服务报的时区（runtime/info 的 device.timezone，支持定时任务的才报）。不知道是 null */
  let deviceZone: string | null = null

  const view = (): DeviceView => ({
    id: config.id,
    name,
    host: config.host,
    kind: config.kind,
    target: config.target,
    wire,
    connection,
    ...(identificationSlow || (busy && connection === 'online') ? { busy: true as const } : {}),
    mode,
    os: platform,
    timezone: deviceZone,
    harnesses,
    stranded,
    note,
    failure,
    stale,
    organizable,
    manageable,
    modelRanking: modelRankingSupported,
    externalSources: externalSourcesSupported,
    feishu: feishuSupported,
    dingtalk: dingtalkSupported,
    ...(remoteChrome && online ? { remoteChrome } : {}),
    service,
    upgrade,
    remoteUpgrade: upgrader?.view() ?? null,
    restart: restarter?.view() ?? null,
    tools: toolSwitchesView(),
    toolImagesEnabled:
      (toolSettings?.snapshot ?? latestToolSnapshot)?.values['privacy.toolImages'] !== false,
    // 远程设备“操作这台电脑”：本机设备、执行不了的桌面端是 null
    machine: options.machine?.view() ?? null,
    sessionTree,
    ignoreQuestions,
    reportControl,
    pairing: pairable,
    install: installable,
    worktrees: worktreesOn,
  })

  /**
   * 设备设置里各项现在的值：有人订阅着设置（manage.mts）时才有，没人看就是 null。
   * 只用来读任务卡按 harness 的开关
   */
  let settingValues: Record<string, unknown> | null = null
  /** 这个 harness 的任务卡开着没有。没连着、没人看着设置、旧设备服务没有这一项都是 null */
  const taskCardsOf = (harness: HarnessId): boolean | null => {
    const value = online ? settingValues?.[taskCardsSettingKey(harness)] : undefined
    return typeof value === 'boolean' ? value : null
  }

  /** 两个开关现在是什么：harness 是 null 时是设备一级的 */
  let toolSettings: DeviceSettingsReadResponse | null = null
  let latestToolSnapshot: DeviceSettingsSnapshot | null = null
  const acceptToolSettings = (snapshot: DeviceSettingsSnapshot) => {
    if (!latestToolSnapshot || snapshot.version >= latestToolSnapshot.version)
      latestToolSnapshot = snapshot
    if (!toolSettings || snapshot.version < toolSettings.snapshot.version) return
    const wasEnabled = deviceMachineEnabled(toolSettings.snapshot.values)
    toolSettings = { ...toolSettings, snapshot }
    if (wasEnabled && !deviceMachineEnabled(snapshot.values)) {
      toolCalls.stopMachine(clientToolFailure('disabled', MACHINE_DISABLED))
      options.machine?.disabled?.()
    }
    hooks.device(view())
  }
  const switchesOf = (harness: HarnessId | null) =>
    deviceToolSwitches(toolSettings?.snapshot.values, harness)

  /**
   * 设置页上的开关：设备一级的两个（设备没有设置接口时是 null），
   * 和设备声明的每个 harness 的三样（均读设备设置）
   */
  const toolSwitchesView = (): ToolSwitches => {
    const now = switchesOf(null)
    const each: Record<string, HarnessSwitches> = {}
    for (const entry of harnesses) {
      const own = switchesOf(entry.id)
      each[entry.id] = {
        taskCards: taskCardsOf(entry.id),
        browser: own.browser,
        computer: own.computer,
      }
    }
    return {
      browser: manageable ? now.browser : null,
      computer: manageable ? now.computer : null,
      harnesses: each,
    }
  }

  /**
   * 这个会话属于哪个 harness：完整模式下看聚合面打在会话对象上的，
   * 单 harness 模式下就是对面那一个
   */
  const harnessOf = (thread: Thread): HarnessId =>
    mode === 'full' ? (stampedHarness(thread) ?? 'unknown') : (harnesses[0]?.id ?? 'unknown')
  const harnessName = (id: HarnessId): string =>
    harnesses.find((entry) => entry.id === id)?.name ?? id
  /** 这个 harness 现在能不能用。单 harness 模式下设备连着就算能用；设备服务没声明过的先当能用，让它自己说 */
  const harnessReady = (id: HarnessId): boolean => {
    const entry = mode === 'full' ? harnesses.find((item) => item.id === id) : undefined
    return !entry || entry.state === 'ready'
  }
  /** 请求没做成：换成给人看的错误，聚合面回的那几种说得出是哪一句 */
  const fail = (error: unknown): ChannelError => channelFailure(error, harnessName)

  /**
   * 挂着客户端工具卡片的会话：卡片有几张。对面不知道这边在等人（它那头只是工具还没回），
   * 侧栏上的“等待”记号由这边自己打，和审批一样
   */
  const asking = new Map<string, number>()
  const summaryOf = (thread: Thread): SessionSummary => {
    const declared = capabilitiesFor(thread.id)
    const abilities = declared ? abilitiesOf(declared.features, harnessOf(thread)) : null
    const summary: SessionSummary & ManagerThreadFields = {
      ...projectSummary(thread, {
        harness: harnessOf(thread),
        workspaceId: resolveWorkspace(thread, workspaces, pathTwin(platform)),
      }),
      ...(abilities ? { abilities } : {}),
      unread: unread.has(thread.id),
      task: tasks.mark(thread.id),
      // 离线缓存保留已确认的经理身份，避免等到重新握手才恢复工作台入口。
      ...((managersOn || stale) && (thread as Thread & ManagerThreadFields).litchManager
        ? { litchManager: (thread as Thread & ManagerThreadFields).litchManager }
        : {}),
    }
    const at = restarted.get(thread.id)
    if (at !== undefined) summary.restarted = at
    if (
      machineCards.has(thread.id) ||
      allMachineCards().some((card) => card.line?.managerThreadId === thread.id)
    )
      summary.machineApproval = true
    if (!asking.has(thread.id)) return summary
    return { ...summary, status: 'waiting', waitingFor: 'approval' }
  }
  /** 重启设备服务时被打断的会话 → 重启完成的时刻。它再开始一个回合就去掉 */
  const restarted = new Map<string, number>()
  /** 现在重启会打断的会话：回合在跑（包括停下来等人的），或者有后台任务在跑 */
  function restartSessions(): ServiceRestartSession[] {
    const found: ServiceRestartSession[] = []
    for (const thread of threads.values()) {
      const summary = summaryOf(thread)
      const running = summary.status === 'running' || summary.status === 'waiting'
      const background = summary.background?.running ?? 0
      if (running || background > 0) {
        found.push({ id: summary.id, title: summary.title, running, background })
      }
    }
    return found
  }
  /** 一个会话上的卡片多了一张（+1）或少了一张（-1）：侧栏那一行跟着换 */
  const markAsking = (threadId: string, change: 1 | -1) => {
    const count = (asking.get(threadId) ?? 0) + change
    if (count > 0) asking.set(threadId, count)
    else asking.delete(threadId)
    const thread = threads.get(threadId)
    if (thread) hooks.sidebarOps([{ op: 'session.upsert', session: summaryOf(thread) }])
  }
  const allMachineCards = () => [...machineCards.values()].flat()
  const publishMachineCards = (changed: Iterable<string>) => {
    for (const sink of machineCardSinks) sink.snapshot(allMachineCards())
    for (const id of changed) {
      const thread = threads.get(id)
      if (thread) hooks.sidebarOps([{ op: 'session.upsert', session: summaryOf(thread) }])
    }
  }
  const affectedMachineSessions = (cards: MachineApprovalCard[]) =>
    cards.flatMap((card) => [card.threadId, ...(card.line ? [card.line.managerThreadId] : [])])
  const putMachineCards = (threadId: string, cards: MachineApprovalCard[]) => {
    const changed = new Set([
      threadId,
      ...affectedMachineSessions(machineCards.get(threadId) ?? []),
      ...affectedMachineSessions(cards),
    ])
    if (cards.length) machineCards.set(threadId, cards)
    else machineCards.delete(threadId)
    return changed
  }
  const resyncMachineCards = async () => {
    if (!machineApprovalsOn || !online) return
    const version = machineCardVersion
    try {
      const { cards } = await link.request(MACHINE.list, {})
      if (version !== machineCardVersion) return
      const changed = new Set(affectedMachineSessions(allMachineCards()))
      machineCards.clear()
      for (const card of cards) {
        for (const id of putMachineCards(card.threadId, [
          ...(machineCards.get(card.threadId) ?? []),
          card,
        ]))
          changed.add(id)
      }
      publishMachineCards(changed)
    } catch (error) {
      log(`读取异步本机操作卡失败：${String(error)}`)
    }
  }

  /** 标题搜索区分目录已读、分页截断和入口缺失；离线保留的目录不算完整。 */
  let catalogLoaded = false
  let catalogTruncated = false
  let archiveComplete = false
  let archiveMissing: string[] = []
  /** 已归档的会话。null：界面还没要过，不去取 */
  let archived: Map<string, Thread> | null = null
  // 归档状态不能依赖用户是否打开过「已归档」列表。
  let shelfRevision = 0
  const shelfStates = new Map<string, { archived: boolean; revision: number }>()
  const isArchived = (threadId: string) => shelfStates.get(threadId)?.archived === true
  const recordShelf = (threadId: string, archived: boolean) => {
    shelfStates.set(threadId, { archived, revision: ++shelfRevision })
  }
  const shelfChangedSince = (threadId: string, revision: number) =>
    (shelfStates.get(threadId)?.revision ?? 0) > revision
  const archivedSnapshot = (thread: Thread) =>
    (thread as Thread & SessionTreeThreadFields).litchArchived === true
  const archivedList = (): SessionSummary[] | null =>
    archived && [...archived.values()].map(summaryOf).sort((a, b) => b.updatedAt - a.updatedAt)
  const emitArchived = () => hooks.sidebarOps([{ op: 'archived.set', sessions: archivedList() }])

  const sidebar = (): SidebarView => ({
    deviceId: config.id,
    workspaces,
    sections,
    sessions: [...threads.values()].map(summaryOf),
    archived: archivedList(),
  })

  const setConnection = (
    next: ConnectionState,
    nextNote: Text | null,
    nextFailure: ConnectFailureView | null = null,
  ) => {
    const sameFailure =
      nextFailure === failure ||
      (nextFailure !== null &&
        failure !== null &&
        nextFailure.stage === failure.stage &&
        nextFailure.retrying === failure.retrying &&
        nextFailure.detail === failure.detail &&
        nextFailure.guide === failure.guide &&
        sameText(nextFailure.text, failure.text))
    if (next === connection && sameText(nextNote, note) && sameFailure) return
    if (connection !== next) trace?.('connection', { state: next })
    connection = next
    note = nextNote
    failure = nextFailure
    tellRestarter()
    // 连接的状态变了，之前算的不算数：没连着的时候没有，刚连上的要等对过账再算
    stranded = []
    organizable = false
    hooks.device(view())
  }

  /**
   * 连着的时候设备那一行下面要不要说一句：目录整个没取到；有的 harness 问了没取到。
   * 都没有就是 null。“有的 harness 现在用不了”不在这里说：那是常有的事，不值得一直占着一块地方，
   * 由 stranded 给出是哪几个，界面在设备行上只出一个标记
   */
  const catalogNote = (): Text | null => {
    if (catalogError) return catalogError
    if (mode !== 'full') return null
    const failed = [...gaps.values()].filter((gap) => gap.reason === 'failed')
    const first = failed[0]
    if (!first) return null
    const names = listNames(
      failed.map((gap) => gap.harness),
      harnessName,
    )
    return phrase('device.catalogPartial', { names, message: first.message })
  }

  /** 现在用不了、而侧栏里还留着它上次的会话的 harness */
  const strandedNow = (): HarnessId[] => {
    if (!online || mode !== 'full') return []
    const owners = new Set([...threads.values()].map(harnessOf))
    return harnesses
      .filter((entry) => entry.state !== 'ready' && owners.has(entry.id))
      .map((entry) => entry.id)
  }

  /** 设备的显示数据变了（harness 的状态、目录的说明）。changed 为真是别的地方已经变了，一定要报 */
  const syncDevice = (changed = false) => {
    const next = online ? catalogNote() : note
    const left = strandedNow()
    const sameLeft = left.length === stranded.length && left.every((id, at) => id === stranded[at])
    const able = online && hasProjects === true
    if (!changed && sameText(next, note) && sameLeft && able === organizable) return
    note = next
    stranded = left
    organizable = able
    hooks.device(view())
  }

  /** 把现在的侧栏存一份。改得再勤也只隔一会儿存一次 */
  let saving: (() => void) | null = null
  const saveSoon = () => {
    if (!options.snapshot || stale || saving) return
    saving = options.clock.setTimer(() => {
      saving = null
      if (stale) return
      try {
        options.snapshot?.save({
          mode,
          harnesses,
          workspaces,
          sections,
          threads: [...threads.values()],
          unread: [...unread],
          speeds: Object.fromEntries(speeds),
        })
      } catch (error) {
        log(`存侧栏的快照失败：${String(error)}`)
      }
    }, 2000)
  }

  /**
   * 见过的临时会话（ephemeral：起标题之类用一下就扔的，对面不落盘，线程列表里也没有）。不进侧栏；
   * 记下标识，之后它的状态变化、改名这些通知不再去对面要它的信息。卸载了（thread/closed）就忘掉
   */
  const transient = new Set<string>()
  /**
   * 别处建了、还没说过话的会话：没有标题（第一句话是空的，也没起名字），官方桌面端在新对话页上先建好、
   * 还没发消息的那种。上游的线程列表不列第一句话是空的会话，官方桌面端自己先建的也藏着、发出第一句才露出来；
   * 侧栏照这个来：从会话开始的通知、按标识要来的会话对象里见到它时不放进目录，只记下标识，之后的状态变化
   * 不去对面要；它开始第一个回合（状态变成在跑）时再去要，第一句话这时一般已经记下了（见 fetchPreview），
   * 起了名字也去要。卸载、删除、归档了就忘掉；对面的线程列表里有它（有的入口列这种会话）就以列表为准
   */
  const unspoken = new Set<string>()
  /** 侧栏上会写成“没有标题的会话”的：没起名字，也没有第一句话 */
  const titleless = (thread: Thread): boolean => typeof threadTitle(thread) !== 'string'
  /**
   * 见过的引擎自己的子代理线程（parentThreadId、来历是由别的线程派出）：不进侧栏。原生 codex 的子线程跑起来时
   * 会把状态通知发给每条连接，不认出来的话它会被当成“别处建的会话”要来放进侧栏，过一会儿对账又没了。
   * 记下它的会话对象和最近的一个回合（答“这是不是子代理”，给父会话一份带状态的子代理列表），删掉了就忘掉。
   * 列表变了就交给开着的父会话（session.agents）
   */
  const agentThreads = createAgentThreads(
    (parentId) => live.setAgents(parentId, agentThreads.list(parentId)),
    (threadId) => recheckAgentTurn(threadId),
  )
  /** 正在问的子线程最近一个回合：同一个子线程同时只问一次 */
  const askingAgentTurn = new Map<string, Promise<void>>()
  const askingAgentPrompt = new Map<string, Promise<void>>()
  // preview 是列表摘要（Claude 只留 200 字）。首个回合里的用户消息才是原始任务，不能用最近追问替换。
  const askAgentPrompt = (threadId: string): Promise<void> => {
    if (agentThreads.knowsPrompt(threadId)) return Promise.resolve()
    const asking = askingAgentPrompt.get(threadId)
    if (asking) return asking
    const job = link
      .request('thread/turns/list', {
        threadId,
        limit: 1,
        sortDirection: 'asc',
        itemsView: 'full',
      })
      .then((page) => {
        const user = page.data[0]?.items.find((item) => item.type === 'userMessage')
        const prompt = user?.content
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join('\n')
        agentThreads.prompt(threadId, prompt || null)
      })
      .catch(() => agentThreads.prompt(threadId, null))
      .finally(() => askingAgentPrompt.delete(threadId))
    askingAgentPrompt.set(threadId, job)
    return job
  }
  /** 等着再看一眼的子线程（会话状态先到、回合结束的通知随后就到，隔一会儿还对不上才问） */
  const recheckingAgent = new Set<string>()

  /** 问一个子线程最近的一个回合（不带条目）。问不到的（旧版的入口）就不知道，状态退回到对话里协作条目报的 */
  const askAgentTurn = (threadId: string): Promise<void> => {
    const asking = askingAgentTurn.get(threadId)
    if (asking) return asking
    const since = agentThreads.stamp(threadId)
    const job = link
      .request('thread/turns/list', {
        threadId,
        limit: 1,
        sortDirection: 'desc',
        itemsView: 'notLoaded',
      })
      .then((page) => {
        const last = page.data[0]
        if (last) agentThreads.settle(threadId, last, since)
      })
      .catch((error: unknown) => log(`取子代理 ${threadId} 最近的回合失败：${String(error)}`))
      .finally(() => askingAgentTurn.delete(threadId))
    askingAgentTurn.set(threadId, job)
    return job
  }

  /**
   * 子线程记着的回合在跑、会话状态却说不在跑了（agents.mts 的 stale）：回合结束的通知没送到这条连接
   * （那时没看着父会话，或者断开过），不再问就会一直显示进行中。正常结束时状态比回合结束的通知早到一点，
   * 所以隔一会儿还对不上再问
   */
  const recheckAgentTurn = (threadId: string) => {
    if (recheckingAgent.has(threadId)) return
    recheckingAgent.add(threadId)
    options.clock.setTimer(() => {
      recheckingAgent.delete(threadId)
      if (online && agentThreads.stale(threadId)) void askAgentTurn(threadId)
    }, AGENT_RECHECK_MS)
  }

  /**
   * 这一刻是谁在改会话对象：收到的通知的方法名、thread/read、thread/resume、thread/list。后台任务数掉到 0 时
   * 写进诊断（background.drop），好分清是哪条消息让输入框上方那一行没了
   */
  let changeCause = 'other'
  const causedBy = <T,>(cause: string, work: () => T): T => {
    const was = changeCause
    changeCause = cause
    try {
      return work()
    } finally {
      changeCause = was
    }
  }

  /**
   * 后台任务数从大于 0 变成 0（会话还在、只是集合空了或没带，或者会话被拿掉）：记一行。
   * 只在这个转折点记；集合只记个数和每个任务的标识、种类、状态，不记标题（标题是命令）
   */
  const noteBackgroundDrop = (
    threadId: string,
    before: Thread | undefined,
    after: Thread | undefined,
    cause: string,
  ) => {
    if (!trace || backgroundRunning(before) === 0 || backgroundRunning(after) > 0) return
    trace(
      'background.drop',
      {
        sessionId: threadId,
        cause,
        before: backgroundDigest(before),
        after: after ? backgroundDigest(after) : 'removed',
        threadStatus: (after ?? before)?.status?.type ?? null,
        open: live.watched(threadId),
      },
      'warn',
    )
  }

  const keepKnownBackground = (thread: Thread): Thread => {
    const known = threads.get(thread.id) as { litchBackground?: LitchBackground } | undefined
    const carried = thread as Thread & { litchBackground?: LitchBackground }
    return known?.litchBackground && !carried.litchBackground
      ? ({ ...thread, litchBackground: known.litchBackground } as Thread)
      : thread
  }

  const upsertThread = (thread: Thread) => {
    if (archivedSnapshot(thread)) {
      shelve(thread.id, thread)
      return
    }
    if (isArchived(thread.id)) return
    rememberCapabilities(thread)
    if (thread.ephemeral) {
      transient.add(thread.id)
      return
    }
    if (isAgentThread(thread)) {
      agentThreads.put(thread)
      // 父会话打开后才派出的子代理，列表可能早已读过；打开详情时仍补取原始任务。
      if (live.watched(thread.id)) void askAgentPrompt(thread.id)
      return
    }
    unspoken.delete(thread.id)
    // 目录里不留回合，会话内容打开时再取
    const before = threads.get(thread.id) as (Thread & { litchToolLoading?: unknown }) | undefined
    // litchToolLoading 只在读会话的应答和通知里有，列表、thread/started 不带：没带的沿用已知的那份
    const kept: Thread = {
      ...(before?.litchToolLoading && !(thread as { litchToolLoading?: unknown }).litchToolLoading
        ? { litchToolLoading: before.litchToolLoading }
        : {}),
      ...thread,
      turns: [],
    }
    threads.set(kept.id, kept)
    noteBackgroundDrop(kept.id, before, kept, changeCause)
    hooks.sidebarOps([{ op: 'session.upsert', session: summaryOf(kept) }])
    if (readStateSupported && !readStates.has(kept.id))
      void loadReadStates([kept.id]).catch((error: unknown) =>
        log(`补取已读状态失败：${String(error)}`),
      )
    saveSoon()
  }

  /**
   * 不是从线程列表、也不是自己建的会话对象（会话开始的通知、按标识要来的）：放进目录。
   * 目录里还没有、又还没说过话的不放，见 unspoken
   */
  const adopt = (thread: Thread) => {
    if (archivedSnapshot(thread)) {
      shelve(thread.id, thread)
      return
    }
    if (isArchived(thread.id)) return
    if (
      !thread.ephemeral &&
      !isAgentThread(thread) &&
      titleless(thread) &&
      !threads.has(thread.id)
    ) {
      unspoken.add(thread.id)
      return
    }
    upsertThread(thread)
  }

  const removeThread = (threadId: string, keepView = false) => {
    sessionCapabilities.delete(threadId)
    peeks.forget(threadId)
    agentThreads.forget(threadId)
    unread.delete(threadId)
    readStates.delete(threadId)
    unspoken.delete(threadId)
    if (!keepView) live.forget(threadId)
    noteBackgroundDrop(threadId, threads.get(threadId), undefined, `remove:${changeCause}`)
    const wasListed = threads.delete(threadId)
    if (wasListed || isArchived(threadId))
      hooks.sidebarOps([
        { op: 'session.remove', sessionId: threadId, ...(keepView ? { archived: true } : {}) },
      ])
    saveSoon()
  }

  /** 归档了：从列表里拿掉。已归档的那张表界面要过的话，放进去 */
  const shelve = (threadId: string, snapshot?: Thread, updateView = true) => {
    const known = isArchived(threadId)
    const thread = snapshot ?? threads.get(threadId)
    if (!known) recordShelf(threadId, true)
    if (!known || threads.has(threadId)) removeThread(threadId, true)
    if (thread) rememberCapabilities(thread)
    if (!known && updateView) live.archived(threadId)
    if (!archived || archived.has(threadId)) return
    if (thread) {
      archived.set(threadId, { ...thread, turns: [] })
      emitArchived()
    } else if (!known) {
      // 不在我们列表里的会话被归档了（别处建的、还没同步过来的）：重新取一遍
      void loadArchived().catch((error: unknown) => log(`取已归档的会话失败：${String(error)}`))
    }
  }

  const unshelve = (threadId: string) => {
    recordShelf(threadId, false)
    if (archived?.delete(threadId)) emitArchived()
  }

  /**
   * 目录里没有的会话：向对面要它的元数据。spoken：已经知道它开始了回合，第一句话读不到也放进侧栏
   */
  const fetchThread = async (threadId: string, spoken = false) => {
    if (isArchived(threadId)) return
    const mine = session
    const revision = shelfRevision
    try {
      const { thread } = await link.request('thread/read', { threadId, includeTurns: false })
      if (mine !== session || shelfChangedSince(threadId, revision)) return
      causedBy('thread/read', () => (spoken ? upsertThread(thread) : adopt(thread)))
    } catch (error) {
      log(`取会话 ${threadId} 的信息失败：${String(error)}`)
    }
  }

  /**
   * 侧栏上没有标题的会话开始或结束了一个回合：去要它的第一句话。对面不为“有了第一句话”发通知；
   * 上游记下第一句用户消息时就落盘，回合开始以后就读得到，适配器的 Claude Code 入口在宣布回合开始之前就填上了，
   * Pi 入口要到回合结束才有（实测 2026-10-15），所以回合结束时还没有的再去要一次。只拿这一项，别的以通知为准
   */
  const fetchPreview = async (threadId: string) => {
    const mine = session
    try {
      const { thread } = await link.request('thread/read', { threadId, includeTurns: false })
      const known = threads.get(threadId)
      if (mine === session && thread.preview && known && titleless(known)) {
        upsertThread({ ...known, preview: thread.preview })
      }
    } catch (error) {
      log(`取会话 ${threadId} 的第一句话失败：${String(error)}`)
    }
  }

  const patchThread = (
    threadId: string,
    patch: Partial<Thread> & {
      litchLineage?: SessionTreeThreadFields['litchLineage'] | undefined
      litchQueuedNotes?: SessionTreeThreadFields['litchQueuedNotes'] | undefined
      litchBackground?: LitchBackground | undefined
      litchWorktree?: ThreadWorktree | undefined
    },
  ) => {
    if (transient.has(threadId)) return
    if (agentThreads.has(threadId)) {
      agentThreads.patch(threadId, patch)
      return
    }
    const thread = threads.get(threadId)
    const shelved = archived?.get(threadId)
    if (thread) upsertThread({ ...thread, ...patch })
    else if (shelved) {
      // 归档了的会话变了（改名之类）：改在那张表里，不把它放回列表
      archived?.set(threadId, { ...shelved, ...patch })
      emitArchived()
    } else if (!isArchived(threadId) && (!unspoken.has(threadId) || patch.name))
      void fetchThread(threadId)
  }

  const loadProjects = async (): Promise<Project[]> => {
    if (hasProjects === false) return []
    const all: Project[] = []
    let cursor: string | null = null
    try {
      for (let page = 0; page < MAX_PAGES; page++) {
        const result: ProjectListResponse = await link.request(
          'project/list',
          cursor ? { cursor } : {},
        )
        all.push(...result.data)
        if (!result.nextCursor || result.nextCursor === cursor) break
        cursor = result.nextCursor
      }
      hasProjects = true
    } catch (error) {
      // 对面没有这组方法：记住，之后不再试
      if (!(error instanceof RpcError) || !isUnknownMethodError(error.code)) throw error
      hasProjects = false
    }
    return all
  }

  /** 取组（自定义分区）的列表，置顶那个不算。对面没有项目这组方法时也不会有组 */
  const loadSections = async (): Promise<SectionView[]> => {
    if (hasProjects !== true) return []
    const all: SectionView[] = []
    let cursor: string | null = null
    try {
      for (let page = 0; page < MAX_PAGES; page++) {
        const result: ThreadSectionListResponse = await link.request(
          'threadSection/list',
          cursor ? { cursor } : {},
        )
        for (const entry of result.data) {
          if (entry.id !== PINNED_SECTION_ID) all.push({ id: entry.id, name: entry.name })
        }
        if (!result.nextCursor || result.nextCursor === cursor) break
        cursor = result.nextCursor
      }
    } catch (error) {
      // 有项目、没有分区这组方法的对面：当它没有组
      if (!(error instanceof RpcError) || !isUnknownMethodError(error.code)) throw error
      return []
    }
    return all
  }

  /** 换上新取的工作区和组。工作区上记着的组要对着组的列表认（workspaces.mts） */
  const setWorkspaces = (projects: Project[], listed: SectionView[]) => {
    sections = listed
    workspaces = projectWorkspaces(projects, new Set(listed.map((entry) => entry.id)))
    rawProjects = projects
  }

  /**
   * 翻页取完一份会话列表。shelved：取已归档的那些。
   * only 只在完整模式下给：只取这一个 harness 的（它恢复可用之后补它那一份用）；聚合面之外没有这个参数
   */
  type ShelfListing = Listing & { shelfRevision: number }
  const loadThreads = async (
    shelved = false,
    only: HarnessId | null = null,
  ): Promise<ShelfListing> => {
    const revision = shelfRevision
    const listing = await collectThreads((cursor) =>
      link.request('thread/list', {
        limit: PAGE,
        // 不按模型供应商筛。原生 codex 在不带这一项时只列“当前供应商”的会话，
        // 用户换过供应商之后以前的会话就不见了；给空数组是明说“都要”。别的引擎不看它
        modelProviders: [],
        ...(shelved ? { archived: true } : {}),
        ...(cursor ? { cursor } : {}),
        ...(only === null ? {} : { harness: only }),
      }),
    )
    return { ...listing, shelfRevision: revision }
  }

  /** 设备服务现在声明为不可用的 harness：取到的列表里没有它们，它们原来的会话要留着 */
  const downHarnesses = (): HarnessId[] =>
    mode === 'full'
      ? harnesses.filter((entry) => entry.state !== 'ready').map((entry) => entry.id)
      : []

  /** 新取到的已归档列表并进那张表。没包含进来的 harness，它原来在表里的留着 */
  const setArchived = (listing: ShelfListing, only: HarnessId | null = null) => {
    if (only === null) {
      archiveComplete = !listing.incomplete && listing.skipped.length === 0
      archiveMissing = listing.skipped.map((each) => each.harness)
    }
    const before = archived ?? new Map<string, Thread>()
    archived = mergeListing(before.values(), listing, harnessOf, only, downHarnesses())
    for (const thread of listing.threads) {
      if (shelfChangedSince(thread.id, listing.shelfRevision) && !isArchived(thread.id)) {
        archived.delete(thread.id)
        continue
      }
      if (threads.has(thread.id) || live.watched(thread.id)) shelve(thread.id, thread)
      else {
        if (!isArchived(thread.id)) recordShelf(thread.id, true)
        rememberCapabilities(thread)
      }
    }
    for (const [id, thread] of before)
      if (isArchived(id) && shelfChangedSince(id, listing.shelfRevision) && !archived.has(id))
        archived.set(id, thread)
  }

  async function loadArchived(): Promise<void> {
    const mine = session
    const listing = await loadThreads(true)
    if (mine !== session) return
    setArchived(listing)
    emitArchived()
  }

  /** 新取到的列表并进会话目录，记下这一次哪些 harness 没有包含进来 */
  const setThreads = (listing: ShelfListing, only: HarnessId | null = null) => {
    if (only === null) {
      catalogLoaded = true
      catalogTruncated = listing.incomplete === true
    }
    // 正常目录的实读结果也能补上断线期间错过的恢复；晚到的单条读取不能清除归档状态。
    const current = listing.threads.filter(
      (thread) => !shelfChangedSince(thread.id, listing.shelfRevision),
    )
    const restored = current.filter((thread) => isArchived(thread.id) && !archivedSnapshot(thread))
    for (const thread of restored) unshelve(thread.id)
    for (const thread of current) if (archivedSnapshot(thread)) shelve(thread.id, thread)
    const next = mergeListing(threads.values(), listing, harnessOf, only, downHarnesses())
    const before = trace ? new Map(threads) : null
    threads.clear()
    for (const [id, thread] of next) {
      if (isArchived(id)) continue
      rememberCapabilities(thread)
      // 列表里混进来的子代理线程（不按上游的默认排除它们的入口）也不进侧栏
      if (isAgentThread(thread)) agentThreads.put(thread)
      else threads.set(id, thread)
    }
    for (const thread of restored) live.restored(thread.id)
    for (const [id, was] of before ?? [])
      noteBackgroundDrop(id, was, threads.get(id), 'thread/list')
    // 设备上已经没有了的会话，未读也不留
    for (const id of unread) if (!threads.has(id)) unread.delete(id)
    for (const id of readStates.keys()) if (!threads.has(id)) readStates.delete(id)
    // 已归档的表还没取过时不知道它是不是归档了，先留着
    for (const id of speeds.keys())
      if (!threads.has(id) && archived && !archived.has(id)) speeds.delete(id)
    // 列表里有了的就不再是“还没说过话”的
    for (const id of unspoken) if (threads.has(id)) unspoken.delete(id)
    if (only === null) gaps.clear()
    else gaps.delete(only)
    for (const gap of listing.skipped) gaps.set(gap.harness, gap)
  }

  /** 开始取目录：从现在起目录的通知先攒着 */
  const hold = () => {
    held ??= []
    holders++
  }

  /** 这一处取完了。都取完了就把攒着的通知按顺序放出来。连接已经换过一次的不算数 */
  const unhold = (mine: number) => {
    if (mine !== session) return
    holders = Math.max(0, holders - 1)
    if (holders > 0) return
    const pending = held ?? []
    held = null
    for (const apply of pending) apply()
  }

  /**
   * 一个 harness 恢复可用了：它上面打开着的会话重新订阅——之前的订阅随它的
   * 上游连接一起丢了；它的会话列表补取一遍——不可用的那段时间里，合并的列表里没有它。
   */
  const recover = async (id: HarnessId) => {
    const mine = session
    const started = options.clock.now()
    let result = 'ok'
    trace?.('catalog', { phase: 'start', harness: id })
    composeCache.delete(id)
    live.harnessUp(id)
    hold()
    try {
      const listing = await loadThreads(false, id)
      const shelved = archived ? await loadThreads(true, id) : null
      if (mine !== session) return
      setThreads(listing, id)
      await loadReadStates([...threads.keys()])
      if (mine !== session) return
      if (shelved) setArchived(shelved, id)
      hooks.sidebar(sidebar())
      saveSoon()
    } catch (error) {
      result = 'failed'
      if (mine !== session) return
      const message = error instanceof Error ? error.message : String(error)
      log(`补取 ${id} 的会话失败：${message}`)
      gaps.set(id, { harness: id, reason: 'failed', message })
    } finally {
      trace?.('catalog', {
        phase: 'end',
        harness: id,
        result: mine === session ? result : 'superseded',
        elapsedMs: options.clock.now() - started,
      })
      unhold(mine)
      if (mine === session) syncDevice()
    }
  }

  /** 设备那一级没声明 harnessConfig 的，harness 自己声明了也不算 */
  const withConfig = (harness: HarnessView): HarnessView =>
    harness.configurable && !configurable ? { ...harness, configurable: false } : harness

  /** 记下（或者忘掉）一个 harness 的声明 */
  const remember = (id: HarnessId, declared: HarnessTerms | null) => {
    if (declared) terms.set(id, declared)
    else terms.delete(id)
  }

  /** 设备服务说某个 harness 的状态变了。只有聚合面会发 */
  const harnessChanged = ({
    harness: id,
    info,
  }: ServerNotifications['litch/harness/status/changed']) => {
    if (mode !== 'full') return
    const next = withConfig(harnessFromInfo(info))
    remember(id, termsOf(info))
    const at = harnesses.findIndex((entry) => entry.id === id)
    const wasReady = harnesses[at]?.state === 'ready'
    harnesses = at < 0 ? [...harnesses, next] : harnesses.with(at, next)
    traceHarnesses()
    if (next.state === 'ready') {
      // 取目录时它被跳过了的话，就算我们这边一直当它可用，也要补取
      if (!wasReady || gaps.has(id)) void recover(id)
      // 重新起来了（改了环境变量之后设备自己重启的也算）：详情设置里开着的那几块重读，
      // 新的环境变量、配置这时才读得到
      if (!wasReady && at >= 0) harnessConfig.restarted(id)
    } else if (wasReady) {
      composeCache.delete(id)
      live.harnessDown(id)
    }
    syncDevice(true)
    saveSoon()
  }

  const applyReadState = (incoming: ThreadReadState) => {
    const previous = readStates.get(incoming.threadId)
    // 查询/确认的应答可能晚于后续推送。两个游标各自只向前，不用应答到达顺序判新旧。
    const state = previous
      ? {
          ...(previous.completedSequence > incoming.completedSequence ? previous : incoming),
          readSequence: Math.max(previous.readSequence, incoming.readSequence),
        }
      : incoming
    readStates.set(state.threadId, state)
    if (state.completedSequence > state.readSequence) unread.add(state.threadId)
    else unread.delete(state.threadId)
    const thread = threads.get(state.threadId)
    if (thread) hooks.sidebarOps([{ op: 'session.upsert', session: summaryOf(thread) }])
    saveSoon()
  }

  const loadReadStates = async (ids: string[]) => {
    if (!readStateSupported) return
    const mine = session
    for (let offset = 0; offset < ids.length; offset += THREAD_READ_BATCH) {
      const { states } = await link.request(THREAD_READ_STATE.list, {
        threadIds: ids.slice(offset, offset + THREAD_READ_BATCH),
      })
      if (mine !== session) return
      for (const state of states) applyReadState(state)
    }
  }

  const routes: Routes = {
    'litch/thread/readState/changed': (state) => {
      if (!readStateSupported) return
      applyReadState(state)
      if (
        state.completedSequence > state.readSequence &&
        !threads.has(state.threadId) &&
        !isArchived(state.threadId)
      )
        void fetchThread(state.threadId)
    },
    'litch/thread/turn/notice': (notice) => peeks.receive(notice),
    // 已在列表里的会话再收到一次（比如 Claude 入口重扫原生会话后重发，或 thread/settings/updated 带回的会话对象）：
    // 通知里的会话对象只在集合不空时带 litchBackground，没带不等于空了（空了另有 litch/thread/background/changed），
    // 沿用已知的那份，免得侧栏呼吸记号和输入框上方那一行在后台任务还在跑时没了
    'thread/started': ({ thread }) => adopt(keepKnownBackground(thread)),
    'thread/status/changed': ({ threadId, status }) => {
      live.notification('thread/status/changed', { threadId, status })
      // 未订阅对话时可能只有状态广播，没有 turn/completed；原生资源仍须收尾。
      if (status.type !== 'active') toolCalls.closed(threadId)
      // 认出来了的子代理线程：只记状态，不去要、不进侧栏
      if (agentThreads.has(threadId)) {
        patchThread(threadId, { status })
        return
      }
      const known = threads.get(threadId)
      if (!known) {
        if (status.type === 'active' && !transient.has(threadId) && !isArchived(threadId)) {
          // 目录里没有的会话开始了一个回合（多半是别处建的、刚说了第一句）：去要来放进侧栏。第一句话这时
          // 一般已经记下了；一时读不到也放进来，它在跑就是一段真的对话，回合结束时会再去要
          unspoken.delete(threadId)
          void fetchThread(threadId, true)
        } else if (!unspoken.has(threadId)) {
          patchThread(threadId, { status })
        }
        // 还没说过话的会话载入、卸载了：不用管
        return
      }
      const was = known.status?.type === 'active'
      const running = status.type === 'active'
      if (!was && running) peeks.forget(threadId)
      // 重启时被打断的会话又开始了一个回合：末尾那句“发消息继续”不用再说了
      if (running) restarted.delete(threadId)
      // 从“在跑”变成“停了”，而界面上没人开着它：标成未读
      if (!readStateSupported && was && !running && !live.watched(threadId)) unread.add(threadId)
      if (was === running) {
        patchThread(threadId, { status })
        return
      }
      // 回合开始了或者结束了。上游的 updatedAt 是会话记录最后写入的时间，回合里一直在写，
      // 可发给所有连接的通知里都不带它：没打开的会话只有状态变化可看，侧栏上的时间这边照着记
      patchThread(threadId, { status, updatedAt: Math.floor(options.clock.now() / 1000) })
      if (titleless(known)) void fetchPreview(threadId)
    },
    'thread/name/updated': ({ threadId, threadName }) =>
      patchThread(threadId, { name: threadName ?? null }),
    'thread/archived': ({ threadId }) => {
      options.deferredTools?.clear(threadId)
      shelve(threadId)
    },
    'thread/deleted': ({ threadId }) => {
      options.deferredTools?.clear(threadId)
      toolCalls.closed(threadId)
      removeThread(threadId)
      live.forget(threadId, true)
      unshelve(threadId)
    },
    // 对面把没人订阅、闲着的会话卸载了。卸载之前它已经发过 thread/status/changed（变成 notLoaded），
    // 侧栏要的都在那条里；官方桌面端也只拿它收拾跟这个会话绑着的东西。这里只忘掉
    // 临时会话和还没说过话的会话的标识（还没说过话就卸载了的，记录不落盘，以后也不会有它的事）
    'thread/closed': ({ threadId }) => {
      toolCalls.closed(threadId)
      transient.delete(threadId)
      unspoken.delete(threadId)
    },
    'thread/unarchived': ({ threadId }) => {
      unshelve(threadId)
      live.restored(threadId)
      void fetchThread(threadId)
    },
    // 工作区和归属：单 harness 模式下是那个引擎自己的；完整模式下是设备层的、跨 harness
    // （引擎各自的那一份聚合面不往上转）。别的连接改了也是从这里知道的
    'thread/project/updated': ({ threadId, projectId }) => patchThread(threadId, { projectId }),
    // 对面没有这组方法的（旧版的设备服务把引擎自己的项目通知原样转上来）不用管
    'project/changed': () => {
      if (hasProjects !== false) void refreshProjects()
    },
    // 置顶、取消置顶，进了、出了、换了分区（别的连接做的也是从这里知道的）
    'litch/thread/section/updated': ({ threadId, section, sectionEnteredAt }) =>
      patchThread(threadId, { section, sectionEnteredAt }),
    // 组本身建了、改了、删了：组的列表和工作区一起重新取（工作区上记着的组要对着它认）。
    // 里面的会话各自会有上面那条通知
    'litch/threadSection/changed': () => {
      if (hasProjects === true) void refreshProjects()
    },
    // 会话树：一个会话的 Litch 父子关系建立了、脱离了。只发给声明了 sessionTree 的连接
    'litch/thread/lineage/updated': ({ threadId, lineage }) =>
      patchThread(threadId, { litchLineage: lineage ?? undefined }),
    // 会话树：子会话交来的回报进了这个会话的队列、交给了模型（整份）。对话区末尾当场画排着的
    'litch/thread/pending/changed': ({ threadId, litchPendingRequests, litchDelegatedResponses }) =>
      patchThread(threadId, { litchPendingRequests, litchDelegatedResponses } as Partial<Thread>),
    'litch/thread/queuedNotes/updated': ({ threadId, notes }) =>
      patchThread(threadId, { litchQueuedNotes: notes.length > 0 ? notes : undefined }),
    // Claude 会话里 Litch 工具的加载情况变了（整份）。只发给声明了 toolLoading 的连接；界面不显示，留作诊断
    'litch/thread/toolLoading/changed': ({ threadId, toolLoading }) =>
      patchThread(threadId, { litchToolLoading: toolLoading } as Partial<Thread>),
    // 后台任务的集合变了（整份）。只发给声明了 backgroundTasks 的连接；没打开过的会话也发，侧栏要标
    // 空集合也保留独立引用：即使原先没任务，也要能辨别载入期间收到过清空。投影仍按空集合显示。
    'litch/thread/background/changed': ({ threadId, ...litchBackground }) =>
      patchThread(threadId, { litchBackground }),
  }

  const route = (method: string, params: unknown) => {
    peeks.observe(method, params)
    const handler = (routes as Record<string, ((params: never) => void) | undefined>)[method]
    if (handler) {
      causedBy(method, () => handler(params as never))
    } else if (causedBy(method, () => live.notification(method, params))) {
      // 会话里的事，已经交给打开着的那个会话了。子代理线程的回合开始、结束另记一份：
      // 父会话的子代理列表照它写状态，子线程自己开没开着都一样
      if (method === 'turn/started' || method === 'turn/completed') {
        const { threadId, turn } = params as { threadId: string; turn: Turn }
        if (agentThreads.has(threadId)) agentThreads.turn(threadId, turn)
      }
    } else if (!unknownNotes.has(method)) {
      // 不认识的通知只记一次就丢掉，绝不因此刷新整张表
      unknownNotes.add(method)
      log(`不处理的通知：${method}`)
    }
    // 先让已载入的视图撤销审批，再收尾；未打开或还在载入的会话也不能漏掉。
    if (method === 'turn/completed') {
      const { threadId, turn } = params as { threadId: string; turn: Turn }
      toolCalls.turnEnded(threadId, turn.id)
    }
  }

  const reconcile = async () => {
    const mine = session
    const started = options.clock.now()
    let result = 'ok'
    trace?.('catalog', { phase: 'start' })
    hold()
    try {
      const projects = await loadProjects()
      const listed = await loadSections()
      // 完整模式下这是各个 harness 合并后的列表；当时不可用的 harness 不在里面，它上次的会话留着
      const listing = await loadThreads()
      // 界面要过已归档的那张表：对账时一起重新取
      const shelved = archived ? await loadThreads(true) : null
      if (mine !== session) return
      setWorkspaces(projects, listed)
      setThreads(listing)
      await loadReadStates([...threads.keys()])
      if (mine !== session) return
      if (shelved) setArchived(shelved)
      catalogError = null
      hooks.sidebar(sidebar())
      terminals.regroup()
      // 和对面对过了，不再是上次留下的那份
      const fresh = stale
      stale = false
      syncDevice(fresh)
      saveSoon()
    } catch (error) {
      result = 'failed'
      if (mine !== session) return
      log(`取会话目录失败：${String(error)}`)
      catalogError = phrase('device.catalogFailed', {
        message: error instanceof Error ? error.message : String(error),
      })
      syncDevice()
    } finally {
      trace?.('catalog', {
        phase: 'end',
        result: mine === session ? result : 'superseded',
        elapsedMs: options.clock.now() - started,
      })
      unhold(mine)
    }
  }

  const reloadProjects = async () => {
    const mine = session
    try {
      const projects = await loadProjects()
      const listed = await loadSections()
      if (mine !== session) return
      setWorkspaces(projects, listed)
      hooks.sidebar(sidebar())
      terminals.regroup()
      saveSoon()
    } catch (error) {
      log(`取工作区失败：${String(error)}`)
    }
  }

  /** 正在重新取工作区的那一趟。null：没有在取 */
  let refreshing: Promise<void> | null = null
  /** 取的途中又有人要取：这一次取完再取一遍，免得拿到的是改动之前的 */
  let refreshAgain = false

  /**
   * 重新取一遍工作区，侧栏整份换掉（会话归到哪个工作区是按整张表算的）。
   * 同时来的几次合成一趟：自己改完要取、对面的通知到了也要取，常常是前后脚
   */
  const refreshProjects = (): Promise<void> => {
    if (refreshing) {
      refreshAgain = true
      return refreshing
    }
    const run = async () => {
      do {
        refreshAgain = false
        await reloadProjects()
      } while (refreshAgain)
    }
    refreshing = run().finally(() => {
      refreshing = null
    })
    return refreshing
  }

  /**
   * 设备服务声明了报自己的来历，这一次的应答里却没有：设备进程刚起来、主进程的第一条状态还没送到它那里
   * （协议扩展 deviceService 里写明了有这一小会儿，没有就是“还不知道”）。来历没有变化通知，只能隔一会儿再问：
   * 问到了补上；问了几次都没有就算了，下次连上再说。连接断了、换了一条，这一趟就作废
   */
  const askServiceLater = (mine: number, attempt: number) => {
    askingService = options.clock.setTimer(() => {
      askingService = null
      if (mine !== session) return
      link.request('runtime/info', {}).then(
        (info) => {
          if (mine !== session) return
          const found = isDeviceRuntime(info) ? projectService(info.device.service) : null
          if (found) {
            service = found
            serviceDue = false
            tellUpgrader()
            hooks.device(view())
          } else if (attempt < SERVICE_ASKS) askServiceLater(mine, attempt + 1)
          else {
            // 问了几次都没有：当作它不报
            serviceDue = false
            tellUpgrader()
            hooks.device(view())
          }
        },
        (error: unknown) => {
          if (mine === session) log(`补问设备服务的来历失败：${String(error)}`)
        },
      )
    }, SERVICE_ASK_MS * attempt)
  }

  /** 握手之后：认出对面是谁，再做全量对账 */
  const identify = async (retryMs = IDENTIFY_RETRY_MS) => {
    const mine = session
    let info: DeviceRuntimeInfo | RuntimeInfoResponse | null
    try {
      info = await link.request(
        'runtime/info',
        {},
        {
          // SSH 一批数据可能带着应答及后续通知；必须在应答帧处截断，不能等 await 恢复。
          received: () => {
            if (mine !== session) return
            pendingHarnesses.clear()
            held ??= []
          },
        },
      )
      if (!info || (!isDeviceRuntime(info) && typeof info.engine !== 'string'))
        throw new Error('runtime/info 应答没有设备或引擎信息')
    } catch (error) {
      if (mine !== session) return
      if (!lacksMethod(error)) {
        // 收不到能力声明不等于不支持。保持上次的投影，等这条连接能应答再全量对账。
        log(`问对面是谁失败：${String(error)}`)
        held = null
        if (!identificationSlow) {
          identificationSlow = true
          hooks.device(view())
        }
        retryIdentification = options.clock.setTimer(() => {
          retryIdentification = null
          if (mine === session) void identify(Math.min(retryMs * 2, IDENTIFY_RETRY_MAX_MS))
        }, retryMs)
        return
      }
      // 原生 Codex 不认识 runtime/info；只有明确的“不支持”应答才走这条路。
      info = null
    }
    if (mine !== session) return
    held ??= []
    // 已取得对面的声明，可以清掉上次连接的能力，按这一份重建。
    terms.clear()
    sessionCapabilities.clear()
    serviceDue = false
    nativeDirect = false
    fileAttachmentsSupported = false
    fileDownloadSupported = false
    realpathSupported = false
    shortMediaSupported = false
    fileBrowserSupported = false
    filePreviewSupported = false
    browserUploadSupported = false
    remoteChromeSupported = false
    remoteChrome = undefined
    mediaImagesSupported = false
    turnNotices = false
    readStateSupported = false
    uiLanguageSupported = false
    singleAgyLangs.clear()
    readStates.clear()
    pathsSupported = false
    if (info) {
      if (isDeviceRuntime(info)) {
        // 设备服务：一条连接里有多个 harness，各自的名字、版本、状态由它声明
        // 设备级的工作区：它声明了这项扩展的，每次连上都重新去取（上次说没有的，可能是升级之前的事）；
        // 没有声明的退回“问一次、记住”。上一次连的不是设备服务的话，那时认的也不算数
        const declares = info.device.extensions?.includes(EXTENSION.deviceWorkspaces) === true
        if (declares || mode !== 'full') hasProjects = null
        mode = 'full'
        turnNotices = info.device.extensions?.includes(EXTENSION.turnNotices) === true
        readStateSupported = info.device.extensions?.includes(EXTENSION.threadReadState) === true
        uiLanguageSupported = info.device.extensions?.includes(EXTENSION.uiLanguage) === true
        fileAttachmentsSupported =
          info.device.extensions?.includes(EXTENSION.fileAttachments) === true
        fileDownloadSupported = info.device.extensions?.includes(EXTENSION.fileDownload) === true
        realpathSupported = info.device.extensions?.includes(EXTENSION.fileRealpath) === true
        shortMediaSupported = info.device.extensions?.includes(EXTENSION.shortMedia) === true
        fileBrowserSupported = info.device.extensions?.includes(EXTENSION.fileBrowser) === true
        filePreviewSupported = info.device.extensions?.includes(EXTENSION.filePreview) === true
        browserUploadSupported = info.device.extensions?.includes(EXTENSION.browserUpload) === true
        remoteChromeSupported = info.device.extensions?.includes(EXTENSION.remoteChrome) === true
        if (remoteChromeSupported)
          void link.request(REMOTE_CHROME_STATUS, {}).then(
            (status) => {
              if (mine !== session) return
              remoteChrome = status
              hooks.device(view())
            },
            (error) => log(`无法读取设备 Chrome 状态：${String(error)}`),
          )
        mediaImagesSupported = info.device.extensions?.includes(EXTENSION.mediaImages) === true
        configurable = info.device.extensions?.includes(EXTENSION.harnessConfig) === true
        harnesses = info.harnesses.map((entry) => withConfig(harnessFromInfo(entry)))
        for (const entry of info.harnesses) remember(entry.id, termsOf(entry))
        // 设置接口有没有，看它声明的扩展，不看版本号
        manageable = info.device.extensions?.includes(EXTENSION.deviceSettings) === true
        modelRankingSupported =
          MODEL_RANKING_ENABLED && info.device.extensions?.includes(EXTENSION.modelRanking) === true
        powerSupported = info.device.extensions?.includes(EXTENSION.devicePower) === true
        recoverySupported = info.device.extensions?.includes(EXTENSION.turnRecovery) === true
        reattachable = info.device.extensions?.includes(EXTENSION.deviceProcesses) === true
        schedulable = info.device.extensions?.includes(EXTENSION.deviceTasks) === true
        externalSourcesSupported =
          info.device.extensions?.includes(EXTERNAL_SOURCES_EXTENSION) === true
        feishuSupported = info.device.extensions?.includes(FEISHU_EXTENSION) === true
        dingtalkSupported = info.device.extensions?.includes(DINGTALK_EXTENSION) === true
        reviewsSupported = info.device.extensions?.includes(REVIEWS_EXTENSION) === true
        autostartSupported = info.device.extensions?.includes(DEVICE_AUTOSTART_EXTENSION) === true
        suggestionsOn = info.device.extensions?.includes(EXTENSION.suggestionInbox) === true
        pathsSupported = info.device.extensions?.includes(PATH_PICKER_EXTENSION) === true
        projectPermissionsOn =
          info.device.extensions?.includes(EXTENSION.harnessProjectPermissions) === true
        timedApprovalsOn = info.device.extensions?.includes(TIMED_APPROVALS_EXTENSION) === true
        managerTimedApprovalsOn =
          info.device.extensions?.includes(MANAGER_TIMED_APPROVALS_EXTENSION) === true
        managersOn = info.device.extensions?.includes(EXTENSION.manager) === true
        managerFeatures = {
          resetTarget: info.device.extensions?.includes(EXTENSION.managerResetTarget) === true,
          paging: info.device.extensions?.includes(EXTENSION.managerPaging) === true,
          issues: info.device.extensions?.includes(EXTENSION.managerIssues) === true,
          issueDiscussions:
            info.device.extensions?.includes(EXTENSION.managerIssueDiscussions) === true,
          issueWaiting: info.device.extensions?.includes(EXTENSION.managerIssueWaiting) === true,
          // 第二版依赖第一版 issue：只声明 V2 不声明 issues 的设备当作不支持
          issueV2:
            info.device.extensions?.includes(EXTENSION.managerIssues) === true &&
            info.device.extensions?.includes(EXTENSION.managerIssueV2) === true,
          issueChat:
            info.device.extensions?.includes(EXTENSION.managerIssues) === true &&
            info.device.extensions?.includes(EXTENSION.managerIssueV2) === true &&
            info.device.extensions?.includes(EXTENSION.managerIssueChat) === true,
          feedback: info.device.extensions?.includes(EXTENSION.managerFeedback) === true,
          posts: info.device.extensions?.includes(EXTENSION.managerPosts) === true,
          ignore: info.device.extensions?.includes(EXTENSION.managerIgnore) === true,
          requestIgnore: info.device.extensions?.includes(EXTENSION.managerRequestIgnore) === true,
        }
        sessionTree = info.device.extensions?.includes(EXTENSION.sessionTree) === true
        reportControl =
          sessionTree && info.device.extensions?.includes(EXTENSION.sessionReportControl) === true
        ignoreQuestions =
          sessionTree && info.device.extensions?.includes(EXTENSION.sessionQuestionIgnore) === true
        pairable = info.device.extensions?.includes(EXTENSION.devicePairing) === true
        approvalsOn = info.device.extensions?.includes(EXTENSION.clientApprovals) === true
        machineApprovalsOn = info.device.extensions?.includes(MACHINE_APPROVALS) === true
        machineApprovalSigningOn =
          machineApprovalsOn && info.device.extensions?.includes(MACHINE_APPROVAL_SIGNING) === true
        machineApprovalControlsOn =
          machineApprovalSigningOn &&
          info.device.extensions?.includes(MACHINE_APPROVAL_CONTROLS) === true
        installable = info.device.extensions?.includes(EXTENSION.harnessInstall) === true
        worktreesOn = info.device.extensions?.includes(EXTENSION.worktrees) === true
        // 在跑的是哪一份服务：握手时声明过才给，旧版的设备服务不报
        activitySupported = info.device.extensions?.includes(EXTENSION.serviceActivity) === true
        service = projectService(info.device.service)
        serviceDue =
          service === null && info.device.extensions?.includes(EXTENSION.deviceService) === true
        home = typeof info.device.home === 'string' ? info.device.home : null
        platform = info.device.os ?? null
        deviceHostname = typeof info.device.hostname === 'string' ? info.device.hostname : null
        deviceZone = typeof info.device.timezone === 'string' ? info.device.timezone : null
      } else {
        // 上一次连的是设备服务的话，那时认的不算数：单个入口有没有这组方法要问了才知道
        if (mode === 'full') hasProjects = null
        remember(harnessFromRuntimeInfo(info).id, termsOf(info))
        mode = 'single'
        activitySupported = false
        fileDownloadSupported = info.extensions?.includes(EXTENSION.fileDownload) === true
        realpathSupported = info.extensions?.includes(EXTENSION.fileRealpath) === true
        shortMediaSupported = info.extensions?.includes(EXTENSION.shortMedia) === true
        fileBrowserSupported = info.extensions?.includes(EXTENSION.fileBrowser) === true
        filePreviewSupported = info.extensions?.includes(EXTENSION.filePreview) === true
        harnesses = [harnessFromRuntimeInfo(info)]
        manageable = false
        reattachable = false
        schedulable = false
        externalSourcesSupported = false
        feishuSupported = false
        dingtalkSupported = false
        reviewsSupported = false
        autostartSupported = false
        suggestionsOn = false
        pathsSupported = false
        projectPermissionsOn = false
        timedApprovalsOn = false
        managerTimedApprovalsOn = false
        managersOn = false
        managerFeatures = {
          feedback: false,
          posts: false,
          ignore: false,
          paging: false,
          requestIgnore: false,
        }
        sessionTree = false
        ignoreQuestions = false
        reportControl = false
        pairable = false
        installable = false
        worktreesOn = false
        configurable = false
        service = null
        home = null
        deviceHostname = null
        deviceZone = null
      }
    } else {
      const state = link.state
      if (state.phase !== 'connected') return
      if (mode === 'full') hasProjects = null
      mode = 'single'
      harnesses = [codexHarness(state.info)]
      nativeDirect = true
      manageable = false
      reattachable = false
      schedulable = false
      suggestionsOn = false
      pathsSupported = false
      projectPermissionsOn = false
      timedApprovalsOn = false
      managerTimedApprovalsOn = false
      managersOn = false
      sessionTree = false
      ignoreQuestions = false
      reportControl = false
      pairable = false
      installable = false
      worktreesOn = false
      configurable = false
      service = null
      home = null
    }
    // 握手应答里有对面的系统；设备服务另外报过的以它为准
    const linked = link.state
    if (mode !== 'full' && linked.phase === 'connected') platform = linked.info.platformOs ?? null
    // 本机：这一次打开传输时换没换版本。外壳在传输打开之前就记好了，这里取到的就是这条连接的
    upgrade = projectUpgrade(config.upgrade?.())
    if (mode === 'full' && manageable) {
      try {
        const current = await link.request('litch/device/settings/read', {})
        if (mine !== session) return
        toolSettings = current
        toolSettings = await migrateToolSettings(
          current,
          options.legacyToolSwitches?.(),
          (params) => link.request('litch/device/settings/write', params),
          () => {
            if (mine === session && !stale) options.clearLegacyToolSwitches?.()
          },
        )
      } catch (error) {
        log(`读取或迁移客户端工具设置失败：${String(error)}`)
      }
      if (mine !== session) return
      if (latestToolSnapshot) acceptToolSettings(latestToolSnapshot)
    }
    if (mode === 'full') {
      for (const [id, info] of pendingHarnesses) {
        const next = withConfig(harnessFromInfo(info))
        const at = harnesses.findIndex((entry) => entry.id === id)
        harnesses = at < 0 ? [...harnesses, next] : harnesses.with(at, next)
        remember(id, termsOf(info))
      }
    }
    pendingHarnesses.clear()
    traceHarnesses()
    identificationSlow = false
    online = true
    everConnected = true
    if (options.machine) {
      options.machine.presence(true)
      // 先查一遍这台设备的情况，建会话时说明里写得准一些（查不到就按握手时知道的写）
      machineFacts().catch(() => {})
    }
    // 上一次连接留下的说明不算数了，对账之后重新算
    gaps.clear()
    catalogError = null
    tellUpgrader()
    setConnection('online', null)
    if (serviceDue) askServiceLater(mine, 1)
    for (const threadId of attachmentViews.keys()) watchAttachments(threadId, true)
    live.resync()
    // 断开那阵结束了的子代理、引擎进程换了停在半路的（入口重启时记成被打断）：回合结束的通知都收不到
    for (const threadId of agentThreads.running()) void askAgentTurn(threadId)
    manage.resync()
    terminals.resync()
    files.resync()
    diffs.resync()
    tasks.resync()
    external.connectionChanged()
    feishu.connectionChanged()
    dingtalk.connectionChanged()
    suggestions.resync()
    projectPermissions.resync()
    timedApprovals.resync()
    managers.resync()
    pairing.resync()
    approvals.resync()
    void resyncMachineCards()
    install.resync()
    worktrees.resync()
    harnessConfig.resync()
    accountLimits.resync()
    await reconcile()
  }

  /** 上一次记下的连接阶段：同一个阶段里报的进度（走到哪一步）不重复记 */
  let tracedPhase: string | null = null
  const traceState = (state: LinkState) => {
    if (!trace || state.phase === tracedPhase) return
    tracedPhase = state.phase
    const failure = state.phase === 'waiting' || state.phase === 'failed' ? state.failure : null
    trace(
      'link',
      {
        phase: state.phase,
        ...('attempt' in state ? { attempt: state.attempt } : {}),
        ...(failure ? { stage: failure.stage, error: traceError(describeText(failure.text)) } : {}),
        ...(state.phase === 'connected' ? { server: state.info.userAgent } : {}),
      },
      failure ? 'warn' : 'info',
    )
  }

  const onState = (state: LinkState) => {
    traceState(state)
    busy = false
    identificationSlow = false
    if (state.phase !== 'connected') {
      session++
      const dropped = online
      online = false
      pendingHarnesses.clear()
      held = null
      holders = 0
      askingService?.()
      askingService = null
      retryIdentification?.()
      retryIdentification = null
      if (dropped) toolCalls.offline()
      if (dropped) peeks.clear()
      if (dropped) machineExec.offline()
      if (dropped) machineFactsCache = null
      if (dropped) {
        if (options.deferredTools) options.deferredTools.disconnect()
        else options.machine?.presence(false)
      }
      if (dropped) live.offline()
      if (dropped) terminals.offline()
      if (dropped) files.offline()
      if (dropped) diffs.offline()
      manage.offline()
      tasks.offline()
      external.connectionChanged()
      feishu.connectionChanged()
      dingtalk.connectionChanged()
      suggestions.offline()
      projectPermissions.resync()
      timedApprovals.resync()
      managers.offline()
      pairing.offline()
      approvals.offline()
      machineCardVersion++
      const removedMachineCards = affectedMachineSessions(allMachineCards())
      machineCards.clear()
      publishMachineCards(removedMachineCards)
      install.offline()
      worktrees.offline()
      harnessConfig.offline()
      accountLimits.offline()
    }
    if (state.phase !== 'connected') {
      tellUpgrader(state.phase === 'failed' ? (state.failure.guide ?? null) : null)
    }
    switch (state.phase) {
      case 'idle':
        setConnection('offline', null)
        return
      case 'connecting':
      case 'handshaking': {
        const next = everConnected || state.attempt > 1 ? 'reconnecting' : 'connecting'
        // 报了走到哪一步就显示那一步；没报的话，重试途中先留着上一次没连上的原因，免得一闪一闪
        const step = state.phase === 'connecting' ? state.step : null
        if (step) setConnection(next, step, state.attempt > 1 ? failure : null)
        else
          setConnection(next, state.attempt > 1 ? note : null, state.attempt > 1 ? failure : null)
        return
      }
      case 'waiting':
        setConnection('reconnecting', state.failure.text, { ...state.failure, retrying: true })
        return
      case 'failed':
        setConnection('error', state.failure.text, { ...state.failure, retrying: false })
        return
      case 'connected':
        session++
        latestToolSnapshot = null
        // 从这一刻到对账结束，通知都先攒着
        held = []
        holders = 0
        void identify()
    }
  }

  /** 立刻重连：连着的时候是丢掉这条连接重新连一次 */
  function retry() {
    if (link.state.phase === 'connected') link.reopen()
    else link.retry()
  }

  const link = createLink({
    open: config.open,
    clock: options.clock,
    clientInfo: options.clientInfo,
    // 握手时声明的：建会话时带的那些，加上只走命令行的 litch_config（本机设备才有）
    clientTools: () => [...toolNamespaces(), ...(options.config ? [CONFIG_NAMESPACE] : [])],
    clientToolsDesktop: () => {
      const desktop = options.machine?.desktop ?? (options.config ? options.desktop : undefined)
      return desktop ? { hostname: desktop.hostname, name: desktop.name ?? desktop.hostname } : null
    },
    state: onState,
    busy(next) {
      if (busy === next) return
      busy = next
      trace?.('connection', { state: connection, busy: next })
      hooks.device(view())
    },
    notification(method, params) {
      if (method === 'litch/harness/status/changed') {
        const update = params as ServerNotifications['litch/harness/status/changed']
        if (online) harnessChanged(update)
        else pendingHarnesses.set(update.harness, update.info)
        return
      }
      // 引擎撤回了一个请求（别处答了、作废了）：正在执行的客户端工具调用不等了。会话里的卡片照常由下面撤
      if (method === 'serverRequest/resolved') {
        const requestId = (params as { requestId?: unknown } | null)?.requestId
        if (requestId !== undefined && requestId !== null) toolCalls.resolved(String(requestId))
      }
      // 设置变了：和会话目录是两回事，不跟着对账攒着（攒着再放会把读到的新值盖回去）
      if (method === DEVICE_SETTINGS_CHANGED) {
        acceptToolSettings((params as DeviceSettingsChangedNotification).snapshot)
        manage.changed(params as DeviceSettingsChangedNotification)
        return
      }
      if (method === MODEL_RANKING.changed) {
        if (modelRankingSupported) manage.rankingChanged(params as ModelRankingSnapshot)
        return
      }
      if (method === DEVICE_POWER_CHANGED) {
        manage.powerChanged(params as DevicePowerStatus)
        return
      }
      // 定时任务：一样和会话目录是两回事，任务模块自己对账、自己攒
      if (suggestions.notification(method, params)) return
      if (projectPermissions.notification(method)) return
      if (timedApprovals.notification(method, params)) return
      if (managers.notification(method, params)) return
      if (external.notification(method, params)) return
      if (feishu.notification(method, params) || dingtalk.notification(method)) return
      if (tasks.notification(method, params)) return
      // 扫码绑定手机：配对的状态、已绑定的手机
      if (pairing.notification(method, params)) return
      // 手机批准：卡片变了（手机）、手机答了（桌面端）
      if (method === REMOTE_CHROME_CHANGED && remoteChromeSupported) {
        remoteChrome = params as RemoteChromeStatus
        hooks.device(view())
        return
      }
      if (approvals.notification(method, params)) return
      if (
        machineApprovalsOn &&
        (method === MACHINE_NOTICE.changed ||
          method === MACHINE_NOTICE.changedSigned ||
          method === MACHINE_NOTICE.changedControls)
      ) {
        const expected = machineApprovalControlsOn
          ? MACHINE_NOTICE.changedControls
          : machineApprovalSigningOn
            ? MACHINE_NOTICE.changedSigned
            : MACHINE_NOTICE.changed
        if (method !== expected) return
        const update = params as { threadId: string; cards: MachineApprovalCard[] }
        machineCardVersion++
        publishMachineCards(putMachineCards(update.threadId, update.cards))
        return
      }
      if (machineApprovalsOn && method === MACHINE_NOTICE.stop) {
        if (options.deferredTools) options.deferredTools.stop(params as MachineApprovalKey)
        else options.machine?.stopDeferred?.(params as MachineApprovalKey)
        return
      }
      // 给 harness 安装：任务的状态和日志
      if (install.notification(method, params)) return
      // 供应商、登录变了：问过的模型清单作废（Claude 的选单按能用的供应商拼，账号登没登录也算）
      if (method === HARNESS_CONFIG_NOTIFICATION.changed) {
        const { harness, part } = params as { harness?: string; part?: string }
        if (part === 'providers' && harness) composeCache.delete(mode === 'full' ? harness : '')
      }
      // 工作树：建成、换了主人、删了、恢复了
      if (worktrees.notification(method, params)) return
      // harness 详情设置：配置变了、登录有进展
      if (harnessConfig.notification(method, params)) return
      // 账号额度变了
      if (accountLimits.notification(method, params)) return
      // 差异面板在设备上跑的命令结束了、它盯着的路径变了：先认它自己起的那些，剩下的进程通知才是终端的
      if (files.notification(method, params)) return
      if (diffs.notification(method, params)) return
      // litch_machine 起的进程（执行器的、现查设备情况的）也不是终端的
      if (machineExec.notification(method, params)) return
      if (machineProcess(method, params)) return
      // 终端的输出和进程的增减：量大、和会话目录无关，不经下面那几道
      if (terminals.notification(method, params)) return
      // 设置通知也可能携带会话对象，与目录更新按接收顺序一起放出。
      if (method in routes || method === 'thread/settings/updated') {
        if (held) held.push(() => route(method, params))
        // 身份重试可能一直没结果；等待期间不攒目录通知，恢复时直接全量取。
        else if (!identificationSlow) route(method, params)
      } else route(method, params)
    },
    request(method, params, id) {
      if (method === MACHINE.verify)
        return machineApprovalSigningOn && online && options.deferredTools
          ? options.deferredTools.verify(params).then((accepted) => ({ accepted }))
          : machineApprovalSigningOn && online && options.machine?.verifyDeferred
            ? options.machine.verifyDeferred(params).then((accepted) => ({ accepted }))
            : undefined
      if (method === REMOTE_CHROME_APPROVAL && !remoteChromeSupported) return undefined
      return toolCalls.serverRequest(method, params, id) ?? live.serverRequest(method, params, id)
    },
    log,
    ...(trace ? { trace } : {}),
  })

  // 消息里提到的会话（输入框里 @ 的）：侧栏里认得的补上 harness、目录、状态，读不到时替模型读一次附摘录
  const mentionHost: MentionHost = {
    summary(threadId) {
      const thread = threads.get(threadId)
      return thread ? summaryOf(thread) : undefined
    },
    async read(threadId) {
      const deadline = options.clock.now() + MENTION_READ_MS
      const timeout = () => ({ timeoutMs: Math.max(1, deadline - options.clock.now()) })
      const { thread } = await link.request(
        'thread/read',
        { threadId, includeTurns: false },
        timeout(),
      )
      try {
        const page = await link.request(
          'thread/turns/list',
          {
            threadId,
            limit: 1,
            sortDirection: 'desc',
            itemsView: 'full',
          },
          timeout(),
        )
        return { ...thread, turns: [...page.data].reverse() }
      } catch (error) {
        if (!lacksPaging(error)) throw error
        return (await link.request('thread/read', { threadId, includeTurns: true }, timeout()))
          .thread
      }
    },
    log,
  }

  // 直连原生 codex：建会话、恢复、分叉之前把规则和 config.toml 那段拼成开发者指令（经设备服务的由设备进程补）
  const directInstructions = createDirectInstructions({
    clock: options.clock,
    ...(options.codexThreads ? { store: options.codexThreads } : {}),
    ask: (method, params) => link.request(method as never, params as never),
    specs: (namespaces) =>
      clientToolSpecs(namespaces, {
        machine: machineSpec(),
        desktopPlatform: options.tools?.platform?.() ?? null,
        computerActions: true,
        browserActions: true,
      }),
    cwdOf: (threadId) => threads.get(threadId)?.cwd ?? null,
    log,
  })

  const live = createLiveSessions({
    beforeInput: (sessionId) => managers.beforeInput(sessionId),
    recoverySupported: () => mode === 'full' && recoverySupported,
    deviceId: config.id,
    clock: options.clock,
    online: () => online,
    harnessFor: harnessOf,
    owner(sessionId) {
      const thread = threads.get(sessionId) ?? archived?.get(sessionId)
      return thread ? harnessOf(thread) : null
    },
    ready: harnessReady,
    sole: () => (mode === 'full' ? null : (harnesses[0]?.id ?? null)),
    harnessName,
    declared: (id, sessionId): HarnessAbilities | null => {
      const caps = capabilitiesFor(sessionId)
      return caps
        ? abilitiesOf(caps.features, id)
        : (harnesses.find((entry) => entry.id === id)?.abilities ?? null)
    },
    terms: (id, sessionId) => {
      const caps = capabilitiesFor(sessionId)
      return caps ? termsOf(caps) : (terms.get(id) ?? null)
    },
    shelved: isArchived,
    archiveFound: (sessionId) => shelve(sessionId, undefined, false),
    agentsOf: (sessionId) => agentThreads.list(sessionId),
    agentParent: (sessionId) => agentThreads.parent(sessionId),
    async request(method, params, requestOptions) {
      const prepared = nativeDirect ? directInstructions.prepare(method, params) : null
      if (!prepared) return link.request(method, params, requestOptions)
      const { params: ready, remember } = await prepared
      const result = await link.request(method, ready as typeof params, requestOptions)
      remember(result)
      return result
    },
    touched(sessionId, said) {
      const thread = threads.get(sessionId)
      if (!thread) return
      upsertThread({
        ...thread,
        // 对面是拿第一句话当会话的预览的，但不会为此发通知：这边先照着填上
        preview: thread.preview || said || '',
        updatedAt: Math.floor(options.clock.now() / 1000),
      })
    },
    started: (thread) => upsertThread(keepKnownBackground(thread)),
    beginBackgroundLoad(sessionId) {
      // 只比较集合引用，标题、已读、前台状态等无关变化不阻止补回。通知每次整份替换（包括清空）。
      const before = backgroundOf(threads.get(sessionId))
      return ({ thread, method }) => {
        const next = backgroundOf(thread)
        if (
          thread.id !== sessionId ||
          !Array.isArray(next?.tasks) ||
          next.tasks.some((task) => !task?.id || !task.status)
        )
          return
        const apply = () => {
          const known = threads.get(sessionId)
          if (!known) return
          const current = backgroundOf(known)
          // 对账的列表可能恰好漏了这个字段；有明确集合时才按引用判断是否已更新。
          if (current && (current !== before || JSON.stringify(current) === JSON.stringify(next)))
            return
          // 已有终态的同一任务不能被迟到的运行中快照重新点亮。
          if (
            before?.tasks.some(
              (task) =>
                task.status !== 'running' &&
                next.tasks.some((entry) => entry.id === task.id && entry.status === 'running'),
            )
          )
            return
          causedBy(method, () => patchThread(sessionId, { litchBackground: next }))
        }
        if (held) held.push(apply)
        else apply()
      }
    },
    turnStateChanged(sessionId, running) {
      const known = threads.get(sessionId)
      if (!known || (known.status?.type === 'active') === running) return
      // 已有 active 中的审批/提问标记更具体，运行回合不能把它覆盖成普通运行。
      // 这里只同步目录；工具调用仍由原始完成事件按回合收尾，不能提前按整条会话撤销。
      if (running) {
        peeks.forget(sessionId)
        restarted.delete(sessionId)
      } else if (!readStateSupported && !live.watched(sessionId)) unread.add(sessionId)
      patchThread(sessionId, {
        status: running ? { type: 'active', activeFlags: [] } : { type: 'idle' },
        updatedAt: Math.floor(options.clock.now() / 1000),
      })
    },
    rememberCapabilities,
    threadScoped: (id) => capabilitiesFor(id) != null,
    ...(options.views ? { views: options.views } : {}),
    ...(options.pendingInputs ? { pendingInputs: options.pendingInputs } : {}),
    speeds: {
      speed: (sessionId) => speeds.get(sessionId) ?? null,
      setSpeed(sessionId, speed) {
        if (speed === null) speeds.delete(sessionId)
        else speeds.set(sessionId, speed)
        saveSoon()
      },
    },
    turnEnded(sessionId, turnId) {
      diffs.turnEnded(sessionId)
      toolCalls.turnEnded(sessionId, turnId)
    },
    interrupting: (sessionId) => toolCalls.interrupted(sessionId),
    uiLanguageField,
    async syncSingleAgyLanguage(threadId: string, harness: HarnessId | null, created = false) {
      if (mode !== 'single' || harness !== 'agy') return
      const lang = normalizeUiLanguage(options.uiLanguage?.()) ?? 'en'
      if (created) {
        singleAgyLangs.set(threadId, lang)
        return
      }
      if (singleAgyLangs.get(threadId) === lang) return
      const declared = terms.get(harness)
      if (declared && !declared.extensions.includes(EXTENSION.clientTools)) return
      const base = sessionClientTools(
        clientToolSpecs(
          [
            ...toolNamespaces(),
            ...(schedulable ? [CLIENT_TOOL_NAMESPACE.tasks] : []),
            ...(sessionTree ? [CLIENT_TOOL_NAMESPACE.sessions] : []),
          ],
          { machine: machineSpec() },
        ),
        harness,
        switchesOf(harness),
        {
          machine: machineSpec(),
          desktopPlatform: options.tools?.platform?.() ?? null,
          computerActions: true,
          browserActions: true,
        },
        deviceMachineEnabled(toolSettings?.snapshot.values),
      )
      const dynamicTools = withToolSummaryLanguage(base, lang)
      try {
        await link.request('thread/resume', {
          threadId,
          excludeTurns: true,
          dynamicTools,
        } as never)
        singleAgyLangs.set(threadId, lang)
      } catch {
        // 存量固化底座或旧入口不支持原地覆写时不打断发送。
      }
    },
    dynamicTools(harness) {
      // 按声明给：引擎在 runtime/info 的 extensions 里报了 clientTools 才带（dsh 不认这个参数；
      // 还没接上客户端工具的引擎也不报）。没有声明的是更早的适配器，那时只有 dsh 不认
      const declared = harness === null ? undefined : terms.get(harness)
      if (declared ? !declared.extensions.includes(EXTENSION.clientTools) : harness === 'dsh') {
        return null
      }
      // litch_machine 的说明按会话生成：开头写这个会话在哪台、桌面端是哪台；litch_computer 的说明按桌面的平台挑。
      // litch_tasks、litch_sessions 的执行方是设备服务自己：设备列了 deviceTasks、声明了会话树就各自带上，
      // 和这台桌面能执行什么无关（握手时不声明它们，toolNamespaces 里也没有）。
      // litch_manager 只由设备在建经理时注入，普通会话和子线不能继承。
      // 最后是呈现风格（不带工具，只有 instructions；原生 codex 不带，client-tools-presentation.mts）
      // 内置浏览器、Computer Use 在这个 harness 上关着的不带（模型看不到，也省提示词）；调用时还会再查一次
      const assembled = sessionClientTools(
        clientToolSpecs(
          [
            ...toolNamespaces(),
            ...(schedulable ? [CLIENT_TOOL_NAMESPACE.tasks] : []),
            ...(sessionTree ? [CLIENT_TOOL_NAMESPACE.sessions] : []),
          ],
          { machine: machineSpec() },
        ),
        harness,
        switchesOf(harness),
        {
          machine: machineSpec(),
          desktopPlatform: options.tools?.platform?.() ?? null,
          computerActions: true,
          browserActions: true,
        },
        deviceMachineEnabled(toolSettings?.snapshot.values),
      )
      const finalTools =
        mode === 'single' && harness === 'agy'
          ? withToolSummaryLanguage(assembled, normalizeUiLanguage(options.uiLanguage?.()))
          : assembled
      return finalTools as import('../../../protocol/src/client-tools.mjs').ClientToolNamespaceSpec[]
    },
    sessionTree: () => sessionTree,
    turnDiff: (sessionId, turnId, diff) => diffs.turnDiff(sessionId, turnId, diff),
    log,
  })

  /** 这台桌面执行客户端工具（内置浏览器、Computer Use）的调用：开关、交给主进程、卡片、收尾（tool-calls.mts） */
  const toolCalls = createToolCalls({
    uploadRead(params) {
      if (!browserUploadSupported)
        return Promise.reject(
          new Error('The session device needs an update to support remote browser uploads.'),
        )
      return link.request('litch/browserUpload/read', params, { timeoutMs: 30_000 })
    },
    async fullAccess(threadId) {
      // 恢复响应是引擎的权威设置；后台会话和远程调用不能靠界面当前选中的预设判断。
      try {
        const settings = await link.request('thread/resume', { threadId, excludeTurns: true })
        const profile = settings.activePermissionProfile
        const named = typeof profile === 'string' ? profile : profile?.id
        if (named) return named === ':danger-full-access'
        return settings.sandbox?.type === 'dangerFullAccess'
      } catch {
        return false
      }
    },
    timedApproval: (threadId, category) => timedApprovals.active(threadId, category) !== null,
    deviceId: config.id,
    clock: options.clock,
    hub: options.tools ?? {
      namespaces: () => [],
      call: () => {},
      cancel: () => {},
      answer: () => {},
      phoneAnswer: () => {},
      turnEnded: () => {},
      notify: () => {},
      config: async () => ({ ok: false, reason: 'no desktop shell' }),
    },
    device: (): ToolInvocation['device'] => ({
      id: config.id,
      // 核心不认识语言：本机的名字是一句“本机”，给执行器的是主机标识
      name: typeof name === 'string' ? name : config.host,
      kind: config.kind,
      target: sshTarget(config.target),
    }),
    allowed(namespace, harness) {
      const which = SWITCHED[namespace]
      return which === undefined || switchesOf(harness)[which]
    },
    context(threadId) {
      const thread = threads.get(threadId) ?? archived?.get(threadId)
      return {
        sessionTitle:
          thread && typeof threadTitle(thread) === 'string'
            ? (threadTitle(thread) as string)
            : null,
        harness: thread ? harnessOf(thread) : mode === 'full' ? null : (harnesses[0]?.id ?? null),
        cwd: thread?.cwd || null,
      }
    },
    showAsk(place: ToolAskPlace, answer) {
      // 带桌面端号的登录卡片同时挂到设备上给手机看；这边答了、撤了都收掉
      const phone = approvals.ask(place)
      const drop = askInSession(place, (picked) => {
        phone?.()
        answer(picked)
      })
      return () => {
        phone?.()
        drop()
      }
    },
    ...(options.machine ? { machine: machineCalls(options.machine) } : {}),
    ...(options.deferredTools ? { deferredAccess: options.deferredTools } : {}),
    ...(options.config ? { config: options.config } : {}),
    log,
  })

  /**
   * 在会话的对话里出一张客户端工具的卡片（和审批卡片同一处），侧栏那一行打上“等待”。
   * 用户答了、或者卡片被撤了（null）调 answer；返回的函数撤掉卡片
   */
  const askInSession = (
    place: ToolAskPlace,
    answer: (picked: ToolAnswer | null, note: string | null) => void,
  ): (() => void) => {
    const request = {
      id: `litch-ask:${place.askId}`,
      kind: 'clientAsk' as const,
      itemId: null,
      device: { name, kind: config.kind, host: config.host },
      tool: { namespace: place.namespace, name: place.tool },
      ask: place.ask,
      options: clientAskOptions(place.ask),
    }
    markAsking(place.threadId, 1)
    let counted = true
    const uncount = () => {
      if (!counted) return
      counted = false
      markAsking(place.threadId, -1)
    }
    const drop = live.clientAsk(place, request, (picked, note) => {
      uncount()
      answer(picked, note)
    })
    return () => {
      uncount()
      drop()
    }
  }

  /** litch_machine 的卡片编号（和主进程给的卡片标识分开） */
  let machineAskSeq = 0

  /**
   * litch_machine 的调用交给核心的接线。卡片放哪（08 号 4.2）：回合里的调用、命令行调用里会话在这台设备上找得到的，
   * 放进那个会话的对话；找不到会话的交给接线放进全局待处理
   */
  function machineCalls(machine: DeviceMachine) {
    return {
      call(input: MachineCallInput) {
        const { threadId } = input
        const known =
          threadId !== null &&
          (input.turnId !== null || threads.has(threadId) || archived?.has(threadId) === true)
        const session: MachineSessionAsk | null =
          known && threadId !== null
            ? (ask, answer) =>
                askInSession(
                  {
                    threadId,
                    turnId: input.turnId ?? '',
                    callId: input.callId,
                    askId: `machine-${config.id}-${++machineAskSeq}`,
                    namespace: CLIENT_TOOL_NAMESPACE.machine,
                    tool: input.tool,
                    ask,
                  },
                  answer,
                )
            : null
        return machine.call(input, session)
      },
      turnEnded: (threadId: string, turnId: string) => machine.turnEnded(threadId, turnId),
    }
  }

  // —— litch_machine：这台设备作为“会话所在的那台”时用的 ——

  /** 建会话时声明、握手时报的命名空间：主进程能执行的，加上核心自己执行的 litch_machine（只有远程设备） */
  const toolNamespaces = (): string[] => [
    ...(options.tools?.namespaces() ?? []),
    ...(options.machine ? [CLIENT_TOOL_NAMESPACE.machine] : []),
  ]

  /** 执行器在这条连接上起的进程的通知交给它们（MachineTarget.onProcessNotification） */
  const machineWatchers = new Set<(method: string, params: unknown) => boolean>()
  const machineProcess = (method: string, params: unknown): boolean => {
    if (method !== 'process/outputDelta' && method !== 'process/exited') return false
    for (const watcher of [...machineWatchers]) if (watcher(method, params)) return true
    return false
  }

  const machineLink: MachineDeviceLink = {
    online: () => online,
    request(method, params, requestOptions) {
      if (!online) return Promise.reject(new ChannelError('offline', '设备未连接'))
      return link.request(method, params, requestOptions)
    },
    onProcessNotification(handler) {
      machineWatchers.add(handler)
      return () => {
        machineWatchers.delete(handler)
      }
    },
  }

  /** 现查设备情况用的（不经 shell 起 sh，输出很短） */
  const machineExec = createExec({
    clock: options.clock,
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
  })
  let machineFactsCache: { at: number; facts: MachineFacts } | null = null
  let machineFactsLoading: Promise<MachineFacts> | null = null

  const probeFacts = async (): Promise<MachineFacts> => {
    const label = typeof name === 'string' ? name : config.host
    let lines: string[] = []
    try {
      const result = await machineExec.run(['sh', '-c', FACTS_SCRIPT], {
        cwd: home ?? '/',
        capBytes: 8192,
        timeoutMs: FACTS_TIMEOUT_MS,
      })
      if (result.exitCode === 0) lines = result.stdout.split('\n').map((line) => line.trim())
    } catch (error) {
      log(`查设备情况没成：${String(error)}`)
    }
    const [hostname, kernel, arch, user, homeDir, shell, release] = lines
    const facts: MachineFacts = {
      name: label,
      hostname: hostname || deviceHostname || hostOf(config.host),
      system: systemOf(kernel ?? '', release ?? '', arch ?? '') || osName(platform),
      user: user ?? '',
      home: homeDir || home || '',
      shell: shell ?? '',
    }
    // 查到了才记着；没查到的这一次凑合用，下次再查
    if (lines.length > 0) machineFactsCache = { at: options.clock.now(), facts }
    return facts
  }

  const machineFacts = (): Promise<MachineFacts> => {
    if (!online) return Promise.reject(new ChannelError('offline', '设备未连接'))
    const cached = machineFactsCache
    if (cached && options.clock.now() - cached.at < FACTS_TTL_MS) {
      return Promise.resolve({
        ...cached.facts,
        name: typeof name === 'string' ? name : config.host,
      })
    }
    machineFactsLoading ??= probeFacts().finally(() => {
      machineFactsLoading = null
    })
    return machineFactsLoading
  }

  /** 建会话时写进 litch_machine 说明的两台。不知道这台的主机名时是 null，说明里不写具体的机器 */
  const machineSpec = (): MachineSpecContext | null => {
    const machine = options.machine
    if (!machine) return null
    const known = machineFactsCache?.facts
    const hostname = known?.hostname || deviceHostname || hostOf(config.host)
    if (!hostname) return null
    return {
      session: {
        name: typeof name === 'string' ? name : config.host,
        hostname,
        system: known?.system || osName(platform),
      },
      desktop: {
        name: machine.desktop.name ?? machine.desktop.hostname,
        hostname: machine.desktop.hostname,
        system: machine.desktop.system,
      },
    }
  }

  const organize = createOrganizer({
    online: () => online,
    capable: () => hasProjects === true,
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
    fail: (error) => fail(error),
    projects: () => rawProjects,
    home: () => home,
    sections: () => sections,
    reload: () => refreshProjects(),
    thread: (sessionId) => threads.get(sessionId),
    put: (thread) => upsertThread(thread),
    now: () => options.clock.now(),
  })

  const suggestions = createSuggestions({
    deviceId: config.id,
    online: () => online,
    supported: () => suggestionsOn,
    request: () => link.request('litch/suggestions/list', {}),
    log,
  })

  const projectPermissions = createProjectPermissions({
    deviceId: config.id,
    online: () => online,
    supported: () => projectPermissionsOn,
    request: (method, params) => link.request(method, params),
  })
  const timedApprovals = createTimedApprovals({
    deviceId: config.id,
    online: () => online,
    supported: () => timedApprovalsOn,
    managerScopes: () => managerTimedApprovalsOn,
    now: () => options.clock.now(),
    request: (method, params) => link.request(method, params),
    ...(options.machine?.projectTimedGrant
      ? { projectMachine: options.machine.projectTimedGrant }
      : {}),
    log,
  })
  // 名单变了：挂着的、已在授权内的客户端工具卡片当场放行
  timedApprovals.onChange(() => toolCalls.timedApprovalsChanged())
  const managers = createManagers({
    clock: options.clock,
    deviceId: config.id,
    online: () => online,
    supported: () => managersOn,
    features: () => managerFeatures,
    request: (method, params) => {
      if (
        method === 'litch/manager/create' &&
        uiLanguageSupported &&
        params &&
        typeof params === 'object'
      ) {
        const lang = normalizeUiLanguage(options.uiLanguage?.())
        if (lang)
          return link.request(method, {
            ...(params as Record<string, unknown>),
            [UI_LANGUAGE_FIELD]: lang,
          } as never)
      }
      return link.request(method, params)
    },
    fail,
    changed(manager) {
      live.managerStatus(manager.threadId, manager.status)
      for (const oldId of manager.historyThreadIds ?? []) {
        const previous = threads.get(oldId) as (Thread & ManagerThreadFields) | undefined
        if (!previous?.litchManager) continue
        const { litchManager: _mark, ...history } = previous
        upsertThread(history)
      }
      const thread = threads.get(manager.threadId)
      if (thread)
        upsertThread({
          ...thread,
          name: manager.name || thread.name,
          litchManager: { managerId: manager.id, role: 'manager' },
        } as Thread & ManagerThreadFields)
    },
    log,
  })

  const external = createExternalDevice({
    online: () => online,
    now: options.clock.now,
    sourcesSupported: () => externalSourcesSupported,
    autostartSupported: () => autostartSupported,
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
    fail,
  })
  const dingtalk = createDingTalkDevice({
    online: () => online,
    now: options.clock.now,
    supported: () => dingtalkSupported,
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
    fail,
  })
  const feishu = createFeishuDevice({
    online: () => online,
    now: options.clock.now,
    supported: () => feishuSupported,
    reviewsSupported: () => reviewsSupported,
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
    fail,
  })
  const tasks = createTasks({
    deviceId: config.id,
    online: () => online,
    supported: () => schedulable,
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
    fail: (error) => fail(error),
    marksChanged(threadIds) {
      const ops: SidebarOp[] = []
      for (const threadId of threadIds) {
        const thread = threads.get(threadId)
        if (thread) ops.push({ op: 'session.upsert', session: summaryOf(thread) })
      }
      if (ops.length > 0) hooks.sidebarOps(ops)
    },
    log,
  })

  const pairing = createPairing({
    deviceId: config.id,
    kind: config.kind,
    target: () => config.target,
    displayName: () => (typeof name === 'string' ? name : config.host),
    online: () => online,
    supported: () => pairable,
    approvals: () => approvalsOn,
    platform: options.pairing ?? null,
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
    fail: (error) => fail(error),
    log,
  })

  const approvals = createApprovals({
    deviceId: config.id,
    online: () => online,
    supported: () => approvalsOn,
    deviceName: () => (typeof name === 'string' ? name : config.host),
    request: (method, params) => link.request(method, params),
    ...(options.tools ? { phoneAnswer: options.tools.phoneAnswer } : {}),
    fail: (error) => fail(error),
    log,
  })

  const install = createInstall({
    deviceId: config.id,
    now: () => options.clock.now(),
    online: () => online,
    supported: () => installable,
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
    fail: (error) => fail(error),
    log,
  })

  const worktrees = createWorktrees({
    deviceId: config.id,
    online: () => online,
    supported: () => worktreesOn,
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
    fail: (error) => fail(error),
    owned: (threadId, worktree) => patchThread(threadId, { litchWorktree: worktree ?? undefined }),
    log,
  })

  const harnessConfig = createHarnessConfig({
    deviceId: config.id,
    target: () => config.target,
    online: () => online,
    deviceSupported: () => configurable,
    harnessSupported: (harness) =>
      mode === 'full' && harnesses.find((entry) => entry.id === harness)?.configurable === true,
    configurable: () =>
      mode === 'full'
        ? harnesses.filter((entry) => entry.configurable).map((entry) => entry.id)
        : [],
    nameOf: (harness) => harnessName(harness),
    forward: options.forward ?? null,
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
    fail: (error) => fail(error),
    now: () => options.clock.now(),
    log,
  })

  const accountLimits = createAccountLimits({
    deviceId: config.id,
    now: () => options.clock.now(),
    online: () => online,
    aggregated: () => mode === 'full',
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
    log,
  })

  const manage = createManagement({
    deviceId: config.id,
    online: () => online,
    supported: () => manageable,
    powerSupported: () => mode === 'full' && powerSupported,
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
    fail: (error) => fail(error),
    // 任务卡按 harness 的开关存在设备上：不为它另外去读，有人看着设置（设置页那棵树、设备详情）时跟着那一份走
    viewed(snapshot) {
      const before = JSON.stringify(settingValues)
      settingValues = snapshot ? { ...snapshot.values } : null
      if (JSON.stringify(settingValues) !== before) hooks.device(view())
    },
    log,
  })

  const terminals = createTerminals({
    deviceId: config.id,
    clock: options.clock,
    online: () => online,
    durable: () => mode === 'full' && reattachable,
    platform: () => platform,
    home: () => home,
    hasWorkspace: (id) => workspaces.some((workspace) => workspace.id === id),
    workspaceRoot: (id) => workspaces.find((workspace) => workspace.id === id)?.roots[0] ?? null,
    workspaceByRoot: (root) =>
      workspaces.find((workspace) => {
        const first = workspace.roots[0]
        return first !== undefined && samePath(first, root)
      })?.id ?? null,
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
    fail: (error) => fail(error),
    log,
    ...(options.terminalNotes ? { notes: options.terminalNotes } : {}),
  })

  const pathPicker = createPathPicker({
    supported: () => pathsSupported,
    online: () => online,
    request: (params, requestOptions) => link.request('litch/paths/list', params, requestOptions),
    fail: (error) => fail(error),
  })
  const files = createFiles({
    previewSupported: () => filePreviewSupported,
    browserSupported: () => fileBrowserSupported,
    shortMediaSupported: () => shortMediaSupported,
    realpathSupported: () => realpathSupported,
    imagesSupported: () => mediaImagesSupported,
    downloadSupported: () => fileDownloadSupported,
    attachmentsSupported: () => fileAttachmentsSupported,
    clock: options.clock,
    online: () => online,
    platform: () => platform,
    home: () => home,
    knownRoot: (root) => knownRoot(root),
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
    fail: (error) => fail(error),
    log,
  })

  /** 会话所在的设备层工作树（worktrees 扩展挂在会话对象上的）；没有是 null */
  const worktreeOf = (thread: Thread): ThreadWorktree | null =>
    (thread as Thread & { litchWorktree?: ThreadWorktree }).litchWorktree ?? null

  /**
   * 认得的根：工作区的根，会话的工作目录（不属于工作区的会话，面板以它的工作目录为根），
   * 和会话所在的设备层工作树的根（工作树里的会话，面板以工作树为根）
   */
  const knownRoot = (root: string): boolean => {
    if (workspaces.some((workspace) => workspace.roots.some((entry) => samePath(entry, root)))) {
      return true
    }
    for (const thread of threads.values())
      if (samePath(thread.cwd, root) || samePath(worktreeOf(thread)?.path ?? '', root)) return true
    return false
  }

  const diffs = createDiffs({
    clock: options.clock,
    online: () => online,
    platform: () => platform,
    knownRoot,
    startOf(root) {
      for (const thread of threads.values()) {
        const tree = worktreeOf(thread)
        if (!tree || tree.state === 'removed' || !samePath(tree.path, root)) continue
        const branch = tree.baseRef !== 'HEAD' && tree.baseRef !== 'working-tree'
        return { commit: tree.baseCommit, ref: branch ? tree.baseRef : null }
      }
      return null
    },
    turnDiffDeclared(sessionId) {
      const thread = threads.get(sessionId)
      if (!thread) return null
      const owner = harnessOf(thread)
      const caps = capabilitiesFor(sessionId)
      return caps
        ? caps.features?.turnDiff === true
        : (harnesses.find((entry) => entry.id === owner)?.abilities?.turnDiff ?? null)
    },
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
    fail: (error) => fail(error),
    log,
  })

  /**
   * 模型清单。对面没有这个方法就当没有可选的模型，界面不显示选择器。
   * harness 只在完整模式下给：聚合面上这是“针对某个 harness”的请求，要指明问谁
   */
  const listModels = async (harness: HarnessId | null, account?: string): Promise<Model[]> => {
    const models: Model[] = []
    let cursor: string | null = null
    try {
      for (let page = 0; page < MAX_PAGES; page++) {
        const result: ModelListResponse = await link.request('model/list', {
          ...(account ? { litchAgyAccountId: account } : {}),
          cursor,
          limit: PAGE,
          ...(harness === null ? {} : { harness }),
        })
        models.push(...result.data)
        cursor = result.nextCursor
        if (!cursor) break
      }
    } catch (error) {
      if (!(error instanceof RpcError) || !isUnknownMethodError(error.code)) throw error
    }
    return models
  }
  /**
   * 问过的模型清单。键是 harness 的标识：完整模式下每个 harness 各问一遍、各记各的；
   * 单 harness 模式下只有一份，键是空串
   */
  const composeCache = new Map<string, { session: number; value: Promise<ComposeOptions> }>()

  /** 完整模式下这件事落在哪个 harness 上：界面给了就用给的，没给就是第一个可用的 */
  const pickHarness = (wanted: HarnessId | undefined): HarnessId => {
    const target = wanted ?? harnesses.find((entry) => entry.state === 'ready')?.id
    if (target) return target
    throw new ChannelError(
      'rejected',
      '这台设备上现在没有可用的 harness',
      phrase('fault.noHarness'),
    )
  }

  const aids = createComposeAids({
    online: () => online,
    target: (wanted) => (mode === 'full' ? pickHarness(wanted) : null),
    sole: () => (mode === 'full' ? null : (harnesses[0]?.id ?? null)),
    declared: (id) => harnesses.find((entry) => entry.id === id)?.abilities ?? null,
    request: (method, params, requestOptions) => link.request(method, params, requestOptions),
    fail: (error) => fail(error),
  })

  /** 对面成了才往下走；没成的换成给人看的错误 */
  const guarded = async <T,>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } catch (error) {
      throw fail(error)
    }
  }

  // —— 会话树（sessionTree 扩展） ——

  /** 会话树的那几件事：设备没声明就做不了，连不着也做不了 */
  const treeOnly = () => {
    if (!online) throw new ChannelError('offline', '设备未连接')
    if (!sessionTree) throw new ChannelError('unsupported', '此设备不支持会话树')
  }

  /**
   * 子会话起好了：先放进侧栏，不等对面的通知（它这时可能还没有第一句话，等通知的话要到回合开始才出现）。
   * 应答里只有标识，会话对象去要一次
   */
  const adoptChild = async (threadId: string) => {
    if (!threads.has(threadId)) await fetchThread(threadId, true)
  }

  /** 子会话归到哪个工作区：说了的照说的；没说的跟父会话一样（父会话在哪个工作区，由设备层的归属定） */
  const projectOf = (parentId: string, workspaceId: string | undefined): string | undefined => {
    if (hasProjects !== true) return undefined
    return workspaceId || threads.get(parentId)?.projectId || undefined
  }

  const spawn = async (request: SpawnRequest): Promise<string> => {
    treeOnly()
    // 手动派出锁定父会话项目与目录，不再从本机缓存补发 projectId，显式位置参数直接拒绝。
    if (request.workspaceId != null || request.cwd != null)
      throw new ChannelError('rejected', '手动派子会话不能修改项目或目录')
    const { threadId } = await guarded(() =>
      link.request(SESSION_TREE_METHOD.start, {
        parentThreadId: request.parentId,
        kind: request.kind,
        title: request.title,
        prompt: request.prompt,
        wakeParent: request.wakeParent,
        ...(request.background ? { background: request.background } : {}),
        ...(request.harness ? { harness: request.harness } : {}),
        ...(request.litchAgyAccountId ? { litchAgyAccountId: request.litchAgyAccountId } : {}),
        ...(request.model !== undefined ? { model: request.model } : {}),
        ...(request.effort !== undefined ? { effort: request.effort } : {}),
        ...(request.permission ? { permission: request.permission } : {}),
        ...sandboxParams(request.sandbox),
        ...(request.worktree === undefined ? {} : { worktree: request.worktree }),
        ...uiLanguageField(),
      }),
    )
    await adoptChild(threadId)
    return threadId
  }

  return {
    get view() {
      return view()
    },
    get sidebar() {
      return sidebar()
    },
    get online() {
      return online
    },
    start: () => link.start(),
    setConnectionPaused: (paused) => link.setPaused(paused),
    stop: () => {
      upgrader?.dispose()
      restarter?.dispose()
      link.stop()
    },
    // 连着的时候也照做：丢掉这条连接重新连一次，对面换了东西（装上了设备服务）就此换过去
    retry,
    async serviceActivity() {
      if (!online) return null
      if (!activitySupported) return null
      const activity = await link.request('litch/device/service/activity', {})
      return [
        ...(activity.turns.length
          ? [{ reason: 'activeTurns', harnesses: activity.turns, count: 0 }]
          : []),
        ...(activity.processes
          ? [{ reason: 'deviceProcesses', harnesses: [], count: activity.processes }]
          : []),
        ...(activity.tasks ? [{ reason: 'tasks', harnesses: [], count: activity.tasks }] : []),
        ...(activity.background
          ? [
              {
                reason: 'backgroundTasks',
                harnesses: [],
                count: activity.background,
                details: activity.backgroundNames,
              },
            ]
          : []),
      ]
    },
    upgradeService(mode) {
      if (!upgrader) throw new ChannelError('rejected', '只有远程设备能一键升级设备服务')
      upgrader.run(mode)
    },
    restartService(mode) {
      if (mode === 'auto' && config.kind !== 'local')
        throw new ChannelError('rejected', '自动换上仅用于本机升级')
      if (!restarter) throw new ChannelError('rejected', '这一端不能重启这台设备的服务')
      restarter.run(mode)
    },
    restartSessions,
    machineEnabled: () => deviceMachineEnabled(toolSettings?.snapshot.values),
    async setToolSwitches(change) {
      if (!online || !manageable) throw new ChannelError('offline', '设备设置不可用')
      const current = await link.request('litch/device/settings/read', {})
      const edits = toolSettingEdits(current, change)
      const result = await link.request('litch/device/settings/write', {
        expectedVersion: current.snapshot.version,
        edits,
      })
      toolSettings ??= current
      acceptToolSettings(result.snapshot)
    },
    update(patch) {
      if (patch.name !== undefined) name = patch.name
      if (patch.wire !== undefined) wire = patch.wire
      hooks.device(view())
    },
    refresh: () => (online ? reconcile() : Promise.resolve()),
    openSession(sessionId, sink) {
      const count = attachmentViews.get(sessionId) ?? 0
      attachmentViews.set(sessionId, count + 1)
      if (!count) watchAttachments(sessionId, true)
      const close = live.open(sessionId, sink)
      // 打开了任务跑出来的会话：里面跑完的运行算看过了
      tasks.seen(sessionId)
      let closed = false
      return () => {
        if (closed) return
        closed = true
        close()
        const remaining = (attachmentViews.get(sessionId) ?? 1) - 1
        if (remaining) attachmentViews.set(sessionId, remaining)
        else {
          attachmentViews.delete(sessionId)
          watchAttachments(sessionId, false)
        }
      }
    },
    async create(cwd, message, settings, harness, workspaceId, asGoal, worktree, account) {
      if (worktree && !worktreesOn)
        throw new ChannelError('unsupported', '此设备的服务不支持工作树')
      if (worktree && cwd === null) throw new ChannelError('rejected', '没有工作区，建不了工作树')
      // 聚合面上新建会话必须说建在哪个 harness 上；别的对面没有这个参数，不带
      const target = mode === 'full' ? pickHarness(harness) : null
      // 归到哪个工作区：对面有这组方法、这个工作区也还在才带
      const home =
        workspaceId && hasProjects === true && workspaces.some((entry) => entry.id === workspaceId)
          ? workspaceId
          : null
      // 新建的会话带不带 litch_sessions，看建会话时给的动态工具
      const tools = live.toolsFor(target)
      const readable = tools.some(
        (spec) =>
          typeof spec === 'object' &&
          spec !== null &&
          (spec as { name?: unknown }).name === CLIENT_TOOL_NAMESPACE.sessions,
      )
      const said = mentionsSessions(message)
        ? await withMentionRefs(message, readable, mentionHost)
        : message
      return live.create(cwd, said, settings, target, home, asGoal === true, worktree, account)
    },
    organize,
    rootCandidates: () =>
      looseDirectories(
        threads.values(),
        (thread) => resolveWorkspace(thread, workspaces, pathTwin(platform)) !== null,
      ),
    configure: (sessionId, settings) => live.configure(sessionId, settings),
    implementPlan: (sessionId, text) => live.implementPlan(sessionId, text),
    // 以设备确认的集合更新当前视图；后到的通知是幂等的。
    async ignoreQuestions(sessionId, sourceIds) {
      if (!ignoreQuestions) throw new ChannelError('unsupported', '此设备不支持忽略问题')
      const result = await guarded(() =>
        link.request('litch/session/questions/ignore', { threadId: sessionId, sourceIds }),
      )
      live.notification('litch/thread/questions/changed', {
        threadId: sessionId,
        ignoredQuestions: result.ignoredQuestions,
      })
    },
    // 这三件事对面成了之后会发通知；自己先改，通知再来是幂等的。
    async rename(sessionId, title) {
      const name = title.trim()
      if (!name) throw new ChannelError('rejected', '名称不能为空')
      await guarded(() => link.request('thread/name/set', { threadId: sessionId, name }))
      const thread = threads.get(sessionId)
      if (thread) upsertThread({ ...thread, name })
    },
    async archive(sessionId) {
      assertArchiveChildrenStopped(
        sessionId,
        [...threads.values(), ...(archived?.values() ?? [])].map(summaryOf),
      )
      await guarded(() => link.request('thread/archive', { threadId: sessionId }))
      shelve(sessionId)
    },
    async unarchive(sessionId) {
      const { thread } = await guarded(() =>
        link.request('thread/unarchive', { threadId: sessionId }),
      )
      unshelve(sessionId)
      upsertThread(thread)
      live.restored(sessionId)
    },
    async remove(sessionId) {
      await guarded(() => link.request('thread/delete', { threadId: sessionId }))
      removeThread(sessionId)
      live.forget(sessionId, true)
      unshelve(sessionId)
    },
    searchTitles(query, limit, untitled) {
      const missingHarnesses = [...new Set([...gaps.keys(), ...archiveMissing, ...downHarnesses()])]
      const rows = [
        ...[...threads.values()].map((thread) => ({ session: summaryOf(thread), archived: false })),
        ...[...(archived?.values() ?? [])].map((thread) => ({
          session: summaryOf(thread),
          archived: true,
        })),
      ]
      return {
        ...matchTitles(rows, query, limit, untitled),
        online,
        complete:
          online &&
          catalogLoaded &&
          !catalogTruncated &&
          archiveComplete &&
          missingHarnesses.length === 0 &&
          !catalogError,
        archivedLoaded: archived !== null,
        missingHarnesses,
      }
    },
    async loadArchived() {
      if (!online) throw new ChannelError('offline', '设备未连接')
      await guarded(loadArchived)
    },
    async composeOptions(harness, sessionId, account) {
      const accountId = account ?? (sessionId ? agyAccountOf(sessionId) : undefined)
      const caps = capabilitiesFor(sessionId)
      if (caps) {
        const target = mode === 'full' ? pickHarness(harness) : null
        return composeOptions(
          caps.models ?? (await listModels(target, accountId)),
          termsOf(caps)?.presets ?? null,
          caps.planMode ?? (await aids.plan(target ?? undefined)),
        )
      }
      if (!online) throw new ChannelError('offline', '设备未连接')
      const target = mode === 'full' ? pickHarness(harness) : null
      const key = accountId ? `${target ?? ''}:${accountId}` : (target ?? '')
      const owner = target ?? harnesses[0]?.id ?? ''
      // 换了一次连接就重新问：对面可能升级过，或者刚登录完。某个 harness 掉线再回来也一样（见 recover）
      const cached = composeCache.get(key)
      if (cached?.session === session) return cached.value
      // 权限预设：这个 harness 声明了就用它的，没有声明用内置的三档
      const presets = terms.get(owner)?.presets ?? null
      const value = Promise.all([
        guarded(() => listModels(target, accountId)),
        aids.plan(target ?? undefined),
      ]).then(([models, plan]) => composeOptions(models, presets, plan))
      // 没问成的不留着，下次再问。一个模型都没报的也不留：ACP 这类引擎要建过会话才知道有哪些模型，
      // 记住了空清单，建完会话也一直没有选择器
      const drop = () => {
        if (composeCache.get(key)?.value === value) composeCache.delete(key)
      }
      value.then((options) => {
        // agy 的新建页每次查询当前 CLI 与账号，只合并在途请求。
        if (owner === 'agy' || options.models.length === 0) drop()
      }, drop)
      composeCache.set(key, { session, value })
      return value
    },
    async newSessionDefaults(harness, cwd, account) {
      if (!online) throw new ChannelError('offline', '设备未连接')
      const target = mode === 'full' ? pickHarness(harness) : null
      const routed = target === null ? {} : { harness: target }
      // 对面不认识这两个方法（旧一些的对面）当它什么都没说
      const unknown = (error: unknown): null => {
        if (error instanceof RpcError && isUnknownMethodError(error.code)) return null
        throw error
      }
      const [requirements, config] = await guarded(() =>
        Promise.all([
          link
            .request('configRequirements/read', routed)
            .then((result) => result.requirements, unknown),
          link
            .request('config/read', {
              ...routed,
              ...(cwd ? { cwd } : {}),
              ...(account ? { litchAgyAccountId: account } : {}),
            })
            .then((result) => result.config, unknown),
        ]),
      )
      return projectDefaults(requirements, config)
    },
    skills: (harness, cwd) => aids.skills(harness, cwd),
    // 提到了会话的先补上 ref（读不到时要等替模型读的那一次，最多 MENTION_READ_MS）；别的消息照旧当场显示
    send: (sessionId, message, now, pending) =>
      mentionsSessions(message)
        ? withMentionRefs(message, readsSessions(threads.get(sessionId)), mentionHost).then(
            (said) => live.send(sessionId, said, now, pending),
          )
        : live.send(sessionId, message, now, pending),
    resumeQueue: (sessionId, messageId) => live.resumeQueue(sessionId, messageId),
    steer: (sessionId, messageId) => live.steer(sessionId, messageId),
    interrupt: (sessionId) => live.interrupt(sessionId),
    loadOlder: (sessionId) => live.loadOlder(sessionId),
    recover: (sessionId, turnId, text) => live.recover(sessionId, turnId, text),
    async stopBackground(sessionId, taskId, itemId) {
      if (taskId.startsWith(MACHINE_TASK_PREFIX) && machineApprovalsOn) {
        await guarded(() =>
          link.request(MACHINE.stop, {
            threadId: sessionId,
            id: taskId.slice(MACHINE_TASK_PREFIX.length),
          }),
        )
        return
      }
      return live.stopBackground(sessionId, taskId, itemId)
    },
    unqueue: (sessionId, messageId) => live.unqueue(sessionId, messageId),
    timedRequestThread: (sessionId, requestId, target) =>
      live.timedRequestThread(sessionId, requestId, target),
    respond: (sessionId, requestId, choice) => live.respond(sessionId, requestId, choice),
    fork: (sessionId, turnId, itemId) => live.fork(sessionId, turnId, itemId),
    sideChat: (sessionId) => live.sideChat(sessionId),
    rollback: (sessionId, turnId, itemId) => live.rollback(sessionId, turnId, itemId),
    compact: (sessionId, thenConfigure) => live.compact(sessionId, thenConfigure),
    setGoal: (sessionId, change) => live.setGoal(sessionId, change),
    clearGoal: (sessionId) => live.clearGoal(sessionId),
    markRead(sessionId) {
      if (!unread.delete(sessionId)) return
      const state = readStates.get(sessionId)
      if (readStateSupported && state && state.completedSequence > state.readSequence) {
        const mine = session
        void link
          .request(THREAD_READ_STATE.mark, {
            threadId: sessionId,
            completedSequence: state.completedSequence,
          })
          .then(
            (confirmed) => {
              if (mine === session) applyReadState(confirmed)
            },
            (error: unknown) => log(`同步已读状态失败：${String(error)}`),
          )
      }
      const thread = threads.get(sessionId)
      if (thread) hooks.sidebarOps([{ op: 'session.upsert', session: summaryOf(thread) }])
      saveSoon()
    },
    async peek(sessionId, turnId) {
      // 历史回报按原回合读取，不能用最新一回合或可能只有摘要的本地投影。
      if (turnId) {
        let cursor: string | null = null
        const seen = new Set<string>()
        do {
          const page: ThreadTurnsListResponse = await link.request(
            'thread/turns/list',
            { threadId: sessionId, cursor, limit: 20, sortDirection: 'desc', itemsView: 'full' },
            { timeoutMs: PEEK_TIMEOUT_MS },
          )
          const found = page.data.find((turn) => turn.id === turnId)
          if (found) {
            const { turn, items } = projectTurn(found)
            const byId = new Map(items.map((item) => [item.id, item]))
            return peekOf(turn, (id) => byId.get(id), [])
          }
          cursor = page.nextCursor
          if (cursor && seen.has(cursor)) break
          if (cursor) seen.add(cursor)
        } while (cursor)
        return { answer: null, error: null, pending: null }
      }
      return peeks.read(
        sessionId,
        async () => {
          const view = live.view(sessionId)
          const summary = threads.get(sessionId)
          // 状态先结束、完成事件还没到时，不把半截流式正文当最终回答。
          if (
            view &&
            (summary?.status?.type === 'active' || view.turns.at(-1)?.status !== 'running')
          )
            return peekOf(view.turns.at(-1), (id) => view.items[id], view.requests)
          try {
            const page = await link.request(
              'thread/turns/list',
              { threadId: sessionId, limit: 1, sortDirection: 'desc', itemsView: 'full' },
              { timeoutMs: PEEK_TIMEOUT_MS },
            )
            const last = page.data[0]
            if (!last) return { answer: null, error: null, pending: null }
            const { turn, items } = projectTurn(last)
            const byId = new Map(items.map((item) => [item.id, item]))
            return peekOf(turn, (id) => byId.get(id), [])
          } catch (error) {
            log(`读取会话 ${sessionId} 的通知正文失败：${String(error)}`)
            throw error
          }
        },
        turnNotices && threads.get(sessionId)?.status?.type !== 'active'
          ? { clock: options.clock, ms: 200 }
          : undefined,
      )
    },
    openManage: (sink) => manage.open(sink),
    modelRanking: async (action, params = {}) => {
      if (!modelRankingSupported) throw new ChannelError('unsupported', 'Model ranking unavailable')
      const result = (await link.request(
        MODEL_RANKING[action] as never,
        params as never,
      )) as ModelRankingSnapshot
      manage.rankingChanged(result)
      return result
    },
    writeSettings: (expectedVersion, edits) => manage.write(expectedVersion, edits),
    async restartHarness(harness, force, repair) {
      const result = await manage.restart(harness, force, repair)
      // 要重启才生效的设置用上了：详情设置那边的提示收起、数据重读
      harnessConfig.restarted(harness)
      return result
    },
    runDiagnostics: (harness) => manage.diagnostics(harness),
    readLogs: (source, harness, maxBytes) => manage.logs(source, harness, maxBytes),
    readSshConfig: () => manage.sshConfig(),
    terminals,
    files,
    pathPicker,
    diffs,
    tasks,
    external,
    feishu,
    dingtalk,
    suggestions,
    projectPermissions,
    timedApprovals,
    managers,
    pairing,
    approvals,
    machineApprovalAvailable: () => online && machineApprovalsOn,
    machineApprovalSigningAvailable: () => online && machineApprovalSigningOn,
    machineApprovalControlsAvailable: () => online && machineApprovalControlsOn,
    async answerMachineApproval(answer) {
      if (!online || !machineApprovalSigningOn || !isMachinePhoneAnswer(answer))
        return { accepted: false }
      return link.request(MACHINE.answer, answer)
    },
    openMachineApprovals(sink) {
      machineCardSinks.add(sink)
      sink.snapshot(allMachineCards())
      return () => {
        machineCardSinks.delete(sink)
      }
    },
    install,
    worktrees,
    acpAuth: createAcpAuth({
      online: () => online,
      supported: (harness) =>
        terms.get(harness)?.extensions.includes(EXTENSION.acpControls) === true,
      request: (method, params, options) => link.request(method, params, options),
      fail,
    }),
    harnessConfig,
    accountLimits,
    agyAccountQuota: (litchAgyAccountId) =>
      guarded(() => link.request('account/rateLimits/read', { harness: 'agy', litchAgyAccountId })),
    async agyAccountHandover(request) {
      const { threadId } = await guarded(() => link.request(AGY_ACCOUNT_HANDOVER, request))
      await adoptChild(threadId)
      return threadId
    },
    machineLink,
    machineFacts,
    stopMachine: (response) => toolCalls.stopMachine(response),
    spawn,
    async detach(sessionId) {
      treeOnly()
      await guarded(() => link.request(SESSION_TREE_METHOD.detach, { threadId: sessionId }))
      // 对面成了之后会发父子关系变了的通知，不一定发给这条连接：这边先改
      patchThread(sessionId, { litchLineage: undefined })
    },
    async setReportParent(sessionId, reportParent) {
      treeOnly()
      if (!reportControl) throw new ChannelError('unsupported', '此设备不支持控制回报')
      await guarded(() =>
        link.request(SESSION_TREE_METHOD.reportSet, { threadId: sessionId, reportParent }),
      )
      // 通知是权威状态，避免并发切换时用迟到应答覆盖更新的通知。
    },
    async checkProposalWorktree(sessionId, proposalId, cwd) {
      treeOnly()
      return guarded(() =>
        link.request(SESSION_TREE_METHOD.proposalCheckWorktree, {
          threadId: sessionId,
          proposalId,
          ...(cwd === undefined ? {} : { cwd }),
        }),
      )
    },
    async acceptProposal(sessionId, proposalId, overrides) {
      treeOnly()
      const { workspaceId, sandbox, ...rest } = overrides ?? {}
      // 改了项目才带：没改的让设备进程照提案、照父会话定
      const projectId = workspaceId ? projectOf(sessionId, workspaceId) : undefined
      const changed = {
        ...rest,
        ...(projectId ? { projectId } : {}),
        ...sandboxParams(sandbox),
      }
      const { threadId } = await guarded(() =>
        link.request(SESSION_TREE_METHOD.proposalAccept, {
          proposalId,
          threadId: sessionId,
          ...(Object.keys(changed).length > 0 ? { overrides: changed } : {}),
          ...uiLanguageField(),
        }),
      )
      // 开始要等会话真的起来：在途时卡片自己显示“正在开始”；做成后建议列表和看板先画成已开始，等设备通知对上
      live.settleProposal(sessionId, proposalId, 'started', threadId)
      suggestions.expect(proposalId, 'started', threadId)(true)
      managers.expectSuggestion(proposalId, 'started')(true)
      await adoptChild(threadId)
      return threadId
    },
    async dismissProposal(sessionId, proposalId) {
      treeOnly()
      // 忽略点下即生效：对话里的卡片、建议列表、看板先画成已忽略，设备没做成时恢复
      const undo = live.settleProposal(sessionId, proposalId, 'dismissed', null)
      const settled = suggestions.expect(proposalId, 'dismissed')
      const boards = managers.expectSuggestion(proposalId, 'dismissed')
      try {
        await guarded(() =>
          link.request(SESSION_TREE_METHOD.proposalDismiss, { proposalId, threadId: sessionId }),
        )
      } catch (error) {
        undo()
        settled(false)
        boards()
        throw error
      }
      settled(true)
      boards(true)
    },
    async answerProposal(sessionId, proposalId, choice, worktree) {
      treeOnly()
      await guarded(() =>
        link.request(SESSION_TREE_METHOD.proposalAnswer, {
          proposalId,
          threadId: sessionId,
          choice,
          ...(choice === 'session' && worktree !== undefined ? { worktree } : {}),
        }),
      )
      live.settleProposal(sessionId, proposalId, choice === 'session' ? 'chosen' : 'here', null)
    },
    async deliverQueuedNotes(sessionId) {
      treeOnly()
      try {
        return (await link.request(SESSION_TREE_METHOD.queuedNotesDeliver, { threadId: sessionId }))
          .delivered
      } catch (error) {
        if (lacksMethod(error))
          throw new ChannelError('unsupported', '这台设备的服务版本太旧，升级后才能立即处理')
        throw fail(error)
      }
    },
    async hereProposal(sessionId, proposalId, lead) {
      treeOnly()
      const params = { proposalId, threadId: sessionId, ...(lead ? { lead } : {}) }
      // 照 Claude 桌面端：那句话当用户的话进这边的输入队列，回合在跑就排到回合结束，界面上看得见、能撤、能插话。
      // 会话没在界面上开着、设备进程旧（没有 markHere）的，交给设备进程发（它在回合结束后发）
      if (live.watched(sessionId)) {
        // 应答超时的再问一遍：设备那边可能已经了结了，重复问回同一句话
        const mark = async () =>
          (await link.request(SESSION_TREE_METHOD.proposalMarkHere, params)).text
        let text: string | null = null
        try {
          text = await mark()
        } catch (error) {
          if (!lacksMethod(error)) {
            if (fail(error).code !== 'timeout') throw fail(error)
            text = await mark().catch((again: unknown) => {
              throw fail(again)
            })
          }
        }
        if (text !== null) {
          live.settleProposal(sessionId, proposalId, 'here', null)
          // 提案已经了结、设备不会再发：发不出去的那句话留在输入队列里，不能丢
          const message = outgoing(text)
          await live.send(sessionId, message, false).catch((error: unknown) => {
            live.hold(sessionId, message, error)
          })
          return
        }
      }
      await guarded(() => link.request(SESSION_TREE_METHOD.proposalHere, params))
      live.settleProposal(sessionId, proposalId, 'here', null)
    },
    async agents(sessionId) {
      if (!online) throw new ChannelError('offline', '设备未连接')
      // 只要直接的子女；不给 sourceKinds 时按父会话查的返回全部来历的子线程（上游的规矩）
      const listing = await guarded(() =>
        collectThreads((cursor) =>
          link.request('thread/list', {
            limit: PAGE,
            modelProviders: [],
            parentThreadId: sessionId,
            ...(cursor ? { cursor } : {}),
          }),
        ),
      )
      // 不认识 parentThreadId 的引擎会把全部会话都回来：只留父会话确实是它的
      const own = listing.threads.filter((thread) => parentOf(thread) === sessionId)
      for (const thread of own) agentThreads.put(thread)
      await Promise.all(own.map((thread) => askAgentPrompt(thread.id)))
      // 列表里不带回合：还不知道最近一个回合的、记着的对不上了的，问一下
      await Promise.all(
        own
          .filter((thread) => !agentThreads.knowsTurn(thread.id) || agentThreads.stale(thread.id))
          .map((thread) => askAgentTurn(thread.id)),
      )
      return agentThreads.list(sessionId)
    },
  }
}
