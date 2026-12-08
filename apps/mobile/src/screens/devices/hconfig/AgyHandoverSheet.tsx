import { useState } from 'react'
import { TextInput } from 'react-native'
import { agyAccountOf } from '../../../../../../packages/protocol/src/agy-accounts.mjs'
import { reasonOf } from '../../../../../../packages/ui/src/app/errors.ts'
import { useAgyAccounts } from '../../../../../../packages/ui/src/devices/hconfig/useAgyAccounts.ts'
import { useChannel } from '../../../shell/services'
import { useT } from '../../../ui/i18n'
import { Button } from '../../../ui/kit/controls'
import { InfoText, SetupSheet } from '../../../ui/kit/InfoTip'
import { useTheme } from '../../../ui/theme'
import { AgyAccountSelect } from './AgyAccountSelect'

export function AgyHandoverSheet({
  deviceId,
  sessionId,
  onClose,
  onStarted,
}: {
  deviceId: string
  sessionId: string
  onClose(): void
  onStarted(id: string): void
}) {
  const t = useT()
  const { c } = useTheme()
  const channel = useChannel()
  const { roster, error } = useAgyAccounts(channel, deviceId, true)
  const [picked, setPicked] = useState<string>()
  const [summary, setSummary] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  const source = agyAccountOf(sessionId)
  const choices = roster?.accounts.filter((row) => row.id !== source && row.state === 'ready') ?? []
  const account = picked ?? choices[0]?.id
  const send = async () => {
    if (!account || !summary.trim() || busy) return
    setBusy(true)
    setFailure(null)
    try {
      const result = await channel.command('session.agyAccountHandover', {
        deviceId,
        threadId: sessionId,
        litchAgyAccountId: account,
        summary,
      })
      onClose()
      onStarted(result.sessionId)
    } catch (error) {
      setFailure(error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <SetupSheet visible title={t('agy.handover')} onClose={onClose}>
      {choices.length && roster ? (
        <AgyAccountSelect
          roster={{ ...roster, subscription: true }}
          inline
          value={account}
          omit={source}
          onChange={setPicked}
        />
      ) : (
        <InfoText>{t('agy.noAccount')}</InfoText>
      )}
      <InfoText>{t('agy.handoverHint')}</InfoText>
      <TextInput
        multiline
        value={summary}
        onChangeText={setSummary}
        maxLength={6000}
        accessibilityLabel={t('agy.summary')}
        placeholder={t('agy.summary')}
        style={{ minHeight: 88, borderWidth: 1, borderColor: c.line2, color: c.ink, padding: 10 }}
      />
      {error || failure ? <InfoText>{reasonOf(failure ?? error, t)}</InfoText> : null}
      <Button
        label={t('agy.handover')}
        disabled={busy || !account || !summary.trim()}
        onPress={() => void send()}
      />
    </SetupSheet>
  )
}
