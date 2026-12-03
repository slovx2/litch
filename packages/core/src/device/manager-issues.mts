import {
  type ManagerIssueQuery,
  type ManagerIssueRef,
  type ManagerIssueRequests,
  MANAGER_ISSUE_METHOD as METHOD,
} from '../../../protocol/src/manager-issues.mjs'
import type { ManagerIssueItemQuery } from '../model-manager-issue-v2.mjs'
import type { ManagerIssuesView } from '../model-manager-issues.mjs'
import { managerIssueQueryKey } from '../model-manager-issues.mjs'
import {
  projectManagerIssue,
  projectManagerIssuePage,
} from '../projection/manager-public-issues.mjs'
import type { ManagersHost } from './manager.mjs'

export interface ManagerIssueCallOptions {
  manual?: boolean
}

/** 没人在看、留着备用的页和详情各留多少条，多了按最久没用的先扔 */
export const IDLE_ISSUE_PAGES = 16
export const IDLE_ISSUE_DETAILS = 64

// 在途请求按代际丢弃；断线保留最后快照。
// 界面用 watch 报告自己正看着哪些页（连同加载更多的后页）和详情。收到变动只重读在看的，
// 别的记成过期、不发请求；下次有人看时先照旧显示，后台重读（连同当时加载更多的后页），回来再换。
// 闲置的按最久没用的先扔，各有上限。
export class ManagerIssueCache {
  readonly host: ManagersHost
  readonly managerId: string
  readonly publish: (view: ManagerIssuesView) => void
  private epoch = 0
  private queries = new Map<string, ManagerIssueQuery>()
  private pending = new Map<string, Promise<unknown>>()
  private failed = new Map<string, { at: number; error: unknown }>()
  private refreshing: Promise<void> | null = null
  private cancelRefresh: (() => void) | null = null
  private dirty = false
  private view: ManagerIssuesView = { pages: {}, details: {}, loading: [], error: null }
  private watchers = new Map<
    string,
    { queries: Map<string, ManagerIssueQuery>; ids: Set<ManagerIssueRef> }
  >()
  private stale = { pages: new Set<string>(), ids: new Set<string>() }
  private touched = new Map<string, number>()
  private touches = 0
  constructor(host: ManagersHost, managerId: string, publish: (view: ManagerIssuesView) => void) {
    this.host = host
    this.managerId = managerId
    this.publish = publish
  }
  stop() {
    this.epoch++
    this.cancelRefresh?.()
    this.cancelRefresh = null
    this.pending.clear()
    this.failed.clear()
    this.refreshing = null
    this.dirty = false
    this.view = { ...this.view, loading: [] }
  }
  /**
   * 一个观察者（界面里的一个组件）报告它正看着的页和详情，整组替换；都给空就是不看了。
   * 新看上的页或详情已过期或已被扔掉的，旧数据留在视图里照常显示，后台重读；断线时保留旧快照、不读。
   */
  watch(watcher: string, queries: ManagerIssueQuery[], ids: ManagerIssueRef[]) {
    const pagesBefore = this.watchedQueries()
    const idsBefore = this.watchedIds()
    if (!queries.length && !ids.length) this.watchers.delete(watcher)
    else
      this.watchers.set(watcher, {
        queries: new Map(queries.map((query) => [managerIssueQueryKey(query), query])),
        ids: new Set(ids),
      })
    const online = this.host.online()
    const reads: Promise<unknown>[] = []
    for (const [key, query] of this.watchedQueries()) {
      this.touch(`p:${key}`)
      if (pagesBefore.has(key) || !online) continue
      if (this.stale.pages.has(key)) reads.push(this.reread(key, query))
      else if (!this.view.pages[key]) reads.push(this.call(METHOD.list, query))
    }
    for (const id of this.watchedIds()) {
      this.touch(`d:${id}`)
      if (idsBefore.has(id) || !online) continue
      if (this.stale.ids.has(id) || !this.view.details[id])
        reads.push(this.call(METHOD.read, { managerId: this.managerId, id: id as ManagerIssueRef }))
    }
    if (this.trim()) this.publish(this.view)
    for (const read of reads) void read.catch((error) => this.host.log(String(error)))
  }
  private watchedQueries(): Map<string, ManagerIssueQuery> {
    const all = new Map<string, ManagerIssueQuery>()
    for (const one of this.watchers.values())
      for (const [key, query] of one.queries) all.set(key, query)
    return all
  }
  private watchedIds(): Set<string> {
    const all = new Set<string>()
    for (const one of this.watchers.values()) for (const id of one.ids) all.add(id)
    return all
  }
  /** 过期的页照当时读过的各页（首页加后页）依次重读；后页的记录已没了就只读首页 */
  private async reread(key: string, query: ManagerIssueQuery) {
    const loaded = [...this.queries.values()]
      .filter((one) => managerIssueQueryKey(one) === key)
      .sort((a, b) => Number(a.cursor ?? 0) - Number(b.cursor ?? 0))
    for (const one of loaded.length && !loaded[0]!.cursor ? loaded : [query])
      await this.call(METHOD.list, one)
  }
  private touch(key: string) {
    this.touched.set(key, ++this.touches)
  }
  /** 从视图里拿掉一页（连同它加载更多的后页）；视图里本来就有才算改动 */
  private dropPage(key: string): boolean {
    for (const [entry, query] of this.queries)
      if (managerIssueQueryKey(query) === key) this.queries.delete(entry)
    this.stale.pages.delete(key)
    this.touched.delete(`p:${key}`)
    if (!(key in this.view.pages)) return false
    const { [key]: _gone, ...pages } = this.view.pages
    this.view = { ...this.view, pages }
    return true
  }
  private dropDetail(id: string): boolean {
    this.stale.ids.delete(id)
    this.touched.delete(`d:${id}`)
    if (!(id in this.view.details)) return false
    const { [id]: _gone, ...details } = this.view.details
    this.view = { ...this.view, details }
    return true
  }
  /** 没人在看的页和详情各自超过上限时，按最久没用的先扔 */
  private trim(): boolean {
    const pages = this.watchedQueries()
    const ids = this.watchedIds()
    const age = (key: string) => this.touched.get(key) ?? 0
    let changed = false
    const idlePages = Object.keys(this.view.pages)
      .filter((key) => !pages.has(key))
      .sort((a, b) => age(`p:${a}`) - age(`p:${b}`))
    for (const key of idlePages.slice(0, Math.max(0, idlePages.length - IDLE_ISSUE_PAGES)))
      changed = this.dropPage(key) || changed
    const idleDetails = Object.keys(this.view.details)
      .filter((id) => !ids.has(id))
      .sort((a, b) => age(`d:${a}`) - age(`d:${b}`))
    for (const id of idleDetails.slice(0, Math.max(0, idleDetails.length - IDLE_ISSUE_DETAILS)))
      changed = this.dropDetail(id) || changed
    return changed
  }
  /** 刚读到的列表行比手里没人在看的详情新：那份详情过时了（评论数等会对不上），记成过期，下次打开先显示再重读 */
  private reconcile(page: ManagerIssuesView['pages'][string]) {
    const ids = this.watchedIds()
    for (const head of page.entries) {
      const detail = this.view.details[head.id]
      if (detail && !ids.has(head.id) && detail.revision !== head.revision)
        this.stale.ids.add(head.id)
    }
  }
  refresh(options: ManagerIssueCallOptions = {}): Promise<void> {
    if (options.manual) return this.refreshOnce(this.epoch, options)
    this.dirty = true
    if (this.refreshing) return this.refreshing
    const mine = this.epoch
    const run = Promise.resolve().then(async () => {
      while (this.dirty && mine === this.epoch && this.host.online()) {
        // 固定窗口合并跨帧通知；持续收到通知也不延长窗口，读取期间至多积一轮补读。
        await new Promise<void>((resolve) => {
          const cancel = this.host.clock.setTimer(resolve, 50)
          this.cancelRefresh = () => {
            cancel()
            resolve()
          }
        })
        if (mine !== this.epoch) return
        this.cancelRefresh = null
        this.dirty = false
        await this.refreshOnce(mine)
      }
    })
    this.refreshing = run
    void run
      .finally(() => {
        if (this.refreshing === run) this.refreshing = null
      })
      .catch(() => {})
    return run
  }
  private async refreshOnce(mine: number, options: ManagerIssueCallOptions = {}) {
    const watched = this.watchedQueries()
    const ids = this.watchedIds()
    // 没人在看的页和详情：这次变动可能改了它们，记成过期，不发请求；读过哪些后页留着，下次有人看时照原样重读
    for (const key of Object.keys(this.view.pages)) if (!watched.has(key)) this.stale.pages.add(key)
    for (const id of Object.keys(this.view.details)) if (!ids.has(id)) this.stale.ids.add(id)
    // 在看的页：已读过的各页（含加载更多）照原样重读；还没读过的用观察者给的首页查询
    const current = [...this.queries.values()].filter((query) =>
      watched.has(managerIssueQueryKey(query)),
    )
    const loaded = new Set(current.map((query) => managerIssueQueryKey(query)))
    const queries = [
      ...current,
      ...[...watched].filter(([key]) => !loaded.has(key)).map(([, query]) => query),
    ]
    // 首页替换、后页追加必须有确定顺序；不能让迟到的首页清掉已加载的后页。
    for (const query of queries.sort((a, b) => Number(a.cursor ?? 0) - Number(b.cursor ?? 0))) {
      if (mine !== this.epoch || !this.host.online()) return
      await this.call(METHOD.list, query, options)
    }
    if (mine !== this.epoch || !this.host.online()) return
    await Promise.all(
      [...ids].map((id) =>
        this.call(METHOD.read, { managerId: this.managerId, id: id as ManagerIssueRef }, options),
      ),
    )
  }
  call<M extends keyof ManagerIssueRequests>(
    method: M,
    params: ManagerIssueRequests[M]['params'],
    options: ManagerIssueCallOptions = {},
  ): Promise<ManagerIssueRequests[M]['result']> {
    // 先登记再发布 loading；订阅者重入也只能共享一条请求。写入只合并幂等的 seen。
    const merge = method === METHOD.list || method === METHOD.read || method === METHOD.seen
    const key =
      method === METHOD.list
        ? `${method}:${managerIssueQueryKey(params as ManagerIssueQuery)}:${(params as ManagerIssueQuery).cursor ?? ''}`
        : `${method}:${JSON.stringify(params)}`
    const failed = merge ? this.failed.get(key) : undefined
    // 手动重试绕过冷却；成功前仍保留自动重读的冷却，防止同时到来的通知重新放大请求。
    if (!options.manual && failed && Date.now() - failed.at < 30_000)
      return Promise.reject(failed.error)
    const pending = merge ? this.pending.get(key) : undefined
    if (pending) return pending as Promise<ManagerIssueRequests[M]['result']>
    const mine = this.epoch
    const run = Promise.resolve().then(() => this.request(method, params, mine))
    if (merge) {
      this.pending.set(key, run)
      void run.then(
        () => {
          if (this.pending.get(key) === run) this.pending.delete(key)
          if (mine === this.epoch) this.failed.delete(key)
        },
        (error) => {
          if (this.pending.get(key) === run) this.pending.delete(key)
          if (mine !== this.epoch) return
          this.failed.set(key, { at: Date.now(), error })
          if (this.failed.size > 256) this.failed.delete(this.failed.keys().next().value!)
        },
      )
    }
    return run
  }
  private async request<M extends keyof ManagerIssueRequests>(
    method: M,
    params: ManagerIssueRequests[M]['params'],
    mine: number,
  ): Promise<ManagerIssueRequests[M]['result']> {
    if (mine !== this.epoch) throw new Error('Issue cache stopped')
    if (method === METHOD.list) {
      const query = params as ManagerIssueQuery
      this.queries.set(`${managerIssueQueryKey(query)}:${query.cursor ?? ''}`, query)
    }
    const token = `${method}:${'id' in params ? params.id : ''}`
    this.view = { ...this.view, loading: [...new Set([...this.view.loading, token])], error: null }
    this.publish(this.view)
    let result: ManagerIssueRequests[M]['result']
    try {
      // 每次发送（包括重连后的缓存刷新）都按当前能力裁剪，不能只在 UI 隐藏入口。
      const features = this.host.features()
      if (
        (!features.issueDiscussions || !features.issueWaiting || !features.issueV2) &&
        method === METHOD.list
      ) {
        const { discussionsOnly, waiting, issue, groupBy, ...query } =
          params as ManagerIssueItemQuery
        // 旧设备没有“下一步在谁”：待处理、进行中退回按状态分（statuses 本来就带着）
        const reply = await this.host.request(METHOD.list, {
          ...query,
          ...(features.issueWaiting && waiting ? { waiting } : {}),
          // 旧设备不认识按 issue 筛选与分组：去掉再发，缓存仍按原查询存
          ...(features.issueV2 && issue ? { issue } : {}),
          ...(features.issueV2 && groupBy ? { groupBy } : {}),
          ...(features.issueDiscussions && discussionsOnly ? { discussionsOnly } : {}),
          ...(!features.issueDiscussions && discussionsOnly ? { kinds: ['ordinary'] } : {}),
        })
        // 用调用方原查询缓存结果，防止降级后页面一直等不到原来的页键。
        result = {
          page: { ...reply.page, query: params as ManagerIssueQuery },
        } as ManagerIssueRequests[M]['result']
      } else if (
        !this.host.features().issueDiscussions &&
        method === METHOD.update &&
        'patch' in params &&
        'discussionOpened' in params.patch
      ) {
        const { discussionOpened: _opened, ...patch } = params.patch
        result = (
          Object.keys(patch).length
            ? await this.host.request(METHOD.update, { ...params, patch })
            : await this.host.request(METHOD.read, { managerId: params.managerId, id: params.id })
        ) as ManagerIssueRequests[M]['result']
      } else result = await this.host.request(method, params)
    } catch (error) {
      if (mine === this.epoch) {
        this.view = { ...this.view, error: String(error) }
        this.publish(this.view)
      }
      throw error
    } finally {
      if (mine === this.epoch) {
        this.view = { ...this.view, loading: this.view.loading.filter((key) => key !== token) }
        this.publish(this.view)
      }
    }
    if ('page' in result) {
      const page = projectManagerIssuePage(result.page)
      if (mine !== this.epoch) return { page } as ManagerIssueRequests[M]['result']
      const key = managerIssueQueryKey(page.query)
      this.queries.set(`${key}:${page.query.cursor ?? ''}`, page.query)
      const previous = this.view.pages[key]
      const loaded =
        page.query.cursor && previous
          ? {
              ...page,
              entries: [
                ...previous.entries.filter((i) => !page.entries.some((next) => next.id === i.id)),
                ...page.entries,
              ],
            }
          : page
      this.view = { ...this.view, pages: { ...this.view.pages, [key]: loaded } }
      this.stale.pages.delete(key)
      this.touch(`p:${key}`)
      this.reconcile(loaded)
      this.trim()
      this.publish(this.view)
      return { page } as ManagerIssueRequests[M]['result']
    }
    const issue = projectManagerIssue(result.issue)
    if (mine !== this.epoch) {
      if (method !== METHOD.read && method !== METHOD.seen) {
        void this.refresh().catch((error) => this.host.log(String(error)))
      }
      return { issue } as ManagerIssueRequests[M]['result']
    }
    this.view = { ...this.view, details: { ...this.view.details, [issue.id]: issue } }
    this.stale.ids.delete(issue.id)
    this.touch(`d:${issue.id}`)
    this.trim()
    this.publish(this.view)
    if (method !== METHOD.read && method !== METHOD.seen)
      void this.refresh().catch((error) => this.host.log(String(error)))
    return { issue } as ManagerIssueRequests[M]['result']
  }
}
