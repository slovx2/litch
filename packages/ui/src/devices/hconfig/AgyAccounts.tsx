import type { Commands } from '@litch/core'
import { useState } from 'react'
import { useT } from '../../app/appearance.ts'
import { whyNot } from '../../app/errors.ts'
import { SetupDialog } from '../../app/SetupDialog.tsx'
import { useServices } from '../../app/services.tsx'
import { AcpAccounts } from './AcpAccounts.tsx'
import type { AgyAccount } from './AgyAccountSelect.tsx'
import { changedAgyAccounts, quotaRows, useAgyAccounts } from './useAgyAccounts.ts'

export function AgyAccounts({ deviceId }: { deviceId: string }) {
  const { channel } = useServices()
  const t = useT()
  const { roster, error, refresh } = useAgyAccounts(channel, deviceId, true)
  const [selected, pick] = useState('default')
  const [edit, setEdit] = useState<{ account?: AgyAccount; remove?: boolean } | null>(null)
  const [label, setLabel] = useState('')
  const [failure, setFailure] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const [quota, setQuota] = useState<Commands['agy.accounts.quota']['result'] | null>(null)
  const [quotaRead, setQuotaRead] = useState(false)
  if (!roster) {
    return error ? (
      <div className="hc-tab">
        <p className="form-note bad" role="alert">
          {whyNot(error, t)}
        </p>
        <button className="btn" type="button" onClick={refresh}>
          {t('hc.acp.refresh')}
        </button>
        <AcpAccounts deviceId={deviceId} harness="agy" />
      </div>
    ) : (
      <p className="form-note">{t('hc.acp.read')}</p>
    )
  }
  const accounts = roster.accounts.filter((account) => account.state !== 'deleted')
  const account = accounts.find((row) => row.id === selected) ?? accounts[0]
  const select = (id: string) => {
    pick(id)
    setQuota(null)
    setQuotaRead(false)
    setFailure(null)
  }
  const save = async () => {
    if (!edit || busy) return
    setBusy(true)
    setFailure(null)
    try {
      if (edit.account && edit.remove) {
        await channel.command('agy.accounts.delete', {
          deviceId,
          litchAgyAccountId: edit.account.id,
        })
        select('default')
      } else if (edit.account) {
        await channel.command('agy.accounts.rename', {
          deviceId,
          litchAgyAccountId: edit.account.id,
          label,
        })
      } else {
        const result = await channel.command('agy.accounts.add', { deviceId, label })
        select(result.account.id)
      }
      setEdit(null)
      changedAgyAccounts(channel, deviceId)
    } catch (error) {
      setFailure(error)
    } finally {
      setBusy(false)
    }
  }
  const readQuota = async () => {
    if (!account || busy) return
    setBusy(true)
    setFailure(null)
    setQuota(null)
    try {
      setQuota(
        await channel.command('agy.accounts.quota', { deviceId, litchAgyAccountId: account.id }),
      )
      setQuotaRead(true)
    } catch (error) {
      setFailure(error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="hc-tab" data-hc-tab="accounts" data-agy-accounts>
      <div className="hc-card">
        <h2>{t('agy.accounts')}</h2>
        <div className="hc-actions">
          {accounts.map((row) => (
            <button
              key={row.id}
              type="button"
              className={row.id === account?.id ? 'btn primary' : 'btn'}
              aria-pressed={row.id === account?.id}
              disabled={busy}
              data-agy-slot={row.id}
              onClick={() => select(row.id)}
            >
              {row.label ?? t('agy.default')}
            </button>
          ))}
          <button
            type="button"
            className="btn"
            data-agy-add
            onClick={() => {
              setEdit({})
              setLabel('')
              setFailure(null)
            }}
          >
            {t('agy.add')}
          </button>
        </div>
        {account ? (
          <>
            <p className="form-note">
              {t(
                account.verificationRequired
                  ? 'hc.acp.verificationRequired'
                  : `agy.state.${account.state}`,
              )}
              {account.state === 'ready' && !account.identityVerified
                ? ` · ${t('agy.identityUnknown')}`
                : ''}
            </p>
            <div className="hc-actions">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setEdit({ account })
                  setLabel(account.label ?? t('agy.default'))
                  setFailure(null)
                }}
              >
                {t('agy.rename')}
              </button>
              {account.id !== 'default' ? (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setEdit({ account, remove: true })
                    setFailure(null)
                  }}
                >
                  {t('agy.delete')}
                </button>
              ) : null}
              <button
                type="button"
                className="btn"
                disabled={busy || account.state !== 'ready'}
                onClick={() => void readQuota()}
              >
                {t('agy.quota')}
              </button>
            </div>
            {quotaRead ? (
              <div role="status">
                {quotaRows(quota).length ? (
                  <ul>
                    {quotaRows(quota).map((row) => (
                      <li key={row.id}>
                        {row.name} · {t('agy.quotaUsed', { percent: row.usedPercent })}
                        {row.windowDurationMins
                          ? ` · ${t('agy.quotaHours', { hours: row.windowDurationMins / 60 })}`
                          : ''}
                      </li>
                    ))}
                  </ul>
                ) : (
                  t('agy.quotaUnavailable')
                )}
              </div>
            ) : null}
          </>
        ) : null}
        {failure && !edit ? (
          <p role="alert" className="form-note bad">
            {whyNot(failure, t)}
          </p>
        ) : null}
      </div>
      {account ? (
        <AcpAccounts key={account.id} deviceId={deviceId} harness="agy" account={account.id} />
      ) : null}
      {edit ? (
        <SetupDialog
          title={t(edit.remove ? 'agy.delete' : edit.account ? 'agy.rename' : 'agy.add')}
          onClose={() => setEdit(null)}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            {edit.remove ? (
              <p>{t('agy.deleteHint')}</p>
            ) : (
              <input
                className="req-input"
                aria-label={t('agy.label')}
                value={label}
                maxLength={80}
                onChange={(event) => setLabel(event.target.value)}
              />
            )}
            {failure ? (
              <p className="form-note bad" role="alert">
                {whyNot(failure, t)}
              </p>
            ) : null}
            <div className="hc-actions">
              <button
                type="submit"
                className="btn primary"
                disabled={busy || (!edit.remove && !label.trim())}
              >
                {t(edit.remove ? 'agy.delete' : 'agy.save')}
              </button>
              <button type="button" className="btn" onClick={() => setEdit(null)}>
                {t('hc.acp.cancel')}
              </button>
            </div>
          </form>
        </SetupDialog>
      ) : null}
    </div>
  )
}
