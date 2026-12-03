// 事件循环停顿的记录：设备进程的协议、心跳应答都在主线程上，主线程停多久，客户端就有多久收不到任何东西。
// 隔一段看一次这段时间里定时器最晚晚了多少，超过门槛记一条，排障时和 rpc 耗时、send.large 对照。
import { monitorEventLoopDelay } from 'node:perf_hooks'

export interface LoopStall {
  maxMs: number
  p99Ms: number
  windowMs: number
}

export function watchEventLoop(
  report: (stall: LoopStall) => void,
  { everyMs = 10_000, thresholdMs = 1000 } = {},
): () => void {
  const histogram = monitorEventLoopDelay({ resolution: 20 })
  histogram.enable()
  const timer = setInterval(() => {
    const maxMs = histogram.max / 1e6
    if (maxMs >= thresholdMs)
      report({
        maxMs: Math.round(maxMs),
        p99Ms: Math.round(histogram.percentile(99) / 1e6),
        windowMs: everyMs,
      })
    histogram.reset()
  }, everyMs).unref()
  return () => {
    clearInterval(timer)
    histogram.disable()
  }
}
