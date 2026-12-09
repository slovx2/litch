// 新会话：选 harness（设备上可用的不止一个时，一排胶囊）、建在哪（工作区、不属于任何工作区、或者自己填一个目录）、
// 模型和权限这些（没选的显示对面不带设置新建时会用的，建会话时照显示的发），写第一句话发出去。
// 建会话和发第一条消息是一条命令（session.create），成了就把这一页换成详情页；没成就把文字还回输入框。
// harness 会持续目标时第一句可以是 `/goal 要做到的事`：建好会话就设目标、不发消息（和桌面一样）。
// 建不了的时候（设备没连上、没有可用的 harness、明说的工作区不在了）当场写原因，不悄悄换去处。
// 工作区根在 git 仓库里、设备能建工作树时多一组“位置”：本地或新工作树，选了新工作树再选起点（worktree.ts）。
import {
  type DeviceView,
  type HarnessView,
  type ImageAttachment,
  keys,
  type MessageExtra,
  newSessionSettings,
  projectPermissionChoice,
  type SessionSettings,
  type WorkspaceView,
} from '@litch/core'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { useState } from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { KeyboardStickyView, useKeyboardState } from 'react-native-keyboard-controller'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { fitFrom } from '../../../../../packages/ui/src/composer/worktree-from.ts'
import { useAgyAccounts } from '../../../../../packages/ui/src/devices/hconfig/useAgyAccounts.ts'
import { acquireStore, releaseStore } from '../../core/store-cache'
import { ComposeBox, useDraft } from '../../detail/composer/ComposeBox'
import { draftKey, moveDraft } from '../../detail/composer/drafts'
import { useComposeOptions, useNewSessionDefaults } from '../../detail/composer/options'
import { PickerSheet } from '../../detail/composer/PickerSheet'
import { useProjectPermission } from '../../detail/composer/project-permission'
import { goalIntent } from '../../detail/goal/logic'
import { SlashGoal } from '../../detail/goal/SlashGoal'
import type { RootStackParamList } from '../../nav/routes'
import { useChannel, useKey, useServices } from '../../shell/services'
import { useT } from '../../ui/i18n'
import { Chip, Row, SectionLabel, ValueRow } from '../../ui/kit/controls'
import { InfoTip } from '../../ui/kit/InfoTip'
import { useKeyboardAccessoryHeight } from '../../ui/kit/KeyboardForm'
import { Prompt } from '../../ui/kit/overlays'
import { Screen } from '../../ui/kit/Screen'
import { useTheme } from '../../ui/theme'
import { AgyAccountSelect } from '../devices/hconfig/AgyAccountSelect'
import {
  lastPlace,
  pickHarness,
  recallPicks,
  recallWhere,
  remember,
  rememberWhere,
} from './remembered'
import { useBranches } from './useBranches'
import { fromOptions, worktreeParam } from './worktree'

type Props = NativeStackScreenProps<RootStackParamList, 'NewSession'>

/** 建在哪：一个工作区、不属于任何工作区（cwd 由对面定），或者自己填的一个目录 */
type Where = { kind: 'workspace'; id: string } | { kind: 'loose' } | { kind: 'dir'; path: string }

/** 建好之后最多等这么久，让会话的内容先到再切过去（切过去的第一帧就有那条消息） */
const HANDOVER_MS = 1500

export function NewSessionScreen({ navigation, route }: Props) {
  const { deviceId } = route.params
  const channel = useChannel()
  const t = useT()
  const insets = useSafeAreaInsets()
  const accessory = useKeyboardAccessoryHeight()
  const keyboard = useKeyboardState((state) => (state.isVisible ? state.height : 0))
  const lifted = keyboard > 0 ? keyboard - insets.bottom + accessory : 0
  const { c, font } = useTheme()
  const device = useKey<DeviceView>(keys.device(deviceId))
  const workspaces = useKey<WorkspaceView[]>(keys.workspaces(deviceId))
  const [where, setWhere] = useState<Where>(() => {
    const asked = route.params.workspaceId
    const id = asked === undefined ? lastPlace(deviceId) : asked
    return id ? { kind: 'workspace', id } : { kind: 'loose' }
  })
  const [asking, setAsking] = useState(false)
  const [pickingProject, setPickingProject] = useState(false)
  const [chosenHarness, setChosenHarness] = useState<string | undefined>(undefined)
  const [harnessNote, setHarnessNote] = useState<{ id: string; text: string } | null>(null)
  const [own, setOwn] = useState<{ slot: string; picks: Partial<SessionSettings> }>({
    slot: '',
    picks: {},
  })
  const [error, setError] = useState<string | null>(null)
  const draft = useDraft(draftKey(deviceId, 'new'))

  const workspaceId = where.kind === 'workspace' ? where.id : null
  const workspace = workspaces?.find((entry) => entry.id === workspaceId)
  const cwd = where.kind === 'dir' ? where.path : (workspace?.roots[0] ?? null)
  const ready = device?.harnesses.filter((entry) => entry.state === 'ready') ?? []
  const offered = device?.harnesses.filter((entry) => entry.state !== 'disabled') ?? []
  const harness = pickHarness(ready, deviceId, workspaceId, chosenHarness)
  const harnessId = harness?.id ?? ''
  const { roster } = useAgyAccounts(
    channel,
    deviceId,
    harnessId === 'agy' && device?.connection === 'online',
  )
  const [pickedAccount, setPickedAccount] = useState<{
    deviceId: string
    account?: string | undefined
  }>()
  const account =
    harnessId === 'agy' && roster?.subscription
      ? ((pickedAccount?.deviceId === deviceId ? pickedAccount.account : undefined) ??
        roster.current)
      : undefined
  const accountBlocked =
    !!account && roster?.accounts.find((row) => row.id === account)?.state !== 'ready'
  const options = useComposeOptions(deviceId, harness?.id, undefined, account)
  const defaults = useNewSessionDefaults(deviceId, harness?.id, cwd, account)
  const project = useProjectPermission(useServices(), deviceId, cwd, harnessId, options)
  /** 工作区根的分支：不是 git 仓库、设备建不了工作树时是 null，不出“位置” */
  const branches = useBranches(device, workspace ? cwd : null)
  /** 这次在页上选的位置和起点。换工作区不丢（起点按新工作区的分支对一遍）；没选过的照各工作区记下的预填 */
  const [placeChosen, setPlaceChosen] = useState<{
    spot: string
    choice: { worktree: boolean; from: string }
  } | null>(null)
  const [pickingFrom, setPickingFrom] = useState(false)
  const placeSpot = deviceId
  const placeRaw =
    placeChosen?.spot === placeSpot ? placeChosen.choice : recallWhere(deviceId, workspaceId)
  const place = { ...placeRaw, from: fitFrom(placeRaw.from, branches) }
  const inWorktree = Boolean(branches) && place.worktree
  const froms = branches ? fromOptions(branches, t) : []
  const choosePlace = (patch: Partial<typeof place>) =>
    setPlaceChosen({ spot: placeSpot, choice: { ...place, ...patch } })

  // 选过的设置只在同一台设备的同一个 harness 上作数
  const slot = `${deviceId}/${harnessId}/${account ?? ''}`
  const mine = own.slot === slot ? own.picks : {}
  const picks = { ...(options ? recallPicks(deviceId, harnessId, options) : {}), ...mine }
  delete picks.permission
  const { permission: rememberedPermission, fallback: permissionFallback } =
    projectPermissionChoice(project.permission, options)
  if (rememberedPermission) picks.permission = rememberedPermission
  const settled = options ? newSessionSettings(picks, defaults, options) : null
  const shown: SessionSettings = {
    model: settled?.model ?? null,
    effort: settled?.effort ?? null,
    speed: settled?.speed ?? null,
    permission: rememberedPermission ?? settled?.permission ?? null,
    mode: options?.plan ? (mine.mode ?? 'default') : null,
  }
  // 问到了对面的默认就把显示的几项都明着发；没问到只发选了的，免得把猜的当成选的发出去
  const sent: Partial<SessionSettings> =
    defaults && settled
      ? {
          ...picks,
          ...Object.fromEntries(Object.entries(settled).filter(([, value]) => value !== null)),
        }
      : picks
  if (shown.permission) sent.permission = shown.permission

  const missing = where.kind === 'workspace' && workspaces !== undefined && !workspace
  const blocked = !device
    ? t('newSession.noDevice')
    : device.connection === 'connecting' || device.connection === 'reconnecting'
      ? t('newSession.deviceConnecting', { name: t.text(device.name) })
      : device.connection !== 'online'
        ? t('newSession.deviceOffline', { name: t.text(device.name) })
        : !harness
          ? t('newSession.noHarness')
          : accountBlocked
            ? t('agy.noAccount')
            : missing
              ? t('newSession.workspaceGone')
              : null
  const imagesOff =
    harness?.abilities?.images === false
      ? t('composer.image.harness')
      : options?.models.find((entry) => entry.id === shown.model)?.acceptsImages === false
        ? t('composer.image.unsupported')
        : null

  const goalsAble = harness?.abilities?.goals === true
  const create = async (typed: string, images: ImageAttachment[], extras: MessageExtra[]) => {
    if (blocked) throw new Error(blocked)
    // 第一句是 /goal 加上目标（harness 会持续目标时）：建好会话就设目标，不发消息，它空闲时自己开始做
    const intent = goalIntent(typed, images.length + extras.length, goalsAble, null)
    if (intent.kind === 'refuse') throw new Error(t(intent.key))
    const goal = intent.kind === 'goal'
    const text = goal ? intent.objective : typed
    const permissionNotice = await project.persist(sent.permission)
    const { sessionId } = await channel.command('session.create', {
      deviceId,
      ...(harness ? { harness: harness.id } : {}),
      ...(account ? { litchAgyAccountId: account } : {}),
      // 归在哪个工作区明说：只按工作目录去认的话，目录在两个工作区里都算得上时会认错
      ...(workspaceId ? { workspaceId } : {}),
      cwd,
      text,
      images,
      // 打 @ 提到的会话（新建页上没有评论）
      ...(extras.length > 0 ? { extras } : {}),
      settings: sent,
      ...(goal ? { goal: true } : {}),
      // 在新工作树里建：设备先建工作树（可能要几秒），再在里面起会话
      ...(inWorktree ? { worktree: worktreeParam(place.from) } : {}),
    })
    const { mode: _thisOnce, ...kept } = sent
    remember(deviceId, workspaceId, harness?.id, kept)
    if (branches) rememberWhere(deviceId, workspaceId, place)
    // 先把会话订阅上，内容到了（或者等过了时限）再换页：详情页拿的是同一份会话存储
    const store = acquireStore(channel, deviceId, sessionId)
    await new Promise<void>((done) => {
      if (store.getMeta()) return done()
      const timer = setTimeout(finish, HANDOVER_MS)
      const stop = store.subscribeMeta(finish)
      function finish() {
        clearTimeout(timer)
        stop()
        done()
      }
    })
    const title = text.split('\n')[0]?.slice(0, 80) || undefined
    // 建会话的时候又写了、没收的那些带进新会话的输入框，不自动发；新建页清空
    moveDraft(draftKey(deviceId, 'new'), draftKey(deviceId, sessionId))
    navigation.replace('Detail', {
      deviceId,
      sessionId,
      ...(title ? { title } : {}),
      ...(permissionNotice ? { permissionNotice } : {}),
    })
    // 详情页接上了再放掉这一次
    setTimeout(() => releaseStore(store), 0)
  }

  const pickWhere = (next: Where) => {
    setError(null)
    setWhere(next)
  }
  /** 一个 harness 的小注：能用的是版本号，不能用的是原因 */
  const aboutHarness = (entry: HarnessView) =>
    entry.state === 'ready'
      ? (entry.version ?? '')
      : entry.reason
        ? t.text(entry.reason)
        : t(`harness.state.${entry.state}`)
  const harnessChip = (entry: HarnessView) => {
    const usable = entry.state === 'ready'
    const about = aboutHarness(entry)
    return (
      <Chip
        key={entry.id}
        testID={`new:harness:${entry.id}`}
        label={t.harness(entry.id, entry.name)}
        radio
        on={entry.id === harness?.id}
        dim={!usable}
        accessibilityLabel={
          about
            ? t('app.valued', { name: t.harness(entry.id, entry.name), value: about })
            : t.harness(entry.id, entry.name)
        }
        // 能用的点了就选上；不能用的点了在下面写原因。长按看版本号
        onPress={() => {
          if (usable) {
            setChosenHarness(entry.id)
            setHarnessNote(null)
          } else setHarnessNote({ id: entry.id, text: about })
        }}
        onLongPress={() =>
          setHarnessNote({ id: entry.id, text: `${t.harness(entry.id, entry.name)} ${about}` })
        }
      />
    )
  }
  const shownNote = harnessNote && offered.some((entry) => entry.id === harnessNote.id)

  return (
    <Screen
      title={t('newSession.title')}
      subtitle={device ? t.text(device.name) : deviceId}
      wire={device ? c.wire[device.wire] : undefined}
      testID="new-session"
    >
      {/* 和详情页同一个做法：整块跟着键盘在 UI 线程上平移，移出去的那一截裁在标题栏下沿；
          键盘开着时选项上面垫出同样高，翻到顶还看得全 */}
      <View style={styles.clip}>
        <KeyboardStickyView
          offset={{ closed: 0, opened: insets.bottom - accessory }}
          style={styles.body}
        >
          <ScrollView
            style={styles.body}
            contentContainerStyle={{ paddingTop: lifted }}
            keyboardShouldPersistTaps="handled"
          >
            {ready.length > 1 ? (
              <>
                <SectionLabel>{t('newSession.harness')}</SectionLabel>
                {/* 一排胶囊，放不下就横着滑；版本号和不能用的原因点了（长按）才写在下面 */}
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                  accessibilityRole="radiogroup"
                  contentContainerStyle={styles.harnesses}
                >
                  {offered.map(harnessChip)}
                </ScrollView>
                {shownNote ? (
                  <Text
                    testID="new:harness:note"
                    style={[styles.harnessNote, { color: c.ink3, fontSize: font.size.meta }]}
                  >
                    {harnessNote.text}
                  </Text>
                ) : null}
              </>
            ) : null}
            {harnessId === 'agy' ? (
              <AgyAccountSelect
                roster={roster}
                value={account}
                onChange={(account) => setPickedAccount({ deviceId, account })}
              />
            ) : null}
            <SectionLabel>{t('compose.new.where')}</SectionLabel>
            <ValueRow
              testID="new:project"
              title={t('newSession.workspace')}
              value={
                missing
                  ? t('newSession.workspaceGone.title')
                  : (workspace?.name ?? t('workspace.none'))
              }
              onPress={() => setPickingProject(true)}
            />
            <Row
              testID="new:where:dir"
              title={where.kind === 'dir' ? where.path : t('compose.new.otherDir')}
              detail={where.kind === 'dir' ? t('compose.new.dir') : undefined}
              selected={where.kind === 'dir'}
              onPress={() => setAsking(true)}
            />
            {branches && where.kind === 'workspace' ? (
              <>
                <SectionLabel
                  help={
                    <InfoTip
                      title={t('newSession.where.worktree')}
                      text={t('newSession.where.worktreeHint')}
                      testID="new:place:help"
                    />
                  }
                >
                  {t('newSession.where')}
                </SectionLabel>
                <Row
                  testID="new:place:local"
                  title={t('newSession.where.local')}
                  selected={!place.worktree}
                  onPress={() => choosePlace({ worktree: false })}
                />
                <Row
                  testID="new:place:worktree"
                  title={t('newSession.where.worktree')}
                  selected={place.worktree}
                  onPress={() => choosePlace({ worktree: true })}
                />
                {place.worktree ? (
                  <ValueRow
                    testID="new:from"
                    title={t('newSession.from')}
                    value={froms.find((entry) => entry.id === place.from)?.title ?? ''}
                    onPress={() => setPickingFrom(true)}
                  />
                ) : null}
              </>
            ) : null}
            {blocked && device ? (
              <Text testID="new:blocked" style={[styles.blocked, { color: c.err }]}>
                {blocked}
              </Text>
            ) : null}
          </ScrollView>
          <View style={{ paddingBottom: insets.bottom, backgroundColor: c.panel }}>
            <ComposeBox
              testID="new"
              fresh
              draft={draft}
              placeholder={t('compose.new.placeholder')}
              running={false}
              blocked={blocked}
              imagesOff={imagesOff}
              error={error}
              mentions={{ deviceId, sessionId: null }}
              onSend={create}
              onError={setError}
              top={
                <>
                  {permissionFallback ? <Text>{t('permission.project.fallback')}</Text> : null}
                  <SlashGoal text={draft.text} able={goalsAble} onPick={draft.setText} />
                </>
              }
              settings={{
                projectPermission: project,
                deviceId,
                harness: harnessId,
                cwd,
                fresh: true,
                options,
                settings: shown,
                onChange: (patch) => {
                  const picks = { ...mine, ...patch }
                  delete picks.permission
                  setOwn({ slot, picks })
                },
              }}
            />
          </View>
        </KeyboardStickyView>
      </View>
      <PickerSheet
        visible={pickingFrom}
        title={t('newSession.from.label')}
        value={place.from}
        options={froms}
        search={t('newSession.from.search')}
        onPick={(from) => {
          choosePlace({ from })
          setPickingFrom(false)
        }}
        onClose={() => setPickingFrom(false)}
        testID="new:from:picker"
      />
      <PickerSheet
        visible={pickingProject}
        title={t('newSession.workspace.label')}
        value={where.kind === 'dir' ? null : (workspaceId ?? ':loose')}
        options={[
          ...(missing && workspaceId
            ? [{ id: workspaceId, title: t('newSession.workspaceGone.title'), disabled: true }]
            : []),
          ...(workspaces ?? []).map((entry) => ({
            id: entry.id,
            title: entry.name,
            note: entry.roots[0],
            searchText: entry.roots.join('\n'),
          })),
          {
            id: ':loose',
            title: t('workspace.none'),
            searchText: '',
            ...(device && harness
              ? {
                  note: t('newSession.looseNote', {
                    device: t.text(device.name),
                    harness: t.harness(harness.id, harness.name),
                  }),
                }
              : {}),
          },
        ]}
        search={t('newSession.workspace.search')}
        projectSearch
        onPick={(id) => pickWhere(id === ':loose' ? { kind: 'loose' } : { kind: 'workspace', id })}
        onClose={() => setPickingProject(false)}
        testID="new:project:picker"
      />
      <Prompt
        visible={asking}
        title={t('compose.new.dirTitle')}
        initial={where.kind === 'dir' ? where.path : (cwd ?? '')}
        placeholder={t('compose.new.dirPlaceholder')}
        submitLabel={t('form.confirm')}
        onSubmit={(path) => pickWhere({ kind: 'dir', path })}
        onClose={() => setAsking(false)}
      />
    </Screen>
  )
}

const styles = StyleSheet.create({
  body: { flex: 1 },
  clip: { flex: 1, overflow: 'hidden' },
  harnesses: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingVertical: 4 },
  harnessNote: { paddingHorizontal: 16, paddingTop: 2, lineHeight: 17 },
  blocked: { paddingHorizontal: 16, paddingVertical: 12, fontSize: 14, lineHeight: 20 },
})
