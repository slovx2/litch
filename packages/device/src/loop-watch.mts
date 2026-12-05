// 设备协议和心跳在主线程上。卡顿摘要只记录固定操作名、耗时和利用率。
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { threadCpuUsage } from 'node:process'

const observedRpc = [
  'initialize',
  'runtime/info',
  'thread/list',
  'thread/read',
  'thread/resume',
  'thread/turns/list',
  'litch/manager/board/summary',
  'litch/manager/lines/read',
] as const
const observedMethods: ReadonlySet<string> = new Set(observedRpc)

type LoopOperation = (typeof observedRpc)[number] | 'rpc.other' | 'manager.startup'

type Sample = { operation: LoopOperation; ms: number }

export interface LoopStall {
  maxMs: number
  p99Ms: number
  windowMs: number
  /** 实际采样间隔；回调自己也可能因主线程停顿而迟到。 */
  elapsedMs: number
  activeMs: number
  utilization: number
  threadCpuMs: number
  /** 只代表本窗口量到的同步片段，不把 RPC 的异步等待当成阻塞。 */
  longestSync?: Sample
}

export interface LoopWatch {
  measure<T>(operation: LoopOperation, run: () => T): T
  stop(): void
}

export function rpcLoopOperation(method: string): LoopOperation {
  return observedMethods.has(method) ? (method as (typeof observedRpc)[number]) : 'rpc.other'
}

export function watchEventLoop(
  report: (stall: LoopStall) => void,
  { everyMs = 10_000, thresholdMs = 1000 } = {},
): LoopWatch {
  const histogram = monitorEventLoopDelay({ resolution: 20 })
  histogram.enable()
  let lastElu = performance.eventLoopUtilization()
  let lastCpu = threadCpuUsage()
  let lastAt = performance.now()
  let longest: Sample | undefined
  const timer = setInterval(() => {
    const now = performance.now()
    const elu = performance.eventLoopUtilization()
    const cpu = threadCpuUsage()
    const maxMs = histogram.max / 1e6
    if (maxMs >= thresholdMs || (longest?.ms ?? 0) >= thresholdMs)
      report({
        maxMs: Math.round(maxMs),
        p99Ms: Math.round(histogram.percentile(99) / 1e6),
        windowMs: everyMs,
        elapsedMs: Math.round(now - lastAt),
        activeMs: Math.round(elu.active - lastElu.active),
        utilization:
          Math.round(performance.eventLoopUtilization(elu, lastElu).utilization * 1000) / 1000,
        threadCpuMs: Math.round((cpu.user + cpu.system - lastCpu.user - lastCpu.system) / 1000),
        ...(longest ? { longestSync: longest } : {}),
      })
    longest = undefined
    lastAt = now
    lastElu = elu
    lastCpu = cpu
    histogram.reset()
  }, everyMs).unref()
  return {
    measure(operation, run) {
      const at = performance.now()
      try {
        return run()
      } finally {
        const ms = Math.round(performance.now() - at)
        if (ms >= 25 && (!longest || ms > longest.ms)) longest = { operation, ms }
      }
    },
    stop() {
      clearInterval(timer)
      histogram.disable()
    },
  }
}
