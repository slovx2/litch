// 分页缓存仅保存看过的列表和详情；后台对账重建这些页，不补拉未打开的状态。
import {
  type ManagerBoard,
  type ManagerDecision,
  type ManagerObjectId,
  type ManagerRequest,
  managerRequestStatus,
} from '../../../protocol/src/manager.mjs'
import {
  type ManagerBoardSummary,
  type ManagerObjectDetail,
  type ManagerObjectPage,
  type ManagerPageKind,
  type ManagerPageQuery,
  MANAGER_PAGING_METHOD as METHOD,
} from '../../../protocol/src/manager-paging.mjs'
import type { ManagerPost } from '../../../protocol/src/manager-posts.mjs'
import type { ChannelErrorShape } from '../channel/protocol.mjs'
import type {
  ManagerBoardTopicView,
  ManagerItemPageQuery,
  ManagerPagingView,
} from '../model-manager.mjs'
import { projectManager, projectManagerBoard } from '../projection/manager.mjs'
import { managerPageKey } from '../projection/manager-paging.mjs'
import type { ManagersHost } from './manager.mjs'

const timed = <T extends { at: number }>(value: T): T => ({ ...value, at: value.at * 1000 })
const projectPage = (page: ManagerObjectPage): ManagerObjectPage => ({
  ...page,
  entries: page.entries.map((head) => ({
    ...head,
    createdAt: head.createdAt * 1000,
    updatedAt: head.updatedAt * 1000,
  })),
})
/** 卡头的状态算不算待处理（与设备的分页查询同一规则） */
const pendingStatus = (kind: ManagerPageKind, status: string) =>
  kind === 'report'
    ? status === 'unread'
    : kind === 'item'
      ? ['backlog', 'running', 'review', 'blocked'].includes(status)
      : kind === 'suggestion'
        ? ['pending', 'review'].includes(status)
        : status === 'open'
const statusMatches = (query: ManagerPageQuery, status: string) =>
  query.status === 'all' ||
  query.status === status ||
  (query.status === 'pending' && pendingStatus(query.kind, status)) ||
  (query.kind === 'decision' &&
    query.status === 'closed' &&
    ['expired', 'withdrawn'].includes(status))
/** 一个对象从一种状态换到另一种：该种类的计数跟着挪 */
const moveCount = (
  counts: Record<string, number>,
  kind: ManagerPageKind,
  before: string,
  after: string,
) => {
  if (before === after) return
  counts[before] = Math.max(0, (counts[before] ?? 0) - 1)
  counts[after] = (counts[after] ?? 0) + 1
  if (pendingStatus(kind, before)) counts.pending = Math.max(0, (counts.pending ?? 0) - 1)
  if (pendingStatus(kind, after)) counts.pending = (counts.pending ?? 0) + 1
  if (kind === 'decision') counts.closed = (counts.expired ?? 0) + (counts.withdrawn ?? 0)
}
type BoardObject = ManagerDecision | ManagerRequest
const objectKind = (object: BoardObject): 'decision' | 'request' =>
  object.id.startsWith('R-') ? 'request' : 'decision'
const objectStatus = (object: BoardObject) =>
  object.id.startsWith('R-') ? managerRequestStatus(object as ManagerRequest) : object.status
const headMark = (head: { revision: number; status: string }) => `${head.revision}/${head.status}`
/** 每次重读都补读的最近打开过的对象数：旁问、关联这类不改版本的变化只在它们身上补齐 */
const RECENT = 6

/**
 * 写入发出时先按写完的样子画：卡头状态与计数（给了 status 时）、对象或帖子的内容（旁问、转交）。
 * 回包确认或失败时撤掉
 */
export interface ManagerExpectation {
  id: ManagerObjectId
  kind: ManagerPageKind
  /** 卡头上的状态：请你做被忽略写 ignored。不给就不动卡头和计数 */
  status?: string
  object?(current: BoardObject): BoardObject
  post?(current: ManagerPost): ManagerPost
}

const projectLines = (lines: ManagerBoardSummary['lines']) => ({
  ...lines,
  checkedAt: lines.checkedAt === null ? null : lines.checkedAt * 1000,
  lines: lines.lines.map((line) => ({
    ...line,
    startedAt: line.startedAt === null ? null : line.startedAt * 1000,
    checkedAt: line.checkedAt === null ? null : line.checkedAt * 1000,
  })),
})

export class PagedManagerBoard {
  readonly host: ManagersHost
  readonly managerId: string
  readonly publish: (value: Pick<ManagerBoardTopicView, 'board' | 'paging'>) => void
  private summary: ManagerBoardSummary | null = null
  private pages = new Map<string, ManagerObjectPage>()
  private details = new Map<ManagerObjectId, ManagerObjectDetail>()
  private histories: ManagerPagingView['histories'] = {}
  private busy = new Map<string, Promise<void>>()
  private counts = new Map<string, number>()
  private error: ChannelErrorShape | null = null
  private stopped = false
  private serial: Promise<void> = Promise.resolve()
  private mutation = 0
  private acceptedDuringRead: { serial: number; before: string; object: BoardObject }[] = []
  /** 读详情时它在列表里的卡头（版本/状态）：重读时卡头没变的详情不再补读 */
  private seen = new Map<ManagerObjectId, string>()
  /** 最近打开过的对象，新的在后 */
  private recent: ManagerObjectId[] = []
  private expected = new Map<number, ManagerExpectation>()
  /** 设备已确认、等下一次重读带上结果再撤的在途写入：值是确认时已开始过几次重读 */
  private lingering = new Map<number, number>()
  private reads = 0
  private token = 0
  constructor(host: ManagersHost, managerId: string, publish: PagedManagerBoard['publish']) {
    this.host = host
    this.managerId = managerId
    this.publish = publish
  }
  stop() {
    this.stopped = true
  }
  /**
   * 写入在途：先画成写完的样子，返回撤销。回包的确认结果先用 accepted 落下再撤，失败直接撤；
   * 回包不带对象的（建议的开始、忽略）传 keep，留到确认之后开始的那次重读落下再撤
   */
  expect(changes: ManagerExpectation[]): (keep?: boolean) => void {
    const tokens = changes.map((change) => {
      this.expected.set(++this.token, change)
      return this.token
    })
    if (tokens.length) this.emit()
    return (keep = false) => {
      if (keep) {
        for (const token of tokens)
          if (this.expected.has(token)) this.lingering.set(token, this.reads)
        return
      }
      for (const token of tokens) this.lingering.delete(token)
      if (!tokens.some((token) => this.expected.delete(token))) return
      for (const token of tokens) this.expected.delete(token)
      this.emit()
    }
  }
  /** 回包里设备已保存的内容（旁问、转交的讨论）直接落进缓存的详情 */
  patch(id: ManagerObjectId, change: (detail: ManagerObjectDetail) => ManagerObjectDetail) {
    const detail = this.details.get(id)
    if (!detail) return
    this.details.set(id, change(detail))
    this.emit()
  }
  private touch(id: ManagerObjectId) {
    this.recent = [...this.recent.filter((one) => one !== id), id].slice(-RECENT)
  }
  /** 叠上在途写入后的详情、列表和计数；没有在途写入时就是缓存本身 */
  private overlaid(summary: ManagerBoardSummary) {
    const counts = Object.fromEntries(
      Object.entries(summary.counts).map(([kind, counts]) => [kind, { ...counts }]),
    ) as ManagerBoardSummary['counts']
    if (!this.expected.size) return { details: this.details, pages: this.pages, counts }
    const details = new Map(this.details)
    const pages = new Map(this.pages)
    for (const { id, kind, status, object, post } of this.expected.values()) {
      const cached = details.get(id)
      let before: string | null =
        cached?.object && status !== undefined ? objectStatus(cached.object as BoardObject) : null
      if (cached)
        details.set(id, {
          ...cached,
          object: cached.object && object ? object(cached.object as BoardObject) : cached.object,
          post: cached.post && post ? post(cached.post) : cached.post,
        })
      if (status === undefined) continue
      for (const [key, page] of pages) {
        const head = page.entries.find((one) => one.id === id)
        if (!head) continue
        before ??= head.status
        // 在途时卡留在原列表里只换状态，确认后再按筛选离开，失败时原地恢复
        pages.set(key, {
          ...page,
          entries: page.entries.map((one) =>
            one.id === id ? { ...one, status, pending: pendingStatus(kind, status) } : one,
          ),
        })
      }
      if (before !== null) moveCount(counts[kind], kind, before, status)
    }
    return { details, pages, counts }
  }
  private emit() {
    if (!this.summary || this.stopped) return
    const summary = this.summary
    const { details, pages, counts } = this.overlaid(summary)
    const board: ManagerBoard & Required<Pick<ManagerBoard, 'requests' | 'posts' | 'relations'>> = {
      managerId: this.managerId,
      situation: summary.situation,
      decisions: [],
      items: [],
      requests: [],
      posts: [],
      relations: Object.entries(summary.lineReferences ?? {}).flatMap(([thread, ids]) =>
        ids.map((id) => ({
          id: `summary:${thread}:${id}`,
          from: { kind: 'thread' as const, target: thread },
          to: { kind: id.startsWith('I-') ? ('item' as const) : ('issue' as const), target: id },
          kind: 'related' as const,
          at: 0,
          by: 'projection' as const,
        })),
      ),
      changes: [],
      activities: summary.activities,
      lines: summary.lines.lines.map(
        ({ reportPreview: _report, unverifiedCount: _count, checkedAt: _checked, ...line }) => ({
          ...line,
          report: null,
          unverified: [],
        }),
      ),
    }
    for (const detail of details.values()) {
      const id = detail.object?.id ?? detail.post?.id
      board.relations = board.relations.filter(
        (relation) => !(relation.id.startsWith('summary:') && relation.to.target === id),
      )
      if (detail.object?.id.startsWith('D-')) board.decisions.push(detail.object as ManagerDecision)
      if (detail.object?.id.startsWith('I-'))
        board.items.push(detail.object as ManagerBoard['items'][number])
      if (detail.object?.id.startsWith('R-'))
        board.requests.push(detail.object as NonNullable<ManagerBoard['requests']>[number])
      if (detail.post) board.posts.push(detail.post)
      for (const relation of detail.relations)
        if (!board.relations.some((r) => r.id === relation.id)) board.relations.push(relation)
    }
    const projected = projectManagerBoard(this.host.deviceId, board)
    for (const decision of projected.decisions) {
      const detail = this.details.get(decision.id)
      decision.previousClosed = detail?.previousClosed ? timed(detail.previousClosed) : null
      decision.reopened = detail?.reopened ? timed(detail.reopened) : null
    }
    this.publish({
      board: projected,
      paging: {
        summary: {
          ...summary,
          counts,
          manager: projectManager(this.host.deviceId, summary.manager),
          situation: summary.situation ? timed(summary.situation) : null,
          activities: summary.activities.map(timed),
          initial: projectPage(summary.initial),
          lines: projectLines(summary.lines),
        },
        pages: Object.fromEntries([...pages].map(([key, page]) => [key, projectPage(page)])),
        histories: Object.fromEntries(
          Object.entries(this.histories).map(([id, page]) => [
            id,
            { ...page, changes: page.changes.map(timed) },
          ]),
        ),
        loading: [...this.busy.keys()],
        error: this.error,
      },
    })
  }
  private run(key: string, task: () => Promise<void>): Promise<void> {
    const pending = this.busy.get(key)
    if (pending) return pending
    const promise = (key === 'lines' ? Promise.resolve() : this.serial)
      .then(() => (this.stopped ? undefined : task()))
      .catch((error) => {
        this.error = this.host.fail(error).toShape()
        throw error
      })
      .finally(() => {
        this.busy.delete(key)
        this.emit()
      })
    this.busy.set(key, promise)
    this.error = null
    this.emit()
    if (key !== 'lines') this.serial = promise.catch(() => {})
    return promise
  }
  async refresh() {
    return this.run('summary', async () => {
      let revision: number
      do {
        revision = this.mutation
        const reading = ++this.reads
        const { summary } = await this.host.request(METHOD.summary, { managerId: this.managerId })
        const initialKey = managerPageKey(summary.initial.query)
        const nextPages = new Map(this.pages)
        if (!this.pages.has(initialKey)) {
          this.pages.set(initialKey, summary.initial)
          this.counts.set(initialKey, 1)
        }
        // 首屏先发布，详情对账和工作线核对不挡住摘要。
        if (!this.summary) {
          this.summary = summary
          this.emit()
        }
        await Promise.all(
          [...this.pages].map(async ([key, old]) => {
            let page =
              key === initialKey
                ? summary.initial
                : await this.host.request(METHOD.page, { managerId: this.managerId, ...old.query })
            for (let i = 1; i < (this.counts.get(key) ?? 1) && page.nextCursor; i++) {
              const next = await this.host.request(METHOD.page, {
                managerId: this.managerId,
                ...old.query,
                cursor: page.nextCursor,
              })
              page = { ...next, entries: [...page.entries, ...next.entries] }
            }
            nextPages.set(key, { ...page, query: old.query })
          }),
        )
        // 只补读卡头变了的、刚从已读列表里消失的（删了或换了状态）和最近打开过的；
        // 其余沿用缓存，打开时再读。全量补读的耗时随这次打开过的卡线性涨，会把设备和随后的写入一起拖住。
        const heads = new Map<ManagerObjectId, string>()
        for (const page of nextPages.values())
          for (const head of page.entries) heads.set(head.id, headMark(head))
        const listed = new Set<ManagerObjectId>()
        for (const page of this.pages.values()) for (const head of page.entries) listed.add(head.id)
        const stale = [
          ...new Set([
            ...this.details.keys(),
            ...(Object.keys(this.histories) as ManagerObjectId[]),
          ]),
        ].filter((id) => {
          const head = heads.get(id)
          if (this.recent.includes(id)) return true
          return head === undefined ? listed.has(id) : head !== this.seen.get(id)
        })
        await Promise.all(
          stale
            .filter((id) => this.details.has(id))
            .map((id) => this.fetchDetail(id, heads.get(id))),
        )
        await Promise.all(
          stale.filter((id) => this.histories[id]).map((id) => this.fetchHistory(id, false, true)),
        )
        // 完整的待定首页已排除刚答复的对象，或摘要已带同版对象：回包没有使这份摘要过时。
        // 首页未覆盖全部待定时不能靠“没看见”推断，仍补读一次。请你做不在首页里，有就补读。
        const covered = this.acceptedDuringRead
          .filter((change) => change.serial > revision)
          .every(({ before, object }) => {
            if (objectKind(object) !== 'decision') return false
            const head = summary.initial.entries.find((head) => head.id === object.id)
            return head
              ? head.revision >= object.revision
              : before === 'open' &&
                  object.status !== 'open' &&
                  summary.initial.entries.length === summary.initial.total
          })
        if (revision === this.mutation || covered) {
          this.summary = summary
          this.pages = nextPages
          revision = this.mutation
          this.acceptedDuringRead = []
          for (const [token, kept] of this.lingering)
            if (kept < reading) {
              this.lingering.delete(token)
              this.expected.delete(token)
            }
        }
      } while (revision !== this.mutation && !this.stopped)
    })
  }
  async page(given: ManagerItemPageQuery, more = false) {
    // 旧设备不认识 issue 筛选和分组：去掉再发，键也跟着落回原来的页
    const { issue, groupBy, ...plain } = given
    const query: ManagerItemPageQuery = this.host.features().issueV2
      ? { ...plain, ...(issue ? { issue } : {}), ...(groupBy ? { groupBy } : {}) }
      : plain
    const key = managerPageKey(query)
    return this.run(key, async () => {
      const previous = this.pages.get(key)
      if (previous && !more) return
      if (more && previous && !previous.nextCursor) return
      const read = await this.host.request(METHOD.page, {
        managerId: this.managerId,
        ...query,
        ...(more && previous?.nextCursor ? { cursor: previous.nextCursor } : {}),
      })
      // 设备回显的 query 不带 issue/groupBy：按请求的存，重读时才带得上
      const page = { ...read, query }
      this.pages.set(
        key,
        more && previous
          ? {
              ...page,
              entries: [
                ...new Map(
                  [...previous.entries, ...page.entries].map((head) => [head.id, head]),
                ).values(),
              ],
            }
          : page,
      )
      this.counts.set(key, more ? (this.counts.get(key) ?? 0) + 1 : 1)
    })
  }
  /** 现在列表里这个对象的卡头标记；不在已读列表里是 undefined */
  private markOf(id: ManagerObjectId) {
    for (const page of this.pages.values())
      for (const head of page.entries) if (head.id === id) return headMark(head)
    return undefined
  }
  private async fetchDetail(id: ManagerObjectId, mark = this.markOf(id)) {
    const detail = await this.host.request(METHOD.detail, { managerId: this.managerId, id })
    if (mark === undefined) this.seen.delete(id)
    else this.seen.set(id, mark)
    const old = this.details.get(id)
    // 明确不存在的详情必须替换缓存；否则重置/删除后的旧决策和草稿会永久留在看板。
    if (detail.object && (old?.object?.revision ?? 0) > detail.object.revision) return
    this.details.set(id, detail)
  }
  detail(id: ManagerObjectId) {
    this.touch(id)
    return this.run(id, () => this.fetchDetail(id))
  }
  private async fetchHistory(id: ManagerObjectId, more = false, refresh = false) {
    const previous = this.histories[id]
    if (previous && !more && !refresh) return
    if (previous && more && !previous.nextCursor) return
    let page = await this.host.request(METHOD.history, {
      managerId: this.managerId,
      id,
      ...(more && previous?.nextCursor ? { cursor: previous.nextCursor } : {}),
    })
    if (refresh)
      while (page.nextCursor && page.changes.length < (previous?.changes.length ?? 0)) {
        const next = await this.host.request(METHOD.history, {
          managerId: this.managerId,
          id,
          cursor: page.nextCursor,
        })
        page = { ...next, changes: [...page.changes, ...next.changes] }
      }
    this.histories[id] =
      more && previous ? { ...page, changes: [...previous.changes, ...page.changes] } : page
  }
  history(id: ManagerObjectId, more = false) {
    this.touch(id)
    return this.run(`history:${id}`, () => this.fetchHistory(id, more))
  }
  lines() {
    return this.run('lines', async () => {
      const lines = await this.host.request(METHOD.lines, {
        managerId: this.managerId,
        refresh: true,
      })
      if (this.summary) this.summary = { ...this.summary, lines }
    })
  }
  /** 写入回包里设备已保存的对象：版本更高才落下，同步挪计数和已读列表里的卡头 */
  accepted(objects: BoardObject[]) {
    if (!this.summary) return
    this.mutation++
    for (const object of objects) {
      const kind = objectKind(object)
      const status = objectStatus(object)
      const cached = this.details.get(object.id)
      let before: { revision: number; status: string } | null = cached?.object
        ? { revision: cached.object.revision, status: objectStatus(cached.object as BoardObject) }
        : null
      for (const page of this.pages.values())
        for (const head of page.entries)
          if (head.id === object.id && (!before || head.revision > before.revision)) before = head
      if (!before || before.revision >= object.revision) continue
      const detail = cached ?? {
        object: null,
        post: null,
        relations: [],
        previousClosed: null,
        reopened: null,
      }
      this.acceptedDuringRead.push({ serial: this.mutation, before: before.status, object })
      this.details.set(object.id, {
        ...detail,
        object,
        post: detail.post
          ? {
              ...detail.post,
              revision: object.revision,
              updatedAt: object.updatedAt,
              fields: { ...detail.post.fields, status: object.status },
            }
          : null,
      })
      this.seen.set(object.id, headMark({ revision: object.revision, status }))
      const counts = this.summary.counts[kind]
      moveCount(counts, kind, before.status, status)
      for (const [key, page] of this.pages) {
        if (page.query.kind !== kind) continue
        const matches = statusMatches(page.query, status)
        // 按 issue 筛选的页只占一部分对象，总数不能取全种类的计数：离开时减一
        const scoped = 'issue' in page.query && !!(page.query as ManagerItemPageQuery).issue
        const listed = page.entries.some((head) => head.id === object.id)
        this.pages.set(key, {
          ...page,
          total: scoped
            ? Math.max(0, page.total - Number(listed && !matches))
            : (counts[page.query.status] ?? 0),
          entries: page.entries.flatMap((head) =>
            head.id !== object.id
              ? [head]
              : matches
                ? [
                    {
                      ...head,
                      status,
                      pending: pendingStatus(kind, status),
                      revision: object.revision,
                      updatedAt: object.updatedAt,
                    },
                  ]
                : [],
          ),
        })
      }
    }
    this.emit()
  }
}
