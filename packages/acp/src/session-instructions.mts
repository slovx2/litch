// Litch 给会话的规矩（动态工具各命名空间的 instructions，client-tools.mts 的 toolInstructions）怎么交给 agent。
//
// 默认放在 Litch MCP 服务 initialize 应答的 instructions 里，读不读看 agent：agy 不读。
// agent 握手时声明了 agentCapabilities._meta.antigravity.systemPrompt.append（agy 有；按能力判断，不按版本）的，
// 改在 _meta.antigravity.systemPrompt.append 里交，agy 把它接在系统提示末尾；这时 MCP 服务不再带这段，
// 只有规矩没有工具的命名空间也不再挂 MCP 服务。
//
// 实测（隔离 HOME、回环假模型）：
//   - session/new 带的这段存进会话底座：换了进程，session/resume、session/load 不带也还在，且无法擦除；
//   - session/resume、session/load 带的属于当次接上的 TurnOverlay，下一次 session/resume 会干净覆写，
//     常态轮次与 /compact 前后不会产生重复或漂移。
// 因此当 agy 同时声明 systemPromptAppend 和 resume 时，新建会话采用“空底座”：
//   - session/new 不传 _meta.antigravity.systemPrompt.append，记下 SYSTEM_PROMPT_OVERLAY；
//   - 建会话收尾与每次接回（session/resume / session/load）经 _meta 传入最新完整 TurnOverlay；
//   - 改造前已在 session/new 落盘旧提示的存量会话仍保留 SYSTEM_PROMPT_META，不支持原地覆写，需换会话切入空底座。

/** 适配器库里的记号：这个存量会话建的时候已经把规矩存进 agent 会话底座，不可原地覆写 */
export const SYSTEM_PROMPT_META = 'systemPrompt'

/** 适配器库里的记号：这个会话以空底座创建，全量规矩经 session/resume TurnOverlay 注入并支持原地热更 */
export const SYSTEM_PROMPT_OVERLAY = 'systemPromptOverlay'

/** session/new 等请求里带规矩的那段 _meta；没有规矩时是空对象 */
export function systemPromptMeta(text: string): { _meta?: Record<string, unknown> } {
  return text ? { _meta: { antigravity: { systemPrompt: { append: text } } } } : {}
}
