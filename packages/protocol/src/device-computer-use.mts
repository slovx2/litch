// 工作机本地 Computer Use 运行时与双端路由扩展（扩展名 deviceComputerUse，定义在 protocol/extensions/device-computer-use.json）。
// 自包含类型定义，供设备进程与客户端共用，不引用 codex.mts。

export const DEVICE_COMPUTER_USE_EXTENSION = 'deviceComputerUse'
export const DEVICE_COMPUTER_USE_PREFIX = 'litch/deviceComputerUse/'
export const DEVICE_COMPUTER_USE_STATUS = `${DEVICE_COMPUTER_USE_PREFIX}status`
export const DEVICE_COMPUTER_USE_CONFIGURE = `${DEVICE_COMPUTER_USE_PREFIX}configure`
export const DEVICE_COMPUTER_USE_OPEN_SETTINGS = `${DEVICE_COMPUTER_USE_PREFIX}openSettings`
export const DEVICE_COMPUTER_USE_RECHECK = `${DEVICE_COMPUTER_USE_PREFIX}recheck`
export const DEVICE_COMPUTER_USE_CHANGED = `${DEVICE_COMPUTER_USE_PREFIX}changed`

/** 显式目标执行位置：工作机本地图形会话 或 已授权控制端 */
export type ComputerUseLocation = 'sessionDevice' | 'controller'

export type DeviceComputerUseCondition =
  | 'disabled'
  | 'unsupported'
  | 'helper_missing'
  | 'permission_required'
  | 'unavailable'
  | 'ready'
  | 'locked'
  | 'permission_denied'
  | 'disconnected'
  | 'error'

export type DeviceComputerUsePane = 'accessibility' | 'screenRecording'
export type DeviceComputerUseDesktop =
  | 'interactive'
  | 'locked'
  | 'asleep'
  | 'unavailable'
  | 'unknown'
export interface DeviceComputerUseConfigureParams {
  readonly enabled: boolean
}
export interface DeviceComputerUseOpenSettingsParams {
  readonly pane: DeviceComputerUsePane
}
export interface DeviceComputerUseOpenSettingsResult {
  readonly opened: boolean
}
export interface DeviceComputerUsePermissions {
  readonly accessibility?: boolean
  readonly screenRecording?: boolean
  readonly captureStatus?: 'untested' | 'pending' | 'ready' | 'denied' | 'failed'
  readonly integrity?: 'low' | 'medium' | 'high' | 'system'
  readonly uacEnabled?: boolean
}
export interface DeviceComputerUseStatus {
  /** 仅旧设备可能不返回这些字段；缺失时不可推断为已授权。 */
  readonly supported?: boolean
  readonly helperPresent?: boolean
  readonly desktop?: DeviceComputerUseDesktop
  readonly permissions?: DeviceComputerUsePermissions
  /** 工作机运行时就绪后，各引擎还需满足自身工具开关与回合授权。 */
  readonly tools?: { readonly computer: boolean; readonly harnesses: Record<string, boolean> }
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
