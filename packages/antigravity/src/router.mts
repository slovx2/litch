import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { AcpAuthView } from '../../protocol/src/acp-controls.mjs'
import {
  AGY_ACCOUNT_FIELD,
  AGY_ACCOUNTS,
  AGY_DEFAULT_ACCOUNT,
  type AgyAccount,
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
import { AgyAccounts } from './accounts.mjs'
import { loggedEmail } from './agy-email.mjs'
import { type Backend, loadAcp } from './backend-loader.mjs'
import { declaration } from './declaration.mjs'
import {
  accountFor,
  type BackendId,
  backendFor,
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
  acp?: (account: string) => Promise<Backend>
  quota?: (account: string, signal: AbortSignal) => Promise<unknown>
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

export class AntigravityRouter implements Backend {
  readonly settings: RouterSettings
  private readonly options: RouterOptions
  private sdk: Backend | undefined
  private readonly acp = new Map<BackendId, Promise<Backend>>()
  private readonly accounts: AgyAccounts
  private readonly accountChecks = new Map<string, Promise<AcpAuthView>>()
  private readonly lockedAccounts = new Set<string>()
  private readonly work = new Map<string, number>()
  private readonly loginAttempts = new Map<
    string,
    { owner: string; attemptId: string; expiresAt: number }
  >()
  private readonly verifyingAccounts = new Set<string>()
  private readonly pendingVerification = new Set<string>()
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
  }
  private context(id: string) {
    const env = this.options.env ?? process.env
    return id === AGY_DEFAULT_ACCOUNT
      ? { state: this.settings.home, env }
      : this.accounts.context(id, env)
  }
  private quota(id: string): AccountQuota {
    let quota = this.quotas.get(id)
    if (!quota) {
      quota = new AccountQuota(
        (signal) => {
          if (this.options.quota) return this.options.quota(id, signal)
          const { state, env } = this.context(id)
          return queryQuota(join(state, 'quota'), env, signal)
        },
        (rateLimits) => {
          // 标准通知只代表默认槽，不能污染其他槽或未声明连接的额度。
          if (id === AGY_DEFAULT_ACCOUNT)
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
      const account = accountFor(id)
      this.accounts.find(account)
      server = Promise.resolve()
        .then(() => {
          if (this.options.acp) return this.options.acp(account)
          const { state, env } = this.context(account)
          return loadAcp(state, env, acpTimingLog(id), undefined, `agy:${id}:`)
        })
        .catch((error) => {
          this.acp.delete(id)
          if (error instanceof ProtocolError) throw error
          throw new ProtocolError(
            -32004,
            '官方 Antigravity ACP 后端不可用；请安装支持 agy 的 Litch 版本并配置 agy CLI',
          )
        })
      this.acp.set(id, server)
    }
    return server
  }
  private async discard(id: string): Promise<void> {
    const key = backendFor(id)
    const server = this.acp.get(key)
    this.acp.delete(key)
    this.declarations.delete(key)
    for (const peer of this.peers.keys()) this.connections.delete(`${key}:${peer}`)
    for (const [requestId, request] of this.requests)
      if (request.backend === key) this.requests.delete(requestId)
    for (const [requestId, waiting] of this.pending) {
      if (waiting.backend !== key) continue
      this.pending.delete(requestId)
      clearTimeout(waiting.timer)
      waiting.reject(new ProtocolError(-32004, 'Antigravity 账号已变更'))
    }
    this.quotas.get(id)?.invalidate()
    this.verifyingAccounts.delete(id)
    this.pendingVerification.delete(id)
    if (server) await (await server).close()
  }
  private accountId(params: any): string {
    const id =
      params[AGY_ACCOUNT_FIELD] === undefined ? AGY_DEFAULT_ACCOUNT : params[AGY_ACCOUNT_FIELD]
    return this.accounts.find(id).id
  }
  private requireAccounts(peer: RpcPeer): void {
    if (!this.peers.get(peer.id)?.extensions.has(AGY_ACCOUNTS))
      throw new ProtocolError(-32602, `${AGY_ACCOUNTS} 扩展未声明`)
  }
  private async probe(id: string, peer: RpcPeer): Promise<AcpAuthView> {
    let pending = this.accountChecks.get(id)
    if (!pending) {
      pending = this.readAccount(id, peer).finally(() => this.accountChecks.delete(id))
      this.accountChecks.set(id, pending)
    }
    return pending
  }
  private async readAccount(id: string, peer: RpcPeer): Promise<AcpAuthView> {
    const backend = backendFor(id)
    const server = await this.backend(backend)
    const { view, identity } = server.probeAccount
      ? await server.probeAccount()
      : { view: await this.call(backend, peer, 'litch/acp/auth/read', {}), identity: null }
    if (view.issue?.kind === 'verificationRequired') this.verifyingAccounts.add(id)
    else this.verifyingAccounts.delete(id)
    if (view.status === 'signedIn') {
      this.noteEmail(id)
      try {
        this.accounts.verify(id, identity)
        // 已有设备登录沿用原入口。新槽不能仅凭会话列表可读就认定拥有独立登录。
        if (
          id !== AGY_DEFAULT_ACCOUNT &&
          !this.accounts.find(id).identity &&
          !this.accounts.hasLocalOAuth(id)
        ) {
          this.accounts.change(id, 'signedOut')
          this.quotas.get(id)?.invalidate()
          if (this.lockedAccounts.has(id) && view.issue?.kind !== 'verificationRequired')
            throw new ProtocolError(
              -32004,
              'Antigravity 未提供独立的账号身份或本槽登录记录；请使用隔离的执行设备',
            )
          return { ...view, status: 'signedOut' }
        }
        if (this.pendingVerification.delete(id)) this.accounts.change(id, 'ready')
        // 默认槽跟着设备上 agy 的真实登录走：在终端重新登录后这里也恢复可用
        else if (id === AGY_DEFAULT_ACCOUNT && this.accounts.find(id).state === 'signedOut')
          this.accounts.change(id, 'ready')
      } catch (error) {
        this.pendingVerification.delete(id)
        this.quotas.get(id)?.invalidate()
        throw error
      }
    } else if (
      this.accounts.find(id).state === 'ready' &&
      view.status === 'signedOut' &&
      id !== AGY_DEFAULT_ACCOUNT
    ) {
      this.accounts.change(id, 'signedOut')
      this.quotas.get(id)?.invalidate()
    }
    return view
  }
  private async checkReady(id: string, peer: RpcPeer): Promise<void> {
    this.accounts.assertReady(id)
    if (this.lockedAccounts.has(id) || this.loginAttempt(id))
      throw new ProtocolError(-32004, 'Antigravity 账号正在变更，请稍后重试')
    // 原设备槽在没有其他槽时保持原有启动路径。
    if (
      id !== AGY_DEFAULT_ACCOUNT ||
      this.accounts.find(id).identity ||
      this.accounts.list().some((row) => row.id !== AGY_DEFAULT_ACCOUNT && row.state === 'ready')
    ) {
      const view = await this.probe(id, peer)
      if (view.status !== 'signedIn')
        throw new ProtocolError(-32004, view.issue?.text ?? '无法确认此 Antigravity 账号已登录')
    }
  }
  private loginAttempt(id: string) {
    const attempt = this.loginAttempts.get(id)
    if (attempt && attempt.expiresAt <= Date.now() && !this.lockedAccounts.has(id)) {
      this.loginAttempts.delete(id)
      return undefined
    }
    return attempt
  }

  private noteEmail(id: string): void {
    const dir = this.accounts.dataDir(id, this.options.env ?? process.env)
    if (dir) this.accounts.noteEmail(id, loggedEmail(dir))
  }

  private async changeAccount<T>(id: string, action: (server: Backend) => Promise<T>): Promise<T> {
    this.accounts.find(id)
    if (this.lockedAccounts.has(id) || this.work.has(id))
      throw new ProtocolError(-32004, 'Antigravity 账号正在使用，请在会话空闲后重试')
    this.lockedAccounts.add(id)
    try {
      const server = await this.backend(backendFor(id))
      if (server.accountBusy?.())
        throw new ProtocolError(-32004, 'Antigravity 账号有运行中的回合或后台任务')
      return await action(server)
    } finally {
      this.lockedAccounts.delete(id)
    }
  }

  private async manageAccount(peer: RpcPeer, method: string, params: any): Promise<unknown> {
    if (method === 'litch/acp/accounts/list') {
      for (const account of this.accounts.list())
        if (account.state === 'ready' && !account.email) this.noteEmail(account.id)
      return {
        current: this.accounts.current(),
        accounts: this.accounts
          .list()
          .map((account) =>
            this.verifyingAccounts.has(account.id) &&
            account.state !== 'deleted' &&
            account.state !== 'mismatch'
              ? { ...account, verificationRequired: true as const }
              : account,
          ),
        subscription: this.settings.mode() === 'subscription',
      }
    }
    if (method === 'litch/acp/accounts/add') return { account: this.accounts.add(params.label) }
    const id = this.accountId(params)
    if (method === 'litch/acp/accounts/rename')
      return { account: this.accounts.rename(id, params.label) }
    if (method === 'litch/acp/accounts/select') return { current: this.accounts.select(id) }
    if (method !== 'litch/acp/accounts/delete')
      throw new ProtocolError(-32601, '未知 Antigravity 账号操作')
    if (id === AGY_DEFAULT_ACCOUNT) throw new ProtocolError(-32602, '默认账号可以退出，不能删除')
    this.accounts.assertPresent(id)
    // 删除 = 退出并移出列表：只清本槽登录凭据，会话库和目录保留，重新登录同一账号可按原 ID 恢复
    return { account: await this.signOut(id, peer, 'deleted') }
  }

  /**
   * 退出一个槽。默认槽走官方 ACP logout（清设备上 agy 的登录，和终端共用）。
   * 独立槽在 macOS 上也先走官方 logout：该槽的 HOME 下看不到用户登录钥匙串，官方退出只能清到本槽；
   * 其他系统的钥匙串不随 HOME 隔开，官方退出可能清掉别的槽，只删本槽的凭据文件。会话库一律不动。
   */
  private async signOut(
    id: string,
    peer: RpcPeer,
    state: 'signedOut' | 'deleted',
  ): Promise<AgyAccount> {
    if (this.loginAttempt(id)) throw new ProtocolError(-32004, '请先结束账号登录')
    const slot = this.accounts.find(id)
    const official =
      slot.state === 'ready' && (id === AGY_DEFAULT_ACCOUNT || process.platform === 'darwin')
    const idle = !this.acp.has(backendFor(id)) && !this.lockedAccounts.has(id) && !this.work.has(id)
    if (!official && idle) {
      if (id !== AGY_DEFAULT_ACCOUNT) this.accounts.clearCredentials(id)
      this.quotas.get(id)?.invalidate()
      return this.accounts.change(id, state)
    }
    return this.changeAccount(id, async () => {
      if (id !== AGY_DEFAULT_ACCOUNT) this.accounts.assertCredentialPaths(id)
      if (official) {
        const done = this.call(backendFor(id), peer, 'litch/acp/auth/logout', {})
        // 独立槽随后自己删凭据文件，官方退出失败也不影响清理
        if (id === AGY_DEFAULT_ACCOUNT) await done
        else await done.catch(() => {})
      }
      await this.discard(id)
      if (id !== AGY_DEFAULT_ACCOUNT) this.accounts.clearCredentials(id)
      return this.accounts.change(id, state)
    })
  }

  private async auth(peer: RpcPeer, method: string, params: any): Promise<unknown> {
    const id = this.accountId(params)
    // 已移除的槽可以读状态、重新登录恢复；退出只对还在列表里的槽
    if (method === 'litch/acp/auth/logout') this.accounts.assertPresent(id)
    if (method === 'litch/acp/auth/authenticate') this.accounts.assertCanSignIn(id)
    const backend = backendFor(id)
    switch (method) {
      case 'litch/acp/auth/read': {
        const view = await this.probe(id, peer)
        return {
          ...view,
          ...(this.accounts.find(id).state === 'ready' ? {} : { status: 'signedOut' }),
          ...(params[AGY_ACCOUNT_FIELD] === undefined ? {} : { logout: true }),
        }
      }
      case 'litch/acp/auth/authenticate': {
        if (this.loginAttempt(id)) throw new ProtocolError(-32004, '已有 Antigravity 登录正在进行')
        return this.changeAccount(id, async () => {
          // 先取原设备槽能提供的身份，避免新槽先占用同一身份。
          if (
            id !== AGY_DEFAULT_ACCOUNT &&
            this.accounts.find(AGY_DEFAULT_ACCOUNT).state === 'ready'
          )
            await this.probe(AGY_DEFAULT_ACCOUNT, peer).catch(() => {})
          const result = await this.call(backend, peer, method, { methodId: params.methodId })
          if (typeof result?.login?.attemptId !== 'string')
            throw new ProtocolError(-32004, 'Antigravity 未返回终端登录请求')
          if (!this.peers.has(peer.id)) {
            const server = await this.backend(backend)
            server.cancelTerminalLogin?.(result.login.attemptId)
            throw new ProtocolError(-32004, '登录发起连接已断开')
          }
          this.pendingVerification.delete(id)
          this.loginAttempts.set(id, {
            owner: peer.id,
            attemptId: result.login.attemptId,
            expiresAt: Date.now() + 600_000,
          })
          return result
        })
      }
      case 'litch/acp/auth/continue':
      case 'litch/acp/auth/cancel': {
        const attempt = this.loginAttempt(id)
        if (!attempt || attempt.owner !== peer.id || attempt.attemptId !== params.attemptId)
          throw new ProtocolError(-32602, 'Antigravity 登录已失效或不属于此连接及账号')
        if (method.endsWith('/cancel')) {
          try {
            return await this.call(backend, peer, method, { attemptId: params.attemptId })
          } finally {
            this.loginAttempts.delete(id)
          }
        }
        return this.changeAccount(id, async () => {
          try {
            await this.call(backend, peer, method, {
              attemptId: params.attemptId,
              authorizationCode: params.authorizationCode,
            })
            this.quotas.get(id)?.invalidate()
            const view = await this.readAccount(id, peer)
            if (view.status !== 'signedIn') {
              // 已提交授权但上游要求验证：让账号页保留可操作提示，不把它变成通用登录失败。
              if (view.issue?.kind === 'verificationRequired') {
                this.pendingVerification.add(id)
                return {}
              }
              throw new ProtocolError(-32004, view.issue?.text ?? 'Antigravity 未能确认登录成功')
            }
            this.accounts.change(id, 'ready')
            return {}
          } catch (error) {
            const left = this.accounts.find(id).state
            if (method.endsWith('/continue') && left !== 'mismatch' && left !== 'deleted')
              this.accounts.change(id, 'signedOut')
            throw error
          } finally {
            this.loginAttempts.delete(id)
          }
        })
      }
      case 'litch/acp/auth/logout':
        if (this.loginAttempt(id)) throw new ProtocolError(-32004, '请先结束账号登录')
        await this.signOut(id, peer, 'signedOut')
        return {}
      default:
        throw new ProtocolError(-32601, '未知 Antigravity 登录操作')
    }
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
      this.quotas.get(accountFor(backend))?.afterTurn()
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
  private async call(backend: BackendId, peer: RpcPeer, method: string, params: any): Promise<any> {
    const server = await this.backend(backend)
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
        this.connections.delete(key)
        throw error
      })
    }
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
      // 外壳握手不加载任何后端，未配置 API key 和 SDK 时订阅用户仍能进入。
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
      if (params[AGY_ACCOUNT_FIELD] === undefined) {
        if (
          this.settings.mode() !== 'subscription' ||
          this.accounts.find(AGY_DEFAULT_ACCOUNT).state !== 'ready'
        )
          return emptyQuota()
        await this.checkReady(AGY_DEFAULT_ACCOUNT, peer)
        this.quotaPeers.add(peer.id)
        return this.quota(AGY_DEFAULT_ACCOUNT).read()
      }
      const id = this.accountId(params)
      await this.checkReady(id, peer)
      const readers = this.scopedQuotaPeers.get(id) ?? new Set<string>()
      readers.add(peer.id)
      this.scopedQuotaPeers.set(id, readers)
      return this.quota(id).read()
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
        this.quotas.get(AGY_DEFAULT_ACCOUNT)?.invalidate()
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
      throw new ProtocolError(-32602, 'Antigravity 账号只能用于订阅模式下的新会话或目录查询')
    const backend =
      refs[0]?.backend ?? (selected ? backendFor(this.accountId(params)) : this.settings.backend())
    if (refs.some((ref) => ref.backend !== backend))
      throw new ProtocolError(-32602, '不能跨 Antigravity 后端或账号操作会话')
    if (selected)
      params = Object.fromEntries(
        Object.entries(params).filter(([name]) => name !== AGY_ACCOUNT_FIELD),
      )
    const account = backend === 'sdk' ? null : accountFor(backend)
    const localOnly = account !== null && this.accounts.find(account).state !== 'ready'
    if (
      localOnly &&
      account &&
      (accountReads.has(method) || method === 'thread/archive' || method === 'thread/unarchive')
    )
      return this.forward(peer, method, { ...params, litchLocalAccountHistory: true }, backend)
    const run =
      account !== null &&
      (accountWork.has(method) || (refs.length > 0 && !accountReads.has(method)))
    if (run && account) {
      this.work.set(account, (this.work.get(account) ?? 0) + 1)
      try {
        await this.checkReady(account, peer)
        return await this.forward(peer, method, params, backend)
      } finally {
        const left = (this.work.get(account) ?? 1) - 1
        if (left) this.work.set(account, left)
        else this.work.delete(account)
      }
    }
    return this.forward(peer, method, params, backend)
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
      (backend === 'sdk' || this.accounts.find(accountFor(backend)).state === 'ready')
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
    for (const backend of source ? [source] : (['sdk', ...this.accounts.liveBackends()] as const)) {
      try {
        const state = backend === 'sdk' ? 'ready' : this.accounts.find(accountFor(backend)).state
        const localOnly = state !== 'ready'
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
    for (const [account, attempt] of this.loginAttempts) {
      if (attempt.owner !== peer.id) continue
      this.loginAttempts.delete(account)
      void this.acp
        .get(backendFor(account))
        ?.then((server) => server.cancelTerminalLogin?.(attempt.attemptId))
        .catch(() => {})
    }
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
    this.quotaPeers.clear()
    this.scopedQuotaPeers.clear()
    for (const quota of this.quotas.values()) quota.close()
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error('引擎已停止'))
    }
    this.pending.clear()
    await Promise.all([
      this.sdk?.close(),
      ...[...this.acp.values()].map((server) =>
        server.then((backend) => backend.close()).catch(() => {}),
      ),
    ])
    this.connections.clear()
    this.peers.clear()
    this.requests.clear()
  }
}
