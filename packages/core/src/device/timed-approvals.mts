// 限时授权在客户端核心里的一份副本：从会话所在设备读名单（list）、跟着 changed 更新，
// 给界面订阅（按设备），给客户端工具的审批判定（这个会话、这一类此刻放不放行）。
// 授予、撤销都是用户在界面上的操作，经这里发给设备；设备是唯一的准。
import {
  MANAGER_TIMED_APPROVAL,
  MANAGER_TIMED_APPROVAL_MAX_HOURS,
  type ManagerTimedApprovalList,
  TIMED_APPROVAL,
  type TimedApproval,
  type TimedApprovalCategory,
  type TimedApprovalRequests,
  timedApprovalCovers,
  validTimedApprovalHours,
} from '../../../protocol/src/timed-approvals.mjs'
import { ChannelError } from '../channel/protocol.mjs'
import type { HostSink } from '../channel/server.mjs'
import { RpcAbortError, RpcError } from '../connection/rpc.mjs'
import { phrase } from '../phrase.mjs'

export interface TimedApprovalsView {
  deviceId: string
  /** 设备支持限时授权（设备信息里列了扩展） */
  available: boolean
  managerScopes?: boolean
  managerThreads?: ManagerTimedApprovalList['managerThreads']
  /** 此刻生效的，按到期先后 */
  grants: TimedApproval[]
}

interface Host {
  deviceId: string
  online(): boolean
  supported(): boolean
  managerScopes?(): boolean
  now(): number
  request<M extends keyof TimedApprovalRequests>(
    method: M,
    params: TimedApprovalRequests[M]['params'],
  ): Promise<TimedApprovalRequests[M]['result']>
  projectMachine?(grant: TimedApproval): TimedApproval | null
  log?(line: string): void
}

function failure(error: unknown): ChannelError {
  if (error instanceof ChannelError) return error
  if (error instanceof RpcAbortError)
    return new ChannelError('offline', 'Device disconnected', phrase('timedApproval.offline'))
  if (
    error instanceof RpcError &&
    (error.code === -32601 ||
      (error.data as { litch?: string } | null)?.litch === 'extensionRequired')
  )
    return new ChannelError(
      'unsupported',
      'Timed approvals unavailable',
      phrase('timedApproval.unavailable'),
    )
  return new ChannelError('rejected', 'Timed approval failed', phrase('timedApproval.failed'))
}

export type TimedApprovalsStore = ReturnType<typeof createTimedApprovals>

export function createTimedApprovals(host: Host) {
  let grants: TimedApproval[] = []
  let managerThreads: ManagerTimedApprovalList['managerThreads'] = {}
  let epoch = 0
  let syncing: Promise<void> | null = null
  const sinks = new Set<HostSink>()
  const listeners = new Set<(grants: readonly TimedApproval[], confirmed: boolean) => void>()

  const live = () => grants.filter((grant) => grant.expiresAt > host.now())
  const project = (grant: TimedApproval) =>
    grant.category === 'machine' && host.projectMachine ? host.projectMachine(grant) : grant
  const view = (): TimedApprovalsView => ({
    deviceId: host.deviceId,
    available: host.supported(),
    ...(host.managerScopes?.() ? { managerScopes: true, managerThreads } : {}),
    grants: live().flatMap((grant) => project(grant) ?? []),
  })
  const publish = () => {
    const snapshot = view()
    for (const sink of sinks) sink.snapshot(snapshot)
  }
  const replace = (next: TimedApproval[], confirmed: boolean) => {
    grants = [...next].sort((a, b) => a.expiresAt - b.expiresAt)
    for (const listener of listeners) listener(live(), confirmed)
    publish()
  }
  const read = async () => {
    const mine = ++epoch
    if (!host.supported() || !host.online()) {
      // 断线时暂时停用，不把投影的空名单当成设备已经撤销。
      managerThreads = {}
      replace([], false)
      return
    }
    try {
      const result = host.managerScopes?.()
        ? await host.request(MANAGER_TIMED_APPROVAL.list, {})
        : await host.request(TIMED_APPROVAL.list, {})
      if (mine === epoch) {
        const list = result?.grants
        managerThreads = (result as ManagerTimedApprovalList)?.managerThreads ?? {}
        replace(Array.isArray(list) ? list : [], Array.isArray(list))
      }
    } catch (error) {
      if (mine !== epoch) return
      host.log?.(`限时授权名单读取失败：${String(error)}`)
      managerThreads = {}
      replace([], false)
    }
  }

  return {
    open(sink: HostSink) {
      sinks.add(sink)
      sink.snapshot(view())
      return () => {
        sinks.delete(sink)
      }
    },
    /** confirmed 只在收到完整设备名单时为 true。 */
    onChange(listener: (grants: readonly TimedApproval[], confirmed: boolean) => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    /** 这个会话、这一类（这个范围）此刻有没有生效的授权 */
    active(
      threadId: string | null,
      category: TimedApprovalCategory,
      scope = '',
    ): TimedApproval | null {
      if (!threadId || !host.supported() || !host.online()) return null
      let inherited: TimedApproval | null = null
      for (const grant of live()) {
        if (
          grant.category !== category ||
          grant.scope !== scope ||
          !timedApprovalCovers(grant, threadId, managerThreads)
        )
          continue
        const effective = project(grant)
        if (!effective) continue
        if (grant.threadId === threadId) return effective
        inherited ??= effective
      }
      return inherited
    },
    resync() {
      const readout = read()
      syncing = readout
      void readout.then(() => {
        if (syncing === readout) syncing = null
      })
    },
    /** 重连后先读最新授权，避免待对账时误出卡或沿用已撤销的授权。 */
    synced: () => syncing,
    refreshView: publish,
    lookup: (id: string) => live().find((grant) => grant.id === id),
    notification(method: string, params: unknown): boolean {
      if (method !== TIMED_APPROVAL.changed && method !== MANAGER_TIMED_APPROVAL.changed)
        return false
      if ((method === MANAGER_TIMED_APPROVAL.changed) !== !!host.managerScopes?.()) return true
      const received = params as Partial<ManagerTimedApprovalList> | null
      const list = received?.grants
      managerThreads = received?.managerThreads ?? {}
      epoch++
      replace(Array.isArray(list) ? (list as TimedApproval[]) : [], Array.isArray(list))
      return true
    },
    async grant(
      threadId: string,
      category: TimedApprovalCategory,
      hours: number,
      scope = '',
      machineDesktop?: string,
      managerTree = false,
    ) {
      const scoped = managerTree && host.managerScopes?.()
      if (!validTimedApprovalHours(hours) || (scoped && hours > MANAGER_TIMED_APPROVAL_MAX_HOURS))
        throw new ChannelError('invalid', 'Hours out of range', phrase('timedApproval.hoursRange'))
      if (!host.online()) throw failure(new RpcAbortError('closed', 'Device disconnected'))
      if (!host.supported()) throw failure(new RpcError(-32601, 'Timed approvals unavailable'))
      const grant = await host
        .request(scoped ? MANAGER_TIMED_APPROVAL.grant : TIMED_APPROVAL.grant, {
          threadId,
          category,
          hours,
          ...(scope ? { scope } : {}),
          ...(machineDesktop ? { machineDesktop } : {}),
        })
        .catch((error: unknown) => {
          throw failure(error)
        })
      // 设备随后还会发 changed；先按应答更新，判定不用等通知
      epoch++
      replace(
        [
          ...grants.filter(
            (one) =>
              !(
                one.threadId === threadId &&
                one.category === category &&
                one.scope === grant.scope
              ),
          ),
          grant,
        ],
        false,
      )
      return grant
    },
    async resize(id: string, hours: number) {
      if (!validTimedApprovalHours(hours) || hours > MANAGER_TIMED_APPROVAL_MAX_HOURS)
        throw new ChannelError('invalid', 'Hours out of range', phrase('timedApproval.hoursRange'))
      if (!host.online()) throw failure(new RpcAbortError('closed', 'Device disconnected'))
      if (!host.managerScopes?.())
        throw failure(new RpcError(-32601, 'Timed approvals unavailable'))
      // 由设备的完整通知刷新。旧的应答不覆盖更新的撤销或到期。
      return host.request(MANAGER_TIMED_APPROVAL.resize, { id, hours }).catch((error: unknown) => {
        throw failure(error)
      })
    },
    async revoke(id: string) {
      if (!host.online()) throw failure(new RpcAbortError('closed', 'Device disconnected'))
      const result = await host.request(TIMED_APPROVAL.revoke, { id }).catch((error: unknown) => {
        throw failure(error)
      })
      epoch++
      replace(
        grants.filter((one) => one.id !== id),
        false,
      )
      return result
    },
  }
}
