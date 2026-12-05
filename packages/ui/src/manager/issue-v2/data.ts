// issue 第二版（71 号设计）的数据入口：界面只经这里读看板话题里的 issuesV2、发第二版命令。
// 读的结果由核心落进 issuesV2（列表分组、不属于任何 issue、详情、时间线）；写的回包里已是毫秒的列表头。
// 设备没声明 litchManagerIssueV2 时这些命令都回 unsupported，看板照旧显示第一版，所以入口先看 features.issueV2。
import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import type { ManagerBoardTopicView, ManagerView } from '../../../../core/src/model-manager.mts'
import type {
  ManagerIssueFilter,
  ManagerIssueGroup,
  ManagerIssueHeadV2,
  ManagerIssueNumber,
  ManagerIssueV2View,
} from '../../../../core/src/model-manager-issue-v2.mts'
import type { ManagerChatOriginal } from '../../../../protocol/src/manager-issue-chat.mts'
import type {
  ManagerChatMessageRef,
  ManagerIssueCloseOutcome,
  ManagerIssueMemberId,
  ManagerIssueWriteResult,
} from '../../../../protocol/src/manager-issue-v2.mts'
import type { ManagerPostId } from '../../../../protocol/src/manager-posts.mts'
import { useServices } from '../../app/services.tsx'

/** 设备支持第二版（并且有第一版的 issue 控制台，条目页靠它） */
export const issueV2Supported = (view: ManagerBoardTopicView | null | undefined): boolean =>
  view?.features.issueV2 === true && view.features.issues === true

/** 条目页按 issue 筛选的值：null 全部，'none' 不属于任何 issue，其余是编号 */
export type IssuePick = ManagerIssueNumber | 'none' | null

export interface IssueV2Commands {
  query(filter?: ManagerIssueFilter, manual?: boolean): Promise<unknown>
  more(group: ManagerIssueGroup): Promise<unknown>
  search(
    text: string,
    cursor?: string,
  ): Promise<{ entries: ManagerIssueHeadV2[]; total: number; nextCursor: string | null }>
  watch(watcher: string, ids: ManagerIssueNumber[]): Promise<unknown>
  timeline(id: ManagerIssueNumber, filter: 'all' | 'talk', more?: boolean): Promise<unknown>
  /** 读一个条目的完整讨论，落进 issuesV2.discussions[id] */
  discussion(id: ManagerPostId): Promise<unknown>
  /** 跳转找不到原消息时，按引用读设备留的原文；保留期外为 null */
  original(threadId: string, id: ManagerChatMessageRef['id']): Promise<ManagerChatOriginal | null>
  capture(
    text: string,
    from: 'quick' | 'composer',
    idempotencyKey: string,
  ): Promise<{ id: ManagerIssueNumber; created: boolean; head: ManagerIssueHeadV2 }>
  close(
    id: ManagerIssueNumber,
    outcome: ManagerIssueCloseOutcome,
    reason?: string,
  ): Promise<ManagerIssueWriteResult>
  reopen(id: ManagerIssueNumber, reason?: string): Promise<ManagerIssueWriteResult>
  merge(from: ManagerIssueNumber, into: ManagerIssueNumber): Promise<ManagerIssueWriteResult>
  move(
    object: Exclude<ManagerIssueMemberId, ManagerIssueNumber>,
    to: ManagerIssueNumber | 'none',
  ): Promise<ManagerIssueWriteResult>
}

export function useIssueV2Commands(manager: Pick<ManagerView, 'deviceId' | 'id'>): IssueV2Commands {
  const { channel } = useServices()
  const { deviceId, id: managerId } = manager
  return useMemo(() => {
    const base = { deviceId, managerId }
    return {
      query: (filter, manual) =>
        channel.command('managers.issues.query', {
          ...base,
          ...(filter ? { filter } : {}),
          ...(manual ? { manual: true } : {}),
        }),
      more: (group) => channel.command('managers.issues.more', { ...base, group }),
      search: (text, cursor) =>
        channel.command('managers.issues.search', {
          ...base,
          ...(text.trim() ? { text: text.trim() } : {}),
          ...(cursor ? { cursor } : {}),
        }),
      watch: (watcher, ids) => channel.command('managers.issue.watch', { ...base, watcher, ids }),
      timeline: (id, filter, more) =>
        channel.command('managers.issue.timeline', {
          ...base,
          id,
          filter,
          ...(more ? { more: true } : {}),
        }),
      discussion: (id) => channel.command('managers.issue.discussion', { ...base, id }),
      original: (threadId, id) =>
        channel.command('managers.chat.original', { ...base, threadId, id }),
      capture: (text, from, idempotencyKey) =>
        channel.command('managers.issue.capture', { ...base, text, from, idempotencyKey }),
      close: (id, outcome, reason) =>
        channel.command('managers.issue.close', {
          ...base,
          id,
          outcome,
          ...(reason ? { reason } : {}),
          idempotencyKey: crypto.randomUUID(),
        }),
      reopen: (id, reason) =>
        channel.command('managers.issue.reopen', {
          ...base,
          id,
          ...(reason ? { reason } : {}),
          idempotencyKey: crypto.randomUUID(),
        }),
      merge: (from, into) =>
        channel.command('managers.issue.merge', {
          ...base,
          from,
          into,
          idempotencyKey: crypto.randomUUID(),
        }),
      move: (object, to) =>
        channel.command('managers.issue.move', {
          ...base,
          object,
          to,
          idempotencyKey: crypto.randomUUID(),
        }),
    } satisfies IssueV2Commands
  }, [channel, deviceId, managerId])
}

/** 同一界面里详情观察者的名字前缀，免得和别的窗口、别的客户端撞名 */
const WATCH_PREFIX = `iv2:${Math.random().toString(36).slice(2)}`
let watchSeq = 0

/** 告诉核心正看着哪些 issue 详情：在看的收到变动就重读；卸载时退订 */
export function useIssueV2Watch(
  manager: Pick<ManagerView, 'deviceId' | 'id'>,
  ids: (ManagerIssueNumber | null | undefined)[],
): void {
  const commands = useIssueV2Commands(manager)
  const [watcher] = useState(() => `${WATCH_PREFIX}:${++watchSeq}`)
  const wanted = [...new Set(ids.filter((id): id is ManagerIssueNumber => Boolean(id)))]
    .sort()
    .join(',')
  useEffect(() => {
    void commands
      .watch(watcher, wanted ? (wanted.split(',') as ManagerIssueNumber[]) : [])
      .catch(() => {})
  }, [commands, watcher, wanted])
  useEffect(() => () => void commands.watch(watcher, []).catch(() => {}), [commands, watcher])
}

/** 看板里第二版用得到的东西：视图、命令、编号的标题（组头、选择器、标签用） */
export interface IssueV2Context {
  manager: ManagerView
  view: ManagerIssueV2View | null
  commands: IssueV2Commands
  disabled: boolean
  /** 按钮为什么不能点（离线、只读） */
  reason: string
  /** 打开 issue 详情 */
  open(id: ManagerIssueNumber): void
  /** 设备有对话归纳扩展（讨论进时间线、外部组、对话标记） */
  chat: boolean
  /**
   * 切到经理对话、定位那条用户消息并闪一下。找不到（会话已不在、消息没加载到）返回 false，
   * 由调用方按引用读原文兜底
   */
  revealChat(ref: ManagerChatMessageRef): Promise<boolean>
}
export const IssueV2Ctx = createContext<IssueV2Context | null>(null)
export function useIssueV2(): IssueV2Context {
  const value = useContext(IssueV2Ctx)
  if (!value) throw new Error('useIssueV2 必须在 IssueV2Ctx 里用')
  return value
}

/**
 * 编号 → 标题与状态：列表各组、详情、选择器搜到的都记一份（本窗口内），
 * 条目页组头、“相关”筛选标签、触发按钮的悬停都从这里取；没见过的只显示编号。
 */
/** 编号对应的标题：核心收集的 refs（条目页、工作线页出现过的），其次是读过的详情；都没有为 null */
export function issueTitleIn(
  view: ManagerIssueV2View | null | undefined,
  id: string,
): string | null {
  return view?.refs[id]?.title ?? view?.details[id]?.issue.title ?? null
}

/** 列表头里的“需要你”中归属本 issue 的数量（结束被拦的原因之一） */
export const ownedNeeds = (head: Pick<ManagerIssueHeadV2, 'needs'>) =>
  Math.max(0, head.needs.count - head.needs.related)

/** 分组行的键：同一 issue 的条目不连续时会出两个组，按这个 issue 第几次出现区分。每次渲染新建一个 */
export function groupKeys(): (issue: string) => string {
  const seen = new Map<string, number>()
  return (issue) => {
    const n = (seen.get(issue) ?? 0) + 1
    seen.set(issue, n)
    return `group:${issue}:${n}`
  }
}
