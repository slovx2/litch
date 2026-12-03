import assert from 'node:assert/strict'
import test from 'node:test'
import type { ManagerDecision } from '../../protocol/src/manager.mjs'
import {
  type ManagerBoardSummary,
  type ManagerObjectPage,
  type ManagerPageQuery,
  MANAGER_PAGING_METHOD as METHOD,
} from '../../protocol/src/manager-paging.mjs'
import { ChannelError } from '../src/channel/protocol.mjs'
import { createManagers, IDLE_BOARDS, type ManagersHost } from '../src/device/manager.mjs'
import { PagedManagerBoard } from '../src/device/manager-paging.mjs'
import { sampleManagers } from '../src/mock/sample-manager.mjs'
import type { ManagerBoardTopicView } from '../src/model-manager.mjs'
import { managerPageKey } from '../src/projection/manager-paging.mjs'
import { systemClock } from './helpers.mjs'

function fixture() {
  const sample = sampleManagers('local', 1_800_000_000, 'zh-CN')
  const manager = sample.managers[0]
  const template = sample.boards[0]?.decisions[0]
  assert.ok(manager)
  assert.ok(template)
  const decisions = Array.from({ length: 65 }, (_, i) => ({
    ...template,
    id: `D-${i + 1}` as const,
    status: 'open' as const,
  })) as ManagerDecision[]
  const calls: { method: string; params: any }[] = []
  const page = (query: ManagerPageQuery, offset = 0): ManagerObjectPage => {
    const matches =
      query.kind === 'decision'
        ? decisions.filter((d) => query.status === 'all' || query.status === d.status)
        : []
    return {
      query,
      total: matches.length,
      nextCursor: offset + 30 < matches.length ? String(offset + 30) : null,
      entries: matches.slice(offset, offset + 30).map((d) => ({
        id: d.id,
        kind: 'decision',
        title: d.title,
        preview: '',
        status: d.status,
        pending: d.status === 'open',
        revision: d.revision,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
      })),
    }
  }
  const summary = (): ManagerBoardSummary => ({
    manager,
    situation: null,
    counts: {
      decision: {
        all: decisions.length,
        open: decisions.filter((d) => d.status === 'open').length,
        pending: decisions.filter((d) => d.status === 'open').length,
        answered: decisions.filter((d) => d.status === 'answered').length,
      },
      request: {},
      report: {},
      suggestion: {},
      item: {},
    },
    initial: page({ kind: 'decision', status: 'open', order: 'newest' }),
    activities: [],
    lines: { lines: [], checkedAt: null, failed: 0 },
  })
  let summaryGate: Promise<void> | null = null
  /** 测试补上的其余方法（写入等） */
  const extra: Record<string, (params: any) => Promise<unknown>> = {}
  const host: ManagersHost = {
    clock: systemClock,
    deviceId: 'local',
    online: () => true,
    supported: () => true,
    features: () => ({ feedback: true, ignore: true, posts: true, paging: true }),
    changed() {},
    log() {},
    fail: (error) => new ChannelError('internal', String(error)),
    request: (async (method: string, params: any) => {
      calls.push({ method, params })
      switch (method) {
        case METHOD.catalog:
          return { managers: [manager] }
        case METHOD.summary: {
          const result = structuredClone(summary())
          await summaryGate
          return { summary: result }
        }
        case METHOD.page:
          return structuredClone(page(params, Number(params.cursor ?? 0)))
        case METHOD.detail:
          return {
            object: structuredClone(decisions.find((d) => d.id === params.id)),
            post: null,
            relations: [],
            previousClosed: null,
            reopened: null,
          }
        case METHOD.history:
          return { changes: [], nextCursor: null }
        case METHOD.lines:
          return { lines: [], checkedAt: null, failed: 0 }
        default:
          if (extra[method]) return extra[method](params)
          throw new Error(`意外调用 ${method}`)
      }
    }) as ManagersHost['request'],
  }
  return {
    host,
    calls,
    decisions,
    manager,
    extra,
    gate(value: Promise<void> | null) {
      summaryGate = value
    },
  }
}

test('分页首屏不用旧整板；详情、历史按需；对账只重读已加载页', async () => {
  const f = fixture()
  let view: Pick<ManagerBoardTopicView, 'board' | 'paging'> = { board: null }
  const service = new PagedManagerBoard(f.host, f.manager.id, (next) => {
    view = next
  })
  await service.refresh()
  assert.deepEqual(
    f.calls.map((c) => c.method),
    [METHOD.summary],
  )
  assert.equal(view.board?.decisions.length, 0)
  assert.equal(view.paging?.pages['decision/open/newest']?.entries.length, 30)
  const query = { kind: 'decision', status: 'open', order: 'newest' } as const
  await Promise.all([service.page(query, true), service.page(query, true)])
  assert.equal(view.paging?.pages['decision/open/newest']?.entries.length, 60)
  assert.equal(f.calls.filter((c) => c.method === METHOD.page).length, 1)
  await service.detail('D-1')
  assert.equal(view.board?.decisions.length, 1)
  const first = f.decisions[0]
  assert.ok(first)
  assert.equal(view.board?.decisions[0]?.createdAt, first.createdAt * 1000)
  assert.equal(
    f.calls.some((c) => c.method === METHOD.history),
    false,
  )
  await service.history('D-1')
  f.calls.length = 0
  await service.refresh()
  assert.deepEqual(
    f.calls.map((c) => c.method).sort(),
    [METHOD.summary, METHOD.page, METHOD.detail, METHOD.history].sort(),
  )
  assert.equal(view.paging?.pages['decision/open/newest']?.entries.length, 60)
})

test('正文编号先核对存在性，未加载编号可用、缺失编号不误链，不加载整板', async () => {
  const f = fixture()
  const service = createManagers(f.host)
  assert.deepEqual(await service.resolveReferences(f.manager.id, ['D-60', 'D-999']), {
    ids: ['D-60'],
  })
  assert.deepEqual(
    f.calls.map((call) => call.method),
    [METHOD.detail, METHOD.detail],
  )
  await assert.rejects(
    service.resolveReferences(f.manager.id, ['../../other']),
    /Invalid manager references/,
  )
})

test('成功回包立即移出待定并改总数；在途旧摘要不覆盖回包，新摘要仅一次补读', async () => {
  const f = fixture()
  let view: Pick<ManagerBoardTopicView, 'board' | 'paging'> = { board: null }
  const snapshots: ManagerBoardTopicView['paging'][] = []
  const service = new PagedManagerBoard(f.host, f.manager.id, (next) => {
    view = next
    snapshots.push(structuredClone(next.paging))
  })
  await service.refresh()
  await service.detail('D-1')
  let release = () => {}
  f.gate(
    new Promise<void>((resolve) => {
      release = resolve
    }),
  )
  const reading = service.refresh()
  await new Promise((resolve) => setTimeout(resolve, 0))
  const first = f.decisions[0]
  assert.ok(first)
  const accepted = {
    ...first,
    status: 'answered' as const,
    revision: first.revision + 1,
  }
  f.decisions[0] = accepted
  service.accepted([accepted])
  assert.equal(view.paging?.summary.counts.decision.open, 64)
  assert.equal(
    view.paging?.pages['decision/open/newest']?.entries.some((head) => head.id === 'D-1'),
    false,
  )
  const after = snapshots.length
  release()
  f.gate(null)
  await reading
  assert.equal(view.paging?.summary.counts.decision.open, 64)
  assert.ok(
    snapshots.slice(after).every((snapshot) => snapshot?.summary.counts.decision.open === 64),
  )
  assert.equal(view.board?.decisions[0]?.status, 'answered')
})

test('核心能力协商走新目录；旧设备仍调用 list 和 board/read', async () => {
  const f = fixture()
  const service = createManagers(f.host)
  const close = service.openBoard(f.manager.id, { snapshot() {}, delta() {}, error() {} } as never)
  service.resync()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.ok(f.calls.some((call) => call.method === METHOD.catalog))
  assert.ok(f.calls.some((call) => call.method === METHOD.summary))
  assert.ok(
    f.calls.every(
      (call) => !['litch/manager/list', 'litch/manager/board/read'].includes(call.method),
    ),
  )
  close()
  service.offline()
})

test('桌面通知观察所有开放头字段，能发现第一页之外重新打开的决策', async () => {
  const f = fixture()
  f.manager.contact.desktopNotification = true
  const opened: string[] = []
  const service = createManagers(f.host)
  const close = service.open({
    snapshot() {},
    delta(operations: any[]) {
      for (const operation of operations)
        if (operation.op === 'manager.decisionOpened') opened.push(operation.decision.id)
    },
  } as never)
  service.resync()
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.deepEqual(opened, [])
  const reads = f.calls.filter((call) => call.method === METHOD.summary).length
  const closeBoard = service.openBoard(f.manager.id, { snapshot() {}, delta() {} } as never)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(
    f.calls.filter((call) => call.method === METHOD.summary).length,
    reads,
    '打开页面复用通知观察器的分页快照',
  )
  const last = f.decisions[64]
  assert.ok(last)
  last.status = 'answered'
  last.revision++
  service.notification('litch/manager/board/changed', { managerId: f.manager.id })
  await new Promise((resolve) => setTimeout(resolve, 30))
  last.status = 'open'
  last.revision++
  service.notification('litch/manager/board/changed', { managerId: f.manager.id })
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.deepEqual(opened, ['D-65'])
  closeBoard()
  close()
  service.offline()
})

test('完整待定首页已包含答复结果时复用在途对账，不重复读取', async () => {
  const f = fixture()
  f.decisions.length = 20
  const service = new PagedManagerBoard(f.host, f.manager.id, () => {})
  await service.refresh()
  await service.detail('D-1')
  const before = f.decisions[0]
  assert.ok(before)
  const accepted = { ...before, status: 'answered' as const, revision: before.revision + 1 }
  f.decisions[0] = accepted
  let release = () => {}
  f.gate(
    new Promise<void>((resolve) => {
      release = resolve
    }),
  )
  f.calls.length = 0
  const reading = service.refresh()
  await new Promise((resolve) => setTimeout(resolve, 0))
  service.accepted([accepted])
  release()
  f.gate(null)
  await reading
  assert.equal(f.calls.filter((call) => call.method === METHOD.summary).length, 1)
})

test('另一已加载页已经见到更高版本时，迟到答复不能倒退列表或计数', async () => {
  const f = fixture()
  let view: Pick<ManagerBoardTopicView, 'board' | 'paging'> = { board: null }
  const service = new PagedManagerBoard(f.host, f.manager.id, (next) => {
    view = next
  })
  await service.refresh()
  await service.detail('D-1')
  const first = f.decisions[0]
  assert.ok(first)
  f.decisions[0] = { ...first, revision: first.revision + 2 }
  await service.page({ kind: 'decision', status: 'all', order: 'newest' })
  service.accepted([{ ...first, revision: first.revision + 1, status: 'answered' }])
  assert.equal(view.paging?.summary.counts.decision.open, 65)
  assert.equal(view.paging?.pages['decision/all/newest']?.entries[0]?.revision, first.revision + 2)
})

test('删除已读决策后清掉详情缓存，页外草稿读取后可核对当前状态', async () => {
  const f = fixture()
  let view: Pick<ManagerBoardTopicView, 'board' | 'paging'> = { board: null }
  const service = new PagedManagerBoard(f.host, f.manager.id, (next) => {
    view = next
  })
  await service.refresh()
  await service.detail('D-60')
  assert.equal(view.board?.decisions[0]?.id, 'D-60')
  f.decisions.splice(
    f.decisions.findIndex((d) => d.id === 'D-60'),
    1,
  )
  await service.refresh()
  assert.equal(view.board?.decisions.length, 0, '已删除详情不能被旧 revision 拦住')
})

test('重读只补读卡头变了的和最近打开过的详情，不随打开过的卡数线性增长', async () => {
  const f = fixture()
  const service = new PagedManagerBoard(f.host, f.manager.id, () => {})
  await service.refresh()
  for (let i = 1; i <= 20; i++) await service.detail(`D-${i}`)
  await service.history('D-2')
  const third = f.decisions[2]
  const second = f.decisions[1]
  assert.ok(third && second)
  f.decisions[2] = { ...third, revision: third.revision + 1 }
  f.decisions[1] = { ...second, revision: second.revision + 1 }
  f.calls.length = 0
  await service.refresh()
  const read = (method: string) =>
    f.calls
      .filter((call) => call.method === method)
      .map((call) => call.params.id)
      .sort()
  // 卡头变了的 D-2、D-3，加最近打开的六个（D-16…D-20 和刚看过历史的 D-2）
  assert.deepEqual(read(METHOD.detail), ['D-16', 'D-17', 'D-18', 'D-19', 'D-2', 'D-20', 'D-3'])
  assert.deepEqual(read(METHOD.history), ['D-2'])
  f.calls.length = 0
  await service.refresh()
  assert.equal(read(METHOD.detail).includes('D-3'), false, '已对上的卡头不再补读')
})

test('写入在途先画成写完的样子，撤销后原样恢复', async () => {
  const f = fixture()
  let view: Pick<ManagerBoardTopicView, 'board' | 'paging'> = { board: null }
  const service = new PagedManagerBoard(f.host, f.manager.id, (next) => {
    view = next
  })
  await service.refresh()
  await service.detail('D-1')
  const undo = service.expect([
    {
      id: 'D-1',
      kind: 'decision',
      status: 'answered',
      object: (current) => ({ ...(current as ManagerDecision), status: 'answered' }),
    },
  ])
  assert.equal(view.board?.decisions[0]?.status, 'answered')
  assert.equal(view.paging?.summary.counts.decision.open, 64)
  assert.equal(view.paging?.summary.counts.decision.answered, 1)
  const head = view.paging?.pages['decision/open/newest']?.entries.find((one) => one.id === 'D-1')
  assert.equal(head?.status, 'answered', '在途时留在原列表里只换状态')
  undo()
  assert.equal(view.board?.decisions[0]?.status, 'open')
  assert.equal(view.paging?.summary.counts.decision.open, 65)
  assert.equal(view.paging?.summary.counts.decision.answered, 0)
})

function boardOf(f: ReturnType<typeof fixture>) {
  let view: ManagerBoardTopicView | null = null
  const service = createManagers(f.host)
  const sink = {
    snapshot(next: ManagerBoardTopicView) {
      view = next
    },
    delta(operations: any[]) {
      for (const operation of operations)
        if (operation.op === 'managerBoard.set') view = operation.view
    },
    error() {},
  }
  const close = service.openBoard(f.manager.id, sink as never)
  return {
    service,
    view: () => view as ManagerBoardTopicView | null,
    close() {
      close()
      service.offline()
    },
  }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

test('答复在途时决策立刻显示已答复，回包后落下设备的结果', async () => {
  const f = fixture()
  let reply = (_value: unknown) => {}
  f.extra['litch/manager/feedback/submit'] = () =>
    new Promise((resolve) => {
      reply = resolve
    })
  const board = boardOf(f)
  board.service.resync()
  await settle()
  await board.service.detail(f.manager.id, 'D-1')
  const first = f.decisions[0]
  assert.ok(first)
  const submitting = board.service.feedback({
    managerId: f.manager.id,
    answers: [{ decisionId: 'D-1', revision: first.revision, optionId: null, text: '好' }],
    questions: [],
  })
  const during = board.view()?.board?.decisions.find((one) => one.id === 'D-1')
  assert.equal(during?.status, 'answered')
  assert.equal(during?.answer?.text, '好')
  assert.equal(board.view()?.paging?.summary.counts.decision.open, 64)
  const accepted = {
    ...first,
    status: 'answered' as const,
    revision: first.revision + 1,
    answer: { optionId: null, text: '好', by: 'user' as const, at: first.createdAt },
  }
  f.decisions[0] = accepted
  reply({
    accepted: [accepted],
    rejected: [],
    acceptedRequests: [],
    rejectedRequests: [],
    acceptedQuestions: [],
    rejectedQuestions: [],
    delivery: 'queued',
  })
  await submitting
  const after = board.view()?.board?.decisions.find((one) => one.id === 'D-1')
  assert.equal(after?.status, 'answered')
  assert.equal(after?.revision, accepted.revision)
  assert.equal(board.view()?.paging?.summary.counts.decision.open, 64)
  board.close()
})

test('答复失败或被拒时撤回到写入前的样子', async () => {
  const f = fixture()
  let fail = (_error: unknown) => {}
  f.extra['litch/manager/feedback/submit'] = () =>
    new Promise((_resolve, reject) => {
      fail = reject
    })
  const board = boardOf(f)
  board.service.resync()
  await settle()
  await board.service.detail(f.manager.id, 'D-1')
  const first = f.decisions[0]
  assert.ok(first)
  const submitting = board.service.feedback({
    managerId: f.manager.id,
    answers: [{ decisionId: 'D-1', revision: first.revision, optionId: null, text: '好' }],
    questions: [],
  })
  assert.equal(board.view()?.board?.decisions.find((one) => one.id === 'D-1')?.status, 'answered')
  fail(new Error('设备拒绝'))
  await assert.rejects(submitting)
  assert.equal(board.view()?.board?.decisions.find((one) => one.id === 'D-1')?.status, 'open')
  assert.equal(board.view()?.paging?.summary.counts.decision.open, 65)
  // 被拒：回包里没有这一项，同样撤回
  f.extra['litch/manager/feedback/submit'] = async () => ({
    accepted: [],
    rejected: [
      { decisionId: 'D-1', code: 'decisionConflict', message: '版本已变', decision: null },
    ],
    acceptedRequests: [],
    rejectedRequests: [],
    acceptedQuestions: [],
    rejectedQuestions: [],
    delivery: 'none',
  })
  await board.service.feedback({
    managerId: f.manager.id,
    answers: [{ decisionId: 'D-1', revision: first.revision, optionId: null, text: '好' }],
    questions: [],
  })
  assert.equal(board.view()?.board?.decisions.find((one) => one.id === 'D-1')?.status, 'open')
  board.close()
})

test('忽略在途时立刻显示已忽略，失败时恢复待定', async () => {
  const f = fixture()
  let fail = (_error: unknown) => {}
  f.extra['litch/manager/decision/ignore'] = () =>
    new Promise((_resolve, reject) => {
      fail = reject
    })
  const board = boardOf(f)
  board.service.resync()
  await settle()
  await board.service.detail(f.manager.id, 'D-1')
  const first = f.decisions[0]
  assert.ok(first)
  const ignoring = board.service.ignore({
    managerId: f.manager.id,
    decisionId: 'D-1',
    revision: first.revision,
  })
  assert.equal(board.view()?.board?.decisions.find((one) => one.id === 'D-1')?.status, 'ignored')
  fail(new Error('断开'))
  await assert.rejects(ignoring)
  assert.equal(board.view()?.board?.decisions.find((one) => one.id === 'D-1')?.status, 'open')
  board.close()
})

test('旁问在途先显示为等回答的一条，回包落下设备的讨论；失败撤回', async () => {
  const f = fixture()
  let answer = (_value: unknown) => {}
  let fail = (_error: unknown) => {}
  f.extra['litch/manager/question/ask'] = () =>
    new Promise((resolve, reject) => {
      answer = resolve
      fail = reject
    })
  const board = boardOf(f)
  board.service.resync()
  await settle()
  await board.service.detail(f.manager.id, 'D-1')
  const first = f.decisions[0]
  assert.ok(first)
  const messages = () =>
    board.view()?.board?.decisions.find((one) => one.id === 'D-1')?.discussion?.messages ?? []
  const asking = board.service.ask({
    managerId: f.manager.id,
    decisionId: 'D-1',
    revision: first.revision,
    question: ' 为什么？ ',
  })
  assert.deepEqual(
    messages().map((one) => [one.question, one.status]),
    [['为什么？', 'running']],
  )
  const saved = {
    messages: [
      { id: 'q-1', question: '为什么？', answer: null, status: 'running', refreshed: false, at: 1 },
    ],
    light: true,
    summary: null,
    forwarded: 0,
  }
  f.decisions[0] = { ...first, discussion: saved as NonNullable<ManagerDecision['discussion']> }
  answer({ discussion: saved })
  await asking
  assert.deepEqual(
    messages().map((one) => one.id),
    ['q-1'],
  )
  const again = board.service.ask({
    managerId: f.manager.id,
    decisionId: 'D-1',
    revision: first.revision,
    question: '再问',
  })
  assert.equal(messages().length, 2)
  fail(new Error('断开'))
  await assert.rejects(again)
  assert.deepEqual(
    messages().map((one) => one.id),
    ['q-1'],
  )
  board.close()
})

test('转交讨论在途先显示为已转交，失败撤回', async () => {
  const f = fixture()
  const first = f.decisions[0]
  assert.ok(first)
  f.decisions[0] = {
    ...first,
    discussion: {
      messages: [
        { id: 'q-1', question: '问', answer: '答', status: 'completed', refreshed: false, at: 1 },
      ],
      light: true,
      summary: null,
      forwarded: 0,
    },
  }
  let fail = (_error: unknown) => {}
  f.extra['litch/manager/question/forward'] = () =>
    new Promise((_resolve, reject) => {
      fail = reject
    })
  const board = boardOf(f)
  board.service.resync()
  await settle()
  await board.service.detail(f.manager.id, 'D-1')
  const forwarded = () =>
    board.view()?.board?.decisions.find((one) => one.id === 'D-1')?.discussion?.forwarded
  const forwarding = board.service.forward({ managerId: f.manager.id, decisionId: 'D-1' })
  assert.equal(forwarded(), 1)
  fail(new Error('断开'))
  await assert.rejects(forwarding)
  assert.equal(forwarded(), 0)
  board.close()
})

test('建议开始、忽略做成后卡头先换状态，留到之后开始的那次重读再撤', async () => {
  const f = fixture()
  let view: Pick<ManagerBoardTopicView, 'board' | 'paging'> = { board: null }
  const service = new PagedManagerBoard(f.host, f.manager.id, (next) => {
    view = next
  })
  await service.refresh()
  const undo = service.expect([{ id: 'D-1', kind: 'decision', status: 'withdrawn' }])
  const head = () =>
    view.paging?.pages['decision/open/newest']?.entries.find((one) => one.id === 'D-1')?.status
  assert.equal(head(), 'withdrawn')
  undo(true)
  assert.equal(head(), 'withdrawn', '确认后不立刻撤')
  await service.refresh()
  assert.equal(head(), 'open', '确认之后开始的重读落下后撤掉')
})

test('看板关掉再打开：先给上次读到的页（含别的页签），后台重读；写入在途的样子不被冲掉', async () => {
  const f = fixture()
  let reply = (_value: unknown) => {}
  f.extra['litch/manager/feedback/submit'] = () =>
    new Promise((resolve) => {
      reply = resolve
    })
  const service = createManagers(f.host)
  const views: (ManagerBoardTopicView | null)[] = []
  const sink = () => ({
    snapshot(next: ManagerBoardTopicView) {
      views.push(next)
    },
    delta(operations: any[]) {
      for (const operation of operations)
        if (operation.op === 'managerBoard.set') views.push(operation.view)
    },
    error() {},
  })
  const close = service.openBoard(f.manager.id, sink() as never)
  await settle()
  await service.page(f.manager.id, { kind: 'decision', status: 'all', order: 'newest' })
  const first = f.decisions[0]!
  const submitting = service.feedback({
    managerId: f.manager.id,
    answers: [{ decisionId: 'D-1', revision: first.revision, optionId: null, text: '好' }],
    questions: [],
  })
  close()
  views.length = 0
  f.calls.length = 0
  const reopen = service.openBoard(f.manager.id, sink() as never)
  const shown = views[0]
  assert.ok(shown?.paging, '重新打开的第一帧就有内容')
  assert.ok(
    shown.paging.pages[managerPageKey({ kind: 'decision', status: 'all', order: 'newest' })],
  )
  assert.equal(
    shown.paging.pages[
      managerPageKey({ kind: 'decision', status: 'open', order: 'newest' })
    ]?.entries.find((head) => head.id === 'D-1')?.status,
    'answered',
    '在途写入照样画成写完',
  )
  await settle()
  assert.ok(
    f.calls.some((call) => call.method === METHOD.summary),
    '打开后在后台重读',
  )
  const latest = views.at(-1)!
  assert.equal(
    latest.paging?.pages[
      managerPageKey({ kind: 'decision', status: 'open', order: 'newest' })
    ]?.entries.find((head) => head.id === 'D-1')?.status,
    'answered',
    '重读回来也不倒回写入前',
  )
  reply({
    accepted: [],
    rejected: [],
    acceptedRequests: [],
    rejectedRequests: [],
    acceptedQuestions: [],
    rejectedQuestions: [],
    delivery: 'queued',
  })
  await submitting.catch(() => {})
  reopen()
  service.offline()
})

test('没人在看的看板留最近几个，多了按最久没看的先扔', async () => {
  const f = fixture()
  const service = createManagers(f.host)
  const sink = (seen: ManagerBoardTopicView[]) =>
    ({
      snapshot(next: ManagerBoardTopicView) {
        seen.push(next)
      },
      delta() {},
      error() {},
    }) as never
  const ids = Array.from({ length: IDLE_BOARDS + 1 }, (_, i) => `m${i}`)
  for (const id of ids) {
    const close = service.openBoard(id, sink([]))
    await settle()
    close()
  }
  const oldest: ManagerBoardTopicView[] = []
  service.openBoard(ids[0]!, sink(oldest))()
  assert.equal(oldest[0]?.board, null, '最早的已扔掉，重新读')
  const newest: ManagerBoardTopicView[] = []
  service.openBoard(ids.at(-1)!, sink(newest))()
  assert.ok(newest[0]?.board, '最近的还在')
  service.offline()
})
