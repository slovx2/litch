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
  DINGTALK_EXTENSION,
  DINGTALK_STATE,
  DINGTALK_UPDATE,
  type DingTalkConnection,
  type DingTalkSpeech,
  type DingTalkState,
  type DingTalkUpdate,
  isDingTalkUpdate,
} from '../../../protocol/src/dingtalk.mjs'
import { ProtocolError } from '../../../shared/src/protocol-contract.mjs'
import { ExternalPrivateFiles } from '../external/secrets-files.mjs'
import { SpeechPolicies } from '../feishu/speech-policy.mjs'
import type { RestrictedImAttachmentRef } from '../group-turn-queue.mjs'
import {
  checkManagerDirectAccess,
  type ImBotTarget,
  ImRoutingError,
  type RestrictedImDispatcher,
  resolveRestrictedRouteTarget,
  validateBotTarget,
} from '../im-dual-mode.mjs'
import { IM_WAKE_RATE_LIMIT, IM_WAKE_RATE_WINDOW, type ImWakeHost } from '../im-wake-policy.mjs'
import type { ManagerStore } from '../manager-store.mjs'
import type { DeviceReviews } from '../reviews.mjs'
import { DeviceError } from '../wire.mjs'
import { DingTalkApi, type DingTalkCredentials, type DingTalkFixture } from './api.mjs'
import { type DingTalkMessage, normalizeMessage } from './content.mjs'
import { DingTalkOutbox } from './outbox.mjs'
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

export interface DingTalkOptions {
  stateDirectory: string
  managers: ManagerStore
  reviews: DeviceReviews
  announce(method: string, params: unknown): void
  log?(message: string): void
  fixture?: DingTalkFixture
}

export interface DingTalkBotConfigureInput {
  botId: string
  name?: string
  appKey: string
  appSecret: string
  robotCode: string
  corpId: string
  target: ImBotTarget
  enabled?: boolean
}

export interface DingTalkBotState extends DingTalkState {
  botId: string
  name?: string
  target: ImBotTarget | null
}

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
          ? { targetKind: 'manager', managerId: config.managerId, allowOthersConfirmed: true }
          : null))
      : null
    return {
      botId,
      ...(config?.name ? { name: config.name } : {}),
      target,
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
    const { botId: _botId, name: _name, target: _target, ...legacy } = full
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
  ): Promise<DingTalkState> {
    if (!access.declared)
      throw new DeviceError('extensionRequired', `This method requires ${DINGTALK_EXTENSION}`)
    if (method === DINGTALK_STATE) {
      if (
        params !== undefined &&
        (typeof params !== 'object' ||
          params === null ||
          Array.isArray(params) ||
          Object.keys(params).length)
      )
        return dingTalkProblem('dingtalk_invalid_input')
      return this.state(access.admin)
    }
    if (method !== DINGTALK_UPDATE) throw new ProtocolError(-32601, 'Unknown DingTalk method')
    if (!access.admin)
      throw new DeviceError('deviceAdminRequired', 'This operation requires a device administrator')
    if (!isDingTalkUpdate(params)) return dingTalkProblem('dingtalk_invalid_input')
    try {
      await this.update(params)
    } catch (error) {
      if (error instanceof ProtocolError) throw error
      throw new ProtocolError(-32000, 'dingtalk_configuration_failed')
    }
    return this.state(access.admin)
  }

  /** 配置或更新一个具名钉钉机器人（支持多机器人并存与双模式目标）。 */
  async configureBot(input: DingTalkBotConfigureInput): Promise<DingTalkBotState> {
    const botId = input.botId.trim()
    if (!botId) return dingTalkProblem('dingtalk_invalid_input')
    await this.files.prepare()
    if (this.closed) return dingTalkProblem('dingtalk_device_stopping')
    const validated = this.validateTarget(input.target)
    const existing = this.store.bot(botId)
    const app = digest(input.appKey)
    const targetIdentity =
      validated.targetKind === 'manager'
        ? `manager:${validated.managerId}`
        : `restricted:${validated.defaultServiceId}`
    const identity = digest(botId, app, input.robotCode, input.corpId, targetIdentity)
    const same = existing?.scope.startsWith(`${identity}-`) === true
    const scope = same && existing ? existing.scope : `${identity}-${randomUUID()}`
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
      managerId: validated.targetKind === 'manager' ? validated.managerId : '',
      scope,
      credential,
      enabled,
      binding: validated,
    }
    try {
      this.store.saveBot(record)
    } catch (error) {
      this.removeCredential(credential)
      throw error
    }
    const runtime = this.ensureRuntime(botId)
    runtime.connectedAt = null
    this.restrictedDispatcher?.clearPendingByPrefix(`dingtalk:${botId}:`)
    if (this.started) this.activateBot(botId)
    if (existing) this.removeCredential(existing.credential)
    if (validated.targetKind === 'manager') this.managerBound(validated.managerId)
    this.changed()
    return this.botState(botId, true)
  }

  setBotEnabled(botId: string, enabled: boolean): DingTalkBotState {
    const config = this.store.bot(botId) ?? dingTalkProblem('dingtalk_not_configured')
    if (enabled !== config.enabled) {
      if (!enabled) this.setConnection(botId, 'offline')
      this.store.saveBot({ ...config, enabled })
      if (this.started) this.activateBot(botId)
      this.changed()
    }
    return this.botState(botId, true)
  }

  /** 变更机器人绑定目标：停止旧受限待发队列，不迁移上下文或重放旧消息。 */
  setBotTarget(botId: string, target: ImBotTarget): DingTalkBotState {
    const config = this.store.bot(botId) ?? dingTalkProblem('dingtalk_not_configured')
    const validated = this.validateTarget(target)
    const updated: DingTalkBotConfig = {
      ...config,
      managerId: validated.targetKind === 'manager' ? validated.managerId : '',
      binding: validated,
    }
    this.store.saveBot(updated)
    this.restrictedDispatcher?.clearPendingByPrefix(`dingtalk:${botId}:`)
    if (validated.targetKind === 'manager') this.managerBound(validated.managerId)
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
    const overrides = { ...(config.binding.groupRouteOverrides ?? {}) }
    if (serviceId === null) delete overrides[groupId]
    else overrides[groupId] = serviceId
    return this.setBotTarget(botId, {
      targetKind: 'restricted_service',
      defaultServiceId: config.binding.defaultServiceId,
      ...(Object.keys(overrides).length > 0 ? { groupRouteOverrides: overrides } : {}),
    })
  }

  upsertBotMember(
    botId: string,
    input: { userId: string; name: string; remove?: boolean },
  ): DingTalkBotState {
    const config = this.store.bot(botId) ?? dingTalkProblem('dingtalk_not_configured')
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
    })
    this.changed()
    return this.botState(botId, true)
  }

  removeBot(botId: string): void {
    const existing = this.store.bot(botId)
    if (!existing) return
    const runtime = this.runtimes.get(botId)
    if (runtime) {
      if (existing.enabled) this.setConnection(botId, 'offline')
      runtime.stream.stop()
      runtime.lifecycle.abort()
      this.runtimes.delete(botId)
    }
    this.restrictedDispatcher?.clearPendingByPrefix(`dingtalk:${botId}:`)
    this.store.removeBot(botId)
    this.removeCredential(existing.credential)
    this.changed()
  }

  private validateTarget(target: ImBotTarget): ImBotTarget {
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
  private async update(input: DingTalkUpdate): Promise<void> {
    if (input.action === 'configure') {
      const { appKey, appSecret, robotCode, managerId, corpId } = input
      await this.files.prepare()
      if (this.closed) return dingTalkProblem('dingtalk_device_stopping')
      const manager = this.store.managers.manager(managerId)
      if (!manager || manager.status === 'ended')
        return dingTalkProblem('dingtalk_manager_unavailable')
      const config = this.store.bot(DEFAULT_DINGTALK_BOT_ID)
      const app = digest(appKey)
      const identity = digest(app, robotCode, corpId, managerId)
      // 只有本次应用身份没变时才保留成员和群授权；改回旧身份也须重新批准。
      const same = config?.scope.startsWith(`${identity}-`) === true
      const scope = same && config ? config.scope : `${identity}-${randomUUID()}`
      const credential = `credentials-${randomUUID()}`
      this.files.write(credential, JSON.stringify({ appKey, appSecret, robotCode }))
      if (config?.enabled) this.setConnection(DEFAULT_DINGTALK_BOT_ID, 'offline')
      try {
        this.store.saveBot({
          botId: DEFAULT_DINGTALK_BOT_ID,
          app,
          corpId,
          managerId,
          scope,
          credential,
          enabled: true,
        })
      } catch (error) {
        this.removeCredential(credential)
        throw error
      }
      const runtime = this.ensureRuntime(DEFAULT_DINGTALK_BOT_ID)
      runtime.connectedAt = null
      if (this.started) this.activateBot(DEFAULT_DINGTALK_BOT_ID)
      if (config) this.removeCredential(config.credential)
      this.managerBound(managerId)
      this.changed()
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
      config.binding?.targetKind === 'restricted_service' ||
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
    if (!message) return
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
      if (!access.allowed) {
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
      recheckRoute: () => {
        const latest = this.store.bot(config.botId)
        if (!latest?.enabled || latest.binding?.targetKind !== 'restricted_service') {
          return {
            ok: false,
            code: 'IM_TARGET_INVALID',
            reason: 'DingTalk bot is disabled or no longer bound to a restricted service.',
          }
        }
        const admittedNow = message.group
          ? this.store.group(latest.scope, message.conversation) !== null
          : false
        const rechecked = resolveRestrictedRouteTarget(
          latest.binding,
          message.group ? 'group' : 'p2p',
          message.conversation,
          admittedNow,
          isManagerId,
        )
        if (!rechecked.ok) return rechecked
        if (rechecked.serviceId !== route.serviceId) {
          return {
            ok: false,
            code: 'IM_TARGET_INVALID',
            reason: `Group route changed from "${route.serviceId}" to "${rechecked.serviceId}"; old queued message aborted.`,
          }
        }
        return { ok: true }
      },
      reply: async (text) => {
        const api = this.botApi(config.botId)
        if (!api) throw new Error('DingTalk bot connection is unavailable.')
        const signal = this.botSignal(config.botId)
        const result = await api.send(
          message,
          { body: text, title: 'Reply', mention: false, format: 'text' },
          signal,
          () => !signal.aborted && this.store.bot(config.botId)?.enabled === true,
        )
        return { status: 'sent', ...(result.receipt ? { receipt: result.receipt } : {}) }
      },
      downloadAttachment: async (att, signal) => {
        const api = this.botApi(config.botId)
        const match = rawAttachments[att.index - 1]
        if (!api || !match) throw new Error('Attachment is unavailable.')
        const combined = AbortSignal.any([signal, this.botSignal(config.botId)])
        const bytes = await api.attachment(match.code, combined, () => !combined.aborted)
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
