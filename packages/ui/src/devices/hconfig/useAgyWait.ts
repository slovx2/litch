import type { ChannelErrorShape } from '@litch/core'
import { useCallback, useEffect, useRef, useState } from 'react'

/** 只重试设备明确拒绝、尚未执行的账号命令。请求在途时不能承诺取消。 */
export function useAgyWait() {
  const [waiting, setWaiting] = useState(false)
  const pending = useRef<(() => void) | null>(null)
  const generation = useRef(0)
  const cancel = useCallback(() => {
    generation.current++
    pending.current?.()
    pending.current = null
    setWaiting(false)
  }, [])
  useEffect(() => {
    return () => {
      generation.current++
      pending.current?.()
    }
  }, [])
  const request = useCallback(async <T>(send: () => Promise<T>): Promise<T | undefined> => {
    const mine = generation.current
    while (mine === generation.current) {
      try {
        return await send()
      } catch (error) {
        const reason = error as ChannelErrorShape | null
        if (reason?.code !== 'busy' || reason.key !== 'agyAccountIdle') throw error
        if (mine !== generation.current) return
        setWaiting(true)
        const retry = await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(true), 1500)
          pending.current = () => {
            clearTimeout(timer)
            resolve(false)
          }
        })
        if (!retry || mine !== generation.current) return
        pending.current = null
        setWaiting(false)
      }
    }
  }, [])
  return { request, waiting, cancel }
}
