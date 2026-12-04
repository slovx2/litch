// issue 第二版迁移：从迁移前样例写成的旧库快照升级，结果对照迁移后样例；只追加，不删旧审计。
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import type { ManagerIssueMigratedInput } from '../../protocol/src/manager-issue-v2.mjs'
import {
  managerIssueV2Samples,
  SAMPLE_MANAGER_ID,
} from '../../protocol/src/manager-issue-v2-samples.mjs'
import type { ManagerIssueV2PendingInput } from '../src/manager-issue-migrate.mjs'
import { MANAGER_SCHEMA_VERSION, ManagerStore, openManagerDatabase } from '../src/manager-store.mjs'
import {
  MANAGER_ISSUE_V1_SCHEMA_VERSION,
  writeManagerV1Snapshot,
} from './fixtures/manager-issue-v1.mjs'

const { after } = managerIssueV2Samples
const m = SAMPLE_MANAGER_ID

function upgraded(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'manager-issue-v2-'))
  writeManagerV1Snapshot(dir)
  const store = new ManagerStore(openManagerDatabase(dir))
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, store }
}

test('旧库快照升级：归属、相关、待办形状、结局与等待都等于迁移后样例', (t) => {
  const { dir, store } = upgraded(t)
  assert.equal(
    Number(store.db.prepare('PRAGMA user_version').get()?.user_version),
    MANAGER_SCHEMA_VERSION,
  )
  // 升级前留了快照，旧库不删
  assert.ok(
    readdirSync(dir).some((name) => /manager.*\.sqlite/.test(name) && name !== 'manager.sqlite'),
  )
  const members = store.db
    .prepare('SELECT object_id,issue_id,role FROM issue_members WHERE manager_id=?')
    .all(m)
    .map((row) => `${row.object_id}>${row.issue_id}:${row.role}`)
    .sort()
  const expected = [
    ...after.objects
      .filter((head) => !head.id.startsWith('S-'))
      .flatMap((head) => [
        ...(head.issue ? [`${head.id}>${head.issue}:owner`] : []),
        ...(head.relatedIssues ?? []).map((issue) => `${head.id}>${issue}:related`),
      ]),
    ...after.todos.flatMap((todo) => (todo.issue ? [`${todo.id}>${todo.issue}:owner`] : [])),
  ].sort()
  // 线与建议卡在会话库里，迁移只读得到关系表：线的归属留到设备启动时按关系补
  const objectMembers = members.filter((row) => !row.startsWith('thread:'))
  assert.deepEqual(objectMembers, expected)
  for (const todo of after.todos) {
    const stored = store.object(m, todo.id) as unknown as Record<string, unknown>
    const { issue: _issue, updatedAt: _updated, ...shape } = todo
    for (const [key, value] of Object.entries(shape))
      assert.deepEqual(stored[key], value, `${todo.id}.${key}`)
    for (const gone of ['status', 'blockedBy', 'why', 'unverified', 'basis', 'checked'])
      assert.equal(gone in stored, false, `${todo.id} 不再有 ${gone}`)
  }
  const issue = (id: string) => store.issue(m, id) as unknown as Record<string, unknown>
  assert.equal(issue('X-4').outcome, 'done')
  assert.equal(issue('X-5').outcome, 'dropped')
  assert.equal(issue('X-1').outcome, undefined)
  assert.deepEqual((issue('X-2').wait as { on: string; what: string }).on, 'other')
  assert.match((issue('X-2').wait as { what: string }).what, /飞书后台/)
  // 有 GitHub 绑定的受阻等外部
  assert.equal((issue('X-3').wait as { on: string }).on, 'github')
  assert.equal('blockedReason' in issue('X-2'), false)
  // 跟进开关不再存在：都按开着
  assert.equal((issue('X-8').followUp as { state: string }).state, 'on')
  assert.equal('waitingOn' in (store.issueMeta(m, 'X-8') as Record<string, unknown>), false)
})

test('旧库快照升级：时间线回填只追加、标记 migrated，一次性事件的输入记下待发', (t) => {
  const { store } = upgraded(t)
  const events = store.db
    .prepare(
      'SELECT issue_id,object_id,kind,migrated FROM issue_events WHERE manager_id=? ORDER BY seq',
    )
    .all(m)
  assert.ok(events.length > 0)
  assert.ok(events.every((row) => row.migrated === 1))
  const kinds = (id: string) => events.filter((row) => row.issue_id === id).map((row) => row.kind)
  assert.ok(kinds('X-4').includes('edited'))
  assert.ok(kinds('X-1').includes('comment'))
  assert.equal(kinds('X-1').filter((kind) => kind === 'created').length, 1)
  assert.ok(kinds('X-1').includes('related_changed'))
  assert.ok(kinds('X-1').includes('created'))
  assert.ok(kinds('X-1').includes('item_created'))
  assert.ok(kinds('X-4').includes('item_resolved'))
  // 旧审计不删
  assert.ok(Number(store.db.prepare('SELECT count(*) n FROM issue_history').get()?.n) >= 2)
  assert.ok(Number(store.db.prepare('SELECT count(*) n FROM changes').get()?.n) >= 1)
  const pending = JSON.parse(
    String(store.db.prepare('SELECT body FROM issue_v2_pending WHERE manager_id=?').get(m)?.body),
  ) as ManagerIssueV2PendingInput
  const sample: ManagerIssueMigratedInput = after.migratedEvent
  assert.deepEqual(pending.decisions, sample.unassigned.decisions)
  assert.deepEqual(pending.requests, sample.unassigned.requests)
  assert.deepEqual(pending.todos, sample.unassigned.todos)
  assert.deepEqual(pending.waitingOnUser, sample.waitingOnUser)
  assert.deepEqual(pending.followUpResumed, sample.followUpResumed)
  assert.deepEqual(pending.blocked, sample.blocked)
  assert.deepEqual(pending.todosLostNotes, sample.todosLostNotes)
})

test('迁移失败整体回滚：库停在旧版本、旧数据原样', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'manager-issue-v2-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // 预先放一张同名表，让迁移建表失败
  const broken = dir
  writeManagerV1Snapshot(broken)
  const raw = new DatabaseSync(join(broken, 'manager.sqlite'))
  raw.exec('CREATE TABLE issue_state(x)')
  const before = raw
    .prepare('SELECT body FROM issues WHERE manager_id=? AND id=?')
    .get(m, 'X-4')?.body
  raw.close()
  assert.throws(() => openManagerDatabase(broken))
  const check = new DatabaseSync(join(broken, 'manager.sqlite'))
  assert.equal(
    Number(check.prepare('PRAGMA user_version').get()?.user_version),
    MANAGER_ISSUE_V1_SCHEMA_VERSION,
  )
  assert.equal(
    check.prepare('SELECT body FROM issues WHERE manager_id=? AND id=?').get(m, 'X-4')?.body,
    before,
  )
  assert.equal(
    check.prepare("SELECT 1 FROM sqlite_schema WHERE name='issue_members'").get(),
    undefined,
  )
  check.close()
})
