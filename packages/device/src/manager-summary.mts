// 模型读的首页和分页。前者不构造完整看板，后者与客户端共用分页和归属查询。
import type {
  ManagerBoardListArguments,
  ManagerBoardListPage,
  ManagerSummaryEntry,
} from '../../protocol/src/client-tools-manager.mjs'
import type {
  ManagerIssueListResult,
  ManagerIssueMembership,
} from '../../protocol/src/manager-issue-v2.mjs'
import { MANAGER_ISSUE_V2_METHOD } from '../../protocol/src/manager-issue-v2.mjs'
import type { ManagerObjectPage, ManagerPageKind } from '../../protocol/src/manager-paging.mjs'
import type { DeviceManagers } from './manager.mjs'
import { issueSummary, SUMMARY_LIST_LIMIT } from './manager-issue-tools.mjs'
import { invalid } from './manager-validate.mjs'

function entryHead({
  id,
  title,
  issue,
  revision,
}: {
  id: string
  title: string
  revision: number
} & Partial<ManagerIssueMembership>): ManagerSummaryEntry {
  return { id, title, issue: !issue || issue === 'none' ? null : issue, revision }
}

export function managerToolSummary(owner: DeviceManagers, managerId: string, temporary: boolean) {
  const { paging } = owner
  const cards = paging.suggestions(managerId)
  const { item: todo, ...counts } = paging.queries.counts(managerId, cards, true)
  const page = (kind: ManagerPageKind, status: string, todo?: true) =>
    paging.page(
      managerId,
      {
        managerId,
        kind,
        status,
        order: 'newest',
        limit: SUMMARY_LIST_LIMIT,
      },
      true,
      todo ? { todo } : { suggestions: cards },
    )
  const decisionPage = page('decision', 'open')
  const requestPage = page('request', 'open')
  const reportPage = page('report', 'unread')
  const suggestionPage = page('suggestion', 'pending')
  const running = owner.lines.lines(managerId).filter((line) => line.running)
  const remaining = (page: ManagerObjectPage) => page.total - page.entries.length
  const orphanPage = temporary ? null : page('item', 'orphaned', true)
  return {
    ...(!temporary ? issueSummary(owner, managerId) : {}),
    ...(orphanPage
      ? {
          orphanTodos: orphanPage.entries.map(entryHead),
          orphanTodosRemaining: remaining(orphanPage),
        }
      : {}),
    situation: owner.store.situation(managerId),
    decisions: decisionPage.entries.map(entryHead),
    requests: requestPage.entries.map(entryHead),
    reports: reportPage.entries.map(entryHead),
    suggestions: suggestionPage.entries.map(entryHead),
    lines: running.slice(0, SUMMARY_LIST_LIMIT).map(({ threadId, title, status }) => ({
      threadId,
      title,
      status,
    })),
    counts: { ...counts, todo },
    remaining: {
      decisions: remaining(decisionPage),
      requests: remaining(requestPage),
      reports: remaining(reportPage),
      suggestions: remaining(suggestionPage),
      lines: Math.max(0, running.length - SUMMARY_LIST_LIMIT),
    },
  }
}

export function managerToolBoardList(
  owner: DeviceManagers,
  managerId: string,
  args: ManagerBoardListArguments,
): ManagerBoardListPage {
  const { kind, issue, limit, cursor } = args
  if (kind === 'issue') {
    if (issue !== undefined) invalid('Omit issue when listing issues.')
    const status = args.status ?? 'open'
    if (!['open', 'waiting', 'stuck', 'active', 'ended', 'untriaged'].includes(status))
      invalid('Issue status must be open, waiting, stuck, active, ended or untriaged.')
    const page = owner.issues.call(
      MANAGER_ISSUE_V2_METHOD.query,
      {
        managerId,
        scope: status === 'ended' ? 'ended' : 'open',
        ...(['waiting', 'stuck', 'active'].includes(status) ? { states: [status] } : {}),
        ...(status === 'untriaged' ? { untriaged: true } : {}),
        cursor,
        limit,
      },
      'manager',
    ) as ManagerIssueListResult
    return {
      entries: page.entries.map((head) => ({ ...entryHead(head), status: head.state })),
      total: page.total,
      nextCursor: page.nextCursor,
    }
  }
  const page = owner.paging.page(
    managerId,
    {
      managerId,
      kind: kind === 'todo' ? 'item' : kind,
      status: args.status ?? 'all',
      order: 'newest',
      ...(issue === undefined ? {} : { issue }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    },
    true,
    kind === 'todo' ? { todo: true } : undefined,
  )
  return {
    entries: page.entries.map((head) => ({ ...entryHead(head), status: head.status })),
    total: page.total,
    nextCursor: page.nextCursor,
  }
}
