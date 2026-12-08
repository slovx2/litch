// 经理设置页的“任务分配”与“通知”两节：工作线用的 harness（Antigravity 另选账号）、模型、强度，独立工作树、
// 合并方式、并行上限，桌面通知。取值规则与桌面 ManagerForm 的任务分配页相同：没选模型、强度时跟经理一致
// （换了 harness 或账号就用那边的默认）。改动先记在草稿里，由设置页一起保存。
import type {
  Commands,
  DeviceView,
  ManagerContactSettings,
  ManagerDispatchSettings,
  ManagerView,
} from '@litch/core'
import { useState } from 'react'
import { StyleSheet, Switch, Text, View } from 'react-native'
import { useComposeOptions } from '../../detail/composer/options'
import { PickerSheet } from '../../detail/composer/PickerSheet'
import { useT } from '../../ui/i18n'
import { Field, SectionLabel, ValueRow } from '../../ui/kit/controls'
import { InfoTip } from '../../ui/kit/InfoTip'
import { useTheme } from '../../ui/theme'
import { AgyAccountSelect } from '../devices/hconfig/AgyAccountSelect'
import { resetEffortLabel } from './reset'

type Roster = Commands['agy.accounts.list']['result']
type Picking = 'harness' | 'model' | 'effort' | 'merge' | null

export function ManagerDispatchFields({
  manager,
  device,
  dispatch,
  contact,
  max,
  maxProblem,
  ownAccount,
  roster,
  disabled,
  onDispatch,
  onContact,
  onMax,
}: {
  manager: ManagerView
  device: DeviceView | undefined
  dispatch: ManagerDispatchSettings
  contact: ManagerContactSettings
  /** 并行上限的输入草稿（字），保存时再转成整数 */
  max: string
  maxProblem: string | undefined
  ownAccount: string | undefined
  roster: Roster | null
  disabled: boolean
  onDispatch(next: ManagerDispatchSettings): void
  onContact(next: ManagerContactSettings): void
  onMax(text: string): void
}) {
  const t = useT()
  const { c, font } = useTheme()
  const [picking, setPicking] = useState<Picking>(null)
  const lineHarness = dispatch.harness ?? manager.harness
  const lineAccount =
    lineHarness === 'agy' && roster?.subscription
      ? (dispatch.litchAgyAccountId ?? ownAccount ?? 'default')
      : undefined
  const options = useComposeOptions(manager.deviceId, lineHarness, undefined, lineAccount)
  const sameHarness =
    (!dispatch.harness || dispatch.harness === manager.harness) && ownAccount === lineAccount
  const followKey = sameHarness ? 'manager.same' : 'manager.default'
  const lineModel = options?.models.find((entry) =>
    dispatch.model
      ? entry.id === dispatch.model
      : sameHarness && manager.model
        ? entry.id === manager.model
        : entry.isDefault,
  )
  const ready = device?.harnesses.filter((entry) => entry.state === 'ready') ?? []
  const harnessName = (id: string) =>
    t.harness(id, device?.harnesses.find((entry) => entry.id === id)?.name)
  const modelName = (id: string) => options?.models.find((entry) => entry.id === id)?.title ?? id
  const change = (patch: Partial<ManagerDispatchSettings>) => onDispatch({ ...dispatch, ...patch })
  const open = (next: Picking) => () => {
    if (!disabled) setPicking(next)
  }
  return (
    <View>
      <SectionLabel>{t('manager.dispatch')}</SectionLabel>
      <ValueRow
        testID="manager-settings:line-harness"
        title={t('manager.lineHarness')}
        value={dispatch.harness ? harnessName(dispatch.harness) : t('manager.same')}
        onPress={open('harness')}
      />
      {lineHarness === 'agy' && roster ? (
        <AgyAccountSelect
          roster={roster}
          inherit
          value={dispatch.litchAgyAccountId}
          onChange={(id) => change({ litchAgyAccountId: id, model: null, effort: null })}
        />
      ) : null}
      <ValueRow
        testID="manager-settings:line-model"
        title={t('manager.lineModel')}
        value={dispatch.model ? modelName(dispatch.model) : t(followKey)}
        onPress={open('model')}
      />
      <ValueRow
        testID="manager-settings:line-effort"
        title={t('manager.lineEffort')}
        value={dispatch.effort ? resetEffortLabel(dispatch.effort, t) : t(followKey)}
        onPress={open('effort')}
      />
      <View style={[styles.switchRow, { backgroundColor: c.panel, borderBottomColor: c.line1 }]}>
        <View style={styles.switchLabel}>
          <Text style={{ color: c.ink, fontSize: font.size.body, flexShrink: 1 }}>
            {t('manager.worktree')}
          </Text>
          <InfoTip
            title={t('manager.worktree')}
            text={t('manager.worktreeNote')}
            testID="manager-settings:worktree-help"
          />
        </View>
        <Switch
          testID="manager-settings:worktree"
          value={dispatch.worktree}
          disabled={disabled}
          onValueChange={(worktree) => change({ worktree })}
          accessibilityLabel={t('manager.worktree')}
        />
      </View>
      <ValueRow
        testID="manager-settings:merge"
        title={t('manager.merge')}
        value={t(dispatch.merge === 'user' ? 'manager.mergeUser' : 'manager.mergeManager')}
        onPress={open('merge')}
      />
      <View style={[styles.fields, { backgroundColor: c.panel }]}>
        <Field
          label={t('manager.max')}
          value={max}
          keyboardType="number-pad"
          editable={!disabled}
          onChangeText={onMax}
          error={maxProblem}
          testID="manager-settings:max"
        />
      </View>
      <SectionLabel>{t('manager.contact')}</SectionLabel>
      <View style={[styles.switchRow, { backgroundColor: c.panel, borderBottomColor: c.line1 }]}>
        <Text style={{ flex: 1, color: c.ink, fontSize: font.size.body }}>
          {t('manager.notify')}
        </Text>
        <Switch
          testID="manager-settings:notify"
          value={contact.desktopNotification}
          disabled={disabled}
          onValueChange={(desktopNotification) => onContact({ ...contact, desktopNotification })}
          accessibilityLabel={t('manager.notify')}
        />
      </View>
      <Text style={[styles.note, { color: c.ink3 }]}>{t('manager.unanswered')}</Text>
      <PickerSheet
        visible={picking === 'harness'}
        title={t('manager.lineHarness')}
        value={dispatch.harness ?? ':same'}
        options={[
          { id: ':same', title: t('manager.same') },
          ...ready.map((entry) => ({ id: entry.id, title: harnessName(entry.id) })),
          ...(dispatch.harness && !ready.some((entry) => entry.id === dispatch.harness)
            ? [{ id: dispatch.harness, title: harnessName(dispatch.harness), disabled: true }]
            : []),
        ]}
        onPick={(id) => {
          setPicking(null)
          change({
            harness: id === ':same' ? null : id,
            litchAgyAccountId: undefined,
            model: null,
            effort: null,
          })
        }}
        onClose={() => setPicking(null)}
        testID="manager-settings:line-harness-picker"
      />
      <PickerSheet
        visible={picking === 'model'}
        title={t('manager.lineModel')}
        value={dispatch.model ?? ':follow'}
        search={t('composer.modelSearch')}
        options={[
          { id: ':follow', title: t(followKey) },
          ...(dispatch.model && !options?.models.some((entry) => entry.id === dispatch.model)
            ? [{ id: dispatch.model, title: dispatch.model }]
            : []),
          ...(options?.models ?? []).map((entry) => ({ id: entry.id, title: entry.title })),
        ]}
        onPick={(id) => {
          setPicking(null)
          change({ model: id === ':follow' ? null : id, effort: null })
        }}
        onClose={() => setPicking(null)}
        testID="manager-settings:line-model-picker"
      />
      <PickerSheet
        visible={picking === 'effort'}
        title={t('manager.lineEffort')}
        value={dispatch.effort ?? ':follow'}
        options={[
          { id: ':follow', title: t(followKey) },
          ...(dispatch.effort && !lineModel?.efforts.some((entry) => entry.id === dispatch.effort)
            ? [{ id: dispatch.effort, title: resetEffortLabel(dispatch.effort, t) }]
            : []),
          ...(lineModel?.efforts ?? []).map((entry) => ({
            id: entry.id,
            title: resetEffortLabel(entry.id, t),
          })),
        ]}
        onPick={(id) => {
          setPicking(null)
          change({ effort: id === ':follow' ? null : id })
        }}
        onClose={() => setPicking(null)}
        testID="manager-settings:line-effort-picker"
      />
      <PickerSheet
        visible={picking === 'merge'}
        title={t('manager.merge')}
        value={dispatch.merge}
        options={[
          { id: 'manager', title: t('manager.mergeManager') },
          { id: 'user', title: t('manager.mergeUser') },
        ]}
        onPick={(id) => {
          setPicking(null)
          change({ merge: id === 'user' ? 'user' : 'manager' })
        }}
        onClose={() => setPicking(null)}
        testID="manager-settings:merge-picker"
      />
    </View>
  )
}

const styles = StyleSheet.create({
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
    minHeight: 52,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  switchLabel: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  fields: { paddingHorizontal: 16, paddingVertical: 8 },
  note: { fontSize: 13, lineHeight: 18, paddingHorizontal: 16, paddingVertical: 8 },
})
