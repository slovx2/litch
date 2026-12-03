// 工具进程的入口：核心就住在这个进程里。主进程每给一个端口，就在上面开一条通道。
// 平台能力（定时器、端口、传输）在这里做成核心要的接口再交进去，核心自己不碰 Node 和 Electron。
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { arch, homedir, hostname, release, userInfo } from 'node:os'
import { join } from 'node:path'
import {
  type AuthForwardPlatform,
  type ClientToolPort,
  type Clock,
  type Core,
  createCore,
  createMockCore,
  type MockCore,
  type Port,
  phrase,
  type RemoteTarget,
  serveChannel,
  type ToolToCore,
  type ToolToMain,
  withAutomationPreview,
} from '@litch/core'
import type { MessagePortMain } from 'electron'
import {
  APPROVAL_KEYS,
  type ApprovalKeysMessage,
  MACHINE_APPROVAL_AUTH,
  type MachineApprovalAuth,
} from './approvals/ipc.mjs'
import { automationPreviewPort } from './automation-preview/core-port.mjs'
import { CLIENT_TOOL, type ClientToolToCore, type ClientToolToMain } from './client-tools/types.mjs'
import { fileDeviceStore } from './device-store.mjs'
import { createFileSaveCore } from './file-save-core.mjs'
import { ATTACH, LANGUAGE, SERVICE, TERMINALS } from './ipc.mjs'
import {
  type AdapterLang,
  defaultAdapterHome,
  localDevice,
  upgradeReport,
} from './local-adapter.mjs'
import { createDesktopLog, DESKTOP_LOG_DIR, type DesktopLog, teeConsole } from './log-file.mjs'
import { fileOrganizerStore } from './organizer-store.mjs'
import { desktopPairing } from './pairing.mjs'
import { reportRemotePower } from './remote-power.mjs'
import { createForwarder } from './ssh/forward.mjs'
import { discoverHosts } from './ssh/hosts.mjs'
import { remoteSetup } from './ssh/setup.mjs'
import { remoteUpgrade } from './ssh/upgrade.mjs'
import { checkRemote, sshOpener } from './transport-ssh.mjs'

const clock: Clock = {
  now: () => Date.now(),
  setTimer(callback, delayMs) {
    const handle = setTimeout(callback, delayMs)
    return () => clearTimeout(handle)
  },
}

function fromElectronPort(port: MessagePortMain): Port {
  return {
    post: (message) => port.postMessage(message),
    listen(handler) {
      port.on('message', (event) => handler(event.data))
      port.start()
    },
    close: () => port.close(),
  }
}

const version = process.env.LITCH_VERSION ?? '0.0.0'

/**
 * 核心进程的日志（core.jsonl，目录由主进程给）：对各台设备的请求和设备发来的请求、连接状态的变化、
 * 界面命令的摘要，以及原来打到标准错误的每一行。没给目录（单独跑的）就不记
 */
const coreLog: DesktopLog | null = process.env[DESKTOP_LOG_DIR]
  ? createDesktopLog(join(process.env[DESKTOP_LOG_DIR] as string, 'core.jsonl'), { source: 'core' })
  : null
if (coreLog) {
  teeConsole(coreLog)
  coreLog.write('start', { version, mock: process.env.LITCH_MOCK === '1' })
}
const trace = coreLog ? { trace: coreLog.write } : {}

/**
 * 本机的适配器用哪种语言说话（它的原话会显示在“详情”里）。跟界面的语言：界面起来之后经主进程报过来；
 * 还没报的时候用主进程按系统定的那个（LITCH_LANG），和应用菜单一开始的判断一致。
 */
let adapterLang: AdapterLang = process.env.LITCH_LANG === 'en' ? 'en' : 'zh-CN'

/**
 * 本机设备连到哪（见 local-adapter.mts）。平时就是应用自带的那份适配器：它在哪由主进程告诉我们
 * （LITCH_ADAPTER_ROOT），状态目录可以用 LITCH_ADAPTER_HOME 换成别处。
 * 设了 LITCH_ENTRY 就不管内置的，直接连那个套接字：适配器某个 harness 的，或者原生 codex 的。
 */
const local = localDevice({
  entry: process.env.LITCH_ENTRY,
  adapterRoot: process.env.LITCH_ADAPTER_ROOT,
  adapterHome: process.env.LITCH_ADAPTER_HOME,
  lang: () => adapterLang,
})

// ---------- 客户端工具：核心经这里和主进程说话 ----------
// 核心和外壳各有一份同形的消息类型（核心不认识 Electron）：这两个函数在编译时对一遍，两边改了形状这里过不去
const toMain = (message: ToolToMain): ClientToolToMain => message
const toCore = (message: ClientToolToCore): ToolToCore => message

/** 主进程报来的、这台桌面能执行的命名空间。还没报之前是空的 */
let toolNamespaces: string[] = []
/** 核心收主进程消息的那个函数 */
let toolInbox: ((message: ToolToCore) => void) | null = null
const toolPort: ClientToolPort = {
  namespaces: () => toolNamespaces,
  platform: () => process.platform,
  post: (message) => process.parentPort.postMessage(toMain(message)),
  listen(handler) {
    toolInbox = handler
  },
}

const desktopId = process.env.LITCH_MACHINE_APPROVAL_DESKTOP_ID
const signingDesktopId = process.platform === 'darwin' ? desktopId : undefined
let approvalSequence = 0
const approvalChecks = new Map<number, (accepted: boolean) => void>()

function checkPhoneApproval(
  request: Omit<Extract<MachineApprovalAuth, { op: 'verify' }>, 'type' | 'op' | 'requestId'>,
) {
  return new Promise<boolean>((resolve) => {
    const requestId = ++approvalSequence
    const timer = setTimeout(() => approvalChecks.get(requestId)?.(false), 2500).unref()
    const finish = (accepted: boolean) => {
      clearTimeout(timer)
      approvalChecks.delete(requestId)
      resolve(accepted)
    }
    approvalChecks.set(requestId, finish)
    try {
      process.parentPort.postMessage({
        ...request,
        type: MACHINE_APPROVAL_AUTH,
        op: 'verify',
        requestId,
      } satisfies MachineApprovalAuth)
    } catch {
      finish(false)
    }
  })
}

const postApprovalKeys = (message: ApprovalKeysMessage) => process.parentPort.postMessage(message)

/** 跑一个很快的系统命令拿一行字；没有这个命令、出错都是空串 */
function quick(command: string, args: string[]): string {
  try {
    return execFileSync(command, args, {
      encoding: 'utf8',
      timeout: 2000,
      windowsHide: true,
    }).trim()
  } catch {
    return ''
  }
}

/**
 * 这台桌面端自己的情况（litch_machine）：远程会话的说明开头写它、machines 工具列它、
 * 握手时报给设备进程。核心就住在这台电脑上，所以在这里现查，不绕本机设备服务
 */
function desktopFacts() {
  const user = userInfo()
  const host = hostname()
  const mac = process.platform === 'darwin'
  // 系统设置里“电脑名称”那一栏，比主机名好认
  const computerName = mac ? quick('scutil', ['--get', 'ComputerName']) : ''
  const version = mac ? quick('sw_vers', ['-productVersion']) : ''
  const system =
    process.platform === 'darwin'
      ? `macOS${version ? ` ${version}` : ''} ${arch()}`
      : process.platform === 'linux'
        ? `Linux ${arch()}`
        : process.platform === 'win32'
          ? `Windows ${release()} ${arch()}`
          : `${process.platform} ${arch()}`
  return {
    name: computerName || host,
    hostname: host,
    system,
    user: user.username,
    home: homedir(),
    shell:
      process.platform === 'win32' ? 'powershell.exe' : (user.shell ?? process.env.SHELL ?? ''),
    ...(process.platform === 'win32'
      ? {
          appData: process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'),
          localAppData: process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'),
        }
      : {}),
  }
}

/**
 * harness 登录的 OAuth 回调转发：远程设备上的 harness 让浏览器回调到 localhost 的某个端口，浏览器开在这台电脑上，
 * 所以把这台电脑的同一个端口经 ssh -L 转到设备上。设备的 ssh 目标由核心每次给；登录一般几分钟内完成，闲半小时撤掉
 */
function authForward(): AuthForwardPlatform {
  const targets = new Map<string, RemoteTarget>()
  const forwarder = createForwarder({
    targetOf: (deviceId) => targets.get(deviceId) ?? null,
    samePort: true,
    idleMs: 30 * 60_000,
    log: (line) => console.error(`[auth-forward] ${line}`),
  })
  process.once('exit', () => forwarder.close())
  return {
    async open(deviceId, target, port) {
      targets.set(deviceId, target)
      await forwarder.open(deviceId, 'localhost', port)
    },
  }
}

function createHost(): Core | MockCore {
  // 本机整理（本机分组、置顶先后）的文件也在用户数据目录里；模拟核心同样存，隐藏窗口验收能试重启后还在
  const organizerDir = process.env.LITCH_DATA_DIR
  const organizer = organizerDir ? { organizer: fileOrganizerStore(organizerDir) } : {}
  // LITCH_MOCK=1：不连任何设备，用示例数据。界面开发和不带入口的自检用
  // 示例数据用哪种语言由主进程定（LITCH_LANG），和界面的语言对上
  if (process.env.LITCH_MOCK === '1') {
    // 扫码绑定手机的码多久作废：自检里试“到期自动换码”时调短，平时和真的一样
    const pairTtlMs = Number(process.env.LITCH_MOCK_PAIR_TTL_MS)
    return createMockCore({
      clock,
      version,
      lang: process.env.LITCH_LANG === 'en' ? 'en' : 'zh-CN',
      ...(pairTtlMs > 0 ? { pairTtlMs } : {}),
      // fresh：本机一个 harness 都没装（试首启引导、一键安装）
      // states：平常示例里不出现的提示与异常状态凑在一起，给界面打磨和截图用
      ...(process.env.LITCH_MOCK_SCENE === 'fresh' || process.env.LITCH_MOCK_SCENE === 'states'
        ? { scene: process.env.LITCH_MOCK_SCENE }
        : {}),
      // 按四类控制台写的验收关掉经理 issue（设备服务较旧时的样子）
      ...(process.env.LITCH_MOCK_MANAGER_ISSUES === '0' ? { managerIssues: false } : {}),
      // issue 第二版的模拟示例（与预览同一份）：默认打开；验第一版看板（旧设备的样子）时设 0
      ...(process.env.LITCH_MOCK_MANAGER_ISSUE_V2 === '0' ? {} : { managerIssueV2: true }),
      ...organizer,
    })
  }
  // 设备配置和侧栏快照放在用户数据目录里，目录由主进程告诉我们
  const dataDir = process.env.LITCH_DATA_DIR
  const desktop = desktopFacts()
  // 远程设备服务的一键升级；远端命令行的原话跟界面的语言
  const upgrade = remoteUpgrade(() => adapterLang)
  const core = createCore({
    clock,
    version,
    log: (line) => console.error(`[core] ${line}`),
    ...trace,
    remote: {
      opener: sshOpener,
      discover: discoverHosts,
      check: checkRemote,
      upgrade,
      setup: remoteSetup(() => adapterLang),
      // 重启设备服务：和一键升级“换上新版”是同一步
      stopService: upgrade.stop,
    },
    clientTools: toolPort,
    forward: authForward(),
    machine: {
      desktop,
      ...(desktopId ? { desktopId } : {}),
      randomApprovalId: randomUUID,
      hashBytes: (bytes) => createHash('sha256').update(bytes).digest('hex'),
      ...(signingDesktopId
        ? {
            signing: {
              desktopId: signingDesktopId,
              hash: (text) => createHash('sha256').update(text, 'utf8').digest('hex'),
              verify: (deviceId, card, answer) => checkPhoneApproval({ deviceId, card, answer }),
            },
          }
        : {}),
    },
    // 扫码绑定手机：一次性私钥的临时文件放在用户数据目录下；本机给手机看的名字用电脑名称。
    // 扫码时核对过的批准公钥、撤销的手机交给主进程（批准钥匙只由它读写，approvals/main.mts）
    pairing: {
      ...desktopPairing({ dataDir, localName: () => desktop.name }),
      trustApprovalKey: (key) => postApprovalKeys({ type: APPROVAL_KEYS, op: 'trust', ...key }),
      forgetApprovalKey: (phoneId) =>
        postApprovalKeys({ type: APPROVAL_KEYS, op: 'forget', phoneId }),
    },
    // 本机 harness 里的 litch config（产品手册的配置命令）交给这台桌面端执行；没给语言时按界面的
    config: { lang: () => adapterLang },
    ...(dataDir ? { store: fileDeviceStore(dataDir, version) } : {}),
    ...organizer,
    devices: [
      {
        id: 'local',
        name: phrase('device.local'),
        host: `${userInfo().username}@${hostname()}`,
        kind: 'local',
        target: null,
        wire: 'green',
        open: local.open,
        // 每次连上之后核心来取：这一次打开时在跑的服务换没换成自带的、没换是因为什么
        upgrade: () => upgradeReport(local),
        // 重启设备服务：另外指定了入口（LITCH_ENTRY）时没有自带的适配器，不能重启
        ...(local.stopService ? { stopService: local.stopService } : {}),
      },
    ],
  })
  if (process.platform === 'darwin' && process.env.LITCH_ADAPTER_ROOT && !process.env.LITCH_ENTRY) {
    const home = process.env.LITCH_ADAPTER_HOME || defaultAdapterHome()
    const stopPower = reportRemotePower(core, join(home, 'device', 'ctl.sock'), (line) =>
      console.error(`[power] ${line}`),
    )
    process.once('exit', stopPower)
  }
  return core
}

const previewPort = automationPreviewPort((message) => process.parentPort.postMessage(message))
const core = withAutomationPreview(createHost(), previewPort.port)

/**
 * 真的核心等主进程报完能执行哪些命名空间再开始连设备：握手时要照它声明（客户端工具）。
 * 主进程一拉起工具进程就报，正常是立刻到；万一没到，过一会儿照样开始，只是这一次握手不声明
 */
let begun = false
const begin = () => {
  if (begun) return
  begun = true
  clearTimeout(waitTools)
  if ('start' in core) core.start()
}
const waitTools = setTimeout(begin, 3000)

const fileSaves = createFileSaveCore(core, (progress) =>
  process.parentPort.postMessage({ type: 'file-save', progress }),
)
process.once('exit', () => fileSaves.dispose())

process.parentPort.on('message', (event) => {
  const approval = event.data as MachineApprovalAuth | null
  if (approval?.type === MACHINE_APPROVAL_AUTH && approval.op === 'result') {
    approvalChecks.get(approval.requestId)?.(approval.accepted === true)
    return
  }
  if (event.data?.type === 'file-reveal') {
    const { id, source } = event.data
    void core.command('files.localSource', source, new AbortController().signal).then(
      (source) => process.parentPort.postMessage({ type: 'file-reveal', id, source }),
      () => process.parentPort.postMessage({ type: 'file-reveal', id, error: true }),
    )
    return
  }
  if (fileSaves.receive(event.data)) return
  if (previewPort.receive(event.data)) return
  if (event.data?.type === CLIENT_TOOL) {
    const message = toCore(event.data as ClientToolToCore)
    if (message.op === 'namespaces') {
      toolNamespaces = message.namespaces.filter((one) => typeof one === 'string')
      begin()
      return
    }
    toolInbox?.(message)
    return
  }
  if (event.data?.type === TERMINALS) {
    // 退出应用之前主进程来问：还有几个终端活着，或者把它们都结束。答的只有个数
    const { id, op } = event.data as { id: number; op: string }
    const reply = () =>
      process.parentPort.postMessage({ type: TERMINALS, id, alive: core.terminalsAlive() })
    if (op === 'end') {
      core.endTerminals().then(reply, (error: unknown) => {
        console.error(`[core] 结束终端失败：${String(error)}`)
        reply()
      })
    } else reply()
    return
  }
  if (event.data?.type === SERVICE) {
    // 退出应用之前主进程来问：本机连着的是不是 device-start 拉起的服务。另外指定的入口、前台运行的、
    // 还没连上过的都不是，那就不问用户要不要关
    const { id } = event.data as { id: number }
    const stoppable = local.last()?.service?.detached === true
    process.parentPort.postMessage({ type: SERVICE, id, stoppable })
    return
  }
  if (event.data?.type === LANGUAGE) {
    const { lang } = event.data
    if (lang === 'zh-CN' || lang === 'en') adapterLang = lang
    return
  }
  if (event.data?.type !== ATTACH) return
  const [port] = event.ports
  if (!port) return
  const stop = serveChannel(fromElectronPort(port), core, { clock, ...trace })
  // 窗口关掉或者页面重新加载时，对面那头的端口会关闭：取消它的命令，退掉它的订阅
  port.on('close', stop)
})
