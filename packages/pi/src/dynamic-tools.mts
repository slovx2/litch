import { createHash } from 'node:crypto'
import { assistantInstructions, withoutSettingsComment } from '../../protocol/src/prompt-text.mjs'
import { ProtocolError, requiredString } from '../../shared/src/protocol-contract.mjs'

export interface ClientTool {
  name: string
  namespace: string | null
  /** 命名空间的说明，只挂在它的第一个工具上（见 toolDescription） */
  namespaceDescription?: string
  description: string
  inputSchema: Record<string, unknown>
}

/**
 * 交给模型的工具说明。Pi 没有“命名空间”这一层，命名空间的说明（比如 litch_machine 开头写的“你在哪台机器、
 * 控制端是哪台”）接在它第一个工具的说明前面，不然模型看不到
 */
export const toolDescription = (tool: ClientTool): string =>
  `[${tool.namespace ?? 'functions'}.${tool.name}] ${tool.namespaceDescription ? `${tool.namespaceDescription}\n\n` : ''}${tool.description ?? ''}`
/**
 * 命名空间带的 instructions（clientTools 扩展，protocol/extensions/client-tools.json）：挂上这个命名空间时
 * 要加进系统提示的一段话。Pi 经资源装载的 appendSystemPromptOverride 接在追加提示的最后
 * （用户自己的 APPEND_SYSTEM.md 之后，见 runtime.mts）。按出现的先后，同一段话只放一次；一段都没有是 null
 */
export function clientToolInstructions(raw: unknown[]): string | null {
  const assistant = assistantInstructions(raw)
  if (assistant) return assistant
  const sections: string[] = []
  const seen = new Set<string>()
  for (const value of raw) {
    const spec = value as any
    if (spec?.type !== 'namespace' || typeof spec.instructions !== 'string') continue
    // 经理设置注释只给设备自己重拼规则用，不交给模型
    const text = withoutSettingsComment(spec.instructions).trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    sections.push(`# Tool instructions: ${String(spec.name)}\n${text}`)
  }
  return sections.length ? sections.join('\n\n') : null
}
export function clientTools(raw: unknown[]): Array<ClientTool & { piName: string }> {
  const tools: ClientTool[] = []
  for (const value of raw) {
    const spec = value as any
    if (spec?.type === 'function') tools.push({ ...spec, namespace: null })
    else if (spec?.type === 'namespace' && Array.isArray(spec.tools)) {
      const namespace = requiredString(spec.name, 'namespace.name')
      const about = typeof spec.description === 'string' ? spec.description.trim() : ''
      spec.tools.forEach((tool: any, index: number) => {
        if (tool.type !== 'function') throw new ProtocolError(-32602, 'namespace 中必须是 function')
        tools.push({
          ...tool,
          namespace,
          ...(index === 0 && about ? { namespaceDescription: about } : {}),
        })
      })
    } else throw new ProtocolError(-32602, '动态工具必须是 function 或 namespace')
  }
  const names = new Set<string>()
  return tools.map((tool) => {
    requiredString(tool.name, 'tool.name')
    if (!tool.inputSchema || typeof tool.inputSchema !== 'object')
      throw new ProtocolError(-32602, '动态工具缺少 inputSchema')
    const piName = `client_${createHash('sha256')
      .update(JSON.stringify([tool.namespace, tool.name]))
      .digest('hex')
      .slice(0, 32)}`
    if (names.has(piName)) throw new ProtocolError(-32602, '动态工具名称重复')
    names.add(piName)
    return { ...tool, piName }
  })
}
export function clientToolContent(result: any): any[] {
  if (typeof result?.success !== 'boolean' || !Array.isArray(result.contentItems))
    throw new Error('客户端工具返回值不符合协议')
  const content = result.contentItems.map((item: any) => {
    if (item.type === 'inputText' && typeof item.text === 'string')
      return { type: 'text', text: item.text }
    if (item.type === 'inputImage') {
      const match = /^data:([^;]+);base64,(.+)$/s.exec(item.imageUrl ?? '')
      if (match) return { type: 'image', mimeType: match[1], data: match[2] }
    }
    throw new Error(`不支持客户端工具结果: ${item.type}`)
  })
  if (!result.success)
    throw new Error(
      content
        .filter((item: any) => item.type === 'text')
        .map((item: any) => item.text)
        .join('\n') || '客户端工具执行失败',
    )
  return content
}
