// 控制台按分类标签列 issue，默认决策；顶上是筛选栏（IssueFilterBar）；普通 issue 页签的新建按钮放在类别分段右端（actionSlot）。
// 特殊 issue 展开后先是原来的快速处理区；决策草稿的提交条只有一份，固定在列表底部。
// 普通 issue 不在列表里展开：点开、编号跳转、新建后都进全屏阅读页，占满筛选栏和列表这块区域，返回时筛选和滚动位置不变。
import { managerBoardPages } from '@litch/core'
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import type { ManagerBoardTopicView, ManagerView } from '../../../../core/src/model-manager.mts'
import type { ManagerIssueRef } from '../../../../core/src/model-manager-issue-v2.mts'
import { pagedDraftBoard } from '../../../../core/src/projection/manager-drafts.mts'
import {
  type ManagerIssueFilter,
  managerIssueFilterKey,
  managerIssueHead,
  managerIssueKindFilter,
  managerIssueLinkFilter,
  managerIssuePreset,
  supportedManagerIssueFilter,
} from '../../../../core/src/projection/manager-issue-list.mts'
import {
  groupManagerItemsByIssue,
  type ManagerItemRow,
} from '../../../../core/src/projection/manager-issue-v2-rows.mts'
import type { ManagerIssueNumber } from '../../../../protocol/src/manager-issue-v2.mts'
import type {
  ManagerIssueHead,
  ManagerIssueId,
  ManagerIssueKind,
} from '../../../../protocol/src/manager-issues.mts'
import type { Selection } from '../../app/App.tsx'
import { useT } from '../../app/appearance.ts'
import { reasonOf } from '../../app/errors.ts'
import { Icon } from '../../app/icons.tsx'
import { Decisions } from '../Decisions.tsx'
import { useDiscussionPane } from '../discussion-pane.ts'
import { useBoardFormKeys } from '../form-submit-keys.ts'
import { groupKeys } from '../issue-v2/data.ts'
import {
  type IssueCommands,
  type IssueScope,
  issuePageKey,
  type ManagerIssuesState,
  useIssueCommands,
  useIssueWatch,
} from './data.ts'
import { clearIssueFilter, issueActiveFilterCount, normalizeIssueFilter } from './filter-groups.ts'
import { IssueCard } from './IssueCard.tsx'
import { IssueFilterBar } from './IssueFilterBar.tsx'
import { IssueQuick } from './IssueQuick.tsx'
import { IssueBackButton, IssueThread } from './IssueThread.tsx'
import { useIssueSeen } from './issue-seen.ts'

/** 底部抽屉用 issue: 前缀的编号，免得旧帖子讨论（同样的 D-n）也往抽屉里放内容 */
export const ISSUE_PANE_PREFIX = 'issue:'

export const issueKindFilter = managerIssueKindFilter

/** 每个经理记住每一类的过滤条件与展开的那条，离开控制台再回来还在 */
const memory = new Map<
  string,
  {
    filters: Partial<Record<ManagerIssueKind, ManagerIssueFilter>>
    open: ManagerIssueId | null
    full: ManagerIssueId | null
    /** 进阅读页前列表的滚动位置，返回时恢复；null 表示不恢复 */
    scroll: number | null
    /** 已经套用过的概览预设版本 */
    preset: number
  }
>()
const remembered = (deviceId: string, managerId: string) => {
  const key = JSON.stringify([deviceId, managerId])
  let value = memory.get(key)
  if (!value) {
    value = { filters: {}, open: null, full: null, scroll: null, preset: 0 }
    memory.set(key, value)
  }
  return value
}

/**
 * issue 第二版的条目页（71 号 8.4）：现有卡片和交互不变，只加按 issue 筛选、按归属 issue 分组与卡头标记。
 * embedded 时嵌在 issue 详情的“需要你”里：只列这个 issue 的待处理条目、卡片默认展开、没有筛选栏，
 * 不改控制台记住的筛选和展开状态。
 */
export interface IssueConsoleV2 {
  /** 只看归属或相关到它的（none 是无归属的）；null 看全部 */
  issue: ManagerIssueNumber | 'none' | null
  /** 看全部时按归属 issue 分组（设备排好序，相邻两条归属不同就插组头） */
  grouped: boolean
  embedded?: boolean
  /** 收起的组（按设备 + 经理 + 页签记住） */
  collapsed?: ReadonlySet<string>
  /** 核心收集的 issue 标题与状态（组头的状态点用） */
  refs?: Readonly<Record<string, ManagerIssueRef>>
  /** 组头一行 */
  groupHead?(row: Extract<ManagerItemRow<ManagerIssueHead>, { kind: 'group' }>): ReactNode
  /** 代替筛选栏的一行工具栏，拿控制台的筛选条件 */
  toolbar?(filter: ManagerIssueFilter, onChange: (filter: ManagerIssueFilter) => void): ReactNode
  /** 卡头编号旁的“属于 X-n / 相关于 X-k” */
  mark(head: ManagerIssueHead): ReactNode
}

/** 第二版的查询范围：按 issue 筛选时平铺（带“属于”标记），看全部时按 issue 分组 */
const v2Scope = (v2: IssueConsoleV2 | undefined): IssueScope | undefined =>
  v2 ? (v2.issue ? { issue: v2.issue } : v2.grouped ? { groupBy: 'issue' } : {}) : undefined

/** 概览摘要点进来时带的普通 issue 过滤条件；version 变了才套用一次 */
export interface IssuePreset {
  patch: Partial<ManagerIssueFilter>
  version: number
}

export function IssueConsole({
  manager,
  kind,
  view,
  issues,
  disabled,
  reason,
  target,
  preset,
  actionSlot = null,
  onLocated,
  onOrdinaryTotal,
  onKind,
  onOpenItem,
  onSuggestionSource,
  v2,
}: {
  manager: ManagerView
  /** 当前页签的类型（类别分段在看板上） */
  kind: ManagerIssueKind
  view: ManagerBoardTopicView & { board: NonNullable<ManagerBoardTopicView['board']> }
  issues: ManagerIssuesState
  disabled: boolean
  reason: string
  /** 编号跳转来的 issue（#n 或旧别名） */
  target: string | null
  preset: IssuePreset | null
  /** 类别分段右端留给新建按钮的位置；没有时放在筛选栏右上角 */
  actionSlot?: HTMLElement | null
  onLocated(): void
  onOrdinaryTotal?(total: number | null): void
  /** 跳到别的类型（编号跳转、新建后） */
  onKind(kind: ManagerIssueKind): void
  onOpenItem(id: string): void
  onSuggestionSource(selection: Selection, archived: boolean): void
  v2?: IssueConsoleV2 | undefined
}) {
  const t = useT()
  const embedded = v2?.embedded === true
  const scope = v2Scope(v2)
  const commands = useIssueCommands(manager, issues.discussions === true)
  const board = view.board
  const saved = remembered(manager.deviceId, manager.id)
  const [filters, setFiltersState] = useState(saved.filters)
  // 初次打开分类也保持条件引用，避免分页回包重渲染后重发首屏查询、覆盖已追加的页。
  // 记住的状态读不成分组（旧版本的零散状态组合）时回到默认分组
  const filter = useMemo(
    () =>
      normalizeIssueFilter(
        supportedManagerIssueFilter(
          (embedded ? undefined : filters[kind]) ?? issueKindFilter(kind),
          issues.discussions === true,
        ),
      ),
    [filters, kind, issues.discussions, embedded],
  )
  const [open, setOpenState] = useState<ManagerIssueId | null>(embedded ? null : saved.open)
  // 嵌在详情时默认全部展开，收起的记在这里
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set())
  const [linked, setLinked] = useState<ManagerIssueId | null>(null)
  const [following, setFollowing] = useState(false)
  const [creating, setCreating] = useState(false)
  const [full, setFullState] = useState<ManagerIssueId | null>(saved.full)
  const pane = useDiscussionPane()
  const talkId = pane?.openId?.startsWith(ISSUE_PANE_PREFIX)
    ? (pane.openId.slice(ISSUE_PANE_PREFIX.length) as ManagerIssueId)
    : null
  const setFull = (id: ManagerIssueId | null) => {
    saved.full = id
    setFullState(id)
    if (id) pane?.close()
  }
  /** 看板的滚动容器：阅读页和列表共用 */
  const scroller = () => root.current?.closest<HTMLElement>('.mg-body') ?? null
  const [error, setError] = useState('')
  const root = useRef<HTMLDivElement>(null)
  // 换页签：底部抽屉里别的类型的讨论、完整讨论页一起收起
  const shownKind = useRef(kind)
  useEffect(() => {
    if (shownKind.current === kind) return
    shownKind.current = kind
    pane?.close()
    // 编号跳转先开阅读页再切到它的类型，这时保留阅读页
    if (saved.full && issues.details[saved.full]?.kind === kind) return
    saved.full = null
    saved.scroll = null
    setFullState(null)
  }, [kind, pane, saved, issues.details])
  const setFilter = useCallback(
    (next: ManagerIssueFilter, one = kind) => {
      saved.filters = { ...saved.filters, [one]: next }
      setFiltersState(saved.filters)
      setLinked(null)
    },
    [saved, kind],
  )
  const setOpen = useCallback(
    (id: ManagerIssueId | null) => {
      if (!embedded) saved.open = id
      setOpenState(id)
    },
    [saved, embedded],
  )
  /** 打开普通 issue 的全屏阅读页；从列表进来时记下滚动位置，返回时恢复 */
  const openPage = (id: ManagerIssueId, fromList: boolean) => {
    if (!saved.full) saved.scroll = fromList ? (scroller()?.scrollTop ?? null) : null
    setFull(id)
  }
  const closePage = () => setFull(null)
  const fullIssue = full ? issues.details[full] : undefined
  useIssueSeen({ manager, issue: fullIssue, open: Boolean(fullIssue), disabled, commands })
  // 进出阅读页：进去从顶上读起；回到列表恢复原来的滚动位置
  const pageShown = Boolean(full)
  const shownPage = useRef(pageShown)
  useLayoutEffect(() => {
    if (shownPage.current === pageShown) return
    shownPage.current = pageShown
    const body = scroller()
    if (!body) return
    if (pageShown) body.scrollTop = 0
    else if (saved.scroll !== null) {
      body.scrollTop = saved.scroll
      saved.scroll = null
    }
  })
  const page = issues.pages[issuePageKey(manager.id, filter, scope)]
  const total = page?.total ?? null
  useEffect(() => {
    if (kind !== 'ordinary' || !onOrdinaryTotal) return
    onOrdinaryTotal(total)
    return () => onOrdinaryTotal(null)
  }, [total, kind, onOrdinaryTotal])
  const invoke = useCallback(
    (request: Promise<unknown>) => {
      void request.then(
        () => setError(''),
        (cause) => setError(reasonOf(cause, t)),
      )
    },
    [t],
  )
  const scopeKey = JSON.stringify(scope ?? null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: 范围按内容比较（scopeKey）
  useEffect(() => invoke(commands.list(filter, { scope })), [invoke, commands, filter, scopeKey])
  // 嵌在详情时卡片默认展开：展开的卡都要读详情（快速处理区靠它）
  const embeddedIds = embedded
    ? (page?.entries ?? [])
        .map((head) => head.id)
        .filter((id) => !folded.has(id))
        .join(',')
    : ''
  useEffect(() => {
    if (!embeddedIds) return
    for (const id of embeddedIds.split(',')) invoke(commands.read(id as ManagerIssueId))
  }, [embeddedIds, invoke, commands])
  // 在看的：当前列表页、展开的卡、阅读页、底部抽屉里的讨论、定位到的那条
  useIssueWatch(
    manager,
    [{ filter, scope }],
    [open, full, linked, talkId, ...(embeddedIds ? embeddedIds.split(',') : [])],
  )
  // 概览摘要带来的条件：在默认条件上套用，免得叠上之前选的
  // 控制台切走时不挂载：记在经理的记忆里，回来时只套用还没套用过的那次
  useEffect(() => {
    if (embedded || !preset || preset.version === saved.preset) return
    saved.preset = preset.version
    saved.full = null
    saved.scroll = null
    setFullState(null)
    const next = managerIssuePreset(preset.patch)
    setFilter(next.filter, next.kind)
    if (next.kind !== kind) onKind(next.kind)
  }, [embedded, preset, saved, setFilter, kind, onKind])
  const reading = useRef<string | null>(null)
  // 编号跳转：类型不在当前过滤里就切到那一类，展开并滚到它
  useEffect(() => {
    if (embedded || !target) return
    const id = target as ManagerIssueId
    const issue = issues.details[id]
    if (!issue) {
      // 还没读到：读一次详情，到了再定位；解析不了的编号直接放掉
      if (id && reading.current !== id) {
        reading.current = id
        invoke(
          commands.read(id).catch((error) => {
            if (reading.current === id) {
              reading.current = null
              onLocated()
            }
            throw error
          }),
        )
      }
      return
    }
    reading.current = null
    onLocated()
    if (issue.kind === 'ordinary') {
      // 普通 issue 直接进阅读页，列表的筛选不动；不是从列表进来的，返回时不恢复滚动
      if (!saved.full) saved.scroll = null
      saved.full = issue.id
      setFullState(issue.id)
      pane?.close()
      if (kind !== 'ordinary') onKind('ordinary')
      return
    }
    saved.full = null
    saved.scroll = null
    setFullState(null)
    setFilter(managerIssueLinkFilter(issue, saved.filters[issue.kind]), issue.kind)
    if (issue.kind !== kind) onKind(issue.kind)
    setLinked(issue.id)
    setFollowing(true)
    setOpen(issue.id)
  }, [
    target,
    issues,
    kind,
    onKind,
    onLocated,
    invoke,
    commands,
    setOpen,
    setFilter,
    saved,
    pane,
    embedded,
  ])
  const linkedIssue = linked ? issues.details[linked] : undefined
  // 定位之后状态还可能改变（例如报告标为已阅）；继续按真实状态显示，直到用户主动改过滤。
  useEffect(() => {
    if (!following || !linkedIssue || linkedIssue.kind !== kind) return
    const next = managerIssueLinkFilter(linkedIssue, filter)
    if (managerIssueFilterKey(next) === managerIssueFilterKey(filter)) return
    saved.filters = { ...saved.filters, [kind]: next }
    setFiltersState(saved.filters)
  }, [following, linkedIssue, kind, filter, saved])
  useLayoutEffect(() => {
    if (!linked) return
    const card = root.current?.querySelector<HTMLElement>(`[data-issue="${CSS.escape(linked)}"]`)
    card?.scrollIntoView({ block: 'nearest' })
    card?.focus({ preventScroll: true })
  }, [linked])
  const draftBoard = useMemo(
    () =>
      view.paging
        ? pagedDraftBoard(
            board,
            Object.values(view.paging.pages).flatMap((one) => one.entries),
          )
        : board,
    [board, view.paging],
  )
  // 特殊 issue 的旧对象操作（问经理）用对象自己的版本，不是 issue 的公共版本
  const postRevision = (id: ManagerIssueId) => issues.details[id]?.quick.revision
  const entries = page?.entries ?? []
  const linkedHead = linkedIssue && linkedIssue.kind === kind ? managerIssueHead(linkedIssue) : null
  const visible = linkedHead
    ? [linkedHead, ...entries.filter((head) => head.id !== linked)]
    : entries
  const groupKey = groupKeys()
  const card = (head: (typeof entries)[number]) => {
    const issue = issues.details[head.id]
    const expanded = embedded ? !folded.has(head.id) : open === head.id
    return (
      <IssueCard
        key={head.id}
        manager={manager}
        head={head}
        issue={issue}
        open={expanded}
        linked={linked === head.id}
        disabled={disabled}
        commands={commands}
        talking={talkId === head.id}
        onTalk={() =>
          talkId === head.id ? pane?.close() : pane?.open(`${ISSUE_PANE_PREFIX}${head.id}`)
        }
        marker={v2?.mark(head as ManagerIssueHead)}
        onToggle={() => {
          if (embedded) {
            const next = new Set(folded)
            if (expanded) next.add(head.id)
            else next.delete(head.id)
            setFolded(next)
            return
          }
          if (head.kind === 'ordinary') {
            openPage(head.id, true)
            invoke(commands.read(head.id, { manual: true }))
            return
          }
          if (head.id !== linked) setLinked(null)
          if (expanded) setOpen(null)
          else {
            setOpen(head.id)
            invoke(commands.read(head.id, { manual: true }))
          }
        }}
        quick={
          expanded && head.kind !== 'ordinary' && issue ? (
            <IssueQuick
              manager={manager}
              board={board}
              legacyId={issue.id}
              paged={Boolean(view.paging)}
              disabled={disabled}
              draftBoard={draftBoard}
              onSuggestionSource={onSuggestionSource}
            />
          ) : null
        }
      />
    )
  }
  const thread = (id: ManagerIssueId, mode: 'pane' | 'page') => {
    const issue = issues.details[id]
    if (!issue) return null
    return (
      <IssueThread
        key={`${id}:${mode}`}
        mode={mode}
        changes={board.changes}
        manager={manager}
        issue={issue}
        disabled={disabled}
        reason={reason}
        commands={commands}
        onOpenItem={onOpenItem}
        postRevision={postRevision(id)}
        bodyInList={
          page?.entries.some((head) => head.id === id) ||
          (linkedIssue?.id === id && linkedIssue.kind === kind)
        }
        onShowBody={() => {
          const card = root.current?.querySelector<HTMLElement>(
            `article[data-issue="${CSS.escape(id)}"]`,
          )
          if (!card) return false
          setOpen(id)
          requestAnimationFrame(() => {
            card.scrollIntoView({ block: 'nearest' })
            card.focus({ preventScroll: true })
          })
          return true
        }}
        quick={
          issue.kind !== 'ordinary' ? (
            <IssueQuick
              manager={manager}
              board={board}
              legacyId={issue.id}
              paged={Boolean(view.paging)}
              disabled={disabled}
              draftBoard={draftBoard}
              standalone
              onSuggestionSource={onSuggestionSource}
            />
          ) : null
        }
        onFull={mode === 'pane' ? () => setFull(id) : undefined}
        onBack={() => {
          closePage()
          // 特殊 issue 的完整讨论从抽屉进来：回到列表展开它
          if (issue.kind === 'ordinary') return
          setOpen(id)
          setLinked(id)
        }}
      />
    )
  }
  // 抽屉里的讨论：内容由这里用 portal 放进看板底部的分屏
  const paneContent =
    talkId && pane?.host && issues.details[talkId]
      ? createPortal(thread(talkId, 'pane'), pane.host)
      : null
  const sendBar = (
    <Decisions
      manager={manager}
      posts={board.posts ?? []}
      decisions={board.decisions}
      changes={board.changes}
      requests={board.requests ?? []}
      groups={managerBoardPages(board).decisions}
      onlyId={null}
      visible={false}
      disabled={disabled}
      target={null}
      onLocated={() => {}}
      onBusy={() => {}}
      part="send"
      draftBoard={draftBoard}
    />
  )
  const more = page?.nextCursor ? (
    <button
      type="button"
      className="btn ghost"
      data-issue-more
      onClick={() =>
        invoke(commands.list(filter, { cursor: page.nextCursor ?? '', manual: true, scope }))
      }
    >
      {t('issue.loadMore')}
    </button>
  ) : null
  if (embedded)
    return (
      <div ref={root} className="mg-stack" data-issue-console data-issue-embedded={kind}>
        {error ? (
          <p role="alert" className="err">
            {error}
          </p>
        ) : null}
        {visible.map(card)}
        {more ? <footer className="mg-issue-foot">{more}</footer> : null}
        {kind === 'decision' ? sendBar : null}
        {paneContent}
      </div>
    )
  if (full)
    return (
      <div ref={root} className="mg-stack" data-issue-console data-issue-full={full}>
        {fullIssue ? (
          thread(full, 'page')
        ) : (
          <IssuePageLoading id={full} error={error || issues.error || ''} onBack={closePage} />
        )}
      </div>
    )
  const filtered = issueActiveFilterCount(filter, kind) > 0
  const ordinary = kind === 'ordinary'
  const newButton = ordinary ? (
    <button
      type="button"
      className="btn primary mg-issue-new"
      data-act="issue-new"
      aria-expanded={creating}
      disabled={disabled}
      title={disabled ? reason : undefined}
      onClick={() => setCreating(!creating)}
    >
      <Icon name="plus" small /> {t('issue.new')}
    </button>
  ) : null
  return (
    <div ref={root} className="mg-stack" data-issue-console data-issue-kind={kind}>
      {v2?.toolbar ? (
        v2.toolbar(filter, setFilter)
      ) : (
        <IssueFilterBar
          discussions={issues.discussions === true}
          kind={kind}
          filter={filter}
          onChange={setFilter}
          action={actionSlot ? null : newButton}
        />
      )}
      {newButton && actionSlot ? createPortal(newButton, actionSlot) : null}
      {creating && ordinary ? (
        <IssueNew
          commands={commands}
          onDone={(id) => {
            setCreating(false)
            if (!id) return
            setFollowing(false)
            openPage(id as ManagerIssueId, true)
          }}
        />
      ) : null}
      {error || issues.error ? (
        <p role="alert" className="err">
          {error || issues.error}{' '}
          <button
            type="button"
            className="btn ghost"
            onClick={() => invoke(commands.list(filter, { manual: true }))}
          >
            {t('manager.paging.retry')}
          </button>
        </p>
      ) : null}
      {!page && !linkedHead ? (
        error || issues.error ? null : (
          <p className="dim">{t('manager.loading')}</p>
        )
      ) : visible.length ? (
        <>
          {v2?.grouped && !v2.issue && !linkedHead
            ? groupManagerItemsByIssue(visible as ManagerIssueHead[], v2.collapsed, v2.refs).map(
                (row) =>
                  row.kind === 'group' ? (
                    <Fragment key={groupKey(row.issue)}>{v2.groupHead?.(row)}</Fragment>
                  ) : (
                    card(row.head)
                  ),
              )
            : visible.map(card)}
          <footer className="mg-issue-foot">
            <span data-issue-total>
              {t('issue.loaded', { n: visible.length, total: page?.total ?? visible.length })}
            </span>
            {more}
          </footer>
        </>
      ) : (
        <div className="mg-issue-empty" data-issue-empty>
          <p>{t(filtered ? 'issue.empty' : ordinary ? 'issue.emptyAll' : 'issue.emptyKind')}</p>
          {filtered ? (
            <button
              type="button"
              className="btn ghost"
              data-act="issue-filter-reset"
              onClick={() => setFilter(clearIssueFilter(filter, kind))}
            >
              {t('issue.filter.reset')}
            </button>
          ) : null}
        </div>
      )}
      {sendBar}
      {paneContent}
    </div>
  )
}

/** 阅读页的详情还没读到：返回按钮和编号先出，读到后换成正文 */
function IssuePageLoading({
  id,
  error,
  onBack,
}: {
  id: ManagerIssueId
  error: string
  onBack(): void
}) {
  const t = useT()
  return (
    <section className="mg-issue-thread" data-issue-thread="page" data-issue={id}>
      <header className="mg-issue-page-head">
        <IssueBackButton onBack={onBack} />
        <h2 className="mg-paging-title">
          <b className="mono mg-issue-id">{id}</b>
        </h2>
      </header>
      {error ? (
        <p role="alert" className="err">
          {error}
        </p>
      ) : (
        <p className="dim">{t('manager.loading')}</p>
      )}
    </section>
  )
}

/** 新建普通 issue：标题必填，正文可空。草稿在内存里，收起表单不丢。 */
const newDraft = { title: '', body: '' }
function IssueNew({
  commands,
  onDone,
}: {
  commands: IssueCommands
  onDone(id: string | null): void
}) {
  const t = useT()
  const [title, setTitle] = useState(newDraft.title)
  const [body, setBody] = useState(newDraft.body)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const titleRef = useRef<HTMLInputElement>(null)
  useEffect(() => titleRef.current?.focus(), [])
  const submit = async () => {
    if (busy) return
    if (!title.trim()) {
      setError(t('issue.new.titleRequired'))
      titleRef.current?.focus()
      return
    }
    setBusy(true)
    setError('')
    try {
      const { issue } = await commands.create({ title: title.trim(), body })
      newDraft.title = ''
      newDraft.body = ''
      onDone(issue.id)
    } catch (cause) {
      setError(reasonOf(cause, t))
    } finally {
      setBusy(false)
    }
  }
  const formKeys = useBoardFormKeys(submit)
  return (
    <form className="mg-card mg-issue-form" data-issue-form {...formKeys}>
      <header className="mg-issue-form-head">
        <b className="mg-issue-form-title">{t('issue.new')}</b>
      </header>
      <input
        ref={titleRef}
        className="req-input"
        value={title}
        maxLength={200}
        placeholder={t('issue.new.title')}
        aria-label={t('issue.new.title')}
        aria-invalid={Boolean(error && !title.trim()) || undefined}
        data-issue-title
        onChange={(event) => {
          newDraft.title = event.target.value
          setTitle(event.target.value)
        }}
      />
      <textarea
        className="req-input grow-input"
        rows={4}
        value={body}
        placeholder={t('issue.new.body')}
        aria-label={t('issue.new.body')}
        data-issue-body
        onChange={(event) => {
          newDraft.body = event.target.value
          setBody(event.target.value)
        }}
      />
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mg-issue-form-acts">
        <button type="button" className="btn ghost" onClick={() => onDone(null)}>
          {t('issue.new.cancel')}
        </button>
        <button type="submit" className="btn primary" disabled={busy} data-act="issue-create">
          {t('issue.new.create')}
        </button>
      </div>
    </form>
  )
}
