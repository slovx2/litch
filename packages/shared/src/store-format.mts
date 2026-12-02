import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const APPLICATION_ID = 0x43484131

/** 只读连接收不了上次留下的残局：回滚日志里没做完的事务（热日志），或要重建索引的预写日志 */
const READONLY_ROLLBACK = 776
const READONLY_RECOVERY = 1032

/**
 * 打开写连接前先用只读连接看一眼库头，不改库、不生成日志文件。
 * 上次进程在写库时被强杀，会留下只读连接收不了的残局（报 attempt to write a readonly database）：
 * 这时改用读写连接，SQLite 打开时自己把没做完的事务回滚掉，再照样读库头。
 */
export function readStoreHeader<T>(path: string, read: (db: DatabaseSync) => T): T {
  const once = (readOnly: boolean) => {
    const db = new DatabaseSync(path, { readOnly })
    try {
      return read(db)
    } finally {
      db.close()
    }
  }
  try {
    return once(true)
  } catch (error) {
    const code = (error as { errcode?: unknown }).errcode
    if (code !== READONLY_ROLLBACK && code !== READONLY_RECOVERY) throw error
    return once(false)
  }
}

// 在打开写连接前拒绝旧格式，不修改旧数据库的 journal 或用户数据。
export function assertStoreFormat(path: string): void {
  if (!existsSync(path)) return
  const row = readStoreHeader(path, (db) => db.prepare('PRAGMA application_id').get())
  if (row?.application_id !== APPLICATION_ID)
    throw new Error('旧适配器数据库不受支持；请使用新的 codex-harness-adapter 状态目录')
}

export function initializeStoreFormat(db: Pick<DatabaseSync, 'exec'>): void {
  db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
}
