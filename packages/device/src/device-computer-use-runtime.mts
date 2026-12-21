// 工作机本地 Computer Use 运行时：在设备进程中直接调用 litch-automation 的 computer-use 原生助手，
// 无需控制端在线，控制端退出后继续执行。参照 remote-chrome-runtime.mts 的生命周期和代次隔离模式。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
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
  DeviceComputerUseDesktop,
  DeviceComputerUsePane,
  DeviceComputerUsePermissions,
  DeviceComputerUseStatus,
} from '../../protocol/src/device-computer-use.mjs'

import { computerUsePreference, desktopStatus, executable } from './computer-use-host.mjs'
import { DeviceError } from './wire.mjs'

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
  /** 默认读取工作机独立开关，未配置时关闭；关闭时拒绝所有 sessionDevice 调用且不切回控制端 */
  readonly enabled?: boolean
  /** 原生助手路径（macOS .app / Windows .exe） */
  readonly helperPath?: string
  readonly probePath?: string
  readonly probeDesktop?: () => Promise<DeviceComputerUseDesktop>
  readonly toolSettings?: () => DeviceComputerUseStatus['tools']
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
  private readonly options: DeviceComputerUseOptions
  private readonly preference: ReturnType<typeof computerUsePreference>
  private runtime: ReturnType<typeof createComputerUse> | null = null
  private access: HelperAccess | null = null
  private readonly active = new Map<AbortController, ComputerUseScope>()
  private readonly scopes = new Map<string, ComputerUseScope>()
  private statusValue: DeviceComputerUseStatus
  private epochCounter = 1
  private closed = false
  private checking: Promise<DeviceComputerUseStatus> | null = null
  private retiring: Promise<void> = Promise.resolve()

  constructor(options: DeviceComputerUseOptions) {
    this.options = options
    this.deviceId = options.deviceId
    this.hostLabel = options.hostLabel ?? hostname()
    this.platform = options.platform ?? process.platform
    this.operationTimeoutMs = options.operationTimeoutMs ?? DEFAULT_OPERATION_TIMEOUT_MS
    this.onChanged = options.onChanged
    this.log = options.log ?? (() => {})
    this.preference = computerUsePreference(join(options.stateDir, 'computer-use'))
    const supported = this.platform === 'darwin' || this.platform === 'win32'
    const enabled = options.enabled ?? this.preference.read()
    const helperPresent = supported && this.present()
    this.statusValue = {
      enabled,
      supported,
      helperPresent,
      condition: !supported
        ? 'unsupported'
        : !enabled
          ? 'disabled'
          : !helperPresent
            ? 'helper_missing'
            : 'unavailable',
      desktop: 'unknown',
      permissions: {},
      deviceId: this.deviceId,
      hostLabel: this.hostLabel,
      platform: this.platform,
    }
    this.settingsChanged(false)
  }

  settingsChanged(notify = true): void {
    const tools = this.options.toolSettings?.()
    if (!tools) return
    if (!notify) this.statusValue = { ...this.statusValue, tools }
    else this.setStatus({ tools })
  }

  private present(): boolean {
    const { helper, launcher, helperPath, probePath, probeDesktop } = this.options
    if (helper || launcher) return true
    return (
      !!helperPath &&
      executable(
        this.platform === 'win32'
          ? helperPath
          : join(helperPath, 'Contents/MacOS/LitchComputerUse'),
      ) &&
      (!!probeDesktop || (!!probePath && executable(probePath)))
    )
  }

  private start() {
    if (this.runtime) return this.runtime
    const options = this.options
    const stateDir = join(options.stateDir, 'computer-use')
    const common = {
      hostId: this.deviceId,
      namespace: 'litch_computer',
      productName: 'Litch',
      helperName: 'Litch Device Computer Use',
      platform: this.platform as 'darwin' | 'win32',
      batch: true,
      state: createFileStateStore(stateDir),
    }
    if (options.helper) {
      this.access = options.helper
      this.runtime = createComputerUse({
        ...common,
        helper: options.helper,
        disposeHelper: async () => {},
      })
      return this.runtime
    }
    const version = options.version ?? null
    if (!options.launcher && !options.helperPath) throw new Error('Missing Computer Use helper')
    const launcher =
      options.launcher ??
      createNativeLauncher(
        this.platform === 'win32'
          ? {
              platform: 'win32',
              options: { productName: 'Litch', exePath: options.helperPath ?? '', version },
            }
          : {
              platform: 'darwin',
              options: {
                identity: {
                  helperId: 'io.github.slovx2.litch.device-computer-use',
                  helperName: common.helperName,
                  executableName: 'LitchComputerUse',
                  directoryEnv: 'LITCH_COMPUTER_USE_DIR',
                  tokenEnv: 'LITCH_COMPUTER_USE_TOKEN',
                },
                appPath: options.helperPath ?? '',
                directory: join(stateDir, 'helper'),
                version,
              },
            },
      )
    const runtime = createNodeComputerUse({
      ...common,
      launcher,
      lang: options.lang ?? 'zh-CN',
      log: this.log,
      onDisconnected: () => {
        if (this.runtime === runtime) this.handleHelperDisconnected()
      },
      onStopped: () => {
        if (this.runtime === runtime) this.bumpEpoch()
      },
    })
    this.access = runtime.supervisor
    this.runtime = runtime
    return runtime
  }

  private retire(): void {
    const previous = this.runtime
    this.runtime = null
    this.access = null
    this.checking = null
    this.scopes.clear()
    if (previous) this.retiring = previous.dispose().catch(() => {})
  }

  async configure(enabled: boolean): Promise<DeviceComputerUseStatus> {
    if (this.closed || (enabled && !this.status.supported))
      throw new DeviceError('unsupported', 'Computer Use is unsupported on this device.')
    // 关闭先在内存中撤权，即使磁盘已满也要立即中止动作；开启必须先成功落盘。
    if (enabled) this.preference.write(true)
    if (enabled !== this.status.enabled) {
      this.setCondition(
        enabled ? 'unavailable' : this.status.supported ? 'disabled' : 'unsupported',
        { enabled, permissions: {}, desktop: 'unknown' },
      )
      if (!enabled) this.retire()
    }
    if (!enabled) this.preference.write(false)
    return this.refresh()
  }

  async openSettings(pane: DeviceComputerUsePane): Promise<{ opened: boolean }> {
    if (this.closed || !this.status.enabled || this.platform !== 'darwin' || !this.present())
      throw new DeviceError('unsupported', 'Enable Computer Use with a macOS helper first.')
    await this.retiring
    if (!this.status.enabled || this.closed) return { opened: false }
    return { opened: await this.start().openPermissionSettings(pane) }
  }

  refresh(restart = false): Promise<DeviceComputerUseStatus> {
    if (this.closed || !this.status.supported) return Promise.resolve(this.status)
    const helperPresent = this.present()
    if (!this.status.enabled || !helperPresent) {
      this.setCondition(this.status.enabled ? 'helper_missing' : 'disabled', {
        helperPresent,
        permissions: {},
        desktop: 'unknown',
      })
      if (this.runtime) this.retire()
      return Promise.resolve(this.status)
    }
    if (restart && this.runtime) {
      this.setCondition('unavailable', { permissions: {}, desktop: 'unknown' })
      this.retire()
    }
    if (this.checking) return this.checking
    const task = this.inspect(this.epoch).finally(() => {
      if (this.checking === task) this.checking = null
    })
    this.checking = task
    return task
  }

  private async inspect(epoch: string): Promise<DeviceComputerUseStatus> {
    let desktop: DeviceComputerUseDesktop = 'unknown'
    let permissions: DeviceComputerUsePermissions = {}
    let condition: DeviceComputerUseCondition = 'unavailable'
    const stale = () => this.closed || !this.status.enabled || epoch !== this.epoch
    try {
      await this.retiring
      if (stale()) return this.status
      desktop = this.options.probeDesktop
        ? await this.options.probeDesktop()
        : this.options.probePath
          ? await desktopStatus(this.options.probePath)
          : 'unknown'
      if (stale()) return this.status
      if (desktop === 'locked') condition = 'locked'
      else if (desktop === 'interactive') {
        const runtime = this.start()
        if (this.platform === 'darwin') {
          const { accessibility, screenRecording, captureStatus } = await runtime.permissions()
          if (
            typeof accessibility !== 'boolean' ||
            typeof screenRecording !== 'boolean' ||
            (captureStatus !== undefined &&
              !['untested', 'pending', 'ready', 'denied', 'failed'].includes(captureStatus))
          )
            throw new Error('Invalid helper permissions')
          permissions = {
            accessibility,
            screenRecording,
            ...(captureStatus ? { captureStatus } : {}),
          }
          condition =
            !accessibility || !screenRecording || captureStatus === 'denied'
              ? 'permission_required'
              : captureStatus === 'failed' || captureStatus === 'pending'
                ? 'unavailable'
                : 'ready'
        } else {
          const hello = (await this.access?.client())?.hello
          if (
            !hello ||
            !('platform' in hello) ||
            hello.platform !== 'win32' ||
            typeof hello.uacEnabled !== 'boolean' ||
            !['low', 'medium', 'high', 'system'].includes(hello.integrity)
          )
            throw new Error('Invalid Windows helper handshake')
          permissions = { integrity: hello.integrity, uacEnabled: hello.uacEnabled }
          condition = 'ready'
        }
      }
    } catch {
      condition = 'error'
      this.log('工作机 Computer Use 桌面探测或助手握手失败')
    }
    if (!stale()) this.setCondition(condition, { permissions, desktop, helperPresent: true })
    return this.status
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

  private setCondition(
    condition: DeviceComputerUseCondition,
    changes: Partial<DeviceComputerUseStatus> = {},
  ): void {
    if (this.closed) return
    if (condition !== this.status.condition && condition !== 'ready') {
      this.bumpEpoch()
      for (const abort of this.active.keys()) abort.abort(new Error(`Computer Use ${condition}`))
    }
    this.setStatus({ ...changes, condition })
  }

  private handleHelperDisconnected(): void {
    if (this.closed) return
    this.log('工作机本地 Computer Use 助手已断开连接')
    this.setCondition('disconnected', { permissions: {}, desktop: 'unknown' })
  }

  async call(
    scope: ComputerUseScope,
    params: ClientToolCallParams,
    options: { signal: AbortSignal; appAllowlist?: ComputerAppAllowlist },
  ): Promise<ClientToolCallResponse> {
    const epoch = this.epoch
    await this.refresh()
    if (this.closed || !this.statusValue.enabled) {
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
    if (this.statusValue.condition === 'permission_required') {
      return clientToolFailure(
        'permission',
        `Session device "${this.deviceId}" does not have required Computer Use permissions. Grant system permissions on the session device; Computer Use will not switch to the controller.`,
      )
    }
    if (this.statusValue.condition !== 'ready' || !this.runtime || epoch !== this.epoch) {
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
      if (combined.aborted)
        return clientToolFailure('failed', 'The Computer Use call was cancelled.')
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
    this.retire()
    await this.retiring
    this.setStatus({ enabled: false, condition: 'disabled' })
  }
}
