import type { DeviceView } from '@litch/core'
import { useEffect, useState } from 'react'
import { useT } from '../app/appearance.ts'
import { Ban, Check, Icon } from '../app/icons.tsx'
import { SetupDialog } from '../app/SetupDialog.tsx'
import { showToast } from '../app/toasts.tsx'
import { Dot, type DotTone } from '../external/parts.tsx'
import type { MessageKey } from '../i18n/index.ts'
import { ExternalLink } from '../transcript/ExternalLink.tsx'

type Status = NonNullable<DeviceView['remoteChrome']>

const CONDITIONS = {
  unprepared: ['chrome.unprepared', 'mute'],
  conflict: ['chrome.device.conflict', 'err'],
  waiting: ['chrome.disconnected', 'wait'],
  connected: ['chrome.connected', 'ok'],
  stopped: ['chrome.device.stopped', 'mute'],
  incompatible: ['chrome.device.incompatible', 'err'],
  error: ['chrome.device.error', 'err'],
} as const satisfies Record<Status['condition'], readonly [MessageKey, string]>

const DOT = { ok: 'ok', err: 'err', wait: 'wait', mute: 'off' } as const satisfies Record<
  string,
  DotTone
>

const NOTES: Partial<Record<Status['condition'], MessageKey>> = {
  connected: 'chrome.device.enabled',
  waiting: 'chrome.waitingHelp',
  stopped: 'chrome.stopped',
  incompatible: 'chrome.device.updateNote',
  error: 'chrome.device.errorNote',
}

function ChromeCommand({ command }: { command: string }) {
  const t = useT()
  const [copiedAt, setCopiedAt] = useState<number | null>(null)
  useEffect(() => {
    if (copiedAt === null) return
    const timer = window.setTimeout(() => setCopiedAt(null), 1500)
    return () => window.clearTimeout(timer)
  }, [copiedAt])
  const copied = copiedAt !== null
  const label = t(copied ? 'chrome.device.copied' : 'chrome.device.copy')
  return (
    <div className="cfail-cmd device-chrome-command">
      {/* 只滚动命令，复制按钮固定在右侧。键盘聚焦后也能查看全文。 */}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: 允许键盘滚动较长的命令。 */}
      <code className="mono" title={command} tabIndex={0}>
        {command}
      </code>
      <button
        type="button"
        className="mini"
        title={label}
        aria-label={label}
        data-copied={copied}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(command)
            setCopiedAt(performance.now())
          } catch {
            setCopiedAt(null)
            showToast({
              id: 'device-chrome-copy',
              text: (t) => t('chrome.device.copyError'),
              tone: 'err',
              lifeMs: 4000,
            })
          }
        }}
      >
        {copied ? <Check /> : <Icon name="copy" small />}
      </button>
    </div>
  )
}

function SetupSteps({ status }: { status: Status }) {
  const t = useT()
  return (
    <ol className="device-chrome-steps">
      <li>
        <div className="mng-sec-body">
          <strong>{t('chrome.device.prepareStep')}</strong>
          <p className="mng-sec-note">{t('chrome.device.prepareNote')}</p>
          <ChromeCommand key={status.prepareCommand} command={status.prepareCommand} />
        </div>
      </li>
      <li>
        <div className="mng-sec-body">
          <strong>{t('chrome.device.installStep')}</strong>
          <p className="mng-sec-note">
            {t('chrome.device.installNote', { host: status.hostLabel })}
          </p>
          {status.storeUrl ? (
            <div>
              <ExternalLink className="linkish" href={status.storeUrl} openInSystem>
                {t('chrome.store')}
              </ExternalLink>
            </div>
          ) : null}
        </div>
      </li>
      <li>
        <div className="mng-sec-body">
          <strong>{t('chrome.device.accessStep')}</strong>
          <p className="mng-sec-note">
            {t(status.enabled ? 'chrome.device.accessOn' : 'chrome.device.enableNote')}
          </p>
          {status.enabled ? null : (
            <ChromeCommand key={status.enableCommand} command={status.enableCommand} />
          )}
        </div>
      </li>
    </ol>
  )
}

/**
 * 页面上只一行：名字、状态、一个主要动作。没连上时“连接…”打开对话框，步骤、命令、商店链接和实时状态都在里面；
 * 连上之后整块按 connected 换一个 key 重挂，对话框随之收起，只剩状态。停用命令同样放进对话框。
 */
function ChromePanel({ status, connected }: { status: Status; connected: boolean }) {
  const t = useT()
  const [dialog, setDialog] = useState<'setup' | 'disable' | null>(null)
  const [condition, tone] =
    status.condition === 'waiting' && !status.enabled
      ? (['chrome.device.disabled', 'mute'] as const)
      : CONDITIONS[status.condition]
  const note =
    status.condition === 'waiting' && !status.enabled ? undefined : NOTES[status.condition]
  const disableLabel = t('chrome.device.disableCommand')
  const label = t(condition)
  /** 停止、版本不对、出错：原因和办法照写在行下（出错原因和怎么办必须写） */
  const problem = note && (tone === 'err' || status.condition === 'stopped') ? note : undefined
  return (
    <section
      className="mng-sec"
      data-sec="device-chrome"
      data-condition={status.condition}
      data-open={dialog === 'setup'}
    >
      <div className="mng-sec-head">
        <h2>{t('chrome.device.title')}</h2>
        <Dot tone={DOT[tone]} label={label} />
        <span
          className="mng-sum ell"
          role="status"
          data-chrome-state={status.condition}
          title={note && tone === 'ok' ? `${status.hostLabel} · ${t(note)}` : status.hostLabel}
        >
          {label}
        </span>
        <span className="grow" />
        <div className="device-chrome-actions">
          {connected ? null : (
            <button
              type="button"
              className="btn primary"
              data-act="device-chrome-setup"
              aria-haspopup="dialog"
              onClick={() => setDialog('setup')}
            >
              {t('chrome.device.connect')}
            </button>
          )}
          {status.enabled ? (
            <button
              type="button"
              className="ibtn"
              data-act="device-chrome-disable"
              title={disableLabel}
              aria-label={disableLabel}
              aria-haspopup="dialog"
              onClick={() => setDialog('disable')}
            >
              <Ban />
            </button>
          ) : null}
        </div>
      </div>
      {problem ? <p className="mng-sec-note">{t(problem)}</p> : null}
      {dialog === 'setup' ? (
        <SetupDialog title={t('chrome.device.title')} wide onClose={() => setDialog(null)}>
          <div data-chrome-panel="setup">
            <p className="device-chrome-live" role="status">
              <Dot tone={DOT[tone]} label={label} />
              <span>{label}</span>
            </p>
            {status.condition === 'waiting' && status.enabled ? (
              <p className="mng-sec-note">{t('chrome.waitingHelp')}</p>
            ) : null}
            <SetupSteps status={status} />
          </div>
        </SetupDialog>
      ) : dialog === 'disable' && status.enabled ? (
        <SetupDialog title={disableLabel} wide onClose={() => setDialog(null)}>
          <div className="mng-sec-body" data-chrome-panel="disable">
            <p className="mng-sec-note">
              {t('chrome.device.disableNote', { host: status.hostLabel })}
            </p>
            <ChromeCommand key={status.disableCommand} command={status.disableCommand} />
          </div>
        </SetupDialog>
      ) : null}
    </section>
  )
}

export function DeviceChromeSection({ device }: { device: DeviceView }) {
  const status = device.remoteChrome
  if (!status) return null
  const connected = status.condition === 'connected' && status.enabled
  // 从未连接进入已连接时整块重挂：开着的连接对话框随之关掉，只剩状态。
  return <ChromePanel key={`${device.id}:${connected}`} status={status} connected={connected} />
}
