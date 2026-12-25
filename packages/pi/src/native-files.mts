import { createHash } from 'node:crypto'
import { type BigIntStats, closeSync, fstatSync, openSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getAgentDir, SettingsManager } from './sdk.mjs'

// 文件系统的 mtime/ctime 往往按粗粒度时钟刻度更新（Linux tmpfs/ext4 常见 4–10ms，Windows NTFS 约 15.6ms，
// HFS+/ext3/FAT32 为 1–2s）。同一刻度内原地等长覆写不会改变 dev/ino/size/mtimeNs/ctimeNs，
// 因此在观察时刻尚未离开安全时间窗时把状态记为 racy，下次访问必须回读内容校验。
const SUBSECOND_RACY_WINDOW_NS = 200_000_000n
const WHOLE_SECOND_RACY_WINDOW_NS = 2_000_000_000n
const SECOND_NS = 1_000_000_000n

export interface FileStamp {
  key: string
  racy: boolean
}

export function wallTimeNs(): bigint {
  return BigInt(Date.now()) * 1_000_000n
}

export function stampOf(info: BigIntStats, observedAtNs = wallTimeNs()): FileStamp {
  const wholeSecond = info.mtimeNs % SECOND_NS === 0n && info.ctimeNs % SECOND_NS === 0n
  const windowNs = wholeSecond ? WHOLE_SECOND_RACY_WINDOW_NS : SUBSECOND_RACY_WINDOW_NS
  const newestNs = info.mtimeNs > info.ctimeNs ? info.mtimeNs : info.ctimeNs
  return {
    key: `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`,
    racy: observedAtNs - newestNs < windowNs,
  }
}

export function statFileStamp(path: string): FileStamp | null {
  try {
    const observedAtNs = wallTimeNs()
    return stampOf(statSync(path, { bigint: true }), observedAtNs)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export function sessionDirectory(cwd: string): string | undefined {
  const directory = process.env.PI_CODING_AGENT_SESSION_DIR
  return directory
    ? directory.replace(/^~(?=\/|$)/, homedir())
    : SettingsManager.create(cwd, getAgentDir()).getSessionDir()
}

export function sessionIndexDirectories(cwds: string[]): string[] {
  return [
    ...new Set([
      join(getAgentDir(), 'sessions'),
      ...cwds.map(sessionDirectory).filter((p): p is string => Boolean(p)),
    ]),
  ]
}

export function fileStamp(path: string): string | null {
  return statFileStamp(path)?.key ?? null
}

// 只读缓存，不调用官方可能迁移文件的 loader。
export class NativeFiles {
  private readonly cache = new Map<
    string,
    { key: string; racy: boolean; digest: Buffer; entries: any[] }
  >()
  read(path: string): any[] {
    const statStamp = statFileStamp(path)
    if (statStamp === null) {
      this.cache.delete(path)
      return []
    }
    const old = this.cache.get(path)
    if (old && !old.racy && old.key === statStamp.key) return old.entries
    let fd: number
    try {
      fd = openSync(path, 'r')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.cache.delete(path)
        return []
      }
      throw error
    }
    let raw: Buffer
    let actual: FileStamp
    try {
      const readAtNs = wallTimeNs()
      const before = fstatSync(fd, { bigint: true })
      raw = readFileSync(fd)
      const after = fstatSync(fd, { bigint: true })
      const base = stampOf(before, readAtNs)
      const changedDuringRead =
        after.size !== before.size ||
        after.mtimeNs !== before.mtimeNs ||
        after.ctimeNs !== before.ctimeNs
      actual = changedDuringRead ? { key: base.key, racy: true } : base
    } finally {
      closeSync(fd)
    }
    const digest = createHash('sha256').update(raw).digest()
    if (old?.digest.equals(digest)) {
      this.cache.set(path, { key: actual.key, racy: actual.racy, digest, entries: old.entries })
      return old.entries
    }
    const entries = raw
      .toString('utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    this.cache.set(path, { key: actual.key, racy: actual.racy, digest, entries })
    return entries
  }
}

export function nativeBranch(entries: any[]): any[] {
  const byId = new Map(entries.filter((e) => e.id && e.type !== 'session').map((e) => [e.id, e]))
  const branch: any[] = []
  let entry = entries.at(-1)
  const visited = new Set<string>()
  while (entry?.id && entry.type !== 'session' && !visited.has(entry.id)) {
    visited.add(entry.id)
    branch.push(entry)
    entry = byId.get(entry.parentId)
  }
  return branch.reverse()
}
