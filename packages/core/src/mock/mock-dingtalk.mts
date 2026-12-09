import type { DingTalkState, DingTalkUpdate } from '../../../protocol/src/dingtalk.mjs'
import { ChannelError } from '../channel/protocol.mjs'
import type { HostSink } from '../channel/server.mjs'
import type { DeviceView } from '../model.mjs'

export function createMockDingTalk(
  deviceOf: (id: string) => DeviceView | undefined,
  configured: boolean,
) {
  const data = new Map<string, DingTalkState>()
  const listeners = new Map<string, Set<HostSink>>()
  function read(id: string): DingTalkState {
    const current = data.get(id)
    if (current) return current
    const value: DingTalkState = {
      admin: true,
      configured,
      enabled: configured,
      corpId: configured ? 'demo-org' : '',
      managerId: configured ? 'demo-manager' : '',
      connection: configured ? 'online' : 'disabled',
      managers: [{ id: 'demo-manager', name: 'Atlas' }],
      members: configured ? [{ userId: 'demo-member', name: 'Lin' }] : [],
      groups: configured ? [{ id: 'cid-demo', name: 'Studio', mode: 'approval' }] : [],
      connectedAt: configured ? Date.UTC(2026, 11, 9, 5, 30) : null,
      gaps: configured
        ? [{ from: Date.UTC(2026, 11, 9, 5, 22), to: Date.UTC(2026, 11, 9, 5, 30) }]
        : [],
      limited: false,
      pendingChecks: 0,
    }
    data.set(id, value)
    return value
  }
  function snapshot(sink: HostSink, id: string) {
    const device = deviceOf(id)
    sink.snapshot({
      available: !!device?.dingtalk,
      online: device?.connection === 'online',
      value: read(id),
      error: null,
      fetchedAt: Date.now(),
    })
  }
  return {
    open(id: string, sink: HostSink) {
      const set = listeners.get(id) ?? new Set<HostSink>()
      set.add(sink)
      listeners.set(id, set)
      snapshot(sink, id)
      return () => {
        set.delete(sink)
      }
    },
    update(id: string, input: DingTalkUpdate) {
      if (deviceOf(id)?.connection !== 'online')
        throw new ChannelError('offline', 'Device is offline')
      const view = read(id)
      if (input.action === 'configure') {
        view.configured = true
        view.enabled = true
        view.connection = 'online'
        view.corpId = input.corpId
        view.managerId = input.managerId
        view.connectedAt = Date.now()
      } else if (input.action === 'enable') {
        view.enabled = input.enabled
        view.connection = input.enabled ? 'online' : 'disabled'
      } else if (input.action === 'member') {
        view.members = view.members.filter(({ userId }) => userId !== input.userId)
        if (!input.remove) view.members.push({ userId: input.userId, name: input.name })
      } else {
        view.groups = view.groups.filter((group) => group.id !== input.id)
        if (!input.remove) view.groups.push({ id: input.id, name: input.name, mode: input.mode })
      }
      for (const sink of listeners.get(id) ?? []) snapshot(sink, id)
      return view
    },
  }
}
