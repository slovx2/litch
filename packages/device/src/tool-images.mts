import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { IMAGE_BYTES, type ImageReadResult } from '../../protocol/src/media-images.mjs'
import {
  TOOL_IMAGE_LIMIT,
  TOOL_IMAGE_PREFIX,
  type ToolImage,
} from '../../protocol/src/tool-images.mjs'
import { MediaImages } from './media-images.mjs'
import type { StoreReply, StoreRequest } from './tool-image-store.mjs'
import { isObject } from './wire.mjs'

/** 单次库操作超过这么久记一行日志，方便区分“库慢”和“传输慢” */
const SLOW_MS = 1000
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const picture = (block: unknown): boolean =>
  isObject(block) && ['image', 'inputImage', 'input_image'].includes(String(block.type))
type Request = StoreRequest extends infer R
  ? R extends { id: number }
    ? Omit<R, 'id'>
    : never
  : never
type Found = { item: Record<string, unknown>; owner: string }

/** 图片库所在的 worker：请求按发出顺序处理，所以先发的写入对后发的查询总是可见 */
class StoreLink {
  private readonly worker: Worker
  private readonly waiting = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void; op: string }
  >()
  private sequence = 0
  private exited: Promise<void>
  private closing = false
  broken = false
  constructor(path: string, log: (line: string) => void) {
    this.worker = new Worker(new URL('./tool-image-store.mjs', import.meta.url), {
      workerData: { toolImageStore: path },
    })
    this.worker.on('message', (reply: StoreReply) => {
      const call = this.waiting.get(reply.id)
      if (!call) return
      this.waiting.delete(reply.id)
      if (!this.closing && this.waiting.size === 0) this.worker.unref()
      if (reply.ms > SLOW_MS) log(`工具图片库 ${call.op} 用时 ${Math.round(reply.ms)}ms`)
      if (reply.ok) call.resolve(reply.value)
      else call.reject(new Error(reply.error))
    })
    const fail = (why: string) => {
      if (!this.broken) log(`工具图片库不可用：${why}`)
      this.broken = true
      for (const call of this.waiting.values()) call.reject(new Error(why))
      this.waiting.clear()
      this.worker.unref()
    }
    this.worker.on('error', (error: unknown) =>
      fail(error instanceof Error ? error.message : String(error)),
    )
    this.exited = new Promise((resolve) =>
      this.worker.once('exit', (code) => {
        if (!this.closing || code !== 0 || this.waiting.size) fail('worker exited')
        resolve()
      }),
    )
    // 只在有请求等着应答时 ref：闲着的图片库不能拦着进程退出（设备进程启动失败时主流程已经报错，
    // 进程不退的话拉起它的 start 一直等就绪），等着应答时又不能让进程提前退出、把应答丢了。
    // 给 Worker 挂 message 监听会把它 ref 上，所以挂完监听再 unref
    this.worker.unref()
  }
  call<T>(request: Request): Promise<T> {
    if (this.broken || (this.closing && request.op !== 'close'))
      return Promise.reject(new Error('tool image store is unavailable'))
    const id = ++this.sequence
    return new Promise<T>((resolve, reject) => {
      if (this.waiting.size === 0) this.worker.ref()
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject, op: request.op })
      this.worker.postMessage({ ...request, id })
    })
  }
  async close(): Promise<void> {
    this.closing = true
    // 关闭期间一直 ref 着、等它真的退出（最多 5 秒）：调用方在 await 这一步，不能让进程半路自己退了
    this.worker.ref()
    if (!this.broken) void this.call({ op: 'close' }).catch(() => {})
    let timer: NodeJS.Timeout | undefined
    const timedOut = await Promise.race([
      this.exited,
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), 5000)
      }),
    ])
    clearTimeout(timer)
    if (timedOut) await this.worker.terminate()
  }
}

/** 原始图片只存设备私有数据库；只接工具结果，不遍历参数、用户附件或任意 JSON。 */
export class ToolImages {
  private readonly store: StoreLink
  private readonly media = new MediaImages()
  private readonly pending = new Map<string, Promise<ToolImage | null>>()
  private decoding = 0
  private readonly decodeQueue: (() => void)[] = []
  private activeReads = 0
  private closed = false
  private workers = new Set<Worker>()
  readonly enabled: () => boolean
  constructor(directory: string, enabled: () => boolean, log: (line: string) => void = () => {}) {
    this.store = new StoreLink(join(directory, 'tool-images.sqlite'), log)
    this.enabled = () => !this.closed && !this.store.broken && enabled()
  }
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.media.close()
    for (const worker of this.workers) void worker.terminate()
    await this.store.close()
  }
  async read(source: string): Promise<ImageReadResult> {
    if (!this.enabled()) return { kind: 'unsupported' }
    if (this.activeReads >= 4) return { kind: 'busy' }
    this.activeReads++
    try {
      const id = source.slice(TOOL_IMAGE_PREFIX.length)
      if (!/^[a-f0-9]{64}$/.test(id)) return { kind: 'invalid' }
      const row = await this.store.call<Uint8Array | null>({ op: 'read', image: id })
      if (!this.enabled()) return { kind: 'unsupported' }
      if (!row) return { kind: 'missing' }
      const data = Buffer.from(row.buffer, row.byteOffset, row.byteLength)
      return {
        kind: 'ready',
        format: 'image',
        bytes: data.length,
        dataBase64: data.toString('base64'),
      }
    } catch {
      return { kind: 'missing' }
    } finally {
      this.activeReads--
    }
  }
  /** 缩略图解码最多两个同时跑，每个都在一次性的 worker 里 */
  private async decodeSlot(): Promise<void> {
    while (this.decoding >= 2) await new Promise<void>((resolve) => this.decodeQueue.push(resolve))
    this.decoding++
  }
  private thumbnail(bytes: Buffer): Promise<Omit<ToolImage, 'id' | 'tool'> | null> {
    return new Promise((resolve) => {
      const worker = new Worker(new URL('./tool-image-thumbnail.mjs', import.meta.url), {
        workerData: bytes,
        resourceLimits: { maxOldGenerationSizeMb: 160 },
      })
      this.workers.add(worker)
      const timer = setTimeout(() => {
        void worker.terminate()
        resolve(null)
      }, 5000)
      worker.once('message', (meta: Omit<ToolImage, 'id' | 'tool'> | null) => {
        clearTimeout(timer)
        resolve(meta)
      })
      worker.once('error', () => {
        clearTimeout(timer)
        resolve(null)
      })
      worker.once('exit', () => {
        this.workers.delete(worker)
        clearTimeout(timer)
        resolve(null)
      })
    })
  }
  private async save(id: string, bytes: Buffer, tool: string): Promise<ToolImage | null> {
    const known = await this.store.call<ToolImage | null>({ op: 'meta', image: id })
    if (known) return known
    await this.decodeSlot()
    try {
      const meta = await this.thumbnail(bytes)
      if (!meta || !this.enabled()) return null
      const image = { ...meta, id, tool }
      await this.store.call({ op: 'insert', image: id, data: bytes, meta: JSON.stringify(image) })
      return image
    } finally {
      this.decoding--
      this.decodeQueue.shift()?.()
    }
  }
  private async asset(bytes: Buffer, tool: string): Promise<ToolImage | null> {
    if (!this.enabled() || bytes.length < 24 || bytes.length > IMAGE_BYTES) return null
    const id = hash(bytes)
    let job = this.pending.get(id)
    if (!job) {
      // 库写满、坏了时这张图就不存了，条目照常剥掉原图，不能让整帧失败
      job = this.save(id, bytes, tool)
        .catch(() => null)
        .finally(() => this.pending.delete(id))
      this.pending.set(id, job)
    }
    const found = await job
    return found ? { ...found, tool } : null
  }
  private async blockImage(block: unknown, tool: string): Promise<ToolImage | null> {
    if (!isObject(block)) return null
    const source = isObject(block.source) ? block.source : block
    let data = typeof source.data === 'string' ? source.data : null
    if (!data) {
      const url = block.imageUrl ?? block.image_url
      if (typeof url !== 'string' || !/^data:image\/(png|jpeg|gif|webp);base64,/.test(url))
        return null
      data = url.slice(url.indexOf(',') + 1)
    }
    if (
      data.length > Math.ceil(IMAGE_BYTES / 3) * 4 ||
      data.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
    )
      return null
    return this.asset(Buffer.from(data, 'base64'), tool)
  }
  /**
   * 同一条目首次得到的图片稳定绑定；历史重开不因源文件后来改变而换图。
   * bound：这一帧里查到的和刚绑上的，键是条目键；值为空数组表示绑过、图已被回收
   */
  private async item(
    item: Record<string, unknown>,
    owner: string,
    bound: Map<string, ToolImage[]>,
    binds: [string, string][],
  ): Promise<boolean> {
    const tool = String(item.tool ?? item.name ?? 'view_image').slice(0, 256)
    const result = isObject(item.result) ? item.result : null
    const blocks =
      item.type === 'mcpToolCall'
        ? result?.content
        : item.type === 'dynamicToolCall'
          ? item.contentItems
          : item.output
    const images = Array.isArray(blocks) ? blocks.filter(picture) : []
    const key = hash(`${owner}:${String(item.id)}`)
    let refs: ToolImage[] = []
    if (this.enabled()) {
      const saved = bound.get(key)
      if (saved) refs = [...saved]
      for (const block of images.slice(0, TOOL_IMAGE_LIMIT)) {
        const image = await this.blockImage(block, tool)
        if (image && !refs.some((ref) => ref.id === image.id)) refs.push(image)
      }
      if (!refs.length && item.type === 'imageView' && String(item.id).endsWith(':image')) {
        const original = bound.get(hash(`${owner}:${String(item.id).slice(0, -6)}`))
        if (original) refs = [...original]
      }
      if (!saved && !refs.length && item.type === 'imageView' && typeof item.path === 'string') {
        const read = await this.media.read('tool-images', item.path)
        if (read.kind === 'ready') {
          const image = await this.asset(Buffer.from(read.dataBase64, 'base64'), tool)
          if (image) refs.push(image)
        }
      }
      refs = refs.slice(0, TOOL_IMAGE_LIMIT)
      if (refs.length && this.enabled()) {
        bound.set(key, refs)
        binds.push([key, JSON.stringify(refs.map(({ id, tool }) => ({ id, tool })))])
      }
    }
    // 面向声明过能力的 UI，原始大图一律摘下；不能让关闭开关绕回旧的内联显示路径。
    if (Array.isArray(blocks) && images.length) {
      const clean = blocks.filter((block) => !picture(block))
      if (item.type === 'mcpToolCall' && result) item.result = { ...result, content: clean }
      else if (item.type === 'dynamicToolCall') item.contentItems = clean
      else item.output = clean
    }
    delete item.litchToolImages
    if (this.enabled() && refs.length) item.litchToolImages = refs
    return images.length > 0 || item.type === 'imageView' || refs.length > 0
  }
  /** 仅沿标准条目容器前进，不误读用户消息/工具参数里的路径或图片。找到的工具条目放进 found */
  private collect(value: unknown, owner: string, found: Found[]): boolean {
    if (!isObject(value)) return false
    // experimental rawResponseItem 通知也可能含原始工具图片。客户端不用它恢复图，仍须剥离大图。
    if (
      ['function_call_output', 'custom_tool_call_output'].includes(String(value.type)) &&
      Array.isArray(value.output)
    ) {
      const clean = value.output.filter((block) => !picture(block))
      if (clean.length === value.output.length) return false
      value.output = clean
      return true
    }
    if (typeof value.type === 'string' && typeof value.id === 'string') {
      if (
        ['mcpToolCall', 'dynamicToolCall', 'functionCallOutput', 'imageView'].includes(value.type)
      )
        found.push({ item: value, owner })
      return false
    }
    let changed = false
    const thread = isObject(value.thread) ? value.thread : null
    const nextOwner =
      thread && typeof thread.id === 'string'
        ? `${owner.split(':')[0]}:${thread.id}`
        : typeof value.threadId === 'string'
          ? `${owner.split(':')[0]}:${value.threadId}`
          : owner
    // 恢复首屏放在内嵌分页里；沿用本次应答确定的会话归属和外层连接能力闸。
    for (const key of ['thread', 'turn', 'item', 'initialTurnsPage'])
      if (isObject(value[key])) changed = this.collect(value[key], nextOwner, found) || changed
    for (const key of ['turns', 'items', 'data'])
      if (Array.isArray(value[key]))
        for (const child of value[key]) changed = this.collect(child, nextOwner, found) || changed
    return changed
  }
  /** 一帧里的全部工具条目一次查完绑定、一次写回，长会话恢复不再逐条往返 */
  async decorate(value: unknown, owner: string): Promise<boolean> {
    const found: Found[] = []
    let changed = this.collect(value, owner, found)
    if (!found.length) return changed
    const bound = new Map<string, ToolImage[]>()
    if (this.enabled()) {
      const keys = found.flatMap(({ item, owner }) => {
        const id = String(item.id)
        const key = hash(`${owner}:${id}`)
        return item.type === 'imageView' && id.endsWith(':image')
          ? [key, hash(`${owner}:${id.slice(0, -6)}`)]
          : [key]
      })
      const saved = await this.store
        .call<Record<string, ToolImage[]>>({ op: 'refs', keys })
        .catch(() => ({}))
      for (const [key, refs] of Object.entries(saved)) bound.set(key, refs)
    }
    const binds: [string, string][] = []
    for (const { item, owner } of found)
      changed = (await this.item(item, owner, bound, binds)) || changed
    if (binds.length && this.enabled())
      await this.store.call({ op: 'bind', rows: binds }).catch(() => {})
    return changed
  }
}
