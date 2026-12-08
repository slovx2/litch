// 手机上新建经理：设备、经理用的 harness（Antigravity 另选账号）、项目或目录、模型强度权限，名称、首个任务和经理设定。
// 任务分配与通知取默认值，建好后在经理设置里改。可选的设备是在线且支持经理功能的（与桌面新建表单同一口径）。
import {
  type DeviceView,
  keys,
  newSessionSettings,
  projectPermissionChoice,
  type SessionSettings,
  type WorkspaceView,
} from '@litch/core'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { MANAGER_DEFAULT_DISPATCH } from '../../../../../packages/protocol/src/manager.mjs'
import { reasonOf } from '../../../../../packages/ui/src/app/errors.ts'
import { defaultHarness } from '../../../../../packages/ui/src/composer/new-place.ts'
import { useAgyAccounts } from '../../../../../packages/ui/src/devices/hconfig/useAgyAccounts.ts'
import { managerStepError } from '../../../../../packages/ui/src/manager/form-steps.ts'
import { useComposeOptions, useNewSessionDefaults } from '../../detail/composer/options'
import { PickerSheet } from '../../detail/composer/PickerSheet'
import { useProjectPermission } from '../../detail/composer/project-permission'
import { SettingsBar } from '../../detail/composer/SettingsBar'
import type { RootStackParamList } from '../../nav/routes'
import { useChannel, useKey, useKeys, useServices } from '../../shell/services'
import { useT } from '../../ui/i18n'
import { Button, Chip, Field, Row, SectionLabel, ValueRow } from '../../ui/kit/controls'
import { KeyboardArea, KeyboardFormFooter, KeyboardFormScrollView } from '../../ui/kit/KeyboardForm'
import { Prompt } from '../../ui/kit/overlays'
import { Screen } from '../../ui/kit/Screen'
import { PathPicker } from '../../ui/PathPicker'
import { useTheme } from '../../ui/theme'
import { AgyAccountSelect } from '../devices/hconfig/AgyAccountSelect'
import { newManagerDraft } from './settings-form'

type Props = NativeStackScreenProps<RootStackParamList, 'NewManager'>

/** 在哪建：项目（取它的根目录）或自己填的目录。都没选时取第一个有根目录的项目 */
type Where = { workspaceId: string | null; cwd: string } | null

export function NewManagerScreen({ navigation, route }: Props) {
  const t = useT()
  const { c, font } = useTheme()
  const channel = useChannel()
  const services = useServices()
  const ids = useKey<string[]>(keys.devices) ?? []
  const views = useKeys<DeviceView>(ids.map((id) => keys.device(id)))
  const available = useKeys<boolean | null>(ids.map((id) => keys.managersAvailable(id)))
  const eligible = views.filter(
    (view, index): view is DeviceView => view?.connection === 'online' && available[index] === true,
  )
  const [chosenDevice, setChosenDevice] = useState(route.params.deviceId)
  const device = eligible.find((entry) => entry.id === chosenDevice) ?? eligible[0] ?? undefined
  const deviceId = device?.id ?? ''
  const workspaces = useKey<WorkspaceView[]>(keys.workspaces(deviceId)) ?? []
  const ready = device?.harnesses.filter((entry) => entry.state === 'ready') ?? []
  const [chosenHarness, setChosenHarness] = useState<string>()
  const harness = defaultHarness(ready, [chosenHarness])
  const harnessId = harness?.id ?? ''
  const [chosenAccount, setChosenAccount] = useState<string>()
  const { roster } = useAgyAccounts(channel, deviceId, harnessId === 'agy')
  const account =
    harnessId === 'agy' && roster?.subscription ? (chosenAccount ?? 'default') : undefined
  const [where, setWhere] = useState<Where>(null)
  const first = workspaces.find((entry) => entry.roots[0])
  const place = where ?? { workspaceId: first?.id ?? null, cwd: first?.roots[0] ?? '' }
  const workspace = workspaces.find((entry) => entry.id === place.workspaceId)
  const cwd = workspace?.roots[0] ?? place.cwd
  const [name, setName] = useState('')
  const [firstTask, setFirstTask] = useState('')
  const [rules, setRules] = useState('')
  const [picks, setPicks] = useState<{ slot: string; value: Partial<SessionSettings> }>({
    slot: '',
    value: {},
  })
  // 选过的模型、强度只在同一台设备、同一个 harness 和账号上作数
  const slot = `${deviceId}/${harnessId}/${account ?? ''}`
  const mine = picks.slot === slot ? picks.value : {}
  const options = useComposeOptions(deviceId, harnessId || undefined, undefined, account)
  const defaults = useNewSessionDefaults(deviceId, harnessId || undefined, cwd || null, account)
  const project = useProjectPermission(services, deviceId, cwd, harnessId, options)
  const { permission: remembered, fallback } = projectPermissionChoice(project.permission, options)
  const settled = options ? newSessionSettings(mine, defaults, options) : null
  const permission = remembered ?? settled?.permission ?? null
  const shown: SessionSettings = {
    model: settled?.model ?? mine.model ?? null,
    effort: settled?.effort ?? mine.effort ?? null,
    speed: null,
    permission,
    mode: null,
  }
  const [picking, setPicking] = useState<'device' | 'workspace' | null>(null)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const accountBlocked =
    !!account && roster?.accounts.find((row) => row.id === account)?.state !== 'ready'
  const blocked = !device
    ? t('manager.noDevice')
    : !harness
      ? t('manager.harnessRequired')
      : accountBlocked
        ? t('agy.noAccount')
        : null
  const create = async () => {
    if (blocked || busy) return
    const issue = managerStepError('runtime', {
      cwd,
      harnessReady: true,
      maxRunningLines: MANAGER_DEFAULT_DISPATCH.maxRunningLines,
    })
    if (issue) {
      setError(t(issue))
      return
    }
    setBusy(true)
    setError('')
    try {
      await project.persist(permission)
      const result = await channel.command('managers.create', {
        deviceId,
        manager: newManagerDraft({
          name,
          cwd,
          harness: harnessId,
          model: mine.model ?? null,
          effort: mine.effort ?? null,
          permission,
          rules,
          firstTask,
          account,
        }),
      })
      navigation.replace('ManagerConsole', { deviceId, managerId: result.manager.id })
    } catch (cause) {
      setError(reasonOf(cause, t))
    } finally {
      setBusy(false)
    }
  }
  const ownDir = place.workspaceId === null && place.cwd !== ''
  return (
    <Screen
      title={t('manager.new')}
      subtitle={device ? t.text(device.name) : undefined}
      wire={device ? c.wire[device.wire] : undefined}
      testID="new-manager"
    >
      <KeyboardArea>
        <KeyboardFormScrollView>
          <View style={styles.fields}>
            <Field
              label={t('manager.name')}
              value={name}
              placeholder={t('manager.optionalName')}
              onChangeText={setName}
              testID="new-manager:name"
            />
            <Field
              label={t('manager.firstTask')}
              value={firstTask}
              placeholder={t('manager.firstPlaceholder')}
              onChangeText={setFirstTask}
              multiline
              autoCorrect
              testID="new-manager:first-task"
            />
            <Field
              label={t('manager.prompt')}
              value={rules}
              placeholder={t('manager.promptPlaceholder')}
              onChangeText={setRules}
              multiline
              autoCorrect
              testID="new-manager:rules"
            />
          </View>
          <SectionLabel>{t('manager.stepRuntime')}</SectionLabel>
          {eligible.length > 1 ? (
            <ValueRow
              testID="new-manager:device"
              title={t('manager.device')}
              value={device ? t.text(device.name) : ''}
              onPress={() => setPicking('device')}
            />
          ) : null}
          {ready.length ? (
            <>
              <Text style={[styles.label, { color: c.ink2 }]}>{t('manager.harness')}</Text>
              <View accessibilityRole="radiogroup" style={styles.chips}>
                {ready.map((entry) => (
                  <Chip
                    key={entry.id}
                    testID={`new-manager:harness:${entry.id}`}
                    label={t.harness(entry.id, entry.name)}
                    radio
                    on={entry.id === harnessId}
                    onPress={() => {
                      setChosenHarness(entry.id)
                      setChosenAccount(undefined)
                    }}
                  />
                ))}
              </View>
            </>
          ) : null}
          {harnessId === 'agy' ? (
            <AgyAccountSelect roster={roster} value={account} onChange={setChosenAccount} />
          ) : null}
          <ValueRow
            testID="new-manager:workspace"
            title={t('manager.workspace')}
            value={workspace?.name ?? t('workspace.none')}
            onPress={() => setPicking('workspace')}
          />
          <Row
            testID="new-manager:dir"
            title={ownDir ? place.cwd : t('compose.new.otherDir')}
            detail={ownDir ? t('manager.cwd') : undefined}
            selected={ownDir}
            onPress={() => setAsking(true)}
          />
          {device ? (
            <View style={styles.picker}>
              <PathPicker
                deviceId={deviceId}
                value={cwd}
                kind="directory"
                onPick={(path) => setWhere({ workspaceId: null, cwd: path })}
              />
            </View>
          ) : null}
          <View style={styles.bar}>
            <SettingsBar
              fresh
              projectPermission={project}
              deviceId={deviceId}
              harness={harnessId}
              cwd={cwd}
              // 经理的设置里没有速度和计划模式
              options={
                options
                  ? {
                      ...options,
                      plan: false,
                      models: options.models.map((entry) => ({ ...entry, speeds: [] })),
                    }
                  : null
              }
              settings={shown}
              onChange={(patch) => {
                const { mode: _mode, speed: _speed, permission: _permission, ...rest } = patch
                setPicks({ slot, value: { ...mine, ...rest } })
              }}
            />
          </View>
          {fallback ? (
            <Text style={[styles.note, { color: c.ink3 }]}>{t('permission.project.fallback')}</Text>
          ) : null}
          {blocked || error ? (
            <Text
              testID="new-manager:error"
              accessibilityRole="alert"
              style={[styles.note, { color: c.err, fontSize: font.size.meta }]}
            >
              {blocked ?? error}
            </Text>
          ) : null}
        </KeyboardFormScrollView>
        <KeyboardFormFooter>
          <Button
            label={t(busy ? 'manager.creating' : 'manager.create')}
            testID="new-manager:create"
            busy={busy}
            disabled={blocked !== null}
            onPress={() => void create()}
          />
        </KeyboardFormFooter>
      </KeyboardArea>
      <PickerSheet
        visible={picking === 'device'}
        title={t('manager.device')}
        value={deviceId}
        options={eligible.map((entry) => ({
          id: entry.id,
          title: t.text(entry.name),
          note: entry.host,
        }))}
        onPick={(id) => {
          setPicking(null)
          setChosenDevice(id)
          setChosenHarness(undefined)
          setChosenAccount(undefined)
          setWhere(null)
        }}
        onClose={() => setPicking(null)}
        testID="new-manager:devices"
      />
      <PickerSheet
        visible={picking === 'workspace'}
        title={t('manager.workspace')}
        value={place.workspaceId ?? ':none'}
        options={[
          ...workspaces.map((entry) => ({
            id: entry.id,
            title: entry.name,
            note: entry.roots[0] ?? null,
            searchText: entry.roots.join('\n'),
          })),
          { id: ':none', title: t('workspace.none'), searchText: '' },
        ]}
        search={t('newSession.workspace.search')}
        projectSearch
        onPick={(id) => {
          setPicking(null)
          const picked = workspaces.find((entry) => entry.id === id)
          setWhere(
            picked
              ? { workspaceId: picked.id, cwd: picked.roots[0] ?? '' }
              : { workspaceId: null, cwd: place.workspaceId ? '' : place.cwd },
          )
        }}
        onClose={() => setPicking(null)}
        testID="new-manager:workspaces"
      />
      <Prompt
        visible={asking}
        title={t('manager.cwd')}
        initial={cwd}
        placeholder={t('compose.new.dirPlaceholder')}
        submitLabel={t('form.confirm')}
        onSubmit={(path) => setWhere({ workspaceId: null, cwd: path.trim() })}
        onClose={() => setAsking(false)}
      />
    </Screen>
  )
}

const styles = StyleSheet.create({
  fields: { paddingHorizontal: 16, paddingVertical: 8, gap: 4 },
  label: {
    fontSize: 13,
    fontWeight: '500',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 6,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 6,
  },
  picker: { paddingHorizontal: 16, paddingTop: 10 },
  bar: { paddingTop: 10 },
  note: { paddingHorizontal: 16, paddingVertical: 8, lineHeight: 18 },
})
