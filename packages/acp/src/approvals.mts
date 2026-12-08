// session/request_permission 转成 Codex 的审批请求；MCP 工具走工具审批，客户端的决定换回 agent 给的选项。
//
// 普通决定按 agent 给的选项映射；只有用户另行确认才发送会由 agent 记住的决定。
// agy 的文件审批单独在 Litch 内记“本会话允许”，每次仍向 agent 选择一次性允许。
import { resolve } from 'node:path'
import { ACP_MCP_APPROVAL_DECISIONS } from '../../protocol/src/timed-approvals.mjs'
import type { LiveThread } from './server.mjs'
import { agyMcpCall } from './tools.mjs'

const CANCELLED = { outcome: { outcome: 'cancelled' } }

/** agy 原生 Auto 保留终端沙箱，但仍可能发出审批。 */
export const AGY_AUTO_MODE = 'auto'

const FILE_KINDS = new Set(['edit', 'delete', 'move'])

/** agy 会把标题里的路径写成相对于会话目录的形式。只改卡片显示，不改工具参数。 */
function agyFileTitle(call: any, cwd: string, title: string | null): string | null {
  const label = /^(\[.*?\] )?(File|改) (.+)$/.exec(title ?? '')
  const paths = new Set<string>()
  const items = [
    ...(Array.isArray(call?.locations) ? call.locations : []),
    ...(Array.isArray(call?.content)
      ? call.content.filter((item: any) => item?.type === 'diff')
      : []),
  ]
  for (const item of items)
    if (typeof item?.path === 'string' && item.path) paths.add(resolve(cwd, item.path))
  if (!paths.size && label?.[3]) paths.add(resolve(cwd, label[3]))
  if (!paths.size) return title
  return `${label?.[1] ?? ''}${label?.[2] ?? 'File'} ${[...paths].join(', ')}`
}

export function allowOnce(options: unknown): string | null {
  if (!Array.isArray(options)) return null
  return (
    options.find(
      (entry) =>
        entry?.kind === 'allow_once' &&
        typeof entry.optionId === 'string' &&
        entry.optionId.length > 0,
    )?.optionId ?? null
  )
}

interface McpToolRef {
  server: string
  tool: string
}

/** 只做显示分类。单下划线拼接的名字不能确定服务边界，显示全名且不给服务级限时授权。 */
export function reportedMcpTool(call: any, agy: boolean): McpToolRef | null {
  // agy 1.5.26 起的 call_mcp_tool 报 execute，服务名和工具名在 rawInput 里
  const lazy = agy ? agyMcpCall(call) : null
  if (lazy) return { server: lazy.server, tool: lazy.tool }
  if (call?.kind != null && call.kind !== 'other') return null
  const title = typeof call?.title === 'string' ? call.title : ''
  const named = /^([\w.-]+) \(([\w.-]+) MCP Server\)$/.exec(title)
  if (named?.[1] && named[2]) return { server: named[2], tool: named[1] }
  const separated = /^(?:Run )?mcp__([\w.-]+?)__([\w.-]+)$/.exec(title)
  if (separated?.[1] && separated[2]) return { server: separated[1], tool: separated[2] }
  const flattened = (agy ? /^(?:Run )?(mcp_[\w.-]+_[\w.-]+)$/ : /^(mcp_[\w.-]+_[\w.-]+)$/).exec(
    title,
  )
  return flattened?.[1] ? { server: '', tool: flattened[1] } : null
}

export interface ApprovalHost {
  notify(threadId: string, method: string, params: any): void
  call(threadId: string, method: string, params: any, signal?: AbortSignal): Promise<any>
  interrupt(threadId: string): Promise<void>
}

export async function requestPermission(
  host: ApprovalHost,
  live: LiveThread,
  params: any,
  signal: AbortSignal,
  mcp: McpToolRef | null = null,
): Promise<unknown> {
  const { projection } = live
  const threadId = projection.thread.id
  const notify = (method: string, value: any) => host.notify(threadId, method, value)
  const options: any[] = Array.isArray(params?.options) ? params.options : []
  if (signal.aborted) return CANCELLED
  const agy = projection.server === 'agy'
  const fileKind = params?.toolCall?.kind
  const fileScope =
    agy && typeof fileKind === 'string' && FILE_KINDS.has(fileKind) ? fileKind : null
  const once = allowOnce(options)
  const selected = (optionId: string) => ({ outcome: { outcome: 'selected', optionId } })
  const validTool =
    typeof params?.toolCall?.toolCallId === 'string' && params.toolCall.toolCallId.length > 0
  if (agy && live.agyFullAccess) {
    // 只选择协议给出的单次允许；不能用持久授权替代，也不能让无人值守挂在卡片上。
    return validTool && once !== null ? selected(once) : CANCELLED
  }
  if (validTool && once !== null && fileScope && live.agyFileApprovals?.has(fileScope))
    return selected(once)
  const state = projection.active ? projection.ensureTool(params?.toolCall, notify) : undefined
  // 没有活动回合且没有本会话的免审授权，不能替用户批准回合外请求。
  if (!state) return CANCELLED
  const option = (...kinds: string[]) =>
    kinds.flatMap((kind) =>
      options.filter(
        (entry) =>
          entry?.kind === kind && typeof entry.optionId === 'string' && entry.optionId.length > 0,
      ),
    )[0]
  const decisions = [
    ...(option('allow_once') ? ['accept'] : []),
    ...(option('allow_always') ? ['acceptForSession'] : []),
    ...(option('reject_once', 'reject_always') ? ['decline'] : []),
    'cancel',
  ]
  const { item } = state
  const fileChange = item.type === 'fileChange'
  const tool = fileChange || item.type === 'commandExecution' ? null : mcp
  const title = typeof params.toolCall?.title === 'string' ? params.toolCall.title : null
  const reason =
    agy && fileChange ? agyFileTitle(params.toolCall, projection.thread.cwd, title) : title
  let decision: unknown
  try {
    const reply = await projection.waiting(notify, () =>
      host.call(
        threadId,
        tool
          ? 'mcpServer/elicitation/request'
          : fileChange
            ? 'item/fileChange/requestApproval'
            : 'item/commandExecution/requestApproval',
        tool
          ? {
              serverName: tool.server,
              mode: 'form',
              _meta: {
                codex_approval_kind: 'mcp_tool_call',
                tool_title: tool.tool,
                persist: decisions.includes('acceptForSession') ? 'session' : null,
                [ACP_MCP_APPROVAL_DECISIONS]: decisions,
              },
              message: '',
              requestedSchema: { type: 'object', properties: {} },
            }
          : fileChange
            ? { itemId: item.id, startedAtMs: Date.now(), reason, grantRoot: null }
            : {
                itemId: item.id,
                startedAtMs: Date.now(),
                approvalId: item.id,
                reason,
                // 不是命令的工具（读文件、联网等）也走命令审批，命令一栏是 agent 给的标题
                command:
                  item.type === 'commandExecution'
                    ? item.command
                    : String(reason ?? item.tool ?? ''),
                cwd: item.cwd ?? projection.thread.cwd,
                commandActions: [],
                additionalPermissions: null,
                proposedExecpolicyAmendment: null,
                proposedNetworkPolicyAmendments: null,
                availableDecisions: decisions,
              },
        signal,
      ),
    )
    decision = tool
      ? reply?.action === 'accept'
        ? reply._meta?.persist === 'session'
          ? 'acceptForSession'
          : 'accept'
        : reply?.action
      : reply?.decision
  } catch {
    // 没有可应答的客户端、请求被撤回、回合停了：都当取消，命令不跑
    projection.decline(params.toolCall.toolCallId)
    return CANCELLED
  }
  if (tool && !decisions.includes(String(decision))) decision = undefined
  // 没有声明过的对象决定也不接受，避免把带说明的拒绝误当成放行。
  // 文件的“本会话允许”由 Litch 按操作类型记在当前会话；上游仍只收到单次允许。
  if (
    validTool &&
    decision === 'acceptForSession' &&
    fileChange &&
    fileScope &&
    once !== null &&
    !signal.aborted
  ) {
    ;(live.agyFileApprovals ??= new Set()).add(fileScope)
    return selected(once)
  }
  const allowed = decision === 'accept'
  let chosen =
    decision === 'acceptForSession'
      ? option('allow_always', 'allow_once')
      : allowed
        ? option('allow_once')
        : decision === 'decline'
          ? option('reject_once', 'reject_always')
          : undefined
  // ACP 的 always 是“记住选择”，没有限定为当前会话。标准按钮只有 acceptForSession，
  // 不能把这个较窄的同意直接扩大为 agent 的持久策略；明确确认实际选项后才发送。
  if (chosen && ['allow_always', 'reject_always'].includes(chosen.kind)) {
    try {
      const reply = await projection.waiting(
        notify,
        () =>
          host.call(
            threadId,
            'mcpServer/elicitation/request',
            {
              serverName: projection.server,
              turnId: projection.active?.id ?? null,
              mode: 'form',
              _meta: null,
              message: `ACP agent 将记住“${chosen.name ?? chosen.optionId}”。其作用范围由 agent 决定，可能超出当前会话。`,
              requestedSchema: {
                type: 'object',
                properties: {
                  confirm: { type: 'boolean', title: '允许 agent 记住此选择', default: false },
                },
                required: ['confirm'],
              },
            },
            signal,
          ),
        'waitingOnUserInput',
      )
      if (reply?.action !== 'accept' || reply.content?.confirm !== true) chosen = undefined
    } catch {
      chosen = undefined
    }
  }
  if (!chosen || !String(chosen.kind).startsWith('allow'))
    projection.decline(params.toolCall.toolCallId)
  if (!chosen) {
    if (decision === 'cancel') void host.interrupt(threadId).catch(() => {})
    return CANCELLED
  }
  return { outcome: { outcome: 'selected', optionId: chosen.optionId } }
}
