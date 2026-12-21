// 原生 codex 的客户端工具调用由设备进程挑执行方（clientTools 扩展，protocol/extensions/client-tools.json）。
// 适配器的入口（claude-code、pi）自己按扩展挑：选中客户端上游的原样转发，选中内部 EngineLink 的也进这里。
// 后台子会话继承派出时父会话的获授权连接，内部连接只负责转交和答复，不具有桌面执行权限。
// 原生 codex 不认识这项扩展，把同一个请求（请求号相同）发给订阅着会话的每条连接，
// 在设备进程里就是每条客户端连接各自的上游连接上各一份。这里把这几份并成一次调用：
//   - 按扩展的规矩挑一条客户端连接，只转给它一份，别的那几份不转，也不替它们答；
//   - 一条声明过的都没有：替这次调用回 noExecutor 失败；
//   - 执行方答了：答复交给原生 codex，其余几份就此作废；
//   - 执行方断开：替它回 failed；回合结束、codex 说这个请求有结果了、上游全断了：这次调用算了结，
//     执行方的卡片收掉。
// 依据（codex 0.160.0 实测，源码 rust-v0.160.0-alpha.3 的 app-server/src/outgoing_message.rs）：
//   - 服务端请求的请求号整个 app-server 一份，发给每条订阅连接的是同一个；答复按请求号认，
//     从哪条连接回去都算数（take_connection_callback 不看连接），所以可以从执行方自己的上游连接回，
//     哪怕它没订阅、没收到那一份；
//   - 答了之后它不发 serverRequest/resolved（实测）；有连接恢复会话时，还在等的请求会补发给它；
//   - turn/start 不会让发起的连接订阅会话（实测），所以“发起回合的连接”要设备进程自己记。
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  domainNotAllowedDetail,
  isUrlAllowedByStrictDomainAllowlist,
} from '../../../third_party/litch-automation/packages/browser/src/browser/domain-allowlist.mjs'
import {
  type ClientToolCallParams,
  type ClientToolCallResponse,
  type ClientToolsDesktopInfo,
  type ClientToolUnattended,
  clientToolFailure,
} from '../../protocol/src/client-tools.mjs'
import type { ComputerUseTargetBinding } from '../../protocol/src/device-computer-use.mjs'
import {
  REMOTE_CHROME_APPROVAL,
  type RemoteChromePrompt,
} from '../../protocol/src/remote-chrome.mjs'
import {
  type DeclaredClientTools,
  noClientToolExecutor,
  pickClientToolExecutor,
} from '../../shared/src/client-tool-executor.mjs'
import type { ComputerUseRouter } from './computer-use-routing.mjs'
import { requestChromeApproval } from './remote-chrome-approval.mjs'
import type { RemoteChromeRouter } from './remote-chrome-routing.mjs'
import { isRestrictedForbiddenNamespace } from './restricted-session.mjs'
import type { TurnPrincipalPolicy } from './turn-principal-policy.mjs'
import { type UnattendedRole, unattendedNotice } from './unattended.mjs'
import type { UpstreamLink } from './upstream.mjs'
import { type Frame, idKey, isObject, type RpcId } from './wire.mjs'

/** 内部 EngineLink 和客户端上游都能作为答复通道；不把内部连接当作桌面执行方。 */
export interface ClientToolSource {
  readonly harness: string
  readonly available: boolean
  reply(raw: string): void
}

/** 一条客户端连接在这件事里要做的几样（ClientSession 实现） */
export interface ClientToolPeer {
  readonly id: string
  /** 握手完成、还没断开 */
  readonly ready: boolean
  /** 握手时声明能执行的命名空间。没声明 clientTools 扩展的是空的 */
  readonly clientToolNamespaces: DeclaredClientTools
  /** 握手时报的“我是哪台桌面端”（litchClientTools.desktop）。没报是 null */
  readonly desktop: ClientToolsDesktopInfo | null
  readonly remoteChrome?: boolean
  readonly chromeTargetRouting?: boolean
  readonly deviceComputerUse?: boolean
  readonly computerTargetRouting?: boolean
  /**
   * 把一次调用转给这条连接的客户端。frame 是上游发来的原样请求；客户端的答复交给 onAnswer。
   * 返回客户端看到的请求号（和这条连接上别的待答请求撞了时会换一个）
   */
  deliverClientTool(harness: string, frame: Frame, onAnswer: (reply: Frame) => void): RpcId
  /** 这次调用了结了（不是它答的）：告诉客户端这个请求有结果了，卡片收掉。不来自会话的调用 threadId 是 null */
  withdrawClientTool(facingId: RpcId, threadId: string | null): void
  /** 这条连接通往某个 harness 的上游连接 */
  upstream(harness: string): UpstreamLink | null
}

interface Call {
  key: string
  harness: string
  upstreamId: RpcId
  threadId: string
  turnId: string
  namespace: string
  frame: Frame
  /** 收到这一份的上游连接和它所属的客户端连接，按到达的先后 */
  copies: { link: ClientToolSource; peer: ClientToolPeer | null }[]
  executor: ClientToolPeer | null
  facingId: RpcId | null
  /** 还没挑出执行方、在等别的几份到齐的计时 */
  grace: NodeJS.Timeout | null
  remote: AbortController | null
}

export interface ClientToolRouterOptions {
  enabled?(harness: string, namespace: string): boolean
  remoteChrome?: RemoteChromeRouter
  computerUse?: ComputerUseRouter
  chromeHostLabel?(): string
  projectChromeApproval?(prompt: RemoteChromePrompt): () => void
  chromeFullAccess?(harness: string, threadId: string): Promise<boolean>
  /** 限时授权：这个会话的 Chrome 网站此刻放行（timed-approvals.mts） */
  timedApproval?(threadId: string, category: 'chrome'): boolean
  /** 会话在无人值守经理的树里（unattended.mts）：交出去的调用带上标记，执行方不弹卡等人 */
  unattended?(threadId: string): UnattendedRole | null
  /** 受限会话策略查询：用于硬拦截越权命名空间及禁止转交控制端桌面执行。 */
  restrictedPolicy?(
    threadId: string,
    turnId?: string,
  ): { restricted: boolean; imOnly?: boolean; policy: TurnPrincipalPolicy | null }

  /**
   * 按已知的发起者和订阅者挑不出执行方时，等其余几份到齐的工夫（毫秒）。几份是 codex 一口气发给
   * 各条连接的，各走各的套接字，前后差几毫秒；收到某一份的连接本身就说明它订阅着（比如子代理的会话
   * 一建出来就挂到所有连接上，设备进程看不到订阅的应答），等这一下免得在声明过的那条的那份到达之前
   * 就判了“没人能执行”
   */
  graceMs: number
  log(line: string): void
}

const sep = '\u0000'

/** 从浏览器工具参数中提取需要按严格域名白名单校验的目标 URL（含 run_actions 批处理）。 */
function extractBrowserUrls(args: unknown): string[] {
  if (!isObject(args)) return []
  const urls: string[] = []
  if (typeof args.url === 'string' && args.url.trim()) urls.push(args.url.trim())
  if (Array.isArray(args.urls)) {
    for (const item of args.urls) {
      if (typeof item === 'string' && item.trim()) urls.push(item.trim())
    }
  }
  if (Array.isArray(args.actions)) {
    for (const step of args.actions) {
      if (isObject(step) && 'arguments' in step) urls.push(...extractBrowserUrls(step.arguments))
    }
  }
  return urls
}

/** 受限回合启用了 allowedDomains 时，在设备侧对 litch_browser 调用做严格域名白名单前置校验。 */
function checkBrowserDomainAllowlist(
  rawParams: unknown,
  allowedDomains: readonly string[] | undefined,
): ClientToolCallResponse | null {
  if (allowedDomains === undefined || !isObject(rawParams)) return null
  const urls = extractBrowserUrls(rawParams.arguments)
  for (const url of urls) {
    if (!isUrlAllowedByStrictDomainAllowlist(url, allowedDomains)) {
      const detail = domainNotAllowedDetail(url, allowedDomains)
      return {
        success: false,
        contentItems: [
          {
            type: 'inputText',
            text: `[litch:blocked] [PRINCIPAL_POLICY_DOMAIN_FORBIDDEN] ${detail.message}`,
          },
          { type: 'inputText', text: JSON.stringify({ error: detail }) },
        ],
      }
    }
  }
  return null
}

/**
 * 最多记住 16384 次已了结调用，按先入先出淘汰，避免常驻设备随历史无限增长。
 * 保留跨回合的近期补发保护；会话卸载后及超过此窗口的旧请求由上游生命周期保证不再补发。
 */
export const CLIENT_TOOL_DONE_LIMIT = 16_384

export class ClientToolRouter {
  private readonly options: ClientToolRouterOptions
  private readonly peers = new Set<ClientToolPeer>()
  private readonly chromeDeliveries = new Map<ClientToolPeer, Set<() => void>>()
  /** 订阅着会话的连接，按订阅的先后。键：harness + 会话 */
  private readonly subscribers = new Map<string, ClientToolPeer[]>()
  /** 发起回合的连接。键：harness + 回合 */
  private readonly starters = new Map<string, ClientToolPeer>()
  private readonly managedTurns = new Set<string>()
  private readonly chromeOrigin = new Map<string, boolean>()
  /** 派出时父会话的获授权连接快照，仅在本设备进程内存活；断线后不转授给无关桌面。 */
  private readonly inherited = new Map<string, ClientToolPeer[]>()
  /** 还没了结的调用。键：harness + 会话 + callId */
  private readonly calls = new Map<string, Call>()
  /** 请求号到调用的键，认 codex 发来的 serverRequest/resolved 用。键：harness + 请求号 */
  private readonly byRequest = new Map<string, string>()
  /**
   * 已经了结的调用（键同 calls）：之后再到的那几份（迟到的、恢复会话时补发的）直接丢掉。
   * 值是请求索引，用于拦住各连接重复发来的 resolved；随会话清理，并受总量上限约束。
   */
  private readonly done = new Map<string, string>()
  /**
   * 会话正在跑的回合（turn/started 时记，turn/completed 时清）。键：会话；会话号各 harness 之间不重。
   * 命令行的调用（litch/clientTool/invoke）只带会话号，按它找发起这个回合的连接（client-tool-invoke.mts）
   */
  private readonly running = new Map<string, { harness: string; turnId: string }>()

  constructor(options: ClientToolRouterOptions) {
    this.options = options
  }

  /** 只有实际接到仍在途调用的桌面可以代它挂卡。 */
  ownsApprovalCall(
    peer: ClientToolPeer,
    threadId: string,
    callId: string,
    namespace: string,
  ): boolean {
    for (const call of this.calls.values())
      if (
        call.executor === peer &&
        call.threadId === threadId &&
        call.namespace === namespace &&
        isObject(call.frame.params) &&
        call.frame.params.callId === callId
      )
        return this.unattendedOf(threadId) !== null
    return false
  }

  authorizeComputerUse(
    harness: string,
    threadId: string,
    turnId: string,
    localEpoch: string | null,
  ): void {
    this.options.computerUse?.authorize({ harness, threadId, turnId }, localEpoch)
  }

  /** 连接握手完成 */
  join(peer: ClientToolPeer): void {
    this.peers.add(peer)
  }

  /** 这条连接订阅了会话（新建、恢复、分叉的应答回来了）。重复订阅不改先后 */
  subscribed(peer: ClientToolPeer, harness: string, threadId: string): void {
    const key = harness + sep + threadId
    const list = this.subscribers.get(key) ?? []
    if (!list.includes(peer)) list.push(peer)
    this.subscribers.set(key, list)
  }

  /** 附件清理只关心会话是否仍有客户端打开，不要求该客户端声明工具。 */
  hasSubscribers(harness: string, threadId: string): boolean {
    return (this.subscribers.get(harness + sep + threadId)?.length ?? 0) > 0
  }

  unsubscribed(peer: ClientToolPeer, harness: string, threadId: string): void {
    const key = harness + sep + threadId
    const list = this.subscribers.get(key)?.filter((one) => one !== peer) ?? []
    if (list.length) this.subscribers.set(key, list)
    else this.subscribers.delete(key)
  }

  /** 这条连接发起了一个回合（turn/start 的应答回来了） */
  turnStarted(peer: ClientToolPeer, harness: string, turnId: string): void {
    const key = harness + sep + turnId
    this.starters.set(key, peer)
    if (this.options.remoteChrome) this.chromeOrigin.set(key, peer.remoteChrome === true)
  }

  /** 客户端上游或内部连接发来一份客户端工具请求；peer 为 null 的内部连接不参与挑选执行方。 */
  offer(
    peer: ClientToolPeer | null,
    link: ClientToolSource,
    frame: Frame,
    upstreamId: RpcId,
  ): void {
    const params = isObject(frame.params) ? frame.params : {}
    const threadId = typeof params.threadId === 'string' ? params.threadId : ''
    const callId = typeof params.callId === 'string' ? params.callId : idKey(upstreamId)
    const key = [link.harness, threadId, callId].join(sep)
    if (this.done.has(key)) return
    let call = this.calls.get(key)
    if (!call) {
      call = {
        key,
        harness: link.harness,
        upstreamId,
        threadId,
        turnId: typeof params.turnId === 'string' ? params.turnId : '',
        namespace: String(params.namespace),
        frame,
        copies: [],
        executor: null,
        facingId: null,
        grace: null,
        remote: null,
      }
      this.calls.set(key, call)
      this.byRequest.set(link.harness + sep + idKey(upstreamId), key)
    }
    if (!call.copies.some((copy) => copy.link === link)) call.copies.push({ link, peer })
    if (call.executor || call.remote) return
    const restricted = this.options.restrictedPolicy?.(call.threadId, call.turnId || undefined)
    let restrictedPolicy: TurnPrincipalPolicy | null = null
    if (restricted?.restricted) {
      if (restricted.imOnly || isRestrictedForbiddenNamespace(call.namespace)) {
        this.finish(
          call,
          clientToolFailure(
            'blocked',
            `[PRINCIPAL_POLICY_TOOL_FORBIDDEN] Tool namespace "${call.namespace}" is forbidden in restricted sessions.`,
          ),
          '受限会话硬拒绝越权工具',
        )
        return
      }
      if (!restricted.policy) {
        this.finish(
          call,
          clientToolFailure(
            'blocked',
            `[PRINCIPAL_POLICY_MISSING] Restricted session "${call.threadId}" has no verified principal policy for this turn.`,
          ),
          '受限会话缺少回合策略',
        )
        return
      }
      restrictedPolicy = restricted.policy
      if (
        call.namespace === 'litch_computer' &&
        (!restrictedPolicy.allowedApps?.length || !this.options.computerUse?.authorized(call))
      ) {
        this.finish(
          call,
          clientToolFailure(
            'blocked',
            '[PRINCIPAL_POLICY_APP_FORBIDDEN] This turn has no authorized Computer Use apps.',
          ),
          '受限回合未授权工作机应用',
        )
        return
      }
      if (call.namespace === 'litch_browser') {
        const domainBlocked = checkBrowserDomainAllowlist(
          call.frame.params,
          restrictedPolicy.allowedDomains,
        )
        if (domainBlocked) {
          this.finish(call, domainBlocked, '受限会话域名白名单拦截')
          return
        }
      }
    }
    if (this.options.enabled?.(link.harness, call.namespace) === false) {
      this.finish(
        call,
        clientToolFailure(
          'disabled',
          '会话所在设备或 harness 已关闭这项工具。请在 Litch 设置中开启后再试。',
        ),
        '设备设置已关闭',
      )
      return
    }
    const executor = this.pick(call)
    if (this.routeChrome(call, executor, restrictedPolicy)) return
    if (this.routeComputerUse(call, executor, restrictedPolicy)) return
    // 受限回合禁止将未命中工作机本地运行时的工具回退或转交给控制端桌面执行。
    if (restrictedPolicy?.canUseControllerDevice === false) {
      this.finish(
        call,
        clientToolFailure(
          'blocked',
          `[PRINCIPAL_POLICY_CONTROLLER_FORBIDDEN] Restricted session "${call.threadId}" cannot dispatch "${call.namespace}" to a controller desktop.`,
        ),
        '受限会话禁止操作控制端设备',
      )
      return
    }
    if (executor) this.deliver(call, executor)
    else if (!call.grace)
      call.grace = setTimeout(() => {
        const current = this.calls.get(key)
        if (!current || current.executor || current.remote) return
        current.grace = null
        const late = this.pick(current)
        if (this.routeChrome(current, late, restrictedPolicy)) return
        if (this.routeComputerUse(current, late, restrictedPolicy)) return
        if (late) this.deliver(current, late)
        else this.finish(current, noClientToolExecutor(current.namespace), '没有能执行的连接')
      }, this.options.graceMs)
  }

  /** 发起者优先，其次订阅者、派出时继承的执行方，最后是收到了某一份的客户端连接。 */
  private pick(call: Call): ClientToolPeer | null {
    const starter = this.starters.get(call.harness + sep + call.turnId)
    const ordered = [...(this.subscribers.get(call.harness + sep + call.threadId) ?? [])]
    for (const peer of this.inherited.get(call.threadId) ?? [])
      if (!ordered.includes(peer)) ordered.push(peer)
    for (const { peer } of call.copies) if (peer && !ordered.includes(peer)) ordered.push(peer)
    // 常驻浏览器/CU/操作电脑工具可由之后上线的桌面执行；仍逐项检查能力，不扩到其他命名空间。
    if (['litch_browser', 'litch_computer', 'litch_machine'].includes(call.namespace))
      for (const peer of this.executors(call.namespace))
        if (!ordered.includes(peer)) ordered.push(peer)
    return pickClientToolExecutor(
      call.namespace,
      starter?.ready ? starter : null,
      ordered.filter((peer) => peer.ready),
      (peer) => peer.clientToolNamespaces,
      // 设备工具在 relay 里先截下；最终候选已在上面按常驻工具和会话关系选好。
      [],
      (call.frame.params as { tool?: string }).tool,
    )
  }

  private routeChrome(
    call: Call,
    executor: ClientToolPeer | null,
    restrictedPolicy: TurnPrincipalPolicy | null = null,
  ): boolean {
    const router = this.options.remoteChrome
    if (!router || call.namespace !== 'litch_browser' || !isObject(call.frame.params)) return false
    const raw = call.frame.params
    if (
      typeof raw.tool !== 'string' ||
      typeof raw.callId !== 'string' ||
      !call.threadId ||
      !call.turnId
    )
      return false
    const params: ClientToolCallParams = {
      threadId: call.threadId,
      turnId: call.turnId,
      callId: raw.callId,
      namespace: call.namespace,
      tool: raw.tool,
      arguments: raw.arguments,
    }
    const scope = { harness: call.harness, threadId: call.threadId, turnId: call.turnId }
    const turn = call.harness + sep + call.turnId
    // 老桌面发起的回合保持旧路由，包括发起者断线以后。
    const negotiated =
      this.chromeOrigin.get(turn) ??
      (this.managedTurns.has(turn) ||
        (call.copies.some((copy) => copy.peer?.remoteChrome) && executor?.remoteChrome !== false))
    const abort = new AbortController()
    // 受限回合禁止使用控制端桌面浏览器，只允许命中工作机本地浏览器或明确拒绝。
    const desktop =
      restrictedPolicy?.canUseControllerDevice === false
        ? null
        : executor?.remoteChrome && executor.chromeTargetRouting
          ? executor
          : null
    let fullAccess: Promise<boolean> | undefined
    const fullAccessOf = () =>
      (fullAccess ??=
        this.options.chromeFullAccess?.(call.harness, call.threadId) ?? Promise.resolve(false))
    const routed = router.route(scope, params, {
      negotiated,
      fullAccess: fullAccessOf,
      signal: abort.signal,
      controller: desktop
        ? {
            id: desktop.id,
            hostLabel: desktop.desktop?.name || desktop.desktop?.hostname || 'Litch desktop',
            ready: () => desktop.ready,
            call: async (params, signal) => {
              call.executor = desktop
              const unattended = this.unattendedOf(call.threadId)
              const result = await this.callDesktop(
                desktop,
                call.harness,
                {
                  id: `remote-chrome:${randomUUID()}`,
                  method: 'item/tool/call',
                  params: unattended ? { ...params, litchUnattended: unattended } : params,
                },
                signal,
              )
              if (
                !isObject(result) ||
                typeof result.success !== 'boolean' ||
                !Array.isArray(result.contentItems)
              )
                return clientToolFailure(
                  'failed',
                  'The Chrome controller disconnected or did not reply.',
                )
              return result as unknown as ClientToolCallResponse
            },
          }
        : null,
      ask: async (ask, signal) => {
        const fullAccess = await fullAccessOf()
        if (signal.aborted || this.options.enabled?.(call.harness, call.namespace) === false)
          return null
        if (fullAccess) {
          if (ask.kind === 'site') return 'once'
          throw new Error(
            'Sign-in is required. Full access does not wait for manual login. Sign in on the device Chrome and retry.',
          )
        }
        if (ask.kind === 'site' && this.options.timedApproval?.(call.threadId, 'chrome')) {
          this.options.log(`会话 ${call.threadId} 的 Chrome 网站在限时授权内，放行`)
          return 'once'
        }
        // 已授权的放行在这之前：走到这里就是要人点头了，无人值守时不出卡
        const unattended = this.unattendedOf(call.threadId)
        if (unattended) throw new Error(unattended.notice)
        const approver = this.chromeApprover(call, desktop)
        if (!approver)
          throw new Error(
            'Connect a Litch desktop to approve access on the session device. The requested action was not executed.',
          )
        const decision = await requestChromeApproval({
          scope,
          callId: params.callId,
          ask,
          signal,
          hostLabel: this.options.chromeHostLabel?.() ?? '',
          deliver: (prompt, signal) => this.deliverChromeApproval(call, approver, prompt, signal),
          project: this.options.projectChromeApproval ?? (() => () => {}),
        })
        // 审批等待期间设备或 harness 可以关闭浏览器；迟到的答复不能恢复执行权。
        return this.options.enabled?.(call.harness, call.namespace) === false ? null : decision
      },
    })
    if (!routed) return false
    if (call.grace) clearTimeout(call.grace)
    call.grace = null
    call.remote = abort
    void routed.then((result) => {
      if (this.calls.get(call.key) !== call) return
      this.send(call, { id: call.upstreamId, result })
      this.settle(call)
    })
    return true
  }

  private routeComputerUse(
    call: Call,
    executor: ClientToolPeer | null,
    restrictedPolicy: TurnPrincipalPolicy | null = null,
  ): boolean {
    const router = this.options.computerUse
    if (!router || call.namespace !== 'litch_computer' || !isObject(call.frame.params)) return false
    const raw = call.frame.params
    if (
      typeof raw.tool !== 'string' ||
      typeof raw.callId !== 'string' ||
      !call.threadId ||
      !call.turnId
    )
      return false
    const params: ClientToolCallParams = {
      threadId: call.threadId,
      turnId: call.turnId,
      callId: raw.callId,
      namespace: call.namespace,
      tool: raw.tool,
      arguments: raw.arguments,
    }
    const scope = { harness: call.harness, threadId: call.threadId, turnId: call.turnId }
    const abort = new AbortController()
    const forbidController = restrictedPolicy?.canUseControllerDevice === false
    const desktop =
      !forbidController &&
      executor?.ready &&
      executor.clientToolNamespaces.supports('litch_computer', raw.tool)
        ? executor
        : null
    // 受限回合强制锁定在工作机本地执行并透传 appAllowlist；模型不可覆盖为 controller。
    const turnBinding: ComputerUseTargetBinding | undefined = forbidController
      ? {
          location: 'sessionDevice',
          ...(restrictedPolicy.allowedApps !== undefined
            ? { appAllowlist: restrictedPolicy.allowedApps }
            : {}),
        }
      : undefined
    const routed = router.route(scope, params, {
      negotiated: router.authorized(scope),
      signal: abort.signal,
      ...(turnBinding ? { policy: turnBinding } : {}),
      controller: desktop
        ? {
            id: desktop.id,
            deviceId: desktop.desktop?.hostname || desktop.id,
            hostLabel: desktop.desktop?.name || desktop.desktop?.hostname || 'Litch desktop',
            ready: () => desktop.ready,
            call: async (forwarded, signal) => {
              call.executor = desktop
              const unattended = this.unattendedOf(call.threadId)
              const result = await this.callDesktop(
                desktop,
                call.harness,
                {
                  id: `computer-use:${randomUUID()}`,
                  method: 'item/tool/call',
                  params: unattended ? { ...forwarded, litchUnattended: unattended } : forwarded,
                },
                signal,
              )
              if (
                !isObject(result) ||
                typeof result.success !== 'boolean' ||
                !Array.isArray(result.contentItems)
              )
                return clientToolFailure(
                  'failed',
                  'The Computer Use controller disconnected or did not reply. It will not fall back to sessionDevice.',
                )
              return result as unknown as ClientToolCallResponse
            },
          }
        : null,
    })
    if (!routed) return false
    if (call.grace) clearTimeout(call.grace)
    call.grace = null
    call.remote = abort
    void routed.then((result) => {
      if (this.calls.get(call.key) !== call) return
      this.send(call, { id: call.upstreamId, result })
      this.settle(call)
    })
    return true
  }

  private chromeApprover(call: Call, preferred: ClientToolPeer | null): ClientToolPeer | null {
    const candidates = [
      preferred,
      this.starters.get(call.harness + sep + call.turnId),
      ...(this.subscribers.get(call.harness + sep + call.threadId) ?? []),
      ...(this.inherited.get(call.threadId) ?? []),
    ]
    return (
      candidates.find(
        (peer): peer is ClientToolPeer =>
          !!peer?.ready && peer.remoteChrome === true && peer.chromeTargetRouting === true,
      ) ?? null
    )
  }

  private async deliverChromeApproval(
    call: Call,
    first: ClientToolPeer,
    prompt: RemoteChromePrompt,
    signal: AbortSignal,
  ): Promise<unknown> {
    let peer: ClientToolPeer | null = first
    while (!signal.aborted) {
      if (peer) {
        const answer = await this.callDesktop(
          peer,
          call.harness,
          {
            id: `remote-chrome:${prompt.id}`,
            method: REMOTE_CHROME_APPROVAL,
            params: prompt,
          },
          signal,
        )
        if (answer !== null || peer.ready || signal.aborted) return answer
      }
      // 只重新送设备保管的卡，不重新执行 Chrome 请求。新连接必须已经订阅这一会话。
      await delay(250, undefined, { signal })
      peer = this.chromeApprover(call, null)
    }
    return null
  }

  private callDesktop(
    peer: ClientToolPeer,
    harness: string,
    frame: Frame,
    signal: AbortSignal,
  ): Promise<unknown> {
    if (!peer.ready || signal.aborted) return Promise.resolve(null)
    return new Promise((resolve) => {
      const pending = this.chromeDeliveries.get(peer) ?? new Set<() => void>()
      this.chromeDeliveries.set(peer, pending)
      let id: RpcId | null = null
      const finish = (result: unknown) => {
        signal.removeEventListener('abort', cancel)
        pending.delete(cancel)
        if (pending.size === 0) this.chromeDeliveries.delete(peer)
        resolve(result)
      }
      const cancel = () => {
        if (id !== null)
          peer.withdrawClientTool(id, (frame.params as { threadId: string }).threadId)
        finish(null)
      }
      pending.add(cancel)
      signal.addEventListener('abort', cancel, { once: true })
      id = peer.deliverClientTool(harness, frame, (reply) => finish(reply.result))
      if (signal.aborted) cancel()
    })
  }

  private deliver(call: Call, executor: ClientToolPeer): void {
    if (call.grace) clearTimeout(call.grace)
    call.grace = null
    call.executor = executor
    call.facingId = executor.deliverClientTool(call.harness, this.marked(call), (reply) => {
      if (this.calls.get(call.key) !== call) return
      this.send(call, { ...reply, id: call.upstreamId })
      this.settle(call)
    })
  }

  /** 无人值守的会话：转给执行方的那份参数带上 litchUnattended，原帧不动（迟到的几份还按原样认） */
  private marked(call: Call): Frame {
    const unattended = this.unattendedOf(call.threadId)
    if (!unattended || !isObject(call.frame.params)) return call.frame
    return { ...call.frame, params: { ...call.frame.params, litchUnattended: unattended } }
  }

  /** 交给执行方的无人值守标记：会话不在无人值守经理的树里是 null（命令行调用也用它） */
  unattendedOf(threadId: string): ClientToolUnattended | null {
    const role = threadId ? this.options.unattended?.(threadId) : null
    return role ? { notice: unattendedNotice(role) } : null
  }

  /**
   * 替这次调用答原生 codex。执行方自己的上游连接优先（它答的，从它那里回最自然），
   * 不行就用收到过某一份的、再不行用任何一条还连着这个 harness 的。都不在了返回 false
   */
  private send(call: Call, reply: Frame): boolean {
    const link = this.replyLink(call)
    if (!link) return false
    link.reply(JSON.stringify(reply))
    return true
  }

  private replyLink(call: Call): ClientToolSource | null {
    const candidates: (ClientToolSource | null | undefined)[] = [
      // 内部连接收到的调用先从原通道答，适配器不必接受另一条连接上的请求号。
      ...call.copies
        .filter(
          (copy) => copy.peer === null || !(copy.link as UpstreamLink).dialect?.clientToolsByDevice,
        )
        .map((copy) => copy.link),
      call.executor?.upstream(call.harness),
      ...call.copies.map((copy) => copy.link),
      ...[...this.peers].map((peer) => peer.upstream(call.harness)),
    ]
    return candidates.find((link): link is ClientToolSource => !!link?.available) ?? null
  }

  /** 替这次调用回一个结果并了结。执行方那边要是还挂着卡片，收掉 */
  private finish(call: Call, result: unknown, why: string): void {
    const sent = this.send(call, { id: call.upstreamId, result })
    this.options.log(
      `${call.harness} 的客户端工具调用 ${call.namespace}（会话 ${call.threadId}）${why}，${sent ? '已替它回失败' : '上游已不在，没法回'}`,
    )
    this.withdraw(call)
  }

  private withdraw(call: Call): void {
    const { executor, facingId } = call
    this.settle(call)
    call.remote?.abort()
    if (executor && facingId !== null && executor.ready)
      executor.withdrawClientTool(facingId, call.threadId)
  }

  private settle(call: Call): void {
    if (call.grace) clearTimeout(call.grace)
    call.grace = null
    this.calls.delete(call.key)
    const request = call.harness + sep + idKey(call.upstreamId)
    this.byRequest.delete(request)
    this.done.set(call.key, request)
    if (this.done.size > CLIENT_TOOL_DONE_LIMIT) {
      const oldest = this.done.keys().next().value
      if (oldest !== undefined) this.done.delete(oldest)
    }
  }

  /** 原生 codex 说这个请求有结果了。是这里在管的调用就返回 true：这条通知不再往客户端转 */
  resolved(link: ClientToolSource, requestId: RpcId): boolean {
    const request = link.harness + sep + idKey(requestId)
    const key = this.byRequest.get(request)
    // 已了结的索引不留在 byRequest；近期完成记录仍拦住其他连接上的重复通知。
    if (key === undefined) {
      for (const completed of this.done.values()) if (completed === request) return true
      return false
    }
    const call = this.calls.get(key)
    if (call) this.withdraw(call)
    return true
  }

  /** 会话真正离开运行时或归档、删除时释放状态；单条连接退订不代表会话卸载。 */
  threadClosed(harness: string, threadId: string): void {
    this.options.remoteChrome?.endSession(harness, threadId)
    this.options.computerUse?.endSession(harness, threadId)
    for (const call of [...this.calls.values()])
      if (call.harness === harness && call.threadId === threadId)
        this.finish(
          call,
          clientToolFailure('failed', '会话已卸载、归档或删除，这次调用已取消。'),
          '随会话关闭',
        )
    const prefix = harness + sep + threadId + sep
    for (const key of this.done.keys()) if (key.startsWith(prefix)) this.done.delete(key)
    this.inherited.delete(threadId)
    this.subscribers.delete(harness + sep + threadId)
    const turn = this.running.get(threadId)
    if (turn?.harness === harness) {
      this.starters.delete(harness + sep + turn.turnId)
      this.managedTurns.delete(harness + sep + turn.turnId)
      this.chromeOrigin.delete(harness + sep + turn.turnId)
      this.running.delete(threadId)
    }
  }

  /** 两类上游连接收到的会话生命周期通知统一处理，重复通知可安全清理。 */
  threadEvent(harness: string, method: string, params: Record<string, unknown>): void {
    if (typeof params.threadId !== 'string') return
    if (
      method === 'thread/closed' ||
      method === 'thread/archived' ||
      method === 'thread/deleted' ||
      (method === 'thread/status/changed' &&
        isObject(params.status) &&
        params.status.type === 'notLoaded')
    )
      this.threadClosed(harness, params.threadId)
  }

  /** 回合结束：撤回待答调用、清掉发起者；已了结记录仍挡住恢复会话时补发的旧调用。 */
  turnEnded(harness: string, turnId: string): void {
    this.options.remoteChrome?.endTurn(harness, turnId)
    this.options.computerUse?.endTurn(harness, turnId)
    this.managedTurns.delete(harness + sep + turnId)
    this.chromeOrigin.delete(harness + sep + turnId)
    for (const call of [...this.calls.values()])
      if (call.harness === harness && call.turnId === turnId) this.withdraw(call)
    this.starters.delete(harness + sep + turnId)
    for (const [threadId, turn] of this.running)
      if (turn.harness === harness && turn.turnId === turnId) this.running.delete(threadId)
  }

  /** 会话的一个回合开始了（turn/started 通知；每条订阅着的连接各收到一份，记一次就够） */
  turnBegan(harness: string, threadId: string, turnId: string): void {
    this.running.set(threadId, { harness, turnId })
  }

  interrupt(harness: string, threadId: string, turnId: unknown): void {
    const turn = this.running.get(threadId)
    if (turn?.harness !== harness || turn.turnId !== turnId) return
    if (!this.options.remoteChrome && !this.options.computerUse) return
    this.options.remoteChrome?.endTurn(harness, turn.turnId)
    this.options.computerUse?.endTurn(harness, turn.turnId)
    for (const call of [...this.calls.values()])
      if (call.remote && call.harness === harness && call.turnId === turn.turnId)
        this.finish(
          call,
          clientToolFailure(
            'failed',
            call.namespace === 'litch_computer'
              ? 'The user interrupted this Computer Use call.'
              : 'The user interrupted this Chrome call.',
          ),
          '回合已打断',
        )
  }

  managedTurn(harness: string, turnId: string): void {
    this.managedTurns.add(harness + sep + turnId)
  }

  /** 子会话开回合前固定父会话当时的执行候选，支持跨 harness 和继续派出孙会话。 */
  inherit(parentId: string, childId: string): void {
    const turn = this.running.get(parentId)
    const starter = turn ? this.starters.get(turn.harness + sep + turn.turnId) : null
    const peers = new Set<ClientToolPeer>(starter ? [starter] : [])
    for (const [key, list] of this.subscribers)
      if (key.slice(key.indexOf(sep) + 1) === parentId) for (const peer of list) peers.add(peer)
    for (const peer of this.inherited.get(parentId) ?? []) peers.add(peer)
    const allowed = [...peers].filter((peer) => peer.ready && peer.clientToolNamespaces.size > 0)
    if (allowed.length) this.inherited.set(childId, allowed)
  }

  /** 还连着、声明了这个命名空间的连接，按连上的先后。namespace 为 null：声明了任何一个的都算 */
  executors(namespace: string | null): ClientToolPeer[] {
    return [...this.peers].filter(
      (peer) =>
        peer.ready &&
        (namespace === null
          ? peer.clientToolNamespaces.size > 0
          : peer.clientToolNamespaces.has(namespace)),
    )
  }

  /**
   * 按会话挑执行方（命令行调用用）：发起这个会话当前回合的连接，否则订阅着这个会话的连接里最早订阅的；
   * 都得还连着、声明了这个命名空间。candidates 给了就只在其中挑。挑不出返回 null。
   * turnId、harness 是知道的话这个会话当前的回合和所属的 harness（不论挑没挑出来）
   */
  executorForThread(
    threadId: string,
    namespace: string,
    candidates: readonly ClientToolPeer[],
  ): { peer: ClientToolPeer | null; harness: string | null; turnId: string | null } {
    const turn = this.running.get(threadId) ?? null
    const starter = turn ? (this.starters.get(turn.harness + sep + turn.turnId) ?? null) : null
    const subscribers: ClientToolPeer[] = []
    let harness = turn?.harness ?? null
    for (const [key, list] of this.subscribers) {
      const at = key.indexOf(sep)
      if (key.slice(at + 1) !== threadId) continue
      harness ??= key.slice(0, at)
      for (const peer of list) if (!subscribers.includes(peer)) subscribers.push(peer)
    }
    for (const peer of this.inherited.get(threadId) ?? [])
      if (!subscribers.includes(peer)) subscribers.push(peer)
    const allowed = (peer: ClientToolPeer) => peer.ready && candidates.includes(peer)
    const peer = pickClientToolExecutor(
      namespace,
      starter && allowed(starter) ? starter : null,
      subscribers.filter(allowed),
      (one) => one.clientToolNamespaces,
      [],
    )
    return { peer, harness, turnId: turn?.turnId ?? null }
  }

  /** 一条上游连接断了：它收到的那几份作废；一次调用再也没有路可以答的，就此了结 */
  dropped(link: ClientToolSource): void {
    for (const call of [...this.calls.values()]) {
      call.copies = call.copies.filter((copy) => copy.link !== link)
      if (!this.replyLink(call)) this.withdraw(call)
    }
  }

  /** 客户端连接断开：订阅、发起者里去掉它；它在执行的调用替它回 failed */
  left(peer: ClientToolPeer): void {
    this.peers.delete(peer)
    for (const cancel of this.chromeDeliveries.get(peer) ?? []) cancel()
    for (const [key, list] of this.subscribers) {
      const rest = list.filter((one) => one !== peer)
      if (rest.length) this.subscribers.set(key, rest)
      else this.subscribers.delete(key)
    }
    for (const [key, starter] of this.starters) if (starter === peer) this.starters.delete(key)
    for (const [key, list] of this.inherited) {
      const rest = list.filter((one) => one !== peer)
      if (rest.length) this.inherited.set(key, rest)
      else this.inherited.delete(key)
    }
    for (const call of [...this.calls.values()]) {
      call.copies = call.copies.filter((copy) => copy.peer !== peer)
      if (call.executor === peer)
        this.finish(
          call,
          clientToolFailure(
            'failed',
            `执行这次调用的 Litch 桌面端断开了连接，${call.namespace} 的这次调用没有结果，可能只做了一半。请告诉用户重新在 Litch 里打开这个会话后再试。`,
          ),
          '的执行方断开了',
        )
    }
  }
}
