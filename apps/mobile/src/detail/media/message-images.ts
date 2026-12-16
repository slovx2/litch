import { base64Bytes, type FilePreview, PREVIEW_LIMIT } from '@litch/core'

type Original = Extract<FilePreview, { kind: 'ready' }>
type State =
  | 'loading'
  | 'manual'
  | 'tooLarge'
  | 'failed'
  | 'svgInvalid'
  | 'empty'
  | 'invalid'
  | { data: Original; uri: string; ratio: number }

type Request = { path: string; manual: boolean }
export interface Decode extends Request {
  data: Original
  pixels?: number
}

const AUTO_BYTES = 16 * 1024 * 1024
const AUTO_PIXELS = 10_000_000
const AUTO_IMAGES = 16

/** 一条回复共用原图和缩略图。串行交给临时离线视口，避免同时解码多张原图或阻塞 Hermes。 */
export class MessageImages {
  private read: (path: string, signal: AbortSignal) => Promise<FilePreview>
  private abort = new AbortController()
  private listeners = new Set<() => void>()
  private states = new Map<string, State>()
  private originals = new Map<string, Original>()
  private queue: Request[] = []
  private active: Request | null = null
  private decode: Decode | null = null
  private count = 0
  private bytes = 0
  private pixels = 0
  private extra = new Set<string>()
  private extraBytes = 0
  private paused = false

  constructor(read: (path: string, signal: AbortSignal) => Promise<FilePreview>) {
    this.read = read
  }

  subscribe = (callback: () => void) => {
    this.listeners.add(callback)
    return () => this.listeners.delete(callback)
  }
  current = () => this.decode
  state(path: string): State | undefined {
    return this.states.get(path)
  }
  private notify() {
    for (const callback of this.listeners) callback()
  }

  setPaused(paused: boolean) {
    this.paused = paused
    if (!paused) void this.next()
  }

  load(path: string, manual = false) {
    if (this.abort.signal.aborted || this.state(path) !== (manual ? 'manual' : undefined)) return
    this.states.set(path, 'loading')
    if (manual) this.queue.unshift({ path, manual })
    else this.queue.push({ path, manual })
    this.notify()
    void this.next()
  }

  private async next() {
    if (this.paused || this.active || this.abort.signal.aborted) return
    const request = this.queue.shift()
    if (!request) return
    this.active = request
    const { path, manual } = request
    if (
      !manual &&
      (this.count >= AUTO_IMAGES || this.bytes >= AUTO_BYTES || this.pixels >= AUTO_PIXELS)
    ) {
      this.finish(request, 'manual')
      return
    }
    if (!manual) this.count++
    try {
      const data = this.originals.get(path) ?? (await this.read(path, this.abort.signal))
      if (this.active !== request) return
      if (data.kind !== 'ready') {
        this.finish(
          request,
          data.kind === 'tooLarge' ? 'tooLarge' : data.kind === 'invalid' ? 'invalid' : 'failed',
        )
        return
      }
      if (
        (data.format !== 'image' && data.format !== 'svg') ||
        data.bytes < 1 ||
        data.bytes !== base64Bytes(data.dataBase64)
      ) {
        this.finish(request, 'invalid')
        return
      }
      if (data.bytes > PREVIEW_LIMIT[data.format]) {
        this.finish(request, 'tooLarge')
        return
      }
      // 自动读取的 16 MiB 只保留压缩数据，不受通用文件缓存淘汰影响。
      if (!manual) {
        this.bytes += data.bytes
        this.originals.set(path, data)
        // 未知大小的最后一次读取可能跨线。仅此一张暂存到点击时，之后不再自动读。
        if (this.bytes > AUTO_BYTES) {
          this.finish(request, 'manual')
          return
        }
      }
      this.decode = { ...request, data }
      this.notify()
    } catch {
      this.finish(request, 'failed')
    }
  }

  /** 只让已过结构预检的图进入解码器。手动授权仅属于当前任务。 */
  authorize(job: Decode, width: number, height: number) {
    if (this.decode !== job || !this.active) return false
    const pixels = width * height
    if (
      !(
        width > 0 &&
        height > 0 &&
        width <= 16384 &&
        height <= 16384 &&
        pixels <= (job.data.format === 'svg' ? 4_000_000 : 20_000_000)
      )
    ) {
      this.complete(job, null)
      return false
    }
    if (!job.manual && this.pixels + pixels > AUTO_PIXELS) {
      this.finish(this.active, 'manual')
      return false
    }
    job.pixels = pixels
    return true
  }

  complete(job: Decode, thumbnail: { uri: string; ratio: number } | 'empty' | null) {
    if (this.decode !== job || !this.active) return
    if (thumbnail === 'empty') {
      this.finish(this.active, 'empty')
      return
    }
    if (!thumbnail || !job.pixels) {
      this.finish(this.active, job.data.format === 'svg' ? 'svgInvalid' : 'invalid')
      return
    }
    if (!job.manual) this.pixels += job.pixels
    else if (!this.originals.has(job.path)) this.keepManual(job.path, job.data)
    this.finish(this.active, { data: job.data, ...thumbnail })
  }

  // 只在手动图成功后才换出旧图；被换出的图片需再次点按，不会在滚动时自动重读。
  private keepManual(path: string, data: Original) {
    for (const previous of this.extra) {
      if (this.extraBytes + data.bytes <= PREVIEW_LIMIT.image && this.extra.size < AUTO_IMAGES)
        break
      this.extraBytes -= this.originals.get(previous)?.bytes ?? 0
      this.extra.delete(previous)
      this.originals.delete(previous)
      this.states.set(previous, 'manual')
    }
    this.extraBytes += data.bytes
    this.extra.add(path)
    this.originals.set(path, data)
  }

  private finish(request: Request, state: State) {
    if (this.active !== request) return
    this.states.set(request.path, state)
    this.decode = null
    this.active = null
    this.notify()
    void Promise.resolve().then(() => this.next())
  }

  dispose() {
    this.active = null
    this.decode = null
    this.abort.abort()
    this.queue = []
    this.originals.clear()
    this.extra.clear()
    this.states.clear()
    this.listeners.clear()
  }
}
