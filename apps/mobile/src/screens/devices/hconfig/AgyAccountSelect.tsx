import type { Commands } from '@litch/core'
import { useState } from 'react'
import { agyAccountName } from '../../../../../../packages/ui/src/devices/hconfig/agy-account-rows.ts'
import { useT } from '../../../ui/i18n'
import { Row, ValueRow } from '../../../ui/kit/controls'
import { Sheet } from '../../../ui/kit/overlays'

type Roster = Commands['agy.accounts.list']['result']

export function AgyAccountSelect({
  roster,
  value,
  onChange,
  inherit,
  omit,
  inline,
}: {
  roster: Roster | null
  value?: string | undefined
  onChange(id: string | undefined): void
  inherit?: boolean
  inline?: boolean
  omit?: string | undefined
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  if (!roster?.subscription) return null
  const account = roster.accounts.find((row) => row.id === (value ?? (inherit ? '' : 'default')))
  const nameOf = (row: Roster['accounts'][number]) => agyAccountName(row, t('agy.default'))
  const choices = roster.accounts.filter((row) => row.id !== omit && row.state === 'ready')
  const choose = (id: string | undefined) => {
    onChange(id)
    setOpen(false)
  }
  if (inline)
    return (
      <>
        {inherit ? (
          <Row title={t('agy.inherit')} selected={!value} onPress={() => choose(undefined)} />
        ) : null}
        {choices.map((row) => (
          <Row
            key={row.id}
            title={nameOf(row)}
            selected={account?.id === row.id}
            testID={`agy:account:pick:${row.id}`}
            onPress={() => choose(row.id)}
          />
        ))}
      </>
    )
  return (
    <>
      <ValueRow
        testID="agy:account:pick"
        title={t('agy.account')}
        value={account ? nameOf(account) : t(value ? 'agy.state.deleted' : 'agy.inherit')}
        onPress={() => setOpen(true)}
      />
      <Sheet
        visible={open}
        title={t('agy.account')}
        onClose={() => setOpen(false)}
        actions={[
          ...(inherit ? [{ label: t('agy.inherit'), onPress: () => choose(undefined) }] : []),
          ...choices.map((row) => ({
            label: nameOf(row),
            testID: `agy:account:option:${row.id}`,

            onPress: () => choose(row.id),
          })),
        ]}
      />
    </>
  )
}
