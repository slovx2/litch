// 把核心装起来：和界面在同一个 JS 线程里，经一对内存端口相连（界面在浏览器里对着模拟核心时也是这样装的，
// packages/ui/src/boot/channel.ts）。核心不知道自己在手机上，传输、存储由这边注入。三种装法：
//   stored   正式用：设备配置存在手机上，远程设备经 SSH 连（src/platform/，连接线负责）
//   mock     模拟核心：不连任何设备，示例数据和假的流式回答。各条线在没有 SSH 的时候开发界面用
//   fixture  测试夹具：从电脑上的 apps/mobile/scripts/fixture.mjs --serve 取连接配置（经 adb reverse），
//            连夹具里真的适配器。跑分脚本（scripts/bench.mjs）和端到端验收用
import {
  type Clock,
  type CoreChannel,
  connectChannel,
  createCore,
  createMockCore,
  createPortPair,
  type DeviceConfig,
  serveChannel,
} from '@litch/core'
import { Platform } from 'react-native'
import app from '../../app.json'
import { native } from '../../modules/litch-ssh/src/native'
import { mobilePlatform } from '../platform'
import { watchConnections } from '../platform/background'
import { connectionTrace } from '../platform/connection-trace'
import { type RemoteConfig, sshOpener } from '../platform/ssh-transport'
import { devToolsEnabled } from './build-mode'
import { organizerStore } from './organizer-file'
import { createTestClock, testScenario } from './test-clock'

export type BootMode = 'stored' | 'mock' | 'fixture'

export interface Booted {
  mode: BootMode
  channel: CoreChannel
  /** fixture 时夹具给的新会话工作目录；别的装法是 null */
  work: string | null
  scenarioNow?(): number
  advanceScenario?(ms: number): void
  stop(): void
}

export const clock: Clock = {
  now: () => Date.now(),
  setTimer(callback, delayMs) {
    const timer = setTimeout(callback, delayMs)
    return () => clearTimeout(timer)
  },
}

/** 应用的版本：app.json 的 expo.version（打包时它也成了安装包的版本），自动更新也照它比 */
export const VERSION: string = app.expo.version

/** fixture 装法里那台设备的标识 */
export const FIXTURE_DEVICE = 'fixture'
/** 夹具的配置从这个端口取（电脑上 fixture.mjs --serve 的端口经 adb reverse 映射到手机的这个端口） */
const FIXTURE_CONFIG_PORT = 8765

function serve(
  core: Parameters<typeof serveChannel>[1],
  start?: () => void,
  stop?: () => void,
  pause?: (paused: boolean) => void,
) {
  const [uiPort, corePort] = createPortPair()
  const unserve = serveChannel(corePort, core, { clock })
  const channel = connectChannel(uiPort)
  const unwatch = Platform.OS !== 'web' && pause ? watchConnections(pause) : () => {}
  start?.()
  return {
    channel,
    stop() {
      unwatch()
      channel.close()
      unserve()
      stop?.()
    },
  }
}

const log = (line: string) => console.log(`[核心] ${line}`)
const trace = connectionTrace((line) => native.connectionDiagnostic(line))

export async function boot(
  mode: BootMode,
  lang: 'zh-CN' | 'en',
  uiLanguage: () => 'zh-CN' | 'en' = () => lang,
): Promise<Booted> {
  if (!devToolsEnabled()) mode = 'stored'
  if (mode === 'mock') {
    const controlled = testScenario.controlled ? createTestClock(Date.now()) : null
    const served = serve(
      createMockCore({
        clock,
        version: VERSION,
        lang,
        organizer: organizerStore(mode),
        ...(controlled ? { scenarioClock: controlled.clock } : {}),
        ...(testScenario.issueV2 ? { managerIssueV2: true } : {}),
      }),
    )
    return {
      mode,
      work: null,
      ...served,
      ...(controlled
        ? { advanceScenario: controlled.advance, scenarioNow: controlled.clock.now }
        : {}),
    }
  }
  if (mode === 'fixture') {
    const config = await fetchFixtureConfig()
    const { target } = config
    const device: DeviceConfig = {
      id: FIXTURE_DEVICE,
      name: '测试夹具',
      host: `${target.host}:${target.port}`,
      kind: 'ssh',
      target: {
        kind: 'host',
        host: target.host,
        port: target.port,
        user: target.user,
        keyFile: null,
      },
      wire: 'orange',
      open: sshOpener(config),
    }
    const core = createCore({
      clock,
      version: VERSION,
      devices: [device],
      config: { lang: uiLanguage },
      organizer: organizerStore(mode),
      log,
      trace,
    })
    const served = serve(
      core,
      () => core.start(),
      () => core.stop(),
      (paused) => core.setConnectionsPaused(paused),
    )
    return { mode, work: config.work ?? null, ...served }
  }
  const platform = mobilePlatform({ clock, version: VERSION })
  const core = createCore({
    clock,
    version: VERSION,
    devices: [],
    config: { lang: uiLanguage },
    organizer: organizerStore(mode),
    ...(platform.remote ? { remote: platform.remote } : {}),
    ...(platform.store ? { store: platform.store } : {}),
    log,
    trace,
  })
  const served = serve(
    core,
    () => core.start(),
    () => core.stop(),
    (paused) => core.setConnectionsPaused(paused),
  )
  return { mode, work: null, ...served }
}

async function fetchFixtureConfig(): Promise<RemoteConfig> {
  const response = await fetch(`http://127.0.0.1:${FIXTURE_CONFIG_PORT}/config`)
  if (!response.ok) throw new Error(`取夹具的连接配置失败：${response.status}`)
  return (await response.json()) as RemoteConfig
}
