// 看护 ACP agent 进程：第一次要用时才起，握手（initialize），退出了收尾，下一次要用时再起一个。
import { type ChildProcess, spawn } from 'node:child_process'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ManagedWorkBuddy } from '../../protocol/src/managed-provider.mjs'
import { AGY_ACP_SHELL_ENVIRONMENT } from '../../shared/src/device-github-environment.mjs'
import { takeLogDir } from '../../shared/src/log-file.mjs'
import { type ResolvedAgent, resolveAgent, workbuddyBuild } from './agent.mjs'
import { agyIdentity } from './agy-identity.mjs'
import {
  AcpConnection,
  AcpError,
  type PermissionOutcome,
  type RequestOutcome,
} from './connection.mjs'
import { type AgentCapabilities, capabilitiesOf } from './declaration.mjs'
import { threadHookEnv } from './thread-hook-settings.mjs'
import { versions } from './versions.mjs'
import { managedEnvironment, prepareProduct } from './workbuddy-product.mjs'
import { workbuddyEnvironment } from './workbuddy-profile.mjs'

export interface AgentHandle {
  connection: AcpConnection
  caps: AgentCapabilities
  resolved: ResolvedAgent
  accountIdentity?: ReturnType<typeof agyIdentity>
  managedAgyShell?: boolean
  /** 第几个 agent 进程。会话在哪个进程里打开过按它认（进程换了，会话要重新接上） */
  generation: number
  child: ChildProcess
}

export interface RuntimeEvents {
  provider?: ManagedWorkBuddy
  requestTiming?(
    id: string | number,
    method: string,
    params: any,
    agent: AgentHandle,
  ): ((outcome: RequestOutcome, permissionOutcome?: PermissionOutcome) => void) | undefined
  /** agent 反过来问我们（权限、文件、终端） */
  request(method: string, params: any, agent: AgentHandle, signal: AbortSignal): Promise<unknown>
  /** agent 发来的通知（session/update） */
  notification(method: string, params: any, agent: AgentHandle): void
  /** agent 进程退出了（握手成功之后的才报） */
  closed(error: Error, agent: AgentHandle): void
  /** 作废的进程现在能不能换掉（没有在跑的回合、后台任务）；没给按能算 */
  retirable?(agent: AgentHandle): boolean
  /** 登录状态的标记（只看登录文件的元数据）；和进程启动时的不一样，说明在别处换过账号 */
  account?(): string
  beforeStart?(): ((candidate: AgentHandle) => Promise<void>) | undefined
}

/** 握手的时限：有的 agent 起来要装载一大堆东西（Gemini CLI 冷启动要好几秒） */
const INITIALIZE_TIMEOUT_MS = 60_000
/** 收场时依次等的：关掉标准输入之后等它自己退、发结束信号之后再等，到点强杀 */
const EXIT_TIMING = {
  graceMs: 2_000,
  termMs: 2_000,
  signalledGraceMs: 1_000,
  signalledTermMs: 1_500,
}

export class AcpRuntime {
  private readonly home: string
  private readonly events: RuntimeEvents
  private readonly env: NodeJS.ProcessEnv
  private readonly catalogOnly: boolean
  private readonly managedAgyShell: boolean
  private readonly isolatedProfile?: (() => { root: string; args: string[] }) | undefined
  private starting: Promise<AgentHandle> | null = null
  private running: AgentHandle | null = null
  /** 作废了的进程（retire）：闲下来就换 */
  private stale: AgentHandle | null = null
  private staleReason = ''
  /** 现在这个进程启动时的登录标记（events.account） */
  private startedAccount: string | undefined
  /** 进程编号的来源：同一个入口里几个运行时共用一份，编号不重（会话按编号认自己在哪个进程里接上） */
  private readonly generations: { value: number }
  /** 最近一次握手拿到的能力。进程退了也留着：声明照它报，下一次起来多半还是这样 */
  known: AgentCapabilities | null = null
  /** agent 写到标准错误的最后一段，起不来的时候带进报错里 */
  private stderrTail = ''

  constructor(
    home: string,
    events: RuntimeEvents,
    env: NodeJS.ProcessEnv = process.env,
    generations = { value: 0 },
    catalogOnly = false,
    managedAgyShell = false,
    isolatedProfile?: () => { root: string; args: string[] },
  ) {
    this.home = home
    this.events = events
    this.env = env
    this.catalogOnly = catalogOnly
    this.managedAgyShell = managedAgyShell
    this.isolatedProfile = isolatedProfile
    this.generations = generations
  }

  /** 现成的 agent，没有就是 null；不为这个去起 */
  current(): AgentHandle | null {
    return this.running
  }

  /** 等忙碌进程退休期间，它的结果仍可收尾，但不能代表当前账号。 */
  isCurrentAccount(agent: AgentHandle): boolean {
    return (
      agent === this.running &&
      agent !== this.stale &&
      (this.events.account === undefined || this.events.account() === this.startedAccount)
    )
  }

  /** agy 登录统一走独立的 `agy acp --login`，避免阻塞常驻 ACP stdio。 */
  terminalLogin(): ChildProcess {
    const handle = this.running
    if (!handle) throw new Error('ACP agent 尚未启动')
    const [command, ...args] = handle.resolved.argv as [string, ...string[]]
    return spawn(command, [...args, '--login'], {
      cwd: this.home,
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  }

  /**
   * 作废现在这个进程：账号换了（登录、退出）或动态工具集更新需要重挂同名 MCP 桥。
   * 下一次要用 agent、且它闲着（retirable）时优雅关闭旧进程并启动新进程。
   */
  retire(reason = '账号已变更'): void {
    this.stale = this.running
    this.staleReason = reason
  }

  /** 要用 agent：没起就起一个，等握手完 */
  agent(resolved?: ResolvedAgent): Promise<AgentHandle> {
    const running = this.running
    if (running && !running.connection.closed) {
      if (this.isCurrentAccount(running) || !(this.events.retirable?.(running) ?? true))
        return Promise.resolve(running)
      const reason = this.staleReason || '账号已变更'
      this.stale = null
      this.staleReason = ''
      this.log(`\n[${new Date().toISOString()}] ${reason}，换一个 agent 进程\n`)
      this.starting ??= this.close()
        .then(() => this.start(resolved))
        .finally(() => {
          this.starting = null
        })
      return this.starting
    }
    this.starting ??= this.start(resolved).finally(() => {
      this.starting = null
    })
    return this.starting
  }

  /**
   * agent 的启动命令和标准错误，写在命令行给的日志目录（LITCH_LOG_DIR）下的 agent.log；没给就不写。
   * 大小由起它的命令行按 .log 的规矩换（复制再截断，见 cmd/codex-harness-adapter/logs.go）
   */
  private log(text: string): void {
    const directory = takeLogDir()
    if (!directory) return
    const path = join(directory, 'agent.log')
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      appendFileSync(path, text, { mode: 0o600 })
    } catch {}
  }

  private async start(resolved = resolveAgent(this.env)): Promise<AgentHandle> {
    mkdirSync(this.home, { recursive: true, mode: 0o700 })
    const [command, ...args] = resolved.argv as [string, ...string[]]
    const workbuddy = resolved.spec.id === 'workbuddy'
    if (!workbuddy) this.log(`\n[${new Date().toISOString()}] 启动 ${resolved.argv.join(' ')}\n`)
    this.stderrTail = ''
    this.startedAccount = this.events.account?.()
    // 和适配器同一个进程组：适配器被强杀时，命令行给整组发的信号也送到 agent
    // Gemini、Qwen 的工具前钩子：已注入的会话的 shell 命令带上会话号（thread-hook-settings.mts）
    const provider = workbuddy ? this.events.provider : undefined
    const env = provider
      ? managedEnvironment(this.env)
      : workbuddy
        ? workbuddyEnvironment(this.home, this.env)
        : { ...this.env, ...threadHookEnv(resolved.spec.id, this.env, this.home) }
    // agy 自己起的 shell 没有会话号，范围由所在的 ACP 进程决定。
    if (resolved.spec.id === 'agy')
      env[AGY_ACP_SHELL_ENVIRONMENT] = this.managedAgyShell ? '1' : 'host'
    if (this.isolatedProfile) {
      const { root, args: profileArgs } = this.isolatedProfile()
      Object.assign(env, {
        HOME: root,
        USERPROFILE: root,
        CODEX_HOME: join(root, '.codex'),
        CLAUDE_CONFIG_DIR: join(root, '.claude'),
        XDG_CONFIG_HOME: join(root, '.config'),
      })
      if (args.some((arg) => /^--(?:dangerously-skip-permissions|add-dir|agent)(?:=|$)/.test(arg)))
        throw new Error('AGY 启动参数与受限模式冲突')
      args.push(...profileArgs, '--include-default-customizations=false', '--sandbox')
    }
    const verify = this.events.beforeStart?.()
    if (provider && resolved.spec.source.args === 'env' && resolved.spec.args.length)
      throw new Error('托管 WorkBuddy 不接受额外启动参数')
    const product = provider ? prepareProduct(this.home, resolved.cli, provider) : null
    let child: ChildProcess
    try {
      child = spawn(command, [...args, ...(product?.args ?? [])], {
        cwd: this.home,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      product?.cleanup()
      throw error
    }
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      if (workbuddy) return
      this.log(chunk)
      this.stderrTail = (this.stderrTail + chunk).slice(-2000)
    })
    const generation = ++this.generations.value
    let handle: AgentHandle | null = null
    const connection = new AcpConnection(child.stdout as any, child.stdin as any, {
      requestTiming: (id, method, params) =>
        handle ? this.events.requestTiming?.(id, method, params, handle) : undefined,
      request: (method, params, signal) =>
        handle
          ? this.events.request(method, params, handle, signal)
          : Promise.reject(new AcpError(-32603, '还没握手')),
      notification: (method, params) => {
        if (handle) this.events.notification(method, params, handle)
      },
    })
    const ended = new Promise<Error>((resolve) => {
      child.once('error', (error) => resolve(error))
      child.once('exit', (code, signal) =>
        resolve(
          new Error(
            `${resolved.spec.displayName} 进程已退出（${signal ? `信号 ${signal}` : `退出码 ${code}`}）${this.tail()}`,
          ),
        ),
      )
    })
    void ended.then((error) => {
      connection.close(new AcpError(-32603, error.message))
      if (handle && this.running === handle) {
        this.running = null
        this.events.closed(error, handle)
      }
    })
    let response: any
    try {
      try {
        response = await Promise.race([
          connection.request(
            'initialize',
            {
              protocolVersion: versions.acpProtocol,
              clientCapabilities: {
                ...(!this.catalogOnly &&
                  !this.isolatedProfile && {
                    fs: { readTextFile: true, writeTextFile: true },
                    terminal: true,
                    elicitation: { form: {}, url: {} },
                    subagents: {},
                  }),
                session: { configOptions: { boolean: {} } },
              },
              clientInfo: { name: 'litch', title: 'Litch', version: versions.adapter },
            },
            this.catalogOnly ? 12_000 : INITIALIZE_TIMEOUT_MS,
          ),
          ended.then((error) => {
            throw error
          }),
        ])
      } finally {
        product?.cleanup()
      }
    } catch (error) {
      child.kill('SIGKILL')
      if (workbuddy)
        throw new Error('WorkBuddy 没有完成 ACP 握手，请检查 Node.js 版本并重新安装 WorkBuddy')
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`${resolved.spec.displayName} 没有完成 ACP 握手：${message}${this.tail()}`)
    }
    const caps = capabilitiesOf(response)
    if (workbuddy && caps.agentInfo) caps.agentInfo.version = workbuddyBuild(resolved.cli) ?? null
    // 协议版本只认这一个。命令行的诊断按“ACP 协议版本不符”这几个字认原因，改要两边一起改。
    if (caps.protocolVersion !== versions.acpProtocol) {
      child.kill('SIGKILL')
      throw new Error(
        `ACP 协议版本不符：适配器支持 ${versions.acpProtocol}，${resolved.spec.displayName} 回报 ${String(response?.protocolVersion)}`,
      )
    }
    const candidate: AgentHandle = {
      connection,
      caps,
      resolved,
      generation,
      child,
      ...(resolved.spec.id === 'agy'
        ? { accountIdentity: agyIdentity(response), managedAgyShell: this.managedAgyShell }
        : {}),
    }
    // 所有入口（包括后台唤醒）共用 starting。核验前不发布句柄，也不接收它的反向请求。
    if (verify) {
      try {
        await verify(candidate)
        if (connection.closed) throw new Error('Antigravity 核验期间进程已退出')
      } catch (error) {
        await this.stop(candidate, false)
        throw error
      }
    }
    this.known = caps
    handle = candidate
    this.running = handle
    return handle
  }

  private tail(): string {
    const text = this.stderrTail.trim()
    return text ? `；标准错误的最后几行：${text.split('\n').slice(-5).join(' | ')}` : ''
  }

  /**
   * 关掉 agent：先关它的标准输入（ACP 的 agent 读到头就该自己收尾），等不到再发结束信号，最后强杀。
   * signalled：适配器自己是被结束信号要求退出的，同一组里的 agent 多半也收到了，时限短一些
   *（命令行等运行时一共 5 秒）。
   */
  async close(signalled = false): Promise<void> {
    const starting = this.starting
    if (starting) await starting.catch(() => null)
    const handle = this.running
    this.running = null
    if (!handle) return
    await this.stop(handle, signalled)
  }

  private async stop(handle: AgentHandle, signalled: boolean): Promise<void> {
    const { child } = handle
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
    // 等到点的计时器用完就清掉，不让它把适配器自己的退出拖住
    const wait = async (ms: number) => {
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<boolean>((r) => {
        timer = setTimeout(r, ms, false)
      })
      try {
        return await Promise.race([exited.then(() => true), late])
      } finally {
        clearTimeout(timer)
      }
    }
    child.stdin?.end()
    if (await wait(signalled ? EXIT_TIMING.signalledGraceMs : EXIT_TIMING.graceMs)) return
    child.kill('SIGTERM')
    if (await wait(signalled ? EXIT_TIMING.signalledTermMs : EXIT_TIMING.termMs)) return
    child.kill('SIGKILL')
    if (!(await wait(1_000)) && handle.resolved.spec.id === 'agy')
      throw new Error('未确认 Antigravity ACP 进程已退出')
  }
}
