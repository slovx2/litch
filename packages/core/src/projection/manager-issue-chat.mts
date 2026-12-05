import type { ManagerQuestion } from '../../../protocol/src/manager.mjs'
import type { ManagerChatMark } from '../../../protocol/src/manager-issue-chat.mjs'
import type {
  ManagerChatMessageRef,
  ManagerIssueEvent,
  ManagerIssueTimelinePage,
} from '../../../protocol/src/manager-issue-v2.mjs'
import type { ManagerIssueComment } from '../../../protocol/src/manager-issues.mjs'
import type { SessionView, TurnView, UserMessageItem } from '../model.mjs'
import type { ManagerIssueDiscussionRow } from '../model-manager-issue-v2.mjs'
import { projectManagerChatMessageRef } from './manager-issue-v2.mjs'

/** 两种时间线顺序都只比较投影后的字段，设备游标不解析、不换单位。 */
export const compareManagerIssueEvents = (a: ManagerIssueEvent, b: ManagerIssueEvent) =>
  b.at - a.at || b.seq - a.seq

export function mergeManagerIssueTimeline(
  loaded: ManagerIssueTimelinePage | undefined,
  page: ManagerIssueTimelinePage,
  more: boolean,
  chronological: boolean,
): ManagerIssueTimelinePage {
  if (!loaded) return page
  const order = chronological
    ? compareManagerIssueEvents
    : (a: ManagerIssueEvent, b: ManagerIssueEvent) => b.seq - a.seq
  const oldest = page.entries.at(-1)
  const oldTail =
    !more && page.nextCursor && oldest
      ? loaded.entries.filter((event) => order(event, oldest) > 0)
      : []
  if (!more && !oldTail.length) return page
  const entries = [
    ...new Map(
      [...(more ? loaded.entries : oldTail), ...page.entries].map((e) => [e.seq, e]),
    ).values(),
  ].sort(order)
  return {
    entries,
    nextCursor: more ? page.nextCursor : loaded.nextCursor,
    ...(page.discussions ? { discussions: { ...loaded.discussions, ...page.discussions } } : {}),
  }
}

/** 现有的问答和公开评论来自不同端点，合为一列；设备传来的所有时间都是秒。 */
export function projectManagerIssueDiscussion(
  questions: readonly ManagerQuestion[],
  comments: readonly ManagerIssueComment[],
): ManagerIssueDiscussionRow[] {
  const rows: ManagerIssueDiscussionRow[] = []
  for (const q of questions) {
    const entry = {
      entryId: q.id,
      at: q.at * 1000,
      text: q.question,
      actor: { kind: 'user' } as const,
    }
    if (q.mode === 'distilled') {
      rows.push({
        ...entry,
        role: 'distilled',
        messages: (q.messages ?? []).map(projectManagerChatMessageRef),
      })
      continue
    }
    if (q.question.trim()) rows.push({ ...entry, role: 'question' })
    if (q.answer?.trim())
      rows.push({
        entryId: q.id,
        at: (q.answeredAt ?? q.at) * 1000,
        role: 'answer',
        actor: { kind: q.mode === 'temporary' ? 'question' : 'manager' },
        text: q.answer,
      })
  }
  for (const comment of comments)
    rows.push({
      entryId: comment.id,
      at: comment.createdAt * 1000,
      role: 'comment',
      actor: comment.author,
      text: comment.body,
    })
  return rows.sort((a, b) => a.at - b.at)
}

type Transcript = Pick<SessionView, 'sessionId' | 'turns' | 'items'>
type MessagePosition = Pick<ManagerChatMessageRef, 'turnId' | 'ordinal' | 'clientMessageId'>

function userMessages({ items }: Transcript, turn?: TurnView): UserMessageItem[] {
  if (!turn || turn.origin) return []
  return turn.itemIds
    .map((id) => items[id])
    .filter(
      (item): item is UserMessageItem =>
        item?.kind === 'userMessage' &&
        !item.peer &&
        !item.system &&
        (!item.event || !!item.text || !!item.attachments.length),
    )
}

function messageAt(
  items: readonly UserMessageItem[],
  position: MessagePosition,
): UserMessageItem | undefined {
  const exact =
    position.clientMessageId && items.find((item) => item.clientId === position.clientMessageId)
  if (exact) return exact
  const byOrdinal = items[position.ordinal]
  return position.clientMessageId && byOrdinal?.clientId ? undefined : byOrdinal
}

/** 历史所在会话加载后调用；null 时可先加载该回合，再读 chat/original 兜底。 */
export function resolveManagerChatMessage(
  view: Transcript,
  ref: ManagerChatMessageRef,
): { turnId: string; itemId: string } | null {
  const item =
    view.sessionId === ref.threadId &&
    messageAt(
      userMessages(
        view,
        view.turns.find(({ id }) => id === ref.turnId),
      ),
      ref,
    )
  return item ? { turnId: ref.turnId, itemId: item.id } : null
}

/** 供对话区按气泡的 itemId 查标记；还没加载到的回合没有键。 */
export function managerChatMarksByItem(
  view: Transcript,
  marks: readonly ManagerChatMark[],
): ReadonlyMap<string, ManagerChatMark> {
  const result = new Map<string, ManagerChatMark>()
  if (!marks.length) return result
  const turns = new Map(view.turns.map((turn) => [turn.id, turn]))
  const messages = new Map<string, UserMessageItem[]>()
  for (const mark of marks) {
    let items = messages.get(mark.turnId)
    if (!items) {
      items = userMessages(view, turns.get(mark.turnId))
      messages.set(mark.turnId, items)
    }
    const item = messageAt(items, mark)
    if (item) result.set(item.id, mark)
  }
  return result
}
