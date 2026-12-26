/** 仅限本地主控套接字。不得加入设备、引擎或工具的方法注册表。 */
export const MANAGED_PROVIDER = {
  capabilities: 'managedProvider.capabilities',
  status: 'managedProvider.status',
  configure: 'managedProvider.configure',
  activate: 'managedProvider.activate',
  rotate: 'managedProvider.rotate',
  deactivate: 'managedProvider.deactivate',
} as const

export type ManagedHarnessId = 'codex' | 'workbuddy'
export interface ManagedWorkBuddyModel {
  id: string
  name: string
  api: 'responses' | 'chat'
  supportsToolCall: boolean
  supportsReasoning: boolean
  maxInputTokens: number
  maxOutputTokens: number
}

interface ProviderBase {
  providerId: string
  catalogVersion: string
  baseUrl: string
  credential: string
  defaultModel: string
}
export type ManagedProvider = ProviderBase &
  (
    | {
        harness: 'codex'
        catalog: { models: Array<{ slug: string; [key: string]: unknown }>; [key: string]: unknown }
      }
    | { harness: 'workbuddy'; models: ManagedWorkBuddyModel[] }
  )
export type ManagedWorkBuddy = Extract<ManagedProvider, { harness: 'workbuddy' }>
export interface ManagedProviderStatus {
  harness: ManagedHarnessId
  active: boolean
  revision: number
  providerId: string
  catalogVersion: string
  state: string
}
export interface ManagedProviderCapabilities {
  version: 1
  harnesses: ManagedHarnessId[]
  methods: (typeof MANAGED_PROVIDER)[keyof typeof MANAGED_PROVIDER][]
}
export interface ManagedProviderBootstrap {
  token: string
  /** 在任何探测之前激活。 */
  providers?: ManagedProvider[]
}
type Change = { harness: ManagedHarnessId; expectedRevision: number }
export type ManagedProviderRequest = { id: number; token: string } & (
  | { method: typeof MANAGED_PROVIDER.capabilities; params: Record<string, never> }
  | { method: typeof MANAGED_PROVIDER.status; params: { harness: ManagedHarnessId } }
  | {
      method: typeof MANAGED_PROVIDER.configure
      params: Change & ManagedProvider & { activate?: boolean }
    }
  | { method: typeof MANAGED_PROVIDER.rotate; params: Change & { credential: string } }
  | {
      method: typeof MANAGED_PROVIDER.activate | typeof MANAGED_PROVIDER.deactivate
      params: Change
    }
)
