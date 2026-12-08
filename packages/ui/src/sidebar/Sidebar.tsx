import {
  type DeviceView,
  groupOfSection,
  keys,
  LOOSE,
  mentionTitle,
  PINNED,
  pathTwin,
  type SectionView,
  type SessionChildren,
  type SessionGroups,
  type SessionHarnesses,
  type SessionSummary,
  type SessionTaskMark,
  type SidebarProjections,
  type WorkspaceView,
} from '@litch/core'
import {
  type CSSProperties,
  type DragEvent,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { ManagerView } from '../../../core/src/model-manager.mts'
import { agyAccountOf } from '../../../protocol/src/agy-accounts.mjs'
import type { Draft, Page, Selection } from '../app/App.tsx'
import { requestDevice, requestManagers, requestTasks } from '../app/actions.ts'
import { useT } from '../app/appearance.ts'
import { useNow } from '../app/clock.ts'
import {
  abilitiesForSession,
  badgeOf,
  downHarness,
  downText,
  nameOf,
  wireStyle,
} from '../app/device.ts'
import { reasonOf } from '../app/errors.ts'
import { ago, stampFull } from '../app/format.ts'
import { useHoverCard } from '../app/HoverCard.tsx'
import { Back, Caret, Forward, Icon, Notice, Plus } from '../app/icons.tsx'
import { markReadScope, unreadInScope } from '../app/read.ts'
import { useKey, useKeys, useServices } from '../app/services.tsx'
import { showToast } from '../app/toasts.tsx'
import { mentionInComposer } from '../composer/drafts.ts'
import type { PlaceWish } from '../composer/new-place.ts'
import { AgyHandoverDialog } from '../devices/hconfig/AgyHandoverDialog.tsx'
import { PairDialog } from '../devices/PairDialog.tsx'
import { useRestart } from '../devices/RestartService.tsx'
import { restartItemOf, restarting, serviceFlagOf } from '../devices/service.ts'
import { FailureNote, shownState, useReconnect } from '../devices/status.tsx'
import { ManagerSidebar } from '../manager/ManagerSidebar.tsx'
import { TitleSearchButton } from '../search/FindButton.tsx'
import { useBrowserWants } from '../side/browser/store.ts'
import { SpawnDialog } from '../tree/SpawnDialog.tsx'
import { offerUndo } from './archive-undo.ts'
import { CreateMenu } from './CreateMenu.tsx'
import { cwdMark } from './cwd.ts'
import {
  type Band,
  bandsAfter,
  DRAG_TYPE,
  type DragItem,
  type DragOrigin,
  type DropTarget,
  draggedItem,
  dropCommands,
  endDrag,
  onDragChange,
  orderBands,
  slotOf,
  startDrag,
} from './drop.ts'
import { dropNativeChildren, keepSessions, keptAnyway, workspaceShown } from './filter.ts'
import { foldsKeep, foldsSettled, groupClosed } from './folds.ts'
import { HarnessFilter } from './HarnessFilter.tsx'
import { DeviceInfo, SessionInfo, WorkspaceInfo } from './InfoCards.tsx'
import { LocalGroupDialog } from './LocalGroupDialog.tsx'
import { MoreRows } from './MoreRows.tsx'
import { type ProjectedBlock, ProjectionGroups } from './ProjectionGroups.tsx'
import { FIRST_ROWS, MORE_ROWS, moreToReveal, pageRows } from './paging.ts'
import { type RowAction, RowMenu, type RowMenuHandle } from './RowMenu.tsx'
import { revealPath, revealRow } from './reveal.ts'
import { SidebarReveal, useSidebarReveal } from './reveal-context.ts'
import { SectionDialog } from './SectionDialog.tsx'
import {
  type ShortcutPlace,
  type ShortcutRowProps,
  Shortcuts,
  type ShortcutWorkspaceProps,
} from './Shortcuts.tsx'
import { SidebarFoot } from './SidebarFoot.tsx'
import { SidebarFrame } from './SidebarFrame.tsx'
import { SidebarMore } from './SidebarMore.tsx'
import {
  clickedRow,
  navigateRows,
  type RowSource,
  reconcileProjection,
  rowMemory,
  sameSession,
} from './selection.ts'
import { sessionMark } from './session-mark.ts'
import { groupOfMember, organize, useOrganizer } from './shortcuts.ts'
import {
  pruneSidebarFolds,
  setSidebarBands,
  setSidebarHarnesses,
  toggleSidebarFold,
  useSidebarAutoLocate,
  useSidebarBands,
  useSidebarFolds,
  useSidebarHarnesses,
  useSidebarNativeChildren,
  useSidebarOpen,
  useSidebarShowActive,
} from './state.ts'
import { TallyMarks, TreeUnreadContext } from './TallyMarks.tsx'
import { TreeSum } from './TreeSum.tsx'
import { kidsShown, MAX_DEPTH, nestedUnder, treeUnread, withAncestors } from './tree.ts'
import { WorkspaceActions } from './WorkspaceActions.tsx'
import { WorkspaceDialog } from './WorkspaceDialog.tsx'

const NO_WORKSPACES: readonly WorkspaceView[] = []
const NO_SECTIONS: readonly SectionView[] = []
/** 菜单里“移到组”那一屏最后的“新建组…” */
const NEW_SECTION = ':new'
/**
 * 内置的“项目”组的键：不在置顶、用户组里的工作区都排在这里面。只是界面上的一组，设备上没有它，
 * 不能删、不能改名。和 SessionGroups 的键（''、':pinned'、':section:…'、工作区标识）不会撞上
 */
const PROJECTS = ':projects'

/** 现在正在拖的东西。拖起来、放下时叫醒订阅的组件 */
const useDragging = (): DragItem | null => useSyncExternalStore(onDragChange, draggedItem)

/** 拖起来：记下拖的是什么。dataTransfer 上只放个记号，好认出是侧栏里拖出来的 */
function beginDrag(event: DragEvent, item: DragItem) {
  event.dataTransfer.setData(DRAG_TYPE, item.id)
  event.dataTransfer.effectAllowed = 'move'
  startDrag(item)
}

interface RowProps {
  deviceId: string
  sessionId: string
  source?: RowSource
  projectedUnread?: boolean | undefined
  /** 这一行是经理会话（“未读 / 最近”里的经理主项）：记号列多一个经理框，和侧栏经理一节同一画法 */
  manager?: boolean
  onSelect(selection: Selection): void
  /** 挂在父会话下面的子会话：行上显示状态点、名字与 harness，别的在信息卡里 */
  nested?: boolean
  /** 下面挂着几个子会话。有的话行首左边一个收起、展开的小箭头 */
  kids?: number
  folded?: boolean
  onFold?(): void
  projectionTime?: { kind: 'recent' | 'unread'; at: number } | undefined
  deviceLabel?: string | undefined
  /** 快捷区（置顶、本地分组）的行：行首一个设备连线色块，设备名在悬停与读屏中保留 */
  tick?: boolean
  /** 快捷区里的位置：菜单里多上移、下移 */
  place?: ShortcutPlace | undefined
  /** 从快捷区拖出来的：放到哪由来源决定（drop.ts 的 DragOrigin） */
  dragOrigin?: DragOrigin | undefined
}

/** 一行会话。只订阅这一个会话的摘要：别的会话变了，这一行不重画 */
const SessionRow = memo(function SessionRow({
  deviceId,
  sessionId,
  source = 'tree',
  projectedUnread,
  manager = false,
  onSelect,
  nested = false,
  kids = 0,
  folded = false,
  onFold,
  projectionTime,
  deviceLabel,
  tick = false,
  place,
  dragOrigin,
}: RowProps) {
  const { channel, replica } = useServices()
  const { fromTree, selected: selectedRow } = useSidebarReveal()
  const selected =
    selectedRow?.source === source && sameSession(selectedRow, { deviceId, sessionId })
  const summary = useKey<SessionSummary>(keys.summary(deviceId, sessionId))
  const catalogUnread = useKey<string[]>(keys.catalogUnread(deviceId)) ?? NO_IDS
  const descendants = useKey<SessionChildren>(keys.children(deviceId)) ?? NO_CHILDREN
  const device = useKey<DeviceView>(keys.device(deviceId))
  const workspaces = useKey<WorkspaceView[]>(keys.workspaces(deviceId)) ?? NO_WORKSPACES
  const sections = useKey<SectionView[]>(keys.sections(deviceId)) ?? NO_SECTIONS
  const schedulable = useKey<boolean | null>(keys.tasksAvailable(deviceId)) === true
  const organizer = useOrganizer()
  const t = useT()
  const now = useNow()
  // 行上只有标题、徽标、时间；在哪个工作区、哪个目录、是不是置顶了这些在信息卡里
  const info = useHoverCard(() =>
    summary && device ? (
      <SessionInfo
        summary={summary}
        device={device}
        workspace={workspaces.find((entry) => entry.id === summary.workspaceId)}
      />
    ) : null,
  )
  /** 正在改名时输入框里的字。null：没在改 */
  const [naming, setNaming] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  /** 开着“派一个子会话”的对话框 */
  const [spawning, setSpawning] = useState(false)
  const [handover, setHandover] = useState(false)
  /** 开着“新建组”的对话框：建好之后把这个会话放进去 */
  const [grouping, setGrouping] = useState(false)
  /** 开着“新建本地分组”的对话框：建好时这个会话已经在里面 */
  const [localGrouping, setLocalGrouping] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const menu = useRef<RowMenuHandle>(null)
  /** 这一次改名已经有了结果（提交或者放弃）。输入框消失时还会再报一次失焦，不能当成又提交一次 */
  const settled = useRef(true)
  const editing = naming !== null
  // 输入框一出现就全选，直接打字就是换一个名字
  useEffect(() => {
    if (!editing) return
    field.current?.focus()
    field.current?.select()
  }, [editing])
  if (!summary) return null

  const failed = (error: unknown) => setFailure(t('session.failed', { reason: reasonOf(error, t) }))
  /** 置顶、放进一个组，或者从置顶、从它所在的组里拿出来 */
  const placeAt = (to: 'pinned' | { sectionId: string } | null) => {
    setFailure(null)
    const unpinning = summary.pinned && to !== 'pinned'
    channel.command('session.place', { deviceId, sessionId, place: to }).then(() => {
      // 这一端取消置顶成功：本机记着的位置清掉，再置顶时接在最后
      if (unpinning)
        void organize(channel, {
          type: 'pins.drop',
          ref: { kind: 'session', deviceId, sessionId },
        })
    }, failed)
  }
  const move = (workspaceId: string) => {
    setFailure(null)
    channel.command('session.move', { deviceId, sessionId, workspaceId }).catch(failed)
  }
  const run = (command: 'session.archive' | 'session.delete') => {
    setFailure(null)
    channel.command(command, { deviceId, sessionId }).then(() => {
      // 归档可以撤销：出一条提示，点一下就恢复（这一行这时已经不在了）
      if (command !== 'session.archive') return
      const shelved = { deviceId, sessionId, title: summary.title, reselect: selected }
      offerUndo(shelved, { channel, store: replica.store, select: onSelect })
    }, failed)
  }
  const rename = (commit: boolean) => {
    if (settled.current) return
    settled.current = true
    const title = (naming ?? '').trim()
    setNaming(null)
    if (!commit || !title || title === t.text(summary.title)) return
    setFailure(null)
    channel.command('session.rename', { deviceId, sessionId, title }).catch(failed)
  }
  if (naming !== null) {
    return (
      <div className={`ss-row${selected ? ' sel' : ''} editing`}>
        <input
          ref={field}
          className="ss-name"
          value={naming}
          aria-label={t('session.nameLabel')}
          onChange={(event) => setNaming(event.target.value)}
          onBlur={() => rename(true)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter') rename(true)
            else if (event.key === 'Escape') rename(false)
          }}
        />
      </div>
    )
  }
  // 回合停了、后台任务还在跑：慢呼吸的空心记号，和前台在跑的转圈分开
  const unread = projectedUnread ?? summary.unread
  const mark = sessionMark(unread === summary.unread ? summary : { ...summary, unread })
  // 工作目录不是它所在工作区的根（在子目录里开的，或者从别处挪进来的）：标题后面一个小记号。
  // 行上只有记号；是哪个目录在记号的提示和信息卡里
  const home = workspaces.find((entry) => entry.id === summary.workspaceId)
  const apart = cwdMark(summary.cwd, home?.roots, pathTwin(device?.os))
  const apartSaid = apart
    ? t(apart.kind === 'sub' ? 'session.cwd.sub' : 'session.cwd.away', { path: summary.cwd })
    : undefined
  // 在设备层建的工作树里：目录本来就不在工作区的根里，记号换成工作树的，提示里写分支
  const tree = summary.worktree
  const treeSaid = tree
    ? t(tree.state === 'removed' ? 'session.worktree.removed' : 'session.worktree', {
        branch: tree.branch,
      })
    : undefined
  // 所属的 harness 现在用不了：这一行是上次留下的。行上不加字，徽标换个画法，为什么用不了在提示和设备信息卡里
  const down = downHarness(device, summary.harness)
  // 带设备色块的行（快捷区、最近、未读）里设备离线
  const offline = tick && device?.connection !== 'online'
  const classes = ['ss-row', selected ? 'sel' : '', unread ? 'is-unread' : '', down ? 'down' : '']
  // 改名、归档、删除、换工作区都要够得着它所属的 harness：设备没连着、或者那个 harness 用不了，都不出。
  // 它声明了自己不会的那几样也不出（没有声明的照旧都出）
  const online = device?.connection === 'online' && !down
  const can = abilitiesForSession(device, summary)
  // 置顶是设备上的记录，不用经过 harness：它用不了的时候也能做
  const organizable = device?.organizable === true
  const elsewhere = workspaces.filter((entry) => entry.id !== summary.workspaceId)
  const actions: RowAction[] = []
  if (unreadInScope(catalogUnread, descendants, sessionId).length)
    actions.push({ id: 'markRead', title: t('session.markRead') })
  if (summary.lineage && device?.reportControl)
    actions.push({
      id: 'report',
      title: t(summary.lineage.reportParent === false ? 'tree.report.resume' : 'tree.report.stop'),
      ...(device.connection === 'online' ? {} : { disabled: t('tree.report.offline') }),
    })
  if (organizable) {
    if (summary.pinned) actions.push({ id: 'unpin', title: t('session.unpin') })
    else {
      if (summary.section)
        actions.push({
          id: 'unsection',
          title: t('session.unsection', { name: summary.section.name }),
        })
      actions.push({ id: 'pin', title: t('session.pin') })
    }
    // 移到组：别的组，最后一项是新建一个
    actions.push({
      id: 'group',
      title: t('section.move'),
      choices: {
        title: t('section.move.title'),
        back: t('session.move.back'),
        options: [
          ...sections
            .filter((entry) => entry.id !== summary.section?.id || summary.pinned)
            .map((entry) => ({ id: entry.id, title: entry.name })),
          { id: NEW_SECTION, title: t('section.add') },
        ],
      },
    })
    if (online && elsewhere.length > 0)
      actions.push({
        id: 'move',
        title: t('session.move'),
        choices: {
          title: t('session.move.title'),
          back: t('session.move.back'),
          options: elsewhere.map((entry) => ({
            id: entry.id,
            title: entry.name,
            wire: entry.color,
          })),
        },
      })
  }
  // 本地分组：只记在这台客户端上，设备没连着也能做。已在某个组里的多一项移出
  if (organizer?.status === 'ok') {
    const home = groupOfMember(organizer, { kind: 'session', deviceId, sessionId })
    actions.push({
      id: 'local',
      title: t('local.join'),
      choices: {
        title: t('local.join.title'),
        back: t('session.move.back'),
        options: [
          ...organizer.groups
            .filter((entry) => entry.id !== home?.id)
            .map((entry) => ({ id: entry.id, title: entry.name })),
          { id: NEW_SECTION, title: t('local.join.new') },
        ],
      },
    })
    if (home) actions.push({ id: 'unlocal', title: t('local.leave', { name: home.name }) })
  }
  // 快捷区里的先后（置顶区、本地分组）：键盘和菜单排序
  if (place && place.index > 0) actions.push({ id: 'up', title: t('section.up') })
  if (place && place.index < place.count - 1) actions.push({ id: 'down', title: t('section.down') })
  // 在眼前的输入框里引用这个会话（写成 @[标题]）：只引用得了同一台设备上的别的会话，输入区自己判断。
  // 它的 harness 用不了时不出：模型读不到它，替它附摘录也取不到
  if (online) actions.push({ id: 'quote', title: t('session.quote') })
  // 为这个会话建定时任务：到点在这个会话里接着发。设备的服务要支持定时任务
  if (online && schedulable) actions.push({ id: 'schedule', title: t('tasks.forSession') })
  // 会话树是设备层的事：设备连着、声明了就能脱离，不用经过它所属的 harness；
  // 派子会话要读父会话（带上下文时还要分叉它），它的 harness 得可用
  if (device?.connection === 'online' && device.sessionTree) {
    if (online) actions.push({ id: 'spawn', title: t('tree.spawnMenu') })
    if (online && !manager && agyAccountOf(sessionId) && summary.status !== 'running')
      actions.push({ id: 'agy-handover', title: t('agy.handover') })
    if (summary.lineage)
      actions.push({
        id: 'detach',
        title: t('tree.detach'),
        confirm: {
          title: t('tree.detach.title'),
          note: t('tree.detach.note'),
          yes: t('tree.detach.yes'),
          no: t('tree.dialog.cancel'),
        },
      })
  }
  // 删掉这个会话的工作树目录（会话留着）：改动存成快照，下次打开会话时建回。会话在跑时不给删
  if (online && tree && tree.state !== 'removed' && summary.status !== 'running')
    actions.push({
      id: 'worktree-remove',
      title: t('session.worktree.remove'),
      confirm: {
        title: t('session.worktree.remove.title'),
        note: t('session.worktree.remove.note', { branch: tree.branch }),
        yes: t('worktree.remove'),
        no: t('permission.confirm.no'),
      },
    })
  if (online) {
    if (can?.rename !== false) actions.push({ id: 'rename', title: t('session.rename') })
    if (can?.archive !== false) actions.push({ id: 'archive', title: t('session.archive') })
    if (can?.remove !== false)
      actions.push({
        id: 'delete',
        title: t('session.delete'),
        confirm: {
          title: t('session.delete.title'),
          // 会话是工作树的主人：目录一起删，改动不留快照（还有别的会话在用时设备会转给它，不删）
          note:
            tree && tree.state !== 'removed'
              ? t('session.delete.worktree', { branch: tree.branch })
              : t('session.delete.note'),
          yes: t('session.delete'),
          no: t('permission.confirm.no'),
        },
      })
  }
  const act = (id: string, choice?: string) => {
    if (id === 'markRead') {
      void markReadScope(channel, replica.store, deviceId, sessionId).catch(failed)
    } else if (id === 'rename') {
      settled.current = false
      setNaming(t.text(summary.title))
    } else if (id === 'quote') {
      const title = mentionTitle(t.text(summary.title)) || sessionId.slice(0, 8)
      if (!mentionInComposer({ kind: 'session', deviceId, threadId: sessionId, title })) {
        showToast({ id: 'session-quote', lifeMs: 4000, text: (say) => say('session.quote.none') })
      }
    } else if (id === 'schedule') requestTasks({ view: 'new', deviceId, threadId: sessionId })
    else if (id === 'spawn') setSpawning(true)
    else if (id === 'agy-handover') setHandover(true)
    else if (id === 'report') {
      setFailure(null)
      channel
        .command('session.report.set', {
          deviceId,
          sessionId,
          reportParent: summary.lineage?.reportParent === false,
        })
        .catch(failed)
    } else if (id === 'detach') {
      setFailure(null)
      channel.command('session.detach', { deviceId, sessionId }).catch(failed)
    } else if (id === 'pin') placeAt('pinned')
    else if (id === 'unpin' || id === 'unsection') placeAt(null)
    else if (id === 'up' || id === 'down') place?.shift(id === 'up' ? -1 : 1)
    else if (id === 'local') {
      if (choice === NEW_SECTION) setLocalGrouping(true)
      else if (choice) {
        const name = organizer?.groups.find((entry) => entry.id === choice)?.name ?? ''
        void organize(channel, {
          type: 'member.add',
          groupId: choice,
          member: { kind: 'session', deviceId, sessionId },
        }).then((done) => {
          if (done && summary.pinned)
            showToast({
              id: 'local-pinned',
              lifeMs: 5000,
              text: (say) => say('local.stillPinned', { name }),
            })
        })
      }
    } else if (id === 'unlocal')
      void organize(channel, {
        type: 'member.remove',
        member: { kind: 'session', deviceId, sessionId },
      })
    else if (id === 'group') {
      if (choice === NEW_SECTION) setGrouping(true)
      else if (choice) placeAt({ sectionId: choice })
    } else if (id === 'move') {
      if (choice) move(choice)
    } else if (id === 'worktree-remove') {
      if (!tree) return
      setFailure(null)
      channel.command('worktree.remove', { deviceId, id: tree.id }).catch(failed)
    } else run(id === 'archive' ? 'session.archive' : 'session.delete')
  }
  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 右键出的菜单和行尾“更多”按钮是同一份，键盘走那个按钮 */}
      <div
        className="row-line"
        data-session={sessionId}
        data-parent={
          nested ? (summary.lineage?.parentId ?? summary.nativeLineage?.parentId ?? '') : undefined
        }
        // 都能拖进本地分组；能整理的设备上还能拖进置顶、设备分组，或者拖回自己的项目（落点自己判断）
        draggable
        onDragStart={(event) =>
          beginDrag(event, {
            deviceId,
            kind: 'session',
            id: sessionId,
            workspaceId: summary.workspaceId,
            pinned: summary.pinned,
            sectionId: summary.pinned ? null : (summary.section?.id ?? null),
            organizable,
            ...(dragOrigin ? { origin: dragOrigin } : {}),
          })
        }
        onDragEnd={endDrag}
        {...info.area}
        onContextMenu={(event) => {
          // 一件能做的事都没有（没连着）就不出菜单；在已经弹出来的菜单里点右键也不管
          if (actions.length === 0 || (event.target as Element).closest('.pick-pop')) return
          event.preventDefault()
          const box = event.currentTarget.getBoundingClientRect()
          // 用键盘叫出来的没有鼠标位置：弹在这一行下面
          const keyed = event.clientX === 0 && event.clientY === 0
          menu.current?.openAt(
            keyed ? box.left + 24 : event.clientX,
            keyed ? box.bottom : event.clientY,
          )
        }}
      >
        <button
          type="button"
          className={classes.filter(Boolean).join(' ')}
          aria-current={selected ? 'true' : undefined}
          aria-description={
            deviceLabel
              ? offline
                ? `${deviceLabel} · ${t('sidebar.offline')}`
                : deviceLabel
              : undefined
          }
          onClick={() => {
            const next = { deviceId, sessionId }
            fromTree(next, source)
            onSelect(next)
          }}
          {...info.anchor}
          onBlur={(event) => {
            delete event.currentTarget.dataset.sidebarKeyboard
            info.anchor.onBlur()
          }}
          onPointerDown={(event) => {
            delete event.currentTarget.dataset.sidebarKeyboard
          }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
              info.anchor.onKeyDown(event)
              return
            }
            event.preventDefault()
            const rows = [
              ...(event.currentTarget
                .closest('.sb-scroll')
                ?.querySelectorAll<HTMLButtonElement>('.ss-row:not(.editing)') ?? []),
            ].filter((row) => row.getClientRects().length > 0)
            const index = rows.findIndex((row) => row.getAttribute('aria-current') === 'true')
            const start = index < 0 ? rows.indexOf(event.currentTarget) : index
            const next = rows[start + (event.key === 'ArrowDown' ? 1 : -1)]
            if (next) {
              next.dataset.sidebarKeyboard = ''
              next.focus()
              next.click()
            }
          }}
        >
          {tick ? (
            <i
              className={device?.connection === 'online' ? 'dev-tick' : 'dev-tick off'}
              style={wireStyle(device?.wire)}
              title={
                device
                  ? `${t.text(device.name)}${offline ? ` · ${t('sidebar.offline')}` : ''}`
                  : deviceId
              }
              aria-hidden="true"
            />
          ) : null}
          <i
            className={['st', mark, manager ? 'mgr' : ''].filter(Boolean).join(' ')}
            {...(mark === 'bg'
              ? {
                  title: t('background.sidebar', { count: summary.background?.running ?? 0 }),
                  'data-background': summary.background?.running,
                }
              : {})}
            // 经理框读屏念“经理”，悬停也写（有后台任务时提示仍是后台任务那一句）
            {...(manager
              ? {
                  role: 'img',
                  'aria-label': t('manager.manager'),
                  title: mark === 'bg' ? undefined : t('manager.manager'),
                }
              : {})}
          />
          <span className="title ell grow">{t.text(summary.title)}</span>
          {summary.lineage && !summary.lineage.reportParent ? (
            <span className="pill mute" data-report="off">
              {t('tree.report.stopped')}
            </span>
          ) : null}
          {nested ? null : tree ? (
            <span
              className="cwd-mark"
              role="img"
              data-cwd="worktree"
              data-state={tree.state}
              title={treeSaid}
              aria-label={treeSaid}
            >
              <Icon name="branch" />
            </span>
          ) : apart ? (
            <span
              className="cwd-mark"
              role="img"
              data-cwd={apart.kind}
              title={apartSaid}
              aria-label={apartSaid}
            >
              <Icon name="folder" />
            </span>
          ) : null}
          {summary.task ? <span className="task-mark-slot" aria-hidden="true" /> : null}
          {summary.machineApproval ? (
            <span className="pill wait" data-machine-approval>
              {t('sidebar.waitApproval')}
            </span>
          ) : null}
          <span
            className={down ? 'chip off' : 'chip'}
            title={down ? downText(down, 'chip', t) : nameOf(device, summary.harness, t)}
          >
            {badgeOf(device, summary.harness)}
          </span>
          {nested ? null : (
            <>
              <BrowserWants deviceId={deviceId} sessionId={sessionId} />

              {summary.status === 'waiting' ? (
                <span className="pill wait">
                  {t(
                    summary.waitingFor === 'answer' ? 'sidebar.waitAnswer' : 'sidebar.waitApproval',
                  )}
                </span>
              ) : (
                <span
                  className="time"
                  title={
                    projectionTime
                      ? t(`sidebar.projection.${projectionTime.kind}Time`, {
                          time: stampFull(projectionTime.at, t.lang),
                        })
                      : undefined
                  }
                >
                  {ago(projectionTime?.at ?? summary.updatedAt, now, t)}
                </span>
              )}
            </>
          )}
        </button>
        {summary.task ? <TaskMark deviceId={deviceId} mark={summary.task} /> : null}
        {kids > 0 && onFold ? (
          <button
            type="button"
            className="tree-fold"
            aria-expanded={!folded}
            title={folded ? t('tree.unfold', { n: kids }) : t('tree.fold')}
            aria-label={folded ? t('tree.unfold', { n: kids }) : t('tree.fold')}
            onClick={onFold}
          >
            <Caret />
          </button>
        ) : null}
        {actions.length > 0 ? (
          <RowMenu handle={menu} label={t('session.menu')} actions={actions} onAction={act} />
        ) : null}
        {info.card}
      </div>
      {failure ? <div className="row-err">{failure}</div> : null}
      {grouping ? (
        <SectionDialog
          deviceId={deviceId}
          section={null}
          onCreated={(sectionId) => placeAt({ sectionId })}
          onClose={() => setGrouping(false)}
        />
      ) : null}
      {localGrouping ? (
        <LocalGroupDialog
          group={null}
          members={[{ kind: 'session', deviceId, sessionId }]}
          onCreated={() => {
            if (summary.pinned)
              showToast({
                id: 'local-pinned',
                lifeMs: 5000,
                text: (say) => say('local.joinedPinned'),
              })
          }}
          onClose={() => setLocalGrouping(false)}
        />
      ) : null}
      {handover ? (
        <AgyHandoverDialog
          deviceId={deviceId}
          sessionId={sessionId}
          onStarted={(id) => onSelect({ deviceId, sessionId: id })}
          onClose={() => setHandover(false)}
        />
      ) : null}
      {spawning ? (
        <SpawnDialog
          deviceId={deviceId}
          parent={summary}
          onSpawned={(child) => onSelect({ deviceId, sessionId: child })}
          onClose={() => setSpawning(false)}
        />
      ) : null}
    </>
  )
})

/** 与行按钮同级，避免嵌套交互控件；CSS anchor 对齐行内留位，不测量或回写布局。 */
function TaskMark({ deviceId, mark }: { deviceId: string; mark: SessionTaskMark }) {
  const t = useT()
  const said = `${t(mark.kind === 'run' ? 'tasks.mark.run' : 'tasks.mark.target')} · ${t('tasks.note.open')}`
  return (
    <button
      type="button"
      className="task-mark"
      data-task-mark={mark.kind}
      data-task={mark.taskId}
      title={said}
      aria-label={said}
      onClick={(event) => {
        event.stopPropagation()
        requestTasks({ view: 'detail', deviceId, taskId: mark.taskId })
      }}
    >
      <Icon name="clock" />
    </button>
  )
}

/**
 * 代理调 show 要给人看一个网页、用户当时没看着这个会话：标题后面一个小地球，打开这个会话就会显示那个网页
 * （side/browser/store.ts）。只订阅这一个会话有没有，别的会话的网页变了这一行不重画
 */
function BrowserWants({ deviceId, sessionId }: { deviceId: string; sessionId: string }) {
  const t = useT()
  const wants = useBrowserWants(deviceId, sessionId)
  if (!wants) return null
  const said = t('browser.wants')
  return (
    <span className="web-mark" role="img" title={said} aria-label={said}>
      <Icon name="globe" />
    </span>
  )
}

interface GroupProps {
  managerRoot?: string
  deviceId: string
  selection: Selection | null
  /** 正在写的新会话。它所在的那一行（工作区或设备）标成选中 */
  draft: Draft | null
  onSelect(selection: Selection): void
  onCompose(draft: Draft): void
  /** 正在单独查看这台设备上的哪一组（置顶、某个组、某个工作区，键和 SessionGroups 的一样）。null：照常显示 */
  focus: string | null
  /** 单独查看一组；null 是回到照常显示 */
  onFocus(group: string | null): void
}

interface HeadProps {
  /** 组的键（和 SessionGroups 的一样）。外框上的 data-head 用它，自检按它找 */
  group: string
  deviceId: string
  /** 名字那一块：小箭头后面的东西 */
  label: ReactNode
  expanded: boolean
  onToggle(): void
  /** 名字后面的“单独查看”。正在单独查看时没有 */
  onFocus?: (() => void) | undefined
  /** 行尾的“新建会话” */
  add?: ReactNode
  /** 行尾的“更多” */
  menu?: ReactNode
  /** 信息卡：鼠标停在名字上浮出 */
  card?: ReturnType<typeof useHoverCard> | undefined
  /** 拖起这一行（工作区可以拖）。不给就不能拖 */
  onDrag?: ((event: DragEvent) => void) | undefined
  /** 是工作区那一行时是它的标识（外框上的 data-workspace，自检按它找） */
  workspaceId?: string
  /** 整行和名字按钮各加的样式名：工作区是 ws-line、ws-row，置顶和组是 sec-line、sec-row */
  className: string
  toggleClass: string
  /** 拖着的东西放下去就是“放进”这一组（这个工作区）：整行高亮 */
  drop?: boolean | undefined
  /** 收起时行尾汇总哪几组（“项目”是它里面的各个工作区）。不给就是 group 这一组 */
  tally?: readonly string[] | undefined
}

/**
 * 工作区、置顶、组的那一行：小箭头和名字是收起、展开的按钮，名字后面紧跟“单独查看”，
 * 收起时行尾汇总里面的状况。行上空白的地方点一下和点名字一样
 */
function HeadLine(props: HeadProps) {
  const { group, deviceId, label, expanded, onToggle, onFocus, add, menu, card, onDrag } = props
  const t = useT()
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: 空白处点一下和点名字一样，键盘走名字那个按钮
    <div
      className={`row-line head-line ${props.className}`}
      data-head={group}
      data-workspace={props.workspaceId}
      data-drop={props.drop ? 'into' : undefined}
      draggable={onDrag !== undefined}
      onDragStart={onDrag}
      onDragEnd={onDrag ? endDrag : undefined}
      onClick={(event) => {
        if (event.target === event.currentTarget || (event.target as Element).matches('.head-fill'))
          onToggle()
      }}
      {...card?.area}
      onContextMenu={(event) => {
        if (!props.workspaceId || (event.target as Element).closest('.pick-pop')) return
        const button = event.currentTarget.querySelector<HTMLButtonElement>('.row-more > button')
        if (!button) return
        event.preventDefault()
        event.stopPropagation()
        button.click()
      }}
    >
      <button
        type="button"
        className={`head-toggle ${props.toggleClass}`}
        aria-expanded={expanded}
        onClick={onToggle}
        {...card?.anchor}
      >
        <Caret />
        {label}
      </button>
      {onFocus ? (
        <button
          type="button"
          className="ibtn row-focus"
          title={t('sidebar.focus')}
          aria-label={t('sidebar.focus')}
          onClick={onFocus}
        >
          <Forward />
        </button>
      ) : null}
      <span className="grow head-fill" />
      {expanded ? null : (
        <span className="head-tally">
          <TallyMarks deviceId={deviceId} group={props.tally ?? group} />
        </span>
      )}
      {add}
      {menu}
      {card?.card}
    </div>
  )
}

interface WorkspaceHeadProps {
  workspace: WorkspaceView
  device: DeviceView
  /** 里面有几个会话 */
  count: number
  expanded: boolean
  onToggle(): void
  onFocus?: (() => void) | undefined
  /** 行尾的“新建会话” */
  add: ReactNode
  /** 行尾的“更多”：改名与颜色、置顶、移到组、调顺序、删除。这台设备上整理不了就没有 */
  menu: ReactNode
  /** 拖着的会话放下去就是回到这个项目：整行高亮 */
  drop: boolean
  deviceLabel?: string | undefined
  /** 全局置顶区里的项目：拖着排的是本机的置顶先后 */
  dragOrigin?: DragOrigin | undefined
  /** 行首一个设备连线色块（全局置顶区里） */
  tick?: boolean
}

/**
 * 工作区那一行：行上只有名字（挑过颜色的前面多一个色块），目录在信息卡里。
 * 收起的时候里面的会话都不画，行尾汇总一下里面有没有在等人的、在跑的、没看过的；展开着就不用，里面自己看得见。
 * 能整理的设备上可以拖：放进置顶、组、“项目”，或者插到一组里两个工作区之间
 */
function WorkspaceHead(props: WorkspaceHeadProps) {
  const { workspace, device, count, expanded, onToggle, onFocus, add, menu, drop } = props
  const t = useT()
  const card = useHoverCard(() => (
    <WorkspaceInfo workspace={workspace} device={device} count={count} />
  ))
  return (
    <HeadLine
      group={workspace.id}
      deviceId={device.id}
      className="ws-line"
      toggleClass="ws-row"
      workspaceId={workspace.id}
      label={
        <>
          {props.tick ? (
            <i
              className={device.connection === 'online' ? 'dev-tick' : 'dev-tick off'}
              style={wireStyle(device.wire)}
              aria-hidden="true"
            />
          ) : null}
          {workspace.color ? <i className="ws-dot" style={wireStyle(workspace.color)} /> : null}
          <span className="name ell">{workspace.name}</span>
          {props.deviceLabel ? (
            <span className="projection-device project ell dim" title={props.deviceLabel}>
              {' '}
              · {props.deviceLabel}
              {props.tick && device.connection !== 'online' ? ` · ${t('sidebar.offline')}` : ''}
            </span>
          ) : null}
        </>
      }
      expanded={expanded}
      onToggle={onToggle}
      onFocus={onFocus}
      add={add}
      menu={menu}
      card={card}
      drop={drop}
      onDrag={(event) =>
        beginDrag(event, {
          deviceId: device.id,
          kind: 'workspace',
          id: workspace.id,
          workspaceId: workspace.id,
          pinned: workspace.pinned,
          sectionId: workspace.sectionId,
          organizable: device.organizable,
          ...(props.dragOrigin ? { origin: props.dragOrigin } : {}),
        })
      }
    />
  )
}

/** 单独查看一组时先露出几个 */
const FOCUS_ROWS = 50
const NO_IDS: readonly string[] = []
const NO_CHILDREN: SessionChildren = {}
const NO_GROUPS: SessionGroups = {}
/** 子会话每一层往里缩多少像素（和 tree.css 的 .tree-kids 一致） */
const INDENT = 18

/** 一处放东西的地方（置顶、组、“项目”、工作区、无项目）接拖放的那几个事件 */
interface Zone {
  onDragOver(event: DragEvent): void
  onDragLeave(event: DragEvent): void
  onDrop(event: DragEvent): void
}

/**
 * 拖着东西停在哪、放下去会怎样，界面据此提示：
 * into 是放进 zone 这一组（这个工作区），那一行的标题高亮；before、after 是插到 zone 这个工作区的前面、后面，画一条线
 */
interface Over {
  zone: string
  mode: 'into' | 'before' | 'after'
}

/** 一处落点在这个位置上要放到哪：claim 为真时放不了也不让外面一层接（停在工作区上别变成“放进它所在的组”） */
interface Hit {
  target: DropTarget
  mode: Over['mode']
  claim?: boolean
}

/** 拖着的东西停在这一块（一整组）的下半截 */
function lower(event: DragEvent): boolean {
  const box = (event.currentTarget as Element).getBoundingClientRect()
  return event.clientY > box.top + box.height / 2
}

/** 拖着的东西停在工作区那一块的下半截：那一行的下半截，或者它下面的会话 */
function below(event: DragEvent): boolean {
  const head = (event.currentTarget as Element).querySelector(':scope > .head-line')
  if (!head) return false
  const box = head.getBoundingClientRect()
  return event.clientY > box.top + box.height / 2
}

/** 投影只挂载当前页的行，不为每个主项重算整台设备的分组、筛选与拖放目录。 */
function ProjectedDeviceBlock({
  projection,
  draft,
  onSelect,
  onCompose,
  onFocus,
}: {
  projection: ProjectedBlock
  draft: Draft | null
  onSelect(selection: Selection): void
  onCompose(draft: Draft): void
  onFocus(group: string | null): void
}) {
  const { kind, block, byProject } = projection
  const deviceId = block.deviceId
  const projections = useKey<SidebarProjections>(keys.sidebarProjections(deviceId))
  const managerThreads = useManagerThreads(deviceId)
  const device = useKey<DeviceView>(keys.device(deviceId))
  const workspaces = useKey<WorkspaceView[]>(keys.workspaces(deviceId)) ?? NO_WORKSPACES
  const sections = useKey<SectionView[]>(keys.sections(deviceId)) ?? NO_SECTIONS
  const children = useKey<SessionChildren>(keys.children(deviceId)) ?? NO_CHILDREN
  const scope = `:projection:${kind}:${deviceId}`
  const folds = useSidebarFolds(scope)
  const [editing, setEditing] = useState<WorkspaceView | null>(null)
  const [grouping, setGrouping] = useState<{ then(id: string): void } | null>(null)
  const t = useT()
  // 跨设备的区：和置顶区、本地分组同一套规矩，行首设备色块，多台设备时写设备名（离线带上）
  const deviceLabel = useShortcutDeviceLabel(deviceId)
  if (!device) return null
  const workspace = workspaces.find((entry) => entry.id === block.workspaceId)
  const projectKey = block.workspaceId ?? LOOSE
  const expanded = !byProject || !groupClosed(folds, projectKey, true)
  const toggle = () => toggleSidebarFold(scope, 'closed', projectKey, true)
  const add =
    device.connection === 'online' ? (
      <button
        type="button"
        className={
          draft?.deviceId === deviceId && draft.workspaceId === block.workspaceId
            ? 'ibtn row-add on'
            : 'ibtn row-add'
        }
        title={t('newSession.button')}
        aria-label={t('newSession.button')}
        onClick={() => onCompose({ deviceId, workspaceId: block.workspaceId })}
      >
        <Plus />
      </button>
    ) : null
  const tree = (sessionId: string, depth: number, at?: number): ReactNode => {
    if (depth > MAX_DEPTH) return null
    const kids = children[sessionId] ?? NO_IDS
    // 投影默认收起子树；用户显式展开后才挂载后代。
    const shut = !folds.folded.includes(sessionId)
    const fold = () => toggleSidebarFold(scope, 'folded', sessionId)
    return (
      <div
        key={sessionId}
        className="tree-node"
        data-depth={depth}
        style={depth > 0 ? ({ '--indent': `${depth * INDENT}px` } as CSSProperties) : undefined}
      >
        <SessionRow
          deviceId={deviceId}
          sessionId={sessionId}
          onSelect={onSelect}
          source={kind}
          projectedUnread={
            depth === 0 ? projections?.unread.some((row) => row.sessionId === sessionId) : undefined
          }
          manager={depth === 0 && managerThreads.has(sessionId)}
          nested={depth > 0}
          kids={kids.length}
          folded={shut}
          onFold={fold}
          projectionTime={at === undefined ? undefined : { kind, at }}
          tick={depth === 0}
          deviceLabel={depth === 0 ? deviceLabel : undefined}
        />
        {kids.length > 0 ? (
          <div className="tree-kids">
            {shut ? (
              <TreeSum kids={kids.length} tucked={kids.length} onUnfold={fold} />
            ) : (
              kids.map((id) => tree(id, depth + 1))
            )}
          </div>
        ) : null}
      </div>
    )
  }
  return (
    <div className="projection-block ticked" data-device={deviceId}>
      {byProject ? (
        workspace ? (
          <WorkspaceHead
            workspace={workspace}
            device={device}
            count={block.rows.length}
            expanded={expanded}
            onToggle={toggle}
            onFocus={() => onFocus(workspace.id)}
            add={add}
            drop={false}
            tick
            deviceLabel={deviceLabel}
            menu={
              <WorkspaceActions
                device={device}
                workspace={workspace}
                workspaces={workspaces}
                sections={sections}
                onEdit={setEditing}
                onNewSection={(then) => setGrouping({ then })}
              />
            }
          />
        ) : (
          <HeadLine
            group={LOOSE}
            deviceId={deviceId}
            className="ws-line"
            toggleClass="ws-row"
            label={
              <>
                <i
                  className={device.connection === 'online' ? 'dev-tick' : 'dev-tick off'}
                  style={wireStyle(device.wire)}
                  aria-hidden="true"
                />
                <span className="name ell">{t('workspace.none')}</span>
                {deviceLabel ? (
                  <span className="projection-device project ell dim" title={deviceLabel}>
                    {' '}
                    · {deviceLabel}
                    {device.connection === 'online' ? '' : ` · ${t('sidebar.offline')}`}
                  </span>
                ) : null}
              </>
            }
            expanded={expanded}
            onToggle={toggle}
            add={add}
            menu={null}
          />
        )
      ) : null}
      {expanded ? block.rows.map((row) => tree(row.sessionId, 0, row.at)) : null}
      {editing ? (
        <WorkspaceDialog deviceId={deviceId} workspace={editing} onClose={() => setEditing(null)} />
      ) : null}
      {grouping ? (
        <SectionDialog
          deviceId={deviceId}
          section={null}
          onCreated={grouping.then}
          onClose={() => setGrouping(null)}
        />
      ) : null}
    </div>
  )
}

/** 这台设备上经理会话的标识：主项是经理的，记号列画经理框（只认身份，不改归并与选中） */
function useManagerThreads(deviceId: string): ReadonlySet<string | undefined> {
  const managerIds = useKey<string[]>(keys.managerIds(deviceId)) ?? NO_IDS
  return new Set(
    useKeys<ManagerView>(managerIds.map((id) => keys.manager(deviceId, id))).map(
      (entry) => entry?.threadId,
    ),
  )
}

/** 设备不止一台时，快捷区的行写上设备名（只有一台时色块就够了） */
function useShortcutDeviceLabel(deviceId: string): string | undefined {
  const t = useT()
  const device = useKey<DeviceView>(keys.device(deviceId))
  const many = (useKey<string[]>(keys.devices)?.length ?? 0) > 1
  return device && many ? t.text(device.name) : undefined
}

/** 快捷区（全局置顶、本地分组）里的一行会话：和设备树同一种行，多设备色块，设备名留在悬停和读屏信息中 */
function ShortcutSession({
  props,
  onSelect,
}: {
  props: ShortcutRowProps
  onSelect(selection: Selection): void
}) {
  const deviceLabel = useShortcutDeviceLabel(props.deviceId)
  // 经理会话放进置顶、本地分组：和“最近 / 未读”一样画经理框
  const managerThreads = useManagerThreads(props.deviceId)
  return (
    <SessionRow
      deviceId={props.deviceId}
      sessionId={props.sessionId}
      source={props.source}
      manager={!props.nested && managerThreads.has(props.sessionId)}
      onSelect={onSelect}
      nested={props.nested}
      kids={props.kids}
      folded={props.folded}
      onFold={props.onFold}
      tick={!props.nested}
      deviceLabel={props.nested ? undefined : deviceLabel}
      place={props.place}
      dragOrigin={props.origin}
    />
  )
}

/** 全局置顶区里一个置顶项目的那一行：和设备目录里同一种，菜单里的上移、下移排的是本机的置顶先后 */
function PinnedWorkspaceHead({
  props,
  draft,
  onCompose,
}: {
  props: ShortcutWorkspaceProps
  draft: Draft | null
  onCompose(draft: Draft): void
}) {
  const { deviceId, workspaceId } = props
  const t = useT()
  const device = useKey<DeviceView>(keys.device(deviceId))
  const workspaces = useKey<WorkspaceView[]>(keys.workspaces(deviceId)) ?? NO_WORKSPACES
  const sections = useKey<SectionView[]>(keys.sections(deviceId)) ?? NO_SECTIONS
  const deviceLabel = useShortcutDeviceLabel(deviceId)
  const [editing, setEditing] = useState<WorkspaceView | null>(null)
  const [grouping, setGrouping] = useState<{ then(id: string): void } | null>(null)
  const workspace = workspaces.find((entry) => entry.id === workspaceId)
  if (!device || !workspace) return null
  const on = draft?.deviceId === deviceId && draft.workspaceId === workspaceId
  return (
    <>
      <WorkspaceHead
        workspace={workspace}
        device={device}
        count={props.count}
        expanded={props.expanded}
        onToggle={props.onToggle}
        tick
        deviceLabel={deviceLabel}
        dragOrigin={props.origin}
        drop={false}
        add={
          device.connection === 'online' ? (
            <button
              type="button"
              className={on ? 'ibtn row-add on' : 'ibtn row-add'}
              title={t('newSession.button')}
              aria-label={t('newSession.button')}
              onClick={() => onCompose({ deviceId, workspaceId })}
            >
              <Plus />
            </button>
          ) : null
        }
        menu={
          <WorkspaceActions
            device={device}
            workspace={workspace}
            workspaces={workspaces}
            sections={sections}
            onEdit={setEditing}
            onNewSection={(then) => setGrouping({ then })}
            place={props.place}
          />
        }
      />
      {editing ? (
        <WorkspaceDialog deviceId={deviceId} workspace={editing} onClose={() => setEditing(null)} />
      ) : null}
      {grouping ? (
        <SectionDialog
          deviceId={deviceId}
          section={null}
          onCreated={grouping.then}
          onClose={() => setGrouping(null)}
        />
      ) : null}
    </>
  )
}

function DeviceGroup(props: GroupProps) {
  const { deviceId, selection, draft, onSelect, onCompose, focus, onFocus } = props
  const { channel, replica } = useServices()
  const catalogUnread = useKey<string[]>(keys.catalogUnread(deviceId)) ?? NO_IDS
  const { request } = useSidebarReveal()
  const root = useRef<HTMLDivElement>(null)
  const revealed = useRef<Selection | null>(null)
  const device = useKey<DeviceView>(keys.device(deviceId))
  const workspaces = useKey<WorkspaceView[]>(keys.workspaces(deviceId)) ?? NO_WORKSPACES
  /** 没有是这台设备的会话目录还没到 */
  const listed = useKey<SessionGroups>(keys.groups(deviceId))
  const groups = listed ?? NO_GROUPS
  const sections = useKey<SectionView[]>(keys.sections(deviceId)) ?? NO_SECTIONS
  /** 开着的工作区对话框：添加（workspace 为 null），或者改某一个 */
  const [dialog, setDialog] = useState<{ workspace: WorkspaceView | null } | null>(null)
  /** 开着的组对话框：新建（section 为 null，建好之后做 then），或者改名 */
  const [sectionDialog, setSectionDialog] = useState<{
    section: SectionView | null
    then?: (sectionId: string) => void
  } | null>(null)
  /**
   * 收起了的：设备（''）、工作区、置顶、组，键和 SessionGroups 的一样（closed）；收起了子会话的父会话（folded）。
   * 都记在这台电脑上（state.ts），重启之后照上次的样子
   */
  const folds = useSidebarFolds(deviceId)
  const closed = useMemo(() => new Set(folds.closed), [folds.closed])
  const folded = useMemo(() => new Set(folds.folded), [folds.folded])
  /** 各组点“展示更多”多露出来的个数。没点过的不在里面 */
  const [extra, setExtra] = useState<Readonly<Record<string, number>>>({})
  /** 拖着东西停在哪、放下去会怎样（能放的时候才记） */
  const [over, setOver] = useState<Over | null>(null)
  /** 开着“在手机上使用…”的出码对话框 */
  const [pairing, setPairing] = useState(false)
  /** 设备那一行的菜单：行尾的按钮和右键是同一份 */
  const deviceMenu = useRef<RowMenuHandle>(null)
  /** 菜单里的“重启设备服务”：确认框和结果提示 */
  const restart = useRestart(deviceId)
  const dragging = useDragging()
  /** 父会话 → 挂在它下面的子会话（只有父会话也在侧栏里的才在） */
  const children = useKey<SessionChildren>(keys.children(deviceId)) ?? NO_CHILDREN
  const pressing = useKey<string[]>(keys.pressing(deviceId)) ?? NO_IDS
  /** 未读的会话：和 Dock 角标数的是同一份 */
  const unread = useKey<string[]>(keys.unread(deviceId)) ?? NO_IDS
  /** 画在全局置顶区里的会话：设备目录里不再画（置顶只出现一次） */
  const coverIds = useKey<string[]>(keys.pinCover(deviceId)) ?? NO_IDS
  // 经理树照旧画全部后代
  const covered = useMemo(
    () => new Set(props.managerRoot ? NO_IDS : coverIds),
    [coverIds, props.managerRoot],
  )
  /** 侧栏正只看哪几个 harness 的会话。空的：都看 */
  const chosenHarnesses = useSidebarHarnesses()
  const filter = props.managerRoot ? [] : chosenHarnesses
  const harnessOf = useKey<SessionHarnesses>(keys.harnessOf(deviceId))
  /** 别的应用派出来的会话（Claude 桌面端起的子会话）显不显示：默认不显示，开关在侧栏顶上的“更多”里 */
  const showNative = useSidebarNativeChildren()
  const nativeChildren = useKey<string[]>(keys.nativeChildren(deviceId)) ?? NO_IDS
  /** 永远显示活动对话（“更多”里的开关，默认开）：在跑、没看过、等人的会话筛选筛不掉 */
  const showActive = useSidebarShowActive()
  const active = useKey<string[]>(keys.active(deviceId)) ?? NO_IDS
  /** 用户的组和“项目”在这台电脑上记着的先后 */
  const savedBands = useSidebarBands(deviceId)
  const reconnect = useReconnect(deviceId)
  const t = useT()
  const info = useHoverCard(() => (device ? <DeviceInfo device={device} /> : null))
  // 单独查看的那个组、工作区没了（别处删了）：回到照常显示
  const gone =
    focus !== null &&
    focus !== PINNED &&
    focus !== PROJECTS &&
    !sections.some((entry) => groupOfSection(entry.id) === focus) &&
    !workspaces.some((entry) => entry.id === focus)
  useEffect(() => {
    if (gone) onFocus(null)
  }, [gone, onFocus])
  // 会话目录和对面对过账了：删掉、归档了的会话，删掉的工作区和组，它们收起的记录清掉
  const settled = foldsSettled(device)
  useEffect(() => {
    if (!settled || !listed) return
    const kept = [
      '',
      PINNED,
      PROJECTS,
      LOOSE,
      ...workspaces.map((entry) => entry.id),
      ...sections.map((entry) => groupOfSection(entry.id)),
    ]
    const keep = foldsKeep(listed, kept)
    // 普通分组不含经理子树，折叠记录仍需保留完整 children 目录里的会话。
    for (const [parent, kids] of Object.entries(children)) {
      keep.folded.add(parent)
      for (const id of kids) keep.folded.add(id)
    }
    pruneSidebarFolds(deviceId, keep)
  }, [settled, listed, workspaces, sections, deviceId, children])
  // 拖完了：落点的高亮去掉
  useEffect(() => {
    if (!dragging) setOver(null)
  }, [dragging])
  const picked = selection?.deviceId === deviceId ? selection.sessionId : null
  /** 非露出来不可的会话：正选中的那个，和停下来等人的那些。筛选筛不掉它们，“展示更多”也折不住它们 */
  const always = (id: string) => id === picked || pressing.includes(id)
  /**
   * 收起的父会话、“展示更多”、藏起来的派出会话都藏不住的：非露出来不可的，加上未读的。
   * 角标数的是未读的会话，每一个都得在侧栏里找得到（harness 筛选另说，那是用户明着筛的）
   */
  const reachable = withAncestors([...pressing, ...unread, ...(picked ? [picked] : [])], children)
  const unfolded = (id: string) => reachable.has(id)
  /** 只看某几个 harness 时也筛不掉的：非露出来不可的，和开关开着时活动的那些 */
  const unfiltered = keptAnyway(always, showActive, active)
  /** 不显示别的应用派出来的会话时，这些藏起来（非露出来不可的照样露） */
  const hidden = showNative ? NO_IDS : nativeChildren
  /** 一组里现在要画的会话：别的应用派出来的藏掉，只看某几个 harness 的时候再筛一遍 */
  /** 一组里藏掉派出会话、去掉置顶区里的之后剩下的 */
  const present = (groupId: string) =>
    dropNativeChildren(groups[groupId], hidden, unfolded).filter((id) => !covered.has(id))
  const shown = (groupId: string) => keepSessions(present(groupId), filter, harnessOf, unfiltered)
  const unreadCounts = {
    shown: treeUnread(
      Object.fromEntries(Object.keys(groups).map((group) => [group, [...shown(group)]])),
      children,
      unread,
    ),
    all: treeUnread(groups, children, unread),
  }
  /** 一组里被 harness 筛选筛掉的会话有几个（藏起来的派出会话不算） */
  const filteredOut = (groupId: string) =>
    filter.length === 0 ? 0 : present(groupId).length - shown(groupId).length
  /**
   * 一组里的会话全被筛掉了：写一句有几个被筛掉，带“关闭筛选”。
   * 不写的话这一组看着是空的，可里面其实有会话
   */
  const filteredNote = (groupId: string) => {
    const count = shown(groupId).length === 0 ? filteredOut(groupId) : 0
    if (count === 0) return null
    return (
      <div className="filter-hid">
        <span className="filter-hid-text">{t('sidebar.filter.hid', { count })}</span>
        <button type="button" className="filter-off" onClick={() => setSidebarHarnesses([])}>
          {t('sidebar.filter.off')}
        </button>
      </div>
    )
  }

  /**
   * 挂到父会话下面去画的子会话：父会话这时也画在侧栏里（没被筛掉）的那些。
   * 父会话被筛掉了的，子会话照常排在自己那一组里
   */
  const nested = nestedUnder(
    Object.keys(groups).flatMap((group) => shown(group)),
    children,
  )
  const kidsOf = (id: string) =>
    keepSessions(
      dropNativeChildren(children[id], hidden, unfolded),
      filter,
      harnessOf,
      unfiltered,
    ).filter((kid) => !covered.has(kid))
  // 目录可以晚于选中到达。找到并画出目标之前保留请求；成功一次后不干涉用户再折叠或滚动。
  useEffect(() => {
    if (!request || request.deviceId !== deviceId || revealed.current === request) return
    const path = revealPath(
      request.sessionId,
      groups,
      children,
      (ids) =>
        keepSessions(
          dropNativeChildren(ids, hidden, unfolded),
          filter,
          harnessOf,
          unfiltered,
        ).filter((id) => !covered.has(id)),
      props.managerRoot,
    )
    if (!path) return
    const workspace = workspaces.find((entry) => entry.id === path.group)
    const band = workspace
      ? workspace.pinned
        ? PINNED
        : workspace.sectionId
          ? groupOfSection(workspace.sectionId)
          : PROJECTS
      : path.group
    const opening = props.managerRoot ? [] : ['', band, path.group]
    const parents = path.ids.slice(0, -1)
    let changed = opening.some((id) => closed.has(id)) || parents.some((id) => folded.has(id))
    if (changed)
      pruneSidebarFolds(deviceId, {
        closed: new Set(folds.closed.filter((id) => !opening.includes(id))),
        folded: new Set(folds.folded.filter((id) => !parents.includes(id))),
      })
    const more = moreToReveal(path.rootIndex)
    if (!props.managerRoot && more > (extra[path.group] ?? 0)) {
      setExtra((was) => ({ ...was, [path.group]: more }))
      changed = true
    }
    if (changed) return
    const target = path.ids.at(-1)
    const element = root.current
    const scroll = element?.closest<HTMLElement>('.sb-scroll')
    if (!element || !scroll) return
    const finish = () => {
      const row = element.querySelector<HTMLElement>(`[data-session="${CSS.escape(target ?? '')}"]`)
      if (!row?.getClientRects().length) return false
      revealRow(row, scroll)
      revealed.current = request
      return true
    }
    if (finish()) return
    // 分组目录先到、行摘要后到时，行自己更新，不会重画 DeviceGroup。
    const observer = new MutationObserver(() => {
      if (finish()) observer.disconnect()
    })
    observer.observe(element, { childList: true, subtree: true })
    return () => observer.disconnect()
  })
  if (!device) return null
  const fold = (id: string) => toggleSidebarFold(deviceId, 'folded', id)
  /** 一行会话，和挂在它下面的子会话（一层套一层）。收起了的父会话下面只露出折不住的，再加一行还收着几个 */
  const tree = (sessionId: string, depth: number): ReactNode => {
    // 父子关系由设备进程保证不成环；万一对面给错了，也不至于一直套下去
    if (depth > MAX_DEPTH) return null
    const kids = kidsOf(sessionId)
    const shut = folded.has(sessionId)
    const visible = kidsShown(kids, shut, unfolded)
    /** 收起时还收着几个：露出来的（选中的、等人的、未读的）不算 */
    const tucked = kids.length - visible.length
    return (
      <div
        key={sessionId}
        className="tree-node"
        data-depth={depth}
        // 选中那一行连到设备竖线上的“分接线”要跨过缩进（tree.css）
        style={depth > 0 ? ({ '--indent': `${depth * INDENT}px` } as CSSProperties) : undefined}
      >
        <SessionRow
          deviceId={deviceId}
          sessionId={sessionId}
          onSelect={onSelect}
          nested={depth > 0}
          kids={kids.length}
          folded={shut}
          onFold={() => fold(sessionId)}
        />
        {visible.length > 0 || tucked > 0 ? (
          <div className="tree-kids">
            {visible.map((id) => tree(id, depth + 1))}
            {tucked > 0 ? (
              <TreeSum
                kids={kids.length}
                tucked={tucked}
                more={visible.length > 0}
                onUnfold={() => fold(sessionId)}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    )
  }

  if (props.managerRoot)
    return (
      <div ref={root} className="mg-tree" data-device={deviceId}>
        {(children[props.managerRoot] ?? []).map((id) => tree(id, 1))}
      </div>
    )

  const toggle = (id: string) => toggleSidebarFold(deviceId, 'closed', id)
  /**
   * 一组里的会话。多的时候只露出最近的几个，其余的收在“展示更多”后面，
   * 点一次多露出一批。折不住的照样露出来（见上面的 unfolded）。
   */
  const rows = (all: readonly string[], groupId: string, first = FIRST_ROWS) => {
    // 挂在父会话下面的不在组里单独占一行
    const list = all.filter((id) => !nested.has(id))
    const more = extra[groupId] ?? 0
    const page = pageRows(list, more, first, unfolded)
    return (
      <>
        {page.visible.map((sessionId) => tree(sessionId, 0))}
        <MoreRows
          page={page}
          onMore={() => setExtra({ ...extra, [groupId]: more + MORE_ROWS })}
          onLess={() => setExtra(({ [groupId]: _gone, ...rest }) => rest)}
        />
      </>
    )
  }
  // 没连着的时候，下面的会话是上次留下的，只能看
  const offline = device.connection !== 'online'
  const state: Record<DeviceView['connection'], [string, string] | null> = {
    online: null,
    connecting: ['pill wait', t('sidebar.connecting')],
    reconnecting: ['pill wait', t('sidebar.reconnecting')],
    offline: ['pill mute', t('sidebar.offline')],
    error: ['pill err', t('sidebar.failed')],
  }
  // 正在重启：停、等重连都写“重启中”，不写“重连中”
  // 设备忙：连接还在，只出一个轻提示，下面的会话照常可看
  const pill: [string, string] | null = restarting(device)
    ? ['pill wait', t('restart.pill')]
    : device.busy
      ? ['pill wait', t('sidebar.busy')]
      : state[shownState(device)]
  /**
   * 有 harness 用不了、而下面还留着它的会话：行上只出一个记号，不放字。
   * 是哪个、为什么在信息卡里；它的会话那几行自己也看得出（变淡、徽标画成虚线）。
   * 都是用户自己停用的就画得淡一些：那不是出了状况
   */
  const stuck = offline
    ? []
    : device.harnesses.filter((entry) => device.stranded.includes(entry.id))
  const flag =
    stuck.length === 0
      ? null
      : stuck.some((entry) => entry.state === 'unavailable')
        ? 'dev-flag'
        : 'dev-flag mute'
  /** 设备服务比应用的旧、还没换成：行上一个和设备列表同样的记号，点了进设备详情的“设备服务”一节 */
  const stale = serviceFlagOf(device)
  /** 对面不是设备服务、只有一个 harness 时，是哪一个 */
  const only = device.mode === 'single' ? device.harnesses[0] : undefined
  const open = !closed.has('')
  const composing = (workspaceId: string | null) =>
    draft?.deviceId === deviceId && draft.workspaceId === workspaceId
  /** 行尾的“新建会话”。设备没连上时建不了，不显示 */
  const add = (workspaceId: string | null) =>
    device.connection === 'online' ? (
      <button
        type="button"
        className={composing(workspaceId) ? 'ibtn row-add on' : 'ibtn row-add'}
        title={t(workspaceId === null ? 'newSession.buttonLoose' : 'newSession.button')}
        aria-label={t(workspaceId === null ? 'newSession.buttonLoose' : 'newSession.button')}
        onClick={() => onCompose({ deviceId, workspaceId })}
      >
        <Plus />
      </button>
    ) : null

  /** 整理侧栏的事没做成：出一条提示（行上没有地方说） */
  const organize = (done: Promise<unknown>) => {
    done.catch((error: unknown) =>
      showToast({
        id: 'organize-failed',
        tone: 'err',
        lifeMs: 8000,
        text: (say) => say('session.failed', { reason: reasonOf(error, say) }),
      }),
    )
  }
  /** 新建一个组，建好之后做 then（把会话、工作区放进去） */
  const newSection = (then?: (sectionId: string) => void) =>
    setSectionDialog(then ? { section: null, then } : { section: null })

  /** 用户的组和“项目”现在的先后：记着的照记着的，新建的组接在后面 */
  const bandKeys = orderBands(savedBands, [
    ...sections.map((entry) => groupOfSection(entry.id)),
    PROJECTS,
  ])
  /**
   * 放下去要做的事。拖组只改这台电脑上记着的先后，别的是发给设备的命令（drop.ts）。
   * null：放不了，或者放下去什么都不变
   */
  const plan = (item: DragItem, target: DropTarget): (() => Promise<unknown>) | null => {
    if (item.kind === 'band') {
      const next =
        target.kind === 'band' ? bandsAfter(bandKeys, item.id, target.key, target.after) : null
      return next ? async () => setSidebarBands(deviceId, next) : null
    }
    const commands = dropCommands(item, target, deviceId, workspaces)
    if (commands.length === 0) return null
    return async () => {
      // 一样一样来：先换组，再挪位置
      for (const { name: command, params } of commands) {
        await channel.command(command, { deviceId, ...params } as never)
      }
    }
  }

  /**
   * 一处能放东西的地方：zone 是它的名字，hit 说拖着的东西停在这里会放到哪。
   * 放得进来（plan 说放下去有事可做）才接，接的时候提示；放不进来的不拦（除非 claim），让外面一层去接
   */
  const zone = (name: string, hit: (event: DragEvent, item: DragItem) => Hit | null): Zone => ({
    onDragOver(event) {
      const item = draggedItem()
      if (!item || !event.dataTransfer.types.includes(DRAG_TYPE)) return
      const at = hit(event, item)
      if (!at) return
      if (!plan(item, at.target)) {
        if (!at.claim) return
        event.stopPropagation()
        setOver(null)
        return
      }
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = 'move'
      if (over?.zone !== name || over.mode !== at.mode) setOver({ zone: name, mode: at.mode })
    },
    onDragLeave(event) {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
      setOver((was) => (was?.zone === name ? null : was))
    },
    onDrop(event) {
      const item = draggedItem()
      if (!item) return
      const at = hit(event, item)
      const work = at ? plan(item, at.target) : null
      if (!work) {
        if (at?.claim) event.stopPropagation()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      setOver(null)
      endDrag()
      organize(work())
    },
  })
  /** 用户的组、“项目”在先后里挪一格（菜单里的上移、下移，键盘走这里） */
  const shiftBand = (key: string, step: -1 | 1) => {
    const at = bandKeys.indexOf(key)
    const other = bandKeys[at + step]
    if (other === undefined) return
    const next = bandsAfter(bandKeys, key, other, step === 1)
    if (next) setSidebarBands(deviceId, next)
  }
  /** 拖起一组的标题行（用户的组、“项目”）：排组的先后 */
  const dragBand = (key: string) => (event: DragEvent) =>
    beginDrag(event, {
      deviceId,
      kind: 'band',
      id: key,
      workspaceId: null,
      pinned: false,
      sectionId: null,
    })
  /** 现在提示的是不是“放进”这一处 */
  const into = (name: string) => over?.zone === name && over.mode === 'into'

  const workspaceMenu = (workspace: WorkspaceView) => (
    <WorkspaceActions
      device={device}
      workspace={workspace}
      workspaces={workspaces}
      sections={sections}
      onEdit={(workspace) => setDialog({ workspace })}
      onNewSection={newSection}
    />
  )

  /**
   * 藏着别的应用派出来的会话时，里面只有这些会话的工作区整块不出。
   * harness 筛选不藏工作区：藏了就没法在空项目里新建会话、整理它；里面的会话全被筛掉时写一句（filteredNote）
   */
  const showsWorkspace = (workspace: WorkspaceView) =>
    workspaceShown(groups[workspace.id], hidden, unfolded)
  /**
   * 一个工作区：那一行和它下面的会话。它总在某一组（band）里，siblings 是这一组里画出来的工作区：
   * 拖着会话停在上面是回到自己的项目（那一行高亮）；拖着工作区停在上面是插到它前面或者后面（画一条线）
   */
  const workspaceBlock = (workspace: WorkspaceView, band: Band, siblings: readonly string[]) => {
    const expanded = !closed.has(workspace.id)
    const name = `ws:${workspace.id}`
    const line = over?.zone === name && over.mode !== 'into' ? over.mode : undefined
    return (
      <div
        key={workspace.id}
        data-group={workspace.id}
        className="drop-zone ws-block"
        data-drop={line}
        {...zone(name, (event, item) =>
          // 拖着一整组：交给外面那一组去接
          item.kind === 'band'
            ? null
            : item.kind === 'session'
              ? { target: { kind: 'workspace', workspaceId: workspace.id }, mode: 'into' }
              : {
                  target: slotOf(band, workspace.id, below(event), siblings),
                  mode: below(event) ? 'after' : 'before',
                  claim: true,
                },
        )}
      >
        <WorkspaceHead
          workspace={workspace}
          device={device}
          count={dropNativeChildren(groups[workspace.id], hidden, unfolded).length}
          expanded={expanded}
          onToggle={() => toggle(workspace.id)}
          onFocus={() => onFocus(workspace.id)}
          add={add(workspace.id)}
          menu={workspaceMenu(workspace)}
          drop={into(name)}
        />
        {expanded ? (
          <>
            {rows(shown(workspace.id), workspace.id)}
            {filteredNote(workspace.id)}
          </>
        ) : null}
      </div>
    )
  }

  const sectionWorkspaces = (sectionId: string) =>
    workspaces.filter((entry) => entry.sectionId === sectionId && showsWorkspace(entry))
  const plainWorkspaces = workspaces.filter(
    (entry) => !entry.pinned && !entry.sectionId && showsWorkspace(entry),
  )
  /** 菜单里的上移、下移：排在头一个的没有上移，最后一个的没有下移 */
  const bandShifts = (key: string): RowAction[] => {
    const at = bandKeys.indexOf(key)
    return [
      ...(at > 0 ? [{ id: 'up', title: t('section.up') }] : []),
      ...(at >= 0 && at < bandKeys.length - 1 ? [{ id: 'down', title: t('section.down') }] : []),
    ]
  }
  /** “项目”的“更多”：添加项目、上移下移。不能改名、不能删 */
  const projectsMenu = () => {
    const actions: RowAction[] = [
      ...(device.organizable ? [{ id: 'add', title: t('workspace.add') }] : []),
      ...bandShifts(PROJECTS),
    ]
    if (actions.length === 0) return null
    return (
      <RowMenu
        label={t('sidebar.projects.menu')}
        actions={actions}
        onAction={(id) => {
          if (id === 'add') setDialog({ workspace: null })
          else shiftBand(PROJECTS, id === 'up' ? -1 : 1)
        }}
      />
    )
  }

  /** 组的“更多”：改名、新建一个组、上移下移、删除 */
  const sectionMenu = (section: SectionView) =>
    device.organizable ? (
      <RowMenu
        label={t('section.menu')}
        actions={[
          { id: 'rename', title: t('section.rename') },
          { id: 'add', title: t('section.add') },
          ...bandShifts(groupOfSection(section.id)),
          {
            id: 'delete',
            title: t('section.delete'),
            confirm: {
              title: t('section.delete.title', { name: section.name }),
              note: t('section.delete.note'),
              yes: t('section.delete'),
              no: t('workspace.cancel'),
            },
          },
        ]}
        onAction={(id) => {
          if (id === 'rename') setSectionDialog({ section })
          else if (id === 'add') newSection()
          else if (id === 'up' || id === 'down')
            shiftBand(groupOfSection(section.id), id === 'up' ? -1 : 1)
          else organize(channel.command('section.delete', { deviceId, sectionId: section.id }))
        }}
      />
    ) : null

  /** 一组（置顶、组、“项目”）里的东西：会话在前，工作区在后。都没有时一句提示（也是放东西的地方） */
  const bandBody = (
    key: string,
    band: Band,
    inside: WorkspaceView[],
    empty: string,
    first: number,
  ) => {
    const list = shown(key)
    if (list.length === 0 && inside.length === 0) {
      const note = filteredNote(key)
      if (note) return note
      return (
        <div className="band-empty" data-drop={into(key) ? 'into' : undefined}>
          {empty}
        </div>
      )
    }
    const siblings = inside.map((entry) => entry.id)
    return (
      <>
        {rows(list, key, first)}
        {filteredNote(key)}
        {inside.map((workspace) => workspaceBlock(workspace, band, siblings))}
      </>
    )
  }
  /**
   * 一组整块都是放东西的地方：落在里面、没被里面的工作区接住的，就是放进这一组。
   * 拖着的是一整组时，停在这一块的上半截、下半截是插到它前面、后面（置顶不参与排）
   */
  const bandZone = (key: string, band: Band) =>
    zone(key, (event, item) =>
      item.kind !== 'band'
        ? { target: band, mode: 'into' }
        : key === PINNED
          ? null
          : {
              target: { kind: 'band', key, after: lower(event) },
              mode: lower(event) ? 'after' : 'before',
              claim: true,
            },
    )

  /** 置顶、一个组，或者“项目”：那一行和里面的东西 */
  const band = (
    key: string,
    target: Band,
    title: ReactNode,
    inside: WorkspaceView[],
    empty: string,
    menu: ReactNode,
    extra: { add?: ReactNode; tally?: readonly string[] } = {},
  ) => {
    const expanded = !closed.has(key)
    const line = over?.zone === key && over.mode !== 'into' ? over.mode : undefined
    return (
      <div
        key={key}
        data-group={key}
        className="drop-zone band"
        data-drop={line}
        {...bandZone(key, target)}
      >
        <HeadLine
          group={key}
          deviceId={deviceId}
          className="sec-line"
          toggleClass="sec-row"
          label={<span className="sec-label name ell">{title}</span>}
          expanded={expanded}
          onToggle={() => toggle(key)}
          onFocus={() => onFocus(key)}
          add={extra.add}
          menu={menu}
          drop={into(key)}
          tally={extra.tally ?? [key, ...inside.map((entry) => entry.id)]}
          // 用户的组和“项目”拖标题行排先后；置顶总在最前
          onDrag={key === PINNED ? undefined : dragBand(key)}
        />
        {expanded ? bandBody(key, target, inside, empty, FIRST_ROWS) : null}
      </div>
    )
  }

  /**
   * 照常显示：置顶、各个组排在“项目”前面，是用户特意拿出来的；里面的东西不再出现在别处。
   * 其余的工作区都在内置的“项目”组里，最后是“无项目”
   */
  /** “项目”行尾的加号：添加项目。整理不了的设备上没有 */
  const addProject = device.organizable ? (
    <button
      type="button"
      className="ibtn row-add"
      title={t('workspace.add')}
      aria-label={t('workspace.add')}
      onClick={() => setDialog({ workspace: null })}
    >
      <Plus />
    </button>
  ) : null

  const everything = () => {
    // “项目”能整理的设备上一直在（空的时候也在，好用行尾的加号添加）；整理不了的设备上有项目才出
    const projectsShown = plainWorkspaces.length > 0 || device.organizable === true
    // 用户的组和“项目”照这台电脑上记着的先后排（拖标题行、菜单里的上移下移）
    const bands = bandKeys.flatMap((key) => {
      if (key === PROJECTS) {
        if (!projectsShown) return []
        return [
          band(
            PROJECTS,
            { kind: 'projects' },
            t('sidebar.projects'),
            plainWorkspaces,
            t('sidebar.projects.empty'),
            projectsMenu(),
            { add: addProject, tally: plainWorkspaces.map((entry) => entry.id) },
          ),
        ]
      }
      const entry = sections.find((section) => groupOfSection(section.id) === key)
      if (!entry) return []
      const inside = sectionWorkspaces(entry.id)
      return [
        band(
          key,
          { kind: 'section', sectionId: entry.id },
          entry.name,
          inside,
          t('section.empty'),
          sectionMenu(entry),
        ),
      ]
    })
    // 置顶的会话和项目在侧栏最上面的全局置顶区（Shortcuts.tsx），不在设备下面再画一遍
    return (
      <>
        {bands}
        {shown(LOOSE).length > 0 || filteredOut(LOOSE) > 0 ? (
          <div
            data-group={LOOSE}
            className="drop-zone"
            {...zone(LOOSE, (_event, item) =>
              item.kind === 'band' ? null : { target: { kind: 'loose' }, mode: 'into' },
            )}
          >
            {/* 行尾和工作区那一行一样有“新建会话”，建的是不属于项目的会话（和设备行上那个是同一件事） */}
            <div className="row-line loose-line" data-drop={into(LOOSE) ? 'into' : undefined}>
              <div className="sec-label">{t('workspace.none')}</div>
              {add(null)}
            </div>
            {rows(shown(LOOSE), LOOSE)}
            {filteredNote(LOOSE)}
          </div>
        ) : null}
      </>
    )
  }

  /**
   * 单独查看一组：只有它里面的东西，会话先露出多一些。
   * 单独查看一个工作区时，看得到的会话本来就在它里面，没有可放的
   */
  const focused = (key: string) => {
    const section = sections.find((entry) => groupOfSection(entry.id) === key)
    const spec: { band: Band; inside: WorkspaceView[]; empty: string } | null =
      key === PROJECTS
        ? {
            band: { kind: 'projects' },
            inside: plainWorkspaces,
            empty: t('sidebar.projects.empty'),
          }
        : section
          ? {
              band: { kind: 'section', sectionId: section.id },
              inside: sectionWorkspaces(section.id),
              empty: t('section.empty'),
            }
          : null
    if (spec) {
      return (
        <div data-group={key} className="drop-zone band" {...bandZone(key, spec.band)}>
          {bandBody(key, spec.band, spec.inside, spec.empty, FOCUS_ROWS)}
        </div>
      )
    }
    return (
      <div data-group={key}>
        {rows(shown(key), key, FOCUS_ROWS)}
        {filteredNote(key)}
      </div>
    )
  }
  /** 单独查看时顶上那一行写的名字 */
  const focusTitle = (key: string): string =>
    key === PROJECTS
      ? t('sidebar.projects')
      : (sections.find((entry) => groupOfSection(entry.id) === key)?.name ??
        workspaces.find((entry) => entry.id === key)?.name ??
        '')
  /** 单独查看时顶上那一行行尾的按钮：和照常显示时这一组标题行行尾的一样（新建会话、添加项目、“更多”） */
  const focusTools = (key: string): ReactNode => {
    if (key === PROJECTS)
      return (
        <>
          {addProject}
          {projectsMenu()}
        </>
      )
    const section = sections.find((entry) => groupOfSection(entry.id) === key)
    if (section) return sectionMenu(section)
    const workspace = workspaces.find((entry) => entry.id === key)
    if (!workspace) return null
    return (
      <>
        {add(workspace.id)}
        {workspaceMenu(workspace)}
      </>
    )
  }

  const dialogs = (
    <>
      {dialog ? (
        <WorkspaceDialog
          deviceId={deviceId}
          workspace={dialog.workspace}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {sectionDialog ? (
        <SectionDialog
          deviceId={deviceId}
          section={sectionDialog.section}
          {...(sectionDialog.then ? { onCreated: sectionDialog.then } : {})}
          onClose={() => setSectionDialog(null)}
        />
      ) : null}
      {pairing ? <PairDialog device={device} onClose={() => setPairing(false)} /> : null}
      {restart.dialogs}
    </>
  )
  /**
   * 设备那一行的菜单：能整理的加项目、加组；支持扫码绑定、连着的“在手机上使用…”；
   * 设备的设置页（和设备列表里进的是同一页）；这一端能重启的“重启设备服务”（现在做不了的淡下去、写原因）
   */
  const restartItem = restartItemOf(device)
  const deviceActions: RowAction[] = [
    ...(catalogUnread.length ? [{ id: 'markRead', title: t('session.markAllRead') }] : []),
    ...(device.organizable
      ? [
          { id: 'addWorkspace', title: t('workspace.add') },
          { id: 'addSection', title: t('section.add') },
        ]
      : []),
    ...(device.pairing && device.connection === 'online'
      ? [{ id: 'pair', title: t('pairing.use') }]
      : []),
    { id: 'settings', title: t('restart.settings') },
    ...(restartItem
      ? [
          {
            id: 'restart',
            title: t(restartItem.title),
            ...(restartItem.enabled
              ? {}
              : { disabled: restartItem.note ? t(restartItem.note) : (true as const) }),
          },
        ]
      : []),
  ]

  // 单独查看一组：顶上一行“返回”和它的名字，下面只有它里面的东西
  if (focus !== null && !gone) {
    return (
      <TreeUnreadContext value={unreadCounts}>
        <section
          ref={root}
          className={offline ? 'dev-group focus off' : 'dev-group focus'}
          data-device={deviceId}
          data-focus={focus}
          style={wireStyle(device.wire)}
        >
          <div className="row-line focus-bar" data-drop={into(focus) ? 'into' : undefined}>
            <button type="button" className="focus-back" onClick={() => onFocus(null)}>
              <Back />
              <span>{t('sidebar.focus.back')}</span>
            </button>
            <span className="focus-title ell">{focusTitle(focus)}</span>
            <span className="focus-device dim ell">{t.text(device.name)}</span>
            {focusTools(focus)}
          </div>
          {dialogs}
          <div className="dev-body">{focused(focus)}</div>
        </section>
      </TreeUnreadContext>
    )
  }

  return (
    <TreeUnreadContext value={unreadCounts}>
      <section
        ref={root}
        className={offline ? 'dev-group off' : 'dev-group'}
        data-device={deviceId}
        style={wireStyle(device.wire)}
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: 右键出的菜单和行尾“更多”按钮是同一份，键盘走那个按钮 */}
        <div
          className="row-line"
          {...info.area}
          onContextMenu={(event) => {
            if (deviceActions.length === 0 || (event.target as Element).closest('.pick-pop')) return
            event.preventDefault()
            const box = event.currentTarget.getBoundingClientRect()
            const keyed = event.clientX === 0 && event.clientY === 0
            deviceMenu.current?.openAt(
              keyed ? box.left + 24 : event.clientX,
              keyed ? box.bottom : event.clientY,
            )
          }}
        >
          <button
            type="button"
            className="dev-row"
            aria-expanded={open}
            onClick={() => toggle('')}
            {...info.anchor}
          >
            <i className={offline ? 'wire-sq off' : 'wire-sq'} />
            {/* 行上只留名字；主机、连接方式这些在信息卡里 */}
            <span className="name ell">{t.text(device.name)}</span>
            {flag ? (
              <span className={flag} role="img" aria-label={t('sidebar.harnessDown')}>
                <Notice />
              </span>
            ) : null}
            {/* 升级记号的位置：按钮不能放进这个按钮里，摆在行外，用锚点定位贴到这里（shell.css 的 .dev-upg） */}
            {stale ? <span className="dev-upg-slot" /> : null}
            <span className="grow" />
            {/* 整台设备收起来了：下面所有会话合起来的状况 */}
            {open ? null : <TallyMarks deviceId={deviceId} group={null} />}
            {pill ? (
              <span
                className={pill[0]}
                {...(device.busy ? { title: t('sidebar.busyHint'), 'data-busy': '' } : {})}
              >
                {pill[1]}
              </span>
            ) : null}
            {only && !offline ? (
              <span className="pill mute">{t('sidebar.single', { name: only.name })}</span>
            ) : null}
          </button>
          {stale ? (
            <button
              type="button"
              className="dev-upg"
              data-flag="service"
              title={t(stale)}
              aria-label={t(stale)}
              onClick={() => requestDevice(deviceId, 'service')}
            >
              <Notice />
            </button>
          ) : null}
          {add(null)}
          {deviceActions.length > 0 ? (
            <RowMenu
              handle={deviceMenu}
              label={t('sidebar.deviceMenu')}
              actions={deviceActions}
              onAction={(id) => {
                if (id === 'markRead')
                  void markReadScope(channel, replica.store, deviceId).catch((error) =>
                    showToast({
                      id: 'mark-read',
                      lifeMs: 6000,
                      tone: 'err',
                      text: () => reasonOf(error, t),
                    }),
                  )
                else if (id === 'pair') setPairing(true)
                else if (id === 'addSection') newSection()
                else if (id === 'settings') requestDevice(deviceId)
                else if (id === 'restart') restart.begin()
                else setDialog({ workspace: null })
              }}
            />
          ) : null}
          {info.card}
        </div>
        {dialogs}
        {open ? (
          <div className="dev-body">
            {device.failure ? (
              <div className="dev-note">
                <FailureNote failure={device.failure} target={device.target} onRetry={reconnect} />
              </div>
            ) : device.note ? (
              <div className="dev-note">{t.text(device.note)}</div>
            ) : null}
            {device.stale && offline && Object.keys(groups).length > 0 ? (
              <div className="dev-note">{t('sidebar.stale')}</div>
            ) : null}
            {/* 每一组的外框上写着它是哪一组（和数据副本里分组的键一样），自检按它找 */}
            {filter.length > 0 &&
            Object.keys(groups).every((group) => shown(group).length === 0) ? (
              <div className="dev-none">{t('sidebar.filter.none')}</div>
            ) : null}
            {everything()}
          </div>
        ) : null}
      </section>
    </TreeUnreadContext>
  )
}

/** 侧栏里右键点在空白处：不在任何一行、按钮、提示或菜单上 */
const blankSpot = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  !target.closest(
    '.row-line, button, a, input, textarea, [role="menu"], [popover], .band-empty, .dev-note, .sc-note, .filter-hid, .ss-more, .info-card',
  )

interface SidebarProps {
  mode: 'chat' | 'manager'
  onMode(mode: 'chat' | 'manager'): void
  managers: ManagerView[]
  devices: DeviceView[]
  selection: Selection | null
  draft: Draft | null
  /** 正开着哪一页：已归档对话、设备、设置。都没开就是 null */
  page: Page | null
  onSelect(selection: Selection): void
  /** 到新建对话页去。给了去处就带着它（工作区行上的加号），null 是按默认的来（最上面的“新对话”） */
  onCompose(wish: PlaceWish | null): void
  onPage(page: Page): void
}

export function Sidebar(props: SidebarProps) {
  const { selection, draft, page, onSelect, onCompose, onPage } = props
  const deviceIds = useKey<string[]>(keys.devices) ?? []
  const pending = useKey<number>(keys.managersPending) ?? 0
  const t = useT()
  /** 正在单独查看哪台设备上的哪一组（置顶、组、工作区）。null：照常显示全部 */
  const [focus, setFocus] = useState<{ deviceId: string; group: string } | null>(null)
  const open = useSidebarOpen()
  const autoLocate = useSidebarAutoLocate()
  const [memory, setMemory] = useState(() => rowMemory(props.mode))
  const selectedRow = memory.rows[props.mode]
  const request = memory.request
  const fromTree = useCallback(
    (next: Selection, source: RowSource) => {
      setMemory((was) => clickedRow(was, props.mode, next, source))
    },
    [props.mode],
  )
  useEffect(() => {
    setMemory((was) => navigateRows(was, props.mode, selection, autoLocate))
  }, [props.mode, selection, autoLocate])
  useEffect(() => {
    if (request) setFocus(null)
  }, [request])
  const checkProjection = useCallback<React.ContextType<typeof SidebarReveal>['checkProjection']>(
    (kind, rows, children) => {
      setMemory((was) => {
        const previous = was.rows[props.mode]
        const next = reconcileProjection(previous, kind, rows, children)
        return next === previous
          ? was
          : {
              ...was,
              rows: { ...was.rows, [props.mode]: next },
              request: autoLocate && sameSession(next, selection) ? selection : null,
            }
      })
    },
    [props.mode, selection, autoLocate],
  )
  const reveal = useMemo(
    () => ({
      request: autoLocate && open && request === selection ? request : null,
      selected: selectedRow,
      fromTree,
      checkProjection,
    }),
    [autoLocate, open, request, selection, selectedRow, fromTree, checkProjection],
  )
  const focusOn = useCallback(
    (deviceId: string) => (group: string | null) =>
      setFocus(group === null ? null : { deviceId, group }),
    [],
  )
  // 拖的东西放下了、松手了：落点的高亮收起来。被拖的那一行放下后可能已经换了地方（不在原处收不到 dragend），
  // 所以在窗口上也收一次；落在侧栏的落点上时，落点自己先处理完了才轮到这里
  useEffect(() => {
    window.addEventListener('dragend', endDrag)
    window.addEventListener('drop', endDrag)
    return () => {
      window.removeEventListener('dragend', endDrag)
      window.removeEventListener('drop', endDrag)
    }
  }, [])
  // 没开着哪一页、也没选中会话：主区域里就是新建对话页
  const composing = page === null && selection === null
  /** 顶上“+”的那份新建菜单：空白处右键也弹它 */
  const createMenu = useRef<RowMenuHandle>(null)
  const shownIds = focus && deviceIds.includes(focus.deviceId) ? [focus.deviceId] : deviceIds
  return (
    <SidebarReveal value={reveal}>
      <SidebarFrame label={t('sidebar.label')}>
        <div className="sb-top mg-sidebar-top">
          <div className="mg-mode seg">
            <button
              type="button"
              data-sidebar-mode="chat"
              aria-pressed={props.mode === 'chat'}
              onClick={() => props.onMode('chat')}
            >
              {t('manager.chat')}
            </button>
            <button
              type="button"
              data-sidebar-mode="manager"
              aria-pressed={props.mode === 'manager'}
              onClick={() => props.onMode('manager')}
            >
              {t('manager.title')}
              {pending ? <span className="pill wait">{pending}</span> : null}
            </button>
          </div>
          {props.mode === 'manager' ? (
            <>
              <button
                type="button"
                className="sb-link new"
                onClick={() =>
                  requestManagers({
                    view: 'new',
                    ...(selection
                      ? { deviceId: selection.deviceId }
                      : draft
                        ? { deviceId: draft.deviceId, workspaceId: draft.workspaceId }
                        : {}),
                  })
                }
              >
                <Plus />
                <span>{t('manager.new')}</span>
              </button>
              <TitleSearchButton />
            </>
          ) : (
            <>
              <button
                type="button"
                className={composing ? 'sb-link new on' : 'sb-link new'}
                aria-current={composing ? 'page' : undefined}
                onClick={() => onCompose(null)}
              >
                <Plus />
                <span>{t('sidebar.newSession')}</span>
              </button>
              <TitleSearchButton />
              <HarnessFilter />
              <CreateMenu handle={createMenu} onCompose={() => onCompose(null)} />
              <SidebarMore />
            </>
          )}
        </div>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: 空白处右键是“+”菜单的快捷方式，键盘走顶上的按钮 */}
        <div
          className="sb-scroll"
          onContextMenu={(event) => {
            // 只认空白处：点在条目（会话、分组、设备、提示）上的右键照旧归各自的菜单
            if (props.mode !== 'chat' || !blankSpot(event.target)) return
            event.preventDefault()
            createMenu.current?.openAt(event.clientX, event.clientY)
          }}
        >
          {props.mode === 'manager' ? (
            <ManagerSidebar
              managers={props.managers}
              devices={props.devices}
              selection={selection}
              onSelect={onSelect}
              tree={(manager) => (
                <DeviceGroup
                  deviceId={manager.deviceId}
                  managerRoot={manager.threadId}
                  selection={selection}
                  draft={null}
                  onSelect={onSelect}
                  onCompose={onCompose}
                  focus={null}
                  onFocus={focusOn(manager.deviceId)}
                />
              )}
            />
          ) : (
            <>
              {!focus ? (
                <Shortcuts
                  renderSession={(row) => <ShortcutSession props={row} onSelect={onSelect} />}
                  renderWorkspace={(head) => (
                    <PinnedWorkspaceHead props={head} draft={draft} onCompose={onCompose} />
                  )}
                  onPage={onPage}
                />
              ) : null}
              {!focus ? (
                <ProjectionGroups
                  selection={page ? null : selection}
                  render={(projection) => (
                    <ProjectedDeviceBlock
                      projection={projection}
                      draft={draft}
                      onSelect={onSelect}
                      onCompose={onCompose}
                      onFocus={focusOn(projection.block.deviceId)}
                    />
                  )}
                />
              ) : null}
              {shownIds.map((deviceId) => (
                <DeviceGroup
                  key={deviceId}
                  deviceId={deviceId}
                  selection={selection}
                  draft={draft}
                  onSelect={onSelect}
                  onCompose={onCompose}
                  focus={focus?.deviceId === deviceId ? focus.group : null}
                  onFocus={focusOn(deviceId)}
                />
              ))}
            </>
          )}
        </div>
        <SidebarFoot page={page} onPage={onPage} />
      </SidebarFrame>
    </SidebarReveal>
  )
}
