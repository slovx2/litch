// 侧栏最上面的快捷区：全局置顶，和本地分组。两处都不按设备分层，对话直接平铺，每行带设备的连线色块和设备名。
// 置顶资格在各台设备上，这里只合并显示、在本机排先后；本地分组只存在这台客户端上，可以混装任何设备的会话。
// 会话行和项目那一行的画法在 Sidebar.tsx（renderSession、renderWorkspace），这里管排布、收起、拖放和占位行。
import {
  type DeviceView,
  keys,
  type LocalGroup,
  type LocalLayout,
  type MemberRef,
  type MemberTree,
  memberState,
  movePin,
  PINS_FOLD,
  type PinRef,
  pinKey,
  refKey,
  type SessionChildren,
  type SessionGroups,
  type SessionRef,
  type SessionSummary,
  type WorkspaceView,
} from '@litch/core'
import {
  type CSSProperties,
  type DragEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { Page } from '../app/App.tsx'
import { useT } from '../app/appearance.ts'
import { wireStyle } from '../app/device.ts'
import { reasonOf } from '../app/errors.ts'
import { Caret } from '../app/icons.tsx'
import { useKey, useKeys, useServices } from '../app/services.tsx'
import { showToast } from '../app/toasts.tsx'
import {
  DRAG_TYPE,
  type DragItem,
  type DragOrigin,
  draggedItem,
  dropCommands,
  endDrag,
  onDragChange,
  startDrag,
} from './drop.ts'
import { groupClosed } from './folds.ts'
import { LocalGroupDialog } from './LocalGroupDialog.tsx'
import { MoreRows } from './MoreRows.tsx'
import { MORE_ROWS, moreToReveal, pageRows } from './paging.ts'
import { RowMenu } from './RowMenu.tsx'
import { containsSession, revealRow } from './reveal.ts'
import { useSidebarReveal } from './reveal-context.ts'
import { organize, useCovers, useLocalLayout, useMergedPins, useOrganizer } from './shortcuts.ts'
import { toggleSidebarFold, useSidebarFolds } from './state.ts'
import { TallyView } from './TallyMarks.tsx'
import { tallySummaries } from './tally.ts'
import { MAX_DEPTH } from './tree.ts'

/** 快捷区里一项在本区的位置：菜单里的上移、下移用 */
export interface ShortcutPlace {
  kind: 'pin' | 'member'
  index: number
  count: number
  shift(step: -1 | 1): void
}

export interface ShortcutRowProps {
  deviceId: string
  sessionId: string
  /** 置顶区的行和设备树的行不会同时出现，算作 tree；本地分组的行另算，免得和设备目录里那一行一起高亮 */
  source: 'tree' | 'local'
  nested: boolean
  /** 位于项目快捷行内部：属于项目真子项，不重复画设备色条 */
  inWorkspace?: boolean
  kids: number
  folded: boolean
  tucked: number
  onFold(): void
  place?: ShortcutPlace | undefined
  origin: DragOrigin
}

export interface ShortcutWorkspaceProps {
  deviceId: string
  workspaceId: string
  count: number
  expanded: boolean
  onToggle(): void
  place: ShortcutPlace
  origin: DragOrigin
}

interface ShortcutsProps {
  renderSession(props: ShortcutRowProps): ReactNode
  renderWorkspace(props: ShortcutWorkspaceProps): ReactNode
  onPage(page: Page): void
}

/** 快捷区里子会话、项目收起的记录（和投影一样默认收起子会话） */
const SCOPE = ':shortcuts'
/** 每一层子会话往里缩多少（和 Sidebar.tsx 的 INDENT 一致） */
const INDENT = 18
const NO_CHILDREN: SessionChildren = {}
const NO_IDS: readonly string[] = []

const useDragging = (): DragItem | null => useSyncExternalStore(onDragChange, draggedItem)

/** 拖着的东西停在一项的下半截 */
const lowerHalf = (event: DragEvent): boolean => {
  const box = (event.currentTarget as Element).getBoundingClientRect()
  return event.clientY > box.top + box.height / 2
}

/** 拖着一项从 from 落到 target 的前面或后面：换算成“挪走之后的第几个” */
const dropIndex = (from: number, target: number, after: boolean): number => {
  const at = target + (after ? 1 : 0)
  return from >= 0 && from < at ? at - 1 : at
}

interface Over {
  zone: string
  mode: 'into' | 'before' | 'after'
}

export function Shortcuts(props: ShortcutsProps) {
  return (
    <>
      <PinsSection {...props} />
      <LocalGroupsSection {...props} />
    </>
  )
}

/** 一棵会话树：根会话和它下面的子会话（默认收起，点开才挂载后代） */
function SessionTree({
  deviceId,
  sessionId,
  depth,
  source,
  origin,
  place,
  inWorkspace = false,
  render,
  excluded,
}: {
  deviceId: string
  sessionId: string
  depth: number
  source: 'tree' | 'local'
  origin: DragOrigin
  place?: ShortcutPlace | undefined
  inWorkspace?: boolean
  render: ShortcutsProps['renderSession']
  excluded?: ReadonlySet<string> | undefined
}): ReactNode {
  const children = useKey<SessionChildren>(keys.children(deviceId)) ?? NO_CHILDREN
  const folds = useSidebarFolds(SCOPE)
  if (depth > MAX_DEPTH || excluded?.has(sessionId)) return null
  const kids =
    depth < MAX_DEPTH ? (children[sessionId] ?? NO_IDS).filter((id) => !excluded?.has(id)) : NO_IDS
  const id = `${deviceId}\n${sessionId}`
  const shut = !folds.folded.includes(id)
  const fold = () => toggleSidebarFold(SCOPE, 'folded', id)
  return (
    <div
      className="tree-node"
      data-depth={depth}
      data-device={deviceId}
      style={depth > 0 ? ({ '--indent': `${depth * INDENT}px` } as CSSProperties) : undefined}
    >
      {render({
        deviceId,
        sessionId,
        source,
        nested: depth > 0,
        inWorkspace,
        kids: kids.length,
        folded: shut,
        tucked: shut ? kids.length : 0,
        onFold: fold,
        place,
        origin,
      })}
      {!shut && kids.length > 0 ? (
        <div className="tree-kids">
          {kids.map((kid) => (
            <SessionTree
              key={kid}
              deviceId={deviceId}
              sessionId={kid}
              depth={depth + 1}
              source={source}
              origin={origin}
              inWorkspace={inWorkspace}
              render={render}
              excluded={excluded}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** 一节的标题行：小箭头和名字是收起、展开的按钮；收起时行尾汇总，行尾可放按钮。给了 drag 的整行可拖（排先后） */
function SectionHead({
  name,
  label,
  closed,
  onToggle,
  tally,
  tools,
  drop,
  drag,
}: {
  name: string
  label: string
  closed: boolean
  onToggle(): void
  tally?: ReactNode
  tools?: ReactNode
  drop?: boolean
  drag?: { onDragStart(event: DragEvent): void; onDragEnd(): void }
}) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 拖标题行排先后；键盘走行尾菜单里的上移、下移
    <div
      className="row-line projection-head sc-head"
      data-shortcut-head={name}
      data-drop={drop ? 'into' : undefined}
      draggable={drag ? true : undefined}
      onDragStart={drag?.onDragStart}
      onDragEnd={drag?.onDragEnd}
    >
      <button type="button" className="dev-row" aria-expanded={!closed} onClick={onToggle}>
        <span className={closed ? 'arr wire-sq shut' : 'arr wire-sq'}>
          <Caret />
        </span>
        <span className="name ell">{label}</span>
        <span className="grow" />
        {closed ? tally : null}
      </button>
      {tools}
    </div>
  )
}

/** 几个会话合起来的状况：收起的置顶区、本地分组行尾用 */
function RefsTally({ refs }: { refs: readonly SessionRef[] }) {
  const summaries = useKeys<SessionSummary>(
    refs.map((ref) => keys.summary(ref.deviceId, ref.sessionId)),
  )
  return <TallyView tally={tallySummaries(summaries)} />
}

/** 拖着的这样东西能不能放进置顶区：来自能整理的设备、还没置顶的会话或项目 */
const pinnable = (item: DragItem | null): item is DragItem =>
  !!item &&
  (item.kind === 'session' || item.kind === 'workspace') &&
  item.origin?.kind !== 'pins' &&
  !item.pinned &&
  item.organizable === true

/**
 * 全局置顶：所有设备置顶的会话和项目在一个区里，按本机记着的先后排，可以跨设备交错。
 * 没有置顶时整节不出；拖着能置顶的东西时露出来当落点
 */
function PinsSection({ renderSession, renderWorkspace }: ShortcutsProps) {
  const { channel, replica } = useServices()
  const t = useT()
  const organizer = useOrganizer()
  const merged = useMergedPins()
  const covers = useCovers()
  const dragging = useDragging()
  const [over, setOver] = useState<Over | null>(null)
  const { request } = useSidebarReveal()
  const root = useRef<HTMLElement>(null)
  const revealed = useRef<unknown>(null)
  const closed = organizer?.folds[PINS_FOLD] === true
  const shown = merged.shown
  const coverRefs = [...covers].flatMap(([deviceId, ids]) =>
    [...ids].map((sessionId) => ({ deviceId, sessionId })),
  )
  const explicit = new Set(
    shown.flatMap((ref) => (ref.kind === 'session' ? [`${ref.deviceId}\n${ref.sessionId}`] : [])),
  )
  useEffect(() => {
    if (!dragging) setOver(null)
  }, [dragging])
  // 外面要定位的会话画在置顶区里：展开这一节，滚到那一行
  const wanted = request && covers.get(request.deviceId)?.has(request.sessionId) ? request : null
  useEffect(() => {
    if (!wanted || revealed.current === wanted) return
    if (closed) {
      void organize(channel, { type: 'fold', key: PINS_FOLD, closed: false })
      return
    }
    const element = root.current
    const scroll = element?.closest<HTMLElement>('.sb-scroll')
    const row = element?.querySelector<HTMLElement>(
      `[data-device="${CSS.escape(wanted.deviceId)}"] > .row-line[data-session="${CSS.escape(wanted.sessionId)}"]`,
    )
    if (!row || !scroll || !row.getClientRects().length) return
    revealRow(row, scroll)
    revealed.current = wanted
  })
  if (shown.length === 0 && !pinnable(dragging)) return null
  const shift = (ref: PinRef) => (step: -1 | 1) => {
    const index = shown.findIndex((entry) => pinKey(entry) === pinKey(ref))
    reorder(ref, index + step)
  }
  const reorder = (ref: PinRef, to: number) => {
    const order = movePin(merged, ref, to)
    if (!order || !organizer) return
    void organize(channel, { type: 'pins.order', order, base: organizer.revision })
  }
  /** 拖进来置顶：按来源设备发原来的置顶命令 */
  const pin = (item: DragItem) => {
    const workspaces = replica.store.get<WorkspaceView[]>(keys.workspaces(item.deviceId)) ?? []
    const commands = dropCommands(item, { kind: 'pinned' }, item.deviceId, workspaces)
    void (async () => {
      for (const { name, params } of commands)
        await channel.command(name, { deviceId: item.deviceId, ...params } as never)
    })().catch((error: unknown) =>
      showToast({
        id: 'organize-failed',
        tone: 'err',
        lifeMs: 8000,
        text: (say) => say('session.failed', { reason: reasonOf(error, say) }),
      }),
    )
  }
  const refOf = (item: DragItem): PinRef =>
    item.kind === 'workspace'
      ? { kind: 'workspace', deviceId: item.deviceId, workspaceId: item.id }
      : { kind: 'session', deviceId: item.deviceId, sessionId: item.id }
  /** 一项上的拖放：置顶区里拖着排先后（画线）；别处拖来的放进置顶区 */
  const itemZone = (ref: PinRef, index: number) => ({
    onDragOver(event: DragEvent) {
      const item = draggedItem()
      if (!item || !event.dataTransfer.types.includes(DRAG_TYPE)) return
      if (item.origin?.kind === 'pins') {
        event.preventDefault()
        event.stopPropagation()
        const mode = lowerHalf(event) ? 'after' : 'before'
        const zone = pinKey(ref)
        if (over?.zone !== zone || over.mode !== mode) setOver({ zone, mode })
      }
    },
    onDrop(event: DragEvent) {
      const item = draggedItem()
      if (item?.origin?.kind !== 'pins') return
      event.preventDefault()
      event.stopPropagation()
      const moving = refOf(item)
      const from = shown.findIndex((entry) => pinKey(entry) === pinKey(moving))
      reorder(moving, dropIndex(from, index, lowerHalf(event)))
      setOver(null)
      endDrag()
    },
  })
  const sectionZone = {
    onDragOver(event: DragEvent) {
      const item = draggedItem()
      if (!pinnable(item) || !event.dataTransfer.types.includes(DRAG_TYPE)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      if (over?.zone !== PINS_FOLD) setOver({ zone: PINS_FOLD, mode: 'into' })
    },
    onDragLeave(event: DragEvent) {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
      setOver((was) => (was?.zone === PINS_FOLD ? null : was))
    },
    onDrop(event: DragEvent) {
      const item = draggedItem()
      if (!pinnable(item)) return
      event.preventDefault()
      setOver(null)
      endDrag()
      pin(item)
    },
  }
  return (
    <section
      ref={root}
      className="sc-group"
      data-shortcuts="pins"
      data-group=":pinned"
      {...sectionZone}
    >
      <SectionHead
        name="pins"
        label={t('sidebar.pinned')}
        closed={closed}
        onToggle={() => void organize(channel, { type: 'fold', key: PINS_FOLD, closed: !closed })}
        tally={<RefsTally refs={coverRefs} />}
        drop={over?.zone === PINS_FOLD}
      />
      {closed ? null : (
        <div className="sc-body">
          {shown.length === 0 ? (
            <div className="band-empty" data-drop="into">
              {t('sidebar.pinned.drop')}
            </div>
          ) : null}
          {shown.map((ref, index) => {
            const place: ShortcutPlace = {
              kind: 'pin',
              index,
              count: shown.length,
              shift: shift(ref),
            }
            const line = over?.zone === pinKey(ref) && over.mode !== 'into' ? over.mode : undefined
            return (
              <div key={pinKey(ref)} className="sc-item" data-drop={line} {...itemZone(ref, index)}>
                {ref.kind === 'session' ? (
                  <SessionTree
                    deviceId={ref.deviceId}
                    sessionId={ref.sessionId}
                    depth={0}
                    source="tree"
                    origin={{ kind: 'pins' }}
                    place={place}
                    render={renderSession}
                  />
                ) : (
                  <PinnedWorkspace
                    deviceId={ref.deviceId}
                    workspaceId={ref.workspaceId}
                    explicit={explicit}
                    place={place}
                    renderSession={renderSession}
                    renderWorkspace={renderWorkspace}
                  />
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

/** 置顶的项目：那一行和里面（没进设备分组、没单独置顶的）会话。项目本身是项目，不是设备 */
function PinnedWorkspace({
  origin = { kind: 'pins' },
  tree,
  deviceId,
  workspaceId,
  explicit,
  place,
  renderSession,
  renderWorkspace,
}: {
  deviceId: string
  workspaceId: string
  explicit: ReadonlySet<string>
  place: ShortcutPlace
  renderSession: ShortcutsProps['renderSession']
  renderWorkspace: ShortcutsProps['renderWorkspace']
  origin?: DragOrigin
  tree?: MemberTree | undefined
}) {
  const groups = useKey<SessionGroups>(keys.groups(deviceId))
  const children = useKey<SessionChildren>(keys.children(deviceId)) ?? NO_CHILDREN
  const folds = useSidebarFolds(SCOPE)
  const key = `${deviceId}\n${workspaceId}`
  const expanded = !groupClosed(folds, key, true)
  const { request } = useSidebarReveal()
  const revealed = useRef<unknown>(null)
  const ids = groups?.[workspaceId] ?? NO_IDS
  // 挂在别的会话下面的子会话跟着父会话画，不在项目里单独占一行
  const nested = new Set(
    ids.flatMap((id) => (children[id] ?? []).filter((kid) => ids.includes(kid))),
  )
  const top =
    tree?.roots ?? ids.filter((id) => !nested.has(id) && !explicit.has(`${deviceId}\n${id}`))
  // 和设备树的项目一样分页：点“显示更多”多出来的个数，只记在这一处、这一次打开里
  const [more, setMore] = useState(0)
  const page = pageRows(top, more)
  useEffect(() => {
    if (!request || request.deviceId !== deviceId || revealed.current === request) return
    const index = top.findIndex((id) => containsSession(children, id, request.sessionId))
    if (index < 0) return
    // 默认收起、分页都不能挡住从搜索/通知来的定位；同一请求只处理一次，之后仍尊重手动收起。
    revealed.current = request
    if (!expanded) toggleSidebarFold(SCOPE, 'closed', key, true)
    const need = moreToReveal(index)
    if (need > more) setMore(need)
  }, [request, deviceId, top, children, expanded, key, more])
  return (
    <div className="sc-ws" data-device={deviceId}>
      {renderWorkspace({
        deviceId,
        workspaceId,
        count: top.length,
        expanded,
        onToggle: () => toggleSidebarFold(SCOPE, 'closed', key, true),
        place,
        origin,
      })}
      {expanded && (page.visible.length > 0 || page.hidden > 0 || page.shrinkable) ? (
        <div className="tree-kids">
          {page.visible.map((id) => (
            <SessionTree
              key={id}
              deviceId={deviceId}
              sessionId={id}
              depth={0}
              source={origin.kind === 'group' ? 'local' : 'tree'}
              origin={origin}
              inWorkspace
              render={renderSession}
              excluded={tree?.excluded}
            />
          ))}
          <MoreRows
            page={page}
            onMore={() => setMore(more + MORE_ROWS)}
            onLess={() => setMore(0)}
          />
        </div>
      ) : null}
    </div>
  )
}

/**
 * 本地分组：只存在这台客户端上。每个组自己是侧栏最外层的一块，和“置顶”并列，没有再套一层总标题。
 * 没有组时什么都不出（新建在顶上的“+”菜单、会话菜单里），只在拖着会话时露出一块落点。
 * 组里的会话照样留在设备目录里；置顶了的不在这里画，只数一下
 */
function LocalGroupsSection({ renderSession, renderWorkspace, onPage }: ShortcutsProps) {
  const t = useT()
  const organizer = useOrganizer()
  const layout = useLocalLayout()
  const dragging = useDragging()
  const [creating, setCreating] = useState<MemberRef[] | null>(null)
  const [creatingPinned, setCreatingPinned] = useState(false)
  const [over, setOver] = useState<Over | null>(null)
  useEffect(() => {
    if (!dragging) setOver(null)
  }, [dragging])
  if (!organizer) return null
  const groups = organizer.groups
  const blocked = organizer.status !== 'ok'
  return (
    <>
      {blocked ? (
        <div className="dev-note sc-fault">
          {t(organizer.status === 'newer' ? 'fault.organizerNewer' : 'fault.organizerBlocked')}
        </div>
      ) : null}
      {groups.map((group, index) => (
        <LocalGroupBlock
          key={group.id}
          group={group}
          layout={layout}
          index={index}
          count={groups.length}
          folded={organizer.folds[group.id] === true}
          over={over}
          setOver={setOver}
          renderSession={renderSession}
          renderWorkspace={renderWorkspace}
          onPage={onPage}
        />
      ))}
      {groups.length === 0 && !blocked && isMember(dragging) ? (
        // 还没有组：拖进来就新建一个组放进去
        // biome-ignore lint/a11y/noStaticElementInteractions: 拖放的落点；键盘走会话菜单里的“新建本地分组…”
        <div
          className="band-empty sc-new"
          data-shortcuts="local-new"
          data-drop={over?.zone === ':new' ? 'into' : undefined}
          onDragOver={(event) => {
            if (!isMember(draggedItem())) return
            event.preventDefault()
            if (over?.zone !== ':new') setOver({ zone: ':new', mode: 'into' })
          }}
          onDrop={(event) => {
            const item = draggedItem()
            if (!isMember(item)) return
            event.preventDefault()
            endDrag()
            setCreating([dragRef(item)])
            setCreatingPinned(item.pinned)
          }}
        >
          {t('local.dropNew')}
        </div>
      ) : null}
      {creating ? (
        <LocalGroupDialog
          group={null}
          members={creating}
          onCreated={() => {
            if (creatingPinned)
              showToast({
                id: 'local-pinned',
                lifeMs: 5000,
                text: (say) => say('local.joinedPinned'),
              })
          }}
          onClose={() => setCreating(null)}
        />
      ) : null}
    </>
  )
}

function LocalGroupBlock({
  group,
  layout,
  index,
  count,
  folded,
  over,
  setOver,
  renderSession,
  renderWorkspace,
  onPage,
}: {
  group: LocalGroup
  layout: LocalLayout
  index: number
  count: number
  folded: boolean
  over: Over | null
  setOver(over: Over | null): void
  renderSession: ShortcutsProps['renderSession']
  renderWorkspace: ShortcutsProps['renderWorkspace']
  onPage(page: Page): void
}) {
  const { channel } = useServices()
  const t = useT()
  const organizer = useOrganizer()
  const [renaming, setRenaming] = useState(false)
  const { visible, pinned } = layout.groups.get(group.id) ?? { visible: [], pinned: 0 }
  const zone = `group:${group.id}`
  const shiftGroup = (step: -1 | 1) =>
    void organize(channel, { type: 'group.move', groupId: group.id, to: index + step })
  const actions = [
    { id: 'rename', title: t('local.rename') },
    ...(index > 0 ? [{ id: 'up', title: t('section.up') }] : []),
    ...(index < count - 1 ? [{ id: 'down', title: t('section.down') }] : []),
    {
      id: 'delete',
      title: t('local.delete'),
      confirm: {
        title: t('local.delete.title', { name: group.name }),
        note: t('local.delete.note'),
        yes: t('local.delete'),
        no: t('workspace.cancel'),
      },
    },
  ]
  /** 落在组上：会话放进来（排到最后）；拖着别的组是插到这一组前面、后面 */
  const groupZone = {
    onDragOver(event: DragEvent) {
      const item = draggedItem()
      if (!item || !event.dataTransfer.types.includes(DRAG_TYPE)) return
      if (item.kind === 'localGroup') {
        if (item.id === group.id) return
        event.preventDefault()
        const mode = lowerHalf(event) ? 'after' : 'before'
        if (over?.zone !== zone || over.mode !== mode) setOver({ zone, mode })
        return
      }
      if (!isMember(item)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      if (over?.zone !== zone || over.mode !== 'into') setOver({ zone, mode: 'into' })
    },
    onDragLeave(event: DragEvent) {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
      if (over?.zone === zone) setOver(null)
    },
    onDrop(event: DragEvent) {
      const item = draggedItem()
      if (!item) return
      if (item.kind === 'localGroup' && item.id !== group.id) {
        event.preventDefault()
        const from = organizer?.groups.findIndex((entry) => entry.id === item.id) ?? -1
        const to = dropIndex(from, index, lowerHalf(event))
        void organize(channel, { type: 'group.move', groupId: item.id, to })
      } else if (isMember(item)) {
        event.preventDefault()
        join(item)
      } else return
      setOver(null)
      endDrag()
    },
  }
  const join = (item: DragItem, to?: number) => {
    const member = dragRef(item)
    const moving = item.origin?.kind === 'group' && item.origin.groupId === group.id
    void organize(
      channel,
      moving && to !== undefined
        ? { type: 'member.move', member, to }
        : { type: 'member.add', groupId: group.id, member, ...(to === undefined ? {} : { to }) },
    ).then((done) => {
      if (done && item.pinned)
        showToast({
          id: 'local-pinned',
          lifeMs: 5000,
          text: (say) => say('local.stillPinned', { name: group.name }),
        })
    })
  }
  /** 一个成员上的拖放：插到它前面、后面 */
  const memberZone = (ref: MemberRef, at: number) => ({
    onDragOver(event: DragEvent) {
      const item = draggedItem()
      if (!isMember(item) || !event.dataTransfer.types.includes(DRAG_TYPE)) return
      event.preventDefault()
      event.stopPropagation()
      const name = `member:${group.id}:${refKey(ref)}`
      const mode = lowerHalf(event) ? 'after' : 'before'
      if (over?.zone !== name || over.mode !== mode) setOver({ zone: name, mode })
    },
    onDrop(event: DragEvent) {
      const item = draggedItem()
      if (!isMember(item)) return
      event.preventDefault()
      event.stopPropagation()
      const from = group.members.findIndex((entry) => refKey(entry) === refKey(dragRef(item)))
      join(item, dropIndex(from, at, lowerHalf(event)))
      setOver(null)
      endDrag()
    },
  })
  const line = over?.zone === zone && over.mode !== 'into' ? over.mode : undefined
  return (
    <section
      className="sc-group sc-local"
      data-shortcuts="local"
      data-local-group={group.id}
      data-drop={line}
      {...groupZone}
    >
      <SectionHead
        name={`local:${group.id}`}
        label={group.name}
        closed={folded}
        onToggle={() => void organize(channel, { type: 'fold', key: group.id, closed: !folded })}
        tally={
          <RefsTally
            refs={visible.flatMap((ref) =>
              (layout.trees.get(refKey(ref))?.roots ?? []).map((sessionId) => ({
                deviceId: ref.deviceId,
                sessionId,
              })),
            )}
          />
        }
        drop={over?.zone === zone && over.mode === 'into'}
        drag={{
          onDragStart(event) {
            event.dataTransfer.setData(DRAG_TYPE, group.id)
            event.dataTransfer.effectAllowed = 'move'
            startDrag({
              deviceId: '',
              kind: 'localGroup',
              id: group.id,
              workspaceId: null,
              pinned: false,
              sectionId: null,
            })
          },
          onDragEnd: endDrag,
        }}
        tools={
          <RowMenu
            label={t('local.menu')}
            actions={actions}
            onAction={(id) => {
              if (id === 'rename') setRenaming(true)
              else if (id === 'up' || id === 'down') shiftGroup(id === 'up' ? -1 : 1)
              else void organize(channel, { type: 'group.delete', groupId: group.id })
            }}
          />
        }
      />
      {folded ? null : (
        <div className="sc-body">
          {visible.map((ref) => {
            const at = group.members.indexOf(ref)
            const name = `member:${group.id}:${refKey(ref)}`
            const mark = over?.zone === name && over.mode !== 'into' ? over.mode : undefined
            const place: ShortcutPlace = {
              kind: 'member',
              index: visible.indexOf(ref),
              count: visible.length,
              shift: (step) => {
                const target = visible[visible.indexOf(ref) + step]
                if (!target) return
                void organize(channel, {
                  type: 'member.move',
                  member: ref,
                  to: group.members.indexOf(target),
                })
              },
            }
            return (
              <div key={refKey(ref)} className="sc-item" data-drop={mark} {...memberZone(ref, at)}>
                <MemberEntry
                  member={ref}
                  group={group}
                  place={place}
                  renderSession={renderSession}
                  renderWorkspace={renderWorkspace}
                  tree={layout.trees.get(refKey(ref))}
                  onPage={onPage}
                />
              </div>
            )
          })}
          {pinned > 0 ? (
            <div className="sc-note dim">{t('local.pinnedMore', { count: pinned })}</div>
          ) : null}
          {group.members.length === 0 ? <div className="band-empty">{t('local.empty')}</div> : null}
        </div>
      )}
      {renaming ? <LocalGroupDialog group={group} onClose={() => setRenaming(false)} /> : null}
    </section>
  )
}

/** 本地分组里的一个成员：能画的画成会话行，画不了的（未加载、已删除、设备没了、已归档）是一行占位，可以移出 */
function SessionMemberEntry({
  member,
  group,
  place,
  renderSession,
  tree,
  onPage,
}: {
  member: Extract<MemberRef, { kind: 'session' }>
  group: LocalGroup
  place: ShortcutPlace
  renderSession: ShortcutsProps['renderSession']
  tree?: MemberTree | undefined
  onPage(page: Page): void
}) {
  const { channel } = useServices()
  const t = useT()
  const device = useKey<DeviceView>(keys.device(member.deviceId))
  const summary = useKey<SessionSummary>(keys.summary(member.deviceId, member.sessionId))
  const archived = useKey<SessionSummary[] | null>(keys.archived(member.deviceId)) ?? null
  const state = memberState(member, {
    device,
    listed: summary !== undefined,
    covered: false,
    archived: archived?.map((entry) => entry.id) ?? null,
  })
  if (state === 'ok')
    return (
      <SessionTree
        deviceId={member.deviceId}
        sessionId={member.sessionId}
        depth={0}
        source="local"
        origin={{ kind: 'group', groupId: group.id }}
        place={place}
        render={renderSession}
        excluded={tree?.excluded}
      />
    )
  const title = archived?.find((entry) => entry.id === member.sessionId)?.title
  const said = t(`local.member.${state}` as 'local.member.unloaded')
  const name = device ? t.text(device.name) : member.deviceId
  const remove = () => void organize(channel, { type: 'member.remove', member })
  return (
    <div
      className="row-line sc-ghost"
      data-session={member.sessionId}
      data-device={member.deviceId}
      data-member-state={state}
      style={wireStyle(device?.wire)}
    >
      <button
        type="button"
        className="ss-row"
        disabled={state !== 'archived'}
        onClick={() => onPage('archived')}
      >
        <i className={device ? 'dev-tick off' : 'dev-tick none'} aria-hidden="true" />
        <i className="st" aria-hidden="true" />
        <span className="title ell grow">{title ? t.text(title) : said}</span>
        {title ? <span className="pill mute">{said}</span> : null}
        <span className="projection-device ell dim">{name}</span>
      </button>
      <RowMenu
        label={t('session.menu')}
        actions={[
          { id: 'leave', title: t('local.leave', { name: group.name }) },
          ...(place.index > 0 ? [{ id: 'up', title: t('section.up') }] : []),
          ...(place.index < place.count - 1 ? [{ id: 'down', title: t('section.down') }] : []),
        ]}
        onAction={(id) => {
          if (id === 'leave') remove()
          else place.shift(id === 'up' ? -1 : 1)
        }}
      />
    </div>
  )
}

/** 本机整理不依赖设备能力，离线项目也能拖入。 */
const isMember = (item: DragItem | null): item is DragItem =>
  item?.kind === 'session' || item?.kind === 'workspace'
const dragRef = (item: DragItem): MemberRef =>
  item.kind === 'workspace'
    ? { kind: 'workspace', deviceId: item.deviceId, workspaceId: item.id }
    : { kind: 'session', deviceId: item.deviceId, sessionId: item.id }

function MemberEntry(props: {
  member: MemberRef
  group: LocalGroup
  place: ShortcutPlace
  tree?: MemberTree | undefined
  renderSession: ShortcutsProps['renderSession']
  renderWorkspace: ShortcutsProps['renderWorkspace']
  onPage(page: Page): void
}) {
  return props.member.kind === 'workspace' ? (
    <WorkspaceMemberEntry {...props} member={props.member} />
  ) : (
    <SessionMemberEntry {...props} member={props.member} />
  )
}

function WorkspaceMemberEntry({
  member,
  group,
  place,
  tree,
  renderSession,
  renderWorkspace,
}: {
  member: Extract<MemberRef, { kind: 'workspace' }>
  group: LocalGroup
  place: ShortcutPlace
  tree?: MemberTree | undefined
  renderSession: ShortcutsProps['renderSession']
  renderWorkspace: ShortcutsProps['renderWorkspace']
}) {
  const { channel } = useServices()
  const t = useT()
  const device = useKey<DeviceView>(keys.device(member.deviceId))
  const workspace = useKey<WorkspaceView[]>(keys.workspaces(member.deviceId))?.find(
    (entry) => entry.id === member.workspaceId,
  )
  if (device && workspace)
    return (
      <PinnedWorkspace
        deviceId={member.deviceId}
        workspaceId={member.workspaceId}
        explicit={new Set()}
        origin={{ kind: 'group', groupId: group.id }}
        place={place}
        tree={tree}
        renderSession={renderSession}
        renderWorkspace={renderWorkspace}
      />
    )
  return (
    <div
      className="row-line sc-ghost"
      data-workspace={member.workspaceId}
      data-device={member.deviceId}
      style={wireStyle(device?.wire)}
    >
      <span className="ss-row">
        <i className="dev-tick off" aria-hidden="true" />
        <i className="st" aria-hidden="true" />
        <span className="title ell grow">
          {t(!device ? 'local.member.unconfigured' : 'local.workspace.missing')}
        </span>
      </span>
      <RowMenu
        label={t('workspace.menu')}
        actions={[
          { id: 'leave', title: t('local.leave', { name: group.name }) },
          ...(place.index > 0 ? [{ id: 'up', title: t('section.up') }] : []),
          ...(place.index < place.count - 1 ? [{ id: 'down', title: t('section.down') }] : []),
        ]}
        onAction={(id) => {
          if (id === 'leave') void organize(channel, { type: 'member.remove', member })
          else place.shift(id === 'up' ? -1 : 1)
        }}
      />
    </div>
  )
}
