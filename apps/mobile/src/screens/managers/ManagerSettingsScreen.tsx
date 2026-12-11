// 手机上的经理设置：与桌面经理设置同一份可改字段——名称、经理设定、空闲压缩、任务分配和通知；
// 设备、目录、经理自己的 harness/模型/强度建好后不能改，只写出来；GitHub 分配手机只读。
// 保存补丁、空闲压缩校验与桌面共用（packages/ui/src/manager/idle-compact-draft.ts），派线模型强度用同一个校验。
import { type DeviceView, keys, type ManagerView } from '@litch/core'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { agyAccountOf } from '../../../../../packages/protocol/src/agy-accounts.mjs'
import { nameOf } from '../../../../../packages/ui/src/app/device.ts'
import { reasonOf } from '../../../../../packages/ui/src/app/errors.ts'
import { useAgyAccounts } from '../../../../../packages/ui/src/devices/hconfig/useAgyAccounts.ts'
import {
  agyRulesWillInvalidateCache,
  checkIdleCompact,
  idleCompactDraft,
  isAgyOverlayManager,
} from '../../../../../packages/ui/src/manager/idle-compact-draft.ts'
import type { RootStackParamList } from '../../nav/routes'
import { useChannel, useKey } from '../../shell/services'
import { useT } from '../../ui/i18n'
import { Button, Empty, Field, SectionLabel } from '../../ui/kit/controls'
import { KeyboardArea, KeyboardFormFooter, KeyboardFormScrollView } from '../../ui/kit/KeyboardForm'
import { Confirm } from '../../ui/kit/overlays'
import { Screen } from '../../ui/kit/Screen'
import { useTheme } from '../../ui/theme'
import { InfoLine } from '../devices/parts'
import { IdleCompactFields } from './IdleCompactSettings'
import { ManagerDispatchFields } from './ManagerDispatchFields'
import { ManagerGithubLine } from './ManagerGithubLine'
import { resetEffortLabel } from './reset'
import { managerSettingsSave } from './settings-form'

type Props = NativeStackScreenProps<RootStackParamList, 'ManagerSettings'>

export function ManagerSettingsScreen({ navigation, route }: Props) {
  const { deviceId, managerId } = route.params
  const t = useT()
  const manager = useKey<ManagerView>(keys.manager(deviceId, managerId))
  if (!manager)
    return (
      <Screen title={t('manager.settings')} testID="manager-settings">
        <Empty title={t('manager.empty')} />
      </Screen>
    )
  return <SettingsForm manager={manager} onDone={() => navigation.goBack()} />
}

function SettingsForm({ manager, onDone }: { manager: ManagerView; onDone(): void }) {
  const t = useT()
  const { c, font } = useTheme()
  const channel = useChannel()
  const device = useKey<DeviceView>(keys.device(manager.deviceId))
  const [name, setName] = useState(manager.name)
  const [rules, setRules] = useState(manager.rules)
  const [dispatch, setDispatch] = useState(manager.dispatch)
  const [contact, setContact] = useState(manager.contact)
  const [max, setMax] = useState(String(manager.dispatch.maxRunningLines))
  const [compact, setCompact] = useState(() =>
    manager.idleCompact ? idleCompactDraft(manager.idleCompact) : null,
  )
  const [busy, setBusy] = useState(false)
  const [confirmCacheMiss, setConfirmCacheMiss] = useState(false)
  const [error, setError] = useState('')
  const ownAccount = agyAccountOf(manager.threadId)
  const lineHarness = dispatch.harness ?? manager.harness
  const { roster } = useAgyAccounts(
    channel,
    manager.deviceId,
    lineHarness === 'agy' && device?.connection === 'online',
  )
  const check =
    manager.idleCompact && compact ? checkIdleCompact(compact, manager.idleCompact) : null
  const { patch, maxOk, ready } = managerSettingsSave(
    manager,
    { name, rules, dispatch, contact, max },
    check,
  )
  const maxProblem = maxOk ? undefined : t('manager.updateRequired')
  const readOnly =
    manager.status !== 'active'
      ? t(manager.status === 'ending' ? 'manager.ending' : 'manager.ended')
      : device?.connection !== 'online'
        ? t('manager.offline')
        : null
  const locked = readOnly !== null || busy
  const commitSave = async (confirmedCacheMiss = false) => {
    if (locked || !ready) return
    if (!confirmedCacheMiss && agyRulesWillInvalidateCache(manager, rules)) {
      setConfirmCacheMiss(true)
      return
    }
    setBusy(true)
    setError('')
    try {
      await channel.command('managers.update', {
        deviceId: manager.deviceId,
        managerId: manager.id,
        patch,
      })
      onDone()
    } catch (cause) {
      setError(reasonOf(cause, t))
    } finally {
      setBusy(false)
    }
  }
  const save = () => commitSave(false)
  const agyOverlay = isAgyOverlayManager(manager)
  const agyLegacyRulesChanged = manager.harness === 'agy' && !agyOverlay && rules !== manager.rules
  return (
    <Screen
      title={t('manager.settings')}
      subtitle={manager.name || t('manager.manager')}
      wire={device ? c.wire[device.wire] : undefined}
      testID="manager-settings"
    >
      <KeyboardArea>
        <KeyboardFormScrollView>
          {readOnly ? (
            <Text testID="manager-settings:readonly" style={[styles.note, { color: c.ink3 }]}>
              {readOnly}
            </Text>
          ) : null}
          <SectionLabel>{t('manager.stepBasic')}</SectionLabel>
          <View style={[styles.fields, { backgroundColor: c.panel }]}>
            <Field
              label={t('manager.name')}
              value={name}
              placeholder={t('manager.optionalName')}
              editable={!locked}
              onChangeText={setName}
              testID="manager-settings:name"
            />
            <Field
              label={t('manager.prompt')}
              value={rules}
              placeholder={t('manager.promptPlaceholder')}
              editable={!locked}
              onChangeText={setRules}
              multiline
              autoCorrect
              // 存量旧 Antigravity 会话保留创建时的规则：改了要换会话才生效；空底座会话保存前弹窗确认原地热更
              {...(agyLegacyRulesChanged ? { hint: t('manager.agyRulesNeedSession') } : {})}
              testID="manager-settings:rules"
            />
          </View>
          <SectionLabel>{t('manager.stepRuntime')}</SectionLabel>
          <View style={{ backgroundColor: c.panel }} testID="manager-settings:runtime">
            <InfoLine
              label={t('manager.device')}
              value={device ? t.text(device.name) : manager.deviceId}
            />
            <InfoLine label={t('manager.cwd')} value={manager.cwd} />
            <InfoLine label={t('manager.harness')} value={nameOf(device, manager.harness, t)} />
            <InfoLine label={t('manager.model')} value={manager.model ?? t('manager.default')} />
            <InfoLine
              label={t('manager.effort')}
              value={manager.effort ? resetEffortLabel(manager.effort, t) : t('manager.default')}
            />
            {device ? <ManagerGithubLine device={device} managerId={manager.id} /> : null}
          </View>
          {compact && check ? (
            <IdleCompactFields
              manager={manager}
              draft={compact}
              check={check}
              disabled={locked}
              onChange={setCompact}
            />
          ) : null}
          <ManagerDispatchFields
            manager={manager}
            device={device}
            dispatch={dispatch}
            contact={contact}
            max={max}
            maxProblem={maxProblem}
            ownAccount={ownAccount}
            roster={roster}
            disabled={locked}
            onDispatch={setDispatch}
            onContact={setContact}
            onMax={setMax}
          />
          {error ? (
            <Text
              testID="manager-settings:error"
              accessibilityRole="alert"
              style={[styles.note, { color: c.err, fontSize: font.size.meta }]}
            >
              {error}
            </Text>
          ) : null}
        </KeyboardFormScrollView>
        <KeyboardFormFooter>
          <Button
            label={t(busy ? 'manager.saving' : 'manager.save')}
            testID="manager-settings:save"
            busy={busy}
            disabled={locked || !ready}
            onPress={() => void save()}
          />
        </KeyboardFormFooter>
      </KeyboardArea>
      <Confirm
        visible={confirmCacheMiss}
        title={t('manager.agyCacheMissTitle')}
        detail={t('manager.agyRulesCacheMissNote')}
        confirmLabel={t('manager.agyCacheMissConfirm')}
        onConfirm={() => {
          setConfirmCacheMiss(false)
          void commitSave(true)
        }}
        onClose={() => setConfirmCacheMiss(false)}
      />
    </Screen>
  )
}

const styles = StyleSheet.create({
  fields: { paddingHorizontal: 16, paddingVertical: 8, gap: 4 },
  note: { paddingHorizontal: 16, paddingVertical: 10, lineHeight: 18 },
})
