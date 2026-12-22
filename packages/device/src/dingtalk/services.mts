import { randomUUID } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import {
  type DingTalkService,
  type DingTalkServiceConfig,
  DINGTALK_METHOD as M,
} from '../../../protocol/src/dingtalk.mjs'
import { isDingTalkMethodParams } from '../../../protocol/src/dingtalk-validation.mjs'
import { ProtocolError } from '../../../shared/src/protocol-contract.mjs'
import type { RestrictedImDispatcher } from '../im-dual-mode.mjs'
import { imService, validRoot } from '../im-service.mjs'
import { PrincipalPolicyError } from '../turn-principal-policy.mjs'
import type { DingTalkStore } from './store.mjs'

function fail(code: string): never {
  throw new ProtocolError(-32602, code)
}

export class DingTalkServices {
  private readonly store: DingTalkStore
  private dispatcher: RestrictedImDispatcher | null = null

  constructor(store: DingTalkStore) {
    this.store = store
  }
  private get db() {
    return this.store.db
  }

  restore(dispatcher: RestrictedImDispatcher): void {
    this.dispatcher = dispatcher
    for (const row of this.db.prepare('SELECT * FROM dt_services').all()) {
      const record = JSON.parse(String(row.body)) as DingTalkService
      const { botId, revision, ...service } = record
      if (
        botId !== row.bot_id ||
        service.serviceId !== row.service_id ||
        !this.store.bot(botId) ||
        !isDingTalkMethodParams(M.serviceUpdate, { botId, expectedRevision: revision, service })
      )
        throw new Error('dingtalk_invalid_service_record')
      try {
        dispatcher.registerService(
          imService('dingtalk', botId, record.memberStaffIds, record, String(row.generation)),
        )
      } catch (error) {
        // 挂载目录不可用时保留离线配置，不退回到个人技能。
        if (!(error instanceof PrincipalPolicyError)) throw error
      }
    }
  }

  list(botId: string): DingTalkService[] {
    if (!this.store.bot(botId)) fail('dingtalk_not_configured')
    return this.db
      .prepare('SELECT body FROM dt_services WHERE bot_id=? ORDER BY service_id')
      .all(botId)
      .map((row) => JSON.parse(String(row.body)) as DingTalkService)
  }

  get(botId: string, serviceId: string): DingTalkService {
    if (this.store.managers.manager(serviceId)) fail('IM_OVERRIDE_MANAGER_FORBIDDEN')
    const row = this.db
      .prepare('SELECT body FROM dt_services WHERE bot_id=? AND service_id=?')
      .get(botId, serviceId)
    if (!row) fail('dingtalk_service_not_found')
    return JSON.parse(String(row.body)) as DingTalkService
  }

  save(botId: string, config: DingTalkServiceConfig, expectedRevision?: number): DingTalkService {
    const dispatcher = this.dispatcher
    if (!dispatcher) fail('IM_SERVICE_UNREACHABLE')
    const { serviceId } = config
    const cwd = resolve(config.cwd)
    if (!isAbsolute(config.cwd) || !validRoot(cwd)) fail('dingtalk_invalid_workspace')
    const generation = randomUUID()
    const record = this.store.managers.transaction(() => {
      if (!this.store.bot(botId)) fail('dingtalk_not_configured')
      if (this.store.managers.manager(serviceId)) fail('IM_OVERRIDE_MANAGER_FORBIDDEN')
      if (expectedRevision === undefined) {
        if (
          dispatcher.getService(serviceId) ||
          this.db
            .prepare(
              'SELECT 1 FROM feishu_services WHERE service_id=? UNION ALL SELECT 1 FROM dt_services WHERE service_id=?',
            )
            .get(serviceId, serviceId)
        )
          fail('dingtalk_service_taken')
      } else if (this.get(botId, serviceId).revision !== expectedRevision)
        fail('dingtalk_revision_conflict')
      const next = { ...config, cwd, botId, revision: this.store.advance('service', serviceId) }
      const definition = imService('dingtalk', botId, next.memberStaffIds, next, generation)
      this.db
        .prepare(`INSERT INTO dt_services VALUES(?,?,?,?)
        ON CONFLICT(service_id) DO UPDATE SET generation=excluded.generation,body=excluded.body WHERE bot_id=excluded.bot_id`)
        .run(serviceId, botId, generation, JSON.stringify(next))
      return { next, definition }
    })
    dispatcher.registerService(record.definition)
    return record.next
  }

  remove(botId: string, serviceId: string, expectedRevision: number): void {
    this.store.managers.transaction(() => {
      if (this.get(botId, serviceId).revision !== expectedRevision)
        fail('dingtalk_revision_conflict')
      const target = this.store.bot(botId)?.binding
      if (
        target?.targetKind === 'restricted_service' &&
        (target.defaultServiceId === serviceId ||
          Object.values(target.groupRouteOverrides ?? {}).includes(serviceId))
      )
        fail('dingtalk_service_in_use')
      this.db
        .prepare('DELETE FROM dt_services WHERE bot_id=? AND service_id=?')
        .run(botId, serviceId)
    })
    this.dispatcher?.unregisterService(serviceId)
  }
}
