// 一台设备上的工作区和会话（相当于桌面端侧栏里这台设备的那一段）：置顶、自定义分区、各个工作区、不属于工作区的，
// 最后是已归档（展开时才去设备上取）。子会话挂在父会话下面（会话树，list.ts）。
// 整张列表只订阅分组和树这几个键（keys.groups、sections、workspaces、archived、children、nativeChildren、pressing、unread），
// 每一行自己订阅自己的摘要：一个会话有了动静只重画那一行。
// 长按会话出菜单（置顶、移出分区、移到别的工作区、改名、归档、删除），工作区标题的“⋯”出工作区的菜单；
// 下拉刷新是重新取一遍会话目录（device.refresh）。
import {
  type DeviceView,
  groupOfSection,
  keys,
  LOOSE,
  PINNED,
  type SectionView,
  type SessionChildren,
  type SessionGroups,
  type SessionSummary,
  type WorkspaceView,
} from '@litch/core'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { FlashList, type FlashListRef, type ListRenderItem } from '@shopify/flash-list'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { reasonOf } from '../../../../../packages/ui/src/app/errors.ts'
import {
  foldsKeep,
  foldsSettled,
  groupClosed,
} from '../../../../../packages/ui/src/sidebar/folds.ts'
import type { RootStackParamList } from '../../nav/routes'
import { useChannel, useKey, useServices } from '../../shell/services'
import { useT } from '../../ui/i18n'
import { Button, Empty, ErrorBanner } from '../../ui/kit/controls'
import { Confirm, Prompt, Sheet } from '../../ui/kit/overlays'
import { Screen } from '../../ui/kit/Screen'
import { useTheme } from '../../ui/theme'
import { UpdateBanner } from '../devices/UpdateBanner'
import { DeviceBanner } from './Banner'
import { foldsOf, pruneFolded, subscribeFolds, toggleFolded } from './folds'
import { buildList, type GroupHead, type ListItem, PROJECTS } from './list'
import { ArchivedHead, ArchivedNote, ArchivedRow, GroupRow, SessionRow, titleOf } from './rows'
import { type Ask, type Menu, useSheet } from './useSheet'
import { WorkspaceDialog, type WorkspaceEdit } from './WorkspaceDialog'

type Props = NativeStackScreenProps<RootStackParamList, 'Sessions'>

const NO_GROUPS: SessionGroups = {}
const NO_SECTIONS: SectionView[] = []
const NO_WORKSPACES: WorkspaceView[] = []
const NO_CHILDREN: SessionChildren = {}
const NO_IDS: string[] = []

export function SessionsScreen({ navigation, route }: Props) {
  const { deviceId } = route.params
  const t = useT()
  const theme = useTheme()
  const { c } = theme
  const channel = useChannel()
  const insets = useSafeAreaInsets()
  const device = useKey<DeviceView>(keys.device(deviceId))
  /** 没有是这台设备的会话目录还没到 */
  const listed = useKey<SessionGroups>(keys.groups(deviceId))
  const groups = listed ?? NO_GROUPS
  const sections = useKey<SectionView[]>(keys.sections(deviceId)) ?? NO_SECTIONS
  const workspaces = useKey<WorkspaceView[]>(keys.workspaces(deviceId)) ?? NO_WORKSPACES
  const archived = useKey<SessionSummary[] | null>(keys.archived(deviceId)) ?? null
  /** 父会话 → 挂在它下面的子会话（只有父会话也在列表里的才在） */
  const children = useKey<SessionChildren>(keys.children(deviceId)) ?? NO_CHILDREN
  /** 别的应用派出来的会话（Claude 桌面端起的子会话）：默认藏起来，开关在“⋯”里 */
  const nativeChildren = useKey<string[]>(keys.nativeChildren(deviceId)) ?? NO_IDS
  const showNative = useServices().prefs.nativeChildren
  /** 停下来等人的会话：藏不掉，收起的父会话下面也露着 */
  const pressing = useKey<string[]>(keys.pressing(deviceId)) ?? NO_IDS
  const unread = useKey<string[]>(keys.unread(deviceId)) ?? NO_IDS
  const online = device?.connection === 'online'
  // 工作区那一行的“＋”要设备连着；“⋯”里的事要连着或者能整理，一件都做不了就不出
  const organizable = device?.organizable === true
  const catalogUnread = useKey<string[]>(keys.catalogUnread(deviceId)) ?? []
  const canMenu = online || organizable || catalogUnread.length > 0
  /** 开合记在手机上；普通目录默认展开，置顶项目默认收起。 */
  const folds = useSyncExternalStore(subscribeFolds, () => foldsOf(deviceId))
  const collapsed = useMemo(
    () =>
      new Set([
        ...folds.closed,
        ...workspaces
          .filter((workspace) => workspace.pinned && groupClosed(folds, workspace.id, true))
          .map((workspace) => workspace.id),
      ]),
    [folds, workspaces],
  )
  const folded = useMemo(() => new Set(folds.folded), [folds.folded])
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [renaming, setRenaming] = useState<SessionSummary | null>(null)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [workspaceEdit, setWorkspaceEdit] = useState<WorkspaceEdit | null>(null)

  const items = useMemo(
    () =>
      buildList({
        groups,
        sections,
        workspaces,
        collapsed,
        archivedOpen,
        archived,
        offline: !online,
        organizable,
        children,
        hidden: showNative ? NO_IDS : nativeChildren,
        folded,
        always: (id) => pressing.includes(id) || unread.includes(id),
      }),
    [
      groups,
      sections,
      workspaces,
      collapsed,
      archivedOpen,
      archived,
      online,
      organizable,
      children,
      showNative,
      nativeChildren,
      folded,
      pressing,
      unread,
    ],
  )
  const noSessions = Object.values(groups).every((ids) => ids.length === 0)

  /** 做一件事；没做成在列表顶上说一句 */
  const act = useCallback(
    (work: Promise<unknown>) => {
      setFailure(null)
      work.catch((error: unknown) =>
        setFailure(t('session.failed', { reason: reasonOf(error, t) })),
      )
    },
    [t],
  )

  const openSession = useCallback(
    (summary: SessionSummary) =>
      navigation.navigate('Detail', {
        deviceId,
        sessionId: summary.id,
        title: titleOf(summary, t),
      }),
    [navigation, deviceId, t],
  )
  const openMenu = useCallback(
    (summary: SessionSummary) => setMenu({ kind: 'session', summary }),
    [],
  )
  const openArchived = useCallback(
    (summary: SessionSummary) => setMenu({ kind: 'archived', summary }),
    [],
  )
  const toggleGroup = useCallback(
    (key: string) =>
      toggleFolded(
        deviceId,
        'closed',
        key,
        workspaces.some((workspace) => workspace.id === key && workspace.pinned),
      ),
    [deviceId, workspaces],
  )
  /** 把一个项目在列表里亮出来：收着就展开，再滚到它那一行 */
  const listRef = useRef<FlashListRef<ListItem>>(null)
  const revealWorkspace = useCallback(
    (workspaceId: string) => {
      if (collapsed.has(workspaceId)) toggleGroup(workspaceId)
      setReveal(workspaceId)
    },
    [collapsed, toggleGroup],
  )
  const [reveal, setReveal] = useState<string | null>(null)
  useEffect(() => {
    if (!reveal) return
    const index = items.findIndex((item) => item.key === `g:${reveal}`)
    setReveal(null)
    if (index >= 0) listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0 })
  }, [reveal, items])
  const newIn = useCallback(
    (head: GroupHead) =>
      // “项目”那一行的“＋”是添加项目
      head.kind === 'projects'
        ? setWorkspaceEdit({ kind: 'add' })
        : navigation.navigate('NewSession', {
            deviceId,
            workspaceId: head.kind === 'workspace' ? head.workspace.id : null,
          }),
    [navigation, deviceId],
  )
  const workspaceOf = useCallback((head: GroupHead) => {
    if (head.kind === 'workspace') setMenu({ kind: 'workspace', workspace: head.workspace })
  }, [])
  const toggleFold = useCallback((id: string) => toggleFolded(deviceId, 'folded', id), [deviceId])
  // 会话目录和对面对过账了：删掉、归档了的会话，删掉的工作区和分区，它们收起的记录清掉
  const settled = foldsSettled(device)
  useEffect(() => {
    if (!settled || !listed) return
    const kept = [
      PINNED,
      PROJECTS,
      LOOSE,
      ...workspaces.map((entry) => entry.id),
      ...sections.map((entry) => groupOfSection(entry.id)),
    ]
    pruneFolded(deviceId, foldsKeep(listed, kept))
  }, [settled, listed, workspaces, sections, deviceId])
  const toggleArchived = useCallback(() => setArchivedOpen((open) => !open), [])
  // 展开着、还没取过、设备连着才去取（没连着的等连上）；取过之后核心自己跟着改
  const needArchived = archivedOpen && archived === null && online
  useEffect(() => {
    if (needArchived) act(channel.command('device.loadArchived', { deviceId }))
  }, [needArchived, act, channel, deviceId])

  const refresh = useCallback(() => {
    setRefreshing(true)
    setFailure(null)
    channel
      .command('device.refresh', { deviceId })
      .catch((error: unknown) => setFailure(t('session.failed', { reason: reasonOf(error, t) })))
      .finally(() => setRefreshing(false))
  }, [channel, deviceId, t])

  const renderItem: ListRenderItem<ListItem> = useCallback(
    ({ item }) => {
      switch (item.type) {
        case 'session':
          return (
            <SessionRow
              deviceId={deviceId}
              sessionId={item.id}
              depth={item.depth}
              kids={item.kids}
              folded={item.folded}
              onOpen={openSession}
              onMenu={openMenu}
              onFold={toggleFold}
            />
          )
        case 'group':
          return (
            <GroupRow
              deviceId={deviceId}
              head={item.head}
              count={item.count}
              collapsed={item.collapsed}
              inner={item.inner}
              tally={item.tally}
              onToggle={toggleGroup}
              onNew={
                ((item.head.kind === 'workspace' || item.head.kind === 'loose') && online) ||
                (item.head.kind === 'projects' && organizable)
                  ? newIn
                  : undefined
              }
              onMenu={item.head.kind === 'workspace' && canMenu ? workspaceOf : undefined}
            />
          )
        case 'archivedHead':
          return <ArchivedHead open={item.open} onToggle={toggleArchived} />
        case 'archived':
          return <ArchivedRow deviceId={deviceId} summary={item.summary} onPress={openArchived} />
        case 'archivedNote':
          return <ArchivedNote note={item.note} />
      }
    },
    [
      deviceId,
      openSession,
      openMenu,
      toggleFold,
      toggleGroup,
      newIn,
      workspaceOf,
      toggleArchived,
      openArchived,
      online,
      canMenu,
      organizable,
    ],
  )

  const sheet = useSheet({
    menu,
    device,
    workspaces,
    deviceId,
    act,
    setMenu,
    setRenaming,
    setAsk,
    setWorkspaceEdit,
    navigation,
    nativeHere: nativeChildren.length > 0,
  })

  return (
    <Screen
      title={device ? t.text(device.name) : deviceId}
      subtitle={device?.host}
      wire={device ? c.wire[device.wire] : undefined}
      actions={[
        {
          icon: 'plus',
          label: t('newSession.title'),
          testID: 'sessions:new',
          onPress: () => navigation.navigate('NewSession', { deviceId }),
        },
        {
          icon: 'more',
          label: t('sessions.more'),
          testID: 'sessions:more',
          onPress: () => setMenu({ kind: 'screen' }),
        },
      ]}
      testID="sessions"
    >
      {/* 进了会话列表就很少回首页：新版本的横条这里也出 */}
      <UpdateBanner />
      <DeviceBanner deviceId={deviceId} />
      {failure ? (
        <ErrorBanner text={failure} testID="sessions:failure" onClose={() => setFailure(null)} />
      ) : null}
      <FlashList
        ref={listRef}
        data={items}
        keyExtractor={(item) => item.key}
        // 子会话的行是另一种样子，分开回收
        getItemType={(item) => (item.type === 'session' && item.depth > 0 ? 'child' : item.type)}
        renderItem={renderItem}
        refreshing={refreshing}
        onRefresh={refresh}
        ListHeaderComponent={
          noSessions && workspaces.length === 0 ? (
            <Empty
              title={t('sessions.empty')}
              action={
                <Button
                  label={t('newSession.title')}
                  testID="sessions:empty:new"
                  onPress={() => navigation.navigate('NewSession', { deviceId })}
                />
              }
            />
          ) : null
        }
        contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
        testID="sessions:list"
      />
      <Sheet
        visible={menu !== null}
        title={sheet.title}
        actions={sheet.actions}
        onClose={() => setMenu(null)}
      />
      <Prompt
        visible={renaming !== null}
        title={t('session.rename')}
        initial={renaming ? titleOf(renaming, t) : ''}
        placeholder={t('session.nameLabel')}
        submitLabel={t('workspace.save')}
        onClose={() => setRenaming(null)}
        onSubmit={(title) => {
          if (renaming)
            act(channel.command('session.rename', { deviceId, sessionId: renaming.id, title }))
        }}
      />
      <Confirm
        visible={ask !== null}
        title={ask?.title ?? ''}
        detail={ask?.detail}
        confirmLabel={ask?.label ?? ''}
        danger
        onConfirm={() => ask?.run()}
        onClose={() => setAsk(null)}
      />
      <WorkspaceDialog
        deviceId={deviceId}
        edit={workspaceEdit}
        onClose={() => setWorkspaceEdit(null)}
        onOpen={revealWorkspace}
      />
    </Screen>
  )
}
