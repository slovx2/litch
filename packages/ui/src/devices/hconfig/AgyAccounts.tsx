// Antigravity 订阅账号：一个列表，一行一个账号（邮箱或名字、是否当前、状态），添加、登录、设为当前、
// 额度、重命名、退出、删除都在行上。默认账号就是设备上 agy 原来的登录，只能退出，不能删除；
// 删除保存的账号会清理登录，旧独立槽的只读历史保留。
import { type Commands, type DeviceView, keys } from '@litch/core'
import { useEffect, useState } from 'react'
import { useT } from '../../app/appearance.ts'
import { Confirm } from '../../app/Confirm.tsx'
import { whyNot } from '../../app/errors.ts'
import { useKey, useServices } from '../../app/services.tsx'
import { DiagnosticText } from '../../transcript/DiagnosticText.tsx'
import { AgyLoginDialog } from './AgyLoginDialog.tsx'
import {
  type AgyRow,
  type AgyRowAction,
  agyActionKey,
  agyRowName,
  agyRowNote,
  agyRows,
} from './agy-account-rows.ts'
import { HcDialog } from './parts.tsx'
import { useAcpAuth } from './useAcpAuth.ts'
import {
  type AgyLoginTarget,
  canForceSelectAgy,
  changedAgyAccounts,
  isAgyForceUnsupported,
  quotaRows,
  useAgyAccountAction,
  useAgyAccounts,
} from './useAgyAccounts.ts'

type Quota = Commands['agy.accounts.quota']['result']
type Editing = { kind: 'add' } | { kind: 'rename'; row: AgyRow }
type Asking = { kind: 'logout' | 'delete'; row: AgyRow; expectedCurrent: string }
type ForceAsk = { device: string; current: string; target: string }

const PILL: Record<AgyRow['status'], string> = {
  ready: 'pill ok',
  verify: 'pill wait',
  signedOut: 'pill mute',
  mismatch: 'pill err',
  unavailable: 'pill err',
  removed: 'pill mute',
}

export function AgyAccounts({ deviceId }: { deviceId: string }) {
  const { channel } = useServices()
  const t = useT()
  const device = useKey<DeviceView>(keys.device(deviceId))
  const { roster, error, refresh } = useAgyAccounts(channel, deviceId, true)
  const { run, pending } = useAgyAccountAction(channel, deviceId)
  const currentAuth = useAcpAuth(channel, deviceId, 'agy', roster?.current ?? 'default')
  const [editing, setEditing] = useState<Editing | null>(null)
  const [label, setLabel] = useState('')
  const [asking, setAsking] = useState<Asking | null>(null)
  const [forceAsk, setForceAsk] = useState<ForceAsk | null>(null)
  const [signingIn, setSigningIn] = useState<AgyLoginTarget | null>(null)
  const [quota, setQuota] = useState<{ id: string; value: Quota | null } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [failure, setFailure] = useState<unknown>(null)
  const [dialogFailure, setDialogFailure] = useState<string | null>(null)
  useEffect(() => {
    if (!pending?.forceSwitch) setForceAsk(null)
  }, [pending?.forceSwitch])
  if (!roster) {
    return (
      <div className="hc-tab" data-hc-tab="accounts" data-agy-accounts>
        {error ? (
          <>
            <p className="form-note err" role="alert">
              {whyNot(error, t)}
            </p>
            <div className="hc-actions">
              <button className="btn" type="button" onClick={refresh}>
                {t('hc.acp.refresh')}
              </button>
            </div>
          </>
        ) : (
          <p className="form-note">{t('hc.acp.read')}</p>
        )}
      </div>
    )
  }
  const rows = agyRows(roster, currentAuth.data)
  const defaultName = t('agy.default')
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
  const act = async (row: AgyRow, action: AgyRowAction) => {
    setFailure(null)
    if (action === 'login')
      return setSigningIn({ id: row.id, name: nameOf(row), expectedCurrent: roster.current })
    if (action === 'rename') {
      setDialogFailure(null)
      setLabel(row.label ?? (row.isDefault ? defaultName : ''))
      return setEditing({ kind: 'rename', row })
    }
    if (action === 'logout' || action === 'delete')
      return setAsking({ kind: action, row, expectedCurrent: roster.current })
    setBusy(row.id)
    try {
      if (action === 'select') {
        if (await run(action, row.id, roster.current, { allowForce: canForceSelectAgy(roster) }))
          setQuota(null)
      } else if (quota?.id === row.id) setQuota(null)
      else {
        setQuota({ id: row.id, value: null })
        const value = await channel.command('agy.accounts.quota', {
          deviceId,
          litchAgyAccountId: row.id,
        })
        setQuota({ id: row.id, value })
      }
    } catch (error) {
      if (action === 'quota') setQuota(null)
      setFailure(error)
    } finally {
      setBusy(null)
    }
  }
  const save = async () => {
    if (!editing) return
    setBusy('dialog')
    setDialogFailure(null)
    try {
      if (editing.kind === 'rename') {
        await channel.command('agy.accounts.rename', {
          deviceId,
          litchAgyAccountId: editing.row.id,
          label,
        })
        setEditing(null)
      } else {
        const { account } = await channel.command('agy.accounts.add', { deviceId, label })
        setEditing(null)
        // 新账号直接进入登录
        setSigningIn({
          id: account.id,
          name: account.label ?? label,
          expectedCurrent: roster.current,
        })
      }
      changedAgyAccounts(channel, deviceId)
    } catch (error) {
      setDialogFailure(whyNot(error, t))
    } finally {
      setBusy(null)
    }
  }
  const confirm = async () => {
    if (!asking) return
    const { kind, row, expectedCurrent } = asking
    setAsking(null)
    setBusy(row.id)
    setFailure(null)
    try {
      if (!(await run(kind, row.id, expectedCurrent))) return
      if (quota?.id === row.id) setQuota(null)
      if (row.current && !currentAuth.busy) void currentAuth.run('read')
    } catch (error) {
      setFailure(error)
    } finally {
      setBusy(null)
    }
  }
  const active = rows.filter((row) => row.status !== 'removed').length
  return (
    <div className="hc-tab" data-hc-tab="accounts" data-agy-accounts>
      <div className="agy-head">
        <h2 className="grow">{t('agy.accounts')}</h2>
        <button
          type="button"
          className="btn"
          data-agy-refresh
          disabled={currentAuth.busy !== null || busy !== null}
          onClick={() => {
            setFailure(null)
            changed()
          }}
        >
          {t('hc.acp.refresh')}
        </button>
        <button
          type="button"
          className="btn primary"
          data-agy-add
          disabled={busy !== null || active >= 12}
          onClick={() => {
            setDialogFailure(null)
            setLabel(t('agy.newLabel', { n: roster.accounts.length + 1 }))
            setEditing({ kind: 'add' })
          }}
        >
          {t('agy.add')}
        </button>
      </div>
      <ul className="agy-list">
        {rows.map((row) => (
          <AccountRow
            key={row.id}
            row={row}
            name={nameOf(row)}
            note={agyRowNote(row, defaultName)}
            busy={busy !== null || (row.current && currentAuth.busy === 'read')}
            pending={pending?.id === row.id ? pending : null}
            quota={quota?.id === row.id ? quota : null}
            issue={row.current ? currentAuth.data?.issue?.text : undefined}
            deviceId={deviceId}
            onAct={(action) => void act(row, action)}
            onForceSwitch={() => askForceSwitch(row)}
          />
        ))}
      </ul>
      {failure ? (
        <p role="alert" className="form-note err">
          {isAgyForceUnsupported(failure) ? t('agy.forceSwitch.unsupported') : whyNot(failure, t)}
        </p>
      ) : null}
      {editing ? (
        <HcDialog
          title={editing.kind === 'add' ? t('agy.add') : t('agy.rename')}
          kind="agy-account"
          busy={busy === 'dialog'}
          failure={dialogFailure}
          yes={t(editing.kind === 'add' ? 'agy.next' : 'agy.save')}
          ready={label.trim().length > 0}
          onSubmit={() => void save()}
          onClose={() => setEditing(null)}
        >
          <div className="form-field" data-agy-dialog={editing.kind}>
            <label className="form-label" htmlFor="agy-label">
              {t('agy.label')}
            </label>
            <input
              id="agy-label"
              className="req-input"
              value={label}
              maxLength={80}
              autoComplete="off"
              // biome-ignore lint/a11y/noAutofocus: 对话框只有这一栏
              autoFocus
              onChange={(event) => setLabel(event.target.value)}
            />
            <span className="form-note">{t('agy.labelNote')}</span>
          </div>
        </HcDialog>
      ) : null}
      {asking ? (
        <Confirm
          title={t(asking.kind === 'delete' ? 'agy.delete.title' : 'agy.logout.title', {
            name: nameOf(asking.row),
          })}
          note={t(
            asking.kind === 'delete'
              ? 'agy.delete.note'
              : asking.row.isDefault
                ? 'agy.logout.noteDefault'
                : 'agy.logout.note',
          )}
          yes={t(asking.kind === 'delete' ? 'agy.act.delete' : 'agy.act.logout')}
          no={t('permission.confirm.no')}
          onYes={() => void confirm()}
          onClose={() => setAsking(null)}
        />
      ) : null}
      {forceAsk && pending?.forceSwitch ? (
        <Confirm
          title={t('agy.forceSwitch.title', { target: forceAsk.target })}
          note={t('agy.forceSwitch.note', forceAsk)}
          yes={t('agy.forceSwitch.action')}
          no={t('permission.confirm.no')}
          onYes={() => {
            setForceAsk(null)
            pending.forceSwitch?.confirm()
          }}
          onClose={() => {
            setForceAsk(null)
            pending.forceSwitch?.resume()
          }}
        />
      ) : null}
      {signingIn ? (
        <AgyLoginDialog
          deviceId={deviceId}
          account={signingIn.id}
          name={signingIn.name}
          expectedCurrent={signingIn.expectedCurrent}
          onClose={() => setSigningIn(null)}
          onDone={() => {
            setSigningIn(null)
            changed()
          }}
        />
      ) : null}
    </div>
  )
}

function AccountRow({
  row,
  name,
  note,
  busy,
  pending,
  quota,
  issue,
  deviceId,
  onAct,
  onForceSwitch,
}: {
  row: AgyRow
  name: string
  note: string | null
  busy: boolean
  pending: ReturnType<typeof useAgyAccountAction>['pending']
  quota: { value: Quota | null } | null
  issue: string | undefined
  deviceId: string
  onAct(action: AgyRowAction): void
  onForceSwitch(): void
}) {
  const t = useT()
  const tip =
    row.status === 'removed'
      ? t('agy.statusTip.removed', { count: row.sessions })
      : row.status === 'mismatch'
        ? t('agy.statusTip.mismatch')
        : row.status === 'unavailable'
          ? t('agy.statusTip.unavailable')
          : row.isDefault
            ? t('agy.statusTip.default')
            : undefined
  return (
    <li
      className={row.current ? 'agy-row current' : 'agy-row'}
      data-agy-row={row.id}
      data-status={row.status}
      aria-current={row.current || undefined}
    >
      <div className="agy-main">
        <div className="agy-who">
          <b className="ell" title={name}>
            {name}
          </b>
          {note ? <span className="agy-note ell">{note}</span> : null}
        </div>
        <div className="agy-tags">
          {row.current ? (
            <span className="pill agy-current" title={t('agy.currentTip')}>
              {t('agy.current')}
            </span>
          ) : null}
          <span className={PILL[row.status]} title={tip} data-agy-status>
            {t(`agy.status.${row.status}`)}
          </span>
        </div>
        <div className="agy-acts">
          {row.actions.map((action) => (
            <button
              key={action}
              type="button"
              className={action === 'login' || action === 'select' ? 'btn' : 'mini'}
              data-agy-act={action}
              aria-expanded={action === 'quota' ? quota !== null : undefined}
              disabled={busy}
              title={action === 'select' ? t('agy.currentTip') : undefined}
              onClick={() => onAct(action)}
            >
              {t(agyActionKey(row, action))}
            </button>
          ))}
        </div>
      </div>
      {pending ? (
        <div className="agy-acts" data-agy-progress>
          <span className="form-note" role="status">
            {t(pending.progress)}
          </span>
          {pending.forceSwitch ? (
            <button
              className="btn danger"
              type="button"
              data-agy-force-switch
              onClick={onForceSwitch}
            >
              {t('agy.forceSwitch.action')}
            </button>
          ) : null}
          {pending.cancel ? (
            <button className="btn" type="button" data-agy-cancel onClick={pending.cancel}>
              {t('agy.cancelWait')}
            </button>
          ) : null}
        </div>
      ) : null}
      {issue || (row.status === 'verify' && !row.isDefault) ? (
        <VerifyNote deviceId={deviceId} account={row.id} text={issue} />
      ) : null}
      {quota ? <QuotaRows quota={quota.value} /> : null}
    </li>
  )
}

/** 需要验证的账号：显示 agy 给的说明和链接（只有这一个槽去读） */
function VerifyNote({
  deviceId,
  account,
  text,
}: {
  deviceId: string
  account: string
  text: string | undefined
}) {
  return text ? (
    <p className="form-note agy-issue">
      <DiagnosticText text={text} openInSystem />
    </p>
  ) : (
    <SlotIssue deviceId={deviceId} account={account} />
  )
}

function SlotIssue({ deviceId, account }: { deviceId: string; account: string }) {
  const { channel } = useServices()
  const { data } = useAcpAuth(channel, deviceId, 'agy', account)
  return data?.issue ? (
    <p className="form-note agy-issue">
      <DiagnosticText text={data.issue.text} openInSystem />
    </p>
  ) : null
}

function QuotaRows({ quota }: { quota: Quota | null }) {
  const t = useT()
  if (!quota) return <p className="form-note agy-quota">{t('hc.acp.read')}</p>
  const rows = quotaRows(quota)
  return rows.length ? (
    <ul className="agy-quota" role="status">
      {rows.map((row) => (
        <li key={row.id}>
          <span className="ell">{row.name}</span>
          <span>{t('agy.quotaUsed', { percent: row.usedPercent })}</span>
          {row.windowDurationMins ? (
            <span className="agy-note">
              {t('agy.quotaHours', { hours: row.windowDurationMins / 60 })}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  ) : (
    <p className="form-note agy-quota" role="status">
      {t('agy.quotaUnavailable')}
    </p>
  )
}
