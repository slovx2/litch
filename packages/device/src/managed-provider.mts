import { ProtocolError } from '../../shared/src/protocol-contract.mjs'
import type { ManagedHarness } from './control.mjs'
import { isObject } from './wire.mjs'

/** 主控只下发可选 ID；不会把凭证交给聚合面。普通上游没有这个字段。 */
export function managedCodexInput(
  provider: ManagedHarness['provider'],
  method: string,
  params: Record<string, unknown>,
  previous?: unknown,
) {
  if (!provider?.id || !provider.models) return params
  if (['config/value/write', 'config/batchWrite', 'config/mcpServer/reload'].includes(method))
    throw new ProtocolError(-32600, '请在宿主中修改托管服务商配置')
  if (method === 'thread/list') return { ...params, modelProviders: [] }
  if (
    ![
      'thread/start',
      'thread/fork',
      'thread/resume',
      'thread/settings/update',
      'turn/start',
      'turn/settings/update',
    ].includes(method)
  )
    return params
  const config = isObject(params.config) ? params.config : {}
  const mode = isObject(params.collaborationMode) ? params.collaborationMode : {}
  const settings = isObject(mode.settings) ? mode.settings : {}
  for (const id of [params.model, config.model, settings.model])
    if (id != null && (typeof id !== 'string' || !provider.models.includes(id)))
      throw new ProtocolError(-32602, '所选模型不在当前服务商目录中')
  const chosen = params.model ?? settings.model ?? config.model
  let model = typeof chosen === 'string' ? chosen : undefined
  if (!model && (method === 'thread/resume' || method === 'thread/fork')) {
    if (typeof previous === 'string' && provider.models.includes(previous)) model = previous
  }
  if (method === 'thread/start' || method === 'thread/resume' || method === 'thread/fork')
    model ??= provider.defaultModel
  const efforts = model ? provider.efforts?.[model] : undefined
  if (Array.isArray(efforts)) {
    for (const effort of [
      params.effort,
      params.reasoningEffort,
      settings.reasoning_effort,
      config.model_reasoning_effort,
    ])
      if (effort != null && (typeof effort !== 'string' || !efforts.includes(effort)))
        throw new ProtocolError(-32602, '所选推理强度不适用于当前模型')
  }
  if (
    Object.keys(config).some((key) =>
      /^(model_provider(s)?|model_catalog_json|shell_environment_policy|mcp_servers)(\.|$)/.test(
        key,
      ),
    )
  )
    throw new ProtocolError(-32602, '不允许覆盖托管服务商配置')
  if (method === 'thread/start' || method === 'thread/fork' || method === 'thread/resume')
    return {
      ...params,
      modelProvider: provider.id,
      model,
    }
  return params
}

/** 原生 thread/read 不加载会话，能读出当前或最近持久化的选择；读取失败不能当成模型失效。 */
export async function originalModel(
  params: Record<string, unknown>,
  readThread: (threadId: string) => Promise<unknown>,
) {
  if (
    typeof params.threadId !== 'string' ||
    params.model != null ||
    (isObject(params.config) && params.config.model != null)
  )
    return
  const result = await readThread(params.threadId)
  if (!isObject(result) || !isObject(result.thread) || result.thread.id !== params.threadId)
    throw new ProtocolError(-32603, '无法核对原会话模型')
  return result.thread.model
}
