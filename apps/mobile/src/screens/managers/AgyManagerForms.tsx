import type { ManagerView } from '@litch/core'
import { useState } from 'react'
import { TextInput } from 'react-native'
import { reasonOf } from '../../../../../packages/ui/src/app/errors.ts'
import { useAgyAccounts } from '../../../../../packages/ui/src/devices/hconfig/useAgyAccounts.ts'
import { useChannel } from '../../shell/services'
import { useT } from '../../ui/i18n'
import { Button } from '../../ui/kit/controls'
import { InfoText, SetupSheet } from '../../ui/kit/InfoTip'
import { useTheme } from '../../ui/theme'
import { AgyAccountSelect } from '../devices/hconfig/AgyAccountSelect'

/** 手机端 Antigravity 经理手动派线。工作线沿用设备的权限边界；新建经理在 NewManagerScreen。 */
export function AgyManagerForm({
  deviceId,
  manager,
  onClose,
  onStarted,
}: {
  deviceId: string
  manager: ManagerView
  onClose(): void
  onStarted(id: string): void
}) {
  const channel = useChannel()
  const t = useT()
  const { c } = useTheme()
  const { roster, error } = useAgyAccounts(channel, deviceId, true)
  const [account, setAccount] = useState<string>()
  const [name, setName] = useState('')
  const [task, setTask] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  const enabled = name.trim() && task.trim()
  const start = async () => {
    if (!enabled || busy) return
    setBusy(true)
    setFailure(null)
    try {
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
    <SetupSheet visible title={t('tree.spawnMenu')} onClose={onClose}>
      {input(t('tree.dialog.title'), name, setName)}
      {input(t('tree.dialog.prompt'), task, setTask, true)}
      {roster ? (
        <AgyAccountSelect roster={roster} value={account} inline inherit onChange={setAccount} />
      ) : null}
      {error || failure ? <InfoText>{reasonOf(failure ?? error, t)}</InfoText> : null}
      <Button
        label={t('tree.dialog.start')}
        busy={busy}
        disabled={!enabled}
        onPress={() => void start()}
      />
    </SetupSheet>
  )
}
