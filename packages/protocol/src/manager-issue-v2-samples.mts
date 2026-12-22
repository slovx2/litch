// issue 第二版的设备快照样例：同一个经理迁移前（第一版协议形状）与迁移后（第二版形状）各一份。
// 核心线的模拟数据、界面线的预览场景、设备线的迁移夹具都对着它开发；改了迁移规则要同步改这里，
// packages/device/test/manager-issue-v2-samples.test.mts 用推导函数核对迁移后的状态。
// 世界：X-1 登录跳回首页（线在跑、待答决策）、X-2 飞书私聊绑定（受阻 → 等你）、X-3 GitHub 来的请求（受阻）、
// X-4 已解决、X-5 已关闭、X-6 设备离线重连（线在跑）、X-8 经理标了“等用户”的旧 issue；另有找不到归属的
// D-38、I-56、线 t-cleanup 及其建议卡 S-p1。

import type {
  ManagerBoard,
  ManagerDecision,
  ManagerItem,
  ManagerLine,
  ManagerQuestion,
  ManagerRequest,
} from './manager.mjs'
import type { ManagerChatMarksPage } from './manager-issue-chat.mjs'
import type {
  ManagerChatMessageRef,
  ManagerIssueEvent,
  ManagerIssueHeadV2,
  ManagerIssueLine,
  ManagerIssueListResult,
  ManagerIssueMembership,
  ManagerIssueMigratedInput,
  ManagerIssueOverview,
  ManagerIssueTimelinePage,
  ManagerIssueUnassignedPage,
  ManagerTodo,
} from './manager-issue-v2.mjs'
import type { ManagerIssueDetail, ManagerIssueHead } from './manager-issues.mjs'
import type { ManagerObjectHead, ManagerObjectPage } from './manager-paging.mjs'
import type { ManagerRelation } from './manager-posts.mjs'

const T0 = 1_796_000_000
const HOUR = 3600
const DAY = 24 * HOUR
export const SAMPLE_MANAGER_ID = 'manager-sample'
/** 迁移执行的时刻；迁移后快照的“现在”比它晚十分钟 */
export const SAMPLE_MIGRATED_AT = T0 + 4 * DAY
export const SAMPLE_NOW = SAMPLE_MIGRATED_AT + 600

// ---------- 构造器（只填样例用到的默认值） ----------

const decision = (
  id: `D-${number}`,
  title: string,
  at: number,
  patch: Partial<ManagerDecision> = {},
): ManagerDecision => ({
  id,
  title,
  background: '',
  options: [
    { id: 'a', label: '原页面', description: '' },
    { id: 'b', label: '首页', description: '' },
  ],
  recommend: 'a',
  default: { kind: 'ask' },
  blocks: [],
  links: [],
  basis: [],
  landed: [],
  revision: 1,
  status: 'open',
  checked: null,
  answer: null,
  closed: null,
  createdAt: at,
  updatedAt: at,
  ...patch,
})
const item = (
  id: `I-${number}`,
  title: string,
  status: ManagerItem['status'],
  at: number,
  patch: Partial<ManagerItem> = {},
): ManagerItem => ({
  id,
  title,
  status,
  owner: { kind: 'manager' },
  blockedBy: [],
  why: '',
  links: [],
  basis: [],
  unverified: [],
  revision: 1,
  checked: null,
  createdAt: at,
  updatedAt: at,
  ...patch,
})
const lineV1 = (
  threadId: string,
  title: string,
  status: ManagerLine['status'],
  startedAt: number,
): ManagerLine => ({
  threadId,
  parentThreadId: 'thread-manager',
  title,
  harness: 'claude-code',
  cwd: '/workspace/sample',
  status,
  running: status === 'running',
  startedAt,
  elapsedSeconds: null,
  branch: `feat/${threadId}`,
  ahead: 2,
  merged: false,
  worktreeExists: true,
  report: null,
  unverified: [],
})
const relation = (
  id: string,
  from: ManagerRelation['from'],
  to: ManagerRelation['to'],
  kind: ManagerRelation['kind'],
  at: number,
): ManagerRelation => ({ id, from, to, kind, at, by: 'manager' })
const issue = (target: string) => ({ kind: 'issue' as const, target })
const headV1 = (
  id: `X-${number}`,
  title: string,
  status: ManagerIssueHead['status'],
  at: number,
  patch: Partial<ManagerIssueHead> = {},
): ManagerIssueHead => ({
  id,
  kind: 'ordinary',
  title,
  preview: '',
  status,
  stateGroup: status === 'resolved' || status === 'closed' ? 'closed' : 'open',
  author: 'manager',
  followUp: 'on',
  unread: false,
  revision: 1,
  createdAt: at,
  updatedAt: at,
  ...patch,
})

// ---------- 迁移前 ----------

const before = {
  issues: [
    headV1('X-1', '登录后跳回首页', 'in_progress', T0, { updatedAt: T0 + 3 * DAY }),
    headV1('X-2', '飞书私聊绑定失败', 'blocked', T0 + HOUR, {
      blockedReason: '等飞书后台开通私聊权限',
      updatedAt: T0 + 2 * DAY,
    }),
    headV1('X-3', 'org/repo#108 导出报错', 'blocked', T0 + 2 * HOUR, {
      blockedReason: '等 @alice 补复现步骤',
      updatedAt: T0 + 3 * DAY,
    }),
    headV1('X-4', '首页闪烁', 'resolved', T0 + 3 * HOUR, { updatedAt: T0 + DAY }),
    headV1('X-5', '误报：图标模糊', 'closed', T0 + 4 * HOUR, { updatedAt: T0 + DAY }),
    headV1('X-6', '设备离线重连', 'open', T0 + 5 * HOUR, { updatedAt: T0 + 3 * DAY }),
    headV1('X-8', '整理快捷键文档', 'open', T0 + 6 * HOUR, {
      author: 'user',
      followUp: 'off',
      updatedAt: T0 + HOUR * 7,
      waiting: { on: 'user', why: 'marked', since: T0 + HOUR * 7 },
    }),
  ],
  board: {
    managerId: SAMPLE_MANAGER_ID,
    situation: { text: '### 正在做\n- **登录**：线在复现 #X-1', at: T0 + 3 * DAY },
    decisions: [
      decision('D-30', '是否保留旧登录页', T0 + HOUR, {
        status: 'answered',
        answer: { optionId: 'a', text: '', by: 'user', at: T0 + 2 * HOUR },
      }),
      decision('D-38', '日志保留几天', T0 + 2 * DAY),
      decision('D-40', '回跳到哪一页？', T0 + 3 * DAY),
      decision('D-41', '是否保留旧 token', T0 + 3 * DAY + HOUR),
    ],
    items: [
      item('I-55', '复现登录跳转并给出原因', 'running', T0 + 2 * DAY, {
        owner: { kind: 'line', threadId: 't-login' },
      }),
      item('I-56', '清理过期分支', 'backlog', T0 + 2 * DAY),
      item('I-57', '核对 0.53 发布说明', 'done', T0 + DAY),
      item('I-58', '等 @alice 的复现步骤后再排期', 'blocked', T0 + 3 * DAY, {
        why: '没有复现步骤无法定位',
        unverified: ['Windows 上没验'],
      }),
      item('I-59', '登录页改版', 'deferred', T0 + DAY),
    ],
    requests: [
      {
        id: 'R-7',
        title: '在飞书后台补权限',
        description: '开发者后台 → 权限管理 → 私聊消息',
        buttonLabel: '已开通',
        basis: [],
        links: [],
        revision: 1,
        status: 'open',
        response: null,
        cancelled: null,
        createdAt: T0 + 2 * DAY,
        updatedAt: T0 + 2 * DAY,
      } satisfies ManagerRequest,
    ],
    lines: [
      lineV1('t-login', '复现登录跳转', 'running', T0 + 3 * DAY),
      lineV1('t-retry', '桌面端重试', 'running', T0 + 3 * DAY + HOUR),
      lineV1('t-cleanup', '整理仓库', 'idle', T0 + 2 * DAY),
    ],
    relations: [
      relation('r1', { kind: 'item', target: 'D-40' }, issue('X-1'), 'derived', T0 + 3 * DAY),
      // D-41：最早的 source 关系定归属（X-2），related 关系成为相关（X-1）
      relation(
        'r2',
        issue('X-2'),
        { kind: 'item', target: 'D-41' },
        'derived',
        T0 + 3 * DAY + HOUR,
      ),
      relation(
        'r3',
        { kind: 'item', target: 'D-41' },
        issue('X-1'),
        'related',
        T0 + 3 * DAY + HOUR,
      ),
      relation('r4', { kind: 'item', target: 'R-7' }, issue('X-2'), 'derived', T0 + 2 * DAY),
      relation('r5', { kind: 'item', target: 'P-9' }, issue('X-1'), 'related', T0 + 3 * DAY),
      relation('r6', { kind: 'item', target: 'I-55' }, issue('X-1'), 'related', T0 + 2 * DAY),
      relation('r7', { kind: 'item', target: 'I-58' }, issue('X-3'), 'related', T0 + 3 * DAY),
      relation('r8', { kind: 'item', target: 'I-59' }, issue('X-1'), 'related', T0 + DAY),
      relation('r9', { kind: 'thread', target: 't-login' }, issue('X-1'), 'related', T0 + 3 * DAY),
      relation('r10', { kind: 'thread', target: 't-retry' }, issue('X-6'), 'related', T0 + 3 * DAY),
      relation('r11', { kind: 'item', target: 'D-30' }, issue('X-4'), 'derived', T0 + HOUR),
    ],
    activities: [],
    changes: [],
  } satisfies ManagerBoard,
  /** 报告与建议卡不在 board.decisions/items 里，单列它们的编号与来源 */
  reports: [{ id: 'P-9' as const, title: '复现记录', createdAt: T0 + 3 * DAY }],
  suggestions: [
    { id: 'S-p1' as const, title: '删掉无用脚本', sourceThreadId: 't-cleanup', pending: true },
  ],
  /** X-3 绑定的 GitHub 线程（external_refs）与接单义务 */
  externalRefs: [{ issueId: 'X-3' as const, ref: 'org/repo#108', mandate: true }],
} as const

// ---------- 迁移后 ----------

const M = SAMPLE_MIGRATED_AT
const owned = (issue: ManagerIssueMembership['issue'], ...relatedIssues: `X-${number}`[]) => ({
  issue,
  relatedIssues,
})
const objectHead = (
  id: ManagerObjectHead['id'],
  kind: ManagerObjectHead['kind'],
  title: string,
  pending: boolean,
  at: number,
  membership: ManagerIssueMembership,
  issueTitle: string | null,
): ManagerObjectHead => ({
  id,
  kind,
  title,
  preview: '',
  status: pending ? (kind === 'suggestion' ? 'pending' : 'open') : 'answered',
  pending,
  revision: 1,
  createdAt: at,
  updatedAt: at,
  issueTitle,
  ...membership,
})
/** 迁移后全部条目的列表头（含归属），决策页分组、详情“需要你”、状态推导都从这里取 */
const objects: ManagerObjectHead[] = [
  objectHead(
    'D-40',
    'decision',
    '回跳到哪一页？',
    true,
    T0 + 3 * DAY,
    owned('X-1'),
    '登录后跳回首页',
  ),
  objectHead(
    'D-41',
    'decision',
    '是否保留旧 token',
    true,
    T0 + 3 * DAY + HOUR,
    owned('X-2', 'X-1'),
    '飞书私聊绑定失败',
  ),
  objectHead(
    'R-7',
    'request',
    '在飞书后台补权限',
    true,
    T0 + 2 * DAY,
    owned('X-2'),
    '飞书私聊绑定失败',
  ),
  {
    ...objectHead('P-9', 'report', '复现记录', false, T0 + 3 * DAY, owned('X-1'), '登录后跳回首页'),
    status: 'read',
  },
  objectHead('D-30', 'decision', '是否保留旧登录页', false, T0 + HOUR, owned('X-4'), '首页闪烁'),
  // 未归类：找不到归属的未完成决策；不挂 issue 的线带出的待开始建议卡
  objectHead('D-38', 'decision', '日志保留几天', true, T0 + 2 * DAY, owned(null), null),
  objectHead('S-p1', 'suggestion', '删掉无用脚本', true, T0 + 2 * DAY, owned(null), null),
]
const issueLine = (
  threadId: string,
  title: string,
  running: boolean,
  membership: ManagerIssueMembership,
): ManagerIssueLine & ManagerIssueMembership => ({
  threadId,
  title,
  status: running ? 'running' : 'idle',
  running,
  failed: false,
  branch: `feat/${threadId}`,
  ahead: 2,
  merged: false,
  reportPreview: null,
  unverifiedCount: 0,
  ...membership,
})
const lines = [
  issueLine('t-login', '复现登录跳转', true, owned('X-1')),
  issueLine('t-retry', '桌面端重试', true, owned('X-6')),
  issueLine('t-cleanup', '整理仓库', false, owned(null)),
]
const todos: ManagerTodo[] = [
  {
    id: 'I-55',
    issue: 'X-1',
    title: '复现登录跳转并给出原因',
    state: 'open',
    owner: { kind: 'line', threadId: 't-login' },
    links: [],
    revision: 2,
    createdAt: T0 + 2 * DAY,
    updatedAt: M,
  },
  {
    id: 'I-56',
    issue: null,
    title: '清理过期分支',
    state: 'open',
    owner: { kind: 'manager' },
    links: [],
    revision: 2,
    createdAt: T0 + 2 * DAY,
    updatedAt: M,
  },
  {
    id: 'I-57',
    issue: null,
    title: '核对 0.53 发布说明',
    state: 'done',
    owner: { kind: 'manager' },
    links: [],
    revision: 2,
    createdAt: T0 + DAY,
    updatedAt: M,
    closedAt: T0 + DAY,
  },
  {
    id: 'I-58',
    issue: 'X-3',
    title: '等 @alice 的复现步骤后再排期',
    state: 'open',
    owner: { kind: 'manager' },
    links: [],
    revision: 2,
    createdAt: T0 + 3 * DAY,
    updatedAt: M,
  },
  {
    id: 'I-59',
    issue: 'X-1',
    title: '登录页改版',
    state: 'dropped',
    owner: { kind: 'manager' },
    links: [],
    closedReason: '旧事项已推迟',
    revision: 2,
    createdAt: T0 + DAY,
    updatedAt: M,
    closedAt: T0 + DAY,
  },
]
const headV2 = (
  id: `X-${number}`,
  title: string,
  patch: Pick<ManagerIssueHeadV2, 'state' | 'stateWhy' | 'stateSince' | 'updatedAt'> &
    Partial<ManagerIssueHeadV2>,
): ManagerIssueHeadV2 => ({
  id,
  title,
  author: 'manager',
  origin: 'other',
  revision: 2,
  createdAt: T0,
  unread: false,
  sources: [],
  replyOwed: false,
  summary: null,
  latest: null,
  needs: { count: 0, related: 0 },
  lines: { running: 0, failed: 0, total: 0 },
  todos: { open: 0, total: 0 },
  ...patch,
})

const event = <E extends ManagerIssueEvent>(value: E): E => ({ ...value, migrated: true })
const e = {
  x1Created: event({
    seq: 1,
    issueId: 'X-1',
    objectId: null,
    at: T0,
    actor: { kind: 'manager' },
    kind: 'created',
    body: { title: '登录后跳回首页', via: 'manager' },
  }),
  x8Comment: event({
    seq: 8,
    issueId: 'X-8',
    objectId: null,
    at: T0 + 7 * HOUR,
    actor: { kind: 'user' },
    kind: 'comment',
    body: { commentId: 'c-8', preview: '先放着，下周再说' },
  }),
  x4Ended: event({
    seq: 10,
    issueId: 'X-4',
    objectId: null,
    at: T0 + DAY,
    actor: { kind: 'manager' },
    kind: 'ended',
    body: { outcome: 'done', reason: null, droppedTodos: [] },
  }),
  x5Ended: event({
    seq: 11,
    issueId: 'X-5',
    objectId: null,
    at: T0 + DAY,
    actor: { kind: 'manager' },
    kind: 'ended',
    body: { outcome: 'dropped', reason: null, droppedTodos: [] },
  }),
  x1Comment: event({
    seq: 14,
    issueId: 'X-1',
    objectId: null,
    at: T0 + 2 * DAY,
    actor: { kind: 'user' },
    kind: 'comment',
    body: { commentId: 'c-14', preview: '只在 Safari 上出现' },
  }),
  r7Created: event({
    seq: 15,
    issueId: 'X-2',
    objectId: 'R-7',
    at: T0 + 2 * DAY,
    actor: { kind: 'manager' },
    kind: 'item_created',
    body: { id: 'R-7', kind: 'request', title: '在飞书后台补权限' },
  }),
  d40Created: event({
    seq: 20,
    issueId: 'X-1',
    objectId: 'D-40',
    at: T0 + 3 * DAY,
    actor: { kind: 'manager' },
    kind: 'item_created',
    body: { id: 'D-40', kind: 'decision', title: '回跳到哪一页？' },
  }),
  p9Posted: event({
    seq: 21,
    issueId: 'X-1',
    objectId: 'P-9',
    at: T0 + 3 * DAY,
    actor: { kind: 'manager' },
    kind: 'report_posted',
    body: { id: 'P-9', title: '复现记录' },
  }),
  x3Status: event({
    seq: 22,
    issueId: 'X-3',
    objectId: null,
    at: T0 + 3 * DAY,
    actor: { kind: 'manager' },
    kind: 'edited',
    body: { fields: ['status'] },
  }),
  x6Comment: event({
    seq: 23,
    issueId: 'X-6',
    objectId: null,
    at: T0 + 3 * DAY,
    actor: { kind: 'manager' },
    kind: 'comment',
    body: { commentId: 'c-23', preview: '两条线分别修 SSH 与桌面端重试' },
  }),
  d41Created: event({
    seq: 24,
    issueId: 'X-2',
    objectId: 'D-41',
    at: T0 + 3 * DAY + HOUR,
    actor: { kind: 'manager' },
    kind: 'item_created',
    body: { id: 'D-41', kind: 'decision', title: '是否保留旧 token' },
  }),
}
/** 读 X-1 的时间线时，相关对象 D-41 的事件带“属于 X-2” */
const d41SeenFromX1 = { ...e.d41Created, via: { related: 'X-2' as const } }

const heads = {
  x1: headV2('X-1', '登录后跳回首页', {
    state: 'waiting',
    stateWhy: 'needs',
    stateSince: T0 + 3 * DAY + HOUR,
    updatedAt: T0 + 3 * DAY + HOUR,
    latest: d41SeenFromX1,
    needs: { count: 2, related: 1 },
    lines: { running: 1, failed: 0, total: 1 },
    todos: { open: 1, total: 2 },
  }),
  x2: headV2('X-2', '飞书私聊绑定失败', {
    state: 'waiting',
    stateWhy: 'needs',
    stateSince: T0 + 3 * DAY + HOUR,
    updatedAt: T0 + 3 * DAY + HOUR,
    createdAt: T0 + HOUR,
    latest: e.d41Created,
    needs: { count: 2, related: 0 },
    wait: { on: 'other', what: '等飞书后台开通私聊权限', checkAt: M, at: M },
  }),
  x3: headV2('X-3', 'org/repo#108 导出报错', {
    state: 'stuck',
    stateWhy: 'external_github',
    stateSince: M,
    updatedAt: T0 + 3 * DAY,
    createdAt: T0 + 2 * HOUR,
    latest: e.x3Status,
    origin: 'github',
    sources: ['github'],
    replyOwed: true,
    todos: { open: 1, total: 1 },
    wait: { on: 'github', what: '等 @alice 补复现步骤', checkAt: M, at: M },
  }),
  x8: headV2('X-8', '整理快捷键文档', {
    state: 'stuck',
    stateWhy: 'idle',
    stateSince: T0 + 7 * HOUR,
    updatedAt: T0 + 7 * HOUR,
    createdAt: T0 + 6 * HOUR,
    author: 'user',
    origin: 'user',
    latest: e.x8Comment,
  }),
  x6: headV2('X-6', '设备离线重连', {
    state: 'active',
    stateWhy: 'line',
    stateSince: T0 + 3 * DAY + HOUR,
    updatedAt: T0 + 3 * DAY + HOUR,
    createdAt: T0 + 5 * HOUR,
    latest: e.x6Comment,
    lines: { running: 1, failed: 0, total: 1 },
  }),
  x4: headV2('X-4', '首页闪烁', {
    state: 'ended',
    stateWhy: 'done',
    stateSince: T0 + DAY,
    updatedAt: T0 + DAY,
    createdAt: T0 + 3 * HOUR,
    latest: e.x4Ended,
    outcome: 'done',
    ended: { at: T0 + DAY, by: 'manager', reason: null },
  }),
  x5: headV2('X-5', '误报：图标模糊', {
    state: 'ended',
    stateWhy: 'dropped',
    stateSince: T0 + DAY,
    updatedAt: T0 + DAY,
    createdAt: T0 + 4 * HOUR,
    latest: e.x5Ended,
    outcome: 'dropped',
    ended: { at: T0 + DAY, by: 'manager', reason: null },
  }),
}

const bareLine = ({
  issue: _issue,
  relatedIssues: _related,
  ...line
}: ManagerIssueLine & ManagerIssueMembership): ManagerIssueLine => line
const counts = {
  waiting: 2,
  stuck: 2,
  active: 1,
  ended: 2,
  none: 4,
  noneNeeds: 2,
  untriaged: 0,
  needsYou: 5,
  byOrigin: { feishu: 0, github: 1, user: 1, manager: 0, other: 3 },
}
const byId = (id: string) => {
  const found = objects.find((one) => one.id === id)
  if (!found) throw new Error(id)
  return found
}

const after = {
  objects,
  lines,
  todos,
  /** issues/query {scope: open, order: attention}：等你 → 卡住 → 进行中，组内 stateSince 新的在前、同时间按行号 */
  open: {
    entries: [heads.x1, heads.x2, heads.x3, heads.x8, heads.x6],
    total: 5,
    nextCursor: null,
    counts,
    now: SAMPLE_NOW,
  } satisfies ManagerIssueListResult,
  /** issues/query {scope: ended}：按结束时间倒序，同时间按行号 */
  ended: {
    entries: [heads.x4, heads.x5],
    total: 2,
    nextCursor: null,
    counts,
    now: SAMPLE_NOW,
  } satisfies ManagerIssueListResult,
  /** issue/read X-1（声明 V2 的连接） */
  detail: {
    issue: {
      id: 'X-1',
      kind: 'ordinary',
      title: '登录后跳回首页',
      body: '登录成功后总回到首页，而不是原页面。',
      status: 'open',
      stateGroup: 'open',
      author: { kind: 'manager' },
      revision: 2,
      createdAt: T0,
      updatedAt: T0 + 3 * DAY + HOUR,
      followUp: { state: 'on', changedAt: T0, changedBy: 'manager' },
      discussion: {
        comments: [
          {
            id: 'c-14',
            revision: 1,
            author: { kind: 'user' },
            body: '只在 Safari 上出现',
            createdAt: T0 + 2 * DAY,
            updatedAt: T0 + 2 * DAY,
            replyTo: null,
          },
        ],
        questions: [],
        summary: null,
      },
      relations: [],
      timeline: [],
      quick: {},
      unread: false,
      state: heads.x1.state,
      stateWhy: heads.x1.stateWhy,
      stateSince: heads.x1.stateSince,
      ...(heads.x1.origin ? { origin: heads.x1.origin } : {}),
      summary: null,
      latest: heads.x1.latest,
      needs: heads.x1.needs,
      lines: heads.x1.lines,
    },
    contents: {
      needs: [
        { kind: 'object', head: byId('D-40'), related: false },
        { kind: 'object', head: byId('D-41'), related: true },
      ],
      items: [],
      reports: [byId('P-9')],
      todos: todos.filter((todo) => todo.issue === 'X-1'),
      lines: lines.filter((one) => one.issue === 'X-1').map(bareLine),
      related: [],
      mergedFrom: [],
      timeline: {
        entries: [d41SeenFromX1, e.p9Posted, e.d40Created, e.x1Comment, e.x1Created],
        nextCursor: null,
      },
      staleBy: [],
      feishuThreads: [],
      noReply: [],
    },
  } satisfies ManagerIssueDetail,
  /** issue/unassigned：迁移遗留的未完成条目、待办、线，以及那条线带出的待开始建议卡 */
  unassigned: {
    entries: [
      { kind: 'object', head: byId('D-38'), origin: 'migrated' },
      { kind: 'object', head: byId('S-p1'), origin: 'migrated' },
      { kind: 'todo', todo: todos[1] as ManagerTodo, origin: 'migrated' },
      {
        kind: 'line',
        line: bareLine(lines[2] as ManagerIssueLine & ManagerIssueMembership),
        origin: 'migrated',
      },
    ],
    total: 4,
    needs: 2,
    nextCursor: null,
  } satisfies ManagerIssueUnassignedPage,
  /** objects/list {kind: decision, status: pending, order: newest, groupBy: issue}：组序取组内第一条 */
  decisionsByIssue: {
    query: { kind: 'decision', status: 'pending', order: 'newest' },
    entries: [byId('D-41'), byId('D-40'), byId('D-38')],
    total: 3,
    nextCursor: null,
  } satisfies ManagerObjectPage,
  overview: {
    waiting: 2,
    stuck: 2,
    active: 1,
    endedLast7Days: 2,
    stuckIssues: [
      { id: 'X-3', title: heads.x3.title, stateWhy: 'external_github', since: M },
      { id: 'X-8', title: heads.x8.title, stateWhy: 'idle', since: T0 + 7 * HOUR },
    ],
  } satisfies ManagerIssueOverview,
  /** 同一时刻未声明 V2 的旧客户端看到的 issues/list 头（legacy* 投影） */
  legacyHeads: [
    headV1('X-1', '登录后跳回首页', 'open', T0, {
      updatedAt: T0 + 3 * DAY + HOUR,
      waiting: { on: 'user', why: 'manager', since: T0 + 3 * DAY + HOUR },
    }),
    headV1('X-3', 'org/repo#108 导出报错', 'blocked', T0 + 2 * HOUR, {
      updatedAt: T0 + 3 * DAY,
      waiting: { on: 'agent', why: 'blocked', since: M },
    }),
    headV1('X-6', '设备离线重连', 'in_progress', T0 + 5 * HOUR, {
      updatedAt: T0 + 3 * DAY + HOUR,
      waiting: { on: 'agent', why: 'line', since: T0 + 3 * DAY + HOUR },
    }),
    headV1('X-4', '首页闪烁', 'resolved', T0 + 3 * HOUR, { updatedAt: T0 + DAY }),
  ] satisfies ManagerIssueHead[],
  /** 迁移后排给经理的一次性事件 issue-v2-migrated 的输入（正文用 managerIssueMigratedText 生成） */
  migratedEvent: {
    unassigned: {
      decisions: ['D-38'],
      requests: [],
      suggestions: ['S-p1'],
      todos: ['I-56'],
      lines: ['t-cleanup'],
    },
    waitingOnUser: ['X-8'],
    followUpResumed: ['X-8'],
    blocked: ['X-2', 'X-3'],
    todosLostNotes: ['I-58'],
  } satisfies ManagerIssueMigratedInput,
}

// 新扩展的独立快照；原有迁移夹具继续只代表声明 V2 的连接。
const chatRef = {
  id: 'U-31',
  at: e.d40Created.at + 30,
  threadId: 't-manager',
  turnId: 'turn-17',
  ordinal: 0,
  clientMessageId: 'msg-31',
} satisfies ManagerChatMessageRef
const chatDiscussion = {
  id: 'q-distilled-31',
  mode: 'distilled',
  question: '就回到原页面。',
  answer: null,
  status: 'completed',
  refreshed: false,
  at: chatRef.at,
  messages: [chatRef],
} satisfies ManagerQuestion
const chatEvents = {
  discussed: {
    seq: 26,
    issueId: 'X-1',
    objectId: 'D-40',
    at: chatRef.at,
    actor: { kind: 'user' },
    kind: 'item_discussed',
    body: {
      id: 'D-40',
      kind: 'decision',
      title: e.d40Created.body.title,
      entryId: chatDiscussion.id,
      role: 'distilled',
    },
  },
  words: {
    seq: 25,
    issueId: 'X-1',
    objectId: null,
    at: chatRef.at,
    actor: { kind: 'user' },
    kind: 'user_words',
    body: {
      text: '登录后回到原页面比较好，首页太远。',
      messages: [chatRef],
      distilledBy: 'manager',
    },
  },
} satisfies Record<string, ManagerIssueEvent>
const chatCounts = { ...counts, external: 1 }
const chat = {
  mine: {
    ...after.open,
    entries: [
      { ...heads.x1, userInvolved: true },
      { ...heads.x2, userInvolved: false, sources: ['feishu'] },
      { ...heads.x8, userInvolved: true },
      { ...heads.x6, userInvolved: false },
    ],
    total: 4,
    counts: { ...chatCounts, stuck: 1 },
  } satisfies ManagerIssueListResult,
  external: {
    ...after.open,
    entries: [{ ...heads.x3, userInvolved: false }],
    total: 1,
    counts: { ...chatCounts, waiting: 0, stuck: 1, active: 0 },
  } satisfies ManagerIssueListResult,
  timeline: {
    entries: [d41SeenFromX1, chatEvents.discussed, chatEvents.words],
    nextCursor: JSON.stringify([chatEvents.words.at, chatEvents.words.seq]),
    discussions: { 'D-40': 1, 'D-41': 0 },
  } satisfies ManagerIssueTimelinePage,
  discussion: chatDiscussion,
  marks: {
    entries: [
      {
        id: chatRef.id,
        turnId: chatRef.turnId,
        ordinal: chatRef.ordinal,
        clientMessageId: chatRef.clientMessageId,
        targets: [
          { id: 'X-1', title: heads.x1.title },
          { id: 'D-40', title: e.d40Created.body.title },
        ],
      },
    ],
    nextCursor: null,
  } satisfies ManagerChatMarksPage,
}

/** 迁移前、迁移后和声明对话扩展的快照；时间为 Unix 秒，“现在”是 SAMPLE_NOW。 */
export const managerIssueV2Samples = { before, after, chat } as const
