// 远程设备服务的一键升级，以及本机强制换上共用的确认框。
// 状态由核心记（DeviceView.remoteUpgrade），点了按钮、确认之后发 device.upgradeService；判断都在 service.ts 里。
// 强制换上需明确确认会打断的回合和后台任务。
import type {
  DeviceView,
  RemoteUpgradeView,
  ServiceBusyView,
  ServiceUpgradeView,
} from '@litch/core'
import { useState } from 'react'
import { useT } from '../app/appearance.ts'
import { Confirm } from '../app/Confirm.tsx'
import { nameOf } from '../app/device.ts'
import { SetupDialog } from '../app/SetupDialog.tsx'
import { useServices } from '../app/services.tsx'
import { showToast } from '../app/toasts.tsx'
import {
  busyLine,
  busyShort,
  firstLine,
  installCommand,
  remoteButtonOf,
  remoteDoneLine,
  remoteNoticeOf,
  remoteOlderLine,
  remoteSteps,
} from './service.ts'
import { GuideSteps } from './status.tsx'

type Mode = 'start' | 'retry' | 'cancel' | 'force'

/** 发一次 device.upgradeService。被拒（上一步没做完之类）时提示原因 */
function useUpgrade(deviceId: string): (mode: Mode) => void {
  const { channel } = useServices()
  return (mode) => {
    channel.command('device.upgradeService', { deviceId, mode }).catch((error: unknown) => {
      showToast({
        id: 'remote-upgrade',
        lifeMs: 6000,
        text: () => (error instanceof Error ? error.message : String(error)),
      })
    })
  }
}

/** 等空闲换上时状态行上的一句：忙的原因压成一小段（“Claude Code 有回合正在运行 · 4 个后台任务”） */
export function BusySummary({ device, busy }: { device: DeviceView; busy: ServiceBusyView[] }) {
  const t = useT()
  if (busy.length === 0) return null
  const parts = busy.map((entry) => {
    const line = busyShort(entry, (id) => nameOf(device, id, t), t('list.comma'))
    return t(line.key, line.args)
  })
  return (
    <div className="cfail-text svc-busy-sum" data-busy-summary>
      {parts.join(' · ')}
    </div>
  )
}

/** “详细信息”里忙的原因，一条一行；后台任务每条命令一行、只显示第一行，完整命令在悬停提示里 */
export function BusyDetails({ device, busy }: { device: DeviceView; busy: ServiceBusyView[] }) {
  const t = useT()
  return (
    <ul className="svc-busy" data-busy-details>
      {busy.map((entry) => {
        const key = `${entry.reason}:${entry.harnesses.join(',')}`
        if (entry.reason === 'backgroundTasks') {
          const line = busyShort(entry, (id) => nameOf(device, id, t), t('list.comma'))
          return (
            <li key={key} data-busy={entry.reason}>
              {t(line.key, line.args)}
              {entry.details && entry.details.length > 0 ? (
                <ul className="svc-tasks">
                  {entry.details.map((command, index) => (
                    <li
                      // biome-ignore lint/suspicious/noArrayIndexKey: 命令可能重复，顺序就是身份
                      key={index}
                      className="ell mono"
                      title={command}
                    >
                      {firstLine(command)}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          )
        }
        const line = busyLine(entry, (id) => nameOf(device, id, t), t('list.comma'))
        return (
          <li key={key} data-busy={entry.reason}>
            {t(line.key, line.args)}
          </li>
        )
      })}
    </ul>
  )
}

/** 第一次确认：在那台机器上做什么、用哪条命令、会不会打断 */
function UpgradeConfirm({
  device,
  view,
  onYes,
  onClose,
}: {
  device: DeviceView
  view: RemoteUpgradeView
  onYes(): void
  onClose(): void
}) {
  const t = useT()
  const name = t.text(device.name)
  const swap = view.action === 'swap'
  const to = view.target
  const from = view.running
  return (
    <Confirm
      title={t(swap ? 'service.remote.confirm.swapTitle' : 'service.remote.confirm.title', {
        name,
      })}
      yes={t(swap ? 'service.remote.confirm.swapYes' : 'service.remote.confirm.yes')}
      no={t('service.remote.confirm.no')}
      tone="primary"
      onYes={onYes}
      onClose={onClose}
    >
      <div className="svc-confirm" data-confirm={swap ? 'swap' : 'upgrade'}>
        <span>
          {swap
            ? t('service.remote.confirm.swapVersion', {
                installed: view.installed ?? to,
                from: from ?? '—',
              })
            : from === null
              ? t('service.remote.confirm.version.unknown', { to })
              : t('service.remote.confirm.version', { to, from })}
        </span>
        {!swap && view.method !== null ? (
          <>
            <span>
              {t(
                view.method === 'brew'
                  ? 'service.remote.confirm.brew'
                  : 'service.remote.confirm.script',
                {
                  to,
                },
              )}
            </span>
            <code className="svc-cmd mono" data-command>
              {installCommand(view.method, to)}
            </code>
          </>
        ) : null}
        <span>
          {t(
            view.autostart
              ? 'service.remote.confirm.autostart'
              : view.managed
                ? 'service.remote.confirm.managed'
                : 'service.remote.confirm.idle',
          )}
        </span>
      </div>
    </Confirm>
  )
}

/** “立即换上”的第二次确认：会打断的事逐条写出来 */
export function ForceConfirm({
  device,
  busy,
  onYes,
  onClose,
}: {
  device: DeviceView
  busy: ServiceUpgradeView['busy']
  onYes(): void
  onClose(): void
}) {
  const t = useT()
  return (
    <Confirm
      title={t('service.remote.force.title')}
      yes={t('service.remote.force.yes')}
      no={t('service.remote.confirm.no')}
      onYes={onYes}
      onClose={onClose}
    >
      <div className="svc-confirm" data-confirm="force">
        {busy.length === 0 ? (
          // 不知道忙不忙（还没问过）：只说会打断进行中的回合
          <span>{t('service.remote.force.now', { name: t.text(device.name) })}</span>
        ) : (
          <>
            <span>{t('service.remote.force.note', { name: t.text(device.name) })}</span>
            <span>
              {t('service.batch.forceNote', {
                count: busy
                  .filter((entry) => entry.reason === 'backgroundTasks')
                  .reduce((sum, entry) => sum + (entry.count ?? 0), 0),
              })}
            </span>
          </>
        )}
        <ul className="svc-busy">
          {busy.map((entry) => {
            const line = busyLine(entry, (id) => nameOf(device, id, t), t('list.comma'))
            return (
              <li key={`${entry.reason}:${entry.harnesses.join(',')}`}>{t(line.key, line.args)}</li>
            )
          })}
        </ul>
        <span>{t('service.remote.force.clients')}</span>
      </div>
    </Confirm>
  )
}

/** “升级”或“换上新版”：点了先确认。没有按钮（做不了、认不出安装方式……）时什么都不画 */
export function UpgradeButton({ device, view }: { device: DeviceView; view: RemoteUpgradeView }) {
  const t = useT()
  const upgrade = useUpgrade(device.id)
  const [asking, setAsking] = useState(false)
  const button = remoteButtonOf(view)
  if (button === null) return null
  const failed = view.phase.step === 'failed'
  return (
    <>
      <button
        type="button"
        className="btn primary"
        data-act={`remote-${button}`}
        onClick={() => setAsking(true)}
      >
        {t(
          failed
            ? 'service.remote.again'
            : button === 'swap'
              ? 'service.remote.swap'
              : 'service.remote.upgrade',
        )}
      </button>
      {asking ? (
        <UpgradeConfirm
          device={device}
          view={view}
          onYes={() => {
            setAsking(false)
            upgrade('start')
          }}
          onClose={() => setAsking(false)}
        />
      ) : null}
    </>
  )
}

/** 设备服务一节里远程设备的那一段：比应用旧、进行到哪一步、没做成的原因和办法 */
export function RemoteUpgradeNote({
  device,
  view,
}: {
  device: DeviceView
  view: RemoteUpgradeView
}) {
  const t = useT()
  const upgrade = useUpgrade(device.id)
  /** 远端的原话摆没摆出来：默认收着，点“详情”才摆 */
  const [forcing, setForcing] = useState(false)
  const [said, setSaid] = useState(false)
  /** 开着“查看步骤”的对话框 */
  const [guide, setGuide] = useState(false)
  const notice = remoteNoticeOf(view)
  const { phase } = view
  const to = view.target
  const steps = remoteSteps(
    view,
    device.connection === 'online' ? (device.service?.pid ?? null) : null,
  )
  if (notice === null) return null
  if (notice === 'done') {
    const line = remoteDoneLine(view)
    return (
      <div className="cfail svc-note" data-remote-note="done">
        <div className="cfail-text">{t(line.key, line.args)}</div>
      </div>
    )
  }
  const older = remoteOlderLine(view)
  return (
    <div
      className="cfail svc-note"
      data-remote-note={notice}
      data-remote-method={view.method ?? 'unknown'}
    >
      {notice === 'older' || notice === 'failed' ? (
        <div className="cfail-text">{t(older.key, older.args)}</div>
      ) : null}
      {notice === 'installing' ? (
        <div className="cfail-text">{t('service.remote.installing', { to })}</div>
      ) : null}
      {notice === 'stopping' || notice === 'forcing' || notice === 'reconnecting' ? (
        <div className="cfail-text">
          {t(view.autostart ? `service.remote.${notice}.autostart` : `service.remote.${notice}`)}
        </div>
      ) : null}
      {notice === 'waiting' && phase.step === 'waiting' ? (
        // 等空闲换上：一行原因摘要，加看得见的按钮；原因明细和重试时机在“详细信息”里
        <>
          <BusySummary device={device} busy={phase.busy} />
          <div className="svc-acts">
            {view.capable && !view.managed && view.action === 'swap' ? (
              <button
                type="button"
                className="btn danger"
                data-act="remote-force"
                data-service-restart
                disabled={phase.checking}
                onClick={() => setForcing(true)}
              >
                {t(view.autostart ? 'service.remote.restartNow' : 'service.remote.force.yes')}
              </button>
            ) : null}
            <button
              type="button"
              className="btn"
              data-act="remote-retry"
              disabled={phase.checking}
              onClick={() => upgrade('retry')}
            >
              {t(phase.checking ? 'service.remote.checking' : 'service.remote.retry')}
            </button>
            <button
              type="button"
              className="btn"
              data-act="remote-cancel"
              disabled={phase.checking}
              onClick={() => upgrade('cancel')}
            >
              {t('service.batch.cancel')}
            </button>
          </div>
        </>
      ) : null}
      {notice === 'restart' ? (
        <div className="cfail-text">{t('service.remote.restart.short', { to })}</div>
      ) : null}
      {notice === 'failed' && phase.step === 'failed' ? (
        <div className="cfail-text" data-failed={phase.at}>
          {t(`service.remote.failed.${phase.at}`, { to, installed: view.installed ?? '' })}
          {phase.text ? ` ${t.text(phase.text)}` : ''}
          {phase.diskSpace ? (
            <div>
              {t('service.remote.diskSpace', {
                path: phase.diskSpace.path,
                required: phase.diskSpace.requiredKiB,
                available: phase.diskSpace.availableKiB,
              })}
            </div>
          ) : null}
        </div>
      ) : null}
      {notice === 'older' || notice === 'failed' || steps.length > 0 ? (
        <div className="svc-acts">
          <UpgradeButton device={device} view={view} />
          {steps.length > 0 ? (
            // 要在那台机器上自己动手的：步骤和命令放进对话框
            <button
              type="button"
              className={remoteButtonOf(view) === null ? 'btn primary' : 'btn'}
              data-act="remote-steps"
              aria-haspopup="dialog"
              onClick={() => setGuide(true)}
            >
              {t('service.steps')}
            </button>
          ) : null}
          {notice === 'older' && view.capable && view.autostart && view.action === 'swap' ? (
            // 系统自启管着、新版已装好：除了等空闲时换上，也可以现在就重启
            <button
              type="button"
              className="btn danger"
              data-act="remote-restart-now"
              data-service-restart
              onClick={() => setForcing(true)}
            >
              {t('service.remote.restartNow')}
            </button>
          ) : null}
          {phase.step === 'failed' && phase.detail ? (
            <button
              type="button"
              className="btn"
              aria-expanded={said}
              onClick={() => setSaid((value) => !value)}
            >
              {t('sidebar.detail')}
            </button>
          ) : null}
        </div>
      ) : null}
      {said && phase.step === 'failed' && phase.detail ? (
        <pre className="cfail-detail mono">{phase.detail}</pre>
      ) : null}
      {guide && steps.length > 0 ? (
        <SetupDialog title={t('service.title')} wide onClose={() => setGuide(false)}>
          <div className="cfail" data-remote-steps>
            {notice === 'older' && view.capable ? (
              <div className="cfail-text">
                {t(
                  view.action === 'swap'
                    ? 'service.remote.managedSwap'
                    : 'service.remote.unknownMethod',
                )}
              </div>
            ) : notice === 'restart' ? (
              <div className="cfail-text">{t('service.remote.restart', { to })}</div>
            ) : null}
            <GuideSteps steps={steps} args={{ to, pid: device.service?.pid ?? '' }} />
          </div>
        </SetupDialog>
      ) : null}
      {forcing ? (
        <ForceConfirm
          device={device}
          busy={phase.step === 'waiting' ? phase.busy : []}
          onClose={() => setForcing(false)}
          onYes={() => {
            setForcing(false)
            upgrade('force')
          }}
        />
      ) : null}
    </div>
  )
}
