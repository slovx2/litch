// 一条用户消息是不是系统消息（不是用户本人在对话里说的话），算哪一种。
// 分块（blocks.mts：回合中途插进来的系统消息排进过程，不切开）和系统回合的收起块（system-fold.mts）共用。

import type { ItemView } from '../model.mjs'

/**
 * 系统消息的几种：子会话回报、别的会话发来的消息、后台任务结束、定时任务、看板动态（答复、忽略、规矩、议题、
 * 经理开始与结束、工作线建议、外部事件）、目标续做、其他（唤醒、简报、在这里做、确认后继续、重启续跑）
 */
export type SystemMessageKind =
  | 'report'
  | 'message'
  | 'background'
  | 'schedule'
  | 'board'
  | 'goal'
  | 'other'

export interface SystemMessageCount {
  kind: SystemMessageKind
  n: number
}

/**
 * 一条用户消息是不是系统消息；是就给它算哪一种、几条。原则：不是用户本人在对话里说的话，一律算系统消息。
 * 用户自己打的字（哪怕前面附着回报）、回合中途插的话、答题的话都是 null。
 * 没调收尾时的提醒另算（对用户透明，见 FoldTurn.hidden）
 */
export function systemMessageOf(item: ItemView | undefined): SystemMessageCount | null {
  if (item?.kind !== 'userMessage') return null
  const event = item.event
  if (event?.kind === 'remind') return null
  const reports = event?.notes.length ?? 0
  if (item.peer) return reports > 0 ? { kind: 'report', n: reports } : { kind: 'message', n: 1 }
  if (item.system)
    return { kind: item.system.kind === 'scheduledTask' ? 'schedule' : 'other', n: 1 }
  if (!event) return null
  // 事件后面跟着用户自己打的字：用户在说话，回报只是附带的
  if (item.text.trim() !== '' || item.attachments.length > 0) return null
  if (event.kind === 'background-completed') return { kind: 'background', n: 1 }
  if (reports > 0) return { kind: 'report', n: reports }
  if (event.kind.startsWith('manager-')) return { kind: 'board', n: 1 }
  return { kind: 'other', n: 1 }
}

/** 按种类累加，种类按第一次出现的先后 */
export function addCount(counts: SystemMessageCount[], add: SystemMessageCount): void {
  const same = counts.find((entry) => entry.kind === add.kind)
  if (same) same.n += add.n
  else counts.push({ ...add })
}

/** 一串条目里几种系统消息各几条（过程收起行末尾写“· 1 条回报”这些用） */
export function systemMessageCounts(
  items: readonly (ItemView | undefined)[],
): SystemMessageCount[] {
  const counts: SystemMessageCount[] = []
  for (const item of items) {
    const message = systemMessageOf(item)
    if (message) addCount(counts, message)
  }
  return counts
}
