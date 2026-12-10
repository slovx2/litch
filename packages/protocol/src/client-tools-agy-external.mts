import type { ClientToolNamespaceSpec } from './client-tools.mjs'

export const AGY_EXTERNAL_NAMESPACE = 'litch_agy_external'

const text = { type: 'string' }
const enumOf = (...values: string[]) => ({ type: 'string', enum: values })
const argv = (description: string) => ({
  type: 'array',
  items: { type: 'string' },
  minItems: 1,
  description,
})
const directory = {
  type: 'string',
  description:
    'Optional working directory inside the session directory (absolute or relative to session cwd). Defaults to the session cwd.',
}
const input = (properties: object, required: string[]) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})

export const AGY_EXTERNAL_TOOLS: ClientToolNamespaceSpec = {
  type: 'namespace',
  name: AGY_EXTERNAL_NAMESPACE,
  description: 'Device-controlled Git, GitHub CLI and Feishu for Antigravity ACP.',
  instructions:
    'Use litch_agy_external for remote Git, GitHub CLI (gh) and Feishu in official Antigravity ACP. Native shell entry points for remote Git, gh and lark-cli remain blocked. Pass native argument arrays in argv (without the git or gh executable) and optional directory inside the session directory. Git enforces device safety options and restricts managed GitHub credentials to https://github.com remotes; local commands and local repositories do not receive tokens. GitHub uses the current session identity, blocks credential-printing or auth-mutating commands, and enforces inbox reply rules; keep using litch_manager.external_* for assigned intake and its verified receipts. Feishu uses the bound bot and may return a queued approval or receipt. Never ask for credentials or retry a write whose outcome is unknown.',
  tools: [
    {
      type: 'function',
      name: 'git',
      description:
        'Run a device-controlled Git command in the session directory or a subdirectory using an argv array (without the git executable).',
      inputSchema: input(
        {
          directory,
          argv: argv(
            'Git arguments including the subcommand, for example ["push", "origin", "--tags"] or ["tag", "v1.0.0"]. Do not include the git executable.',
          ),
        },
        ['argv'],
      ),
    },
    {
      type: 'function',
      name: 'github',
      description:
        'Run a device-controlled GitHub CLI (gh) command through the current session identity using an argv array (without the gh executable).',
      inputSchema: input(
        {
          directory,
          argv: argv(
            'GitHub CLI arguments including the subcommand, for example ["run", "list"] or ["pr", "view", "42"]. Do not include the gh executable.',
          ),
        },
        ['argv'],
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
