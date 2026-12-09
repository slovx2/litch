import type { DingTalkState, DingTalkUpdate } from '../../../protocol/src/dingtalk.mjs'
import type { ExternalSnapshot } from './external.mjs'

export type DingTalkView = ExternalSnapshot<DingTalkState>
export type DingTalkTopic = { kind: 'dingtalk'; deviceId: string }
export interface DingTalkCommands {
  'dingtalk.update': { params: { deviceId: string; update: DingTalkUpdate }; result: DingTalkState }
}
