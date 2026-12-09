import { cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { checkedDirectory } from './credential-vault.mjs'

export type LegacyHistory = { state: string | undefined; sessions: number }

export function backupLegacyHistory(home: string, ids: string[]): Map<string, LegacyHistory> {
  const archives = new Map<string, LegacyHistory>()
  for (const id of ids) {
    const root = join(home, 'accounts', id)
    const info = lstatSync(root, { throwIfNoEntry: false })
    if (!info) continue
    for (const part of [join(home, 'accounts'), root]) checkedDirectory(part)
    const backup = join(root, 'history-backup')
    const agyHome = join(root, 'home')
    const gemini = join(agyHome, '.gemini')
    const data = join(gemini, 'antigravity-cli')
    const adapter = join(root, 'state', 'acp')
    if (!lstatSync(backup, { throwIfNoEntry: false })) {
      const temp = mkdtempSync(join(root, 'history-backup-'))
      const copy = (part: string, target: string) => {
        const source = lstatSync(part, { throwIfNoEntry: false })
        if (!source || source.isSymbolicLink()) return
        cpSync(part, target, {
          recursive: true,
          errorOnExist: true,
          force: false,
          filter: (path) => {
            const entry = lstatSync(path)
            return entry.isFile() || entry.isDirectory()
          },
        })
      }
      // 只备份历史，不复制旧登录、设置或日志；原目录保持原样。
      if ([agyHome, gemini, data].every(checkedDirectory))
        for (const name of [
          'conversations',
          'conversation_summaries.db',
          'conversation_summaries.db-wal',
          'brain',
          'annotations',
          'implicit',
          'jetbox_summaries_proto.pb',
        ]) {
          mkdirSync(join(temp, 'agy'), { mode: 0o700, recursive: true })
          copy(join(data, name), join(temp, 'agy', name))
        }
      if ([join(root, 'state'), adapter].every(checkedDirectory))
        for (const name of ['adapter.sqlite', 'adapter.sqlite-wal', 'adapter.sqlite-shm']) {
          mkdirSync(join(temp, 'state', 'acp'), { mode: 0o700, recursive: true })
          copy(join(adapter, name), join(temp, 'state', 'acp', name))
        }
      renameSync(temp, backup)
    }
    checkedDirectory(backup)
    const state = join(backup, 'state')
    const db = lstatSync(join(state, 'acp', 'adapter.sqlite'), { throwIfNoEntry: false })
    const conversations = join(backup, 'agy', 'conversations')
    const sessions = lstatSync(conversations, { throwIfNoEntry: false })?.isDirectory()
      ? readdirSync(conversations).filter((name) => name.endsWith('.db')).length
      : 0
    archives.set(id, { state: db?.isFile() ? state : undefined, sessions })
  }
  return archives
}
