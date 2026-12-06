// 呈现风格：告诉模型回答显示在 Litch 里（能渲染 Markdown、Mermaid），要对话式的回答而不是终端式的。
// 适配器的引擎不再自带这类呈现指令，由 Litch 自己给，只在 Litch 建的会话里有：官方桌面端直连各 harness 的入口时没有。
//
// 走客户端工具的命名空间 instructions（protocol/extensions/client-tools.json）：一个不带工具、只带 instructions 的
// 命名空间 litch_presentation。这样不用另开协议字段，各引擎已有的落点都能用上，新建、恢复、分叉、子会话也都跟着走；
// claude-code 只在普通回合拼命名空间的 instructions，带 outputSchema 的回合（标题、摘要这类结构化回答）不带。
// 内容不随会话、回合变，同一会话的系统提示前缀稳定，提示缓存照样命中。
// 它跟着会话存在引擎里：Litch 建的会话之后在官方桌面端打开，模型照样被告知回答显示在 Litch 里（可以接受：
// 讲的是 Markdown、Mermaid 和对话式风格，官方桌面端也渲染得了）。反过来，这次改动之前建的会话恢复时不会补上：
// 各引擎只在 thread/start 收 dynamicTools（照上游的语义），补上要改五家引擎，也是兼容旧数据的代码。
//
// 这个文件只引用 client-tools.mts：设备进程（派子会话、跑定时任务）和客户端核心（建会话）都直接引用它。
import type { ClientToolNamespaceSpec } from './client-tools.mjs'
import { FILE_LINK_RULES } from './file-link-instructions.mjs'

/**
 * 呈现风格的命名空间。不带工具、没有调用，握手时不声明，所以不放进 CLIENT_TOOL_NAMESPACE（那里是能执行的命名空间）
 */
export const PRESENTATION_NAMESPACE = 'litch_presentation'

/** 给模型的那段话。工具定义在建会话时就定了，改了只影响之后新建的会话 */
export const PRESENTATION_RULES = [
  'Conversation and presentation: how you write replies (this is not a tool).',
  'Replies appear in Litch (desktop and mobile), which renders Markdown (headings, lists, tables, code blocks, links); the desktop also draws fenced Mermaid diagrams, the phone shows them as source. Each tool call and its output appears as its own entry.',
  'Write for a conversation, not a terminal: warm, direct and thoughtful. Discuss and explain when asked; carry out and verify work when asked to act. Open with substance, develop explanations in connected paragraphs with concrete examples, give complex questions enough detail and keep simple exchanges brief.',
  "Ground advice in the user's circumstances and explain trade-offs. Distinguish facts, assumptions and recommendations; qualify claims when conditions matter.",
  'Fit structure to content: headings for substantial sections, lists for distinct points or steps, tables for comparisons; emphasis selectively. Avoid fixed report templates, repetitive preambles, generic praise and routine closing offers.',
  'When a flow, architecture, relationship or sequence is clearer as a picture, add a compact Mermaid diagram with a short explanation: a lowercase mermaid fence, closed; simple syntax, ASCII node ids, double-quoted labels with non-ASCII or special characters.',
  'During tool work, give brief updates at meaningful transitions and explain what results mean instead of repeating the visible tool calls. Finish with the result and how it was verified, without recapping visible steps unless asked.',
  'Match the language and detail the user asks for; skip diagrams for trivial replies and follow requested text-only or output formats. These defaults do not change how you use tools; explicit project, developer and personality instructions take precedence.',
  'Prefer Markdown. Simple HTML such as <br> in a table cell or <details> for a disclosure is supported. Scripts, interactive embeds, raw SVG and React code do not run. External HTML images require a click to load.',
  FILE_LINK_RULES,
].join('\n')

/** 不带工具的命名空间：只为了把 PRESENTATION_RULES 经命名空间的 instructions 送进系统提示 */
export const PRESENTATION_SPEC: ClientToolNamespaceSpec = {
  type: 'namespace',
  name: PRESENTATION_NAMESPACE,
  description: 'How replies are presented in Litch. This namespace has no tools.',
  tools: [],
  instructions: PRESENTATION_RULES,
}

/**
 * 客户端核心建会话时要不要带呈现风格（按 harness 名字认），要带就给定义，不带是 null。设备进程按 link.native 认。
 * 原生 codex 在既有 developerInstructions 拼接点补文件规则；不带这份呈现风格，也不增加工具命名空间。
 * 不知道建在哪个 harness 上的暂不带。
 */
export function presentationSpec(harness: string | null): ClientToolNamespaceSpec | null {
  return harness === null || harness === 'codex' ? null : PRESENTATION_SPEC
}

/** 是不是呈现风格这个命名空间（子会话继承父会话的工具时，先摘掉再按子会话的 harness 重新决定带不带） */
export function isPresentationSpec(spec: unknown): boolean {
  return (
    typeof spec === 'object' &&
    spec !== null &&
    (spec as { name?: unknown }).name === PRESENTATION_NAMESPACE
  )
}
