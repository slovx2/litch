import { closeSync, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs'
import { join } from 'node:path'
import { FORCE_FILE_TOKEN } from './credential-vault.mjs'

const LOG = /^acp-(server|login)-(?:[0-9_]+-)?(\d+)\.log$/
const EMAIL = /\bapplyAuthResult: email=([^@\s,]{1,64}@[^@\s,]{1,255}), authMethod=/g
const FILE_MODE = `Using file-based token storage because ${FORCE_FILE_TOKEN} is set`
const HEAD = 1 << 20

function files(data: string) {
  const log = join(data, 'log')
  try {
    if (!lstatSync(log).isDirectory()) return []
    return readdirSync(log).flatMap((name) => {
      const match = LOG.exec(name)
      if (!match) return []
      const path = join(log, name)
      const info = lstatSync(path, { throwIfNoEntry: false })
      return info?.isFile()
        ? [{ path, info, login: match[1] === 'login', pid: Number(match[2]) }]
        : []
    })
  } catch {
    return []
  }
}

/** 只有回答这次 session/list 的 ACP 能证明实际身份。登录进程的邮箱只能用于交叉检查。 */
export function observeAgyLog(data: string) {
  const before = new Map(files(data).map(({ path, info }) => [path, info]))
  return (pid: number | undefined, checkLogin = false) => {
    let email: string | undefined
    let loginEmail: string | undefined
    let fileMode = false
    let conflict = false
    for (const { path, info, login, pid: owner } of files(data)) {
      if (login ? !checkLogin : owner !== pid) continue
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
        if (!login) fileMode ||= fresh.includes(FILE_MODE)
        for (const match of fresh.matchAll(EMAIL)) {
          const next = match[1]?.toLowerCase()
          if (!next) continue
          const previous = login ? loginEmail : email
          conflict ||= previous !== undefined && previous !== next
          if (login) loginEmail = next
          else email = next
        }
      } catch {
        // 日志会轮转，读不到时把模式和身份视为未确认。
      } finally {
        if (fd !== undefined) closeSync(fd)
      }
    }
    conflict ||= !!loginEmail && !!email && loginEmail !== email
    return { email, loginEmail, fileMode, conflict }
  }
}
