// issue 第二版（71 号设计）给界面的显示数据。协议时间是秒，这里一律投影成毫秒（含嵌套的时间线、待办、现状）。
// 界面经 managerBoard 订阅读 issuesV2，经 managers.issues.* / managers.issue.* 命令读写，不直接发协议请求。
import type {
  ManagerChatMark,
  ManagerChatOriginal,
  ManagerChatOriginalParams,
} from '../../protocol/src/manager-issue-chat.mjs'
import type {
  ManagerChatMessageRef,
  ManagerIssueCaptureParams,
  ManagerIssueCloseParams,
  ManagerIssueContents,
  ManagerIssueHeadV2,
  ManagerIssueListCounts,
  ManagerIssueListOrder,
  ManagerIssueMembership,
  ManagerIssueMergeParams,
  ManagerIssueMoveParams,
  ManagerIssueNumber,
  ManagerIssueOpenState,
  ManagerIssueOrigin,
  ManagerIssueRelateParams,
  ManagerIssueReopenParams,
  ManagerIssueSource,
  ManagerIssueTimelinePage,
  ManagerIssueUnassignedEntry,
  ManagerIssueWriteResult,
} from '../../protocol/src/manager-issue-v2.mjs'
import type {
  ManagerIssue,
  ManagerIssueComment,
  ManagerIssueHead,
  ManagerIssueQuery,
} from '../../protocol/src/manager-issues.mjs'
import type { ManagerPostId } from '../../protocol/src/manager-posts.mjs'

export type { ManagerChatMark, ManagerChatTarget } from '../../protocol/src/manager-issue-chat.mjs'
export {
  isManagerIssueOrigin,
  MANAGER_ISSUE_ORIGINS,
  type ManagerChatMessageRef,
  type ManagerIssueCaptureMark,
  type ManagerIssueContents,
  type ManagerIssueEvent,
  type ManagerIssueEventKind,
  type ManagerIssueHeadV2,
  type ManagerIssueLine,
  type ManagerIssueListCounts,
  type ManagerIssueListOrder,
  type ManagerIssueMembership,
  type ManagerIssueNeed,
  type ManagerIssueNumber,
  type ManagerIssueOpenState,
  type ManagerIssueOrigin,
  type ManagerIssueOutcome,
  type ManagerIssueSource,
  type ManagerIssueState,
  type ManagerIssueStateWhy,
  type ManagerIssueTimelinePage,
  type ManagerIssueUnassignedEntry,
  type ManagerIssueWait,
  type ManagerTodo,
} from '../../protocol/src/manager-issue-v2.mjs'

/** 列表的分组，顺序即显示顺序（外部待分拣由外部来源的话题给）。 */
export type ManagerIssueGroup = ManagerIssueOpenState | 'ended' | 'none' | 'external'
export const MANAGER_ISSUE_GROUPS: readonly ManagerIssueGroup[] = [
  'waiting',
  'stuck',
  'active',
  'none',
  'external',
  'ended',
]
export const MANAGER_ISSUE_OPEN_GROUPS: readonly ManagerIssueOpenState[] = [
  'waiting',
  'stuck',
  'active',
]

/**
 * 列表筛选（按设备 + 经理记住，见 managers.issues.query）。字段与 issues/query 同义：
 * states 只作用于三个未结束分组（已结束组照常显示）；其余筛选对未结束、已结束都生效。
 * 新工具栏只保留 text、states、origins、order；needs/sources/externalSources/relatedTo/untriaged
 * 仅保留给程序化筛选，UI 读写时应使用 sanitizeIssueListFilter 清理旧记忆字段。
 */
export interface ManagerIssueFilter {
  states?: ManagerIssueOpenState[]
  /** 单一来源多选（OR）；空数组或全选五类等价于不限。 */
  origins?: ManagerIssueOrigin[]
  needs?: 'any' | 'owned' | 'relatedOnly'
  sources?: (ManagerIssueSource | 'none')[]
  /** 旧“外部”来源选项；发给设备时展开为 GitHub 和飞书，已由 origins 替代。 */
  externalSources?: true
  relatedTo?: ManagerIssueNumber
  untriaged?: true
  /** 2–100 字符才发给设备；更短的当作没有搜索 */
  text?: string
  order?: ManagerIssueListOrder
}

export interface ManagerIssueGroupView {
  /** 已加载的行，设备给的顺序；通知就地挪动过的行在下次刷新时校正位置 */
  entries: ManagerIssueHeadV2[]
  /** 设备给的命中数（“再显示 30 条（共 N）”） */
  total: number
  nextCursor: string | null
  /** 折叠组首次请求前为 false。 */
  loaded: boolean
}

export interface ManagerIssueUnassignedView {
  entries: ManagerIssueUnassignedEntry[]
  total: number
  /** 其中需要你处理的数量（组头“需要你 n”） */
  needs: number
  nextCursor: string | null
  loaded: boolean
}

export interface ManagerIssueListView {
  /** 当前生效的筛选（规范化后的；order 缺省 attention） */
  filter: ManagerIssueFilter
  groups: Record<ManagerIssueOpenState | 'ended', ManagerIssueGroupView>
  /** 不属于任何 issue：与筛选无关，每个经理一份 */
  none: ManagerIssueUnassignedView
  /** 有对话扩展且未使用搜索、来源、相关筛选时才有。组头用 counts.external，展开后的分页用 total。 */
  external: ManagerIssueGroupView | null
  /** 设备算的计数；还没读到为 null。needsYou 是 issue 页签角标 */
  counts: ManagerIssueListCounts | null
  /** 设备判闲置用的时间（毫秒） */
  now: number | null
  /** 显示的是缓存（换筛选、断线、回到看板），后台正在或等着重读 */
  stale: boolean
}

export interface ManagerIssueDetailView {
  /** issue/read 的 issue（含第二版字段、评论、讨论），时间已投影 */
  issue: ManagerIssue
  contents: ManagerIssueContents | null
  /** 有人在看时收到变动会重读；没人看时记成过期，下次打开先显示再重读 */
  stale: boolean
}

export interface ManagerIssueTimelineView {
  all?: ManagerIssueTimelinePage
  talk?: ManagerIssueTimelinePage
}

export interface ManagerIssueV2View {
  list: ManagerIssueListView
  details: Record<string, ManagerIssueDetailView>
  timelines: Record<string, ManagerIssueTimelineView>
  /** 条目编号 → 按时间从早到晚的完整讨论；没读过或已失效的键不存在。 */
  discussions: Partial<Record<ManagerPostId, ManagerIssueDiscussionRow[]>>
  /** 正在读的：list、group:<分组>、detail:X-n、timeline:X-n:<all|talk>、discussion:<条目编号> */
  loading: string[]
  /** 写入在途的 X-n（结束、重开、合并……），界面据此禁用对应按钮 */
  writing: string[]
  /** 最近一次读取没成：通道错误，界面据错误码说 */
  error: import('./channel/protocol.mjs').ChannelErrorShape | null
  /**
   * 条目页、工作线页上出现的 issue（归属与相关）的标题和状态：组头的状态点、“属于/相关于”标记用。
   * 核心从看板数据里收集编号，列表、详情、通知里见过的直接给，没见过的批量补读；读不到的不在里面。
   */
  refs: Record<string, ManagerIssueRef>
}

interface DiscussionEntry {
  /** 同一问答共用 entryId，用 role 区分。可用两者与 item_discussed 配对。 */
  entryId: string
  at: number
  text: string
}
export type ManagerIssueDiscussionRow = DiscussionEntry &
  (
    | { role: 'question'; actor: { kind: 'user' } }
    | { role: 'answer'; actor: { kind: 'manager' | 'question' } }
    | { role: 'comment'; actor: ManagerIssueComment['author'] }
    | { role: 'distilled'; actor: { kind: 'user' }; messages: ManagerChatMessageRef[] }
  )

/** 单订阅键 {kind:'managerChatMarks', deviceId, managerId, threadId} 的快照。 */
export interface ManagerChatMarksView {
  available: boolean
  loading: boolean
  entries: ManagerChatMark[]
  error: string | null
}
export type ManagerIssueRef = Pick<ManagerIssueHeadV2, 'id' | 'title' | 'state' | 'stateWhy'> & {
  outcome?: ManagerIssueHeadV2['outcome']
}

export const emptyIssueGroup = (): ManagerIssueGroupView => ({
  entries: [],
  total: 0,
  nextCursor: null,
  loaded: false,
})

export function emptyIssueList(filter: ManagerIssueFilter): ManagerIssueListView {
  return {
    filter,
    groups: {
      waiting: emptyIssueGroup(),
      stuck: emptyIssueGroup(),
      active: emptyIssueGroup(),
      ended: emptyIssueGroup(),
    },
    none: { entries: [], total: 0, needs: 0, nextCursor: null, loaded: false },
    external: null,
    counts: null,
    now: null,
    stale: false,
  }
}

export function emptyIssueV2View(filter: ManagerIssueFilter): ManagerIssueV2View {
  return {
    list: emptyIssueList(filter),
    details: {},
    timelines: {},
    discussions: {},
    loading: [],
    writing: [],
    error: null,
    refs: {},
  }
}

type Device = { deviceId: string }

/**
 * 第二版的界面命令（设备没声明 litchManagerIssueV2 时都回 unsupported）。读的结果落进看板话题的 issuesV2，
 * 写的回包里的列表头时间已是毫秒，界面不必等通知就能显示。
 */
export interface ManagerIssueV2Commands {
  /** 打开 issue 列表或换筛选：给 filter 就换掉按设备 + 经理记住的筛选；不给用记住的。断线时只换筛选、显示缓存 */
  'managers.issues.query': {
    params: Device & { managerId: string; filter?: ManagerIssueFilter; manual?: boolean }
    result: Record<string, never>
  }
  /** “再显示 30 条”；ended、none、external 第一次调用是展开时的首读 */
  'managers.issues.more': {
    params: Device & { managerId: string; group: ManagerIssueGroup }
    result: Record<string, never>
  }
  /** issue 选择器：未结束的，最近更新在前，按编号或标题搜；结果不进缓存，翻页传上一页的 nextCursor */
  'managers.issues.search': {
    params: Device & { managerId: string; text?: string; cursor?: string }
    result: { entries: ManagerIssueHeadV2[]; total: number; nextCursor: string | null }
  }
  /** 正看着哪些 issue 的详情（整组替换，空数组是不看了）；在看的收到变动就重读 */
  'managers.issue.watch': {
    params: Device & { managerId: string; watcher: string; ids: ManagerIssueNumber[] }
    result: null
  }
  /** 时间线：首读或 more 往更早翻；talk 只要评论和问答。详情首读已带最近 20 条“全部” */
  'managers.issue.timeline': {
    params: Device & {
      managerId: string
      id: ManagerIssueNumber
      filter?: 'all' | 'talk'
      more?: boolean
    }
    result: Record<string, never>
  }
  'managers.issue.discussion': {
    params: Device & { managerId: string; id: ManagerPostId }
    result: Record<string, never>
  }
  /** 跳转未能定位到消息时按条读取保存的原文，保留期外或不存在返回 null。 */
  'managers.chat.original': {
    params: Device & ManagerChatOriginalParams
    result: ManagerChatOriginal | null
  }
  /** 快速记录：idempotencyKey 由界面每次提交生成、失败重试时沿用；不给时核心生成（重试不去重） */
  'managers.issue.capture': {
    params: Device &
      Omit<ManagerIssueCaptureParams, 'idempotencyKey'> & {
        idempotencyKey?: string
      }
    result: { id: ManagerIssueNumber; created: boolean; head: ManagerIssueHeadV2 }
  }
  'managers.issue.close': {
    params: Device & ManagerIssueCloseParams
    result: ManagerIssueWriteResult
  }
  'managers.issue.reopen': {
    params: Device & ManagerIssueReopenParams
    result: ManagerIssueWriteResult
  }
  'managers.issue.merge': {
    params: Device & ManagerIssueMergeParams
    result: ManagerIssueWriteResult
  }
  /** 改归属（条目、待办、线；从“不属于任何 issue”移出也走它） */
  'managers.issue.move': {
    params: Device & ManagerIssueMoveParams
    result: ManagerIssueWriteResult
  }
  'managers.issue.relate': {
    params: Device & ManagerIssueRelateParams
    result: ManagerIssueWriteResult
  }
}
