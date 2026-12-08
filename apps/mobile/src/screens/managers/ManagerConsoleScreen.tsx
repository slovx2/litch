// 手机经理工作台：标题栏是经理名和状态，下面一排页签“对话 · 控制台 · 工作线 · 概览”。
// 对话就是经理会话本身（与会话页同一套组件，detail/session-page.tsx），切到别的页签时不卸载、只是不显示，
// 设备支持外部来源时控制台后多一个“GitHub”页签（收件箱，external/ExternalInbox.tsx）；
// 经理绑了飞书应用时再多一个“飞书”页签（external/FeishuInbox.tsx）；设备有审批扩展时再多一个“审批”页签（external/FeishuReviews.tsx）。
// 回来时滚动位置和草稿都在；只有对话页签显示着才标已读。默认落在对话；带 issue 的入口（经理事件、#D-n、受阻事项、
// 工作线回经理）落到控制台（经理事项落到概览）并定位。当前页签存在路由参数里，回经理时可以直接改。
// 议题卡在 Issue.tsx，对话里点编号拉起的半屏议题卡在 IssueSheet.tsx，工作线列表在 ManagerLines.tsx。
// 设备有 issue 第二版时，页签是“对话 · issue · 决策 · 建议 · 请你做 · 报告 · 外部 · 工作线”，
// 顶栏多一个强调色“＋”快速记录；issue 列表、详情、选择器在 issue-v2/，四个条目页仍是 issues/IssueConsole（按 issue 分组）。
import {
  type DeviceView,
  keys,
  MANAGER_ISSUE_ORDERS,
  type ManagerBoardTopicView,
  type ManagerView,
  managerAttentionCount,
  managerReferencesResolver,
  type SessionSummary,
  type SuggestionView,
} from '@litch/core'
import { useIsFocused } from '@react-navigation/native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native'
import type { KeyboardAwareScrollViewRef } from 'react-native-keyboard-controller'
import {
  type BoardPageMemory,
  boardPageMemory,
  managerBoardMemory,
} from '../../../../../packages/core/src/manager-board-memory.mts'
import { pagedDraftBoard } from '../../../../../packages/core/src/projection/manager-drafts.mts'
import { MANAGER_ISSUE_SUMMARY_FILTERS } from '../../../../../packages/core/src/projection/manager-issue-list.mts'
import type { ManagerIssueNumber } from '../../../../../packages/protocol/src/manager-issue-v2.mjs'
import type { ManagerPost } from '../../../../../packages/protocol/src/manager-posts.mjs'
import { boardErrorText } from '../../../../../packages/ui/src/manager/board-error.ts'
import { idleCompactLabel } from '../../../../../packages/ui/src/manager/idle-compact-label.ts'
import { sessionMark } from '../../../../../packages/ui/src/sidebar/session-mark.ts'
import { clearChatMissing, useChatRevealMissing } from '../../detail/chat-reveal'
import {
  MachineApprovalCards,
  useConversationMachineApprovals,
} from '../../detail/requests/DeferredMachineCards'
import { useSessionPage } from '../../detail/session-page'
import { diagnostics } from '../../diagnostics'
import { usePane } from '../../nav/pane'
import type { ManagerTab, RootStackParamList } from '../../nav/routes'
import { useChannel, useKey, useReplica } from '../../shell/services'
import { useT } from '../../ui/i18n'
import { Empty } from '../../ui/kit/controls'
import { Icon, IconButton } from '../../ui/kit/Icon'
import { KeyboardArea } from '../../ui/kit/KeyboardForm'
import { Sheet } from '../../ui/kit/overlays'
import { Screen } from '../../ui/kit/Screen'
import { useTheme } from '../../ui/theme'
import { useManagerFeishuApp } from '../devices/feishu/use-feishu'
import { AgyManagerForm } from './AgyManagerForms'
import { BoardError } from './BoardError'
import { rememberBoardScroll } from './board-return'
import { BoardActionScrollView } from './CardActions'
import { DraftSubmitBar } from './DraftSubmitBar'
import { ExternalInbox, useGithubSummary } from './external/ExternalInbox'
import { FeishuInbox, useFeishuSummary } from './external/FeishuInbox'
import { FeishuReviews, useReviewsSummary } from './external/FeishuReviews'
import { reasonLabel } from './external/labels'
import { IdleCompactSettings } from './IdleCompactSettings'
import { Issue } from './Issue'
import { IssueContext } from './IssueRelations'
import { IssueSheet } from './IssueSheet'
import { setIssueOrder, useIssueOrder } from './issue-order'
import { CaptureSheet } from './issue-v2/CaptureSheet'
import { issueV2On, issueV2View, once, useIssueV2Commands } from './issue-v2/data'
import { useIssueList } from './issue-v2/IssueList'
import { IssueV2Sheet, Toast } from './issue-v2/IssueV2Sheet'
import { OriginalSheet } from './issue-v2/OriginalSheet'
import { useIssueCounts, useManagerIssues } from './issues/data'
import { type IssuePreset, useIssueConsole } from './issues/IssueConsole'
import { type LinesByIssue, LinesIssueContext, ManagerLines } from './ManagerLines'
import {
  ManagerOverview,
  type OverviewCounts,
  type OverviewIssues,
  OverviewItems,
} from './ManagerOverview'
import { PagedBoard } from './PagedBoard'
import { issueCounts, managerRowState, orderedIssues } from './presentation'
import { RefreshDot } from './RefreshDot'
import { useManagerReset } from './use-reset'

type Props = NativeStackScreenProps<RootStackParamList, 'ManagerConsole'>
type Category = ManagerPost['kind']

/** 第二版的四个条目页：页签就是类型 */
const ITEM_TABS = ['decision', 'suggestion', 'request', 'report'] as const
type ItemTab = (typeof ITEM_TABS)[number]
const isItemTab = (tab: ManagerTab): tab is ItemTab =>
  (ITEM_TABS as readonly string[]).includes(tab)
/** 条目编号落在哪个条目页 */
const itemTabOf = (id: string): ItemTab =>
  id.startsWith('R-')
    ? 'request'
    : id.startsWith('P-')
      ? 'report'
      : id.startsWith('S-')
        ? 'suggestion'
        : 'decision'

/**
 * 页签顺序：GitHub、飞书两个外部收件箱和审批跟在控制台后面，各自有条件才出。
 * 设备有 issue 第二版时：对话在最前，接着是 issue 列表和四个条目页。
 */
function managerTabs(
  github: boolean,
  feishu: boolean,
  reviews: boolean,
  v2: boolean,
): ManagerTab[] {
  const outside: ManagerTab[] = [
    ...(github ? (['github'] as const) : []),
    ...(feishu ? (['feishu'] as const) : []),
    ...(reviews ? (['reviews'] as const) : []),
  ]
  if (v2) return ['chat', 'issues', ...ITEM_TABS, ...outside, 'lines']
  return [
    'chat',
    'console',
    ...(github ? (['github'] as const) : []),
    ...(feishu ? (['feishu'] as const) : []),
    ...(reviews ? (['reviews'] as const) : []),
    'lines',
    'overview',
  ]
}
const TAB_LABEL = {
  chat: 'mgr.tab.chat',
  console: 'manager.inbox',
  github: 'mgh.tab',
  feishu: 'feishu.title',
  reviews: 'feishu.review.tab',
  lines: 'mgr.tab.lines',
  overview: 'manager.overview',
  issues: 'mgr.x.tab',
  decision: 'manager.decisions',
  suggestion: 'manager.suggestions',
  request: 'manager.requests',
  report: 'manager.reports',
} as const
const KINDS = {
  decision: 'manager.decisions',
  suggestion: 'manager.suggestions',
  request: 'manager.requests',
  report: 'manager.reports',
} as const
/** 比这窄（320 一类的小屏），控制台的排序只画图标，和类别挤在一行 */
const NARROW = 360
/** 比这窄时排序只留图标，四个分类胶囊不被挤出屏 */
const ORDER_TEXT = 400

export function ManagerConsoleScreen({ route, navigation }: Props) {
  const { deviceId, managerId } = route.params
  const replica = useReplica()
  const t = useT()
  useEffect(() => replica.openManagerBoard(deviceId, managerId), [replica, deviceId, managerId])
  const manager = useKey<ManagerView>(keys.manager(deviceId, managerId))
  if (!manager)
    return (
      <Screen title={t('manager.title')} testID="manager-console">
        <Empty busy title={t('manager.loading')} />
      </Screen>
    )
  // 经理会话换了（接手）就整页重来：对话的仓库按会话取
  return (
    <Workbench key={manager.threadId} manager={manager} route={route} navigation={navigation} />
  )
}

function Workbench({ manager, route, navigation }: Props & { manager: ManagerView }) {
  const channel = useChannel()
  const [idleSettings, setIdleSettings] = useState(false)
  const [dispatchAgy, setDispatchAgy] = useState(false)
  const { deviceId, id: managerId } = manager
  const device = useKey<DeviceView>(keys.device(deviceId))
  const github = device?.externalSources === true
  const routeIssue = route.params.issue
  const view = useKey<ManagerBoardTopicView>(keys.managerBoard(deviceId, managerId))
  const v2On = issueV2On(view)
  // 议题链接从首帧就在目标页签，等看板加载后再定位到具体条目。
  const requested: ManagerTab = routeIssue
    ? routeIssue.startsWith('I-')
      ? 'overview'
      : v2On
        ? routeIssue.startsWith('X-')
          ? 'issues'
          : itemTabOf(routeIssue)
        : 'console'
    : (route.params.tab ?? 'chat')
  // 两版页签互换：第二版没有控制台和概览，第一版没有 issue 列表和单独的条目页
  const asked: ManagerTab = v2On
    ? requested === 'console' || requested === 'overview'
      ? 'issues'
      : requested
    : requested === 'issues' || isItemTab(requested)
      ? 'console'
      : requested
  // 飞书页签：设备支持飞书、且这个经理绑了应用时才有
  const feishu = useManagerFeishuApp(deviceId, managerId, device?.feishu === true) !== null
  // 对话和审批页签共用由所属经理可见的本机操作卡。
  const reviewsSummary = useReviewsSummary(manager, device?.feishu === true)
  const machineCards = useConversationMachineApprovals(deviceId, manager.threadId)
  const reviews = reviewsSummary.available || machineCards.length > 0
  const reviewsPending = reviewsSummary.pending + machineCards.length
  const tab: ManagerTab =
    (asked === 'github' && !github) ||
    (asked === 'feishu' && !feishu) ||
    (asked === 'reviews' && !reviews)
      ? v2On
        ? 'issues'
        : 'console'
      : asked
  /** 对话、外部收件箱和审批页签不显示看板滚动区 */
  const outside = tab === 'github' || tab === 'feishu' || tab === 'reviews'
  const offBoard = tab === 'chat' || outside
  const { pending: githubPending, blocked: githubBlocked } = useGithubSummary(manager, github)
  const feishuQueued = useFeishuSummary(manager, feishu)
  const t = useT()
  const theme = useTheme()
  const { c, radius, font, hit } = theme
  const { width } = useWindowDimensions()
  const pane = usePane()
  const nativeFocused = useIsFocused()
  const focused = pane?.visible ?? nativeFocused
  const board = view?.board ?? null
  const pagingOn = Boolean(view?.paging)
  const features = view?.features ?? {
    feedback: true,
    posts: true,
    ignore: true,
    requestIgnore: true,
  }
  const suggestions = useKey<readonly SuggestionView[]>(keys.suggestions) ?? []
  const summary = useKey<SessionSummary>(keys.summary(deviceId, manager.threadId))
  const reset = useManagerReset(
    manager,
    device?.connection === 'online',
    features.resetTarget === true,
  )
  const order = useIssueOrder()
  const memory = managerBoardMemory(deviceId, managerId)
  const [, renderKind] = useState(0)
  const kind = memory.category
  const setKind = useCallback(
    (kind: Category) => {
      memory.category = kind
      renderKind((value) => value + 1)
    },
    [memory],
  )
  const [ordering, setOrdering] = useState(false)
  const [talkId, setTalkId] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [targetVersion, setTargetVersion] = useState(0)
  const [focusItem, setFocusItem] = useState<string | null>(null)
  const [sheet, setSheet] = useState<string | null>(null)
  // 第二版：对话里点 X-n 的半屏卡、快速记录弹层、记下后的提示
  const [v2Sheet, setV2Sheet] = useState<ManagerIssueNumber | null>(null)
  const [capturing, setCapturing] = useState(false)
  const [captured, setCaptured] = useState<ManagerIssueNumber | null>(null)
  const positions = useRef(new Map<string, number>())
  const itemsAt = useRef(0)
  const scroll = useRef<KeyboardAwareScrollViewRef>(null)
  const locator = useRef<((from: number) => number | null) | null>(null)
  const nexter = useRef<(() => void) | null>(null)
  /** 提交条“下一个”能不能点；null 是当前列表不适用 */
  const [nextAvailable, setNextAvailable] = useState<boolean | null>(null)
  const [restoringBoard, setRestoringBoard] = useState(false)
  const pagingScroll = useRef<{
    memory: BoardPageMemory | null
    y: number
    ready: boolean
    pending: boolean
  }>({ memory: null, y: 0, ready: false, pending: true })
  // 对话页会隐藏并缩短看板容器；期间的原生滚动归零不是新的阅读位置。
  if (offBoard) {
    pagingScroll.current.pending = true
    pagingScroll.current.ready = false
  }
  const boardVisible = useRef(focused && !offBoard)
  boardVisible.current = focused && !offBoard
  const restoreBoard = useCallback(() => {
    if (!boardVisible.current) return
    const state = pagingScroll.current
    if (!state.pending || !state.ready || !state.memory) return
    scroll.current?.scrollTo({ y: state.memory.y, animated: false })
    // 原生布局完成再显露；异步 scroll 事件在恢复期间不能把旧页签的坐标写进新页签。
    requestAnimationFrame(() => {
      if (!boardVisible.current || pagingScroll.current !== state || !state.ready) return
      scroll.current?.scrollTo({ y: state.memory?.y ?? 0, animated: false })
      state.y = state.memory?.y ?? 0
      state.pending = false
      setRestoringBoard(false)
    })
  }, [])
  const pagingQuery = useCallback(
    (memory: BoardPageMemory, ready: boolean) => {
      const state = pagingScroll.current
      if (state.memory !== memory) {
        pagingScroll.current = { memory, y: memory.y, ready, pending: true }
        setRestoringBoard(true)
      } else {
        state.ready = ready
        if (state.pending) setRestoringBoard(true)
      }
      requestAnimationFrame(restoreBoard)
    },
    [restoreBoard],
  )
  useLayoutEffect(() => {
    const state = pagingScroll.current
    state.pending = true
    if (focused && !offBoard) requestAnimationFrame(restoreBoard)
  }, [focused, offBoard, restoreBoard])
  const boardReady = !!view?.board
  useLayoutEffect(() => {
    if (!pagingOn && !offBoard)
      pagingQuery(boardPageMemory(memory, `mobile-unpaged:${tab}:${kind}`), boardReady)
  }, [pagingOn, offBoard, tab, kind, memory, boardReady, pagingQuery])
  // 路由带来的“快速记录”：拉起一次后清掉
  const routeCapture = route.params.capture === true
  useEffect(() => {
    if (!routeCapture || !v2On) return
    setCapturing(true)
    navigation.setParams({ capture: undefined })
  }, [routeCapture, v2On, navigation])
  const v2Counted = Boolean(view?.issuesV2?.list.counts)
  useLayoutEffect(() => {
    if (pagingOn && v2On && tab === 'issues')
      pagingQuery(boardPageMemory(memory, 'mobile-issues-v2'), v2Counted)
  }, [pagingOn, v2On, tab, memory, v2Counted, pagingQuery])
  useEffect(() => {
    if (!pagingOn || !sheet) return
    void channel
      .command('managers.board.detail', {
        deviceId,
        managerId,
        id: sheet as import('@litch/core').ManagerObjectId,
      })
      .catch(() => diagnostics.mark('request-failed', 'board-detail', sheet))
  }, [sheet, pagingOn, channel, deviceId, managerId])

  const setTab = useCallback(
    (next: ManagerTab) => navigation.setParams({ tab: next, issue: undefined }),
    [navigation],
  )
  const go = (next: ManagerTab, category?: Category) => {
    diagnostics.mark('manager-tab', category ?? next)
    setTalkId(null)
    setSelected(null)
    setFocusItem(null)
    if (category) setKind(category)
    setTab(next)
    if (!view?.paging) scroll.current?.scrollTo({ y: 0, animated: false })
  }
  // 定位到一条议题：经理事项到概览展开那一项，其他到控制台只列这一条（点类别或页签恢复整列）
  // issue 模式（设备支持 litchManagerIssues）：编号都交给 issue 控制台的抽屉；下面建好后填上
  const issueOpen = useRef<((id: string) => void) | null>(null)
  const openIssue = useCallback(
    (id: string, talk = false) => {
      diagnostics.mark('manager-open', id)
      setSheet(null)
      setTargetVersion((value) => value + 1)
      // 第二版：X-n 进 issue 详情；经理待办和概览回到 issue 列表；条目到它的条目页并打开抽屉
      if (v2On) {
        setFocusItem(null)
        setSelected(null)
        if (id.startsWith('X-')) {
          setTab('issues')
          navigation.push('ManagerIssue', { deviceId, managerId, id })
        } else if (id === 'overview' || id.startsWith('I-')) setTab('issues')
        else {
          setTab(itemTabOf(id))
          issueOpen.current?.(id)
        }
        return
      }
      if (id === 'overview') {
        setFocusItem(null)
        setSelected(null)
        setTab('overview')
        return
      }
      if (issueOpen.current && !id.startsWith('I-')) {
        setFocusItem(null)
        setTab('console')
        issueOpen.current(id)
        return
      }
      if (id.startsWith('I-')) {
        setSelected(null)
        setFocusItem(id)
        setTab('overview')
        return
      }
      setFocusItem(null)
      setSelected(id)
      setKind(
        id.startsWith('R-')
          ? 'request'
          : id.startsWith('P-')
            ? 'report'
            : id.startsWith('S-')
              ? 'suggestion'
              : 'decision',
      )
      setTalkId(talk ? id : null)
      setTab('console')
      scroll.current?.scrollTo({ y: 0, animated: false })
    },
    [setTab, setKind, v2On, navigation, deviceId, managerId],
  )
  // 路由带来的议题（经理事件、工作线回经理、链接）：定位后清掉，免得返回时又跳一次
  useEffect(() => {
    if (routeIssue && board) openIssue(routeIssue)
  }, [routeIssue, board, openIssue])
  // 经理事项一节展开后滚过去
  useEffect(() => {
    if (tab !== 'overview' || !focusItem) return
    const timer = setTimeout(
      () => scroll.current?.scrollTo({ y: itemsAt.current, animated: true }),
      50,
    )
    return () => clearTimeout(timer)
  }, [tab, focusItem])

  // 对话正文里的看板编号：经理事项到概览，其他拉起半屏议题卡
  const idsKey = board
    ? [...(board.posts ?? []).map((p) => p.id), ...board.items.map((i) => i.id)].join(',')
    : ''
  // biome-ignore lint/correctness/useExhaustiveDependencies: 看板变化后重新核对之前不存在的编号
  const resolveReferences = useMemo(
    () =>
      managerReferencesResolver(
        async (ids) =>
          (await channel.command('managers.references.resolve', { deviceId, managerId, ids })).ids,
      ),
    [channel, deviceId, managerId, manager?.updatedAt],
  )
  const issues = useMemo(() => {
    const ids = Object.assign(new Set(idsKey ? idsKey.split(',') : []), {
      deferred: pagingOn,
    })
    return {
      managerId,
      ids,
      resolve: resolveReferences,
      open: (id: string) => {
        // 输入框还拿着焦点时，面板关上后安卓会把焦点还给它、键盘又弹出来：先放掉
        Keyboard.dismiss()
        if (v2On && id.startsWith('X-')) setV2Sheet(id as ManagerIssueNumber)
        else if (id === 'overview' || id.startsWith('I-')) openIssue(id)
        else if (issueOpen.current) issueOpen.current(id)
        else setSheet(id)
      },
    }
  }, [managerId, idsKey, openIssue, pagingOn, resolveReferences, v2On])
  const v2Commands = useIssueV2Commands(manager)
  // 对话归纳：被归纳过的用户消息下方“→ X-n”，X-n 进详情，条目打开卡片
  const chatOn = v2On && view?.features.issueChat === true
  const chatMarks = useMemo(
    () =>
      chatOn
        ? {
            managerId,
            open: (id: string) =>
              id.startsWith('X-')
                ? navigation.push('ManagerIssue', { deviceId, managerId, id })
                : issues.open(id),
          }
        : null,
    [chatOn, managerId, deviceId, navigation, issues],
  )
  // 时间线“原文 ↗”在对话里没找到那条消息：读设备保存的原文
  const missingOriginal = useChatRevealMissing(deviceId)
  const page = useSessionPage({
    deviceId,
    sessionId: manager.threadId,
    title: manager.name || undefined,
    manager: true,
    menu: reset.menu,
    active: focused && tab === 'chat',
    above: hit,
    issues,
    // 输入框更多菜单的“发成 issue”：直接提交，成功后顶部提示“已记为 X-n”
    asIssue: v2On
      ? async (text: string) => {
          const { id } = await v2Commands.capture(text, 'composer', once())
          setCaptured(id)
        }
      : undefined,
    chatMarks,
  })
  const openSession = (sessionId: string, title?: string) =>
    navigation.push('Detail', { deviceId, sessionId, ...(title ? { title } : {}) })

  const { text } = managerRowState(manager, summary)
  const { key: stateKey, ...stateArgs } = text
  const pending = manager.status === 'active' ? managerAttentionCount(manager) : 0
  const counts = issueCounts(manager)
  // 概览上的控制台四类：未完成数与类别胶囊同源，总数取分页摘要或整份看板
  const totals = view?.paging?.summary.counts
  const postsOf = (category: Category) =>
    (board?.posts ?? []).filter((post) => post.kind === category).length
  const overviewCounts: OverviewCounts = {
    decision: {
      pending: counts.decision,
      total: totals?.decision.all ?? board?.decisions.length ?? 0,
    },
    request: {
      pending: counts.request,
      total: totals?.request.all ?? board?.requests?.length ?? 0,
    },
    report: { pending: counts.report, total: totals?.report.all ?? postsOf('report') },
    suggestion: {
      pending: counts.suggestion,
      total: totals?.suggestion.all ?? postsOf('suggestion'),
    },
  }
  const missing = (['feedback', 'posts', 'ignore', 'requestIgnore', 'issues'] as const).filter(
    (key) => !features[key],
  )
  const chatMark = sessionMark(summary)
  const waitingLines = (board?.lines ?? []).filter(
    (line) => line.status === 'waiting' || line.status === 'error',
  ).length
  const linesWaiting = waitingLines > 0
  const narrow = width < NARROW
  const offline = device?.connection !== 'online'
  const issueView = useManagerIssues(view)
  const ordinaryCounts = useIssueCounts(manager, issueView, MANAGER_ISSUE_SUMMARY_FILTERS)
  const issueMode = issueView.supported === true
  const [issuePreset, setIssuePreset] = useState<IssuePreset | null>(null)
  const presetIssues = (patch: IssuePreset['patch']) => {
    setIssuePreset((now) => ({ patch, version: (now?.version ?? 0) + 1 }))
    go('console')
  }
  const v2 = issueV2View(view)
  // 条目页在第二版设备上固定一种类型；停在 issue 列表等页签时沿用上次的条目页（不另读一类）
  const lastItemTab = useRef<ItemTab>('decision')
  if (isItemTab(tab)) lastItemTab.current = tab
  const openIssueDetail = (id: string) =>
    navigation.push('ManagerIssue', { deviceId, managerId, id })
  const readOnlyReason =
    manager.status !== 'active'
      ? t('mgr.x.capture.ended')
      : offline
        ? t('mgr.x.capture.offline')
        : null
  const linesByIssue: LinesByIssue | null = v2On
    ? {
        memoryKey: `${deviceId}:${managerId}`,
        commands: v2Commands,
        refs: v2?.refs ?? {},
        onOpenIssue: openIssueDetail,
      }
    : null
  const issueList = useIssueList({
    manager,
    v2,
    commands: v2Commands,
    active: v2On && tab === 'issues' && focused,
    disabled: readOnlyReason,
    fresh: captured,
    onOpen: openIssueDetail,
    onOpenItem: (id) => openIssue(id),
  })
  const issueUI = useIssueConsole({
    manager,
    board,
    features,
    suggestions,
    issues: issueView,
    disabled: offline || manager.status !== 'active',
    reason: t(offline ? 'issue.offline' : 'issue.readOnly'),
    narrow,
    preset: issuePreset,
    onFull: (id) => navigation.push('ManagerIssue', { deviceId, managerId, id }),
    onOpenItem: (id) => openIssue(id),
    onLocate: () => scroll.current?.scrollTo({ y: 0, animated: false }),
    active: issueMode && (tab === 'console' || isItemTab(tab)),
    onQuery: pagingQuery,
    ...(v2On
      ? {
          v2: {
            kind: isItemTab(tab) ? tab : lastItemTab.current,
            commands: v2Commands,
            onOpenIssue: openIssueDetail,
            refs: v2?.refs ?? {},
          },
        }
      : {}),
  })
  issueOpen.current = issueMode ? issueUI.open : null
  const overviewIssues: OverviewIssues | undefined =
    issueMode && ordinaryCounts
      ? {
          counts: ordinaryCounts,
          onOpen: (key) => presetIssues(MANAGER_ISSUE_SUMMARY_FILTERS[key]),
        }
      : undefined
  const toCategory = (category: Category) =>
    issueMode ? presetIssues({ kinds: [category] }) : go('console', category)

  /**
   * 页签上的记号：对话是经理自己在跑（转圈）、等人（等待色圆点）、有新回复（未读色圆点）；
   * 控制台是待处理数，工作线是在跑条数（有线等人时是等人的条数、换等待色）。数字一律带框，不用文字符号
   */
  const badge = (
    key: ManagerTab,
  ): { kind: 'count' | 'dot' | 'spin'; text?: string; color: string; label: string } | null => {
    if (key === 'chat') {
      if (chatMark === 'run')
        return { kind: 'spin', color: c.accent, label: t('mgr.tab.chatRunning') }
      if (chatMark === 'wait')
        return { kind: 'dot', color: c.wait, label: t('mgr.tab.chatRunning') }
      if (chatMark === 'unread' && tab !== 'chat')
        return { kind: 'dot', color: c.seal, label: t('mgr.tab.chatUnread') }
      return null
    }
    if (key === 'issues') {
      // issue 页签角标是需要你的对象数（与侧栏“N 待处理”同源）；列表还没读到时用经理摘要
      const needs = view?.issuesV2?.list.counts?.needsYou ?? pending
      return needs
        ? {
            kind: 'count',
            text: String(needs),
            color: c.wait,
            label: t('manager.pending', { n: needs }),
          }
        : null
    }
    if (isItemTab(key))
      return counts[key]
        ? {
            kind: 'count',
            text: String(counts[key]),
            color: c.wait,
            label: t(key === 'report' ? 'manager.reportUnread' : 'manager.pending', {
              n: counts[key],
            }),
          }
        : null
    if (key === 'console')
      return pending
        ? {
            kind: 'count',
            text: String(pending),
            color: c.wait,
            label: t('manager.pending', { n: pending }),
          }
        : null
    if (key === 'github')
      return githubPending
        ? {
            kind: 'count',
            text: String(githubPending),
            color: c.wait,
            label: t('manager.pending', { n: githubPending }),
          }
        : null
    if (key === 'feishu')
      return feishuQueued
        ? {
            kind: 'count',
            text: String(feishuQueued),
            color: c.wait,
            label: t('manager.pending', { n: feishuQueued }),
          }
        : null
    if (key === 'reviews')
      return reviewsPending
        ? {
            kind: 'count',
            text: String(reviewsPending),
            color: c.wait,
            label: t('manager.pending', { n: reviewsPending }),
          }
        : null
    if (key === 'lines') {
      const running = manager.runningLines
      if (!running && !linesWaiting) return null
      return {
        kind: 'count',
        text: String(linesWaiting ? waitingLines : running),
        color: linesWaiting ? c.wait : c.accent,
        label: linesWaiting
          ? t('mgr.tab.linesWaiting')
          : t('mgr.tab.linesRunning', { count: running }),
      }
    }
    return null
  }

  return (
    <Screen
      title={manager.name || t('manager.manager')}
      subtitle={t(stateKey, stateArgs)}
      wire={page.wire}
      actions={[
        ...reset.cancelActions,
        ...(manager.status === 'active' && manager.harness === 'agy' && device?.sessionTree
          ? [
              {
                label: t('tree.spawnMenu'),
                icon: 'plus' as const,
                testID: 'manager-spawn-agy',
                onPress: () => setDispatchAgy(true),
              },
            ]
          : []),
        ...(manager.idleCompact && manager.status === 'active'
          ? [
              {
                label: t('manager.settings'),
                icon: 'gear' as const,
                testID: 'manager-idle-settings',
                onPress: () => setIdleSettings(true),
              },
            ]
          : []),
        ...page.actions.map((action) =>
          action.testID === 'detail:menu'
            ? {
                ...action,
                attention: reset.attention,
                ...(reset.attention
                  ? {
                      accessibilityLabel: t(
                        manager.reset?.outdated
                          ? manager.harness === 'agy'
                            ? 'manager.agyRulesNeedSession'
                            : 'manager.resetOutdated'
                          : 'manager.reset',
                      ),
                    }
                  : {}),
              }
            : action,
        ),
      ]}
      testID="manager-console"
      trailing={
        v2On ? (
          <IconButton
            icon="plus"
            tone="solid"
            label={
              readOnlyReason && manager.status !== 'active' ? readOnlyReason : t('mgr.x.capture')
            }
            disabled={manager.status !== 'active'}
            testID="iv2-capture"
            onPress={() => setCapturing(true)}
          />
        ) : undefined
      }
    >
      {reset.status}
      {/* 页签是下划线式，一排放不下（大字号）时横着滚，不换行。键盘弹着时第一下点击也要切页签，不只是收键盘 */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        role="tablist"
        style={[styles.tabsRow, { borderColor: c.line1, backgroundColor: c.panel, height: hit }]}
        contentContainerStyle={styles.tabs}
      >
        {managerTabs(github, feishu, reviews, v2On).map((key) => {
          const on = tab === key
          const mark = badge(key)
          return (
            <Pressable
              key={key}
              role="tab"
              aria-selected={on}
              aria-label={mark ? `${t(TAB_LABEL[key])} · ${mark.label}` : t(TAB_LABEL[key])}
              testID={`manager-tab:${key}`}
              onPress={() => go(key)}
              style={[
                styles.tab,
                narrow ? styles.tabNarrow : null,
                { height: hit, borderBottomColor: on ? c.accent : 'transparent' },
              ]}
            >
              {/* 换粗细时重建这段字：安卓上原地改 fontWeight 会沿用旧的量宽，“Console” 被裁成 “Consol” */}
              <Text
                key={on ? 'on' : 'off'}
                style={{ color: on ? c.ink : c.ink2, fontWeight: on ? '600' : '400' }}
              >
                {t(TAB_LABEL[key])}
              </Text>
              {mark?.kind === 'spin' ? (
                <ActivityIndicator
                  testID={`manager-tab-badge:${key}`}
                  size="small"
                  color={mark.color}
                  style={styles.spin}
                />
              ) : mark?.kind === 'dot' ? (
                <View
                  testID={`manager-tab-badge:${key}`}
                  style={[styles.dot, { backgroundColor: mark.color }]}
                />
              ) : mark ? (
                <Text
                  testID={`manager-tab-badge:${key}`}
                  style={[
                    styles.count,
                    // 选中页签上的计数跟随前景色（复古暗色的浅绿底上不放琥珀字，11.7）
                    {
                      color: on ? c.ink : mark.color,
                      borderColor: on ? c.ink : mark.color,
                      borderRadius: radius.s,
                      fontFamily: font.mono,
                    },
                  ]}
                >
                  {mark.text}
                </Text>
              ) : null}
            </Pressable>
          )
        })}
      </ScrollView>
      <View style={styles.fill}>
        {captured ? (
          <Toast
            text={t('mgr.x.captured', { id: captured })}
            onDone={() => setCaptured(null)}
            onPress={() => {
              setCaptured(null)
              openIssueDetail(captured)
            }}
          />
        ) : null}
        <RefreshDot
          active={
            tab !== 'chat' &&
            !outside &&
            Boolean(board) &&
            Boolean(
              view?.paging?.loading.length ||
                view?.issues?.loading.length ||
                view?.issuesV2?.loading.length,
            )
          }
        />
        {/* 输入区常驻保留草稿；对话列表仅在可见时挂载，用贴底状态或消息锚点恢复阅读位置。 */}
        <View testID="manager-chat" style={[styles.fill, tab === 'chat' ? null : styles.hidden]}>
          {page.body}
        </View>
        <KeyboardArea style={tab === 'chat' ? styles.hidden : undefined}>
          {(tab === 'console' || isItemTab(tab)) && issueMode ? issueUI.header : null}
          {tab === 'issues' && v2On ? issueList.header : null}
          {tab === 'console' && !issueMode ? (
            // 类别胶囊放不下（窄屏、英文、大字号）时横着滚，排序固定在行尾
            <View style={styles.categories}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.fill}
                contentContainerStyle={[styles.pills, narrow ? styles.pillsNarrow : null]}
              >
                {(Object.keys(KINDS) as Category[]).map((k) => {
                  const on = kind === k
                  const label = t(
                    k === 'report' && counts[k] > 0 ? 'manager.reportUnread' : KINDS[k],
                  )
                  return (
                    <Pressable
                      key={k}
                      role="radio"
                      aria-checked={on}
                      aria-label={counts[k] > 0 ? `${label} ${counts[k]}` : t(KINDS[k])}
                      testID={`manager-category:${k}`}
                      hitSlop={{ top: 6, bottom: 6 }}
                      onPress={() => go('console', k)}
                      style={[
                        styles.pill,
                        narrow ? styles.pillNarrow : null,
                        {
                          borderRadius: radius.l,
                          borderColor: on ? c.accent : c.line2,
                          backgroundColor: on ? c.sunken : 'transparent',
                        },
                      ]}
                    >
                      <Text style={{ color: on ? c.ink : c.ink2, fontSize: font.size.meta + 1 }}>
                        {t(KINDS[k])}
                      </Text>
                      {counts[k] > 0 ? (
                        <Text
                          testID={
                            k === 'report'
                              ? 'manager-reports-unread'
                              : `manager-category-count:${k}`
                          }
                          style={{
                            color: c.wait,
                            fontSize: font.size.meta + 1,
                            fontWeight: '600',
                          }}
                        >
                          {counts[k]}
                        </Text>
                      ) : null}
                    </Pressable>
                  )
                })}
              </ScrollView>
              <Pressable
                accessibilityRole="button"
                aria-label={`${t('manager.order')}: ${t(`manager.order.${order}`)}`}
                testID="manager-issue-order"
                onPress={() => setOrdering(true)}
                style={({ pressed }) => [
                  styles.order,
                  {
                    minHeight: hit,
                    minWidth: hit,
                    borderRadius: radius.s,
                    backgroundColor: pressed ? c.press : 'transparent',
                  },
                ]}
              >
                {/* 窄屏只留排序图标；宽一些时图标后写当前排序 */}
                <Icon name="sort" size={16} color={c.ink2} />
                {width < ORDER_TEXT ? null : (
                  <Text style={{ color: c.ink2, fontSize: font.size.meta + 1 }}>
                    {t(`manager.order.${order}`)}
                  </Text>
                )}
              </Pressable>
            </View>
          ) : null}
          {device?.connection !== 'online' || manager.status !== 'active' ? (
            <Text testID="manager-state-note" style={[styles.note, { color: c.ink3 }]}>
              {t(
                device?.connection !== 'online'
                  ? 'manager.offline'
                  : manager.status === 'ending'
                    ? 'manager.ending'
                    : 'manager.ended',
              )}
            </Text>
          ) : missing.length && tab === 'console' ? (
            <Text testID="manager-old-device" role="note" style={[styles.note, { color: c.ink2 }]}>
              {t('manager.oldDevice', {
                items: missing
                  .map((key) => t(`manager.feature.${key}`))
                  .join(t('manager.feature.join')),
              })}
            </Text>
          ) : null}
          {tab === 'overview' && manager.idleCompactLast ? (
            // 最近一次空闲压缩只是一条元信息：小字、次要墨色，前面一个时钟记号
            <View style={styles.metaNote}>
              <Icon name="clock" size={13} color={c.ink3} />
              <Text
                testID="manager-last-compact"
                numberOfLines={1}
                style={[styles.metaText, { color: c.ink3, fontSize: font.size.meta }]}
              >
                {idleCompactLabel(manager.idleCompactLast, t)}
              </Text>
            </View>
          ) : null}
          {githubBlocked?.recovery && reset.menu[0] ? (
            // 投递受阻：一行提醒记号加原因，行尾一个短的“恢复”，读屏念完整动作名
            <View style={styles.metaNote} testID="external-delivery-blocked">
              <Icon name="notice" size={14} color={c.wait} />
              <Text
                numberOfLines={2}
                style={[styles.metaText, { color: c.ink2, fontSize: font.size.meta }]}
              >
                {reasonLabel(t, githubBlocked.reason)}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('mgh.recoverManager')}
                accessibilityState={{ disabled: Boolean(reset.menu[0].disabled) }}
                disabled={Boolean(reset.menu[0].disabled)}
                hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
                testID="external-delivery-recover"
                onPress={reset.menu[0].onPress}
                style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
              >
                <Text
                  style={{
                    color: reset.menu[0].disabled ? c.ink3 : c.accent,
                    fontSize: font.size.meta,
                    fontWeight: '600',
                  }}
                >
                  {t('mgh.recoverShort')}
                </Text>
              </Pressable>
            </View>
          ) : null}
          {tab === 'github' ? (
            <ExternalInbox
              key={managerId}
              manager={manager}
              disabled={device?.connection !== 'online' || manager.status !== 'active'}
            />
          ) : null}
          {tab === 'feishu' ? <FeishuInbox key={managerId} manager={manager} /> : null}
          {tab === 'reviews' ? (
            reviewsSummary.available ? (
              <FeishuReviews
                key={managerId}
                manager={manager}
                online={device?.connection === 'online'}
                leading={
                  machineCards.length ? (
                    <MachineApprovalCards
                      deviceId={deviceId}
                      sessionId={manager.threadId}
                      cards={machineCards}
                    />
                  ) : null
                }
              />
            ) : (
              <ScrollView
                contentContainerStyle={{ paddingHorizontal: 12 }}
                keyboardShouldPersistTaps="handled"
              >
                <MachineApprovalCards
                  deviceId={deviceId}
                  sessionId={manager.threadId}
                  cards={machineCards}
                />
              </ScrollView>
            )
          ) : null}
          <BoardActionScrollView
            testID="manager-board-scroll"
            ref={scroll}
            hidden={outside}
            style={[
              styles.fill,
              // 新控制台的加载、空状态和错误不能被旧分页位置恢复隐藏。
              restoringBoard &&
                board &&
                !view?.loadError &&
                !(issueMode && (tab === 'console' || tab === 'issues' || isItemTab(tab))) && {
                  opacity: 0,
                },
            ]}
            onContentSizeChange={restoreBoard}
            onScroll={(event) => {
              rememberBoardScroll(
                pagingScroll.current,
                event.nativeEvent.contentOffset.y,
                boardVisible.current,
              )
            }}
            scrollEventThrottle={32}
          >
            {/* 有上次的内容时，读取出错只在顶上提示一行，内容照常显示 */}
            {view?.loadError ? (
              <View style={{ marginHorizontal: 12, marginTop: 12 }}>
                <BoardError
                  error={view.loadError}
                  testID="manager-board-error"
                  onRetry={() => {
                    void channel
                      .command('managers.board.refresh', { deviceId, managerId })
                      .catch(() => {})
                  }}
                />
              </View>
            ) : null}
            {board ? (
              <IssueContext.Provider value={{ manager, board, features, open: openIssue }}>
                <LinesIssueContext.Provider value={linesByIssue}>
                  {issueMode && (tab === 'console' || isItemTab(tab)) ? (
                    issueUI.body
                  ) : v2On && tab === 'issues' ? (
                    issueList.body
                  ) : view?.paging ? (
                    <PagedBoard
                      manager={manager}
                      view={{ ...view, board, paging: view.paging }}
                      tab={tab}
                      kind={kind}
                      target={selected ?? (focusItem === '*' ? null : focusItem)}
                      targetVersion={targetVersion}
                      suggestions={suggestions}
                      onLine={openSession}
                      overviewCounts={overviewCounts}
                      onCategory={toCategory}
                      overviewIssues={overviewIssues}
                      onQuery={pagingQuery}
                      locator={locator}
                      nexter={nexter}
                      onNextChange={setNextAvailable}
                      onDetail={(y, relative) => {
                        const next = relative ? pagingScroll.current.y + y : y
                        pagingScroll.current.y = next
                        scroll.current?.scrollTo({ y: next, animated: false })
                      }}
                    />
                  ) : (
                    <>
                      {tab === 'overview' ? (
                        <ManagerOverview
                          situation={board.situation}
                          counts={overviewCounts}
                          onCategory={toCategory}
                          issues={overviewIssues}
                        >
                          <OverviewItems
                            items={board.items}
                            focusItem={focusItem}
                            onItemsAt={(y) => {
                              itemsAt.current = y
                            }}
                          />
                        </ManagerOverview>
                      ) : null}
                      {tab === 'lines' ? (
                        <ManagerLines deviceId={deviceId} board={board} onOpen={openSession} />
                      ) : null}
                      {tab === 'console'
                        ? orderedIssues(
                            (board.posts ?? []).filter(
                              (p) => p.kind === kind && (!selected || p.id === selected),
                            ),
                            board,
                            order,
                            suggestions,
                          ).map((post) => (
                            <Issue
                              key={post.id}
                              manager={manager}
                              post={post}
                              board={board}
                              suggestions={suggestions}
                              talking={talkId === post.id}
                              onTalk={(open) => setTalkId(open ? post.id : null)}
                              onPosition={(y) => positions.current.set(post.id, y)}
                              onBack={() => {
                                setTalkId(null)
                                scroll.current?.scrollTo({
                                  y: positions.current.get(post.id) ?? 0,
                                  animated: false,
                                })
                              }}
                            />
                          ))
                        : null}
                      {tab === 'console' && !(board.posts ?? []).some((p) => p.kind === kind) ? (
                        <Text style={[styles.note, { color: c.ink3 }]}>{t('manager.none')}</Text>
                      ) : null}
                    </>
                  )}
                </LinesIssueContext.Provider>
              </IssueContext.Provider>
            ) : view?.loadError ? null : (
              <Empty busy title={t('manager.loading')} />
            )}
          </BoardActionScrollView>
          {/* 批量提交条在滚动区下面，不随卡片滚动，也不挡住最后一张卡 */}
          {(tab === 'console' || isItemTab(tab)) && board && view ? (
            <DraftSubmitBar
              paged={Boolean(view.paging)}
              manager={manager}
              board={board}
              draftBoard={
                view.paging
                  ? pagedDraftBoard(
                      board,
                      Object.values(view.paging.pages).flatMap((one) => one.entries),
                    )
                  : board
              }
              features={features}
              next={
                view.paging && nextAvailable !== null
                  ? { go: () => nexter.current?.(), disabled: !nextAvailable }
                  : undefined
              }
              disabled={device?.connection !== 'online' || manager.status !== 'active'}
              onLocate={
                view.paging
                  ? () => {
                      const y = locator.current?.(pagingScroll.current.y)
                      if (y === null || y === undefined) return
                      pagingScroll.current.y = y
                      scroll.current?.scrollTo({ y, animated: true })
                    }
                  : undefined
              }
            />
          ) : null}
        </KeyboardArea>
      </View>
      {page.overlays}
      {dispatchAgy ? (
        <AgyManagerForm
          deviceId={deviceId}
          manager={manager}
          onClose={() => setDispatchAgy(false)}
          onStarted={(sessionId) => navigation.navigate('Detail', { deviceId, sessionId })}
        />
      ) : null}
      {idleSettings && manager.idleCompact ? (
        <IdleCompactSettings
          manager={manager}
          saved={manager.idleCompact}
          disabled={device?.connection !== 'online' || manager.status !== 'active'}
          onClose={() => setIdleSettings(false)}
        />
      ) : null}
      {issueUI.overlays}
      {issueList.overlays}
      {missingOriginal ? (
        <OriginalSheet target={missingOriginal} commands={v2Commands} onClose={clearChatMissing} />
      ) : null}
      {capturing ? (
        <CaptureSheet
          deviceId={deviceId}
          managerId={managerId}
          commands={v2Commands}
          disabled={readOnlyReason}
          onClose={() => setCapturing(false)}
          onCaptured={(id) => {
            setCapturing(false)
            setCaptured(id)
          }}
        />
      ) : null}
      {v2Sheet && v2 && view ? (
        <IssueV2Sheet
          manager={manager}
          view={view}
          v2={v2}
          id={v2Sheet}
          commands={v2Commands}
          onClose={() => setV2Sheet(null)}
          links={{
            onOpenIssue: openIssueDetail,
            onOpenItem: (id) => openIssue(id),
            onOpenSession: openSession,
          }}
        />
      ) : null}
      {sheet && view?.paging && !board?.posts?.some((post) => post.id === sheet) ? (
        <Sheet
          visible
          title={sheet}
          note={
            view.paging.error ? boardErrorText(view.paging.error, t).text : t('manager.loading')
          }
          onClose={() => setSheet(null)}
          actions={
            view.paging.error
              ? [
                  {
                    label: t('manager.paging.retry'),
                    onPress: () => {
                      void channel
                        .command('managers.board.detail', {
                          deviceId,
                          managerId,
                          id: sheet as import('@litch/core').ManagerObjectId,
                        })
                        .catch(() => {})
                    },
                  },
                ]
              : []
          }
        />
      ) : null}
      {reset.overlay}
      <Sheet
        visible={ordering}
        title={t('manager.order')}
        onClose={() => setOrdering(false)}
        actions={MANAGER_ISSUE_ORDERS.map((key) => ({
          label: t(`manager.order.${key}`),
          testID: `manager-issue-order:${key}`,
          selected: order === key,
          onPress: () => setIssueOrder(key),
        }))}
      />
      {board ? (
        <IssueSheet
          manager={manager}
          board={board}
          features={features}
          suggestions={suggestions}
          id={sheet}
          onClose={() => setSheet(null)}
          onConsole={(id, talk) => openIssue(id, talk)}
        />
      ) : null}
    </Screen>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: 'none' },
  tabsRow: { flexGrow: 0, borderBottomWidth: 1 },
  tabs: { paddingHorizontal: 4, alignItems: 'stretch' },
  tab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    borderBottomWidth: 2,
  },
  tabNarrow: { paddingHorizontal: 7 },
  count: {
    borderWidth: 1,
    paddingHorizontal: 4,
    minWidth: 18,
    textAlign: 'center',
    fontSize: 11,
    fontWeight: '600',
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  spin: { transform: [{ scale: 0.7 }], width: 14, height: 14 },
  categories: { flexDirection: 'row', alignItems: 'center', paddingRight: 8 },
  // 滚动区会裁掉 hitSlop，上下留 6 让胶囊的点击区够高；整行高度由行尾 44 高的排序按钮定
  pills: { alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 6 },
  pillsNarrow: { gap: 4, paddingHorizontal: 8 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  pillNarrow: { paddingHorizontal: 7 },
  order: {
    marginLeft: 'auto',
    flexDirection: 'row',
    gap: 4,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 6,
  },
  note: { padding: 12 },
  metaNote: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 2,
  },
  metaText: { flex: 1, minWidth: 0 },
})
