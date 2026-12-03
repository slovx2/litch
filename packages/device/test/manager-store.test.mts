import assert from 'node:assert/strict'
import { closeSync, mkdtempSync, openSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { MANAGER_TOOLS, managerRoleRules } from '../../protocol/src/client-tools-manager.mjs'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  type Manager,
} from '../../protocol/src/manager.mjs'
import { parseSessionEvent } from '../../protocol/src/session-tree.mjs'
import { ManagerBoardWriter } from '../src/manager-board.mjs'
import { MANAGER_SCHEMA_VERSION, ManagerStore, openManagerDatabase } from '../src/manager-store.mjs'
import { MANAGER_V9_SQL } from './fixtures/manager-v9.mjs'

// 历史迁移测试从冻结的旧表结构起步，避免预先建出正在测试的新增表。
function preExternalStore(dir: string): ManagerStore {
  const path = join(dir, 'manager.sqlite')
  closeSync(openSync(path, 'wx', 0o600))
  const db = new DatabaseSync(path)
  db.exec(MANAGER_V9_SQL)
  return new ManagerStore(db)
}

const manager = (id: string): Manager => ({
  id,
  threadId: `${id}-thread`,
  name: '',
  scope: 'test',
  cwd: '/tmp',
  harness: 'pi',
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
})

test('时间线没有独立写入工具；概览停用不影响审计契约', () => {
  assert.equal(
    MANAGER_TOOLS.tools.some((tool) => /timeline|activity/.test(tool.name)),
    false,
  )
  assert.doesNotMatch(managerRoleRules(''), /maintain.*timeline/i)
})

test('现状：1000 字符边界、拒绝时报告长度、历史不截断、提示词要求维护', () => {
  const dir = mkdtempSync(join(tmpdir(), 'manager-situation-'))
  const db = new ManagerStore(openManagerDatabase(dir))
  try {
    db.saveManager(manager('a'))
    const writer = new ManagerBoardWriter(db, () => false)
    const text = '😀'.repeat(1000)
    writer.tool('a', 'status', { text })
    assert.equal(db.situation('a')?.text, text)
    assert.throws(() => writer.tool('a', 'status', { text: `${text}中` }), /1001.*1000/)
    assert.equal(db.situation('a')?.text, text)
    db.saveSituation('a', { text: '旧'.repeat(1200), at: 1 })
    assert.equal(db.situation('a')?.text.length, 1200)
    assert.match(managerRoleRules(''), /Maintain the situation.*status/)
    assert.match(managerRoleRules(''), /1000 Unicode characters/)
    assert.match(managerRoleRules(''), /Markdown sections/)
    assert.match(managerRoleRules(''), /"### 正在做", "### 等你", "### 接下来"/)
    assert.match(
      managerRoleRules(''),
      /Omit any section with no content; optionally add "### 风险"/,
    )
    assert.match(managerRoleRules(''), /each item on one line, about 40 characters or fewer/)
    assert.match(managerRoleRules(''), /bold its opening keyword/)
    assert.match(managerRoleRules(''), /#X-n \/ #D-n board references instead of repeating/)
    assert.match(
      managerRoleRules(''),
      /Do not write long paragraphs, tables, code blocks, or level-1 or level-2 headings/,
    )
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('经理库：迁移、重开、计数隔离和事务回滚，不删审计记录', () => {
  const dir = mkdtempSync(join(tmpdir(), 'manager-store-'))
  let store = new ManagerStore(openManagerDatabase(dir))
  try {
    assert.equal(
      store.db.prepare('PRAGMA user_version').get()?.user_version,
      MANAGER_SCHEMA_VERSION,
    )
    store.saveManager(manager('a'))
    store.saveManager(manager('b'))
    const writer = new ManagerBoardWriter(store, () => false)
    const first = writer.tool('a', 'add', {
      kind: 'decision',
      decision: { title: '选择？', background: '背景' },
    }) as any
    assert.equal(first.id, 'D-1')
    assert.equal(
      (
        writer.tool('b', 'add', {
          kind: 'decision',
          decision: { title: '另一个', background: '' },
        }) as any
      ).id,
      'D-1',
    )
    const count = store.changes('a').length
    assert.throws(() =>
      writer.tool('a', 'add', {
        kind: 'decision',
        decision: { title: '无效', background: '', recommend: 'missing' },
      }),
    )
    assert.equal(store.changes('a').length, count)
    assert.equal(
      (
        writer.tool('a', 'add', {
          kind: 'decision',
          decision: { title: '继续', background: '' },
        }) as any
      ).id,
      'D-2',
    )
    writer.tool('a', 'close', {
      kind: 'decision',
      id: 'D-1',
      status: 'withdrawn',
      reason: '范围变化',
    })
    writer.reopen('a', 'D-1')
    assert.equal(store.object('a', 'D-1')?.revision, 3)
    const history = store.changes('a')
    assert.equal(history[0]?.before?.status, 'withdrawn')
    store.close()
    store = new ManagerStore(openManagerDatabase(dir))
    assert.deepEqual(store.changes('a'), history)
    assert.equal(store.object('a', 'D-1')?.revision, 3)
    assert.equal(
      (
        new ManagerBoardWriter(store, () => false).todoTool('a', 'todo_add', {
          title: '待办',
        }) as any
      ).todo.id,
      'I-1',
    )
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('经理库：未来版本拒绝打开且不改版本和已有内容', () => {
  const dir = mkdtempSync(join(tmpdir(), 'manager-future-'))
  const store = new ManagerStore(openManagerDatabase(dir))
  store.saveManager(manager('a'))
  store.db.exec('PRAGMA user_version=999')
  store.close()
  try {
    assert.throws(() => openManagerDatabase(dir), /拒绝打开/)
    const db = new DatabaseSync(join(dir, 'manager.sqlite'), { readOnly: true })
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 999)
    assert.equal(db.prepare('SELECT count(*) AS count FROM managers').get()?.count, 1)
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('经理工具：字段和引用校验、修订号、核对、关闭、口头答复与只读', () => {
  const dir = mkdtempSync(join(tmpdir(), 'manager-write-'))
  const store = new ManagerStore(openManagerDatabase(dir))
  try {
    store.saveManager(manager('a'))
    const writer = new ManagerBoardWriter(store, (_, id) => id === 'line')
    const call = (tool: string, args: unknown) => writer.tool('a', tool, args) as any
    const todo = (tool: string, args: unknown) => writer.todoTool('a', tool, args) as any
    todo('todo_add', { title: '待办', owner: { kind: 'line', threadId: 'line' } })
    call('add', {
      kind: 'decision',
      decision: {
        title: '选择',
        background: '',
        options: [{ id: 'yes', label: '同意', description: '' }],
        recommend: 'yes',
      },
    })
    // 决策不再有 blocks；待办负责线必须属于本经理、状态只有 open/done/dropped
    assert.throws(() =>
      call('add', {
        kind: 'decision',
        decision: { title: '阻塞', background: '', blocks: ['I-1'] },
      }),
    )
    assert.throws(() =>
      todo('todo_add', { title: '错误归属', owner: { kind: 'line', threadId: 'other' } }),
    )
    assert.throws(() =>
      todo('todo_update', { id: 'I-1', revision: 1, patch: { state: 'blocked' } }),
    )
    assert.throws(() =>
      call('update', { kind: 'decision', id: 'D-1', patch: { id: 'D-9' }, why: '伪造' }),
    )
    assert.throws(
      () => todo('todo_update', { id: 'I-1', revision: 1, patch: { state: 'dropped' } }),
      /reason/,
    )
    assert.throws(() => todo('todo_update', { id: 'I-1', revision: 9, patch: { title: '旧版本' } }))
    assert.equal(
      call('verify', { id: 'D-1', commit: 'abc', why: '读过代码' }).object.checked.commit,
      'abc',
    )
    assert.equal(
      todo('todo_update', { id: 'I-1', revision: 1, patch: { state: 'done' } }).todo.state,
      'done',
    )
    // 待办没有“用户”负责人：用户要做的事是请你做或建议卡
    assert.throws(() => todo('todo_add', { title: '用户待办', owner: { kind: 'user' } }))
    assert.throws(() =>
      todo('todo_update', { id: 'I-1', revision: 2, patch: { owner: { kind: 'user' } } }),
    )
    const answered = call('answer', { id: 'D-1', optionId: 'yes', text: '照办' }).object
    assert.equal(answered.answer.by, 'user-conversation')
    assert.throws(() =>
      call('close', { kind: 'decision', id: 'D-1', status: 'expired', reason: '结束' }),
    )
    assert.throws(() => writer.reopen('a', 'D-1'))
    call('status', { text: '已完成' })
    assert.equal(store.situation('a')?.text, '已完成')
    store.saveManager({ ...manager('a'), status: 'ended' })
    assert.equal(call('get', { id: 'D-1' }).object.status, 'answered')
    for (const [tool, args] of [
      ['status', { text: '覆盖' }],
      ['verify', { id: 'D-1', commit: null, why: '改' }],
    ] as const)
      assert.throws(() => call(tool, args), /read-only/)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('答复：部分成功、重复条目全拒、revision 冲突、事务内持久事件和重试去重', () => {
  const dir = mkdtempSync(join(tmpdir(), 'manager-answers-'))
  const store = new ManagerStore(openManagerDatabase(dir))
  try {
    store.saveManager(manager('a'))
    const writer = new ManagerBoardWriter(store, () => false)
    for (let i = 0; i < 4; i++)
      writer.tool('a', 'add', {
        kind: 'decision',
        decision: { title: `决策 ${i}`, background: '' },
      })
    writer.tool('a', 'update', {
      kind: 'decision',
      id: 'D-2',
      patch: { background: '变了' },
      why: '新证据',
    })
    const answer = (id: number) => ({
      decisionId: `D-${id}`,
      revision: 1,
      optionId: null,
      text: '答复',
    })
    const result = writer.answers('a', [answer(1), answer(2), answer(3), answer(3), answer(9)])
    assert.deepEqual(
      result.accepted.map((one) => one.id),
      ['D-1'],
    )
    assert.deepEqual(
      result.rejected.map((one) => one.code),
      ['decisionConflict', 'invalidAnswer', 'invalidAnswer', 'unknownDecision'],
    )
    assert.equal(result.delivery, 'queued')
    assert.equal(store.deliveries().length, 1)
    const event = parseSessionEvent(store.deliveries()[0]?.text ?? '').event
    assert.equal(event?.kind, 'manager-answers')
    assert.deepEqual(
      event?.manager?.answers?.map((one) => one.decisionId),
      ['D-1'],
    )
    assert.equal(writer.answers('a', [answer(1)]).delivery, 'none')
    assert.equal(store.deliveries().length, 1)
    const enqueue = store.enqueue.bind(store)
    store.enqueue = () => {
      throw new Error('写入失败')
    }
    assert.throws(() => writer.answers('a', [answer(4)]), /写入失败/)
    assert.equal((store.object('a', 'D-4') as { status?: string } | null)?.status, 'open')
    store.enqueue = enqueue
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('经理库从版本 1 升级：保留看板、历史、编号和待投递事件，增加收尾绑定表', () => {
  const dir = mkdtempSync(join(tmpdir(), 'manager-upgrade-'))
  let store = preExternalStore(dir)
  try {
    store.saveManager(manager('a'))
    const writer = new ManagerBoardWriter(store, () => false)
    writer.tool('a', 'add', {
      kind: 'decision',
      decision: { title: '迁移前的问题', background: '' },
    })
    writer.answers('a', [{ decisionId: 'D-1', revision: 1, optionId: null, text: '保留' }])
    const changes = store.changes('a')
    const events = store.deliveries('a')
    store.db.exec(
      'DROP TABLE endings; DROP TABLE questions; DROP TABLE suggestion_reviews; DROP TABLE manager_reports; DROP TABLE manager_suggestion_versions; DROP TABLE manager_relations; DROP TABLE manager_reset_requests; DROP TABLE manager_resets; DROP TABLE manager_history; DROP TABLE issues; DROP TABLE issue_comments; DROP TABLE issue_notifications; DROP TABLE issue_idempotency; DROP TABLE issue_meta; DROP TABLE issue_history; PRAGMA user_version=1',
    )
    store.close()
    store = new ManagerStore(openManagerDatabase(dir))
    assert.deepEqual(store.changes('a'), changes)
    assert.deepEqual(store.deliveries('a'), events)
    assert.equal((store.object('a', 'D-1') as { status?: string } | null)?.status, 'answered')
    assert.equal(store.nextId('a', 'D'), 'D-2')
    store.beginEnding('a', 'end-event', '收尾')
    store.setEndingTurn('a', 'end-turn')
    assert.deepEqual(store.ending('a'), { eventId: 'end-event', text: '收尾', turnId: 'end-turn' })
    assert.equal(
      store.db.prepare('PRAGMA user_version').get()?.user_version,
      MANAGER_SCHEMA_VERSION,
    )
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('经理库 v4 升 v6 保留看板、问答与审核，报告重开后仍在', () => {
  const dir = mkdtempSync(join(tmpdir(), 'manager-v6-'))
  let store = preExternalStore(dir)
  try {
    store.saveManager(manager('keep'))
    const writer = new ManagerBoardWriter(store, () => false)
    writer.tool('keep', 'add', {
      kind: 'decision',
      decision: { title: '旧决策', background: '不能丢' },
    })
    store.saveSuggestionReview('keep', 'proposal', { state: 'endorsed', reason: '保留', at: 1 })
    store.db.exec(
      'DROP TABLE manager_reports; DROP TABLE manager_suggestion_versions; DROP TABLE manager_relations; DROP TABLE manager_reset_requests; DROP TABLE manager_resets; DROP TABLE manager_history; DROP TABLE issues; DROP TABLE issue_comments; DROP TABLE issue_notifications; DROP TABLE issue_idempotency; DROP TABLE issue_meta; DROP TABLE issue_history; PRAGMA user_version=4',
    )
    store.close()
    store = new ManagerStore(openManagerDatabase(dir))
    assert.equal(store.object('keep', 'D-1')?.title, '旧决策')
    assert.equal(store.suggestionReview('keep', 'proposal')?.reason, '保留')
    store.savePublishedReport('keep', {
      id: 'P-1',
      title: '报告',
      body: '内容',
      revision: 2,
      readRevision: 1,
      createdAt: 1,
      updatedAt: 2,
    })
    store.close()
    store = new ManagerStore(openManagerDatabase(dir))
    assert.equal(store.publishedReports('keep')[0]?.readRevision, 1)
    assert.equal(
      store.db.prepare('PRAGMA user_version').get()?.user_version,
      MANAGER_SCHEMA_VERSION,
    )
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
