import { useState } from 'react'
import { agyAccountOf } from '../../../../protocol/src/agy-accounts.mjs'
import { useT } from '../../app/appearance.ts'
import { reasonOf } from '../../app/errors.ts'
import { SetupDialog } from '../../app/SetupDialog.tsx'
import { useServices } from '../../app/services.tsx'
import { AgyAccountSelect } from './AgyAccountSelect.tsx'
import { useAgyAccounts } from './useAgyAccounts.ts'

export function AgyHandoverDialog({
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
  const { channel } = useServices()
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
    setFailure(null)
    setBusy(true)
    try {
      const result = await channel.command('session.agyAccountHandover', {
        deviceId,
        threadId: sessionId,
        litchAgyAccountId: account,
        summary,
      })
      onStarted(result.sessionId)
      onClose()
    } catch (error) {
      setFailure(error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <SetupDialog title={t('agy.handover')} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void send()
        }}
      >
        {choices.length > 0 && roster ? (
          <AgyAccountSelect
            roster={{ ...roster, subscription: true }}
            value={account}
            omit={source}
            onChange={setPicked}
          />
        ) : (
          <p role="status">{t('agy.noAccount')}</p>
        )}
        <p>{t('agy.handoverHint')}</p>
        <label className="form-field">
          <span className="form-label">{t('agy.summary')}</span>
          <textarea
            className="req-input"
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
            maxLength={6000}
            rows={5}
          />
        </label>
        {error || failure ? <p role="alert">{reasonOf(failure ?? error, t)}</p> : null}
        <button
          type="submit"
          className="btn primary"
          disabled={busy || !account || !summary.trim()}
        >
          {t('agy.handover')}
        </button>
      </form>
    </SetupDialog>
  )
}
