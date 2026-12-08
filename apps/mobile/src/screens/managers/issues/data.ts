// 手机上经理 issue 的数据入口：组件只经这里读 issue 视图、发 issue 命令，与桌面 packages/ui/src/manager/issues/data.ts 对应。
// 视图是经理看板订阅里的 issues（核心缓存，时间是毫秒）；命令走 managers.issues.list 与 managers.issue.*；
// 显示的地方用 useIssueWatch 报告在看什么，改动后核心只重读在看的页和详情。
import {
  type ManagerBoardTopicView,
  type ManagerIssueFollowUp,
  type ManagerIssueId,
  type ManagerIssuesView,
  type ManagerOrdinaryStatus,
  type ManagerView,
  managerIssueQueryKey,
} from '@litch/core'
import { useEffect, useMemo, useState } from 'react'
import {
  type ManagerIssueFilter,
  managerIssueQuery,
} from '../../../../../../packages/core/src/projection/manager-issue-list.mts'
import { diagnostics } from '../../../diagnostics'
import { useChannel } from '../../../shell/services'

export interface ManagerIssuesState extends ManagerIssuesView {
  /** true：设备支持 issue；false：设备服务旧，控制台照旧是四类；null：看板还没到 */
  supported: boolean | null
  discussions?: boolean
}

const EMPTY: ManagerIssuesView = { pages: {}, details: {}, loading: [], error: null }

export function useManagerIssues(
  view: ManagerBoardTopicView | null | undefined,
): ManagerIssuesState {
  return useMemo(
    () => ({
      ...(view?.issues ?? EMPTY),
      supported: view ? view.features.issues === true : null,
      discussions: view?.features.issueDiscussions === true,
    }),
    [view],
  )
}

/**
 * 条目页在第二版设备上的范围：按归属或相关的 issue 筛（none 是无归属），按 issue 分组。
 * 核心把它们并进 issues/list 的查询与页键；旧设备上核心自己去掉。
 */
export interface ItemScope {
  issue?: `X-${number}` | 'none'
  groupBy?: 'issue'
}

/** 这组条件加范围在缓存里的页键 */
export const itemPageKey = (managerId: string, filter: ManagerIssueFilter, scope?: ItemScope) =>
  managerIssueQueryKey({ ...managerIssueQuery(managerId, filter), ...scope })

export interface IssueCommands {
  canOpenDiscussion?: boolean
  /** 列一页；cursor 是上一页的 nextCursor（加载更多）；limit 给计数用的一行查询 */
  list(
    filter: ManagerIssueFilter,
    options?: { cursor?: string; limit?: number; manual?: boolean; scope?: ItemScope },
  ): Promise<void>
  read(id: string, options?: { manual?: boolean }): Promise<unknown>
  create(params: {
    title: string
    body: string
    followUp?: ManagerIssueFollowUp
  }): Promise<{ issue: { id: string } }>
  update(params: {
    id: string
    revision: number
    patch: {
      title?: string
      body?: string
      status?: ManagerOrdinaryStatus
      discussionOpened?: true
    }
    why: string
  }): Promise<unknown>
  comment(params: { id: string; revision: number; body: string }): Promise<unknown>
  follow(params: {
    id: string
    revision: number
    state: ManagerIssueFollowUp
    why: string
  }): Promise<unknown>
  seen(params: { id: string; revision: number }): Promise<unknown>
}

/** 提交标识：重发同一次新建或评论时设备认得出来 */
const once = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

export function useIssueCommands(
  manager: Pick<ManagerView, 'deviceId' | 'id'>,
  discussions = false,
): IssueCommands {
  const channel = useChannel()
  const { deviceId, id: managerId } = manager
  return useMemo(() => {
    const ref = (id: string) => id as ManagerIssueId
    return {
      canOpenDiscussion: discussions,
      list: async (filter, options = {}) => {
        await channel
          .command('managers.issues.list', {
            deviceId,
            ...managerIssueQuery(managerId, filter, options.limit),
            ...options.scope,
            ...(options.cursor ? { cursor: options.cursor } : {}),
            ...(options.manual ? { manual: true } : {}),
          })
          .catch((error: unknown) => {
            diagnostics.mark('request-failed', 'issue-list')
            throw error
          })
      },
      read: (id, options) =>
        channel
          .command('managers.issue.read', {
            deviceId,
            managerId,
            id: ref(id),
            ...(options?.manual ? { manual: true } : {}),
          })
          .catch((error: unknown) => {
            diagnostics.mark('request-failed', 'issue-read', id)
            throw error
          }),
      create: (params) =>
        channel.command('managers.issue.create', {
          deviceId,
          managerId,
          ...params,
          idempotencyKey: once(),
        }),
      update: ({ id, ...rest }) =>
        channel.command('managers.issue.update', { deviceId, managerId, id: ref(id), ...rest }),
      comment: ({ id, ...rest }) =>
        channel.command('managers.issue.comment', {
          deviceId,
          managerId,
          id: ref(id),
          ...rest,
          idempotencyKey: once(),
        }),
      follow: ({ id, ...rest }) =>
        channel.command('managers.issue.follow', { deviceId, managerId, id: ref(id), ...rest }),
      seen: ({ id, ...rest }) =>
        channel.command('managers.issue.seen', { deviceId, managerId, id: ref(id), ...rest }),
    }
  }, [channel, deviceId, managerId, discussions])
}

/** 同一客户端里各观察者的名字前缀，免得和别的客户端撞名 */
const WATCH_PREFIX = Math.random().toString(36).slice(2)
let watchSeq = 0

/**
 * 告诉核心这个组件正看着哪些 issue 页（条件加可选的条数）和详情。核心收到变动只重读在看的，
 * 别的记成过期，下次有人看时再读；组件卸载时退订。显示 issue 数据的地方都要用它，否则数据不会跟着变。
 */
export function useIssueWatch(
  manager: Pick<ManagerView, 'deviceId' | 'id'>,
  pages: { filter: ManagerIssueFilter; limit?: number; scope?: ItemScope }[],
  ids: (string | null | undefined)[],
): void {
  const channel = useChannel()
  const { deviceId, id: managerId } = manager
  const [watcher] = useState(() => `${WATCH_PREFIX}:${++watchSeq}`)
  const wanted = JSON.stringify({
    queries: pages.map(({ filter, limit, scope }) => ({
      ...managerIssueQuery(managerId, filter, limit),
      ...scope,
    })),
    ids: [...new Set(ids.filter((id): id is string => Boolean(id)))].sort(),
  })
  useEffect(() => {
    const { queries, ids } = JSON.parse(wanted)
    void channel
      .command('managers.issues.watch', { deviceId, managerId, watcher, queries, ids })
      .catch(() => {})
  }, [channel, deviceId, managerId, watcher, wanted])
  // 只在卸载（或换了经理）时退订；看的东西变了由上面整组替换，中间不留空档
  useEffect(
    () => () => {
      void channel
        .command('managers.issues.watch', { deviceId, managerId, watcher, queries: [], ids: [] })
        .catch(() => {})
    },
    [channel, deviceId, managerId, watcher],
  )
}

/** 几组条件各自的总数：每组一条只取一行的查询，读那一页的 total；还没回来是 null。 */
export function useIssueCounts<K extends string>(
  manager: Pick<ManagerView, 'deviceId' | 'id'>,
  issues: ManagerIssuesState,
  filters: Record<K, ManagerIssueFilter>,
): Record<K, number | null> | null {
  const commands = useIssueCommands(manager)
  const { supported } = issues
  useIssueWatch(
    manager,
    supported
      ? [...new Set(Object.values<ManagerIssueFilter>(filters))].map((filter) => ({
          filter,
          limit: 1,
        }))
      : [],
    [],
  )
  useEffect(() => {
    if (!supported) return
    for (const filter of new Set(Object.values<ManagerIssueFilter>(filters)))
      void commands.list(filter, { limit: 1 }).catch(() => {})
  }, [supported, commands, filters])
  if (!supported) return null
  return Object.fromEntries(
    Object.entries<ManagerIssueFilter>(filters).map(([key, filter]) => [
      key,
      issues.pages[managerIssueQueryKey(managerIssueQuery(manager.id, filter, 1))]?.total ?? null,
    ]),
  ) as Record<K, number | null>
}
