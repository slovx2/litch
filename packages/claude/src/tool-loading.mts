// CHA 工具加载策略。调用方的逐工具声明优先；未声明时才用可配置的命名空间默认值。

export const TOOL_LOADING_MODE = 'CHA_CLAUDE_TOOL_LOADING'
export const TOOL_LOADING_OVERRIDES = 'CHA_CLAUDE_TOOL_LOADING_OVERRIDES'
export const DEFAULT_DEFERRED_NAMESPACES = [
  'litch_browser',
  'litch_computer',
  'litch_tasks',
  'litch_repository',
  'litch_config',
] as const
export type LoadingMode = 'auto' | 'on' | 'off'
export type ToolLoading = (
  namespace: string | undefined,
  name: string,
  declaration?: {
    deferLoading?: unknown
    defer_loading?: unknown
  },
) => boolean

/** 两种字段同时存在时以规范的 camelCase 为准；不把字符串当作布尔。 */
export function declaredToolLoading(declaration?: {
  deferLoading?: unknown
  defer_loading?: unknown
}): boolean | undefined {
  if (typeof declaration?.deferLoading === 'boolean') return declaration.deferLoading
  if (typeof declaration?.defer_loading === 'boolean') return declaration.defer_loading
  return undefined
}

export function loadingOverrides(value: string | undefined): Map<string, boolean> {
  const result = new Map<string, boolean>()
  for (const entry of value?.split(',') ?? []) {
    if (!entry.trim()) continue
    const match = /^\s*([\w-]+(?:\.[\w-]+)?)\s*=\s*(always|defer)\s*$/.exec(entry)
    if (!match)
      throw new Error(
        `${TOOL_LOADING_OVERRIDES} 格式无效：请用 namespace=always 或 namespace.tool=defer，逗号分隔`,
      )
    const key = match[1]
    if (key) result.set(key, match[2] === 'defer')
  }
  return result
}

export function toolLoadingMode(env: NodeJS.ProcessEnv): LoadingMode {
  const mode = env[TOOL_LOADING_MODE]?.trim() || 'auto'
  if (mode !== 'auto' && mode !== 'on' && mode !== 'off')
    throw new Error(`${TOOL_LOADING_MODE} 只能是 auto、on 或 off`)
  return mode
}

const truthy = (value: string | undefined) => /^(1|true|yes|on)$/i.test(value?.trim() ?? '')
const enabledSearch = (value: string) =>
  value === 'true' || value === 'auto' || /^auto:(?:100|\d{1,2})$/.test(value)

/**
 * auto 默认分层，只在明确不会搜索的环境全部常驻：关闭实验能力、Bedrock/Vertex/Foundry 云路由、
 * ENABLE_TOOL_SEARCH 为 false 或无效值、Claude 3 系列模型。
 * - 不看 CLI 版本：Litch 支持的 CLI 早已带工具搜索。
 * - 不看 ANTHROPIC_BASE_URL：CLI 自 2.1.304 起对自定义网关默认开搜索，2.1.305 起网关回 400/422 时自动不带搜索重试。
 * - 模型只排除 claude-3 系列（CLI 自身的不支持名单）。别名、未选模型（CLI 用默认代）、任何 claude- 模型，
 *   以及网关上不叫 claude 的模型都放行：搜索开不开最终由 CLI 判定，CLI 不搜索时未标 alwaysLoad 的工具
 *   照样全部加载，放行的代价只是启动提示里多一段按需工具说明；多挡一层则每次请求白付全部工具定义。
 */
export function toolSearchAvailable(env: NodeJS.ProcessEnv, model: string | null): boolean {
  if (truthy(env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS)) return false
  if (
    ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].some((key) =>
      truthy(env[key]),
    )
  )
    return false
  const search = env.ENABLE_TOOL_SEARCH?.trim().toLowerCase() ?? ''
  if (search && !enabledSearch(search)) return false
  return !/^claude-3(?:[-.]|$)/i.test(model?.trim() ?? '')
}

export function toolLoadingPolicy(env: NodeJS.ProcessEnv, model: string | null): ToolLoading {
  const mode = toolLoadingMode(env)
  const overrides = loadingOverrides(env[TOOL_LOADING_OVERRIDES])
  const enabled = mode === 'on' || (mode === 'auto' && toolSearchAvailable(env, model))
  return (namespace, name, declaration) => {
    // true/false 都是明确的逐工具选择；字符串等无效值不当作授权。
    const declared = declaredToolLoading(declaration)
    if (declared !== undefined) return declared
    if (!enabled) return false
    return (
      overrides.get(`${namespace ?? 'functions'}.${name}`) ??
      overrides.get(namespace ?? 'functions') ??
      DEFAULT_DEFERRED_NAMESPACES.some((value) => value === namespace)
    )
  }
}

export const toolLoadingMeta = (deferred: boolean) =>
  deferred ? {} : { _meta: { 'anthropic/alwaysLoad': true } }

/** 只列实际注册且按需的工具，不依赖 skill 是否安装；哈希 MCP 名称通过说明里的原始 namespace 检索。 */
export function deferredToolHint(tools: Array<{ namespace?: string; name: string }>): string {
  if (!tools.length) return ''
  const groups = [...new Set(tools.map((tool) => tool.namespace ?? 'functions'))]
  return `\n\n# Tools available on demand\nAdditional tools are available in: ${groups.join(', ')}. Use ToolSearch with the namespace and task keywords to load their definitions before calling them. If ToolSearch is unavailable, use the tools already provided. Browser and computer tools retain their skill/guide instructions and approval requirements.`
}
