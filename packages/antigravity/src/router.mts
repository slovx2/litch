import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { AcpAuthView } from '../../protocol/src/acp-controls.mjs'
import {
  AGY_ACCOUNT_BUSY,
  AGY_ACCOUNT_FIELD,
  AGY_ACCOUNTS,
  AGY_DEFAULT_ACCOUNT,
  type AgyAccount,
  type AgyAccountState,
} from '../../protocol/src/agy-accounts.mjs'
import type { HarnessDeclaration } from '../../protocol/src/harness-capabilities.mjs'
import { HARNESS_IDENTITY } from '../../protocol/src/harness-identity.mjs'
import type { AgyAccountProof } from '../../shared/src/agy-account-proof.mjs'
import { backgroundTerminalsPage } from '../../shared/src/background-report.mjs'
import { declaredExtensions } from '../../shared/src/harness-declaration.mjs'
import type { JsonlLog } from '../../shared/src/log-file.mjs'
import { applyNotificationOptOut } from '../../shared/src/notification-opt-out.mjs'
import { ProtocolError, pageRecords, requiredString } from '../../shared/src/protocol-contract.mjs'
import { rpcEventLog } from '../../shared/src/rpc-log.mjs'
import {
  CODEX_PROTOCOL_VERSION,
  codexUserAgent,
  platformFamily,
  platformOs,
} from '../../shared/src/runtime-version.mjs'
import type { RpcPeer, WireMessage } from '../../shared/src/types.mjs'
import { AccountQuota, emptyQuota, queryQuota } from './account-limits.mjs'
import { AccountIdentityError, AgyAccounts, sharedDataDir } from './accounts.mjs'
import { observeAgyLog } from './agy-email.mjs'
import { type Backend, loadAcp } from './backend-loader.mjs'
import { AgyCredentialVault, FORCE_FILE_TOKEN, removeLegacyLogin } from './credential-vault.mjs'
import { declaration } from './declaration.mjs'
import {
  accountFor,
  type BackendId,
  decodeThread,
  encodeThread,
  rewriteThreads,
  threadReferences,
} from './id-space.mjs'
import { RouterSettings } from './router-settings.mjs'
import { AntigravityServer } from './server.mjs'

interface Connection {
  peer: RpcPeer
  initializing: Promise<any>
}
interface Pending {
  backend: BackendId
  peerId: string
  resolve: (value: any) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}
interface LoginAttempt {
  id: string
  owner: string
  current: string
  attemptId?: string
  timer?: NodeJS.Timeout
  isolated?: ReturnType<AgyCredentialVault['createLogin']>
  server?: Backend
  running?: Promise<unknown> | undefined
  cancelled?: boolean
  cleanup?: Promise<void>
}
export interface RouterOptions {
  env?: NodeJS.ProcessEnv
  sdk?: Backend
  acp?: (account: string, env: NodeJS.ProcessEnv) => Promise<Backend>
  quota?: (account: string, signal: AbortSignal) => Promise<unknown>
}
const signedOutView: AcpAuthView = {
  status: 'signedOut',
  methods: [{ id: 'oauth-personal', name: 'Google', description: null, type: 'agent' }],
  logout: true,
  instruction: 'agy acp --login',
}
const blankConfig = { groups: [], settings: [], values: {}, actions: [], version: '', files: [] }
const capabilityKeys = [
  'displayName',
  'badge',
  'extensions',
  'features',
  'permissionPresets',
] as const

// 动态加载的 ACP 构建有自己的日志模块，读不到这一层已经取走的环境变量。
// 显式传记录器，且使用设备和客户端认得的会话 ID。
const log = rpcEventLog
function acpTimingLog(backend: BackendId): JsonlLog | null {
  return (
    log && {
      ...log,
      write(event, fields, level) {
        const id = fields?.threadId
        log.write(
          event,
          typeof id === 'string' ? { ...fields, threadId: encodeThread(backend, id) } : fields,
          level,
        )
      },
    }
  )
}

const accountReads = new Set([
  'thread/read',
  'thread/resume',
  'thread/turns/list',
  'thread/turns/items/list',
  'thread/items/list',
  'thread/unsubscribe',
  'thread/queue/list',
  'thread/attachment/list',
])
const accountWork = new Set([
  'thread/start',
  'thread/fork',
  'turn/start',
  'turn/steer',
  'thread/compact/start',
  'litch/thread/compact/start',
  'model/list',
  'config/read',
])
const localBackgroundControls = new Set([
  'thread/backgroundTerminals/list',
  'thread/backgroundTerminals/terminate',
  'thread/backgroundTerminals/clean',
])
const scopedMethods = new Set([
  'thread/start',
  'model/list',
  'config/read',
  'account/rateLimits/read',
])

class AccountFailure extends ProtocolError {
  readonly state: AgyAccountState | undefined
  readonly cliUnsupported: boolean
  readonly view: AcpAuthView | undefined

  constructor(
    message: string,
    options: {
      state?: AgyAccountState
      cliUnsupported?: boolean
      view?: AcpAuthView
    } = {},
  ) {
    super(-32004, message)
    this.state = options.state
    this.cliUnsupported = options.cliUnsupported ?? false
    this.view = options.view
  }
}

export class AntigravityRouter implements Backend {
  readonly settings: RouterSettings
  private readonly options: RouterOptions
  private sdk: Backend | undefined
  private readonly acp = new Map<BackendId, Promise<Backend>>()
  private readonly accounts: AgyAccounts
  private readonly dataDir: string | undefined
  private readonly vault: AgyCredentialVault | undefined
  private work = 0
  private readonly workWaiters = new Set<() => void>()
  private switching: Promise<void> | undefined
  private forceStopping = false
  private blocked = false
  private autoRecoverTried: string | undefined
  private defaultObservation: ReturnType<AntigravityRouter['observe']> | undefined
  private swap:
    | {
        target: string
        transaction: string
        identity?: ReturnType<AntigravityRouter['validate']>
      }
    | undefined
  private attempt: LoginAttempt | undefined
  private get nativeLogin() {
    return this.attempt?.id === AGY_DEFAULT_ACCOUNT
  }
  private readonly quotas = new Map<string, AccountQuota>()
  private readonly peers = new Map<
    string,
    { peer: RpcPeer; initialize: any; extensions: Set<string> }
  >()
  private readonly connections = new Map<string, Connection>()
  private readonly pending = new Map<string, Pending>()
  private readonly requests = new Map<
    string,
    { backend: BackendId; id: string | number | null; holders: Set<string> }
  >()
  private readonly declarations = new Map<BackendId, HarnessDeclaration>([['sdk', declaration]])
  private closed = false
  private readonly quotaPeers = new Set<string>()
  private readonly scopedQuotaPeers = new Map<string, Set<string>>()
  constructor(home: string, options: RouterOptions = {}) {
    this.settings = new RouterSettings(home)
    this.accounts = new AgyAccounts(home)
    this.options = options
    this.sdk = options.sdk
    this.dataDir = sharedDataDir(options.env ?? process.env)
    this.vault = this.dataDir ? new AgyCredentialVault(this.dataDir) : undefined
    try {
      this.vault?.recover(this.accounts.transaction)
      const current = this.accounts.current()
      if (
        this.vault?.privateHome &&
        current !== AGY_DEFAULT_ACCOUNT &&
        this.accounts.find(current).state === 'ready' &&
        !this.vault.activeFile()
      )
        this.accounts.change(current, 'unavailable')
    } catch {
      // 恢复不确定时禁止启动 agy，让用户可以查看历史与诊断。
      this.blocked = true
    }
  }
  private environment(
    id: string,
    purpose: 'session' | 'quota' | 'login' = 'session',
  ): NodeJS.ProcessEnv {
    const env = this.options.env ?? process.env
    if (id === AGY_DEFAULT_ACCOUNT) return env
    const saved = {
      ...env,
      [FORCE_FILE_TOKEN]: 'true',
      AGY_ADC_AUTH: undefined,
      GOOGLE_APPLICATION_CREDENTIALS: undefined,
    }
    const home = this.vault?.privateHome
    if (!home || purpose === 'login') return saved
    if (purpose === 'quota') return { ...saved, HOME: home, USERPROFILE: home }
    return { ...saved, CHA_AGY_ARGS: this.vault?.acpArgs() }
  }
  private quota(id: string): AccountQuota {
    let quota = this.quotas.get(id)
    if (!quota) {
      quota = new AccountQuota(
        (signal) => {
          if (
            this.switching ||
            this.nativeLogin ||
            this.blocked ||
            id !== this.accounts.current() ||
            (this.vault?.privateHome &&
              id !== AGY_DEFAULT_ACCOUNT &&
              (this.accounts.find(id).state !== 'ready' || !this.vault.activeFile()))
          )
            return Promise.resolve(null)
          this.work++
          const query =
            this.options.quota?.(id, signal) ??
            queryQuota(join(this.settings.home, 'quota'), this.environment(id, 'quota'), signal)
          return query.finally(() => {
            this.finishWork()
          })
        },
        (rateLimits) => {
          // 标准额度通知跟随当前账号；带账号的通知仅发给显式订阅该账号的连接。
          if (id === this.accounts.current())
            for (const peerId of this.quotaPeers)
              this.peers.get(peerId)?.peer.send({
                method: 'account/rateLimits/updated',
                params: { rateLimits },
              })
          for (const peerId of this.scopedQuotaPeers.get(id) ?? [])
            this.peers.get(peerId)?.peer.send({
              method: 'account/rateLimits/updated',
              params: { rateLimits, litchAgyAccountId: id },
            })
        },
      )
      this.quotas.set(id, quota)
    }
    return quota
  }
  private backend(id: BackendId): Promise<Backend> {
    if (id === 'sdk') {
      this.sdk ??= new AntigravityServer(join(this.settings.home, 'sdk'), {
        env: this.options.env ?? process.env,
      })
      return Promise.resolve(this.sdk)
    }
    let server = this.acp.get(id)
    if (!server) {
      const active = this.swap?.target ?? this.accounts.current()
      const account = id === 'acp' ? active : accountFor(id)
      if (id === 'acp' && account === AGY_DEFAULT_ACCOUNT) this.defaultObservation = this.observe()
      const created: Promise<Backend> = Promise.resolve()
        .then(() => {
          if (this.options.acp) return this.options.acp(account, this.environment(account))
          const archived = id === 'acp' ? undefined : this.accounts.archive(account)?.state
          if (id !== 'acp' && !archived)
            throw new ProtocolError(-32602, '没有找到此独立账号的只读会话历史')
          return loadAcp(
            archived ?? this.settings.home,
            this.environment(account),
            acpTimingLog(id),
            undefined,
            `agy:${id}:`,
            !!archived,
          )
        })
        .then((resolved) => {
          if (id === 'acp' && (account !== AGY_DEFAULT_ACCOUNT || this.vault?.privateHome)) {
            if (
              (account !== AGY_DEFAULT_ACCOUNT || this.guardDefault()) &&
              (!resolved.setAccountGuard || !resolved.ensureAccount)
            )
              throw new ProtocolError(-32004, '无法核验 Antigravity 登录')
            // 后端可能先于第一个保存账号创建；每次真正起进程时再决定是否需要核验默认身份。
            resolved.setAccountGuard?.((profile) =>
              account === AGY_DEFAULT_ACCOUNT && !this.guardDefault()
                ? undefined
                : this.guardAccount(account, created, profile),
            )
          }
          // 活跃 ACP 后端首次启动或切换账号重建后，把所有已握手的连接都挂上，
          // 避免未重新发 ACP 请求的客户端或设备编排连接收不到状态与后台任务广播。
          if (id === 'acp' && !this.closed && this.acp.get('acp') === created)
            for (const entry of this.peers.values())
              this.attachAcpPeer(resolved, created, entry.peer)
          return resolved
        })
        .catch((error) => {
          if (this.acp.get(id) === created) this.acp.delete(id)
          if (error instanceof ProtocolError) throw error
          throw new ProtocolError(
            -32004,
            '官方 Antigravity ACP 后端不可用；请安装支持 agy 的 Litch 版本并配置 agy CLI',
          )
        })
      this.acp.set(id, created)
      server = created
    }
    return server
  }
  private finishWork(): void {
    this.work--
    if (this.work <= 0) {
      this.work = 0
      for (const wake of [...this.workWaiters]) wake()
    }
  }

  private rejectPendingAcp(message: string): void {
    for (const [id, pending] of this.pending)
      if (pending.backend === 'acp') {
        clearTimeout(pending.timer)
        this.pending.delete(id)
        pending.reject(new ProtocolError(-32004, message))
      }
  }

  private async waitWorkDrain(timeoutMs: number): Promise<void> {
    if (this.work <= 0) return
    if (timeoutMs <= 0)
      throw new ProtocolError(-32004, '等待 Antigravity 进行中的操作结束超时，未切换账号')
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer)
        this.workWaiters.delete(done)
        resolve()
      }
      const timer = setTimeout(() => {
        this.workWaiters.delete(done)
        reject(new ProtocolError(-32004, '等待 Antigravity 进行中的操作结束超时，未切换账号'))
      }, timeoutMs)
      timer.unref?.()
      this.workWaiters.add(done)
      if (this.work <= 0) done()
    })
  }

  private forceSwitchTimeoutMs(): number {
    const raw = (this.options.env ?? process.env).CHA_AGY_FORCE_SWITCH_TIMEOUT_MS
    const given = Number(raw)
    return Number.isFinite(given) && given > 0 ? given : 25_000
  }

  private async discardActive(): Promise<void> {
    const server = this.acp.get('acp')
    this.quotas.get(this.accounts.current())?.invalidate()
    this.rejectPendingAcp('Antigravity 正在切换账号，旧账号请求已中止')
    if (server) {
      try {
        await (await server).close()
      } catch (error) {
        this.blocked = true
        throw error
      }
    }
    this.acp.delete('acp')
    this.declarations.delete('acp')
    for (const peer of this.peers.keys()) this.connections.delete(`acp:${peer}`)
    for (const [id, request] of this.requests)
      if (request.backend === 'acp') this.requests.delete(id)
    this.rejectPendingAcp('Antigravity 正在切换账号，旧账号请求已中止')
  }

  private accountId(params: any): string {
    return this.accounts.find(params[AGY_ACCOUNT_FIELD] ?? this.accounts.current()).id
  }
  private requireAccounts(peer: RpcPeer): void {
    if (!this.peers.get(peer.id)?.extensions.has(AGY_ACCOUNTS))
      throw new ProtocolError(-32602, `${AGY_ACCOUNTS} 扩展未声明`)
  }
  private async probe(peer: RpcPeer) {
    const server = await this.backend('acp')
    return server.probeAccount
      ? server.probeAccount()
      : {
          view: (await this.call('acp', peer, 'litch/acp/auth/read', {})) as AcpAuthView,
          identity: null,
          pid: undefined,
        }
  }

  private observe() {
    return this.dataDir
      ? observeAgyLog(this.dataDir)
      : () => ({
          email: undefined,
          loginEmail: undefined,
          fileMode: false,
          conflict: false,
        })
  }

  private async inspect(
    id: string,
    peer: RpcPeer,
    observe: ReturnType<AntigravityRouter['observe']>,
    login = false,
    isolated?: Backend,
  ) {
    const proof = isolated ? await isolated.probeAccount?.() : await this.probe(peer)
    if (!proof) throw new ProtocolError(-32004, '无法核验 Antigravity 登录')
    return this.validate(id, proof, observe(proof.pid, login), !!isolated)
  }

  private validate(
    id: string,
    proof: AgyAccountProof,
    seen: ReturnType<ReturnType<AntigravityRouter['observe']>>,
    isolated = false,
  ) {
    const { view, identity } = proof
    if (id !== AGY_DEFAULT_ACCOUNT && !seen.fileMode)
      throw new AccountFailure(
        '当前 agy 版本无法确认文件凭据模式，请更新 agy 或使用设备的默认账号',
        { state: 'unavailable', cliUnsupported: true },
      )
    if (view.status === 'signedOut')
      throw new AccountFailure(view.issue?.text ?? 'Antigravity 凭据不可用，请重新登录此账号', {
        state: 'signedOut',
        view,
      })
    if (view.issue) throw new AccountFailure(view.issue.text, { view })
    if (view.status !== 'signedIn')
      throw new ProtocolError(-32004, 'Antigravity 凭据状态暂时无法确认，请稍后重试')
    if (!isolated && id !== AGY_DEFAULT_ACCOUNT && !this.vault?.activeFile())
      throw new AccountFailure('agy 未留下有效的文件凭据，请重新登录此账号', {
        state: 'unavailable',
      })
    // 官方 CLI 更新后若在私有目录另开 WAL 或替换了链接，在发布此进程之前停止。
    if (!isolated && id !== AGY_DEFAULT_ACCOUNT) this.vault?.prepareSession()
    try {
      const reported = seen.conflict ? { conflict: true } : identity
      if (seen.loginEmail) this.accounts.verify(id, reported, seen.loginEmail, false)
      const verified = this.accounts.verify(id, reported, seen.email, true)
      return { verified, email: seen.email }
    } catch (error) {
      if (error instanceof AccountIdentityError && error.reason === 'mismatch')
        throw new AccountFailure(error.message, { state: 'mismatch' })
      throw error
    }
  }

  /** 非默认账号曾被标为 unavailable 但本地凭据文件仍在时，允许通过 inspect 重新核验恢复。 */
  private recoverable(id: string): boolean {
    if (id === AGY_DEFAULT_ACCOUNT) return false
    if (this.accounts.find(id).state !== 'unavailable') return false
    return id === this.accounts.current() ? !!this.vault?.activeFile() : !!this.vault?.has(id)
  }

  // 旧版可能在默认位置留有已保存账号。切回后新起的普通、受管进程也不能误用它。
  private guardDefault(): boolean {
    return (
      !!this.vault?.privateHome &&
      this.accounts
        .list()
        .some((row) => row.id !== AGY_DEFAULT_ACCOUNT && (row.email || row.identityVerified))
    )
  }

  // 进程可以由列表、动态工具或后台唤醒在路由请求之外换代。每次启动都独立记录
  // 日志起点，核验失败只拒绝这个候选进程，不关闭承载后台命令和订阅的 ACP 后端。
  private guardAccount(id: string, owner: Promise<Backend>, profile?: string) {
    if (id !== AGY_DEFAULT_ACCOUNT) this.vault?.prepareSession()
    const observe = profile ? observeAgyLog(profile) : this.observe()
    return (proof: AgyAccountProof) => {
      if (
        this.closed ||
        this.acp.get('acp') !== owner ||
        (this.swap?.target ?? this.accounts.current()) !== id
      )
        throw new ProtocolError(-32004, 'Antigravity 当前账号已变化，请重新读取账号')
      // 登录过程不能被设备原先的冲突身份挡住；提交时仍由 inspect 核验新身份。
      if (id === AGY_DEFAULT_ACCOUNT && this.nativeLogin) return
      try {
        const identity = this.validate(id, proof, observe(proof.pid))
        if (this.swap) {
          this.swap.identity = identity
          return
        }
        const state = this.accounts.find(id).state
        if (state !== 'ready') {
          if (id !== AGY_DEFAULT_ACCOUNT && !this.recoverable(id))
            throw new ProtocolError(-32004, '此 Antigravity 账号不可用，请重新登录或切换账号')
          this.accounts.remember(id, identity.verified, identity.email)
        }
        if (this.autoRecoverTried === id) this.autoRecoverTried = undefined
      } catch (error) {
        if (!this.swap && error instanceof AccountFailure && error.state && !error.cliUnsupported)
          this.accounts.change(id, error.state)
        throw error
      }
    }
  }

  private async checkReady(): Promise<void> {
    if (this.blocked)
      throw new ProtocolError(
        -32004,
        'Antigravity 账号状态未能恢复，请重启设备上的 Antigravity 运行时',
      )
    if (this.switching || this.nativeLogin)
      throw new ProtocolError(-32004, 'Antigravity 账号正在切换，请稍后重试')
    const id = this.accounts.current()
    const account = this.accounts.find(id)
    if (id === AGY_DEFAULT_ACCOUNT && account.state !== 'mismatch') {
      if (this.guardDefault()) await this.ensureActiveAccount()
      return
    }
    if (account.state !== 'ready' && !this.recoverable(id))
      throw new ProtocolError(-32004, '此 Antigravity 账号不可用，请重新登录或切换账号')
    if (!this.vault?.activeFile()) {
      this.accounts.change(id, 'unavailable')
      throw new ProtocolError(-32004, 'Antigravity 文件凭据已缺失，请重新登录或切换账号')
    }
    await this.ensureActiveAccount()
  }

  private async ensureActiveAccount() {
    const server = await this.backend('acp')
    if (!server.ensureAccount) throw new ProtocolError(-32004, '无法核验 Antigravity 登录')
    await server.ensureAccount()
  }

  private async inspectSwap(id: string, peer: RpcPeer) {
    if (id === AGY_DEFAULT_ACCOUNT) return this.inspect(id, peer, this.observe())
    // 事务期间只有目标后端能启动。复用启动时已核验的身份，不再请求一次 session/list。
    await this.ensureActiveAccount()
    if (this.swap?.target !== id || !this.swap.identity)
      throw new ProtocolError(-32004, '无法核验 Antigravity 登录')
    return this.swap.identity
  }

  private async exclusive<T>(action: () => Promise<T>, force = false): Promise<T> {
    if (this.switching || this.blocked || this.closed)
      throw new ProtocolError(-32004, 'Antigravity 正在切换或账号状态异常，请重新读取账号')
    const busy = () =>
      new ProtocolError(AGY_ACCOUNT_BUSY, 'Antigravity 有进行中的操作，正在等待空闲')
    if (!force && this.work) throw busy()
    // 在第一次 await 前封住新回合，短暂的凭据事务结束后再按生效账号接收请求。
    let release!: () => void
    this.switching = new Promise((resolve) => {
      release = resolve
    })
    try {
      if (!force && (await this.acp.get('acp'))?.accountBusy?.()) throw busy()
      return await action()
    } finally {
      this.forceStopping = false
      this.switching = undefined
      release()
    }
  }

  /**
   * 显式强切在打开凭据事务前的停止阶段：取消旧账号额度查询、停止当前共享 ACP 后端的全部
   * 回合/后台看护/命令并排空在途请求。失败或发起连接断开时绝不移动凭据。
   */
  private async stopForForceSwitch(peer: RpcPeer, from: string): Promise<{ wasBusy: boolean }> {
    const timeoutMs = this.forceSwitchTimeoutMs()
    const deadline = Date.now() + timeoutMs
    const remaining = () => Math.max(0, deadline - Date.now())
    this.forceStopping = true
    this.quotas.get(from)?.invalidate()
    let stoppedServer = false
    let wasBusy = this.work > 0
    try {
      const active = this.acp.get('acp')
      if (active) {
        let server: Backend | null = null
        try {
          server = await active
        } catch {
          if (this.acp.get('acp') === active) this.acp.delete('acp')
        }
        if (server) {
          const busyNow = server.accountBusy?.() === true
          if (busyNow) wasBusy = true
          if (from === AGY_DEFAULT_ACCOUNT && !wasBusy) await this.rememberDefault(peer)
          if (!this.peers.has(peer.id) || this.closed) throw new ProtocolError(-32004, '连接已断开')
          if (server.stopForAccountSwitch) {
            stoppedServer = true
            await server.stopForAccountSwitch({ timeoutMs: remaining() })
          } else if (busyNow) {
            throw new ProtocolError(-32004, '当前 Antigravity 后端不支持强制停止运行中的工作')
          }
          if (server.accountBusy?.())
            throw new ProtocolError(-32004, '未能确认 Antigravity 旧账号工作全部停止，未切换账号')
        }
      }
      this.rejectPendingAcp('Antigravity 正在强制切换账号，旧账号请求已中止')
      await this.waitWorkDrain(remaining())
      if (!this.peers.has(peer.id) || this.closed) throw new ProtocolError(-32004, '连接已断开')
      return { wasBusy }
    } catch (error) {
      if (stoppedServer) {
        try {
          await this.discardActive()
        } catch (cleanupError) {
          throw cleanupError instanceof ProtocolError
            ? cleanupError
            : new ProtocolError(
                -32004,
                cleanupError instanceof Error
                  ? cleanupError.message
                  : '清理 Antigravity 旧进程失败',
              )
        }
      }
      if (error instanceof ProtocolError) throw error
      const code =
        typeof (error as { code?: unknown } | null)?.code === 'number'
          ? (error as { code: number }).code
          : -32004
      throw new ProtocolError(
        code,
        error instanceof Error ? error.message : '停止 Antigravity 旧账号工作失败',
      )
    } finally {
      this.forceStopping = false
    }
  }

  private async openSwap(
    peer: RpcPeer,
    target: string,
    incoming: string,
    options: { skipRememberDefault?: boolean } = {},
  ) {
    const from = this.accounts.current()
    if (!this.vault) throw new ProtocolError(-32004, '自定义 ACP 数据目录无法切换 Antigravity 账号')
    if (from === AGY_DEFAULT_ACCOUNT && !options.skipRememberDefault)
      await this.rememberDefault(peer)
    if (!this.peers.has(peer.id) || this.closed) throw new ProtocolError(-32004, '连接已断开')
    if ((await this.acp.get('acp'))?.accountBusy?.())
      throw new ProtocolError(-32004, 'Antigravity 已开始新回合，未切换账号')
    await this.discardActive()
    const transaction = this.vault.begin(from, incoming, target !== incoming)
    this.swap = { target, transaction }
    return transaction
  }

  private async rememberDefault(peer: RpcPeer) {
    const from = AGY_DEFAULT_ACCOUNT
    // 系统钥匙串中的两个集合都留在原位。切走前记住 agy 实际选中的原生身份，
    // 切回时由同一官方入口重新核对；不尝试自行决定哪个集合优先。
    try {
      const { view, identity, pid } = await this.probe(peer)
      const seen = this.defaultObservation?.(pid)
      if (view.status === 'signedIn' && !seen?.conflict)
        this.accounts.noteIdentity(
          from,
          this.accounts.verify(from, identity, seen?.email, false),
          seen?.email,
        )
    } catch {
      // 默认账号不可用不妨碍用户切到自己已保存、可核验的账号。
    }
  }

  private async rollBack(): Promise<void> {
    await this.discardActive()
    try {
      this.vault?.recover(this.accounts.transaction)
      this.swap = undefined
    } catch (error) {
      this.blocked = true
      throw error
    }
  }

  private async commit(
    id: string,
    transaction: string,
    verified: ReturnType<AgyAccounts['verify']>,
    email: string | undefined,
  ): Promise<void> {
    this.accounts.activate(id, verified, email, transaction)
    this.vault?.recover(transaction)
    this.swap = undefined
    if (this.autoRecoverTried === id) this.autoRecoverTried = undefined
    // 已打开额度的客户端继续跟随同一个设备主题，不需要重新开合用量面板。
    if (this.quotaPeers.size && this.settings.mode() === 'subscription')
      setImmediate(() => {
        if (this.accounts.current() === id && !this.nativeLogin && !this.switching && !this.closed)
          void this.quota(id).read()
      })
  }

  private async select(peer: RpcPeer, id: string, force = false) {
    if (this.blocked)
      throw new ProtocolError(
        -32004,
        'Antigravity 账号状态未能恢复，请重启设备上的 Antigravity 运行时',
      )
    if (this.closed || !this.peers.has(peer.id)) throw new ProtocolError(-32004, '连接已断开')
    if (this.attempt || this.switching)
      throw new ProtocolError(-32004, '请先结束 Antigravity 登录或切换')
    const from = this.accounts.current()
    if (id === from) {
      if (this.recoverable(id)) {
        this.work++
        try {
          await this.checkReady()
        } finally {
          this.finishWork()
        }
      }
      return { current: id }
    }
    if (!this.vault) throw new ProtocolError(-32004, '自定义 ACP 数据目录无法切换 Antigravity 账号')
    if (
      id !== AGY_DEFAULT_ACCOUNT &&
      (!this.vault.has(id) || (this.accounts.find(id).state !== 'ready' && !this.recoverable(id)))
    )
      throw new ProtocolError(-32004, '请先登录此 Antigravity 账号')
    if (force) this.vault.preflight(from, id)
    return this.exclusive(async () => {
      if (force) await this.stopForForceSwitch(peer, from)
      const transaction = await this.openSwap(peer, id, id, {
        skipRememberDefault: force,
      })
      try {
        const identity = await this.inspectSwap(id, peer)
        if (!this.peers.has(peer.id) || this.closed) throw new ProtocolError(-32004, '连接已断开')
        await this.commit(id, transaction, identity.verified, identity.email)
      } catch (error) {
        await this.rollBack()
        if (error instanceof AccountFailure) {
          if (error.state) this.accounts.change(id, error.state)
        }
        if (
          id === AGY_DEFAULT_ACCOUNT &&
          error instanceof AccountFailure &&
          error.state === 'mismatch'
        )
          throw new ProtocolError(-32004, `Litch 当前账号未切换。${error.message}`)
        throw error
      }
      return { current: id }
    }, force)
  }

  private async manageAccount(peer: RpcPeer, method: string, params: any): Promise<unknown> {
    if (method === 'litch/acp/accounts/list') {
      const current = this.accounts.current()
      if (
        !this.nativeLogin &&
        !this.switching &&
        !this.blocked &&
        this.recoverable(current) &&
        this.autoRecoverTried !== current
      ) {
        this.autoRecoverTried = current
        this.work++
        try {
          await this.checkReady()
        } catch {
          // 复验失败时返回最新状态，不阻断账号列表读取。
        } finally {
          this.finishWork()
        }
      }
      return {
        current: this.accounts.current(),
        accounts: this.accounts.list(),
        subscription: this.settings.mode() === 'subscription',
        forceSelect: true,
      }
    }
    if (method === 'litch/acp/accounts/add') {
      if (!this.vault)
        throw new ProtocolError(-32004, '自定义 ACP 数据目录无法添加 Antigravity 账号')
      return { account: this.accounts.add(params.label) }
    }
    const id = this.accountId(params)
    if (method === 'litch/acp/accounts/rename')
      return { account: this.accounts.rename(id, params.label) }
    if (method === 'litch/acp/accounts/select') return this.select(peer, id, params.force === true)
    if (method !== 'litch/acp/accounts/delete')
      throw new ProtocolError(-32601, '未知 Antigravity 账号操作')
    if (id === AGY_DEFAULT_ACCOUNT) throw new ProtocolError(-32602, '默认账号可以退出，不能删除')
    return { account: await this.signOut(id, peer, 'deleted') }
  }

  private async signOut(
    id: string,
    peer: RpcPeer,
    state: 'signedOut' | 'deleted',
  ): Promise<AgyAccount> {
    if (this.switching || this.blocked || this.attempt?.id === id || this.nativeLogin)
      throw new ProtocolError(-32004, '请先结束 Antigravity 登录或切换')
    if (id !== AGY_DEFAULT_ACCOUNT) {
      if (id === this.accounts.current()) await this.select(peer, AGY_DEFAULT_ACCOUNT)
      if (this.accounts.current() === id || this.switching || this.attempt?.id === id)
        throw new ProtocolError(-32004, 'Antigravity 账号已变化，请重新读取')
      this.vault?.delete(id)
      removeLegacyLogin(this.settings.home, id)
      return this.accounts.change(id, state)
    }
    if (this.attempt) throw new ProtocolError(-32004, '请先结束 Antigravity 登录')
    if (id !== this.accounts.current()) throw new ProtocolError(-32004, '请先切回默认账号')
    return this.exclusive(async () => {
      await this.call('acp', peer, 'litch/acp/auth/logout', {})
      await this.discardActive()
      return this.accounts.change(id, state)
    })
  }

  private checkAttempt(attempt: LoginAttempt) {
    if (
      attempt !== this.attempt ||
      attempt.cancelled ||
      this.closed ||
      !this.peers.has(attempt.owner) ||
      this.accounts.current() !== attempt.current
    )
      throw new ProtocolError(-32004, 'Antigravity 登录已取消或账号已变化')
  }

  private finish(attempt: LoginAttempt, success = false): Promise<void> {
    attempt.cleanup ??= (async () => {
      clearTimeout(attempt.timer)
      try {
        if (attempt.isolated) {
          await attempt.server?.close()
          if (!success && this.swap) await this.rollBack()
          attempt.isolated.remove()
        } else if (
          !success &&
          attempt.id === AGY_DEFAULT_ACCOUNT &&
          (attempt.server || this.swap)
        ) {
          await this.rollBack()
        }
      } finally {
        if (this.attempt === attempt) this.attempt = undefined
      }
    })()
    return attempt.cleanup
  }

  private async cancel(attempt: LoginAttempt) {
    attempt.cancelled = true
    if (attempt.attemptId) attempt.server?.cancelTerminalLogin?.(attempt.attemptId)
    await attempt.running?.catch(() => {})
    await this.finish(attempt)
  }

  // 临时 ACP 没有任何真实会话或订阅者。只接收本次调用的应答，不转播通知。
  private async loginCall(attempt: LoginAttempt, peer: RpcPeer, method: string, params: any) {
    this.checkAttempt(attempt)
    if (!attempt.isolated) return this.call('acp', peer, method, params)
    if (!attempt.server) throw new ProtocolError(-32004, 'Antigravity 登录进程不可用')
    const local: RpcPeer = {
      id: peer.id,
      close() {},
      send: (message) => {
        if (!('method' in message)) this.receive('acp', peer, message)
      },
    }
    return this.raw('acp', attempt.server, local, method, params)
  }

  private async prepareLogin(attempt: LoginAttempt, peer: RpcPeer, methodId: string) {
    const { id } = attempt
    try {
      if (id !== AGY_DEFAULT_ACCOUNT) {
        if (!this.vault)
          throw new ProtocolError(-32004, '自定义 ACP 数据目录无法添加 Antigravity 账号')
        const isolated = this.vault.createLogin()
        attempt.isolated = isolated
        const { home, data } = isolated
        const env = {
          ...this.environment(id, 'login'),
          HOME: home,
          USERPROFILE: home,
          APPDATA: join(home, 'AppData', 'Roaming'),
          LOCALAPPDATA: join(home, 'AppData', 'Local'),
          XDG_CONFIG_HOME: join(home, '.config'),
          XDG_DATA_HOME: join(home, '.local', 'share'),
          XDG_CACHE_HOME: join(home, '.cache'),
          XDG_STATE_HOME: join(home, '.local', 'state'),
          ...(process.platform === 'linux'
            ? { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null/litch-agy' }
            : {}),
        }
        const observe = observeAgyLog(data)
        attempt.server = await (this.options.acp?.(id, env) ?? loadAcp(home, env))
        await this.loginCall(attempt, peer, 'initialize', this.peers.get(peer.id)?.initialize)
        const proof = await attempt.server.probeAccount?.()
        if (!proof || !observe(proof.pid).fileMode)
          throw new ProtocolError(-32004, '当前 agy 不支持文件凭据模式，已停止添加账号')
      } else {
        if (id !== attempt.current) await this.openSwap(peer, id, id)
        attempt.server = await this.backend('acp')
      }
      const response = await this.loginCall(attempt, peer, 'litch/acp/auth/authenticate', {
        methodId,
      })
      this.checkAttempt(attempt)
      if (typeof response?.login?.attemptId !== 'string')
        throw new ProtocolError(-32004, 'Antigravity 登录未开始')
      attempt.attemptId = response.login.attemptId
      attempt.timer = setTimeout(() => void this.cancel(attempt).catch(() => {}), 600_000)
      attempt.timer.unref()
      return response
    } catch (error) {
      await this.finish(attempt)
      throw error
    }
  }

  private async submitLogin(attempt: LoginAttempt, peer: RpcPeer, authorizationCode: string) {
    const { id, isolated } = attempt
    try {
      clearTimeout(attempt.timer)
      const observe = isolated ? observeAgyLog(isolated.data) : this.observe()
      await this.loginCall(attempt, peer, 'litch/acp/auth/continue', {
        attemptId: attempt.attemptId,
        authorizationCode,
      })
      this.checkAttempt(attempt)
      if (
        isolated &&
        attempt.current === AGY_DEFAULT_ACCOUNT &&
        !this.accounts.find(AGY_DEFAULT_ACCOUNT).identity
      ) {
        // 首次添加时也要排除原生账号重复；只查询当前 ACP，不移动其文件。
        this.work++
        try {
          await this.rememberDefault(peer)
        } finally {
          this.finishWork()
        }
      }
      const identity = await this.inspect(
        id,
        peer,
        observe,
        true,
        isolated ? attempt.server : undefined,
      )
      this.checkAttempt(attempt)
      if (isolated) {
        if (!attempt.server || !this.vault)
          throw new ProtocolError(-32004, 'Antigravity 登录已失效')
        await attempt.server.close()
        delete attempt.server
        this.checkAttempt(attempt)
        this.accounts.assertCanSignIn(id)
        isolated.stage()
        if (id !== attempt.current) {
          this.vault.save(isolated.scratch, id, () =>
            this.accounts.remember(id, identity.verified, identity.email),
          )
        } else {
          // 当前账号的旧文件仍在。此刻才停进程做事务，在共享目录用新 ACP 再核验一次。
          const transaction = await this.openSwap(peer, id, isolated.scratch)
          const active = await this.inspectSwap(id, peer)
          this.checkAttempt(attempt)
          await this.commit(id, transaction, active.verified, active.email)
        }
      } else {
        await this.commit(
          id,
          this.swap?.transaction ?? randomUUID(),
          identity.verified,
          identity.email,
        )
      }
      await this.finish(attempt, true)
      return {}
    } catch (error) {
      const nativeChanged = id === AGY_DEFAULT_ACCOUNT && !this.swap
      await this.finish(attempt)
      if (
        nativeChanged ||
        (id === AGY_DEFAULT_ACCOUNT &&
          error instanceof AccountFailure &&
          error.state === 'mismatch')
      )
        this.accounts.change(id, 'mismatch')
      throw error
    }
  }

  private async auth(peer: RpcPeer, method: string, params: any): Promise<unknown> {
    const id = this.accountId(params)
    if (method === 'litch/acp/auth/read') {
      if (this.nativeLogin || this.switching || this.blocked) return signedOutView
      if (id !== this.accounts.current())
        return id !== AGY_DEFAULT_ACCOUNT &&
          this.accounts.find(id).state === 'ready' &&
          this.vault?.has(id)
          ? { ...signedOutView, status: 'signedIn' }
          : signedOutView
      this.work++
      try {
        if (id !== AGY_DEFAULT_ACCOUNT) {
          try {
            await this.checkReady()
            const { view } = await this.probe(peer)
            if (view.status === 'signedOut') this.accounts.change(id, 'signedOut')
            return view
          } catch (error) {
            if (error instanceof AccountFailure && error.view) return error.view
            return signedOutView
          }
        }
        const observe = this.observe()
        let proof: AgyAccountProof
        try {
          proof = await this.probe(peer)
        } catch (error) {
          if (!(error instanceof AccountFailure)) throw error
          return (
            error.view ?? {
              ...signedOutView,
              issue: { kind: 'authenticationRequired', text: error.message },
            }
          )
        }
        const { view, identity, pid } = proof
        if (view.status === 'signedIn') {
          const fresh = observe(pid)
          const seen = fresh.email ? fresh : (this.defaultObservation?.(pid) ?? fresh)
          try {
            this.accounts.noteIdentity(
              id,
              this.accounts.verify(
                id,
                seen.conflict ? { conflict: true } : identity,
                seen.email,
                this.accounts.find(id).state === 'mismatch',
              ),
              seen.email,
            )
            this.accounts.change(id, 'ready')
          } catch (error) {
            if (!(error instanceof AccountIdentityError)) throw error
            if (error.reason === 'mismatch') this.accounts.change(id, 'mismatch')
            // 仍提供官方登录方式，让当前默认账号也能从冲突状态重新授权。
            return {
              ...signedOutView,
              issue: { kind: 'authenticationRequired', text: error.message },
            }
          }
        } else if (view.status === 'signedOut') this.accounts.change(id, 'signedOut')
        return view
      } finally {
        this.finishWork()
      }
    }
    if (method === 'litch/acp/auth/logout') {
      await this.signOut(id, peer, 'signedOut')
      return {}
    }
    if (method === 'litch/acp/auth/authenticate') {
      if (this.attempt || this.switching || this.blocked)
        throw new ProtocolError(-32004, '已有 Antigravity 登录或切换正在进行，或账号状态异常')
      this.accounts.assertCanSignIn(id)
      const begin = () => {
        const attempt: LoginAttempt = { id, owner: peer.id, current: this.accounts.current() }
        this.attempt = attempt
        attempt.running = this.prepareLogin(attempt, peer, params.methodId).finally(() => {
          attempt.running = undefined
        })
        return attempt.running
      }
      return id === AGY_DEFAULT_ACCOUNT ? this.exclusive(begin) : begin()
    }
    if (method !== 'litch/acp/auth/continue' && method !== 'litch/acp/auth/cancel')
      throw new ProtocolError(-32601, '未知 Antigravity 登录操作')
    const attempt = this.attempt
    if (
      !attempt?.attemptId ||
      attempt.id !== id ||
      attempt.owner !== peer.id ||
      attempt.attemptId !== params.attemptId
    )
      throw new ProtocolError(-32602, 'Antigravity 登录已失效或不属于此连接及账号')
    if (method.endsWith('/cancel')) {
      await this.cancel(attempt)
      return {}
    }
    this.checkAttempt(attempt)
    if (attempt.running) throw new ProtocolError(-32004, '授权码已提交')
    const submit = () => this.submitLogin(attempt, peer, params.authorizationCode)
    const apply = id === AGY_DEFAULT_ACCOUNT || id === attempt.current
    attempt.running = (apply ? this.exclusive(submit) : submit()).finally(() => {
      attempt.running = undefined
    })
    return attempt.running
  }

  private requestId(backend: BackendId, id: unknown): string {
    return `agy:${backend}:request:${Buffer.from(JSON.stringify(id)).toString('base64url')}`
  }
  private receive(backend: BackendId, peer: RpcPeer, message: WireMessage): void {
    if (!('method' in message)) {
      const pending = this.pending.get(String(message.id))
      if (!pending || pending.peerId !== peer.id || pending.backend !== backend) return
      this.pending.delete(String(message.id))
      clearTimeout(pending.timer)
      if (message.error)
        pending.reject(new ProtocolError(message.error.code, message.error.message))
      else pending.resolve(message.result)
      return
    }
    if (backend !== 'sdk' && message.method === 'turn/completed')
      this.quotas.get(this.accounts.current())?.afterTurn()
    const capable = this.peers.get(peer.id)?.extensions.has('threadCapabilities')
    let params: any = rewriteThreads(
      message.params,
      backend,
      true,
      capable ? this.declarations.get(backend) : undefined,
    )
    if ('id' in message) {
      const id = this.requestId(backend, message.id)
      const request = this.requests.get(id) ?? {
        backend,
        id: message.id,
        holders: new Set<string>(),
      }
      request.holders.add(peer.id)
      this.requests.set(id, request)
      peer.send({ ...message, id, params })
    } else {
      if (message.method === 'serverRequest/resolved') {
        const id = this.requestId(backend, params.requestId)
        this.requests.delete(id)
        params = { ...params, requestId: id }
      }
      peer.send({ ...message, params })
    }
  }
  private raw(
    backend: BackendId,
    server: Backend,
    peer: RpcPeer,
    method: string,
    params: any,
  ): Promise<any> {
    const id = `agy-router-${randomUUID()}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('Antigravity 后端请求超时'))
      }, 150000)
      this.pending.set(id, { backend, peerId: peer.id, resolve, reject, timer })
      Promise.resolve(server.handle(peer, { id, method, params })).catch((error: Error) => {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(error)
      })
    })
  }
  private ensureConnection(backend: BackendId, server: Backend, peer: RpcPeer) {
    const key = `${backend}:${peer.id}`
    let connection = this.connections.get(key)
    if (!connection) {
      const original = this.peers.get(peer.id)
      if (!original) throw new ProtocolError(-32002, '请先 initialize')
      const wrapped: RpcPeer = {
        id: peer.id,
        close: () => peer.close(),
        send: (message) => this.receive(backend, peer, message),
      }
      connection = { peer: wrapped, initializing: Promise.resolve() }
      this.connections.set(key, connection)
      connection.initializing = this.raw(
        backend,
        server,
        wrapped,
        'initialize',
        original.initialize,
      ).catch((error) => {
        if (this.connections.get(key) === connection) this.connections.delete(key)
        throw error
      })
    }
    return connection
  }
  private attachAcpPeer(server: Backend, owner: Promise<Backend>, peer: RpcPeer): void {
    if (this.closed || !this.peers.has(peer.id) || this.acp.get('acp') !== owner) return
    const key = `acp:${peer.id}`
    if (this.connections.has(key)) return
    const connection = this.ensureConnection('acp', server, peer)
    void connection.initializing.then(
      () => {
        if (this.closed || !this.peers.has(peer.id) || this.acp.get('acp') !== owner) {
          if (this.connections.get(key) === connection) this.connections.delete(key)
          server.closePeer(connection.peer)
        }
      },
      () => {},
    )
  }
  private async call(backend: BackendId, peer: RpcPeer, method: string, params: any): Promise<any> {
    const server = await this.backend(backend)
    const connection = this.ensureConnection(backend, server, peer)
    if (method === 'initialize') return connection.initializing
    await connection.initializing
    return this.raw(backend, server, connection.peer, method, params)
  }
  private async capabilities(backend: BackendId, peer: RpcPeer): Promise<HarnessDeclaration> {
    const info = await this.call(backend, peer, 'runtime/info', {})
    const value = Object.fromEntries(
      capabilityKeys.filter((key) => info[key] !== undefined).map((key) => [key, info[key]]),
    ) as HarnessDeclaration
    this.declarations.set(backend, value)
    return value
  }
  private async config(peer: RpcPeer): Promise<any> {
    try {
      return await this.call(this.settings.backend(), peer, 'litch/harness/config/read', {
        harness: 'agy',
      })
    } catch {
      return blankConfig
    }
  }
  private outbound(peer: RpcPeer, backend: BackendId, result: any, method: string): any {
    if (method === 'thread/loaded/list')
      return { ...result, data: result.data.map((id: string) => encodeThread(backend, id)) }
    return rewriteThreads(
      result,
      backend,
      true,
      this.peers.get(peer.id)?.extensions.has('threadCapabilities')
        ? this.declarations.get(backend)
        : undefined,
    )
  }
  async handle(peer: RpcPeer, message: WireMessage): Promise<void> {
    if (!('method' in message)) {
      const request = this.requests.get(String(message.id))
      if (!request?.holders.has(peer.id)) return
      const server = await this.backend(request.backend)
      const connection = this.connections.get(`${request.backend}:${peer.id}`)
      if (connection) await server.handle(connection.peer, { ...message, id: request.id })
      return
    }
    if (!('id' in message)) return
    try {
      if (this.closed) throw new Error('Antigravity 已停止')
      const result = await this.dispatch(peer, message.method, message.params ?? {})
      peer.send({ jsonrpc: '2.0', id: message.id, result })
    } catch (error) {
      peer.send({
        jsonrpc: '2.0',
        id: message.id,
        error: {
          code: error instanceof ProtocolError ? error.code : -32000,
          message: error instanceof Error ? error.message : 'Antigravity 后端错误',
        },
      })
    }
  }
  private async dispatch(peer: RpcPeer, method: string, params: any): Promise<any> {
    if (method === 'initialize') {
      if (this.peers.has(peer.id)) throw new ProtocolError(-32600, '连接已经初始化')
      applyNotificationOptOut(peer, params)
      this.peers.set(peer.id, { peer, initialize: params, extensions: declaredExtensions(params) })
      // 外壳握手不加载任何后端，未配置 API key 和 SDK 时订阅用户仍能进入；
      // 仅当活跃 ACP 后端已在运行时顺带挂上，让新连接立即可收广播通知。
      const activeAcp = this.acp.get('acp')
      if (activeAcp)
        void activeAcp
          .then((resolved) => this.attachAcpPeer(resolved, activeAcp, peer))
          .catch(() => {})
      return {
        userAgent: codexUserAgent(
          params.clientInfo?.name ?? 'codex-app',
          params.clientInfo?.version ?? 'unknown',
          CODEX_PROTOCOL_VERSION,
          'codex-harness-adapter-antigravity',
        ),
        codexHome: this.settings.home,
        platformFamily: platformFamily(),
        platformOs: platformOs(),
      }
    }
    if (!this.peers.has(peer.id) || this.closed) throw new ProtocolError(-32002, '请先 initialize')
    if (method === 'litch/acp/accounts/select') {
      if (params.force !== undefined && typeof params.force !== 'boolean')
        throw new ProtocolError(-32602, 'force 必须是布尔值')
      if (
        params.force === true &&
        (typeof params.expectedCurrent !== 'string' || !params.expectedCurrent)
      )
        throw new ProtocolError(-32602, '强制切换 Antigravity 账号必须提供 expectedCurrent')
    }
    if (
      params.expectedCurrent !== undefined &&
      (method.startsWith('litch/acp/accounts/') || method.startsWith('litch/acp/auth/')) &&
      params.expectedCurrent !== this.accounts.current()
    )
      throw new ProtocolError(-32004, 'Antigravity 当前账号已变化，请重新读取账号')
    if (params[AGY_ACCOUNT_FIELD] !== undefined) this.requireAccounts(peer)
    if (method.startsWith('litch/acp/accounts/')) {
      this.requireAccounts(peer)
      if (!this.peers.get(peer.id)?.extensions.has('acpControls'))
        throw new ProtocolError(-32602, 'acpControls 扩展未声明')
      return this.manageAccount(peer, method, params)
    }
    if (method === 'account/rateLimits/read') {
      const id = this.accounts.current()
      const scoped = params[AGY_ACCOUNT_FIELD] !== undefined
      const state = this.accounts.find(id).state
      if (
        (!scoped && this.settings.mode() !== 'subscription') ||
        (scoped && this.accountId(params) !== id) ||
        (state !== 'ready' && !this.recoverable(id)) ||
        this.nativeLogin ||
        this.switching
      )
        return emptyQuota()
      this.work++
      try {
        try {
          await this.checkReady()
        } catch (error) {
          if (state !== 'ready') return emptyQuota()
          throw error
        }
        if (scoped) {
          const readers = this.scopedQuotaPeers.get(id) ?? new Set<string>()
          readers.add(peer.id)
          this.scopedQuotaPeers.set(id, readers)
        } else this.quotaPeers.add(peer.id)
        return await this.quota(id).read()
      } finally {
        this.finishWork()
      }
    }
    if (method.startsWith('litch/harness/config/')) {
      while (this.switching) await this.switching
    }
    if (method === 'litch/harness/config/read') return this.settings.read(await this.config(peer))
    if (method === 'litch/harness/config/write') {
      const inner = await this.config(peer)
      if (params.expectedVersion !== this.settings.version(inner.version))
        throw new ProtocolError(-32000, '配置已变化，请重新读取')
      if (!Array.isArray(params.edits)) throw new ProtocolError(-32602, 'edits 必须是数组')
      const mode = params.edits.filter((edit: any) => edit.key === 'authenticationMode')
      if (mode.length) {
        if (params.edits.length !== 1) throw new ProtocolError(-32602, '切换鉴权方式需单独保存')
        this.settings.write(mode[0].value)
        this.quotas.get(this.accounts.current())?.invalidate()
        setImmediate(() => {
          for (const connection of this.peers.values())
            if (connection.extensions.has('harnessConfig'))
              connection.peer.send({
                method: 'litch/harness/config/changed',
                params: { harness: 'agy', part: 'config' },
              })
        })
        return {
          version: this.settings.version((await this.config(peer)).version),
          overriddenKeys: [],
          restartRequired: true,
        }
      }
      const result = await this.call(this.settings.backend(), peer, method, {
        ...params,
        expectedVersion: inner.version,
      })
      return { ...result, version: this.settings.version(result.version) }
    }
    if (method.startsWith('litch/acp/auth/')) {
      if (!this.peers.get(peer.id)?.extensions.has('acpControls'))
        throw new ProtocolError(-32602, 'acpControls 扩展未声明')
      return this.auth(peer, method, params)
    }
    if (method === 'thread/list' || method === 'thread/loaded/list')
      return this.list(peer, method, params)
    const refs = threadReferences(params).map(decodeThread)
    const selected = params[AGY_ACCOUNT_FIELD] !== undefined
    if (selected && (!scopedMethods.has(method) || refs.length))
      throw new ProtocolError(-32602, 'Antigravity 账号字段只能用于新建会话或目录查询')
    const backend = refs[0]?.backend ?? this.settings.backend()
    if (refs.some((ref) => ref.backend !== backend))
      throw new ProtocolError(-32602, '不能跨 Antigravity 后端操作会话')
    // 设备里已有的派线与定时任务配置可能仍带账号；共享会话统一跟随当前账号。
    if (selected) {
      const { [AGY_ACCOUNT_FIELD]: _, ...rest } = params
      params = rest
    }
    if (backend === 'sdk') return this.forward(peer, method, params, backend)
    if (backend !== 'acp') {
      if (!accountReads.has(method))
        throw new ProtocolError(-32004, '旧独立目录的 Antigravity 会话已保留为只读历史')
      return this.forward(peer, method, { ...params, litchLocalAccountHistory: true }, backend)
    }
    // 只拦订阅后端；已经到达的回合在事务结束后使用最终生效的凭据。
    while (this.switching) await this.switching
    if (this.closed || !this.peers.has(peer.id)) throw new ProtocolError(-32002, '连接已断开')
    if (localBackgroundControls.has(method))
      return this.localBackgroundControl(peer, method, params)
    const current = this.accounts.current()
    if (
      this.nativeLogin ||
      this.blocked ||
      (this.accounts.find(current).state === 'unavailable' && !this.recoverable(current))
    ) {
      if (
        !accountReads.has(method) &&
        this.vault?.privateHome &&
        current !== AGY_DEFAULT_ACCOUNT &&
        !this.blocked &&
        !this.nativeLogin
      )
        throw new ProtocolError(-32004, 'Antigravity 私有凭据已缺失，请用原邮箱重新登录此账号一次')
      if (!accountReads.has(method))
        throw new ProtocolError(-32004, 'Antigravity 账号正在切换或需要重新登录')
      return this.forward(peer, method, { ...params, litchLocalAccountHistory: true }, backend)
    }
    this.work++
    try {
      if (accountWork.has(method) || !accountReads.has(method)) await this.checkReady()
      if (this.forceStopping)
        throw new ProtocolError(-32004, 'Antigravity 正在强制切换账号，已取消旧账号请求')
      return await this.forward(peer, method, params, backend)
    } finally {
      this.finishWork()
    }
  }

  /**
   * 共享 ACP 后端的后台终端列表与停止只作用于当前已加载后端内存中的在存任务：
   * 账号失效、阻塞或登录中时仍允许清理现存后台命令/看护，且绝不启动新后端、凭据核验或 CLI。
   */
  private async localBackgroundControl(
    peer: RpcPeer,
    method: string,
    params: any,
  ): Promise<unknown> {
    requiredString(params.threadId, 'threadId')
    if (method === 'thread/backgroundTerminals/terminate')
      requiredString(params.processId, 'processId')
    const empty = () => {
      if (method === 'thread/backgroundTerminals/list') return backgroundTerminalsPage([], params)
      if (method === 'thread/backgroundTerminals/terminate') return { terminated: false }
      return {}
    }
    const existing = this.acp.get('acp')
    if (!existing) return empty()
    this.work++
    try {
      let server: Backend
      try {
        server = await existing
      } catch {
        return empty()
      }
      if (this.closed || !this.peers.has(peer.id)) throw new ProtocolError(-32002, '连接已断开')
      if (this.forceStopping)
        throw new ProtocolError(-32004, 'Antigravity 正在强制切换账号，已取消旧账号请求')
      if (this.acp.get('acp') !== existing) return empty()
      const connection = this.ensureConnection('acp', server, peer)
      await connection.initializing
      if (this.closed || !this.peers.has(peer.id)) throw new ProtocolError(-32002, '连接已断开')
      if (this.forceStopping)
        throw new ProtocolError(-32004, 'Antigravity 正在强制切换账号，已取消旧账号请求')
      if (this.acp.get('acp') !== existing) return empty()
      const result = await this.raw(
        'acp',
        server,
        connection.peer,
        method,
        rewriteThreads(params, 'acp', false),
      )
      return this.outbound(peer, 'acp', result, method)
    } finally {
      this.finishWork()
    }
  }

  private async forward(
    peer: RpcPeer,
    method: string,
    params: any,
    backend: BackendId,
  ): Promise<any> {
    if (method === 'runtime/info') {
      const info = await this.call(backend, peer, method, params)
      return {
        ...info,
        ...HARNESS_IDENTITY.agy,
        engine: 'agy',
        extensions: [
          ...new Set([
            ...(info.extensions ?? []),
            'harnessConfig',
            'threadCapabilities',
            'acpControls',
            AGY_ACCOUNTS,
          ]),
        ],
      }
    }
    if (
      ['thread/start', 'thread/read', 'thread/resume', 'thread/fork'].includes(method) &&
      !params.litchLocalAccountHistory
    )
      await this.capabilities(backend, peer)
    const result = await this.call(backend, peer, method, rewriteThreads(params, backend, false))
    // ACP 建会话后可能才知道 mode/model；返回其最新声明。
    if (
      !params.litchLocalAccountHistory &&
      ['thread/start', 'thread/resume', 'thread/fork'].includes(method)
    )
      await this.capabilities(backend, peer)
    return this.outbound(peer, backend, result, method)
  }
  private async list(peer: RpcPeer, method: string, params: any): Promise<any> {
    const rows: any[] = []
    let succeeded = 0
    const source = params.parentThreadId ? decodeThread(params.parentThreadId).backend : null
    for (const backend of source
      ? [source]
      : (['sdk', 'acp', ...this.accounts.archivedBackends()] as const)) {
      let usingShared = false
      try {
        if (backend === 'acp') {
          while (this.switching) await this.switching
        }
        const current = this.accounts.current()
        const currentState = this.accounts.find(current).state
        let localOnly =
          backend !== 'sdk' &&
          (backend !== 'acp' ||
            this.nativeLogin ||
            this.switching ||
            this.blocked ||
            (currentState !== 'ready' && !this.recoverable(current)))
        if (backend === 'acp' && !localOnly) {
          usingShared = true
          this.work++
          try {
            await this.checkReady()
          } catch {
            localOnly = true
          }
        }
        if (!localOnly) await this.capabilities(backend, peer)
        let cursor: string | null = null
        const seen = new Set<string>()
        do {
          const result = await this.call(backend, peer, method, {
            ...rewriteThreads(params, backend, false),
            ...(localOnly ? { litchLocalAccountHistory: true } : {}),
            limit: 1000,
            cursor,
            sortDirection: 'asc',
          })
          rows.push(...this.outbound(peer, backend, result, method).data)
          cursor = result.nextCursor ?? null
          if (cursor && (seen.has(cursor) || seen.size > 100)) throw new Error('后端分页游标异常')
          if (cursor) seen.add(cursor)
        } while (cursor)
        succeeded++
      } catch {
        peer.send({
          method: 'warning',
          params: {
            message: `${backend === 'sdk' ? 'API key' : '官方 ACP'} 后端不可用，列表暂时不含其会话；未迁移或删除历史`,
          },
        })
      } finally {
        if (usingShared) this.finishWork()
      }
    }
    if (!succeeded) throw new Error('Antigravity 两个后端均无法读取会话列表')
    if (method === 'thread/loaded/list') return { data: rows, nextCursor: null }
    rows.sort((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id))
    return pageRecords(rows, params, 'agy:combined', (thread) => thread.id)
  }
  closePeer(peer: RpcPeer): void {
    this.quotaPeers.delete(peer.id)
    for (const readers of this.scopedQuotaPeers.values()) readers.delete(peer.id)
    this.peers.delete(peer.id)
    const attempt = this.attempt
    if (attempt?.owner === peer.id) void this.cancel(attempt).catch(() => {})
    for (const backend of ['sdk', ...this.acp.keys()] as const) {
      const key = `${backend}:${peer.id}`,
        connection = this.connections.get(key)
      if (connection) {
        this.connections.delete(key)
        void this.backend(backend).then((server) => server.closePeer(connection.peer))
      }
    }
    for (const [id, request] of this.requests) {
      request.holders.delete(peer.id)
      if (!request.holders.size) this.requests.delete(id)
    }
    for (const [id, pending] of this.pending)
      if (pending.peerId === peer.id) {
        clearTimeout(pending.timer)
        this.pending.delete(id)
        pending.reject(new Error('客户端已断开'))
      }
  }
  async close(): Promise<void> {
    this.closed = true
    clearTimeout(this.attempt?.timer)
    this.quotaPeers.clear()
    this.scopedQuotaPeers.clear()
    for (const quota of this.quotas.values()) quota.close()
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error('引擎已停止'))
    }
    this.pending.clear()
    if (this.attempt) await this.cancel(this.attempt).catch(() => {})
    await this.switching
    await Promise.allSettled(
      [...this.acp.values()].map((server) => server.then((backend) => backend.close())),
    )
    await this.sdk?.close()
    this.connections.clear()
    this.peers.clear()
    this.requests.clear()
  }
}
