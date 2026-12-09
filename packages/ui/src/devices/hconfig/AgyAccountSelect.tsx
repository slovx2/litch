import type { Commands } from '@litch/core'
import { useT } from '../../app/appearance.ts'
import { agyAccountName } from './agy-account-rows.ts'

export type AgyRoster = Commands['agy.accounts.list']['result']
export type AgyAccount = AgyRoster['accounts'][number]

export function AgyAccountSelect({
  roster,
  value,
  onChange,
  inherit,
  omit,
  disabled,
}: {
  roster: AgyRoster | null
  value?: string | undefined
  onChange(id: string | undefined): void
  inherit?: boolean
  omit?: string | undefined
  disabled?: boolean
}) {
  const t = useT()
  if (!roster?.subscription) return null
  const choices = roster.accounts.filter(
    (account) => account.id !== omit && account.state !== 'deleted',
  )
  return (
    <label className="form-field">
      <span className="form-label">{t('agy.account')}</span>
      <select
        className="req-input"
        data-agy-account
        value={value ?? (inherit ? '' : 'default')}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value || undefined)}
      >
        {inherit ? <option value="">{t('agy.inherit')}</option> : null}
        {choices.map((account) => (
          <option key={account.id} value={account.id} disabled={account.state !== 'ready'}>
            {agyAccountName(account, t('agy.default'))}
            {account.state === 'ready' ? '' : ` · ${t(`agy.state.${account.state}`)}`}
          </option>
        ))}
        {value && !choices.some((account) => account.id === value) ? (
          <option value={value} disabled>
            {t('agy.state.deleted')}
          </option>
        ) : null}
      </select>
    </label>
  )
}
