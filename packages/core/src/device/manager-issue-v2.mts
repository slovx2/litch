// issue 第二版的客户端缓存（一个经理一份）：分组分页的列表、不属于任何 issue、详情和时间线。
// 列表按筛选分份缓存（最近 LIST_CACHE 份），换回来先显示旧的再在后台重读；断线保留最后快照、不发请求。
// 设备的 issue/changed 带新列表头时就地换行、跨组挪动并调计数，不重读整页；放不准时才重读。
// 写入（结束、重开、合并）先按写完的样子画，回包后落下设备给的列表头，失败原样恢复。

import type { ManagerDecision } from '../../../protocol/src/manager.mjs'
import {
  isManagerIssueNumber,
  MANAGER_ISSUE_DETAIL_EVENTS,
  MANAGER_ISSUE_IDS_MAX,
  type ManagerIssueCaptureParams,
  type ManagerIssueCloseParams,
  type ManagerIssueEvent,
  type ManagerIssueHeadV2,
  type ManagerIssueListParams,
  type ManagerIssueListResult,
  type ManagerIssueMergeParams,
  type ManagerIssueMoveParams,
  type ManagerIssueNumber,
  type ManagerIssueOpenState,
  type ManagerIssueRelateParams,
  type ManagerIssueReopenParams,
  type ManagerIssueTimelinePage,
  type ManagerIssueWriteResult,
  MANAGER_ISSUE_V2_METHOD as METHOD,
} from '../../../protocol/src/manager-issue-v2.mjs'
import {
  MANAGER_ISSUE_METHOD,
  type ManagerIssue,
  type ManagerIssueChangedNotification,
} from '../../../protocol/src/manager-issues.mjs'
import { MANAGER_PAGE_SIZE, MANAGER_PAGING_METHOD } from '../../../protocol/src/manager-paging.mjs'
import type { ManagerPostId } from '../../../protocol/src/manager-posts.mjs'
import { ChannelError, type ChannelErrorShape } from '../channel/protocol.mjs'
import {
  emptyIssueGroup,
  emptyIssueList,
  type ManagerIssueDetailView,
  type ManagerIssueFilter,
  type ManagerIssueGroupView,
  type ManagerIssueListView,
  type ManagerIssueRef,
  type ManagerIssueTimelineView,
  type ManagerIssueV2View,
} from '../model-manager-issue-v2.mjs'
import {
  compareManagerIssueEvents,
  mergeManagerIssueTimeline,
  projectManagerIssueDiscussion,
} from '../projection/manager-issue-chat.mjs'
import {
  projectIssueContents,
  projectIssueHeadV2,
  projectIssueTimeline,
  projectIssueV2Fields,
  projectUnassignedEntry,
} from '../projection/manager-issue-v2.mjs'
import {
  issueFilterKey,
  issueGroupView,
  issueListParams,
  normalizeIssueFilter,
  placeIssueHead,
  splitExternalIssues,
  visibleOpenGroups,
  withIssueGroup,
} from '../projection/manager-issue-v2-list.mjs'
import { projectManagerIssue } from '../projection/manager-public-issues.mjs'
import type { ManagersHost } from './manager.mjs'
import { ManagerIssueRefresh } from './manager-issue-refresh.mjs'

/** 按筛选留几份列表 */
export const LIST_CACHE = 8
/** 没人在看的详情（连同时间线）留几份 */
export const IDLE_DETAILS = 64
/** 记住多少条见过的列表头 */
const KNOWN_HEADS = 2000
/** view.refs 至多给多少个编号 */
const REF_IDS = 500

type GroupKey = ManagerIssueOpenState | 'ended' | 'external'
interface ListEntry {
  list: ManagerIssueListView
  /** 各组已读到第几页：重读时照原样读到这么深 */
  depth: Record<GroupKey, number>
}
/** 写入在途时叠在列表上的样子 */
interface Overlay {
  id: ManagerIssueNumber
  apply(head: ManagerIssueHeadV2): ManagerIssueHeadV2
}

/** 按设备 + 经理记住的筛选：核心在经理目录里各留一份，看板缓存扔了也还在 */
export interface ManagerIssueV2Memory {
  filter: ManagerIssueFilter
}

export class ManagerIssueV2Cache {
  readonly host: ManagersHost
  readonly managerId: string
  readonly memory: ManagerIssueV2Memory
  readonly publish: (view: ManagerIssueV2View) => void
  private epoch = 0
  private lists = new Map<string, ListEntry>()
  private none: ManagerIssueListView['none'] = emptyIssueList({}).none
  private noneDepth = 0
  private details: Record<string, ManagerIssueDetailView> = {}
  private timelines: Record<string, ManagerIssueTimelineView> = {}
  private discussions: ManagerIssueV2View['discussions'] = {}
  private issueChat: boolean
  private watchers = new Map<string, Set<ManagerIssueNumber>>()
  private touched = new Map<string, number>()
  private touches = 0
  private loading = new Map<string, Promise<void>>()
  private writing = new Map<string, number>()
  private overlays = new Map<number, Overlay>()
  private token = 0
  private error: ChannelErrorShape | null = null
  /** 等着合并进下一次后台重读的：整张当前列表、计数、哪些详情、不属于任何 issue */
  private dirty = { list: false, counts: false, none: false, ids: new Set<string>() }
  /** 失效的在看页面只保留读过的深度，重读不会沿用旧游标或内容。 */
  private dirtyTimelines = new Map<string, ManagerIssueTimelineView>()
  /** 见过的每条最近的列表头：不在已加载行里的 issue 变了，靠它从旧分组扣计数 */
  private known = new Map<string, ManagerIssueHeadV2>()
  /** 条目页、工作线页上出现过的编号（view.refs 给哪些）；补读过仍没有的记在 absent，重连或刷新前不再读 */
  private refIds = new Set<string>()
  private absent = new Set<string>()
  private refQueue = new Set<string>()
  private readonly autoRefresh: ManagerIssueRefresh

  constructor(
    host: ManagersHost,
    managerId: string,
    memory: ManagerIssueV2Memory,
    publish: (view: ManagerIssueV2View) => void,
  ) {
    this.host = host
    this.managerId = managerId
    this.memory = memory
    this.memory.filter = normalizeIssueFilter(memory.filter)
    this.publish = publish
    this.issueChat = host.features().issueChat === true
    this.autoRefresh = new ManagerIssueRefresh(
      host.clock,
      () => host.online(),
      () => this.flush(this.epoch).catch((error) => this.host.log(String(error))),
    )
  }

  private remember(heads: readonly ManagerIssueHeadV2[]) {
    for (const head of heads) {
      this.known.delete(head.id)
      this.known.set(head.id, head)
    }
    while (this.known.size > KNOWN_HEADS) this.known.delete(this.known.keys().next().value!)
  }

  // ---------- 视图 ----------

  private current(): ListEntry {
    const key = issueFilterKey(this.memory.filter)
    let entry = this.lists.get(key)
    if (!entry) {
      entry = {
        list: emptyIssueList(this.memory.filter),
        depth: { waiting: 0, stuck: 0, active: 0, ended: 0, external: 0 },
      }
      if (this.issueChat && splitExternalIssues(this.memory.filter))
        entry.list.external = emptyIssueGroup()
      this.lists.set(key, entry)
      while (this.lists.size > LIST_CACHE) this.lists.delete(this.lists.keys().next().value!)
    } else {
      // 最近用过的排到后面，扔的时候先扔最久没用的
      this.lists.delete(key)
      this.lists.set(key, entry)
    }
    return entry
  }

  view(): ManagerIssueV2View {
    const key = issueFilterKey(this.memory.filter)
    const groupPrefix = `filtered-group:${key}:`
    let list = { ...this.current().list, filter: this.memory.filter, none: this.none }
    for (const { id, apply } of this.overlays.values()) {
      // 不在已加载行里（例如重开一条已结束组没展开的）就按见过的列表头挪
      const head =
        [...Object.values(list.groups), ...(list.external ? [list.external] : [])]
          .flatMap((group) => group.entries)
          .find((one) => one.id === id) ?? this.known.get(id)
      if (head) list = placeIssueHead(list, apply(head), false, head) ?? list
    }
    return {
      list,
      details: this.details,
      timelines: this.timelines,
      discussions: this.discussions,
      loading: [
        ...new Set(
          [...this.loading.keys()].flatMap((token) => {
            if (!token.startsWith('list:') && !token.startsWith('filtered-group:')) return [token]
            if (token === `list:${key}`) return ['list', token]
            return token.startsWith(groupPrefix) ? [`group:${token.slice(groupPrefix.length)}`] : []
          }),
        ),
      ],
      writing: [...this.writing.keys()],
      error: this.error,
      refs: this.refsView(list),
    }
  }
  private refsView(list: ManagerIssueListView): Record<string, ManagerIssueRef> {
    const refs: Record<string, ManagerIssueRef> = {}
    if (!this.refIds.size) return refs
    const loaded = new Map(
      Object.values(list.groups).flatMap((group) => group.entries.map((one) => [one.id, one])),
    )
    for (const id of this.refIds) {
      const head = loaded.get(id as ManagerIssueNumber) ?? this.headOf(id)
      if (head)
        refs[id] = {
          id: head.id,
          title: head.title,
          state: head.state,
          stateWhy: head.stateWhy,
          ...(head.outcome ? { outcome: head.outcome } : {}),
        }
    }
    return refs
  }
  /** 见过的列表头；没有时用读过的详情（详情的 issue 上也有第二版字段） */
  private headOf(id: string): ManagerIssueRef | null {
    const known = this.known.get(id)
    if (known) return known
    const issue = this.details[id]?.issue
    return issue?.state && issue.stateWhy
      ? {
          id: id as ManagerIssueNumber,
          title: issue.title,
          state: issue.state,
          stateWhy: issue.stateWhy,
          ...(issue.outcome ? { outcome: issue.outcome } : {}),
        }
      : null
  }
  private emit() {
    this.publish(this.view())
  }

  stop() {
    this.epoch++
    this.autoRefresh.stop()
    this.loading.clear()
    this.dirtyTimelines.clear()
    this.writing.clear()
    this.overlays.clear()
    for (const entry of this.lists.values()) entry.list = { ...entry.list, stale: true }
    for (const [id, detail] of Object.entries(this.details))
      this.details[id] = { ...detail, stale: true }
  }

  // ---------- 列表 ----------

  private listParams(
    filter: ManagerIssueFilter,
    group: GroupKey,
    cursor?: string | null,
    limit?: number,
  ) {
    return issueListParams(
      this.managerId,
      filter,
      group,
      cursor,
      limit,
      this.issueChat && splitExternalIssues(filter),
    )
  }

  private withCounts(
    list: ManagerIssueListView,
    result: ManagerIssueListResult,
  ): ManagerIssueListView {
    return {
      ...list,
      counts: result.counts,
      now: result.now * 1000,
      external:
        list.external && !list.external.loaded
          ? { ...list.external, total: result.counts.external ?? 0 }
          : list.external,
    }
  }

  /**
   * 界面打开列表或改了筛选：给了 filter 就换掉记住的筛选。这份筛选读过就先显示缓存（stale）再后台重读；
   * 断线时只换筛选、不发请求，重连后由 refresh 补读。
   */
  query(filter?: ManagerIssueFilter, manual = false): Promise<void> {
    if (filter) this.memory.filter = normalizeIssueFilter(filter)
    const entry = this.current()
    if (entry.list.counts) entry.list = { ...entry.list, stale: true }
    this.emit()
    if (!this.host.online()) return Promise.resolve()
    return this.loadList(manual)
  }

  private loadList(fresh = false): Promise<void> {
    const key = issueFilterKey(this.memory.filter)
    const token = `list:${key}`
    const pending = this.loading.get(token)
    const mine = this.epoch
    if (pending) {
      if (!fresh) return pending
      // 已在途的快照可能早于这次通知，等它结束后再实际重读。
      return pending
        .catch(() => {})
        .then(() => {
          if (
            mine === this.epoch &&
            this.host.online() &&
            key === issueFilterKey(this.memory.filter)
          )
            return this.loadList()
        })
    }
    const filter = this.memory.filter
    const entry = this.current()
    const run = (async () => {
      const more = [...this.loading].filter(([token]) => token.startsWith(`filtered-group:${key}:`))
      if (more.length) await Promise.allSettled(more.map(([, pending]) => pending))
      if (mine !== this.epoch) return
      const groups: GroupKey[] = [
        ...visibleOpenGroups(filter),
        ...(entry.list.groups.ended.loaded ? (['ended'] as const) : []),
        ...(entry.list.external?.loaded ? (['external'] as const) : []),
      ]
      const read = await Promise.allSettled(
        groups.map((group) =>
          this.readGroup(filter, group, entry.depth[group] || 1, mine, (first, result) => {
            // 首页先显示，旧的后页暂留，等新游标链读完再完整替换。
            const prior = issueGroupView(entry.list, group)!
            const ids = new Set(first.entries.map((head) => head.id))
            const tail =
              first.nextCursor && entry.depth[group] > 1
                ? prior.entries.slice(first.entries.length).filter((head) => !ids.has(head.id))
                : []
            entry.list = withIssueGroup(entry.list, group, {
              ...first,
              entries: [...first.entries, ...tail],
            })
            if (!entry.list.external || (group !== 'external' && group !== 'ended')) {
              entry.list = this.withCounts(entry.list, result)
              this.noneCounts(result.counts)
            }
            this.emit()
          }),
        ),
      )
      if (mine !== this.epoch) return
      let list = entry.list
      let latest: ManagerIssueListResult | null = null
      for (const [i, settled] of read.entries()) {
        if (settled.status === 'rejected') throw settled.reason
        const group = groups[i]!
        const result = settled.value!
        list = withIssueGroup(list, group, result.group)
        entry.depth[group] = Math.max(1, entry.depth[group])
        // 有分块时，状态按钮只显示 mine 的计数。
        if (
          (!list.external || (group !== 'external' && group !== 'ended')) &&
          (!latest || result.last.now >= latest.now)
        )
          latest = result.last
      }
      // 隐藏的未结束组（状态筛选外）只留计数给的总数
      for (const group of ['waiting', 'stuck', 'active'] as const)
        if (!groups.includes(group) && latest)
          list = {
            ...list,
            groups: {
              ...list.groups,
              [group]: { ...list.groups[group], total: latest.counts[group] },
            },
          }
      if (latest && !list.groups.ended.loaded)
        list = {
          ...list,
          groups: { ...list.groups, ended: { ...list.groups.ended, total: latest.counts.ended } },
        }
      entry.list = { ...(latest ? this.withCounts(list, latest) : list), stale: false }
      if (latest) this.noneCounts(latest.counts)
      this.emit()
      // 没展开过的“不属于任何 issue”只要计数里的条数和需要你；展开过的照原样重读
      if (this.none.loaded) await this.loadNone(false, mine)
    })()
    return this.track(token, run, mine)
  }

  /** 一组从头读到 pages 页深 */
  private async readGroup(
    filter: ManagerIssueFilter,
    group: GroupKey,
    pages: number,
    mine: number,
    firstPage: (group: ManagerIssueGroupView, result: ManagerIssueListResult) => void,
  ) {
    let cursor: string | null = null
    let entries: ManagerIssueHeadV2[] = []
    let last: ManagerIssueListResult | null = null
    for (let page = 0; page < pages && (page === 0 || cursor); page++) {
      last = await this.host.request(METHOD.query, this.listParams(filter, group, cursor))
      if (mine !== this.epoch) return
      const heads = last.entries.map(projectIssueHeadV2)
      this.remember(heads)
      entries = dedupe([...entries, ...heads])
      cursor = last.nextCursor
      if (page === 0)
        firstPage({ entries, total: last.total, nextCursor: cursor, loaded: true }, last)
    }
    const result = last!
    const view: ManagerIssueGroupView = {
      entries,
      total: result.total,
      nextCursor: cursor,
      loaded: true,
    }
    return { group: view, last: result }
  }

  /** “再显示 30 条”；折叠组第一次调用是展开时的首读 */
  more(group: GroupKey | 'none'): Promise<void> {
    if (group === 'external' && (!this.issueChat || !splitExternalIssues(this.memory.filter)))
      return Promise.reject(new ChannelError('unsupported', 'External issue group is unavailable'))
    if (!this.host.online()) return Promise.resolve()
    if (group === 'none') return this.loadNone(this.none.loaded)
    const filter = this.memory.filter
    const entry = this.current()
    const key = issueFilterKey(filter)
    const mine = this.epoch
    const token = `filtered-group:${key}:${group}`
    const pending = this.loading.get(token)
    if (pending) return pending
    const list = this.loading.get(`list:${key}`)
    if (list)
      return list
        .catch(() => {})
        .then(() => {
          if (mine === this.epoch && key === issueFilterKey(this.memory.filter))
            return this.more(group)
        })
    const current = issueGroupView(entry.list, group)
    if (!current) return Promise.resolve()
    if (current.loaded && !current.nextCursor) return Promise.resolve()
    const run = (async () => {
      const result = await this.host.request(
        METHOD.query,
        this.listParams(filter, group, current.loaded ? current.nextCursor : null),
      )
      if (mine !== this.epoch) return
      const before = issueGroupView(entry.list, group)!
      const heads = result.entries.map(projectIssueHeadV2)
      this.remember(heads)
      const entries = before.loaded ? dedupe([...before.entries, ...heads]) : heads
      entry.depth[group] = before.loaded ? entry.depth[group] + 1 : 1
      entry.list = withIssueGroup(entry.list, group, {
        entries,
        total: result.total,
        nextCursor: result.nextCursor,
        loaded: true,
      })
      if (!entry.list.external || (group !== 'external' && group !== 'ended'))
        entry.list = this.withCounts(entry.list, result)
      else if (!entry.list.counts) await this.readCounts(mine, entry, filter)
      this.noneCounts(result.counts)
      this.emit()
    })()
    return this.track(token, run, mine)
  }

  /** 计数带来的“不属于任何 issue”条数与需要你：组还没展开（没读条目）时就用它 */
  private noneCounts(counts: ManagerIssueListResult['counts']) {
    if (this.none.loaded) return
    this.none = { ...this.none, total: counts.none, needs: counts.noneNeeds }
  }

  private loadNone(more: boolean, mine = this.epoch): Promise<void> {
    if (more && !this.none.nextCursor) return Promise.resolve()
    const token = 'group:none'
    const pending = this.loading.get(token)
    if (pending) return pending
    const pages = more ? 1 : Math.max(1, this.noneDepth)
    const run = (async () => {
      let cursor = more ? this.none.nextCursor : null
      let entries = more ? this.none.entries : []
      let total = 0
      let needs = 0
      for (let page = 0; page < pages && (page === 0 || cursor); page++) {
        const result = await this.host.request(METHOD.unassigned, {
          managerId: this.managerId,
          ...(cursor ? { cursor } : {}),
          limit: MANAGER_PAGE_SIZE,
        })
        if (mine !== this.epoch) return
        entries = [...entries, ...result.entries.map(projectUnassignedEntry)]
        total = result.total
        needs = result.needs
        cursor = result.nextCursor
      }
      this.noneDepth = more ? this.noneDepth + 1 : pages
      this.none = { entries, total, needs, nextCursor: cursor, loaded: true }
      this.emit()
    })()
    return this.track(token, run, mine)
  }

  /** issue 选择器：按编号或标题搜未结束的，最近更新在前；不进缓存 */
  async search(text: string | undefined, cursor?: string) {
    const params: ManagerIssueListParams = {
      ...issueListParams(this.managerId, { order: 'updated', ...(text ? { text } : {}) }, 'active'),
      ...(cursor ? { cursor } : {}),
    }
    delete params.states
    const result = await this.host.request(METHOD.query, params)
    const entries = result.entries.map(projectIssueHeadV2)
    this.remember(entries)
    return {
      entries,
      total: result.total,
      nextCursor: result.nextCursor,
    }
  }

  // ---------- 条目页、工作线页上的编号 ----------

  /**
   * 看板数据里出现的编号（managerIssueRefIds）：新出现的进 view.refs；没见过列表头的攒在同一拍里批量补读。
   * 补读按编号一次取（issues/query 的 ids，每批至多 MANAGER_ISSUE_IDS_MAX 个），设备没有的记作没有，
   * 重连或刷新前不再读。只在有新编号时发布。
   */
  refs(ids: readonly string[]) {
    let added = false
    for (const id of ids)
      if (isManagerIssueNumber(id) && !this.refIds.has(id)) {
        this.refIds.add(id)
        added = true
        if (!this.headOf(id) && !this.absent.has(id)) this.refQueue.add(id)
      }
    while (this.refIds.size > REF_IDS) this.refIds.delete(this.refIds.values().next().value!)
    if (added) this.flushRefs(true)
  }

  /** 同一拍里收集到的编号一起读；发布也放到这一拍之后，不在调用方发布的途中再发一次 */
  private flushRefs(publish: boolean) {
    const mine = this.epoch
    void Promise.resolve().then(() => {
      if (mine !== this.epoch) return
      if (!this.refQueue.size || !this.host.online()) {
        if (publish) this.emit()
        return
      }
      const wanted = [...this.refQueue]
      this.refQueue.clear()
      // 组头的状态点是附带的：读失败只记日志、留到下次刷新，不进列表的错误
      void this.readRefs(wanted, mine).then(
        () => mine === this.epoch && this.emit(),
        (error) => {
          for (const id of wanted) this.refQueue.add(id)
          this.host.log(`补读 issue 列表头失败：${String(error)}`)
        },
      )
    })
  }

  private async readRefs(wanted: string[], mine: number) {
    const batches: ManagerIssueNumber[][] = []
    for (let at = 0; at < wanted.length; at += MANAGER_ISSUE_IDS_MAX)
      batches.push(wanted.slice(at, at + MANAGER_ISSUE_IDS_MAX) as ManagerIssueNumber[])
    const results = await Promise.all(
      batches.map((ids) =>
        this.host.request(METHOD.query, {
          managerId: this.managerId,
          scope: 'open',
          order: 'updated',
          ids,
        }),
      ),
    )
    if (mine !== this.epoch) return
    for (const result of results) this.remember(result.entries.map(projectIssueHeadV2))
    for (const id of wanted) if (!this.headOf(id)) this.absent.add(id)
  }

  // ---------- 详情与时间线 ----------

  /** 一个观察者报告正看着的 issue 详情（整组替换，空数组就是不看了）；新看上的已过期或没读过就读 */
  watch(watcher: string, ids: ManagerIssueNumber[]) {
    const before = this.watched()
    if (ids.length) this.watchers.set(watcher, new Set(ids))
    else this.watchers.delete(watcher)
    const reads: Promise<void>[] = []
    for (const id of this.watched()) {
      this.touch(id)
      if (before.has(id) || !this.host.online()) continue
      if (!this.details[id] || this.details[id].stale)
        reads.push(this.readDetail(id as ManagerIssueNumber))
    }
    if (this.trim()) this.emit()
    for (const read of reads) void read.catch((error) => this.host.log(String(error)))
  }
  private watched() {
    const all = new Set<string>()
    for (const ids of this.watchers.values()) for (const id of ids) all.add(id)
    return all
  }
  private touch(id: string) {
    this.touched.set(id, ++this.touches)
  }
  private trim(): boolean {
    const watched = this.watched()
    const idle = Object.keys(this.details)
      .filter((id) => !watched.has(id))
      .sort((a, b) => (this.touched.get(a) ?? 0) - (this.touched.get(b) ?? 0))
    const gone = idle.slice(0, Math.max(0, idle.length - IDLE_DETAILS))
    for (const id of gone) {
      const { [id]: _detail, ...details } = this.details
      const { [id]: _timeline, ...timelines } = this.timelines
      this.details = details
      this.timelines = timelines
      this.touched.delete(id)
    }
    return gone.length > 0
  }

  /** 第一版写入（如 update 改 origin/title/body）回包已带最新详情：立即落进缓存，避免通知到达前出现旧 revision。 */
  applyDetail(
    id: ManagerIssueNumber,
    detail: {
      issue: ManagerIssue
      contents?: import('../../../protocol/src/manager-issue-v2.mjs').ManagerIssueContents
    },
  ) {
    const current = this.details[id]
    if (!current || detail.issue.revision < current.issue.revision) return
    this.details = {
      ...this.details,
      [id]: {
        issue: detail.issue,
        contents: detail.contents ?? current.contents,
        stale: false,
      },
    }
    if (detail.contents) this.mergeTimeline(id, 'all', detail.contents.timeline, false)
    this.touch(id)
    this.emit()
  }

  readDetail(id: ManagerIssueNumber, manual = false): Promise<void> {
    const token = `detail:${id}`
    const pending = this.loading.get(token)
    if (pending && !manual) return pending
    const mine = this.epoch
    const run: Promise<void> = this.host
      .request(MANAGER_ISSUE_METHOD.read, {
        managerId: this.managerId,
        id,
      })
      .then((result) => {
        if (mine !== this.epoch || this.loading.get(token) !== run) return
        this.details = {
          ...this.details,
          [id]: {
            issue: projectIssueV2Fields(projectManagerIssue(result.issue)),
            contents: result.contents ? projectIssueContents(result.contents) : null,
            stale: false,
          },
        }
        // 详情里的时间线首页就是 timeline 方法的首页：已读过更早的就接上
        if (result.contents)
          this.mergeTimeline(id, 'all', projectIssueTimeline(result.contents.timeline), false)
        this.touch(id)
        this.trim()
        this.emit()
      })
    return this.track(token, run, mine)
  }

  /** 读时间线：首读或 more 往更早翻；talk 只要评论和问答 */
  timeline(
    id: ManagerIssueNumber,
    filter: 'all' | 'talk' = 'all',
    more = false,
    refresh?: { through: ManagerIssueEvent | undefined },
  ): Promise<void> {
    const loaded = this.timelines[id]?.[filter]
    if (more && loaded && !loaded.nextCursor) return Promise.resolve()
    const token = `timeline:${id}:${filter}`
    const pending = this.loading.get(token)
    if (pending) return pending
    const mine = this.epoch
    const read = async (): Promise<void> => {
      let cursor = more ? loaded?.nextCursor : null
      const oldest = refresh?.through
      let page: ManagerIssueTimelinePage | undefined
      do {
        const result: ManagerIssueTimelinePage = await this.host.request(METHOD.timeline, {
          managerId: this.managerId,
          id,
          filter,
          ...(cursor ? { cursor } : {}),
        })
        if (mine !== this.epoch || this.loading.get(token) !== run) return
        const next = projectIssueTimeline(result)
        page = mergeManagerIssueTimeline(page, next, true, this.issueChat)
        cursor = result.nextCursor
      } while (
        cursor &&
        oldest &&
        page.entries.length &&
        compareManagerIssueEvents(page.entries.at(-1)!, oldest) < 0
      )
      if (refresh)
        this.timelines = { ...this.timelines, [id]: { ...this.timelines[id], [filter]: page } }
      else this.mergeTimeline(id, filter, page, more && !!loaded)
      this.touch(id)
      this.emit()
    }
    const run = read()
    return this.track(token, run, mine)
  }

  /** more 接到更早的一端；换首页时保留超出首页范围的尾部。 */
  private mergeTimeline(
    id: string,
    filter: 'all' | 'talk',
    page: ManagerIssueTimelinePage,
    more: boolean,
  ) {
    const next = mergeManagerIssueTimeline(this.timelines[id]?.[filter], page, more, this.issueChat)
    this.timelines = { ...this.timelines, [id]: { ...this.timelines[id], [filter]: next } }
  }

  /** 公开评论与问答分开读；窄读决策本身可覆盖尚未分页到的历史决策。 */
  discussion(id: ManagerPostId): Promise<void> {
    if (!this.issueChat)
      return Promise.reject(new ChannelError('unsupported', 'Issue discussion is unavailable'))
    if (this.discussions[id] || !this.host.online()) return Promise.resolve()
    const token = `discussion:${id}`
    const pending = this.loading.get(token)
    if (pending) return pending
    const mine = this.epoch
    const params = { managerId: this.managerId, id }
    const run: Promise<void> = Promise.all([
      this.host.request(MANAGER_PAGING_METHOD.detail, params),
      this.host.request(MANAGER_ISSUE_METHOD.read, params),
    ]).then(([detail, { issue }]) => {
      if (mine !== this.epoch || this.loading.get(token) !== run) return
      const questions =
        detail.post?.discussion.messages ??
        (id.startsWith('D-')
          ? (detail.object as ManagerDecision | null)?.discussion?.messages
          : undefined) ??
        issue.discussion.questions
      const entries = Object.entries(this.discussions).slice(-(IDLE_DETAILS - 1))
      this.discussions = {
        ...Object.fromEntries(entries),
        [id]: projectManagerIssueDiscussion(questions, issue.discussion.comments),
      }
    })
    return this.track(token, run, mine)
  }

  private invalidateDiscussions(id?: string) {
    let changed = false
    if (id && !isManagerIssueNumber(id)) {
      changed = this.discussions[id as ManagerPostId] !== undefined
      const { [id as ManagerPostId]: _removed, ...remaining } = this.discussions
      if (changed) this.discussions = remaining
    } else {
      // 归纳事件可以回填到早先，通知的 latest 不一定是刚写的讨论。
      changed = Object.keys(this.discussions).length > 0
      if (changed) this.discussions = {}
    }
    for (const key of this.loading.keys())
      if (
        key.startsWith('discussion:') &&
        (!id || isManagerIssueNumber(id) || key === `discussion:${id}`)
      ) {
        this.loading.delete(key)
        changed = true
      }
    return changed
  }

  private invalidateTimeline(id: ManagerIssueNumber): boolean {
    let changed = this.loading.delete(`detail:${id}`)
    for (const filter of ['all', 'talk'] as const)
      if (this.loading.delete(`timeline:${id}:${filter}`)) changed = true
    const detail = this.details[id]
    if (detail && !detail.stale) {
      this.details = { ...this.details, [id]: { ...detail, stale: true } }
      changed = true
    }
    const { [id]: previous, ...remaining } = this.timelines
    if (!previous) return changed
    if (this.watched().has(id)) this.dirtyTimelines.set(id, previous)
    this.timelines = remaining
    return true
  }

  // ---------- 通知与重读 ----------

  /** issue/changed：带列表头就就地更新；其余记脏，合并进下一次后台重读 */
  notify(event: ManagerIssueChangedNotification) {
    // 回填事件可能排在更早处，列表头的 latest 不变也要重读。
    const invalidate = this.issueChat && event.change !== 'read'
    if (!isManagerIssueNumber(event.issueId)) {
      if (invalidate && this.invalidateDiscussions(event.issueId)) this.emit()
      // 条目变了（作答、改归属）：所属 issue 会各自收到带列表头的通知；详情里的对象集要重读
      for (const id of Object.keys(this.details)) this.dirty.ids.add(id)
      this.dirty.none ||= this.none.loaded && event.change === 'membership'
      this.schedule()
      return
    }
    const id = event.issueId
    const timelineChanged = invalidate && this.invalidateTimeline(id)
    const discussionChanged = invalidate && this.invalidateDiscussions(id)
    if (event.head) this.applyHead(projectIssueHeadV2(event.head), event.change === 'created')
    else {
      this.dirty.list = true
      if (timelineChanged || discussionChanged) this.emit()
    }
    if (this.details[id] || (invalidate && this.watched().has(id))) this.dirty.ids.add(id)
    if (event.change === 'membership') this.dirty.none ||= this.none.loaded
    this.schedule()
  }

  /** 看板别的变化（作答、建议开始……）：需要你的计数与未归类组可能变了 */
  boardChanged() {
    this.dirty.counts = true
    this.dirty.none ||= this.none.loaded
    for (const id of this.watched()) this.dirty.ids.add(id)
    this.schedule()
  }

  private applyHead(head: ManagerIssueHeadV2, created: boolean) {
    const key = issueFilterKey(this.memory.filter)
    if (this.loading.has(`list:${key}`)) this.dirty.list = true
    const known = this.known.get(head.id)
    this.remember([head])
    for (const [cacheKey, entry] of this.lists) {
      const placed = placeIssueHead(entry.list, head, created, known)
      if (placed) entry.list = placed
      else if (cacheKey === key) this.dirty.list = true
      else entry.list = { ...entry.list, stale: true }
    }
    // 计数里的“需要你”按对象去重，客户端算不出来：轻读一次计数
    this.dirty.counts = true
    const detail = this.details[head.id]
    if (detail)
      this.details = {
        ...this.details,
        [head.id]: { ...detail, issue: withHead(detail.issue, head) },
      }
    this.emit()
  }

  private schedule() {
    if (this.host.online()) void this.autoRefresh.request()
  }

  private async flush(mine: number) {
    if (mine !== this.epoch || !this.host.online()) return
    const dirty = this.dirty
    const dirtyTimelines = this.dirtyTimelines
    this.dirty = { list: false, counts: false, none: false, ids: new Set() }
    this.dirtyTimelines = new Map()
    const watched = this.watched()
    for (const id of dirty.ids)
      if (!watched.has(id) && this.details[id])
        this.details = { ...this.details, [id]: { ...this.details[id], stale: true } }
    const reads: Promise<void>[] = []
    if (dirty.list) reads.push(this.loadList(true))
    else if (dirty.counts) reads.push(this.readCounts(mine))
    if (dirty.none && !dirty.list) reads.push(this.loadNone(false, mine))
    for (const id of dirty.ids)
      if (watched.has(id)) {
        const issueId = id as ManagerIssueNumber
        const timeline = dirtyTimelines.get(id) ?? this.timelines[id]
        const deeper =
          this.issueChat && (timeline?.all?.entries.length ?? 0) > MANAGER_ISSUE_DETAIL_EVENTS
        const detail = this.readDetail(issueId)
        reads.push(
          deeper
            ? detail.then(() =>
                this.timeline(issueId, 'all', false, {
                  through: timeline?.all?.entries.at(-1),
                }),
              )
            : detail,
        )
        if (timeline?.talk)
          reads.push(
            this.timeline(
              issueId,
              'talk',
              false,
              this.issueChat ? { through: timeline.talk.entries.at(-1) } : undefined,
            ),
          )
      }
    for (const result of await Promise.allSettled(reads))
      if (result.status === 'rejected') throw result.reason
  }

  /** 只要计数：读第一个显示的组一条 */
  private async readCounts(mine: number, entry = this.current(), filter = this.memory.filter) {
    const result = await this.host.request(
      METHOD.query,
      this.listParams(filter, visibleOpenGroups(filter)[0]!, null, 1),
    )
    if (mine !== this.epoch) return
    entry.list = this.withCounts(entry.list, result)
    this.noneCounts(result.counts)
    this.emit()
  }

  /** 重连、手动刷新：当前列表（照原样的深度）、在看的详情、展开过的未归类组都重读；别的筛选记成过期 */
  refresh(manual = false): Promise<void> {
    if (!this.host.online()) return Promise.resolve()
    const issueChat = this.host.features().issueChat === true
    if (issueChat !== this.issueChat) {
      const hadList = this.lists.has(issueFilterKey(this.memory.filter))
      this.issueChat = issueChat
      this.lists.clear()
      this.details = {}
      this.timelines = {}
      this.known.clear()
      if (hadList) this.current()
      this.emit()
    }
    if ((issueChat || Object.keys(this.discussions).length) && this.invalidateDiscussions())
      this.emit()
    // 上次没读到的、断线时攒下的编号再读一次
    for (const id of this.absent) if (this.refIds.has(id)) this.refQueue.add(id)
    this.absent.clear()
    this.flushRefs(false)
    const key = issueFilterKey(this.memory.filter)
    for (const [cacheKey, entry] of this.lists)
      if (cacheKey !== key) entry.list = { ...entry.list, stale: true }
    const watched = this.watched()
    for (const id of Object.keys(this.details))
      if (!watched.has(id)) this.details[id] = { ...this.details[id]!, stale: true }
    const reads: Promise<void>[] = []
    if (this.lists.has(key)) reads.push(this.loadList(manual))
    else if (this.none.loaded) reads.push(this.loadNone(false))
    for (const id of watched) reads.push(this.readDetail(id as ManagerIssueNumber, manual))
    return Promise.all(reads).then(() => {})
  }

  // ---------- 写入 ----------

  capture(params: ManagerIssueCaptureParams) {
    return this.write(null, null, async () => {
      const result = await this.host.request(METHOD.capture, params)
      const head = projectIssueHeadV2(result.head)
      this.applyHead(head, true)
      return { id: head.id, created: result.created, head }
    })
  }
  close(params: ManagerIssueCloseParams) {
    const at = this.host.clock.now()
    return this.change(
      () => this.host.request(METHOD.close, params),
      params.id,
      (head) => ({
        ...head,
        state: 'ended',
        stateWhy: params.outcome,
        outcome: params.outcome,
        ended: { at, by: 'user', reason: params.reason ?? null },
      }),
    )
  }
  reopen(params: ManagerIssueReopenParams) {
    const at = this.host.clock.now()
    return this.change(
      () => this.host.request(METHOD.reopen, params),
      params.id,
      (head) => {
        const { outcome: _outcome, ended: _ended, mergedInto: _into, ...rest } = head
        return { ...rest, state: 'active', stateWhy: 'recent', stateSince: at }
      },
    )
  }
  merge(params: ManagerIssueMergeParams) {
    const at = this.host.clock.now()
    return this.change(
      () => this.host.request(METHOD.merge, params),
      params.from,
      (head) => ({
        ...head,
        state: 'ended',
        stateWhy: 'merged',
        outcome: 'merged',
        mergedInto: params.into,
        ended: { at, by: 'user', reason: params.why ?? null },
      }),
    )
  }
  move(params: ManagerIssueMoveParams) {
    return this.change(
      () => this.host.request(METHOD.move, params),
      isManagerIssueNumber(params.to) ? params.to : null,
    )
  }
  relate(params: ManagerIssueRelateParams) {
    return this.change(
      () => this.host.request(METHOD.relate, params),
      isManagerIssueNumber(params.object) ? params.object : null,
    )
  }

  private change(
    send: () => Promise<ManagerIssueWriteResult>,
    id: ManagerIssueNumber | null,
    expect?: Overlay['apply'],
  ): Promise<ManagerIssueWriteResult> {
    return this.write(id, expect ?? null, async () => {
      const result = await send()
      const heads = result.heads.map(projectIssueHeadV2)
      for (const head of heads) {
        this.applyHead(head, false)
        if (this.details[head.id]) this.dirty.ids.add(head.id)
      }
      // 改归属、相关、合并会动别的 issue 的对象集和未归类组
      this.dirty.none ||= this.none.loaded
      this.schedule()
      return { ...result, heads }
    })
  }

  private async write<T>(
    id: ManagerIssueNumber | null,
    expect: Overlay['apply'] | null,
    send: () => Promise<T>,
  ): Promise<T> {
    const mine = this.epoch
    const token = ++this.token
    if (id) this.writing.set(id, (this.writing.get(id) ?? 0) + 1)
    if (id && expect) this.overlays.set(token, { id, apply: expect })
    this.error = null
    this.emit()
    try {
      return await send()
    } finally {
      if (mine === this.epoch) {
        this.overlays.delete(token)
        if (id) {
          const left = (this.writing.get(id) ?? 1) - 1
          if (left > 0) this.writing.set(id, left)
          else this.writing.delete(id)
        }
        this.emit()
      }
    }
  }

  private track(token: string, run: Promise<void>, mine: number): Promise<void> {
    this.loading.set(token, run)
    this.error = null
    this.emit()
    const done = run.then(
      () => {
        if (this.loading.get(token) === run) this.loading.delete(token)
        if (mine === this.epoch) this.emit()
      },
      (error) => {
        if (this.loading.get(token) === run && mine === this.epoch) {
          this.loading.delete(token)
          this.error = this.host.fail(error).toShape()
          this.emit()
        }
        throw error
      },
    )
    return done
  }
}

const dedupe = (heads: ManagerIssueHeadV2[]) => [
  ...new Map(heads.map((head) => [head.id, head])).values(),
]
/** 详情里的 issue 换上列表头的第二版字段（列表头的 author 等与详情形状不同，只拿第二版字段） */
const HEAD_FIELDS = [
  'state',
  'stateWhy',
  'stateSince',
  'origin',
  'summary',
  'latest',
  'needs',
  'lines',
  'wait',
  'capture',
  'outcome',
  'mergedInto',
  'ended',
  'title',
  'revision',
] as const
function withHead(issue: ManagerIssue, head: ManagerIssueHeadV2): ManagerIssue {
  const next: Record<string, unknown> = { ...issue }
  for (const field of HEAD_FIELDS)
    if (head[field] === undefined) delete next[field]
    else next[field] = head[field]
  return next as unknown as ManagerIssue
}
