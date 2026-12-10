// 定时任务的回合结束时，如果本轮新挂起了仍在运行的后台任务，这次运行照常算结束（task-run.mts），
// 跑它的那条内部连接留下来接着听这个会话，只跟踪本次运行归属的后台任务 ID 集合：
//   - 引擎自己续跑的回合（turn/completed 带 litchOrigin backgroundTask）结束且归属任务有结束进展时，
//     用那一回合最后的回答更新运行的摘要，后台任务数换成这时仍在跑的归属个数；
//   - 归属任务全部结束且对应的收尾续跑回合已完成、或引擎不会续跑、或 settle 超时、超过回合时限、连接断了，
//     立刻停下并关掉连接，不再受会话上其他无关后台任务影响。
import type { LitchBackgroundTask } from '../../protocol/src/background-tasks.mjs'
import type { EngineLink } from './engine-link.mjs'
import { isObject } from './wire.mjs'

export interface FollowUpdate {
  /** 新的摘要；不带是不改 */
  summary?: string | null
  /** 这时还在跑的归属后台任务数 */
  backgroundTasks: number
}

export interface FollowHost {
  now(): number
  /** 最多盯多久（毫秒），用回合时限 */
  limitMs: number
  /** 全部结束、引擎会接着做时，等续跑的回合开始等多久 */
  settleMs: number
  backgroundTasks(threadId: string): readonly LitchBackgroundTask[]
  backgroundWakes(threadId: string): boolean
  continuationPending?(threadId: string): boolean
  summaryOf(text: string | null): string | null
  log(line: string): void
}

/** 盯着 link 上的 threadId，只跟踪归属 taskIds 直到全部结束。返回停下（会关掉连接） */
export function followBackground(
  host: FollowHost,
  link: EngineLink,
  threadId: string,
  taskIds: readonly string[],
  update: (patch: FollowUpdate) => void,
): () => void {
  const owned = new Set(taskIds)
  /** 还没结束的回合 → 它最后一条回答 */
  const turns = new Map<string, string | null>()
  let settle: NodeJS.Timeout | null = null
  let stopped = false
  const ownedRunning = (): number => {
    let count = 0
    for (const task of host.backgroundTasks(threadId))
      if (task.status === 'running' && owned.has(task.id)) count++
    return count
  }
  let lastCount = ownedRunning()
  /** 归属任务全部结束后，对应的收尾 backgroundTask 回合是否已完成 */
  let completedFinalWake = false

  const stop = () => {
    if (stopped) return
    stopped = true
    off()
    unclose()
    clearTimeout(limit)
    if (settle) clearTimeout(settle)
    link.close()
  }
  const report = (patch: FollowUpdate) => {
    lastCount = patch.backgroundTasks
    update(patch)
  }

  /** 看一眼归属任务还有没有在跑：没有了、也没有回合在跑，就收尾 */
  const review = () => {
    if (stopped || ownedRunning() > 0 || turns.size > 0 || host.continuationPending?.(threadId)) {
      if (settle) {
        clearTimeout(settle)
        settle = null
      }
      return
    }
    if (completedFinalWake || !host.backgroundWakes(threadId)) {
      if (lastCount !== 0) report({ backgroundTasks: 0 })
      stop()
      return
    }
    // 引擎会接着做：续跑的回合紧跟在集合变化后面开始，等它一会儿
    settle ??= setTimeout(() => {
      if (lastCount !== 0) report({ backgroundTasks: 0 })
      stop()
    }, host.settleMs)
    settle.unref?.()
  }

  const off = link.onNotification((method, params) => {
    if (!isObject(params) || params.threadId !== threadId) return
    const turn = isObject(params.turn) ? params.turn : null
    if (method === 'turn/started' && typeof turn?.id === 'string') turns.set(turn.id, null)
    else if (method === 'item/completed' && typeof params.turnId === 'string') {
      const item = isObject(params.item) ? params.item : null
      if (item?.type === 'agentMessage' && typeof item.text === 'string')
        turns.set(params.turnId, item.text)
    } else if (method === 'turn/completed' && typeof turn?.id === 'string') {
      const text = turns.get(turn.id) ?? null
      turns.delete(turn.id)
      if (turn.litchOrigin === 'backgroundTask') {
        const running = ownedRunning()
        // 仅当归属任务有结束进展，或归属任务已归零正等收尾续跑时，才更新本次运行
        if (running < lastCount || (running === 0 && lastCount === 0 && !completedFinalWake)) {
          const summary = host.summaryOf(text)
          if (running === 0) completedFinalWake = true
          report({
            ...(summary !== null ? { summary } : {}),
            backgroundTasks: running,
          })
        }
      }
    }
    review()
  })
  const unclose = link.onClose(() => stop())
  const limit = setTimeout(() => {
    host.log(`会话 ${threadId} 的后台任务过了时限还没跑完，不再盯`)
    stop()
  }, host.limitMs)
  limit.unref?.()
  review()
  return stop
}
