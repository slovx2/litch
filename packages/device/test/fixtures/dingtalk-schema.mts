import type { DatabaseSync } from 'node:sqlite'

/** 只在测试中构造接入钉钉之前的库快照。 */
export function stripDingTalkSchema(db: DatabaseSync): void {
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'dt_*'")
    .all()
  for (const row of tables) db.exec(`DROP TABLE "${String(row.name).replaceAll('"', '""')}"`)
}
