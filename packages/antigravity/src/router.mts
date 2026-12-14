import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { AcpAuthView } from '../../protocol/src/acp-controls.mjs'
import {
  AGY_ACCOUNT_FIELD,
  AGY_ACCOUNTS,
  AGY_DEFAULT_ACCOUNT,
  type AgyAccount,
  type AgyAccountState,
} from '../../protocol/src/agy-accounts.mjs'
import type { HarnessDeclaration } from '../../protocol/src/harness-capabilities.mjs'
import { HARNESS_IDENTITY } from '../../protocol/src/harness-identity.mjs'
import { declaredExtensions } from '../../shared/src/harness-declaration.mjs'
import type { JsonlLog } from '../../shared/src/log-file.mjs'
import { applyNotificationOptOut } from '../../shared/src/notification-opt-out.mjs'
import { ProtocolError, pageRecords } from '../../shared/src/protocol-contract.mjs'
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
  private checkingWaiters = 0
  private switching = false
  private blocked = false
  private verified:
    | { account: string; backend: Promise<Backend>; generation: number | null | undefined }
    | undefined
  private autoRecoverTried: string | undefined
  private checking: Promise<void> | undefined
  private defaultObservation: ReturnType<AntigravityRouter['observe']> | undefined
  private swap: { target: string; transaction: string } | undefined
  private attempt:
    | {
        id: string
        owner: string
        attemptId: string
        timer: NodeJS.Timeout
        scratch?: string | undefined
      }
    | undefined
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
    } catch {
      // 恢复不确定时禁止启动 agy，让用户可以查看历史与诊断。
      this.blocked = true
    }
  }
  private environment(id: string): NodeJS.ProcessEnv {
    const env = this.options.env ?? process.env
    return id === AGY_DEFAULT_ACCOUNT
      ? env
      : {
          ...env,
          [FORCE_FILE_TOKEN]: 'true',
          AGY_ADC_AUTH: undefined,
          GOOGLE_APPLICATION_CREDENTIALS: undefined,
        }
  }
  private quota(id: string): AccountQuota {
    let quota = this.quotas.get(id)
    if (!quota) {
      quota = new AccountQuota(
        (signal) => {
          if (this.switching || this.attempt || id !== this.accounts.current())
            return Promise.resolve(null)
          this.work++
          const query =
            this.options.quota?.(id, signal) ??
            queryQuota(join(this.settings.home, 'quota'), this.environment(id), signal)
          return query.finally(() => {
            this.work--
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
  private async discardActive(): Promise<void> {
    const server = this.acp.get('acp')
    this.quotas.get(this.accounts.current())?.invalidate()
    this.verified = undefined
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
  ) {
    const { view, identity, pid } = await this.probe(peer)
    const seen = observe(pid, login)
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
    if (id !== AGY_DEFAULT_ACCOUNT && !this.vault?.activeFile())
      throw new AccountFailure('agy 未留下有效的文件凭据，请重新登录此账号', {
        state: 'unavailable',
      })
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

  private async isVerified(id: string): Promise<boolean> {
    const current = this.verified
    const backend = this.acp.get('acp')
    if (!current || current.account !== id || !backend || current.backend !== backend) return false
    if (!this.vault?.activeFile()) return false
    const generation = (await backend).accountGeneration?.()
    return generation === current.generation
  }

  private async verifyCurrent(id: string, peer: RpcPeer): Promise<void> {
    const active = this.acp.get('acp')
    if (active) {
      const server = await active
      // 旧进程尚在运行时，需在空闲时重建以获取新进程的首次日志来确认文件模式；忙碌进程绝不强杀。
      if (server.accountGeneration?.() !== null) {
        if (this.work > this.checkingWaiters || server.accountBusy?.())
          throw new ProtocolError(-32004, 'Antigravity 有进行中的操作，请稍后重试')
        await this.discardActive()
      }
    }
    const observe = this.observe()
    try {
      const identity = await this.inspect(id, peer, observe)
      if (this.accounts.current() !== id) return
      if (this.accounts.find(id).state !== 'ready')
        this.accounts.remember(id, identity.verified, identity.email)
      if (this.autoRecoverTried === id) this.autoRecoverTried = undefined
      const backend = this.acp.get('acp')
      if (backend)
        this.verified = {
          account: id,
          backend,
          generation: (await backend).accountGeneration?.(),
        }
    } catch (error) {
      if (error instanceof AccountFailure) {
        if (error.cliUnsupported) await this.discardActive().catch(() => {})
        // 仅凭据缺失、signedOut、mismatch 等真实凭据问题落盘状态；
        // 非凭据问题（如新版 CLI 暂不支持文件模式）仅拒绝当次操作并停掉未确认进程，不污染账号状态。
        if (error.state && !error.cliUnsupported && this.accounts.current() === id)
          this.accounts.change(id, error.state)
      }
      throw error
    }
  }

  private async checkReady(peer: RpcPeer): Promise<void> {
    if (this.blocked)
      throw new ProtocolError(
        -32004,
        'Antigravity 账号状态未能恢复，请重启设备上的 Antigravity 运行时',
      )
    if (this.switching || this.attempt)
      throw new ProtocolError(-32004, 'Antigravity 账号正在切换，请稍后重试')
    const id = this.accounts.current()
    const account = this.accounts.find(id)
    if (id === AGY_DEFAULT_ACCOUNT && account.state !== 'mismatch') return
    if (account.state !== 'ready' && !this.recoverable(id))
      throw new ProtocolError(-32004, '此 Antigravity 账号不可用，请重新登录或切换账号')
    if (id !== AGY_DEFAULT_ACCOUNT && !this.vault?.activeFile()) {
      this.verified = undefined
      this.accounts.change(id, 'unavailable')
      throw new ProtocolError(-32004, 'Antigravity 文件凭据已缺失，请重新登录或切换账号')
    }
    if (await this.isVerified(id)) return
    this.checkingWaiters++
    try {
      this.checking ??= this.verifyCurrent(id, peer).finally(() => {
        this.checking = undefined
      })
      await this.checking
    } finally {
      this.checkingWaiters--
    }
  }

  private async exclusive<T>(action: () => Promise<T>): Promise<T> {
    if (this.switching || this.work || this.blocked)
      throw new ProtocolError(
        -32004,
        'Antigravity 有进行中的操作，请等回合、后台任务和登录操作结束后再切换',
      )
    this.switching = true
    try {
      if ((await this.acp.get('acp'))?.accountBusy?.())
        throw new ProtocolError(-32004, 'Antigravity 有运行中的回合或后台任务，请结束后再切换')
      return await action()
    } finally {
      this.switching = false
    }
  }

  private async openSwap(peer: RpcPeer, target: string, incoming: string) {
    const from = this.accounts.current()
    if (!this.vault) throw new ProtocolError(-32004, '自定义 ACP 数据目录无法切换 Antigravity 账号')
    if (from === AGY_DEFAULT_ACCOUNT) {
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
    await this.discardActive()
    const transaction = this.vault.begin(from, incoming, target !== incoming)
    this.swap = { target, transaction }
    return transaction
  }

  private async rollBack(preserveTemporary = false): Promise<void> {
    await this.discardActive()
    try {
      this.vault?.recover(this.accounts.transaction, preserveTemporary)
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
    const backend = this.acp.get('acp')
    this.verified = backend
      ? { account: id, backend, generation: (await backend).accountGeneration?.() }
      : undefined
    // 已打开额度的客户端继续跟随同一个设备主题，不需要重新开合用量面板。
    if (this.quotaPeers.size && this.settings.mode() === 'subscription')
      setImmediate(() => {
        if (this.accounts.current() === id && !this.attempt && !this.switching && !this.closed)
          void this.quota(id).read()
      })
  }

  private async select(peer: RpcPeer, id: string) {
    if (this.attempt) throw new ProtocolError(-32004, '请先结束 Antigravity 登录')
    if (id === this.accounts.current()) {
      if (this.recoverable(id)) {
        this.work++
        try {
          await this.checkReady(peer)
        } finally {
          this.work--
        }
      }
      return { current: id }
    }
    if (
      id !== AGY_DEFAULT_ACCOUNT &&
      (!this.vault?.has(id) || (this.accounts.find(id).state !== 'ready' && !this.recoverable(id)))
    )
      throw new ProtocolError(-32004, '请先登录此 Antigravity 账号')
    return this.exclusive(async () => {
      const transaction = await this.openSwap(peer, id, id)
      try {
        const identity = await this.inspect(id, peer, this.observe())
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
    })
  }

  private async manageAccount(peer: RpcPeer, method: string, params: any): Promise<unknown> {
    if (method === 'litch/acp/accounts/list') {
      const current = this.accounts.current()
      if (
        !this.attempt &&
        !this.switching &&
        !this.blocked &&
        this.recoverable(current) &&
        this.autoRecoverTried !== current
      ) {
        this.autoRecoverTried = current
        this.work++
        try {
          await this.checkReady(peer)
        } catch {
          // 复验失败时返回最新状态，不阻断账号列表读取。
        } finally {
          this.work--
        }
      }
      return {
        current: this.accounts.current(),
        accounts: this.accounts.list(),
        subscription: this.settings.mode() === 'subscription',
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
    if (method === 'litch/acp/accounts/select') return this.select(peer, id)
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
    if (this.attempt) throw new ProtocolError(-32004, '请先结束 Antigravity 登录')
    if (id !== AGY_DEFAULT_ACCOUNT) {
      if (id === this.accounts.current()) await this.select(peer, AGY_DEFAULT_ACCOUNT)
      return this.exclusive(async () => {
        this.vault?.delete(id)
        removeLegacyLogin(this.settings.home, id)
        return this.accounts.change(id, state)
      })
    }
    if (id !== this.accounts.current()) throw new ProtocolError(-32004, '请先切回默认账号')
    return this.exclusive(async () => {
      await this.call('acp', peer, 'litch/acp/auth/logout', {})
      await this.discardActive()
      return this.accounts.change(id, state)
    })
  }

  private async cancel(attempt: NonNullable<AntigravityRouter['attempt']>): Promise<void> {
    clearTimeout(attempt.timer)
    await this.rollBack()
    if (attempt.scratch) this.vault?.delete(attempt.scratch)
    this.attempt = undefined
  }

  private async auth(peer: RpcPeer, method: string, params: any): Promise<unknown> {
    const id = this.accountId(params)
    if (method === 'litch/acp/auth/read') {
      if (this.attempt || this.switching || this.blocked) return signedOutView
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
            await this.checkReady(peer)
            const { view } = await this.probe(peer)
            if (view.status === 'signedOut') this.accounts.change(id, 'signedOut')
            return view
          } catch (error) {
            if (error instanceof AccountFailure && error.view) return error.view
            return signedOutView
          }
        }
        const observe = this.observe()
        const { view, identity, pid } = await this.probe(peer)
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
        this.work--
      }
    }
    if (method === 'litch/acp/auth/logout') {
      await this.signOut(id, peer, 'signedOut')
      return {}
    }
    if (method === 'litch/acp/auth/authenticate') {
      if (this.attempt) throw new ProtocolError(-32004, '已有 Antigravity 登录正在进行')
      this.accounts.assertCanSignIn(id)
      return this.exclusive(async () => {
        const scratch = id !== AGY_DEFAULT_ACCOUNT ? randomUUID() : undefined
        try {
          if (scratch || id !== this.accounts.current())
            await this.openSwap(peer, id, scratch ?? id)
          if (scratch) {
            const observe = this.observe()
            const { pid } = await this.probe(peer)
            if (!observe(pid).fileMode) {
              if (id !== this.accounts.current()) this.accounts.change(id, 'unavailable')
              throw new ProtocolError(-32004, '当前 agy 不支持文件凭据模式，已停止添加账号')
            }
          }
          const response = await this.call('acp', peer, method, { methodId: params.methodId })
          const attemptId = response?.login?.attemptId
          if (typeof attemptId !== 'string' || !this.peers.has(peer.id))
            throw new ProtocolError(-32004, 'Antigravity 登录未开始或连接已断开')
          const timer = setTimeout(() => {
            const attempt = this.attempt
            if (attempt?.attemptId === attemptId)
              void this.exclusive(() => this.cancel(attempt)).catch(() => {})
          }, 605_000)
          timer.unref()
          this.attempt = { id, owner: peer.id, attemptId, timer, scratch }
          return response
        } catch (error) {
          await this.rollBack()
          if (scratch) this.vault?.delete(scratch)
          throw error
        }
      })
    }
    if (method !== 'litch/acp/auth/continue' && method !== 'litch/acp/auth/cancel')
      throw new ProtocolError(-32601, '未知 Antigravity 登录操作')
    const attempt = this.attempt
    if (
      !attempt ||
      attempt.id !== id ||
      attempt.owner !== peer.id ||
      attempt.attemptId !== params.attemptId
    )
      throw new ProtocolError(-32602, 'Antigravity 登录已失效或不属于此连接及账号')
    return this.exclusive(async () => {
      if (method.endsWith('/cancel')) {
        await this.cancel(attempt)
        return {}
      }
      try {
        const observe = this.observe()
        await this.call('acp', peer, method, {
          attemptId: attempt.attemptId,
          authorizationCode: params.authorizationCode,
        })
        const identity = await this.inspect(id, peer, observe, true)
        if (attempt.scratch && id !== this.accounts.current()) {
          // 添加或重登非当前账号：验证新的真实读取，再收回到私库，恢复原账号。
          await this.rollBack(true)
          this.vault?.save(attempt.scratch, id)
          this.accounts.remember(id, identity.verified, identity.email)
          if (this.autoRecoverTried === id) this.autoRecoverTried = undefined
        } else {
          await this.commit(
            id,
            this.swap?.transaction ?? randomUUID(),
            identity.verified,
            identity.email,
          )
          if (attempt.scratch) this.vault?.delete(id)
        }
      } catch (error) {
        const nativeLoginChanged = !this.swap && id === AGY_DEFAULT_ACCOUNT
        await this.cancel(attempt)
        if (
          nativeLoginChanged ||
          (id === AGY_DEFAULT_ACCOUNT &&
            error instanceof AccountFailure &&
            error.state === 'mismatch')
        )
          this.accounts.change(id, 'mismatch')
        throw error
      } finally {
        clearTimeout(attempt.timer)
        this.attempt = undefined
      }
      return {}
    })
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
    if (!this.peers.has(peer.id)) throw new ProtocolError(-32002, '请先 initialize')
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
        this.attempt ||
        this.switching
      )
        return emptyQuota()
      this.work++
      try {
        try {
          await this.checkReady(peer)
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
        this.work--
      }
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
    const current = this.accounts.current()
    if (
      this.attempt ||
      this.switching ||
      this.blocked ||
      (this.accounts.find(current).state === 'unavailable' && !this.recoverable(current))
    ) {
      if (!accountReads.has(method))
        throw new ProtocolError(-32004, 'Antigravity 账号正在切换或需要重新登录')
      return this.forward(peer, method, { ...params, litchLocalAccountHistory: true }, backend)
    }
    this.work++
    try {
      if (accountWork.has(method) || !accountReads.has(method)) await this.checkReady(peer)
      else if (this.checking) {
        this.checkingWaiters++
        try {
          await this.checking.catch(() => {})
        } finally {
          this.checkingWaiters--
        }
      }
      return await this.forward(peer, method, params, backend)
    } finally {
      this.work--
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
        const current = this.accounts.current()
        const currentState = this.accounts.find(current).state
        let localOnly =
          backend !== 'sdk' &&
          (backend !== 'acp' ||
            !!this.attempt ||
            this.switching ||
            this.blocked ||
            (currentState !== 'ready' && !this.recoverable(current)))
        if (backend === 'acp' && !localOnly) {
          usingShared = true
          this.work++
          try {
            await this.checkReady(peer)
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
        if (usingShared) this.work--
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
    if (attempt?.owner === peer.id && !this.switching)
      void this.exclusive(() => this.cancel(attempt)).catch(() => {})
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
    const acpClosed = await Promise.allSettled(
      [...this.acp.values()].map((server) => server.then((backend) => backend.close())),
    )
    await this.sdk?.close()
    if (
      acpClosed.every((entry) => entry.status === 'fulfilled') &&
      !this.blocked &&
      !this.switching &&
      this.attempt
    ) {
      this.vault?.recover(this.accounts.transaction)
      if (this.attempt.scratch) this.vault?.delete(this.attempt.scratch)
    }
    this.connections.clear()
    this.peers.clear()
    this.requests.clear()
  }
}
