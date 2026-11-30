// 工具加载情况（扩展名 toolLoading）：Claude 会话这一次 CLI 进程里 Litch 自己的工具怎么加载——交给原生工具搜索
// 还是全部常驻、常驻的原因，各组常驻和按需的数量与字节。只有数量和字节，不含工具说明原文。
// 新增的东西只发给声明了这个扩展的连接。定义的原文在仓库根目录 protocol/extensions/tool-loading.json。
//
// 这个文件不引用别的文件：各个入口、设备进程和客户端核心都直接引用它。

/** search：按需工具交给 CLI 的原生工具搜索；upfront：全部常驻 */
export type ToolLoadingStrategy = 'search' | 'upfront'

/** auto 下全部常驻的原因 */
export type ToolSearchFallback =
  /** 关了实验能力（CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS） */
  | 'betasDisabled'
  /** Bedrock、Vertex、Foundry 云路由 */
  | 'cloud'
  /** ENABLE_TOOL_SEARCH 明确关掉或写了无效值 */
  | 'searchDisabled'
  /** Claude 3 系列模型 */
  | 'model'

/** 一组工具（命名空间；目标、权限工具是 goal-tools、permission-tools） */
export interface ToolGroupFootprint {
  group: string
  tools: number
  /** 按发给模型的工具定义（完整工具名、说明、参数结构）序列化后的 UTF-8 字节 */
  bytes: number
  /** upfront 每次请求都带；onDemand 交给工具搜索，用到时才加载 */
  state: 'upfront' | 'onDemand'
}

/** 会话对象上的 `litchToolLoading`，也是变化通知的主体 */
export interface LitchToolLoading {
  /** 设置里的模式（harness.claude-code.toolLoading） */
  mode: 'auto' | 'on' | 'off'
  strategy: ToolLoadingStrategy
  /** auto 下全部常驻的原因；其余是 null */
  fallback: ToolSearchFallback | null
  /** 用户没设 ENABLE_TOOL_SEARCH，Litch 起 CLI 时替它补了 true */
  searchEnabledByLitch: boolean
  groups: ToolGroupFootprint[]
}

/** 起新的 CLI 进程时整份重发，只发给声明了扩展的连接 */
export interface ToolLoadingChangedNotification {
  threadId: string
  toolLoading: LitchToolLoading
}

export const TOOL_LOADING_NOTIFICATION = {
  changed: 'litch/thread/toolLoading/changed',
} as const

/** 常驻（每次请求都带）的合计 */
export function residentTools(loading: LitchToolLoading): { tools: number; bytes: number } {
  let tools = 0
  let bytes = 0
  for (const group of loading.groups)
    if (group.state !== 'onDemand') {
      tools += group.tools
      bytes += group.bytes
    }
  return { tools, bytes }
}

/** 按需工具合计 */
export function onDemandTools(loading: LitchToolLoading): { tools: number; bytes: number } {
  let tools = 0
  let bytes = 0
  for (const group of loading.groups)
    if (group.state === 'onDemand') {
      tools += group.tools
      bytes += group.bytes
    }
  return { tools, bytes }
}
