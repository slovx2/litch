// 真正的核心：管着各台设备，对通道实现“命令”和“订阅”两个入口。
// 它和模拟核心实现的是同一个接口，界面分不出对面是哪一个。
import { clientToolFailure } from '../../protocol/src/client-tools.mjs'
import type { ClientInfo } from '../../protocol/src/index.mjs'
import { validTimedApprovalHours } from '../../protocol/src/timed-approvals.mjs'
import { ChannelError, type Clock, type Commands } from './channel/protocol.mjs'
import type { CoreHost, HostSink } from './channel/server.mjs'
import { createConfigBridge } from './config/bridge.mjs'
import { type ConfigExecutor, createConfigExecutor } from './config/executor.mjs'
import { ConnectError } from './connection/transport.mjs'
import { createDevice, type Device, type DeviceConfig } from './device/device.mjs'
import { createExternalOwner } from './device/external-owner.mjs'
import { channelFailure } from './device/faults.mjs'
import type { AuthForwardPlatform } from './device/harness-config.mjs'
import { createMachineExecutor, type MachineExecutorOptions } from './device/machine/executor.mjs'
import { expandPath } from './device/machine/paths.mjs'
import { sensitivePresets } from './device/machine/presets.mjs'
import type { MachineExecutor, MachineFacts } from './device/machine/types.mjs'
import { createMachineGrants } from './device/machine-grants.mjs'
import type { PairingPlatform } from './device/pairing.mjs'
import {
  checkPairingAddress,
  checkTarget,
  cleanDeniedPaths,
  type DeviceStore,
  defaultName,
  HARNESS_ID,
  hostLabel,
  type RemotePlatform,
  type SavedDevices,
  type SavedRemote,
  sameTarget,
  WIRES,
} from './device/remote.mjs'
import { createRemoteSetup } from './device/remote-setup.mjs'
import type { MachineApprovalSigner } from './machine-deferred.mjs'
import {
  createMachineWiring,
  MACHINE_DISABLED,
  type MachineSettings,
  type MachineWiring,
} from './machine-wiring.mjs'
import type { AppView, OutgoingMessage, RemoteCheck, WireColor } from './model.mjs'
import type { ClientToolPort } from './model-client-tools.mjs'
import { modelLimitSettings } from './model-limit.mjs'
import type { MachineAccessMode, MachineAccessView, MachineApproval } from './model-machine.mjs'
import type { PairingView } from './model-pairing.mjs'
import type { TerminalsAlive } from './model-terminal.mjs'
import {
  createOrganizerHost,
  memoryOrganizerStore,
  type OrganizerStore,
} from './organizer/host.mjs'
import { phrase } from './phrase.mjs'
import { isExternalCommand } from './projection/external.mjs'
import { isFeishuCommand, isReviewsCommand } from './projection/feishu.mjs'
import { managerMark } from './projection/manager.mjs'
import { outgoing } from './projection/outgoing.mjs'
import { createToolHub } from './tool-hub.mjs'
import type { CoreTrace } from './trace.mjs'

export interface CoreOptions {
  clock: Clock
  /** 客户端自己的版本号，握手时报给对面，也显示在界面上 */
  version: string
  /** 一直都在、去不掉的设备：现在就是本机 */
  devices: DeviceConfig[]
  /** 远程设备怎么连。不给就加不了远程设备 */
  remote?: RemotePlatform
  /** 设备配置和侧栏快照存在哪。不给就什么都不记 */
  store?: DeviceStore
  /** 本机整理（本机分组、置顶先后）存在哪。不给就只记在内存里 */
  organizer?: OrganizerStore
  /** 通往主进程的客户端工具那一头（内置浏览器、Computer Use）。不给就是这台桌面什么都执行不了 */
  clientTools?: ClientToolPort
  /**
   * 远程设备上的会话操作这台电脑（litch_machine）。不给就不声明这个命名空间（测试、没有外壳的核心）
   */
  machine?: CoreMachineOptions
  /** 扫码绑定手机要碰 ssh、文件、端口的那几样（外壳给）。不给就出不了码，已绑定的手机照样能看、能撤 */
  pairing?: PairingPlatform
  /** harness 登录的回调经 ssh 转到远程设备（外壳给）。不给就转不了，要回调的登录在远程设备上做不成 */
  forward?: AuthForwardPlatform
  /**
   * 配置 Litch（litch_config）：本机 harness 里跑的 litch config 交给这台桌面端执行。
   * 不给就不声明这个命名空间（测试、移动端）
   */
  config?: CoreConfigOptions
  log?(line: string): void
  /** 摘要：对各台设备的请求、设备发来的请求、连接状态的变化（trace.mts）。不给就不记 */
  trace?: CoreTrace
}

export interface CoreConfigOptions {
  /** 界面现在的语言（命令行没说语言时帮助按它说） */
  lang(): 'zh-CN' | 'en'
}

export interface CoreMachineOptions {
  /** 这台桌面端自己的情况，外壳现查的（核心就住在这台电脑上） */
  desktop: MachineFacts
  /** 配对身份。保存的本机授权只在这个身份下恢复。 */
  desktopId?: string
  randomApprovalId?(): string
  hashBytes?(bytes: Uint8Array): string
  signing?: MachineApprovalSigner
  /** 造执行器。不给就用真的（device/machine/executor.mts）；测试里换成假的 */
  executor?(options: MachineExecutorOptions): MachineExecutor
}

/** 去掉一台设备记下的“给手机用的地址” */
const withoutPairing = (saved: SavedDevices, deviceId: string): SavedDevices => {
  if (!saved.pairing?.[deviceId]) return saved
  const pairing = { ...saved.pairing }
  delete pairing[deviceId]
  const { pairing: _, ...rest } = saved
  return Object.keys(pairing).length > 0 ? { ...rest, pairing } : rest
}

const APPROVALS: readonly MachineApproval[] = ['session', 'each', 'never']
const ACCESS_MODES: readonly MachineAccessMode[] = ['sensitive', 'open', 'custom']

export interface Core extends CoreHost {
  /** 开始连接各台设备。各连各的，谁连不上都不耽误别人 */
  start(): void
  stop(): void
  /** 外壳暂挂 SSH 连接，保留数据与订阅；不影响本机设备。 */
  setConnectionsPaused(paused: boolean): void
  /** 各台设备上还活着的终端一共有多少。外壳在退出应用之前问 */
  terminalsAlive(): TerminalsAlive
  /** 把开着的、属于设备的终端都结束掉：退出应用时用户选了“结束”才调。等各台设备应答，或者到点 */
  endTerminals(): Promise<void>
}

/**
 * 把连接层的错误换成通道上的错误码，界面按码决定怎么提示。
 * 设备自己已经换好的（它知道 harness 叫什么，说得更清楚）原样过去，这里兜的是剩下的
 */
const toChannelFailure = (error: unknown): ChannelError => channelFailure(error)

/** 界面诊断的字段：只留数、真假、空和 100 字以内的字，最多 20 个（diag.note） */
function noteFields(fields: unknown): Record<string, string | number | boolean | null> {
  const kept: Record<string, string | number | boolean | null> = {}
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) return kept
  for (const [key, value] of Object.entries(fields).slice(0, 20)) {
    if (value === null || typeof value === 'number' || typeof value === 'boolean') kept[key] = value
    else if (typeof value === 'string') kept[key] = value.slice(0, 100)
  }
  return kept
}

export function createCore(options: CoreOptions): Core {
  const clientInfo: ClientInfo = { name: 'litch', title: 'Litch', version: options.version }
  const devices = new Map<string, Device>()
  const appSinks = new Set<HostSink>()
  const sidebarSinks = new Map<string, Set<HostSink>>()

  const deviceOf = (deviceId: string): Device => {
    const device = devices.get(deviceId)
    if (!device) throw new ChannelError('notFound', `设备不存在：${deviceId}`)
    return device
  }

  const isManager = (deviceId: string, sessionId: string): boolean => {
    const parent = deviceOf(deviceId).sidebar.sessions.find((row) => row.id === sessionId)
    return !!parent && managerMark(parent)?.role === 'manager'
  }

  const { remote, store } = options
  const setup = createRemoteSetup({
    version: options.version,
    now: () => options.clock.now(),
    platform: remote?.setup,
    check: (target, signal) => {
      if (!remote) throw new ChannelError('unsupported', '此客户端不支持远程连接')
      return remote.check(target, signal)
    },
    connected(target) {
      for (const entry of saved.remotes)
        if (sameTarget(entry.target, target)) devices.get(entry.id)?.retry()
    },
  })
  let saved = store?.load() ?? { localWire: null, remotes: [] }
  let started = false
  let connectionsPaused = false
  const hub = createToolHub(
    options.clientTools,
    (line) => options.log?.(line),
    options.clock.setTimer,
  )
  const externalOwner = createExternalOwner({
    main: (request) => hub.config(request),
    devices: () =>
      [...devices.values()].map(({ view }) => ({
        id: view.id,
        online: view.connection === 'online',
      })),
    get: async (id) =>
      (
        (await deviceOf(id).external.command(
          'external.owner.get',
          {},
        )) as Commands['external.owner.get']['result']
      ).owner,
    set: async (id, params) =>
      (
        (await deviceOf(id).external.command(
          'external.owner.set',
          params,
        )) as Commands['external.owner.set']['result']
      ).owner,
  })
  // —— litch_config：本机 harness 里的 litch config ——
  const configBridge = createConfigBridge(options.clock)
  const organizer = createOrganizerHost(
    options.organizer ?? memoryOrganizerStore(),
    options.clock.now,
  )
  let configExecutor: ConfigExecutor | null = null
  /** 执行器经核心自己的两个入口（命令、订阅）做事：和界面点按钮走同一条路 */
  const executor = (): ConfigExecutor => {
    configExecutor ??= createConfigExecutor({
      core: host,
      clock: options.clock,
      version: options.version,
      lang: () => options.config?.lang() ?? 'en',
      bridge: configBridge,
      main: (request) => hub.config(request),
      log: (line) => options.log?.(line),
    })
    return configExecutor
  }

  // —— litch_machine：远程设备上的会话操作这台电脑 ——

  /** 一台远程设备上“操作这台电脑”的设置：开关默认关，每个会话确认一次，禁止常用敏感位置 */
  const machineSettingsOf = (deviceId: string): MachineSettings => {
    const kept = saved.machine?.[deviceId] ?? {}
    return {
      enabled: devices.get(deviceId)?.machineEnabled() === true,
      approval: kept.approval ?? 'session',
      access: { mode: kept.access ?? 'sensitive', custom: kept.custom ?? [] },
    }
  }
  const machineView = (deviceId: string): MachineAccessView => {
    const settings = machineSettingsOf(deviceId)
    return {
      enabled: settings.enabled,
      approval: settings.approval,
      access: { mode: settings.access.mode, custom: [...settings.access.custom] },
      presets: [...sensitivePresets(options.machine?.desktop)],
    }
  }
  const machineOptions = options.machine
  const desktopId = machineOptions?.desktopId ?? machineOptions?.signing?.desktopId
  const machineGrants = createMachineGrants({
    ...(desktopId ? { desktopId } : {}),
    now: options.clock.now,
    store: (deviceId) => store?.machineGrants?.(deviceId),
    ...(options.log ? { log: options.log } : {}),
  })
  const machineGrant = async (
    deviceId: string,
    threadId: string,
    hours: number,
    valid: () => boolean = () => true,
    managerTree = false,
  ) => {
    if (!wiring || !machineOptions || !validTimedApprovalHours(hours))
      throw new ChannelError('invalid', 'Machine approval must be granted on the executing desktop')
    const limit = Math.floor(options.clock.now() + hours * 3_600_000)
    const device = deviceOf(deviceId)
    if (device.view.kind !== 'ssh')
      throw new ChannelError('invalid', 'Machine approval requires a remote session device')
    const desktopName = machineOptions.desktop.name || machineOptions.desktop.hostname
    const grant = await device.timedApprovals.grant(
      threadId,
      'machine',
      hours,
      '',
      desktopName.trim().slice(0, 256),
      managerTree,
    )
    if (
      grant.threadId !== threadId ||
      grant.category !== 'machine' ||
      grant.scope !== '' ||
      (!managerTree && grant.managerId !== undefined) ||
      typeof grant.id !== 'string' ||
      !Number.isSafeInteger(grant.expiresAt)
    )
      throw new ChannelError('rejected', 'Invalid machine approval grant')
    if (devices.get(deviceId) !== device || !valid()) {
      void device.timedApprovals.revoke(grant.id).catch(() => {})
      throw new ChannelError('rejected', 'Machine approval is no longer valid')
    }
    machineGrants.add(deviceId, grant, limit)
    device.timedApprovals.refreshView()
    wiring.timedApprovalsChanged(deviceId)
    return grant
  }
  const wiring: MachineWiring | null = machineOptions
    ? createMachineWiring({
        clock: options.clock,
        executor: (machineOptions.executor ?? createMachineExecutor)({
          clock: options.clock,
          ...(options.log ? { log: options.log } : {}),
        }),
        desktop: machineOptions.desktop,
        local: () =>
          [...devices.values()].find((device) => device.view.kind === 'local')?.machineLink ?? null,
        device(deviceId) {
          const device = devices.get(deviceId)
          if (device?.view.kind !== 'ssh') return null
          return {
            name: device.view.name,
            host: device.view.host,
            link: device.machineLink,
            facts: () => device.machineFacts(),
          }
        },
        settings: machineSettingsOf,
        async enable(deviceId) {
          const device = devices.get(deviceId)
          if (device?.view.kind !== 'ssh') return
          saved = {
            ...saved,
            machine: {
              ...saved.machine,
              [deviceId]: { ...saved.machine?.[deviceId], approval: 'each', access: 'sensitive' },
            },
          }
          persist()
          await device.setToolSwitches({ machine: true })
          device.update({})
        },
        notify: (notice) => hub.notify(notice),
        ...(store?.machineLog
          ? { logStore: (deviceId: string) => store.machineLog?.(deviceId) ?? null }
          : {}),
        timedApproval: (deviceId, threadId) =>
          !!devices.get(deviceId)?.timedApprovals.active(threadId, 'machine'),
        ...(machineOptions.signing ? { signing: machineOptions.signing } : {}),
        ...(machineOptions.hashBytes ? { hashBytes: machineOptions.hashBytes } : {}),
        signingAvailable: (deviceId) =>
          devices.get(deviceId)?.machineApprovalSigningAvailable() === true,
        deferredAvailable: (deviceId) => devices.get(deviceId)?.machineApprovalAvailable() === true,
        extendedAvailable: (deviceId) =>
          devices.get(deviceId)?.machineApprovalControlsAvailable() === true,
        accessLink: (deviceId) => devices.get(deviceId)?.machineLink ?? null,
        ...(machineOptions.randomApprovalId
          ? { randomDeferredId: machineOptions.randomApprovalId }
          : {}),
        grantDeferred: machineGrant,
        log: (line) => options.log?.(line),
      })
    : null
  /** 握手时报的这台桌面端 */
  const desktopInfo = machineOptions
    ? {
        hostname: machineOptions.desktop.hostname,
        name: machineOptions.desktop.name,
        system: machineOptions.desktop.system,
      }
    : null

  const build = (config: DeviceConfig): Device => {
    // 已经换掉或者去掉的设备再报什么都不理
    const current = () => devices.get(config.id) === device
    const device: Device = createDevice(config, {
      clock: options.clock,
      clientInfo,
      ...(options.log ? { log: options.log } : {}),
      ...(options.trace ? { trace: options.trace } : {}),
      ...(store ? { snapshot: store.snapshot(config.id) } : {}),
      ...(store?.terminals ? { terminalNotes: store.terminals(config.id) } : {}),
      ...(store?.codexThreads ? { codexThreads: store.codexThreads(config.id) } : {}),
      ...(store?.views ? { views: store.views(config.id) } : {}),
      ...(store?.pendingInputs ? { pendingInputs: store.pendingInputs(config.id) } : {}),
      tools: hub,
      ...(wiring
        ? {
            deferredTools: {
              available: () => devices.get(config.id)?.machineApprovalControlsAvailable() === true,
              submit: (request) => wiring.submitAccess(config.id, request),
              use: (threadId, subject) => wiring.useAccess(config.id, threadId, subject),
              clear: (threadId) => wiring.clearAccess(config.id, threadId),
              verify: (answer) => wiring.answerDeferredSigned(config.id, answer),
              stop: ({ id, threadId }) => wiring.stopDeferred(config.id, id, threadId),
              disconnect: () => {
                if (current()) wiring.presence(config.id, false)
              },
            },
          }
        : {}),
      legacyToolSwitches: () => saved.tools?.[config.id],
      clearLegacyToolSwitches() {
        const tools = { ...saved.tools }
        delete tools[config.id]
        saved = { ...saved, tools }
        persist()
      },
      ...(options.pairing ? { pairing: options.pairing } : {}),
      ...(options.forward ? { forward: options.forward } : {}),
      // 远程设备服务的一键升级：要装的是应用的这一版；外壳没给能力（手机端）就只显示“比应用旧”
      ...(config.kind === 'ssh'
        ? { remoteUpgrade: { version: options.version, platform: remote?.upgrade ?? null } }
        : {}),
      // 仅桌面端（传了 config）向设备同步当前生效语言；移动端与测试不传，不覆盖设备记录的桌面语言
      ...(options.config ? { uiLanguage: options.config.lang } : {}),
      // litch config 只从本机的 harness 来：只有本机设备的连接声明它
      ...(options.config && config.kind === 'local'
        ? {
            config: (input) => executor().run(input.arguments, input),
            ...(desktopInfo
              ? { desktop: { hostname: desktopInfo.hostname, name: desktopInfo.name } }
              : {}),
          }
        : {}),
      // 只有远程设备有“操作这台电脑”
      ...(wiring && desktopInfo && config.kind === 'ssh'
        ? {
            machine: {
              view: () => machineView(config.id),
              disabled: () => wiring.disabled(config.id),
              desktop: desktopInfo,
              projectTimedGrant: (grant) => machineGrants.effective(config.id, grant),
              async call(input, session) {
                const pending = device.timedApprovals.synced()
                if (
                  pending &&
                  input.threadId &&
                  machineGrants.mayAuthorize(config.id, input.threadId)
                )
                  await pending
                return wiring.call(config.id, input, session)
              },
              turnEnded: (threadId, turnId) => wiring.turnEnded(config.id, threadId, turnId),
              verifyDeferred: (answer) => wiring.answerDeferredSigned(config.id, answer),
              stopDeferred: ({ id, threadId }) => wiring.stopDeferred(config.id, id, threadId),
              presence(online) {
                if (current()) wiring.presence(config.id, online)
              },
            },
          }
        : {}),
      hooks: {
        device(view) {
          if (!current()) return
          for (const sink of appSinks) sink.delta([{ op: 'device.upsert', device: view }])
        },
        sidebar(view) {
          if (!current()) return
          for (const sink of sidebarSinks.get(config.id) ?? []) sink.snapshot(view)
        },
        sidebarOps(ops) {
          if (!current()) return
          for (const sink of sidebarSinks.get(config.id) ?? []) sink.delta(ops)
        },
      },
    })
    if (connectionsPaused && config.kind === 'ssh') device.setConnectionPaused(true)
    // 会话所在设备的限时授权名单变了：litch_machine 挂着的、已在授权内的卡片当场放行
    if (wiring && config.kind === 'ssh')
      device.timedApprovals.onChange((grants, confirmed) => {
        if (!current()) return
        if (confirmed) machineGrants.reconcile(config.id, grants)
        wiring.timedApprovalsChanged(config.id)
      })
    return device
  }

  /** 没有外壳给的远程能力时，远程设备只能摆在那里，连不了 */
  const openerOf = (entry: SavedRemote) =>
    remote
      ? remote.opener(entry.target)
      : async () => {
          throw new ConnectError('unreachable', phrase('ssh.noClient'), false)
        }

  const remoteConfig = (entry: SavedRemote): DeviceConfig => {
    const stopService = remote?.stopService
    return {
      id: entry.id,
      name: entry.name,
      host: hostLabel(entry.target),
      kind: 'ssh',
      target: entry.target,
      wire: entry.wire,
      open: openerOf(entry),
      // 重启设备服务：外壳能经 ssh 请那台机器上的服务停下才有
      ...(stopService
        ? { stopService: (ifIdle, signal) => stopService(entry.target, ifIdle, signal) }
        : {}),
    }
  }

  for (const config of options.devices) {
    const wire = config.id === 'local' ? (saved.localWire ?? config.wire) : config.wire
    devices.set(config.id, build({ ...config, wire }))
  }
  for (const entry of saved.remotes) {
    if (!devices.has(entry.id)) devices.set(entry.id, build(remoteConfig(entry)))
  }

  const persist = () => {
    try {
      store?.save(saved)
    } catch (error) {
      options.log?.(`存设备配置失败：${String(error)}`)
    }
  }

  const announce = (device: Device) => {
    for (const sink of appSinks) sink.delta([{ op: 'device.upsert', device: device.view }])
  }

  /** 挑一个还没有设备在用的线色；都用过了就从头轮 */
  const freeWire = (): WireColor => {
    const used = new Set([...devices.values()].map((device) => device.view.wire))
    // 本机通常是绿色；先选蓝、紫、灰，避免首台远程默认与它组成绿/橙或绿/红。
    // 有限色板无法单独保证辨识；投影里的设备名同时提供文字区分，不改已经保存的颜色。
    const priority: readonly WireColor[] = [
      'blue',
      'violet',
      'slate',
      'yellow',
      'orange',
      'green',
      'brown',
      'red',
    ]
    return (
      priority.find((wire) => !used.has(wire)) ??
      priority[devices.size % priority.length] ??
      'slate'
    )
  }

  const newId = (): string => {
    for (let n = saved.remotes.length + 1; ; n++) {
      const id = `ssh-${n}`
      if (!devices.has(id)) return id
    }
  }

  const savedRemote = (deviceId: string): SavedRemote => {
    const entry = saved.remotes.find((remote) => remote.id === deviceId)
    if (!entry) throw new ChannelError('rejected', '本机设备不支持此修改')
    return entry
  }

  /** “操作这台电脑”只有远程设备有，这台桌面端也得执行得了 */
  const machineDevice = (deviceId: string): void => {
    const device = deviceOf(deviceId)
    if (device.view.kind !== 'ssh') throw new ChannelError('invalid', '本机设备没有此设置项')
    if (!wiring) throw new ChannelError('unsupported', '此桌面端无法执行 litch_machine')
  }

  const wireOf = (value: unknown): WireColor => {
    if (!WIRES.includes(value as WireColor)) throw new ChannelError('rejected', '无效的线色')
    return value as WireColor
  }

  const host: Core = {
    start() {
      started = true
      for (const device of devices.values()) {
        if (device.view.kind === 'ssh') device.setConnectionPaused(connectionsPaused)
        device.start()
      }
    },

    stop() {
      setup.stop()
      started = false
      for (const device of devices.values()) device.stop()
    },

    setConnectionsPaused(paused) {
      connectionsPaused = paused
      if (!started) return
      for (const device of devices.values()) {
        if (device.view.kind === 'ssh') device.setConnectionPaused(paused)
      }
    },

    terminalsAlive() {
      const total: TerminalsAlive = { durable: 0, ephemeral: 0 }
      for (const device of devices.values()) {
        const alive = device.terminals.alive()
        total.durable += alive.durable
        total.ephemeral += alive.ephemeral
      }
      return total
    },

    async endTerminals() {
      await Promise.all([...devices.values()].map((device) => device.terminals.endAll()))
    },

    async command(name, params, signal) {
      if (isExternalCommand(name)) {
        const { deviceId, ...args } = params as { deviceId: string }
        return deviceOf(deviceId).external.command(name, args, signal)
      }
      if (name === 'dingtalk.update') {
        const { deviceId, update } = params as { deviceId: string; update: unknown }
        return deviceOf(deviceId).dingtalk.update(update)
      }
      if (isFeishuCommand(name)) {
        const { deviceId, ...args } = params as { deviceId: string }
        return deviceOf(deviceId).feishu.command(name, args, signal)
      }
      if (isReviewsCommand(name)) {
        const { deviceId, ...args } = params as { deviceId: string }
        return deviceOf(deviceId).feishu.reviewsCommand(name, args, signal)
      }
      switch (name) {
        case 'external.identity.avatar': {
          const { userId } = params as Commands['external.identity.avatar']['params']
          const avatar = await hub.config({ kind: 'external.identity.avatar', userId })
          return avatar.ok &&
            typeof avatar.data === 'string' &&
            /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/u.test(avatar.data)
            ? avatar.data
            : null
        }
        case 'external.owner.resolve':
          return externalOwner.resolve(params as Commands['external.owner.resolve']['params'])
        case 'external.owner.global.get':
          return externalOwner.get()
        case 'external.owner.global.plan':
          return externalOwner.plan(
            (params as Commands['external.owner.global.plan']['params']).owner,
          )
        case 'external.owner.global.set':
          return externalOwner.set(params as Commands['external.owner.global.set']['params'])
        case 'external.inbox.more': {
          const { deviceId, filter } = params as Commands['external.inbox.more']['params']
          return deviceOf(deviceId).external.inboxMore(filter)
        }
        case 'external.outbox.more': {
          const { deviceId, filter } = params as Commands['external.outbox.more']['params']
          return deviceOf(deviceId).external.outboxMore(filter)
        }
        case 'organizer.apply': {
          const { action } = params as Commands['organizer.apply']['params']
          return organizer.apply(action)
        }
        case 'core.info':
          return { version: options.version, mock: false }
        case 'session.markRead': {
          const { deviceId, sessionId } = params as Commands['session.markRead']['params']
          deviceOf(deviceId).markRead(sessionId)
          return {}
        }
        case 'session.peek': {
          const { deviceId, sessionId, turnId } = params as Commands['session.peek']['params']
          try {
            return await deviceOf(deviceId).peek(sessionId, turnId)
          } catch (error) {
            throw toChannelFailure(error)
          }
        }
        case 'session.send': {
          const { deviceId, sessionId, text, images, extras, now, pending } =
            params as Commands['session.send']['params']
          try {
            await deviceOf(deviceId).send(
              sessionId,
              outgoing(text, images, extras),
              now === true,
              pending,
            )
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.create': {
          const {
            deviceId,
            harness,
            workspaceId,
            cwd,
            text,
            images,
            extras,
            settings,
            goal,
            worktree,
            litchAgyAccountId,
          } = params as Commands['session.create']['params']
          try {
            const message = outgoing(text, images, extras)
            const device = deviceOf(deviceId)
            return {
              sessionId: await device.create(
                cwd,
                message,
                settings ?? {},
                harness,
                workspaceId,
                goal === true,
                worktree,
                litchAgyAccountId,
              ),
            }
          } catch (error) {
            throw toChannelFailure(error)
          }
        }
        case 'session.agyAccountHandover': {
          const { deviceId, ...request } =
            params as Commands['session.agyAccountHandover']['params']
          return { sessionId: await deviceOf(deviceId).agyAccountHandover(request) }
        }
        case 'session.configure': {
          const { deviceId, sessionId, settings } =
            params as Commands['session.configure']['params']
          try {
            await deviceOf(deviceId).configure(sessionId, settings)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.goal.set': {
          const { deviceId, sessionId, ...change } =
            params as Commands['session.goal.set']['params']
          try {
            await deviceOf(deviceId).setGoal(sessionId, change)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.goal.clear': {
          const { deviceId, sessionId } = params as Commands['session.goal.clear']['params']
          try {
            await deviceOf(deviceId).clearGoal(sessionId)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.questions.ignore': {
          const { deviceId, sessionId, sourceIds } =
            params as Commands['session.questions.ignore']['params']
          try {
            await deviceOf(deviceId).ignoreQuestions(sessionId, sourceIds)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.rename': {
          const { deviceId, sessionId, title } = params as Commands['session.rename']['params']
          try {
            await deviceOf(deviceId).rename(sessionId, title)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.archive':
        case 'session.delete': {
          const { deviceId, sessionId } = params as Commands['session.archive']['params']
          const device = deviceOf(deviceId)
          try {
            await (name === 'session.archive'
              ? device.archive(sessionId)
              : device.remove(sessionId))
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.unarchive': {
          const { deviceId, sessionId } = params as Commands['session.unarchive']['params']
          try {
            await deviceOf(deviceId).unarchive(sessionId)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        // 整理侧栏。出错的原因设备自己已经换成给人看的了，原样过去
        case 'session.place': {
          const { deviceId, sessionId, place } = params as Commands['session.place']['params']
          await deviceOf(deviceId).organize.placeSession(
            sessionId,
            place === 'pinned'
              ? place
              : place && typeof place.sectionId === 'string'
                ? { sectionId: place.sectionId }
                : null,
          )
          return {}
        }
        case 'session.move': {
          const { deviceId, sessionId, workspaceId } = params as Commands['session.move']['params']
          await deviceOf(deviceId).organize.moveSession(sessionId, workspaceId)
          return {}
        }
        case 'workspace.create': {
          const { deviceId, name, root, color } = params as Commands['workspace.create']['params']
          const workspaceId = await deviceOf(deviceId).organize.createWorkspace({
            name: String(name ?? ''),
            root: String(root ?? ''),
            color: color == null ? null : wireOf(color),
          })
          return { workspaceId }
        }
        case 'workspace.update': {
          const { deviceId, workspaceId, name, color, pinned, sectionId } =
            params as Commands['workspace.update']['params']
          await deviceOf(deviceId).organize.updateWorkspace(workspaceId, {
            ...(name === undefined ? {} : { name: String(name) }),
            ...(color === undefined ? {} : { color: color === null ? null : wireOf(color) }),
            ...(pinned === undefined ? {} : { pinned: pinned === true }),
            ...(sectionId === undefined
              ? {}
              : { sectionId: sectionId === null ? null : String(sectionId) }),
          })
          return {}
        }
        case 'workspace.move': {
          const { deviceId, workspaceId, before } = params as Commands['workspace.move']['params']
          await deviceOf(deviceId).organize.moveWorkspace(workspaceId, before ?? null)
          return {}
        }
        case 'workspace.delete': {
          const { deviceId, workspaceId } = params as Commands['workspace.delete']['params']
          await deviceOf(deviceId).organize.deleteWorkspace(workspaceId)
          return {}
        }
        case 'section.create': {
          const { deviceId, name } = params as Commands['section.create']['params']
          const sectionId = await deviceOf(deviceId).organize.createSection(String(name ?? ''))
          return { sectionId }
        }
        case 'section.rename': {
          const { deviceId, sectionId, name } = params as Commands['section.rename']['params']
          await deviceOf(deviceId).organize.renameSection(sectionId, String(name ?? ''))
          return {}
        }
        case 'section.delete': {
          const { deviceId, sectionId } = params as Commands['section.delete']['params']
          await deviceOf(deviceId).organize.deleteSection(sectionId)
          return {}
        }
        case 'workspace.existing': {
          const { deviceId, root } = params as Commands['workspace.existing']['params']
          const found = deviceOf(deviceId).organize.existingWorkspace(String(root ?? ''))
          return { workspace: found ? { id: found.workspaceId, name: found.name } : null }
        }
        case 'workspace.candidates': {
          const { deviceId } = params as Commands['workspace.candidates']['params']
          return { roots: deviceOf(deviceId).rootCandidates() }
        }
        case 'search.titles': {
          const { deviceId, query, limit, untitled } = params as Commands['search.titles']['params']
          return deviceOf(deviceId).searchTitles(query, limit, untitled)
        }
        case 'device.loadArchived': {
          const { deviceId } = params as Commands['device.loadArchived']['params']
          try {
            await deviceOf(deviceId).loadArchived()
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'device.composeOptions': {
          const { deviceId, harness, sessionId, litchAgyAccountId } =
            params as Commands['device.composeOptions']['params']
          try {
            return await deviceOf(deviceId).composeOptions(harness, sessionId, litchAgyAccountId)
          } catch (error) {
            throw toChannelFailure(error)
          }
        }
        case 'device.newSessionDefaults': {
          const { deviceId, harness, cwd, litchAgyAccountId } =
            params as Commands['device.newSessionDefaults']['params']
          try {
            return await deviceOf(deviceId).newSessionDefaults(harness, cwd, litchAgyAccountId)
          } catch (error) {
            throw toChannelFailure(error)
          }
        }
        case 'device.skills': {
          const { deviceId, harness, cwd } = params as Commands['device.skills']['params']
          // 没问成的原因设备自己已经换成给人看的了，原样过去
          return await deviceOf(deviceId).skills(harness, cwd ?? null)
        }
        case 'session.steer': {
          const { deviceId, sessionId, messageId } = params as Commands['session.steer']['params']
          try {
            await deviceOf(deviceId).steer(sessionId, messageId)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'diag.note': {
          const { event, fields } = params as Commands['diag.note']['params']
          options.trace?.(`ui.${String(event).slice(0, 60)}`, noteFields(fields), 'warn')
          return {}
        }
        case 'session.stopBackground': {
          const { deviceId, sessionId, taskId, itemId } =
            params as Commands['session.stopBackground']['params']
          try {
            await deviceOf(deviceId).stopBackground(sessionId, taskId, itemId)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.loadOlder': {
          const { deviceId, sessionId } = params as Commands['session.loadOlder']['params']
          await deviceOf(deviceId).loadOlder(sessionId)
          return {}
        }
        case 'session.interrupt': {
          const { deviceId, sessionId } = params as Commands['session.interrupt']['params']
          try {
            await deviceOf(deviceId).interrupt(sessionId)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.recover':
        case 'session.dismissRecovery': {
          const { deviceId, sessionId, turnId } =
            params as Commands['session.dismissRecovery']['params']
          try {
            await deviceOf(deviceId).recover(
              sessionId,
              turnId,
              name === 'session.recover'
                ? (params as Commands['session.recover']['params']).text
                : undefined,
            )
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.unqueue': {
          const { deviceId, sessionId, messageId } = params as Commands['session.unqueue']['params']
          deviceOf(deviceId).unqueue(sessionId, messageId)
          return {}
        }
        case 'session.resumeQueue': {
          const { deviceId, sessionId, messageId } =
            params as Commands['session.resumeQueue']['params']
          await deviceOf(deviceId).resumeQueue(sessionId, messageId)
          return {}
        }
        case 'session.respond': {
          const { deviceId, sessionId, requestId, ...choice } =
            params as Commands['session.respond']['params']
          deviceOf(deviceId).respond(sessionId, requestId, choice)
          return {}
        }
        case 'session.fork': {
          const { deviceId, sessionId, turnId, itemId } =
            params as Commands['session.fork']['params']
          try {
            return { sessionId: await deviceOf(deviceId).fork(sessionId, turnId, itemId) }
          } catch (error) {
            throw toChannelFailure(error)
          }
        }
        case 'session.sideChat': {
          const { deviceId, sessionId } = params as Commands['session.sideChat']['params']
          try {
            return { sessionId: await deviceOf(deviceId).sideChat(sessionId) }
          } catch (error) {
            throw toChannelFailure(error)
          }
        }
        case 'session.rollback': {
          const { deviceId, sessionId, turnId, itemId } =
            params as Commands['session.rollback']['params']
          try {
            await deviceOf(deviceId).rollback(sessionId, turnId, itemId)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.edit': {
          const { deviceId, sessionId, turnId, itemId, text, images, extras } =
            params as Commands['session.edit']['params']
          // 先查消息的形状：发不出去的消息不该先把会话回退了
          let message: OutgoingMessage
          try {
            message = outgoing(text, images, extras)
            await deviceOf(deviceId).rollback(sessionId, turnId, itemId)
          } catch (error) {
            throw toChannelFailure(error)
          }
          try {
            await deviceOf(deviceId).send(sessionId, message, false)
          } catch (error) {
            return { sendFailure: toChannelFailure(error).toShape() }
          }
          return {}
        }
        case 'session.implementPlan': {
          const { deviceId, sessionId, text } =
            params as Commands['session.implementPlan']['params']
          try {
            await deviceOf(deviceId).implementPlan(sessionId, text)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.compact': {
          const { deviceId, sessionId, thenConfigure } =
            params as Commands['session.compact']['params']
          try {
            await deviceOf(deviceId).compact(sessionId, thenConfigure)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        // ---------- 会话树 ----------
        case 'session.spawn': {
          const { deviceId, ...request } = params as Commands['session.spawn']['params']
          try {
            return { sessionId: await deviceOf(deviceId).spawn(request) }
          } catch (error) {
            throw modelLimitSettings(toChannelFailure(error), {
              deviceId,
              sessionId: request.parentId,
              isManager: isManager(deviceId, request.parentId),
            })
          }
        }
        case 'session.report.set': {
          const { deviceId, sessionId, reportParent } =
            params as Commands['session.report.set']['params']
          try {
            await deviceOf(deviceId).setReportParent(sessionId, reportParent)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.detach': {
          const { deviceId, sessionId } = params as Commands['session.detach']['params']
          try {
            await deviceOf(deviceId).detach(sessionId)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.proposal.checkWorktree': {
          const { deviceId, sessionId, proposalId, cwd } =
            params as Commands['session.proposal.checkWorktree']['params']
          try {
            return await deviceOf(deviceId).checkProposalWorktree(sessionId, proposalId, cwd)
          } catch (error) {
            throw toChannelFailure(error)
          }
        }
        case 'session.proposal.accept': {
          const { deviceId, sessionId, proposalId, overrides } =
            params as Commands['session.proposal.accept']['params']
          try {
            return {
              sessionId: await deviceOf(deviceId).acceptProposal(sessionId, proposalId, overrides),
            }
          } catch (error) {
            throw modelLimitSettings(toChannelFailure(error), {
              deviceId,
              sessionId,
              isManager: isManager(deviceId, sessionId),
            })
          }
        }
        case 'session.proposal.dismiss': {
          const { deviceId, sessionId, proposalId } =
            params as Commands['session.proposal.dismiss']['params']
          try {
            await deviceOf(deviceId).dismissProposal(sessionId, proposalId)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.proposal.answer': {
          const { deviceId, sessionId, proposalId, choice, worktree } =
            params as Commands['session.proposal.answer']['params']
          try {
            await deviceOf(deviceId).answerProposal(sessionId, proposalId, choice, worktree)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.proposal.here': {
          const { deviceId, sessionId, proposalId, lead } =
            params as Commands['session.proposal.here']['params']
          try {
            await deviceOf(deviceId).hereProposal(sessionId, proposalId, lead)
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        }
        case 'session.queuedNotes.deliver': {
          const { deviceId, sessionId } =
            params as Commands['session.queuedNotes.deliver']['params']
          try {
            return { delivered: await deviceOf(deviceId).deliverQueuedNotes(sessionId) }
          } catch (error) {
            throw toChannelFailure(error)
          }
        }
        case 'session.agents': {
          const { deviceId, sessionId } = params as Commands['session.agents']['params']
          try {
            return { agents: await deviceOf(deviceId).agents(sessionId) }
          } catch (error) {
            throw toChannelFailure(error)
          }
        }
        case 'device.add': {
          const { name, target, wire } = params as Commands['device.add']['params']
          const checked = checkTarget(target)
          if (saved.remotes.some((entry) => sameTarget(entry.target, checked))) {
            throw new ChannelError('rejected', '该设备已添加')
          }
          const entry: SavedRemote = {
            id: newId(),
            name: (typeof name === 'string' ? name.trim() : '') || defaultName(checked),
            target: checked,
            wire: wire === undefined ? freeWire() : wireOf(wire),
          }
          saved = { ...saved, remotes: [...saved.remotes, entry] }
          persist()
          const device = build(remoteConfig(entry))
          devices.set(entry.id, device)
          announce(device)
          if (started) device.start()
          return { deviceId: entry.id }
        }
        case 'device.update': {
          const { deviceId, name, wire, target } = params as Commands['device.update']['params']
          const device = deviceOf(deviceId)
          if (deviceId === 'local') {
            if (name !== undefined || target !== undefined) {
              throw new ChannelError('rejected', '本机设备只能修改线色')
            }
            if (wire !== undefined) {
              saved = { ...saved, localWire: wireOf(wire) }
              persist()
              device.update({ wire: saved.localWire ?? 'green' })
            }
            return {}
          }
          const before = savedRemote(deviceId)
          const next: SavedRemote = {
            ...before,
            ...(name === undefined ? {} : { name: name.trim() || defaultName(before.target) }),
            ...(wire === undefined ? {} : { wire: wireOf(wire) }),
            ...(target === undefined ? {} : { target: checkTarget(target) }),
          }
          const moved = !sameTarget(before.target, next.target)
          const networkOnly =
            before.target.kind === 'host' &&
            next.target.kind === 'host' &&
            sameTarget(
              { ...before.target, tailscale: next.target.tailscale ?? 'auto' },
              next.target,
            )
          if (
            moved &&
            saved.remotes.some(
              (entry) => entry.id !== deviceId && sameTarget(entry.target, next.target),
            )
          ) {
            throw new ChannelError('rejected', '该设备已添加')
          }
          saved = {
            ...saved,
            remotes: saved.remotes.map((entry) => (entry.id === deviceId ? next : entry)),
          }
          // 换了一台机器：给手机用的地址是对着原来那台改的，不要了
          if (moved && !networkOnly) saved = withoutPairing(saved, deviceId)
          persist()
          if (!moved) {
            device.update({ name: next.name, wire: next.wire })
            return {}
          }
          // 换了一台机器：原来那条连接和它的侧栏都不要了，按新的配置重新来；
          // 原来那台在这台电脑上起的进程、挂着的卡片、操作记录也不要了
          device.stopMachine(clientToolFailure('disabled', MACHINE_DISABLED))
          machineGrants.forget(deviceId)
          wiring?.forget(deviceId)
          device.stop()
          device.terminals.dispose()
          if (!networkOnly) store?.forget(deviceId)
          const fresh = build(remoteConfig(next))
          devices.set(deviceId, fresh)
          announce(fresh)
          for (const sink of sidebarSinks.get(deviceId) ?? []) sink.snapshot(fresh.sidebar)
          if (started) fresh.start()
          return {}
        }
        case 'device.tools.set': {
          const { deviceId, harness, browser, computer, machine } =
            params as Commands['device.tools.set']['params']
          const device = deviceOf(deviceId)
          if (harness !== undefined) {
            if (typeof harness !== 'string' || !HARNESS_ID.test(harness)) {
              throw new ChannelError('invalid', '未知的 harness')
            }
            // 操作这台电脑不分 harness
            if (machine !== undefined) {
              throw new ChannelError('invalid', '“操作这台电脑”不区分 harness，请勿指定 harness')
            }
          }
          if (typeof machine === 'boolean') machineDevice(deviceId)
          await device.setToolSwitches({
            ...(harness === undefined ? {} : { harness }),
            ...(typeof browser === 'boolean' ? { browser } : {}),
            ...(typeof computer === 'boolean' ? { computer } : {}),
            ...(typeof machine === 'boolean' ? { machine } : {}),
          })
          return {}
        }
        case 'device.machine.set': {
          const { deviceId, approval, access } = params as Commands['device.machine.set']['params']
          const device = deviceOf(deviceId)
          machineDevice(deviceId)
          const before = saved.machine?.[deviceId] ?? {}
          const next = { ...before }
          if (approval !== undefined) {
            if (!APPROVALS.includes(approval)) throw new ChannelError('invalid', '无效的审批方式')
            next.approval = approval
          }
          if (access !== undefined) {
            if (!access || !ACCESS_MODES.includes(access.mode)) {
              throw new ChannelError('invalid', '无效的访问范围')
            }
            next.access = access.mode
            if (Array.isArray(access.custom)) {
              next.custom = cleanDeniedPaths(access.custom)
              for (const path of next.custom) {
                if (!expandPath(path, options.machine?.desktop.home ?? '/'))
                  throw new ChannelError('invalid', '禁止位置必须是绝对路径或以 ~ 开头')
              }
            } else if (access.mode === 'custom' && before.custom === undefined) {
              // 第一次切到自定义：从内置名单起步
              next.custom = [...sensitivePresets(options.machine?.desktop)]
            }
          }
          saved = { ...saved, machine: { ...(saved.machine ?? {}), [deviceId]: next } }
          wiring?.policyChanged(deviceId)
          persist()
          device.update({})
          return {}
        }
        case 'machine.answer': {
          const { pendingId, optionId, note } = params as Commands['machine.answer']['params']
          if (!wiring?.answer(String(pendingId), String(optionId), note ?? null)) {
            throw new ChannelError('notFound', '该卡片已不存在')
          }
          return {}
        }
        case 'machine.deferredAnswer': {
          const { deviceId, id, decision, hours, managerTree } =
            params as Commands['machine.deferredAnswer']['params']
          if (
            decision !== 'once' &&
            decision !== 'timed' &&
            decision !== 'always' &&
            decision !== 'decline'
          )
            throw new ChannelError('invalid', 'Invalid machine approval decision')
          if (decision === 'timed' && !validTimedApprovalHours(hours))
            throw new ChannelError('invalid', 'Invalid approval duration')
          if (!(await wiring?.answerDeferred(deviceId, id, decision, hours, managerTree)))
            throw new ChannelError('notFound', '该卡片已不存在')
          return {}
        }
        case 'machine.deferredAnswerSigned': {
          const { deviceId, answer } = params as Commands['machine.deferredAnswerSigned']['params']
          return deviceOf(deviceId).answerMachineApproval(answer)
        }
        case 'machine.process.kill': {
          const { processId } = params as Commands['machine.process.kill']['params']
          if (!wiring?.kill(String(processId))) {
            throw new ChannelError('notFound', '该进程已不存在')
          }
          return {}
        }
        case 'machine.stopAll': {
          const { deviceId } = params as Commands['machine.stopAll']['params']
          wiring?.stopAll(typeof deviceId === 'string' ? deviceId : undefined)
          return {}
        }
        case 'machine.log': {
          const { deviceId } = params as Commands['machine.log']['params']
          deviceOf(deviceId)
          return { entries: wiring?.logOf(deviceId) ?? [] }
        }
        case 'machine.log.clear': {
          const { deviceId } = params as Commands['machine.log.clear']['params']
          deviceOf(deviceId)
          wiring?.clearLog(deviceId)
          return {}
        }
        case 'device.remove': {
          const { deviceId } = params as Commands['device.remove']['params']
          const device = deviceOf(deviceId)
          savedRemote(deviceId)
          // 它的两个开关、“操作这台电脑”的设置也不留
          const tools = { ...(saved.tools ?? {}) }
          delete tools[deviceId]
          const machine = { ...(saved.machine ?? {}) }
          delete machine[deviceId]
          // 给手机用的地址也不留
          const pairing = { ...(saved.pairing ?? {}) }
          delete pairing[deviceId]
          saved = {
            localWire: saved.localWire,
            remotes: saved.remotes.filter((entry) => entry.id !== deviceId),
            ...(Object.keys(tools).length > 0 ? { tools } : {}),
            ...(Object.keys(machine).length > 0 ? { machine } : {}),
            ...(Object.keys(pairing).length > 0 ? { pairing } : {}),
          }
          persist()
          devices.delete(deviceId)
          device.stopMachine(clientToolFailure('disabled', MACHINE_DISABLED))
          machineGrants.forget(deviceId)
          wiring?.forget(deviceId)
          device.stop()
          device.terminals.dispose()
          store?.forget(deviceId)
          sidebarSinks.delete(deviceId)
          for (const sink of appSinks) sink.delta([{ op: 'device.remove', deviceId }])
          return {}
        }
        case 'remote.discover':
          if (!remote) return { hosts: [] }
          return { hosts: await remote.discover() }
        case 'remote.setup.prepare': {
          const target = checkTarget((params as Commands['remote.setup.prepare']['params']).target)
          return await setup.prepare(target, hostLabel(target), signal)
        }
        case 'remote.setup.step': {
          const { id, step } = params as Commands['remote.setup.step']['params']
          return await setup.step(id, step, signal)
        }
        case 'remote.setup.dismiss': {
          await setup.drop((params as Commands['remote.setup.dismiss']['params']).id)
          return {}
        }
        case 'remote.check': {
          const { target } = params as Commands['remote.check']['params']
          const checked = checkTarget(target)
          if (!remote) {
            return {
              ok: false,
              failure: {
                stage: 'unreachable',
                text: phrase('ssh.noClient'),
                detail: null,
                retrying: false,
              },
            } satisfies RemoteCheck
          }
          return await remote.check(checked, signal)
        }
        case 'device.modelRanking.read':
        case 'device.modelRanking.write':
        case 'device.modelRanking.reset': {
          const { deviceId, ...input } = params as Commands['device.modelRanking.write']['params']
          return await deviceOf(deviceId).modelRanking(
            name.endsWith('.read') ? 'read' : name.endsWith('.reset') ? 'reset' : 'write',
            input,
          )
        }
        case 'device.settings.write': {
          const { deviceId, expectedVersion, edits } =
            params as Commands['device.settings.write']['params']
          // 出错的原因设备自己已经换成给人看的了（冲突、哪一项不合规矩），原样过去
          return await deviceOf(deviceId).writeSettings(expectedVersion, edits)
        }
        case 'device.harness.restart': {
          const { deviceId, harness, force, repair } =
            params as Commands['device.harness.restart']['params']
          return await deviceOf(deviceId).restartHarness(harness, force === true, repair)
        }
        case 'device.diagnostics.run': {
          const { deviceId, harness } = params as Commands['device.diagnostics.run']['params']
          return await deviceOf(deviceId).runDiagnostics(harness)
        }
        case 'device.logs.read': {
          const { deviceId, source, harness, maxBytes } =
            params as Commands['device.logs.read']['params']
          return await deviceOf(deviceId).readLogs(source, harness, maxBytes)
        }
        case 'device.sshConfig.read': {
          const { deviceId } = params as Commands['device.sshConfig.read']['params']
          return await deviceOf(deviceId).readSshConfig()
        }
        case 'device.reconnect':
          deviceOf((params as { deviceId: string }).deviceId).retry()
          return {}
        case 'device.restartService': {
          const { deviceId, mode } = params as Commands['device.restartService']['params']
          if (
            mode !== 'start' &&
            mode !== 'force' &&
            mode !== 'dismiss' &&
            mode !== 'auto' &&
            mode !== 'cancel'
          ) {
            throw new ChannelError('rejected', '不认识的做法')
          }
          deviceOf(deviceId).restartService(mode)
          return {}
        }
        case 'device.restartSessions': {
          const { deviceId } = params as Commands['device.restartSessions']['params']
          return { sessions: deviceOf(deviceId).restartSessions() }
        }
        case 'device.serviceActivity': {
          const { deviceId } = params as Commands['device.serviceActivity']['params']
          return { busy: await deviceOf(deviceId).serviceActivity() }
        }
        case 'device.upgradeService': {
          const { deviceId, mode } = params as Commands['device.upgradeService']['params']
          if (mode !== 'start' && mode !== 'retry' && mode !== 'force' && mode !== 'cancel') {
            throw new ChannelError('rejected', '不认识的做法')
          }
          deviceOf(deviceId).upgradeService(mode)
          return {}
        }
        case 'terminal.open': {
          const { deviceId, workspaceId, cwd, rows, cols } =
            params as Commands['terminal.open']['params']
          // 没起来的原因终端那一层已经换成给人看的了，原样过去
          const { terminals } = deviceOf(deviceId)
          return { terminalId: await terminals.open(workspaceId ?? null, cwd ?? null, rows, cols) }
        }
        case 'terminal.resumeInput': {
          const { deviceId, terminalId } = params as Commands['terminal.resumeInput']['params']
          deviceOf(deviceId).terminals.resumeInput(terminalId)
          return {}
        }
        case 'terminal.write': {
          const { deviceId, terminalId, data } = params as Commands['terminal.write']['params']
          deviceOf(deviceId).terminals.write(terminalId, data)
          return {}
        }
        case 'terminal.resize': {
          const { deviceId, terminalId, rows, cols } =
            params as Commands['terminal.resize']['params']
          deviceOf(deviceId).terminals.resize(terminalId, rows, cols)
          return {}
        }
        case 'terminal.redraw': {
          const { deviceId, terminalId } = params as Commands['terminal.redraw']['params']
          deviceOf(deviceId).terminals.redraw(terminalId)
          return {}
        }
        case 'terminal.rename': {
          const { deviceId, terminalId, title } = params as Commands['terminal.rename']['params']
          deviceOf(deviceId).terminals.rename(terminalId, title)
          return {}
        }
        case 'terminal.close': {
          const { deviceId, terminalId, mode } = params as Commands['terminal.close']['params']
          await deviceOf(deviceId).terminals.close(terminalId, mode === 'leave' ? 'leave' : 'end')
          return {}
        }
        case 'terminal.show': {
          const { deviceId, terminalId } = params as Commands['terminal.show']['params']
          deviceOf(deviceId).terminals.show(terminalId)
          return {}
        }
        case 'terminal.restart': {
          const { deviceId, terminalId, rows, cols } =
            params as Commands['terminal.restart']['params']
          await deviceOf(deviceId).terminals.restart(terminalId, rows, cols)
          return {}
        }
        case 'terminal.ack': {
          const { deviceId, terminalId, viewer, epoch, offset } =
            params as Commands['terminal.ack']['params']
          deviceOf(deviceId).terminals.ack(terminalId, viewer, epoch, offset)
          return {}
        }
        // 文件面板。没做成的原因文件那一层已经换成给人看的了，原样过去
        case 'files.localSource': {
          const { deviceId, root, path } = params as Commands['files.localSource']['params']
          const device = deviceOf(deviceId)
          // 设备身份只信核心配置，不能由渲染进程用同名路径冒充本机。
          if (device.view.kind !== 'local') return null
          return { deviceId, ...device.files.locate(root, path) }
        }
        case 'files.list': {
          const { deviceId, root, path, fresh } = params as Commands['files.list']['params']
          return await deviceOf(deviceId).files.list(root, path, fresh === true, signal)
        }
        case 'folders.list': {
          const { deviceId, path } = params as Commands['folders.list']['params']
          return await deviceOf(deviceId).files.folders(path ?? null, signal)
        }
        case 'paths.list': {
          const { deviceId, path } = params as Commands['paths.list']['params']
          return await deviceOf(deviceId).pathPicker.list(path, signal)
        }
        case 'files.preview': {
          const { deviceId, root, path, format } = params as Commands['files.preview']['params']
          return await deviceOf(deviceId).files.preview(root, path, format, signal)
        }
        case 'media.image': {
          const { deviceId, source } = params as Commands['media.image']['params']
          return await deviceOf(deviceId).files.image(source, signal)
        }
        case 'files.readChunk': {
          const { deviceId, root, path, offset, revision } =
            params as Commands['files.readChunk']['params']
          return await deviceOf(deviceId).files.chunk(root, path, offset, revision, signal)
        }
        case 'files.attachmentStatus': {
          const { deviceId, path } = params as Commands['files.attachmentStatus']['params']
          return await deviceOf(deviceId).files.attachmentStatus(path, signal)
        }
        case 'files.uploadAttachment': {
          const { deviceId, ...file } = params as Commands['files.uploadAttachment']['params']
          return await deviceOf(deviceId).files.upload(file, signal)
        }
        case 'files.read': {
          const { deviceId, root, path } = params as Commands['files.read']['params']
          return await deviceOf(deviceId).files.read(root, path, signal)
        }
        case 'files.target': {
          const { deviceId, root, path } = params as Commands['files.target']['params']
          return await deviceOf(deviceId).files.target(root, path, signal)
        }
        case 'files.resolve': {
          const { deviceId, root, ref, href } = params as Commands['files.resolve']['params']
          return await deviceOf(deviceId).files.resolve(root, ref, href, signal)
        }
        case 'files.search': {
          const { deviceId, root, query } = params as Commands['files.search']['params']
          return await deviceOf(deviceId).files.search(root, query, signal)
        }
        case 'files.requests': {
          const { deviceId } = params as Commands['files.requests']['params']
          return deviceOf(deviceId).files.requests()
        }
        case 'files.reconcile': {
          const { deviceId, root } = params as Commands['files.reconcile']['params']
          return deviceOf(deviceId).files.reconcile(root)
        }
        // 差异面板。没做成的原因差异那一层已经换成给人看的了，原样过去
        case 'diff.files': {
          const { deviceId, root, scope, sessionId } = params as Commands['diff.files']['params']
          return await deviceOf(deviceId).diffs.files(root, scope, sessionId ?? null, signal)
        }
        case 'diff.file': {
          const { deviceId, root, scope, sessionId, path, full } =
            params as Commands['diff.file']['params']
          const { diffs } = deviceOf(deviceId)
          return await diffs.file(root, scope, sessionId ?? null, path, full === true, signal)
        }
        case 'diff.refresh': {
          const { deviceId, root } = params as Commands['diff.refresh']['params']
          await deviceOf(deviceId).diffs.refresh(root)
          return {}
        }
        case 'diff.stage':
        case 'diff.unstage': {
          const { deviceId, root, paths } = params as Commands['diff.stage']['params']
          const { diffs } = deviceOf(deviceId)
          const list = Array.isArray(paths) ? paths : []
          await (name === 'diff.stage' ? diffs.stage(root, list) : diffs.unstage(root, list))
          return {}
        }
        case 'diff.discard': {
          const { deviceId, root, scope, path, expect } =
            params as Commands['diff.discard']['params']
          await deviceOf(deviceId).diffs.discard(root, scope, path, expect)
          return {}
        }
        case 'diff.requests': {
          const { deviceId } = params as Commands['diff.requests']['params']
          return deviceOf(deviceId).diffs.requests()
        }
        // 经理与定时任务：各模块把设备结果转换为界面形状。
        case 'projectPermission.retry': {
          const { deviceId, cwd, harness } = params as Commands['projectPermission.retry']['params']
          return deviceOf(deviceId).projectPermissions.retry(cwd, harness)
        }
        case 'projectPermission.set': {
          const { deviceId, ...input } = params as Commands['projectPermission.set']['params']
          return deviceOf(deviceId).projectPermissions.set(input)
        }
        case 'timedApproval.grant': {
          const { deviceId, threadId, category, hours, scope, managerTree, requestId } =
            params as Commands['timedApproval.grant']['params']
          const device = deviceOf(deviceId)
          const origin =
            requestId === undefined
              ? threadId
              : device.timedRequestThread(threadId, requestId, { category, scope: scope ?? '' })
          // 普通授权跟随实际发起请求的会话；经理整树授权仍以经理的主会话为根。
          const target = managerTree ? threadId : origin
          if (category === 'machine')
            return machineGrant(deviceId, target, hours, undefined, managerTree)
          return device.timedApprovals.grant(target, category, hours, scope, undefined, managerTree)
        }
        case 'timedApproval.resize': {
          const { deviceId, id, hours } = params as Commands['timedApproval.resize']['params']
          const { timedApprovals } = deviceOf(deviceId)
          const current = timedApprovals.lookup(id)
          if (!current?.managerId) throw new ChannelError('rejected', 'Manager grant unavailable')
          if (current.category !== 'machine') return timedApprovals.resize(id, hours)
          if (!wiring || !machineGrants.effective(deviceId, current))
            throw new ChannelError('rejected', 'Edit this grant on the approving desktop')
          const limit = options.clock.now() + Math.round(hours * 3_600_000)
          const updated = await timedApprovals.resize(id, hours)
          if (
            updated.id === id &&
            updated.threadId === current.threadId &&
            updated.managerId === current.managerId &&
            timedApprovals.lookup(id) &&
            machineGrants.effective(deviceId, current)
          ) {
            machineGrants.add(deviceId, updated, limit)
            timedApprovals.refreshView()
            wiring.timedApprovalsChanged(deviceId)
          }
          return updated
        }
        case 'timedApproval.revoke': {
          const { deviceId, id } = params as Commands['timedApproval.revoke']['params']
          const { timedApprovals } = deviceOf(deviceId)
          if (wiring && machineGrants.revoke(deviceId, id)) timedApprovals.refreshView()
          return timedApprovals.revoke(id)
        }
        case 'managers.create': {
          const { deviceId, manager } = params as Commands['managers.create']['params']
          return await deviceOf(deviceId).managers.create(manager)
        }
        case 'managers.update': {
          const { deviceId, managerId, patch } = params as Commands['managers.update']['params']
          return await deviceOf(deviceId).managers.update(managerId, patch)
        }
        case 'managers.reset.cancel': {
          const { deviceId, managerId } = params as Commands['managers.reset.cancel']['params']
          return await deviceOf(deviceId).managers.cancelReset(managerId)
        }
        case 'managers.reset.retryHandover': {
          const { deviceId, managerId } =
            params as Commands['managers.reset.retryHandover']['params']
          return await deviceOf(deviceId).managers.retryHandover(managerId)
        }
        case 'managers.reset.dismissHandover': {
          const { deviceId, managerId } =
            params as Commands['managers.reset.dismissHandover']['params']
          return await deviceOf(deviceId).managers.dismissHandover(managerId)
        }
        case 'managers.reset': {
          const { deviceId, ...input } = params as Commands['managers.reset']['params']
          return await deviceOf(deviceId).managers.reset(input)
        }
        case 'managers.reset.preview': {
          const { deviceId, ...input } = params as Commands['managers.reset.preview']['params']
          return await deviceOf(deviceId).managers.previewReset(input)
        }
        case 'managers.end': {
          const { deviceId, managerId } = params as Commands['managers.end']['params']
          return await deviceOf(deviceId).managers.end(managerId)
        }
        case 'managers.feedback.submit': {
          const { deviceId, ...feedback } = params as Commands['managers.feedback.submit']['params']
          return await deviceOf(deviceId).managers.feedback(feedback)
        }
        case 'managers.issues.list': {
          const { deviceId, manual, ...given } =
            params as Commands['managers.issues.list']['params']
          return await deviceOf(deviceId).managers.issue('litch/manager/issues/list', given, {
            manual: manual === true,
          })
        }
        case 'managers.issues.watch': {
          const { deviceId, managerId, watcher, queries, ids } =
            params as Commands['managers.issues.watch']['params']
          if (!Array.isArray(queries) || !Array.isArray(ids) || typeof watcher !== 'string')
            throw new ChannelError('invalid', 'watcher, queries and ids required')
          return deviceOf(deviceId).managers.watchIssues(managerId, watcher, queries, ids)
        }
        case 'managers.issue.read': {
          const { deviceId, manual, ...given } = params as Commands['managers.issue.read']['params']
          return await deviceOf(deviceId).managers.issue('litch/manager/issue/read', given, {
            manual: manual === true,
          })
        }
        case 'managers.issue.create': {
          const { deviceId, ...given } = params as Commands['managers.issue.create']['params']
          return await deviceOf(deviceId).managers.issue('litch/manager/issue/create', given)
        }
        case 'managers.issue.update': {
          const { deviceId, ...given } = params as Commands['managers.issue.update']['params']
          return await deviceOf(deviceId).managers.issue('litch/manager/issue/update', given)
        }
        case 'managers.issue.comment': {
          const { deviceId, ...given } = params as Commands['managers.issue.comment']['params']
          return await deviceOf(deviceId).managers.issue('litch/manager/issue/comment', given)
        }
        case 'managers.issue.follow': {
          const { deviceId, ...given } = params as Commands['managers.issue.follow']['params']
          return await deviceOf(deviceId).managers.issue('litch/manager/issue/follow', given)
        }
        case 'managers.issue.seen': {
          const { deviceId, ...given } = params as Commands['managers.issue.seen']['params']
          return await deviceOf(deviceId).managers.issue('litch/manager/issue/seen', given)
        }
        case 'managers.issues.query': {
          const { deviceId, managerId, filter, manual } =
            params as Commands['managers.issues.query']['params']
          return await deviceOf(deviceId).managers.issueList(managerId, filter, manual === true)
        }
        case 'managers.issues.more': {
          const { deviceId, managerId, group } =
            params as Commands['managers.issues.more']['params']
          if (!['waiting', 'stuck', 'active', 'ended', 'none', 'external'].includes(group))
            throw new ChannelError('invalid', 'Unknown issue group')
          return await deviceOf(deviceId).managers.issueMore(managerId, group)
        }
        case 'managers.issues.search': {
          const { deviceId, managerId, text, cursor } =
            params as Commands['managers.issues.search']['params']
          return await deviceOf(deviceId).managers.issueSearch(managerId, text, cursor)
        }
        case 'managers.issue.watch': {
          const { deviceId, managerId, watcher, ids } =
            params as Commands['managers.issue.watch']['params']
          if (!Array.isArray(ids) || typeof watcher !== 'string')
            throw new ChannelError('invalid', 'watcher and ids required')
          return deviceOf(deviceId).managers.issueWatch(managerId, watcher, ids)
        }
        case 'managers.issue.timeline': {
          const { deviceId, managerId, id, filter, more } =
            params as Commands['managers.issue.timeline']['params']
          return await deviceOf(deviceId).managers.issueTimeline(
            managerId,
            id,
            filter,
            more === true,
          )
        }
        case 'managers.issue.discussion': {
          const { deviceId, managerId, id } =
            params as Commands['managers.issue.discussion']['params']
          return await deviceOf(deviceId).managers.issueDiscussion(managerId, id)
        }
        case 'managers.chat.original': {
          const { deviceId, ...given } = params as Commands['managers.chat.original']['params']
          return await deviceOf(deviceId).managers.chatOriginal(given)
        }
        case 'managers.issue.capture': {
          const { deviceId, idempotencyKey, ...given } =
            params as Commands['managers.issue.capture']['params']
          return await deviceOf(deviceId).managers.issueCapture({
            ...given,
            idempotencyKey:
              idempotencyKey ?? `capture:${Date.now()}:${Math.random().toString(36).slice(2)}`,
          })
        }
        case 'managers.issue.close': {
          const { deviceId, ...given } = params as Commands['managers.issue.close']['params']
          return await deviceOf(deviceId).managers.issueClose(given)
        }
        case 'managers.issue.reopen': {
          const { deviceId, ...given } = params as Commands['managers.issue.reopen']['params']
          return await deviceOf(deviceId).managers.issueReopen(given)
        }
        case 'managers.issue.merge': {
          const { deviceId, ...given } = params as Commands['managers.issue.merge']['params']
          return await deviceOf(deviceId).managers.issueMerge(given)
        }
        case 'managers.issue.move': {
          const { deviceId, ...given } = params as Commands['managers.issue.move']['params']
          return await deviceOf(deviceId).managers.issueMove(given)
        }
        case 'managers.issue.relate': {
          const { deviceId, ...given } = params as Commands['managers.issue.relate']['params']
          return await deviceOf(deviceId).managers.issueRelate(given)
        }
        case 'managers.board.page': {
          const { deviceId, managerId, more, ...query } =
            params as Commands['managers.board.page']['params']
          return await deviceOf(deviceId).managers.page(managerId, query, more)
        }
        case 'managers.references.resolve': {
          const { deviceId, managerId, ids } =
            params as Commands['managers.references.resolve']['params']
          return await deviceOf(deviceId).managers.resolveReferences(managerId, ids)
        }
        case 'managers.board.detail': {
          const { deviceId, managerId, id } = params as Commands['managers.board.detail']['params']
          return await deviceOf(deviceId).managers.detail(managerId, id)
        }
        case 'managers.board.history': {
          const { deviceId, managerId, id, more } =
            params as Commands['managers.board.history']['params']
          return await deviceOf(deviceId).managers.history(managerId, id, more)
        }
        case 'managers.board.refresh': {
          const { deviceId, managerId, lines } =
            params as Commands['managers.board.refresh']['params']
          return await deviceOf(deviceId).managers.refresh(managerId, lines)
        }
        case 'managers.answers.submit': {
          const { deviceId, managerId, answers } =
            params as Commands['managers.answers.submit']['params']
          return await deviceOf(deviceId).managers.submit(managerId, answers)
        }
        case 'managers.decision.reopen': {
          const { deviceId, managerId, decisionId } =
            params as Commands['managers.decision.reopen']['params']
          return await deviceOf(deviceId).managers.reopen({ managerId, decisionId })
        }
        case 'managers.decision.ignore': {
          const { deviceId, ...given } = params as Commands['managers.decision.ignore']['params']
          return await deviceOf(deviceId).managers.ignore(given)
        }
        case 'managers.reference.read': {
          const { deviceId, ...given } = params as Commands['managers.reference.read']['params']
          return await deviceOf(deviceId).managers.reference(given)
        }
        case 'managers.post.forward': {
          const { deviceId, ...given } = params as Commands['managers.post.forward']['params']
          return await deviceOf(deviceId).managers.postForward(given)
        }
        case 'managers.post.question': {
          const { deviceId, ...question } = params as Commands['managers.post.question']['params']
          return await deviceOf(deviceId).managers.postQuestion(question)
        }
        case 'managers.report.read': {
          const { deviceId, ...read } = params as Commands['managers.report.read']['params']
          return await deviceOf(deviceId).managers.reportRead(read)
        }
        case 'managers.question.ask': {
          const { deviceId, ...question } = params as Commands['managers.question.ask']['params']
          return await deviceOf(deviceId).managers.ask(question)
        }
        case 'managers.question.forward': {
          const { deviceId, ...question } =
            params as Commands['managers.question.forward']['params']
          return await deviceOf(deviceId).managers.forward(question)
        }
        case 'tasks.create': {
          const { deviceId, task } = params as Commands['tasks.create']['params']
          return { task: await deviceOf(deviceId).tasks.create(task) }
        }
        case 'tasks.update': {
          const { deviceId, taskId, revision, patch } = params as Commands['tasks.update']['params']
          return { task: await deviceOf(deviceId).tasks.update(taskId, revision, patch) }
        }
        case 'tasks.pause': {
          const { deviceId, taskId, paused } = params as Commands['tasks.pause']['params']
          return { task: await deviceOf(deviceId).tasks.pause(taskId, paused === true) }
        }
        case 'tasks.delete': {
          const { deviceId, taskId } = params as Commands['tasks.delete']['params']
          await deviceOf(deviceId).tasks.remove(taskId)
          return {}
        }
        case 'tasks.runNow': {
          const { deviceId, taskId } = params as Commands['tasks.runNow']['params']
          return await deviceOf(deviceId).tasks.runNow(taskId)
        }
        case 'tasks.runs': {
          const { deviceId, taskId, cursor, limit } = params as Commands['tasks.runs']['params']
          return await deviceOf(deviceId).tasks.runs(taskId ?? null, cursor ?? null, limit)
        }
        case 'tasks.markRead': {
          const { deviceId, taskId, runIds } = params as Commands['tasks.markRead']['params']
          await deviceOf(deviceId).tasks.markRead(taskId, runIds)
          return {}
        }
        case 'pairing.start': {
          const { deviceId, address, mode, hostKeyConfirmation } =
            params as Commands['pairing.start']['params']
          const remembered = saved.pairing?.[deviceId]
          const at = address ?? remembered
          if (at && !checkPairingAddress({ ...at, name: 'pairing' }))
            throw new ChannelError('invalid', '手机连接地址无效', undefined, { key: 'address' })
          const started = await deviceOf(deviceId).pairing.start({
            ...(at ? { address: { host: at.host, port: at.port, user: at.user } } : {}),
            ...(mode ? { mode } : {}),
            ...(hostKeyConfirmation ? { hostKeyConfirmation } : {}),
          })
          const pairing: PairingView = {
            deviceId,
            pairId: started.pairId,
            mode: started.mode,
            seed: started.seed,
            command: started.command,
            checked: started.checked,
            tailscaleSsh: started.tailscaleSsh,
            expiresAt: started.expiresAt,
            hostKey: started.hostKey,
            address: at ? { ...started.original, ...at } : { ...started.original },
            original: started.original,
            hosts: started.hosts,
            ...(started.ssh ? { ssh: started.ssh } : {}),
            ...(started.localAlias ? { localAlias: started.localAlias } : {}),
            approvals: started.approvals,
          }
          return { pairing }
        }
        case 'pairing.detect': {
          const { deviceId, host, port } = params as Commands['pairing.detect']['params']
          return { mode: await deviceOf(deviceId).pairing.detect(host, port) }
        }
        case 'pairing.cancel': {
          const { deviceId, pairId } = params as Commands['pairing.cancel']['params']
          await deviceOf(deviceId).pairing.cancel(pairId)
          return {}
        }
        case 'pairing.decide': {
          const { deviceId, pairId, allow } = params as Commands['pairing.decide']['params']
          return { status: await deviceOf(deviceId).pairing.decide(pairId, allow === true) }
        }
        case 'pairing.status': {
          const { deviceId, pairId } = params as Commands['pairing.status']['params']
          return { status: await deviceOf(deviceId).pairing.status(pairId) }
        }
        case 'pairing.rememberAddress': {
          const { deviceId, address } = params as Commands['pairing.rememberAddress']['params']
          deviceOf(deviceId)
          if (address === null) {
            saved = withoutPairing(saved, deviceId)
          } else {
            const checked = checkPairingAddress(address)
            if (!checked)
              throw new ChannelError('invalid', '手机连接地址无效', undefined, { key: 'address' })
            saved = { ...saved, pairing: { ...(saved.pairing ?? {}), [deviceId]: checked } }
          }
          persist()
          return {}
        }
        case 'pairing.phones': {
          const { deviceId } = params as Commands['pairing.phones']['params']
          return { phones: await deviceOf(deviceId).pairing.phones() }
        }
        case 'pairing.revoke': {
          const { deviceId, phoneId } = params as Commands['pairing.revoke']['params']
          await deviceOf(deviceId).pairing.revoke(phoneId)
          return {}
        }
        case 'approval.answer': {
          const { deviceId, answer } = params as Commands['approval.answer']['params']
          await deviceOf(deviceId).approvals.answer(answer)
          return {}
        }
        // 给设备装 harness。出错的原因安装模块自己已经换成给人看的了，原样过去
        // 工作树。出错的原因工作树模块自己已经换成给人看的了，原样过去
        case 'worktree.branches': {
          const { deviceId, cwd } = params as Commands['worktree.branches']['params']
          return { branches: await deviceOf(deviceId).worktrees.branches(String(cwd)) }
        }
        case 'worktree.remove': {
          const { deviceId, id, discard, withBranch } =
            params as Commands['worktree.remove']['params']
          return {
            worktree: await deviceOf(deviceId).worktrees.remove(String(id), {
              discard: discard === true,
              withBranch: withBranch === true,
            }),
          }
        }
        case 'worktree.restore': {
          const { deviceId, id } = params as Commands['worktree.restore']['params']
          return { worktree: await deviceOf(deviceId).worktrees.restore(String(id)) }
        }
        case 'worktree.syncBase': {
          const { deviceId, id } = params as Commands['worktree.syncBase']['params']
          return { result: await deviceOf(deviceId).worktrees.syncBase(String(id)) }
        }
        case 'install.versions': {
          const { deviceId, latest } = params as Commands['install.versions']['params']
          return { harnesses: await deviceOf(deviceId).install.versions(latest === true) }
        }
        case 'install.start': {
          const { deviceId, harness, version } = params as Commands['install.start']['params']
          if (version !== 'verified' && version !== 'latest') {
            throw new ChannelError('invalid', '只能安装验证版或最新版')
          }
          return { job: await deviceOf(deviceId).install.start(String(harness), version) }
        }
        // harness 详情设置。出错的原因详情设置模块自己已经换成给人看的了，原样过去
        case 'harnessConfig.write': {
          const p = params as Commands['harnessConfig.write']['params']
          return deviceOf(p.deviceId).harnessConfig.write(
            String(p.harness),
            Array.isArray(p.edits) ? p.edits : [],
            String(p.expectedVersion),
          )
        }
        case 'harnessConfig.action': {
          const p = params as Commands['harnessConfig.action']['params']
          await deviceOf(p.deviceId).harnessConfig.action(
            String(p.harness),
            String(p.actionId),
            p.expectedVersion,
          )
          return {}
        }
        case 'agy.accounts.list': {
          const p = params as Commands['agy.accounts.list']['params']
          return deviceOf(p.deviceId).acpAuth.accounts()
        }
        case 'agy.accounts.add': {
          const p = params as Commands['agy.accounts.add']['params']
          return deviceOf(p.deviceId).acpAuth.add(p.label)
        }
        case 'agy.accounts.rename': {
          const p = params as Commands['agy.accounts.rename']['params']
          return deviceOf(p.deviceId).acpAuth.rename(p.litchAgyAccountId, p.label)
        }
        case 'agy.accounts.delete': {
          const p = params as Commands['agy.accounts.delete']['params']
          return deviceOf(p.deviceId).acpAuth.delete(p.litchAgyAccountId, p.expectedCurrent)
        }
        case 'agy.accounts.select': {
          const p = params as Commands['agy.accounts.select']['params']
          return deviceOf(p.deviceId).acpAuth.select(
            p.litchAgyAccountId,
            p.expectedCurrent,
            p.force,
          )
        }
        case 'agy.accounts.quota': {
          const p = params as Commands['agy.accounts.quota']['params']
          return deviceOf(p.deviceId).agyAccountQuota(p.litchAgyAccountId)
        }
        case 'acp.auth.read': {
          const p = params as Commands['acp.auth.read']['params']
          return deviceOf(p.deviceId).acpAuth.read(
            String(p.harness),
            agyAccountParam(p.litchAgyAccountId),
          )
        }
        case 'acp.auth.authenticate': {
          const p = params as Commands['acp.auth.authenticate']['params']
          return deviceOf(p.deviceId).acpAuth.authenticate(
            String(p.harness),
            String(p.methodId),
            agyAccountParam(p.litchAgyAccountId),
            p.expectedCurrent,
          )
        }
        case 'acp.auth.continue': {
          const p = params as Commands['acp.auth.continue']['params']
          return deviceOf(p.deviceId).acpAuth.continue(
            String(p.harness),
            String(p.attemptId),
            String(p.authorizationCode),
            agyAccountParam(p.litchAgyAccountId),
          )
        }
        case 'acp.auth.cancel': {
          const p = params as Commands['acp.auth.cancel']['params']
          return deviceOf(p.deviceId).acpAuth.cancel(
            String(p.harness),
            String(p.attemptId),
            agyAccountParam(p.litchAgyAccountId),
          )
        }
        case 'acp.auth.logout': {
          const p = params as Commands['acp.auth.logout']['params']
          return deviceOf(p.deviceId).acpAuth.logout(
            String(p.harness),
            agyAccountParam(p.litchAgyAccountId),
            p.expectedCurrent,
          )
        }
        case 'harnessConfig.reload': {
          const p = params as Commands['harnessConfig.reload']['params']
          await deviceOf(p.deviceId).harnessConfig.reload(String(p.harness), p.part)
          return {}
        }
        case 'harnessConfig.providers.upsert': {
          const p = params as Commands['harnessConfig.providers.upsert']['params']
          return deviceOf(p.deviceId).harnessConfig.upsertProvider(
            String(p.harness),
            String(p.providerId),
            String(p.templateId),
            p.definition ?? {},
            String(p.expectedVersion),
          )
        }
        case 'harnessConfig.providers.remove': {
          const p = params as Commands['harnessConfig.providers.remove']['params']
          return deviceOf(p.deviceId).harnessConfig.removeProvider(
            String(p.harness),
            String(p.providerId),
          )
        }
        case 'harnessConfig.providers.discoverModels': {
          const p = params as Commands['harnessConfig.providers.discoverModels']['params']
          return deviceOf(p.deviceId).harnessConfig.discoverModels(
            String(p.harness),
            String(p.providerId),
          )
        }
        case 'harnessConfig.providers.activate': {
          const p = params as Commands['harnessConfig.providers.activate']['params']
          return deviceOf(p.deviceId).harnessConfig.activateProvider(
            String(p.harness),
            String(p.providerId),
            String(p.expectedVersion),
          )
        }
        case 'harnessConfig.auth.start': {
          const p = params as Commands['harnessConfig.auth.start']['params']
          const attemptId = await deviceOf(p.deviceId).harnessConfig.startAuth(
            String(p.harness),
            String(p.providerId),
            String(p.methodId),
            p.inputs,
          )
          return { attemptId }
        }
        case 'harnessConfig.auth.continue': {
          const p = params as Commands['harnessConfig.auth.continue']['params']
          await deviceOf(p.deviceId).harnessConfig.continueAuth(
            String(p.harness),
            String(p.attemptId),
            p.inputs ?? {},
          )
          return {}
        }
        case 'harnessConfig.auth.cancel': {
          const p = params as Commands['harnessConfig.auth.cancel']['params']
          await deviceOf(p.deviceId).harnessConfig.cancelAuth(
            String(p.harness),
            String(p.attemptId),
          )
          return {}
        }
        case 'harnessConfig.auth.dismiss': {
          const p = params as Commands['harnessConfig.auth.dismiss']['params']
          deviceOf(p.deviceId).harnessConfig.dismissAuth(String(p.harness), String(p.attemptId))
          return {}
        }
        case 'harnessConfig.auth.logout': {
          const p = params as Commands['harnessConfig.auth.logout']['params']
          await deviceOf(p.deviceId).harnessConfig.logout(String(p.harness), String(p.providerId))
          return {}
        }
        case 'harnessConfig.env.set': {
          const p = params as Commands['harnessConfig.env.set']['params']
          if (typeof p.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(p.name)) {
            throw new ChannelError('invalid', '环境变量名无效', undefined, { key: 'name' })
          }
          return deviceOf(p.deviceId).harnessConfig.setEnv(
            String(p.harness),
            p.name,
            typeof p.value === 'string' ? p.value : null,
          )
        }
        case 'harnessConfig.mcp.upsert': {
          const p = params as Commands['harnessConfig.mcp.upsert']['params']
          return deviceOf(p.deviceId).harnessConfig.upsertMcp(
            String(p.harness),
            p.server,
            p.previousName,
            String(p.expectedVersion),
          )
        }
        case 'harnessConfig.mcp.remove': {
          const p = params as Commands['harnessConfig.mcp.remove']['params']
          return deviceOf(p.deviceId).harnessConfig.removeMcp(
            String(p.harness),
            String(p.name),
            String(p.expectedVersion),
          )
        }
        case 'harnessConfig.mcp.login': {
          const p = params as Commands['harnessConfig.mcp.login']['params']
          const attemptId = await deviceOf(p.deviceId).harnessConfig.loginMcp(
            String(p.harness),
            String(p.name),
          )
          return { attemptId }
        }
        case 'harnessConfig.instructions.write': {
          const p = params as Commands['harnessConfig.instructions.write']['params']
          const hash = await deviceOf(p.deviceId).harnessConfig.writeInstructions(
            String(p.harness),
            String(p.content ?? ''),
            String(p.expectedHash ?? ''),
          )
          return { hash }
        }
        case 'harnessConfig.models.write': {
          const p = params as Commands['harnessConfig.models.write']['params']
          return deviceOf(p.deviceId).harnessConfig.writeModels(
            String(p.harness),
            Array.isArray(p.entries) ? p.entries : null,
            String(p.expectedVersion ?? ''),
          )
        }
        case 'instructions.overview': {
          const p = params as Commands['instructions.overview']['params']
          return deviceOf(p.deviceId).harnessConfig.overview()
        }
        case 'instructions.unify': {
          const p = params as Commands['instructions.unify']['params']
          const results = await deviceOf(p.deviceId).harnessConfig.unify(
            String(p.harness),
            String(p.content ?? ''),
          )
          return { results }
        }
        case 'instructions.separate': {
          const p = params as Commands['instructions.separate']['params']
          return { separated: await deviceOf(p.deviceId).harnessConfig.separate() }
        }
        // litch config：界面回话、确认卡、直接跑一次
        case 'config.reply': {
          const { id, ok, data, reason } = params as Commands['config.reply']['params']
          if (!configBridge.reply(String(id), ok === true, data, reason ?? null)) {
            throw new ChannelError('notFound', '该请求已失效')
          }
          return {}
        }
        case 'config.confirm': {
          const { id, allow } = params as Commands['config.confirm']['params']
          if (!configBridge.answer(String(id), allow === true)) {
            throw new ChannelError('notFound', '该卡片已不存在')
          }
          return {}
        }
        case 'chrome.settings': {
          const result = await hub.config(params as Commands['chrome.settings']['params'])
          if (!result.ok) throw new Error(result.reason)
          return result.data as Commands['chrome.settings']['result']
        }
        case 'config.run': {
          const { argv, json, lang } = params as Commands['config.run']['params']
          const response = await executor().run(
            { argv, json: json === true, lang: lang ?? null },
            { threadId: null, harness: null, hold: () => () => {} },
          )
          const text = response.contentItems
            .map((item) => (item.type === 'inputText' ? item.text : ''))
            .join('\n')
          return { ok: response.success, text }
        }
        case 'device.refresh':
          try {
            await deviceOf((params as { deviceId: string }).deviceId).refresh()
          } catch (error) {
            throw toChannelFailure(error)
          }
          return {}
        default:
          throw new ChannelError('unknownCommand', `未知命令：${name}`)
      }
    },

    subscribe(topic, sink) {
      if (topic.kind === 'app') {
        const view: AppView = { devices: [...devices.values()].map((device) => device.view) }
        sink.snapshot(view)
        appSinks.add(sink)
        return () => {
          appSinks.delete(sink)
        }
      }
      // 远程会话在这台电脑上的动静（08 号 3.4、4.2）。这台桌面端执行不了 litch_machine 时一直是空的
      if (topic.kind === 'machine') {
        if (wiring) return wiring.subscribe(sink)
        sink.snapshot({ running: [], pending: [] })
        return () => {}
      }
      // litch config 要界面做的事、确认卡
      if (topic.kind === 'config') return configBridge.subscribe(sink)
      if (topic.kind === 'organizer') return organizer.subscribe(sink)
      const device = deviceOf(topic.deviceId)
      if (topic.kind === 'fileChanges')
        return device.files.watch(topic.root, topic.path, topic.directory === true, sink)
      if (topic.kind === 'sidebar') {
        sink.snapshot(device.sidebar)
        const set = sidebarSinks.get(topic.deviceId) ?? new Set<HostSink>()
        sidebarSinks.set(topic.deviceId, set)
        set.add(sink)
        return () => {
          set.delete(sink)
        }
      }
      // 管理数据：对面没有设置接口时这里直接抛 unsupported
      if (topic.kind === 'manage') return device.openManage(sink)
      if (topic.kind === 'terminals') return device.terminals.openList(sink)
      if (topic.kind === 'terminal') {
        return device.terminals.openStream(topic.terminalId, topic.have, sink)
      }
      // 根不认识的话这里直接抛 rejected
      if (topic.kind === 'diff') {
        return device.diffs.open(topic.root, topic.scope, topic.sessionId ?? null, sink)
      }
      // 经理与定时任务：断线保留快照，不支持时 available 是 false
      if (topic.kind === 'suggestions') return device.suggestions.open(sink)
      if (topic.kind === 'projectPermission')
        return device.projectPermissions.open(topic.cwd, topic.harness, sink)
      if (topic.kind === 'timedApprovals') return device.timedApprovals.open(sink)
      if (topic.kind === 'machineApprovals') return device.openMachineApprovals(sink)
      if (topic.kind === 'managers') return device.managers.open(sink)
      if (topic.kind === 'managerBoard') return device.managers.openBoard(topic.managerId, sink)
      if (topic.kind === 'managerChatMarks')
        return device.managers.openChatMarks(
          { managerId: topic.managerId, threadId: topic.threadId },
          sink,
        )
      if (
        topic.kind === 'externalDevice' ||
        topic.kind === 'externalIdentityLogin' ||
        topic.kind === 'externalInbox' ||
        topic.kind === 'externalOutbox'
      )
        return device.external.open(topic, sink)
      if (topic.kind === 'dingtalk') return device.dingtalk.open(sink)
      if (
        topic.kind === 'feishuDevice' ||
        topic.kind === 'feishuRegistration' ||
        topic.kind === 'feishuChats' ||
        topic.kind === 'feishuInbox' ||
        topic.kind === 'feishuOutbox' ||
        topic.kind === 'feishuBindings' ||
        topic.kind === 'reviews'
      )
        return device.feishu.open(topic, sink)
      if (topic.kind === 'tasks') return device.tasks.open(sink)
      if (topic.kind === 'pairing') return device.pairing.open(sink)
      // 手机批准：设备不支持时 available 是 false，照样成立
      if (topic.kind === 'approvals') return device.approvals.open(sink)
      if (topic.kind === 'install') return device.install.open(sink)
      // 工作树：设备不支持时 available 是 false，照样成立
      if (topic.kind === 'worktrees') return device.worktrees.open(sink)
      // harness 详情设置：设备不支持时 supported 是 false，照样成立
      if (topic.kind === 'harnessConfig') return device.harnessConfig.open(topic.harness, sink)
      // 账号额度：没有额度、对面不认识时 rows 是空的，照样成立
      if (topic.kind === 'accountLimits')
        return device.accountLimits.open(topic.harness, sink, topic.litchAgyAccountId)
      // 设备还没连上时订阅照样成立，连上之后才有快照
      return device.openSession(topic.sessionId, sink)
    },
  }
  return host
}

const agyAccountParam = (id?: string) => (id === undefined ? {} : { litchAgyAccountId: id })
