import type { Commands, CoreChannel } from '@litch/core'
import { useCallback, useEffect, useState } from 'react'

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
