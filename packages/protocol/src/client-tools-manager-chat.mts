// 经理对话工具只声明格式；编号、消息来源与目标归属由设备校验。
import type { ClientToolFunctionSpec } from './client-tools.mjs'
import type {
  ManagerChatMessageStatus,
  ManagerChatTarget,
  ManagerChatTargetId,
} from './manager-issue-chat.mjs'
import type { ManagerChatMessageId, ManagerIssueNumber } from './manager-issue-v2.mjs'

export const MANAGER_CHAT_TOOL = {
  chatDistill: 'chat_distill',
  chatSkip: 'chat_skip',
  chatMessages: 'chat_messages',
} as const

export const MANAGER_CHAT_TEXT_MAX = 8_000
export const MANAGER_CHAT_DISTILL_MAX = 2_000
export const MANAGER_CHAT_LIST_MAX = 30
export const MANAGER_CHAT_LIST_EXCERPT_MAX = 300
const FALLBACK_MESSAGES_MAX = 10
const FALLBACK_EXCERPT_MAX = 80

export const isManagerChatMessageId = (value: unknown): value is ManagerChatMessageId =>
  typeof value === 'string' && /^U-[1-9][0-9]*$/.test(value)

export interface ManagerChatToolArguments {
  chat_distill: {
    target: ManagerChatTargetId
    text: string
    messages?: ManagerChatMessageId[]
    why?: string
  }
  chat_skip: { messages: ManagerChatMessageId[]; reason: string }
  chat_messages: { status?: 'pending' | 'all'; limit?: number }
}

export interface ManagerChatListedMessage {
  id: ManagerChatMessageId
  /** Unix 秒。 */
  at: number
  excerpt: string
  status: ManagerChatMessageStatus
  targets: ManagerChatTarget[]
}

export interface ManagerChatToolResults {
  chat_distill: { target: ManagerChatTarget; messages: ManagerChatMessageId[]; note?: string }
  chat_skip: { skipped: ManagerChatMessageId[] }
  chat_messages: { messages: ManagerChatListedMessage[] }
}

export interface ManagerChatPendingSummary {
  count: number
  /** 最早未处理的消息时间（Unix 秒）；没有未处理的消息时为 null。 */
  oldestAt: number | null
}

const text = (description: string) => ({ type: 'string', description })
const messageIds = {
  type: 'array',
  items: text('User message number U-n, such as U-31.'),
  minItems: 1,
  uniqueItems: true,
}
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})

export const MANAGER_CHAT_TOOLS: readonly ClientToolFunctionSpec[] = [
  {
    type: 'function',
    name: MANAGER_CHAT_TOOL.chatDistill,
    description:
      "Record what the user said in this conversation into an issue's timeline or an item's discussion. Write in the user's own words where possible; light trimming, rewording and splitting are fine. messages defaults to the user messages of the current turn. Litch shows it as the user's words, marked as distilled by you and linked to the original message. It does not wake you.",
    inputSchema: object(
      {
        target: text(
          'An open issue (X-n) or a decision (D-n), For you request (R-n), report (P-n) or suggestion (S-<proposal id>) of this manager. An item can already be resolved. If it belongs to an issue, that issue must be open.',
        ),
        text: {
          ...text(`Plain text or simple Markdown, at most ${MANAGER_CHAT_DISTILL_MAX} characters.`),
          minLength: 1,
          maxLength: MANAGER_CHAT_DISTILL_MAX,
        },
        messages: messageIds,
        why: text('Optional reason for recording it here.'),
      },
      ['target', 'text'],
    ),
  },
  {
    type: 'function',
    name: MANAGER_CHAT_TOOL.chatSkip,
    description:
      'Mark user messages that need no record, with a short reason (small talk, answered in place, already captured). They can still be distilled later.',
    inputSchema: object(
      {
        messages: messageIds,
        reason: { ...text('Short reason these messages need no record.'), minLength: 1 },
      },
      ['messages', 'reason'],
    ),
  },
  {
    type: 'function',
    name: MANAGER_CHAT_TOOL.chatMessages,
    description: `List recent user messages in this manager conversation: number, time, first ${MANAGER_CHAT_LIST_EXCERPT_MAX} characters, status and destinations. Lists pending messages by default; returns at most ${MANAGER_CHAT_LIST_MAX}.`,
    inputSchema: object({
      status: { type: 'string', enum: ['pending', 'all'] },
      limit: { type: 'integer', minimum: 1, maximum: MANAGER_CHAT_LIST_MAX },
    }),
  },
]

export const managerChatErrorText = {
  invalidMessage: (id: string) =>
    `${id} is not a message the user typed in this manager conversation.`,
  issueEnded: (id: ManagerIssueNumber) =>
    `${id} is ended. Reopen it with issue_reopen or choose another issue.`,
  noTurnMessages: (pending: readonly Pick<ManagerChatListedMessage, 'id' | 'at' | 'excerpt'>[]) =>
    [
      'There are no messages the user typed in this turn. Pass messages explicitly with U-n numbers.',
      pending.length ? 'Recent pending messages:' : 'There are no pending user messages.',
      ...pending.slice(0, FALLBACK_MESSAGES_MAX).map(({ id, at, excerpt }) => {
        const time = new Date(at * 1_000).toISOString()
        const prefix = [...excerpt].slice(0, FALLBACK_EXCERPT_MAX).join('')
        return `- ${id} (${time}) ${JSON.stringify(prefix === excerpt ? prefix : `${prefix}…`)}`
      }),
    ].join('\n'),
} as const
