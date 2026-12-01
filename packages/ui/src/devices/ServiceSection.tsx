// 设备详情里的“设备服务”一节：这台设备上在跑的常驻服务是哪一版、从哪份适配器起的、什么时候起的、怎么起的。
// 本机另外说这一次连接换没换版本——换上了新版说一句；比应用自带的旧而没换成的，说清为什么、该怎么办。
// 远程设备在跑的比应用旧时，这里有一键升级（RemoteUpgrade.tsx）。
// 一眼只答三件事：在跑哪一版、现在什么状态（一个短语）、现在能做什么（看得见的按钮，每种状态只一个重启）。
// 来源、启动时间、进程号、忙的原因明细、重试时机都收在默认合上的“详细信息”里。
// 只在连着的时候有这一节：没连上时在跑的是哪一份说不准，上次知道的不拿出来当现在的。
// 例外是远程设备的一键升级：正在升级（停了服务、正在重连），或者旧到连不上（也给同一个按钮），没连着也摆出来。
// 判断都在 service.ts 里，这里只管摆。
import type { DeviceView, ServiceUpgradeView } from '@litch/core'
import { useEffect, useId, useRef, useState } from 'react'
import { useT } from '../app/appearance.ts'
import { Fold } from '../app/Fold.tsx'
import { SetupDialog } from '../app/SetupDialog.tsx'
import { useServices } from '../app/services.tsx'
import { showToast } from '../app/toasts.tsx'
import { BusyDetails, BusySummary, ForceConfirm, RemoteUpgradeNote } from './RemoteUpgrade.tsx'
import { useRestart } from './RestartService.tsx'
import {
  endSteps,
  FOREGROUND_STEPS,
  noticeOf,
  olderLine,
  originOf,
  pillOf,
  remotePillOf,
  replacedLine,
  restartActionOf,
  restartItemOf,
  type ServiceNotice,
  staleRemote,
  staleService,
} from './service.ts'
import { GuideSteps } from './status.tsx'

/** “再试一次”有了结果之后的那条提示留多久 */
const TOLD_MS = 6000
/** 重启命令回了以后，等停止或重连的状态推过来最多这么久；推送可能晚于命令的回复 */
const ANSWER_GRACE_MS = 2000

/** 命令行的原话，照原样摆出来 */
function Said({ detail }: { detail: string | null }) {
  const t = useT()
  if (!detail) return null
  return (
    <div className="svc-said">
      <span className="devp-note">{t('service.said')}</span>
      <pre className="cfail-detail mono">{detail}</pre>
    </div>
  )
}

interface NoteProps {
  device: DeviceView
  upgrade: ServiceUpgradeView
  notice: ServiceNotice
  /** 点了“再试一次”，正在重新连接 */
  retrying: boolean
  onRetry(): void
}

/** 这一次连接换版本的结果：换上了新版，或者没换成的原因和该怎么办 */
function UpgradeNote({ device, upgrade, notice, retrying, onRetry }: NoteProps) {
  const t = useT()
  /** 开着的确认框或步骤对话框 */
  const [forcing, setForcing] = useState(false)
  const phase = device.restart?.phase.step
  const canForce = device.restart?.blocked === null && phase !== 'starting' && phase !== 'stopping'
  if (notice === 'replaced') {
    const line = replacedLine(upgrade)
    return (
      <div className="cfail svc-note" data-service-note="replaced">
        <div className="cfail-text">{t(line.key, line.args)}</div>
      </div>
    )
  }
  const older = olderLine(upgrade)
  const steps = notice === 'unsupported' ? endSteps(upgrade.pid) : []
  if (notice === 'busy') {
    // 忙着没换成：一行原因摘要，加看得见的按钮；原因明细和“什么时候再试”在“详细信息”里
    return (
      <div className="cfail svc-note" data-service-note="busy">
        <BusySummary device={device} busy={upgrade.busy} />
        <div className="svc-acts">
          <button
            type="button"
            className="btn danger"
            data-act="service-force"
            data-service-restart
            disabled={retrying || !canForce}
            onClick={() => setForcing(true)}
          >
            {t(upgrade.autostart ? 'service.remote.restartNow' : 'service.remote.force.yes')}
          </button>
          <button
            type="button"
            className="btn"
            data-act="service-retry"
            disabled={retrying}
            onClick={onRetry}
          >
            {t(retrying ? 'service.retrying' : 'service.retry')}
          </button>
        </div>
        {forcing ? (
          <ForceDialog device={device} busy={upgrade.busy} onClose={() => setForcing(false)} />
        ) : null}
      </div>
    )
  }
  // 要用户自己动手的（前台运行、太旧停不了、没停成）：一句原因，步骤和命令行输出放进对话框
  const short = notice === 'failed' ? 'service.failed' : (`service.${notice}.short` as const)
  const hasMore = notice !== 'failed' || upgrade.detail !== null
  return (
    <div className="cfail svc-note" data-service-note={notice}>
      <div className="cfail-text">{t(short)}</div>
      {hasMore ? (
        <div className="svc-acts">
          <button
            type="button"
            className="btn primary"
            data-act="service-steps"
            aria-haspopup="dialog"
            onClick={() => setForcing(true)}
          >
            {t(notice === 'failed' ? 'service.said.open' : 'service.steps')}
          </button>
        </div>
      ) : null}
      {forcing ? (
        <SetupDialog title={t('service.title')} wide onClose={() => setForcing(false)}>
          <div className="cfail" data-service-steps={notice}>
            <div className="cfail-text">{t(older.key, older.args)}</div>
            {notice === 'failed' ? null : (
              <div className="cfail-text">{t(`service.${notice}`)}</div>
            )}
            {notice === 'foreground' ? <GuideSteps steps={FOREGROUND_STEPS} /> : null}
            {notice === 'unsupported' ? (
              steps.length > 0 ? (
                <GuideSteps steps={steps} args={{ pid: upgrade.pid ?? '' }} />
              ) : (
                <div className="cfail-guide">
                  <span>{t('service.unsupported.noPid')}</span>
                </div>
              )
            ) : null}
            {notice === 'unsupported' || notice === 'failed' ? (
              <Said detail={upgrade.detail} />
            ) : null}
          </div>
        </SetupDialog>
      ) : null}
    </div>
  )
}

/** 本机“立即换上”：先确认会打断什么，再发强制重启 */
function ForceDialog({
  device,
  busy,
  onClose,
}: {
  device: DeviceView
  busy: ServiceUpgradeView['busy']
  onClose(): void
}) {
  const { channel } = useServices()
  return (
    <ForceConfirm
      device={device}
      busy={busy}
      onClose={onClose}
      onYes={() => {
        onClose()
        channel
          .command('device.restartService', { deviceId: device.id, mode: 'force' })
          .catch((error: unknown) => {
            showToast({
              id: 'service-force',
              tone: 'err',
              lifeMs: 6000,
              text: () => String(error),
            })
          })
      }}
    />
  )
}

export function ServiceSection({
  device,
  reveal = false,
}: {
  device: DeviceView
  /** 一出来就打开、滚到眼前，焦点放到升级按钮上（侧栏设备行上的升级记号点进来的） */
  reveal?: boolean
}) {
  const { channel } = useServices()
  const t = useT()
  const id = useId()
  const restart = useRestart(device.id, false)
  const restartItem = restartItemOf(device)
  const { upgrade } = device
  const online = device.connection === 'online'
  // 没连着时在跑的是哪一份说不准：上次知道的不摆出来
  const service = online ? device.service : null
  const queued = device.restart?.autoUpgrade === true
  const remote = device.remoteUpgrade
  const notice = noticeOf(upgrade)
  /** 远程设备的一键升级在进行中，或者有没做成、换上了要说的 */
  const remoteBusy = remote !== null && remote.phase.step !== 'idle'
  const stale = staleService(device) || staleRemote(device) || remoteBusy
  /** “详细信息”开没开：默认合上，只记在内存里 */
  const [details, setDetails] = useState(false)
  const box = useRef<HTMLElement>(null)
  // 点升级记号进来的：滚到这一节，焦点放到该按的那个按钮上（远程的“升级”、本机的“立即重试”），都没有就落在第一个按钮上
  useEffect(() => {
    if (!reveal) return
    const sec = box.current
    if (!sec) return
    sec.scrollIntoView({ block: 'start' })
    const target = ['[data-act^="remote-"]', '[data-act="service-retry"]', '.mng-sec button']
      .map((selector) => sec.querySelector<HTMLElement>(selector))
      .find((found) => found !== null)
    target?.focus({ preventScroll: true })
  }, [reveal])

  /**
   * 点了“再试一次”，还没有结果：sent 是命令还没回，answered 是命令回了、等重启的状态推过来，
   * expired 是回了之后一直没见到重启的任何一步
   */
  const [retrying, setRetrying] = useState<false | 'sent' | 'answered' | 'expired'>(false)
  /** 点了之后看到过它在停、在起或在重新连接：再回到一个定下来的状态，就是这一次有了结果 */
  const left = useRef(false)
  const linking =
    (device.connection === 'connecting' || device.connection === 'reconnecting') && !device.failure
  const restartStep = device.restart?.phase.step
  const restarting = restartStep === 'stopping' || restartStep === 'starting'
  const to = upgrade?.bundled.version ?? ''
  useEffect(() => {
    if (!retrying) return
    if (linking || restarting) {
      left.current = true
      return
    }
    // 命令回了、等够了也没见到重启的任何一步，也算有了结果，按钮不能一直停在“正在重新连接”
    if (!left.current && retrying !== 'expired') return
    left.current = false
    setRetrying(false)
    // 没连上的话原因在上面“这台设备”一节里；别的没换成的情形这一节自己会说。这里只报两种：还是忙，换成了
    if (!online) return
    if (notice === 'busy') {
      showToast({ id: 'service-retry', lifeMs: TOLD_MS, text: (say) => say('service.retry.still') })
    } else if (notice === 'replaced') {
      showToast({
        id: 'service-retry',
        lifeMs: TOLD_MS,
        text: (say) => say('service.retry.done', { to }),
      })
    }
  }, [retrying, linking, restarting, online, notice, to])
  // 回复先到、重启的状态还没推过来时不急着收尾，等一会儿；看到了就交给上面按状态收尾
  useEffect(() => {
    if (retrying !== 'answered' || left.current || linking || restarting) return
    const timer = setTimeout(
      () => setRetrying((now) => (now === 'answered' ? 'expired' : now)),
      ANSWER_GRACE_MS,
    )
    return () => clearTimeout(timer)
  }, [retrying, linking, restarting])

  /**
   * 明确重试走安全停止与重连；普通连接不会越过本次应用运行中的暂不升级选择。
   * 命令只是把重启开了个头，按钮等重启定下来（上面的 effect）才回来。
   */
  const retry = () => {
    left.current = false
    setRetrying('sent')
    channel.command('device.restartService', { deviceId: device.id, mode: 'start' }).then(
      () => setRetrying((now) => (now === 'sent' ? 'answered' : now)),
      (error: unknown) => {
        setRetrying(false)
        showToast({ id: 'service-retry', tone: 'err', lifeMs: 6000, text: () => String(error) })
      },
    )
  }

  if (!online && !retrying && remote === null && !queued) return null
  if (service === null && notice === null && remote === null && !queued) return null
  const origin = service === null ? null : originOf(service, upgrade)
  const pill = remote ? remotePillOf(remote) : pillOf(upgrade)
  /** 这一节唯一的重启按钮是哪一种；平时那个“强制重启”只在别的状态没给时才摆 */
  const action = restartActionOf(device)
  /** 等空闲换上时忙的原因：远程的在升级状态里，本机的在这次连接的结果里（重启被拦下时以那次为准） */
  const busy =
    remote?.phase.step === 'waiting'
      ? remote.phase.busy
      : notice === 'busy' && upgrade
        ? device.restart?.phase.step === 'busy'
          ? device.restart.phase.busy
          : upgrade.busy
        : []
  const retryNote =
    remote?.phase.step === 'waiting'
      ? 'service.remote.waiting.next'
      : notice === 'busy'
        ? 'service.busy.next'
        : null
  return (
    <section
      ref={box}
      className="mng-sec"
      data-sec="service"
      data-notice={notice ?? undefined}
      data-stale={stale || undefined}
    >
      <div className="mng-sec-head">
        <h2>{t('service.title')}</h2>
        <span className="mng-sum mono" data-service-version>
          {service ? service.version : t('service.version.unknown')}
        </span>
        {pill ? (
          <span className={`pill ${pill.tone}`} data-service-pill={pill.tone}>
            {t(pill.key, pill.args)}
          </span>
        ) : service ? (
          <span className="pill ok" data-service-pill="ok">
            {t('service.sum.ok')}
          </span>
        ) : null}
        <span className="grow" />
        {action === 'restart' && restartItem ? (
          <button
            type="button"
            className="btn"
            data-act="service-restart"
            data-service-restart
            disabled={!restartItem.enabled}
            title={restartItem.note ? t(restartItem.note) : undefined}
            onClick={restart.begin}
          >
            {t(restartItem.title)}
          </button>
        ) : null}
      </div>
      {device.restart?.autoUpgrade ? (
        <div className="cfail svc-note" data-service-note="queued">
          <div className="cfail-text">{t('service.batch.waiting')}</div>
          <div className="svc-acts">
            <button
              type="button"
              className="btn"
              data-act="service-cancel"
              disabled={device.restart.phase.step === 'stopping'}
              onClick={() =>
                void channel.command('device.restartService', {
                  deviceId: device.id,
                  mode: 'cancel',
                })
              }
            >
              {t('service.batch.cancel')}
            </button>
          </div>
        </div>
      ) : null}
      {restart.dialogs}
      {remote ? <RemoteUpgradeNote device={device} view={remote} /> : null}
      {upgrade && notice ? (
        <UpgradeNote
          device={device}
          upgrade={busy.length > 0 && notice === 'busy' ? { ...upgrade, busy } : upgrade}
          notice={notice}
          retrying={retrying !== false}
          onRetry={retry}
        />
      ) : null}
      <div className="svc-more">
        <Fold open={details} onToggle={() => setDetails(!details)} controls={id}>
          {t('service.details')}
        </Fold>
      </div>
      {details ? (
        <div id={id} className="mng-sec-body" data-service-details>
          {busy.length > 0 ? <BusyDetails device={device} busy={busy} /> : null}
          {retryNote ? <div className="devp-note">{t(retryNote)}</div> : null}
          <dl className="devp-facts">
            <div>
              <dt>{t('service.version')}</dt>
              <dd className={service ? 'mono' : undefined} data-fact="version">
                {service ? service.version : t('service.version.unknown')}
              </dd>
            </div>
            {upgrade ? (
              <div>
                <dt>{t('service.bundled')}</dt>
                <dd className="mono" data-fact="bundled">
                  {upgrade.bundled.version}
                </dd>
              </div>
            ) : null}
            {remote ? (
              <div>
                <dt>{t('service.app')}</dt>
                <dd className="mono" data-fact="app">
                  {remote.target}
                </dd>
              </div>
            ) : null}
            {remote?.installed && remote.installed !== service?.version ? (
              <div>
                <dt>{t('service.installed')}</dt>
                <dd className="mono" data-fact="installed">
                  {remote.installed}
                </dd>
              </div>
            ) : null}
            {service ? (
              <>
                <div>
                  <dt>{t('service.origin')}</dt>
                  {/* 应用自带的那一份说成一句话，路径放在提示里；别的照实给路径 */}
                  <dd
                    className={origin === 'path' ? 'mono' : undefined}
                    data-fact="origin"
                    data-origin={origin}
                    title={origin === 'path' ? undefined : service.root}
                  >
                    {origin === 'path' ? service.root : t(`service.origin.${origin ?? 'bundled'}`)}
                  </dd>
                </div>
                {service.startedAt === null ? null : (
                  <div>
                    <dt>{t('service.started')}</dt>
                    <dd data-fact="started">
                      {new Date(service.startedAt).toLocaleString(t.lang, {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>{t('service.launch')}</dt>
                  <dd data-fact="launch" data-detached={service.detached}>
                    {t(
                      service.detached
                        ? 'service.launch.detached'
                        : upgrade?.autostart || remote?.autostart
                          ? 'service.launch.autostart'
                          : 'service.launch.managed',
                    )}
                  </dd>
                </div>
                <div>
                  <dt>{t('service.pid')}</dt>
                  <dd className="mono" data-fact="pid">
                    {service.pid}
                  </dd>
                </div>
              </>
            ) : null}
          </dl>
        </div>
      ) : null}
    </section>
  )
}
