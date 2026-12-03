// 工具图片库的 worker：库只在这个线程里打开，设备主线程不碰它。
// 慢盘、内存紧张的机器上一次读库可以等几秒到几十秒，放在主线程会把心跳、别的请求一起卡住。
//
// 表的布局让常用操作不经过原图：
//   images：每张图的描述、字节数、最近使用时间（小行，按 used 有覆盖索引）
//   blobs：原图本身，只有读原图、删图时才碰
//   items：条目到图片的绑定
// 回收只看 images 上的索引，新图进来时按内存里的总量判断要不要淘汰，不再统计整张表。
import { chmodSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'

const MAX_BYTES = 512 * 1024 * 1024
const MAX_AGE = 30 * 86400_000
const MAX_ITEMS = 10_000
/** 表结构的版本；不是这个版本的库整个换掉 */
const SCHEMA = 2
/** 一次事务最多删多少张，删完让出线程，排着的请求不必等整轮回收 */
const BATCH = 32

export type StoreRequest =
  | { id: number; op: 'refs'; keys: string[] }
  | { id: number; op: 'meta'; image: string }
  | { id: number; op: 'insert'; image: string; data: Uint8Array; meta: string }
  | { id: number; op: 'bind'; rows: [string, string][] }
  | { id: number; op: 'read'; image: string }
  | { id: number; op: 'close' }

export type StoreReply = { id: number; ms: number } & (
  | { ok: true; value: unknown }
  | { ok: false; error: string }
)

/**
 * 打开图片库。旧布局（0.53 及以前：原图和描述在同一行，描述排在原图之后）直接删掉重建：
 * 读描述要顺着原图的溢出页走完，回收要整库扫描；就地改造得把整个文件读一遍、
 * 磁盘上临时多占一份，正是慢盘、满盘的机器最承受不起的。工具结果里仍带原图的历史，
 * 下次打开时会重新存进来。
 */
export function openImageStore(path: string): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  let db = new DatabaseSync(path)
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
  const tables = Number(db.prepare('SELECT count(*) AS n FROM sqlite_master').get()?.n)
  if (version !== SCHEMA && tables > 0) {
    db.close()
    for (const suffix of ['', '-journal', '-wal', '-shm'])
      if (existsSync(path + suffix)) rmSync(path + suffix)
    db = new DatabaseSync(path)
  }
  chmodSync(path, 0o600)
  db.exec(`PRAGMA auto_vacuum=INCREMENTAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS images(id TEXT PRIMARY KEY, meta TEXT NOT NULL, bytes INTEGER NOT NULL, used INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS images_used ON images(used, bytes, id);
    CREATE TABLE IF NOT EXISTS blobs(id TEXT PRIMARY KEY, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS items(key TEXT PRIMARY KEY, refs TEXT NOT NULL, used INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS items_used ON items(used);
    PRAGMA user_version=${SCHEMA};`)
  return db
}

export class ImageStore {
  private readonly db: DatabaseSync
  /** images 里登记的总字节数（原图加描述），新图进来时据此判断要不要淘汰 */
  private total: number
  private readonly maxBytes: number
  constructor(path: string, maxBytes = MAX_BYTES) {
    this.maxBytes = maxBytes
    this.db = openImageStore(path)
    this.total = this.sum()
  }
  private sum(): number {
    return Number(this.db.prepare('SELECT coalesce(sum(bytes),0) AS n FROM images').get()?.n)
  }
  private transaction<T>(run: () => T): T {
    this.db.exec('BEGIN')
    try {
      const value = run()
      this.db.exec('COMMIT')
      return value
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  /** 条目键对应的图片（带描述）；没有绑定的键不出现，绑定了但图已被回收的是空数组 */
  refs(keys: string[]): Record<string, unknown[]> {
    const item = this.db.prepare('SELECT refs FROM items WHERE key = ?')
    const image = this.db.prepare('SELECT meta FROM images WHERE id = ?')
    return this.transaction(() => {
      const found: Record<string, unknown[]> = {}
      for (const key of new Set(keys)) {
        const row = item.get(key)
        if (!row) continue
        found[key] = (JSON.parse(String(row.refs)) as { id: string; tool: string }[]).flatMap(
          (ref) => {
            const saved = image.get(ref.id)
            return saved ? [{ ...JSON.parse(String(saved.meta)), tool: ref.tool }] : []
          },
        )
      }
      return found
    })
  }
  meta(id: string): unknown {
    const row = this.db.prepare('SELECT meta FROM images WHERE id = ?').get(id)
    return row ? JSON.parse(String(row.meta)) : null
  }
  /** 存一张新图；超出上限时由调用方随后调 evict */
  insert(id: string, data: Uint8Array, meta: string): boolean {
    const bytes = data.length + meta.length
    const added = this.transaction(() => {
      const row = this.db
        .prepare('INSERT OR IGNORE INTO images VALUES (?, ?, ?, ?)')
        .run(id, meta, bytes, Date.now())
      if (!row.changes) return false
      this.db.prepare('INSERT OR REPLACE INTO blobs VALUES (?, ?)').run(id, data)
      return true
    })
    if (added) this.total += bytes
    return added
  }
  bind(rows: [string, string][]): void {
    const now = Date.now()
    const put = this.db.prepare('INSERT OR REPLACE INTO items VALUES (?, ?, ?)')
    this.transaction(() => {
      for (const [key, refs] of rows) put.run(key, refs, now)
    })
  }
  read(id: string): Uint8Array | null {
    const row = this.db
      .prepare(
        'SELECT data FROM blobs WHERE id = ? AND EXISTS (SELECT 1 FROM images WHERE id = ? AND used >= ?)',
      )
      .get(id, id, Date.now() - MAX_AGE)
    if (!row || !(row.data instanceof Uint8Array)) return null
    this.db.prepare('UPDATE images SET used = ? WHERE id = ?').run(Date.now(), id)
    return row.data
  }
  private drop(ids: string[]): void {
    const image = this.db.prepare('DELETE FROM images WHERE id = ?')
    const blob = this.db.prepare('DELETE FROM blobs WHERE id = ?')
    this.transaction(() => {
      for (const id of ids) {
        image.run(id)
        blob.run(id)
      }
    })
  }
  /** 按最近使用时间淘汰一批；还超上限返回 true，调用方让出线程后再来 */
  evict(): boolean {
    if (this.total <= this.maxBytes) return false
    const rows = this.db
      .prepare('SELECT id, bytes FROM images ORDER BY used LIMIT ?')
      .all(BATCH) as { id: string; bytes: number }[]
    const ids: string[] = []
    for (const row of rows) {
      if (this.total <= this.maxBytes) break
      ids.push(String(row.id))
      this.total -= Number(row.bytes)
    }
    if (!rows.length) this.total = this.sum()
    else this.drop(ids)
    this.db.exec('PRAGMA incremental_vacuum(256)')
    return this.total > this.maxBytes && rows.length > 0
  }
  /** 删一批过期的图和多出来的绑定；还有剩的返回 true */
  expire(): boolean {
    const cutoff = Date.now() - MAX_AGE
    const rows = this.db
      .prepare('SELECT id, bytes FROM images WHERE used < ? ORDER BY used LIMIT ?')
      .all(cutoff, BATCH) as { id: string; bytes: number }[]
    if (rows.length) {
      this.drop(rows.map((row) => String(row.id)))
      for (const row of rows) this.total -= Number(row.bytes)
    }
    this.db.prepare('DELETE FROM items WHERE used < ?').run(cutoff)
    this.db.exec(
      `DELETE FROM items WHERE key IN (SELECT key FROM items ORDER BY used DESC LIMIT -1 OFFSET ${MAX_ITEMS})`,
    )
    if (rows.length < BATCH) this.db.exec('PRAGMA incremental_vacuum(256)')
    return rows.length === BATCH
  }
  close(): void {
    this.db.close()
  }
}

/** 一轮维护分批跑完，每批之间让出线程 */
function repeat(step: () => boolean): void {
  if (step()) setImmediate(() => repeat(step))
}

if (parentPort && workerData?.toolImageStore) {
  const port = parentPort
  const store = new ImageStore(String(workerData.toolImageStore))
  setImmediate(() => repeat(() => store.expire()))
  const hourly = setInterval(() => repeat(() => store.expire()), 3600_000)
  port.on('message', (request: StoreRequest) => {
    const started = performance.now()
    const reply = (value: unknown, transfer: ArrayBuffer[] = []) =>
      port.postMessage(
        { id: request.id, ms: performance.now() - started, ok: true, value } satisfies StoreReply,
        transfer,
      )
    try {
      if (request.op === 'refs') reply(store.refs(request.keys))
      else if (request.op === 'meta') reply(store.meta(request.image))
      else if (request.op === 'insert') {
        const added = store.insert(request.image, request.data, request.meta)
        reply(added)
        if (added) setImmediate(() => repeat(() => store.evict()))
      } else if (request.op === 'bind') reply(store.bind(request.rows))
      else if (request.op === 'read') {
        const data = store.read(request.image)
        reply(data, data ? [data.buffer as ArrayBuffer] : [])
      } else if (request.op === 'close') {
        clearInterval(hourly)
        store.close()
        reply(null)
        port.close()
      }
    } catch (error) {
      port.postMessage({
        id: request.id,
        ms: performance.now() - started,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      } satisfies StoreReply)
    }
  })
}
