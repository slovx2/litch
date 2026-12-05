// 连接层的中间一层的下半部分：在一条传输上跑 JSON-RPC。
// 只管三件事：请求与应答配对（带超时和取消）、把通知交出去、对面发来的请求一定给应答。
import {
  isNotification,
  isRequest,
  isResponse,
  type JsonRpcId,
  type JsonRpcMessage,
  RPC_ERROR,
} from '../../../protocol/src/index.mjs'
import type { AbortSignalLike, Clock } from '../channel/protocol.mjs'
import { describeText, type Text } from '../phrase.mjs'
import { type CoreTrace, traceError, traceParams } from '../trace.mjs'
import type { ClientCloseSource, Transport } from './transport.mjs'

/** 对面明确回了一个错误 */
export class RpcError extends Error {
  readonly code: number
  readonly data: unknown

  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.name = 'RpcError'
    this.code = code
    this.data = data
  }
}

/** 请求没等到应答就结束了：连接断了、超时了，或者调用方取消了 */
export class RpcAbortError extends Error {
  readonly reason: 'closed' | 'timeout' | 'cancelled'

  constructor(reason: 'closed' | 'timeout' | 'cancelled', message: string) {
    super(message)
    this.name = 'RpcAbortError'
    this.reason = reason
  }
}

/**
 * 处理对面请求的一方用它表示“这个请求不用回了”：对面已经通知它在别处有了结果。
 * 其余情况一定要给应答。
 */
export const NO_REPLY: unique symbol = Symbol('no-reply')

export interface RpcRequestOptions {
  /** 凭据请求只记方法与结果类别；对端错误可能意外包含请求内容。 */
  sensitive?: boolean
  signal?: AbortSignalLike
  /** 不给就用连接的默认值；给 0 表示不设超时 */
  timeoutMs?: number
  /** 成功应答收到的同步边界：用于快照与通知排序，不能等到 Promise 的微任务。 */
  received?(): void
}

export interface RpcOptions {
  clock: Clock
  /** 请求的默认超时，默认 30 秒 */
  requestTimeoutMs?: number
  notification(method: string, params: unknown): void
  /**
   * 对面发来的请求。返回 undefined 表示不处理。
   * 不处理的请求会得到一个“方法不存在”的应答：不应答的话对面的回合会一直挂着。
   * id 是这个请求的编号，对面之后用它通知“这个请求已经有结果了”。
   */
  request?(method: string, params: unknown, id: JsonRpcId): Promise<unknown> | undefined
  /** 连接断了。只调用一次 */
  close(reason: Text | null): void
  /** 传输报设备忙、又恢复了（见 TransportHandlers.busy） */
  busy?(busy: boolean): void
  log?(line: string): void
  /** 每个请求的摘要（方法、标识字段、成败、耗时、错误原文）。不给就不记 */
  trace?: CoreTrace
}

export interface Rpc {
  request(method: string, params: unknown, options?: RpcRequestOptions): Promise<unknown>
  notify(method: string, params?: unknown): void
  /**
   * 接下来 forMs 毫秒里发的请求同时在途最多 max 个，其余排队。重连后各处一起重读（会话列表、看板、已读……）时用，
   * 免得一下子全压到刚缓过来的设备上；排着的请求轮到了才开始计超时
   */
  throttle(max: number, forMs: number): void
  close(source?: ClientCloseSource): void
  readonly closed: boolean
}

interface Pending {
  method: string
  resolve(value: unknown): void
  reject(error: Error): void
  stopTimer: (() => void) | null
  received?: () => void
}

/** 设备忙时到点的请求隔多久再看一次 */
const BUSY_RECHECK_MS = 1000
/** 设备忙过之后，延过期的请求再等这么久 */
const BUSY_AFTER_MS = 10_000
/** 限流闸里一个请求最多占名额这么久 */
const HOLD_MS = 5000

export function createRpc(transport: Transport, options: RpcOptions): Rpc {
  const defaultTimeout = options.requestTimeoutMs ?? 30_000
  const pending = new Map<JsonRpcId, Pending>()
  let nextId = 1
  let closed = false
  /** 设备忙（链路还通）。这期间到点的请求不按超时作废，接着等：设备回过神来应答就到，等太久传输会断开 */
  let busy = false

  const send = (message: JsonRpcMessage) => {
    if (!closed) transport.send(JSON.stringify(message))
  }

  const settle = (id: JsonRpcId): Pending | undefined => {
    const entry = pending.get(id)
    if (!entry) return undefined
    pending.delete(id)
    entry.stopTimer?.()
    return entry
  }

  const trace = options.trace
  /** 对面发来的请求答完了：记一条摘要 */
  const answered = (method: string, params: unknown, at: number, error: unknown) =>
    trace?.(
      'serverRequest',
      {
        method,
        ...traceParams(params),
        ok: error === null,
        ms: options.clock.now() - at,
        ...(error === null ? {} : { error: traceError(error) }),
      },
      error === null ? 'info' : 'warn',
    )

  const answer = (id: JsonRpcId, method: string, params: unknown) => {
    const at = options.clock.now()
    let handled: Promise<unknown> | undefined
    try {
      handled = options.request?.(method, params, id)
    } catch (error) {
      handled = Promise.reject(error)
    }
    if (!handled) {
      options.log?.(`对面发来了客户端不处理的请求：${method}`)
      answered(method, params, at, `客户端不处理 ${method}`)
      send({ id, error: { code: RPC_ERROR.methodNotFound, message: `客户端不处理 ${method}` } })
      return
    }
    handled.then(
      (result) => {
        answered(method, params, at, null)
        if (result !== NO_REPLY) send({ id, result: result ?? {} })
      },
      (error: unknown) => {
        answered(method, params, at, error)
        const message = error instanceof Error ? error.message : String(error)
        send({ id, error: { code: RPC_ERROR.internalError, message } })
      },
    )
  }

  const receive = (text: string) => {
    let message: JsonRpcMessage
    try {
      message = JSON.parse(text) as JsonRpcMessage
    } catch {
      options.log?.(`收到一帧不是 JSON 的内容，已丢弃（${text.length} 个字符）`)
      return
    }
    if (typeof message !== 'object' || message === null) return
    if (isRequest(message)) {
      answer(message.id, message.method, message.params)
    } else if (isNotification(message)) {
      options.notification(message.method, message.params)
    } else if (isResponse(message)) {
      // 编号为空的错误应答是对面在说“你发的东西我解析不了”，配不上任何请求，只能记下来
      const entry = message.id === null ? undefined : settle(message.id)
      if (!entry) {
        if ('error' in message)
          options.log?.(`对面报错（没有对应的请求）：${message.error.message}`)
        return
      }
      if ('error' in message) {
        const { code, message: text, data } = message.error
        entry.reject(new RpcError(code, text, data))
      } else {
        try {
          entry.received?.()
          entry.resolve(message.result)
        } catch (error) {
          entry.reject(error instanceof Error ? error : new Error(String(error)))
        }
      }
    }
  }

  /**
   * 限流闸：throttle 打开后的一段时间里发的请求，同时在途的最多 max 个，其余按先后排队，轮到了才发、才开始计超时。
   * 一个请求占名额最多 HOLD_MS，慢的不能把队伍一直堵着
   */
  let gate: { max: number; until: number } | null = null
  let held = 0
  const waiting: { go(): void; fail(error: Error): void }[] = []
  const pump = () => {
    while (gate && held < gate.max && waiting.length) {
      const next = waiting.shift()
      if (next) next.go()
    }
  }
  const admit = (
    dispatch: () => Pending | null,
    fail: (error: Error) => void,
    signal: AbortSignalLike | undefined,
  ) => {
    const go = () => {
      held++
      let released = false
      const release = () => {
        if (released) return
        released = true
        stop()
        held--
        pump()
      }
      const stop = options.clock.setTimer(release, HOLD_MS)
      const entry = dispatch()
      if (entry) {
        const { resolve, reject } = entry
        entry.resolve = (value) => {
          release()
          resolve(value)
        }
        entry.reject = (error) => {
          release()
          reject(error)
        }
      } else release()
    }
    if (gate && held < gate.max) return go()
    const item = { go, fail }
    waiting.push(item)
    // 排队时被取消：当场出队，不等轮到
    signal?.addEventListener(
      'abort',
      () => {
        const at = waiting.indexOf(item)
        if (at < 0) return
        waiting.splice(at, 1)
        fail(new RpcAbortError('cancelled', '已取消'))
      },
      { once: true },
    )
  }

  const shutdown = (reason: Text | null) => {
    if (closed) return
    closed = true
    const error = new RpcAbortError('closed', reason ? describeText(reason) : '连接已关闭')
    for (const queued of waiting.splice(0)) queued.fail(error)
    for (const id of [...pending.keys()]) settle(id)?.reject(error)
    options.close(reason)
  }

  transport.listen({
    message: receive,
    close(reason, summary) {
      // 主动关闭时 RPC 可能已停止等待，传输仍会补报最终关闭摘要。
      if (summary) options.trace?.('transport.close', { ...summary })
      shutdown(reason)
    },
    busy(next) {
      if (closed || busy === next) return
      busy = next
      options.busy?.(next)
    },
  })

  return {
    get closed() {
      return closed
    },

    request(method, params, requestOptions) {
      if (closed) return Promise.reject(new RpcAbortError('closed', '连接已关闭'))
      const signal = requestOptions?.signal
      if (signal?.aborted) return Promise.reject(new RpcAbortError('cancelled', '已取消'))
      const id = nextId++
      const timeoutMs = requestOptions?.timeoutMs ?? defaultTimeout
      const sent = new Promise<unknown>((resolve, reject) => {
        const dispatch = (): Pending | null => {
          if (closed) {
            reject(new RpcAbortError('closed', '连接已关闭'))
            return null
          }
          if (signal?.aborted) {
            reject(new RpcAbortError('cancelled', '已取消'))
            return null
          }
          const entry: Pending = {
            method,
            resolve,
            reject,
            stopTimer: null,
            ...(requestOptions?.received ? { received: requestOptions.received } : {}),
          }
          if (timeoutMs > 0) {
            /** 因设备忙延过期：设备刚回过神来时排着的请求正在处理，再给一段时间 */
            let deferred = false
            const expire = () => {
              if (pending.get(id) === entry && (busy || deferred)) {
                const after = busy ? BUSY_RECHECK_MS : Math.min(timeoutMs, BUSY_AFTER_MS)
                deferred = busy
                entry.stopTimer = options.clock.setTimer(expire, after)
                return
              }
              if (settle(id))
                reject(new RpcAbortError('timeout', `${method} 在 ${timeoutMs} 毫秒内未响应`))
            }
            entry.stopTimer = options.clock.setTimer(expire, timeoutMs)
          }
          pending.set(id, entry)
          // 协议里没有“取消请求”这回事，取消只是这一头不再等
          signal?.addEventListener(
            'abort',
            () => {
              if (settle(id)) reject(new RpcAbortError('cancelled', '已取消'))
            },
            { once: true },
          )
          send(params === undefined ? { id, method } : { id, method, params })
          return entry
        }
        // 刚连上的一阵子限流：没有超时的长请求不进闸，免得占着名额
        if (gate && timeoutMs > 0 && options.clock.now() < gate.until)
          admit(dispatch, reject, signal)
        else void dispatch()
      })
      if (trace) {
        const at = options.clock.now()
        const record = (error: unknown) =>
          trace(
            'rpc',
            {
              method,
              id,
              ...(requestOptions?.sensitive ? {} : traceParams(params)),
              ok: error === null,
              ms: options.clock.now() - at,
              ...(error === null || requestOptions?.sensitive ? {} : { error: traceError(error) }),
              ...(error instanceof RpcAbortError ? { aborted: error.reason } : {}),
            },
            error === null ? 'info' : 'warn',
          )
        sent.then(
          () => record(null),
          (error: unknown) => record(error),
        )
      }
      return sent
    },

    notify(method, params) {
      send(params === undefined ? { method } : { method, params })
    },

    throttle(max, forMs) {
      gate = { max: Math.max(1, max), until: options.clock.now() + forMs }
    },

    close(source) {
      if (closed) return
      transport.close(source)
      // 传输的实现应当回调 close；这里兜一下，保证等待中的请求一定会结束
      shutdown(null)
    },
  }
}
