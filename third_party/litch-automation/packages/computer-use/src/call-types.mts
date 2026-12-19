import { automationRecovery } from '../../automation-contracts/src/recovery.mjs'
// 执行器内部的线格式；对外入口以 automation-contracts 的 ToolInvocation/ToolResult 为准。
export interface ClientToolInvocation {
  id: string
  callId: string
  threadId: string
  turnId: string
  namespace: string | null
  tool: string
  arguments: unknown
  sessionTitle?: string | null
  device: { id: string }
}
export type ClientToolAnswer = 'once' | 'session' | 'always' | 'decline'
export interface SelfApprovalCard {
  pairedOnly: true
  id: string
  nonce: string
  origin: string
  accounts: { ref: string }[]
  deviceId: string
}
export interface ClientToolAsk {
  kind: 'computerSelf'
  id: string
  nonce: string
  desktopId: string | null
}
export interface ClientToolContext {
  signal: AbortSignal
  ask(ask: ClientToolAsk): Promise<ClientToolAnswer | null>
  hold?(): () => void
  show?(ask: ClientToolAsk, answer?: (choice: ClientToolAnswer | null) => void): () => void
  /** 可信宿主按回合/上下文注入的应用白名单；未传时保持默认行为。 */
  readonly appAllowlist?: readonly string[]
}
export type ClientToolContentItem =
  | { type: 'inputText'; text: string }
  | { type: 'inputImage'; imageUrl: string }
export interface ClientToolCallResponse {
  success: boolean
  contentItems: ClientToolContentItem[]
}
export interface ClientToolExecutor {
  namespace: string
  call(call: ClientToolInvocation, context: ClientToolContext): Promise<ClientToolCallResponse>
  turnEnded?(scope: { deviceId: string; threadId: string; turnId: string }): Promise<void>
  phoneAnswer?(answer: unknown): void
}
export const CLIENT_TOOL_NAMESPACE = { computer: 'litch_computer' } as const
export function clientToolFailure(
  kind: string,
  message: string,
  error?: Record<string, unknown>,
): ClientToolCallResponse {
  return {
    success: false,
    contentItems: [
      { type: 'inputText', text: `[litch:${kind}] ${message}` },
      {
        type: 'inputText',
        text: JSON.stringify({
          ...(error ? { error } : {}),
          recovery: automationRecovery(kind, message),
        }),
      },
    ],
  }
}
