import { closeSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs'
import { join } from 'node:path'

// agy 的 ACP 与命令行都不在协议里给出登录邮箱；它每次鉴权成功时在自己的日志里写一行
// “applyAuthResult: email=<邮箱>, authMethod=…”（1.5.25 实测，ACP、交互 CLI、终端登录的日志都有）。
// 这里只读这一行用于显示：不是官方接口，格式随版本可能变，读不到就回退到用户起的名字；
// 不用它核验身份，也不读日志里的其他内容。
const LOG = /^(acp-server|acp-login|cli)-[0-9_-]+\.log$/
const LINE = /\bapplyAuthResult: email=([^\s,]{3,320}), authMethod=/g
const EMAIL = /^[^@\s]{1,64}@[^@\s]{1,255}$/
/** 只看最新的几份日志，每份只读开头：这一行在进程启动鉴权时写，离文件头不远 */
const NEWEST = 8
const HEAD = 1 << 20

export function loggedEmail(dataDir: string): string | undefined {
  const dir = join(dataDir, 'log')
  let names: string[]
  try {
    if (!lstatSync(dir).isDirectory()) return undefined
    names = readdirSync(dir).filter((name) => LOG.test(name))
  } catch {
    return undefined
  }
  const files = names
    .flatMap((name) => {
      // 不跟随符号链接（cli.log 指向最新一份）
      const info = lstatSync(join(dir, name), { throwIfNoEntry: false })
      return info?.isFile() ? [{ path: join(dir, name), at: info.mtimeMs }] : []
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, NEWEST)
  for (const { path } of files) {
    const found = lastEmail(path)
    if (found) return found
  }
  return undefined
}

function lastEmail(path: string): string | undefined {
  let fd: number | undefined
  try {
    fd = openSync(path, 'r')
    const buffer = Buffer.alloc(HEAD)
    const length = readSync(fd, buffer, 0, HEAD, 0)
    let found: string | undefined
    for (const match of buffer.toString('utf8', 0, length).matchAll(LINE)) {
      const email = match[1]?.toLowerCase()
      if (email && EMAIL.test(email)) found = email
    }
    return found
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
