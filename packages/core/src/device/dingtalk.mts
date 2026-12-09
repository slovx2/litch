import {
  DINGTALK_CHANGED,
  DINGTALK_STATE,
  DINGTALK_UPDATE,
  type DingTalkRequests,
  type DingTalkState,
  isDingTalkUpdate,
} from '../../../protocol/src/dingtalk.mjs'
import { ChannelError } from '../channel/protocol.mjs'
import type { RpcRequestOptions } from '../connection/rpc.mjs'
import { ExternalRead, type ExternalReadHost } from './external-pages.mjs'

interface Host extends ExternalReadHost {
  supported(): boolean
  request<M extends keyof DingTalkRequests>(
    method: M,
    params: DingTalkRequests[M]['params'],
    options?: RpcRequestOptions,
  ): Promise<DingTalkRequests[M]['result']>
}

export function createDingTalkDevice(host: Host) {
  const read = new ExternalRead<DingTalkState>(
    host,
    host.supported,
    () => host.request(DINGTALK_STATE, {}),
    () => read.send(),
  )
  return {
    open: read.open.bind(read),
    connectionChanged() {
      read.connectionChanged()
      read.notify()
    },
    notification(method: string): boolean {
      if (method !== DINGTALK_CHANGED) return false
      read.notify()
      return true
    },
    async update(value: unknown): Promise<DingTalkState> {
      if (!host.online()) throw new ChannelError('offline', 'Device is offline')
      if (!host.supported()) throw new ChannelError('unsupported', 'DingTalk is unavailable')
      if (!isDingTalkUpdate(value)) throw new ChannelError('invalid', 'dingtalk_invalid_input')
      try {
        return await host.request(DINGTALK_UPDATE, value, { sensitive: true })
      } catch (error) {
        throw host.fail(error)
      } finally {
        read.notify()
      }
    },
  }
}

export type DingTalkDevice = ReturnType<typeof createDingTalkDevice>
