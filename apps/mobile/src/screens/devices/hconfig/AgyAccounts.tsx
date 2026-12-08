import type { Commands } from '@litch/core'
import { useState } from 'react'
import { ScrollView, StyleSheet, TextInput, View } from 'react-native'
import { whyNot } from '../../../../../../packages/ui/src/app/errors.ts'
import {
  changedAgyAccounts,
  quotaRows,
  useAgyAccounts,
} from '../../../../../../packages/ui/src/devices/hconfig/useAgyAccounts.ts'
import { useChannel } from '../../../shell/services'
import { useT } from '../../../ui/i18n'
import { Button, Row } from '../../../ui/kit/controls'
import { SetupSheet } from '../../../ui/kit/InfoTip'
import { useTheme } from '../../../ui/theme'
import { AcpAccounts } from './AcpAccounts'
import { Note } from './parts'

type AgyAccount = Commands['agy.accounts.list']['result']['accounts'][number]

export function AgyAccounts({ deviceId }: { deviceId: string }) {
  const channel = useChannel()
  const t = useT()
  const { c } = useTheme()
  const { roster, error, refresh } = useAgyAccounts(channel, deviceId, true)
  const [selected, pick] = useState('default')
  const [edit, setEdit] = useState<{ account?: AgyAccount; remove?: boolean } | null>(null)
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  const [quota, setQuota] = useState<Commands['agy.accounts.quota']['result'] | null>(null)
  if (!roster) {
    return error ? (
      <View style={styles.fill}>
        <Note text={whyNot(error, t)} />
        <Button label={t('hc.acp.refresh')} onPress={refresh} />
        <AcpAccounts deviceId={deviceId} harness="agy" />
      </View>
    ) : (
      <Note text={t('hc.acp.read')} />
    )
  }
  const accounts = roster.accounts.filter((row) => row.state !== 'deleted')
  const account = accounts.find((row) => row.id === selected) ?? accounts[0]
  const select = (id: string) => {
    pick(id)
    setQuota(null)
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
    try {
      setQuota(
        await channel.command('agy.accounts.quota', { deviceId, litchAgyAccountId: account.id }),
      )
    } catch (error) {
      setFailure(error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <ScrollView testID="hc:agy:accounts">
      {accounts.map((row) => (
        <Row
          key={row.id}
          title={row.label ?? t('agy.default')}
          selected={row.id === account?.id}
          detail={[
            t(row.verificationRequired ? 'hc.acp.verificationRequired' : `agy.state.${row.state}`),
            row.state === 'ready' && !row.identityVerified ? t('agy.identityUnknown') : '',
          ]
            .filter(Boolean)
            .join(' · ')}
          testID={`hc:agy:slot:${row.id}`}
          onPress={busy ? undefined : () => select(row.id)}
        />
      ))}
      <View style={styles.actions}>
        <Button
          label={t('agy.add')}
          testID="hc:agy:add"
          onPress={() => {
            setEdit({})
            setLabel('')
            setFailure(null)
          }}
        />
        {account ? (
          <>
            <Button
              label={t('agy.rename')}
              testID="hc:agy:rename"
              onPress={() => {
                setEdit({ account })
                setLabel(account.label ?? t('agy.default'))
                setFailure(null)
              }}
            />
            {account.id !== 'default' ? (
              <Button
                label={t('agy.delete')}
                testID="hc:agy:delete"
                onPress={() => {
                  setEdit({ account, remove: true })
                  setFailure(null)
                }}
              />
            ) : null}
            <Button
              label={t('agy.quota')}
              testID="hc:agy:quota"
              disabled={busy || account.state !== 'ready'}
              onPress={() => void readQuota()}
            />
          </>
        ) : null}
      </View>
      {quota ? (
        quotaRows(quota).length ? (
          quotaRows(quota).map((row) => (
            <Note
              key={row.id}
              text={`${row.name} · ${t('agy.quotaUsed', { percent: row.usedPercent })}${row.windowDurationMins ? ` · ${t('agy.quotaHours', { hours: row.windowDurationMins / 60 })}` : ''}`}
            />
          ))
        ) : (
          <Note text={t('agy.quotaUnavailable')} />
        )
      ) : null}
      {failure && !edit ? <Note text={whyNot(failure, t)} /> : null}
      {account ? (
        <AcpAccounts
          key={account.id}
          deviceId={deviceId}
          harness="agy"
          account={account.id}
          nested
        />
      ) : null}
      <SetupSheet
        visible={Boolean(edit)}
        title={t(edit?.remove ? 'agy.delete' : edit?.account ? 'agy.rename' : 'agy.add')}
        onClose={() => setEdit(null)}
      >
        {edit?.remove ? (
          <Note text={t('agy.deleteHint')} />
        ) : (
          <TextInput
            testID="hc:agy:label"
            accessibilityLabel={t('agy.label')}
            placeholder={t('agy.label')}
            maxLength={80}
            value={label}
            onChangeText={setLabel}
            style={[styles.input, { borderColor: c.line2, color: c.ink }]}
          />
        )}
        {failure ? <Note text={whyNot(failure, t)} /> : null}
        <Button
          testID="hc:agy:save"
          label={t(edit?.remove ? 'agy.delete' : 'agy.save')}
          disabled={busy || (!edit?.remove && !label.trim())}
          onPress={() => void save()}
        />
      </SetupSheet>
    </ScrollView>
  )
}
const styles = StyleSheet.create({
  fill: { flex: 1 },
  actions: { padding: 16, gap: 8 },
  input: { padding: 10, borderWidth: 1 },
})
