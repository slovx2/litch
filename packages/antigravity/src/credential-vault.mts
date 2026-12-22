import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { isAgyAccountId } from '../../protocol/src/agy-accounts.mjs'
import { ProtocolError } from '../../shared/src/protocol-contract.mjs'

export const FORCE_FILE_TOKEN = 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE'
const filenames = ['antigravity-oauth-token', join('cache', 'acp-auth-state.json')] as const
const unsafe = () => new ProtocolError(-32004, 'Antigravity 凭据路径重定向或不一致，已停止切换')
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false })

export function checkedDirectory(path: string): boolean {
  const info = stat(path)
  if (!info) return false
  if (!info.isDirectory()) throw unsafe()
  return true
}

function file(path: string, onlyLink = true): boolean {
  if (!checkedDirectory(dirname(path))) return false
  const info = stat(path)
  if (!info) return false
  if (!info.isFile() || (onlyLink && info.nlink !== 1)) throw unsafe()
  return true
}

function move(from: string, to: string): void {
  if (!file(from)) return
  if (file(to)) throw unsafe()
  mkdirSync(dirname(to), { mode: 0o700, recursive: true })
  if (process.platform !== 'win32') chmodSync(from, 0o600)
  renameSync(from, to)
}

type Journal = {
  id: string
  from: string
  to: string
  owner: number
  temporary: boolean
  phase: 'parking' | 'activating'
}
/** 同文件系统改名；没有任何读取令牌、解析令牌或把内容复制到另一进程的操作。 */
export class AgyCredentialVault {
  private readonly root: string
  private readonly journal: string

  private readonly data: string

  constructor(data: string) {
    this.data = data
    this.root = join(data, 'litch-account-credentials')
    this.journal = join(this.root, 'transition.json')
  }

  private layout(create: boolean): boolean {
    // HOME 自身由设备选择；下面的凭据路径逐层拒绝符号链接及联接点。
    for (const dir of [dirname(this.data), this.data, this.root]) {
      if (!checkedDirectory(dir) && !create) return false
      if (create) mkdirSync(dir, { mode: 0o700, recursive: true })
    }
    if (create && process.platform !== 'win32') chmodSync(this.root, 0o700)
    checkedDirectory(join(this.data, 'cache'))
    return true
  }

  private location(id: string): string {
    if (!isAgyAccountId(id)) throw unsafe()
    const path = join(this.root, id)
    if (checkedDirectory(path)) checkedDirectory(join(path, 'cache'))
    return path
  }

  has(id: string): boolean {
    return this.layout(false) && file(join(this.location(id), filenames[0]))
  }

  activeFile(): boolean {
    return (
      checkedDirectory(dirname(this.data)) &&
      checkedDirectory(this.data) &&
      file(join(this.data, filenames[0]), false)
    )
  }

  private read(): Journal | undefined {
    if (!this.layout(false) || !file(this.journal, false)) return undefined
    const value = JSON.parse(readFileSync(this.journal, 'utf8')) as Journal
    if (
      !isAgyAccountId(value.id) ||
      value.id === 'default' ||
      !isAgyAccountId(value.from) ||
      !isAgyAccountId(value.to) ||
      value.from === value.to ||
      !Number.isSafeInteger(value.owner) ||
      value.owner <= 0 ||
      !['parking', 'activating'].includes(value.phase)
    )
      throw unsafe()
    return value
  }

  private write(value: Journal, create = false): void {
    const temp = join(this.root, `transition-${randomUUID()}.json`)
    writeFileSync(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true })
    if (!create) renameSync(temp, this.journal)
    else {
      try {
        linkSync(temp, this.journal)
      } finally {
        unlinkSync(temp)
      }
    }
  }

  /** 只读前置检查：在强切停止旧工作之前确认凭据路径和事务状态健康，不创建目录或移动文件。 */
  preflight(from: string, to: string): void {
    const hasRoot = this.layout(false)
    if (!hasRoot) {
      checkedDirectory(dirname(this.data))
      checkedDirectory(this.data)
      checkedDirectory(join(this.data, 'cache'))
    }
    const fromPath = this.location(from),
      toPath = this.location(to)
    if (resolve(fromPath) === resolve(toPath) || (hasRoot && this.read())) throw unsafe()
    for (const name of filenames) {
      file(join(this.data, name))
      file(join(toPath, name))
      if (file(join(fromPath, name))) throw unsafe()
    }
  }

  begin(from: string, to: string, temporary = false): string {
    this.layout(true)
    const fromPath = this.location(from),
      toPath = this.location(to)
    if (resolve(fromPath) === resolve(toPath) || this.read()) throw unsafe()
    for (const name of filenames) {
      file(join(this.data, name))
      file(join(toPath, name))
      if (file(join(fromPath, name))) throw unsafe()
    }
    const journal: Journal = {
      id: randomUUID(),
      from,
      to,
      owner: process.pid,
      temporary,
      phase: 'parking',
    }
    this.write(journal, true)
    try {
      for (const name of filenames) move(join(this.data, name), join(fromPath, name))
      this.write({ ...journal, phase: 'activating' })
      for (const name of filenames) move(join(toPath, name), join(this.data, name))
    } catch (error) {
      this.recover(undefined)
      throw error
    }
    return journal.id
  }

  recover(committed: string | undefined): void {
    const journal = this.read()
    if (!journal) return
    if (journal.owner !== process.pid) {
      let alive = true
      try {
        process.kill(journal.owner, 0)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw unsafe()
        alive = false
      }
      if (alive) throw unsafe()
    }
    if (journal.id !== committed) {
      const from = this.location(journal.from),
        to = this.location(journal.to)
      if (journal.phase === 'activating') {
        // 回滚过程中也允许被打断：先完整收回目标文件，再记阶段，最后恢复原账号。
        for (const name of filenames) {
          const active = join(this.data, name),
            parked = join(to, name)
          if (file(active) && file(parked)) throw unsafe()
          move(active, parked)
        }
        this.write({ ...journal, phase: 'parking' })
      }
      for (const name of filenames) move(join(from, name), join(this.data, name))
    }
    if (journal.temporary) this.deleteParked(journal.id === committed ? journal.from : journal.to)
    unlinkSync(this.journal)
  }

  /** 同卷的独立 HOME 和适配库。官方进程退出后只取两份凭据，不带入日志、设置和会话库。 */
  createLogin() {
    this.layout(true)
    if (this.read()) throw unsafe()
    const home = mkdtempSync(join(this.root, 'login-'))
    const data = join(home, '.gemini', 'antigravity-cli')
    const scratch = randomUUID()
    return {
      home,
      data,
      scratch,
      stage: () => {
        if (
          !this.layout(false) ||
          this.read() ||
          !checkedDirectory(home) ||
          !checkedDirectory(dirname(data)) ||
          !checkedDirectory(data) ||
          !file(join(data, filenames[0]))
        )
          throw unsafe()
        const slot = this.location(scratch)
        mkdirSync(slot, { mode: 0o700 })
        for (const name of filenames) move(join(data, name), join(slot, name))
      },
      remove: () => {
        if (!this.layout(false)) throw unsafe()
        if (checkedDirectory(home)) rmSync(home, { recursive: true, force: true })
        if (!this.read() && checkedDirectory(this.location(scratch)))
          rmSync(this.location(scratch), { recursive: true, force: true })
      },
    }
  }

  /** 清单写成功后才清旧凭据；写入失败仍能按目录退回。 */
  save(scratch: string, id: string, remember: () => void): void {
    if (!this.layout(false) || this.read()) throw unsafe()
    const source = this.location(scratch),
      target = this.location(id)
    const token = filenames[0]
    if (!file(join(source, token))) throw unsafe()
    const fileIdentity = (path: string) =>
      filenames.map((name) => {
        const info = stat(join(path, name))
        return info ? [info.dev, info.ino, info.size] : null
      })
    const before = JSON.stringify(fileIdentity(source))
    const previousId = randomUUID()
    const previous = this.location(previousId)
    const replacing = checkedDirectory(target)
    if (replacing) for (const name of filenames) file(join(target, name))
    if (replacing) renameSync(target, previous)
    let installed = false
    try {
      renameSync(source, target)
      installed = true
      if (JSON.stringify(fileIdentity(target)) !== before) throw unsafe()
      remember()
    } catch (error) {
      if (installed) renameSync(target, source)
      if (replacing) renameSync(previous, target)
      throw error
    }
    if (replacing) this.deleteParked(previousId)
  }

  delete(id: string): void {
    if (!this.layout(false)) return
    if (this.read()) throw unsafe()
    this.deleteParked(id)
  }

  private deleteParked(id: string): void {
    const slot = this.location(id)
    for (const path of filenames.map((name) => join(slot, name))) {
      if (file(path)) unlinkSync(path)
    }
  }
}

/** 用户明确退出或删除账号时，也清理旧独立槽内保留的登录文件。 */
export function removeLegacyLogin(home: string, id: string): void {
  if (!isAgyAccountId(id) || id === 'default') throw unsafe()
  let data = home
  for (const component of ['accounts', id, 'home', '.gemini', 'antigravity-cli']) {
    data = join(data, component)
    if (!checkedDirectory(data)) return
  }
  const credentials = filenames.map((name) => join(data, name)).filter((path) => file(path))
  for (const path of credentials) unlinkSync(path)
}
