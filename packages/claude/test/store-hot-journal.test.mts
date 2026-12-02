// 上次运行时在写库时被强杀（停服务时宽限到点的 SIGKILL、OOM），库旁留下没做完的事务的回滚日志（热日志）。
// 只读连接收不了它，以前启动检查直接报 attempt to write a readonly database，整个入口起不来。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { SessionStore } from '../src/store.mjs'

/** 起一个子进程：开事务改一大片、逼着落盘，没提交就把自己 SIGKILL 掉 */
function killWriterMidTransaction(path: string) {
  const script = `
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(${JSON.stringify(path)})
    db.exec('PRAGMA cache_size = 2')
    db.exec('BEGIN IMMEDIATE')
    db.exec('CREATE TABLE IF NOT EXISTS hot_journal_probe(v BLOB)')
    const insert = db.prepare('INSERT INTO hot_journal_probe VALUES (randomblob(3000))')
    for (let i = 0; i < 300; i++) insert.run()
    process.kill(process.pid, 'SIGKILL')
  `
  const result = spawnSync(process.execPath, ['-e', script], { stdio: 'ignore' })
  assert.equal(result.signal, 'SIGKILL')
}

test('库旁留着热日志时照样起得来：SQLite 回滚没做完的事务，已提交的数据都在', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cha-hot-journal-'))
  try {
    const path = join(dir, 'state.sqlite')
    new SessionStore(path).close()
    const before = new DatabaseSync(path)
    before.exec('CREATE TABLE kept(v TEXT)')
    before.exec("INSERT INTO kept VALUES ('committed')")
    before.close()
    killWriterMidTransaction(path)
    assert.ok(statSync(`${path}-journal`).size > 0, '留下了热日志')
    assert.throws(() => {
      const db = new DatabaseSync(path, { readOnly: true })
      try {
        db.prepare('PRAGMA application_id').get()
      } finally {
        db.close()
      }
    }, /attempt to write a readonly database/)

    const store = new SessionStore(path)
    store.close()
    assert.equal(existsSync(`${path}-journal`), false, '热日志已回滚掉')
    const after = new DatabaseSync(path, { readOnly: true })
    try {
      assert.deepEqual(
        after
          .prepare('SELECT v FROM kept')
          .all()
          .map((row) => row.v),
        ['committed'],
      )
      assert.equal(
        after.prepare("SELECT name FROM sqlite_master WHERE name = 'hot_journal_probe'").get(),
        undefined,
        '没提交的事务不留痕迹',
      )
      assert.equal(after.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
    } finally {
      after.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
