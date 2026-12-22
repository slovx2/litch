// 手机上 issue 第二版的数据入口：视图是经理看板订阅里的 issuesV2（核心缓存，时间是毫秒），
// 命令走 managers.issues.* / managers.issue.*。组件只经这里读写，不直接拼协议参数。
import type { ManagerBoardTopicView, ManagerView } from '@litch/core'
import { useEffect, useMemo, useState } from 'react'
import type {
  ManagerIssueFilter,
  ManagerIssueGroup,
  ManagerIssueHeadV2,
  ManagerIssueNumber,
  ManagerIssueV2View,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import type { ManagerChatOriginal } from '../../../../../../packages/protocol/src/manager-issue-chat.mts'
import type {
  ManagerChatMessageRef,
  ManagerIssueCloseOutcome,
  ManagerIssueMemberId,
  ManagerIssueWriteResult,
} from '../../../../../../packages/protocol/src/manager-issue-v2.mts'
import type { ManagerIssueDetail } from '../../../../../../packages/protocol/src/manager-issues.mts'
import type { ManagerPostId } from '../../../../../../packages/protocol/src/manager-posts.mts'
import { diagnostics } from '../../../diagnostics'
import { useChannel } from '../../../shell/services'
import type { ManagerIssueOrigin } from './origin'

/** 设备声明了 issue 第二版：经理页换成 issue 列表与条目页分组；没有时照旧显示第一版 */
export const issueV2On = (view: ManagerBoardTopicView | null | undefined): boolean =>
  view?.features.issueV2 === true

export const issueV2View = (
  view: ManagerBoardTopicView | null | undefined,
): ManagerIssueV2View | null => (issueV2On(view) ? (view?.issuesV2 ?? null) : null)

/** 提交标识：失败重试沿用同一个，设备认得出重复 */
export const once = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

export interface IssueV2Commands {
  query(filter?: ManagerIssueFilter, manual?: boolean): Promise<void>
  more(group: ManagerIssueGroup): Promise<void>
  search(
    text: string,
    cursor?: string,
  ): Promise<{ entries: ManagerIssueHeadV2[]; total: number; nextCursor: string | null }>
  watch(watcher: string, ids: ManagerIssueNumber[]): Promise<void>
  timeline(id: ManagerIssueNumber, filter: 'all' | 'talk', more?: boolean): Promise<void>
  capture(
    text: string,
    from: 'quick' | 'composer',
    key: string,
  ): Promise<{ id: ManagerIssueNumber; head: ManagerIssueHeadV2 }>
  close(
    id: ManagerIssueNumber,
    outcome: ManagerIssueCloseOutcome,
    reason?: string,
  ): Promise<ManagerIssueWriteResult>
  reopen(id: ManagerIssueNumber): Promise<ManagerIssueWriteResult>
  merge(from: ManagerIssueNumber, into: ManagerIssueNumber): Promise<ManagerIssueWriteResult>
  move(
    object: Exclude<ManagerIssueMemberId, ManagerIssueNumber>,
    to: ManagerIssueNumber | 'none',
  ): Promise<ManagerIssueWriteResult>
  comment(id: ManagerIssueNumber, revision: number, body: string): Promise<unknown>
  /** 修改单条 issue 来源，走已有 managers.issue.update */
  updateOrigin(
    id: ManagerIssueNumber,
    revision: number,
    origin: ManagerIssueOrigin,
    why: string,
  ): Promise<ManagerIssueDetail>
  /** 读一个条目的完整讨论，结果在 issuesV2.discussions[id] */
  discussion(id: ManagerPostId): Promise<void>
  /** 对话里定位不到时读设备保存的原文；保留期外是 null */
  original(threadId: string, id: ManagerChatMessageRef['id']): Promise<ManagerChatOriginal | null>
}

export function useIssueV2Commands(manager: Pick<ManagerView, 'deviceId' | 'id'>): IssueV2Commands {
  const channel = useChannel()
  const { deviceId, id: managerId } = manager
  return useMemo(() => {
    const base = { deviceId, managerId }
    return {
      query: async (filter, manual) => {
        await channel
          .command('managers.issues.query', {
            ...base,
            ...(filter ? { filter } : {}),
            ...(manual ? { manual: true } : {}),
          })
          .catch((error: unknown) => {
            diagnostics.mark('request-failed', 'issue-list')
            throw error
          })
      },
      more: async (group) => {
        await channel.command('managers.issues.more', { ...base, group })
      },
      search: (text, cursor) =>
        channel.command('managers.issues.search', {
          ...base,
          ...(text.trim() ? { text: text.trim() } : {}),
          ...(cursor ? { cursor } : {}),
        }),
      watch: async (watcher, ids) => {
        await channel.command('managers.issue.watch', { ...base, watcher, ids })
      },
      timeline: async (id, filter, more) => {
        await channel
          .command('managers.issue.timeline', {
            ...base,
            id,
            filter,
            ...(more ? { more: true } : {}),
          })
          .catch((error: unknown) => {
            diagnostics.mark('request-failed', 'issue-read', id)
            throw error
          })
      },
      capture: (text, from, key) =>
        channel.command('managers.issue.capture', {
          ...base,
          text,
          from,
          idempotencyKey: key,
        }),
      close: (id, outcome, reason) =>
        channel.command('managers.issue.close', {
          ...base,
          id,
          outcome,
          ...(reason ? { reason } : {}),
          idempotencyKey: once(),
        }),
      reopen: (id) =>
        channel.command('managers.issue.reopen', { ...base, id, idempotencyKey: once() }),
      merge: (from, into) =>
        channel.command('managers.issue.merge', { ...base, from, into, idempotencyKey: once() }),
      move: (object, to) =>
        channel.command('managers.issue.move', { ...base, object, to, idempotencyKey: once() }),
      comment: (id, revision, body) =>
        channel.command('managers.issue.comment', {
          ...base,
          id,
          revision,
          body,
          idempotencyKey: once(),
        }),
      updateOrigin: (id, revision, origin, why) =>
        channel.command('managers.issue.update', {
          ...base,
          id,
          revision,
          patch: { origin },
          why,
        }),
      discussion: async (id) => {
        await channel.command('managers.issue.discussion', { ...base, id })
      },
      original: (threadId, id) =>
        channel.command('managers.chat.original', { ...base, threadId, id }),
    }
  }, [channel, deviceId, managerId])
}

/** 详情在看哪几条：挂上时报告、卸下时清空，核心据此在变动后重读 */
export function useIssueV2Watch(
  commands: IssueV2Commands,
  watcher: string,
  ids: readonly ManagerIssueNumber[],
) {
  const key = ids.join(',')
  useEffect(() => {
    const list = key ? (key.split(',') as ManagerIssueNumber[]) : []
    void commands.watch(watcher, list).catch(() => {})
    return () => {
      void commands.watch(watcher, []).catch(() => {})
    }
  }, [commands, watcher, key])
}

/** 现在的时间，每分钟走一次（“3 分钟”“已过复查时间”跟着变） */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

export const errorText = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause)
