// 钉钉多机器人与双模式服务：
// - 支持同设备并存多份机器人配置（dt_bots），每个机器人独立维护 Stream 长连接、凭据、去重与连接状态；
// - 连接生命周期与单一 managerId 解耦，支持两类绑定目标：
//   1. targetKind='manager'（私人助手直连，保留向后兼容，且支持 allowOthersConfirmed 风险确认闸）；
//   2. targetKind='restricted_service'（受限服务独立分发，绕开 DingTalkWake 攒批，支持按群覆盖分派）。

import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  DINGTALK_CHANGED,
  type DingTalkBotConfigureInput,
  type DingTalkBotState,
  type DingTalkConnection,
  type DingTalkRouteInput,
  type DingTalkSpeech,
  type DingTalkState,
  type DingTalkUpdate,
} from '../../../protocol/src/dingtalk.mjs'
import { ProtocolError } from '../../../shared/src/protocol-contract.mjs'
import { ExternalPrivateFiles } from '../external/secrets-files.mjs'
import { SpeechPolicies } from '../feishu/speech-policy.mjs'
import type { RestrictedImAttachmentRef } from '../group-turn-queue.mjs'
import {
  checkManagerDirectAccess,
  type ImBotTarget,
  type ImRestrictedServiceTarget,
  ImRoutingError,
  type RestrictedImDispatcher,
  resolveRestrictedRouteTarget,
  validateBotTarget,
} from '../im-dual-mode.mjs'
import { IM_WAKE_RATE_LIMIT, IM_WAKE_RATE_WINDOW, type ImWakeHost } from '../im-wake-policy.mjs'
import type { ManagerStore } from '../manager-store.mjs'
import type { DeviceReviews } from '../reviews.mjs'
import { DingTalkApi, type DingTalkCredentials, type DingTalkFixture } from './api.mjs'
import { type DingTalkMessage, normalizeMessage } from './content.mjs'
import { DingTalkOutbox } from './outbox.mjs'
import { DingTalkProbes } from './probes.mjs'
import { dingTalkRpc } from './rpc.mjs'
import { DingTalkServices } from './services.mjs'
import {
  DEFAULT_DINGTALK_BOT_ID,
  type DingTalkBotConfig,
  DingTalkStore,
  type RequestRecord,
} from './store.mjs'
import { DingTalkStream } from './stream.mjs'
import { DingTalkWake } from './wake.mjs'

export const DINGTALK_PROVIDER = 'dingtalk'
const digest = (...parts: string[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export const requestLabel = (seq: number) => `DT-${seq}`
export const dingTalkProblem = (code: string): never => {
  throw new ProtocolError(-32602, code)
}

function groupRoute(
  target: ImRestrictedServiceTarget,
  groupId: string,
  serviceId: string | null,
): ImRestrictedServiceTarget {
  const overrides = { ...target.groupRouteOverrides }
  if (serviceId === null) delete overrides[groupId]
  else Object.defineProperty(overrides, groupId, { value: serviceId, enumerable: true })
  return {
    targetKind: 'restricted_service',
    defaultServiceId: target.defaultServiceId,
    ...(Object.keys(overrides).length ? { groupRouteOverrides: overrides } : {}),
  }
}

export interface DingTalkOptions {
  stateDirectory: string
  managers: ManagerStore
  reviews: DeviceReviews
  announce(method: string, params: unknown): void
  log?(message: string): void
  fixture?: DingTalkFixture
}

export type {
  DingTalkBotConfigureInput,
  DingTalkBotState,
} from '../../../protocol/src/dingtalk.mjs'

interface BotRuntime {
  readonly botId: string
  readonly stream: DingTalkStream
  api: DingTalkApi | null
  connection: DingTalkConnection
  lastCheckpoint: number
  connectedAt: number | null
  lifecycle: AbortController
}

export class DeviceDingTalkService {
  readonly store: DingTalkStore
  readonly services: DingTalkServices
  readonly probes: DingTalkProbes
  readonly files: ExternalPrivateFiles
  readonly speech: SpeechPolicies
  readonly outbox: DingTalkOutbox
  readonly wake: DingTalkWake
  private readonly runtimes = new Map<string, BotRuntime>()
  private timer?: NodeJS.Timeout
  private lifecycle = new AbortController()
  private started = false
  private closed = false
  host: ImWakeHost | null = null
  attachedLine: (managerId: string, threadId: string) => boolean = () => false
  managerBound: (id: string) => void = () => {}
  /** 受限服务独立分发器；设备进程初始化时注入。 */
  restrictedDispatcher: RestrictedImDispatcher | null = null
  /** 受限来信未办理（如目标服务不可达）时的可选回调。 */
  onRestrictedUnhandled:
    | ((info: {
        botId: string
        conversationId: string
        messageId: string
        serviceId: string
        code: string
        reason: string
      }) => Promise<void> | void)
    | null = null
  /** 直连私人助手未确认对外开放时拦截非本人来信的观测回调。 */
  onManagerOthersBlocked:
    | ((info: { botId: string; conversationId: string; senderId: string; group: boolean }) => void)
    | null = null

  get api(): DingTalkApi | null {
    const primary = this.store.config()
    return primary ? this.botApi(primary.botId) : null
  }
  get stopped(): boolean {
    return this.closed
  }
  get signal(): AbortSignal {
    return this.lifecycle.signal
  }
  get now(): number {
    return this.options.fixture?.now?.() ?? Date.now()
  }
  get seconds(): number {
    return Math.floor(this.now / 1000)
  }
  get reviews(): DeviceReviews {
    return this.options.reviews
  }

  private readonly options: DingTalkOptions
  constructor(options: DingTalkOptions) {
    this.options = options
    this.store = new DingTalkStore(options.managers)
    this.services = new DingTalkServices(this.store)
    this.probes = new DingTalkProbes(this)
    this.files = new ExternalPrivateFiles(join(options.stateDirectory, 'dingtalk-private'))
    this.speech = new SpeechPolicies(options.managers)
    this.wake = new DingTalkWake(this, options.fixture?.batchSeconds)
    this.outbox = new DingTalkOutbox(this)
  }

  start(): void {
    if (this.started || this.closed) return
    this.started = true
    this.store.recover()
    for (const bot of this.store.bots()) this.activateBot(bot.botId)
    this.timer = setInterval(() => {
      try {
        this.wake.tick()
        this.outbox.tick()
        this.reviews.expire()
        for (const bot of this.store.bots()) {
          const runtime = this.runtimes.get(bot.botId)
          if (
            bot.enabled &&
            runtime?.connection === 'online' &&
            this.now - runtime.lastCheckpoint >= 30_000
          ) {
            runtime.lastCheckpoint = this.now
            this.store.db
              .prepare('UPDATE dt_coverage SET checked=? WHERE scope=? AND online=1')
              .run(runtime.lastCheckpoint, bot.scope)
          }
        }
      } catch {
        this.options.log?.('dingtalk.tick.failed')
      }
    }, this.options.fixture?.tickMs ?? 2000).unref()
  }

  close(): void {
    if (this.closed) return
    for (const botId of [...this.runtimes.keys()]) this.setConnection(botId, 'offline')
    this.closed = true
    for (const runtime of this.runtimes.values()) {
      runtime.stream.stop()
      runtime.lifecycle.abort()
    }
    this.runtimes.clear()
    this.lifecycle.abort()
    if (this.timer) clearInterval(this.timer)
  }

  botApi(botId?: string): DingTalkApi | null {
    const id = botId ?? this.store.config()?.botId
    return id ? (this.runtimes.get(id)?.api ?? null) : null
  }

  apiForScope(scope: string): DingTalkApi | null {
    const bot = this.store.botByScope(scope)
    return bot ? this.botApi(bot.botId) : null
  }

  botSignal(botId?: string): AbortSignal {
    const id = botId ?? this.store.config()?.botId
    return (id ? this.runtimes.get(id)?.lifecycle.signal : undefined) ?? this.lifecycle.signal
  }

  private ensureRuntime(botId: string): BotRuntime {
    let runtime = this.runtimes.get(botId)
    if (!runtime) {
      runtime = {
        botId,
        stream: new DingTalkStream(
          (state) => this.setConnection(botId, state),
          (message) => this.ingest(message, botId),
          this.options.fixture,
        ),
        api: null,
        connection: 'disabled',
        lastCheckpoint: 0,
        connectedAt: null,
        lifecycle: new AbortController(),
      }
      this.runtimes.set(botId, runtime)
    }
    return runtime
  }

  private activateBot(botId: string): void {
    const runtime = this.ensureRuntime(botId)
    runtime.stream.stop()
    runtime.lifecycle.abort()
    runtime.lifecycle = new AbortController()
    runtime.api = null
    const config = this.store.bot(botId)
    if (!config?.enabled) {
      this.setConnection(botId, 'disabled')
      return
    }
    const signal = runtime.lifecycle.signal
    this.setConnection(botId, 'connecting')
    void this.files
      .prepare()
      .then(() => {
        if (signal.aborted || this.closed) return
        const raw = this.files.read(config.credential)
        if (!raw) throw new Error()
        runtime.api = new DingTalkApi(JSON.parse(raw) as DingTalkCredentials, this.options.fixture)
        runtime.stream.start(runtime.api)
      })
      .catch(() => {
        if (!signal.aborted && !this.closed) this.setConnection(botId, 'authentication')
      })
  }

  changed(): void {
    this.options.announce(DINGTALK_CHANGED, {})
  }

  private setConnection(botId: string, state: DingTalkConnection): void {
    if (this.closed) return
    const runtime = this.ensureRuntime(botId)
    const config = this.store.bot(botId)
    if (config?.enabled && state !== 'disabled') {
      const db = this.store.db
      try {
        this.store.managers.transaction(() => {
          const now = this.now
          if (state === 'online') {
            runtime.connectedAt = runtime.lastCheckpoint = now
            db.prepare('INSERT OR REPLACE INTO dt_coverage VALUES(?,?,1)').run(config.scope, now)
            db.prepare('UPDATE dt_gaps SET ended=? WHERE scope=? AND ended IS NULL').run(
              now,
              config.scope,
            )
            db.prepare(
              'DELETE FROM dt_gaps WHERE scope=? AND seq NOT IN (SELECT seq FROM dt_gaps WHERE scope=? ORDER BY seq DESC LIMIT 50)',
            ).run(config.scope, config.scope)
          } else {
            const previous = db
              .prepare('SELECT checked,online FROM dt_coverage WHERE scope=?')
              .get(config.scope)
            // 非正常退出后只知道上一次检查还在线，从这个时间估算缺口。
            const start =
              previous?.online === 1 && runtime.connection !== 'online'
                ? Number(previous.checked)
                : now
            db.prepare(
              'INSERT INTO dt_gaps(scope,started) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM dt_gaps WHERE scope=? AND ended IS NULL)',
            ).run(config.scope, start, config.scope)
            db.prepare('INSERT OR REPLACE INTO dt_coverage VALUES(?,?,0)').run(config.scope, now)
          }
        })
      } catch {
        this.options.log?.('dingtalk.coverage.failed')
      }
    }
    if (state !== 'online') runtime.connectedAt = null
    if (state !== runtime.connection) {
      runtime.connection = state
      this.changed()
    }
  }

  hasApp(managerId: string): boolean {
    return this.store.botForManager(managerId) !== null
  }

  unattended(managerId: string): boolean {
    const config = this.store.botForManager(managerId)
    return (
      config?.enabled === true &&
      Number(
        this.store.db
          .prepare('SELECT count(*) AS n FROM dt_members WHERE scope=?')
          .get(config.scope)?.n,
      ) > 0
    )
  }

  private buildBotState(
    config: DingTalkBotConfig | null,
    botId: string,
    admin: boolean,
  ): DingTalkBotState {
    const runtime = this.runtimes.get(botId)
    const scope = config?.scope ?? ''
    const managers = this.store.managers.managers().filter((m) => m.status !== 'ended')
    const target: ImBotTarget | null = config
      ? (config.binding ??
        (config.managerId
          ? { targetKind: 'manager', managerId: config.managerId, allowOthersConfirmed: false }
          : null))
      : null
    return {
      botId,
      revision: this.store.revision(botId),
      ...(config?.name ? { name: config.name } : {}),
      target: admin ? target : null,
      admin,
      configured: config !== null,
      enabled: config?.enabled ?? false,
      corpId: config?.corpId ?? '',
      managerId: config?.managerId ?? '',
      managers: managers.map(({ id, name }) => ({ id, name })),
      members: this.store.members(scope).map(({ userId, name }) => ({ userId, name })),
      groups: this.store.groups(scope).map(({ id, name, mode }) => ({ id, name, mode })),
      connection: runtime?.connection ?? 'disabled',
      connectedAt: runtime?.connectedAt ?? null,
      gaps: this.store.db
        .prepare('SELECT started,ended FROM dt_gaps WHERE scope=? ORDER BY seq DESC LIMIT 10')
        .all(scope)
        .map(({ started, ended }) => ({
          from: Number(started),
          to: ended === null ? null : Number(ended),
        })),
      limited:
        !!config &&
        this.rateLimited(config.app) &&
        !!this.store.db
          .prepare("SELECT 1 FROM dt_inbox WHERE scope=? AND state='queued' LIMIT 1")
          .get(scope),
      pendingChecks: Number(
        this.store.db
          .prepare("SELECT count(*) AS n FROM dt_outbox WHERE scope=? AND status='check'")
          .get(scope)?.n,
      ),
    }
  }

  /** 向后兼容单机器人视图：返回默认（或首个）机器人状态。 */
  state(admin: boolean): DingTalkState {
    const config = this.store.config()
    const full = this.buildBotState(config, config?.botId ?? DEFAULT_DINGTALK_BOT_ID, admin)
    const { botId: _botId, name: _name, target: _target, revision: _revision, ...legacy } = full
    return legacy
  }

  botState(botId: string, admin: boolean): DingTalkBotState {
    return this.buildBotState(this.store.bot(botId), botId, admin)
  }

  botsState(admin: boolean): DingTalkBotState[] {
    return this.store.bots().map((bot) => this.buildBotState(bot, bot.botId, admin))
  }

  rateLimited(app: string): boolean {
    return (
      Number(
        this.store.db
          .prepare('SELECT count(*) AS n FROM dt_deliveries WHERE app=? AND at>?')
          .get(app, this.seconds - IM_WAKE_RATE_WINDOW)?.n,
      ) >= IM_WAKE_RATE_LIMIT
    )
  }

  async call(
    method: string,
    params: unknown,
    access: { declared: boolean; admin: boolean },
  ): Promise<unknown> {
    return dingTalkRpc(this, method, params, access)
  }

  checkRevision(botId: string, expectedRevision: number): void {
    if (!this.store.bot(botId)) dingTalkProblem('dingtalk_not_configured')
    if (this.store.revision(botId) !== expectedRevision)
      dingTalkProblem('dingtalk_revision_conflict')
  }

  /** 宿主可直接绑定进程内注册的服务；公开 RPC 仅接受所属机器人的持久化服务。 */
  async configureBot(
    input: DingTalkBotConfigureInput,
    source: 'host' | 'rpc' | 'legacy' = 'host',
    legacyManager?: string,
  ): Promise<DingTalkBotState> {
    const botId = input.botId.trim()
    if (!botId) return dingTalkProblem('dingtalk_invalid_input')
    await this.files.prepare()
    if (this.closed) return dingTalkProblem('dingtalk_device_stopping')
    // 所有异步准备完成后才核对版本；直到落库之间不让出执行权。
    const existing = this.store.bot(botId)
    if (source === 'rpc') {
      if (input.expectedRevision !== undefined) this.checkRevision(botId, input.expectedRevision)
      else if (existing) return dingTalkProblem('dingtalk_revision_conflict')
      if (input.target?.targetKind === 'restricted_service')
        this.services.get(botId, input.target.defaultServiceId)
    }
    const validated = input.target === null ? null : this.validateTarget(input.target)
    const managerId =
      validated?.targetKind === 'manager' ? validated.managerId : (legacyManager ?? '')
    if (managerId) this.checkManager(botId, managerId)
    const app = digest(input.appKey)
    const identity = digest(app, input.robotCode, input.corpId)
    if (this.store.bots().some((b) => b.botId !== botId && b.app === app))
      return dingTalkProblem('dingtalk_app_taken')
    const same = existing?.identity === identity
    if (existing && !same && this.services.list(botId).length)
      return dingTalkProblem('dingtalk_service_in_use')
    const scope =
      same && existing && existing.managerId === managerId ? existing.scope : randomUUID()
    const credential = `credentials-${randomUUID()}`
    this.files.write(
      credential,
      JSON.stringify({
        appKey: input.appKey,
        appSecret: input.appSecret,
        robotCode: input.robotCode,
      }),
    )
    if (existing?.enabled) this.setConnection(botId, 'offline')
    const enabled = input.enabled !== false
    const record: DingTalkBotConfig = {
      botId,
      ...(input.name?.trim() ? { name: input.name.trim() } : {}),
      app,
      corpId: input.corpId,
      managerId,
      identity,
      scope,
      credential,
      enabled,
      ...(validated ? { binding: validated } : {}),
    }
    try {
      this.store.managers.transaction(() => {
        this.store.saveBot(record)
        if (existing && existing.scope !== scope) {
          if (same) this.migrateBotScope(existing.scope, scope)
          else this.speech.removePrefix(DINGTALK_PROVIDER, `${existing.scope}/`)
        }
      })
    } catch (error) {
      this.removeCredential(credential)
      throw error
    }
    const runtime = this.ensureRuntime(botId)
    runtime.connectedAt = null
    this.restrictedDispatcher?.clearPendingByPrefix(`dingtalk:${botId}:`)
    if (this.started) this.activateBot(botId)
    if (existing) this.removeCredential(existing.credential)
    if (validated?.targetKind === 'manager') this.managerBound(validated.managerId)
    this.changed()
    return this.botState(botId, true)
  }

  setBotEnabled(botId: string, enabled: boolean): DingTalkBotState {
    const config = this.store.bot(botId) ?? dingTalkProblem('dingtalk_not_configured')
    if (enabled !== config.enabled) {
      if (!enabled) {
        this.setConnection(botId, 'offline')
        this.restrictedDispatcher?.clearPendingByPrefix(`dingtalk:${botId}:`)
      }
      this.store.saveBot({ ...config, enabled })
      if (this.started) this.activateBot(botId)
      if (enabled && config.binding?.targetKind === 'manager')
        this.managerBound(config.binding.managerId)
      this.changed()
    }
    return this.botState(botId, true)
  }

  /** 同身份机器人切换目标换 scope 时，保留已登记成员、准入群、发言策略和在线覆盖记录；旧请求、工作线授权与待发回复留原 scope 隔离。 */
  private migrateBotScope(oldScope: string, newScope: string): void {
    if (!oldScope || oldScope === newScope) return
    const db = this.store.db
    for (const member of this.store.members(oldScope)) {
      db.prepare('INSERT OR REPLACE INTO dt_members VALUES(?,?,?)').run(
        newScope,
        member.userId,
        JSON.stringify({
          userId: member.userId,
          name: member.name,
          grant: randomUUID(),
        }),
      )
    }
    db.prepare('DELETE FROM dt_members WHERE scope=?').run(oldScope)
    for (const group of this.store.groups(oldScope)) {
      const existingSpeech = this.speech.get(DINGTALK_PROVIDER, `${oldScope}/${group.id}`)
      db.prepare('INSERT OR REPLACE INTO dt_groups VALUES(?,?,?)').run(
        newScope,
        group.id,
        JSON.stringify({
          id: group.id,
          name: group.name,
          mode: group.mode,
          grant: randomUUID(),
        }),
      )
      this.speech.set(DINGTALK_PROVIDER, `${newScope}/${group.id}`, {
        mode: existingSpeech?.mode ?? group.mode,
        updatedAt: existingSpeech?.updatedAt ?? this.seconds,
      })
    }
    db.prepare('DELETE FROM dt_groups WHERE scope=?').run(oldScope)
    this.speech.removePrefix(DINGTALK_PROVIDER, `${oldScope}/`)
    db.prepare('UPDATE dt_coverage SET scope=? WHERE scope=?').run(newScope, oldScope)
    db.prepare('UPDATE dt_gaps SET scope=? WHERE scope=?').run(newScope, oldScope)
  }

  /** 变更机器人绑定目标：停止旧受限待发队列，不迁移上下文或重放旧消息。 */
  setBotTarget(botId: string, target: ImBotTarget | DingTalkRouteInput): DingTalkBotState {
    const config = this.store.bot(botId) ?? dingTalkProblem('dingtalk_not_configured')
    const validated = target === null ? null : this.validateTarget(target)
    const managerId = validated?.targetKind === 'manager' ? validated.managerId : ''
    if (managerId) this.checkManager(botId, managerId)
    const updated: DingTalkBotConfig = { ...config, managerId }
    if (validated) updated.binding = validated
    else delete updated.binding
    const oldScope = config.scope
    // 经理变更时隔离旧请求、工作线授权和待发回复，同时保留同机器人已登记成员与准入群。
    if (config.managerId !== managerId) updated.scope = randomUUID()
    this.store.managers.transaction(() => {
      this.store.saveBot(updated)
      if (updated.scope !== oldScope) this.migrateBotScope(oldScope, updated.scope)
    })
    this.restrictedDispatcher?.clearPendingByPrefix(`dingtalk:${botId}:`)
    if (validated?.targetKind === 'manager') this.managerBound(validated.managerId)
    this.changed()
    return this.botState(botId, true)
  }

  /** 为受限服务模式的已准入群设置或清除按群覆盖分派（严禁混入私人经理）。 */
  setBotGroupRouteOverride(
    botId: string,
    groupId: string,
    serviceId: string | null,
  ): DingTalkBotState {
    const config = this.store.bot(botId) ?? dingTalkProblem('dingtalk_not_configured')
    if (config.binding?.targetKind !== 'restricted_service')
      return dingTalkProblem('dingtalk_not_restricted_service')
    if (!this.store.group(config.scope, groupId))
      return dingTalkProblem('dingtalk_group_not_admitted')
    // 单群改派不清空同机器人其他群或私聊的队列；出队时复核实际分派。
    const binding = this.validateTarget(groupRoute(config.binding, groupId, serviceId))
    this.store.saveBot({ ...config, binding })
    this.changed()
    return this.botState(botId, true)
  }

  upsertBotMember(
    botId: string,
    input: { userId: string; name: string; remove?: boolean },
  ): DingTalkBotState {
    const config = this.store.bot(botId) ?? dingTalkProblem('dingtalk_not_configured')
    this.store.managers.transaction(() => {
      if (input.remove) {
        this.store.db
          .prepare('DELETE FROM dt_members WHERE scope=? AND id=?')
          .run(config.scope, input.userId)
      } else {
        const member = this.store.member(config.scope, input.userId)
        this.store.db.prepare('INSERT OR REPLACE INTO dt_members VALUES(?,?,?)').run(
          config.scope,
          input.userId,
          JSON.stringify({
            userId: input.userId,
            name: input.name.trim(),
            grant: member?.grant ?? randomUUID(),
          }),
        )
      }
      this.store.advance('bot', botId)
    })
    this.changed()
    return this.botState(botId, true)
  }

  upsertBotGroup(
    botId: string,
    input: { id: string; name: string; mode: DingTalkSpeech; remove?: boolean },
  ): DingTalkBotState {
    const config = this.store.bot(botId) ?? dingTalkProblem('dingtalk_not_configured')
    const speechScope = `${config.scope}/${input.id}`
    this.store.managers.transaction(() => {
      if (input.remove) {
        this.store.db
          .prepare('DELETE FROM dt_groups WHERE scope=? AND id=?')
          .run(config.scope, input.id)
        this.speech.remove(DINGTALK_PROVIDER, speechScope)
        const target = config.binding
        if (
          target?.targetKind === 'restricted_service' &&
          Object.hasOwn(target.groupRouteOverrides ?? {}, input.id)
        ) {
          this.store.saveBot({ ...config, binding: groupRoute(target, input.id, null) })
          return
        }
      } else {
        const group = this.store.group(config.scope, input.id)
        if (!group && this.store.groups(config.scope).length >= 10)
          return dingTalkProblem('dingtalk_group_limit')
        this.store.db.prepare('INSERT OR REPLACE INTO dt_groups VALUES(?,?,?)').run(
          config.scope,
          input.id,
          JSON.stringify({
            id: input.id,
            name: input.name.trim(),
            mode: input.mode,
            grant: group?.grant ?? randomUUID(),
          }),
        )
        this.speech.set(DINGTALK_PROVIDER, speechScope, {
          mode: input.mode,
          updatedAt: this.seconds,
        })
      }
      this.store.advance('bot', botId)
    })
    this.changed()
    return this.botState(botId, true)
  }

  removeBot(botId: string): void {
    const existing = this.store.bot(botId)
    if (!existing) return
    if (this.services.list(botId).length) dingTalkProblem('dingtalk_service_in_use')
    const runtime = this.runtimes.get(botId)
    if (runtime) {
      if (existing.enabled) this.setConnection(botId, 'offline')
      runtime.stream.stop()
      runtime.lifecycle.abort()
      this.runtimes.delete(botId)
    }
    this.restrictedDispatcher?.clearPendingByPrefix(`dingtalk:${botId}:`)
    this.store.managers.transaction(() => {
      this.store.removeBot(botId)
      this.speech.removePrefix(DINGTALK_PROVIDER, `${existing.scope}/`)
    })
    this.removeCredential(existing.credential)
    this.changed()
  }

  private checkManager(botId: string, id: string): void {
    const manager = this.store.managers.manager(id)
    if (!manager || manager.status === 'ended') dingTalkProblem('dingtalk_manager_unavailable')
    if (this.store.bots().some((bot) => bot.botId !== botId && bot.managerId === id))
      dingTalkProblem('dingtalk_manager_taken')
  }

  private validateTarget(target: ImBotTarget | DingTalkRouteInput): ImBotTarget {
    if (target?.targetKind === 'manager' && !target.ownerPrincipalId)
      return dingTalkProblem('dingtalk_owner_required')
    try {
      return validateBotTarget(target, {
        managerExists: (id) => {
          const manager = this.store.managers.manager(id)
          return Boolean(manager && manager.status !== 'ended')
        },
        isManagerId: (id) => this.store.managers.manager(id) !== null,
      })
    } catch (error) {
      if (error instanceof ImRoutingError) return dingTalkProblem(error.code)
      throw error
    }
  }

  /** 向后兼容旧版单机器人更新 RPC（操作 default 机器人）。 */
  async update(input: DingTalkUpdate): Promise<void> {
    if (input.action === 'configure') {
      const { managerId, ownerPrincipalId, allowOthersConfirmed = false } = input
      await this.configureBot(
        {
          ...input,
          botId: DEFAULT_DINGTALK_BOT_ID,
          target: ownerPrincipalId
            ? { targetKind: 'manager', managerId, ownerPrincipalId, allowOthersConfirmed }
            : null,
        },
        'legacy',
        managerId,
      )
    } else if (input.action === 'enable') {
      this.setBotEnabled(DEFAULT_DINGTALK_BOT_ID, input.enabled)
    } else if (input.action === 'member') {
      this.upsertBotMember(DEFAULT_DINGTALK_BOT_ID, input)
    } else {
      this.upsertBotGroup(DEFAULT_DINGTALK_BOT_ID, input)
    }
  }

  private removeCredential(key: string): void {
    try {
      this.files.remove(key)
    } catch {
      this.options.log?.('dingtalk.credentials.cleanupFailed')
    }
  }

  allowed(record: RequestRecord): boolean {
    const config = this.store.botByScope(record.scope)
    if (
      !config?.enabled ||
      config.scope !== record.scope ||
      config.binding?.targetKind !== 'manager' ||
      !config.binding.ownerPrincipalId ||
      !checkManagerDirectAccess(
        config.binding,
        record.message.userId,
        record.message.group ? 'group' : 'p2p',
      ).allowed ||
      this.store.managers.manager(config.managerId)?.status !== 'active'
    )
      return false
    const message = record.message
    return (
      this.store.member(record.scope, message.userId)?.grant === record.memberGrant &&
      (!message.group ||
        (!!record.groupGrant &&
          this.store.group(record.scope, message.conversation)?.grant === record.groupGrant))
    )
  }

  ingest(raw: unknown, botId = DEFAULT_DINGTALK_BOT_ID): void {
    const config = this.store.bot(botId)
    const api = this.botApi(botId)
    if (this.closed || !config?.enabled || !api) return
    const message = normalizeMessage(raw, config.corpId, api.credentials.robotCode)
    if (!message || this.probes.received(config.scope, message)) return
    if (!config.binding) return
    if (config.binding?.targetKind === 'restricted_service') {
      this.ingestRestricted(config, message)
      return
    }
    if (config.binding?.targetKind === 'manager') {
      const access = checkManagerDirectAccess(
        config.binding,
        message.userId,
        message.group ? 'group' : 'p2p',
      )
      if (!config.binding.ownerPrincipalId || !access.allowed) {
        this.onManagerOthersBlocked?.({
          botId: config.botId,
          conversationId: message.conversation,
          senderId: message.userId,
          group: message.group,
        })
        return
      }
    }
    const member = this.store.member(config.scope, message.userId)
    const group = message.group ? this.store.group(config.scope, message.conversation) : null
    if (!member || (message.group && !group)) return
    // ACK 之前由 SQLite 同步提交。群和个人都必须在本设备获得明确授权。
    if (
      this.store.insert(config, message, member, group, this.seconds) &&
      this.rateLimited(config.app)
    )
      this.changed()
  }

  private ingestRestricted(config: DingTalkBotConfig, message: DingTalkMessage): void {
    const binding = config.binding
    if (!binding || binding.targetKind !== 'restricted_service') return
    const group = message.group ? this.store.group(config.scope, message.conversation) : null
    const isManagerId = (id: string) => this.store.managers.manager(id) !== null
    const route = resolveRestrictedRouteTarget(
      binding,
      message.group ? 'group' : 'p2p',
      message.conversation,
      group !== null,
      isManagerId,
    )
    if (!route.ok) return
    const member = this.store.member(config.scope, message.userId)
    // 受限服务消息按 (app, corp, message) 同步落盘去重，状态标为 restricted_dispatched，
    // 绝不进入 DingTalkWake 的 MAX_BATCH 跨人攒批队列。
    if (!this.store.insert(config, message, member, group, this.seconds, 'restricted_dispatched'))
      return
    const dispatcher = this.restrictedDispatcher
    if (!dispatcher) return
    const rawAttachments = [...message.attachments, ...(message.quote?.attachments ?? [])]
    const attachments: RestrictedImAttachmentRef[] = rawAttachments.map((att, idx) => ({
      index: idx + 1,
      name: att.name,
      kind: att.kind,
      ...(typeof att.size === 'number' ? { size: att.size } : {}),
      downloadCode: att.code,
    }))
    const service = dispatcher.getService(route.serviceId)
    const lifetime = this.botSignal(config.botId)
    const current = () => {
      const latest = this.store.bot(config.botId)
      if (
        lifetime.aborted ||
        !latest?.enabled ||
        latest.scope !== config.scope ||
        latest.binding?.targetKind !== 'restricted_service' ||
        dispatcher.getService(route.serviceId) !== service
      )
        return false
      if (group && this.store.group(latest.scope, message.conversation)?.grant !== group.grant)
        return false
      const result = resolveRestrictedRouteTarget(
        latest.binding,
        message.group ? 'group' : 'p2p',
        message.conversation,
        !!group,
        isManagerId,
      )
      return result.ok && result.serviceId === route.serviceId
    }
    dispatcher.dispatch({
      platform: 'dingtalk',
      botId: config.botId,
      serviceId: route.serviceId,
      chatKind: message.group ? 'group' : 'p2p',
      chatId: message.conversation,
      messageId: message.id,
      senderId: message.userId,
      corpId: message.corpId,
      staffId: message.staffId,
      ...(message.unionId ? { unionId: message.unionId } : {}),
      ...(member?.name ? { senderName: member.name } : {}),
      text: message.text,
      ...(message.quote
        ? {
            quote: {
              ...(message.quote.id ? { messageId: message.quote.id } : {}),
              text: message.quote.text,
            },
          }
        : {}),
      ...(attachments.length ? { attachments } : {}),
      receivedAt: this.now,
      recheckRoute: () =>
        current()
          ? { ok: true }
          : { ok: false, code: 'IM_TARGET_INVALID', reason: 'DingTalk service or route changed.' },
      reply: async (text) => {
        const api = this.botApi(config.botId)
        if (!api) throw new Error('DingTalk bot connection is unavailable.')
        const signal = this.botSignal(config.botId)
        const result = await api.send(
          message,
          { body: text, title: 'Reply', mention: false, format: 'text' },
          signal,
          () => !signal.aborted && current(),
        )
        return { status: 'sent', ...(result.receipt ? { receipt: result.receipt } : {}) }
      },
      downloadAttachment: async (att, signal) => {
        const api = this.botApi(config.botId)
        const match = rawAttachments[att.index - 1]
        if (!api || !match || !current()) throw new Error('Attachment is unavailable.')
        const combined = AbortSignal.any([signal, this.botSignal(config.botId)])
        const bytes = await api.attachment(
          match.code,
          combined,
          () => !combined.aborted && current(),
        )
        const path = this.files.path(`download-${randomUUID()}`)
        await writeFile(path, bytes, { mode: 0o600, flag: 'wx', signal: combined })
        return { path, bytes: bytes.length, name: match.name }
      },
      onUnhandled: async (failure) => {
        await this.onRestrictedUnhandled?.({
          botId: config.botId,
          conversationId: message.conversation,
          messageId: message.id,
          serviceId: route.serviceId,
          code: failure.code,
          reason: failure.reason,
        })
      },
    })
  }
}
