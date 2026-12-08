import type { AbortSignalLike, Clock } from '../channel/protocol.mjs'
import { type Rpc, RpcAbortError, RpcError, type RpcRequestOptions } from './rpc.mjs'

/** Claude 在读写会话之前返回的锁冲突。其他 -32009 可能是终态拒绝，不能据错误码重发。 */
export function isNativeSessionChanging(error: unknown): boolean {
  return (
    error instanceof RpcError &&
    error.code === -32009 &&
    error.message === '原生会话正在变更，请稍后重试'
  )
}

const METHODS = new Set([
  'thread/resume',
  'thread/read',
  'thread/turns/list',
  'turn/start',
  'turn/steer',
])
const DELAYS = [100, 200, 400, 800, 1200, 1200]
const RETRY_BUDGET_MS = 4500

function wait(clock: Clock, ms: number, signal: AbortSignalLike | undefined): Promise<void> {
  if (signal?.aborted) return Promise.reject(new RpcAbortError('cancelled', '已取消'))
  return new Promise((resolve, reject) => {
    const stop = clock.setTimer(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        stop()
        reject(new RpcAbortError('cancelled', '已取消'))
      },
      { once: true },
    )
  })
}

/**
 * 只重发收到明确「未受理」应答的请求，输入和客户端消息 ID 原样带回。
 * 整个重试使用同一条连接：应答丢失或连接换了就停止，也不把超时视为未受理。
 */
export async function requestAfterNativeChange(
  rpc: Rpc,
  clock: Clock,
  defaultTimeoutMs: number,
  method: string,
  params: unknown,
  options?: RpcRequestOptions,
): Promise<unknown> {
  if (!METHODS.has(method)) return rpc.request(method, params, options)
  const start = clock.now()
  const timeoutMs = options?.timeoutMs ?? defaultTimeoutMs
  const deadline = timeoutMs > 0 ? start + timeoutMs : Number.POSITIVE_INFINITY
  const retryUntil = Math.min(start + RETRY_BUDGET_MS, deadline)
  let previous: unknown
  for (let attempt = 0; ; attempt++) {
    if (options?.signal?.aborted) throw new RpcAbortError('cancelled', '已取消')
    if (rpc.closed) throw new RpcAbortError('closed', '设备未连接')
    if (previous && clock.now() >= retryUntil) throw previous
    const requestOptions =
      attempt > 0 && timeoutMs > 0
        ? { ...options, timeoutMs: Math.max(1, deadline - clock.now()) }
        : options
    try {
      return await rpc.request(method, params, requestOptions)
    } catch (error) {
      const delay = DELAYS[attempt]
      if (
        !isNativeSessionChanging(error) ||
        delay === undefined ||
        clock.now() + delay >= retryUntil
      )
        throw error
      previous = error
      await wait(clock, delay, options?.signal)
    }
  }
}
