import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { statSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Worker } from 'node:worker_threads'
import { PNG } from 'pngjs'
import { TOOL_IMAGE_PREFIX } from '../../protocol/src/tool-images.mjs'
import { ImageStore } from '../src/tool-image-store.mjs'
import { ToolImages } from '../src/tool-images.mjs'

function png(width: number, height: number): string {
  const image = new PNG({ width, height })
  randomBytes(image.data.length).copy(image.data)
  return PNG.sync.write(image).toString('base64')
}
const live = (id: string, data: string) => ({
  threadId: 'thread',
  item: {
    type: 'mcpToolCall',
    id,
    tool: 'Read',
    server: 'test',
    status: 'completed',
    result: { content: [{ type: 'image', mimeType: 'image/png', data }] },
  },
})
/** 主线程最长停顿：WebSocket 的 pong 由主线程回，停多久心跳回应就晚多久 */
function stalls() {
  let last = performance.now()
  let worst = 0
  const timer = setInterval(() => {
    const now = performance.now()
    worst = Math.max(worst, now - last - 10)
    last = now
  }, 10)
  return () => {
    clearInterval(timer)
    return worst
  }
}

test('图片库正常关闭不报故障，打开失败仍记录一次原因', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'litch-tool-close-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const logs: string[] = []
  const open = (dir: string) =>
    new ToolImages(
      dir,
      () => true,
      (line) => logs.push(line),
    )
  const store = open(home)
  await store.close()
  assert.equal(store.enabled(), false)
  assert.deepEqual(
    logs.filter((line) => line.includes('工具图片库不可用')),
    [],
  )

  const failed = open(join(home, 'tool-images.sqlite'))
  await failed.read(TOOL_IMAGE_PREFIX + 'a'.repeat(64))
  await failed.close()
  assert.equal(logs.filter((line) => line.includes('工具图片库不可用')).length, 1)
})

test('图片库只在 worker 里打开：打开、存图、恢复、读原图时主线程不做任何同步 SQLite 调用', async () => {
  const home = await mkdtemp(join(tmpdir(), 'litch-tool-store-'))
  const calls: string[] = []
  const prepare = DatabaseSync.prototype.prepare
  const exec = DatabaseSync.prototype.exec
  DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string) {
    calls.push(sql)
    return prepare.call(this, sql)
  }
  DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
    calls.push(sql)
    return exec.call(this, sql)
  }
  let assets: ToolImages | null = null
  try {
    assets = new ToolImages(home, () => true)
    const frame: any = live('a', png(64, 48))
    await assets.decorate(frame, 'pi:')
    const id = frame.item.litchToolImages[0].id
    const history: any = { thread: { id: 'thread', turns: [{ items: [live('a', '').item] }] } }
    history.thread.turns[0].items[0].result.content = []
    await assets.decorate(history, 'pi:')
    assert.equal(history.thread.turns[0].items[0].litchToolImages[0].id, id)
    assert.equal((await assets.read(TOOL_IMAGE_PREFIX + id)).kind, 'ready')
    assert.deepEqual(calls, [], '主线程不能碰图片库')
  } finally {
    DatabaseSync.prototype.prepare = prepare
    DatabaseSync.prototype.exec = exec
    await assets?.close()
    await rm(home, { recursive: true, force: true })
  }
})

test('图片库被别的连接锁住 1.5 秒：主线程照常转，锁放开后图照常存好', async () => {
  const home = await mkdtemp(join(tmpdir(), 'litch-tool-lock-'))
  const assets = new ToolImages(home, () => true)
  try {
    // 先走一趟往返，确认库已经建好
    assert.equal((await assets.read(TOOL_IMAGE_PREFIX + 'a'.repeat(64))).kind, 'missing')
    const holder = new Worker(
      `const { DatabaseSync } = require('node:sqlite')
       const { parentPort, workerData } = require('node:worker_threads')
       const db = new DatabaseSync(workerData)
       db.exec('BEGIN EXCLUSIVE')
       parentPort.postMessage('locked')
       Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500)
       db.exec('COMMIT')
       db.close()`,
      { eval: true, workerData: join(home, 'tool-images.sqlite') },
    )
    const exited = new Promise((resolve) => holder.once('exit', resolve))
    await new Promise((resolve) => holder.once('message', resolve))
    const stop = stalls()
    const started = performance.now()
    const frame: any = live('locked', png(96, 64))
    await assets.decorate(frame, 'pi:')
    const waited = performance.now() - started
    const worst = stop()
    await exited
    assert.equal(frame.item.litchToolImages.length, 1)
    assert.deepEqual(frame.item.result.content, [])
    assert.ok(waited > 1000, `应等到锁放开才存好，实际 ${Math.round(waited)}ms`)
    assert.ok(worst < 300, `主线程最长停顿 ${Math.round(worst)}ms`)
  } finally {
    await assets.close()
    await rm(home, { recursive: true, force: true })
  }
})

test('旧布局的图片库整个换掉：原图和描述同行的旧文件不再被扫描', async () => {
  const home = await mkdtemp(join(tmpdir(), 'litch-tool-old-'))
  const path = join(home, 'tool-images.sqlite')
  const old = new DatabaseSync(path)
  old.exec(`PRAGMA auto_vacuum=INCREMENTAL;
    CREATE TABLE images(id TEXT PRIMARY KEY, data BLOB NOT NULL, meta TEXT NOT NULL, used INTEGER NOT NULL);
    CREATE TABLE items(key TEXT PRIMARY KEY, refs TEXT NOT NULL, used INTEGER NOT NULL);`)
  const insert = old.prepare('INSERT INTO images VALUES (?, ?, ?, ?)')
  for (let i = 0; i < 20; i++) insert.run(`${i}`.padStart(64, '0'), randomBytes(200_000), '{}', 1)
  old.close()
  assert.ok(statSync(path).size > 4_000_000)
  const store = new ImageStore(path)
  try {
    assert.ok(statSync(path).size < 100_000)
    const ro = new DatabaseSync(path, { readOnly: true })
    const columns = ro
      .prepare('SELECT name FROM pragma_table_info(?)')
      .all('images')
      .map((row) => row.name)
    assert.deepEqual(columns, ['id', 'meta', 'bytes', 'used'])
    ro.close()
  } finally {
    store.close()
    await rm(home, { recursive: true, force: true })
  }
})

test('上限按最近使用淘汰、分批让出；过期的图和绑定按 used 索引删除', async () => {
  const home = await mkdtemp(join(tmpdir(), 'litch-tool-evict-'))
  const path = join(home, 'tool-images.sqlite')
  const store = new ImageStore(path, 1_000_000)
  try {
    const id = (i: number) => `${i}`.padStart(64, '0')
    for (let i = 0; i < 12; i++) {
      assert.equal(store.insert(id(i), randomBytes(100_000), '{}'), true)
      // 第 0 张一直有人看：最近使用的不被淘汰
      store.read(id(0))
      while (store.evict()) {}
    }
    assert.equal(store.insert(id(11), randomBytes(10), '{}'), false, '同一张不重复记账')
    const left = (sql: string) => new DatabaseSync(path, { readOnly: true }).prepare(sql).all()
    const ids = left('SELECT id FROM images ORDER BY used').map((row) => String(row.id))
    assert.equal(ids.length, 9)
    assert.ok(ids.includes(id(0)))
    assert.ok(!ids.includes(id(1)) && !ids.includes(id(2)))
    assert.equal(left('SELECT count(*) AS n FROM blobs')[0]!.n, 9, '原图随描述一起删')
    assert.ok(store.read(id(0)) instanceof Uint8Array)
    store.bind([['old-item', '[]']])
    const rw = new DatabaseSync(path)
    rw.exec(`UPDATE images SET used = 1 WHERE id <> '${id(0)}'; UPDATE items SET used = 1`)
    rw.close()
    while (store.expire()) {}
    assert.deepEqual(
      left('SELECT id FROM images').map((row) => String(row.id)),
      [id(0)],
    )
    assert.equal(left('SELECT count(*) AS n FROM items')[0]!.n, 0)
    const plan = left('EXPLAIN QUERY PLAN SELECT id, bytes FROM images ORDER BY used LIMIT 32')
    assert.match(String(plan.map((row) => row.detail)), /COVERING INDEX images_used/)
  } finally {
    store.close()
    await rm(home, { recursive: true, force: true })
  }
})
