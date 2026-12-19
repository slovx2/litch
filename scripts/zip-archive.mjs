// 纯 Node.js 的确定性 ZIP 读写工具（只依赖 node:zlib，无需外部 zip/unzip/bsdtar）。
//
// 两处使用：
//   1. apps/desktop/scripts/node-runtime.mjs  在 Linux/macOS/Windows 上按条目解压官方 Node Windows .zip
//   2. scripts/package-adapter.mjs            把 win32-x64 暂存目录打成确定性 .zip 发布包
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'

const SIG_LOCAL = 0x04034b50
const SIG_CENTRAL = 0x02014b50
const SIG_EOCD = 0x06054b50
const FLAG_UTF8 = 0x0800
const METHOD_STORE = 0
const METHOD_DEFLATE = 8
const VERSION_NEEDED = 20
const VERSION_MADE_BY = (3 << 8) | 20
const ZIP32_MAX = 0xffffffff
const ZIP16_MAX = 0xffff

/** 将 Unix 秒级时间戳编码为 ZIP 规定的 DOS 日期/时间字段（UTC，早于 1980-01-01 时夹紧到 1980-01-01）。 */
function dosDateTime(unixSeconds) {
  const date = new Date(Math.max(unixSeconds, 315532800) * 1000)
  const year = Math.min(Math.max(date.getUTCFullYear() - 1980, 0), 127)
  const month = date.getUTCMonth() + 1
  const day = date.getUTCDate()
  const hours = date.getUTCHours()
  const minutes = date.getUTCMinutes()
  const seconds = Math.floor(date.getUTCSeconds() / 2)
  return {
    dosTime: (hours << 11) | (minutes << 5) | seconds,
    dosDate: (year << 9) | (month << 5) | day,
  }
}

function collectTree(directory, prefix, out) {
  out.push({ name: `${prefix}/`, directory: true, path: directory, mode: 0o40755 })
  const names = readdirSync(directory).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  for (const name of names) {
    const full = join(directory, name)
    const info = lstatSync(full)
    if (info.isDirectory()) {
      collectTree(full, `${prefix}/${name}`, out)
    } else if (info.isFile()) {
      const mode = info.mode & 0o111 ? 0o100755 : 0o100644
      out.push({ name: `${prefix}/${name}`, directory: false, path: full, mode })
    } else {
      throw new Error(`ZIP 包里只能有普通文件和目录：${full}`)
    }
  }
}

/**
 * 将 directory 按确定性顺序写入 outFile（外层目录名为 prefix）。
 * 不含符号链接，时间戳取 mtime（支持 SOURCE_DATE_EPOCH），UTF-8 编码文件名。
 */
export function writeZipDirectory(directory, prefix, outFile, { mtime, level = 9 } = {}) {
  const entries = []
  collectTree(directory, prefix, entries)
  if (entries.length > ZIP16_MAX) {
    throw new Error(`ZIP 条目数超过 ZIP32 上限（${entries.length}）`)
  }
  const { dosTime, dosDate } = dosDateTime(mtime ?? Math.floor(Date.now() / 1000))
  const chunks = []
  const centrals = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8')
    const raw = entry.directory ? Buffer.alloc(0) : readFileSync(entry.path)
    const crc = crc32(raw) >>> 0
    let method = METHOD_STORE
    let body = raw
    if (!entry.directory && raw.length > 0 && level > 0) {
      const compressed = deflateRawSync(raw, { level })
      if (compressed.length < raw.length) {
        method = METHOD_DEFLATE
        body = compressed
      }
    }
    if (raw.length > ZIP32_MAX || body.length > ZIP32_MAX || offset > ZIP32_MAX) {
      throw new Error(`ZIP 文件超过 ZIP32 4 GiB 上限：${entry.name}`)
    }

    const local = Buffer.alloc(30)
    local.writeUInt32LE(SIG_LOCAL, 0)
    local.writeUInt16LE(VERSION_NEEDED, 4)
    local.writeUInt16LE(FLAG_UTF8, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)

    chunks.push(local, nameBytes, body)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(SIG_CENTRAL, 0)
    central.writeUInt16LE(VERSION_MADE_BY, 4)
    central.writeUInt16LE(VERSION_NEEDED, 6)
    central.writeUInt16LE(FLAG_UTF8, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(dosTime, 12)
    central.writeUInt16LE(dosDate, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    const externalAttr = (((entry.mode << 16) >>> 0) | (entry.directory ? 0x10 : 0)) >>> 0
    central.writeUInt32LE(externalAttr, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBytes)

    offset += local.length + nameBytes.length + body.length
  }

  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0)
  if (offset > ZIP32_MAX || centralSize > ZIP32_MAX) {
    throw new Error('ZIP 中央目录超过 ZIP32 4 GiB 上限')
  }
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(SIG_EOCD, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  mkdirSync(dirname(outFile), { recursive: true })
  writeFileSync(outFile, Buffer.concat([...chunks, ...centrals, eocd]))
  return { entries: entries.length, bytes: offset + centralSize + eocd.length }
}

function findEocd(buffer) {
  const minOffset = Math.max(0, buffer.length - 65557)
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === SIG_EOCD) {
      const commentLen = buffer.readUInt16LE(i + 20)
      if (i + 22 + commentLen === buffer.length) return i
    }
  }
  throw new Error('ZIP 文件缺少合法的中央目录结束标记（EOCD）')
}

/** 列出 ZIP 归档里的所有条目元信息（供校验与按需提取复用）。 */
export function listZipEntries(archivePath) {
  const buffer = readFileSync(archivePath)
  const eocd = findEocd(buffer)
  const total = buffer.readUInt16LE(eocd + 10)
  const centralSize = buffer.readUInt32LE(eocd + 12)
  const centralOffset = buffer.readUInt32LE(eocd + 16)
  const end = centralOffset + centralSize
  if (end > eocd) throw new Error('ZIP 中央目录边界越界')

  const items = []
  let pos = centralOffset
  for (let i = 0; i < total; i++) {
    if (pos + 46 > end || buffer.readUInt32LE(pos) !== SIG_CENTRAL) {
      throw new Error(`ZIP 中央目录条目损坏（第 ${i} 项）`)
    }
    const method = buffer.readUInt16LE(pos + 10)
    const crc = buffer.readUInt32LE(pos + 16)
    const compressedSize = buffer.readUInt32LE(pos + 20)
    const uncompressedSize = buffer.readUInt32LE(pos + 24)
    const nameLen = buffer.readUInt16LE(pos + 28)
    const extraLen = buffer.readUInt16LE(pos + 30)
    const commentLen = buffer.readUInt16LE(pos + 32)
    const localOffset = buffer.readUInt32LE(pos + 42)
    const name = buffer.toString('utf8', pos + 46, pos + 46 + nameLen)
    items.push({ name, method, crc, compressedSize, uncompressedSize, localOffset })
    pos += 46 + nameLen + extraLen + commentLen
  }
  return { buffer, items }
}

/**
 * 从 ZIP 中精确提取指定条目（entryMap: { [zipEntryName]: destFilePath }），校验 CRC-32 与解压长度。
 */
export function extractZipEntries(archivePath, entryMap) {
  const { buffer, items } = listZipEntries(archivePath)
  const byName = new Map(items.map((item) => [item.name, item]))
  for (const [entryName, destPath] of Object.entries(entryMap)) {
    const item = byName.get(entryName)
    if (!item) throw new Error(`ZIP 里缺少必需条目：${entryName}`)
    if (buffer.readUInt32LE(item.localOffset) !== SIG_LOCAL) {
      throw new Error(`ZIP 本地文件头损坏：${entryName}`)
    }
    const localNameLen = buffer.readUInt16LE(item.localOffset + 26)
    const localExtraLen = buffer.readUInt16LE(item.localOffset + 28)
    const dataStart = item.localOffset + 30 + localNameLen + localExtraLen
    const slice = buffer.subarray(dataStart, dataStart + item.compressedSize)
    let data
    if (item.method === METHOD_STORE) {
      data = slice
    } else if (item.method === METHOD_DEFLATE) {
      data = inflateRawSync(slice)
    } else {
      throw new Error(`ZIP 条目使用了不支持的压缩方式（${item.method}）：${entryName}`)
    }
    if (data.length !== item.uncompressedSize) {
      throw new Error(`ZIP 条目解压长度不符：${entryName}`)
    }
    const actualCrc = crc32(data) >>> 0
    if (actualCrc !== item.crc) {
      throw new Error(`ZIP 条目 CRC-32 校验失败：${entryName}`)
    }
    mkdirSync(dirname(destPath), { recursive: true })
    writeFileSync(destPath, data)
  }
}
