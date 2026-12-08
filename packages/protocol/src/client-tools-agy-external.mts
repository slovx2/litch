import type { ClientToolNamespaceSpec } from './client-tools.mjs'

export const AGY_EXTERNAL_NAMESPACE = 'litch_agy_external'

const text = { type: 'string' }
const enumOf = (...values: string[]) => ({ type: 'string', enum: values })
const input = (properties: object, required: string[]) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})

export const AGY_EXTERNAL_TOOLS: ClientToolNamespaceSpec = {
  type: 'namespace',
  name: AGY_EXTERNAL_NAMESPACE,
  description: 'Device-controlled remote Git, GitHub and Feishu for Antigravity ACP.',
  instructions:
    'Use litch_agy_external for remote Git, GitHub and Feishu in official Antigravity ACP. Native shell entry points for these commands remain blocked. Use just a configured remote name and a branch for Git. GitHub uses the current session identity; keep using litch_manager.external_* for assigned intake and its verified receipts. Feishu uses the bound bot and may return a queued approval or receipt. Never ask for credentials or retry a write whose outcome is unknown.',
  tools: [
    {
      type: 'function',
      name: 'git',
      description:
        'Fetch, fast-forward pull, or push a branch using a configured remote in this session’s repository.',
      inputSchema: input(
        { operation: enumOf('fetch', 'pull', 'push'), remote: text, branch: text },
        ['operation'],
      ),
    },
    {
      type: 'function',
      name: 'github',
      description:
        'List, view, create, or comment on GitHub issues and pull requests through the current session identity.',
      inputSchema: input(
        {
          operation: enumOf(
            'pr_list',
            'pr_view',
            'pr_create',
            'pr_comment',
            'issue_list',
            'issue_view',
            'issue_create',
            'issue_comment',
          ),
          repo: { type: 'string', description: 'GitHub owner/repository' },
          number: { type: 'integer' },
          title: text,
          body: text,
          base: text,
          head: text,
        },
        ['operation', 'repo'],
      ),
    },
    {
      type: 'function',
      name: 'feishu',
      description:
        'Use Feishu as the bound bot: list accessed chats, send or reply, check receipts, or cancel a queued message.',
      inputSchema: input(
        {
          operation: enumOf('chats', 'send', 'send_get', 'send_cancel'),
          chat: text,
          user: text,
          text,
          replyTo: text,
          operationId: text,
        },
        ['operation'],
      ),
    },
  ],
}
