import type { Clock } from '../channel/protocol.mjs'

const COALESCE_MS = 50
const REST_MS = 750

/** 合并跨帧通知；每轮读完给设备留出空档，期间的通知仍保证补读一轮。 */
export class ManagerIssueRefresh {
  private generation = 0
  private dirty = false
  private nextAt = 0
  private running: Promise<void> | null = null
  private wake: (() => void) | null = null
  private readonly clock: Clock
  private readonly online: () => boolean
  private readonly read: () => Promise<void>

  constructor(clock: Clock, online: () => boolean, read: () => Promise<void>) {
    this.clock = clock
    this.online = online
    this.read = read
  }

  request(): Promise<void> {
    this.dirty = true
    if (this.running) return this.running
    if (!this.online()) return Promise.resolve()
    const generation = this.generation
    this.running = (async () => {
      try {
        do {
          await new Promise<void>((resolve) => {
            const delay = Math.max(COALESCE_MS, this.nextAt - this.clock.now())
            const cancel = this.clock.setTimer(resolve, delay)
            this.wake = () => {
              cancel()
              resolve()
            }
          })
          if (generation !== this.generation || !this.online()) return
          this.wake = null
          this.dirty = false
          try {
            await this.read()
          } catch (error) {
            // 一轮读取失败不能丢掉在途收到的通知。没有新通知则把错误交给调用方。
            if (!this.dirty) throw error
          } finally {
            if (generation === this.generation) this.nextAt = this.clock.now() + REST_MS
          }
        } while (generation === this.generation && this.dirty && this.online())
      } finally {
        if (generation === this.generation) this.running = null
      }
    })()
    return this.running
  }

  stop() {
    this.generation++
    this.wake?.()
    this.wake = null
    this.running = null
    this.dirty = false
    this.nextAt = 0
  }
}
