// 秘密和待发正文只存独立的私有目录。文件名只接受设备生成的标识。
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { lstat, mkdir } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { adapterCliPath } from '../../../shared/src/adapter-cli.mjs'

const windows = process.platform === 'win32'
const execute = promisify(execFile)

export const privateName = (name: string): boolean => /^[a-zA-Z0-9_-]{1,160}$/.test(name)
const privateFilename = (name: string): boolean =>
  privateName(name) ||
  name === 'hosts.yml' ||
  name === 'helper.cjs' ||
  name === 'gh.cmd' ||
  name === 'git.cmd' ||
  name === 'lark-cli.cmd'

export async function preparePrivateStorage(...tasks: Promise<void>[]): Promise<void> {
  // 一个目录失败也等其余检查收尾，关闭设备时不会留下仍在设置 ACL 的子进程。
  const results = await Promise.allSettled(tasks)
  const errors = results.flatMap((result) =>
    result.status === 'rejected' ? [String(result.reason)] : [],
  )
  if (errors.length > 0) throw new Error(errors.join('；'))
}

export class ExternalPrivateFiles {
  readonly directory: string
  private ready = false
  private preparing: Promise<void> | undefined

  constructor(directory: string) {
    if (!isAbsolute(directory)) throw new Error('external_private_directory_must_be_absolute')
    this.directory = directory
    if (!windows) {
      mkdirSync(directory, { mode: 0o700, recursive: true })
      const stat = lstatSync(directory)
      if (!stat.isDirectory()) throw new Error('external_private_directory_invalid')
      if ((stat.mode & 0o777) !== 0o700 || stat.uid !== process.getuid?.())
        throw new Error('external_private_directory_permissions')
      this.ready = true
    }
  }

  prepare(): Promise<void> {
    if (this.ready) return Promise.resolve()
    return (this.preparing ??= this.protect().finally(() => {
      this.preparing = undefined
    }))
  }

  private async protect(): Promise<void> {
    const { directory } = this
    try {
      await mkdir(directory, { recursive: true })
      if (!(await lstat(directory)).isDirectory())
        throw new Error('external_private_directory_invalid')
      const adapter = adapterCliPath()
      if (!adapter) throw new Error('adapter_cli_missing')
      await execute(adapter, ['protect-private-directory', directory], {
        windowsHide: true,
        timeout: 10_000,
        maxBuffer: 8192,
      })
      this.ready = true
    } catch (error) {
      const failure = error as NodeJS.ErrnoException & { stderr?: string; signal?: string }
      const detail = failure.stderr?.trim() || failure.code || failure.signal || failure.message
      throw new Error(`external_private_acl_unavailable (${basename(directory)}: ${detail})`)
    }
  }

  private requireReady(): void {
    if (!this.ready) throw new Error('external_private_acl_unavailable')
  }

  // 只用于本进程在已保护的目录里创建的临时子目录；Windows 新建项继承父目录的私有 DACL。
  child(key: string): ExternalPrivateFiles {
    const child = new ExternalPrivateFiles(this.path(key))
    if (windows) {
      mkdirSync(child.directory, { recursive: true })
      if (!lstatSync(child.directory).isDirectory())
        throw new Error('external_private_directory_invalid')
      child.ready = true
    }
    return child
  }

  path(key: string): string {
    this.requireReady()
    if (!privateFilename(key)) throw new Error('external_private_file_key')
    return join(this.directory, key)
  }

  read(key: string): string | null {
    let fd: number | undefined
    try {
      const path = this.path(key)
      if (!lstatSync(path).isFile()) throw new Error('external_private_file_invalid')
      fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      const stat = fstatSync(fd)
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size > 1024 * 1024 ||
        (process.platform !== 'win32' &&
          ((stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid?.()))
      )
        throw new Error('external_private_file_permissions')
      return readFileSync(fd, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw new Error('external_private_file_unavailable')
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
  }

  write(key: string, contents: string): void {
    const file = this.path(key)
    const temp = this.path(`temporary-${randomUUID()}`)
    let fd: number | undefined
    try {
      fd = openSync(temp, 'wx', 0o600)
      writeFileSync(fd, contents, 'utf8')
      fsyncSync(fd)
      closeSync(fd)
      fd = undefined
      renameSync(temp, file)
      if (!windows) {
        const dir = openSync(this.directory, constants.O_RDONLY)
        try {
          fsyncSync(dir)
        } finally {
          closeSync(dir)
        }
      }
    } catch {
      throw new Error('external_private_file_write_failed')
    } finally {
      if (fd !== undefined) closeSync(fd)
      try {
        unlinkSync(temp)
      } catch {
        /* 已改名或未建文件。 */
      }
    }
  }

  remove(key: string): void {
    try {
      unlinkSync(this.path(key))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error('external_private_file_cleanup_failed')
    }
  }

  keys(): string[] {
    this.requireReady()
    return readdirSync(this.directory).filter(privateFilename)
  }

  modifiedAt(key: string): number | null {
    try {
      const stat = lstatSync(this.path(key))
      return stat.isFile() ? Math.floor(stat.mtimeMs / 1000) : null
    } catch {
      return null
    }
  }
}
