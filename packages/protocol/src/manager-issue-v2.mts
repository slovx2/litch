// 经理 issue 第二版（litchManagerIssueV2，依赖 litchManagerIssues）：X-n 成为容器。
// 决策、请你做、报告、建议、待办和工作线各归属一个 X-n，可另外相关到其他 X-n；状态由设备按事实推导，
// 只有“已结束”手动设；时间线由设备在事实发生处写。定义见 protocol/extensions/manager-issue-v2.json。
// 本文件自包含（只引用同包的类型），设备与两端共用。时间一律为 Unix 秒。
import type { ManagerLine, ManagerLink } from './manager.mjs'
import type { ManagerObjectHead } from './manager-paging.mjs'
import type { ManagerPostId, ManagerPostKind } from './manager-posts.mjs'

export const MANAGER_ISSUE_V2_EXTENSION = 'litchManagerIssueV2' as const

/** 新方法；全部带 managerId，写入带 idempotencyKey。旧的 issues/list 保持第一版形状给未声明的连接。 */
export const MANAGER_ISSUE_V2_METHOD = {
  /** issue 列表（分组、筛选、键集合游标、计数）；第一版连接仍用 litch/manager/issues/list */
  query: 'litch/manager/issues/query',
  capture: 'litch/manager/issue/capture',
  close: 'litch/manager/issue/close',
  reopen: 'litch/manager/issue/reopen',
  merge: 'litch/manager/issue/merge',
  move: 'litch/manager/issue/move',
  relate: 'litch/manager/issue/relate',
  timeline: 'litch/manager/issue/timeline',
  unassigned: 'litch/manager/issue/unassigned',
} as const

// ---------- 常量 ----------

/** issues/query 的 ids 一次最多取多少个 */
export const MANAGER_ISSUE_IDS_MAX = 50
/** 未结束、没有更强事实的 issue：最近一次动静距今不超过它算进行中，超过算卡住 · 闲置。不做设置项。 */
export const ISSUE_IDLE_SECONDS = 24 * 60 * 60
/** 现状：一行纯文本，不含换行和 Markdown。 */
export const MANAGER_ISSUE_SUMMARY_LIMIT = 140
/** 快速记录的标题取首行，超过截断，整行原文进正文。 */
export const MANAGER_ISSUE_CAPTURE_TITLE_LIMIT = 120
/** 待办标题：一行纯文本。 */
export const MANAGER_TODO_TITLE_LIMIT = 120
/** 缺 issue 等错误里列出的最近活跃未结束 X-n 个数。 */
export const MANAGER_ISSUE_RECENT_CANDIDATES = 10
/** issue/read 与 issue_get 带的最近时间线条数，更早的走 timeline 分页。 */
export const MANAGER_ISSUE_DETAIL_EVENTS = 20
/** 投递末尾“现状过时”提示最多列几个 issue。 */
export const MANAGER_ISSUE_STALE_HINT_MAX = 5
/** 投递里附带的未整理快速记录最多几条。 */
export const MANAGER_ISSUE_UNTRIAGED_HINT_MAX = 10
/** 迁移一次性事件里每类未归类清单最多列几个编号。 */
export const MANAGER_ISSUE_MIGRATED_LIST_MAX = 30
/** 列表文字搜索的长度范围（Unicode 字符）。 */
export const MANAGER_ISSUE_SEARCH_MIN = 2
export const MANAGER_ISSUE_SEARCH_MAX = 100
/** 列表头 search_text 只取正文前这么多字符。 */
export const MANAGER_ISSUE_SEARCH_BODY_CHARS = 1000

// ---------- 编号 ----------

export type ManagerIssueNumber = `X-${number}`
export type ManagerTodoId = `I-${number}`
export type ManagerChatMessageId = `U-${number}`

/** 跳回经理会话中的原消息；at 为 Unix 秒，ordinal 从 0 开始。 */
export interface ManagerChatMessageRef {
  id: ManagerChatMessageId
  at: number
  threadId: string
  turnId: string
  ordinal: number
  clientMessageId?: string
}
/** 线在成员表里的编号。 */
export type ManagerThreadMemberId = `thread:${string}`
/**
 * 可以归属或相关到 issue 的对象：D/R/P/S、待办 I-n（只能归属）、线 thread:<id>，以及另一个 X-n（只能相关）。
 */
export type ManagerIssueMemberId =
  | ManagerPostId
  | ManagerTodoId
  | ManagerThreadMemberId
  | ManagerIssueNumber

export const isManagerIssueNumber = (value: unknown): value is ManagerIssueNumber =>
  typeof value === 'string' && /^X-[1-9][0-9]*$/.test(value)

export type ManagerIssueMemberKind =
  | 'decision'
  | 'request'
  | 'report'
  | 'suggestion'
  | 'todo'
  | 'line'
  | 'issue'

/** 解析成员编号；不认识的返回 null。 */
export function managerIssueMemberKind(id: string): ManagerIssueMemberKind | null {
  if (/^D-[1-9][0-9]*$/.test(id)) return 'decision'
  if (/^R-[1-9][0-9]*$/.test(id)) return 'request'
  if (/^P-[1-9][0-9]*$/.test(id)) return 'report'
  if (/^S-.+$/.test(id)) return 'suggestion'
  if (/^I-[1-9][0-9]*$/.test(id)) return 'todo'
  if (/^thread:.+$/.test(id)) return 'line'
  if (isManagerIssueNumber(id)) return 'issue'
  return null
}
export const managerThreadMemberId = (threadId: string): ManagerThreadMemberId =>
  `thread:${threadId}`

// ---------- 状态 ----------

/** 等你、卡住、进行中、已结束。 */
export type ManagerIssueState = 'waiting' | 'stuck' | 'active' | 'ended'
export type ManagerIssueOpenState = Exclude<ManagerIssueState, 'ended'>
export type ManagerIssueStateWhy =
  /** 等你：有待答条目或线的待答请求 */
  | 'needs'
  /** 卡住：线失败；经理没在运行而有排队的投递或未整理的快速记录 */
  | 'line_failed'
  | 'manager_down'
  /** 卡住：等外部（经理标的 wait，或设备观察到的 CI、回写） */
  | 'external_github'
  | 'external_ci'
  | 'external_feishu'
  | 'external_other'
  /** 卡住：闲置超过 ISSUE_IDLE_SECONDS */
  | 'idle'
  /** 进行中：线在跑；经理在处理或有投递排队；近期有动静 */
  | 'line'
  | 'manager'
  | 'recent'
  /** 已结束 */
  | 'done'
  | 'dropped'
  | 'merged'
export type ManagerIssueOutcome = 'done' | 'dropped' | 'merged'
/** 用户和经理能手动设的结束结果；merged 只由合并产生。 */
export type ManagerIssueCloseOutcome = Exclude<ManagerIssueOutcome, 'merged'>
/** 列表排序：等你 0、卡住 1、进行中 2；已结束不参与 attention 排序。 */
export const MANAGER_ISSUE_STATE_RANK: Record<ManagerIssueOpenState, number> = {
  waiting: 0,
  stuck: 1,
  active: 2,
}

/** 只表达设备观察不到的外部等待；不用于搁置。checkAt 过了仍卡住，界面写“已过复查时间”。 */
export interface ManagerIssueWait {
  on: 'github' | 'feishu' | 'other'
  what: string
  checkAt: number
  at: number
}
export type ManagerIssueWaitInput = Pick<ManagerIssueWait, 'on' | 'what' | 'checkAt'>

export interface ManagerIssueSummaryLine {
  text: string
  at: number
  /** 写入后本 issue 又发生了条目、线、外部、用户评论、结束或重开等事件 */
  stale: boolean
}

export interface ManagerIssueCaptureMark {
  /** 用户原文，建好后不再改 */
  raw: string
  from: 'quick' | 'composer'
  at: number
  /** 经理整理过（issue_update/merge/close 或挂条目）。false 时列表带“待整理” */
  triaged: boolean
}

/** X-n 的单一来源分类：飞书、GitHub、由用户创建（含经理代建）、由经理自主创建、其他（无法识别或历史无依据）。 */
export const MANAGER_ISSUE_ORIGINS = ['feishu', 'github', 'user', 'manager', 'other'] as const
export type ManagerIssueOrigin = (typeof MANAGER_ISSUE_ORIGINS)[number]
export const isManagerIssueOrigin = (value: unknown): value is ManagerIssueOrigin =>
  typeof value === 'string' && (MANAGER_ISSUE_ORIGINS as readonly string[]).includes(value)

/** X-n 上的第二版字段（ManagerIssue 与列表头都带；只发给声明 V2 的连接）。 */
export interface ManagerIssueV2Fields {
  state: ManagerIssueState
  stateWhy: ManagerIssueStateWhy
  /** 判定所依据的那次事实的时间 */
  stateSince: number
  /** 来源分类；新设备对 X-n 总是给出，旧设备可能省略。不替代 source 证据或 sources 外部关联。 */
  origin?: ManagerIssueOrigin
  summary: ManagerIssueSummaryLine | null
  /** 最近一条时间线；现状缺失或过时时列表行显示它 */
  latest: ManagerIssueEventHead | null
  /** 需要你：总数，其中多少来自相关条目 */
  needs: { count: number; related: number }
  lines: { running: number; failed: number; total: number }
  wait?: ManagerIssueWait
  capture?: ManagerIssueCaptureMark
  outcome?: ManagerIssueOutcome
  mergedInto?: ManagerIssueNumber
  /** 结束时间与原因（已结束才有） */
  ended?: { at: number; by: 'user' | 'manager'; reason: string | null }
  /** 同列表头的 replyOwed：详情据此解释为什么还不能结束；第二版设备在详情里总是给出 */
  replyOwed?: boolean
}

/**
 * 条目、待办、线、提案投影上的归属。null：迁移遗留（未归类）、迁移前已结束的历史，
 * 或来自显式不挂 issue 的线；'none' 只用于线本身（经理显式 noIssue）。
 */
export interface ManagerIssueMembership {
  issue: ManagerIssueNumber | 'none' | null
  relatedIssues: ManagerIssueNumber[]
}

// ---------- 经理待办（取代经理事项） ----------

export type ManagerTodoState = 'open' | 'done' | 'dropped'
export type ManagerTodoOwner = { kind: 'manager' } | { kind: 'line'; threadId: string }
export interface ManagerTodo {
  /** 沿用 I 计数器和旧编号 */
  id: ManagerTodoId
  /** 新建必填；null 只出现在迁移遗留和迁移前已结束的历史 */
  issue: ManagerIssueNumber | null
  title: string
  state: ManagerTodoState
  owner: ManagerTodoOwner
  links: ManagerLink[]
  /** done 可空，dropped 必填 */
  closedReason?: string
  revision: number
  createdAt: number
  updatedAt: number
  closedAt?: number
}

// ---------- 时间线 ----------

/**
 * 事件类型。line_ack（经理确认线失败已处理）和 wait（等待标记设定、修改、解除）是设计表外补的两种，
 * 因为这两件事都要求写时间线。迁移回填的旧历史标 migrated；旧 status 变更记为 edited(fields=status)，
 * 旧 relation 记为 related_changed，旧 followUp、read 不回填。
 */
export type ManagerIssueEventKind =
  | 'created'
  | 'edited'
  | 'summary'
  | 'comment'
  | 'question'
  | 'answer'
  | 'item_created'
  | 'item_resolved'
  | 'item_discussed'
  | 'user_words'
  | 'todo_added'
  | 'todo_closed'
  | 'report_posted'
  | 'report_edited'
  | 'item_moved'
  | 'related_changed'
  | 'line_started'
  | 'line_reported'
  | 'line_failed'
  | 'line_merged'
  | 'line_archived'
  | 'line_ack'
  | 'external'
  | 'external_reply'
  | 'wait'
  | 'merged'
  | 'ended'
  | 'reopened'

/** 也出现在相关 issue 时间线里的事件（带 via.related）。 */
export const MANAGER_ISSUE_RELATED_EVENT_KINDS: readonly ManagerIssueEventKind[] = [
  'item_created',
  'item_resolved',
  'item_discussed',
  'report_posted',
  'report_edited',
]
/** filter=talk 只要这些。 */
export const MANAGER_ISSUE_TALK_EVENT_KINDS: readonly ManagerIssueEventKind[] = [
  'comment',
  'question',
  'answer',
  'item_discussed',
  'user_words',
]
/**
 * 现状写入后出现这些事件即过时。经理自己的评论和现状更新不算：comment 只在 actor 为 user 时算，
 * item_discussed 也只算用户写的。补记的 user_words 和 distilled 讨论还须晚于现状的原始时间。
 * summary 本身不算；edited 不算（标题正文修改不改变进展）。
 */
export const MANAGER_ISSUE_STALE_EVENT_KINDS: readonly ManagerIssueEventKind[] = [
  'item_created',
  'item_resolved',
  'report_posted',
  'line_started',
  'line_reported',
  'line_failed',
  'line_merged',
  'external',
  'comment',
  'item_discussed',
  'user_words',
  'ended',
  'reopened',
]

export type ManagerIssueEventActor =
  | { kind: 'user' | 'manager' | 'device' | 'question' }
  | { kind: 'line'; threadId: string; title: string }
  /** login 是设备核过的身份；飞书为成员名或 open_id */
  | { kind: 'external'; provider: 'github' | 'feishu'; login: string | null }

/** 条目结局：决策 answered/ignored/withdrawn/expired；请你做 delivered/replied/ignored/cancelled；建议 started/dismissed/expired。 */
export type ManagerIssueItemResult =
  | 'answered'
  | 'ignored'
  | 'withdrawn'
  | 'expired'
  | 'delivered'
  | 'replied'
  | 'cancelled'
  | 'started'
  | 'dismissed'

/** 成员表外的“所在位置”：X-n、迁移遗留的无归属、或显式不挂 issue 的线。 */
export type ManagerIssuePlace = ManagerIssueNumber | 'none' | null

/** 每种事件的结构化摘要；只放引用和短摘要，不放外部正文。preview、firstLine 至多 160 字符。 */
export interface ManagerIssueEventBodies {
  created: {
    title: string
    via: 'user' | 'manager' | 'capture' | 'external'
    from?: 'quick' | 'composer'
    origin?: ManagerIssueOrigin
  }
  edited: {
    fields: ('title' | 'body' | 'status' | 'origin')[]
    origin?: { from: ManagerIssueOrigin; to: ManagerIssueOrigin }
  }
  summary: { text: string }
  comment: { commentId: string; preview: string }
  question: { questionId: string; preview: string }
  answer: { questionId: string; preview: string }
  item_created: { id: ManagerPostId; kind: ManagerPostKind; title: string }
  item_resolved: {
    id: ManagerPostId
    kind: ManagerPostKind
    title: string
    result: ManagerIssueItemResult
  }
  /** 只指向原讨论，不携带正文；同一问答对用 entryId 加 role 区分。 */
  item_discussed: {
    id: ManagerPostId
    kind: ManagerPostKind
    title: string
    entryId: string
    role: 'question' | 'answer' | 'comment' | 'distilled'
  }
  /** 经理归纳的文字与原消息引用；事件时间取这些消息中最晚的一条。 */
  user_words: {
    text: string
    messages: ManagerChatMessageRef[]
    distilledBy: 'manager'
  }
  todo_added: { id: ManagerTodoId; title: string }
  todo_closed: {
    id: ManagerTodoId
    title: string
    state: 'done' | 'dropped'
    reason: string | null
  }
  report_posted: { id: `P-${number}`; title: string }
  report_edited: { id: `P-${number}`; title: string; revision: number }
  item_moved: {
    object: ManagerIssueMemberId
    title: string
    from: ManagerIssuePlace
    to: ManagerIssuePlace
  }
  related_changed: {
    object: ManagerIssueMemberId
    added: ManagerIssueNumber[]
    removed: ManagerIssueNumber[]
  }
  line_started: { threadId: string; title: string; branch: string | null }
  line_reported: { threadId: string; title: string; firstLine: string; unverified: number }
  line_failed: { threadId: string; title: string; error: string | null }
  line_merged: { threadId: string; title: string; branch: string | null }
  line_archived: { threadId: string; title: string }
  line_ack: { threadId: string; title: string }
  external: {
    provider: 'github' | 'feishu'
    type: 'comment' | 'review' | 'ci' | 'merged' | 'closed' | 'reopened' | 'message'
    /** GitHub owner/repo#n；飞书 chatId 加线程键 */
    ref: string
    url: string | null
    /** 供外部平台的现有工具按需读取原文。 */
    eventKey?: string
    messageId?: string
    /** CI 结论（success、failure……），其余类型无 */
    conclusion?: string
    /** 这条外部事件解除了同平台的等待标记 */
    clearedWait?: true
  }
  external_reply: {
    provider: 'github'
    ref: string
    url: string | null
    purpose: 'ack' | 'result' | 'other'
    state: 'queued' | 'confirmed' | 'failed'
  }
  /** wait 为 null 表示解除；cleared 说明谁解除的 */
  wait: { wait: ManagerIssueWait | null; cleared?: 'manager' | 'external' | 'line' }
  /** 目标里记 from 的标题正文（并入时的快照），源里只记 into */
  merged: { from: ManagerIssueNumber; into: ManagerIssueNumber; title?: string; body?: string }
  ended: {
    outcome: ManagerIssueOutcome
    reason: string | null
    /** 连带放弃的待办 */
    droppedTodos: ManagerTodoId[]
    /** 有接单义务却未回复原帖时写明的原因 */
    noReply?: { ref: string; reason: string }[]
  }
  reopened: { reason: string | null }
}

interface ManagerIssueEventBase {
  /** 设备内单调递增；新扩展用 (at, seq) 排序，未声明的连接仍用 seq。 */
  seq: number
  /** 写入时的归属 issue */
  issueId: ManagerIssueNumber
  /** 事件涉及的对象 */
  objectId: ManagerIssueMemberId | null
  at: number
  actor: ManagerIssueEventActor
  /** 读时附注：属于相关对象（owner 是对象的归属 issue），或来自已并入本 issue 的 X-m */
  via?: { related: ManagerIssueNumber } | { mergedFrom: ManagerIssueNumber }
  migrated?: true
}
export type ManagerIssueEvent = {
  [K in ManagerIssueEventKind]: ManagerIssueEventBase & {
    kind: K
    body: ManagerIssueEventBodies[K]
  } & (K extends 'user_words' ? { actor: { kind: 'user' } } : unknown)
}[ManagerIssueEventKind]
/** 列表头里的 latest：同一形状，正文本来就只有摘要。 */
export type ManagerIssueEventHead = ManagerIssueEvent

// ---------- 列表 ----------

export type ManagerIssueSource = 'github' | 'feishu'
/** 列表行：只读 issue_state 索引行和至多一次 issue_events 主键查找，不读正文和评论。 */
export interface ManagerIssueHeadV2 extends ManagerIssueV2Fields {
  id: ManagerIssueNumber
  title: string
  author: 'user' | 'manager'
  revision: number
  createdAt: number
  /** 最近一次动静（见 issueLastActivity），列表“更新时间”与 updated 排序都用它；已结束行显示 ended.at */
  updatedAt: number
  unread: boolean
  sources: ManagerIssueSource[]
  /** 只发给声明 litchManagerIssueChat 的连接；一旦为真，不随条目移走等动作撤销。 */
  userInvolved?: boolean
  /** 有接单义务的外部线程还没有已确认或已排队的结果回复（“待在原帖回复”） */
  replyOwed: boolean
  todos: { open: number; total: number }
}

export type ManagerIssueListScope = 'open' | 'ended' | 'none'
export type ManagerIssueListOrder = 'attention' | 'updated' | 'newest'
export type ManagerIssueListAudience = 'mine' | 'external'
export interface ManagerIssueListParams {
  managerId: string
  /** 未结束 / 已结束（按需加载）/ 不属于任何 issue（条目见 unassigned） */
  scope: ManagerIssueListScope
  /** scope=open 时有效，缺省三种 */
  states?: ManagerIssueOpenState[]
  /** 仅 litchManagerIssueChat 的 scope=open 使用；缺省不分块。 */
  audience?: ManagerIssueListAudience
  /** 有需要你的条目；owned 有归属的；relatedOnly 只有相关的 */
  needs?: 'any' | 'owned' | 'relatedOnly'
  /** none 表示没有外部来源 */
  sources?: (ManagerIssueSource | 'none')[]
  /** 按来源多选（OR）；去重按五类排序，空数组、省略或全选五类均视为不限，生效时不拆外部组。 */
  origins?: ManagerIssueOrigin[]
  /** 与它相关的 issue（双向） */
  relatedTo?: ManagerIssueNumber
  /** 只看待整理 */
  untriaged?: true
  /** MANAGER_ISSUE_SEARCH_MIN–MAX 字符，对编号、标题、现状、正文前段和外部来源编号做大小写不敏感的包含匹配 */
  text?: string
  /**
   * 按编号批量取列表头（条目页组头补读状态用）：给了就忽略其余筛选与分页（scope 仍须合法），
   * 不论结束与否，按给出的顺序返回存在的那些，最多 MANAGER_ISSUE_IDS_MAX 个。需 litchManagerIssueV2
   */
  ids?: ManagerIssueNumber[]
  /** ended 固定按结束时间倒序，忽略此项 */
  order: ManagerIssueListOrder
  cursor?: string
  /** 缺省 30，最大 100（同 MANAGER_PAGE_SIZE） */
  limit?: number
}
export interface ManagerIssueListCounts {
  /** waiting、stuck、active 不受 states 影响；传了 audience 时只数该块。 */
  waiting: number
  stuck: number
  active: number
  ended: number
  /** 不属于任何 issue 分组里的对象数 */
  none: number
  /** 不属于任何 issue 分组里需要你处理的数量（待答、待处理、待开始、线的待答请求），同 unassigned 的 needs */
  noneNeeds: number
  untriaged: number
  /** 全经理需要你的对象数，按对象去重，不受筛选影响；与侧栏“N 待处理”同源 */
  needsYou: number
  /** 只发给声明 litchManagerIssueChat 的连接；外部块总数，不受 states、audience 影响。 */
  external?: number
  /** 未结束 issue 按来源的计数（含外部，不受 states、origins、audience、分页影响，应用其余搜索条件）；旧设备可能省略。 */
  byOrigin?: Record<ManagerIssueOrigin, number>
}
export interface ManagerIssueListResult {
  entries: ManagerIssueHeadV2[]
  /** 当前筛选在本 scope 下的命中数 */
  total: number
  nextCursor: string | null
  counts: ManagerIssueListCounts
  /** 本页判闲置用的时间；游标里带着，同一次翻页闲置判定不跳动 */
  now: number
}

// ---------- 详情（issue/read 对 V2 连接追加） ----------

/** 需要你：条目（归属或相关到本 issue）或线的待答请求。 */
export type ManagerIssueNeed =
  | {
      kind: 'object'
      /** 带 issue、relatedIssues；完整对象走现有 object/read、post 读取 */
      head: ManagerObjectHead
      /** 相关条目（归属是别的 issue） */
      related: boolean
    }
  | {
      kind: 'line'
      threadId: string
      title: string
      /** approval 审批；input 等用户输入；question 未被经理处理的异步或收尾问题 */
      request: 'approval' | 'input' | 'question'
    }

/** 详情里的线：只读会话树和回报事实，与 ManagerLine 同源。 */
export interface ManagerIssueLine {
  threadId: string
  title: string
  status: ManagerLine['status']
  running: boolean
  /** 最近一个回合以失败或引擎错误结束、之后没有新回合，且经理未确认 */
  failed: boolean
  branch: string | null
  ahead: number | null
  merged: boolean | null
  archived?: true
  reportPreview: string | null
  unverifiedCount: number
}

export interface ManagerFeishuThreadBinding {
  appId: string
  chatId: string
  /** 话题群 thread_id；普通群回复链根消息；私聊 chatId 加根消息 */
  threadKey: string
  url: string | null
  at: number
}

export interface ManagerIssueRelatedHead {
  id: ManagerIssueNumber
  title: string
  state: ManagerIssueState
  stateWhy: ManagerIssueStateWhy
}

export interface ManagerIssueContents {
  needs: ManagerIssueNeed[]
  /** 归属或相关到本 issue 的条目（含已处理的），needs 之外的历史；带 membership */
  items: ManagerObjectHead[]
  reports: ManagerObjectHead[]
  todos: ManagerTodo[]
  lines: ManagerIssueLine[]
  related: ManagerIssueRelatedHead[]
  mergedFrom: ManagerIssueNumber[]
  /** 最近 MANAGER_ISSUE_DETAIL_EVENTS 条，新在前；更早的用 timeline 方法 */
  timeline: ManagerIssueTimelinePage
  /** 现状写入之后导致过时的事件（现状未过时为空） */
  staleBy: ManagerIssueEventHead[]
  feishuThreads: ManagerFeishuThreadBinding[]
  /** 结束时写明未回复原帖的原因 */
  noReply: { ref: string; reason: string }[]
}

// ---------- 方法参数与结果 ----------

export interface ManagerIssueCaptureParams {
  managerId: string
  /** 首行作标题（去首尾空白，超过 MANAGER_ISSUE_CAPTURE_TITLE_LIMIT 截断、整行进正文），其余行进正文 */
  text: string
  from: 'quick' | 'composer'
  /** 客户端每次提交生成；重复提交返回同一个 X-n */
  idempotencyKey: string
}
export interface ManagerIssueCaptureResult {
  head: ManagerIssueHeadV2
  /** false：幂等重放，返回的是先前建好的 */
  created: boolean
}

export interface ManagerIssueCloseParams {
  managerId: string
  id: ManagerIssueNumber
  outcome: ManagerIssueCloseOutcome
  /** dropped 必填 */
  reason?: string
  /** 有接单义务的外部线程不回复原帖的原因（只有经理工具会用到；用户界面在原因不足时被拒） */
  noReply?: string
  idempotencyKey?: string
}
export interface ManagerIssueReopenParams {
  managerId: string
  id: ManagerIssueNumber
  reason?: string
  idempotencyKey?: string
}
export interface ManagerIssueMergeParams {
  managerId: string
  from: ManagerIssueNumber
  into: ManagerIssueNumber
  why?: string
  idempotencyKey?: string
}
export interface ManagerIssueMoveParams {
  managerId: string
  /** D/R/P/S、I-n 或 thread:<id> */
  object: Exclude<ManagerIssueMemberId, ManagerIssueNumber>
  /** 'none' 只用于线（显式不挂 issue） */
  to: ManagerIssueNumber | 'none'
  why?: string
  idempotencyKey?: string
}
export interface ManagerIssueRelateParams {
  managerId: string
  /** 条目、线或另一个 X-n；待办只有归属，不能相关 */
  object: Exclude<ManagerIssueMemberId, ManagerTodoId>
  add?: ManagerIssueNumber[]
  remove?: ManagerIssueNumber[]
  why?: string
  idempotencyKey?: string
}
/** 写操作的统一结果：受影响 issue 的新列表头（客户端就地更新），以及自动改写等附注。 */
export interface ManagerIssueWriteResult {
  heads: ManagerIssueHeadV2[]
  membership?: ManagerIssueMembership
  /** 例：X-9 已并入 X-12，记在 X-12 下 */
  note?: string
  /** 结束时连带放弃的待办 */
  droppedTodos?: ManagerTodoId[]
}

export interface ManagerIssueTimelineParams {
  managerId: string
  id: ManagerIssueNumber
  /** 原样回传 nextCursor，不在客户端解析；新旧扩展的游标不能混用。 */
  cursor?: string
  /** 缺省 30，最大 100 */
  limit?: number
  /** talk 包含评论、问答；新扩展还包含条目讨论和经理归纳的用户发言。 */
  filter?: 'all' | 'talk'
}
export interface ManagerIssueTimelinePage {
  /** 声明 litchManagerIssueChat 时按 (at, seq) 倒序，否则按 seq 倒序。 */
  entries: ManagerIssueEvent[]
  nextCursor: string | null
  /** 只发给声明 litchManagerIssueChat 的连接；本页出现的 D/R/P/S 各自的讨论条数。 */
  discussions?: Partial<Record<ManagerPostId, number>>
}

/** 新扩展的游标负载；线路上仍用字符串，旧版只有 seq 的游标不合法。 */
export type ManagerIssueChatTimelineCursor = [at: number, seq: number]

/** 拒绝旧 seq 游标和不完整的两元组；交给设备决定返回哪种请求错误。 */
export function parseManagerIssueChatTimelineCursor(
  cursor: string,
): ManagerIssueChatTimelineCursor | null {
  try {
    const key: unknown = JSON.parse(cursor)
    if (
      Array.isArray(key) &&
      key.length === 2 &&
      Number.isSafeInteger(key[0]) &&
      key[0] >= 0 &&
      Number.isSafeInteger(key[1]) &&
      key[1] > 0
    )
      return [key[0], key[1]]
  } catch {
    // JSON 解析失败与游标形状错误同样处理。
  }
  return null
}

export interface ManagerIssueUnassignedParams {
  managerId: string
  cursor?: string
  limit?: number
}
export type ManagerIssueUnassignedEntry =
  | { kind: 'object'; head: ManagerObjectHead; origin: 'migrated' | 'noIssueLine' }
  | { kind: 'todo'; todo: ManagerTodo; origin: 'migrated' }
  | {
      kind: 'line'
      line: ManagerIssueLine
      /** migrated 迁移时没找到归属；noIssueLine 经理显式不挂（线本身） */
      origin: 'migrated' | 'noIssueLine'
    }
  | {
      kind: 'lineRequest'
      threadId: string
      title: string
      request: 'approval' | 'input' | 'question'
      origin: 'noIssueLine'
    }
export interface ManagerIssueUnassignedPage {
  /** 按类型分组排列：条目、待办、线、线的待答请求；组内新在前 */
  entries: ManagerIssueUnassignedEntry[]
  total: number
  /** 其中需要你处理的数量（组头“需要你 n”） */
  needs: number
  nextCursor: string | null
}

/** 概览汇总（现状卡暂不显示，设备照常算）；与列表计数同源。 */
export interface ManagerIssueOverview {
  waiting: number
  stuck: number
  active: number
  endedLast7Days: number
  stuckIssues: {
    id: ManagerIssueNumber
    title: string
    stateWhy: ManagerIssueStateWhy
    since: number
  }[]
}

export interface ManagerIssueV2Requests {
  [MANAGER_ISSUE_V2_METHOD.query]: {
    params: ManagerIssueListParams
    result: ManagerIssueListResult
  }
  [MANAGER_ISSUE_V2_METHOD.capture]: {
    params: ManagerIssueCaptureParams
    result: ManagerIssueCaptureResult
  }
  [MANAGER_ISSUE_V2_METHOD.close]: {
    params: ManagerIssueCloseParams
    result: ManagerIssueWriteResult
  }
  [MANAGER_ISSUE_V2_METHOD.reopen]: {
    params: ManagerIssueReopenParams
    result: ManagerIssueWriteResult
  }
  [MANAGER_ISSUE_V2_METHOD.merge]: {
    params: ManagerIssueMergeParams
    result: ManagerIssueWriteResult
  }
  [MANAGER_ISSUE_V2_METHOD.move]: {
    params: ManagerIssueMoveParams
    result: ManagerIssueWriteResult
  }
  [MANAGER_ISSUE_V2_METHOD.relate]: {
    params: ManagerIssueRelateParams
    result: ManagerIssueWriteResult
  }
  [MANAGER_ISSUE_V2_METHOD.timeline]: {
    params: ManagerIssueTimelineParams
    result: ManagerIssueTimelinePage
  }
  [MANAGER_ISSUE_V2_METHOD.unassigned]: {
    params: ManagerIssueUnassignedParams
    result: ManagerIssueUnassignedPage
  }
}

// ---------- 错误 ----------

/** JSON-RPC error.data.code；正文用下面的文本函数，与经理工具错误同一份英文。 */
export const MANAGER_ISSUE_V2_ERROR = {
  /** 缺 issue/newIssue（线另可 noIssue） */
  issueRequired: 'issueRequired',
  /** 编号不存在或不属于本经理 */
  unknownIssue: 'unknownIssue',
  issueEnded: 'issueEnded',
  /** issue、newIssue、noIssue 同时给了多个，或 noIssue/'none' 用在线以外 */
  ownershipConflict: 'ownershipConflict',
  /** 结束被拦：归属的等你条目、线在跑、原帖未回复 */
  issueHasPending: 'issueHasPending',
  issueLineRunning: 'issueLineRunning',
  issueReplyOwed: 'issueReplyOwed',
  /** 合并到自己或已结束的 issue */
  invalidMerge: 'invalidMerge',
  /** 待办只有归属，不能相关；dropped 缺原因等 */
  invalidTodo: 'invalidTodo',
  /** 现状超长或含换行；wait 缺字段 */
  invalidIssueField: 'invalidIssueField',
} as const

export interface ManagerIssueCandidate {
  id: ManagerIssueNumber
  title: string
}
const candidates = (recent: readonly ManagerIssueCandidate[]) =>
  recent.length
    ? `Recently active: ${recent
        .slice(0, MANAGER_ISSUE_RECENT_CANDIDATES)
        .map((one) => `${one.id} ${one.title}`)
        .join(', ')}. Use summary to see all.`
    : 'There are no open issues yet; pass newIssue {title}.'
const utcDate = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10)
const quoteList = (ids: readonly string[]) => ids.join(', ')

/** 设备校验失败时的可读错误，带改法和候选，让经理一次改对。 */
export const managerIssueErrorText = {
  issueRequired: (recent: readonly ManagerIssueCandidate[]) =>
    `issue is required. Pass issue (an open X-n) or newIssue {title}. ${candidates(recent)}`,
  lineIssueRequired: (recent: readonly ManagerIssueCandidate[]) =>
    `Pass issue (an open X-n), newIssue {title}, or noIssue: true when this line serves no user issue. ${candidates(recent)}`,
  // 工具 schema 不带 pattern（Codex 会丢掉），格式错也走这条，提示写法
  notAnIssue: (id: string, recent: readonly ManagerIssueCandidate[]) =>
    isManagerIssueNumber(id)
      ? `${id} is not an issue of this manager. ${candidates(recent)}`
      : `${JSON.stringify(id)} is not an issue number; issue numbers look like X-12. ${candidates(recent)}`,
  issueEnded: (id: ManagerIssueNumber, outcome: ManagerIssueOutcome, at: number) =>
    `${id} ended as ${outcome} on ${utcDate(at)}. Reopen it with issue_reopen, or pass another issue or newIssue.`,
  onlyOneOwnership: (line: boolean) =>
    line ? 'Pass only one of issue, newIssue or noIssue.' : 'Pass only one of issue or newIssue.',
  noIssueOnlyForLines: 'noIssue is only for lines. Pass issue (an open X-n) or newIssue {title}.',
  itemsBecameTodos:
    'Items became issue todos. Use todo_add with issue (an open X-n) or newIssue; todo_update to finish or drop.',
  statusDerived:
    'Issue state is derived by Litch. Use wait {on, what, checkAt} for external waits, or issue_close.',
  waitingOnRemoved:
    'waitingOn was removed: Litch derives who is waiting from decisions, requests and lines. Raise a decision if you need the user.',
  followUpRemoved:
    'Follow-up was removed: comments on open issues always wake you; closed issues never do.',
  blocksRemoved:
    'Decision blocks was removed: todos have no blocked state. Explain the dependency in the decision background.',
  closePending: (id: ManagerIssueNumber, pending: readonly string[]) =>
    `${id} still has pending items owned by it: ${quoteList(pending)}. Withdraw, cancel or move them first.`,
  closeLineRunning: (id: ManagerIssueNumber, title: string) =>
    `Line "${title}" of ${id} is still running. Stop it or move it to another issue first.`,
  closeReplyOwed: (id: ManagerIssueNumber, refs: readonly string[]) =>
    `${id} has an accepted GitHub request without a result reply: ${quoteList(refs)}. Reply with external_write (purpose result) first, or pass noReply with the reason (for example the request was withdrawn on GitHub).`,
  mergeSelf: (id: ManagerIssueNumber) => `Cannot merge ${id} into itself.`,
  mergeIntoEnded: (id: ManagerIssueNumber) =>
    `${id} has ended. Reopen it with issue_reopen before merging into it.`,
  todoNotRelatable:
    'Todos belong to exactly one issue and cannot be related. Use issue_move to change it.',
  todoDropReason: 'reason is required when dropping a todo.',
  todoTitle: (length: number) =>
    `A todo title is one plain-text line of at most ${MANAGER_TODO_TITLE_LIMIT} characters; got ${length}.`,
  summaryTooLong: (length: number) =>
    `summary is one plain-text line of at most ${MANAGER_ISSUE_SUMMARY_LIMIT} characters without line breaks or Markdown; got ${length}.`,
  waitIncomplete: 'wait needs on (github, feishu or other), what and checkAt (Unix seconds).',
  invalidOrigin: 'origin must be one of feishu, github, user, manager or other.',
} as const

/** 结果里的附注（不报错）。 */
export const managerIssueNoteText = {
  mergedRewrite: (from: ManagerIssueNumber, into: ManagerIssueNumber) =>
    `${from} was merged into ${into}; recorded under ${into}.`,
  statusDerived: 'status is derived now; use issue_close/issue_reopen.',
  closeSummaryStale: (id: ManagerIssueNumber) =>
    `${id} ended with an out-of-date summary. Add a one-line conclusion with issue_update patch.summary.`,
  todosDropped: (ids: readonly ManagerTodoId[]) =>
    `Open todos were dropped with the issue: ${quoteList(ids)}.`,
} as const

// ---------- 给模型的短摘要与设备生成的提示 ----------

/** 时间线事件的一句英文短摘要，用在过时提示、summary 工具和迁移事件里（界面另按 i18n 渲染）。 */
export function managerIssueEventBrief(event: ManagerIssueEvent): string {
  switch (event.kind) {
    case 'created':
      return 'created'
    case 'edited': {
      const fields = event.body.fields.map((field) =>
        field === 'origin' && event.body.origin
          ? `origin (${event.body.origin.from} -> ${event.body.origin.to})`
          : field,
      )
      return `${fields.join(', ')} edited`
    }
    case 'summary':
      return 'summary updated'
    case 'comment':
      return `${event.actor.kind === 'user' ? 'user' : 'manager'} commented`
    case 'question':
      return 'question asked'
    case 'answer':
      return 'question answered'
    case 'item_created':
      return `${event.body.id} created`
    case 'item_resolved':
      return `${event.body.id} ${event.body.result}`
    case 'item_discussed':
      return `${event.body.id} discussed (${event.body.role})`
    case 'user_words':
      return 'user’s words recorded from chat'
    case 'todo_added':
      return `${event.body.id} added`
    case 'todo_closed':
      return `${event.body.id} ${event.body.state}`
    case 'report_posted':
      return `${event.body.id} posted`
    case 'report_edited':
      return `${event.body.id} edited`
    case 'item_moved':
      return `${event.body.object} moved from ${event.body.from ?? 'unassigned'} to ${event.body.to ?? 'unassigned'}`
    case 'related_changed':
      return `${event.body.object} relations changed`
    case 'line_started':
      return `line "${event.body.title}" started`
    case 'line_reported':
      return `line "${event.body.title}" reported`
    case 'line_failed':
      return `line "${event.body.title}" failed`
    case 'line_merged':
      return `line "${event.body.title}" merged`
    case 'line_archived':
      return `line "${event.body.title}" archived`
    case 'line_ack':
      return `failure of line "${event.body.title}" acknowledged`
    case 'external':
      return `${event.body.provider} ${event.body.type} on ${event.body.ref}`
    case 'external_reply':
      return `reply ${event.body.state} on ${event.body.ref}`
    case 'wait':
      return event.body.wait ? `waiting on ${event.body.wait.on}` : 'wait cleared'
    case 'merged':
      return `${event.body.from} merged into ${event.body.into}`
    case 'ended':
      return `ended as ${event.body.outcome}`
    case 'reopened':
      return 'reopened'
  }
}

/** 投递末尾的现状过时提示；调用方按过时时长排序，这里截到 MANAGER_ISSUE_STALE_HINT_MAX。空数组返回空串。 */
export function managerIssueStaleHint(
  entries: readonly { id: ManagerIssueNumber; because: string }[],
): string {
  const shown = entries.slice(0, MANAGER_ISSUE_STALE_HINT_MAX)
  if (!shown.length) return ''
  return `Summaries out of date: ${shown.map((one) => `${one.id} (${one.because})`).join(', ')}. Update with issue_update patch.summary.`
}

/** 经理每次被唤醒都附上，直到整理完；按时间排序，截到 MANAGER_ISSUE_UNTRIAGED_HINT_MAX。空数组返回空串。 */
export function managerIssueUntriagedHint(entries: readonly ManagerIssueCandidate[]): string {
  const shown = entries.slice(0, MANAGER_ISSUE_UNTRIAGED_HINT_MAX)
  if (!shown.length) return ''
  return `Untidied captures: ${shown.map((one) => `${one.id} "${one.title}"`).join(', ')}. Tidy each with issue_update (title, body, summary) or merge it into an existing issue with issue_merge.`
}

/** 快速记录（issue-captured）事件正文。 */
export function managerIssueCapturedText(id: ManagerIssueNumber, raw: string): string {
  return `The user captured ${id}:\n\n${raw}\n\nTidy it now: rewrite the title, keep the user's words in the body, write a summary, and merge it into an existing issue if it duplicates one. Then act on it within your authority or leave it; do not ask the user to confirm the tidy-up.`
}

export interface ManagerIssueMigratedInput {
  unassigned: {
    decisions: string[]
    requests: string[]
    suggestions: string[]
    todos: string[]
    lines: string[]
  }
  /** 原来标了“等用户”的 X-n */
  waitingOnUser: ManagerIssueNumber[]
  /** 跟进暂停、现在恢复为评论即叫醒的未结束 X-n */
  followUpResumed: ManagerIssueNumber[]
  /** 原来受阻、迁成已过复查时间的 wait 的 X-n */
  blocked: ManagerIssueNumber[]
  /** why 或 unverified 非空、迁移时删掉说明的未完成待办 */
  todosLostNotes: ManagerTodoId[]
}
/** 一次性事件 issue-v2-migrated 的正文；清单每类截到 MANAGER_ISSUE_MIGRATED_LIST_MAX。 */
export function managerIssueMigratedText(input: ManagerIssueMigratedInput): string {
  const list = (ids: readonly string[]) => {
    const shown = ids.slice(0, MANAGER_ISSUE_MIGRATED_LIST_MAX).join(', ')
    return ids.length > MANAGER_ISSUE_MIGRATED_LIST_MAX
      ? `${shown} and ${ids.length - MANAGER_ISSUE_MIGRATED_LIST_MAX} more`
      : shown
  }
  const groups = (
    [
      ['decisions', input.unassigned.decisions],
      ['For you requests', input.unassigned.requests],
      ['suggestions', input.unassigned.suggestions],
      ['todos', input.unassigned.todos],
      ['lines', input.unassigned.lines],
    ] as const
  ).filter(([, ids]) => ids.length)
  return [
    'Litch upgraded the Console: issues (X-n) are now containers. Every decision, For you request, report, suggestion and todo belongs to exactly one issue (pass issue or newIssue); each line you start belongs to an issue unless you pass noIssue: true. Litch derives each open issue’s state (waiting for the user, stuck, in progress); end issues with issue_close. Manager items became todos inside issues (todo_add, todo_update).',
    groups.length
      ? `Unassigned after migration, shown to the user under "Not in any issue": ${groups.map(([name, ids]) => `${name}: ${list(ids)}`).join('; ')}. Move each into an issue with issue_move, or create one with issue_create; the group disappears once empty.`
      : '',
    'summary is the board home page. To list more entries or see unassigned todo titles, use board_list with the kind you need and issue: "none" for unassigned entries. Read full entries with issue_get, get or post_get.',
    input.waitingOnUser.length
      ? `These issues were marked as waiting for the user; raise a decision or For you request where the user really must act: ${list(input.waitingOnUser)}.`
      : '',
    input.blocked.length
      ? `These blocked issues now carry an overdue wait from their old reason; recheck and update or clear wait: ${list(input.blocked)}.`
      : '',
    input.followUpResumed.length
      ? `Follow-up was paused on these open issues; user comments on them now wake you: ${list(input.followUpResumed)}.`
      : '',
    input.todosLostNotes.length
      ? `Migration removed the why and unverified notes of these open todos; put anything still needed back into the title or a decision: ${list(input.todosLostNotes)}.`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

// ---------- 旧连接的投影（未声明 V2） ----------

/** X-n 的四态映射回第一版 status。 */
export function legacyIssueStatus(
  state: ManagerIssueState,
  outcome?: ManagerIssueOutcome,
): 'open' | 'in_progress' | 'blocked' | 'resolved' | 'closed' {
  if (state === 'ended') return outcome === 'dropped' ? 'closed' : 'resolved'
  return state === 'waiting' ? 'open' : state === 'stuck' ? 'blocked' : 'in_progress'
}
/** 第一版 waiting.on：等你 → user，其余未结束 → agent；已结束没有。 */
export function legacyIssueWaitingOn(state: ManagerIssueState): 'user' | 'agent' | null {
  return state === 'ended' ? null : state === 'waiting' ? 'user' : 'agent'
}
/** 第一版 waiting 整个对象：on 按四态，why 取最接近的旧依据，since 用 stateSince。 */
export function legacyIssueWaiting(
  fields: Pick<ManagerIssueV2Fields, 'state' | 'stateWhy' | 'stateSince'>,
): {
  on: 'user' | 'agent'
  why: 'line' | 'turn' | 'manager' | 'blocked' | 'user'
  since: number
} | null {
  const on = legacyIssueWaitingOn(fields.state)
  if (!on) return null
  const why =
    fields.stateWhy === 'line'
      ? 'line'
      : fields.stateWhy === 'manager'
        ? 'turn'
        : fields.stateWhy === 'needs'
          ? 'manager'
          : fields.stateWhy === 'recent'
            ? 'user'
            : 'blocked'
  return { on, why, since: fields.stateSince }
}
/** board.items 的旧事项状态。 */
export function legacyItemStatus(
  todo: Pick<ManagerTodo, 'state' | 'owner'>,
): 'backlog' | 'running' | 'done' | 'deferred' {
  if (todo.state === 'done') return 'done'
  if (todo.state === 'dropped') return 'deferred'
  return todo.owner.kind === 'line' ? 'running' : 'backlog'
}
/**
 * 旧客户端改 status：resolved/closed 按结束处理，已结束时改回 open 按重开处理，其余接受但不改变任何东西。
 * 旧经理会话（工具）只映射 resolved/closed，其余报 statusDerived，见 legacyToolIssueStatus。
 */
export function legacyClientIssueStatus(
  status: string,
  ended: boolean,
):
  | { action: 'close'; outcome: ManagerIssueCloseOutcome }
  | { action: 'reopen' }
  | { action: 'none' } {
  if (status === 'resolved')
    return ended ? { action: 'none' } : { action: 'close', outcome: 'done' }
  if (status === 'closed')
    return ended ? { action: 'none' } : { action: 'close', outcome: 'dropped' }
  if (ended && status === 'open') return { action: 'reopen' }
  return { action: 'none' }
}
export function legacyToolIssueStatus(
  status: string,
): { action: 'close'; outcome: ManagerIssueCloseOutcome } | { action: 'reject' } {
  if (status === 'resolved') return { action: 'close', outcome: 'done' }
  if (status === 'closed') return { action: 'close', outcome: 'dropped' }
  return { action: 'reject' }
}
