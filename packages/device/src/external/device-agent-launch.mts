// 管理器按线程解析实际分派，启动器只取得 gh/Git 的环境增量，不通过客户端 RPC。
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, rmSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { agyAccountOf } from '../../../protocol/src/agy-accounts.mjs'
import { adapterCliPath } from '../../../shared/src/adapter-cli.mjs'
import {
  deviceGithubEnvironmentSocket,
  GITHUB_GUARD_ENVIRONMENT,
} from '../../../shared/src/device-github-environment.mjs'
import type { ExternalStore } from '../external-store.mjs'
import type { FeishuCliActor, FeishuCliProxy } from '../feishu/cli-proxy.mjs'
import type { DeviceManagers } from '../manager.mjs'
import { isObject } from '../wire.mjs'
import { executableOnPath, restoreGithubHostEnvironment } from './device-agent-command.mjs'
import { agentBashEnvironment, agentCommandShim } from './device-agent-shim.mjs'
import type { ExternalDeviceConfiguration } from './device-configuration.mjs'
import { probeAgentGithubIdentity } from './execution-boundary.mjs'
import type { ManagedGithubCli } from './github/gh-install.mjs'
import { type GithubCommentTarget, githubCommentTarget } from './github-comment-target.mjs'
import type { ExternalGithubSecrets } from './secrets.mjs'
import { type GithubAgentActor, GithubAgentLoginService } from './secrets-agent-login.mjs'
import { ExternalPrivateFiles } from './secrets-files.mjs'

const execute = promisify(execFile)
const windows = process.platform === 'win32'

type AgyGithubScope =
  | { managed: false; env: NodeJS.ProcessEnv }
  | { managed: true; env: NodeJS.ProcessEnv; ghPath: string; ghArgs?: string[] }

export class DeviceAgentLaunch {
  private readonly server: Server
  private readonly sockets = new Set<Socket>()
  private readonly leases = new Map<string, { dispose(): void; at: number }>()
  private readonly options: {
    deviceSocket: string
    stateDirectory: string
    managedCli: ManagedGithubCli
    managers: DeviceManagers
    store: ExternalStore
    secrets: ExternalGithubSecrets
    configuration: ExternalDeviceConfiguration
    log: (message: string) => void
  }
  private commandStart?: Promise<void>
  private login: GithubAgentLoginService | null = null
  private starting: Promise<GithubAgentLoginService | null> | null = null
  private closed = false
  private unknownUsers = false
  private probes = 0
  /** 飞书 CLI 的设备代理（设备开了飞书时接上） */
  feishu: FeishuCliProxy | null = null

  constructor(options: DeviceAgentLaunch['options']) {
    this.options = options
    this.server = createServer((socket) => this.serve(socket))
  }

  start(): Promise<void> {
    return (this.commandStart ??= this.startCommand())
  }

  private async startCommand(): Promise<void> {
    const { deviceSocket, stateDirectory } = this.options
    const adapter = adapterCliPath()
    if (!adapter) throw new Error('external_agent_command_missing')
    const path = deviceGithubEnvironmentSocket(deviceSocket)
    const files = new ExternalPrivateFiles(join(stateDirectory, 'external-agent-gh', 'command'))
    await files.prepare()
    if (this.closed) return
    // 仅注入线程由 Bash 启动脚本使用；共享运行时不设置这个 GH_CONFIG_DIR。
    files.write(
      'github-identity-required',
      'GitHub commands need the managed Litch session entry.\n',
    )
    files.write('github-bash-env', agentBashEnvironment(files.directory))
    for (const tool of ['gh', 'git', 'lark-cli'] as const) {
      const name = windows ? `${tool}.cmd` : tool
      files.write(name, agentCommandShim(files.directory, tool, adapter))
      if (!windows) chmodSync(files.path(name), 0o700)
    }
    if (!windows) rmSync(path, { force: true })
    await this.listen(path)
  }

  refresh(): void {
    this.login?.refresh()
  }

  private listen(path: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject)
      const mask = windows ? undefined : process.umask(0o077)
      try {
        this.server.listen(path, resolve)
      } finally {
        if (mask !== undefined) process.umask(mask)
      }
    })
  }

  private service(): Promise<GithubAgentLoginService | null> {
    if (this.closed) return Promise.resolve(null)
    if (this.login) return Promise.resolve(this.login)
    if (this.starting) return this.starting
    const { configuration, deviceSocket, managedCli, managers, ...options } = this.options
    const callbackPath = windows
      ? `${deviceGithubEnvironmentSocket(deviceSocket)}-callback`
      : join(options.stateDirectory, 'gc.sock')
    this.starting = (async () => {
      if (this.closed) return null
      if (!windows) rmSync(callbackPath, { force: true })
      this.login = await GithubAgentLoginService.start({
        ...options,
        callbackPath,
        ghPath: managedCli.path,
        prepareGh: () => managedCli.ensure(),
        assignmentForManager: configuration.assignmentForManager,
        isWorklineCurrent: ({ threadId, managerId }) =>
          this.actor(threadId)?.managerId === managerId &&
          managers.lines.mark(threadId)?.role === 'line',
      })
      return this.login
    })()
      .catch((error: unknown) => {
        this.options.log(`GitHub 凭据注入不可用：${String(error)}`)
        return null
      })
      .finally(() => {
        this.starting = null
      })
    return this.starting
  }

  private actor(threadId: string, harness?: string): GithubAgentActor | null {
    const { managers } = this.options
    const mark = managers.lines.mark(threadId)
    const manager = mark && managers.store.manager(mark.managerId)
    const index = managers.tree.host.index
    if (
      manager?.status !== 'active' ||
      !mark ||
      index.archived(threadId) ||
      managers.resets.refusal(threadId) ||
      managers.resets.held(threadId)
    )
      return null
    const actual = mark.role === 'manager' ? manager.harness : index.lookup(threadId)
    if (!actual || (harness && harness !== actual)) return null
    return {
      kind: mark.role === 'manager' ? 'manager' : 'workline',
      managerId: manager.id,
      threadId,
    }
  }

  /** 飞书代理问：这份租约的会话还是不是这位经理的经理或工作线 */
  current(actor: FeishuCliActor): boolean {
    const now = this.actor(actor.threadId)
    return now?.managerId === actor.managerId && now.kind === actor.kind
  }

  /** 这位经理分了身份、注入也开着（关了注入时租约照样不发，见 resolveGithubAgentLogin） */
  private injects(managerId: string): boolean {
    const assignment = this.options.configuration.assignmentForManager(managerId)
    return !!assignment && assignment.injectCredentials !== false
  }

  private managerCommentAllowed(
    actor: GithubAgentActor | null,
    target: GithubCommentTarget,
  ): boolean {
    if (actor?.kind !== 'manager') return true
    const { store, log } = this.options
    if (store.hasGithubInboxSubject(actor.managerId, target.repo, target.number)) return false
    log(`经理直接写 GitHub ${JSON.stringify({ threadId: actor.threadId, ...target })}`)
    return true
  }

  agyGithubCommentAllowed(threadId: string, target: GithubCommentTarget): boolean {
    return this.managerCommentAllowed(this.actor(threadId, 'agy'), target)
  }

  private async request(raw: unknown): Promise<unknown> {
    if (!isObject(raw) || this.closed) return {}
    if (raw.action === 'release' && typeof raw.lease === 'string') {
      if (raw.uncertain === true && this.leases.has(raw.lease)) this.unknownUsers = true
      this.release(raw.lease)
      this.feishu?.release(raw.lease)
      return {}
    }
    if (
      raw.action === 'agy-shell-scope' &&
      typeof raw.threadId === 'string' &&
      agyAccountOf(raw.threadId)
    ) {
      const { managers } = this.options
      const startingLine = managers.tree.store
        .childStarts()
        .some(
          (hold) => hold.threadId === raw.threadId && !!managers.lines.managerFor(hold.parentId),
        )
      if (
        managers.lines.mark(raw.threadId) ||
        managers.resets.held(raw.threadId) ||
        managers.resets.isCandidate(raw.threadId) ||
        startingLine
      )
        return { scope: 'managed' }
      return {
        scope: managers.tree.host.index.lookup(raw.threadId) === 'agy' ? 'host' : 'pending',
      }
    }
    // ACP shell 没有可验证的设备会话身份；不发 GitHub 或飞书租约，也不回落宿主命令。
    if (
      raw.harness === 'agy' &&
      typeof raw.threadId === 'string' &&
      !raw.threadId.startsWith('agy:sdk:')
    ) {
      if (raw.action === 'start') return { error: 'github_agent_unsupported_acp', protected: true }
      if (raw.action === 'feishu')
        return {
          error: 'Antigravity ACP cannot use a Feishu CLI lease; use litch_agy_external.feishu.',
        }
      if (raw.action === 'probe') return { injected: false }
    }
    // lark-cli：经理绑了飞书应用的会话拿设备代理的租约；没绑的回空，命令入口交给宿主的 lark-cli
    if (
      raw.action === 'feishu' &&
      typeof raw.threadId === 'string' &&
      typeof raw.harness === 'string'
    ) {
      const actor = this.actor(raw.threadId, raw.harness)
      const asUser =
        typeof raw.asUser === 'string' && raw.asUser.length <= 256 ? raw.asUser : undefined
      const result = actor && this.feishu ? await this.feishu.lease(actor, asUser) : null
      return result ?? {}
    }
    // 只问这个会话是不是已注入（Gemini、Qwen 的工具前钩子据此决定要不要给命令写上会话号），不发租约。
    if (
      raw.action === 'probe' &&
      typeof raw.threadId === 'string' &&
      typeof raw.harness === 'string'
    ) {
      const actor = this.actor(raw.threadId, raw.harness)
      return { injected: !!actor && this.injects(actor.managerId) }
    }
    // 设备上有没有在用的经理开着注入（Gemini 据此决定新会话要不要单独起进程），不针对会话。
    if (raw.action === 'configured')
      return {
        injected: this.options.managers.store
          .managers()
          .some((manager) => manager.status === 'active' && this.injects(manager.id)),
      }
    if (
      raw.action !== 'start' ||
      typeof raw.threadId !== 'string' ||
      typeof raw.harness !== 'string' ||
      !isObject(raw.base)
    )
      return {}
    const actor = this.actor(raw.threadId, raw.harness)
    if (!actor) {
      const { managers } = this.options
      const index = managers.tree.host.index
      if (
        !managers.lines.mark(raw.threadId) &&
        !index.archived(raw.threadId) &&
        index.lookup(raw.threadId) === raw.harness &&
        !managers.resets.refusal(raw.threadId) &&
        !managers.resets.held(raw.threadId)
      )
        return { host: true }
      const mark = managers.lines.mark(raw.threadId)
      return {
        error: 'github_agent_context_missing',
        protected: !!mark && this.injects(mark.managerId),
      }
    }
    const target = githubCommentTarget(raw.comment)
    if (
      (raw.harness === 'codex' || raw.harness === 'claude-code') &&
      target &&
      !this.managerCommentAllowed(actor, target)
    )
      return { error: 'github_use_external_write', protected: true }
    if (!this.injects(actor.managerId)) return { host: true }
    const base: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(raw.base))
      if (
        /^(?:PATH|GIT_CONFIG_COUNT)$/i.test(key) &&
        typeof value === 'string' &&
        value.length <= 16384
      )
        base[key] = value
    const login = await this.service()
    if (!login || this.closed || !this.actor(raw.threadId, raw.harness))
      return { error: 'github_agent_unavailable', protected: true }
    const lease = login.environment(actor, base)
    // broken 也给租约：由助手报出凭据为何不可用，不让命令落回宿主 gh。
    if (lease.resolution.state === 'host' || !lease.ghPath)
      return { error: 'github_agent_unavailable', protected: true }
    const id = randomUUID()
    // 进程被硬杀时，定期释放不再由命令归还的句柄。
    this.sweep()
    if (this.leases.size >= 128) {
      lease.dispose()
      return { error: 'github_agent_unavailable', protected: true }
    }
    this.leases.set(id, { dispose: lease.dispose, at: Date.now() })
    return { lease: id, ghPath: lease.ghPath, ghArgs: lease.ghArgs, env: lease.env }
  }

  /** 仅供设备收到当前回合的工具调用后使用。原生命令入口仍不能拿 ACP 租约。 */
  async withAgyGithub<T>(
    threadId: string,
    base: NodeJS.ProcessEnv,
    current: () => void,
    run: (scope: AgyGithubScope) => Promise<T>,
  ): Promise<T> {
    current()
    const actor = this.actor(threadId, 'agy')
    const { managers } = this.options
    if (!actor && managers.lines.mark(threadId)) throw new Error('github_agent_context_missing')
    if (!actor || !this.injects(actor.managerId)) {
      const env = { ...base }
      if (env[GITHUB_GUARD_ENVIRONMENT] === '1') restoreGithubHostEnvironment(env)
      return run({ managed: false, env })
    }
    const login = await this.service()
    current()
    if (
      !login ||
      this.closed ||
      this.actor(threadId, 'agy')?.managerId !== actor.managerId ||
      !this.injects(actor.managerId)
    )
      throw new Error('github_agent_unavailable')
    const lease = login.environment(actor, base)
    try {
      if (lease.resolution.state === 'broken') throw new Error(lease.resolution.reason)
      if (lease.resolution.state !== 'active' || !lease.ghPath)
        throw new Error('github_agent_unavailable')
      return await run({
        managed: true,
        env: lease.env,
        ghPath: lease.ghPath,
        ...(lease.ghArgs ? { ghArgs: lease.ghArgs } : {}),
      })
    } finally {
      lease.dispose()
    }
  }

  private release(id: string): void {
    this.leases.get(id)?.dispose()
    this.leases.delete(id)
  }

  sweep(): void {
    for (const [id, lease] of this.leases)
      if (Date.now() - lease.at > 3600_000) {
        this.unknownUsers = true
        this.release(id)
      }
  }

  private serve(socket: Socket): void {
    if (this.sockets.size >= 16) {
      socket.destroy()
      return
    }
    this.sockets.add(socket)
    socket.once('close', () => this.sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(4000, () => socket.destroy())
    let buffer = ''
    socket.setEncoding('utf8')
    const data = (chunk: string) => {
      buffer += chunk
      if (buffer.length > 20000) {
        socket.destroy()
        return
      }
      if (!buffer.endsWith('\n')) return
      socket.off('data', data)
      void Promise.resolve()
        .then(() => this.request(JSON.parse(buffer)))
        .then(
          (result) => socket.end(JSON.stringify(result)),
          () => socket.destroy(),
        )
    }
    socket.on('data', data)
  }

  async probe(managerId: string, cwd: string, ownerUserId: string) {
    const manager = this.options.managers.store.manager(managerId)
    const login = manager && (await this.service())
    const scope =
      manager && login
        ? login.environment({ kind: 'manager', managerId, threadId: manager.threadId }, process.env)
        : null
    try {
      const ghPath = scope?.ghPath ?? executableOnPath('gh', process.env) ?? ''
      return await probeAgentGithubIdentity({
        ghPath,
        ownerUserId,
        launch: async ({ executable, args, signal }) => {
          this.probes++
          try {
            return (
              await execute(
                scope?.ghArgs ? process.execPath : executable,
                scope?.ghArgs ? [...scope.ghArgs, ...args] : args,
                { cwd, signal, env: scope?.env ?? process.env, maxBuffer: 128 * 1024 },
              )
            ).stdout
          } finally {
            if (signal.aborted) this.unknownUsers = true
            this.probes--
          }
        },
      })
    } finally {
      scope?.dispose()
    }
  }

  async close(): Promise<boolean> {
    this.closed = true
    const safeToRetire = !this.unknownUsers && this.leases.size === 0 && this.probes === 0
    for (const socket of this.sockets) socket.destroy()
    await this.commandStart?.catch(() => {})
    if (this.server.listening)
      await new Promise<void>((resolve) => this.server.close(() => resolve()))
    for (const id of this.leases.keys()) this.release(id)
    await this.starting
    await this.login?.close()
    return safeToRetire
  }
}
