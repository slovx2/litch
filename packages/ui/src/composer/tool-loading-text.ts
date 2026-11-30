// Claude 会话里 Litch 工具的加载情况怎么写成字（ContextMeter.tsx 和手机端用）：怎么加载、为什么不能用原生工具搜索、
// 常驻多少。不碰界面，测试直接引用
import type { SessionSummary } from '@litch/core'
import type { Translator } from '../i18n/index.ts'

type ToolLoading = NonNullable<SessionSummary['toolLoading']>

/** 字节写成 KB，一位小数（43,159 → 42.1 KB） */
export function shortBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
}

export interface ToolLoadingText {
  /** 常驻（每次请求都带）的 Litch 工具：数量和大小 */
  resident: string
  /** 怎么加载；原生搜索用不上时带原因 */
  how: string
  /** 还没加载的按需工具；没有是 null */
  onDemand: string | null
  /** Litch 替用户补了 ENABLE_TOOL_SEARCH=true 时的提示；没补是 null */
  searchHint: string | null
}

export function toolLoadingText(loading: ToolLoading, t: Translator): ToolLoadingText {
  let tools = 0
  let bytes = 0
  let pendingTools = 0
  const pendingGroups = new Set<string>()
  for (const group of loading.groups) {
    if (group.state === 'onDemand') {
      pendingTools += group.tools
      pendingGroups.add(group.group)
    } else {
      tools += group.tools
      bytes += group.bytes
    }
  }
  const reason = loading.fallback ? t(`context.tools.why.${loading.fallback}`) : null
  const how = t(`context.tools.how.${loading.strategy}`)
  return {
    resident: t('context.tools.resident', { n: tools, size: shortBytes(bytes) }),
    how: reason ? t('context.tools.because', { how, reason }) : how,
    onDemand: pendingTools
      ? t('context.tools.onDemand', { n: pendingTools, groups: [...pendingGroups].join(', ') })
      : null,
    searchHint: loading.searchEnabledByLitch ? t('context.tools.searchHint') : null,
  }
}
