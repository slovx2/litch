import { managerBoardHref, managerBoardTarget } from '../../protocol/src/manager-board-link.mjs'

const WRITES = new Set([
  'add',
  'update',
  'verify',
  'close',
  'reopen',
  'answer',
  'reply',
  'report',
  'post_reply',
  'relate',
  'issue_create',
  'issue_comment',
  'issue_update',
  'issue_follow',
  'status',
  'endorse',
  'dismiss',
])

/** 只装饰成功的工具回执；RPC、审计和重试仍使用原来的写入结果。 */
export function boardWriteReceipt(
  managerId: string,
  tool: string,
  args: unknown,
  result: unknown,
): unknown {
  if (!WRITES.has(tool) || !result || typeof result !== 'object') return result
  const value = result as {
    issue?: { id?: string }
    post?: { id?: string }
    object?: { id?: string }
    id?: string
    proposalId?: string
  }
  const id =
    tool === 'status'
      ? 'overview'
      : (value.issue?.id ??
        value.post?.id ??
        value.object?.id ??
        value.id ??
        (value.proposalId ? `S-${value.proposalId}` : undefined) ??
        (args as { id?: unknown } | null)?.id)
  if (typeof id !== 'string' || !managerBoardTarget(id)) return result
  return {
    ...result,
    boardReference: `[${id === 'overview' ? 'Board overview' : id}](${managerBoardHref(managerId, id)})`,
    replyHint: id.startsWith('I-')
      ? 'Saved to your internal notebook. For anything the user needs to see, publish it to a user-facing board entry.'
      : 'Saved to the board, where the user can open it. In chat, use the boardReference Markdown link and one or two key points; do not repeat the body.',
  }
}
