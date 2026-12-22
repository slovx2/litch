import { useState } from 'react'
import type { DeviceView } from '../../../core/src/model.mts'
import { type DingTalkSpeech, isDingTalkUpdate } from '../../../protocol/src/dingtalk.mts'
import { useT } from '../app/appearance.ts'
import { useServices } from '../app/services.tsx'
import { Field } from '../external/parts.tsx'
import { dingTalkFields, emptyDingTalkCredentials, useDingTalk } from './model.ts'

export function DingTalkSettings({ device }: { device: DeviceView }) {
  const t = useT()
  const { channel } = useServices()
  const { view, run, busy, failed, editable } = useDingTalk(
    channel,
    device.id,
    device.dingtalk === true,
  )
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<'credentials' | 'member' | 'group' | null>(null)
  const [credentials, setCredentials] = useState(emptyDingTalkCredentials)
  const [managerId, setManager] = useState('')
  const [member, setMember] = useState({ userId: '', name: '' })
  const [group, setGroup] = useState({ id: '', name: '', mode: 'approval' as DingTalkSpeech })
  if (!device.dingtalk) return null
  const state = view?.value
  const locked = !editable || busy
  const denied = !view?.online ? t('feishu.offline') : !editable ? t('feishu.readOnly') : undefined
  const config = {
    action: 'configure',
    ...credentials,
    managerId: managerId || state?.managerId || '',
  } as const
  const membership = { action: 'member', ...member } as const
  const approval = { action: 'group', ...group } as const
  return (
    <section className="mng-sec" data-dingtalk-settings>
      <div className="mng-sec-head">
        <h2>{t('dingtalk.title')}</h2>
      </div>
      <div className="dt-section">
        <button className="btn" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t('dingtalk.settings')}
          {state ? ` · ${t(`dingtalk.status.${state.connection}`)}` : ''}
        </button>
        {open ? (
          <div className="dt-card" data-dingtalk-panel>
            <div className="dt-row">
              <span>
                {state?.managers.find((item) => item.id === state.managerId)?.name ??
                  t('feishu.unassigned')}
              </span>
              <button
                className="btn"
                type="button"
                disabled={locked || !state}
                title={denied}
                onClick={() => {
                  setEditing(editing === 'credentials' ? null : 'credentials')
                  setCredentials({ ...emptyDingTalkCredentials, corpId: state?.corpId ?? '' })
                  setManager(state?.managerId ?? '')
                }}
              >
                {t('dingtalk.credentials')}
              </button>
              {state?.configured ? (
                <button
                  className="btn"
                  type="button"
                  disabled={locked}
                  title={denied}
                  onClick={() => void run({ action: 'enable', enabled: !state.enabled })}
                >
                  {t(state.enabled ? 'dingtalk.disable' : 'dingtalk.enable')}
                </button>
              ) : null}
            </div>
            {editing === 'credentials' && editable ? (
              <form
                className="dt-card"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (!isDingTalkUpdate(config)) return
                  setCredentials((current) => ({ ...current, appSecret: '' }))
                  void run(config).then((success) => {
                    if (success) setEditing(null)
                  })
                }}
              >
                {dingTalkFields.map((field) => (
                  <Field key={field} label={t(`dingtalk.field.${field}`)}>
                    <input
                      className="req-input"
                      type={field === 'appSecret' ? 'password' : 'text'}
                      autoComplete="off"
                      value={credentials[field]}
                      onChange={(event) =>
                        setCredentials({ ...credentials, [field]: event.currentTarget.value })
                      }
                    />
                  </Field>
                ))}
                <label className="dt-row">
                  <input
                    type="checkbox"
                    checked={credentials.allowOthersConfirmed}
                    onChange={(event) =>
                      setCredentials({
                        ...credentials,
                        allowOthersConfirmed: event.currentTarget.checked,
                      })
                    }
                  />
                  {t('dingtalk.allowOthers')}
                </label>
                <Field label={t('dingtalk.manager')}>
                  <select
                    className="req-input"
                    value={config.managerId}
                    onChange={(event) => setManager(event.currentTarget.value)}
                  >
                    <option value="">{t('feishu.unassigned')}</option>
                    {state?.managers.map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name || id}
                      </option>
                    ))}
                  </select>
                </Field>
                <button
                  className="btn"
                  type="submit"
                  disabled={locked || !isDingTalkUpdate(config)}
                  title={t('dingtalk.credentialsNote')}
                >
                  {t('dingtalk.save')}
                </button>
              </form>
            ) : null}
            {state?.configured ? (
              <>
                <div className="dt-row">
                  <strong className="grow">{t('dingtalk.members')}</strong>
                  <button
                    type="button"
                    className="btn"
                    disabled={locked}
                    title={denied}
                    onClick={() => setEditing(editing === 'member' ? null : 'member')}
                  >
                    {t('dingtalk.bind')}
                  </button>
                </div>
                {state.members.map((entry) => (
                  <div className="dt-row" key={entry.userId}>
                    <span>
                      {entry.name} · {entry.userId}
                    </span>
                    <button
                      className="btn"
                      type="button"
                      title={denied}
                      disabled={locked}
                      onClick={() => void run({ action: 'member', ...entry, remove: true })}
                    >
                      {t('dingtalk.remove')}
                    </button>
                  </div>
                ))}
                {editing === 'member' && editable ? (
                  <form
                    className="dt-card"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void run(membership).then((success) => {
                        if (success) {
                          setEditing(null)
                          setMember({ userId: '', name: '' })
                        }
                      })
                    }}
                  >
                    <Field label={t('dingtalk.userId')}>
                      <input
                        className="req-input"
                        value={member.userId}
                        onChange={(event) =>
                          setMember({ ...member, userId: event.currentTarget.value })
                        }
                      />
                    </Field>
                    <Field label={t('dingtalk.name')}>
                      <input
                        className="req-input"
                        value={member.name}
                        onChange={(event) =>
                          setMember({ ...member, name: event.currentTarget.value })
                        }
                      />
                    </Field>
                    <button
                      className="btn"
                      type="submit"
                      disabled={locked || !isDingTalkUpdate(membership)}
                    >
                      {t('dingtalk.bind')}
                    </button>
                  </form>
                ) : null}
                <div className="dt-row">
                  <strong className="grow">{t('dingtalk.groups')}</strong>
                  <button
                    type="button"
                    className="btn"
                    disabled={locked}
                    title={denied ?? t('dingtalk.internalOnly')}
                    onClick={() => setEditing(editing === 'group' ? null : 'group')}
                  >
                    {t('dingtalk.addGroup')}
                  </button>
                </div>
                {state.groups.map((entry) => (
                  <div className="dt-row" key={entry.id}>
                    <span>{entry.name}</span>
                    <select
                      className="req-input"
                      aria-label={t('dingtalk.mode')}
                      value={entry.mode}
                      disabled={locked}
                      title={denied}
                      onChange={(event) =>
                        void run({
                          action: 'group',
                          ...entry,
                          mode: event.currentTarget.value as DingTalkSpeech,
                        })
                      }
                    >
                      <option value="approval">{t('dingtalk.mode.approval')}</option>
                      <option value="free">{t('dingtalk.mode.free')}</option>
                    </select>
                    <button
                      className="btn"
                      type="button"
                      disabled={locked}
                      title={denied}
                      onClick={() => void run({ action: 'group', ...entry, remove: true })}
                    >
                      {t('dingtalk.remove')}
                    </button>
                  </div>
                ))}
                {editing === 'group' && editable ? (
                  <form
                    className="dt-card"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void run(approval).then((success) => {
                        if (success) {
                          setEditing(null)
                          setGroup({ id: '', name: '', mode: 'approval' })
                        }
                      })
                    }}
                  >
                    <Field label={t('dingtalk.groupId')}>
                      <input
                        className="req-input"
                        value={group.id}
                        onChange={(event) => setGroup({ ...group, id: event.currentTarget.value })}
                      />
                    </Field>
                    <Field label={t('dingtalk.name')}>
                      <input
                        className="req-input"
                        value={group.name}
                        onChange={(event) =>
                          setGroup({ ...group, name: event.currentTarget.value })
                        }
                      />
                    </Field>
                    <button
                      className="btn"
                      type="submit"
                      title={t('dingtalk.internalOnly')}
                      disabled={locked || !isDingTalkUpdate(approval)}
                    >
                      {t('dingtalk.addGroup')}
                    </button>
                  </form>
                ) : null}
                <strong title={t('dingtalk.noHistory')}>{t('dingtalk.coverage')} ⓘ</strong>
                {state.gaps.map(({ from, to }) => (
                  <div className="dim" key={from}>
                    {new Date(from).toLocaleString()} –{' '}
                    {to === null ? t('dingtalk.openGap') : new Date(to).toLocaleString()}
                  </div>
                ))}
                {state.limited ? <span className="pill mute">{t('dingtalk.limited')}</span> : null}
                {state.pendingChecks ? (
                  <span className="pill mute">
                    {t('dingtalk.pendingCheck', { n: state.pendingChecks })}
                  </span>
                ) : null}
              </>
            ) : null}
            {failed || view?.error ? (
              <p role="alert" className="fs-hint err">
                {t('dingtalk.failed')}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  )
}
