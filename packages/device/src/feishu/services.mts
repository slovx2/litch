// 一个 open_id 只在对应应用内有意义。分发器与钉钉共享，所以服务 ID 全设备唯一，身份仍须核对平台和应用。
import { randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, parse, resolve } from 'node:path'
import type { FeishuService, FeishuServiceConfig } from '../../../protocol/src/feishu.mjs'
import { FEISHU_METHOD } from '../../../protocol/src/feishu.mjs'
import { isFeishuMethodParams } from '../../../protocol/src/feishu-validation.mjs'
import { ProtocolError } from '../../../shared/src/protocol-contract.mjs'
import type { RestrictedImDispatcher } from '../im-dual-mode.mjs'
import { parseRestrictedRules } from '../restricted-session.mjs'
import { createTurnPrincipalPolicy, PrincipalPolicyError } from '../turn-principal-policy.mjs'
import type { FeishuStore } from './store.mjs'

function fail(code: string): never {
  throw new ProtocolError(-32602, code)
}

function validRoot(cwd: string): boolean {
  try {
    return (
      isAbsolute(cwd) &&
      cwd !== parse(cwd).root &&
      realpathSync(cwd) === cwd &&
      statSync(cwd).isDirectory()
    )
  } catch {
    return false
  }
}

export class FeishuServices {
  private readonly store: FeishuStore
  private readonly now: () => number
  private dispatcher: RestrictedImDispatcher | null = null

  constructor(store: FeishuStore, now: () => number) {
    this.store = store
    this.now = now
  }

  private get db() {
    return this.store.managers.db
  }

  restore(dispatcher: RestrictedImDispatcher): void {
    this.dispatcher = dispatcher
    for (const row of this.db.prepare('SELECT * FROM feishu_services').all()) {
      const record = JSON.parse(String(row.body)) as FeishuService
      const { appId, revision, ...service } = record
      if (
        appId !== row.app_id ||
        service.serviceId !== row.service_id ||
        !isFeishuMethodParams(FEISHU_METHOD.serviceUpdate, {
          appId,
          expectedRevision: revision,
          service,
        })
      )
        throw new Error('feishu_invalid_service_record')
      try {
        this.install(record, String(row.generation))
      } catch (error) {
        // 启动时挂载卷暂不可用：该服务保持离线，不能拖垮其他服务或退回个人技能。
        if (!(error instanceof PrincipalPolicyError)) throw error
      }
    }
  }

  private install(record: FeishuService, generation: string): void {
    const { appId, serviceId, cwd, harness, enabled, model, effort } = record
    const members = new Set(record.memberOpenIds)
    this.dispatcher?.registerService({
      serviceId,
      cwd,
      harness,
      enabled,
      generation,
      ...parseRestrictedRules({ ...record, revision: undefined }),
      permission: record.permission ?? ':read-only',
      allowedTools: record.allowedTools ?? [],
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      available: () => validRoot(cwd),
      resolvePrincipalPolicy: ({ platform, botId, senderId }) =>
        platform === 'feishu' && botId === appId && members.has(senderId)
          ? createTurnPrincipalPolicy({
              serviceId,
              principalId: senderId,
              role: 'member',
              workspaceRoot: cwd,
              allowedApps: record.allowedApps ?? [],
              allowedDomains: record.allowedDomains ?? [],
              canUseControllerDevice: false,
            })
          : null,
    })
  }

  list(appId: string): FeishuService[] {
    if (!this.store.app(appId)) fail('feishu_app_not_found')
    return this.db
      .prepare('SELECT body FROM feishu_services WHERE app_id=? ORDER BY service_id')
      .all(appId)
      .map((row) => JSON.parse(String(row.body)) as FeishuService)
  }

  get(appId: string, serviceId: string): FeishuService {
    const row = this.db
      .prepare('SELECT body FROM feishu_services WHERE app_id=? AND service_id=?')
      .get(appId, serviceId)
    if (!row) fail('feishu_service_not_found')
    return JSON.parse(String(row.body)) as FeishuService
  }

  save(appId: string, config: FeishuServiceConfig, expectedRevision?: number): FeishuService {
    if (!this.dispatcher) fail('IM_SERVICE_UNREACHABLE')
    const { serviceId } = config
    const cwd = resolve(config.cwd)
    if (!isAbsolute(config.cwd) || !validRoot(cwd)) fail('feishu_invalid_workspace')
    parseRestrictedRules({ ...config })
    const generation = randomUUID()
    const record = this.store.transaction(() => {
      if (!this.store.app(appId)) fail('feishu_app_not_found')
      if (this.store.managers.manager(serviceId)) fail('IM_OVERRIDE_MANAGER_FORBIDDEN')
      if (expectedRevision === undefined) {
        if (
          this.dispatcher?.getService(serviceId) ||
          this.db.prepare('SELECT 1 FROM feishu_services WHERE service_id=?').get(serviceId)
        )
          fail('feishu_service_taken')
      } else if (this.get(appId, serviceId).revision !== expectedRevision)
        fail('feishu_revision_conflict')
      const next = { ...config, cwd, appId, revision: (expectedRevision ?? 0) + 1 }
      this.db
        .prepare(`INSERT INTO feishu_services VALUES(?,?,?,?)
        ON CONFLICT(service_id) DO UPDATE SET generation=excluded.generation, body=excluded.body
        WHERE app_id=excluded.app_id`)
        .run(serviceId, appId, generation, JSON.stringify(next))
      this.store.audit(appId, this.now(), {
        action: 'service_saved',
        by: 'admin',
        detail: { serviceId, revision: next.revision },
      })
      return next
    })
    this.install(record, generation)
    return record
  }

  remove(appId: string, serviceId: string, expectedRevision: number): void {
    this.store.transaction(() => {
      if (this.get(appId, serviceId).revision !== expectedRevision) fail('feishu_revision_conflict')
      const target = this.store.app(appId)?.binding
      if (
        target?.targetKind === 'restricted_service' &&
        (target.defaultServiceId === serviceId ||
          Object.values(target.groupRouteOverrides ?? {}).includes(serviceId))
      )
        fail('feishu_service_in_use')
      this.db
        .prepare('DELETE FROM feishu_services WHERE app_id=? AND service_id=?')
        .run(appId, serviceId)
      this.store.audit(appId, this.now(), {
        action: 'service_removed',
        by: 'admin',
        detail: { serviceId },
      })
    })
    this.dispatcher?.unregisterService(serviceId)
  }
}
