import type { ChannelErrorShape } from '@litch/core'
import { useCallback, useEffect, useRef, useState } from 'react'

export type AgyWaitPhase = 'idle' | 'waiting' | 'paused' | 'forcing'

interface WaitGate {
  generation: number
  timer: ReturnType<typeof setTimeout> | null
  paused: boolean
  /** 仅在经 pause() 明确进入确认流程后才允许触发一次强切。 */
  armed: boolean
  settled: boolean
  resolve(action: 'retry' | 'cancel' | 'force'): void
}

/**
 * 只重试设备明确拒绝、尚未执行的账号命令。请求在途时不能承诺取消。
 * 仅在调用方提供强切分支（选账号）且明确收到 busy + agyAccountIdle 时，
 * 允许暂停等待并在确认后发送一次性强切请求；强切失败不再自动重试。
 */
export function useAgyWait() {
  const [phase, setPhase] = useState<AgyWaitPhase>('idle')
  const gate = useRef<WaitGate | null>(null)
  const generation = useRef(0)
  const mounted = useRef(true)

  const setSafePhase = useCallback((next: AgyWaitPhase) => {
    if (mounted.current) setPhase(next)
  }, [])

  const clearGate = useCallback((entry: WaitGate) => {
    if (entry.timer !== null) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    if (gate.current === entry) gate.current = null
  }, [])

  const settle = useCallback(
    (action: 'retry' | 'cancel' | 'force'): boolean => {
      const current = gate.current
      if (!current || current.settled || current.generation !== generation.current) return false
      current.settled = true
      clearGate(current)
      current.resolve(action)
      return true
    },
    [clearGate],
  )

  const armRetryTimer = useCallback(
    (entry: WaitGate) => {
      if (entry.timer !== null) clearTimeout(entry.timer)
      entry.timer = setTimeout(() => {
        if (gate.current === entry && !entry.settled && !entry.paused) {
          entry.timer = null
          settle('retry')
        }
      }, 1500)
    },
    [settle],
  )

  const cancel = useCallback(() => {
    generation.current++
    const current = gate.current
    if (current && !current.settled) {
      current.settled = true
      clearGate(current)
      current.resolve('cancel')
    }
    setSafePhase('idle')
  }, [clearGate, setSafePhase])

  const pause = useCallback((): boolean => {
    const current = gate.current
    if (!current || current.settled || current.paused || current.generation !== generation.current)
      return false
    if (current.timer !== null) {
      clearTimeout(current.timer)
      current.timer = null
    }
    current.paused = true
    current.armed = true
    setSafePhase('paused')
    return true
  }, [setSafePhase])

  const resume = useCallback((): boolean => {
    const current = gate.current
    if (!current || current.settled || !current.paused || current.generation !== generation.current)
      return false
    current.paused = false
    setSafePhase('waiting')
    armRetryTimer(current)
    return true
  }, [armRetryTimer, setSafePhase])

  const force = useCallback((): boolean => {
    const current = gate.current
    if (!current || current.settled || !current.armed || current.generation !== generation.current)
      return false
    setSafePhase('forcing')
    return settle('force')
  }, [setSafePhase, settle])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      generation.current++
      const current = gate.current
      if (current && !current.settled) {
        current.settled = true
        clearGate(current)
        current.resolve('cancel')
      }
    }
  }, [clearGate])

  const request = useCallback(
    async <T>(send: () => Promise<T>, sendForce?: () => Promise<T>): Promise<T | undefined> => {
      const mine = generation.current
      while (mine === generation.current) {
        try {
          return await send()
        } catch (error) {
          const reason = error as ChannelErrorShape | null
          if (reason?.code !== 'busy' || reason.key !== 'agyAccountIdle') throw error
          if (mine !== generation.current) return
          setSafePhase('waiting')
          const next = await new Promise<'retry' | 'cancel' | 'force'>((resolve) => {
            const entry: WaitGate = {
              generation: mine,
              timer: null,
              paused: false,
              armed: false,
              settled: false,
              resolve,
            }
            gate.current = entry
            armRetryTimer(entry)
          })
          if (mine !== generation.current || next === 'cancel') return
          if (next === 'force') {
            if (!sendForce) return
            // 确认强切只发一次，任何失败直接抛给界面，不再回到等待重试循环。
            try {
              return await sendForce()
            } finally {
              if (mine === generation.current) setSafePhase('idle')
            }
          }
          setSafePhase('idle')
        }
      }
    },
    [armRetryTimer, setSafePhase],
  )

  return {
    request,
    waiting: phase === 'waiting' || phase === 'paused',
    phase,
    cancel,
    pause,
    resume,
    force,
  }
}
