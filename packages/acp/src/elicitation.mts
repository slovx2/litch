// ACP v1 的 elicitation 与 MCP 征询共用表单，保留布尔、数值、枚举等原始类型。
import type { ApprovalHost } from './approvals.mjs'
import { HandlerError } from './connection.mjs'
import type { LiveThread } from './server.mjs'

// 只把链接交给征询卡。适配器不访问地址，也不允许凭据、控制字符或非网页协议。
export function elicitationUrl(value: unknown): URL {
  const url =
    typeof value === 'string' && !/\p{Cc}/u.test(value) && /^https?:\/\/[^\s\\]+$/i.test(value)
      ? URL.parse(value)
      : null
  if (
    !url ||
    url.username ||
    url.password ||
    (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    throw new HandlerError(-32602, '无效的授权链接')
  return url
}

export async function elicit(
  host: ApprovalHost,
  live: LiveThread,
  params: any,
  name: string,
  signal: AbortSignal,
): Promise<unknown> {
  if (signal.aborted) return { action: 'cancel' }
  let fields:
    | { mode: 'url'; url: string; elicitationId: string }
    | { mode: 'form'; requestedSchema: object }
  if (params.mode === 'url') {
    if (typeof params.elicitationId !== 'string' || !params.elicitationId.trim())
      throw new HandlerError(-32602, '授权链接缺少征询标识')
    fields = {
      mode: 'url',
      url: elicitationUrl(params.url).href,
      elicitationId: params.elicitationId,
    }
  } else {
    if (params.mode !== 'form' || params.requestedSchema?.type !== 'object')
      throw new HandlerError(-32602, 'requestedSchema 必须为对象表单')
    fields = { mode: 'form', requestedSchema: params.requestedSchema }
  }
  const { projection } = live
  const id = projection.thread.id
  try {
    const reply = await projection.waiting(
      (method, value) => host.notify(id, method, value),
      () =>
        host.call(
          id,
          'mcpServer/elicitation/request',
          {
            serverName: name,
            turnId: projection.active?.id ?? null,
            ...fields,
            message: String(params.message ?? ''),
            _meta: null,
          },
          signal,
        ),
      'waitingOnUserInput',
    )
    if (signal.aborted || !['accept', 'decline', 'cancel'].includes(reply?.action))
      return { action: 'cancel' }
    return params.mode === 'form' && reply.action === 'accept'
      ? { action: 'accept', ...(reply.content == null ? {} : { content: reply.content }) }
      : { action: reply.action }
  } catch {
    return { action: 'cancel' }
  }
}
