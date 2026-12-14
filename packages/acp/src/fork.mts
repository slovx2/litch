import { ProtocolError } from '../../shared/src/protocol-contract.mjs'
import { type AgentCapabilities, agyTurnFork } from './declaration.mjs'
import type { AcpTurn, Projection } from './projection.mjs'

/** beforeTurnId 不含目标回合，lastTurnId 包含目标回合。传给 agy 的始终是最后保留的原生消息号。 */
export function forkPoint(
  source: Projection,
  caps: AgentCapabilities,
  lastTurnId: unknown,
  beforeTurnId: unknown,
): { turns: AcpTurn[]; messageId?: string } {
  const target = lastTurnId ?? beforeTurnId
  if (source.server !== 'agy') {
    const turns = source.snapshot()
    if (beforeTurnId != null || (lastTurnId != null && lastTurnId !== turns.at(-1)?.id))
      throw new ProtocolError(-32602, 'ACP 入口只能从会话末尾分叉')
    return { turns }
  }
  if (source.active && beforeTurnId == null)
    throw new ProtocolError(-32602, '回合正在进行，分叉时只能指定 beforeTurnId')
  if (target == null) return { turns: source.snapshot() }
  const index = source.turns.findIndex((turn) => turn.id === target)
  if (index < 0) throw new ProtocolError(-32602, '指定的回合不属于此会话的当前历史')
  if (!agyTurnFork(caps))
    throw new ProtocolError(-32004, '按回合分叉需要支持分叉和历史回放的 agy 1.5.30 或更高版本')
  const turns = source.turns.slice(0, beforeTurnId == null ? index + 1 : index)
  const last = turns.at(-1)
  const messageId = last && source.forkAnchors.get(last.id)
  if (last?.status !== 'completed' || !messageId)
    throw new ProtocolError(-32602, '分叉位置缺少有效的 agy 回合结束标识，请选择其他已完成的回合')
  return { turns, messageId }
}

/** agy 会忽略不认识的位置参数并成功返回整份副本。必须在发布分叉前独立回读，核对回合边界。 */
export function verifyFork(source: Projection, turns: AcpTurn[], replay: Projection): void {
  if (
    replay.turns.length !== turns.length ||
    turns.some((turn, i) => {
      const expected = source.forkAnchors.get(turn.id)
      const actual = replay.turns[i]
      return !actual || (expected && replay.forkAnchors.get(actual.id) !== expected)
    })
  )
    throw new ProtocolError(-32004, 'agy 分叉回放与指定位置不符，已拒绝使用该副本')
}
