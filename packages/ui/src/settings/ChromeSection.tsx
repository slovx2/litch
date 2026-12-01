import './chrome-section.css'
import {
  type ChromeSettingsRequest,
  type ChromeSettingsState,
  type DeviceView,
  keys,
} from '@litch/core'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '../app/appearance.ts'
import { reasonOf } from '../app/errors.ts'
import { InfoTip } from '../app/InfoTip.tsx'
import { SetupDialog } from '../app/SetupDialog.tsx'
import { useKey, useKeys, useServices } from '../app/services.tsx'
import type { MessageKey } from '../i18n/index.ts'
import { SavedSites, type SiteSettingsBridge, TrustAll } from './BrowserSection.tsx'

export function ChromeSection() {
  const t = useT()
  const { channel, shell } = useServices()
  const ids = useKey<string[]>(keys.devices) ?? []
  const devices = useKeys<DeviceView>(ids.map(keys.device)).filter(
    (device) => device?.kind === 'ssh',
  )
  const [state, setState] = useState<ChromeSettingsState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // 安装/开关操作期间不轮询，操作前发出的旧状态也不能覆盖操作结果。
  const revision = useRef(0)
  const mutating = useRef(false)
  const run = useCallback(
    async (request: ChromeSettingsRequest) => {
      revision.current++
      mutating.current = true
      setBusy(true)
      try {
        setState(await channel.command('chrome.settings', request))
        setError(null)
      } catch (failure) {
        setError(reasonOf(failure, t))
      } finally {
        revision.current++
        mutating.current = false
        setBusy(false)
      }
    },
    [channel, t],
  )
  useEffect(() => {
    if (shell !== 'electron') return
    let live = true
    let pending = false
    const refresh = () => {
      if (pending || mutating.current) return
      pending = true
      const before = revision.current
      void channel.command('chrome.settings', { kind: 'chrome.status' }).then(
        (next) => {
          pending = false
          if (live && before === revision.current) setState(next)
        },
        () => {
          pending = false
        },
      )
    }
    refresh()
    const timer = setInterval(refresh, 2500)
    window.addEventListener('focus', refresh)
    return () => {
      live = false
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [channel, shell])
  const sites = useMemo<SiteSettingsBridge>(() => {
    const request = (value: ChromeSettingsRequest) => channel.command('chrome.settings', value)
    return {
      policy: async () => (await request({ kind: 'chrome.status' })).sitePolicy,
      onPolicy: (receive) => {
        const timer = setInterval(() => {
          void request({ kind: 'chrome.status' }).then(
            (next) => receive(next.sitePolicy),
            () => {},
          )
        }, 2500)
        return () => clearInterval(timer)
      },
      setTrustAll: async (on) => (await request({ kind: 'chrome.trust', on })).sitePolicy,
      block: async (site) => (await request({ kind: 'chrome.block', site })).sitePolicy,
      unblock: async (host) => (await request({ kind: 'chrome.unblock', host })).sitePolicy,
      sites: async () => (await request({ kind: 'chrome.status' })).savedSites,
      forgetSite: (origin) => request({ kind: 'chrome.forget', origin }),
    }
  }, [channel])
  if (shell !== 'electron') return null
  const connected = (state?.instances.length ?? 0) > 0
  // 不兼容按哪一边该更新给出办法；商店装的和开发者模式加载的更新方式不同
  const broken = state?.instances.find((instance) => instance.incompatible) ?? null
  const status = !state
    ? 'chrome.checking'
    : !state.prepared
      ? 'chrome.unprepared'
      : !connected
        ? 'chrome.disconnected'
        : !broken
          ? 'chrome.connected'
          : broken.incompatible === 'litchOutdated'
            ? 'chrome.litchOutdated'
            : broken.source === 'store'
              ? 'chrome.extensionOutdatedStore'
              : 'chrome.extensionOutdated'
  // 开发者模式加载的扩展不会自己更新：目录里换了新版本，提示去重新加载（兼容时不挡使用）
  const reload = state?.instances.some(
    (instance) =>
      !instance.incompatible &&
      instance.source === 'unpacked' &&
      instance.version !== state.bundledVersion,
  )
  /** 连好了、没有要处理的：页面上只剩状态，对话框自己收起 */
  const settled = connected && !broken && !reload
  return (
    <ChromeView
      state={state}
      busy={busy}
      error={error}
      status={status}
      broken={broken !== null}
      outdated={broken?.incompatible === 'extensionOutdated'}
      connected={connected}
      reload={reload === true}
      settled={settled}
      sites={sites}
      devices={devices}
      run={run}
    />
  )
}

interface ViewProps {
  state: ChromeSettingsState | null
  busy: boolean
  error: string | null
  /** 现在的状态，一句话（对话框里写全） */
  status: MessageKey
  broken: boolean
  /** 扩展比 Litch 旧：给“打开扩展页”去更新 */
  outdated: boolean
  connected: boolean
  /** 开发者模式加载的扩展有新版本可重新加载 */
  reload: boolean
  settled: boolean
  sites: SiteSettingsBridge
  devices: (DeviceView | undefined)[]
  run(request: ChromeSettingsRequest): Promise<void>
}

/**
 * 页面上：总开关一行，扩展一行（名字、状态牌子、连上的是哪个 Chrome、一个“连接…/更新…”按钮；连好了只剩状态和停止），
 * 网站权限，远程设备的范围。装扩展的步骤、商店链接、手动加载的目录都在“连接…”打开的对话框里，连好后对话框自己收起
 */
function ChromeView({
  state,
  busy,
  error,
  status,
  broken,
  outdated,
  connected,
  reload,
  settled,
  sites,
  devices,
  run,
}: ViewProps) {
  const t = useT()
  const [setup, setSetup] = useState(false)
  // 连好了就收起对话框：步骤已经用不着了
  useEffect(() => {
    if (settled) setSetup(false)
  }, [settled])
  if (state && !state.supported) {
    return (
      <section className="set-block" data-chrome-settings>
        <p className="set-note">{t('chrome.unsupported')}</p>
      </section>
    )
  }
  const tone = broken
    ? 'err'
    : connected
      ? 'ok'
      : status === 'chrome.disconnected'
        ? 'wait'
        : 'mute'
  return (
    <section className="set-block" data-chrome-settings>
      <div className="set-rows">
        <div className="set-row">
          <div className="set-switch-text">
            <label htmlFor="chrome-enable">{t('chrome.enable')}</label>
          </div>
          <button
            id="chrome-enable"
            className="switch"
            type="button"
            role="switch"
            aria-checked={state?.enabled ?? false}
            disabled={busy || !state}
            onClick={() => void run({ kind: 'chrome.enable', enabled: !state?.enabled })}
          >
            <i />
          </button>
        </div>
        <div className="set-row" data-chrome-row>
          <span className="set-status">
            <span>{t('chrome.extensionName')}</span>
            <span className={`pill ${tone}`} role="status" data-chrome-state>
              {t(broken ? 'chrome.incompatible' : status)}
            </span>
            {state?.instances.map((instance) => (
              <span key={instance.id} className="tool-when" data-chrome-instance>
                {`${instance.name} ${instance.version}`}
              </span>
            ))}
          </span>
          {!settled ? (
            <button
              className="btn primary"
              type="button"
              data-act="chrome-setup"
              disabled={!state}
              onClick={() => setSetup(true)}
            >
              {t(connected ? 'chrome.updateAction' : 'chrome.connectAction')}
            </button>
          ) : null}
          {connected ? (
            <button
              className="btn"
              type="button"
              disabled={busy || !state?.instances.length}
              onClick={() => void run({ kind: 'chrome.stop' })}
            >
              {t('chrome.stop')}
            </button>
          ) : null}
        </div>
      </div>
      {state?.instances.some((instance) => instance.stopped) ? (
        <p className="set-note err" role="alert" data-chrome-stopped>
          {t('chrome.stopped')}
        </p>
      ) : null}
      {error || state?.lastError ? (
        <p className="set-note err" role="alert">
          {error ?? state?.lastError}
        </p>
      ) : null}
      {setup && state ? (
        <SetupDialog title={t('chrome.setupTitle')} wide onClose={() => setSetup(false)}>
          <ChromeSteps
            state={state}
            busy={busy}
            error={error}
            status={status}
            broken={broken}
            outdated={outdated}
            connected={connected}
            reload={reload}
            run={run}
          />
        </SetupDialog>
      ) : null}
      <TrustAll bridge={sites} />
      <SavedSites bridge={sites} />
      {devices.length ? (
        <>
          <h4 className="set-sub">
            {t('chrome.remote')}
            <InfoTip text={t('chrome.remoteNote')} />
          </h4>
          <div className="set-rows">
            {devices.map((device) =>
              device ? (
                <div className="set-row" key={device.id}>
                  <div className="set-switch-text">
                    <span>{t.text(device.name)}</span>
                  </div>
                  <button
                    className="switch"
                    type="button"
                    role="switch"
                    aria-label={t.text(device.name)}
                    aria-checked={state?.allowedDevices.includes(device.id) ?? false}
                    disabled={busy || !state?.enabled}
                    onClick={() =>
                      void run({
                        kind: 'chrome.device',
                        deviceId: device.id,
                        enabled: !state?.allowedDevices.includes(device.id),
                      })
                    }
                  >
                    <i />
                  </button>
                </div>
              ) : null,
            )}
          </div>
        </>
      ) : null}
    </section>
  )
}

/** “连接…”对话框里的内容：实时状态、商店安装、手动加载（备选）。状态跟着轮询刷新 */
function ChromeSteps({
  state,
  busy,
  error,
  status,
  broken,
  outdated,
  connected,
  reload,
  run,
}: Omit<ViewProps, 'settled' | 'sites' | 'devices'> & { state: ChromeSettingsState }) {
  const t = useT()
  const store = state.storeUrl
  const prepare = (
    <button
      className="btn"
      type="button"
      disabled={busy}
      onClick={() => void run({ kind: 'chrome.prepare' })}
    >
      {t('chrome.prepare')}
    </button>
  )
  const folder = state.prepared ? (
    <>
      <p className="set-para">{t('chrome.install')}</p>
      <div className="chrome-extension-path">
        <code>{state.extensionDirectory}</code>
      </div>
      <p className="set-note">
        {t('chrome.version', { version: state.bundledVersion })} · {state.extensionId}
      </p>
    </>
  ) : null
  const unpackedActions = (
    <>
      <button
        className="btn"
        type="button"
        disabled={busy || !state.prepared}
        onClick={() => void run({ kind: 'chrome.extensions' })}
      >
        {t('chrome.extensions')}
      </button>
      <button
        className="btn"
        type="button"
        disabled={busy || !state.prepared}
        onClick={() => void run({ kind: 'chrome.directory' })}
      >
        {t('chrome.directory')}
      </button>
    </>
  )
  return (
    <div className="chrome-steps" data-chrome-steps>
      {/* 现在的状态写全：不兼容时写该更新哪一边 */}
      <p className={broken ? 'set-para err' : 'set-para'} role="status" data-chrome-status>
        {t(status)}
      </p>
      {state.platform ? <p className="set-note">{t(`chrome.browsers.${state.platform}`)}</p> : null}
      {reload ? (
        <p className="set-note" data-chrome-reload>
          {t('chrome.reloadAvailable', { version: state.bundledVersion })}
        </p>
      ) : null}
      {store ? (
        <>
          <p className="set-para">{t('chrome.storeInstall')}</p>
          <div className="set-actions chrome-actions">
            <button
              className="btn primary"
              type="button"
              data-chrome-store
              disabled={busy}
              onClick={() => void run({ kind: 'chrome.store' })}
            >
              {t(connected ? 'chrome.store' : 'chrome.storeInstallAction')}
            </button>
            {state.prepared && (!connected || outdated) ? (
              <button
                className="btn"
                type="button"
                disabled={busy}
                onClick={() => void run({ kind: 'chrome.extensions' })}
              >
                {t('chrome.extensions')}
              </button>
            ) : null}
          </div>
          {state.prepared && !connected ? (
            <p className="set-note" data-chrome-waiting>
              {t('chrome.waitingHelp')}
            </p>
          ) : null}
          <details className="chrome-unpacked" data-chrome-unpacked>
            <summary>{t('chrome.unpacked')}</summary>
            <p className="set-note">{t('chrome.manualPrepare')}</p>
            <div className="set-actions chrome-actions">{prepare}</div>
            {folder}
            <div className="set-actions chrome-actions">{unpackedActions}</div>
          </details>
        </>
      ) : (
        <>
          {folder}
          <div className="set-actions chrome-actions">
            {prepare}
            {unpackedActions}
          </div>
        </>
      )}
      {error ? (
        <p className="set-note err" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
