import type { Commands, CoreChannel } from '@litch/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import { canForceSelectAgy, isAgyForceUnsupported } from './agy-account-rows.ts'
import { useAgyWait } from './useAgyWait.ts'

export { canForceSelectAgy, isAgyForceUnsupported }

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
type AgySelectParams = Commands['agy.accounts.select']['params'] & { force?: boolean }
export type AgyLoginTarget = { id: string; name: string; expectedCurrent: string }
export interface AgyAccountActionOptions {
  /** 仅当设备名册明确声明 forceSelect === true 时，选账号等待才允许展示停止并切换。 */
  allowForce?: boolean
}
export interface AgyForceSwitchControl {
  /** 暂停普通重试并准备弹出确认框；若当前不在可暂停的等待态返回 false。 */
  begin(): boolean
  /** 取消确认并恢复普通等待重试。 */
  resume(): boolean
  /** 确认后立即发送一次性强切请求；同一次等待只生效一次。 */
  confirm(): boolean
}

/** 确认后始终使用点击时的当前账号。只有设备明确表示尚未执行才允许取消等待或确认强切。 */
export function useAgyAccountAction(channel: CoreChannel, deviceId: string) {
  const { request, waiting, phase, cancel, pause, resume, force } = useAgyWait()
  const lock = useRef(false)
  const [pending, setPending] = useState<{
    action: Action
    id: string
    expectedCurrent: string
    canForce: boolean
  } | null>(null)
  const run = async (
    action: Action,
    id: string,
    expectedCurrent: string,
    options?: AgyAccountActionOptions,
  ) => {
    if (lock.current) return false
    lock.current = true
    const canForce =
      action === 'select' && options?.allowForce === true && expectedCurrent.trim().length > 0
    setPending({ action, id, expectedCurrent, canForce })
    const params = { deviceId, litchAgyAccountId: id, expectedCurrent }
    try {
      const result =
        action === 'select'
          ? await request<unknown>(
              () => channel.command('agy.accounts.select', params),
              canForce
                ? () => {
                    const forceParams: AgySelectParams = { ...params, force: true }
                    return channel.command('agy.accounts.select', forceParams)
                  }
                : undefined,
            )
          : await request<unknown>(() =>
              action === 'logout'
                ? channel.command('acp.auth.logout', { ...params, harness: 'agy' })
                : channel.command('agy.accounts.delete', params),
            )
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
      action: pending.action,
      expectedCurrent: pending.expectedCurrent,
      progress:
        pending.action === 'select' && phase === 'forcing'
          ? ('agy.running.forceSelect' as const)
          : (`agy.${waiting ? 'wait' : 'running'}.${pending.action}` as const),
      cancel: waiting ? cancel : null,
      forceSwitch:
        pending.canForce && waiting
          ? ({ begin: pause, resume, confirm: force } satisfies AgyForceSwitchControl)
          : null,
    },
  }
}
