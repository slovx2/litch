// 一代配置只有一条出站长连接；断线后重新申请一次性票据。
import WebSocket from 'ws'
import type { DingTalkConnection } from '../../../protocol/src/dingtalk.mjs'
import { DINGTALK_CALLBACK, type DingTalkApi, DingTalkError, type DingTalkFixture } from './api.mjs'
import { object, string } from './content.mjs'

export class DingTalkStream {
  private lifecycle: AbortController | null = null
  private readonly state: (state: DingTalkConnection) => void
  private readonly ingest: (message: unknown) => void
  private readonly fixture: DingTalkFixture | undefined
  constructor(
    state: (state: DingTalkConnection) => void,
    ingest: (message: unknown) => void,
    fixture?: DingTalkFixture,
  ) {
    this.state = state
    this.ingest = ingest
    this.fixture = fixture
  }

  start(api: DingTalkApi): void {
    this.stop()
    const controller = new AbortController()
    this.lifecycle = controller
    void this.run(api, controller.signal)
  }

  stop(): void {
    this.lifecycle?.abort()
    this.lifecycle = null
  }

  private async run(api: DingTalkApi, signal: AbortSignal): Promise<void> {
    let retry = this.fixture?.reconnectMs ?? 1000
    while (!signal.aborted) {
      this.state('connecting')
      try {
        const endpoint = await api.open(signal)
        if (signal.aborted) return
        await this.socket(endpoint, signal, () => {
          retry = this.fixture?.reconnectMs ?? 1000
          this.state('online')
        })
        if (!signal.aborted) this.state('offline')
      } catch (error) {
        if (signal.aborted) return
        this.state(
          error instanceof DingTalkError && error.kind === 'rateLimited'
            ? 'rateLimited'
            : error instanceof DingTalkError &&
                ['authentication', 'permission', 'rejected'].includes(error.kind)
              ? 'authentication'
              : 'offline',
        )
      }
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', finish)
          resolve()
        }
        const timer = setTimeout(
          finish,
          retry + (this.fixture ? 0 : (Math.random() * retry) / 4),
        ).unref()
        signal.addEventListener('abort', finish, { once: true })
        if (signal.aborted) finish()
      })
      retry = Math.min(60000, retry * 2)
    }
  }

  private socket(url: URL, signal: AbortSignal, connected: () => void): Promise<void> {
    return new Promise((resolve) => {
      const ws = new WebSocket(url, {
        handshakeTimeout: 10000,
        maxPayload: 1024 * 1024,
        followRedirects: false,
        perMessageDeflate: false,
      })
      const stop = () => ws.terminate()
      const heartbeatMs = this.fixture?.heartbeatMs ?? 45000
      let seen = true
      const timer = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return
        if (!seen) return stop()
        seen = false
        ws.ping()
      }, heartbeatMs).unref()
      signal.addEventListener('abort', stop, { once: true })
      ws.on('open', connected)
      ws.on('pong', () => {
        seen = true
      })
      ws.on('error', stop)
      ws.on('close', () => {
        clearInterval(timer)
        signal.removeEventListener('abort', stop)
        resolve()
      })
      ws.on('message', (raw, binary) => {
        if (signal.aborted || binary) return
        seen = true
        try {
          const frame = object(JSON.parse(raw.toString()))
          const headers = object(frame.headers)
          const topic = headers.topic
          if (frame.type === 'SYSTEM' && topic === 'disconnect') return stop()
          const id = string(headers.messageId)
          const data = typeof frame.data === 'string' ? JSON.parse(frame.data) : frame.data
          if (!id || ws.readyState !== WebSocket.OPEN) return
          let reply: unknown
          let code = 200
          if (frame.type === 'SYSTEM' && topic === 'ping') reply = { opaque: object(data).opaque }
          else if (frame.type === 'CALLBACK' && topic === DINGTALK_CALLBACK) {
            try {
              this.ingest(data)
            } catch {
              code = 500
            }
            reply = { response: null }
          } else return
          ws.send(
            JSON.stringify({
              code,
              message: code === 200 ? 'OK' : 'Retry',
              headers: { messageId: id, contentType: 'application/json' },
              data: JSON.stringify(reply),
            }),
            (error) => {
              if (error) stop()
            },
          )
        } catch {
          // 无法解析的帧不回成功，也不记原文。
        }
      })
      if (signal.aborted) stop()
    })
  }
}
