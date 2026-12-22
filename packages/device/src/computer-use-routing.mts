// Computer Use 双端路由器：显式区分 location: 'sessionDevice' | 'controller'。
// 硬护栏：每次动作绑定具体 deviceId、会话、回合及可选 appAllowlist；
// 目标设备离线、锁屏、权限不足、被拒绝或断线重连时严禁静默切换到另一端重试。
import {
  AppNotAllowedError,
  type ComputerAppAllowlist,
  isAppAllowed,
} from '../../../third_party/litch-automation/packages/computer-use/src/app-allowlist.mjs'
import {
  type ClientToolCallParams,
  type ClientToolCallResponse,
  clientToolFailure,
} from '../../protocol/src/client-tools.mjs'
import type {
  ComputerUseLocation,
  ComputerUseTargetBinding,
} from '../../protocol/src/device-computer-use.mjs'
import type { ComputerUseScope, DeviceComputerUseRuntime } from './device-computer-use-runtime.mjs'
import { isObject } from './wire.mjs'

export interface ComputerUseController {
  readonly id: string
  readonly deviceId: string
  readonly hostLabel: string
  ready(): boolean
  call(params: ClientToolCallParams, signal: AbortSignal): Promise<ClientToolCallResponse>
}

export interface ComputerUseRouteContext {
  readonly negotiated: boolean
  readonly controller: ComputerUseController | null
  readonly signal: AbortSignal
  /** 可信回合策略（优先级最高，不可被模型参数覆盖） */
  readonly policy?: ComputerUseTargetBinding | null
  /** 缺省执行位置；未指定且无显式 location 时返回 null，交回原有控制端路径 */
  readonly defaultLocation?: ComputerUseLocation | null
}

interface PinnedTurn {
  readonly location: ComputerUseLocation
  readonly deviceId: string
  readonly controller: ComputerUseController | null
  readonly controllerId: string | null
  /** sessionDevice 绑定时的运行时代次；断线或重连后代次变化立即拒绝，不静默换端 */
  readonly epoch: string | null
  readonly appAllowlist?: ComputerAppAllowlist
}

const keyOf = (scope: ComputerUseScope): string =>
  JSON.stringify([scope.harness, scope.threadId, scope.turnId])
const turnEndKey = (harness: string, turnId: string): string => JSON.stringify([harness, turnId])

function isLocation(value: unknown): value is ComputerUseLocation {
  return value === 'sessionDevice' || value === 'controller'
}

/** 从模型 arguments 中抽取显式路由字段并在透传前剥离，避免破坏工具的 additionalProperties: false 约束 */
function extractRoutingArgs(raw: unknown): {
  location?: unknown
  deviceId?: unknown
  cleaned: unknown
} {
  if (!isObject(raw)) return { cleaned: raw }
  if (!('location' in raw) && !('deviceId' in raw)) return { cleaned: raw }
  const { location, deviceId, ...rest } = raw
  return {
    ...(location !== undefined ? { location } : {}),
    ...(deviceId !== undefined ? { deviceId } : {}),
    cleaned: rest,
  }
}

/** 对发往 controller 的调用在设备侧前置校验 appAllowlist，防止旧控制端绕过白名单 */
function checkControllerAppAllowlist(
  tool: string,
  args: unknown,
  allowlist: ComputerAppAllowlist | undefined,
): ClientToolCallResponse | null {
  if (allowlist === undefined || tool === 'list_apps') return null
  if (!isObject(args)) return null
  const apps: string[] = []
  if (tool === 'run_actions' && Array.isArray(args.actions)) {
    for (const step of args.actions) {
      if (isObject(step) && isObject(step.arguments) && typeof step.arguments.app === 'string') {
        apps.push(step.arguments.app.trim())
      }
    }
  } else if (typeof args.app === 'string') {
    apps.push(args.app.trim())
  }
  for (const app of apps) {
    if (!app) continue
    if (!isAppAllowed({ requested: app }, allowlist)) {
      const error = new AppNotAllowedError(app, allowlist)
      return {
        success: false,
        contentItems: [
          { type: 'inputText', text: `[litch:blocked] ${error.message}` },
          { type: 'inputText', text: JSON.stringify({ error: error.detail }) },
        ],
      }
    }
  }
  return null
}

export class ComputerUseRouter {
  private readonly runtime: DeviceComputerUseRuntime | null
  private readonly grants = new Map<string, string | null>()
  private readonly pins = new Map<string, PinnedTurn>()
  private readonly policies = new Map<string, ComputerUseTargetBinding>()
  private readonly ended = new Set<string>()

  constructor(runtime: DeviceComputerUseRuntime | null) {
    this.runtime = runtime
  }

  authorize(scope: ComputerUseScope, localEpoch: string | null): void {
    this.grants.set(keyOf(scope), localEpoch)
  }

  authorized(scope: ComputerUseScope): boolean {
    return !!this.runtime && this.grants.get(keyOf(scope)) === this.runtime.epoch
  }

  /** 由设备/会话权限策略为指定回合预设目标位置、deviceId 与 appAllowlist */
  setTurnPolicy(scope: ComputerUseScope, policy: ComputerUseTargetBinding | null): void {
    const key = keyOf(scope)
    if (policy === null) this.policies.delete(key)
    else this.policies.set(key, policy)
  }

  route(
    scope: ComputerUseScope,
    params: ClientToolCallParams,
    context: ComputerUseRouteContext,
  ): Promise<ClientToolCallResponse> | null {
    if (params.namespace !== 'litch_computer') return null
    const key = keyOf(scope)
    const {
      location: rawLocation,
      deviceId: rawDeviceId,
      cleaned,
    } = extractRoutingArgs(params.arguments)
    const policy = context.policy ?? this.policies.get(key) ?? null
    const existingPin = this.pins.get(key)

    // 只有管理员实际发起的回合可沿用控制端；无人值守唤醒和旁观连接不继承桌面权限。
    if (!policy && !context.negotiated && !this.grants.has(key))
      return Promise.resolve(
        clientToolFailure('forbidden', 'Computer Use requires an authorized turn.'),
      )

    const hasExplicitRouting =
      rawLocation !== undefined ||
      rawDeviceId !== undefined ||
      policy !== null ||
      existingPin !== undefined ||
      context.defaultLocation === 'sessionDevice'

    // 未声明双端路由、无回合策略且未指定 location 时保持完全向后兼容，交给原控制端路径
    if (!hasExplicitRouting) return null

    if (this.ended.has(turnEndKey(scope.harness, scope.turnId))) {
      return Promise.resolve(clientToolFailure('failed', 'This Computer Use turn has ended.'))
    }
    if (rawLocation !== undefined && !isLocation(rawLocation)) {
      return Promise.resolve(
        clientToolFailure(
          'invalid',
          `Invalid Computer Use location "${String(rawLocation)}". Must be "sessionDevice" or "controller".`,
        ),
      )
    }
    if (rawDeviceId !== undefined && (typeof rawDeviceId !== 'string' || !rawDeviceId.trim())) {
      return Promise.resolve(
        clientToolFailure('invalid', 'Computer Use deviceId must be a non-empty string.'),
      )
    }

    const argLocation = rawLocation as ComputerUseLocation | undefined
    const argDeviceId = typeof rawDeviceId === 'string' ? rawDeviceId.trim() : undefined

    // 可信回合策略不可被模型参数覆盖
    if (policy && argLocation !== undefined && argLocation !== policy.location) {
      return Promise.resolve(
        clientToolFailure(
          'forbidden',
          `Requested location "${argLocation}" conflicts with bound turn policy "${policy.location}". Cross-end switching is prohibited.`,
        ),
      )
    }
    if (policy?.deviceId && argDeviceId !== undefined && argDeviceId !== policy.deviceId) {
      return Promise.resolve(
        clientToolFailure(
          'forbidden',
          `Requested deviceId "${argDeviceId}" conflicts with bound turn policy "${policy.deviceId}".`,
        ),
      )
    }

    const desiredLocation: ComputerUseLocation =
      existingPin?.location ??
      policy?.location ??
      argLocation ??
      context.defaultLocation ??
      'controller'
    const desiredDeviceId = existingPin?.deviceId ?? policy?.deviceId ?? argDeviceId
    const appAllowlist = existingPin?.appAllowlist ?? policy?.appAllowlist

    // 同一回合内严禁切换执行端或更换 deviceId
    if (existingPin) {
      if (argLocation !== undefined && argLocation !== existingPin.location) {
        return Promise.resolve(
          clientToolFailure(
            'forbidden',
            `Cannot switch Computer Use from "${existingPin.location}" to "${argLocation}" within the same turn.`,
          ),
        )
      }
      if (argDeviceId !== undefined && argDeviceId !== existingPin.deviceId) {
        return Promise.resolve(
          clientToolFailure(
            'forbidden',
            `Cannot switch Computer Use from device "${existingPin.deviceId}" to "${argDeviceId}" within the same turn.`,
          ),
        )
      }
    }

    if (desiredLocation === 'sessionDevice' && !policy && !context.negotiated)
      return Promise.resolve(
        clientToolFailure(
          'forbidden',
          'This turn was not authorized for session device Computer Use.',
        ),
      )
    if (appAllowlist !== undefined && params.tool === 'list_apps')
      return Promise.resolve(
        clientToolFailure('blocked', 'Listing all apps is not permitted under an app allowlist.'),
      )
    return this.dispatch(
      key,
      scope,
      { ...params, arguments: cleaned },
      desiredLocation,
      desiredDeviceId,
      appAllowlist,
      existingPin,
      context,
    )
  }

  private async dispatch(
    key: string,
    scope: ComputerUseScope,
    params: ClientToolCallParams,
    location: ComputerUseLocation,
    desiredDeviceId: string | undefined,
    appAllowlist: ComputerAppAllowlist | undefined,
    existingPin: PinnedTurn | undefined,
    context: ComputerUseRouteContext,
  ): Promise<ClientToolCallResponse> {
    if (context.signal.aborted) {
      return clientToolFailure('failed', 'The Computer Use call was cancelled.')
    }

    if (location === 'sessionDevice') {
      const runtime = this.runtime
      if (!runtime) {
        return clientToolFailure(
          'disabled',
          'Session device Computer Use runtime is not enabled on this device. It will not fall back to the controller.',
        )
      }
      const status = runtime.status
      if (desiredDeviceId !== undefined && desiredDeviceId !== status.deviceId) {
        return clientToolFailure(
          'invalid',
          `Target sessionDevice "${desiredDeviceId}" does not match this device "${status.deviceId}". Computer Use will not fall back to another device.`,
        )
      }
      if (existingPin) {
        // 助手断线重连后代次变化：严禁静默继续或切向控制端
        if (runtime.epoch !== existingPin.epoch) {
          return clientToolFailure(
            'failed',
            `Session device "${status.deviceId}" Computer Use helper disconnected or reconnected during this turn. Start a new turn; Computer Use will not fall back to the controller.`,
          )
        }
      } else {
        if (status.enabled) {
          this.pins.set(key, {
            location: 'sessionDevice',
            deviceId: status.deviceId,
            controller: null,
            controllerId: null,
            epoch: runtime.epoch,
            ...(appAllowlist !== undefined ? { appAllowlist } : {}),
          })
        }
      }
      // 无论状态是否 ready，直接由 sessionDevice 返回明确错误（disabled/locked/permission/disconnected），绝不降级到 controller
      return runtime.call(scope, params, {
        signal: context.signal,
        ...(appAllowlist !== undefined ? { appAllowlist } : {}),
      })
    }

    // location === 'controller'：只允许已绑定且在线的目标控制端执行，绝不静默降级到 sessionDevice
    const controller = existingPin ? existingPin.controller : context.controller
    if (!controller || !controller.ready()) {
      return clientToolFailure(
        'noExecutor',
        existingPin
          ? `The bound controller "${existingPin.deviceId}" disconnected during this turn. Computer Use will not silently fall back to sessionDevice.`
          : 'No authorized controller desktop is online to execute Computer Use. Computer Use will not silently fall back to sessionDevice.',
      )
    }
    if (existingPin && controller.id !== existingPin.controllerId) {
      return clientToolFailure(
        'failed',
        `The original controller connection changed during this turn. Computer Use will not switch to another controller or sessionDevice.`,
      )
    }
    if (desiredDeviceId !== undefined && controller.deviceId !== desiredDeviceId) {
      return clientToolFailure(
        'invalid',
        `Connected controller "${controller.deviceId}" does not match requested deviceId "${desiredDeviceId}". Computer Use will not fall back to sessionDevice.`,
      )
    }

    if (!existingPin) {
      this.pins.set(key, {
        location: 'controller',
        deviceId: controller.deviceId,
        controller,
        controllerId: controller.id,
        epoch: null,
        ...(appAllowlist !== undefined ? { appAllowlist } : {}),
      })
    }

    const blocked = checkControllerAppAllowlist(params.tool, params.arguments, appAllowlist)
    if (blocked) return blocked

    try {
      return await controller.call(params, context.signal)
    } catch (error) {
      return clientToolFailure(
        'failed',
        `Controller "${controller.deviceId}" Computer Use failed: ${error instanceof Error ? error.message : String(error)}. It will not fall back to sessionDevice.`,
      )
    }
  }

  endTurn(harness: string, turnId: string): void {
    this.ended.add(turnEndKey(harness, turnId))
    if (this.ended.size > 16_384) {
      const oldest = this.ended.values().next().value
      if (oldest !== undefined) this.ended.delete(oldest)
    }
    this.runtime?.endTurn(harness, turnId)
    this.clear((h, _thread, turn) => h === harness && turn === turnId)
  }

  endSession(harness: string, threadId: string): void {
    this.runtime?.endSession(harness, threadId)
    this.clear((h, thread) => h === harness && thread === threadId)
  }

  private clear(match: (harness: string, threadId: string, turnId: string) => boolean): void {
    for (const key of this.grants.keys()) {
      const [h, thread, turn] = JSON.parse(key) as [string, string, string]
      if (match(h, thread, turn)) this.grants.delete(key)
    }
    for (const key of [...this.pins.keys()]) {
      const [h, thread, turn] = JSON.parse(key) as [string, string, string]
      if (match(h, thread, turn)) this.pins.delete(key)
    }
    for (const key of [...this.policies.keys()]) {
      const [h, thread, turn] = JSON.parse(key) as [string, string, string]
      if (match(h, thread, turn)) this.policies.delete(key)
    }
  }
}
