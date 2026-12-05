// issue 第二版协议对象的时间投影：秒 → 毫秒。只改时间字段，形状不变，界面与模拟核心共用。
import type {
  ManagerChatMessageRef,
  ManagerIssueContents,
  ManagerIssueEvent,
  ManagerIssueHeadV2,
  ManagerIssueTimelinePage,
  ManagerIssueUnassignedEntry,
  ManagerIssueV2Fields,
  ManagerTodo,
} from '../../../protocol/src/manager-issue-v2.mjs'
import type { ManagerObjectHead } from '../../../protocol/src/manager-paging.mjs'

const ms = (seconds: number) => seconds * 1000
export const projectManagerChatMessageRef = (
  ref: ManagerChatMessageRef,
): ManagerChatMessageRef => ({
  ...ref,
  at: ms(ref.at),
})

export function projectIssueEvent(event: ManagerIssueEvent): ManagerIssueEvent {
  if (event.kind === 'user_words')
    return {
      ...event,
      at: ms(event.at),
      body: { ...event.body, messages: event.body.messages.map(projectManagerChatMessageRef) },
    }
  if (event.kind === 'wait' && event.body.wait)
    return {
      ...event,
      at: ms(event.at),
      body: {
        ...event.body,
        wait: {
          ...event.body.wait,
          at: ms(event.body.wait.at),
          checkAt: ms(event.body.wait.checkAt),
        },
      },
    }
  return { ...event, at: ms(event.at) }
}

export const projectIssueTimeline = (page: ManagerIssueTimelinePage): ManagerIssueTimelinePage => ({
  ...page,
  entries: page.entries.map(projectIssueEvent),
})

/** 第二版字段的时间（列表头和 issue/read 的 issue 都带） */
export function projectIssueV2Fields<T extends Partial<ManagerIssueV2Fields>>(value: T): T {
  const next = { ...value }
  if (typeof value.stateSince === 'number') next.stateSince = ms(value.stateSince)
  if (value.summary) next.summary = { ...value.summary, at: ms(value.summary.at) }
  if (value.latest) next.latest = projectIssueEvent(value.latest)
  if (value.wait)
    next.wait = { ...value.wait, at: ms(value.wait.at), checkAt: ms(value.wait.checkAt) }
  if (value.capture) next.capture = { ...value.capture, at: ms(value.capture.at) }
  if (value.ended) next.ended = { ...value.ended, at: ms(value.ended.at) }
  return next
}

export function projectIssueHeadV2(head: ManagerIssueHeadV2): ManagerIssueHeadV2 {
  return {
    ...projectIssueV2Fields(head),
    createdAt: ms(head.createdAt),
    updatedAt: ms(head.updatedAt),
  }
}

export const projectIssueObjectHead = (head: ManagerObjectHead): ManagerObjectHead => ({
  ...head,
  createdAt: ms(head.createdAt),
  updatedAt: ms(head.updatedAt),
})

export const projectIssueTodo = (todo: ManagerTodo): ManagerTodo => ({
  ...todo,
  createdAt: ms(todo.createdAt),
  updatedAt: ms(todo.updatedAt),
  ...(todo.closedAt === undefined ? {} : { closedAt: ms(todo.closedAt) }),
})

export function projectIssueContents(contents: ManagerIssueContents): ManagerIssueContents {
  return {
    ...contents,
    needs: contents.needs.map((need) =>
      need.kind === 'object' ? { ...need, head: projectIssueObjectHead(need.head) } : need,
    ),
    items: contents.items.map(projectIssueObjectHead),
    reports: contents.reports.map(projectIssueObjectHead),
    todos: contents.todos.map(projectIssueTodo),
    timeline: projectIssueTimeline(contents.timeline),
    staleBy: contents.staleBy.map(projectIssueEvent),
    feishuThreads: contents.feishuThreads.map((thread) => ({ ...thread, at: ms(thread.at) })),
  }
}

export function projectUnassignedEntry(
  entry: ManagerIssueUnassignedEntry,
): ManagerIssueUnassignedEntry {
  if (entry.kind === 'object') return { ...entry, head: projectIssueObjectHead(entry.head) }
  if (entry.kind === 'todo') return { ...entry, todo: projectIssueTodo(entry.todo) }
  return entry
}
