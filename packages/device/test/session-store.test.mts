// 会话树的库（sessions.sqlite）：旧版本的库按迁移升上来，已有的数据不丢。
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { initializeStoreFormat } from '../../shared/src/store-format.mjs'
import {
  openSessionDatabase,
  SESSION_MIGRATIONS,
  SESSION_SCHEMA_VERSION,
  SessionStore,
} from '../src/session-store.mjs'
import { tempDir } from './helpers.mjs'

test('SESSION-STORE-TOOLS：最终创建请求登记，分叉按原生继承或适配器替换，恢复不补装', () => {
  const dir = tempDir()
  const db = openSessionDatabase(dir)
  try {
    const store = new SessionStore(db)
    const tools = [{ name: 'client' }, { name: 'device-injected' }]
    const born = (id: string) => ({ thread: { id } })
    store.rememberCreatedTools('thread/start', { dynamicTools: tools }, born('parent'), true)
    assert.deepEqual(store.tools('parent'), tools)
    for (const native of [true, false]) {
      const id = `inherited-${native}`
      store.rememberCreatedTools('thread/fork', { threadId: 'parent' }, born(id), native)
      assert.deepEqual(store.tools(id), tools)
    }
    const fork = { threadId: 'parent', dynamicTools: [{ name: 'replacement' }] }
    store.rememberCreatedTools('thread/fork', fork, born('native'), true)
    assert.deepEqual(store.tools('native'), tools)
    store.rememberCreatedTools('thread/fork', fork, born('adapter'), false)
    assert.deepEqual(store.tools('adapter'), fork.dynamicTools)
    store.rememberCreatedTools('thread/start', {}, born('empty'), true)
    assert.equal(store.tools('empty'), null)
    store.rememberCreatedTools('thread/start', { dynamicTools: [] }, born('explicit-empty'), true)
    assert.deepEqual(store.tools('explicit-empty'), [])
    store.rememberCreatedTools('thread/resume', { dynamicTools: tools }, born('old'), true)
    store.rememberCreatedTools('thread/fork', { threadId: 'unknown' }, born('unknown'), true)
    assert.equal(store.tools('old'), null)
    assert.equal(store.tools('unknown'), null)
    store.rememberCreatedTools('thread/start', { dynamicTools: tools }, {}, true)
    assert.equal(store.tools('undefined'), null)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('SESSION-STORE-DIRECT：直接启动额度持久化、原子预占，失败退还；其他父会话和回合不互占', () => {
  const dir = tempDir()
  let db = openSessionDatabase(dir)
  try {
    let store = new SessionStore(db)
    for (let i = 0; i < 16; i++) assert.equal(store.reserveDirectStart('parent', 'turn', 16), true)
    assert.equal(store.reserveDirectStart('parent', 'turn', 16), false)
    store.holdChildStart('created', 'parent')
    db.close()
    db = openSessionDatabase(dir)
    store = new SessionStore(db)
    assert.deepEqual(store.childStarts(), [{ threadId: 'created', parentId: 'parent' }])
    store.dropChildStart('created')
    assert.deepEqual(store.childStarts(), [])
    assert.equal(store.reserveDirectStart('parent', 'turn', 16), false, '设备重启不清零')
    store.releaseDirectStart('parent', 'turn')
    assert.equal(store.reserveDirectStart('parent', 'turn', 16), true)
    assert.equal(store.reserveDirectStart('parent', 'turn', 16), false)
    assert.equal(store.reserveDirectStart('other', 'turn', 16), true)
    assert.equal(store.reserveDirectStart('parent', 'next', 16), true)
    store.dropDirectStarts('parent')
    assert.equal(store.reserveDirectStart('parent', 'turn', 16), true)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('SESSION-STORE-001：第 1 版的库升上来：从提案开始过的子会话补上 proposalId，提案多出 widerSandbox 一列', () => {
  const dir = tempDir()
  try {
    const old = new DatabaseSync(join(dir, 'sessions.sqlite'))
    initializeStoreFormat(old)
    old.exec(SESSION_MIGRATIONS[0] as string)
    old.exec('PRAGMA user_version=1')
    old.exec(`INSERT INTO lineage(thread_id, parent_thread_id, harness, kind, origin, title, prompt, wake_parent, created_at)
      VALUES('c1', 'p1', 'pi', 'fresh', 'proposal', '提案起的', '做事', 1, 10),
            ('c2', 'p1', 'pi', 'fresh', 'model', '直接起的', '做事', 1, 11)`)
    old.exec(`INSERT INTO proposals(id, thread_id, title, prompt, kind, wake_parent, status, created_at, expires_at, started_thread_id)
      VALUES('pr1', 'p1', '提案起的', '做事', 'fresh', 1, 'started', 5, 99, 'c1'),
            ('pr2', 'p1', '还挂着', '做事', 'fresh', 1, 'pending', 6, 99, NULL)`)
    old.close()
    const db = openSessionDatabase(dir)
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, SESSION_SCHEMA_VERSION)
    const store = new SessionStore(db)
    assert.equal(store.parentOf('c1')?.proposalId, 'pr1')
    assert.equal(store.parentOf('c2')?.proposalId, undefined)
    const pending = store.pending('p1')
    assert.equal(pending.length, 1)
    assert.equal(pending[0]?.widerSandbox, undefined)
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('SESSION-STORE-002：第 2 版的库升上来：提案多出了结时间、回合、调用三列，过期的旧提案按到期时间补上了结时间', () => {
  const dir = tempDir()
  try {
    const old = new DatabaseSync(join(dir, 'sessions.sqlite'))
    initializeStoreFormat(old)
    old.exec(SESSION_MIGRATIONS[0] as string)
    old.exec(SESSION_MIGRATIONS[1] as string)
    old.exec('PRAGMA user_version=2')
    old.exec(`INSERT INTO proposals(id, thread_id, title, prompt, kind, wake_parent, status, created_at, expires_at, started_thread_id)
      VALUES('pr1', 'p1', '开始了', '做事', 'fresh', 1, 'started', 5, 99, 'c1'),
            ('pr2', 'p1', '过期了', '做事', 'fresh', 1, 'expired', 6, 77, NULL),
            ('pr3', 'p1', '还挂着', '做事', 'fresh', 1, 'pending', 7, 4000000000, NULL)`)
    old.close()
    const db = openSessionDatabase(dir)
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, SESSION_SCHEMA_VERSION)
    const store = new SessionStore(db)
    const of = (id: string) => {
      const one = store.proposal(id)
      return [one?.status, one?.settledAt, one?.turnId, one?.callId]
    }
    assert.deepEqual(of('pr1'), ['started', null, null, null])
    assert.deepEqual(of('pr2'), ['expired', 77, null, null])
    assert.deepEqual(of('pr3'), ['pending', null, null, null])
    // 新提的带回合、调用；撤回入库、记了结时间；同一回合数得出来
    store.addProposal({
      id: 'pr4',
      threadId: 'p1',
      title: '新的',
      prompt: '做事',
      harness: null,
      model: null,
      cwd: null,
      kind: 'fresh',
      wakeParent: true,
      createdAt: 8,
      expiresAt: 4000000000,
      turnId: 't1',
      callId: 'call-1',
    })
    assert.equal(store.countInTurn('p1', 't1'), 1)
    assert.ok(store.settleProposal('pr4', 'withdrawn', null))
    assert.equal(store.settleProposal('pr4', 'dismissed', null), false, '了结过的不再改')
    const withdrawn = store.proposal('pr4')
    assert.deepEqual(
      [withdrawn?.status, withdrawn?.turnId, withdrawn?.callId],
      ['withdrawn', 't1', 'call-1'],
    )
    assert.ok((withdrawn?.settledAt ?? 0) > 1_000_000_000)
    assert.deepEqual(
      store.recent('p1', 2).map((one) => one.id),
      ['pr4', 'pr3'],
    )
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('SESSION-STORE-003：第 5 版的库升上来：提案多出背景一列，旧提案是空串；新提的背景存得进、读得回，重开库还在', () => {
  const dir = tempDir()
  try {
    const old = new DatabaseSync(join(dir, 'sessions.sqlite'))
    initializeStoreFormat(old)
    for (const step of SESSION_MIGRATIONS.slice(0, 5)) old.exec(step)
    old.exec('PRAGMA user_version=5')
    old.exec(`INSERT INTO proposals(id, thread_id, title, prompt, kind, wake_parent, status, created_at, expires_at, started_thread_id)
      VALUES('pr1', 'p1', '旧的', '做事', 'fresh', 1, 'pending', 5, 4000000000, NULL)`)
    old.close()
    const db = openSessionDatabase(dir)
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, SESSION_SCHEMA_VERSION)
    const store = new SessionStore(db)
    assert.equal(store.proposal('pr1')?.background, '')
    const added = store.addProposal({
      id: 'pr2',
      threadId: 'p1',
      title: '新的',
      prompt: '补集成测试。',
      background: '这一轮在给订单服务补测试，单测已经齐了。',
      harness: null,
      model: null,
      cwd: null,
      kind: 'fresh',
      wakeParent: true,
      createdAt: 8,
      expiresAt: 4000000000,
    })
    assert.equal(added.background, '这一轮在给订单服务补测试，单测已经齐了。')
    db.close()
    const again = new SessionStore(openSessionDatabase(dir))
    const back = again.proposal('pr2')
    assert.deepEqual(
      [back?.prompt, back?.background],
      ['补集成测试。', '这一轮在给订单服务补测试，单测已经齐了。'],
    )
    assert.deepEqual(
      again.pending('p1').map((one) => [one.id, one.background]),
      [
        ['pr1', ''],
        ['pr2', '这一轮在给订单服务补测试，单测已经齐了。'],
      ],
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('SESSION-STORE-004：上一版的库升上来：提案多出 effort 一列，旧提案是 null；新提的存得进、读得回', () => {
  const dir = tempDir()
  try {
    const old = new DatabaseSync(join(dir, 'sessions.sqlite'))
    initializeStoreFormat(old)
    const previous = SESSION_SCHEMA_VERSION - 1
    for (const step of SESSION_MIGRATIONS.slice(0, previous)) old.exec(step)
    old.exec(`PRAGMA user_version=${previous}`)
    old.exec(`INSERT INTO proposals(id, thread_id, title, prompt, kind, wake_parent, status, created_at, expires_at, started_thread_id)
      VALUES('pr1', 'p1', '旧的', '做事', 'fresh', 1, 'pending', 5, 4000000000, NULL)`)
    old.close()
    const store = new SessionStore(openSessionDatabase(dir))
    assert.equal(store.proposal('pr1')?.effort, null)
    const added = store.addProposal({
      id: 'pr2',
      threadId: 'p1',
      title: '新的',
      prompt: '补集成测试。',
      harness: null,
      model: null,
      effort: 'high',
      cwd: null,
      kind: 'fresh',
      wakeParent: true,
      createdAt: 8,
      expiresAt: 4000000000,
    })
    assert.equal(added.effort, 'high')
    assert.equal(store.proposal('pr2')?.effort, 'high')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('SESSION-STORE-005：上一版的库升上来：用户 @ 过的、派出过子会话的两边都算发过消息，mentions 表去掉', () => {
  const dir = tempDir()
  try {
    const old = new DatabaseSync(join(dir, 'sessions.sqlite'))
    initializeStoreFormat(old)
    const previous = SESSION_MIGRATIONS.findIndex((step) => step.includes('DROP TABLE mentions'))
    for (const step of SESSION_MIGRATIONS.slice(0, previous)) old.exec(step)
    old.exec(`PRAGMA user_version=${previous}`)
    old.exec(
      `INSERT INTO mentions(thread_id, mentioned_id, created_at) VALUES('z1', 'a1', 5), ('a1', 'z1', 6)`,
    )
    old.exec(`INSERT INTO lineage(thread_id, parent_thread_id, harness, kind, origin, title, prompt, wake_parent, created_at)
      VALUES('c1', 'p1', 'pi', 'fresh', 'model', '子', '做事', 1, 10)`)
    old.close()
    const db = openSessionDatabase(dir)
    const store = new SessionStore(db)
    assert.equal(store.contacted('a1', 'z1'), true)
    assert.equal(store.contacted('z1', 'a1'), true)
    assert.equal(store.contacted('p1', 'c1'), true)
    assert.equal(store.contacted('c1', 'z1'), false)
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='mentions'").get()?.n,
      0,
    )
    store.addContact('x', 'c1')
    assert.equal(store.contacted('c1', 'x'), true)
    store.dropContacts('c1')
    assert.equal(store.contacted('p1', 'c1'), false)
    assert.equal(store.contacted('x', 'c1'), false)
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('SESSION-STORE-006：代答来源和非秘密答案落库，重开可读，删除会话可清掉', () => {
  const dir = tempDir()
  try {
    const db = openSessionDatabase(dir)
    const store = new SessionStore(db)
    store.recordResponse({
      id: 'audit1',
      requestId: 'token1',
      threadId: 'child',
      turnId: 't1',
      sourceThreadId: 'parent',
      sourceTitle: '经理',
      parent: true,
      kind: 'question',
      title: '改哪些目录',
      answer: { answers: { q: ['src'] } },
      at: 123,
    })
    db.close()
    const reopened = openSessionDatabase(dir)
    const next = new SessionStore(reopened)
    assert.equal(next.responses('child')[0]?.sourceTitle, '经理')
    assert.deepEqual(next.responses('child')[0]?.answer, { answers: { q: ['src'] } })
    next.dropResponses('child')
    assert.deepEqual(next.responses('child'), [])
    reopened.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('回报来源回合与截断标记重启后保留', () => {
  const dir = tempDir()
  let db = openSessionDatabase(dir)
  try {
    let store = new SessionStore(db)
    store.addNote(
      'parent',
      {
        threadId: 'child',
        turnId: 'original',
        truncated: true,
        title: '报告',
        status: 'completed',
        excerpt: '摘要',
      },
      false,
    )
    db.close()
    db = openSessionDatabase(dir)
    store = new SessionStore(db)
    const note = store.notes('parent')[0]
    assert.equal(note?.turnId, 'original')
    assert.equal(note?.truncated, true)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('会话工具名记在内存里：列会话不再每行读整份清单，改了、删了立刻跟上', () => {
  const dir = tempDir()
  const db = openSessionDatabase(dir)
  try {
    const store = new SessionStore(db)
    const big = { description: 'x'.repeat(50_000), inputSchema: { type: 'object' } }
    store.setTools('t', [
      { type: 'namespace', name: 'litch_sessions', tools: [big] },
      { name: 'plain' },
    ])
    let reads = 0
    const tools = store.tools.bind(store)
    store.tools = (threadId) => {
      reads++
      return tools(threadId)
    }
    const heads = store.toolHeads('t')
    assert.deepEqual(heads, [
      { name: 'litch_sessions', type: 'namespace' },
      { name: 'plain', type: '' },
    ])
    for (let i = 0; i < 20; i++) assert.equal(store.toolHeads('t'), heads)
    assert.equal(store.toolHeads('none'), null)
    assert.equal(store.toolHeads('none'), null)
    assert.equal(reads, 2, '每个会话只读一次库')
    store.setTools('t', [{ name: 'other' }])
    assert.deepEqual(store.toolHeads('t'), [{ name: 'other', type: '' }])
    store.dropTools('t')
    assert.equal(store.toolHeads('t'), null)
    store.setTools('gone', [{ name: 'x' }])
    assert.equal(store.toolHeads('gone')?.length, 1)
    assert.equal(
      store.pruneTools(() => false),
      1,
    )
    assert.equal(store.toolHeads('gone'), null)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
