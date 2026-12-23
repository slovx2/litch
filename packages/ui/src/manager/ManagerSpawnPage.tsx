// 经理手动派出工作线的独立页面：继承经理有效派线配置并支持单次覆盖（不写回），
// 隐藏项目和工作目录且不可覆盖，保留独立工作树与既有权限约束，支持可返回/取消流程。
import { type DeviceView, keys, permissionRank, type SessionSettings } from '@litch/core'
import { useEffect, useRef, useState } from 'react'
import type { ManagerView } from '../../../core/src/model-manager.mts'
import { agyAccountOf, isAgyMode } from '../../../protocol/src/agy-accounts.mjs'
import type { Selection } from '../app/App.tsx'
import { useT } from '../app/appearance.ts'
import { nameOf, wireStyle } from '../app/device.ts'
import { reasonOf, whyNot } from '../app/errors.ts'
import { Back, Close } from '../app/icons.tsx'
import { useKey, useServices } from '../app/services.tsx'
import { EFFORT_TEXT } from '../composer/efforts.ts'
import { useComposeOptionsQuery } from '../composer/SettingsBar.tsx'
import { useAgyAccounts } from '../devices/hconfig/useAgyAccounts.ts'
import { ModelLimitNotice } from '../tree/ModelLimitNotice.tsx'
import { type ModelLimitFailureView, modelLimitOf } from '../tree/model-limit.ts'
import { SANDBOX_CHOICES, SANDBOX_LEVEL, widerLevel } from '../tree/sandbox.ts'
import { WorktreeCheck } from '../worktrees/WorktreeCheck.tsx'
import { useBoardFormKeys } from './form-submit-keys.ts'
import {
  canManagerFork,
  changeManagerSpawnHarness,
  changeManagerSpawnKind,
  changeManagerSpawnModel,
  ENGINE_DEFAULT_VALUE,
  INHERIT_VALUE,
  inheritedForHarness,
  initialManagerSpawnFields,
  isInheritedModelChoice,
  type ManagerSpawnFieldKey,
  type ManagerSpawnFields,
  managerSpawnBlocker,
  managerSpawnFatalBlocker,
  managerSpawnParams,
  resolveSelectedModel,
  syncManagerSpawnDefaults,
} from './manager-spawn.ts'

export interface ManagerSpawnPageProps {
  deviceId: string
  managerId: string
  sessionId: string
  manager: ManagerView | undefined
  device: DeviceView | undefined
  onBack(): void
  onClose(): void
  onSpawned(selection: Selection): void
}

const PRESET_BY_SANDBOX = {
  'read-only': ':read-only',
  'workspace-write': ':workspace',
  'danger-full-access': ':danger-full-access',
} as const

export function ManagerSpawnPage({
  deviceId,
  sessionId,
  manager,
  device,
  onBack,
  onClose,
  onSpawned,
}: ManagerSpawnPageProps) {
  const { channel, replica } = useServices()
  const t = useT()
  const openThreadId = manager?.threadId
  const targetSessionId = openThreadId ?? sessionId
  useEffect(
    () => (openThreadId ? replica.openSession(deviceId, openThreadId) : undefined),
    [replica, deviceId, openThreadId],
  )
  const parentSettings = useKey<SessionSettings>(keys.settings(deviceId, targetSessionId))
  const ready = (device?.harnesses ?? []).filter((entry) => entry.state === 'ready')
  const worktrees = device?.worktrees === true
  const dirtyRef = useRef<Set<ManagerSpawnFieldKey>>(new Set())
  const [fields, setFields] = useState<ManagerSpawnFields>(() =>
    manager
      ? initialManagerSpawnFields(manager, parentSettings, worktrees)
      : {
          harness: ready[0]?.id ?? '',
          model: ENGINE_DEFAULT_VALUE,
          effort: ENGINE_DEFAULT_VALUE,
          sandbox: '',
          kind: 'fresh',
          title: '',
          prompt: '',
          background: '',
          wake: true,
          worktree: false,
        },
  )

  useEffect(() => {
    if (!manager) return
    setFields((now) =>
      syncManagerSpawnDefaults(now, dirtyRef.current, manager, parentSettings, worktrees),
    )
  }, [manager, parentSettings, worktrees])

  const markDirty = (...keysToMark: ManagerSpawnFieldKey[]) => {
    for (const key of keysToMark) dirtyRef.current.add(key)
  }
  const set = (patch: Partial<ManagerSpawnFields>, ...keysToMark: ManagerSpawnFieldKey[]) => {
    markDirty(...keysToMark)
    setFields((now) => ({ ...now, ...patch }))
  }

  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const promptRef = useRef<HTMLTextAreaElement>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [limit, setLimit] = useState<ModelLimitFailureView | null>(null)

  const { roster } = useAgyAccounts(
    channel,
    deviceId,
    fields.harness === 'agy' && device?.connection === 'online',
  )
  const parentAccount = agyAccountOf(targetSessionId)
  // 与 ManagerForm / SpawnDialog 对齐：agy 新会话跟随当前订阅账号，直接用 roster.current 读模型目录
  const resolvedAgyAccount =
    fields.harness === 'agy' ? (roster?.current ?? parentAccount) : undefined
  const fatalBlocker = managerSpawnFatalBlocker({
    manager,
    expectedSessionId: sessionId,
    device,
  })
  const blocker = managerSpawnBlocker({
    manager,
    expectedSessionId: sessionId,
    device,
    targetHarness: fields.harness,
  })
  const targetReady = ready.some((entry) => entry.id === fields.harness)
  const optionsQuery = useComposeOptionsQuery(
    deviceId,
    !fatalBlocker && targetReady ? fields.harness : undefined,
    undefined,
    resolvedAgyAccount,
  )
  const options = optionsQuery.options
  const models = options?.models ?? []

  const inherited = manager
    ? inheritedForHarness(manager, fields.harness, parentSettings)
    : { source: 'engine' as const, model: null, effort: null }
  const selectedModel = resolveSelectedModel(fields, inherited, models)
  const forkAllowed = manager ? canManagerFork(manager.harness, fields.harness, device) : false
  const shownKind = forkAllowed ? fields.kind : 'fresh'
  const allowExplicitEngineDefault = shownKind === 'fresh'

  const wider = widerLevel(
    parentSettings?.permission,
    (options?.permissions ?? []).map((preset) => preset.id),
    fields.sandbox || null,
  )
  const requestedPermission = fields.sandbox
    ? PRESET_BY_SANDBOX[fields.sandbox]
    : parentSettings?.permission
  const parentRank = permissionRank(parentSettings?.permission)
  const requestedRank = permissionRank(requestedPermission)
  const inheritsAgyMode =
    !!parentAccount &&
    fields.harness === 'agy' &&
    isAgyMode(parentSettings?.permission) &&
    !fields.sandbox
  const optionsWaiting = !blocker && (!options || !parentSettings)
  const permissionBlocked =
    !optionsWaiting &&
    !inheritsAgyMode &&
    (parentRank === null ||
      requestedRank === null ||
      requestedRank > parentRank ||
      !options?.permissions.some((entry) => entry.id === requestedPermission))

  useEffect(() => {
    promptRef.current?.focus()
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      if (document.querySelector('dialog[open], :popover-open')) return
      event.preventDefault()
      onBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onBack])

  const text = fields.prompt.trim()
  const harnessName = (id: string) =>
    t.harness(id, ready.find((entry) => entry.id === id)?.name ?? id)
  const effortLabel = (id: string) => {
    const key = EFFORT_TEXT[id]
    return key ? t(key) : id
  }
  const modelLabel = (id: string) => models.find((entry) => entry.id === id)?.title ?? id
  const inheritPrefix =
    inherited.source === 'dispatch' ? 'manager.spawn.followDispatch' : 'manager.spawn.followManager'
  const submitDisabled = !text || busy || blocker !== null || optionsWaiting || permissionBlocked

  const submit = (patch: Partial<ManagerSpawnFields> = {}) => {
    if (
      !manager ||
      !text ||
      busy ||
      submitting.current ||
      blocker !== null ||
      optionsWaiting ||
      permissionBlocked
    )
      return
    submitting.current = true
    const used = { ...fields, ...patch }
    if (patch.harness !== undefined || patch.model !== undefined) {
      markDirty('harness', 'model', 'effort')
      setFields(used)
    }
    setBusy(true)
    setFailure(null)
    setLimit(null)
    const params = managerSpawnParams(used, manager, {
      parentSettings,
      device,
    })
    void channel
      .command('session.spawn', {
        deviceId,
        parentId: manager.threadId,
        ...params,
      })
      .then(({ sessionId: childId }) => {
        onSpawned({ deviceId, sessionId: childId })
      })
      .catch((error: unknown) => {
        submitting.current = false
        setBusy(false)
        const over = modelLimitOf(error)
        if (over) setLimit(over)
        else setFailure(t('session.failed', { reason: reasonOf(error, t) }))
      })
  }

  const formKeys = useBoardFormKeys(submit)

  return (
    <div className="arch-page" data-manager="spawn">
      <header className="arch-head">
        <button
          type="button"
          className="ibtn"
          data-act="manager-spawn-back"
          title={t('manager.back')}
          aria-label={t('manager.back')}
          onClick={onBack}
        >
          <Back />
        </button>
        <div>
          <h1>{t('manager.spawn.title')}</h1>
        </div>
        <button
          type="button"
          className="ibtn"
          aria-label={t('manager.close')}
          title={t('manager.close')}
          onClick={onClose}
        >
          <Close />
        </button>
      </header>
      <div className="arch-body">
        <form
          className="mng-wrap mg-spawn-form"
          data-manager-spawn-form
          data-manager-id={manager?.id ?? ''}
          noValidate
          {...formKeys}
        >
          {blocker ? (
            <div className="mng-sec">
              <p className="err" role="alert" data-spawn-blocker={blocker}>
                {t(blocker)}
              </p>
            </div>
          ) : null}
          <section className="mng-sec mg-spawn-context">
            <div className="form-field">
              <span className="form-label">{t('manager.manager')}</span>
              <span className="mg-fixed ell">{manager?.name || t('manager.manager')}</span>
            </div>
            {device ? (
              <div className="form-field">
                <span className="form-label">{t('manager.device')}</span>
                <span className="mg-fixed mg-spawn-device" style={wireStyle(device.wire)}>
                  <i className="wire-sq" />
                  <span className="ell">{t.text(device.name)}</span>
                </span>
              </div>
            ) : null}
          </section>
          <fieldset className="mg-fields" disabled={busy || fatalBlocker !== null}>
            <section className="mng-sec">
              <div className="form-field">
                <label className="form-label" htmlFor="mg-spawn-harness">
                  {t('tree.dialog.harness')}
                </label>
                <select
                  id="mg-spawn-harness"
                  className="req-input"
                  value={fields.harness}
                  onChange={(event) => {
                    if (!manager) return
                    markDirty('harness')
                    setFields((now) =>
                      changeManagerSpawnHarness(
                        now,
                        event.target.value,
                        manager,
                        parentSettings,
                        device,
                      ),
                    )
                    setFailure(null)
                    setLimit(null)
                  }}
                >
                  {ready.some((entry) => entry.id === fields.harness) || !fields.harness ? null : (
                    <option value={fields.harness}>{nameOf(device, fields.harness, t)}</option>
                  )}
                  {ready.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {t.harness(entry.id, entry.name)}
                    </option>
                  ))}
                </select>
              </div>
              {permissionBlocked && !wider ? (
                <p className="err" role="alert">
                  {t('permission.project.unsupported')}
                </p>
              ) : null}
              {wider ? (
                <p className="spawn-wider" data-wider={wider}>
                  {t('tree.spawn.wider', {
                    harness: harnessName(fields.harness),
                    level: t(SANDBOX_LEVEL[wider]),
                  })}
                </p>
              ) : null}
              <div className="spawn-pair">
                <div className="form-field">
                  <label className="form-label" htmlFor="mg-spawn-model">
                    {t('tree.dialog.model')}
                  </label>
                  <select
                    id="mg-spawn-model"
                    className="req-input"
                    disabled={!options}
                    value={fields.model}
                    onChange={(event) => {
                      markDirty('model', 'effort')
                      setFields((now) =>
                        changeManagerSpawnModel(now, event.target.value, inherited),
                      )
                    }}
                  >
                    {inherited.model ? (
                      <option value={INHERIT_VALUE}>
                        {t(inheritPrefix, { value: modelLabel(inherited.model) })}
                      </option>
                    ) : null}
                    {!inherited.model || allowExplicitEngineDefault ? (
                      <option value={ENGINE_DEFAULT_VALUE}>
                        {t(
                          inherited.model
                            ? 'manager.spawn.engineDefault'
                            : 'tree.dialog.modelDefault',
                        )}
                      </option>
                    ) : null}
                    {fields.model !== INHERIT_VALUE &&
                    fields.model !== ENGINE_DEFAULT_VALUE &&
                    !models.some((entry) => entry.id === fields.model) ? (
                      <option value={fields.model}>{fields.model}</option>
                    ) : null}
                    {models.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.title}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-field">
                  <label className="form-label" htmlFor="mg-spawn-effort">
                    {t('tree.dialog.effort')}
                  </label>
                  <select
                    id="mg-spawn-effort"
                    className="req-input"
                    disabled={!options || !selectedModel || selectedModel.efforts.length === 0}
                    value={fields.effort}
                    onChange={(event) => set({ effort: event.target.value }, 'effort')}
                  >
                    {inherited.effort && isInheritedModelChoice(fields.model, inherited) ? (
                      <option value={INHERIT_VALUE}>
                        {t(inheritPrefix, { value: effortLabel(inherited.effort) })}
                      </option>
                    ) : null}
                    {!(inherited.effort && isInheritedModelChoice(fields.model, inherited)) ||
                    allowExplicitEngineDefault ? (
                      <option value={ENGINE_DEFAULT_VALUE}>
                        {t(
                          inherited.effort && isInheritedModelChoice(fields.model, inherited)
                            ? 'manager.spawn.engineDefault'
                            : 'tree.dialog.modelDefault',
                        )}
                      </option>
                    ) : null}
                    {fields.effort !== INHERIT_VALUE &&
                    fields.effort !== ENGINE_DEFAULT_VALUE &&
                    !selectedModel?.efforts.some((entry) => entry.id === fields.effort) ? (
                      <option value={fields.effort}>{effortLabel(fields.effort)}</option>
                    ) : null}
                    {(selectedModel?.efforts ?? []).map((effort) => (
                      <option key={effort.id} value={effort.id}>
                        {effortLabel(effort.id)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {optionsQuery.failure ? (
                <div className="mg-spawn-options-err">
                  <span className="err" role="alert">
                    {t('manager.optionsFailed', { reason: whyNot(optionsQuery.failure.cause, t) })}
                  </span>
                  <button type="button" className="btn ghost" onClick={() => optionsQuery.retry()}>
                    {t('manager.optionsRetry')}
                  </button>
                </div>
              ) : null}
              <div className="form-field">
                <label className="form-label" htmlFor="mg-spawn-sandbox">
                  {t('tree.dialog.sandbox')}
                </label>
                <select
                  id="mg-spawn-sandbox"
                  className="req-input"
                  value={fields.sandbox}
                  onChange={(event) =>
                    set({ sandbox: event.target.value as ManagerSpawnFields['sandbox'] }, 'sandbox')
                  }
                >
                  <option value="">{t('tree.dialog.sandboxParent')}</option>
                  {SANDBOX_CHOICES.map((level) => (
                    <option
                      key={level}
                      value={level}
                      disabled={
                        parentRank === null ||
                        SANDBOX_CHOICES.indexOf(level) > parentRank ||
                        !options?.permissions.some((entry) => entry.id === PRESET_BY_SANDBOX[level])
                      }
                    >
                      {t(SANDBOX_LEVEL[level])}
                    </option>
                  ))}
                </select>
              </div>
              {forkAllowed ? (
                <fieldset className="form-field spawn-kind">
                  <legend className="form-label">{t('tree.dialog.kind')}</legend>
                  <label>
                    <input
                      type="radio"
                      name="mg-spawn-kind"
                      value="fresh"
                      checked={shownKind === 'fresh'}
                      onChange={() => {
                        markDirty('kind')
                        setFields((now) => changeManagerSpawnKind(now, 'fresh', inherited))
                      }}
                    />
                    {t('tree.dialog.fresh')}
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="mg-spawn-kind"
                      value="fork"
                      checked={shownKind === 'fork'}
                      onChange={() => {
                        markDirty('kind')
                        setFields((now) => changeManagerSpawnKind(now, 'fork', inherited))
                      }}
                    />
                    {t('tree.dialog.fork')}
                  </label>
                </fieldset>
              ) : null}
            </section>
            <section className="mng-sec">
              <div className="form-field">
                <label className="form-label" htmlFor="mg-spawn-title">
                  {t('tree.dialog.name')}
                </label>
                <input
                  id="mg-spawn-title"
                  className="req-input"
                  value={fields.title}
                  autoComplete="off"
                  placeholder={t('tree.dialog.nameHint')}
                  onChange={(event) => set({ title: event.target.value }, 'title')}
                />
              </div>
              <div className="form-field">
                <label className="form-label" htmlFor="mg-spawn-prompt">
                  {t('tree.dialog.prompt')}
                </label>
                <textarea
                  ref={promptRef}
                  id="mg-spawn-prompt"
                  className="req-input spawn-prompt"
                  value={fields.prompt}
                  rows={5}
                  onChange={(event) => set({ prompt: event.target.value }, 'prompt')}
                />
              </div>
              {shownKind === 'fresh' ? (
                <div className="form-field">
                  <label className="form-label" htmlFor="mg-spawn-background">
                    {t('tree.dialog.background')}
                  </label>
                  <textarea
                    id="mg-spawn-background"
                    className="req-input spawn-prompt"
                    value={fields.background}
                    rows={3}
                    placeholder={t('tree.dialog.backgroundHint')}
                    onChange={(event) => set({ background: event.target.value }, 'background')}
                  />
                </div>
              ) : null}
              <label className="spawn-wake">
                <input
                  type="checkbox"
                  checked={fields.wake}
                  onChange={(event) => set({ wake: event.target.checked }, 'wake')}
                />
                {t('tree.dialog.wake')}
              </label>
              <WorktreeCheck
                deviceId={deviceId}
                checked={fields.worktree}
                onChange={(worktree) => set({ worktree }, 'worktree')}
              />
            </section>
          </fieldset>
          {failure ? (
            <p className="err" role="alert">
              {failure}
            </p>
          ) : null}
          {limit ? (
            <ModelLimitNotice
              limit={limit}
              busy={busy}
              onUseModel={({ harness, model }) =>
                void submit({ harness, model, effort: ENGINE_DEFAULT_VALUE })
              }
            />
          ) : null}
          <footer className="tk-form-foot mg-form-foot">
            <span className="grow" />
            <button type="button" className="btn ghost" onClick={onBack}>
              {t('tree.dialog.cancel')}
            </button>
            <button
              type="submit"
              className="btn primary"
              data-act="manager-spawn-submit"
              disabled={submitDisabled}
              title={
                blocker ? t(blocker) : optionsWaiting ? t('manager.optionsLoading') : undefined
              }
            >
              {t('tree.dialog.start')}
            </button>
          </footer>
        </form>
      </div>
    </div>
  )
}
