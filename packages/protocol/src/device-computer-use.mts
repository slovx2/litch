// 工作机本地 Computer Use 运行时与双端路由扩展（扩展名 deviceComputerUse，定义在 protocol/extensions/device-computer-use.json）。
// 自包含类型定义，供设备进程与客户端共用，不引用 codex.mts。

export const DEVICE_COMPUTER_USE_EXTENSION = 'deviceComputerUse'
export const DEVICE_COMPUTER_USE_PREFIX = 'litch/deviceComputerUse/'
export const DEVICE_COMPUTER_USE_STATUS = `${DEVICE_COMPUTER_USE_PREFIX}status`
export const DEVICE_COMPUTER_USE_CHANGED = `${DEVICE_COMPUTER_USE_PREFIX}changed`

/** 显式目标执行位置：工作机本地图形会话 或 已授权控制端 */
export type ComputerUseLocation = 'sessionDevice' | 'controller'

export type DeviceComputerUseCondition =
  | 'disabled'
  | 'unsupported'
  | 'unavailable'
  | 'ready'
  | 'locked'
  | 'permission_denied'
  | 'disconnected'
  | 'error'

export interface DeviceComputerUseStatus {
  readonly enabled: boolean
  readonly condition: DeviceComputerUseCondition
  readonly deviceId: string
  readonly hostLabel: string
  readonly platform: string
}

export interface ComputerUseTargetBinding {
  readonly location: ComputerUseLocation
  readonly deviceId?: string
  readonly appAllowlist?: readonly string[]
}
