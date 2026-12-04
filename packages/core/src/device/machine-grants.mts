import {
  TIMED_APPROVALS_MAX,
  type TimedApproval,
  timedApprovalActive,
} from '../../../protocol/src/timed-approvals.mjs'

interface Proof {
  id: string
  threadId: string
  expiresAt: number
  managerId?: string
}

export interface MachineGrantStore {
  load(): unknown
  save(value: { desktopId: string; grants: Proof[] }): void
}

interface Host {
  desktopId?: string
  now(): number
  store?(deviceId: string): MachineGrantStore | undefined
  log?(line: string): void
}

function isProof(value: unknown): value is Proof {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<Proof>
  return (
    typeof entry.id === 'string' &&
    entry.id.length > 0 &&
    typeof entry.threadId === 'string' &&
    entry.threadId.length > 0 &&
    (entry.managerId === undefined || typeof entry.managerId === 'string') &&
    typeof entry.expiresAt === 'number' &&
    Number.isSafeInteger(entry.expiresAt)
  )
}

/** 本机批准记录只归批准它的桌面身份。设备名单只能撤销或缩短，不能扩大本机授权。 */
export function createMachineGrants(host: Host) {
  const byDevice = new Map<string, Map<string, Proof>>()
  const proofs = (deviceId: string) => {
    let entries = byDevice.get(deviceId)
    if (entries) return entries
    entries = new Map()
    byDevice.set(deviceId, entries)
    if (!host.desktopId) return entries
    const raw = host.store?.(deviceId)?.load()
    if (raw && typeof raw === 'object') {
      const saved = raw as { desktopId?: unknown; grants?: unknown }
      if (saved.desktopId === host.desktopId && Array.isArray(saved.grants))
        for (const entry of saved.grants.slice(0, TIMED_APPROVALS_MAX))
          if (isProof(entry) && entry.expiresAt > host.now()) entries.set(entry.id, entry)
    }
    return entries
  }
  const save = (deviceId: string, entries: Map<string, Proof>) => {
    if (!host.desktopId) return
    try {
      host.store?.(deviceId)?.save({ desktopId: host.desktopId, grants: [...entries.values()] })
    } catch {
      host.log?.('无法保存本机操作限时授权')
    }
  }

  return {
    add(deviceId: string, { id, threadId, expiresAt, managerId }: Proof, limit: number): void {
      const entries = proofs(deviceId)
      for (const [key, entry] of entries)
        if (entry.threadId === threadId || entry.expiresAt <= host.now()) entries.delete(key)
      if (entries.size >= TIMED_APPROVALS_MAX) {
        const first = entries.keys().next().value
        if (first !== undefined) entries.delete(first)
      }
      entries.set(id, {
        id,
        threadId,
        expiresAt: Math.min(expiresAt, limit),
        ...(managerId ? { managerId } : {}),
      })
      save(deviceId, entries)
    },

    effective(deviceId: string, grant: TimedApproval): TimedApproval | null {
      const entry = proofs(deviceId).get(grant.id)
      if (
        !entry ||
        entry.threadId !== grant.threadId ||
        entry.managerId !== grant.managerId ||
        grant.scope !== ''
      )
        return null
      const expiresAt = Math.min(entry.expiresAt, grant.expiresAt)
      return expiresAt > host.now() ? { ...grant, expiresAt } : null
    },

    mayAuthorize(deviceId: string, threadId: string): boolean {
      const now = host.now()
      for (const entry of proofs(deviceId).values())
        if ((entry.threadId === threadId || entry.managerId) && entry.expiresAt > now) return true
      return false
    },

    /** 只有设备确实给出新名单才逐出本机记录；断线和读取失败只是暂时不能使用。 */
    reconcile(deviceId: string, grants: readonly TimedApproval[]): void {
      const entries = proofs(deviceId)
      const before = entries.size
      for (const [id, entry] of entries)
        if (
          entry.expiresAt <= host.now() ||
          !grants.some(
            (grant) =>
              grant.id === id &&
              grant.threadId === entry.threadId &&
              grant.managerId === entry.managerId &&
              grant.category === 'machine' &&
              grant.scope === '' &&
              timedApprovalActive(grant, host.now()),
          )
        )
          entries.delete(id)
      if (entries.size !== before) save(deviceId, entries)
    },

    revoke(deviceId: string, id: string): boolean {
      const entries = proofs(deviceId)
      if (!entries.delete(id)) return false
      save(deviceId, entries)
      return true
    },

    forget(deviceId: string): void {
      byDevice.set(deviceId, new Map())
      save(deviceId, proofs(deviceId))
    },
  }
}
