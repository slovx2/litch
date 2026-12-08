// agy 的手动压缩（thread/compact/start，AcpServer.compact）。ACP v1 没有压缩方法；agy 把 /compact 当斜杠命令：
// 回合里交一条只有“/compact”的 session/prompt，agy 请模型写一份接续摘要、拿它换掉历史，然后回 end_turn。
//
// 实测（agy 1.5.18、1.5.22，隔离 HOME、回环假模型）：
//   - 压缩时不推正文，摘要不给客户端；压完可能报一次 usage_update（压完的占用）；
//   - 换了进程、会话刚接上还没发过话，也能直接压；
//   - 会话里还什么都没有时，agy 把“/compact”当普通的话交给模型，所以没有回合的会话不压，直接拒绝；
//   - 回放历史里“/compact”是一条用户的话（适配器经手的会话以适配器库里的回合为准，不受影响）。
//
// 能力按会话的命令清单判断，不按固定版本：会话报的斜杠命令（available_commands_update）里有 compact，
// 才声明 features.compact（declaration.mts）。旧版或没报过命令清单的不声明，调了答 -32601。

/** agy 的压缩命令名 */
export const AGY_COMPACT_COMMAND = 'compact'
export const AGY_COMMANDS_META = 'agyCommands'
export const AGY_CONTEXT_META = 'agyContext'

export interface AgyContextUsage {
  turnId: string
  model: string | null
  usedTokens: number
  windowTokens: number
}

/** 只取 ACP 报的当前占用；prompt 响应里的 usage 是本次请求消耗，不能拿来算是否压缩。 */
export function readContextUsage(
  value: { used?: unknown; size?: unknown },
  turnId: string,
  model: string | null,
): AgyContextUsage | undefined {
  const { used, size } = value
  if (
    typeof used !== 'number' ||
    !Number.isSafeInteger(used) ||
    used < 0 ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size <= 0
  )
    return undefined
  return { turnId, model, usedTokens: used, windowTokens: size }
}

/** 命令清单里有没有压缩命令 */
export function hasCompactCommand(commands: unknown): boolean {
  return (
    Array.isArray(commands) &&
    commands.some((command) => (command as { name?: unknown })?.name === AGY_COMPACT_COMMAND)
  )
}
