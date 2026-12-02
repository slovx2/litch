import {
  SUGGESTIONS_CHANGED,
  type SuggestionEntry,
  type SuggestionsChanged,
  type SuggestionsSnapshot,
} from '../../../protocol/src/suggestion-inbox.mjs'
import type { HostSink } from '../channel/server.mjs'
import type { SuggestionsView, SuggestionView } from '../model-suggestions.mjs'
import { projectProposal } from '../projection/tree.mjs'

interface SuggestionsHost {
  deviceId: string
  online(): boolean
  supported(): boolean
  request(): Promise<SuggestionsSnapshot>
  log(line: string): void
}
export type Suggestions = ReturnType<typeof createSuggestions>

/** 常驻订阅；断线保留，重连重取；快照在途时收集增量，随后重放。 */
export function createSuggestions(host: SuggestionsHost) {
  const sinks = new Set<HostSink>()
  const rows = new Map<string, SuggestionView>()
  let available: boolean | null = null
  let epoch = 0
  let loading: SuggestionsChanged[] | null = null
  /**
   * 开始、忽略在途或已做成的建议先画成了结的样子（卡片留在原处，失败时恢复并显示原因）。
   * 设备确认后留到设备把它移出列表（或下一次整份重取）为止，免得回包和通知之间闪回
   */
  const settling = new Map<
    string,
    { status: 'started' | 'dismissed'; startedId: string | null; at: number; confirmed: boolean }
  >()
  const view = (): SuggestionsView => ({
    deviceId: host.deviceId,
    available,
    suggestions: [...rows.values()].map((row) => {
      const settled = settling.get(row.proposal.id)
      return settled
        ? {
            ...row,
            proposal: {
              ...row.proposal,
              status: settled.status,
              settledAt: settled.at,
              startedId: settled.startedId,
            },
          }
        : row
    }),
  })
  const put = (row: SuggestionEntry) => {
    const proposal = projectProposal(row.proposal, Date.now())
    if (proposal)
      rows.set(row.proposal.id, {
        deviceId: host.deviceId,
        proposal,
        source: row.source,
        managerId: row.managerId,
        ...(row.managerReview
          ? {
              managerReview: {
                ...row.managerReview,
                at: row.managerReview.at === null ? null : row.managerReview.at * 1000,
              },
            }
          : {}),
      })
  }
  const apply = (change: SuggestionsChanged) => {
    for (const row of change.upserts) put(row)
    for (const id of change.removed) {
      rows.delete(id)
      if (settling.get(id)?.confirmed) settling.delete(id)
    }
  }
  const publish = () => {
    for (const sink of sinks) sink.delta([{ op: 'suggestions.set', view: view() }])
  }
  const resync = async () => {
    const mine = ++epoch
    if (!host.online()) return
    available = host.supported()
    if (!available) {
      rows.clear()
      publish()
      return
    }
    loading = []
    try {
      const snapshot = await host.request()
      if (mine !== epoch) return
      rows.clear()
      for (const [id, settled] of settling) if (settled.confirmed) settling.delete(id)
      for (const row of snapshot.suggestions) put(row)
      for (const change of loading ?? []) apply(change)
      loading = null
      publish()
    } catch (error) {
      if (mine !== epoch) return
      for (const change of loading ?? []) apply(change)
      loading = null
      publish()
      host.log(`读取建议列表失败：${String(error)}`)
    }
  }
  return {
    /** 忽略发出时、开始做成时调用：先画成了结；返回的函数在回包后调用，ok 表示设备已做成 */
    expect(
      proposalId: string,
      status: 'started' | 'dismissed',
      startedId: string | null = null,
    ): (ok: boolean) => void {
      const mine = { status, startedId, at: Date.now(), confirmed: false }
      settling.set(proposalId, mine)
      publish()
      return (ok) => {
        if (settling.get(proposalId) !== mine) return
        if (ok && rows.has(proposalId)) mine.confirmed = true
        else settling.delete(proposalId)
        publish()
      }
    },
    open(sink: HostSink) {
      sinks.add(sink)
      sink.snapshot(view())
      return () => {
        sinks.delete(sink)
      }
    },
    resync() {
      void resync()
    },
    offline() {
      ++epoch
      loading = null
    },
    notification(method: string, params: unknown): boolean {
      if (method !== SUGGESTIONS_CHANGED) return false
      const change = params as SuggestionsChanged
      if (loading) loading.push(change)
      else {
        apply(change)
        publish()
      }
      return true
    },
  }
}
