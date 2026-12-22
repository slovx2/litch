// 模拟核心的 issue 第二版：每个经理一份假设备（mock-issue-v2-device.mts）加核心的真缓存（device/manager-issue-v2.mts）。
// 界面命令交给真缓存，缓存的请求由这里按协议转给假设备；假设备的写入与看板变化按真设备的样子发 issue/changed（带列表头）。
// 桌面预览、手机预览、验收都走这一份，不各自造数据。m1 用完整示例（sample-issue-v2.mts），其余经理从空列表开始。

import type { ManagerQuestion } from '../../../protocol/src/manager.mjs'
import { MANAGER_ISSUE_CHAT_METHOD } from '../../../protocol/src/manager-issue-chat.mjs'
import {
  isManagerIssueNumber,
  isManagerIssueOrigin,
  type ManagerIssueCaptureParams,
  type ManagerIssueCloseParams,
  type ManagerIssueMergeParams,
  type ManagerIssueMoveParams,
  type ManagerIssueNumber,
  type ManagerIssueOrigin,
  type ManagerIssueRelateParams,
  type ManagerIssueReopenParams,
  MANAGER_ISSUE_V2_METHOD as METHOD,
  managerIssueMemberKind,
} from '../../../protocol/src/manager-issue-v2.mjs'
import {
  MANAGER_ISSUE_METHOD,
  type ManagerIssue,
  type ManagerIssueChangedNotification,
} from '../../../protocol/src/manager-issues.mjs'
import { MANAGER_PAGING_METHOD } from '../../../protocol/src/manager-paging.mjs'
import type { ManagerPostId } from '../../../protocol/src/manager-posts.mjs'
import { ChannelError, type Clock } from '../channel/protocol.mjs'
import type { HostSink } from '../channel/server.mjs'
import type { ManagersHost } from '../device/manager.mjs'
import { ManagerChatMarksCache } from '../device/manager-chat-marks.mjs'
import { ManagerIssueV2Cache, type ManagerIssueV2Memory } from '../device/manager-issue-v2.mjs'
import type { ManagerBoardView } from '../model-manager.mjs'
import type { ManagerIssueV2View } from '../model-manager-issue-v2.mjs'
import { projectIssueContents, projectIssueV2Fields } from '../projection/manager-issue-v2.mjs'
import { projectManagerIssue } from '../projection/manager-public-issues.mjs'
import { type FakeIssue, FakeIssueDevice } from './mock-issue-v2-device.mjs'
import { ISSUE_V2_SAMPLE_MANAGER, sampleIssueV2 } from './sample-issue-v2.mjs'
import type { SampleLang } from './sample-text.mjs'

export interface MockIssueV2Host {
  clock: Clock
  lang: SampleLang
  board(deviceId: string, managerId: string): ManagerBoardView | null
  issueChat(deviceId: string): boolean
  itemIssue(deviceId: string, managerId: string, id: ManagerPostId): ManagerIssue
  /** 第二版视图变了：把看板重发给订阅者 */
  publish(deviceId: string, managerId: string): void
}

interface Entry {
  device: FakeIssueDevice
  cache: ManagerIssueV2Cache
  marks: ManagerChatMarksCache
  view: ManagerIssueV2View | undefined
  /** 上次发出去的列表头，比较出哪些 issue 要发 state 通知 */
  heads: Map<string, string>
  captures: Map<string, ManagerIssueNumber>
}

const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const wireQuestion = (q: ManagerQuestion): ManagerQuestion => ({
  ...q,
  at: q.at / 1000,
  ...(q.answeredAt !== undefined ? { answeredAt: q.answeredAt / 1000 } : {}),
  ...(q.messages ? { messages: q.messages.map((ref) => ({ ...ref, at: ref.at / 1000 })) } : {}),
})
const V2_COMMANDS = new Set([
  'managers.issues.query',
  'managers.issues.more',
  'managers.issues.search',
  'managers.issue.watch',
  'managers.issue.timeline',
  'managers.issue.discussion',
  'managers.chat.original',
  'managers.issue.capture',
  'managers.issue.close',
  'managers.issue.reopen',
  'managers.issue.merge',
  'managers.issue.move',
  'managers.issue.relate',
])
/** 第一版命令里对 X-n 生效、在第二版经理上改由假设备回答的 */
const V1_ON_ISSUES = new Set([
  'managers.issue.read',
  'managers.issue.comment',
  'managers.issue.update',
  'managers.issue.seen',
])

export class MockIssueV2 {
  private readonly host: MockIssueV2Host
  private readonly entries = new Map<string, Entry>()
  private readonly memory = new Map<string, ManagerIssueV2Memory>()
  /** 缓存发给假设备的协议请求（经理、方法），测试用它断言“就地更新、不重读” */
  readonly requests: { managerId: string; method: string; params: unknown }[] = []
  private commentSeq = 0
  constructor(host: MockIssueV2Host) {
    this.host = host
  }
  private now = () => Math.floor(this.host.clock.now() / 1000)
  private t = (zh: string, en: string) => (this.host.lang === 'zh-CN' ? zh : en)

  private entry(deviceId: string, managerId: string): Entry {
    const key = JSON.stringify([deviceId, managerId])
    const entry = this.entries.get(key)
    if (entry) return entry
    const seed =
      deviceId === 'local' && managerId === ISSUE_V2_SAMPLE_MANAGER
        ? sampleIssueV2(this.now(), this.host.lang, this.host.issueChat(deviceId))
        : {
            issues: [],
            members: {},
            looseObjects: [],
            looseTodos: [],
            looseLines: [],
            lineRequests: [],
          }
    const device = new FakeIssueDevice(
      seed,
      () => this.host.board(deviceId, managerId),
      this.now,
      this.host.issueChat(deviceId),
    )
    let memory = this.memory.get(key)
    if (!memory) {
      memory = { filter: {} }
      this.memory.set(key, memory)
    }
    const host: ManagersHost = {
      clock: this.host.clock,
      deviceId,
      online: () => true,
      supported: () => true,
      features: () => ({
        feedback: true,
        posts: true,
        ignore: true,
        issues: true,
        issueV2: true,
        issueChat: this.host.issueChat(deviceId),
      }),
      request: ((method: string, params: Record<string, unknown>) => {
        this.requests.push({ managerId, method, params: copy(params) })
        return Promise.resolve().then(() =>
          copy(this.request(created, deviceId, managerId, method, params)),
        )
      }) as ManagersHost['request'],
      fail: (error) =>
        error instanceof ChannelError ? error : new ChannelError('internal', String(error)),
      changed() {},
      log() {},
    }
    const created: Entry = {
      device,
      marks: new ManagerChatMarksCache(host),
      cache: new ManagerIssueV2Cache(host, managerId, memory, (view) => {
        created.view = view
        this.host.publish(deviceId, managerId)
      }),
      view: undefined,
      heads: new Map(),
      captures: new Map(),
    }
    for (const issue of device.issues.values())
      created.heads.set(issue.id, JSON.stringify(device.head(issue)))
    this.entries.set(key, created)
    return created
  }

  view(deviceId: string, managerId: string): ManagerIssueV2View | undefined {
    return this.entries.get(JSON.stringify([deviceId, managerId]))?.view
  }

  openChatMarks(deviceId: string, managerId: string, threadId: string, sink: HostSink) {
    return this.entry(deviceId, managerId).marks.open({ managerId, threadId }, sink)
  }

  chatSample(deviceId: string, managerId: string) {
    return this.entry(deviceId, managerId).device.seed.chat
  }

  /** 条目页（第一版 issues/list）的卡头归属；没建过第二版数据的经理按示例的归属给 */
  membership(deviceId: string, managerId: string, id: string) {
    const head = this.entry(deviceId, managerId).device.objectHead(id)
    return head
      ? {
          issue: head.issue ?? null,
          relatedIssues: head.relatedIssues ?? [],
          issueTitle: head.issueTitle ?? null,
        }
      : { issue: null, relatedIssues: [], issueTitle: null }
  }

  /** 条目页、工作线页上出现的编号：交给真缓存补读（view.refs） */
  refs(deviceId: string, managerId: string, ids: string[]) {
    if (ids.length) this.entry(deviceId, managerId).cache.refs(ids)
  }

  /** 这个经理有没有这条 issue（对话里的编号核对） */
  has(deviceId: string, managerId: string, id: string) {
    return this.entry(deviceId, managerId).device.issues.has(id as ManagerIssueNumber)
  }

  /** 示例里的工作线（看板开场时与它对齐：标题、分支、示例里有而看板没有的线） */
  lines(deviceId: string, managerId: string) {
    return this.entry(deviceId, managerId).device.allLines()
  }

  /** 看板工作线页的归属，与详情里列的线同源；示例里没有的线（新派出的）不属于任何 issue */
  lineMembership(deviceId: string, managerId: string, threadId: string) {
    return (
      this.entry(deviceId, managerId).device.lineMembership(threadId) ?? {
        issue: null,
        relatedIssues: [],
      }
    )
  }

  /** 看板对象变了（作答、忽略、建议开始）：重算列表头，变了的发 state 通知 */
  boardChanged(deviceId: string, managerId: string) {
    const entry = this.entries.get(JSON.stringify([deviceId, managerId]))
    if (!entry) return
    entry.cache.boardChanged()
    this.sync(entry, managerId)
  }

  itemDiscussionChanged(deviceId: string, managerId: string, issueId: ManagerPostId) {
    const entry = this.entries.get(JSON.stringify([deviceId, managerId]))
    entry?.cache.notify({ managerId, issueId, change: 'commented', revision: 0 })
  }

  private sync(
    entry: Entry,
    managerId: string,
    created: string[] = [],
    change: ManagerIssueChangedNotification['change'] = 'state',
  ) {
    for (const issue of entry.device.issues.values()) {
      const head = entry.device.head(issue)
      const json = JSON.stringify(head)
      if (entry.heads.get(issue.id) === json) continue
      entry.heads.set(issue.id, json)
      const event: ManagerIssueChangedNotification = {
        managerId,
        issueId: issue.id,
        revision: issue.revision,
        change: created.includes(issue.id) ? 'created' : change,
        head: copy(head),
      }
      void Promise.resolve().then(() => entry.cache.notify(event))
    }
  }

  /** 界面命令；不是第二版的返回 undefined */
  command(name: string, raw: unknown): Promise<unknown> | undefined {
    const params = raw as Record<string, any>
    const deviceId = String(params.deviceId)
    const managerId = String(params.managerId)
    if (
      V1_ON_ISSUES.has(name) &&
      isManagerIssueNumber(params.id) &&
      this.entry(deviceId, managerId).device.issues.has(params.id)
    )
      return Promise.resolve().then(() => this.v1(name, deviceId, managerId, params))
    if (!V2_COMMANDS.has(name)) return undefined
    const { cache, marks } = this.entry(deviceId, managerId)
    const { deviceId: _device, ...given } = params
    const empty = () => ({})
    switch (name) {
      case 'managers.issues.query':
        return cache.query(params.filter, params.manual === true).then(empty)
      case 'managers.issues.more':
        return cache.more(params.group).then(empty)
      case 'managers.issues.search':
        return cache.search(params.text, params.cursor)
      case 'managers.issue.watch':
        cache.watch(params.watcher, params.ids)
        return Promise.resolve(null)
      case 'managers.issue.timeline':
        return cache.timeline(params.id, params.filter, params.more === true).then(empty)
      case 'managers.issue.discussion':
        return cache.discussion(params.id).then(empty)
      case 'managers.chat.original':
        return marks.original({ managerId, threadId: params.threadId, id: params.id })
      case 'managers.issue.capture':
        return cache.capture({
          ...(given as ManagerIssueCaptureParams),
          idempotencyKey: params.idempotencyKey ?? `capture:${this.host.clock.now()}`,
        })
      case 'managers.issue.close':
        return cache.close(given as ManagerIssueCloseParams)
      case 'managers.issue.reopen':
        return cache.reopen(given as ManagerIssueReopenParams)
      case 'managers.issue.merge':
        return cache.merge(given as ManagerIssueMergeParams)
      case 'managers.issue.move':
        return cache.move(given as ManagerIssueMoveParams)
      default:
        return cache.relate(given as ManagerIssueRelateParams)
    }
  }

  /** 第一版 issue 命令落在第二版的 X-n 上（详情页的评论、改标题正文） */
  private v1(name: string, deviceId: string, managerId: string, params: Record<string, any>) {
    const entry = this.entry(deviceId, managerId)
    const issue = entry.device.issue(params.id)
    if (name === 'managers.issue.comment') {
      this.comment(entry, managerId, issue, 'user', String(params.body ?? ''))
      // 模拟经理：未结束的 issue 上评论总是叫醒经理，过一会儿回一条
      if (!issue.outcome)
        this.host.clock.setTimer(() => {
          this.comment(
            entry,
            managerId,
            issue,
            'manager',
            this.t('收到，我先看一下。', 'Got it; looking into it.'),
          )
        }, 2500)
    } else if (name === 'managers.issue.update') {
      const patch = params.patch as { title?: string; body?: string; origin?: unknown }
      const fields: ('title' | 'body' | 'origin')[] = []
      let originChange: { from: ManagerIssueOrigin; to: ManagerIssueOrigin } | undefined
      if (patch.origin !== undefined) {
        if (!isManagerIssueOrigin(patch.origin))
          this.reject(
            'invalid',
            '来源只能是飞书、GitHub、由我创建、经理自主或其他',
            'origin must be one of feishu, github, user, manager or other.',
          )
        if (patch.origin !== issue.origin) {
          originChange = { from: issue.origin, to: patch.origin }
          issue.origin = patch.origin
          fields.push('origin')
        }
      }
      if (typeof patch.title === 'string' && patch.title.trim()) {
        issue.title = patch.title.trim()
        fields.push('title')
      }
      if (typeof patch.body === 'string') {
        issue.body = patch.body
        fields.push('body')
      }
      if (fields.length)
        entry.device.record(
          issue,
          'edited',
          { kind: 'user' },
          { fields, ...(originChange ? { origin: originChange } : {}) },
        )
      this.sync(entry, managerId, [], 'updated')
    }
    const read = entry.device.read(issue.id)
    const projected = copy({
      issue: projectIssueV2Fields(projectManagerIssue(read.issue)),
      contents: projectIssueContents(read.contents),
    })
    if (name === 'managers.issue.update') entry.cache.applyDetail(issue.id, projected)
    return projected
  }

  private comment(
    entry: Entry,
    managerId: string,
    issue: FakeIssue,
    by: 'user' | 'manager',
    body: string,
  ) {
    if (!body.trim()) throw new ChannelError('invalid', 'Comment required')
    const id = `v2-comment-${++this.commentSeq}`
    const at = this.now()
    issue.comments.push({
      id,
      revision: 1,
      author: { kind: by },
      body,
      createdAt: at,
      updatedAt: at,
      replyTo: null,
    })
    entry.device.record(
      issue,
      'comment',
      { kind: by },
      { commentId: id, preview: body.slice(0, 160) },
    )
    this.sync(entry, managerId)
  }

  // ---------- 假设备的协议方法 ----------

  private request(
    entry: Entry,
    deviceId: string,
    managerId: string,
    method: string,
    p: Record<string, any>,
  ): unknown {
    const device = entry.device
    switch (method) {
      case METHOD.query:
        return device.query(p as never)
      case METHOD.unassigned:
        return device.unassigned(p.cursor, p.limit)
      case METHOD.timeline:
        return device.timeline(p.id, p.filter, p.cursor, p.limit)
      case MANAGER_ISSUE_METHOD.read:
        if (isManagerIssueNumber(p.id)) return device.read(p.id)
        return { issue: this.wireItemIssue(this.host.itemIssue(deviceId, managerId, p.id)) }
      case MANAGER_PAGING_METHOD.detail: {
        const board = this.host.board(deviceId, managerId)
        const post = board?.posts?.find(({ id }) => id === p.id)
        const decision = board?.decisions.find(({ id }) => id === p.id)
        return {
          post: post
            ? {
                ...post,
                discussion: {
                  ...post.discussion,
                  messages: post.discussion.messages.map(wireQuestion),
                },
              }
            : null,
          object: decision?.discussion
            ? {
                ...decision,
                discussion: {
                  ...decision.discussion,
                  messages: decision.discussion.messages.map(wireQuestion),
                },
              }
            : (decision ?? null),
          relations: [],
          previousClosed: null,
          reopened: null,
        }
      }
      case MANAGER_ISSUE_CHAT_METHOD.marks:
        return {
          entries: p.threadId === 'm1' ? (device.seed.chat?.marks ?? []) : [],
          nextCursor: null,
        }
      case MANAGER_ISSUE_CHAT_METHOD.original: {
        const original = device.seed.chat?.originals.get(p.id)
        if (!original || original.threadId !== p.threadId) return null
        const { threadId: _threadId, ...result } = original
        return result
      }
      case METHOD.capture:
        return this.capture(entry, p as ManagerIssueCaptureParams)
      case METHOD.close:
        return this.close(entry, p as ManagerIssueCloseParams)
      case METHOD.reopen:
        return this.reopen(entry, p as ManagerIssueReopenParams)
      case METHOD.merge:
        return this.merge(entry, p as ManagerIssueMergeParams)
      case METHOD.move:
        return this.move(entry, p as ManagerIssueMoveParams)
      case METHOD.relate:
        return this.relate(entry, p as ManagerIssueRelateParams)
    }
    throw new ChannelError('unsupported', `${method} is not simulated`)
  }

  private wireItemIssue(issue: ManagerIssue): ManagerIssue {
    return {
      ...issue,
      discussion: {
        ...issue.discussion,
        comments: issue.discussion.comments.map((c) => ({
          ...c,
          createdAt: c.createdAt / 1000,
          updatedAt: c.updatedAt / 1000,
        })),
        questions: issue.discussion.questions.map(wireQuestion),
      },
    }
  }

  private reject(code: 'rejected' | 'invalid', zh: string, en: string): never {
    throw new ChannelError(code, en, undefined, { said: { 'zh-CN': zh, en } })
  }

  private heads(entry: Entry, managerId: string, ids: (ManagerIssueNumber | null | undefined)[]) {
    this.sync(entry, managerId)
    return [...new Set(ids.filter((id): id is ManagerIssueNumber => !!id))].flatMap((id) => {
      const issue = entry.device.issues.get(id)
      return issue ? [entry.device.head(issue)] : []
    })
  }

  private capture(entry: Entry, p: ManagerIssueCaptureParams) {
    const device = entry.device
    const known = entry.captures.get(p.idempotencyKey)
    if (known) return { head: device.head(device.issue(known)), created: false }
    if (!p.text.trim()) this.reject('invalid', '请写下要记录的内容', 'Text is required')
    const id =
      `X-${Math.max(0, ...[...device.issues.keys()].map((one) => Number(one.slice(2)))) + 1}` as ManagerIssueNumber
    const { title, body } = FakeIssueDevice.captureText(p.text)
    const at = this.now()
    const issue: FakeIssue = {
      id,
      title,
      body,
      author: 'user',
      origin: 'user',
      createdAt: at,
      capture: { raw: p.text, from: p.from, at, triaged: false },
      facts: { manager: true },
      lines: [],
      sources: [],
      replyOwed: false,
      todos: [],
      related: [],
      revision: 0,
      events: [],
      comments: [],
    }
    device.issues.set(id, issue)
    device.record(
      issue,
      'created',
      { kind: 'user' },
      { title, via: 'capture', from: p.from, origin: 'user' },
    )
    entry.captures.set(p.idempotencyKey, id)
    // 模拟经理过一会儿整理：写现状、置已整理（先建后整理）
    this.host.clock.setTimer(() => {
      if (!issue.capture) return
      issue.capture = { ...issue.capture, triaged: true }
      issue.facts = {}
      issue.summary = { text: this.t('已整理，稍后跟进', 'Tidied; will follow up'), at: this.now() }
      device.record(issue, 'edited', { kind: 'manager' }, { fields: ['title', 'body'] })
      device.record(issue, 'summary', { kind: 'manager' }, { text: issue.summary.text })
      this.sync(entry, p.managerId)
    }, 3000)
    entry.heads.set(id, JSON.stringify(device.head(issue)))
    const head = device.head(issue)
    void Promise.resolve().then(() =>
      entry.cache.notify({
        managerId: p.managerId,
        issueId: id,
        revision: issue.revision,
        change: 'created',
        head: copy(head),
      }),
    )
    return { head, created: true }
  }

  private close(entry: Entry, p: ManagerIssueCloseParams) {
    const device = entry.device
    const issue = device.issue(p.id)
    if (issue.outcome) this.reject('rejected', `${issue.id} 已结束`, `${issue.id} has ended.`)
    const pending = device.needsOf(issue).owned.map((one) => one.id)
    if (pending.length)
      this.reject(
        'rejected',
        `还有属于 ${issue.id} 的待处理条目：${pending.join('、')}`,
        `${issue.id} still has pending items owned by it: ${pending.join(', ')}.`,
      )
    const running = issue.lines.find((line) => line.running)
    if (running)
      this.reject(
        'rejected',
        `工作线「${running.title}」还在跑`,
        `Line "${running.title}" of ${issue.id} is still running.`,
      )
    if (issue.replyOwed && !p.noReply)
      this.reject(
        'rejected',
        '接单的 GitHub 请求还没在原帖回复结果',
        `${issue.id} has an accepted GitHub request without a result reply.`,
      )
    if (p.outcome === 'dropped' && !p.reason?.trim())
      this.reject('invalid', '放弃需要写原因', 'reason is required when dropping.')
    const at = this.now()
    const dropped = issue.todos.filter((todo) => todo.state === 'open')
    issue.todos = issue.todos.map((todo) =>
      todo.state === 'open'
        ? {
            ...todo,
            state: 'dropped',
            closedReason: this.t('issue 已结束', 'Issue ended'),
            closedAt: at,
            updatedAt: at,
          }
        : todo,
    )
    issue.outcome = p.outcome
    issue.ended = { at, by: 'user', reason: p.reason ?? null }
    issue.facts = {}
    device.record(
      issue,
      'ended',
      { kind: 'user' },
      {
        outcome: p.outcome,
        reason: p.reason ?? null,
        droppedTodos: dropped.map((todo) => todo.id),
      },
    )
    return {
      heads: this.heads(entry, p.managerId, [issue.id]),
      droppedTodos: dropped.map((todo) => todo.id),
    }
  }

  private reopen(entry: Entry, p: ManagerIssueReopenParams) {
    const issue = entry.device.issue(p.id)
    if (issue.outcome) {
      delete issue.outcome
      delete issue.ended
      delete issue.mergedInto
      entry.device.record(issue, 'reopened', { kind: 'user' }, { reason: p.reason ?? null })
    }
    return { heads: this.heads(entry, p.managerId, [issue.id]) }
  }

  private merge(entry: Entry, p: ManagerIssueMergeParams) {
    const device = entry.device
    const from = device.issue(p.from)
    const into = device.issue(p.into)
    if (from.id === into.id || into.outcome || from.outcome)
      this.reject(
        'rejected',
        '不能并入自己或已结束的 issue',
        `Cannot merge ${from.id} into ${into.id}.`,
      )
    for (const [id, member] of device.members)
      if (member.issue === from.id) device.members.set(id, { ...member, issue: into.id })
    into.todos = [...into.todos, ...from.todos.map((todo) => ({ ...todo, issue: into.id }))]
    from.todos = []
    into.lines = [...into.lines, ...from.lines]
    from.lines = []
    into.sources = [...new Set([...into.sources, ...from.sources])]
    into.userInvolved =
      device.head(into).userInvolved === true || device.head(from).userInvolved === true
    const at = this.now()
    from.outcome = 'merged'
    from.mergedInto = into.id
    from.ended = { at, by: 'user', reason: p.why ?? null }
    device.record(
      into,
      'merged',
      { kind: 'user' },
      { from: from.id, into: into.id, title: from.title, body: from.body },
    )
    device.record(from, 'merged', { kind: 'user' }, { from: from.id, into: into.id })
    return { heads: this.heads(entry, p.managerId, [from.id, into.id]) }
  }

  private move(entry: Entry, p: ManagerIssueMoveParams) {
    const device = entry.device
    const to = p.to === 'none' ? null : device.issue(p.to)
    if (to?.outcome)
      this.reject('rejected', `${to.id} 已结束，重开后才能挂条目`, `${to.id} has ended.`)
    const kind = managerIssueMemberKind(p.object)
    if (p.to === 'none' && kind !== 'line')
      this.reject('rejected', '只有工作线能不挂 issue', 'noIssue is only for lines.')
    let from: ManagerIssueNumber | null = null
    let title: string = p.object
    if (kind === 'todo') {
      const owner = [...device.issues.values()].find((issue) =>
        issue.todos.some((todo) => todo.id === p.object),
      )
      const loose = device.seed.looseTodos.find((todo) => todo.id === p.object)
      const todo = owner?.todos.find((one) => one.id === p.object) ?? loose
      if (!todo || !to) this.reject('rejected', '找不到这条待办', `${p.object} not found.`)
      from = owner?.id ?? null
      title = todo.title
      if (owner) owner.todos = owner.todos.filter((one) => one.id !== p.object)
      if (loose) device.seed.looseTodos.splice(device.seed.looseTodos.indexOf(loose), 1)
      to.todos = [...to.todos, { ...todo, issue: to.id }]
    } else if (kind === 'line') {
      const threadId = p.object.slice('thread:'.length)
      title = device.allLines().find((one) => one.threadId === threadId)?.title ?? threadId
      from = device.moveLine(threadId, to)
    } else {
      const member = device.members.get(p.object)
      from = member?.issue ?? null
      title = device.objectHead(p.object)?.title ?? p.object
      device.members.set(p.object, { ...member, issue: to?.id ?? null })
    }
    const place = (id: ManagerIssueNumber | null) => id ?? (p.to === 'none' ? 'none' : null)
    for (const issue of [from, to?.id ?? null])
      if (issue)
        device.record(
          device.issue(issue),
          'item_moved',
          { kind: 'user' },
          { object: p.object, title, from: place(from), to: place(to?.id ?? null) },
          p.object,
        )
    return {
      heads: this.heads(entry, p.managerId, [from, to?.id]),
      membership: {
        issue: to?.id ?? (p.to === 'none' ? 'none' : null),
        relatedIssues: device.members.get(p.object)?.related ?? [],
      },
    }
  }

  private relate(entry: Entry, p: ManagerIssueRelateParams) {
    const device = entry.device
    const add = (p.add ?? []).filter((id) => id !== p.object)
    const remove = p.remove ?? []
    let owner: ManagerIssueNumber | null
    if (isManagerIssueNumber(p.object)) {
      const issue = device.issue(p.object)
      for (const id of remove)
        for (const side of [issue, device.issues.get(id)])
          if (side) side.related = side.related.filter((one) => one !== id && one !== p.object)
      issue.related = [...new Set([...issue.related, ...add])]
      owner = issue.id
    } else {
      const member = device.members.get(p.object) ?? { issue: null }
      const related = [...new Set([...(member.related ?? []), ...add])].filter(
        (id) => !remove.includes(id) && id !== member.issue,
      )
      device.members.set(p.object, { ...member, related })
      const line = managerIssueMemberKind(p.object) === 'line'
      const issue = line
        ? device.lineMembership(p.object.slice('thread:'.length))?.issue
        : member.issue
      owner = issue && issue !== 'none' ? issue : null
    }
    if (owner)
      device.record(
        device.issue(owner),
        'related_changed',
        { kind: 'user' },
        { object: p.object, added: add, removed: remove },
        p.object,
      )
    return { heads: this.heads(entry, p.managerId, [owner, ...add, ...remove]) }
  }
}
