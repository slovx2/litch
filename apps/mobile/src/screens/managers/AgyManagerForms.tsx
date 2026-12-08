import type { ManagerView } from '@litch/core'
import { useState } from 'react'
import { TextInput } from 'react-native'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
} from '../../../../../packages/protocol/src/manager.mjs'
import { reasonOf } from '../../../../../packages/ui/src/app/errors.ts'
import { useAgyAccounts } from '../../../../../packages/ui/src/devices/hconfig/useAgyAccounts.ts'
import { useChannel } from '../../shell/services'
import { useT } from '../../ui/i18n'
import { Button } from '../../ui/kit/controls'
import { InfoText, SetupSheet } from '../../ui/kit/InfoTip'
import { useTheme } from '../../ui/theme'
import { AgyAccountSelect } from '../devices/hconfig/AgyAccountSelect'

/** 手机端 Antigravity 经理与手动派线。工作线沿用设备的权限边界。 */
export function AgyManagerForm({
  deviceId,
  manager,
  onClose,
  onStarted,
}: {
  deviceId: string
  manager?: ManagerView
  onClose(): void
  onStarted(id: string): void
}) {
  const channel = useChannel()
  const t = useT()
  const { c } = useTheme()
  const { roster, error } = useAgyAccounts(channel, deviceId, true)
  const [account, setAccount] = useState<string>()
  const [lineAccount, setLineAccount] = useState<string>()
  const [name, setName] = useState('')
  const [cwd, setCwd] = useState('')
  const [task, setTask] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  const own = roster?.subscription ? (account ?? 'default') : undefined
  const enabled = manager
    ? name.trim() && task.trim()
    : roster?.subscription &&
      roster.accounts.some((row) => row.id === own && row.state === 'ready') &&
      cwd.trim()
  const start = async () => {
    if (!enabled || busy) return
    setBusy(true)
    setFailure(null)
    try {
      if (manager) {
        const result = await channel.command('session.spawn', {
          deviceId,
          parentId: manager.threadId,
          harness: 'agy',
          kind: 'fresh',
          title: name.trim(),
          prompt: task.trim(),
          wakeParent: true,
          ...(account ? { litchAgyAccountId: account } : {}),
        })
        onStarted(result.sessionId)
      } else {
        const result = await channel.command('managers.create', {
          deviceId,
          manager: {
            cwd: cwd.trim(),
            name: name.trim(),
            harness: 'agy',
            permission: null,
            model: null,
            effort: null,
            template: 'blank',
            scope: '',
            rules: '',
            firstTask: task,
            ...(own ? { litchAgyAccountId: own } : {}),
            dispatch: {
              ...MANAGER_DEFAULT_DISPATCH,
              ...(lineAccount ? { litchAgyAccountId: lineAccount } : {}),
            },
            contact: { ...MANAGER_DEFAULT_CONTACT },
          },
        })
        onStarted(result.manager.id)
      }
      onClose()
    } catch (error) {
      setFailure(error)
    } finally {
      setBusy(false)
    }
  }
  const input = (
    label: string,
    value: string,
    update: (text: string) => void,
    multiline = false,
  ) => (
    <TextInput
      placeholder={label}
      accessibilityLabel={label}
      value={value}
      onChangeText={update}
      multiline={multiline}
      style={{ padding: 10, borderColor: c.line2, borderWidth: 1, color: c.ink }}
    />
  )
  return (
    <SetupSheet visible title={t(manager ? 'tree.spawnMenu' : 'manager.new')} onClose={onClose}>
      {input(t(manager ? 'tree.dialog.title' : 'manager.name'), name, setName)}
      {!manager ? input(t('manager.cwd'), cwd, setCwd) : null}
      {input(t(manager ? 'tree.dialog.prompt' : 'manager.firstTask'), task, setTask, true)}
      {roster ? (
        <AgyAccountSelect
          roster={roster}
          value={account}
          inline
          inherit={!!manager}
          onChange={setAccount}
        />
      ) : null}
      {!manager && roster?.subscription ? (
        <>
          <InfoText>{t('manager.dispatch')}</InfoText>
          <AgyAccountSelect
            roster={roster}
            value={lineAccount}
            inline
            inherit
            onChange={setLineAccount}
          />
        </>
      ) : null}
      {error || failure ? <InfoText>{reasonOf(failure ?? error, t)}</InfoText> : null}
      <Button
        label={t(manager ? 'tree.dialog.start' : 'manager.create')}
        busy={busy}
        disabled={!enabled}
        onPress={() => void start()}
      />
    </SetupSheet>
  )
}
