// 动态工具（thread/start.dynamicTools），含客户端工具（clientTools 扩展，protocol/extensions/client-tools.json）。
//
// 怎么交给 ACP agent：ACP 的 session/new、session/load、session/resume、session/fork 都带 mcpServers，规范要求
// 每个 agent 都接得住 stdio 的那种。带了动态工具的会话，适配器每次建会话、接回会话时挂一个名叫 litch 的
// stdio MCP 服务：命令是当前的 node 跑本包的 mcp-bridge.mjs，它只是一根管子，经本地套接字（Windows 上是
// 命名管道）接回这个 ACP 入口进程，MCP 本身在这里答（initialize、tools/list、tools/call）。没用 http：
// stdio 是每个 agent 都有的，http 要 agent 声明了才行，而且要在本机多开一个端口。
//
// 模型调用时 agent 经 MCP 的 tools/call 找到这里：照 client-tools.json 挑执行方（发起回合的连接，否则最早订阅的
// 声明了的连接，都没有当场回 noExecutor），向它发标准的 item/tool/call，答复转成 MCP 的结果交回 agent。
// 对话里的条目照别的入口画成 dynamicToolCall，条目号就是 item/tool/call 的 callId（设备进程把它记成提案的
// callId）。agent 自己也会为这次调用报 tool_call（标题、大类各家不一样），能认出来的那一条就是这次调用的条目，
// 认不出的另起一条（projection.mts 的 claimDynamic、addDynamic）。
//
// 命名空间的 instructions（挂上时要进系统提示的规矩）放在 MCP initialize 应答的 instructions 里，
// 读不读看 agent（Gemini CLI 读，拼在它的记忆末尾）；声明了追加系统提示的 agent（agy）改走那里，
// 见 session-instructions.mts。

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import {
  CLIENT_TOOL_NAMESPACE,
  type ClientToolCallResponse,
  clientToolFailure,
} from '../../protocol/src/client-tools.mjs'
import {
  AGY_EXTERNAL_NAMESPACE,
  AGY_EXTERNAL_TOOLS,
} from '../../protocol/src/client-tools-agy-external.mjs'
import { withoutSettingsComment } from '../../protocol/src/prompt-text.mjs'
import { isolatedSkills } from '../../protocol/src/restricted-rules.mjs'
import {
  isToolSummarySpec,
  isValidToolSummarySpec,
  TOOL_SUMMARY_NAMESPACE,
} from '../../protocol/src/tool-summary-language.mjs'
import { resolveAutomationTools } from '../../shared/src/automation-tools.mjs'
import {
  BACKGROUND_SHELL_NAMESPACE,
  type BackgroundShells,
  backgroundShellSpec,
  runShellTool,
} from '../../shared/src/background-shell.mjs'
import {
  clientToolNamespaces,
  type DeclaredClientTools,
  isClientToolNamespace,
  NO_CLIENT_TOOLS,
  noClientToolExecutor,
  pickClientToolExecutor,
} from '../../shared/src/client-tool-executor.mjs'
import { ProtocolError, requiredString } from '../../shared/src/protocol-contract.mjs'
import type { RpcPeer } from '../../shared/src/types.mjs'
import { approveAgyShell } from './agy-shell.mjs'
import type { LiveThread } from './server.mjs'
import { agyMcpCall } from './tools.mjs'

/** 一个动态工具：MCP 里叫 mcpName，agent 多半再拼上服务名（Gemini、OpenCode 给模型的是 litch_<mcpName>） */
export interface DynamicToolSpec {
  mcpName: string
  namespace: string | null
  tool: string
  description: string
  inputSchema: Record<string, unknown>
}

/** 挂给 agent 的 MCP 服务名。只有一个：每个会话的服务是分开起的，名字不用分 */
export const MCP_SERVER_NAME = 'litch'
/** 交给桥的口令放在这个环境变量里 */
export const BRIDGE_TOKEN_ENV = 'LITCH_ACP_MCP_TOKEN'
export const AGY_MANAGER_BRIDGE = 'agyManagerBridge'

/** agy 在接回会话时未在时限内读取 Litch MCP 工具清单（可由 attach 轮换新服务名有限退避重试）。 */
export class AgyBridgeListTimeoutError extends ProtocolError {
  readonly closedEarly: boolean
  constructor(message?: string, closedEarly = false) {
    super(
      -32603,
      message ??
        'Antigravity device tools are unavailable: Antigravity did not read the Litch MCP tool list.',
    )
    this.closedEarly = closedEarly
  }
}

/** 桥已认证接入但未读清单即全部断开后的短宽限：区分原生 5s preload 主动杀桥与瞬断重连。 */
const EARLY_CLOSE_GRACE_MS = 300
const DEFAULT_CONFIRM_MS = 5000

export interface ConfirmBridgeOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

interface BridgeWaiter {
  bridge: Bridge
  resolve(): void
  reject(error: Error): void
  onSocketsEmpty(): void
}

// 工具名只用字母数字下划线连字符（MCP 和各家模型接口都认的）；最长 40 个字，服务名拼上之后也在 64 以内。
// 超了或者撞了就用摘要。和 OpenCode 入口一样：命名空间去掉 litch_ 前缀，再接工具名。
const sanitize = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, '_')
const MAX_NAME = 40

/** 交给模型的说明：标出是哪个命名空间的哪个工具，命名空间的说明接在它第一个工具前面（同 Claude、Pi 入口） */
const describe = (namespace: string | null, tool: string, about: string, text: string) =>
  `[${namespace ?? 'functions'}.${tool}] ${about ? `${about}\n\n` : ''}${text}`

/** 校验并摊平 thread/start.dynamicTools（function 和 namespace 两种）；不合规矩的抛参数错误 */
export function dynamicToolSpecs(raw: unknown): DynamicToolSpec[] {
  if (raw == null) return []
  if (!Array.isArray(raw)) throw new ProtocolError(-32602, 'dynamicTools 必须是数组')
  raw = resolveAutomationTools(raw, process.env.CHA_ACP_AGENT ?? 'acp')
  const flat: Array<Omit<DynamicToolSpec, 'mcpName'>> = []
  const add = (value: any, namespace: string | null, about: string) => {
    if (value?.type !== 'function') throw new ProtocolError(-32602, '动态工具必须是 function')
    const tool = requiredString(value.name, 'tool.name')
    if (!value.inputSchema || typeof value.inputSchema !== 'object')
      throw new ProtocolError(-32602, '动态工具缺少 inputSchema')
    const text = typeof value.description === 'string' ? value.description : ''
    flat.push({
      namespace,
      tool,
      description: describe(namespace, tool, about, text),
      inputSchema: value.inputSchema,
    })
  }
  for (const value of raw as any[]) {
    if (value?.type === 'function') add(value, null, '')
    else if (value?.type === 'namespace' && Array.isArray(value.tools)) {
      const namespace = requiredString(value.name, 'namespace.name')
      if (namespace === TOOL_SUMMARY_NAMESPACE && !isValidToolSummarySpec(value))
        throw new ProtocolError(-32602, 'litch_tool_summary 只接受内置白名单语言指令且不能包含工具')
      const about = typeof value.description === 'string' ? value.description.trim() : ''
      value.tools.forEach((tool: any, index: number) => {
        add(tool, namespace, index === 0 ? about : '')
      })
    } else throw new ProtocolError(-32602, '动态工具必须是 function 或 namespace')
  }
  const identities = new Set<string>()
  const names = new Set<string>()
  return flat.map((spec) => {
    const identity = JSON.stringify([spec.namespace, spec.tool])
    if (identities.has(identity)) throw new ProtocolError(-32602, '动态工具名称重复')
    identities.add(identity)
    const readable = sanitize(
      spec.namespace ? `${spec.namespace.replace(/^litch_/, '')}_${spec.tool}` : spec.tool,
    )
    const mcpName =
      readable.length <= MAX_NAME && !names.has(readable)
        ? readable
        : `t_${createHash('sha256').update(identity).digest('hex').slice(0, 24)}`
    names.add(mcpName)
    return { ...spec, mcpName }
  })
}

/**
 * 各命名空间的 instructions，按出现的先后用空行隔开，每段前一行 `# Tool instructions: <命名空间>`
 * （和别家入口同一种格式），同一段只放一次；一个都没有是空串
 */
export function toolInstructions(raw: unknown, agent = process.env.CHA_ACP_AGENT ?? 'acp'): string {
  if (!Array.isArray(raw)) return ''
  raw = resolveAutomationTools(raw, agent)
  const sections: string[] = []
  for (const value of raw as any[]) {
    if (value?.type !== 'namespace' || typeof value.instructions !== 'string') continue
    if (isToolSummarySpec(value) && (agent !== 'agy' || !isValidToolSummarySpec(value))) continue
    // 经理设置注释只给设备自己重拼规则用，不交给模型
    const text = withoutSettingsComment(value.instructions).trim()
    const section = text ? `# Tool instructions: ${String(value.name)}\n${text}` : ''
    if (section && !sections.includes(section)) sections.push(section)
  }
  return sections.join('\n\n')
}

/**
 * Gemini CLI 0.66 的标题不再带服务名；它在工具分派前把调用 ID 规范为“真实工具名__原始 ID”。
 * 只认 ID 开头的完整工具名，不能从原始 ID、标题描述或参数里搜索名字；工具还必须属于当前会话。
 * 没有这种 ID 时按旧 agent 的完整 MCP 标题认。身份无法确定的照普通工具审批，实际调用再认领。
 */
export function matchDynamicTool(
  specs: readonly DynamicToolSpec[],
  toolCall: any,
  agy = false,
  serverName = MCP_SERVER_NAME,
): DynamicToolSpec | null {
  // agy 1.5.26 起经 call_mcp_tool 调，报 execute；服务名、工具名和标题三者都对上本会话的桥才算。
  if (agy) {
    const lazy = agyMcpCall(toolCall)
    if (lazy)
      return lazy.server === serverName
        ? (specs.find((spec) => spec.mcpName === lazy.tool) ?? null)
        : null
  }
  // 其余 Litch MCP 工具都以 other 上报。命令和改文件即使标题碰巧同名，也不能借此免审批。
  if (toolCall?.kind != null && toolCall.kind !== 'other') return null
  const callId = typeof toolCall?.toolCallId === 'string' ? toolCall.toolCallId : ''
  const identity = /^([A-Za-z0-9_-]+?)__(.+)$/s.exec(callId)
  if (identity)
    return specs.find((spec) => identity[1] === `mcp_${serverName}_${spec.mcpName}`) ?? null
  const title = typeof toolCall?.title === 'string' ? toolCall.title : ''
  for (const spec of specs) {
    const names = [
      // agy 的 MCP 工具标题多一层 Run；只认完整名称，命令种类、普通参数都不能借此免审批。
      ...(agy ? [`Run mcp_${serverName}_${spec.mcpName}`] : []),
      `${spec.mcpName} (${serverName} MCP Server)`,
      `mcp_${serverName}_${spec.mcpName}`,
      `mcp__${serverName}__${spec.mcpName}`,
      ...['_', '__', '.', '/', ':'].map((separator) => `${serverName}${separator}${spec.mcpName}`),
    ]
    if (names.includes(title)) return spec
  }
  return null
}

/** 键排序后的 JSON：agent 报的原始参数和 MCP 调用带来的参数对得上就是同一次调用 */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as any)[key])}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

/** 执行方的答复（标准的 item/tool/call 应答）核对一遍；图片只能是 data: 地址 */
export function toolResponse(value: unknown): ClientToolCallResponse {
  const result = value as Partial<ClientToolCallResponse> | null
  if (!result || typeof result.success !== 'boolean' || !Array.isArray(result.contentItems))
    throw new Error('客户端的答复不合格式')
  for (const item of result.contentItems) {
    if (item?.type === 'inputText' && typeof item.text === 'string') continue
    if (item?.type === 'inputImage' && /^data:[^;,]+;base64,/.test(String(item.imageUrl ?? '')))
      continue
    throw new Error('客户端的答复里有不支持的内容')
  }
  return { success: result.success, contentItems: result.contentItems }
}

/** 转成 MCP 的工具结果。失败说明一定在文字里（有的 agent 失败时只取文字给模型） */
export function mcpResult(response: ClientToolCallResponse) {
  return {
    isError: !response.success,
    content: response.contentItems.map((item) => {
      if (item.type === 'inputText') return { type: 'text', text: item.text }
      const match = /^data:([^;,]+);base64,(.*)$/s.exec(item.imageUrl)
      return { type: 'image', mimeType: match?.[1] ?? 'image/png', data: match?.[2] ?? '' }
    }),
  }
}

const agyScopedTool = (spec: DynamicToolSpec): boolean =>
  spec.namespace === CLIENT_TOOL_NAMESPACE.manager || spec.namespace === AGY_EXTERNAL_NAMESPACE

const rpcError = (id: unknown, code: number, message: string) => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
})

/** 桥的程序：和入口在同一个目录（构建产物里是 dist/acp/src/mcp-bridge.mjs） */
const BRIDGE_SCRIPT = fileURLToPath(new URL('./mcp-bridge.mjs', import.meta.url))
/** MCP 调用进来时等 agent 报出对应的 tool_call 最多等多久；等不到就另起一个条目 */
const CLAIM_MS = 2000
/** 调用跑着时多久给 agent 报一次进度：MCP 客户端多半按两次消息之间的间隔算超时 */
const PROGRESS_MS = 15000

/** ACP 的一个 stdio MCP 服务（session/new 等的 mcpServers 的一项） */
export interface StdioMcpServer {
  name: string
  command: string
  args: string[]
  env: { name: string; value: string }[]
}

/** 一个桥：挂给某个会话的那份工具。新建、分叉时会话号要等 agent 应答了才知道，先是 null */
interface Bridge {
  threadId: string | null
  name: string
  specs: DynamicToolSpec[]
  instructions: string
  listed: boolean
  everConnected: boolean
  activeSockets: number
  generation: number
}

// agy 在工具清单过大时会丢工具；参数形状和判别条件留下，细项限额仍由工具执行方校验。
function compactDescription(value: string): string {
  const about = value.indexOf('\n\n')
  if (about >= 0) value = value.slice(0, value.indexOf('] ') + 2) + value.slice(about + 2)
  if (value.length <= 160) return value
  const first = /^.*?[.!?](?=\s|$)/.exec(value)?.[0]
  return first && first.length <= 160 ? first : `${value.slice(0, 157).trimEnd()}…`
}
function compactSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compactSchema)
  if (!value || typeof value !== 'object') return value
  const {
    description: _description,
    title: _title,
    examples: _examples,
    default: _default,
    minLength: _minLength,
    maxLength: _maxLength,
    minItems: _minItems,
    maxItems: _maxItems,
    minimum: _minimum,
    maximum: _maximum,
    pattern: _pattern,
    properties,
    items,
    ...rest
  } = value as Record<string, unknown>
  const schema = { ...rest }
  if (properties && typeof properties === 'object')
    schema.properties = Object.fromEntries(
      Object.entries(properties).map(([key, entry]) => [key, compactSchema(entry)]),
    )
  if (items && typeof items === 'object')
    schema.items = compactSchema(items as Record<string, unknown>)
  for (const keyword of ['anyOf', 'oneOf', 'allOf']) {
    const variants = rest[keyword]
    if (Array.isArray(variants)) schema[keyword] = variants.map(compactSchema)
  }
  return schema
}

/** GitHub 写入的三个 intent 复用一份字段表；设备仍按 action 校验各自的必填参数。 */
function compactManagerSchema(spec: DynamicToolSpec): Record<string, unknown> {
  const basic = compactSchema(spec.inputSchema) as Record<string, unknown>
  if (spec.namespace !== CLIENT_TOOL_NAMESPACE.manager || spec.tool !== 'external_write')
    return basic
  const properties = basic.properties as Record<string, unknown> | undefined
  const intent = properties?.intent as
    | { oneOf?: Array<{ properties?: Record<string, unknown> }> }
    | undefined
  if (!properties || !Array.isArray(intent?.oneOf)) return basic
  const fields = Object.fromEntries(
    intent.oneOf.flatMap((variant) => Object.entries(variant?.properties ?? {})),
  )
  const actions = intent.oneOf.flatMap((variant) => {
    const action = variant?.properties?.action as { const?: unknown } | undefined
    return typeof action?.const === 'string' ? [action.const] : []
  })
  if (actions.length !== intent.oneOf.length) return basic
  return {
    ...basic,
    properties: {
      ...properties,
      intent: {
        type: 'object',
        properties: { ...fields, action: { type: 'string', enum: actions } },
        required: ['action'],
        additionalProperties: false,
      },
    },
  }
}

/** AcpServer 给这里用的那几样 */
export interface ClientToolsHost {
  readonly agentId: string
  readonly store: {
    getMeta(scope: string, id: string): any
    setMeta(scope: string, id: string, data: unknown): void
    deleteMeta?(scope: string, id: string): void
  }
  readonly peers: Map<string, RpcPeer>
  readonly live: Map<string, LiveThread>
  /** 注入的后台 shell；没打开是 null */
  readonly shells: BackgroundShells | null
  subscribers(threadId: string): RpcPeer[]
  notify(threadId: string, method: string, params: any): void
  call(threadId: string, method: string, params: unknown, signal?: AbortSignal): Promise<any>
  interrupt(threadId: string): Promise<void>
  /** 向客户端发请求等它答（不补送给后来订阅的连接）；signal 中止时撤回 */
  askClient(
    targets: RpcPeer[],
    threadId: string,
    method: string,
    params: unknown,
    signal: AbortSignal,
  ): Promise<any>
}

export class ClientTools {
  private readonly host: ClientToolsHost
  /** 每条连接握手时声明能执行的客户端工具命名空间：连接标识 → 命名空间 */
  private readonly declared = new Map<string, DeclaredClientTools>()
  private readonly cache = new Map<string, DynamicToolSpec[]>()
  /**
   * 入口自己带的工具：注入的后台 shell（litch_shell，shared/src/background-shell.mts）。每个会话都有，
   * 和动态工具挂在同一个 MCP 桥上，调用由入口自己执行、不经客户端
   */
  private readonly builtIn: DynamicToolSpec[]
  private readonly bridges = new Map<string, Bridge>()
  /** 按 (桥 key, agent 进程代次) 记住已确认 tools/list 的工具指纹，避免双进程往返覆写 listed 状态 */
  private readonly confirmed = new Map<string, Map<number, string>>()
  /** 会话号 → 它的桥的标识：接回会话时用同一个，桥的个数不随接回的次数涨 */
  private readonly keys = new Map<string, string>()
  private readonly listings = new Map<string, Set<BridgeWaiter>>()
  /** 等 agent 报 tool_call 的调用：有新的工具条目时叫醒它们去认领 */
  private readonly waiters = new Set<() => void>()
  private readonly sockets = new Set<Socket>()
  private readonly socketKeys = new Map<Socket, string>()
  private readonly socketBridges = new Map<Socket, Bridge>()
  private readonly secret = randomBytes(24).toString('base64url')
  private server: Server | null = null
  private listening: Promise<string> | null = null
  private directory: string | null = null

  constructor(host: ClientToolsHost) {
    this.host = host
    this.builtIn = host.shells
      ? dynamicToolSpecs([backgroundShellSpec(true, host.agentId === 'agy')])
      : []
  }

  /** initialize：记下这条连接能执行的命名空间 */
  declare(peer: RpcPeer, params: unknown): void {
    this.declared.set(peer.id, clientToolNamespaces(params))
  }

  drop(peerId: string): void {
    this.declared.delete(peerId)
  }

  /**
   * thread/start 带来的动态工具记到会话上（适配器重启、会话接回后还在）；不合规矩的抛错。
   * 只有不带工具的命名空间（比如 Litch 的呈现风格 litch_presentation）也记：它的 instructions 要经 MCP 服务交给 agent
   */
  remember(threadId: string, raw: unknown): void {
    const specs = dynamicToolSpecs(raw)
    if (!specs.length && !toolInstructions(raw, this.host.agentId)) {
      this.host.store.deleteMeta?.('dynamicTools', threadId)
      this.cache.delete(threadId)
      return
    }
    this.host.store.setMeta('dynamicTools', threadId, raw)
    this.cache.set(threadId, specs)
  }

  /** 计算真正暴露给 MCP tools/list 的工具签名（不含命名空间 instructions），用于区分仅指令变更与工具变更。 */
  mcpSignature(raw: unknown): string {
    const specs = [...dynamicToolSpecs(raw), ...(isolatedSkills(raw) ? [] : this.builtIn)]
    const agyScoped = this.host.agentId === 'agy' && specs.some(agyScopedTool)
    const finalSpecs = agyScoped
      ? specs.map((spec) => ({
          ...spec,
          description: compactDescription(spec.description),
          inputSchema: compactManagerSchema(spec),
        }))
      : specs
    return this.specsFingerprint(finalSpecs)
  }

  withAgyExternal(raw: unknown): unknown {
    if (isolatedSkills(raw)) return raw
    if (
      this.host.agentId !== 'agy' ||
      (raw != null && !Array.isArray(raw)) ||
      ![...this.declared.values()].some((entry) => entry.anyThread.has(AGY_EXTERNAL_NAMESPACE)) ||
      (Array.isArray(raw) && raw.includes(AGY_EXTERNAL_TOOLS))
    )
      return raw
    return [
      ...(Array.isArray(raw) ? raw.filter((one) => one?.name !== AGY_EXTERNAL_NAMESPACE) : []),
      AGY_EXTERNAL_TOOLS,
    ]
  }

  /** 会话记着的那份原样的 dynamicTools；没有是 null */
  raw(threadId: string): unknown {
    return this.host.store.getMeta('dynamicTools', threadId)
  }

  /** 这个会话交给 agent 的全部工具：建会话时带的动态工具，加上入口自己带的 */
  specs(threadId: string): DynamicToolSpec[] {
    const own = this.dynamic(threadId)
    return this.builtIn.length && !isolatedSkills(this.raw(threadId))
      ? [...own, ...this.builtIn]
      : own
  }

  private dynamic(threadId: string): DynamicToolSpec[] {
    const cached = this.cache.get(threadId)
    if (cached) return cached
    const raw = this.raw(threadId)
    let specs: DynamicToolSpec[] = []
    try {
      specs = raw ? dynamicToolSpecs(raw) : []
    } catch {}
    this.cache.set(threadId, specs)
    return specs
  }

  /** agent 报的这次工具调用是不是这个会话的动态工具（调用 ID 或完整标题，见 matchDynamicTool） */
  detect(threadId: string, toolCall: unknown): DynamicToolSpec | null {
    const specs = this.specs(threadId)
    return matchDynamicTool(
      specs,
      toolCall,
      this.host.agentId === 'agy',
      this.bridge(threadId)?.name,
    )
  }

  /** 放行时只认本次实际挂到会话上的 MCP 桥；仅出现在本地历史定义里的工具不算。 */
  detectPermission(threadId: string, toolCall: unknown): DynamicToolSpec | null {
    const callId = (toolCall as { toolCallId?: unknown } | null)?.toolCallId
    if (typeof callId !== 'string' || !callId) return null
    const bridge = this.bridge(threadId)
    if (!bridge) return null
    // 会话显式挂了同名服务时，agent 的调用标题不足以区分两者。
    const servers = this.host.store.getMeta('environment', threadId)?.mcpServers
    if (Array.isArray(servers) && servers.some((server) => server?.name === bridge.name))
      return null
    return matchDynamicTool(bridge.specs, toolCall, this.host.agentId === 'agy', bridge.name)
  }

  managerToolsListed(threadId: string, generation?: number): boolean {
    const key = this.keys.get(threadId)
    const bridge = key ? this.bridges.get(key) : undefined
    if (
      !key ||
      !bridge ||
      !bridge.specs.some((spec) => spec.namespace === CLIENT_TOOL_NAMESPACE.manager)
    )
      return false
    if (generation !== undefined)
      return this.confirmed.get(key)?.get(generation) === this.specsFingerprint(bridge.specs)
    return bridge.listed
  }

  /** agent 进程退出后清理该代次的工具清单确认，并立刻终止仍在等待该代次的确认。 */
  clearGeneration(generation: number): void {
    for (const [key, entries] of this.confirmed) {
      entries.delete(generation)
      if (!entries.size) this.confirmed.delete(key)
    }
    for (const [socket, bridge] of [...this.socketBridges]) {
      if (bridge.generation === generation) socket.destroy()
    }
    for (const [key, bridge] of this.bridges) {
      if (bridge.generation !== generation) continue
      bridge.listed = false
      const waiters = this.listings.get(key)
      if (waiters) {
        for (const waiter of [...waiters]) {
          if (waiter.bridge === bridge)
            waiter.reject(new ProtocolError(-32603, 'Antigravity 进程已退出，未能确认工具清单。'))
        }
      }
    }
  }

  private specsFingerprint(specs: readonly DynamicToolSpec[]): string {
    // 按工具名排序后计算指纹：命名空间数组重排但工具定义未变时不误判为工具集变更。
    const ordered = [...specs].sort((a, b) =>
      a.mcpName < b.mcpName ? -1 : a.mcpName > b.mcpName ? 1 : 0,
    )
    return canonical(ordered)
  }

  private markConfirmed(key: string, generation: number, specs: readonly DynamicToolSpec[]): void {
    let entries = this.confirmed.get(key)
    if (!entries) {
      entries = new Map()
      this.confirmed.set(key, entries)
    }
    entries.set(generation, this.specsFingerprint(specs))
  }

  private closeBridgeSockets(key: string): void {
    for (const [socket, socketKey] of this.socketKeys) if (socketKey === key) socket.destroy()
  }

  private invalidateBridge(key: string): void {
    const bridge = this.bridges.get(key)
    const threadId = bridge?.threadId ?? null
    this.bridges.delete(key)
    this.confirmed.delete(key)
    this.closeBridgeSockets(key)
    if (threadId) {
      if (this.keys.get(threadId) === key) this.keys.delete(threadId)
      if (this.host.agentId === 'agy') {
        if (this.host.store.deleteMeta) this.host.store.deleteMeta(AGY_MANAGER_BRIDGE, threadId)
        else this.host.store.setMeta(AGY_MANAGER_BRIDGE, threadId, null)
      }
    }
  }

  private bridge(threadId: string): Bridge | undefined {
    const key = this.keys.get(threadId)
    return key ? this.bridges.get(key) : undefined
  }

  /** 有新的工具条目了：等着认领的调用再找一遍 */
  wake(): void {
    for (const wake of [...this.waiters]) wake()
  }

  /**
   * 给一次 session/new、load、resume、fork 准备 mcpServers：raw 是要挂的动态工具（没有工具也没有 instructions 就不挂；
   * 只有 instructions 的照挂，工具清单是空的。桥是这个会话独有的，别的会话看不到）。
   * 会话号已知的（接回）直接记上；不知道的（新建、分叉）返回桥的标识，agent 应答之后用 bind 补上。
   * withInstructions 为假：规矩改走系统提示（session-instructions.mts），桥不带，只有规矩的不挂。
   */
  async mount(
    threadId: string | null,
    raw: unknown,
    withInstructions = true,
    generation = 0,
  ): Promise<{ servers: StdioMcpServer[]; key: string | null }> {
    const specs = [...dynamicToolSpecs(raw), ...(isolatedSkills(raw) ? [] : this.builtIn)]
    const agyScoped = this.host.agentId === 'agy' && specs.some(agyScopedTool)
    const instructions = withInstructions ? toolInstructions(raw, this.host.agentId) : ''
    if (!specs.length && !instructions) return { servers: [], key: null }
    let path: string
    try {
      path = await this.listen()
    } catch (error) {
      if (agyScoped)
        throw new ProtocolError(
          -32603,
          'Antigravity device tools are unavailable: Litch could not start its MCP bridge.',
        )
      // 桥的监听起不来（临时目录用不了之类）：这一次不挂，会话照建、回合照跑，只是没有客户端工具。
      // 会话记着的动态工具还在，下次接回 agent 时再试
      console.error(
        `[acp] Litch 的 MCP 桥起不来，这次不挂客户端工具: ${error instanceof Error ? error.message : String(error)}`,
      )
      return { servers: [], key: null }
    }
    const stored =
      agyScoped && threadId ? this.host.store.getMeta(AGY_MANAGER_BRIDGE, threadId) : null
    const existingKey =
      (threadId && this.keys.get(threadId)) ||
      (typeof stored === 'string' && /^[\da-f-]{36}$/.test(stored) ? stored : null)
    const finalSpecs = agyScoped
      ? specs.map((spec) => ({
          ...spec,
          description: compactDescription(spec.description),
          inputSchema: compactManagerSchema(spec),
        }))
      : specs
    const fingerprint = this.specsFingerprint(finalSpecs)
    const confirmedFingerprint =
      agyScoped && existingKey ? this.confirmed.get(existingKey)?.get(generation) : undefined
    // 同一存活 agy 进程已以旧服务名缓存过另一份工具清单时，复用同名服务不会重发 tools/list；
    // 主动撤销旧桥并轮换全新 key 与服务名，迫使同进程立即拉起新桥并加载最新清单。
    const rotate =
      agyScoped &&
      existingKey !== null &&
      confirmedFingerprint !== undefined &&
      confirmedFingerprint !== fingerprint
    if (rotate) this.invalidateBridge(existingKey)
    const key = rotate || !existingKey ? randomUUID() : existingKey
    // agy 同进程的多个 litch 服务会被自动改名，主动使用会话专属名字才能准确认领审批。
    const name = agyScoped
      ? `${MCP_SERVER_NAME}_${key.replaceAll('-', '').slice(0, 12)}`
      : MCP_SERVER_NAME
    const alreadyListed = !rotate && agyScoped && confirmedFingerprint === fingerprint
    const existing = this.bridges.get(key)
    // 同一代次且清单未变时沿用已建桥；切到其他存活代次时按该代次记录还原 listed，不互相覆写。
    if (
      !agyScoped ||
      existing?.generation !== generation ||
      existing.threadId !== threadId ||
      this.specsFingerprint(existing.specs) !== fingerprint
    )
      this.bridges.set(key, {
        threadId,
        name,
        specs: finalSpecs,
        instructions,
        listed: alreadyListed,
        everConnected: false,
        activeSockets: 0,
        generation,
      })
    if (threadId) {
      this.keys.set(threadId, key)
      if (agyScoped && (rotate || stored !== key))
        this.host.store.setMeta(AGY_MANAGER_BRIDGE, threadId, key)
    }
    return {
      key,
      servers: [
        {
          name,
          command: process.execPath,
          args: [BRIDGE_SCRIPT, path, key],
          env: [{ name: BRIDGE_TOKEN_ENV, value: this.secret }],
        },
      ],
    }
  }

  /** agy 可以在 MCP 进程启动失败时仍返回会话号；等它实际读取工具清单才算接通。 */
  async confirmManagerBridge(
    key: string | null,
    options: ConfirmBridgeOptions = {},
  ): Promise<void> {
    const bridge = key ? this.bridges.get(key) : undefined
    if (this.host.agentId !== 'agy' || !key || !bridge?.specs.some(agyScopedTool) || bridge.listed)
      return
    const { signal } = options
    const limitMs =
      typeof options.timeoutMs === 'number' &&
      Number.isFinite(options.timeoutMs) &&
      options.timeoutMs > 0
        ? Math.min(options.timeoutMs, DEFAULT_CONFIRM_MS)
        : DEFAULT_CONFIRM_MS
    if (signal?.aborted) {
      if (this.bridges.get(key) === bridge && !bridge.listed) this.invalidateBridge(key)
      throw new ProtocolError(-32603, '接回会话已取消，未能确认 Antigravity 工具清单。')
    }
    let waiter: BridgeWaiter | null = null
    let onAbort: (() => void) | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false
        const finish = (error?: Error) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (error) reject(error)
          else resolve()
        }
        let deadline = Number.POSITIVE_INFINITY
        // 截止时间只允许向前缩短，防止重复 onSocketsEmpty 或接近原截止时把超时往后延。
        const shortenTimeout = (ms: number, closedEarly: boolean) => {
          const next = Date.now() + ms
          if (next >= deadline) return
          deadline = next
          clearTimeout(timer)
          timer = setTimeout(
            () => finish(new AgyBridgeListTimeoutError(undefined, closedEarly)),
            ms,
          )
        }
        const alreadyClosedEarly = bridge.everConnected && bridge.activeSockets === 0
        shortenTimeout(
          alreadyClosedEarly ? Math.min(limitMs, EARLY_CLOSE_GRACE_MS) : limitMs,
          alreadyClosedEarly,
        )
        waiter = {
          bridge,
          resolve: () => finish(),
          reject: (error) => finish(error),
          onSocketsEmpty: () => {
            if (!settled && bridge.everConnected && bridge.activeSockets === 0 && !bridge.listed)
              shortenTimeout(Math.min(limitMs, EARLY_CLOSE_GRACE_MS), true)
          },
        }
        let waiters = this.listings.get(key)
        if (!waiters) {
          waiters = new Set()
          this.listings.set(key, waiters)
        }
        waiters.add(waiter)
        if (signal) {
          onAbort = () =>
            finish(new ProtocolError(-32603, '接回会话已取消，未能确认 Antigravity 工具清单。'))
          signal.addEventListener('abort', onAbort, { once: true })
        }
      })
    } catch (error) {
      // 超时或取消时撤销未确认的当前桥并清掉持久 key，确保旧桥 socket 释放且下次自动轮换全新服务名。
      if (this.bridges.get(key) === bridge && !bridge.listed) this.invalidateBridge(key)
      throw error
    } finally {
      clearTimeout(timer)
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
      if (waiter) {
        const waiters = this.listings.get(key)
        waiters?.delete(waiter)
        if (waiters && !waiters.size) this.listings.delete(key)
      }
    }
  }

  /** agent 应答了：桥记上会话号。会话没建成（threadId 是 null）的桥作废 */
  bind(key: string | null, threadId: string | null): void {
    if (!key) return
    const bridge = this.bridges.get(key)
    if (!bridge) return
    if (!threadId) {
      if (bridge.threadId && this.keys.get(bridge.threadId) === key)
        this.keys.delete(bridge.threadId)
      this.bridges.delete(key)
      if (!this.confirmed.get(key)?.size) this.confirmed.delete(key)
      return
    }
    bridge.threadId = threadId
    this.keys.set(threadId, key)
    if (this.host.agentId === 'agy' && bridge.name !== MCP_SERVER_NAME)
      this.host.store.setMeta(AGY_MANAGER_BRIDGE, threadId, key)
  }

  /** 关闭或删除会话后撤销旧桥；动态工具定义仍由持久化记录决定是否恢复。 */
  release(threadId: string, keepAgyManager = false): void {
    this.cache.delete(threadId)
    if (keepAgyManager && this.bridge(threadId)?.name.startsWith(`${MCP_SERVER_NAME}_`)) return
    const key = this.keys.get(threadId)
    if (key) {
      this.bridges.delete(key)
      this.confirmed.delete(key)
      this.closeBridgeSockets(key)
    }
    this.keys.delete(threadId)
  }

  // 第一次要挂桥时才开监听。套接字放在临时目录下新建的、只有自己能进的目录里（macOS 的套接字路径
  // 不能超过 104 个字节，状态目录可能很长）；Windows 用命名管道，靠口令挡住别人
  private listen(): Promise<string> {
    this.listening ??= new Promise<string>((resolve, reject) => {
      let path: string
      if (process.platform === 'win32') path = `\\\\.\\pipe\\litch-acp-${randomUUID()}`
      else {
        this.directory = mkdtempSync(join(tmpdir(), 'litch-acp-'))
        path = join(this.directory, 'mcp.sock')
      }
      const server = createServer((socket) => this.accept(socket))
      server.once('error', reject)
      server.listen(path, () => {
        this.server = server
        resolve(path)
      })
    }).catch((error) => {
      this.listening = null
      if (this.directory) rmSync(this.directory, { recursive: true, force: true })
      this.directory = null
      throw error
    })
    return this.listening
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()
    const server = this.server
    this.server = null
    this.listening = null
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()))
    if (this.directory) rmSync(this.directory, { recursive: true, force: true })
    this.directory = null
  }

  // —— 一个桥连上来：头一行是 { key, token }，之后是一行一条的 MCP 消息 ——

  private accept(socket: Socket): void {
    this.sockets.add(socket)
    // 这条桥上还没答完的 tools/call：请求号 → 取消
    const calls = new Map<string, AbortController>()
    let bridge: Bridge | null = null
    let key = ''
    const send = (message: unknown) => {
      if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`)
    }
    const lines = createInterface({ input: socket, crlfDelay: Number.POSITIVE_INFINITY })
    socket.on('error', () => {})
    socket.on('close', () => {
      const closedKey = this.socketKeys.get(socket)
      const closedBridge = this.socketBridges.get(socket)
      this.sockets.delete(socket)
      this.socketKeys.delete(socket)
      this.socketBridges.delete(socket)
      for (const controller of calls.values()) controller.abort()
      calls.clear()
      if (closedBridge) {
        closedBridge.activeSockets = Math.max(0, closedBridge.activeSockets - 1)
        if (closedKey && closedBridge.activeSockets === 0) {
          const waiters = this.listings.get(closedKey)
          if (waiters)
            for (const waiter of [...waiters])
              if (waiter.bridge === closedBridge) waiter.onSocketsEmpty()
        }
      }
    })
    lines.on('line', (line) => {
      if (!line.trim()) return
      let message: any
      try {
        message = JSON.parse(line)
      } catch {
        if (bridge) send(rpcError(null, -32700, '不是 JSON'))
        else socket.destroy()
        return
      }
      if (!bridge) {
        key = String(message?.key ?? '')
        const found = this.bridges.get(key)
        if (message?.token !== this.secret || !found) socket.destroy()
        else {
          bridge = found
          bridge.everConnected = true
          bridge.activeSockets += 1
          this.socketKeys.set(socket, key)
          this.socketBridges.set(socket, bridge)
        }
        return
      }
      // agy 可重用此前的 MCP 子进程；持久会话身份不变，但旧桥的权限快照停止使用。
      const mounted = this.bridges.get(key)
      if (this.host.agentId === 'agy' && bridge.name !== MCP_SERVER_NAME && mounted !== bridge) {
        if (!mounted || !bridge.threadId || bridge.threadId !== mounted.threadId) {
          socket.destroy()
          return
        }
        bridge.activeSockets = Math.max(0, bridge.activeSockets - 1)
        bridge = mounted
        bridge.everConnected = true
        bridge.activeSockets += 1
        this.socketBridges.set(socket, bridge)
      }
      for (const one of Array.isArray(message) ? message : [message])
        this.handle(bridge, key, one, send, calls)
    })
  }

  private handle(
    bridge: Bridge,
    key: string,
    message: any,
    send: (message: unknown) => void,
    calls: Map<string, AbortController>,
  ): void {
    if (message?.method === 'notifications/cancelled') {
      calls.get(String(message.params?.requestId))?.abort()
      return
    }
    // 别的通知（notifications/initialized 这些）、对面答我们的（我们不发请求）都不用管
    if (message?.id === undefined || typeof message?.method !== 'string') return
    const ok = (result: unknown) => send({ jsonrpc: '2.0', id: message.id, result })
    switch (message.method) {
      case 'initialize':
        ok({
          protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: bridge.name, title: 'Litch', version: '1.0.0' },
          ...(bridge.instructions ? { instructions: bridge.instructions } : {}),
        })
        return
      case 'ping':
        ok({})
        return
      case 'tools/list':
        bridge.listed = true
        this.markConfirmed(key, bridge.generation, bridge.specs)
        if (this.bridges.get(key) === bridge) {
          const waiters = this.listings.get(key)
          if (waiters) {
            this.listings.delete(key)
            for (const waiter of [...waiters]) waiter.resolve()
          }
        }
        ok({
          tools: bridge.specs.map((spec) => ({
            name: spec.mcpName,
            description: spec.description,
            inputSchema: spec.inputSchema,
          })),
        })
        return
      case 'tools/call':
        void this.toolsCall(bridge, message, send, calls)
        return
      default:
        send(rpcError(message.id, -32601, `不支持 ${message.method}`))
    }
  }

  private async toolsCall(
    bridge: Bridge,
    message: any,
    send: (message: unknown) => void,
    calls: Map<string, AbortController>,
  ): Promise<void> {
    const name = String(message.params?.name ?? '')
    const spec = bridge.specs.find((entry) => entry.mcpName === name)
    if (!spec) {
      send(rpcError(message.id, -32602, `没有这个工具: ${name}`))
      return
    }
    if (!bridge.threadId) {
      send(rpcError(message.id, -32603, '会话还没建好，稍后再试'))
      return
    }
    const key = String(message.id)
    const controller = new AbortController()
    calls.set(key, controller)
    const token = message.params?._meta?.progressToken
    let progress = 0
    const timer =
      token === undefined
        ? null
        : setInterval(
            () =>
              send({
                jsonrpc: '2.0',
                method: 'notifications/progress',
                params: { progressToken: token, progress: ++progress },
              }),
            PROGRESS_MS,
          )
    try {
      const args = message.params?.arguments ?? {}
      const response = await this.call(bridge.threadId, spec, args, controller.signal)
      send({ jsonrpc: '2.0', id: message.id, result: mcpResult(response) })
    } catch (error) {
      send(rpcError(message.id, -32603, (error as Error).message))
    } finally {
      if (timer) clearInterval(timer)
      calls.delete(key)
    }
  }

  // agent 为这次调用报的 tool_call：有的在调用之前报（Gemini CLI 先报再执行），有的晚一点，等一会儿
  private async claim(live: LiveThread, spec: DynamicToolSpec, args: unknown): Promise<any | null> {
    const threadId = live.projection.thread.id
    const notify = (method: string, params: any) => this.host.notify(threadId, method, params)
    const deadline = Date.now() + CLAIM_MS
    for (;;) {
      const item = live.projection.claimDynamic(spec, args, notify)
      if (item || !live.projection.active) return item
      const left = deadline - Date.now()
      if (left <= 0) return null
      await new Promise<void>((resolve) => {
        const wake = () => {
          this.waiters.delete(wake)
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(wake, left)
        this.waiters.add(wake)
      })
    }
  }

  /** 模型调了一个动态工具：交给执行方，等它答。条目在这里收尾 */
  private async call(
    threadId: string,
    spec: DynamicToolSpec,
    args: unknown,
    signal: AbortSignal,
  ): Promise<ClientToolCallResponse> {
    const live = this.host.live.get(threadId)
    if (!live) throw new Error('会话没有在这个入口上打开')
    const { projection } = live
    const notify = (method: string, params: any) => this.host.notify(threadId, method, params)
    const startedMs = Date.now()
    const item = (await this.claim(live, spec, args)) ?? projection.addDynamic(spec, args, notify)
    const callId = item?.id ?? `call_${randomUUID()}`
    const turnId = projection.active?.id ?? ''
    const response =
      spec.namespace === BACKGROUND_SHELL_NAMESPACE && this.host.shells
        ? await this.runShell(live, spec, args, callId, turnId, signal)
        : await this.deliver(live, spec, args, callId, turnId, signal)
    if (item) projection.finishDynamic(item, response, Date.now() - startedMs, notify)
    return response
  }

  /** 后台 shell 由入口自己执行 */
  private async runShell(
    live: LiveThread,
    spec: DynamicToolSpec,
    args: unknown,
    callId: string,
    turnId: string,
    signal: AbortSignal,
  ): Promise<ClientToolCallResponse> {
    if (
      this.host.agentId === 'agy' &&
      spec.tool === 'start' &&
      !(await approveAgyShell(this.host, live, args, callId, turnId, signal))
    )
      return clientToolFailure(
        'permission',
        'The background command was not approved. No task was started or registered.',
      )
    const shells = this.host.shells as BackgroundShells
    const { thread } = live.projection
    const result = await runShellTool(
      shells,
      {
        threadId: thread.id,
        cwd: thread.cwd,
        tool: spec.tool,
        arguments: args,
        itemId: callId,
        ...(turnId ? { turnId } : {}),
      },
      signal,
    )
    return { success: !result.isError, contentItems: [{ type: 'inputText', text: result.text }] }
  }

  private async deliver(
    live: LiveThread,
    spec: DynamicToolSpec,
    args: unknown,
    callId: string,
    turnId: string,
    signal: AbortSignal,
  ): Promise<ClientToolCallResponse> {
    const threadId = live.projection.thread.id
    const starter =
      live.starter && live.starter.turnId === turnId
        ? (this.host.peers.get(live.starter.peerId) ?? null)
        : null
    const subscribers = this.host.subscribers(threadId)
    let targets: RpcPeer[]
    if (isClientToolNamespace(spec.namespace)) {
      // 客户端工具只交给声明了这个命名空间的连接，挑不出来当场失败，不交给别人
      const namespace = spec.namespace as string
      const executor = pickClientToolExecutor(
        namespace,
        starter,
        subscribers,
        (peer) => this.declared.get(peer.id) ?? NO_CLIENT_TOOLS,
        this.host.peers.values(),
        spec.tool,
      )
      if (!executor) return noClientToolExecutor(namespace)
      targets = [executor]
    } else {
      // 别的动态工具只交给一条连接：发起回合的还连着就给它，否则给最早订阅的那条
      const target = starter ?? subscribers[0]
      if (!target)
        return {
          success: false,
          contentItems: [
            { type: 'inputText', text: '没有连着能执行这个工具的客户端，这次调用没有执行。' },
          ],
        }
      targets = [target]
    }
    try {
      const answer = await this.host.askClient(
        targets,
        threadId,
        'item/tool/call',
        { threadId, turnId, callId, namespace: spec.namespace, tool: spec.tool, arguments: args },
        signal,
      )
      return toolResponse(answer)
    } catch (error) {
      // 执行方断开、回合停止、答复不合格式：这次调用按失败结束，不改交给别的连接
      const message = (error as Error).message
      return isClientToolNamespace(spec.namespace)
        ? clientToolFailure(
            'failed',
            `这次调用没有完成（${message}）。不要原样重试；需要的话先告诉用户发生了什么。`,
          )
        : {
            success: false,
            contentItems: [{ type: 'inputText', text: `工具调用没有完成：${message}` }],
          }
    }
  }
}
