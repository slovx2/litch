// 对话区里哪些回合收成系统回合的收起块（一个回合一块，规矩在核心的 systemRuns）。整个对话区算一次，结果按回合交给各个 Turn。
// 只订阅画出来的那几个回合和子代理列表：回合的条目增减、状态变了才重算；文字增量只改条目，不在这里引起重算。
// 每个回合的收起样子按回合对象缓存，没变的回合拿到的还是上一次的对象，Turn 不跟着重画。
import {
  type AgentThreadView,
  agentsUnfinished,
  blockInput,
  bucketItems,
  type FoldTurn,
  foldTurnOf,
  type ItemView,
  keys,
  type SystemRun,
  sameRun,
  systemRuns,
  type TurnView,
} from '@litch/core'
import { useCallback, useRef, useSyncExternalStore } from 'react'
import { useServices } from '../app/services.tsx'
import { useAgyThoughtAsProse } from './thought-prose.ts'

interface Cached {
  turn: TurnView
  agents: AgentThreadView[] | undefined
  progressThoughts: boolean
  shape: FoldTurn
}

const NO_RUNS: ReadonlyMap<string, SystemRun> = new Map()

/** 画出来的回合里，收成系统回合收起块的那些（键是回合标识） */
export function useSystemRuns(
  deviceId: string,
  sessionId: string,
  turnIds: readonly string[] | undefined,
): ReadonlyMap<string, SystemRun> {
  const { store } = useServices().replica
  const progressThoughts = useAgyThoughtAsProse()
  const cache = useRef({
    shapes: new Map<string, Cached>(),
    runs: NO_RUNS,
  })
  const joined = turnIds?.join('\n') ?? ''
  const subscribe = useCallback(
    (listener: () => void) => {
      const ids = joined ? joined.split('\n') : []
      const offs = [
        ...ids.map((id) => keys.turn(deviceId, sessionId, id)),
        keys.agents(deviceId, sessionId),
      ].map((key) => store.subscribe(key, listener))
      return () => {
        for (const off of offs) off()
      }
    },
    [store, deviceId, sessionId, joined],
  )
  return useSyncExternalStore(subscribe, () => {
    const ids = joined ? joined.split('\n') : []
    const agents = store.get<AgentThreadView[]>(keys.agents(deviceId, sessionId))
    const read = (id: string) => store.get<ItemView>(keys.item(deviceId, sessionId, id))
    const shapes: FoldTurn[] = []
    const next = new Map<string, Cached>()
    for (const id of ids) {
      const turn = store.get<TurnView>(keys.turn(deviceId, sessionId, id))
      if (!turn) continue
      const old = cache.current.shapes.get(id)
      if (
        old &&
        old.turn === turn &&
        old.agents === agents &&
        old.progressThoughts === progressThoughts
      ) {
        next.set(id, old)
        shapes.push(old.shape)
        continue
      }
      const items = turn.itemIds.map(read)
      const inputs = items.flatMap((item, index) => {
        const itemId = turn.itemIds[index]
        return item && itemId ? [blockInput(itemId, item, { progressThoughts })] : []
      })
      const blocks = bucketItems(inputs, { turnRunning: turn.status === 'running' })
      const shape = foldTurnOf(turn, blocks, read, agentsUnfinished(items, agents))
      // 条目还没到齐时不缓存，到齐后回合对象不变也要重算
      if (inputs.length === turn.itemIds.length)
        next.set(id, { turn, agents, progressThoughts, shape })
      shapes.push(shape)
    }
    cache.current.shapes = next
    const fresh = systemRuns(shapes)
    const previous = cache.current.runs
    // 没变的块沿用上一次的对象：Turn 拿到的 run 是同一个，不跟着重画
    let changed = fresh.size !== previous.size
    const runs = new Map<string, SystemRun>()
    for (const [id, run] of fresh) {
      const old = previous.get(id)
      if (old && sameRun(old, run)) runs.set(id, old)
      else {
        changed = true
        runs.set(id, run)
      }
    }
    if (!changed) return previous
    cache.current.runs = runs
    return runs
  })
}
