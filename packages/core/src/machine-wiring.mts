// litch_machine 的接线（接口见 device/machine/types.mts）：远程设备上的会话要操作这台电脑时，
// 各台设备把调用交到这里（device/tool-calls.mts → device.mts → 这里），这里
// - 查这台设备的开关（默认关），关着先请用户在桌面端确认开启，再按原审批规则继续；
// - 把“能操作的机器”交给执行器：desktop 是本机设备的连接，session 是会话所在那台远程设备的连接；
// - 按审批方式决定 approve 弹不弹卡片：“本会话都允许”按 mutate、read 两类各记；命令里提到禁止位置
//   （ask.flagged）时除了“不确认”都再弹；同一回合里被拒的同一件事不再问；卡片 10 分钟没人答作废；
// - 卡片放哪：找得到会话的放进那个会话的对话（设备给的 showAsk）；找不到的放进全局待处理（主题 machine），
//   并请主进程发一条系统通知；
// - 主题 machine（还在跑的进程、全局待处理）、操作记录（只存本机、按设备、条数有上限）。
// 执行器只有一个，所有设备共用：进程表是全局的，顶栏标记看的就是它。
import { type ClientToolCallResponse, clientToolFailure } from '../../protocol/src/client-tools.mjs'
import { MACHINE_APPROVAL_DETAILS_MAX } from '../../protocol/src/machine-approvals.mjs'
import type { Clock } from './channel/protocol.mjs'
import type { HostSink } from './channel/server.mjs'
import {
  accessApproved,
  createScopedAccess,
  type DeferredAccessRequest,
} from './deferred-access.mjs'
import { sensitivePresets } from './device/machine/presets.mjs'
import type {
  MachineCallContext,
  MachineExecutor,
  MachineFacts,
  MachineLogNote,
  MachinePolicy,
  MachineTarget,
} from './device/machine/types.mjs'
import type { MachineLogStore } from './device/remote.mjs'
import type { MachineCallInput } from './device/tool-calls.mjs'
import { createMachineDeferred, type MachineApprovalSigner } from './machine-deferred.mjs'
import type { ApprovalOption } from './model.mjs'
import type { MachineNotice, ToolAnswer } from './model-client-tools.mjs'
import type {
  MachineAccessMode,
  MachineActivityView,
  MachineApproval,
  MachineAskView,
  MachineLogEntry,
  MachineOp,
  MachinePendingView,
} from './model-machine.mjs'
import type { Text } from './phrase.mjs'

/** 卡片挂多久没人答就作废（当作拒绝） */
export const MACHINE_ASK_EXPIRES_MS = 10 * 60_000
/** 每台设备的操作记录最多留多少条 */
export const MACHINE_LOG_LIMIT = 500

/** 开关关着时给模型的话：告诉它让用户去哪里打开 */
export const MACHINE_DISABLED =
  '"Operate this computer" is off for this device. Only the user can enable it in Litch (Devices → this device). Until they do, do not retry repeatedly or use other tools to bypass this restriction.\n“允许远程设备操作本机”尚未开启。请用户在 Litch 的设备设置中开启；开启之前不要反复重试，也不要换用其他工具绕过限制。'

/** 已展示卡片但未获允许；不把拒绝或超时说成仍在等待 */
export const MACHINE_ENABLE_DECLINED = `${MACHINE_DISABLED}\nAn enable card was shown in the calling conversation (or Litch’s global pending requests). It was declined, cancelled or expired. Tell the user to enable access in Litch if they still want to proceed; do not request approval again in this turn.\nLitch 已在调用会话（或全局待处理）展示开启卡，但卡片已被拒绝、取消或超时。若用户仍需继续，请提示用户在 Litch 中开启；本回合不要再次请求。`

/** 一台设备上“操作这台电脑”的设置（开关来自设备，审批和范围属于执行桌面） */
export interface MachineSettings {
  enabled: boolean
  approval: MachineApproval
  access: { mode: MachineAccessMode; custom: readonly string[] }
}

/** 一台设备的连接里，litch_machine 要用的那几样 */
export interface MachineDeviceLink {
  online(): boolean
  request: MachineTarget['request']
  onProcessNotification: MachineTarget['onProcessNotification']
}

/** 会话所在的那台远程设备 */
export interface MachineSessionDevice {
  /** 给人看的名字（卡片、顶栏弹层用） */
  name: Text
  /** 给人看的主机标识 */
  host: string
  link: MachineDeviceLink
  /** 现查这台设备的情况（会缓存一会儿）。连接不在时抛错 */
  facts(): Promise<MachineFacts>
}

/** 设备给的“在这个会话的对话里出一张卡片”。答了调 answer（撤了是 null）；返回的函数撤掉卡片 */
export type MachineSessionAsk = (
  ask: MachineAskView,
  answer: (pick: ToolAnswer | null, note: string | null) => void,
) => () => void

export interface MachineWiringHost {
  clock: Clock
  executor: MachineExecutor
  /** 桌面端这台的情况：外壳给的（核心就住在这台电脑上） */
  desktop: MachineFacts
  /** 本机设备的连接（desktop 这台背后的那条）。没有本机设备是 null */
  local(): MachineDeviceLink | null
  /** 一台远程设备。不认识（去掉了、是本机）是 null */
  device(deviceId: string): MachineSessionDevice | null
  settings(deviceId: string): MachineSettings
  /** 只能在本地确认卡获得允许后调用；存最保守的范围与逐条审批 */
  enable(deviceId: string): void | Promise<void>
  notify(notice: MachineNotice): void
  /** 一台设备的操作记录存在哪。不给就只记在内存里 */
  logStore?(deviceId: string): MachineLogStore | null
  /** 限时授权：会话所在设备上，这个会话的“操作本机”此刻放行（命令里提到禁止位置的仍要问） */
  timedApproval?(deviceId: string, threadId: string): boolean
  deferredAvailable?(deviceId: string): boolean
  extendedAvailable?(deviceId: string): boolean
  hashBytes?(bytes: Uint8Array): string
  accessLink?(deviceId: string): MachineDeviceLink | null
  signing?: MachineApprovalSigner
  signingAvailable?(deviceId: string): boolean
  grantDeferred?(
    deviceId: string,
    threadId: string,
    hours: number,
    valid: () => boolean,
    managerTree?: boolean,
  ): Promise<unknown>
  randomDeferredId?(): string
  log(line: string): void
}

export interface MachineWiring {
  /** 一次调用。session 是“放进会话对话里的卡片”，找不到会话是 null（卡片进全局待处理） */
  call(
    deviceId: string,
    input: MachineCallInput,
    session: MachineSessionAsk | null,
  ): Promise<ClientToolCallResponse>
  /** 回合结束：这个回合里被拒的记录不要了 */
  turnEnded(deviceId: string, threadId: string, turnId: string): void
  /** 这台设备的开关关掉了：停它发起的进程、撤它的待处理卡片、忘掉“本会话都允许” */
  disabled(deviceId: string): void
  /** 会话所在的设备断开、连回来（断开 10 分钟后执行器收拾它的进程） */
  presence(deviceId: string, online: boolean): void
  /** 设备去掉了：同 disabled，操作记录也不要了 */
  forget(deviceId: string): void
  /** 主题 machine */
  subscribe(sink: HostSink): () => void
  /** 答全局待处理里的一张卡片。已经不在了返回 false */
  answer(pendingId: string, optionId: string, note: string | null): boolean
  answerDeferred(
    deviceId: string,
    id: string,
    decision: 'once' | 'timed' | 'always' | 'decline',
    hours?: number,
    managerTree?: boolean,
  ): Promise<boolean>
  answerDeferredSigned(deviceId: string, proof: unknown): Promise<boolean>
  submitAccess(deviceId: string, request: DeferredAccessRequest): Promise<boolean>
  useAccess(deviceId: string, threadId: string, subject: DeferredAccessRequest['subject']): boolean
  clearAccess(deviceId: string, threadId?: string): void
  stopDeferred(deviceId: string, id: string, threadId: string): void
  policyChanged(deviceId: string): void
  kill(processId: string): boolean
  /** 全部停：结束进程、撤掉待处理卡片。给了设备只停它的 */
  stopAll(deviceId?: string): void
  /** 这台设备的限时授权名单变了：挂着的、已在授权内的卡片按“这一次允许”答掉 */
  timedApprovalsChanged(deviceId: string): void
  logOf(deviceId: string): MachineLogEntry[]
  clearLog(deviceId: string): void
  dispose(): void
}

/** 全局待处理卡片上的选项：和对话里的一样，没有“始终允许” */
const PENDING_OPTIONS: ApprovalOption[] = [
  { id: 'once', role: 'accept' },
  { id: 'session', role: 'acceptSession' },
  { id: 'decline', role: 'decline', note: true },
]

/** 卡片的结局 */
type AskOutcome =
  | { kind: 'answered'; pick: ToolAnswer; note: string | null }
  | { kind: 'expired' }
  | { kind: 'cancelled' }

interface Pending {
  view: MachinePendingView
  settle(outcome: AskOutcome): void
}

const LOG_RESULTS = new Set<MachineLogEntry['result']>([
  'submitted',
  'ok',
  'failed',
  'declined',
  'blocked',
  'expired',
  'disabled',
])

/** 认读回来的操作记录：不合形状的那一条丢掉 */
export function checkMachineLog(raw: unknown, deviceId: string): MachineLogEntry[] {
  if (!Array.isArray(raw)) return []
  const entries: MachineLogEntry[] = []
  for (const one of raw) {
    if (!one || typeof one !== 'object') continue
    const entry = one as Record<string, unknown>
    if (typeof entry.at !== 'number' || typeof entry.tool !== 'string') continue
    if (typeof entry.summary !== 'string') continue
    if (!LOG_RESULTS.has(entry.result as MachineLogEntry['result'])) continue
    entries.push({
      at: entry.at,
      deviceId,
      sessionId: typeof entry.sessionId === 'string' ? entry.sessionId : null,
      harness: typeof entry.harness === 'string' ? entry.harness : null,
      tool: entry.tool,
      summary: entry.summary,
      result: entry.result as MachineLogEntry['result'],
      flagged: entry.flagged === true,
    })
    if (entries.length >= MACHINE_LOG_LIMIT) break
  }
  return entries
}

/** 关着时记一条记录用：从参数里拣出命令、路径或者“从哪到哪” */
export function summarizeCall(tool: string, args: unknown): string {
  const raw = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  if (typeof raw.command === 'string') return raw.command
  if (typeof raw.path === 'string') return raw.path
  if (raw.from && raw.to && typeof raw.from === 'object' && typeof raw.to === 'object') {
    const from = raw.from as Record<string, unknown>
    const to = raw.to as Record<string, unknown>
    return `${text(from.machine)}:${text(from.path)} → ${text(to.machine)}:${text(to.path)}`
  }
  if (typeof raw.process_id === 'string') return `${text(raw.action)} ${raw.process_id}`.trim()
  return tool
}

/** 卡片要做的事的摘要（通知、记录用） */
const askSummary = (ask: MachineAskView): string => {
  if (ask.command !== null) return ask.command
  if (ask.path !== null) return ask.path
  if (ask.copy) {
    const { from, to } = ask.copy
    return `${from.machine}:${from.path} → ${to.machine}:${to.path}`
  }
  return ask.action
}

/** 同一回合里“同一件事”的键：哪个工具、做什么、哪条命令、哪个路径 */
const sameAsk = (tool: string, ask: MachineAskView): string =>
  JSON.stringify([tool, ask.action, ask.command, ask.cwd, ask.path, ask.copy])

export function createMachineWiring(host: MachineWiringHost): MachineWiring {
  const { clock, executor } = host
  const sinks = new Set<HostSink>()
  const pending = new Map<string, Pending>()
  let pendingSeq = 0
  /** “本会话都允许”：设备、会话（找不到会话的是空串）、类别 */
  const grants = new Set<string>()
  const policyRevisions = new Map<string, number>()
  const policyRevision = (deviceId: string) => policyRevisions.get(deviceId) ?? 0
  const scoped = createScopedAccess(() => clock.now())
  /** 挂着、可被限时授权放行的卡片（命令里没提到禁止位置的）：设备、会话、答掉它 */
  const timedWaiting = new Set<{ deviceId: string; threadId: string; allow(): void }>()
  /** 同一回合里被拒的：键 → 用户附的那句话 */
  const declined = new Map<string, string | null>()
  /** 各台设备的操作记录（新的在前），用到时才从存储里读 */
  const logs = new Map<string, MachineLogEntry[]>()

  const grantKey = (deviceId: string, threadId: string | null, kind: 'mutate' | 'read') =>
    `${deviceId}\u0000${threadId ?? ''}\u0000${kind}`
  const turnPrefix = (deviceId: string, threadId: string, turnId: string) =>
    `${deviceId}\u0000${threadId}\u0000${turnId}\u0000`

  const nameOf = (deviceId: string): Text => host.device(deviceId)?.name ?? deviceId

  const activity = (): MachineActivityView => ({
    running: executor
      .processes()
      .map((record) => ({
        id: record.id,
        deviceId: record.owner.deviceId,
        deviceName: nameOf(record.owner.deviceId),
        sessionId: record.owner.threadId,
        harness: record.owner.harness,
        command: record.command,
        cwd: record.cwd,
        startedAt: record.startedAt,
      }))
      .sort((a, b) => a.startedAt - b.startedAt),
    pending: [...pending.values()].map((entry) => entry.view),
    ...(deferred.views().length ? { deferred: deferred.views() } : {}),
  })

  const push = () => {
    if (sinks.size === 0) return
    const op: MachineOp = { op: 'machine.set', view: activity() }
    for (const sink of sinks) sink.delta([op])
  }
  const deferred = createMachineDeferred({
    clock,
    desktop: host.desktop.name,
    ...(host.randomDeferredId ? { randomId: host.randomDeferredId } : {}),
    ...(host.signing ? { signing: host.signing } : {}),
    ...(host.signingAvailable ? { signingAvailable: host.signingAvailable } : {}),
    changed: push,
    grant: async (deviceId, threadId, hours, valid, managerTree) => {
      if (!host.grantDeferred) throw new Error('Timed approval is unavailable')
      return host.grantDeferred(deviceId, threadId, hours, valid, managerTree)
    },
    notify(view) {
      const device = host.device(view.deviceId)
      host.notify({
        pendingId: view.id,
        deviceName:
          typeof device?.name === 'string' ? device.name : (device?.host ?? view.deviceId),
        host: device?.host ?? '',
        action: view.ask.action,
        summary: view.ask.command ?? view.ask.path ?? '',
      })
    },
    log: host.log,
  })
  const unlisten = executor.onProcessesChanged(push)

  // —— 操作记录 ——

  const logList = (deviceId: string): MachineLogEntry[] => {
    let list = logs.get(deviceId)
    if (!list) {
      let raw: unknown = null
      try {
        raw = host.logStore?.(deviceId)?.load() ?? null
      } catch (error) {
        host.log(`读操作记录失败：${String(error)}`)
      }
      list = checkMachineLog(raw, deviceId)
      logs.set(deviceId, list)
    }
    return list
  }

  const saveLog = (deviceId: string, list: MachineLogEntry[]) => {
    try {
      host.logStore?.(deviceId)?.save(list)
    } catch (error) {
      host.log(`存操作记录失败：${String(error)}`)
    }
  }

  const addLog = (
    deviceId: string,
    owner: { threadId: string | null; harness: string | null },
    note: Omit<MachineLogEntry, 'at' | 'deviceId' | 'sessionId' | 'harness'>,
  ) => {
    const list = logList(deviceId)
    list.unshift({
      at: clock.now(),
      deviceId,
      sessionId: owner.threadId,
      harness: owner.harness,
      tool: note.tool,
      summary: note.summary,
      result: note.result,
      flagged: note.flagged,
    })
    if (list.length > MACHINE_LOG_LIMIT) list.length = MACHINE_LOG_LIMIT
    saveLog(deviceId, list)
  }

  // —— 能操作的机器 ——

  const desktopTarget = (): MachineTarget | null => {
    const link = host.local()
    if (!link?.online()) return null
    return {
      id: 'desktop',
      role: 'desktop',
      async facts() {
        if (!link.online()) throw new Error('Litch 本机的设备服务没有连着')
        return { ...host.desktop }
      },
      request: (method, params, options) => link.request(method, params, options),
      onProcessNotification: (handler) => link.onProcessNotification(handler),
    }
  }

  const sessionTarget = (deviceId: string): MachineTarget | null => {
    const device = host.device(deviceId)
    if (!device?.link.online()) return null
    return {
      id: 'session',
      role: 'session',
      facts: () => device.facts(),
      request: (method, params, options) => device.link.request(method, params, options),
      onProcessNotification: (handler) => device.link.onProcessNotification(handler),
    }
  }

  const policyOf = (settings: MachineSettings): MachinePolicy => ({
    mode: settings.access.mode,
    denied:
      settings.access.mode === 'sensitive'
        ? sensitivePresets(host.desktop)
        : settings.access.mode === 'custom'
          ? [...settings.access.custom]
          : [],
  })

  // —— 卡片 ——

  /** 出一张卡片，等它有结局。卡片挂着时停表（input.hold），10 分钟没人答作废，调用被中止就撤 */
  const askUser = (
    deviceId: string,
    input: MachineCallInput,
    ask: MachineAskView,
    session: MachineSessionAsk | null,
    /** 卡片挂上了：给调用方一个“按这一次允许答掉”的入口（限时授权放行用） */
    track?: (allow: () => void) => void,
  ): Promise<AskOutcome> =>
    new Promise<AskOutcome>((resolve) => {
      let over = false
      const release = input.hold()
      let drop: () => void = () => {}
      let stopExpiry: () => void = () => {}
      const abort = () => settle({ kind: 'cancelled' })
      const settle = (outcome: AskOutcome) => {
        if (over) return
        over = true
        stopExpiry()
        drop()
        release()
        resolve(outcome)
      }
      if (input.signal.aborted) {
        settle({ kind: 'cancelled' })
        return
      }
      if (session) {
        drop = session(ask, (pick, note) =>
          settle(pick ? { kind: 'answered', pick, note } : { kind: 'cancelled' }),
        )
      }
      // 开启设置的确认同时出现在现有全局待处理中，窗口没打开会话时也能找到。
      if (!session || ask.enable) {
        const id = `machine-pending:${++pendingSeq}`
        const device = host.device(deviceId)
        const view: MachinePendingView = {
          id,
          deviceId,
          deviceName: device?.name ?? deviceId,
          host: device?.host ?? '',
          harness: input.harness,
          ask,
          options: PENDING_OPTIONS.filter(
            (option) => !((ask.perCall || ask.enable) && option.role === 'acceptSession'),
          ).map((option) => ({ ...option })),
          expiresAt: clock.now() + MACHINE_ASK_EXPIRES_MS,
        }
        pending.set(id, { view, settle })
        const dropSession = drop
        drop = () => {
          dropSession()
          if (pending.delete(id)) push()
        }
        push()
        host.notify({
          pendingId: id,
          deviceName: typeof view.deviceName === 'string' ? view.deviceName : view.host,
          host: view.host,
          action: ask.action,
          summary: askSummary(ask),
          ...(ask.enable ? { enable: ask.enable } : {}),
        })
      }
      stopExpiry = clock.setTimer(() => settle({ kind: 'expired' }), MACHINE_ASK_EXPIRES_MS)
      input.signal.addEventListener('abort', abort, { once: true })
      track?.(() => settle({ kind: 'answered', pick: 'once', note: null }))
    })

  /** MachineCallContext.approve：按审批方式决定弹不弹，命令里提到禁止位置时再弹 */
  const approver =
    (deviceId: string, input: MachineCallInput, session: MachineSessionAsk | null) =>
    async (request: { class: 'mutate' | 'read'; ask: MachineAskView }) => {
      if (input.signal.aborted) return { kind: 'cancelled' } as const
      const settings = host.settings(deviceId)
      if (!settings.enabled) return { kind: 'cancelled' } as const
      if (settings.approval === 'never') return { kind: 'allowed' } as const
      const turnKey =
        input.threadId && input.turnId
          ? turnPrefix(deviceId, input.threadId, input.turnId) + sameAsk(input.tool, request.ask)
          : null
      // 同一回合里拒过的同一件事：不再问
      if (turnKey !== null && declined.has(turnKey)) {
        return { kind: 'declined', note: declined.get(turnKey) ?? null } as const
      }
      const grant = grantKey(deviceId, input.threadId, request.class)
      const flagged = request.ask.flagged.length > 0
      const each = settings.approval === 'each' && request.class === 'mutate'
      if (!flagged && !each && grants.has(grant)) return { kind: 'allowed' } as const
      // 限时授权按会话放行全部操作（含“逐条确认”下的执行、写入）；提到禁止位置的仍要问
      const threadId = input.threadId
      if (!flagged && threadId && host.timedApproval?.(deviceId, threadId))
        return { kind: 'allowed' } as const
      // 审批方式、本会话授权、禁止位置之外放行的都在上面；走到这里要人点头，无人值守时不出卡
      if (input.unattended) return { kind: 'unattended', message: input.unattended } as const
      const ask = each ? { ...request.ask, perCall: true } : request.ask
      let waiting: { deviceId: string; threadId: string; allow(): void } | null = null
      const outcome = await askUser(deviceId, input, ask, session, (allow) => {
        if (flagged || !threadId) return
        waiting = { deviceId, threadId, allow }
        timedWaiting.add(waiting)
      })
      if (waiting) timedWaiting.delete(waiting)
      if (outcome.kind !== 'answered') return outcome
      if (outcome.pick === 'decline') {
        if (turnKey !== null) declined.set(turnKey, outcome.note)
        return { kind: 'declined', note: outcome.note } as const
      }
      if (outcome.pick === 'session') grants.add(grant)
      return { kind: 'allowed' } as const
    }

  /** 撤掉全局待处理里的卡片（这台设备的，不给就是全部），调用那边当作被取消 */
  const dropPending = (deviceId?: string) => {
    for (const entry of [...pending.values()]) {
      if (deviceId === undefined || entry.view.deviceId === deviceId) {
        entry.settle({ kind: 'cancelled' })
      }
    }
  }

  const forgetGrants = (deviceId: string) => {
    scoped.clear(deviceId)
    const prefix = `${deviceId}\u0000`
    for (const key of [...grants]) if (key.startsWith(prefix)) grants.delete(key)
    for (const key of [...declined.keys()]) if (key.startsWith(prefix)) declined.delete(key)
  }

  return {
    useAccess: scoped.use,
    clearAccess: scoped.clear,
    async submitAccess(deviceId, request) {
      const link = host.accessLink?.(deviceId) ?? host.device(deviceId)?.link
      if (!link || !host.extendedAvailable?.(deviceId) || !request.valid()) return false
      const { subject } = request
      return deferred.submit(
        deviceId,
        link,
        request,
        {
          class: 'read',
          ask: {
            kind: 'machine',
            action: 'access',
            path: subject.target,
            command: null,
            cwd: null,
            copy: null,
            flagged: [],
          },
        },
        subject.details,
        JSON.stringify([deviceId, request.threadId, subject]),
        async (signal, choice, hours) => {
          if (signal.aborted || !request.valid())
            return clientToolFailure('disabled', 'Access settings changed. No access was granted.')
          scoped.grant(
            deviceId,
            request.threadId,
            subject,
            choice === 'always' ? 'always' : choice === 'timed' ? (hours ?? null) : null,
          )
          return accessApproved
        },
        { namespace: subject.namespace, always: subject.always },
      )
    },
    async call(deviceId, input, session) {
      const owner = { deviceId, threadId: input.threadId, harness: input.harness }
      let settings = host.settings(deviceId)
      const extended = host.extendedAvailable?.(deviceId) === true
      if (!settings.enabled && host.device(deviceId) && !input.signal.aborted && input.unattended) {
        // 开启确认也是等人答：无人值守时不出卡，按没开启记一笔，回给模型无人值守的说明
        addLog(deviceId, owner, {
          tool: input.tool,
          summary: summarizeCall(input.tool, input.arguments),
          result: 'disabled',
          flagged: false,
        })
        return extended
          ? clientToolFailure('disabled', MACHINE_DISABLED)
          : clientToolFailure('unattended', input.unattended)
      }
      if (!settings.enabled && host.device(deviceId) && !input.signal.aborted) {
        const key =
          input.threadId && input.turnId
            ? `${turnPrefix(deviceId, input.threadId, input.turnId)}enable`
            : null
        if (key === null || !declined.has(key)) {
          const outcome = await askUser(
            deviceId,
            input,
            {
              kind: 'machine',
              enable: { sessionId: input.threadId },
              action: 'exec',
              command: `${input.tool}: ${summarizeCall(input.tool, input.arguments)}`,
              cwd: null,
              path: null,
              copy: null,
              flagged: [],
              perCall: true,
            },
            session,
          )
          if (
            outcome.kind === 'answered' &&
            outcome.pick === 'once' &&
            !input.signal.aborted &&
            host.device(deviceId)
          ) {
            // 用户已在另一张卡或设置页开启时保留其设置，不覆盖后续选择。
            if (!host.settings(deviceId).enabled) await host.enable(deviceId)
          } else {
            if (key !== null) declined.set(key, null)
            addLog(deviceId, owner, {
              tool: input.tool,
              summary: summarizeCall(input.tool, input.arguments),
              result: 'disabled',
              flagged: false,
            })
            return clientToolFailure('disabled', MACHINE_ENABLE_DECLINED)
          }
        }
        settings = host.settings(deviceId)
      }
      if (!settings.enabled || !host.device(deviceId) || input.signal.aborted) {
        addLog(deviceId, owner, {
          tool: input.tool,
          summary: summarizeCall(input.tool, input.arguments),
          result: 'disabled',
          flagged: false,
        })
        return clientToolFailure('disabled', MACHINE_DISABLED)
      }
      const policy = policyOf(settings)
      const context: MachineCallContext = {
        owner,
        target(id) {
          if (id === 'desktop') return desktopTarget()
          if (id === 'session') return sessionTarget(deviceId)
          return null
        },
        targets: () =>
          [desktopTarget(), sessionTarget(deviceId)].filter(
            (target): target is MachineTarget => target !== null,
          ),
        policy:
          input.unattended && extended
            ? {
                ...policy,
                denied: [...new Set([...sensitivePresets(host.desktop), ...policy.denied])],
              }
            : policy,
        settings: { approval: settings.approval, access: settings.access.mode },
        approve: approver(deviceId, input, session),
        log: (note: MachineLogNote) => addLog(deviceId, owner, note),
        signal: input.signal,
        unattended: !!input.unattended && extended,
        ...(host.hashBytes ? { hashBytes: host.hashBytes } : {}),
      }
      const source = host.device(deviceId)?.link
      let submitted = false
      const revision = policyRevision(deviceId)
      if (
        input.unattended &&
        input.threadId &&
        source &&
        host.deferredAvailable?.(deviceId) &&
        /^macOS\b/i.test(host.desktop.system)
      ) {
        const threadId = input.threadId
        const check = context.approve
        context.deferred = true
        context.approve = async (request) => {
          const result = await check(request)
          if (result.kind !== 'unattended') return result
          if (request.ask.action === 'copy' && !extended) return result
          if (request.deferredUnsupported)
            return { kind: 'invalid', message: request.deferredUnsupported }
          const prepared = await request.prepare?.()
          const frozen = prepared?.fingerprint ?? request.fingerprint
          if (!frozen) return result
          const argsText = JSON.stringify(input.arguments)
          if (typeof argsText !== 'string') return result
          const args: unknown = JSON.parse(argsText)
          const policy = JSON.stringify(settings)
          const matches = () =>
            revision === policyRevision(deviceId) &&
            JSON.stringify(host.settings(deviceId)) === policy
          if (!matches()) return { kind: 'changed' }
          const details = prepared?.details ?? JSON.stringify(args, null, 2)
          if (typeof details !== 'string' || details.length > MACHINE_APPROVAL_DETAILS_MAX)
            return result
          const snapshot = JSON.stringify([input.tool, argsText, frozen, policy, revision])
          if (request.retry) {
            const subject = {
              namespace: 'litch_machine' as const,
              key: snapshot,
              target: request.ask.command ?? input.tool,
              details,
              always: false,
            }
            if (scoped.use(deviceId, threadId, subject)) return { kind: 'allowed' }
            submitted = await this.submitAccess(deviceId, {
              ...input,
              threadId,
              subject,
              valid: matches,
            })
            return submitted ? { kind: 'submitted', retry: true } : result
          }
          const accepted = await deferred.submit(
            deviceId,
            source,
            { ...input, threadId },
            request,
            details,
            snapshot,
            async (signal) => {
              if (!matches() || signal.aborted)
                return clientToolFailure(
                  'failed',
                  'The approval policy changed or the operation was stopped. Nothing was started.',
                )
              return executor.call(input.tool, args, {
                ...context,
                signal,
                deferredExecution: true,
                approve: async (current) => {
                  if (!matches() || signal.aborted) return { kind: 'changed' }
                  const checked = await current.prepare?.()
                  return matches() &&
                    !signal.aborted &&
                    (checked?.fingerprint ?? current.fingerprint) === frozen
                    ? { kind: 'allowed' }
                    : { kind: 'changed' }
                },
              })
            },
          )
          submitted = accepted
          return accepted ? { kind: 'submitted' } : result
        }
      }
      try {
        const response = await executor.call(input.tool, input.arguments, context)
        return submitted && input.detached ? { ...response, litchPendingApproval: true } : response
      } catch (error) {
        // 执行器说好了不抛错；真抛了也不能让引擎那头干等
        host.log(`litch_machine 执行器出错：${String(error)}`)
        return clientToolFailure('failed', 'The desktop failed to run this tool call.')
      }
    },

    turnEnded(deviceId, threadId, turnId) {
      const prefix = turnPrefix(deviceId, threadId, turnId)
      for (const key of [...declined.keys()]) if (key.startsWith(prefix)) declined.delete(key)
    },

    disabled(deviceId) {
      deferred.stopAll(deviceId)
      executor.stopAll(deviceId)
      dropPending(deviceId)
      forgetGrants(deviceId)
    },

    presence(deviceId, online) {
      if (!online) {
        scoped.clear(deviceId)
        deferred.stopAll(deviceId, true)
      }
      executor.ownerPresence(deviceId, online)
    },

    forget(deviceId) {
      deferred.stopAll(deviceId)
      executor.stopAll(deviceId)
      dropPending(deviceId)
      forgetGrants(deviceId)
      logs.delete(deviceId)
    },

    subscribe(sink) {
      sink.snapshot(activity())
      sinks.add(sink)
      return () => {
        sinks.delete(sink)
      }
    },

    answer(pendingId, optionId, note) {
      const entry = pending.get(pendingId)
      if (!entry) return false
      const option = entry.view.options.find((one) => one.id === optionId)
      if (!option) return false
      const pick: ToolAnswer =
        option.role === 'accept' ? 'once' : option.role === 'acceptSession' ? 'session' : 'decline'
      entry.settle({
        kind: 'answered',
        pick,
        note: option.note ? note?.trim() || null : null,
      })
      return true
    },

    answerDeferred: (deviceId, id, decision, hours, managerTree) =>
      deferred.answer(deviceId, id, decision, hours, undefined, managerTree),
    answerDeferredSigned: deferred.answerSigned,
    stopDeferred: deferred.stop,
    policyChanged(deviceId) {
      policyRevisions.set(deviceId, policyRevision(deviceId) + 1)
    },

    kill: (processId) => executor.kill(processId),

    stopAll(deviceId) {
      deferred.stopAll(deviceId)
      executor.stopAll(deviceId)
      dropPending(deviceId)
    },

    timedApprovalsChanged(deviceId) {
      for (const entry of [...timedWaiting]) {
        if (entry.deviceId !== deviceId) continue
        if (!host.timedApproval?.(deviceId, entry.threadId)) continue
        timedWaiting.delete(entry)
        host.log(`操作本机限时授权放行挂着的卡片：设备 ${deviceId}，会话 ${entry.threadId}`)
        entry.allow()
      }
    },

    logOf: (deviceId) => logList(deviceId).map((entry) => ({ ...entry })),

    clearLog(deviceId) {
      logs.set(deviceId, [])
      saveLog(deviceId, [])
    },

    dispose() {
      deferred.stopAll(undefined, true)
      unlisten()
      dropPending()
      sinks.clear()
      executor.dispose()
    },
  }
}
