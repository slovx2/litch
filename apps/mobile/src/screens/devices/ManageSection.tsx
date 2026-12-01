// 设备详情里的 harness 与设置：开着这一页才订阅这台设备的管理数据（replica.openManage，manage 主题）。
// 设备页列名称、状态与入口，启动异常时直接提供重启；独立页面显示启用和运行设置。
// 设备级的设置按分组各一块。改了的先记草稿，一块一个“保存”，一次写入全有或全无；
// 别处先改过了（版本号对不上）就不写，换成最新的值并说明。要重启才生效的，标出待重启，由用户点“重启”。
// 声明了 harnessConfig 的 harness 在独立页增加配置、账号等标签（hconfig/）。
import {
  type ChannelErrorShape,
  type DeviceView,
  type HarnessView,
  type InstallTopicView,
  keys,
  type ManageSchema,
  MODEL_RANKING_ENABLED,
  type SettingEditView,
  type SettingSpecView,
  type SettingsSnapshotView,
  type SettingsWriteResult,
} from '@litch/core'
import { useNavigation } from '@react-navigation/native'
import type { NativeStackNavigationProp } from '@react-navigation/native-stack'
import { type ReactNode, useEffect, useState } from 'react'
import { StyleSheet, Switch, Text, View } from 'react-native'
import { whyNot } from '../../../../../packages/ui/src/app/errors.ts'
import { cliPresentation } from '../../../../../packages/ui/src/devices/cli-presentation.ts'
import {
  harnessFailureText,
  harnessRecoveryAvailable,
} from '../../../../../packages/ui/src/devices/harness-failure.ts'
import type { RootStackParamList } from '../../nav/routes'
import { useBusy, useChannel, useKey, useReplica } from '../../shell/services'
import { type Translator, useT } from '../../ui/i18n'
import { Button, Loading, Row } from '../../ui/kit/controls'
import { Fold, IconButton } from '../../ui/kit/Icon'
import { InfoTip } from '../../ui/kit/InfoTip'
import { Confirm } from '../../ui/kit/overlays'
import { useTheme } from '../../ui/theme'
import { useLeaveGuard } from './hconfig/leave'
import { ModelRanking } from './ModelRanking'
import { PowerSettings } from './PowerSettings'
import { RepairCodexControl } from './RepairCodexControl'
import { type Draft, editOf, problemOf, SettingControl } from './SettingControl'

function harnessLine(harness: HarnessView, t: Translator): string {
  const state =
    harness.state === 'ready'
      ? t('harness.state.ready')
      : harness.state === 'disabled'
        ? t('harness.state.disabled')
        : t('harness.state.unavailable')
  return [harness.version, state, harnessFailureText(harness, t)].filter(Boolean).join(' · ')
}

/** 只读的 harness 列表：对面没有设置接口、或者没连着的时候 */
export function HarnessList({ device }: { device: DeviceView }) {
  const theme = useTheme()
  const t = useT()
  return device.harnesses.map((harness) => (
    <View key={harness.id} style={styles.head} testID={`harness:${harness.id}`}>
      <Text
        style={[
          styles.badge,
          { color: theme.c.ink, borderColor: theme.c.line2, borderRadius: theme.radius.s },
        ]}
      >
        {harness.badge}
      </Text>
      <View style={styles.grow}>
        <Text style={[styles.name, { color: theme.c.ink }]}>
          {t.harness(harness.id, harness.name)}
        </Text>
        <Text style={[styles.small, { color: theme.c.ink2 }]}>{harnessLine(harness, t)}</Text>
      </View>
    </View>
  ))
}

interface BlockProps {
  deviceId: string
  /** harness 标识换成给人看的名字 */
  nameOf(id: string): string
  title: string
  specs: SettingSpecView[]
  snapshot: SettingsSnapshotView
  drafts: Record<string, Draft>
  setDraft(key: string, draft: Draft): void
  clear(keys: string[]): void
  /** 默认收着；有草稿的那一块自己开着 */
  header?: ReactNode
  testID: string
  detail?: boolean
}

/** 一块设置：点标题展开，里面有草稿时出“保存” */
function Block({
  deviceId,
  nameOf,
  title,
  specs,
  snapshot,
  drafts,
  setDraft,
  clear,
  header,
  testID,
  detail = false,
}: BlockProps) {
  const theme = useTheme()
  const t = useT()
  const channel = useChannel()
  const [open, setOpen] = useState(false)
  const [saving, run] = useBusy()
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null)
  const dirty = specs.filter((spec) => drafts[spec.key] !== undefined)
  const shown = detail || open || dirty.length > 0
  const leave = useLeaveGuard(detail && dirty.length > 0)
  const save = async () => {
    if (dirty.length === 0) return true
    setSaid(null)
    if (dirty.some((spec) => problemOf(spec, drafts[spec.key], t))) {
      setSaid({ text: t('manage.save.fix'), bad: true })
      return false
    }
    const edits = dirty
      .map((spec) => editOf(spec, drafts[spec.key]))
      .filter((edit): edit is SettingEditView => edit !== null)
    try {
      const result: SettingsWriteResult = await run(
        channel.command('device.settings.write', {
          deviceId,
          expectedVersion: snapshot.version,
          edits,
        }),
      )
      clear(dirty.map((spec) => spec.key))
      setSaid({
        text:
          result.pendingRestart.length > 0
            ? t('manage.saved.pending', { names: result.pendingRestart.map(nameOf).join('、') })
            : result.restarted.length > 0
              ? t('manage.saved.restarted', { names: result.restarted.map(nameOf).join('、') })
              : t('manage.saved'),
        bad: false,
      })
      return true
    } catch (failed) {
      const conflict = (failed as { code?: string } | null)?.code === 'conflict'
      if (conflict) clear(dirty.map((spec) => spec.key))
      setSaid({
        text: conflict
          ? t('manage.save.conflict')
          : t('manage.save.failed', { reason: whyNot(failed, t) }),
        bad: true,
      })
      return false
    }
  }
  leave.current = save
  return (
    <View style={[styles.block, { borderBottomColor: theme.c.line1 }]} testID={testID}>
      {header}
      {specs.length > 0 && !detail ? (
        <Fold
          open={shown}
          onToggle={() => setOpen(!open)}
          testID={`${testID}:fold`}
          style={styles.foldRow}
        >
          <Text style={[styles.fold, { color: theme.c.ink2 }]}>{title}</Text>
        </Fold>
      ) : null}
      {shown
        ? specs.map((spec) => (
            <SettingControl
              deviceId={deviceId}
              key={spec.key}
              spec={spec}
              value={snapshot.values[spec.key] ?? null}
              draft={drafts[spec.key]}
              onDraft={(next) => setDraft(spec.key, next)}
            />
          ))
        : null}
      {dirty.length > 0 ? (
        <View style={styles.save}>
          <Button
            kind="plain"
            label={t('manage.discard')}
            onPress={() => clear(dirty.map((spec) => spec.key))}
          />
          <Button
            label={t('manage.save')}
            busy={saving}
            testID={`${testID}:save`}
            onPress={() => void save()}
          />
        </View>
      ) : null}
      {said ? (
        <Text style={[styles.note, { color: said.bad ? theme.c.err : theme.c.ok }]}>
          {said.text}
        </Text>
      ) : null}
    </View>
  )
}

/** 设备页显示入口，独立运行设置页显示启用开关（立刻写）与重启。 */
function HarnessHead({
  deviceId,
  harness,
  enable,
  snapshot,
  detail = false,
  install,
}: {
  deviceId: string
  harness: HarnessView
  enable: SettingSpecView | null
  snapshot: SettingsSnapshotView
  detail?: boolean
  install?: InstallTopicView
}) {
  const theme = useTheme()
  const t = useT()
  const channel = useChannel()
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>()
  const [writing, runWrite] = useBusy()
  const [restarting, runRestart] = useBusy()
  const [busyAsk, setBusyAsk] = useState(false)
  const [copiesOpen, setCopiesOpen] = useState(false)
  const { selected, candidates } = cliPresentation(
    harness.cli,
    install?.versions?.find((entry) => entry.harness === harness.id)?.candidates,
  )
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null)
  const pending = snapshot.pendingRestart.includes(harness.id)
  const on = enable ? snapshot.values[enable.key] === true : null
  const toggle = async (next: boolean) => {
    if (!enable) return
    setSaid(null)
    try {
      await runWrite(
        channel.command('device.settings.write', {
          deviceId,
          expectedVersion: snapshot.version,
          edits: [{ key: enable.key, value: next }],
        }),
      )
    } catch (failed) {
      setSaid({ text: t('manage.save.failed', { reason: whyNot(failed, t) }), bad: true })
    }
  }
  const restart = async (force: boolean) => {
    setBusyAsk(false)
    setSaid(null)
    try {
      const result = await runRestart(
        channel.command('device.harness.restart', { deviceId, harness: harness.id, force }),
      )
      setSaid(
        result.running
          ? {
              text: t('manage.restart.done', { name: t.harness(harness.id, harness.name) }),
              bad: false,
            }
          : {
              text: t('manage.restart.down', {
                name: t.harness(harness.id, harness.name),
                reason: result.text ? t.said(result.text) : '',
              }),
              bad: true,
            },
      )
    } catch (failed) {
      if (!force && (failed as { code?: string } | null)?.code === 'busy') {
        setBusyAsk(true)
        return
      }
      setSaid({
        text: t('manage.restart.failed', {
          name: t.harness(harness.id, harness.name),
          reason: whyNot(failed, t),
        }),
        bad: true,
      })
    }
  }
  const feedback = (
    <>
      {said ? (
        <Text style={[styles.note, { color: said.bad ? theme.c.err : theme.c.ok }]}>
          {said.text}
        </Text>
      ) : null}
      <Confirm
        visible={busyAsk}
        danger
        title={t('manage.restart.busy.title', { name: t.harness(harness.id, harness.name) })}
        detail={t('manage.restart.busy.note')}
        confirmLabel={t('manage.restart.busy.yes')}
        onConfirm={() => void restart(true)}
        onClose={() => setBusyAsk(false)}
      />
    </>
  )
  if (!detail) {
    const recoverable = harnessRecoveryAvailable(harness)
    const failure = recoverable ? harnessFailureText(harness, t) : null
    return (
      <View>
        {/* 启动异常时原因进第二行（两行截断，全文在独立页），重启是行尾的小图标，不另起整行按钮 */}
        <Row
          title={t.harness(harness.id, harness.name)}
          meta={
            harness.down === 'notInstalled'
              ? t('install.notInstalled')
              : t(`harness.state.${harness.state}`)
          }
          detail={
            [pending ? t('manage.pending') : null, failure].filter(Boolean).join('\n') || undefined
          }
          testID={`harness:${harness.id}:settings`}
          trail="forward"
          right={
            recoverable ? (
              <IconButton
                icon="reload"
                size={18}
                label={t('manage.restart')}
                busy={restarting}
                disabled={restarting}
                testID={`harness:${harness.id}:restart`}
                onPress={() => void restart(false)}
              />
            ) : undefined
          }
          onPress={() =>
            navigation.navigate('HarnessSettings', {
              deviceId,
              harness: harness.id,
              name: t.harness(harness.id, harness.name),
            })
          }
        />
        <RepairCodexControl deviceId={deviceId} harness={harness} />
        {feedback}
      </View>
    )
  }
  // 运行设置页只回答三件事：现在什么状态、要不要重启、能不能启停。CLI 路径和其他安装收进“详细信息”
  const urgent = pending || harness.state === 'unavailable'
  return (
    <View>
      <View style={styles.head} testID={`harness:${harness.id}`}>
        <Text
          style={[
            styles.badge,
            { color: theme.c.ink, borderColor: theme.c.line2, borderRadius: theme.radius.s },
          ]}
        >
          {harness.badge}
        </Text>
        <View style={styles.grow}>
          <View style={styles.nameRow}>
            <Text style={[styles.name, { color: theme.c.ink }]}>
              {t.harness(harness.id, harness.name)}{' '}
              <Text
                style={[styles.small, { color: theme.c.ink2 }]}
                testID={`harness:${harness.id}:version`}
              >
                {[harness.version, t(`harness.state.${harness.state}`)].filter(Boolean).join(' · ')}
              </Text>
              {pending ? (
                <Text style={{ color: theme.c.wait }}> · {t('manage.pending')}</Text>
              ) : null}
            </Text>
            {pending ? (
              <InfoTip
                title={t('manage.pending')}
                text={t('manage.pending.note', { name: t.harness(harness.id, harness.name) })}
                testID={`harness:${harness.id}:pending`}
              />
            ) : null}
          </View>
          {harnessFailureText(harness, t) ? (
            <Text
              selectable
              style={[styles.small, { color: theme.c.ink2 }]}
              testID={`harness:${harness.id}:failure`}
            >
              {harnessFailureText(harness, t)}
            </Text>
          ) : null}
        </View>
        {enable && on !== null ? (
          <Switch
            accessibilityLabel={t('devices.manage.enable')}
            testID={`harness:${harness.id}:enable`}
            value={on}
            disabled={writing}
            onValueChange={(next) => void toggle(next)}
            trackColor={{ true: theme.c.accent, false: theme.c.line2 }}
          />
        ) : null}
      </View>
      <View style={styles.actions}>
        <Button
          kind={urgent ? 'solid' : 'plain'}
          label={t(restarting ? 'manage.restarting' : 'manage.restart')}
          spoken={
            on === false ? `${t('manage.restart')} · ${t('harness.state.disabled')}` : undefined
          }
          busy={restarting}
          disabled={on === false || restarting}
          testID={`harness:${harness.id}:restart`}
          onPress={() => void restart(false)}
        />
      </View>
      {feedback}
      <RepairCodexControl deviceId={deviceId} harness={harness} />
      {selected || candidates.length ? (
        <View style={styles.runtime} testID={`harness:${harness.id}:runtime`}>
          <Fold
            open={copiesOpen}
            onToggle={() => setCopiesOpen(!copiesOpen)}
            testID={`harness:${harness.id}:details`}
          >
            <Text style={[styles.fold, { color: theme.c.ink2 }]}>{t('help.details')}</Text>
          </Fold>
          {copiesOpen ? (
            <>
              <Text
                selectable
                style={[styles.small, { color: theme.c.ink2, fontFamily: theme.font.mono }]}
              >
                {t(harness.cli ? 'harness.runtime.actual' : 'harness.runtime.selected')}{' '}
                {selected
                  ? `${selected.version || t('devices.harness.unknown')} · ${selected.path}`
                  : t('harness.runtime.none')}
              </Text>
              {candidates.length > 1 ? (
                <Text style={[styles.small, { color: theme.c.ink3 }]}>
                  {t('harness.runtime.candidates')}
                </Text>
              ) : null}
              {candidates.length > 1
                ? candidates.map((candidate) => (
                    <Text
                      key={candidate.path}
                      selectable
                      style={[styles.small, { color: theme.c.ink2, fontFamily: theme.font.mono }]}
                    >
                      {candidate.version || t('devices.harness.unknown')} · {candidate.path}
                      {candidate.selected
                        ? ` · ${t(harness.cli ? 'harness.runtime.inUse' : 'harness.runtime.chosen')}`
                        : ''}
                    </Text>
                  ))
                : null}
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

const belongsTo = (spec: SettingSpecView, harness: string) =>
  spec.scope.kind === 'harness' && spec.scope.harness === harness

export function ManageSection({
  device,
  harnessId,
  revealRanking = false,
}: {
  device: DeviceView
  harnessId?: string
  /** 展开模型等级排序（越级提示里的跳转） */
  revealRanking?: boolean
}) {
  const channel = useChannel()
  const [install, setInstall] = useState<InstallTopicView>()
  useEffect(() => {
    if (!device.install || device.connection !== 'online') {
      setInstall(undefined)
      return
    }
    return channel.subscribe(
      { kind: 'install', deviceId: device.id },
      {
        snapshot: setInstall,
        delta: (ops) => {
          const last = ops.at(-1)
          if (last) setInstall(last.view)
        },
        error: () => setInstall(undefined),
      },
    )
  }, [channel, device.id, device.install, device.connection])
  const replica = useReplica()
  const theme = useTheme()
  const t = useT()
  const deviceId = device.id
  const [attempt, setAttempt] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt 变了就是要重新订阅
  useEffect(() => replica.openManage(deviceId), [replica, deviceId, attempt])
  const schema = useKey<ManageSchema>(keys.manage(deviceId))
  const snapshot = useKey<SettingsSnapshotView>(keys.manageSnapshot(deviceId))
  const error = useKey<ChannelErrorShape>(keys.manageError(deviceId))
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  if (error) {
    return (
      <View style={styles.block}>
        <Text style={[styles.note, { color: theme.c.err }]}>
          {t('manage.unreadable', { reason: whyNot(error, t) })}
        </Text>
        <View style={styles.actions}>
          <Button kind="plain" label={t('app.retry')} onPress={() => setAttempt((n) => n + 1)} />
        </View>
      </View>
    )
  }
  if (!schema || !snapshot) {
    return (
      <View style={styles.busy}>
        <Loading text={t('manage.loading')} />
      </View>
    )
  }
  const setDraft = (key: string, draft: Draft) =>
    setDrafts((before) => {
      const next = { ...before }
      if (draft === undefined) delete next[key]
      else next[key] = draft
      return next
    })
  const clear = (keys: string[]) =>
    setDrafts((before) => {
      const next = { ...before }
      for (const key of keys) delete next[key]
      return next
    })
  const nameOf = (id: string) =>
    t.harness(id, device.harnesses.find((harness) => harness.id === id)?.name)
  const shared = { deviceId, nameOf, snapshot, drafts, setDraft, clear }
  if (harnessId) {
    const harness = device.harnesses.find((entry) => entry.id === harnessId)
    const specs = schema.settings.filter((spec) => belongsTo(spec, harnessId))
    const enable = specs.find((spec) => spec.role === 'enable' && spec.type === 'boolean') ?? null
    return (
      <Block
        {...shared}
        detail
        title={t('hc.tab.runtime')}
        testID={`manage:${harnessId}`}
        specs={specs.filter((spec) => spec !== enable)}
        header={
          harness ? (
            <HarnessHead
              deviceId={deviceId}
              harness={harness}
              enable={enable}
              snapshot={snapshot}
              detail
              install={install}
            />
          ) : null
        }
      />
    )
  }
  const deviceSpecs = schema.settings.filter((spec) => spec.scope.kind === 'device')
  const groups = schema.groups.filter((group) => group.scope.kind === 'device')
  const loose = deviceSpecs.filter((spec) => !groups.some((group) => group.id === spec.group))
  return (
    <View testID="manage">
      {MODEL_RANKING_ENABLED && device.modelRanking && (
        <ModelRanking device={device} reveal={revealRanking} />
      )}
      {device.harnesses.map((harness) => {
        const specs = schema.settings.filter((spec) => belongsTo(spec, harness.id))
        const enable =
          specs.find((spec) => spec.role === 'enable' && spec.type === 'boolean') ?? null
        return (
          <HarnessHead
            key={harness.id}
            deviceId={deviceId}
            harness={harness}
            enable={enable}
            snapshot={snapshot}
          />
        )
      })}
      {groups.map((group) => {
        const specs = deviceSpecs.filter((spec) => spec.group === group.id)
        if (specs.length === 0) return null
        if (group.id === 'power')
          return (
            <View key={group.id}>
              {/* 只阻止空闲休眠、仍会熄屏锁屏这条边界写在组的说明里（问号），状态行不再重复 */}
              <View style={styles.groupHead}>
                <Text style={[styles.groupTitle, { color: theme.c.ink2 }]}>
                  {t.said(group.title)}
                </Text>
                {group.description ? (
                  <InfoTip
                    title={t.said(group.title)}
                    text={t.said(group.description)}
                    testID={`manage:group:${group.id}:help`}
                  />
                ) : null}
              </View>
              <PowerSettings deviceId={deviceId} specs={specs} snapshot={snapshot} />
            </View>
          )
        return (
          <Block
            key={group.id}
            {...shared}
            testID={`manage:group:${group.id}`}
            title={t.said(group.title)}
            specs={specs}
          />
        )
      })}
      {loose.length > 0 ? (
        <Block
          {...shared}
          testID="manage:group:other"
          title={t('manage.group.other')}
          specs={loose}
        />
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  block: { borderBottomWidth: 1, paddingBottom: 8 },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  badge: { borderWidth: 1, paddingHorizontal: 4, fontSize: 12, fontWeight: '700' },
  grow: { flex: 1, minWidth: 0 },
  name: { fontSize: 15, fontWeight: '600' },
  small: { fontSize: 12, lineHeight: 17 },
  runtime: { paddingHorizontal: 16, paddingVertical: 10, gap: 3 },
  fold: { fontSize: 13 },
  foldRow: { paddingHorizontal: 16 },
  groupTitle: { fontSize: 13, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 4 },
  groupHead: { flexDirection: 'row', alignItems: 'center', paddingRight: 16 },
  nameRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  actions: { flexDirection: 'row', gap: 10, paddingHorizontal: 16 },
  save: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, paddingHorizontal: 16 },
  note: { fontSize: 13, lineHeight: 18, paddingHorizontal: 16, paddingVertical: 6 },
  busy: { paddingHorizontal: 16, paddingVertical: 2 },
})
