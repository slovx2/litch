// Antigravity 订阅账号（照桌面端的 AgyAccounts）：一个列表，一行一个账号；点一行弹出它能做的操作。
// 行模型、显示名和能做的操作都来自 packages/ui 的 agy-account-rows.ts，两端一致。
import { type Commands, type DeviceView, keys } from '@litch/core'
import { useEffect, useState } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import { whyNot } from '../../../../../../packages/ui/src/app/errors.ts'
import {
  type AgyRow,
  type AgyRowAction,
  agyActionKey,
  agyRowName,
  agyRowNote,
  agyRows,
} from '../../../../../../packages/ui/src/devices/hconfig/agy-account-rows.ts'
import { useAcpAuth } from '../../../../../../packages/ui/src/devices/hconfig/useAcpAuth.ts'
import {
  type AgyLoginTarget,
  canForceSelectAgy,
  changedAgyAccounts,
  isAgyForceUnsupported,
  quotaRows,
  useAgyAccountAction,
  useAgyAccounts,
} from '../../../../../../packages/ui/src/devices/hconfig/useAgyAccounts.ts'
import { DiagnosticText } from '../../../detail/DiagnosticText'
import { useChannel, useKey } from '../../../shell/services'
import { useT } from '../../../ui/i18n'
import { Button, Row, SectionLabel } from '../../../ui/kit/controls'
import { Confirm, Prompt, Sheet } from '../../../ui/kit/overlays'
import { useTheme } from '../../../ui/theme'
import { AgyLoginSheet } from './AgyLoginSheet'
import { Note } from './parts'

type Quota = Commands['agy.accounts.quota']['result']
type ForceAsk = { device: string; current: string; target: string }

export function AgyAccounts({ deviceId }: { deviceId: string }) {
  const channel = useChannel()
  const t = useT()
  const { c, font } = useTheme()
  const device = useKey<DeviceView>(keys.device(deviceId))
  const { roster, error, refresh } = useAgyAccounts(channel, deviceId, true)
  const { run, pending } = useAgyAccountAction(channel, deviceId)
  const currentAuth = useAcpAuth(channel, deviceId, 'agy', roster?.current ?? 'default')
  const [menu, setMenu] = useState<AgyRow | null>(null)
  const [naming, setNaming] = useState<{ row: AgyRow | null; initial: string } | null>(null)
  const [asking, setAsking] = useState<{
    kind: 'logout' | 'delete'
    row: AgyRow
    expectedCurrent: string
  } | null>(null)
  const [forceAsk, setForceAsk] = useState<ForceAsk | null>(null)
  const [signingIn, setSigningIn] = useState<AgyLoginTarget | null>(null)
  const [quota, setQuota] = useState<{ row: AgyRow; value: Quota | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  useEffect(() => {
    if (!pending?.forceSwitch) setForceAsk(null)
  }, [pending?.forceSwitch])
  if (!roster) {
    return error ? (
      <View style={styles.fill}>
        <Note text={whyNot(error, t)} />
        <View style={styles.actions}>
          <Button label={t('hc.acp.refresh')} onPress={refresh} />
        </View>
      </View>
    ) : (
      <Note text={t('hc.acp.read')} />
    )
  }
  const defaultName = t('agy.default')
  const rows = agyRows(roster, currentAuth.data)
  const nameOf = (row: AgyRow) => agyRowName(row, defaultName)
  const deviceName = device
    ? t.text(device.name)
    : deviceId === 'local'
      ? t('device.local')
      : deviceId
  const accountLabel = (id: string) => {
    const matched = rows.find((item) => item.id === id)
    if (matched) return nameOf(matched)
    return id === 'default' ? defaultName : id.slice(0, 8)
  }
  const askForceSwitch = (row: AgyRow) => {
    if (!pending?.forceSwitch || pending.id !== row.id) return
    if (!pending.forceSwitch.begin()) return
    setForceAsk({
      device: deviceName,
      current: accountLabel(pending.expectedCurrent),
      target: nameOf(row),
    })
  }
  const changed = () => {
    changedAgyAccounts(channel, deviceId)
    if (!currentAuth.busy) void currentAuth.run('read')
  }
  const work = async (job: () => Promise<unknown>) => {
    setBusy(true)
    setFailure(null)
    try {
      await job()
      changed()
    } catch (error) {
      changedAgyAccounts(channel, deviceId)
      setFailure(error)
    } finally {
      setBusy(false)
    }
  }
  const changeAccount = async (
    action: 'select' | 'logout' | 'delete',
    row: AgyRow,
    expectedCurrent: string,
    allowForce = false,
  ) => {
    setFailure(null)
    try {
      if (!(await run(action, row.id, expectedCurrent, { allowForce }))) return
      if (action === 'select' || quota?.row.id === row.id) setQuota(null)
      if (row.current && !currentAuth.busy) void currentAuth.run('read')
    } catch (error) {
      setFailure(error)
    }
  }
  const act = (row: AgyRow, action: AgyRowAction) => {
    setMenu(null)
    setFailure(null)
    if (action === 'login')
      return setSigningIn({ id: row.id, name: nameOf(row), expectedCurrent: roster.current })
    if (action === 'rename')
      return setNaming({ row, initial: row.label ?? (row.isDefault ? defaultName : '') })
    if (action === 'logout' || action === 'delete')
      return setAsking({ kind: action, row, expectedCurrent: roster.current })
    if (action === 'select')
      return void changeAccount(action, row, roster.current, canForceSelectAgy(roster))
    setQuota({ row, value: null })
    void channel.command('agy.accounts.quota', { deviceId, litchAgyAccountId: row.id }).then(
      (value) => setQuota({ row, value }),
      (error: unknown) => {
        setQuota(null)
        setFailure(error)
      },
    )
  }
  const detail = (row: AgyRow) =>
    [
      t(`agy.status.${row.status}`),
      agyRowNote(row, defaultName),
      row.status === 'removed' ? t('agy.statusTip.removed', { count: row.sessions }) : null,
      row.status === 'mismatch' ? t('agy.statusTip.mismatch') : null,
    ]
      .filter(Boolean)
      .join(' · ')
  const active = rows.filter((row) => row.status !== 'removed').length
  const issue = currentAuth.data?.issue?.text
  return (
    <ScrollView testID="hc:agy:accounts">
      <SectionLabel>{t('agy.accounts')}</SectionLabel>
      {rows.map((row) => (
        <View key={row.id}>
          <Row
            title={nameOf(row)}
            detail={detail(row)}
            {...(row.current ? { meta: t('agy.current') } : {})}
            testID={`hc:agy:slot:${row.id}`}
            onPress={busy || pending ? undefined : () => setMenu(row)}
          />
          {pending?.id === row.id ? (
            <View style={styles.waitBox}>
              <Note text={t(pending.progress)} testID="hc:agy:progress" />
              {pending.forceSwitch || pending.cancel ? (
                <View style={styles.waitActions}>
                  {pending.forceSwitch ? (
                    <Button
                      kind="danger"
                      label={t('agy.forceSwitch.action')}
                      testID="hc:agy:forceSwitch"
                      onPress={() => askForceSwitch(row)}
                    />
                  ) : null}
                  {pending.cancel ? (
                    <Button
                      kind="plain"
                      label={t('agy.cancelWait')}
                      testID="hc:agy:cancel"
                      onPress={pending.cancel}
                    />
                  ) : null}
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      ))}
      {issue ? (
        <View style={styles.note}>
          <DiagnosticText text={issue} style={{ color: c.ink, fontSize: font.size.meta }} />
        </View>
      ) : null}
      {rows
        .filter((row) => row.status === 'verify' && !row.isDefault && !row.current)
        .map((row) => (
          <SlotIssue key={row.id} deviceId={deviceId} account={row.id} name={nameOf(row)} />
        ))}
      {quota ? (
        <View testID="hc:agy:quota">
          <SectionLabel>{`${t('agy.act.quota')} · ${nameOf(quota.row)}`}</SectionLabel>
          {quota.value === null ? (
            <Note text={t('hc.acp.read')} />
          ) : quotaRows(quota.value).length ? (
            quotaRows(quota.value).map((row) => (
              <Note
                key={row.id}
                text={`${row.name} · ${t('agy.quotaUsed', { percent: row.usedPercent })}${row.windowDurationMins ? ` · ${t('agy.quotaHours', { hours: row.windowDurationMins / 60 })}` : ''}`}
              />
            ))
          ) : (
            <Note text={t('agy.quotaUnavailable')} />
          )}
        </View>
      ) : null}
      {failure ? (
        <Note
          tone="err"
          text={
            isAgyForceUnsupported(failure) ? t('agy.forceSwitch.unsupported') : whyNot(failure, t)
          }
          testID="hc:agy:error"
        />
      ) : null}
      <View style={styles.actions}>
        <Button
          label={t('agy.add')}
          testID="hc:agy:add"
          disabled={busy || pending !== null || active >= 12}
          onPress={() =>
            setNaming({ row: null, initial: t('agy.newLabel', { n: roster.accounts.length + 1 }) })
          }
        />
        <Button
          kind="plain"
          label={t('hc.acp.refresh')}
          testID="hc:agy:refresh"
          disabled={busy || pending !== null || currentAuth.busy !== null}
          onPress={() => {
            setFailure(null)
            changed()
          }}
        />
      </View>
      <Sheet
        visible={menu !== null}
        {...(menu ? { title: nameOf(menu) } : {})}
        {...(menu?.current ? { note: t('agy.currentTip') } : {})}
        actions={
          menu
            ? menu.actions.map((action) => ({
                label: t(agyActionKey(menu, action)),
                testID: `hc:agy:act:${action}`,
                onPress: () => menu && act(menu, action),
              }))
            : []
        }
        onClose={() => setMenu(null)}
      />
      <Prompt
        visible={naming !== null}
        title={t(naming?.row ? 'agy.rename' : 'agy.add')}
        initial={naming?.initial ?? ''}
        allowUnchanged={naming?.row === null}
        placeholder={t('agy.label')}
        note={t('agy.labelNote')}
        maxLength={80}
        submitLabel={t(naming?.row ? 'agy.save' : 'agy.next')}
        onSubmit={(label) => {
          const row = naming?.row
          if (row)
            return void work(() =>
              channel.command('agy.accounts.rename', {
                deviceId,
                litchAgyAccountId: row.id,
                label,
              }),
            )
          void work(async () => {
            const { account } = await channel.command('agy.accounts.add', { deviceId, label })
            setSigningIn({
              id: account.id,
              name: account.label ?? label,
              expectedCurrent: roster.current,
            })
          })
        }}
        onClose={() => setNaming(null)}
      />
      <Confirm
        visible={asking !== null}
        title={
          asking
            ? t(asking.kind === 'delete' ? 'agy.delete.title' : 'agy.logout.title', {
                name: nameOf(asking.row),
              })
            : ''
        }
        detail={t(
          asking?.kind === 'delete'
            ? 'agy.delete.note'
            : asking?.row.isDefault
              ? 'agy.logout.noteDefault'
              : 'agy.logout.note',
        )}
        confirmLabel={t(asking?.kind === 'delete' ? 'agy.act.delete' : 'agy.act.logout')}
        danger
        onConfirm={() => {
          const target = asking
          if (!target) return
          void changeAccount(target.kind, target.row, target.expectedCurrent)
        }}
        onClose={() => setAsking(null)}
      />
      <Confirm
        visible={forceAsk !== null && Boolean(pending?.forceSwitch)}
        title={forceAsk ? t('agy.forceSwitch.title', { target: forceAsk.target }) : ''}
        detail={forceAsk ? t('agy.forceSwitch.note', forceAsk) : ''}
        confirmLabel={t('agy.forceSwitch.action')}
        danger
        onConfirm={() => {
          pending?.forceSwitch?.confirm()
        }}
        onClose={() => {
          setForceAsk(null)
          pending?.forceSwitch?.resume()
        }}
      />
      {signingIn ? (
        <AgyLoginSheet
          deviceId={deviceId}
          account={signingIn.id}
          expectedCurrent={signingIn.expectedCurrent}
          name={signingIn.name}
          onClose={() => setSigningIn(null)}
          onDone={() => {
            setSigningIn(null)
            changed()
          }}
        />
      ) : null}
    </ScrollView>
  )
}

/** 需要验证的独立账号：显示 agy 给的说明和链接（只读这一个槽） */
function SlotIssue({
  deviceId,
  account,
  name,
}: {
  deviceId: string
  account: string
  name: string
}) {
  const channel = useChannel()
  const { c, font } = useTheme()
  const { data } = useAcpAuth(channel, deviceId, 'agy', account)
  return data?.issue ? (
    <View style={styles.note}>
      <DiagnosticText
        text={`${name}：${data.issue.text}`}
        style={{ color: c.ink, fontSize: font.size.meta }}
      />
    </View>
  ) : null
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  actions: { padding: 16, gap: 8 },
  note: { paddingHorizontal: 16, paddingVertical: 8 },
  waitBox: { paddingBottom: 8 },
  waitActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16 },
})
