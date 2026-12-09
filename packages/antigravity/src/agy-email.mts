import { closeSync, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs'
import { join } from 'node:path'
import { FORCE_FILE_TOKEN } from './credential-vault.mjs'

const LOG = /^(acp-server|acp-login|cli)-[0-9_-]+\.log$/
const EMAIL = /\bapplyAuthResult: email=([^@\s,]{1,64}@[^@\s,]{1,255}), authMethod=/g
const FILE_MODE = `Using file-based token storage because ${FORCE_FILE_TOKEN} is set`
const HEAD = 1 << 20

function files(data: string) {
  const log = join(data, 'log')
  try {
    if (!lstatSync(log).isDirectory()) return []
    return readdirSync(log)
      .filter((name) => LOG.test(name))
      .flatMap((name) => {
        const path = join(log, name)
        const info = lstatSync(path, { throwIfNoEntry: false })
        return info?.isFile() ? [{ path, info }] : []
      })
      .sort((a, b) => b.info.mtimeMs - a.info.mtimeMs)
      .slice(0, 16)
  } catch {
    return []
  }
}

/** 只观察本次操作新增的日志。登录邮箱匹配和强制文件模式确认都不采信旧进程。 */
export function observeAgyLog(data: string) {
  const before = new Map(files(data).map(({ path, info }) => [path, info]))
  return () => {
    let email: string | undefined
    let fileMode = false
    let conflict = false
    for (const { path, info } of files(data)) {
      const old = before.get(path)
      const start = old?.ino === info.ino && old.size <= info.size ? old.size : 0
      if (start >= info.size) continue
      let fd: number | undefined
      try {
        fd = openSync(path, 'r')
        if (fstatSync(fd).ino !== info.ino) continue
        const buffer = Buffer.alloc(Math.min(info.size - start, HEAD))
        const length = readSync(fd, buffer, 0, buffer.length, start)
        const fresh = buffer.toString('utf8', 0, length)
        fileMode ||= fresh.includes(FILE_MODE)
        for (const match of fresh.matchAll(EMAIL)) {
          const next = match[1]?.toLowerCase()
          if (!next) continue
          conflict ||= email !== undefined && email !== next
          email ??= next
        }
      } catch {
        // 日志会轮转，读不到时把模式和身份视为未确认。
      } finally {
        if (fd !== undefined) closeSync(fd)
      }
    }
    return { email, fileMode, conflict }
  }
}
