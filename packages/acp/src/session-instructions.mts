// Litch 给会话的规矩（动态工具各命名空间的 instructions，client-tools.mts 的 toolInstructions）怎么交给 agent。
//
// 默认放在 Litch MCP 服务 initialize 应答的 instructions 里，读不读看 agent：agy 不读。
// agent 握手时声明了 agentCapabilities._meta.antigravity.systemPrompt.append（agy 有；按能力判断，不按版本）的，
// 改在 session/new、session/resume、session/load、session/fork 的 _meta.antigravity.systemPrompt.append 里交，
// agy 把它接在系统提示末尾；这时 MCP 服务不再带这段，只有规矩没有工具的命名空间也不再挂 MCP 服务。
//
// 实测（agy 1.5.18、1.5.22，隔离 HOME、回环假模型）：
//   - session/new 带的这段存进会话：换了进程，session/resume、session/load 不带也还在；
//   - session/resume、session/load 带的只管这一次接上，下一次接上换成那一次带的；
//     和建会话时存的同文只算一份，异文两段都在。
// 所以建会话时交一次并记下（SYSTEM_PROMPT_META）；没记下的（以前建的、建时 agent 还不支持的）每次接上都交。
// 建会话时存下的那段之后不再换：Litch 升级后规矩变了，这类会话仍是建时那份，免得新旧两份同时在。

/** 适配器库里的记号：这个会话建的时候已经把规矩交给 agent 存下了 */
export const SYSTEM_PROMPT_META = 'systemPrompt'

/** session/new 等请求里带规矩的那段 _meta；没有规矩时是空对象 */
export function systemPromptMeta(text: string): { _meta?: Record<string, unknown> } {
  return text ? { _meta: { antigravity: { systemPrompt: { append: text } } } } : {}
}
