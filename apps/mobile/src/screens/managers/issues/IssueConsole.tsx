// 手机经理控制台的 issue 模式：类别胶囊一行（默认决策）、行尾筛选（带生效数）和普通 issue 的新建图标，
// 下面一行状态分组分段（IssueFilters.tsx）；
// 列表是一张张卡（编号加标题、一行小字、两行预览），点开拉起 IssueSheet 半屏抽屉；过滤和新建也是底部抽屉。
// 屏幕只管摆放：useIssueConsole 给出 header（胶囊行）、body（列表）、overlays（抽屉）。
import type {
  ManagerBoardView,
  ManagerFeaturesView,
  ManagerObjectId,
  ManagerView,
  SuggestionView,
} from '@litch/core'
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import {
  type BoardPageMemory,
  boardPageMemory,
  managerBoardMemory,
} from '../../../../../../packages/core/src/manager-board-memory.mts'
import type { ManagerIssueItemHead } from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import {
  MANAGER_ISSUE_ATTENTION_FILTERS,
  type ManagerIssueFilter,
  managerIssueFilterKey,
  managerIssueHead,
  managerIssueKindFilter,
  managerIssueLinkFilter,
  managerIssuePageKey,
  managerIssuePreset,
  supportedManagerIssueFilter,
} from '../../../../../../packages/core/src/projection/manager-issue-list.mts'
import {
  groupManagerItemsByIssue,
  managerItemIssueMark,
} from '../../../../../../packages/core/src/projection/manager-issue-v2-rows.mts'
import {
  type ManagerIssueHead,
  type ManagerIssueKind,
  managerIssueRefKind,
} from '../../../../../../packages/protocol/src/manager-issues.mts'
import {
  clearIssueFilter,
  issueActiveFilterCount,
  normalizeIssueFilter,
} from '../../../../../../packages/ui/src/manager/issues/filter-groups.ts'
import { useChannel } from '../../../shell/services'
import { useT } from '../../../ui/i18n'
import { Button } from '../../../ui/kit/controls'
import { Icon, IconButton } from '../../../ui/kit/Icon'
import { useTheme } from '../../../ui/theme'
import { DiscussionDrawer } from '../DiscussionDrawer'
import { Issue } from '../Issue'
import { IssueContext } from '../IssueRelations'
import type { IssueV2Commands } from '../issue-v2/data'
import { type PickedIssue, PickerSheet } from '../issue-v2/PickerSheet'
import {
  type IssueCommands,
  type ItemScope,
  itemPageKey,
  type ManagerIssuesState,
  useIssueCommands,
  useIssueCounts,
  useIssueWatch,
} from './data'
import { IssueFilterDrawer, IssueStatusRow } from './IssueFilters'
import {
  IssueComposer,
  IssueMetaLine,
  IssueNextTag,
  IssueThread,
  IssueWaitLine,
} from './IssueThread'
import { useIssueSeen } from './issue-seen'

/** 页签次序：四类特殊 issue 在前（日常处理的都在这里），普通 issue 在末尾 */
const TABS: readonly ManagerIssueKind[] = [
  'decision',
  'suggestion',
  'request',
  'report',
  'ordinary',
]
const kindFilter = managerIssueKindFilter
/** 每个经理记住当前页签和每一类的过滤条件 */
const memory = new Map<
  string,
  { kind: ManagerIssueKind; filters: Partial<Record<ManagerIssueKind, ManagerIssueFilter>> }
>()

/** 第二版条目页按设备 + 经理 + 页签记住：按哪个 issue 筛、分不分组、收起了哪些组 */
interface ItemView {
  issue: PickedIssue
  grouped: boolean
  collapsed: string[]
}
const itemViews = new Map<string, ItemView>()
const ITEM_VIEW: ItemView = { issue: null, grouped: true, collapsed: [] }

/** 第二版设备上的条目页：页签就是类型；按 issue 分组、按 issue 筛（选择器在 issue-v2/PickerSheet） */
export interface ItemsV2 {
  kind: Exclude<ManagerIssueKind, 'ordinary'>
  commands: IssueV2Commands
  /** 组头右侧的箭头、卡上的“属于 X-n”：进 issue 详情 */
  onOpenIssue(id: string): void
}

/** 概览摘要点进来时带的过滤；version 变了才套用 */
export interface IssuePreset {
  patch: Partial<ManagerIssueFilter>
  version: number
}

export function useIssueConsole({
  manager,
  board,
  features,
  suggestions,
  issues,
  disabled,
  reason,
  narrow,
  preset,
  onFull,
  onOpenItem,
  onLocate,
  active = true,
  onQuery,
  v2,
}: {
  manager: ManagerView
  board: ManagerBoardView | null
  features: ManagerFeaturesView
  suggestions: readonly SuggestionView[]
  issues: ManagerIssuesState
  disabled: boolean
  reason: string
  narrow: boolean
  preset: IssuePreset | null
  onFull(id: string): void
  onOpenItem(id: string): void
  onLocate?(): void
  active?: boolean
  onQuery?(memory: BoardPageMemory, ready: boolean): void
  v2?: ItemsV2
}): { header: ReactNode; body: ReactNode; overlays: ReactNode; open(id: string): void } {
  const t = useT()
  const theme = useTheme()
  const { c, font, radius } = theme
  const commands = useIssueCommands(manager, issues.discussions === true)
  const key = JSON.stringify([manager.deviceId, manager.id])
  const [saved, setSaved] = useState(
    () => memory.get(key) ?? { kind: 'decision' as ManagerIssueKind, filters: {} },
  )
  const kind = v2?.kind ?? saved.kind
  const viewKey = `${key}:${kind}`
  const [itemView, setItemViewState] = useState<ItemView>(() => itemViews.get(viewKey) ?? ITEM_VIEW)
  useEffect(() => setItemViewState(itemViews.get(viewKey) ?? ITEM_VIEW), [viewKey])
  const setItemView = (patch: Partial<ItemView>) => {
    const next = { ...(itemViews.get(viewKey) ?? ITEM_VIEW), ...patch }
    itemViews.set(viewKey, next)
    setItemViewState(next)
  }
  const [picking, setPicking] = useState(false)
  // 按某个 issue 筛时不分组（组头只有一个）；“无 issue”同理
  const grouped = Boolean(v2) && itemView.grouped && itemView.issue === null
  const scope: ItemScope | undefined = v2
    ? {
        ...(itemView.issue ? { issue: itemView.issue } : {}),
        ...(grouped ? { groupBy: 'issue' as const } : {}),
      }
    : undefined
  const scopeKey = JSON.stringify(scope ?? null)
  const [linked, setLinked] = useState<string | null>(null)
  const located = useRef(false)
  // 保持默认条件引用，分页结果不能触发 list effect 再读首屏。
  const filter = useMemo(
    () =>
      // 记住的状态读不成分组（旧版本的零散状态组合）时回到默认分组
      normalizeIssueFilter(
        supportedManagerIssueFilter(
          saved.filters[kind] ?? kindFilter(kind),
          issues.discussions === true,
        ),
      ),
    [saved.filters, kind, issues.discussions],
  )
  const save = useCallback(
    (next: typeof saved) => {
      memory.set(key, next)
      setSaved(next)
    },
    [key],
  )
  /** 换条件；条件里的类型就是页签 */
  const setFilter = useCallback(
    (next: ManagerIssueFilter, one = kind) => {
      setLinked(null)
      const now = memory.get(key) ?? saved
      save({ kind: one, filters: { ...now.filters, [one]: next } })
    },
    [key, save, saved, kind],
  )
  const pickKind = (one: ManagerIssueKind) => {
    setLinked(null)
    save({ ...saved, kind: one })
  }
  const [filtering, setFiltering] = useState(false)
  const [creating, setCreating] = useState(false)
  const [sheet, setSheet] = useState<string | null>(null)
  const [error, setError] = useState('')
  const page =
    issues.pages[
      v2 ? itemPageKey(manager.id, filter, scope) : managerIssuePageKey(manager.id, filter)
    ]
  const reading = boardPageMemory(
    managerBoardMemory(manager.deviceId, manager.id),
    `mobile-issues:${kind}`,
    `${managerIssueFilterKey(filter)}${v2 ? scopeKey : ''}`,
  )
  useLayoutEffect(() => {
    // issue 控制台替代了旧 PagedBoard，同样必须交还滚动恢复；加载/错误本身也是可显示的内容。
    if (active) onQuery?.(reading, true)
  }, [active, reading, onQuery])
  const linkedIssue = linked ? issues.details[linked as keyof typeof issues.details] : undefined
  useEffect(() => {
    if (!linkedIssue) return
    const next = managerIssueLinkFilter(linkedIssue, saved.filters[linkedIssue.kind])
    if (kind === linkedIssue.kind && managerIssueFilterKey(next) === managerIssueFilterKey(filter))
      return
    save({ kind: linkedIssue.kind, filters: { ...saved.filters, [linkedIssue.kind]: next } })
  }, [linkedIssue, kind, filter, saved.filters, save])
  // 普通 issue 正文长、带评论，直接进完整讨论页；特殊 issue 打开半屏抽屉
  const open = useCallback(
    (id: string) => {
      if (managerIssueRefKind(id) === 'ordinary') {
        onFull(id)
        return
      }
      located.current = false
      setLinked(id)
      setSheet(id)
      void commands
        .read(id, { manual: true })
        .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
    },
    [commands, onFull],
  )
  const attention = useIssueCounts(manager, issues, MANAGER_ISSUE_ATTENTION_FILTERS)
  // 在看的：当前列表页、半屏抽屉里的那条、定位到的那条
  // biome-ignore lint/correctness/useExhaustiveDependencies: scope 按 scopeKey 比较
  const scoped = useMemo(() => scope, [scopeKey])
  useIssueWatch(manager, [{ filter, ...(scoped ? { scope: scoped } : {}) }], [linked, sheet])
  const list = useCallback(
    (cursor?: string, manual = false) =>
      void commands
        .list(filter, {
          ...(cursor ? { cursor } : {}),
          ...(manual ? { manual: true } : {}),
          ...(scoped ? { scope: scoped } : {}),
        })
        .then(
          () => setError(''),
          (cause) => setError(cause instanceof Error ? cause.message : String(cause)),
        ),
    [commands, filter, scoped],
  )
  useEffect(() => {
    if (issues.supported) list()
  }, [issues.supported, list])
  const [applied, setApplied] = useState(0)
  useEffect(() => {
    if (!preset || preset.version === applied) return
    setApplied(preset.version)
    const next = managerIssuePreset(preset.patch)
    setFilter(next.filter, next.kind)
  }, [preset, applied, setFilter])
  const ordinary = kind === 'ordinary'
  const activeFilters = issueActiveFilterCount(filter, kind)
  const filtered = activeFilters > 0
  // 窄屏放不下五个胶囊：选到末尾的普通 issue 时把胶囊行滚到头，选回特殊类型时滚回开头
  const pills = useRef<ScrollView>(null)
  useEffect(() => {
    if (ordinary) pills.current?.scrollToEnd({ animated: true })
    else pills.current?.scrollTo({ x: 0, animated: true })
  }, [ordinary])
  const capsule = (one: ManagerIssueKind) => {
    const on = one === kind
    const count = (one === 'ordinary' && on ? page?.total : attention?.[one]) ?? 0
    const label = t(one === 'ordinary' ? 'issue.tab' : `issue.kind.${one}`)
    return (
      <Pressable
        key={one}
        role="radio"
        aria-checked={on}
        aria-label={count ? `${label} ${count}` : label}
        testID={`issue-capsule:${one}`}
        hitSlop={{ top: 6, bottom: 6 }}
        onPress={() => pickKind(one)}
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
        <Text style={{ color: on ? c.ink : c.ink2, fontSize: font.size.meta + 1 }}>{label}</Text>
        {count ? (
          <Text style={{ color: c.wait, fontSize: font.size.meta + 1, fontWeight: '600' }}>
            {count}
          </Text>
        ) : null}
      </Pressable>
    )
  }
  const issueLabel =
    itemView.issue === null
      ? t('mgr.x.pick.all')
      : itemView.issue === 'none'
        ? t('mgr.x.pick.none')
        : t('mgr.x.filter.issue', { id: itemView.issue })
  // 第二版：一行两个按钮，左边按 issue 筛（选择器），右边“筛选”（现有抽屉：状态、排序、分组）
  const header = v2 ? (
    <View style={[styles.v2Head, { borderBottomColor: c.line1 }]}>
      <Pressable
        accessibilityRole="button"
        testID="items-issue-filter"
        onPress={() => setPicking(true)}
        style={({ pressed }) => [
          styles.v2Button,
          {
            flexShrink: 1,
            borderRadius: radius.m,
            borderColor: itemView.issue === null ? c.line2 : c.accent,
            backgroundColor: pressed ? c.press : 'transparent',
          },
        ]}
      >
        <Text
          numberOfLines={1}
          style={{ flexShrink: 1, color: c.ink2, fontSize: font.size.meta + 1 }}
        >
          {issueLabel}
        </Text>
        <Icon name="caret" size={12} color={c.ink3} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        aria-label={
          activeFilters ? t('issue.filter.applied', { n: activeFilters }) : t('issue.filter.title')
        }
        testID="issue-filter-open"
        onPress={() => setFiltering(true)}
        style={({ pressed }) => [
          styles.v2Button,
          {
            marginLeft: 'auto',
            borderRadius: radius.m,
            borderColor: activeFilters ? c.accent : c.line2,
            backgroundColor: pressed ? c.press : 'transparent',
          },
        ]}
      >
        <Icon name="filter" size={14} color={activeFilters ? c.accent : c.ink2} />
        <Text style={{ color: activeFilters ? c.accent : c.ink2, fontSize: font.size.meta + 1 }}>
          {t('issue.filter.title')}
          {activeFilters ? ` ${activeFilters}` : ''}
        </Text>
      </Pressable>
    </View>
  ) : (
    <View>
      <View style={styles.categories}>
        <ScrollView
          ref={pills}
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.fill}
          contentContainerStyle={[styles.pills, narrow ? styles.pillsNarrow : null]}
        >
          {TABS.map(capsule)}
        </ScrollView>
        <IconButton
          icon="filter"
          label={
            activeFilters
              ? t('issue.filter.applied', { n: activeFilters })
              : t('issue.filter.title')
          }
          count={activeFilters || undefined}
          selected={activeFilters > 0}
          testID="issue-filter-open"
          onPress={() => setFiltering(true)}
        />
        {ordinary ? (
          <IconButton
            icon="plus"
            label={disabled ? reason : t('issue.new')}
            disabled={disabled}
            testID="issue-new"
            onPress={() => setCreating(true)}
          />
        ) : null}
      </View>
      <IssueStatusRow filter={filter} onChange={setFilter} />
    </View>
  )
  const card = (head: ManagerIssueHead) => {
    const issue = issues.details[head.id]
    return (
      <Pressable
        key={head.id}
        accessibilityRole="button"
        testID={`issue-card:${head.id}`}
        onLayout={() => {
          if (head.id === linked && !located.current) {
            located.current = true
            onLocate?.()
          }
        }}
        onPress={() => {
          if (head.kind === 'ordinary') {
            onFull(head.id)
            return
          }
          if (head.id !== linked) setLinked(null)
          setSheet(head.id)
          void commands.read(head.id, { manual: true }).catch(() => {})
        }}
        style={({ pressed }) => [
          styles.card,
          {
            borderColor: c.line1,
            borderRadius: radius.m,
            backgroundColor: pressed ? c.press : c.panel,
          },
        ]}
      >
        <View style={styles.cardHead}>
          <Text style={{ flex: 1, color: c.ink, fontSize: font.size.title, fontWeight: '600' }}>
            <Text style={{ color: c.ink2, fontFamily: font.mono, fontSize: font.size.meta + 1 }}>
              {head.id}{' '}
            </Text>
            {head.title}
          </Text>
          <IssueNextTag waiting={head.waiting} />
          {head.unread ? (
            <View
              testID={`issue-unread:${head.id}`}
              accessibilityLabel={t('issue.unread')}
              style={[styles.dot, { backgroundColor: c.accent }]}
            />
          ) : null}
        </View>
        <IssueMetaLine head={head} comments={issue?.discussion.comments.length ?? 0} />
        {v2 ? <ItemIssueMark head={head} grouped={grouped} onOpen={v2.onOpenIssue} /> : null}
        <IssueWaitLine head={head} />
        {head.preview ? (
          <Text numberOfLines={2} style={{ color: c.ink2, fontSize: font.size.body - 1 }}>
            {head.preview}
          </Text>
        ) : null}
      </Pressable>
    )
  }
  /** 组头键的计数：跨页时同一组的组头会再出现一次 */
  const seen: Record<string, number> = {}
  // 编号可能在后续分页；定位补入同一筛选结果，关抽屉不移除，翻页读到后自然去重。
  const entries = page?.entries ?? []
  const linkedHead = linkedIssue?.kind === kind ? managerIssueHead(linkedIssue) : null
  const visible = linkedHead
    ? [linkedHead, ...entries.filter((head) => head.id !== linked)]
    : entries
  // 有上次读到的列表时，读取出错只在顶上提示一行，列表照常显示
  const failure =
    error || issues.error ? (
      <View style={styles.note} testID="issue-load-error">
        <Text accessibilityRole="alert" style={{ color: c.err }}>
          {error || issues.error}
        </Text>
        <Button
          kind="plain"
          label={t('manager.paging.retry')}
          onPress={() => list(undefined, true)}
        />
      </View>
    ) : null
  const body =
    failure && !page && !linkedHead ? (
      failure
    ) : !page && !linkedHead ? (
      <Text testID="issue-loading" style={[styles.note, { color: c.ink3 }]}>
        {t('manager.loading')}
      </Text>
    ) : visible.length ? (
      <View style={styles.list} testID="issue-list">
        {failure}
        {grouped
          ? groupManagerItemsByIssue(
              visible as ManagerIssueItemHead[],
              new Set(itemView.collapsed),
            ).map((row) =>
              row.kind === 'item' ? (
                card(row.head)
              ) : (
                <ItemGroupHead
                  key={`group:${row.issue}:${(seen[row.issue] = (seen[row.issue] ?? 0) + 1)}`}
                  issue={row.issue}
                  title={row.title}
                  count={row.count}
                  collapsed={row.collapsed}
                  onToggle={() =>
                    setItemView({
                      collapsed: row.collapsed
                        ? itemView.collapsed.filter((one) => one !== row.issue)
                        : [...itemView.collapsed, row.issue],
                    })
                  }
                  onOpen={v2 ? v2.onOpenIssue : () => {}}
                />
              ),
            )
          : visible.map(card)}
        <Text
          testID="issue-total"
          style={{ color: c.ink3, fontSize: font.size.meta, textAlign: 'center' }}
        >
          {t('issue.loaded', { n: visible.length, total: page?.total ?? visible.length })}
        </Text>
        {page?.nextCursor ? (
          <Button
            kind="plain"
            label={t('issue.loadMore')}
            testID="issue-more"
            onPress={() => list(page?.nextCursor ?? undefined, true)}
          />
        ) : null}
      </View>
    ) : (
      <>
        {failure}
        <View
          testID="issue-empty"
          style={[styles.empty, { borderColor: c.line2, borderRadius: radius.m }]}
        >
          <Text style={{ color: c.ink3, fontSize: font.size.body - 1, textAlign: 'center' }}>
            {t(filtered ? 'issue.empty' : ordinary ? 'issue.emptyAll' : 'issue.emptyKind')}
          </Text>
          {filtered ? (
            <Button
              kind="plain"
              label={t('issue.filter.reset')}
              onPress={() => setFilter(clearIssueFilter(filter, kind))}
            />
          ) : null}
        </View>
      </>
    )
  const overlays = (
    <>
      {picking && v2 ? (
        <PickerSheet
          commands={v2.commands}
          title={t('mgr.x.pick.title')}
          fixed="filter"
          value={itemView.issue}
          onPick={(issue) => setItemView({ issue })}
          onClose={() => setPicking(false)}
        />
      ) : null}
      {filtering ? (
        <IssueFilterDrawer
          {...(v2
            ? {
                grouped: {
                  value: itemView.grouped,
                  onChange: (value: boolean) => setItemView({ grouped: value }),
                },
              }
            : {})}
          discussions={issues.discussions === true}
          kind={kind}
          filter={filter}
          onChange={setFilter}
          onClose={() => setFiltering(false)}
        />
      ) : null}
      {creating ? (
        <NewIssueDrawer
          commands={commands}
          onClose={(id) => {
            setCreating(false)
            if (id) onFull(id)
          }}
        />
      ) : null}
      {sheet && issues.details[sheet as keyof typeof issues.details] ? (
        <IssueSheetDrawer
          key={sheet}
          manager={manager}
          board={board}
          features={features}
          suggestions={suggestions}
          issueId={sheet}
          issues={issues}
          commands={commands}
          disabled={disabled}
          reason={reason}
          onClose={() => setSheet(null)}
          onFull={() => {
            setSheet(null)
            onFull(sheet)
          }}
          onOpenItem={(id) => {
            setSheet(null)
            onOpenItem(id)
          }}
        />
      ) : null}
    </>
  )
  return { header, body, overlays, open }
}

/** 打开一条 issue 的半屏抽屉：特殊 issue 先是原来的快速处理卡，点“讨论”再展开讨论；普通 issue 直接是讨论 */
export function IssueSheetDrawer({
  manager,
  board,
  features,
  suggestions,
  issueId,
  issues,
  commands,
  disabled,
  reason,
  onClose,
  onFull,
  onOpenItem,
}: {
  manager: ManagerView
  board: ManagerBoardView | null
  features: ManagerFeaturesView
  suggestions: readonly SuggestionView[]
  issueId: string
  issues: ManagerIssuesState
  commands: IssueCommands
  disabled: boolean
  reason: string
  onClose(): void
  onFull(): void
  onOpenItem(id: string): void
}) {
  const t = useT()
  const channel = useChannel()
  const { c, font } = useTheme()
  const issue = issues.details[issueId as keyof typeof issues.details]
  const detailId = issue && issue.kind !== 'ordinary' ? (issue.id as ManagerObjectId) : undefined
  const [detailError, setDetailError] = useState('')
  useEffect(() => {
    if (!features.paging || !detailId) return
    let current = true
    setDetailError('')
    // issue/read 只取公共外壳；分页看板的简报和原卡操作须另取 board.detail。
    void channel
      .command('managers.board.detail', {
        deviceId: manager.deviceId,
        managerId: manager.id,
        id: detailId,
      })
      .catch((error) => {
        if (current) setDetailError(error instanceof Error ? error.message : String(error))
      })
    return () => {
      current = false
    }
  }, [features.paging, detailId, channel, manager.deviceId, manager.id])
  const special = issue ? issue.kind !== 'ordinary' : false
  const [talking, setTalking] = useState(!special)
  const [bodyOpen, setBodyOpen] = useState(false)
  useIssueSeen({ manager, issue, open: true, disabled, commands })
  if (!issue) return null
  const post = board?.posts?.find((one) => one.id === (issue.id as string))
  const quick =
    special && board && post ? (
      <IssueContext.Provider value={{ manager, board, features, open: onOpenItem }}>
        <Issue
          manager={manager}
          post={post}
          board={board}
          suggestions={suggestions}
          // 原卡自己的问答抽屉不再打开：讨论统一在这个抽屉里展开
          talking={false}
          onTalk={(open) => setTalking(open ? !talking : false)}
          onBack={() => {}}
          onPosition={() => {}}
          bare
          inline
          hideDiscussion={talking}
          discussionCount={issue.discussion.comments.length}
        />
      </IssueContext.Provider>
    ) : undefined
  return (
    <DiscussionDrawer
      visible
      id={issue.id}
      title={issue.title}
      testID={`issue-sheet:${issue.id}`}
      open={{ label: t('issue.full.open'), onPress: onFull }}
      stickToEnd={false}
      onClose={onClose}
      onBack={onClose}
      bodyAction={
        talking
          ? {
              label: t(bodyOpen ? 'issue.body.hide' : 'issue.body.view'),
              expanded: bodyOpen,
              onPress: () => setBodyOpen(!bodyOpen),
            }
          : undefined
      }
      footer={
        talking ? (
          <IssueComposer
            manager={manager}
            issue={issue}
            disabled={disabled}
            reason={reason}
            commands={commands}
          />
        ) : undefined
      }
    >
      <View style={{ gap: 10 }}>
        {!talking ? (
          <>
            <IssueMetaLine
              withKind
              head={{
                ...issue,
                author: issue.author.kind,
                followUp: issue.followUp.state,
                preview: '',
              }}
              comments={issue.discussion.comments.length}
            />
            <IssueWaitLine full head={issue} />
          </>
        ) : null}
        {special && !talking ? (
          (quick ?? (
            <Text
              testID="issue-quick-loading"
              accessibilityRole={detailError ? 'alert' : undefined}
              style={{ color: detailError ? c.err : c.ink3, fontSize: font.size.meta }}
            >
              {detailError || t('manager.loading')}
            </Text>
          ))
        ) : (
          <IssueThread
            key={issue.id}
            changes={board?.changes ?? []}
            manager={manager}
            issue={issue}
            disabled={disabled}
            reason={reason}
            commands={commands}
            bodyMode="discussion"
            bodyOpen={bodyOpen}
            quick={quick}
            onOpenItem={onOpenItem}
          />
        )}
      </View>
    </DiscussionDrawer>
  )
}

const newDraft = { title: '', body: '' }
function NewIssueDrawer({
  commands,
  onClose,
}: {
  commands: IssueCommands
  onClose(id: string | null): void
}) {
  const t = useT()
  const { c, font, radius, hit } = useTheme()
  const [title, setTitle] = useState(newDraft.title)
  const [body, setBody] = useState(newDraft.body)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    if (!title.trim()) {
      setError(t('issue.new.titleRequired'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const { issue } = await commands.create({ title: title.trim(), body })
      newDraft.title = ''
      newDraft.body = ''
      onClose(issue.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }
  const input = {
    color: c.ink,
    borderColor: c.line2,
    borderRadius: radius.s,
    backgroundColor: c.sunken,
    fontSize: font.size.body,
  }
  return (
    <DiscussionDrawer
      visible
      id=""
      title={t('issue.new')}
      testID="issue-new-drawer"
      stickToEnd={false}
      onClose={() => onClose(null)}
      onBack={() => onClose(null)}
      footer={
        <View style={styles.acts}>
          <Button kind="plain" label={t('issue.new.cancel')} onPress={() => onClose(null)} />
          <Button
            label={t('issue.new.create')}
            busy={busy}
            testID="issue-create"
            onPress={() => void submit()}
          />
        </View>
      }
    >
      <View style={{ gap: 10 }}>
        <TextInput
          value={title}
          onChangeText={(value) => {
            newDraft.title = value
            setTitle(value)
          }}
          placeholder={t('issue.new.title')}
          placeholderTextColor={c.ink3}
          accessibilityLabel={t('issue.new.title')}
          maxLength={200}
          testID="issue-new-title"
          style={[styles.input, input, { minHeight: hit }]}
        />
        <TextInput
          value={body}
          onChangeText={(value) => {
            newDraft.body = value
            setBody(value)
          }}
          multiline
          placeholder={t('issue.new.body')}
          placeholderTextColor={c.ink3}
          accessibilityLabel={t('issue.new.body')}
          testID="issue-new-body"
          style={[styles.input, input, { minHeight: 120, textAlignVertical: 'top' }]}
        />
        {error ? (
          <Text accessibilityRole="alert" style={{ color: c.err }}>
            {error}
          </Text>
        ) : null}
      </View>
    </DiscussionDrawer>
  )
}

/** 条目页的组头：三角加编号标题，点了收起或展开；右侧“n 项”和单独的箭头进 issue 详情 */
function ItemGroupHead({
  issue,
  title,
  count,
  collapsed,
  onToggle,
  onOpen,
}: {
  issue: string
  title: string | null
  count: number
  collapsed: boolean
  onToggle(): void
  onOpen(id: string): void
}) {
  const t = useT()
  const { c, font, hit } = useTheme()
  const none = issue === 'none'
  return (
    <View style={[styles.groupHead, { minHeight: hit }]} testID={`items-group:${issue}`}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: !collapsed }}
        testID={`items-group-toggle:${issue}`}
        onPress={onToggle}
        style={styles.groupToggle}
      >
        <Icon name={collapsed ? 'forward' : 'caret'} size={12} color={c.ink3} />
        {none ? null : (
          <Text style={{ color: c.ink3, fontFamily: font.mono, fontSize: 12 }}>{issue}</Text>
        )}
        <Text
          numberOfLines={1}
          style={{ flexShrink: 1, color: c.ink, fontSize: font.size.meta + 2, fontWeight: '600' }}
        >
          {none ? t('mgr.x.none') : (title ?? issue)}
        </Text>
      </Pressable>
      <Text style={{ color: c.ink3, fontSize: font.size.meta }}>
        {t('mgr.x.group.count', { n: count })}
      </Text>
      {none ? null : (
        <IconButton
          icon="forward"
          size={16}
          label={t('mgr.x.group.open', { id: issue })}
          testID={`items-group-open:${issue}`}
          onPress={() => onOpen(issue)}
        />
      )}
    </View>
  )
}

/** 卡头下的小标记：分组时只标“相关于 X-k”，平铺或按 issue 筛时标“属于 X-n”；点了进那个 issue */
function ItemIssueMark({
  head,
  grouped,
  onOpen,
}: {
  head: ManagerIssueHead
  grouped: boolean
  onOpen(id: string): void
}) {
  const t = useT()
  const { c, font } = useTheme()
  const mark = managerItemIssueMark(head as ManagerIssueItemHead, grouped)
  if (!mark) return null
  const link = (id: string, label: string) => (
    <Pressable
      key={`${label}:${id}`}
      accessibilityRole="link"
      hitSlop={6}
      testID={`items-mark:${head.id}:${id}`}
      onPress={() => onOpen(id)}
    >
      <Text style={{ color: c.accent, fontSize: font.size.meta }}>{label}</Text>
    </Pressable>
  )
  return (
    <View style={styles.markRow}>
      {mark.owner ? link(mark.owner, t('mgr.x.belongs', { id: mark.owner })) : null}
      {mark.related.map((id) => link(id, t('mgr.x.relatedTo', { id })))}
    </View>
  )
}

const styles = StyleSheet.create({
  hidden: { display: 'none' },
  empty: {
    alignItems: 'center',
    gap: 8,
    paddingVertical: 24,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  fill: { flex: 1 },
  categories: { flexDirection: 'row', alignItems: 'center', paddingRight: 4 },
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
  list: { gap: 8, padding: 12 },
  v2Head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  v2Button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 12,
    borderWidth: 1,
  },
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  groupToggle: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
  markRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  card: { borderWidth: 1, padding: 12, gap: 4 },
  cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 7 },
  note: { padding: 12, gap: 8 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  acts: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  input: { borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8 },
})
