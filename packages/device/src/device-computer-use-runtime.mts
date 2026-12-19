// 工作机本地 Computer Use 运行时：在设备进程中直接调用 litch-automation 的 computer-use 原生助手，
// 无需控制端在线，控制端退出后继续执行。参照 remote-chrome-runtime.mts 的生命周期和代次隔离模式。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import type {
  JsonValue,
  StateStore,
  ToolResult,
} from '../../../third_party/litch-automation/packages/automation-contracts/src/runtime.mjs'
import {
  type ComputerAppAllowlist,
  createComputerUse,
  type HelperAccess,
} from '../../../third_party/litch-automation/packages/computer-use/src/index.mjs'
import {
  createNativeLauncher,
  createNodeComputerUse,
  type HelperLauncher,
} from '../../../third_party/litch-automation/packages/computer-use/src/node.mjs'
import {
  type ClientToolCallParams,
  type ClientToolCallResponse,
  type ClientToolContentItem,
  clientToolFailure,
} from '../../protocol/src/client-tools.mjs'
import type {
  DeviceComputerUseCondition,
  DeviceComputerUseStatus,
} from '../../protocol/src/device-computer-use.mjs'

export interface ComputerUseScope {
  readonly harness: string
  readonly threadId: string
  readonly turnId: string
}

export interface DeviceComputerUseOptions {
  readonly stateDir: string
  /** 稳定设备标识（由直连身份或宿主配置提供） */
  readonly deviceId: string
  readonly hostLabel?: string
  /** 默认取 process.platform；测试可在 Linux 上显式传 darwin / win32 配合 mock helper */
  readonly platform?: string
  /** 默认 true；关闭时拒绝所有 sessionDevice 调用且不切回控制端 */
  readonly enabled?: boolean
  /** 原生助手路径（macOS .app / Windows .exe） */
  readonly helperPath?: string
  readonly version?: string | null
  readonly lang?: string
  /** 测试或自定义宿主直接注入的助手访问层 */
  readonly helper?: HelperAccess
  /** 测试或自定义宿主注入的启动器 */
  readonly launcher?: HelperLauncher
  /** 每次调用的默认超时（毫秒，默认 120_000） */
  readonly operationTimeoutMs?: number
  readonly onChanged?: (status: DeviceComputerUseStatus) => void
  readonly log?: (line: string) => void
}

const DEFAULT_OPERATION_TIMEOUT_MS = 120_000
const sessionKeyOf = (scope: Pick<ComputerUseScope, 'harness' | 'threadId'>): string =>
  JSON.stringify([scope.harness, scope.threadId])

/** 简单的文件原子 StateStore，用于本地 ComputerSelfGuard 持久化（不依赖 Electron） */
function createFileStateStore(rootDir: string): StateStore {
  const file = join(rootDir, 'state.json')
  let rev = 0
  const readAll = (): Record<string, { revision: string; value: JsonValue }> => {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<
        string,
        { revision: string; value: JsonValue }
      >
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }
  const writeAll = (data: Record<string, { revision: string; value: JsonValue }>) => {
    mkdirSync(rootDir, { recursive: true, mode: 0o700 })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
    renameSync(tmp, file)
  }
  return {
    async read(key) {
      return readAll()[key]
    },
    async compareAndSet(key, revision, value) {
      const all = readAll()
      if (all[key]?.revision !== revision) throw new Error('State revision conflict.')
      const next = String(++rev)
      all[key] = { revision: next, value }
      writeAll(all)
      return next
    },
  }
}

function toClientToolResponse(result: ToolResult): ClientToolCallResponse {
  const contentItems: ClientToolContentItem[] = result.content.map((item) =>
    item.type === 'text'
      ? { type: 'inputText', text: item.text }
      : { type: 'inputImage', imageUrl: `data:${item.mimeType};base64,${item.data}` },
  )
  return {
    success: result.success,
    contentItems:
      contentItems.length > 0
        ? contentItems
        : [
            {
              type: 'inputText',
              text:
                result.error?.message ??
                (result.success ? 'Done.' : '[litch:failed] Computer Use failed.'),
            },
          ],
  }
}

export class DeviceComputerUseRuntime {
  private readonly deviceId: string
  private readonly hostLabel: string
  private readonly platform: string
  private readonly operationTimeoutMs: number
  private readonly onChanged: ((status: DeviceComputerUseStatus) => void) | undefined
  private readonly log: (line: string) => void
  private readonly runtime: ReturnType<typeof createComputerUse> | null
  private readonly active = new Map<AbortController, ComputerUseScope>()
  private readonly scopes = new Map<string, ComputerUseScope>()
  private statusValue: DeviceComputerUseStatus
  private epochCounter = 1
  private closed = false

  constructor(options: DeviceComputerUseOptions) {
    this.deviceId = options.deviceId
    this.hostLabel = options.hostLabel ?? hostname()
    this.platform = options.platform ?? process.platform
    this.operationTimeoutMs = options.operationTimeoutMs ?? DEFAULT_OPERATION_TIMEOUT_MS
    this.onChanged = options.onChanged
    this.log = options.log ?? (() => {})

    const enabled = options.enabled !== false
    const supported = this.platform === 'darwin' || this.platform === 'win32'
    const stateDir = join(options.stateDir, 'computer-use')
    const state = createFileStateStore(stateDir)

    let runtime: ReturnType<typeof createComputerUse> | null = null
    let initialCondition: DeviceComputerUseCondition = 'disabled'

    if (!enabled) {
      initialCondition = 'disabled'
    } else if (!supported) {
      initialCondition = 'unsupported'
    } else if (options.helper) {
      runtime = createComputerUse({
        hostId: this.deviceId,
        namespace: 'litch_computer',
        productName: 'Litch',
        helperName: 'Litch Computer Use',
        platform: this.platform as 'darwin' | 'win32',
        batch: true,
        helper: options.helper,
        state,
        disposeHelper: async () => {},
      })
      initialCondition = 'ready'
    } else if (options.launcher) {
      runtime = createNodeComputerUse({
        hostId: this.deviceId,
        namespace: 'litch_computer',
        productName: 'Litch',
        helperName: 'Litch Computer Use',
        platform: this.platform as 'darwin' | 'win32',
        batch: true,
        lang: options.lang ?? 'zh-CN',
        launcher: options.launcher,
        state,
        log: this.log,
        onDisconnected: () => this.handleHelperDisconnected(),
        onStopped: () => this.bumpEpoch(),
      })
      initialCondition = 'ready'
    } else if (options.helperPath && existsSync(options.helperPath)) {
      const launcher: HelperLauncher =
        this.platform === 'win32'
          ? createNativeLauncher({
              platform: 'win32',
              options: {
                productName: 'Litch',
                exePath: options.helperPath,
                version: options.version ?? null,
              },
            })
          : createNativeLauncher({
              platform: 'darwin',
              options: {
                identity: {
                  helperId: 'dev.litch.computer-use',
                  helperName: 'Litch Computer Use',
                  executableName: 'LitchComputerUse',
                  directoryEnv: 'LITCH_COMPUTER_USE_DIR',
                  tokenEnv: 'LITCH_COMPUTER_USE_TOKEN',
                },
                appPath: options.helperPath,
                directory: join(stateDir, 'helper'),
                version: options.version ?? null,
              },
            })
      runtime = createNodeComputerUse({
        hostId: this.deviceId,
        namespace: 'litch_computer',
        productName: 'Litch',
        helperName: 'Litch Computer Use',
        platform: this.platform as 'darwin' | 'win32',
        batch: true,
        lang: options.lang ?? 'zh-CN',
        launcher,
        state,
        log: this.log,
        onDisconnected: () => this.handleHelperDisconnected(),
        onStopped: () => this.bumpEpoch(),
      })
      initialCondition = 'ready'
    } else {
      initialCondition = 'unavailable'
    }

    this.runtime = runtime
    this.statusValue = {
      enabled: enabled && runtime !== null,
      condition: initialCondition,
      deviceId: this.deviceId,
      hostLabel: this.hostLabel,
      platform: this.platform,
    }
  }

  get status(): DeviceComputerUseStatus {
    return this.statusValue
  }

  /** 当前连接/助手代次：断线、重连或状态异常变更后递增，阻断旧回合静默复用 */
  get epoch(): string {
    return String(this.epochCounter)
  }

  private bumpEpoch(): void {
    this.epochCounter++
  }

  private setStatus(changes: Partial<DeviceComputerUseStatus>): void {
    const next: DeviceComputerUseStatus = { ...this.statusValue, ...changes }
    if (JSON.stringify(next) === JSON.stringify(this.statusValue)) return
    this.statusValue = next
    this.onChanged?.(next)
  }

  /** 由宿主/测试更新运行时状态（例如锁屏、权限被拒、助手断线恢复） */
  setCondition(condition: DeviceComputerUseCondition): void {
    if (this.closed) return
    const unhealthy = condition !== 'ready'
    if (unhealthy || this.statusValue.condition !== 'ready') {
      // 任何进入异常或从异常恢复均推进代次，避免断线重连后静默继续旧回合绑定
      this.bumpEpoch()
    }
    if (unhealthy) {
      for (const abort of this.active.keys()) abort.abort(new Error(`Computer Use ${condition}`))
    }
    this.setStatus({
      condition,
      enabled: condition !== 'disabled' && this.runtime !== null,
    })
  }

  private handleHelperDisconnected(): void {
    if (this.closed) return
    this.log('工作机本地 Computer Use 助手已断开连接')
    this.setCondition('disconnected')
  }

  async call(
    scope: ComputerUseScope,
    params: ClientToolCallParams,
    options: { signal: AbortSignal; appAllowlist?: ComputerAppAllowlist },
  ): Promise<ClientToolCallResponse> {
    if (this.closed || !this.statusValue.enabled || !this.runtime) {
      return clientToolFailure(
        'disabled',
        `Session device Computer Use is ${this.statusValue.condition} on device "${this.deviceId}". It will not fall back to another device.`,
      )
    }
    if (this.statusValue.condition === 'locked') {
      return clientToolFailure(
        'failed',
        `Session device "${this.deviceId}" is locked or showing a secure prompt. Unlock the session device and retry; Computer Use will not switch to the controller.`,
      )
    }
    if (this.statusValue.condition === 'permission_denied') {
      return clientToolFailure(
        'permission',
        `Session device "${this.deviceId}" does not have required Computer Use permissions. Grant system permissions on the session device; Computer Use will not switch to the controller.`,
      )
    }
    if (this.statusValue.condition !== 'ready') {
      return clientToolFailure(
        'failed',
        `Session device "${this.deviceId}" Computer Use is unavailable (${this.statusValue.condition}). Computer Use will not switch to the controller.`,
      )
    }
    if (options.signal.aborted) {
      return clientToolFailure('failed', 'The Computer Use call was cancelled.')
    }

    const abort = new AbortController()
    const combined = AbortSignal.any([options.signal, abort.signal])
    let timer: NodeJS.Timeout | null = null
    let holds = 0
    const arm = () => {
      if (timer) clearTimeout(timer)
      timer = holds ? null : setTimeout(() => abort.abort(), this.operationTimeoutMs).unref()
    }
    const hold = () => {
      holds++
      arm()
      return () => {
        holds = Math.max(0, holds - 1)
        arm()
      }
    }
    arm()

    const scopeKey = JSON.stringify([scope.harness, scope.threadId, scope.turnId])
    this.scopes.set(scopeKey, scope)
    this.active.set(abort, scope)

    try {
      const result = await this.runtime.executor.execute(
        {
          scope: {
            hostId: this.deviceId,
            deviceId: this.deviceId,
            sessionId: sessionKeyOf(scope),
            turnId: scope.turnId,
            callId: params.callId,
          },
          namespace: 'litch_computer',
          tool: params.tool,
          arguments: (params.arguments ?? {}) as JsonValue,
        },
        {
          signal: combined,
          hold,
          // 工作机本地无人值守模式不阻塞等待控制端审批：针对 Litch 自身的敏感访问直接拒绝
          approvals: {
            request: async () => null,
            dismiss: async () => {},
          },
          ...(options.appAllowlist !== undefined ? { appAllowlist: options.appAllowlist } : {}),
        },
      )
      return toClientToolResponse(result)
    } catch (error) {
      return clientToolFailure(
        'failed',
        `Session device Computer Use failed on "${this.deviceId}": ${error instanceof Error ? error.message : String(error)}`,
      )
    } finally {
      this.active.delete(abort)
      if (timer) clearTimeout(timer)
    }
  }

  endTurn(harness: string, turnId: string): void {
    for (const [key, scope] of this.scopes) {
      if (scope.harness !== harness || scope.turnId !== turnId) continue
      this.abortScope(scope)
      void this.runtime?.executor
        .endTurn({
          hostId: this.deviceId,
          deviceId: this.deviceId,
          sessionId: sessionKeyOf(scope),
          turnId: scope.turnId,
        })
        .catch(() => {})
      this.scopes.delete(key)
    }
  }

  endSession(harness: string, threadId: string): void {
    for (const [key, scope] of this.scopes) {
      if (scope.harness !== harness || scope.threadId !== threadId) continue
      this.abortScope(scope)
      this.scopes.delete(key)
    }
    void this.runtime?.executor
      .endSession({
        hostId: this.deviceId,
        deviceId: this.deviceId,
        sessionId: sessionKeyOf({ harness, threadId }),
      })
      .catch(() => {})
  }

  private abortScope(target: ComputerUseScope): void {
    for (const [abort, scope] of this.active) {
      if (
        scope.harness === target.harness &&
        scope.threadId === target.threadId &&
        scope.turnId === target.turnId
      ) {
        abort.abort()
      }
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    for (const abort of this.active.keys()) abort.abort()
    this.active.clear()
    this.scopes.clear()
    await this.runtime?.dispose().catch(() => {})
    this.setStatus({ enabled: false, condition: 'disabled' })
  }
}
