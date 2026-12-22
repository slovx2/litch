// 设备的飞书来源：管全部应用的凭据、长连接和配置。随设备进程启动，客户端断开照常运行。

import { join } from 'node:path'
import {
  FEISHU_APP_ID,
  FEISHU_DEFAULT_ACK_REACTION,
  FEISHU_NOTIFICATION,
  type FeishuApp,
  type FeishuAppUpdateParams,
  type FeishuBinding,
  type FeishuConnection,
  type FeishuInboxEntry,
  type FeishuInboxMessage,
  type FeishuInboxStatus,
  type FeishuOutboxEntry,
  type FeishuOutboxState,
  type FeishuPairing,
  type FeishuRegistration,
  type FeishuRoute,
  type FeishuRouteInput,
  type FeishuUserGrant,
} from '../../../protocol/src/feishu.mjs'
import { ProtocolError } from '../../../shared/src/protocol-contract.mjs'
import { preparePrivateStorage } from '../external/secrets-files.mjs'
import type { RestrictedImAttachmentRef } from '../group-turn-queue.mjs'
import {
  checkManagerDirectAccess,
  type ImBotTarget,
  ImRoutingError,
  type RestrictedImDispatcher,
  resolveRestrictedRouteTarget,
  validateBotTarget,
} from '../im-dual-mode.mjs'
import { type ManagerStore, managerNow } from '../manager-store.mjs'
import type { DeviceReviews } from '../reviews.mjs'
import {
  FEISHU_PRODUCTION,
  FeishuApi,
  FeishuApiError,
  type FeishuEndpoints,
  feishuEndpointsForLoopbackTest,
} from './api.mjs'
import { bindingView, FeishuBindings } from './bindings.mjs'
import { checkCapability, upgradeCapability } from './capability.mjs'
import { FEISHU_SPEECH_PROVIDER, FeishuChats } from './chats.mjs'
import { ManagedLarkCli } from './cli-binary.mjs'
import { FeishuCliProxy } from './cli-proxy.mjs'
import { FeishuConnectionRunner, type FeishuEventHandler } from './connection.mjs'
import { FeishuCredentials } from './credentials.mjs'
import { escapeExternal } from './format.mjs'
import { FeishuInbox } from './inbox.mjs'
import { FeishuIssueThreads } from './issue-threads.mjs'
import { ImMessages, openImMessages, type StoredMessage } from './messages.mjs'
import { FeishuOutbox } from './outbox.mjs'
import { REACTION_SCOPE } from './permissions.mjs'
import { FeishuProbes } from './probes.mjs'
import { FeishuInboxReactions } from './reactions.mjs'
import { FeishuRecords } from './records.mjs'
import { FeishuRegistrations } from './registration.mjs'
import { FeishuReviewCards } from './review-cards.mjs'
import { FeishuServices } from './services.mjs'
import { SpeechPolicies } from './speech-policy.mjs'
import { effectiveTarget, type FeishuAppRecord, FeishuStore } from './store.mjs'
import { FeishuUserGrants } from './user-grants.mjs'
import { FEISHU_USER_SCOPES, FeishuOAuth } from './user-oauth.mjs'
import { FeishuWake } from './wake.mjs'

/** 附件下载到设备状态目录下的这里（0700） */
export const FEISHU_ATTACHMENTS_DIRECTORY = 'feishu-attachments'

export interface DeviceFeishuOptions {
  stateDirectory: string
  managers: ManagerStore
  announce: (method: string, params: unknown) => void
  log: (message: string) => void
  /** 通用审批（审批发言用）；没有时审批发言的群不能发言 */
  reviews?: DeviceReviews | null
  /** 测试：飞书地址换成回环假服务端，时间可控（秒） */
  fixture?: {
    origin: string
    now?: () => number
    watchdog?: ConstructorParameters<typeof FeishuConnectionRunner>[0]['watchdog']
    registrationIntervalMs?: number
    /** 叫醒检查间隔（毫秒） */
    wakeTickMs?: number
    /** 发件重试检查间隔、两次发送的间隔（毫秒） */
    outboxTickMs?: number
    sendGapMs?: number
    /** 用户身份授权的轮询间隔（毫秒） */
    grantPollMs?: number
  }
  /** 测试与联调：lark-cli 直接用这份（sidecar 版），不下载 */
  cliBinary?: string
}

/** 入参不对或状态不允许：消息就是给客户端认的原因代码 */
export class FeishuInputError extends ProtocolError {
  constructor(reason: string) {
    super(-32602, reason)
  }
}

const fail = (reason: string): never => {
  throw new FeishuInputError(reason)
}

interface Running {
  api: FeishuApi
  connection: FeishuConnectionRunner
  generation: number
}

export class DeviceFeishuService {
  readonly store: FeishuStore
  readonly services: FeishuServices
  readonly probes = new FeishuProbes(this)
  readonly options: DeviceFeishuOptions
  readonly policies: SpeechPolicies
  readonly chats: FeishuChats
  readonly messages: ImMessages
  readonly records: FeishuRecords
  readonly inbox: FeishuInbox
  readonly issueThreads: FeishuIssueThreads
  readonly reactions: FeishuInboxReactions
  readonly wake: FeishuWake
  readonly outbox: FeishuOutbox
  readonly bindings: FeishuBindings
  /** 飞书里的审批卡片；没有通用审批时为空 */
  readonly cards: FeishuReviewCards | null
  /** lark-cli 的设备代理（租约经设备的命令入口发出） */
  readonly cli: FeishuCliProxy
  /** 已绑定用户的用户身份授权 */
  readonly grants: FeishuUserGrants
  private readonly credentials: FeishuCredentials
  private readonly endpoints: FeishuEndpoints
  private readonly registrations: FeishuRegistrations
  /** 秒 */
  readonly now: () => number
  private readonly running = new Map<string, Running>()
  /** 每个应用的连接状态（运行时，不进库） */
  private readonly connections = new Map<string, FeishuConnection>()
  /** 每个应用连上后要做的事（补缺口等，后续里程碑挂进来） */
  private readonly connectedHooks: ((appId: string) => void)[] = []
  private readonly handlers: Record<
    string,
    (appId: string, data: Record<string, unknown>) => Promise<unknown> | unknown
  > = {}
  private started = false
  private closed = false
  private starting?: Promise<boolean>
  /** 应用绑到（或改绑到）这位经理之后调；设备在这里给经理装上飞书工具 */
  managerBound: ((managerId: string) => void) | null = null
  /** 受限服务独立分发器；设备进程初始化时注入。 */
  restrictedDispatcher: RestrictedImDispatcher | null = null
  /** 受限来信未办理（如服务不可达）时的可选回调。 */
  onRestrictedUnhandled:
    | ((info: {
        appId: string
        chatId: string
        messageId: string
        serviceId: string
        code: string
        reason: string
      }) => Promise<void> | void)
    | null = null

  constructor(options: DeviceFeishuOptions) {
    this.options = options
    this.store = new FeishuStore(options.managers)
    this.credentials = new FeishuCredentials(options.stateDirectory)
    this.endpoints = options.fixture
      ? feishuEndpointsForLoopbackTest(options.fixture.origin)
      : FEISHU_PRODUCTION
    this.now = options.fixture?.now ?? managerNow
    this.services = new FeishuServices(this.store, this.now)
    this.registrations = new FeishuRegistrations({
      endpoints: this.endpoints,
      now: this.now,
      changed: (registration) =>
        options.announce(FEISHU_NOTIFICATION.registrationChanged, {
          registrationId: registration.registrationId,
          revision: registration.revision,
        }),
      complete: async (result) => {
        const app = await this.add(result.appId, result.appSecret, {
          ...(result.hostBrand ? { hostBrand: result.hostBrand } : {}),
          ...(result.creatorOpenId ? { creatorOpenId: result.creatorOpenId } : {}),
        })
        return { appId: app.appId }
      },
      ...(options.fixture?.registrationIntervalMs === undefined
        ? {}
        : { minIntervalMs: options.fixture.registrationIntervalMs }),
    })
    this.policies = new SpeechPolicies(options.managers)
    this.chats = new FeishuChats({
      store: this.store,
      policies: this.policies,
      api: (appId) => this.api(appId),
      now: this.now,
      announce: options.announce,
      fail,
      log: options.log,
    })
    this.on('im.chat.member.bot.added_v1', (appId, data) => this.chats.botAdded(appId, data))
    this.on('im.chat.member.bot.deleted_v1', (appId, data) => this.chats.botDeleted(appId, data))
    this.on('im.chat.updated_v1', (appId, data) => this.chats.chatUpdated(appId, data))
    this.on('im.chat.disbanded_v1', (appId, data) => this.chats.disbanded(appId, data))
    this.messages = new ImMessages(openImMessages(options.stateDirectory))
    this.records = new FeishuRecords({
      messages: this.messages,
      chats: this.chats,
      api: (appId) => this.api(appId),
      now: this.now,
      announce: options.announce,
      fail,
      log: options.log,
      attachmentsDirectory: join(options.stateDirectory, FEISHU_ATTACHMENTS_DIRECTORY),
    })
    this.chats.recordsOf = (appId, chatId) => this.records.view(appId, chatId)
    this.chats.onAccess((chat, first) => this.records.accessChanged(chat, first))
    this.chats.onUnaccess((appId, chatId, deleteRecords) =>
      this.records.unaccessed(appId, chatId, deleteRecords),
    )
    const inboxChanged = (managerId: string, appId: string) => this.inboxChanged(managerId, appId)
    this.issueThreads = new FeishuIssueThreads(options.managers)
    this.inbox = new FeishuInbox({
      issueThreads: this.issueThreads,
      store: this.store,
      messages: this.messages,
      chats: this.chats,
      records: this.records,
      now: this.now,
      log: options.log,
      changed: inboxChanged,
    })
    this.reactions = new FeishuInboxReactions(
      this.inbox,
      (entry) => {
        const app = this.store.app(entry.appId)
        if (
          !app?.enabled ||
          app.managerId !== entry.managerId ||
          app.capability?.missingScopes.includes(REACTION_SCOPE)
        )
          return null
        const allowed =
          entry.chatKind === 'p2p'
            ? this.inbox.bound(entry.appId, entry.senderOpenId) !== null
            : this.chats.active(entry.appId, entry.chatId)
        const api = allowed ? this.api(entry.appId) : null
        return api ? { api, emoji: app.ackReaction ?? FEISHU_DEFAULT_ACK_REACTION } : null
      },
      options.log,
    )
    this.wake = new FeishuWake({
      store: this.store,
      inbox: this.inbox,
      messages: this.messages,
      chats: this.chats,
      policies: this.policies,
      now: this.now,
      log: options.log,
      changed: inboxChanged,
      ...(options.fixture?.wakeTickMs === undefined ? {} : { tickMs: options.fixture.wakeTickMs }),
    })
    this.outbox = new FeishuOutbox({
      // 授权在后面建好；发送时才用
      userToken: (appId, openId) => this.grants.token(appId, openId),
      stateDirectory: options.stateDirectory,
      store: this.store,
      chats: this.chats,
      messages: this.messages,
      records: this.records,
      policies: this.policies,
      reviews: options.reviews ?? null,
      api: (appId) => this.api(appId),
      now: this.now,
      log: options.log,
      changed: (appId, operationId) =>
        options.announce(FEISHU_NOTIFICATION.outboxChanged, { appId, operationId }),
      ...(options.fixture?.outboxTickMs === undefined
        ? {}
        : { tickMs: options.fixture.outboxTickMs }),
      ...(options.fixture?.sendGapMs === undefined ? {} : { gapMs: options.fixture.sendGapMs }),
    })
    this.wake.outcomes = {
      pending: (managerId) =>
        this.outbox.unreported(managerId).map((record) => ({
          operationId: record.operationId,
          line: `${record.operationId} to ${escapeExternal(record.target.name || record.target.id)}: ${record.state}${record.error ? ` (${record.error})` : ''}${record.messageIds.length ? `, ${record.messageIds.length} of ${record.parts} parts were sent` : ''}`,
        })),
      mark: (operationIds, reported) => this.outbox.markReported(operationIds, reported),
    }
    this.bindings = new FeishuBindings({
      // 确认时按当前私聊路由核对权限；不能向未获准的人透露目标名。
      assistantLabel: (appId, openId) => {
        const target = this.targetOf(appId)
        if (!target) return null
        if (target.targetKind === 'manager') {
          if (!checkManagerDirectAccess(target, openId, 'p2p').allowed) return null
          const manager = this.store.managers.manager(target.managerId)
          return manager?.status === 'active' ? manager.name : null
        }
        const service = this.services
          .list(appId)
          .find((s) => s.serviceId === target.defaultServiceId)
        return service?.enabled && service.memberOpenIds.includes(openId)
          ? (service.assistantLabel ?? null)
          : null
      },
      store: this.store,
      messages: this.messages,
      api: (appId) => this.api(appId),
      now: this.now,
      announce: options.announce,
      fail,
      log: options.log,
    })
    this.wireBindings()
    this.cards = options.reviews
      ? new FeishuReviewCards({
          store: this.store,
          bindings: this.bindings,
          reviews: options.reviews,
          api: (appId) => this.api(appId),
          now: this.now,
          log: options.log,
          managerName: (managerId) => this.store.managers.manager(managerId)?.name ?? '',
        })
      : null
    const cards = this.cards
    options.reviews?.register(FEISHU_SPEECH_PROVIDER, {
      settled: (review) => this.outbox.reviewSettled(review),
      after: (review) => this.outbox.reviewAfter(review),
      ...(cards ? { changed: (review) => cards.changed(review) } : {}),
    })
    this.on('card.action.trigger', (appId, data) => cards?.action(appId, data) ?? {})
    this.grants = new FeishuUserGrants({
      stateDirectory: options.stateDirectory,
      store: this.store,
      bindings: this.bindings,
      oauth: new FeishuOAuth(this.endpoints),
      secret: (appId) => this.secret(appId),
      enabledScopes: (appId) => {
        const missing = this.store.app(appId)?.capability?.missingUserScopes
        return missing ? FEISHU_USER_SCOPES.filter((one) => !missing.includes(one)) : null
      },
      now: this.now,
      announce: options.announce,
      fail,
      log: options.log,
      ...(options.fixture?.grantPollMs === undefined
        ? {}
        : { pollMs: options.fixture.grantPollMs }),
    })
    const binary = new ManagedLarkCli(options.stateDirectory, options.cliBinary)
    this.cli = new FeishuCliProxy({
      feishu: this,
      stateDirectory: options.stateDirectory,
      binary: () => binary.ensure(),
      log: options.log,
    })
    this.records.onStored((message, source) => this.inbox.stored(message, source))
    this.inbox.onRestrictedMessage = (app, message) => this.dispatchRestricted(app, message)
    this.inbox.onManagerOthersBlocked = (app, message) => {
      this.store.audit(app.appId, this.now(), {
        action: 'manager_others_blocked',
        by: 'device',
        detail: {
          chatId: message.chatId,
          chatKind: message.chatKind,
          senderId: message.senderId,
          messageId: message.messageId,
          code: 'IM_MANAGER_OTHERS_UNCONFIRMED',
        },
      })
    }
    this.inbox.onQueued((entry) => {
      this.reactions.queued(entry)
      this.wake.tick()
    })
    this.on('im.message.receive_v1', (appId, data) => this.records.received(appId, data))
    this.on('im.message.recalled_v1', (appId, data) => this.records.recalled(appId, data))
    this.on('im.chat.member.user.added_v1', (appId, data) => this.records.membersAdded(appId, data))
    for (const type of ['im.chat.member.user.deleted_v1', 'im.chat.member.user.withdrawn_v1'])
      this.on(type, (appId, data) => this.records.membersRemoved(appId, data))
    // 每次连上都对一遍群列表（补上断线期间的进退群），再补已接入群断线期间的消息
    this.onConnected((appId) => {
      void this.chats
        .sync(appId)
        .catch((error: Error) => {
          options.log(`飞书群列表同步失败：${error.message}`)
        })
        .then(() => {
          // 设备已关：库也关了，不再补缺口
          if (!this.started) return
          this.records.connected(appId)
          // 上次没判完的回复（回复对象要回源），连上了再判
          this.inbox.recover(appId)
        })
        .catch((error: Error) => options.log(`飞书补缺口排队失败：${error.message}`))
    })
  }

  /** 私聊绑定接到记录、收件箱、叫醒、发件上 */
  private wireBindings(): void {
    const { bindings } = this
    this.records.p2p = {
      accepts: (appId, message) => this.inbox.acceptsDirect(appId, message),
      probeReply: (...args) => this.probes.received(...args),
      bound: (appId, openId) => bindings.bound(appId, openId) !== null,
      acceptUnbound: (appId) => this.store.app(appId)?.binding?.targetKind === 'restricted_service',
      chat: (appId, chatId) => {
        const binding = bindings.byChat(appId, chatId)
        return binding
          ? {
              active: binding.state === 'bound',
              since: binding.boundAt,
              retentionDays: binding.retentionDays,
            }
          : null
      },
      chats: (appId) =>
        bindings
          .records(appId)
          .filter((one) => one.state === 'bound' && one.p2pChatId)
          .map((one) => one.p2pChatId as string),
      unbound: (appId, request) => bindings.requested(appId, request),
    }
    this.inbox.bound = (appId, openId) => {
      const binding = bindings.bound(appId, openId)
      return binding ? { name: binding.name } : null
    }
    this.outbox.bound = (appId, openId) => {
      const binding = bindings.bound(appId, openId)
      return binding
        ? { name: binding.name, ...(binding.p2pChatId ? { p2pChatId: binding.p2pChatId } : {}) }
        : null
    }
    this.wake.direct = (appId, chatId) => {
      const binding = bindings.byChat(appId, chatId)
      return binding ? { name: binding.name, openId: binding.openId, since: binding.boundAt } : null
    }
  }

  // —— 私聊绑定 ——

  bindingList(appId: string): FeishuBinding[] {
    if (!this.store.app(appId)) fail('feishu_app_not_found')
    return this.bindings.list(appId)
  }

  bindingLookup(appId: string, code: string): FeishuPairing {
    return this.bindings.lookup(appId, code)
  }

  async bindingApprove(appId: string, code: string, hostBrand?: string): Promise<FeishuBinding> {
    return await this.bindings.approve(appId, code, hostBrand)
  }

  bindingRevoke(appId: string, openId: string, expectedRevision: number): FeishuBinding {
    const binding = this.bindings.revoke(appId, openId, expectedRevision)
    // 撤销绑定一并撤销用户身份授权
    this.grants.revoke(appId, openId, 'unbound')
    return binding
  }

  // —— 用户身份授权 ——

  grantList(appId: string): FeishuUserGrant[] {
    this.store.app(appId) ?? fail('feishu_app_not_found')
    return this.grants.list(appId)
  }

  async grantInvite(appId: string, openId: string, operationId: string): Promise<FeishuUserGrant> {
    const app = this.store.app(appId) ?? fail('feishu_app_not_found')
    if (!app.enabled) fail('feishu_app_inactive')
    return await this.grants.invite(appId, openId, operationId)
  }

  grantRevoke(appId: string, openId: string): FeishuUserGrant {
    this.store.app(appId) ?? fail('feishu_app_not_found')
    return this.grants.revoke(appId, openId, 'revoked_by_admin') ?? fail('feishu_grant_not_found')
  }

  /** 应用当前的 App Secret（只给设备内部的授权接口用） */
  private secret(appId: string): string | null {
    const app = this.store.app(appId)
    return app?.enabled ? this.credentials.read(appId, app.credential.generation) : null
  }

  bindingUpdate(
    appId: string,
    openId: string,
    expectedRevision: number,
    patch: { approver?: boolean; retentionDays?: number },
  ): FeishuBinding {
    const record = this.bindings.update(appId, openId, expectedRevision, patch)
    if (patch.retentionDays !== undefined && record.p2pChatId)
      this.records.retentionChanged(appId, record.p2pChatId, patch.retentionDays)
    return bindingView(record)
  }

  /** 注册一种事件的处理函数（各里程碑的模块在启动前挂进来） */
  on(
    eventType: string,
    handler: (appId: string, data: Record<string, unknown>) => Promise<unknown> | unknown,
  ): void {
    this.handlers[eventType] = handler
  }

  /** 界面的收件箱：一页条目加对应的消息 */
  inboxPage(
    managerId: string,
    statuses: FeishuInboxStatus[],
    limit: number,
    before?: string,
  ): {
    entries: FeishuInboxEntry[]
    messages: Record<string, FeishuInboxMessage>
    next?: string
    queueReason?: string
  } {
    const beforeSeq = before ? Number(before.slice(3)) : undefined
    const page = this.inbox.list(managerId, statuses, limit + 1, beforeSeq)
    const entries = page.slice(0, limit)
    const messages: Record<string, FeishuInboxMessage> = {}
    for (const entry of entries) {
      const message = this.inboxMessage(entry)
      if (message) messages[entry.inboxId] = message
    }
    const last = entries.at(-1)
    const queueReason = entries
      .filter(({ status }) => status === 'queued')
      .map(({ appId }) => this.wake.queueReason(managerId, appId))
      .find((reason) => reason !== undefined)
    return {
      entries,
      messages,
      ...(page.length > limit && last ? { next: last.inboxId } : {}),
      ...(queueReason ? { queueReason } : {}),
    }
  }

  inboxMessage(entry: FeishuInboxEntry): FeishuInboxMessage | null {
    const message = this.messages.get(entry.appId, entry.messageId)
    if (!message) return null
    return {
      chatName:
        this.chats.record(entry.appId, entry.chatId)?.name ??
        this.bindings.byChat(entry.appId, entry.chatId)?.name ??
        '',
      text: message.text,
      msgType: message.msgType,
      state: message.state,
      purged: message.bodyPurgedAt !== undefined,
    }
  }

  /** 应用的发件队列：一页（新的在前） */
  outboxPage(
    appId: string,
    states: FeishuOutboxState[] | undefined,
    limit: number,
    before?: string,
  ): { entries: FeishuOutboxEntry[]; next?: string } {
    if (!this.store.app(appId)) fail('feishu_app_not_found')
    const page = this.outbox.list(appId, states, limit + 1, before)
    const entries = page.slice(0, limit).map((record) => this.outbox.view(record))
    const last = entries.at(-1)
    return { entries, ...(page.length > limit && last ? { next: last.operationId } : {}) }
  }

  outboxCancel(appId: string, operationId: string): FeishuOutboxEntry {
    const record = this.outbox.get(operationId)
    if (record?.appId !== appId) fail('feishu_outbox_not_found')
    if (record?.state === 'sending') fail('feishu_outbox_sending')
    return this.outbox.view(this.outbox.cancel(operationId, 'admin'))
  }

  inboxChanged(managerId: string, appId: string): void {
    this.options.announce(FEISHU_NOTIFICATION.inboxChanged, { managerId, appId })
  }

  /** 经理绑了应用；应用停用也算（工具照装，读本地记录） */
  hasApp(managerId: string): boolean {
    return this.store.appForManager(managerId) !== null
  }

  /** 飞书会自己叫醒这位经理：应用启用、至少接入了一个群 */
  unattended(managerId: string): boolean {
    const app = this.store.appForManager(managerId)
    return this.started && !!app?.enabled && this.chats.activeChats(app.appId).length > 0
  }

  onConnected(hook: (appId: string) => void): void {
    this.connectedHooks.push(hook)
  }

  start(): void {
    if (this.starting || this.closed) return
    this.starting = preparePrivateStorage(this.credentials.prepare(), this.grants.prepare())
      .then(() => {
        if (this.closed) return false
        const apps = this.store.apps()
        this.credentials.sweep(new Map(apps.map((app) => [app.appId, app.credential.generation])))
        this.started = true
        this.records.start()
        this.wake.start()
        this.outbox.start()
        this.grants.start()
        for (const app of apps) this.reconcile(app.appId)
        return true
      })
      .catch((error: unknown) => {
        this.options.log(`飞书未启动：${String(error)}`)
        return false
      })
  }

  async available(): Promise<boolean> {
    return (await this.starting) === true && !this.closed
  }

  async close(): Promise<void> {
    this.closed = true
    this.started = false
    this.reactions.close()
    this.registrations.close()
    this.wake.close()
    this.outbox.close()
    this.grants.close()
    const cliClose = this.cli.close()
    this.records.close()
    for (const appId of [...this.running.keys()]) this.stop(appId)
    this.messages.close()
    await cliClose
    await this.starting
  }

  /** 应用当前能用的 REST 客户端；停用或没凭据时为空 */
  api(appId: string): FeishuApi | null {
    return this.running.get(appId)?.api ?? null
  }

  apps(): FeishuApp[] {
    return this.store.apps().map((app) => this.view(app))
  }

  app(appId: string): FeishuApp {
    const app = this.store.app(appId) ?? fail('feishu_app_not_found')
    return this.view(app)
  }

  appForManager(managerId: string): FeishuAppRecord | null {
    return this.store.appForManager(managerId)
  }

  private view(app: FeishuAppRecord): FeishuApp {
    const connection = this.connections.get(app.appId) ?? {
      state: 'stopped' as const,
      since: app.createdAt,
      reconnects: 0,
    }
    const pendingPairings = this.bindings.pendingCount(app.appId)
    const { binding: _privateRoute, hostBrand: _brand, ...visible } = app
    return {
      ...visible,
      connection,
      ...(pendingPairings > 0 ? { pendingPairings } : {}),
      ackReaction: app.ackReaction ?? FEISHU_DEFAULT_ACK_REACTION,
    }
  }

  private changed(appId?: string): void {
    this.options.announce(FEISHU_NOTIFICATION.appsChanged, appId ? { appId } : {})
  }

  // —— 创建向导 ——

  async registerBegin(
    name: string,
    operationId: string,
    hostBrand?: string,
  ): Promise<FeishuRegistration> {
    try {
      return await this.registrations.begin(name, operationId, hostBrand)
    } catch {
      return fail('feishu_registration_unavailable')
    }
  }

  registerGet(registrationId: string): FeishuRegistration {
    return this.registrations.get(registrationId) ?? fail('feishu_registration_not_found')
  }

  registerCancel(registrationId: string): FeishuRegistration {
    return this.registrations.cancel(registrationId) ?? fail('feishu_registration_not_found')
  }

  // —— 应用 ——

  /** 校验凭据并读机器人信息；令牌被拒、没开机器人能力都报出来 */
  private async probe(appId: string, appSecret: string) {
    const api = new FeishuApi(this.endpoints, appId, () => appSecret)
    try {
      const body = await api.call('GET', '/open-apis/bot/v3/info')
      const bot = (body.bot ?? {}) as Record<string, unknown>
      const openId = typeof bot.open_id === 'string' ? bot.open_id : ''
      if (!openId) fail('feishu_bot_disabled')
      return {
        botOpenId: openId,
        name: typeof bot.app_name === 'string' ? bot.app_name.slice(0, 256) : '',
        ...(typeof bot.avatar_url === 'string' && /^https:\/\//.test(bot.avatar_url)
          ? { avatar: bot.avatar_url.slice(0, 2048) }
          : {}),
      }
    } catch (error) {
      if (error instanceof FeishuInputError) throw error
      if (error instanceof FeishuApiError && error.kind === 'credential_rejected')
        fail('feishu_credential_rejected')
      if (error instanceof FeishuApiError && error.kind === 'network') fail('feishu_unreachable')
      return fail('feishu_bot_disabled')
    }
  }

  private async add(
    appId: string,
    appSecret: string,
    extra: { creatorOpenId?: string; hostBrand?: string } = {},
  ): Promise<FeishuApp> {
    if (!FEISHU_APP_ID.test(appId)) fail('feishu_app_id_invalid')
    if (this.store.app(appId)) throw new Error('feishu_app_exists')
    const bot = await this.probe(appId, appSecret)
    const now = this.now()
    this.credentials.write(appId, 1, appSecret)
    const record: FeishuAppRecord = {
      appId,
      revision: 1,
      ...bot,
      managerId: null,
      enabled: true,
      credential: { generation: 1, updatedAt: now },
      capability: null,
      ...extra,
      createdAt: now,
    }
    this.store.transaction(() => {
      if (this.store.app(appId)) throw new Error('feishu_app_exists')
      this.store.saveApp(record)
      this.store.audit(appId, now, {
        action: 'app_added',
        by: extra.creatorOpenId ? 'device' : 'admin',
      })
    })
    this.reconcile(appId)
    this.changed(appId)
    void this.inspectNew(appId, !!extra.creatorOpenId).catch((error: Error) =>
      this.options.log(`飞书应用 ${appId} 自检或补申请没完成：${error.message}`),
    )
    return this.view(record)
  }

  /**
   * 新加的应用先自检一次。向导建的应用是 Litch 刚建的，清单里的权限飞书没开全（比如用户身份权限）时
   * 直接补申请并提交发布，再自检一次；手动填的应用只自检，补申请由用户在界面上点
   */
  private async inspectNew(appId: string, created: boolean): Promise<void> {
    const app = await this.check(appId)
    if (!created || app.capability?.state !== 'missing') return
    await this.upgrade(appId, `registration-${appId}`, 'device')
    await this.check(appId)
  }

  async configure(
    appId: string,
    appSecret: string,
    operationId: string,
    hostBrand?: string,
  ): Promise<FeishuApp> {
    const done = this.store.operation<{ appId: string }>('configure', operationId)
    if (done) return this.app(done.appId)
    try {
      const app = await this.add(appId, appSecret, hostBrand ? { hostBrand } : {})
      this.store.saveOperation('configure', operationId, { appId })
      return app
    } catch (error) {
      if ((error as Error).message === 'feishu_app_exists') fail('feishu_app_exists')
      throw error
    }
  }

  async rotate(
    appId: string,
    appSecret: string,
    expectedGeneration: number,
    operationId: string,
  ): Promise<FeishuApp> {
    const done = this.store.operation<{ appId: string }>('rotate', operationId)
    if (done) return this.app(done.appId)
    const app = this.store.app(appId) ?? fail('feishu_app_not_found')
    if (app.credential.generation !== expectedGeneration) fail('feishu_revision_conflict')
    const bot = await this.probe(appId, appSecret)
    const now = this.now()
    const generation = app.credential.generation + 1
    this.credentials.write(appId, generation, appSecret)
    const next = this.store.transaction(() => {
      const current = this.store.app(appId) ?? fail('feishu_app_not_found')
      if (current.credential.generation !== expectedGeneration) fail('feishu_revision_conflict')
      const updated: FeishuAppRecord = {
        ...current,
        ...bot,
        revision: current.revision + 1,
        credential: { generation, updatedAt: now },
      }
      this.store.saveApp(updated)
      this.store.saveOperation('rotate', operationId, { appId })
      this.store.audit(appId, now, { action: 'app_rotated', by: 'admin', detail: { generation } })
      return updated
    })
    this.credentials.prune(appId, generation)
    this.stop(appId)
    this.reconcile(appId)
    this.changed(appId)
    return this.view(next)
  }

  update(params: FeishuAppUpdateParams): FeishuApp {
    const now = this.now()
    const next = this.store.transaction(() => {
      const app = this.store.app(params.appId) ?? fail('feishu_app_not_found')
      if (app.revision !== params.expectedRevision) fail('feishu_revision_conflict')
      const updated: FeishuAppRecord = { ...app, revision: app.revision + 1 }
      // 表单回传当前值（包括受限服务的 null）不是切换模式；显式解绑走 route/set。
      if (params.managerId !== undefined && params.managerId !== app.managerId) {
        if (params.managerId !== null) {
          const manager = this.store.managers.manager(params.managerId)
          if (!manager || manager.status === 'ended') fail('feishu_manager_not_found')
          const other = this.store.appForManager(params.managerId)
          if (other && other.appId !== app.appId) fail('feishu_manager_taken')
        }
        updated.managerId = params.managerId
        delete updated.binding
      }
      if (params.enabled !== undefined) updated.enabled = params.enabled
      if (params.ackReaction !== undefined) updated.ackReaction = params.ackReaction
      this.store.saveApp(updated)
      this.store.audit(app.appId, now, {
        action: 'app_updated',
        by: 'admin',
        detail: {
          ...(params.managerId === undefined ? {} : { managerId: params.managerId }),
          ...(params.enabled === undefined ? {} : { enabled: params.enabled }),
          ...(params.ackReaction === undefined ? {} : { ackReaction: params.ackReaction }),
        },
      })
      return updated
    })
    this.reconcile(next.appId)
    this.changed(next.appId)
    if (params.managerId) {
      this.restrictedDispatcher?.clearPendingByPrefix(`feishu:${next.appId}:`)
      this.managerBound?.(params.managerId)
    }
    return this.view(next)
  }

  /**
   * 显式设置应用的双模式绑定目标（私人助手直连 vs 受限服务）：
   * - 连接生命周期与 managerId 解耦；切换目标时清空该应用的旧受限待发队列，不迁移上下文或重放旧消息；
   * - 严禁在 restricted_service 或其按群覆盖中混入私人经理。
   */
  setTarget(
    appId: string,
    expectedRevision: number,
    target: ImBotTarget | FeishuRouteInput,
    groupChange = false,
    hostBrand?: string,
  ): FeishuApp {
    if (!target) {
      const next = this.store.transaction(() => {
        const app = this.store.app(appId) ?? fail('feishu_app_not_found')
        if (app.revision !== expectedRevision) fail('feishu_revision_conflict')
        const { binding: _target, ...rest } = app
        const updated = {
          ...rest,
          ...(hostBrand ? { hostBrand } : {}),
          managerId: null,
          revision: app.revision + 1,
        }
        this.store.saveApp(updated)
        this.store.audit(appId, this.now(), {
          action: 'app_target_updated',
          by: 'admin',
          detail: { targetKind: null },
        })
        return updated
      })
      this.restrictedDispatcher?.clearPendingByPrefix(`feishu:${appId}:`)
      this.changed(appId)
      return this.view(next)
    }
    const now = this.now()
    let validated: ImBotTarget
    try {
      validated = validateBotTarget(target, {
        managerExists: (id) => {
          const manager = this.store.managers.manager(id)
          return Boolean(manager && manager.status !== 'ended')
        },
        isManagerId: (id) => this.store.managers.manager(id) !== null,
      })
    } catch (error) {
      if (error instanceof ImRoutingError) fail(error.code)
      throw error
    }
    const next = this.store.transaction(() => {
      const app = this.store.app(appId) ?? fail('feishu_app_not_found')
      if (app.revision !== expectedRevision) fail('feishu_revision_conflict')
      const updated: FeishuAppRecord = {
        ...app,
        ...(hostBrand ? { hostBrand } : {}),
        revision: app.revision + 1,
        binding: validated,
      }
      if (validated.targetKind === 'manager') {
        const other = this.store.appForManager(validated.managerId)
        if (other && other.appId !== app.appId) fail('feishu_manager_taken')
        updated.managerId = validated.managerId
      } else {
        updated.managerId = null
      }
      this.store.saveApp(updated)
      this.store.audit(app.appId, now, {
        action: 'app_target_updated',
        by: 'admin',
        detail:
          validated.targetKind === 'manager'
            ? {
                targetKind: 'manager',
                managerId: validated.managerId,
                allowOthersConfirmed: validated.allowOthersConfirmed,
              }
            : {
                targetKind: 'restricted_service',
                defaultServiceId: validated.defaultServiceId,
              },
      })
      return updated
    })
    // 修改单群覆盖不清掉其他群和私聊的排队消息；出队时逐条复核实际分派。
    if (!groupChange) this.restrictedDispatcher?.clearPendingByPrefix(`feishu:${appId}:`)
    this.reconcile(next.appId)
    this.changed(next.appId)
    if (validated.targetKind === 'manager') this.managerBound?.(validated.managerId)
    return this.view(next)
  }

  /** 为受限服务模式的已准入群设置或清除按群覆盖分派（仅限受限服务间，严禁混入私人经理）。 */
  setGroupRouteOverride(
    appId: string,
    expectedRevision: number,
    chatId: string,
    serviceId: string | null,
  ): FeishuApp {
    const app = this.store.app(appId) ?? fail('feishu_app_not_found')
    const binding = app.binding
    if (!binding || binding.targetKind !== 'restricted_service') {
      return fail('feishu_not_restricted_service')
    }
    if (serviceId !== null && !this.chats.active(appId, chatId))
      return fail('feishu_chat_not_admitted')
    const overrides = { ...(binding.groupRouteOverrides ?? {}) }
    if (serviceId === null) delete overrides[chatId]
    else overrides[chatId] = serviceId
    return this.setTarget(
      appId,
      expectedRevision,
      {
        targetKind: 'restricted_service',
        defaultServiceId: binding.defaultServiceId,
        ...(Object.keys(overrides).length > 0 ? { groupRouteOverrides: overrides } : {}),
      },
      true,
    )
  }

  /** 读取应用当前的绑定目标（含向后兼容旧版 managerId 的视图）。 */
  targetOf(appId: string): ImBotTarget | null {
    const app = this.store.app(appId)
    return app ? effectiveTarget(app) : null
  }

  route(appId: string): FeishuRoute {
    const app = this.store.app(appId) ?? fail('feishu_app_not_found')
    return { appId, revision: app.revision, target: effectiveTarget(app) }
  }

  private dispatchRestricted(app: FeishuAppRecord, message: StoredMessage): void {
    const binding = app.binding
    if (!binding || binding.targetKind !== 'restricted_service') return
    const isManagerId = (id: string) => this.store.managers.manager(id) !== null
    const groupAdmitted =
      message.chatKind === 'group' ? this.chats.active(app.appId, message.chatId) : false
    const route = resolveRestrictedRouteTarget(
      binding,
      message.chatKind,
      message.chatId,
      groupAdmitted,
      isManagerId,
    )
    if (!route.ok) {
      this.store.audit(app.appId, this.now(), {
        action: 'restricted_rejected',
        by: 'device',
        detail: { chatId: message.chatId, messageId: message.messageId, code: route.code },
      })
      return
    }
    const dispatcher = this.restrictedDispatcher
    if (!dispatcher) {
      this.store.audit(app.appId, this.now(), {
        action: 'restricted_rejected',
        by: 'device',
        detail: {
          chatId: message.chatId,
          messageId: message.messageId,
          code: 'IM_SERVICE_UNREACHABLE',
        },
      })
      return
    }
    const candidate = message.parentId ? this.messages.get(app.appId, message.parentId) : null
    const parent = candidate?.chatId === message.chatId ? candidate : null
    const rawAttachments = [
      ...this.messages.attachments(app.appId, message.messageId).map((att) => ({
        messageId: message.messageId,
        att,
      })),
      ...(parent
        ? this.messages.attachments(app.appId, parent.messageId).map((att) => ({
            messageId: parent.messageId,
            att,
          }))
        : []),
    ]
    const attachments: RestrictedImAttachmentRef[] = rawAttachments.map(({ att }, idx) => ({
      index: idx + 1,
      name: att.name,
      kind: att.kind,
      ...(att.size !== undefined ? { size: att.size } : {}),
      fileKey: att.fileKey,
    }))
    const senderName =
      this.bindings.bound(app.appId, message.senderId)?.name ||
      this.messages.memberName(app.appId, message.chatId, message.senderId) ||
      undefined
    const result = dispatcher.dispatch({
      platform: 'feishu',
      botId: app.appId,
      serviceId: route.serviceId,
      chatKind: message.chatKind,
      chatId: message.chatId,
      messageId: message.messageId,
      senderId: message.senderId,
      senderOpenId: message.senderId,
      ...(message.tenantKey ? { tenantKey: message.tenantKey } : {}),
      ...(message.senderUnionId ? { senderUnionId: message.senderUnionId } : {}),
      ...(message.senderUserId ? { senderUserId: message.senderUserId } : {}),
      ...(senderName ? { senderName } : {}),
      text: message.text ?? '',
      ...(parent?.text ? { quote: { messageId: parent.messageId, text: parent.text } } : {}),
      ...(attachments.length ? { attachments } : {}),
      receivedAt: message.createTime,
      recheckRoute: () => {
        const latest = this.store.app(app.appId)
        if (!latest?.enabled || latest.binding?.targetKind !== 'restricted_service') {
          return {
            ok: false,
            code: 'IM_TARGET_INVALID',
            reason: 'Feishu app is disabled or no longer bound to a restricted service.',
          }
        }
        const admittedNow =
          message.chatKind === 'group' ? this.chats.active(app.appId, message.chatId) : false
        const rechecked = resolveRestrictedRouteTarget(
          latest.binding,
          message.chatKind,
          message.chatId,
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
        if (
          message.chatKind === 'group' &&
          this.policies.decide(FEISHU_SPEECH_PROVIDER, `${app.appId}/${message.chatId}`) !== 'free'
        )
          throw new Error('feishu_speech_approval_required')
        const api = this.api(app.appId)
        if (!api) throw new Error('Feishu app connection is unavailable.')
        const content = JSON.stringify({ text })
        const response = await api.call(
          'POST',
          `/open-apis/im/v1/messages/${encodeURIComponent(message.messageId)}/reply`,
          { body: { msg_type: 'text', content } },
        )
        const data = (response.data ?? {}) as Record<string, unknown>
        return {
          status: 'sent',
          ...(typeof data.message_id === 'string' ? { receipt: data.message_id } : {}),
        }
      },
      downloadAttachment: async (att) => {
        const match = rawAttachments[att.index - 1]
        if (!match) throw new Error('Attachment not found in current message.')
        const saved = await this.records.download(app.appId, match.messageId, match.att.fileKey)
        if (!saved.downloadedPath)
          throw new Error('Attachment download did not yield a local path.')
        return {
          path: saved.downloadedPath,
          ...(typeof saved.size === 'number' ? { bytes: saved.size } : {}),
          name: saved.name,
        }
      },
      onUnhandled: async (failure) => {
        this.store.audit(app.appId, this.now(), {
          action: 'restricted_rejected',
          by: 'device',
          detail: {
            chatId: message.chatId,
            messageId: message.messageId,
            serviceId: route.serviceId,
            code: failure.code,
          },
        })
        await this.onRestrictedUnhandled?.({
          appId: app.appId,
          chatId: message.chatId,
          messageId: message.messageId,
          serviceId: route.serviceId,
          code: failure.code,
          reason: failure.reason,
        })
      },
    })
    if (result.dispatched) {
      this.store.audit(app.appId, this.now(), {
        action: 'restricted_dispatched',
        by: 'device',
        detail: {
          chatId: message.chatId,
          messageId: message.messageId,
          serviceId: route.serviceId,
        },
      })
    }
  }

  remove(appId: string, expectedRevision: number): void {
    const now = this.now()
    const services = this.services.list(appId)
    this.store.transaction(() => {
      const app = this.store.app(appId) ?? fail('feishu_app_not_found')
      if (app.revision !== expectedRevision) fail('feishu_revision_conflict')
      this.store.managers.db.prepare('DELETE FROM feishu_services WHERE app_id=?').run(appId)
      this.store.removeApp(appId)
      this.chats.removeApp(appId)
      this.grants.removeApp(appId)
      this.bindings.removeApp(appId)
      this.store.audit(appId, now, { action: 'app_removed', by: 'admin' })
    })
    for (const service of services) this.restrictedDispatcher?.unregisterService(service.serviceId)
    this.stop(appId)
    this.connections.delete(appId)
    this.credentials.prune(appId)
    this.changed(appId)
  }

  async check(appId: string): Promise<FeishuApp> {
    const api = this.api(appId) ?? fail('feishu_app_inactive')
    const before = this.store.app(appId) ?? fail('feishu_app_not_found')
    const capability = await checkCapability(api, this.now(), before.capability)
    return this.saveCapability(appId, capability)
  }

  async upgrade(
    appId: string,
    operationId: string,
    by: 'admin' | 'device' = 'admin',
  ): Promise<FeishuApp> {
    const done = this.store.operation<{ appId: string }>('upgrade', operationId)
    if (done) return this.app(done.appId)
    const api = this.api(appId) ?? fail('feishu_app_inactive')
    const before = this.store.app(appId) ?? fail('feishu_app_not_found')
    let capability: Awaited<ReturnType<typeof upgradeCapability>>
    try {
      capability = await upgradeCapability(api, this.now(), before.capability)
    } catch (error) {
      if (error instanceof FeishuApiError && error.kind === 'permission')
        fail('feishu_upgrade_forbidden')
      return fail('feishu_upgrade_failed')
    }
    return this.saveCapability(
      appId,
      capability,
      capability.publish ? { operationId, by } : undefined,
    )
  }

  private saveCapability(
    appId: string,
    capability: FeishuAppRecord['capability'],
    submitted?: { operationId: string; by: 'admin' | 'device' },
  ): FeishuApp {
    const now = this.now()
    const next = this.store.transaction(() => {
      const app = this.store.app(appId) ?? fail('feishu_app_not_found')
      // 自检结果不是用户改的配置，不升版本号，免得和正在进行的修改冲突
      const updated = { ...app, capability }
      this.store.saveApp(updated)
      if (submitted) {
        this.store.saveOperation('upgrade', submitted.operationId, { appId })
        this.store.audit(appId, now, {
          action: 'app_upgrade_submitted',
          by: submitted.by,
          detail: { versionId: capability?.publish?.versionId ?? null },
        })
      }
      return updated
    })
    this.changed(appId)
    return this.view(next)
  }

  // —— 连接 ——

  /** 按库里的配置起停连接：启用、有凭据就连；凭据换了代就重连 */
  private reconcile(appId: string): void {
    if (!this.started) return
    const app = this.store.app(appId)
    const running = this.running.get(appId)
    if (!app?.enabled) {
      if (running) this.stop(appId)
      return
    }
    if (running && running.generation === app.credential.generation) return
    if (running) this.stop(appId)
    const secret = this.credentials.read(appId, app.credential.generation)
    if (secret === null) {
      this.connections.set(appId, {
        state: 'failed',
        since: this.now(),
        reconnects: 0,
        error: { code: 'credential_rejected', at: this.now() },
      })
      return
    }
    const api = new FeishuApi(this.endpoints, appId, () => secret)
    const handlers: Record<string, FeishuEventHandler> = {}
    for (const [type, handler] of Object.entries(this.handlers))
      handlers[type] = (data) => handler(appId, data)
    const connection = new FeishuConnectionRunner({
      appId,
      secret: () => secret,
      domain: this.endpoints.open,
      handlers,
      changed: (state) => {
        const previous = this.connections.get(appId)
        this.connections.set(appId, state)
        // lastEventAt 每条事件都会变，只在连接状态或错误变化时通知
        if (previous?.state !== state.state || previous?.error?.code !== state.error?.code)
          this.changed(appId)
      },
      connected: () => {
        for (const hook of this.connectedHooks) {
          try {
            hook(appId)
          } catch (error) {
            this.options.log(`飞书连上后的处理出错：${(error as Error).message}`)
          }
        }
      },
      log: this.options.log,
      now: () => Date.now(),
      ...(this.options.fixture?.watchdog ? { watchdog: this.options.fixture.watchdog } : {}),
    })
    this.running.set(appId, { api, connection, generation: app.credential.generation })
    connection.start()
  }

  private stop(appId: string): void {
    const running = this.running.get(appId)
    if (!running) return
    this.running.delete(appId)
    running.connection.close()
  }
}
