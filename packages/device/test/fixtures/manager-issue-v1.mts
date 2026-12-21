// issue 第二版之前的经理库快照：从协议里的迁移前样例逐行写成旧形状（X-n 带 status/blockedReason、
// I-n 是旧事项、归属只在关系表里），库版本停在第二版迁移之前一步。迁移测试从这里起步。
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  type Manager,
} from '../../../protocol/src/manager.mjs'
import {
  managerIssueV2Samples,
  SAMPLE_MANAGER_ID,
} from '../../../protocol/src/manager-issue-v2-samples.mjs'
import {
  EXTERNAL_ISSUE_STATUS_MIGRATION,
  EXTERNAL_RESULT_REPLY_MIGRATION,
} from '../../src/external-result-replies.mjs'
import { openManagerDatabase } from '../../src/manager-store.mjs'
import { stripDingTalkSchema } from './dingtalk-schema.mjs'

const { before } = managerIssueV2Samples
const V2_TABLES = [
  'manager_chat_messages',
  'manager_chat_pending_items',
  'issue_members',
  'issue_events',
  'issue_state',
  'issue_deliveries',
  'issue_v2_pending',
  'feishu_issue_threads',
  'feishu_issue_events',
  'feishu_services',
]
export const MANAGER_ISSUE_V1_SCHEMA_VERSION = 21

/** 夹具从当前空表退回 issue 改版之前；回复表也恢复成当时按 issue 的主键。 */
export function restoreManagerV1Schema(db: DatabaseSync): void {
  stripDingTalkSchema(db)
  for (const table of V2_TABLES) db.exec(`DROP TABLE ${table}`)
  db.exec('DROP TABLE external_result_replies')
  db.exec(EXTERNAL_RESULT_REPLY_MIGRATION + EXTERNAL_ISSUE_STATUS_MIGRATION)
  db.exec(`PRAGMA user_version=${MANAGER_ISSUE_V1_SCHEMA_VERSION}`)
}

export const SAMPLE_MANAGER: Manager = {
  id: SAMPLE_MANAGER_ID,
  threadId: 'thread-manager',
  name: '样例经理',
  scope: '',
  cwd: '/workspace/sample',
  harness: 'claude-code',
  model: null,
  effort: null,
  template: 'blank',
  dispatch: { ...MANAGER_DEFAULT_DISPATCH },
  contact: { ...MANAGER_DEFAULT_CONTACT },
  rules: '',
  status: 'active',
  createdAt: 1,
  updatedAt: 1,
  endedAt: null,
  pendingDecisions: 0,
  runningLines: 0,
  latestActivity: null,
}

/** 在 stateDir 写一份第二版之前的 manager.sqlite（关闭后再交给 openManagerDatabase 升级）。 */
export function writeManagerV1Snapshot(stateDir: string): void {
  // 先建当前结构，再退回第二版之前。
  openManagerDatabase(stateDir).close()
  const db = new DatabaseSync(join(stateDir, 'manager.sqlite'))
  try {
    restoreManagerV1Schema(db)
    db.prepare('INSERT INTO managers VALUES(?,?,?)').run(
      SAMPLE_MANAGER.id,
      SAMPLE_MANAGER.threadId,
      JSON.stringify(SAMPLE_MANAGER),
    )
    seed(db)
  } finally {
    db.close()
  }
}

function seed(db: DatabaseSync) {
  const m = SAMPLE_MANAGER_ID
  const insert = (table: string, ...values: (string | number)[]) =>
    db.prepare(`INSERT INTO ${table} VALUES(${values.map(() => '?').join(',')})`).run(...values)
  // 自增 seq 的审计表只写 manager_id 与 body
  const audit = (table: 'changes' | 'issue_history', body: unknown) =>
    db.prepare(`INSERT INTO ${table}(manager_id,body) VALUES(?,?)`).run(m, JSON.stringify(body))
  for (const head of before.issues) {
    const {
      preview: _preview,
      author,
      followUp,
      waiting,
      blockedReason,
      ...rest
    } = head as typeof head & {
      blockedReason?: string
      waiting?: { on: string }
    }
    insert(
      'issues',
      m,
      head.id,
      JSON.stringify({
        ...rest,
        body: '',
        author: { kind: author },
        followUp: { state: followUp, changedAt: head.createdAt, changedBy: author },
        discussion: { comments: [], questions: [], summary: null },
        relations: [],
        timeline: [],
        quick: {},
        ...(blockedReason ? { blockedReason } : {}),
      }),
    )
    // 用户标的“等你”记在 meta.waitingOn；跟进关着的也记在 meta
    if (waiting || followUp === 'off')
      insert(
        'issue_meta',
        m,
        head.id,
        JSON.stringify({
          revision: head.revision,
          updatedAt: head.updatedAt,
          ...(waiting ? { waitingOn: { on: waiting.on, at: head.updatedAt, by: 'user' } } : {}),
          ...(followUp === 'off'
            ? { followUp: { state: 'off', changedAt: head.updatedAt, changedBy: 'user' } }
            : {}),
        }),
      )
    // 结束的 X-n：状态历史给出结束时间与结束人
    if (head.status === 'resolved' || head.status === 'closed')
      audit('issue_history', {
        id: `h-${head.id}`,
        objectId: head.id,
        at: head.updatedAt,
        by: 'manager',
        fields: ['status'],
        before: { status: 'open' },
        after: { status: head.status },
        why: '已处理',
      })
  }
  for (const object of [...before.board.decisions, ...before.board.items, ...before.board.requests])
    insert('objects', m, object.id, JSON.stringify(object))
  audit('issue_history', {
    id: 'c-X-1',
    objectId: 'X-1',
    at: 100,
    by: 'user',
    fields: ['commentId', 'body', 'revision'],
    before: null,
    after: { commentId: 'comment-1', body: '旧库里的用户评论', revision: 1 },
    why: 'Comment added',
  })
  // 推迟的旧事项：推迟理由在修改记录里
  audit('changes', {
    id: 'c-I-59',
    objectId: 'I-59',
    at: before.board.items.find((one) => one.id === 'I-59')?.updatedAt ?? 0,
    by: 'manager',
    fields: ['status'],
    before: { status: 'backlog' },
    after: { status: 'deferred' },
    why: '旧事项已推迟',
  })
  for (const report of before.reports)
    insert(
      'manager_reports',
      m,
      report.id,
      JSON.stringify({
        ...report,
        body: '',
        revision: 1,
        readRevision: 1,
        updatedAt: report.createdAt,
      }),
    )
  for (const relation of before.board.relations)
    insert('manager_relations', m, relation.id, JSON.stringify(relation))
  for (const ref of before.externalRefs)
    insert(
      'external_refs',
      'github',
      'org/repo',
      '108',
      m,
      ref.issueId,
      JSON.stringify({ url: `https://github.com/${ref.ref.replace('#', '/issues/')}` }),
    )
}
