// 两种传输共用的那一半：把一条已经握完手的 WebSocket 包成核心要的传输接口。
// 本机套接字和 ssh 的标准输入输出上跑的是同一种格式（一帧一条 JSON），所以这里只有一份。
import { phrase, type Text, type Transport, type TransportHandlers } from '@litch/core'
import { WebSocket } from 'ws'

/** 一个很长的会话读回来可以有几十兆 */
export const MAX_PAYLOAD = 512 * 1024 * 1024

export interface WrapOptions {
  /**
   * 心跳：隔这么久发一个 ping，对面在 timeoutMs 之内什么都没发回来就当它死了，主动断开。
   * ssh 假死很常见，光等 ssh 自己发现要好几分钟。本机套接字不用。
   */
  heartbeat?: { everyMs: number; timeoutMs: number }
  /**
   * 区分“链路断了”和“设备忙”（只给 ssh 用）。心跳发出 probeAfterMs 后还没动静，就另起一条 ssh 看主机还通不通；
   * 到了 timeoutMs 它已经答“通”的，算设备忙：不断开，交给核心 busy(true)，最多等到心跳发出后 graceMs。
   * 探测没答、答“不通”的照原样断开，真断了的链路发现得一样快。期间有任何动静就静默恢复，报 busy(false)
   */
  busy?: {
    probeAfterMs: number
    graceMs: number
    probe(signal: AbortSignal): Promise<boolean>
  }
  /** 入站字节的进展（不是完整 WebSocket 消息）。大帧未传完时 pong 也可能排在它后面。 */
  activity?(received: () => void): () => void
  /** 不是自己关的时候，问一句断开的原因（ssh 退出时留下的报错比 WebSocket 的关闭码有用） */
  reason?(): Text | null
  /** 传输结束了，不管是谁关的。只调一次 */
  ended?(): void
  /**
   * 承载这条 WebSocket 的东西自己没了（ssh 进程退了）。调用方在那时调 report，这边就按断开收场，
   * 不等 WebSocket 自己发现：它是从流的结束、关闭事件上知道的，那一串事件不保证走得完
   */
  lost?(report: () => void): void
}

export function wrapSocket(socket: WebSocket, options: WrapOptions = {}): Transport {
  let handlers: TransportHandlers | null = null
  let closed = false
  // 打开之后、有人来听之前到达的帧先留着
  const backlog: string[] = []
  let closedWith: { reason: Text | null } | null = null
  let beat: NodeJS.Timeout | null = null
  let deadline: NodeJS.Timeout | null = null
  let probeTimer: NodeJS.Timeout | null = null
  let probing: AbortController | null = null
  /** 这一拍的探测结果：null 是还没答 */
  let reachable: boolean | null = null
  /** 心跳超时了、但主机还通，正在等设备回过神来 */
  let busy = false
  /** 上一拍心跳时这条 WebSocket 已经在“正在关闭”上了 */
  let stalled = false
  let stopActivity: (() => void) | undefined

  const finish = (reason: Text | null) => {
    if (closed) return
    closed = true
    if (beat) clearInterval(beat)
    if (deadline) clearTimeout(deadline)
    stopProbe()
    stopActivity?.()
    options.ended?.()
    if (handlers) handlers.close(reason)
    else closedWith = { reason }
  }

  /** 对面有动静：不管是应答心跳还是发来一帧，都说明它还活着 */
  const alive = () => {
    if (deadline) clearTimeout(deadline)
    deadline = null
    stopProbe()
    if (busy) {
      busy = false
      if (!closed) handlers?.busy?.(false)
    }
  }
  function stopProbe() {
    if (probeTimer) clearTimeout(probeTimer)
    probeTimer = null
    probing?.abort()
    probing = null
    reachable = null
  }

  if (options.heartbeat) {
    stopActivity = options.activity?.(alive)
    const { everyMs, timeoutMs } = options.heartbeat
    beat = setInterval(() => {
      // 上一拍就在关了，到这一拍还没关完：不会再有动静了，按断开收场
      if (socket.readyState === WebSocket.CLOSING && stalled) {
        finish(options.reason?.() ?? phrase('connect.dropped'))
        socket.terminate()
        return
      }
      stalled = socket.readyState === WebSocket.CLOSING
      if (socket.readyState !== WebSocket.OPEN || deadline) return
      socket.ping()
      const sent = Date.now()
      const lost = (reason: Text) => {
        finish(reason)
        socket.terminate()
      }
      const watch = options.busy
      if (watch)
        probeTimer = setTimeout(() => {
          probeTimer = null
          const controller = new AbortController()
          probing = controller
          watch.probe(controller.signal).then(
            (ok) => {
              if (probing === controller) reachable = ok
            },
            () => {
              if (probing === controller) reachable = false
            },
          )
        }, watch.probeAfterMs)
      deadline = setTimeout(() => {
        if (!watch || reachable !== true) return lost(phrase('connect.heartbeat'))
        busy = true
        handlers?.busy?.(true)
        deadline = setTimeout(
          () => lost(phrase('connect.unresponsive', { seconds: Math.round(watch.graceMs / 1000) })),
          Math.max(0, sent + watch.graceMs - Date.now()),
        )
      }, timeoutMs)
    }, everyMs)
    socket.on('pong', alive)
  }

  socket.on('message', (data, isBinary) => {
    alive()
    if (isBinary) return
    const text = data.toString()
    if (handlers) handlers.message(text)
    else backlog.push(text)
  })
  socket.on('close', (code, reason) => {
    if (code === 1000) return finish(null)
    finish(options.reason?.() ?? (reason.toString() || phrase('connect.closed', { code })))
  })
  socket.on('error', (error) =>
    finish(
      (error as NodeJS.ErrnoException).code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH'
        ? `Response exceeds the WebSocket ${MAX_PAYLOAD / 1024 / 1024} MiB limit; use paginated history.`
        : error.message || options.reason?.() || phrase('connect.dropped'),
    ),
  )
  options.lost?.(() => {
    if (closed) return
    finish(options.reason?.() ?? phrase('connect.dropped'))
    socket.terminate()
  })

  return {
    send(text) {
      if (socket.readyState === WebSocket.OPEN) socket.send(text)
    },
    listen(next) {
      handlers = next
      for (const text of backlog.splice(0)) next.message(text)
      if (closedWith) next.close(closedWith.reason)
    },
    close() {
      socket.close(1000)
      // 对面不回关闭帧的话不能一直挂着
      setTimeout(() => {
        socket.terminate()
        finish(null)
      }, 1000).unref()
    },
  }
}
