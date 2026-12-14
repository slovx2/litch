// ACP 的工具调用（tool_call、tool_call_update）怎么变成 Codex 的条目。
// ACP 不告诉我们工具叫什么，只给一个给人看的标题和一个大类（kind）：
//   execute                → commandExecution（命令）
//   edit、delete、move     → fileChange（改文件；内容里的 diff 就是改动）
//   别的（read、search、fetch、think、switch_mode、other）→ mcpToolCall，server 记成 harness 的标识，tool 是标题
//   例外：agy 的 call_mcp_tool 虽报 execute，仍是 mcpToolCall，server、tool、参数取自 rawInput（见 agyMcpCall）
// 条目一旦开始，种类就不再变（后来的更新改了 kind 也不换种类，只更新内容）。
import { createTwoFilesPatch } from 'diff'

export type ItemStatus = 'inProgress' | 'completed' | 'failed' | 'declined'
export type AcpPlanStep = { step: string; status: 'pending' | 'inProgress' | 'completed' }

const FILE_KINDS = new Set(['edit', 'delete', 'move'])

const nonEmpty = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

const positiveInt = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null

/** 工具调用的输入参数对象：优先 rawInput，缺省时看 args */
export function rawToolInput(update: any): Record<string, unknown> | null {
  for (const source of [update?.rawInput, update?.args])
    if (source && typeof source === 'object' && !Array.isArray(source))
      return source as Record<string, unknown>
  return null
}

/** 路径取文件名（兼容 POSIX 与 Windows 分隔符，忽略末尾斜杠） */
function shortFileName(raw: string): string {
  const cleaned = raw.trim().replace(/[\\/]+$/, '')
  if (!cleaned) return ''
  const name = cleaned.split(/[\\/]/).pop() ?? cleaned
  return name || cleaned
}

/** 命令条目上的原始命令字符串：优先 rawInput / args 中的 command/cmd/CommandLine */
export function rawCommandOf(update: any): string | null {
  const input = rawToolInput(update)
  for (const raw of [input?.command, input?.cmd, input?.CommandLine]) {
    if (Array.isArray(raw)) {
      const joined = raw.map(String).join(' ').trim()
      if (joined) return joined
    }
    const text = nonEmpty(raw)
    if (text) return text
  }
  return null
}

/** 命令条目上的命令：agent 给的原始参数里有命令就用它，没有就用标题 */
function commandOf(update: any): string {
  return rawCommandOf(update) ?? String(update.title ?? '')
}

/** 命令条目上的可读摘要：优先 toolSummary，回退 toolAction；不覆盖原始命令 */
export function commandSummaryOf(update: any): string | null {
  const input = rawToolInput(update)
  return (
    nonEmpty(update?.rawInput?.toolSummary) ??
    nonEmpty(update?.args?.toolSummary) ??
    nonEmpty(input?.toolSummary) ??
    nonEmpty(update?.rawInput?.toolAction) ??
    nonEmpty(update?.args?.toolAction) ??
    nonEmpty(input?.toolAction)
  )
}

/** 是否为 update_steps 计划清单工具（转成 turn/plan/updated，不留普通工具条目） */
export function isUpdateSteps(update: any): boolean {
  if (update?.name === 'update_steps') return true
  const title = nonEmpty(update?.title)
  return title !== null && /^(?:run\s+)?update_steps$/i.test(title)
}

/** 从 update_steps 的 rawInput/args 提取标准计划步骤列表 */
export function planStepsFromUpdate(update: any): AcpPlanStep[] | null {
  const raw = update?.rawInput?.steps ?? update?.args?.steps
  if (!Array.isArray(raw)) return null
  return raw
    .filter((entry: any) => entry && typeof entry === 'object')
    .map((entry: any): AcpPlanStep => {
      const state = String(entry.status ?? 'pending')
      const status: AcpPlanStep['status'] =
        state === 'in_progress' || state === 'inProgress'
          ? 'inProgress'
          : state === 'done' || state === 'completed' || state === 'skipped'
            ? 'completed'
            : 'pending'
      return {
        step: String(entry.title ?? entry.step ?? entry.content ?? '').trim(),
        status,
      }
    })
    .filter((entry) => entry.step.length > 0)
}

/** 是否为读文件工具（read_file 或 kind === 'read'） */
export function isReadTool(update: any): boolean {
  return update?.kind === 'read' || update?.name === 'read_file'
}

/** 是否为需要按参数规范化标题的内置工具（不受后续裸 title 覆盖） */
export function isNormalizedTool(update: any): boolean {
  return isReadTool(update) || update?.name === 'invoke_subagent' || update?.name === 'run_workflow'
}

/** 读文件工具的规范化标题：`Read <文件名>[ #L<起>[-<止>]]` */
function readToolTitle(update: any): string {
  const input = rawToolInput(update)
  const location = Array.isArray(update?.locations) ? update.locations[0] : null
  const rawPath =
    nonEmpty(location?.path) ??
    nonEmpty(input?.Path) ??
    nonEmpty(input?.path) ??
    nonEmpty(input?.file_path) ??
    (() => {
      const title = nonEmpty(update?.title)
      if (!title) return null
      const match = /^file\s+(.+)$/i.exec(title)
      return match?.[1]?.trim() || null
    })()
  const name = rawPath ? shortFileName(rawPath) : ''
  const start =
    positiveInt(input?.StartLine) ?? positiveInt(input?.start_line) ?? positiveInt(location?.line)
  const end = positiveInt(input?.EndLine) ?? positiveInt(input?.end_line)
  const range = start ? (end && end !== start ? ` #L${start}-${end}` : ` #L${start}`) : ''
  return name ? `Read ${name}${range}` : 'Read'
}

/** 规范化内置工具的显示标题；非内置工具返回 null */
export function normalizedToolTitle(update: any): string | null {
  if (isReadTool(update)) return readToolTitle(update)
  const input = rawToolInput(update)
  if (update?.name === 'invoke_subagent') {
    return nonEmpty(input?.Role) ?? nonEmpty(input?.role)
  }
  if (update?.name === 'run_workflow') {
    return nonEmpty(input?.Description) ?? nonEmpty(input?.description)
  }
  return null
}

/** 网页搜索工具的查询词 */
export function webSearchQueryOf(update: any): string {
  const input = rawToolInput(update)
  return nonEmpty(input?.query) ?? nonEmpty(input?.Query) ?? nonEmpty(update?.title) ?? ''
}

/** 是否为网页搜索工具（投影为标准 webSearch 条目） */
export function isWebSearchTool(update: any): boolean {
  return update?.name === 'search_web'
}

/** ACP 的工具状态换成条目的状态；没给的算还在进行 */
export function itemStatus(status: unknown): ItemStatus {
  if (status === 'completed') return 'completed'
  if (status === 'failed') return 'failed'
  return 'inProgress'
}

/** 内容块里能当文字看的部分 */
export function blockText(block: any): string {
  if (!block || typeof block !== 'object') return ''
  if (block.type === 'text') return String(block.text ?? '')
  if (block.type === 'resource_link')
    return `[${block.title ?? block.name ?? block.uri}](${block.uri})`
  if (block.type === 'resource' && typeof block.resource?.text === 'string')
    return block.resource.text
  return ''
}

/** 工具调用内容里的文字（type 为 content 的那几段），按段连起来 */
export function contentText(content: unknown): string {
  return (Array.isArray(content) ? content : [])
    .filter((entry: any) => entry?.type === 'content')
    .map((entry: any) => blockText(entry.content))
    .filter(Boolean)
    .join('\n')
}

/**
 * agy 1.5.26 起 MCP 工具改由通用的 call_mcp_tool 按需调用：上报为 execute，标题 `MCP Tool <工具名>`，
 * rawInput 是 {ServerName, ToolName, Arguments}。标题和 ToolName 对得上才算，普通命令借不了这个形状。
 */
export function agyMcpCall(
  update: any,
): { server: string; tool: string; arguments: unknown } | null {
  const input = update?.rawInput
  if (!input || typeof input !== 'object') return null
  const { ServerName: server, ToolName: tool } = input
  if (typeof server !== 'string' || !server || typeof tool !== 'string' || !tool) return null
  if (update.title !== `MCP Tool ${tool}`) return null
  return { server, tool, arguments: input.Arguments ?? {} }
}

/** 构造工具参数快照：优先 rawInput，其次 args，读文件仅带 locations 时补出完整路径 */
export function toolInputSnapshot(update: any): unknown {
  if (update?.rawInput !== undefined) return update.rawInput
  if (update?.args !== undefined) return update.args
  const path = Array.isArray(update?.locations) ? nonEmpty(update.locations[0]?.path) : null
  return path ? { path } : {}
}

export function toolItem(id: string, update: any, cwd: string, server: string): any {
  const kind = String(update.kind ?? 'other')
  const status = itemStatus(update.status)
  const lazy = agyMcpCall(update)
  if (lazy)
    return {
      type: 'mcpToolCall',
      id,
      server: lazy.server,
      tool: lazy.tool,
      status,
      arguments: lazy.arguments,
      result: null,
      error: null,
      durationMs: null,
    }
  if (isWebSearchTool(update)) {
    const query = webSearchQueryOf(update)
    return {
      type: 'webSearch',
      id,
      query,
      action: { type: 'search', query: query || null, queries: null },
      results: null,
    }
  }
  if (kind === 'execute') {
    const input = rawToolInput(update)
    const summary = commandSummaryOf(update)
    return {
      type: 'commandExecution',
      id,
      command: commandOf(update),
      cwd: typeof input?.cwd === 'string' ? input.cwd : cwd,
      processId: null,
      source: 'agent',
      status,
      commandActions: [],
      aggregatedOutput: null,
      exitCode: null,
      durationMs: null,
      ...(summary ? { litchSummary: summary } : {}),
    }
  }
  if (FILE_KINDS.has(kind)) return { type: 'fileChange', id, status, changes: [] }
  return {
    type: 'mcpToolCall',
    id,
    server,
    tool: normalizedToolTitle(update) ?? String(update.title ?? update.name ?? kind),
    status,
    arguments: toolInputSnapshot(update),
    result: null,
    error: null,
    durationMs: null,
  }
}

/** 一处改动：协议里 add 带文件的全文，delete 带原来的内容，update 带 unified diff */
export function fileChangeOf(
  path: string,
  oldText: string | null,
  newText: string,
  deleted = false,
): any {
  if (deleted) return { path, kind: { type: 'delete' }, diff: oldText ?? '' }
  if (oldText === null) return { path, kind: { type: 'add' }, diff: newText }
  return {
    path,
    kind: { type: 'update', move_path: null },
    diff: createTwoFilesPatch(path, path, oldText, newText),
  }
}

/** 工具内容里的 diff 段换成改动；同一个文件出现几次的，后来的为准 */
export function diffChanges(content: unknown, deleted: boolean): any[] {
  const changes = new Map<string, any>()
  for (const entry of Array.isArray(content) ? content : [])
    if (entry?.type === 'diff' && typeof entry.path === 'string')
      changes.set(
        entry.path,
        fileChangeOf(
          entry.path,
          typeof entry.oldText === 'string' ? entry.oldText : null,
          String(entry.newText ?? ''),
          deleted,
        ),
      )
  return [...changes.values()]
}

/** 工具内容里提到的终端（agent 用我们的终端跑命令时会把终端挂在调用上） */
export function terminalIds(content: unknown): string[] {
  return (Array.isArray(content) ? content : [])
    .filter((entry: any) => entry?.type === 'terminal' && typeof entry.terminalId === 'string')
    .map((entry: any) => entry.terminalId)
}

/** 命令的退出码：agent 的原始输出里有就用，没有就按成败算 */
export function exitCodeOf(rawOutput: any, failed: boolean): number {
  for (const value of [rawOutput?.exitCode, rawOutput?.exit_code, rawOutput?.metadata?.exit])
    if (typeof value === 'number' && Number.isInteger(value)) return value
  return failed ? 1 : 0
}

/** 原始输出里能当命令输出的文字（agent 没在内容里给时用） */
export function rawOutputText(rawOutput: any): string {
  if (typeof rawOutput === 'string') return rawOutput
  for (const value of [rawOutput?.output, rawOutput?.stdout])
    if (typeof value === 'string') return value
  return ''
}

/** MCP 条目的结果：内容块换成文字段，原始输出是对象的放进结构化内容 */
export function mcpResult(update: any): any {
  const content = (Array.isArray(update.content) ? update.content : [])
    .filter((entry: any) => entry?.type === 'content')
    .map((entry: any) =>
      entry.content?.type === 'image'
        ? { type: 'image', data: entry.content.data, mimeType: entry.content.mimeType }
        : { type: 'text', text: blockText(entry.content) },
    )
    .filter((entry: any) => entry.type === 'image' || entry.text)
  const raw = update.rawOutput
  return {
    content,
    structuredContent: raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null,
    _meta: null,
  }
}
