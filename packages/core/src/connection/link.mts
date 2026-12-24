import { DINGTALK_EXTENSION, type DingTalkRequests } from '../../../protocol/src/dingtalk.mjs'
// 连接层的中间一层：一台设备的一条连接。
// 负责开传输、握手、断了之后按退避重连，并把状态变化报出去。连上之后的事（问设备信息、取目录）不归它管。

import { AGY_ACCOUNTS } from '../../../protocol/src/agy-accounts.mjs'
import { DEVICE_AUTOSTART_EXTENSION } from '../../../protocol/src/device-autostart.mjs'
import { EXTERNAL_SOURCES_EXTENSION } from '../../../protocol/src/external-sources.mjs'
import { FEISHU_EXTENSION, type FeishuRequests } from '../../../protocol/src/feishu.mjs'
import type { ProjectPermissionRequests } from '../../../protocol/src/harness-project-permissions.mjs'
import {
  CLIENT_TOOLS_CAPABILITY,
  type ClientInfo,
  type ClientRequestMethod,
  type ClientRequests,
  type ClientToolsCapabilities,
  type ClientToolsDesktopInfo,
  type DeviceInitializeCapabilities,
  EXTENSION,
  type InitializeResponse,
  isTurnAuthorization,
  isTurnAuthorizationRequest,
  type JsonRpcId,
  MODEL_RANKING_ENABLED,
  normalizeUiLanguage,
  RESTRICTED_AUTHORIZER_EXTENSION,
  RESTRICTED_AUTHORIZER_METHOD,
  type RestrictedAuthorizerRequests,
  type TurnAuthorization,
  type TurnAuthorizationRequest,
  UI_LANGUAGE_FIELD,
  type UiLanguage,
} from '../../../protocol/src/index.mjs'
import {
  MACHINE_APPROVAL_CONTROLS,
  MACHINE_APPROVAL_SIGNING,
  MACHINE_APPROVALS,
} from '../../../protocol/src/machine-approvals.mjs'
import type { PathPickerRequests } from '../../../protocol/src/path-picker.mjs'
import { PATH_PICKER_EXTENSION } from '../../../protocol/src/path-picker.mjs'
import { REVIEWS_EXTENSION, type ReviewsRequests } from '../../../protocol/src/reviews.mjs'
import {
  MANAGER_TIMED_APPROVALS_EXTENSION,
  TIMED_APPROVALS_EXTENSION,
  type TimedApprovalRequests,
} from '../../../protocol/src/timed-approvals.mjs'
import { type Cancel, createCancel } from '../channel/cancel.mjs'
import type { AbortSignalLike, Clock } from '../channel/protocol.mjs'
import type { ConnectGuide, ConnectStage } from '../model.mjs'
import { phrase, type Text } from '../phrase.mjs'
import type { ExternalWireRequests } from '../projection/external.mjs'
import type { CoreTrace } from '../trace.mjs'
import type { ManagerRequests } from './manager-protocol.mjs'
import {
  createRpc,
  NO_REPLY,
  type Rpc,
  RpcAbortError,
  RpcError,
  type RpcRequestOptions,
} from './rpc.mjs'
import { requestAfterNativeChange } from './session-changing.mjs'
import {
  type ClientCloseSource,
  ConnectError,
  type TransportOpener,
  toConnectError,
} from './transport.mjs'

export interface ConnectFailure {
  stage: ConnectStage
  /** 给人看的原因 */
  text: Text
  /** 对面原话的末尾，见 ConnectError */
  detail: string | null
  /** 该给哪一份“怎么办”，见 ConnectError。没有就不带这一项 */
  guide?: ConnectGuide
}

/**
 * 一条连接的状态。“探测中”“启动中”发生在开传输的过程里，这里统称 connecting，
 * 具体到了哪一步由开传输的那一方报上来，放在 step 里。
 */
export type LinkState =
  | { phase: 'idle' }
  | { phase: 'connecting'; attempt: number; step: Text | null }
  | { phase: 'handshaking'; attempt: number }
  | { phase: 'connected'; info: InitializeResponse }
  | { phase: 'waiting'; attempt: number; retryAt: number; failure: ConnectFailure }
  | { phase: 'failed'; failure: ConnectFailure }

export interface LinkOptions {
  open: TransportOpener
  clock: Clock
  clientInfo: ClientInfo
  /** 第 n 次失败后等多久再试。用完最后一个就一直用它 */
  backoffMs?: number[]
  handshakeTimeoutMs?: number
  requestTimeoutMs?: number
  state(state: LinkState): void
  notification(method: string, params: unknown): void
  /**
   * 这台桌面能执行的客户端工具命名空间（clientTools 扩展）。每次握手时现取；空的就不声明这项扩展。
   * 不给就是没有
   */
  clientTools?(): readonly string[]
  /**
   * 这台桌面端是哪台（主机名、名字），声明了 litch_machine 时随命名空间一起报，设备进程挑执行方、命令行写说明都用它。
   * 不给、或者返回 null 就不报
   */
  clientToolsDesktop?(): ClientToolsDesktopInfo | null
  /** 仅桌面端提供当前界面语言：每次握手时附带给设备服务记录，移动端不传 */
  uiLanguage?(): UiLanguage | null
  /** 只在本机管理员连接上设置。每次 connected 后由宿主显式 request(RESTRICTED_AUTHORIZER_METHOD.register, {})。 */
  authorizeTurn?(
    request: TurnAuthorizationRequest,
    signal: AbortSignalLike,
  ): Promise<TurnAuthorization>
  /** 对面发来、要答复的请求。返回 undefined 表示不处理（会回“方法不存在”） */
  request?(method: string, params: unknown, id: JsonRpcId): Promise<unknown> | undefined
  log?(line: string): void
  /** 连着的时候设备忙（链路还通、一阵子没回音）、又恢复了。断开时不另报 false，由 state 说明 */
  busy?(busy: boolean): void
  /** 刚连上的一阵子同时在途的请求上限与时长（见 Rpc.throttle）。不给就用默认值 */
  reconnectThrottle?: { max: number; forMs: number }
  /** 每个请求的摘要，交给这条连接上的 RPC（rpc.mts） */
  trace?: CoreTrace
}

export interface Link {
  readonly state: LinkState
  start(): void
  /** 正在等重连或已经失败时，立刻再试一次 */
  retry(): void
  /**
   * 连着的时候丢掉这条连接、从头再连一次。对面换了东西（比如装上了设备服务）之后用：
   * 对面是什么是开传输的那一方每次现认的，重新连一次就换过去了
   */
  reopen(): void
  stop(): void
  /** 暂时关闭连接并禁止重试；恢复不重开健康连接，也不销毁设备的缓存与订阅。 */
  setPaused(paused: boolean): void
  request<
    M extends
      | ClientRequestMethod
      | keyof ManagerRequests
      | keyof ProjectPermissionRequests
      | keyof TimedApprovalRequests
      | keyof PathPickerRequests
      | keyof ExternalWireRequests
      | keyof DingTalkRequests
      | keyof RestrictedAuthorizerRequests
      | keyof FeishuRequests
      | keyof ReviewsRequests,
  >(
    method: M,
    params: (ClientRequests &
      ManagerRequests &
      ProjectPermissionRequests &
      TimedApprovalRequests &
      PathPickerRequests &
      ExternalWireRequests &
      DingTalkRequests &
      RestrictedAuthorizerRequests &
      FeishuRequests &
      ReviewsRequests)[M]['params'],
    options?: RpcRequestOptions,
  ): Promise<
    (ClientRequests &
      ManagerRequests &
      ProjectPermissionRequests &
      TimedApprovalRequests &
      PathPickerRequests &
      ExternalWireRequests &
      DingTalkRequests &
      RestrictedAuthorizerRequests &
      FeishuRequests &
      ReviewsRequests)[M]['result']
  >
}

const DEFAULT_BACKOFF = [500, 1000, 2000, 5000, 10_000, 30_000]
const RECONNECT_THROTTLE = { max: 4, forMs: 15_000 }

export function createLink(options: LinkOptions): Link {
  const { clock } = options
  const backoff = options.backoffMs ?? DEFAULT_BACKOFF
  let state: LinkState = { phase: 'idle' }
  let rpc: Rpc | null = null
  let handshaking: Rpc | null = null
  let opening: Cancel | null = null
  let stopTimer: (() => void) | null = null
  let paused = false
  let pausedFailure: Extract<LinkState, { phase: 'failed' }> | null = null
  // 每次尝试一个代号。异步步骤回来时代号对不上，说明这次尝试已经作废
  let epoch = 0

  const setState = (next: LinkState) => {
    state = next
    options.state(next)
  }

  const teardown = (source: ClientCloseSource) => {
    epoch++
    stopTimer?.()
    stopTimer = null
    opening?.abort()
    opening = null
    const old = rpc
    rpc = null
    old?.close(source)
    handshaking?.close(source)
    handshaking = null
  }

  const fail = (attempt: number, failure: ConnectError) => {
    const shape: ConnectFailure = {
      stage: failure.stage,
      text: failure.text,
      detail: failure.detail,
      ...(failure.guide ? { guide: failure.guide } : {}),
    }
    if (!failure.retriable) {
      setState({ phase: 'failed', failure: shape })
      return
    }
    const delay = backoff[Math.min(attempt, backoff.length) - 1] ?? 1000
    setState({ phase: 'waiting', attempt, retryAt: clock.now() + delay, failure: shape })
    stopTimer = clock.setTimer(() => {
      stopTimer = null
      void connect(attempt + 1)
    }, delay)
  }

  const connect = async (attempt: number) => {
    const mine = ++epoch
    const stale = () => mine !== epoch
    setState({ phase: 'connecting', attempt, step: null })
    const cancel = createCancel()
    opening = cancel
    try {
      const transport = await options.open(cancel.signal, (step) => {
        if (!stale() && state.phase === 'connecting') {
          setState({ phase: 'connecting', attempt, step })
        }
      })
      if (stale()) {
        transport.close('superseded')
        return
      }
      opening = null
      setState({ phase: 'handshaking', attempt })
      const authorizations = new Map<JsonRpcId, Cancel>()
      const authorize = async (params: unknown, id: JsonRpcId) => {
        if (!options.authorizeTurn || !isTurnAuthorizationRequest(params) || authorizations.has(id))
          return { allowed: false }
        const pending = createCancel()
        authorizations.set(id, pending)
        try {
          const result = await options.authorizeTurn(Object.freeze(params), pending.signal)
          if (pending.signal.aborted) return NO_REPLY
          return isTurnAuthorization(result) ? result : { allowed: false }
        } catch {
          // 宿主错误可能包含内部身份信息，不通过 RPC 转发。
          return pending.signal.aborted ? NO_REPLY : { allowed: false }
        } finally {
          authorizations.delete(id)
        }
      }
      const peer = createRpc(transport, {
        clock,
        ...(options.requestTimeoutMs === undefined
          ? {}
          : { requestTimeoutMs: options.requestTimeoutMs }),
        notification: (method, params) => {
          if (rpc !== peer) return
          if (
            method === 'serverRequest/resolved' &&
            params &&
            typeof params === 'object' &&
            'requestId' in params
          ) {
            const id = params.requestId
            if (typeof id === 'string' || typeof id === 'number') {
              const pending = authorizations.get(id)
              if (pending) {
                authorizations.delete(id)
                pending.abort()
                return
              }
            }
          }
          options.notification(method, params)
        },
        request: (method, params, id) => {
          if (rpc !== peer) return undefined
          if (options.authorizeTurn && method === RESTRICTED_AUTHORIZER_METHOD.authorizeTurn)
            return authorize(params, id)
          return options.request?.(method, params, id)
        },
        close: (reason) => {
          for (const pending of authorizations.values()) pending.abort()
          authorizations.clear()
          // 只关心“当前这条、已经连上”的断开；握手期间的断开由下面的 catch 处理
          if (rpc !== peer || stale()) return
          rpc = null
          fail(1, new ConnectError('unreachable', reason ?? phrase('connect.dropped')))
        },
        busy: (busy) => {
          if (rpc === peer && !stale()) options.busy?.(busy)
        },
        ...(options.log ? { log: options.log } : {}),
        ...(options.trace ? { trace: options.trace } : {}),
      })
      let info: InitializeResponse
      handshaking = peer
      // 能执行的客户端工具：声明了扩展，还要在 litchClientTools 里列出命名空间（client-tools.mts）
      const tools = [...(options.clientTools?.() ?? [])]
      const desktop = tools.length > 0 ? (options.clientToolsDesktop?.() ?? null) : null
      const uiLanguage = normalizeUiLanguage(options.uiLanguage?.())
      try {
        info = (await peer.request(
          'initialize',
          {
            clientInfo: options.clientInfo,
            capabilities: {
              experimentalApi: true,
              requestAttestation: false,
              // 显示投影只用标准条目；原始响应可能重复携带工具图片，不传到界面。
              optOutNotificationMethods: ['rawResponseItem/completed'],
              // 我们认识的协议扩展。设备服务的聚合面要求声明了 harness 才让连；
              // 原生 codex 和适配器的单个入口不认识这个键，会忽略它：扩展只增不改，没声明的连接看到的是标准协议
              // deviceSettings：声明了才收得到设置变化的通知、不可用原因的两种语言版本
              // deviceProcesses：声明了，起进程时的扩展参数才生效，才收得到设备上终端增减的通知
              litchExtensions: [
                EXTENSION.threadCapabilities,
                ...(MODEL_RANKING_ENABLED ? [EXTENSION.modelRanking] : []),
                EXTENSION.acpControls,
                AGY_ACCOUNTS,
                EXTENSION.filePreview,
                EXTENSION.fileBrowser,
                EXTENSION.shortMedia,
                EXTENSION.fileRealpath,
                EXTENSION.mediaImages,
                EXTENSION.browserUpload,
                EXTENSION.toolImages,
                EXTENSION.fileDownload,
                EXTENSION.fileAttachments,
                EXTENSION.harness,
                // deviceWorkspaces：声明了才收得到置顶、分区变化的通知
                EXTENSION.deviceWorkspaces,
                EXTENSION.declineWithNote,
                EXTENSION.deviceSettings,
                EXTENSION.deviceProcesses,
                // deviceService：声明了，runtime/info 的 device.service 里才有“在跑的是哪一份服务”
                EXTENSION.deviceService,
                EXTENSION.serviceActivity,
                EXTENSION.devicePower,
                EXTENSION.turnNotices,
                EXTENSION.threadReadState,
                EXTENSION.uiLanguage,
                // planConfirmation：声明了，Claude Code 和 Pi 的引擎在交计划时自己在回合里问要不要执行，
                // 界面不再问（plan-ask.ts）；不声明的话它们和原生 codex 一样回合带着计划结束，由客户端来问
                EXTENSION.planConfirmation,
                // deviceTasks：声明了才收得到定时任务和运行的变化通知（litch/task/changed、litch/task/run/changed）
                EXTENSION.deviceTasks,
                EXTERNAL_SOURCES_EXTENSION,
                DEVICE_AUTOSTART_EXTENSION,
                FEISHU_EXTENSION,
                ...(options.authorizeTurn ? [RESTRICTED_AUTHORIZER_EXTENSION] : []),
                DINGTALK_EXTENSION,
                REVIEWS_EXTENSION,
                EXTENSION.manager,
                EXTENSION.managerResetTarget,
                EXTENSION.managerPaging,
                EXTENSION.managerIssues,
                EXTENSION.managerIssueDiscussions,
                EXTENSION.managerIssueWaiting,
                // managerIssueV2：声明了，X-n 带四态与归属、条目带 issue，issue/changed 带新列表头
                EXTENSION.managerIssueV2,
                EXTENSION.managerIssueChat,
                EXTENSION.harnessProjectPermissions,
                // timedApprovals：声明了才能授予、撤销限时授权，收得到名单变化
                TIMED_APPROVALS_EXTENSION,
                MANAGER_TIMED_APPROVALS_EXTENSION,
                PATH_PICKER_EXTENSION,
                // sessionTree：声明了，会话对象上才有 Litch 子会话的 litchLineage，才收得到父子关系、提案变了的通知
                EXTENSION.sessionTree,
                EXTENSION.suggestionInbox,
                // devicePairing：声明了才收得到配对状态和已绑定手机的变化通知（litch/pair/changed、litch/pair/phones/changed）
                EXTENSION.devicePairing,
                // clientApprovals：声明了才能把登录卡片挂到设备上、收到手机的答复（桌面端），收得到卡片变化的通知（手机）
                EXTENSION.clientApprovals,
                MACHINE_APPROVALS,
                MACHINE_APPROVAL_SIGNING,
                MACHINE_APPROVAL_CONTROLS,
                EXTENSION.remoteChrome,
                // harnessInstall：声明了才收得到安装任务的进度通知（litch/device/harness/install/changed）
                EXTENSION.harnessInstall,
                // nativeLineage：声明了，别的应用（Claude 桌面端）派出来的原生会话上才有 litchNativeLineage，
                // 侧栏据此默认收起它们
                EXTENSION.nativeLineage,
                // nativeOwner：声明了，导进来的会话被本机另一个进程占着时会话对象上带 litchNativeOwner、
                // 占用变了收得到通知，输入框据此置灰
                EXTENSION.nativeOwner,
                // worktrees：声明了，thread/start 的 litchWorktree 才生效，会话对象上才有 litchWorktree，
                // 才收得到工作树变了的通知（litch/worktree/changed）
                EXTENSION.worktrees,
                // peerMessages：声明了，别的会话发来的消息（Claude 的本机收件箱）在用户消息条目上带 litchPeer，
                // 对话里画成“来自 X 的消息”
                EXTENSION.peerMessages,
                // litchContextEstimate：声明了，压缩后、下一次请求之前的上下文占用带估计标记，界面不当成实际占用
                EXTENSION.contextEstimate,
                EXTENSION.inputDelivery,
                // harnessConfig：声明了才收得到 harness 详情设置的变化和登录进展的通知
                // （litch/harness/config/changed、litch/harness/auth/updated）
                EXTENSION.harnessConfig,
                // backgroundTasks：声明了，会话对象上才有后台任务的集合 litchBackground、回合上才有来历 litchOrigin，
                // 才收得到集合变了的通知（litch/thread/background/changed）
                EXTENSION.backgroundTasks,
                EXTENSION.nativeBackgroundWake,
                // toolLoading：声明了，Claude 会话对象上才有 litchToolLoading（Litch 工具怎么加载、常驻多少），
                // 才收得到变了的通知（litch/thread/toolLoading/changed）
                EXTENSION.toolLoading,
                // apiRetry：声明了才收得到模型请求重试的通知（litch/turn/apiRetry/updated），回合状态行写“重试中”
                EXTENSION.apiRetry,
                EXTENSION.turnRecovery,
                EXTENSION.harnessRuntime,
                // clientTools：litch_ 开头的命名空间的工具调用交给声明了的连接执行（内置浏览器、Computer Use）
                ...(tools.length > 0 ? [EXTENSION.clientTools] : []),
              ],
              ...(uiLanguage ? { [UI_LANGUAGE_FIELD]: uiLanguage } : {}),
              ...(tools.length > 0
                ? {
                    [CLIENT_TOOLS_CAPABILITY]: {
                      namespaces: tools,
                      ...(tools.includes('litch_computer') ? { computerActions: true } : {}),
                      ...(tools.includes('litch_browser')
                        ? { browserActions: true, chromeTargetRouting: 1 }
                        : {}),
                      ...(desktop ? { desktop: { ...desktop } } : {}),
                    },
                  }
                : {}),
            } satisfies DeviceInitializeCapabilities & ClientToolsCapabilities,
          },
          { timeoutMs: options.handshakeTimeoutMs ?? transport.handshakeTimeoutMs ?? 10_000 },
        )) as InitializeResponse
      } catch (error) {
        if (handshaking === peer) handshaking = null
        if (error instanceof RpcAbortError && error.reason === 'timeout')
          peer.close('handshakeTimeout')
        else if (error instanceof RpcError) peer.close('handshakeRejected')
        else peer.close()
        if (stale()) return
        // 对面明确拒绝了握手，再试也是一样的结果；超时和断开可以再试
        const refused = error instanceof RpcError
        const message = error instanceof Error ? error.message : String(error)
        throw new ConnectError(
          'handshake',
          phrase('connect.handshakeFailed', { message }),
          !refused,
        )
      }
      if (stale()) {
        peer.close('superseded')
        return
      }
      peer.notify('initialized')
      handshaking = null
      // 连上之后各处一起重读：会话列表、看板、已读……分批发，不一次压到设备上
      const throttle = options.reconnectThrottle ?? RECONNECT_THROTTLE
      peer.throttle(throttle.max, throttle.forMs)
      rpc = peer
      setState({ phase: 'connected', info })
    } catch (error) {
      if (stale()) return
      opening = null
      fail(attempt, toConnectError(error))
    }
  }

  return {
    get state() {
      return state
    },

    start() {
      if (paused || state.phase !== 'idle') return
      void connect(1)
    },

    retry() {
      if (paused) return
      if (state.phase !== 'waiting' && state.phase !== 'failed') return
      teardown('retry')
      void connect(1)
    },

    reopen() {
      if (paused) return
      if (state.phase !== 'connected') return
      teardown('retry')
      void connect(1)
    },

    stop() {
      teardown('stop')
      pausedFailure = null
      setState({ phase: 'idle' })
    },

    setPaused(next) {
      if (next === paused) return
      paused = next
      if (paused) {
        pausedFailure = state.phase === 'failed' ? state : null
        teardown('pause')
        setState({ phase: 'idle' })
      } else if (pausedFailure) {
        const failure = pausedFailure
        pausedFailure = null
        setState(failure)
      } else {
        void connect(1)
      }
    },

    request(method, params, requestOptions) {
      if (!rpc) return Promise.reject(new RpcAbortError('closed', '设备未连接'))
      return requestAfterNativeChange(
        rpc,
        options.clock,
        options.requestTimeoutMs ?? 30_000,
        method,
        params,
        requestOptions,
      ) as Promise<never>
    },
  }
}
