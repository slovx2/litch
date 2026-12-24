import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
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
  privateActive?: true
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
  readonly active: string
  readonly privateHome: string | undefined

  constructor(data: string) {
    this.data = data
    this.root = join(data, 'litch-account-credentials')
    this.journal = join(this.root, 'transition.json')
    // 仅在验证过 SQLite 会将主库、WAL 和 SHM 一起解析到原目录的平台启用。
    if (process.platform === 'darwin') this.privateHome = join(this.root, 'active')
    this.active = this.privateHome ? join(this.privateHome, '.gemini', 'antigravity-cli') : data
  }

  /** 普通和受管 ACP 保留宿主 HOME、设置及日志；不支持目录参数的 /usage 单独改 HOME。 */
  acpArgs(): string | undefined {
    if (!this.privateHome) return undefined
    return `acp --app-data-dir=${relative(dirname(this.data), this.active)} --cli_dir_name=${relative(this.active, this.data)}`
  }

  private activeLayout(create: boolean): boolean {
    if (!this.privateHome) return true
    for (const dir of [this.privateHome, dirname(this.active), this.active]) {
      if (!checkedDirectory(dir)) {
        if (!create) return false
        mkdirSync(dir, { mode: 0o700 })
      }
    }
    file(join(this.active, filenames[1]))
    return true
  }

  // 仅链接会话目录和摘要库。SQLite 自己解析主库软链，不能硬链或单独映射 WAL/SHM。
  private history(create: boolean): void {
    if (!this.privateHome) return
    const summary = 'conversation_summaries.db'
    for (const suffix of ['-wal', '-shm', '-journal']) {
      if (stat(join(this.active, summary + suffix))) throw unsafe()
      file(join(this.data, summary + suffix))
    }
    for (const name of [summary, 'conversations', 'brain', 'annotations', 'implicit']) {
      const target = join(this.data, name)
      const link = join(this.active, name)
      if (name === summary) file(target)
      else if (!checkedDirectory(target) && create) mkdirSync(target, { mode: 0o700 })
      const expected = relative(this.active, target)
      const entry = stat(link)
      if (entry) {
        if (!entry.isSymbolicLink() || readlinkSync(link) !== expected) throw unsafe()
      } else if (create) symlinkSync(expected, link)
    }
  }

  prepareSession(): void {
    if (!this.privateHome) return
    if (!this.activeFile()) throw unsafe()
    this.history(true)
  }

  private layout(create: boolean): boolean {
    // HOME 自身由设备选择；下面的凭据路径逐层拒绝符号链接及联接点。
    for (const dir of [dirname(this.data), this.data, this.root]) {
      if (!checkedDirectory(dir) && !create) return false
      if (create) mkdirSync(dir, { mode: 0o700, recursive: true })
    }
    if (create && process.platform !== 'win32') chmodSync(this.root, 0o700)
    if (!this.privateHome) checkedDirectory(join(this.data, 'cache'))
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
    if (this.privateHome)
      return this.layout(false) && this.activeLayout(false) && file(join(this.active, filenames[0]))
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
      // 不用新布局解释中断的旧事务，尤其不能将设备登录当成候选凭据收回。
      value.privateActive !== (this.privateHome ? true : undefined) ||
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
      if (!this.privateHome) checkedDirectory(join(this.data, 'cache'))
    }
    if (hasRoot && this.read()) throw unsafe()
    const fromPath = this.parked(from),
      toPath = this.parked(to)
    if (from === to || (fromPath && toPath && resolve(fromPath) === resolve(toPath))) throw unsafe()
    const active = this.activeLayout(false)
    if (toPath) this.history(false)
    for (const name of filenames) {
      if (active && file(join(this.active, name)) && !fromPath) throw unsafe()
      if (toPath) file(join(toPath, name))
      if (fromPath && file(join(fromPath, name))) throw unsafe()
    }
  }

  // 独立布局下默认登录完全由设备管理，旧私库里的 default 也不参与交换。
  private parked(id: string): string | undefined {
    if (this.privateHome && id === 'default') return undefined
    return this.location(id)
  }

  begin(from: string, to: string, temporary = false): string {
    this.layout(true)
    this.preflight(from, to)
    const fromPath = this.parked(from),
      toPath = this.parked(to)
    this.activeLayout(true)
    if (toPath) this.history(true)
    const journal: Journal = {
      ...(this.privateHome ? { privateActive: true } : {}),
      id: randomUUID(),
      from,
      to,
      owner: process.pid,
      temporary,
      phase: 'parking',
    }
    this.write(journal, true)
    try {
      if (fromPath)
        for (const name of filenames) move(join(this.active, name), join(fromPath, name))
      this.write({ ...journal, phase: 'activating' })
      if (toPath) for (const name of filenames) move(join(toPath, name), join(this.active, name))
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
      if (!this.activeLayout(false)) throw unsafe()
      const from = this.parked(journal.from),
        to = this.parked(journal.to)
      if (journal.phase === 'activating' && to) {
        // 回滚过程中也允许被打断：先完整收回目标文件，再记阶段，最后恢复原账号。
        for (const name of filenames) {
          const active = join(this.active, name),
            parked = join(to, name)
          if (file(active) && file(parked)) throw unsafe()
          move(active, parked)
        }
        this.write({ ...journal, phase: 'parking' })
      }
      if (from) for (const name of filenames) move(join(from, name), join(this.active, name))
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
