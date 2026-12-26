import { createHash } from 'node:crypto'
import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { ValidateFunction } from 'ajv'
import { assistantInstructions, promptText } from '../../protocol/src/prompt-text.mjs'
import type { ToolGroupFootprint } from '../../protocol/src/tool-loading.mjs'
import { resolveAutomationTools } from '../../shared/src/automation-tools.mjs'
import { dynamicToolResult } from './dynamic-tool-result.mjs'
import { jsonSchemaValidator } from './json-schema.mjs'
import { ProtocolError, requiredString } from './protocol-contract.mjs'
import { declaredToolLoading, type ToolLoading, toolLoadingMeta } from './tool-loading.mjs'
import type { RuntimeHandlers } from './types.mjs'

export interface DynamicTool {
  name: string
  namespace?: string
  /** 命名空间的说明，只挂在它的第一个工具上（见 toolDescription） */
  namespaceDescription?: string
  description: string
  inputSchema: Record<string, unknown>
  deferLoading?: boolean
  defer_loading?: boolean
}

/**
 * 交给模型的工具说明。CLI 没有“命名空间”这一层，命名空间的说明（比如 litch_machine 开头写的“你在哪台机器、
 * 控制端是哪台”）接在它第一个工具的说明前面，不然模型看不到
 */
export const toolDescription = (tool: DynamicTool): string =>
  `[${tool.namespace ?? 'functions'}.${tool.name}] ${tool.namespaceDescription ? `${tool.namespaceDescription}\n\n` : ''}${promptText(tool.description, false)}`

/**
 * 命名空间带的 instructions（clientTools 扩展，protocol/extensions/client-tools.json）：挂上这个命名空间时
 * 要加进系统提示的一段话，拼在会话系统提示的末尾（用户自己的指令之后）。按出现的先后，同一段话只放一次；
 * 一段都没有是 null。形状不对的定义在建会话时已经拒了，这里只挑认得的
 */
export function dynamicToolInstructions(raw: unknown[] | undefined): string | null {
  const assistant = assistantInstructions(raw)
  if (assistant) return assistant
  if (raw) raw = resolveAutomationTools(raw, 'claude')
  const sections: string[] = []
  const seen = new Set<string>()
  for (const spec of raw ?? []) {
    const fields = spec && typeof spec === 'object' ? (spec as Record<string, unknown>) : {}
    if (fields.type !== 'namespace' || typeof fields.instructions !== 'string') continue
    // 经理设置注释、只对 Codex 有用的等待规则不进 Claude 的系统提示
    const text = promptText(fields.instructions, false)
    if (!text || seen.has(text)) continue
    seen.add(text)
    sections.push(`# Tool instructions: ${String(fields.name)}\n${text}`)
  }
  return sections.length ? sections.join('\n\n') : null
}

/** 动态工具交给 CLI 的那个进程内 MCP 服务的名字 */
export const DYNAMIC_TOOL_SERVER = 'codex_harness_adapter'

/** 模型看到的工具名（不带 MCP 前缀）。编码完整标识，避免 namespace 和 name 拼接产生碰撞 */
export function dynamicToolName(namespace: string | null | undefined, name: string): string {
  return `t_${createHash('sha256')
    .update(JSON.stringify([namespace ?? null, name]))
    .digest('hex')
    .slice(0, 40)}`
}

const dynamicCliNames = new WeakMap<unknown[], ReadonlySet<string>>()

/**
 * 会话全部动态工具在 CLI 里的完整工具名（`mcp__codex_harness_adapter__t_…`）。动态工具由客户端执行，
 * 要不要问用户由执行方决定，所以不受 Claude Code 这边的沙箱、审批和计划模式管
 * （和原生 codex 一样：它对动态工具不审批、不按沙箱拦）。
 */
export function dynamicToolCliNames(raw: unknown[] | undefined): ReadonlySet<string> {
  if (!raw?.length) return new Set()
  const cached = dynamicCliNames.get(raw)
  if (cached) return cached
  const names = new Set<string>()
  const add = (namespace: string | null | undefined, tool: unknown) => {
    const name = tool && typeof tool === 'object' ? (tool as Record<string, unknown>).name : null
    if (typeof name === 'string')
      names.add(`mcp__${DYNAMIC_TOOL_SERVER}__${dynamicToolName(namespace, name)}`)
  }
  for (const spec of raw) {
    const fields = spec && typeof spec === 'object' ? (spec as Record<string, unknown>) : {}
    // 和 dynamicToolServer 取名一致：function 定义上带的 namespace 也算进名字
    if (fields.type === 'function') add(fields.namespace as string | undefined, fields)
    else if (
      fields.type === 'namespace' &&
      typeof fields.name === 'string' &&
      Array.isArray(fields.tools)
    )
      for (const tool of fields.tools) add(fields.name, tool)
  }
  dynamicCliNames.set(raw, names)
  return names
}

/** 把 function 和 namespace 两种定义摊平成一个个工具，命名空间的说明挂在它第一个工具上 */
export function dynamicToolSpecs(raw: unknown[]): DynamicTool[] {
  raw = resolveAutomationTools(raw, 'claude')
  return raw.flatMap((value): unknown[] => {
    if (!value || typeof value !== 'object') throw new ProtocolError(-32602, '工具定义无效')
    const spec = value as Record<string, unknown>
    if (spec.type === 'function') return [spec]
    if (spec.type !== 'namespace' || !Array.isArray(spec.tools))
      throw new ProtocolError(-32602, '工具定义必须是 function 或 namespace')
    const namespace = requiredString(spec.name, 'namespace.name')
    const about = typeof spec.description === 'string' ? spec.description.trim() : ''
    return spec.tools.map((tool, index) => {
      if (tool?.type !== 'function') throw new ProtocolError(-32602, 'namespace 内必须是 function')
      return {
        ...tool,
        namespace,
        ...(index === 0 && about ? { namespaceDescription: about } : {}),
      }
    })
  }) as DynamicTool[]
}

/** 模型请求里一个工具定义的大小：按 CLI 发给模型的字段（完整工具名、说明、参数结构）数 UTF-8 字节 */
export function toolDefinitionBytes(
  server: string,
  tool: { name: string; description?: string; inputSchema: unknown },
): number {
  return Buffer.byteLength(
    JSON.stringify({
      name: `mcp__${server}__${tool.name}`,
      description: tool.description ?? '',
      input_schema: tool.inputSchema,
    }),
  )
}

/** 按组（命名空间）合计数量和字节；只有数字，不含说明原文 */
export function addFootprint(
  groups: ToolGroupFootprint[],
  group: string,
  bytes: number,
  state: ToolGroupFootprint['state'],
): void {
  const entry = groups.find((one) => one.group === group && one.state === state)
  if (entry) {
    entry.tools++
    entry.bytes += bytes
  } else groups.push({ group, tools: 1, bytes, state })
}

export function dynamicToolServer(
  raw: unknown[],
  handlers: RuntimeHandlers,
  callIdentity: (name: string, args: unknown) => string,
  loading?: ToolLoading,
) {
  const tools = new Map<string, DynamicTool>()
  const schemas = new Map<string, ValidateFunction>()
  const flattened = dynamicToolSpecs(raw)
  for (const value of flattened) {
    if (!value || typeof value !== 'object') throw new ProtocolError(-32602, '工具定义无效')
    const tool = value as DynamicTool
    requiredString(tool.name, 'tool.name')
    if (!tool.inputSchema || typeof tool.inputSchema !== 'object')
      throw new ProtocolError(-32602, '工具 inputSchema 无效')
    const name = dynamicToolName(tool.namespace, tool.name)
    if (tools.has(name)) throw new ProtocolError(-32602, '重复工具定义')
    tools.set(name, tool)
    schemas.set(
      name,
      jsonSchemaValidator(tool.inputSchema, { allErrors: true }).compile(tool.inputSchema),
    )
  }
  const deferred = (tool: DynamicTool) =>
    loading ? loading(tool.namespace, tool.name, tool) : (declaredToolLoading(tool) ?? false)
  // 命名空间的说明挂在它第一个常驻的工具上：第一个工具按需时，说明随它一起被搜走，模型平时看不到
  const entries = [...tools].map(([name, tool]) => ({ name, tool, deferred: deferred(tool) }))
  const groupOf = (tool: DynamicTool) => tool.namespace ?? 'functions'
  const carriers = new Map<string, string>()
  for (const pass of [false, true])
    for (const entry of entries)
      if ((pass || !entry.deferred) && !carriers.has(groupOf(entry.tool)))
        carriers.set(groupOf(entry.tool), entry.name)
  const about = new Map<string, string>()
  for (const tool of flattened)
    if (tool.namespaceDescription) about.set(groupOf(tool), tool.namespaceDescription)
  const listed = entries.map((entry) => {
    const { namespaceDescription: _, ...rest } = entry.tool
    const text =
      carriers.get(groupOf(entry.tool)) === entry.name ? about.get(groupOf(entry.tool)) : undefined
    return {
      ...entry,
      description: toolDescription(text ? { ...rest, namespaceDescription: text } : rest),
    }
  })
  /** 这一次各组常驻和按需的数量与字节 */
  const footprint = (): ToolGroupFootprint[] => {
    const groups: ToolGroupFootprint[] = []
    for (const entry of listed)
      addFootprint(
        groups,
        entry.tool.namespace ?? 'functions',
        toolDefinitionBytes(DYNAMIC_TOOL_SERVER, {
          name: entry.name,
          description: entry.description,
          inputSchema: entry.tool.inputSchema,
        }),
        entry.deferred ? 'onDemand' : 'upfront',
      )
    return groups
  }
  const config = createSdkMcpServer({ name: DYNAMIC_TOOL_SERVER, version: '1.0.0' })
  config.instance.server.registerCapabilities({ tools: {} })
  config.instance.server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: listed.map((entry) => ({
      name: entry.name,
      description: entry.description,
      inputSchema: entry.tool.inputSchema,
      ...toolLoadingMeta(entry.deferred),
    })),
  }))
  config.instance.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = tools.get(request.params.name)
    if (!tool || !handlers.onDynamicToolCall) throw new Error('工具未注册或执行端不可用')
    if (!schemas.get(request.params.name)?.(request.params.arguments ?? {}))
      throw new ProtocolError(-32602, '工具参数不符合 JSON Schema')
    const response = dynamicToolResult(
      await handlers.onDynamicToolCall(
        tool,
        request.params.arguments ?? {},
        callIdentity(request.params.name, request.params.arguments ?? {}),
      ),
    )
    return {
      isError: !response.success,
      content: response.contentItems.map((item) => {
        if (item.type === 'inputText') return { type: 'text', text: String(item.text ?? '') }
        if (item.type === 'inputImage' && typeof item.imageUrl === 'string') {
          const match = /^data:([^;]+);base64,(.+)$/s.exec(item.imageUrl)
          if (match) return { type: 'image', mimeType: match[1], data: match[2] }
        }
        throw new Error(`工具结果类型不支持: ${item.type}`)
      }),
    }
  })
  return Object.assign(config, { footprint })
}
