// Antigravity（agy）工具摘要（toolSummary）语言指令：按设备记录的桌面界面语言决定新建会话是否注入。
//
// 规则：
// - 仅接受白名单语言代码（zh-CN / en），绝不凭未校验字符串拼接任意系统指令；
// - 英文（en）或未知/未设置时不向模型注入任何本项提示；
// - 复用既有的无工具动态工具命名空间（与 litch_presentation 同构），不挂 MCP 桥，仅作用于 agy 新建会话；
// - 仅桌面端经设备扩展 uiLanguage 在握手与新建请求附带可选字段 litchUiLanguage，由设备消费并剥离，绝不透传引擎。
import type { ClientToolNamespaceSpec } from './client-tools.mjs'

/** 设备扩展名：允许桌面端在握手与新建请求上附带可选 litchUiLanguage 字段（仅设备消费）。 */
export const UI_LANGUAGE_EXTENSION = 'uiLanguage'

/** 握手能力与新建请求上的可选白名单语言字段名（设备消费后剥离，绝不透传给引擎）。 */
export const UI_LANGUAGE_FIELD = 'litchUiLanguage'

/** 不带工具、仅带固定 instructions 的命名空间，复用 agy 系统提示追加机制。 */
export const TOOL_SUMMARY_NAMESPACE = 'litch_tool_summary'

/** 白名单界面语言。当前仅 zh-CN 注入 toolSummary 指令，en 表示不注入。 */
export type UiLanguage = 'zh-CN' | 'en'

/** 桌面新建请求上可选的界面语言字段（仅声明 uiLanguage 扩展时携带，由设备消费并剥离）。 */
export interface UiLanguageSelection {
  [UI_LANGUAGE_FIELD]?: UiLanguage
}

/** 简体中文的 toolSummary 提示短句。 */
export const TOOL_SUMMARY_ZH_CN = '所有工具调用的 tool summary（toolSummary）都必须使用简体中文。'

/** 仅认可白名单语言码；其他任意值归为 null（按缺省不注入处理）。 */
export function normalizeUiLanguage(value: unknown): UiLanguage | null {
  return value === 'zh-CN' || value === 'en' ? value : null
}

/** 根据白名单语言返回固定的内置 toolSummary 指令；英文与未知均返回 null。 */
export function toolSummaryInstruction(language: unknown): string | null {
  return language === 'zh-CN' ? TOOL_SUMMARY_ZH_CN : null
}

/** 构造 agy 使用的无工具命名空间；英文与未知返回 null。 */
export function toolSummarySpec(language: unknown): ClientToolNamespaceSpec | null {
  const instructions = toolSummaryInstruction(language)
  if (!instructions) return null
  return {
    type: 'namespace',
    name: TOOL_SUMMARY_NAMESPACE,
    description:
      'Language preference for Antigravity tool call summaries. This namespace has no tools.',
    tools: [],
    instructions,
  }
}

export function isToolSummarySpec(spec: unknown): boolean {
  return (
    typeof spec === 'object' &&
    spec !== null &&
    (spec as { name?: unknown }).name === TOOL_SUMMARY_NAMESPACE
  )
}

/** 校验 litch_tool_summary 命名空间是否严格符合内置白名单（无工具且指令逐字匹配）。 */
export function isValidToolSummarySpec(spec: unknown): boolean {
  if (!isToolSummarySpec(spec)) return false
  const entry = spec as { type?: unknown; tools?: unknown; instructions?: unknown }
  return (
    entry.type === 'namespace' &&
    Array.isArray(entry.tools) &&
    entry.tools.length === 0 &&
    entry.instructions === TOOL_SUMMARY_ZH_CN
  )
}

/** 移除所有 litch_tool_summary 项（用于非 agy 引擎、受限会话或英文/默认不注入）。 */
export function withoutToolSummarySpec(tools: readonly unknown[]): unknown[] {
  return tools.filter((spec) => !isToolSummarySpec(spec))
}

/** 先清除旧项再按白名单语言追加 0 或 1 份，避免重复叠加。 */
export function withToolSummaryLanguage(tools: readonly unknown[], language: unknown): unknown[] {
  const cleaned = withoutToolSummarySpec(tools)
  const spec = toolSummarySpec(language)
  return spec ? [...cleaned, spec] : cleaned
}
