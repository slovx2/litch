import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  MACHINE_APPROVAL_METHOD as M,
  MACHINE_APPROVAL_DEFERRED_READ_BYTES,
  MACHINE_APPROVAL_MAX_TEXT,
  MACHINE_APPROVALS,
  type MachineApprovalCard,
  MACHINE_APPROVAL_NOTIFICATION as N,
  showsMachineApproval,
} from '../../protocol/src/machine-approvals.mjs'
import { parseBackgroundCompletion } from '../../protocol/src/native-background-wake.mjs'
import type { ClientToolPeer } from '../src/client-tools.mjs'
import { DeviceMachineApprovals } from '../src/machine-approvals.mjs'
import type { Frame } from '../src/wire.mjs'

test('只有选定桌面能提交和开始，后台任务可停止，结果送回原会话', async (t) => {
  const db = new DatabaseSync(':memory:')
  const taskStatus: string[] = []
  const events: string[] = []
  const stops: string[] = []
  let root: string | undefined = 'manager'
  const projections: MachineApprovalCard[][] = []
  const peer = {
    declares: () => true,
    announce: (method: string) => stops.push(method),
  } as unknown as ClientToolPeer & { declares(): boolean; announce(method: string): void }
  const mobile = { ...peer }
  const jobs = new DeviceMachineApprovals({
    db,
    source: (from, thread, call) => from === peer && thread === 'line' && call === 'original',
    allowed: () => true,
    line: () => (root ? { managerThreadId: root, title: '编译工作线' } : undefined),
    announce(method, params) {
      if (method === N.changed) projections.push((params as { cards: MachineApprovalCard[] }).cards)
    },
    task: (thread, task) => {
      assert.equal(thread, 'line')
      taskStatus.push(task.status)
    },
    deliver: async (thread, text, _id, dispatched) => {
      assert.equal(thread, 'line')
      const event = parseBackgroundCompletion(text)?.events[0]
      assert.equal(event?.originalTurnId, 'turn')
      events.push(event?.output ?? '')
      dispatched()
      return true
    },
    log: () => {},
  })
  t.after(() => {
    jobs.shutdown()
    db.close()
  })
  const key = { id: randomUUID(), threadId: 'line' }
  const draft = {
    ...key,
    callId: 'original',
    turnId: 'turn',
    action: 'exec',
    target: 'pwd',
    cwd: '/work',
    desktop: 'Mac',
    expiresAt: Date.now() + 120_000,
  }
  assert.throws(() => jobs.call(mobile, true, M.open, draft), /unauthorized/)
  jobs.call(peer, true, M.open, {
    ...draft,
    line: { managerThreadId: 'forged', title: '伪造标题' },
  })
  const list = () => (jobs.call(mobile, true, M.list, {}) as { cards: MachineApprovalCard[] }).cards
  const [card] = list()
  assert.ok(card)
  assert.deepEqual(card.line, { managerThreadId: 'manager', title: '编译工作线' })
  assert.deepEqual(projections.at(-1), [card])
  assert.equal(showsMachineApproval(card, 'line'), true)
  assert.equal(showsMachineApproval(card, 'manager'), true)
  assert.equal(showsMachineApproval(card, 'forged'), false)
  assert.throws(() => jobs.call(peer, true, M.start, { ...key, threadId: 'manager' }), /no longer/)
  root = undefined
  jobs.lineageChanged()
  assert.equal(projections.at(-1)?.[0]?.line, undefined)
  root = 'other-manager'
  jobs.lineageChanged()
  assert.equal(list()[0]?.line, undefined, '既有卡不会发给别的经理')
  assert.deepEqual(taskStatus, [])
  assert.throws(() => jobs.call(mobile, true, M.start, key), /selected desktop/)
  assert.throws(() => jobs.call(mobile, false, M.list, {}), /administrator/)
  assert.throws(() => jobs.call(mobile, true, 'litch/machineApproval/answer', key))
  jobs.call(peer, true, M.start, key)
  assert.deepEqual(jobs.call(mobile, true, M.list, {}), { cards: [] })
  assert.throws(() => jobs.call(peer, true, M.start, key), /no longer/)
  jobs.call(mobile, true, M.stop, key)
  jobs.call(mobile, true, M.stop, key)
  assert.deepEqual(stops, [N.stop])
  jobs.call(peer, true, M.finish, { ...key, outcome: 'stopped', text: 'partial output' })
  assert.deepEqual(taskStatus, ['running', 'stopped'])
  for (let i = 0; i < 30 && !events.length; i++) await delay(10)
  assert.deepEqual(events, ['partial output'])
  assert.throws(() => jobs.call(peer, true, M.start, key), /no longer/)
  const expiring = { ...draft, id: randomUUID(), expiresAt: Date.now() + 30 }
  jobs.call(peer, true, M.open, expiring)
  for (let i = 0; i < 30 && events.length === 1; i++) await delay(10)
  assert.deepEqual(jobs.call(mobile, true, M.list, {}), { cards: [] })
  assert.match(events[1] ?? '', /expired.*not run/)
  assert.throws(() => jobs.call(peer, true, M.start, expiring), /no longer/)
  assert.deepEqual(taskStatus, ['running', 'stopped'], '到期待批没有建后台任务')
})

test('签名扩展按连接投影，只转给发卡 Mac，设备自身不会批准', async (t) => {
  const db = new DatabaseSync(':memory:')
  const forwarded: Frame[] = []
  const methods: string[] = []
  const executor = {
    ready: true,
    declares: () => true,
    deliverClientTool(_harness: string, frame: Frame, reply: (frame: Frame) => void) {
      forwarded.push(frame)
      reply({ id: frame.id ?? null, result: { accepted: false } })
      return frame.id
    },
  } as unknown as ClientToolPeer & { declares(): boolean; announce(): void }
  const legacy = { declares: (name: string): boolean => name === MACHINE_APPROVALS, announce() {} }
  const signed = { declares: () => true, announce() {} }
  const jobs = new DeviceMachineApprovals({
    db,
    source: (from) => from === executor,
    allowed: () => true,
    announce: (method) => methods.push(method),
    task: () => assert.fail('设备不能代替执行 Mac 开始操作'),
    deliver: async () => true,
    log: () => {},
  })
  t.after(() => {
    jobs.shutdown()
    db.close()
  })
  const review = {
    desktopId: randomUUID(),
    nonce: randomUUID(),
    version: 1,
    details: '{"command":"pwd"}',
    snapshotHash: 'a'.repeat(64),
    payloadHash: 'b'.repeat(64),
  }
  const card = {
    id: randomUUID(),
    threadId: 'line',
    callId: 'call',
    turnId: 'turn',
    desktop: 'Mac',
    action: 'exec',
    target: 'pwd',
    cwd: '/work',
    expiresAt: Date.now() + 60_000,
    review,
  }
  jobs.call(executor, true, M.open, card)
  assert.deepEqual(methods, [N.changed, N.changedSigned, N.changedControls])
  const viewer = (capabilities: typeof legacy) => capabilities as unknown as typeof executor
  const list = (peer: typeof legacy) =>
    jobs.call(viewer(peer), true, M.list, {}) as { cards: Array<{ review?: unknown }> }
  assert.equal(list(legacy).cards[0]?.review, undefined)
  assert.deepEqual(list(signed).cards[0]?.review, review)
  const proof = {
    id: card.id,
    threadId: card.threadId,
    expiresAt: card.expiresAt,
    desktopId: review.desktopId,
    nonce: review.nonce,
    version: review.version,
    payloadHash: review.payloadHash,
    phoneId: 'f83898df0bef57a4',
    decision: 'once',
    signature: 'B'.repeat(86) + '==',
  }
  assert.deepEqual(jobs.call(viewer(legacy), true, M.answer, proof), { accepted: false })
  assert.deepEqual(jobs.call(viewer(signed), true, M.answer, { ...proof, signature: undefined }), {
    accepted: false,
  })
  assert.deepEqual(
    jobs.call(viewer(signed), true, M.answer, { ...proof, expiresAt: Date.now() - 1 }),
    { accepted: false },
  )
  assert.equal(forwarded.length, 0)
  assert.deepEqual(await jobs.call(viewer(signed), true, M.answer, proof), { accepted: false })
  assert.equal(forwarded.length, 1)
  assert.equal(forwarded[0]?.method, M.verify)
  assert.deepEqual(forwarded[0]?.params, proof)
  assert.equal(list(signed).cards.length, 1, '未获 Mac 批准时仍待批')
})

test('设备侧完整投递 64 KB 级异步审批结果不被过早截断，超额与极端转义膨胀仍正确截断并可还原来源', async (t) => {
  const db = new DatabaseSync(':memory:')
  const delivered: string[] = []
  const peer = {
    declares: () => true,
    announce: () => {},
  } as unknown as ClientToolPeer & { declares(): boolean; announce(): void }
  const jobs = new DeviceMachineApprovals({
    db,
    source: (from) => from === peer,
    allowed: () => true,
    announce: () => {},
    task: () => {},
    deliver: async (_thread, text, _id, dispatched) => {
      delivered.push(text)
      dispatched()
      return true
    },
    log: () => {},
  })
  t.after(() => {
    jobs.shutdown()
    db.close()
  })

  const runCase = async (callId: string, text: string) => {
    const key = { id: randomUUID(), threadId: 'line' }
    jobs.call(peer, true, M.open, {
      ...key,
      callId,
      turnId: 'turn',
      action: 'read',
      target: '/Users/dev/doc.md',
      cwd: null,
      desktop: 'Mac',
      expiresAt: Date.now() + 120_000,
    })
    jobs.call(peer, true, M.start, key)
    const before = delivered.length
    jobs.call(peer, true, M.finish, { ...key, outcome: 'completed', text })
    for (let i = 0; i < 40 && delivered.length === before; i++) await delay(10)
    const raw = delivered[before]
    assert.ok(raw, `应收到 ${callId} 投递`)
    const parsed = parseBackgroundCompletion(raw)
    assert.ok(parsed, `${callId} 应能经 parseBackgroundCompletion 完整解析`)
    const userMessage: Record<string, unknown> = {
      type: 'userMessage',
      content: [{ type: 'text', text: raw }],
    }
    assert.equal(jobs.decorate('line', userMessage), true, `${callId} 应能恢复 backgroundTask 来源`)
    assert.equal(userMessage.litchOrigin, 'backgroundTask')
    const event = parsed.events[0]
    assert.ok(event)
    return event
  }

  // 1. 64 KB 文本（含中文、换行、双引号和头部元信息）完整无截断回传
  const head = `/Users/dev/doc.md (${MACHINE_APPROVAL_DEFERRED_READ_BYTES} bytes)\n`
  const body64k =
    '中文"引用"\n'.repeat(2000) + 'x'.repeat(MACHINE_APPROVAL_DEFERRED_READ_BYTES - 26_000)
  const full64k = head + body64k
  assert.ok(Buffer.byteLength(body64k) >= MACHINE_APPROVAL_DEFERRED_READ_BYTES)
  const okEvent = await runCase('c-64k', full64k)
  assert.equal(okEvent.output, full64k)
  assert.equal(okEvent.truncated, false)
  assert.equal(okEvent.outputMayBeTruncated, false)

  // 2. 全量双引号/换行（最大 2 倍 JSON 转义膨胀）达到 MACHINE_APPROVAL_MAX_TEXT 仍完整解析
  const escapedMax = '"\n'.repeat(MACHINE_APPROVAL_MAX_TEXT / 2)
  const escapedEvent = await runCase('c-escaped-max', escapedMax)
  assert.equal(escapedEvent.output, escapedMax)
  assert.equal(escapedEvent.truncated, false)
  assert.equal(escapedEvent.outputMayBeTruncated, false)

  // 3. 超过 MACHINE_APPROVAL_MAX_TEXT 时截断并标记 truncated: true（且不劈开 UTF-16 代理对）
  const over = `${'a'.repeat(MACHINE_APPROVAL_MAX_TEXT - 1)}😀tail`
  const overEvent = await runCase('c-over', over)
  assert.equal(overEvent.output.length, MACHINE_APPROVAL_MAX_TEXT - 1)
  assert.equal(overEvent.truncated, true)
  assert.equal(overEvent.outputMayBeTruncated, true)
})
