import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  DINGTALK_CHANGED,
  DINGTALK_EXTENSION,
  DINGTALK_STATE,
  DINGTALK_UPDATE,
  type DingTalkConnection,
  type DingTalkState,
  type DingTalkUpdate,
  isDingTalkUpdate,
} from '../../../protocol/src/dingtalk.mjs'
import { ProtocolError } from '../../../shared/src/protocol-contract.mjs'
import { ExternalPrivateFiles } from '../external/secrets-files.mjs'
import { SpeechPolicies } from '../feishu/speech-policy.mjs'
import { IM_WAKE_RATE_LIMIT, IM_WAKE_RATE_WINDOW, type ImWakeHost } from '../im-wake-policy.mjs'
import type { ManagerStore } from '../manager-store.mjs'
import type { DeviceReviews } from '../reviews.mjs'
import { DeviceError } from '../wire.mjs'
import { DingTalkApi, type DingTalkCredentials, type DingTalkFixture } from './api.mjs'
import { normalizeMessage } from './content.mjs'
import { DingTalkOutbox } from './outbox.mjs'
import { DingTalkStore, type RequestRecord } from './store.mjs'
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

export class DeviceDingTalkService {
  readonly store: DingTalkStore
  readonly files: ExternalPrivateFiles
  readonly speech: SpeechPolicies
  readonly outbox: DingTalkOutbox
  readonly wake: DingTalkWake
  private readonly stream: DingTalkStream
  private connection: DingTalkConnection = 'disabled'
  private lastCheckpoint = 0
  private connectedAt: number | null = null
  private timer?: NodeJS.Timeout
  private lifecycle = new AbortController()
  private started = false
  private closed = false
  api: DingTalkApi | null = null
  host: ImWakeHost | null = null
  attachedLine: (managerId: string, threadId: string) => boolean = () => false
  managerBound: (id: string) => void = () => {}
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
    this.stream = new DingTalkStream(
      (state) => this.setConnection(state),
      (message) => this.ingest(message),
      options.fixture,
    )
    this.wake = new DingTalkWake(this, options.fixture?.batchSeconds)
    this.outbox = new DingTalkOutbox(this)
  }

  start(): void {
    if (this.started || this.closed) return
    this.started = true
    this.store.recover()
    this.activate()
    this.timer = setInterval(() => {
      try {
        this.wake.tick()
        this.outbox.tick()
        this.reviews.expire()
        if (this.connection === 'online' && this.now - this.lastCheckpoint >= 30_000) {
          const config = this.store.config()
          if (config?.enabled) {
            this.lastCheckpoint = this.now
            this.store.db
              .prepare('UPDATE dt_coverage SET checked=? WHERE scope=? AND online=1')
              .run(this.lastCheckpoint, config.scope)
          }
        }
      } catch {
        this.options.log?.('dingtalk.tick.failed')
      }
    }, this.options.fixture?.tickMs ?? 2000).unref()
  }

  close(): void {
    if (this.closed) return
    this.setConnection('offline')
    this.closed = true
    this.stream.stop()
    this.lifecycle.abort()
    if (this.timer) clearInterval(this.timer)
  }

  private activate(): void {
    this.stream.stop()
    this.lifecycle.abort()
    this.lifecycle = new AbortController()
    this.api = null
    const config = this.store.config()
    if (!config?.enabled) {
      this.setConnection('disabled')
      return
    }
    const signal = this.lifecycle.signal
    this.setConnection('connecting')
    void this.files
      .prepare()
      .then(() => {
        if (signal.aborted) return
        const raw = this.files.read(config.credential)
        if (!raw) throw new Error()
        this.api = new DingTalkApi(JSON.parse(raw) as DingTalkCredentials, this.options.fixture)
        this.stream.start(this.api)
      })
      .catch(() => {
        if (!signal.aborted) this.setConnection('authentication')
      })
  }

  changed(): void {
    this.options.announce(DINGTALK_CHANGED, {})
  }

  private setConnection(state: DingTalkConnection): void {
    if (this.closed) return
    const config = this.store.config()
    if (config?.enabled && state !== 'disabled') {
      const db = this.store.db
      try {
        this.store.managers.transaction(() => {
          const now = this.now
          if (state === 'online') {
            this.connectedAt = this.lastCheckpoint = now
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
              previous?.online === 1 && this.connection !== 'online'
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
    if (state !== this.connection) {
      this.connection = state
      this.changed()
    }
  }

  hasApp(managerId: string): boolean {
    return this.store.config()?.managerId === managerId
  }

  unattended(managerId: string): boolean {
    const config = this.store.config()
    return (
      config?.enabled === true &&
      config.managerId === managerId &&
      Number(
        this.store.db
          .prepare('SELECT count(*) AS n FROM dt_members WHERE scope=?')
          .get(config.scope)?.n,
      ) > 0
    )
  }

  state(admin: boolean): DingTalkState {
    const config = this.store.config()
    const scope = config?.scope ?? ''
    const managers = this.store.managers.managers().filter((m) => m.status !== 'ended')
    return {
      admin,
      configured: config !== null,
      enabled: config?.enabled ?? false,
      corpId: config?.corpId ?? '',
      managerId: config?.managerId ?? '',
      managers: managers.map(({ id, name }) => ({ id, name })),
      members: this.store.members(scope).map(({ userId, name }) => ({ userId, name })),
      groups: this.store.groups(scope).map(({ id, name, mode }) => ({ id, name, mode })),
      connection: this.connection,
      connectedAt: this.connectedAt,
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

  private async update(input: DingTalkUpdate): Promise<void> {
    if (input.action === 'configure') {
      const { appKey, appSecret, robotCode, managerId, corpId } = input
      await this.files.prepare()
      if (this.closed) return dingTalkProblem('dingtalk_device_stopping')
      const manager = this.store.managers.manager(managerId)
      if (!manager || manager.status === 'ended')
        return dingTalkProblem('dingtalk_manager_unavailable')
      const config = this.store.config()
      const app = digest(appKey)
      const identity = digest(app, robotCode, corpId, managerId)
      // 只有本次应用身份没变时才保留成员和群授权；改回旧身份也须重新批准。
      const same = config?.scope.startsWith(`${identity}-`) === true
      const scope = same && config ? config.scope : `${identity}-${randomUUID()}`
      const credential = `credentials-${randomUUID()}`
      this.files.write(credential, JSON.stringify({ appKey, appSecret, robotCode }))
      if (config?.enabled) this.setConnection('offline')
      try {
        this.store.configure({ app, corpId, managerId, scope, credential, enabled: true })
      } catch (error) {
        this.removeCredential(credential)
        throw error
      }
      this.connectedAt = null
      if (this.started) this.activate()
      if (config) this.removeCredential(config.credential)
      this.managerBound(managerId)
    } else {
      const config = this.store.config() ?? dingTalkProblem('dingtalk_not_configured')
      if (input.action === 'enable') {
        if (input.enabled !== config.enabled) {
          if (!input.enabled) this.setConnection('offline')
          this.store.configure({ ...config, enabled: input.enabled })
          if (this.started) this.activate()
        }
      } else if (input.action === 'member') {
        if (input.remove)
          this.store.db
            .prepare('DELETE FROM dt_members WHERE scope=? AND id=?')
            .run(config.scope, input.userId)
        else {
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
      } else {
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
      }
    }
    this.changed()
  }

  private removeCredential(key: string): void {
    try {
      this.files.remove(key)
    } catch {
      this.options.log?.('dingtalk.credentials.cleanupFailed')
    }
  }

  allowed(record: RequestRecord): boolean {
    const config = this.store.config()
    if (
      !config?.enabled ||
      config.scope !== record.scope ||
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

  ingest(raw: unknown): void {
    const config = this.store.config()
    if (this.closed || !config?.enabled || !this.api) return
    const message = normalizeMessage(raw, config.corpId, this.api.credentials.robotCode)
    if (!message) return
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
}
