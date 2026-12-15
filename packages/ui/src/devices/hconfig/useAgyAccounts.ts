import type { Commands, CoreChannel } from '@litch/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAgyWait } from './useAgyWait.ts'

type Roster = Commands['agy.accounts.list']['result']
type Listener = (deviceId: string) => void
const listeners = new WeakMap<CoreChannel, Set<Listener>>()

export function changedAgyAccounts(channel: CoreChannel, deviceId: string): void {
  for (const listener of listeners.get(channel) ?? []) listener(deviceId)
}

export function useAgyAccounts(channel: CoreChannel, deviceId: string, enabled: boolean) {
  const [view, setView] = useState<{ deviceId: string; roster: Roster | null; error?: unknown }>()
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision((n) => n + 1), [])
  useEffect(() => {
    if (!enabled || !deviceId) return
    const group = listeners.get(channel) ?? new Set<Listener>()
    listeners.set(channel, group)
    const listener = (id: string) => {
      if (id === deviceId) refresh()
    }
    group.add(listener)
    return () => {
      group.delete(listener)
    }
  }, [channel, deviceId, enabled, refresh])
  // biome-ignore lint/correctness/useExhaustiveDependencies: 刷新信号会重新请求同一份设备数据。
  useEffect(() => {
    if (!enabled || !deviceId) return
    let current = true
    void channel.command('agy.accounts.list', { deviceId }).then(
      (roster) => {
        if (current) setView({ deviceId, roster })
      },
      (error: unknown) => {
        if (current) setView({ deviceId, roster: null, error })
      },
    )
    return () => {
      current = false
    }
  }, [channel, deviceId, enabled, revision])
  const mine = enabled && view?.deviceId === deviceId ? view : null
  return { roster: mine?.roster ?? null, error: mine?.error, refresh }
}

export function quotaRows(quota: Commands['agy.accounts.quota']['result'] | null) {
  return Object.values(quota?.rateLimitsByLimitId ?? {}).flatMap((row) =>
    row?.primary ? [{ id: row.limitId, name: row.limitName ?? row.limitId, ...row.primary }] : [],
  )
}

type Action = 'select' | 'logout' | 'delete'
export type AgyLoginTarget = { id: string; name: string; expectedCurrent: string }

/** 确认后始终使用点击时的当前账号。只有设备明确表示尚未执行才允许取消等待。 */
export function useAgyAccountAction(channel: CoreChannel, deviceId: string) {
  const { request, waiting, cancel } = useAgyWait()
  const lock = useRef(false)
  const [pending, setPending] = useState<{ action: Action; id: string } | null>(null)
  const run = async (action: Action, id: string, expectedCurrent: string) => {
    if (lock.current) return false
    lock.current = true
    setPending({ action, id })
    const params = { deviceId, litchAgyAccountId: id, expectedCurrent }
    try {
      const result = await request<unknown>(() => {
        if (action === 'logout')
          return channel.command('acp.auth.logout', { ...params, harness: 'agy' })
        if (action === 'delete') return channel.command('agy.accounts.delete', params)
        return channel.command('agy.accounts.select', params)
      })
      return result !== undefined
    } finally {
      lock.current = false
      setPending(null)
      changedAgyAccounts(channel, deviceId)
    }
  }
  return {
    run,
    pending: pending && {
      id: pending.id,
      progress: `agy.${waiting ? 'wait' : 'running'}.${pending.action}` as const,
      cancel: waiting ? cancel : null,
    },
  }
}
