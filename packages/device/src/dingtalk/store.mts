import type { SQLInputValue } from 'node:sqlite'
import type { DingTalkGroup, DingTalkMember } from '../../../protocol/src/dingtalk.mjs'
import type { ImBotTarget } from '../im-dual-mode.mjs'
import type { ManagerStore } from '../manager-store.mjs'
import type { DingTalkMessage } from './content.mjs'

export const DINGTALK_MIGRATION = `
CREATE TABLE dt_config(singleton INTEGER PRIMARY KEY CHECK(singleton=1), body TEXT NOT NULL);
CREATE TABLE dt_members(scope TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(scope,id));
CREATE TABLE dt_groups(scope TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(scope,id));
CREATE TABLE dt_inbox(
 seq INTEGER PRIMARY KEY AUTOINCREMENT, app TEXT NOT NULL, corp TEXT NOT NULL, message TEXT NOT NULL,
 scope TEXT NOT NULL, conversation TEXT NOT NULL, received INTEGER NOT NULL, state TEXT NOT NULL,
 delivery TEXT, body TEXT NOT NULL, UNIQUE(app,corp,message)
);
CREATE INDEX dt_inbox_queue ON dt_inbox(scope,state,seq);
CREATE INDEX dt_inbox_chat ON dt_inbox(scope,conversation,seq);
CREATE TABLE dt_deliveries(id TEXT PRIMARY KEY, app TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL);
CREATE INDEX dt_deliveries_rate ON dt_deliveries(app,at);
CREATE TABLE dt_outbox(id TEXT PRIMARY KEY, scope TEXT NOT NULL, status TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL);
CREATE INDEX dt_outbox_queue ON dt_outbox(scope,status,at);
CREATE TABLE dt_lines(scope TEXT NOT NULL, seq INTEGER NOT NULL, thread TEXT NOT NULL, PRIMARY KEY(scope,seq,thread));
CREATE TABLE dt_coverage(scope TEXT PRIMARY KEY, checked INTEGER NOT NULL, online INTEGER NOT NULL);
CREATE TABLE dt_gaps(seq INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER);
CREATE INDEX dt_gaps_scope ON dt_gaps(scope,seq);
`

export const DINGTALK_MULTIBOT_MIGRATION = `
CREATE TABLE dt_bots(
  bot_id TEXT PRIMARY KEY NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL
);
INSERT OR IGNORE INTO dt_bots(bot_id, position, body)
SELECT 'default', 0, body FROM dt_config WHERE singleton=1;
`

export const DINGTALK_MANAGEMENT_MIGRATION = `
CREATE TABLE dt_revisions(kind TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(kind,id));
INSERT INTO dt_revisions SELECT 'bot',bot_id,1 FROM dt_bots;
CREATE TABLE dt_services(service_id TEXT PRIMARY KEY NOT NULL, bot_id TEXT NOT NULL, generation TEXT NOT NULL, body TEXT NOT NULL);
CREATE INDEX dt_services_bot ON dt_services(bot_id);
CREATE TABLE dt_probes(scope TEXT NOT NULL, operation TEXT NOT NULL, code TEXT UNIQUE NOT NULL, body TEXT NOT NULL, PRIMARY KEY(scope,operation));
`

export const DEFAULT_DINGTALK_BOT_ID = 'default'

export interface DingTalkConfig {
  botId?: string
  name?: string
  app: string
  corpId: string
  /** 绑定私人经理时非空；绑定受限服务时为空串。 */
  managerId: string
  scope: string
  credential: string
  enabled: boolean
  /** 应用、企业和机器人身份摘要，换密钥时不重置准入。 */
  identity?: string
  /** 无绑定的历史经理配置不投递，待管理员指定本人。 */
  binding?: ImBotTarget
}

export interface DingTalkBotConfig extends DingTalkConfig {
  botId: string
}
export type Member = DingTalkMember & { grant: string }
export type Group = DingTalkGroup & { grant: string }
export interface RequestRecord {
  seq: number
  scope: string
  received: number
  state: string
  message: DingTalkMessage
  memberGrant: string
  groupGrant?: string
}
export type DingTalkReplyFormat = 'text' | 'markdown'
export type OutboxStatus =
  | 'pending'
  | 'queued'
  | 'sending'
  | 'sent'
  | 'check'
  | 'failed'
  | 'rejected'
export interface Outbound {
  id: string
  scope: string
  request: number
  text: string
  format: DingTalkReplyFormat
  mention: boolean
  status: OutboxStatus
  reviewId?: string
  mentioned?: boolean
  failure?: string
  receipt?: string
  threadId: string
}
type Row = Record<string, unknown>
const json = <T,>(row?: Row): T | null => (row ? (JSON.parse(String(row.body)) as T) : null)
const idOf = (value: unknown) =>
  typeof value === 'string' && /^DT-[1-9][0-9]{0,14}$/.test(value) ? Number(value.slice(3)) : -1

export class DingTalkStore {
  readonly managers: ManagerStore
  constructor(managers: ManagerStore) {
    this.managers = managers
  }
  get db() {
    return this.managers.db
  }

  config(): DingTalkBotConfig | null {
    return this.bot(DEFAULT_DINGTALK_BOT_ID) ?? this.bots()[0] ?? null
  }

  bots(): DingTalkBotConfig[] {
    return this.db
      .prepare('SELECT bot_id, body FROM dt_bots ORDER BY position, rowid')
      .all()
      .map((row) => {
        const parsed = json<DingTalkConfig>(row) as DingTalkConfig
        return { ...parsed, botId: String(row.bot_id) }
      })
  }

  bot(botId: string): DingTalkBotConfig | null {
    const row = this.db.prepare('SELECT bot_id, body FROM dt_bots WHERE bot_id=?').get(botId)
    if (!row) return null
    const parsed = json<DingTalkConfig>(row) as DingTalkConfig
    return { ...parsed, botId: String(row.bot_id) }
  }

  botByScope(scope: string): DingTalkBotConfig | null {
    return this.bots().find((one) => one.scope === scope) ?? null
  }

  botForManager(managerId: string): DingTalkBotConfig | null {
    return (
      this.bots().find(
        (one) => one.managerId === managerId && one.binding?.targetKind !== 'restricted_service',
      ) ?? null
    )
  }

  revision(botId: string): number {
    return Number(
      this.db.prepare("SELECT revision FROM dt_revisions WHERE kind='bot' AND id=?").get(botId)
        ?.revision ?? 0,
    )
  }

  // 删除后仍保留版本序列，防止旧窗口覆盖同名重建的机器人或服务。
  advance(kind: 'bot' | 'service', id: string): number {
    const row = this.db
      .prepare(`INSERT INTO dt_revisions VALUES(?,?,1)
      ON CONFLICT(kind,id) DO UPDATE SET revision=revision+1 RETURNING revision`)
      .get(kind, id)
    return Number(row?.revision)
  }

  saveBot(bot: DingTalkBotConfig): void {
    this.managers.atomic(() => {
      this.writeBot(bot)
      this.advance('bot', bot.botId)
    })
  }

  private writeBot(bot: DingTalkBotConfig): void {
    const record: DingTalkBotConfig = { ...bot, botId: bot.botId.trim() || DEFAULT_DINGTALK_BOT_ID }
    const existing = this.db
      .prepare('SELECT position FROM dt_bots WHERE bot_id=?')
      .get(record.botId)
    const position =
      existing?.position !== undefined
        ? Number(existing.position)
        : Number(
            this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM dt_bots').get()
              ?.next ?? 0,
          )
    this.db
      .prepare(
        `INSERT INTO dt_bots(bot_id, position, body) VALUES(?,?,?)
         ON CONFLICT(bot_id) DO UPDATE SET body=excluded.body`,
      )
      .run(record.botId, position, JSON.stringify(record))
    if (record.botId === DEFAULT_DINGTALK_BOT_ID) {
      this.db.prepare('INSERT OR REPLACE INTO dt_config VALUES(1,?)').run(JSON.stringify(record))
    }
  }

  removeBot(botId: string): void {
    this.db.prepare('DELETE FROM dt_bots WHERE bot_id=?').run(botId)
    if (botId === DEFAULT_DINGTALK_BOT_ID) {
      this.db.prepare('DELETE FROM dt_config WHERE singleton=1').run()
    }
  }

  configure(config: DingTalkConfig): void {
    this.saveBot({ ...config, botId: config.botId?.trim() || DEFAULT_DINGTALK_BOT_ID })
  }

  member(scope: string, id: string): Member | null {
    return json(
      this.db.prepare('SELECT body FROM dt_members WHERE scope=? AND id=?').get(scope, id),
    )
  }

  group(scope: string, id: string): Group | null {
    return json(this.db.prepare('SELECT body FROM dt_groups WHERE scope=? AND id=?').get(scope, id))
  }

  members(scope: string): Member[] {
    return this.db
      .prepare('SELECT body FROM dt_members WHERE scope=? ORDER BY id')
      .all(scope)
      .map((row) => json<Member>(row) as Member)
  }

  groups(scope: string): Group[] {
    return this.db
      .prepare('SELECT body FROM dt_groups WHERE scope=? ORDER BY id')
      .all(scope)
      .map((row) => json<Group>(row) as Group)
  }

  insert(
    config: DingTalkConfig,
    message: DingTalkMessage,
    member: Member | null,
    group: Group | null,
    at: number,
    state: 'queued' | 'restricted_dispatched' = 'queued',
  ): boolean {
    if (
      this.db
        .prepare('SELECT 1 FROM dt_inbox WHERE app=? AND corp=? AND message=?')
        .get(config.app, config.corpId, message.id)
    )
      return false
    const inserted = this.db
      .prepare(`
      INSERT INTO dt_inbox (app,corp,message,scope,conversation,received,state,body)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(app,corp,message) DO NOTHING
    `)
      .run(
        config.app,
        config.corpId,
        message.id,
        config.scope,
        message.conversation,
        at,
        state,
        JSON.stringify({
          message,
          memberGrant: member?.grant ?? '',
          groupGrant: group?.grant,
        }),
      )
    return Number(inserted.changes) > 0
  }

  private read(row: Row): RequestRecord {
    return {
      ...(json<Pick<RequestRecord, 'message' | 'memberGrant' | 'groupGrant'>>(row) as Pick<
        RequestRecord,
        'message' | 'memberGrant' | 'groupGrant'
      >),
      seq: Number(row.seq),
      scope: String(row.scope),
      received: Number(row.received),
      state: String(row.state),
    }
  }

  records(scope: string, query = '', ...args: SQLInputValue[]): RequestRecord[] {
    return this.db
      .prepare(`SELECT seq,scope,received,state,body FROM dt_inbox WHERE scope=? ${query}`)
      .all(scope, ...args)
      .map((row) => this.read(row))
  }

  request(scope: string, id: unknown): RequestRecord | undefined {
    return this.records(scope, 'AND seq=?', idOf(id))[0]
  }

  original(record: RequestRecord): RequestRecord | undefined {
    if (!record.message.quote?.id) return
    return this.records(
      record.scope,
      'AND conversation=? AND message=? AND seq<? AND state<>?',
      record.message.conversation,
      record.message.quote.id,
      record.seq,
      'discarded',
    )[0]
  }

  outbox(id: string): Outbound | null {
    return json(this.db.prepare('SELECT body FROM dt_outbox WHERE id=?').get(id))
  }

  saveOutbox(out: Outbound, at: number): void {
    this.db
      .prepare(`INSERT INTO dt_outbox VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET status=excluded.status,body=excluded.body
    `)
      .run(out.id, out.scope, out.status, at, JSON.stringify(out))
  }

  recover(): void {
    this.managers.transaction(() => {
      this.db
        .prepare(
          "UPDATE dt_probes SET body=json_set(body,'$.status','unknown') WHERE json_extract(body,'$.status')='sending'",
        )
        .run()
      this.db.prepare("UPDATE dt_deliveries SET state='unknown' WHERE state='sending'").run()
      for (const row of this.db
        .prepare("SELECT body FROM dt_outbox WHERE status='sending'")
        .all()) {
        const out = json<Outbound>(row)
        if (out) this.saveOutbox({ ...out, status: 'check' }, 0)
      }
    })
  }
}
