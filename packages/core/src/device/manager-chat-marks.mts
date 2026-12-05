import {
  MANAGER_ISSUE_CHAT_METHOD,
  type ManagerChatChanged,
  type ManagerChatMarksPage,
  type ManagerChatMarksParams,
} from '../../../protocol/src/manager-issue-chat.mjs'
import { ChannelError } from '../channel/protocol.mjs'
import type { HostSink } from '../channel/server.mjs'
import type { ManagerChatMarksView } from '../model-manager-issue-v2.mjs'
import type { ManagersHost } from './manager.mjs'

type Position = Omit<ManagerChatMarksParams, 'cursor'>
interface Entry {
  position: Position
  sinks: Set<HostSink>
  view: ManagerChatMarksView
  revision: number
  clean: boolean
  reading: boolean
}

const IDLE_MARKS = 8
const empty = (available: boolean): ManagerChatMarksView => ({
  available,
  entries: [],
  loading: false,
  error: null,
})
const keyOf = ({ managerId, threadId }: Position) => JSON.stringify([managerId, threadId])

/** 只为打开的经理对话读取标记。未查看的对话收到通知只记脏，下次查看再读。 */
export class ManagerChatMarksCache {
  private readonly host: ManagersHost
  private readonly entries = new Map<string, Entry>()
  private epoch = 0

  constructor(host: ManagersHost) {
    this.host = host
  }

  private available() {
    const features = this.host.features()
    return features.issueV2 === true && features.issueChat === true
  }

  open(position: Position, sink: HostSink): () => void {
    const key = keyOf(position)
    const entry = this.entries.get(key) ?? {
      position,
      sinks: new Set<HostSink>(),
      view: empty(this.available()),
      revision: 0,
      clean: false,
      reading: false,
    }
    this.entries.delete(key)
    this.entries.set(key, entry)
    entry.sinks.add(sink)
    sink.snapshot(entry.view)
    this.read(entry)
    return () => {
      entry.sinks.delete(sink)
      const idle = [...this.entries].filter(([, item]) => !item.sinks.size)
      for (const [gone] of idle.slice(0, Math.max(0, idle.length - IDLE_MARKS)))
        this.entries.delete(gone)
    }
  }

  notify(event: ManagerChatChanged) {
    const entry = this.entries.get(keyOf(event))
    if (!entry || !this.available()) return
    entry.revision++
    entry.clean = false
    this.read(entry)
  }

  original(
    params: import('../../../protocol/src/manager-issue-chat.mjs').ManagerChatOriginalParams,
  ) {
    if (!this.available())
      throw new ChannelError('unsupported', 'Original chat message is unavailable')
    return this.host.request(MANAGER_ISSUE_CHAT_METHOD.original, params)
  }

  reset(online: boolean) {
    this.epoch++
    const available = this.available()
    for (const entry of this.entries.values()) {
      entry.clean = false
      entry.reading = false
      this.publish(
        entry,
        !available ? empty(false) : { ...entry.view, available, loading: false, error: null },
      )
      if (online) this.read(entry)
    }
  }

  private publish(entry: Entry, view: ManagerChatMarksView) {
    entry.view = view
    for (const sink of entry.sinks) sink.snapshot(view)
  }

  private read(entry: Entry) {
    if (
      !entry.sinks.size ||
      entry.clean ||
      entry.reading ||
      !this.available() ||
      !this.host.online()
    )
      return
    entry.reading = true
    const epoch = this.epoch
    const revision = entry.revision
    const current = () => epoch === this.epoch && this.entries.get(keyOf(entry.position)) === entry
    this.publish(entry, { ...entry.view, available: true, loading: true, error: null })
    void this.readAll(entry.position, () => current() && revision === entry.revision)
      .then((entries) => {
        if (!current() || !entries || revision !== entry.revision) return
        entry.clean = true
        this.publish(entry, { available: true, entries, loading: false, error: null })
      })
      .catch((error) => {
        if (current() && revision === entry.revision)
          this.publish(entry, { ...entry.view, loading: false, error: String(error) })
      })
      .finally(() => {
        if (!current()) return
        entry.reading = false
        if (revision !== entry.revision) this.read(entry)
      })
  }

  private async readAll(position: Position, current: () => boolean) {
    const marks = new Map<string, ManagerChatMarksView['entries'][number]>()
    let cursor: string | null = null
    do {
      const page: ManagerChatMarksPage = await this.host.request(MANAGER_ISSUE_CHAT_METHOD.marks, {
        ...position,
        ...(cursor === null ? {} : { cursor }),
      })
      if (!current()) return null
      for (const mark of page.entries) marks.set(mark.id, mark)
      cursor = page.nextCursor
    } while (cursor !== null)
    return [...marks.values()]
  }
}
