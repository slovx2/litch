// 正式 issue V2 看板（IssueTabs + IssueList + ListToolbar + IssueDetail + IssueTimeline）与模拟核心夹具。
// 全部数据为虚构，按 X-37 协议定稿模拟 origin、origins、counts.byOrigin、patch.origin 与时间线，供 Electron 隐藏窗口回归验收。
import '../src/styles/index.css'
import '../src/styles/manager.css'
import '../src/styles/manager-issues.css'
import '../src/styles/external.css'
import '../src/manager/issue-v2/issue-v2.css'
import { type CoreChannel, createReplica } from '@litch/core'
import { useCallback, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { ManagerView } from '../../core/src/model-manager.mts'
import type {
  ManagerIssueDetailView,
  ManagerIssueEvent,
  ManagerIssueFilter,
  ManagerIssueHeadV2,
  ManagerIssueListCounts,
  ManagerIssueNumber,
  ManagerIssueOpenState,
  ManagerIssueV2View,
} from '../../core/src/model-manager-issue-v2.mts'
import type { ManagerIssueOrigin } from '../../protocol/src/manager-issue-v2.mts'
import type { ManagerIssue } from '../../protocol/src/manager-issues.mts'
import { Icon } from '../src/app/icons.tsx'
import { ServicesProvider } from '../src/app/services.tsx'
import { ManagerFeaturesContext } from '../src/manager/data.ts'
import { type IssueV2Commands, IssueV2Ctx } from '../src/manager/issue-v2/data.ts'
import {
  IssueBoardBody,
  type IssueBoardTab,
  IssueTabs,
} from '../src/manager/issue-v2/IssueBoard.tsx'
import { readFilterOrigins } from '../src/manager/issue-v2/origin.ts'
import type { IssueCommands } from '../src/manager/issues/data.ts'

const NOW = Date.now()
const min = (n: number) => NOW - n * 60_000
const hr = (n: number) => NOW - n * 3_600_000
const day = (n: number) => NOW - n * 86_400_000

interface SeedIssue {
  id: ManagerIssueNumber
  title: string
  body: string
  state: 'waiting' | 'stuck' | 'active' | 'ended'
  stateWhy: ManagerIssueHeadV2['stateWhy']
  outcome?: 'done' | 'dropped' | 'merged'
  author: 'user' | 'manager'
  origin: ManagerIssueOrigin
  sources: ('github' | 'feishu')[]
  replyOwed: boolean
  needsCount: number
  linesRunning: number
  summary: string
  updatedAt: number
  externalRefs?: ManagerIssue['externalRefs']
  feishuThreads?: { threadKey: string; chatId: string; url: string | null }[]
  timeline: ManagerIssueEvent[]
}

let nextSeq = 100
const ev = (
  issueId: ManagerIssueNumber,
  at: number,
  actor: ManagerIssueEvent['actor'],
  kind: ManagerIssueEvent['kind'],
  body: Record<string, unknown>,
): ManagerIssueEvent =>
  ({
    seq: ++nextSeq,
    issueId,
    objectId: null,
    at,
    actor,
    kind,
    body,
  }) as ManagerIssueEvent

function createSeedIssues(): SeedIssue[] {
  return [
    {
      id: 'X-108',
      title: '飞书审批卡片在弱网下偶发重复回调',
      body: '移动端切换 Wi-Fi / 5G 时，飞书审批回调会在 3 秒内触发二次投递。建议在网关层以 event_id + action_ts 做 15 分钟幂等去重，并返回首次处理结果。',
      state: 'waiting',
      stateWhy: 'needs',
      author: 'manager',
      origin: 'feishu',
      sources: ['feishu'],
      replyOwed: true,
      needsCount: 1,
      linesRunning: 0,
      summary: '已定位为回调去重键未覆盖重试窗口，等确认幂等策略',
      updatedAt: min(8),
      feishuThreads: [{ threadKey: 'omt_7f92a31b', chatId: 'oc_7f92a31b', url: null }],
      timeline: [
        ev('X-108', min(8), { kind: 'manager' }, 'comment', {
          commentId: 'c1',
          preview: '已提交幂等窗口方案 D-64，确认后马上开线修复。',
        }),
        ev(
          'X-108',
          min(32),
          { kind: 'line', threadId: 't-108', title: '飞书回调排查' },
          'line_started',
          {
            threadId: 't-108',
            title: '飞书回调排查',
            branch: 'fix/feishu-dedup',
          },
        ),
        ev('X-108', hr(1), { kind: 'external', provider: 'feishu', login: null }, 'created', {
          title: '飞书审批卡片在弱网下偶发重复回调',
          via: 'external',
          origin: 'feishu',
        }),
      ],
    },
    {
      id: 'X-106',
      title: '工作线收尾时自动汇总未验证项到日报',
      body: '对话中提到每条工作线交付时容易遗漏未验条目，希望自动汇总到每日报告里统一追踪。目前已整理出摘要模板与字段口径。',
      state: 'waiting',
      stateWhy: 'needs',
      author: 'manager',
      origin: 'user',
      sources: [],
      replyOwed: false,
      needsCount: 1,
      linesRunning: 0,
      summary: '已起草未验证项聚合格式，等你确认是否默认折叠已通过用例',
      updatedAt: min(26),
      timeline: [
        ev('X-106', min(26), { kind: 'manager' }, 'comment', {
          commentId: 'c2',
          preview: '汇总模板已整理好，确认分组方式后即可开线接入。',
        }),
        ev('X-106', min(48), { kind: 'manager' }, 'created', {
          title: '工作线收尾时自动汇总未验证项到日报',
          via: 'manager',
          origin: 'user',
        }),
      ],
    },
    {
      id: 'X-104',
      title: 'Windows 子进程退出码在管道关闭前误判超时',
      body: 'GitHub PR #418 反馈在 Windows 11 上偶发提前触发超时。根因是 stderr 句柄晚于主进程退出关闭，需要以 exit 事件为准并保留 500ms 缓冲读取。',
      state: 'waiting',
      stateWhy: 'needs',
      author: 'manager',
      origin: 'github',
      sources: ['github'],
      replyOwed: false,
      needsCount: 1,
      linesRunning: 0,
      summary: '修复分支单测通过，等你确认是否合入本次补丁版本',
      updatedAt: hr(1),
      externalRefs: [
        {
          provider: 'github',
          ref: 'demo-org/demo-app#418',
          url: 'https://github.com/demo-org/demo-app/pull/418',
          kind: 'pull_request',
        } as NonNullable<ManagerIssue['externalRefs']>[number],
      ],
      timeline: [
        ev('X-104', hr(1), { kind: 'manager' }, 'comment', {
          commentId: 'c3',
          preview: 'Windows 与 macOS 回归用例全绿，等你决定是否打包进 0.14.2。',
        }),
        ev('X-104', hr(3), { kind: 'external', provider: 'github', login: 'alice' }, 'created', {
          title: 'Windows 子进程退出码在管道关闭前误判超时',
          via: 'external',
          origin: 'github',
        }),
      ],
    },
    {
      id: 'X-101',
      title: '夜间巡检发现 3 个未清理的临时 worktree',
      body: '定时巡检扫描到 litch-wt 下残留 3 个已合入旧分支的工作树，占用了约 1.8 GB 空间，其中均无未提交改动。',
      state: 'waiting',
      stateWhy: 'needs',
      author: 'manager',
      origin: 'manager',
      sources: [],
      replyOwed: false,
      needsCount: 1,
      linesRunning: 0,
      summary: '已核对分支均已合入 main，确认后执行目录回收',
      updatedAt: hr(3),
      timeline: [
        ev('X-101', hr(3), { kind: 'manager' }, 'created', {
          title: '夜间巡检发现 3 个未清理的临时 worktree',
          via: 'manager',
          origin: 'manager',
        }),
      ],
    },
    {
      id: 'X-105',
      title: '飞书文档导出 Markdown 时代码块语言标记丢失',
      body: '用户反馈从飞书导出含 TypeScript 代码块的文档时，语言标识被丢弃为纯 fenced block，需原文档 JSON 结构定位。',
      state: 'stuck',
      stateWhy: 'external_feishu',
      author: 'manager',
      origin: 'feishu',
      sources: ['feishu'],
      replyOwed: true,
      needsCount: 0,
      linesRunning: 0,
      summary: '已在原帖追问样例文档链接，预计明天 10:00 复查',
      updatedAt: min(52),
      feishuThreads: [{ threadKey: 'omt_4b81c20e', chatId: 'oc_4b81c20e', url: null }],
      timeline: [
        ev('X-105', hr(2), { kind: 'external', provider: 'feishu', login: null }, 'created', {
          title: '飞书文档导出 Markdown 时代码块语言标记丢失',
          via: 'external',
          origin: 'feishu',
        }),
      ],
    },
    {
      id: 'X-99',
      title: 'macOS 公证流程在 notarization 队列超时',
      body: '发布流水线在 notarytool submit 阶段等待超过 25 分钟被中断，已提交重跑任务并监控状态。',
      state: 'stuck',
      stateWhy: 'external_ci',
      author: 'manager',
      origin: 'github',
      sources: ['github'],
      replyOwed: false,
      needsCount: 0,
      linesRunning: 0,
      summary: 'release-check 重试中，Apple 公证服务响应偏慢',
      updatedAt: hr(4),
      timeline: [
        ev('X-99', hr(6), { kind: 'external', provider: 'github', login: null }, 'created', {
          title: 'macOS 公证流程在 notarization 队列超时',
          via: 'external',
          origin: 'github',
        }),
      ],
    },
    {
      id: 'X-107',
      title: '侧栏未读分组切换时保持滚动位置',
      body: '从「未读」切到「最近」再切回时，侧栏滚动条会重置回顶部。记录每个投影分组的 scrollTop 并在挂载后恢复。',
      state: 'active',
      stateWhy: 'line',
      author: 'user',
      origin: 'user',
      sources: [],
      replyOwed: false,
      needsCount: 0,
      linesRunning: 1,
      summary: '工作线「侧栏滚动记忆」正在补前端回归用例',
      updatedAt: min(14),
      timeline: [
        ev('X-107', min(40), { kind: 'user' }, 'created', {
          title: '侧栏未读分组切换时保持滚动位置',
          via: 'user',
          origin: 'user',
        }),
      ],
    },
    {
      id: 'X-103',
      title: '收口投影层重复计算筛选计数的问题',
      body: '排查大列表渲染耗时时发现每次列表变更都会重复扫描全量条目计算分组计数，统一收口为单遍聚合。',
      state: 'active',
      stateWhy: 'manager',
      author: 'manager',
      origin: 'manager',
      sources: [],
      replyOwed: false,
      needsCount: 0,
      linesRunning: 0,
      summary: '单遍聚合在 5000 条样本下耗时从 18ms 降到 2.4ms',
      updatedAt: hr(2),
      timeline: [
        ev('X-103', hr(5), { kind: 'manager' }, 'created', {
          title: '收口投影层重复计算筛选计数的问题',
          via: 'manager',
          origin: 'manager',
        }),
      ],
    },
    {
      id: 'X-88',
      title: '旧版迁移导入的历史会话标题截断异常',
      body: '从旧版工作区导入的会话在含中文与 Emoji 混合标题时出现截断偏早，需改为按字素簇计算显示宽度。',
      state: 'active',
      stateWhy: 'line',
      author: 'manager',
      origin: 'other',
      sources: [],
      replyOwed: false,
      needsCount: 0,
      linesRunning: 1,
      summary: '正在补齐中英文混排与 Emoji 标题的宽度截断逻辑',
      updatedAt: day(1),
      timeline: [
        ev('X-88', day(1), { kind: 'device' }, 'created', {
          title: '旧版迁移导入的历史会话标题截断异常',
          via: 'manager',
          origin: 'other',
        }),
      ],
    },
    {
      id: 'X-92',
      title: '补全移动端看板暗色模式分割线对比度',
      body: '调整暗色皮肤下的分割线透明度与分组标题线，在低亮度屏幕上层次更清晰。',
      state: 'ended',
      stateWhy: 'done',
      outcome: 'done',
      author: 'manager',
      origin: 'feishu',
      sources: ['feishu'],
      replyOwed: false,
      needsCount: 0,
      linesRunning: 0,
      summary: '已完成并合入主分支，飞书原帖已回复结果',
      updatedAt: day(2),
      timeline: [
        ev('X-92', day(3), { kind: 'external', provider: 'feishu', login: null }, 'created', {
          title: '补全移动端看板暗色模式分割线对比度',
          via: 'external',
          origin: 'feishu',
        }),
      ],
    },
  ]
}

const toHead = (item: SeedIssue): ManagerIssueHeadV2 => ({
  id: item.id,
  title: item.title,
  author: item.author,
  origin: item.origin,
  revision: 1,
  createdAt: item.updatedAt - 3_600_000,
  updatedAt: item.updatedAt,
  unread: false,
  sources: item.sources,
  replyOwed: item.replyOwed,
  todos: { open: 0, total: 0 },
  state: item.state,
  stateWhy: item.stateWhy,
  stateSince: item.updatedAt,
  summary: { text: item.summary, at: item.updatedAt, stale: false },
  latest: item.timeline[0] ?? null,
  needs: { count: item.needsCount, related: 0 },
  lines: { running: item.linesRunning, failed: 0, total: item.linesRunning },
  ...(item.outcome ? { outcome: item.outcome } : {}),
  ...(item.state === 'ended' ? { ended: { at: item.updatedAt, by: 'manager', reason: null } } : {}),
})

const toDetail = (item: SeedIssue): ManagerIssueDetailView => {
  const issue: ManagerIssue = {
    id: item.id,
    kind: 'ordinary',
    title: item.title,
    body: item.body,
    status: item.state === 'ended' ? 'resolved' : 'open',
    stateGroup: item.state === 'ended' ? 'closed' : 'open',
    author: { kind: item.author },
    origin: item.origin,
    revision: 1,
    createdAt: item.updatedAt - 3_600_000,
    updatedAt: item.updatedAt,
    followUp: { state: 'on', changedAt: item.updatedAt, changedBy: item.author },
    discussion: { comments: [], questions: [], summary: null },
    relations: [],
    timeline: [],
    quick: {},
    unread: false,
    state: item.state,
    stateWhy: item.stateWhy,
    stateSince: item.updatedAt,
    summary: { text: item.summary, at: item.updatedAt, stale: false },
    latest: item.timeline[0] ?? null,
    needs: { count: item.needsCount, related: 0 },
    lines: { running: item.linesRunning, failed: 0, total: item.linesRunning },
    replyOwed: item.replyOwed,
    ...(item.outcome ? { outcome: item.outcome } : {}),
    ...(item.externalRefs ? { externalRefs: item.externalRefs } : {}),
    ...(item.replyOwed
      ? {
          missingResultReply: {
            provider: 'github',
            ref: item.id,
            url: null,
          } as unknown as ManagerIssue['missingResultReply'],
        }
      : {}),
  }
  return {
    issue,
    stale: false,
    contents: {
      needs: [],
      lines: [],
      reports: [],
      todos: [],
      related: [],
      mergedFrom: [],
      feishuThreads: item.feishuThreads ?? [],
      noReply: [],
      staleBy: [],
      timeline: { entries: item.timeline, nextCursor: null },
    },
  }
}

const matchesText = (item: SeedIssue, text: string | undefined) => {
  const kw = text?.trim().toLowerCase()
  if (!kw || [...kw].length < 2) return true
  return (
    item.id.toLowerCase().includes(kw) ||
    item.title.toLowerCase().includes(kw) ||
    item.summary.toLowerCase().includes(kw) ||
    item.body.toLowerCase().includes(kw)
  )
}

function buildView(
  items: SeedIssue[],
  filter: ManagerIssueFilter,
  includeByOrigin: boolean,
  endedLoaded: boolean,
): ManagerIssueV2View {
  const origins = readFilterOrigins(filter)
  // 若旧记忆残留 legacy 字段，按真实旧核心行为先过滤，验证 UI 进入后自动清除 legacy 字段
  const legacyHit = (item: SeedIssue) => {
    if (filter.needs === 'any' && item.needsCount === 0) return false
    if (filter.untriaged) return false
    if (filter.relatedTo && item.id !== filter.relatedTo) return false
    if (filter.sources?.length && !item.sources.some((s) => filter.sources?.includes(s)))
      return false
    return true
  }
  const hitOrigin = (item: SeedIssue) => !origins.length || origins.includes(item.origin)
  const hitAll = (item: SeedIssue) =>
    matchesText(item, filter.text) && hitOrigin(item) && legacyHit(item)

  const byOrigin = { feishu: 0, github: 0, user: 0, manager: 0, other: 0 } as Record<
    ManagerIssueOrigin,
    number
  >
  // 定稿：byOrigin 聚合未结束项含外部，忽略 states、origins、audience 和分页，应用其余搜索条件（text）
  for (const item of items) {
    if (item.state === 'ended') continue
    if (!matchesText(item, filter.text) || !legacyHit(item)) continue
    byOrigin[item.origin] += 1
  }

  const groupEntries = (state: ManagerIssueOpenState | 'ended') =>
    items.filter((i) => i.state === state && hitAll(i)).map(toHead)

  const waiting = groupEntries('waiting')
  const stuck = groupEntries('stuck')
  const active = groupEntries('active')
  const ended = groupEntries('ended')

  const counts: ManagerIssueListCounts = {
    waiting: waiting.length,
    stuck: stuck.length,
    active: active.length,
    ended: ended.length,
    none: 0,
    needsYou: items.filter((i) => i.state === 'waiting').length,
    ...(includeByOrigin ? { byOrigin } : {}),
  }

  const details: Record<string, ManagerIssueDetailView> = {}
  const timelines: ManagerIssueV2View['timelines'] = {}
  for (const item of items) {
    details[item.id] = toDetail(item)
    timelines[item.id] = { all: { entries: item.timeline, nextCursor: null } }
  }

  return {
    list: {
      filter,
      groups: {
        waiting: { entries: waiting, total: waiting.length, nextCursor: null, loaded: true },
        stuck: { entries: stuck, total: stuck.length, nextCursor: null, loaded: true },
        active: { entries: active, total: active.length, nextCursor: null, loaded: true },
        ended: {
          entries: endedLoaded ? ended : [],
          total: ended.length,
          nextCursor: null,
          loaded: endedLoaded,
        },
      },
      none: { entries: [], total: 0, needs: 0, nextCursor: null, loaded: true },
      external: null,
      counts,
      now: NOW,
      stale: false,
    },
    details,
    timelines,
    discussions: {},
    loading: [],
    writing: [],
    error: null,
    refs: {},
  }
}

const manager = {
  id: 'm1',
  deviceId: 'local',
  threadId: 'thread-m1',
  name: 'Litch 开发经理',
  status: 'active',
  pendingDecisions: 2,
  pendingRequests: 1,
  pendingReports: 2,
  runningLines: 2,
  waitingLines: 0,
  failedLines: 0,
  unread: false,
} as unknown as ManagerView

const channel = {
  command: async () => ({}),
  subscribe: () => () => {},
  close() {},
} as unknown as CoreChannel
const replica = createReplica(channel)

function Fixture() {
  const [items, setItems] = useState<SeedIssue[]>(() => createSeedIssues())
  const itemsRef = useRef(items)
  itemsRef.current = items
  const [filter, setFilter] = useState<ManagerIssueFilter>({})
  const [includeByOrigin, setIncludeByOrigin] = useState(true)
  const [endedLoaded, setEndedLoaded] = useState(false)
  const [tab, setTab] = useState<IssueBoardTab>('issues')
  const [detail, setDetail] = useState<ManagerIssueNumber | null>(null)
  const nextFailRef = useRef<string | null>(null)
  const ignoreNextOriginRef = useRef(false)
  const lastQueryFilterRef = useRef<ManagerIssueFilter>({})
  const lastUpdatePatchRef = useRef<unknown>(null)

  const view = useMemo(
    () => buildView(items, filter, includeByOrigin, endedLoaded),
    [items, filter, includeByOrigin, endedLoaded],
  )

  const v2Commands = useMemo<IssueV2Commands>(
    () => ({
      query: async (next) => {
        if (next !== undefined) {
          lastQueryFilterRef.current = next
          setFilter(next)
        }
      },
      more: async (group) => {
        if (group === 'ended') setEndedLoaded(true)
      },
      search: async () => ({ entries: [], total: 0, nextCursor: null }),
      watch: async () => null,
      timeline: async () => ({}),
      discussion: async () => ({}),
      original: async () => null,
      capture: async () => {
        throw new Error('unsupported')
      },
      close: async () => {
        throw new Error('unsupported')
      },
      reopen: async () => {
        throw new Error('unsupported')
      },
      merge: async () => {
        throw new Error('unsupported')
      },
      move: async () => {
        throw new Error('unsupported')
      },
    }),
    [],
  )

  const issueCommands = useMemo<IssueCommands>(
    () => ({
      list: async () => {},
      read: async () => ({}),
      create: async () => ({ issue: { id: 'X-999' } }),
      update: async ({ id, patch }) => {
        lastUpdatePatchRef.current = { id, patch }
        if (nextFailRef.current) {
          const message = nextFailRef.current
          nextFailRef.current = null
          throw new Error(message)
        }
        const current = itemsRef.current.find((item) => item.id === id)
        if (!current) return {}
        if (ignoreNextOriginRef.current) {
          ignoreNextOriginRef.current = false
          // 模拟旧设备静默忽略 patch.origin，回包仍带原来源
          return toDetail(current)
        }
        if (patch.origin) {
          const nextOrigin = patch.origin
          const updated: SeedIssue =
            current.origin === nextOrigin
              ? current
              : {
                  ...current,
                  origin: nextOrigin,
                  updatedAt: Date.now(),
                  timeline: [
                    ev(current.id, Date.now(), { kind: 'user' }, 'edited', {
                      fields: ['origin'],
                      origin: { from: current.origin, to: nextOrigin },
                    }),
                    ...current.timeline,
                  ],
                }
          setItems((prev) => prev.map((item) => (item.id === id ? updated : item)))
          return toDetail(updated)
        }
        return toDetail(current)
      },
      comment: async ({ id, body }) => {
        setItems((prev) =>
          prev.map((item) =>
            item.id !== id
              ? item
              : {
                  ...item,
                  timeline: [
                    ev(item.id, Date.now(), { kind: 'user' }, 'comment', {
                      commentId: `c-${Date.now()}`,
                      preview: body,
                    }),
                    ...item.timeline,
                  ],
                },
          ),
        )
      },
      follow: async () => ({}),
      seen: async () => ({}),
    }),
    [],
  )

  const open = useCallback((id: ManagerIssueNumber) => setDetail(id), [])

  Object.assign(window, {
    __issueOriginFixture: {
      setIncludeByOrigin,
      failNextUpdate: (msg: string) => {
        nextFailRef.current = msg
      },
      ignoreNextOriginUpdate: () => {
        ignoreNextOriginRef.current = true
      },
      seedLegacyFilter: () =>
        setFilter({
          needs: 'any',
          relatedTo: 'X-108',
          untriaged: true,
          sources: ['github'],
          externalSources: true,
        }),
      getLastQueryFilter: () => lastQueryFilterRef.current,
      getLastUpdatePatch: () => lastUpdatePatchRef.current,
      getItem: (id: string) => items.find((item) => item.id === id) ?? null,
    },
  })

  return (
    <ServicesProvider value={{ channel, replica, shell: 'browser' }}>
      <ManagerFeaturesContext.Provider
        value={{ issues: true, issueV2: true, issueChat: true, issueDiscussions: true } as never}
      >
        <IssueV2Ctx.Provider
          value={{
            manager,
            view,
            commands: v2Commands,
            disabled: false,
            reason: '',
            open,
            chat: true,
            revealChat: async () => false,
          }}
        >
          <section className="mg-board" style={{ width: '100%', height: '100vh', borderLeft: 0 }}>
            <div className="side-tabs" data-iv2-board>
              <IssueTabs
                tab={tab}
                onTab={(next) => {
                  setTab(next)
                  setDetail(null)
                }}
                manager={manager}
                suggestions={[{ id: 's1' }, { id: 's2' }, { id: 's3' }] as never}
                extra={
                  <>
                    <button type="button" data-inbox-tab="github" aria-pressed="false">
                      GitHub<span className="pill wait">1</span>
                    </button>
                    <button type="button" data-inbox-tab="reviews" aria-pressed="false">
                      审批
                    </button>
                  </>
                }
              />
              <button type="button" className="ibtn mg-board-hide" aria-label="收起看板">
                <Icon name="next" />
              </button>
            </div>
            <div className="mg-body">
              <IssueBoardBody
                tab={tab}
                detail={detail}
                onBack={() => setDetail(null)}
                fresh={null}
                triage={null}
                pages={{ lines: [] } as never}
                issueCommands={issueCommands}
                onItem={() => {}}
                renderConsole={() => null}
              />
            </div>
          </section>
        </IssueV2Ctx.Provider>
      </ManagerFeaturesContext.Provider>
    </ServicesProvider>
  )
}

createRoot(document.getElementById('root')!).render(<Fixture />)
