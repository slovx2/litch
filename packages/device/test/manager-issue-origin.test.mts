// issue 来源（origin）：创建与代建、外部入站、用户与经理修改、多选筛选与计数、历史旧行迁移与旧连接投影。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
} from '../../protocol/src/manager.mjs'
import {
  MANAGER_ISSUE_ORIGINS,
  type ManagerIssueHeadV2,
  type ManagerIssueListResult,
  type ManagerIssueOrigin,
  type ManagerIssueTimelinePage,
  MANAGER_ISSUE_V2_METHOD as V2,
} from '../../protocol/src/manager-issue-v2.mjs'
import { MANAGER_ISSUE_METHOD as M, type ManagerIssue } from '../../protocol/src/manager-issues.mjs'
import { ExternalStore } from '../src/external-store.mjs'
import { FeishuIssueThreads } from '../src/feishu/issue-threads.mjs'
import type { StoredMessage } from '../src/feishu/messages.mjs'
import { MANAGER_SCHEMA_VERSION, ManagerStore, openManagerDatabase } from '../src/manager-store.mjs'
import { externalFixture } from './fixtures/external-c.mjs'
import { treeRig, until } from './tree-kit.mjs'

const V2_EXT = [
  'harness',
  'litchManager',
  'litchManagerIssues',
  'litchManagerPaging',
  'litchManagerIssueV2',
  'litchManagerIssueChat',
]

async function setup(extensions = V2_EXT) {
  const env = treeRig()
  const client = env.connect()
  await client.initialize(extensions)
  const { manager, threadId } = await client.call(MANAGER_METHOD.create, {
    cwd: env.stateDir,
    harness: 'pi',
    model: null,
    effort: null,
    name: '来源验收经理',
    scope: '',
    rules: '',
    template: 'blank',
    firstTask: '',
    dispatch: MANAGER_DEFAULT_DISPATCH,
    contact: MANAGER_DEFAULT_CONTACT,
  })
  await until(() => env.pi.running(threadId), '经理启动')
  const managerId = manager.id as string
  let seq = 0
  const tool = async (name: string, args: unknown, namespace = 'litch_manager') => {
    let result: {
      success: boolean
      contentItems: Array<{ type: string; text?: string }>
    }
    if (namespace === 'litch_sessions') {
      const invoked = await env.pi.callTool(threadId, 'litch_sessions', name, args)
      assert.ok(invoked)
      result = invoked.answer.result
    } else {
      result = await env.device.managers.tool({
        harness: 'pi',
        threadId,
        turnId: 'turn-origin',
        callId: `origin-${++seq}`,
        namespace: 'litch_manager',
        tool: name,
        arguments: args,
      })
    }
    const item = result.contentItems[0]
    assert.ok(item?.type === 'inputText' && typeof item.text === 'string')
    return result.success
      ? { ok: true as const, value: JSON.parse(item.text) }
      : { ok: false as const, text: item.text }
  }
  const ok = async (name: string, args: unknown, namespace = 'litch_manager') => {
    const result = await tool(name, args, namespace)
    assert.ok(result.ok, `${namespace}.${name} 失败：${result.ok ? '' : result.text}`)
    return result.value
  }
  const read = (id: string) =>
    client.call(M.read, { managerId, id }) as Promise<{
      issue: ManagerIssue
      contents: { timeline: ManagerIssueTimelinePage }
    }>
  const query = (params: Record<string, unknown>) =>
    client.call(V2.query, {
      managerId,
      scope: 'open',
      order: 'attention',
      ...params,
    }) as Promise<ManagerIssueListResult>
  return { env, client, managerId, threadId, tool, ok, read, query }
}

const feishuMessage = (id: string, chatId = 'oc_chat_1', at = 1_800_000_000): StoredMessage => ({
  seq: 1,
  appId: 'cli_origin',
  messageId: id,
  chatId,
  chatKind: 'group',
  senderId: 'ou_user_1',
  senderIdType: 'open_id',
  senderType: 'user',
  msgType: 'text',
  content: '{}',
  text: '飞书消息',
  mentions: [],
  createTime: at * 1000,
  updateTime: at * 1000,
  state: 'normal',
  source: 'event',
  triage: 'pending',
  pinned: false,
})

const BRIEF_BG =
  'This is a self-contained background for a fresh workline session covering the goal, constraints, and scope in detail.'

test('创建与代建：覆盖用户直接创建、快记、经理自发、代建与各类 newIssue，拒绝非法值', async (t) => {
  const { env, client, managerId, tool, ok, read } = await setup()
  t.after(() => env.close())

  // 1) 用户直接创建与快记
  const userDirect = (await client.call(M.create, {
    managerId,
    title: '用户直接创建',
    body: '说明',
  })) as { issue: ManagerIssue }
  assert.equal(userDirect.issue.author.kind, 'user')
  assert.equal(userDirect.issue.origin, 'user')

  const captured = (await client.call(V2.capture, {
    managerId,
    text: '用户快速记录\n细节',
    from: 'quick',
    idempotencyKey: 'cap-origin-1',
  })) as { head: ManagerIssueHeadV2 }
  assert.equal(captured.head.author, 'user')
  assert.equal(captured.head.origin, 'user')

  // 2) 经理自发创建与经理代建
  const mgrAuto = await ok('issue_create', { title: '经理自发巡检' })
  assert.equal(mgrAuto.issue.author.kind, 'manager')
  assert.equal(mgrAuto.issue.origin, 'manager')

  const mgrProxy = await ok('issue_create', { title: '经理代建需求', origin: 'user' })
  assert.equal(mgrProxy.issue.author.kind, 'manager')
  assert.equal(mgrProxy.issue.origin, 'user')
  const proxyDetail = await read(mgrProxy.issue.id)
  const createdEvent = proxyDetail.contents.timeline.entries.find((e) => e.kind === 'created')
  assert.equal(createdEvent?.kind, 'created')
  if (createdEvent?.kind === 'created') assert.equal(createdEvent.body.origin, 'user')

  // 3) 各类隐式 newIssue：add / report / todo_add / litch_sessions.start (user_asked & propose)
  const addAuto = await ok('add', {
    kind: 'decision',
    decision: {
      title: '决策默认来源',
      background: '背景',
      options: [{ id: 'a', label: 'A', description: '' }],
    },
    newIssue: { title: '决策自建' },
  })
  assert.equal((await read(addAuto.issue)).issue.origin, 'manager')

  const addProxy = await ok('add', {
    kind: 'request',
    request: { title: '请你做代建', description: '说明' },
    revision: 0,
    why: '代建',
    newIssue: { title: '请求代建', origin: 'user' },
  })
  const addProxyDetail = await read(addProxy.issue)
  assert.equal(addProxyDetail.issue.author.kind, 'manager')
  assert.equal(addProxyDetail.issue.origin, 'user')

  const reportProxy = await ok('report', {
    title: '阶段报告',
    body: '内容',
    why: '汇报',
    newIssue: { title: '报告代建', origin: 'user' },
  })
  assert.equal((await read(reportProxy.issue)).issue.origin, 'user')

  const todoProxy = await ok('todo_add', {
    title: '内部待办',
    newIssue: { title: '待办代建', origin: 'user' },
  })
  assert.equal((await read(todoProxy.issue)).issue.origin, 'user')

  const lineProxy = await ok(
    'start',
    {
      initiation: 'user_asked',
      title: '代建工作线',
      background: BRIEF_BG,
      prompt: '执行',
      newIssue: { title: '派线代建', origin: 'user' },
    },
    'litch_sessions',
  )
  const lineDetail = await read(lineProxy.issue)
  assert.equal(lineDetail.issue.author.kind, 'manager')
  assert.equal(lineDetail.issue.origin, 'user')

  const cardProxy = await ok(
    'start',
    {
      initiation: 'propose',
      title: '建议卡代建',
      background: BRIEF_BG,
      prompt: '执行',
      newIssue: { title: '建议卡代建议题', origin: 'user' },
    },
    'litch_sessions',
  )
  assert.equal((await read(cardProxy.issue)).issue.origin, 'user')

  // 4) 非法 origin 一律拒绝
  await assert.rejects(
    client.call(M.create, { managerId, title: '非法', body: '', origin: 'slack' }),
    { message: /origin must be one of/ },
  )
  const badTool = await tool('issue_create', { title: '非法工具', origin: 'bot' })
  assert.equal(badTool.ok, false)
  const badNewIssue = await tool('todo_add', {
    title: '非法隐式',
    newIssue: { title: '非法', origin: 'unknown' },
  })
  assert.equal(badNewIssue.ok, false)
})

test('外部入站：飞书与 GitHub 默认各自分类，支持显式 origin 且外部多来源与回帖义务保持真实', async (t) => {
  const { env, client, managerId, ok, read } = await setup()
  t.after(() => env.close())

  // 飞书线程绑定新建：默认 feishu；显式 origin:'user' 尊重显式值且 sources 仍含 feishu
  const threads = new FeishuIssueThreads(env.device.managers.store)
  const fsAuto = threads.bind(
    managerId,
    feishuMessage('om_1', 'oc_1', 1_800_000_100),
    { newIssue: { title: '飞书自动入站' } },
    1_800_000_100,
    env.device.managers.issueWrites,
  )
  env.device.managers.issueIndex.touch(managerId, [fsAuto.issue])
  assert.equal((await read(fsAuto.issue)).issue.origin, 'feishu')
  assert.deepEqual(env.device.managers.issueIndex.heads(managerId, [fsAuto.issue])[0]?.sources, [
    'feishu',
  ])

  const fsProxy = threads.bind(
    managerId,
    feishuMessage('om_2', 'oc_2', 1_800_000_200),
    { newIssue: { title: '飞书代建', origin: 'user' } },
    1_800_000_200,
    env.device.managers.issueWrites,
  )
  env.device.managers.issueIndex.touch(managerId, [fsProxy.issue])
  assert.equal((await read(fsProxy.issue)).issue.origin, 'user')
  assert.deepEqual(env.device.managers.issueIndex.heads(managerId, [fsProxy.issue])[0]?.sources, [
    'feishu',
  ])

  // 绑定到已有 manager 议题：不篡改原 origin，但 sources 真实加上 feishu
  const existing = await ok('issue_create', { title: '经理自发后绑飞书' })
  threads.bind(
    managerId,
    feishuMessage('om_3', 'oc_3', 1_800_000_300),
    { issue: existing.issue.id },
    1_800_000_300,
    env.device.managers.issueWrites,
  )
  env.device.managers.issueIndex.touch(managerId, [existing.issue.id])
  assert.equal((await read(existing.issue.id)).issue.origin, 'manager')
  assert.deepEqual(
    env.device.managers.issueIndex.heads(managerId, [existing.issue.id])[0]?.sources,
    ['feishu'],
  )

  // GitHub 外部入站（通过 ExternalManagerTools external_accept 真实路径）
  const ext = externalFixture(t)
  const [ev1] = await ext.collect(ext.event('assigned', { target: { assigneeUserId: '200' } }))
  assert.ok(ev1?.intakeId)
  const intake1 = ext.store.intake(ev1.intakeId)
  assert.ok(intake1)
  const accepted1 = (await ext.tools.call(ext.context, 'external_accept', {
    intakeId: intake1.intakeId,
    expectedRevision: intake1.revision,
    idempotencyKey: 'gh-origin-default',
    newIssue: { title: 'GitHub 默认入站' },
  })) as { outcome: string; intake: { issueId: string } }
  assert.equal(accepted1.outcome, 'applied')
  const ghBody1 = ext.manager.issue('m1', accepted1.intake.issueId) as { origin?: string }
  assert.equal(ghBody1.origin, 'github')

  // GitHub 显式 origin:'user'，同时不破坏外部绑定与回帖义务
  const [ev2] = await ext.collect(
    ext.event('assigned', {
      number: 99,
      target: { assigneeUserId: '200' },
    }),
  )
  assert.ok(ev2?.intakeId)
  const intake2 = ext.store.intake(ev2.intakeId)
  assert.ok(intake2)
  const accepted2 = (await ext.tools.call(ext.context, 'external_accept', {
    intakeId: intake2.intakeId,
    expectedRevision: intake2.revision,
    idempotencyKey: 'gh-origin-proxy',
    newIssue: { title: 'GitHub 显式代建', origin: 'user' },
  })) as { outcome: string; intake: { issueId: string } }
  assert.equal(accepted2.outcome, 'applied')
  assert.equal(
    (ext.manager.issue('m1', accepted2.intake.issueId) as { origin?: string }).origin,
    'user',
  )
  assert.equal(ext.store.resultReplies.owed('m1', accepted2.intake.issueId).length, 1)

  // 双外部绑定 + 人工改 origin 后：sources 仍保持 ['github','feishu']，replyOwed 与结束拦截不受影响
  const dual = await ok('issue_create', { title: '双外部关联议题' })
  const extStore = new ExternalStore(env.device.managers.store)
  const subject = {
    provider: 'github' as const,
    repoId: '10',
    kind: 'issue' as const,
    number: '418',
    url: 'https://github.com/org/repo/issues/418',
  }
  extStore.bindRef({
    ...subject,
    managerId,
    issueId: dual.issue.id,
    origin: 'intake',
    createdAt: 1_800_000_400,
  })
  extStore.resultReplies.accepted(managerId, dual.issue.id, 'src-1', subject, 1_800_000_400)
  threads.bind(
    managerId,
    feishuMessage('om_4', 'oc_4', 1_800_000_450),
    { issue: dual.issue.id },
    1_800_000_450,
    env.device.managers.issueWrites,
  )
  env.device.managers.issueIndex.touch(managerId, [dual.issue.id])
  const beforeDual = await read(dual.issue.id)
  const updatedDual = (await client.call(M.update, {
    managerId,
    id: dual.issue.id,
    revision: beforeDual.issue.revision,
    patch: { origin: 'user' },
    why: '人工归类',
  })) as { issue: ManagerIssue }
  assert.equal(updatedDual.issue.origin, 'user')
  const dualHead = env.device.managers.issueIndex.heads(managerId, [dual.issue.id])[0]
  assert.deepEqual(dualHead?.sources, ['github', 'feishu'])
  assert.equal(dualHead?.replyOwed, true)
  await assert.rejects(
    client.call(V2.close, {
      managerId,
      id: dual.issue.id,
      outcome: 'done',
      reason: '尝试直接结束',
    }),
    { message: /without a result reply/ },
  )
})

test('用户和经理修改来源：冲突保护、时间线、广播、不改作者/参与/状态（含已结束 issue）', async (t) => {
  const { env, client, managerId, tool, ok, read } = await setup()
  t.after(() => env.close())

  // 造一条未参与的外部 GitHub 议题，确认用户改来源不改 userInvolved、author、sources 且不唤醒经理
  const created = await ok('issue_create', { title: '待改来源议题', summary: '初始现状' })
  const extStore = new ExternalStore(env.device.managers.store)
  extStore.bindRef({
    provider: 'github',
    repoId: '20',
    kind: 'issue',
    number: '77',
    url: 'https://github.com/org/repo/issues/77',
    managerId,
    issueId: created.issue.id,
    origin: 'intake',
    createdAt: 1_800_000_500,
  })
  env.device.managers.issueIndex.touch(managerId, [created.issue.id])
  const before = await read(created.issue.id)
  assert.equal(
    env.device.managers.issueIndex.heads(managerId, [created.issue.id])[0]?.userInvolved,
    false,
  )

  // 非法值与版本冲突都拒绝，且不改库不升版本
  await assert.rejects(
    client.call(M.update, {
      managerId,
      id: created.issue.id,
      revision: before.issue.revision,
      patch: { origin: 'invalid' },
      why: '非法',
    }),
    { message: /origin must be one of/ },
  )
  await assert.rejects(
    client.call(M.update, {
      managerId,
      id: created.issue.id,
      revision: before.issue.revision + 99,
      patch: { origin: 'user' },
      why: '旧版本',
    }),
    { message: /The issue changed/ },
  )
  assert.equal((await read(created.issue.id)).issue.revision, before.issue.revision)

  // 特殊对象 D-n 拒绝修改 origin
  const added = await ok('add', {
    kind: 'decision',
    decision: {
      title: '特殊条目',
      background: '背景',
      options: [{ id: 'a', label: 'A', description: '' }],
    },
    issue: created.issue.id,
  })
  await assert.rejects(
    client.call(M.update, {
      managerId,
      id: added.id,
      revision: 1,
      patch: { origin: 'user' },
      why: '不支持',
    }),
    { message: /special issue quick actions/ },
  )

  // 监听广播通知与投递队列；先刷新一次现状以单独验证修改 origin 不会使现状过时
  const refreshed = await ok('issue_update', {
    id: created.issue.id,
    revision: before.issue.revision,
    patch: { summary: '改来源前最新现状' },
    why: '刷新现状',
  })
  assert.equal(refreshed.issue.summary?.stale, false)

  const deliveriesBefore = Number(
    env.device.managers.store.db
      .prepare('SELECT count(*) AS n FROM deliveries WHERE manager_id=?')
      .get(managerId)?.n ?? 0,
  )
  client.notifications.length = 0

  const userEdited = (await client.call(M.update, {
    managerId,
    id: created.issue.id,
    revision: refreshed.issue.revision,
    patch: { origin: 'user' },
    why: '用户改来源',
  })) as { issue: ManagerIssue }
  assert.equal(userEdited.issue.origin, 'user')
  assert.equal(userEdited.issue.author.kind, 'manager')
  assert.equal(userEdited.issue.summary?.stale, false)

  // 不增加经理投递，不伪造 userInvolved，保留真实外部 sources
  const deliveriesAfter = Number(
    env.device.managers.store.db
      .prepare('SELECT count(*) AS n FROM deliveries WHERE manager_id=?')
      .get(managerId)?.n ?? 0,
  )
  assert.equal(deliveriesAfter, deliveriesBefore)
  const headAfterUser = env.device.managers.issueIndex.heads(managerId, [created.issue.id])[0]
  assert.equal(headAfterUser?.origin, 'user')
  assert.equal(headAfterUser?.userInvolved, false)
  assert.deepEqual(headAfterUser?.sources, ['github'])

  // 广播带最新 origin 的 head
  await until(
    () =>
      client.notifications.some(
        (n) =>
          n.method === 'litch/manager/issue/changed' &&
          (n.params as Record<string, unknown>)?.issueId === created.issue.id &&
          ((n.params as Record<string, unknown>)?.head as ManagerIssueHeadV2 | undefined)
            ?.origin === 'user',
      ),
    '广播带最新 origin 的 issue/changed',
  )

  // 时间线含 edited(fields=['origin'], origin={from:'manager',to:'user'})
  const afterUserDetail = await read(created.issue.id)
  const editEvent1 = afterUserDetail.contents.timeline.entries.find((e) => e.kind === 'edited')
  assert.ok(editEvent1 && editEvent1.kind === 'edited')
  assert.deepEqual(editEvent1.body, {
    fields: ['origin'],
    origin: { from: 'manager', to: 'user' },
  })
  assert.equal(editEvent1.actor.kind, 'user')

  // 同值修改不产生重复 edited 事件
  const editCountBeforeSame = afterUserDetail.contents.timeline.entries.filter(
    (e) => e.kind === 'edited',
  ).length
  const sameEdit = (await client.call(M.update, {
    managerId,
    id: created.issue.id,
    revision: userEdited.issue.revision,
    patch: { origin: 'user' },
    why: '重复同值',
  })) as { issue: ManagerIssue }
  const afterSameDetail = await read(created.issue.id)
  assert.equal(
    afterSameDetail.contents.timeline.entries.filter((e) => e.kind === 'edited').length,
    editCountBeforeSame,
  )

  // 经理通过 issue_update 修改标题+来源
  const mgrUpdated = await ok('issue_update', {
    id: created.issue.id,
    revision: sameEdit.issue.revision,
    patch: { title: '经理改标题和来源', origin: 'other' },
    why: '归类纠偏',
  })
  assert.equal(mgrUpdated.issue.origin, 'other')
  const afterMgrDetail = await read(created.issue.id)
  const mgrEditEvent = afterMgrDetail.contents.timeline.entries[0]
  assert.ok(mgrEditEvent && mgrEditEvent.kind === 'edited')
  assert.equal(mgrEditEvent.actor.kind, 'manager')
  assert.deepEqual(mgrEditEvent.body, {
    fields: ['title', 'origin'],
    origin: { from: 'user', to: 'other' },
  })

  // 已结束 issue：先撤回未答决策再结束，用户和经理都能改 origin 且不改变结束状态/outcome/ended.at
  await ok('close', { kind: 'decision', id: added.id, status: 'withdrawn', reason: '测试结束' })
  await client.call(V2.close, {
    managerId,
    id: created.issue.id,
    outcome: 'done',
    reason: '已完成',
  })
  const closedBefore = await read(created.issue.id)
  assert.equal(closedBefore.issue.state, 'ended')
  assert.equal(closedBefore.issue.outcome, 'done')
  const endedAt = closedBefore.issue.ended?.at
  assert.ok(typeof endedAt === 'number')

  const closedUserEdit = (await client.call(M.update, {
    managerId,
    id: created.issue.id,
    revision: closedBefore.issue.revision,
    patch: { origin: 'feishu' },
    why: '已结束仍可修正来源',
  })) as { issue: ManagerIssue }
  assert.equal(closedUserEdit.issue.origin, 'feishu')
  assert.equal(closedUserEdit.issue.state, 'ended')
  assert.equal(closedUserEdit.issue.outcome, 'done')
  assert.equal(closedUserEdit.issue.ended?.at, endedAt)
  // 没有绑定飞书线程，改成 feishu 不会伪造外部 sources
  assert.deepEqual(
    env.device.managers.issueIndex.heads(managerId, [created.issue.id])[0]?.sources,
    ['github'],
  )

  const closedMgrEdit = await ok('issue_update', {
    id: created.issue.id,
    revision: closedUserEdit.issue.revision,
    patch: { origin: 'github' },
    why: '经理修正已结束来源',
  })
  assert.equal(closedMgrEdit.issue.origin, 'github')
  assert.equal(closedMgrEdit.issue.state, 'ended')
  assert.equal(closedMgrEdit.issue.outcome, 'done')
  assert.equal(closedMgrEdit.issue.ended?.at, endedAt)
  assert.equal(
    (
      await tool('issue_update', {
        id: created.issue.id,
        revision: closedMgrEdit.issue.revision,
        patch: { origin: 'bad' },
        why: '非法',
      })
    ).ok,
    false,
  )
})

test('多选 OR 筛选、规范化、counts.byOrigin 与分页游标一致', async (t) => {
  const { env, client, managerId, ok, query } = await setup()
  t.after(() => env.close())

  // 造齐 5 类未结束 + 1 条未参与外部 GitHub + 1 条已结束
  const iFeishu = await ok('issue_create', { title: 'KW 飞书未结束', origin: 'feishu' })
  const iGithub = await ok('issue_create', { title: 'KW GitHub 未参与外部', origin: 'github' })
  const extStore = new ExternalStore(env.device.managers.store)
  extStore.bindRef({
    provider: 'github',
    repoId: '30',
    kind: 'issue',
    number: '301',
    url: 'https://github.com/org/repo/issues/301',
    managerId,
    issueId: iGithub.issue.id,
    origin: 'intake',
    createdAt: 1_800_001_000,
  })
  env.device.managers.issueIndex.touch(managerId, [iGithub.issue.id])
  const iUser = await ok('issue_create', { title: 'KW 代建用户', origin: 'user' })
  await ok('issue_create', { title: '经理自主' })
  const iOther = await ok('issue_create', { title: 'KW 历史其他', origin: 'other' })
  const iEnded = await ok('issue_create', { title: 'KW 已结束其他', origin: 'other' })
  await client.call(V2.close, {
    managerId,
    id: iEnded.issue.id,
    outcome: 'done',
    reason: '完结',
  })
  // 让 iUser 进入 waiting，方便验证 counts.byOrigin 不随 states 变化
  await ok('add', {
    kind: 'decision',
    decision: {
      title: '等用户决策',
      background: 'b',
      options: [{ id: 'a', label: 'A', description: '' }],
    },
    issue: iUser.issue.id,
  })

  const expectedOpenByOrigin: Record<ManagerIssueOrigin, number> = {
    feishu: 1,
    github: 1,
    user: 1,
    manager: 1,
    other: 1,
  }

  // 全选 5 类、空数组、省略均视为不限
  const allDefault = await query({})
  const allEmpty = await query({ origins: [] })
  const allFive = await query({ origins: [...MANAGER_ISSUE_ORIGINS] })
  assert.equal(allDefault.total, 5)
  assert.equal(allEmpty.total, 5)
  assert.equal(allFive.total, 5)
  assert.deepEqual(allDefault.counts.byOrigin, expectedOpenByOrigin)
  assert.deepEqual(allEmpty.counts.byOrigin, expectedOpenByOrigin)
  assert.deepEqual(allFive.counts.byOrigin, expectedOpenByOrigin)

  // 多选 OR + 乱序去重 + origins 生效时不拆外部组（传 audience:'mine' 仍命中未参与 GitHub）
  const multi = await query({ origins: ['github', 'feishu', 'github'], audience: 'mine' })
  assert.deepEqual(
    multi.entries.map((e) => e.id).sort(),
    [iFeishu.issue.id, iGithub.issue.id].sort(),
  )
  assert.equal(multi.total, 2)
  // counts.byOrigin 不随 origins / audience 变化，含外部，不含 ended
  assert.deepEqual(multi.counts.byOrigin, expectedOpenByOrigin)

  // states 过滤不影响 counts.byOrigin
  const waitingOnly = await query({ states: ['waiting'] })
  assert.equal(waitingOnly.total, 1)
  assert.deepEqual(waitingOnly.counts.byOrigin, expectedOpenByOrigin)

  // text 搜索影响 counts.byOrigin（iManager 不含 KW）
  const textFiltered = await query({ text: 'KW', origins: ['feishu'] })
  assert.equal(textFiltered.total, 1)
  assert.deepEqual(textFiltered.counts.byOrigin, {
    feishu: 1,
    github: 1,
    user: 1,
    manager: 0,
    other: 1,
  })

  // 已结束分组同样可按 origins 筛选
  const endedOther = await query({ scope: 'ended', origins: ['other'] })
  assert.deepEqual(
    endedOther.entries.map((e) => e.id),
    [iEnded.issue.id],
  )
  assert.equal(endedOther.total, 1)
  assert.deepEqual(endedOther.counts.byOrigin, expectedOpenByOrigin)

  // 分页遍历与游标指纹：等价乱序 origins 复用游标成功，变更 origins 拒绝
  const p1 = await query({ origins: ['other', 'user', 'feishu'], limit: 2, order: 'newest' })
  assert.equal(p1.total, 3)
  assert.equal(p1.entries.length, 2)
  assert.ok(p1.nextCursor)
  assert.deepEqual(p1.counts.byOrigin, expectedOpenByOrigin)
  const p2 = await query({
    origins: ['feishu', 'user', 'other', 'user'],
    limit: 2,
    order: 'newest',
    cursor: p1.nextCursor,
  })
  assert.equal(p2.entries.length, 1)
  assert.equal(p2.nextCursor, null)
  assert.deepEqual(
    [...p1.entries, ...p2.entries].map((e) => e.id).sort(),
    [iFeishu.issue.id, iUser.issue.id, iOther.issue.id].sort(),
  )
  await assert.rejects(
    query({ origins: ['feishu', 'user'], limit: 2, order: 'newest', cursor: p1.nextCursor }),
    { message: /cursor does not match/ },
  )

  // 拒绝非法 origins
  for (const bad of [['slack'], [''], [123], 'user']) {
    await assert.rejects(query({ origins: bad }), { message: /Invalid origins/ })
  }
})

test('历史无 origin 旧行迁移、筛选、人工修改优先与持久化恢复一致', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'litch-origin-migrate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'manager.sqlite')

  // 1) 先用最新版本建库，再降回迁移前（去掉 issue_state.origin 列与索引，user_version - 1）模拟线上升级前库
  const initDb = openManagerDatabase(dir)
  initDb.close()
  const pre = new DatabaseSync(dbPath)
  pre.exec(`
    DROP INDEX IF EXISTS issue_state_origin;
    CREATE TABLE issue_state_old(
      manager_id TEXT NOT NULL, issue_id TEXT NOT NULL, num INTEGER NOT NULL,
      base TEXT NOT NULL, why TEXT, since INTEGER, rank INTEGER,
      last_activity INTEGER NOT NULL, created_at INTEGER NOT NULL, ended_at INTEGER, outcome TEXT,
      needs_owned INTEGER NOT NULL, needs_related INTEGER NOT NULL,
      sources TEXT NOT NULL, untriaged INTEGER NOT NULL, summary_stale INTEGER NOT NULL,
      latest_seq INTEGER, search_text TEXT NOT NULL, head TEXT NOT NULL,
      user_involved INTEGER NOT NULL DEFAULT 0, user_involved_at INTEGER,
      PRIMARY KEY(manager_id, issue_id)
    );
    DROP TABLE issue_state;
    ALTER TABLE issue_state_old RENAME TO issue_state;
    PRAGMA user_version=${MANAGER_SCHEMA_VERSION - 1};
  `)
  const mId = 'mgr-legacy'
  pre
    .prepare('INSERT INTO managers VALUES(?,?,?)')
    .run(
      mId,
      'thread-legacy',
      JSON.stringify({ id: mId, threadId: 'thread-legacy', status: 'active', updatedAt: 100 }),
    )
  const seed = (
    id: string,
    num: number,
    author: 'user' | 'manager',
    opts: { capture?: boolean; ended?: boolean; sources?: string } = {},
  ) => {
    const body: Record<string, unknown> = {
      id,
      kind: 'ordinary',
      title: `历史 ${id}`,
      body: '',
      author: { kind: author },
      revision: 1,
      createdAt: 100 + num,
      updatedAt: 100 + num,
      followUp: { state: 'on', changedAt: 100 + num, changedBy: author },
      discussion: { comments: [], questions: [], summary: null },
      relations: [],
      timeline: [],
      quick: {},
      unread: false,
      ...(opts.capture
        ? { capture: { raw: `历史 ${id}`, from: 'quick', at: 100 + num, triagedAt: 110 + num } }
        : {}),
      ...(opts.ended
        ? { outcome: 'done', endedAt: 200 + num, endedBy: 'manager', endReason: null }
        : {}),
    }
    const head = {
      title: body.title,
      author,
      revision: 1,
      createdAt: 100 + num,
      summary: null,
      latest: null,
      legacyLatest: null,
      needs: { count: 0, related: 0 },
      lines: { running: 0, failed: 0, total: 0 },
      todos: { open: 0, total: 0 },
      sources: opts.sources ? opts.sources.split(',') : [],
      replyOwed: false,
      ...(opts.ended
        ? { outcome: 'done', ended: { at: 200 + num, by: 'manager', reason: null } }
        : {}),
    }
    pre.prepare('INSERT INTO issues VALUES(?,?,?)').run(mId, id, JSON.stringify(body))
    pre
      .prepare(`INSERT INTO issue_state VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        mId,
        id,
        num,
        opts.ended ? 'ended' : 'active',
        opts.ended ? 'done' : 'recent',
        100 + num,
        opts.ended ? null : 2,
        100 + num,
        100 + num,
        opts.ended ? 200 + num : null,
        opts.ended ? 'done' : null,
        0,
        0,
        opts.sources ?? '',
        0,
        0,
        null,
        id.toLowerCase(),
        JSON.stringify(head),
        author === 'user' ? 1 : 0,
        author === 'user' ? 100 + num : null,
      )
  }
  seed('X-1', 1, 'user')
  seed('X-2', 2, 'user', { capture: true })
  seed('X-3', 3, 'manager', { sources: 'github' })
  seed('X-4', 4, 'manager', { sources: 'feishu' })
  seed('X-5', 5, 'manager', { sources: 'github,feishu' })
  seed('X-6', 6, 'manager')
  seed('X-7', 7, 'manager', { ended: true })
  pre
    .prepare(
      'INSERT INTO external_refs(provider,repo_id,number,manager_id,issue_id,body) VALUES(?,?,?,?,?,?)',
    )
    .run(
      'github',
      'r1',
      '1',
      mId,
      'X-3',
      JSON.stringify({ createdAt: 150, url: 'https://github.com/o/r/issues/1' }),
    )
  pre
    .prepare('INSERT INTO feishu_issue_threads VALUES(?,?,?,?,?,?,?,?)')
    .run(mId, 'X-4', 'app1', 'oc1', 'th4', null, 160, 'om4')
  // X-5 双平台：飞书(140)早于 GitHub(180)
  pre
    .prepare(
      'INSERT INTO external_refs(provider,repo_id,number,manager_id,issue_id,body) VALUES(?,?,?,?,?,?)',
    )
    .run(
      'github',
      'r1',
      '5',
      mId,
      'X-5',
      JSON.stringify({ createdAt: 180, url: 'https://github.com/o/r/issues/5' }),
    )
  pre
    .prepare('INSERT INTO feishu_issue_threads VALUES(?,?,?,?,?,?,?,?)')
    .run(mId, 'X-5', 'app1', 'oc1', 'th5', null, 140, 'om5')
  pre.close()

  // 2) 升级打开：不手调 rebuild 直接核对迁移回填后的 issue_state 与 issues.body（原 body 未被篡改）
  const upgraded = openManagerDatabase(dir)
  t.after(() => upgraded.close())
  assert.equal(
    Number(upgraded.prepare('PRAGMA user_version').get()?.user_version),
    MANAGER_SCHEMA_VERSION,
  )
  const store = new ManagerStore(upgraded)
  const origins = Object.fromEntries(
    upgraded
      .prepare('SELECT issue_id, origin, head FROM issue_state WHERE manager_id=? ORDER BY num')
      .all(mId)
      .map((row) => {
        const head = JSON.parse(String(row.head)) as { origin?: string }
        assert.equal(head.origin, row.origin)
        return [String(row.issue_id), String(row.origin)]
      }),
  )
  assert.deepEqual(origins, {
    'X-1': 'user',
    'X-2': 'user',
    'X-3': 'github',
    'X-4': 'feishu',
    'X-5': 'feishu',
    'X-6': 'other',
    'X-7': 'other',
  })
  // 历史 issues.body 不被迁移篡改
  assert.equal((store.issue(mId, 'X-6') as { origin?: string }).origin, undefined)

  // 3) 通过真实设备重启/恢复路径验证：历史无 origin 旧行可筛选、人工改过的来源在 rebuild 与重开后仍优先
  const { env, client, managerId, query, read } = await setup()
  t.after(() => env.close())
  const devDb = env.device.managers.store.db
  const legacyInsert = (id: string, author: 'user' | 'manager', ended = false) => {
    const body = {
      id,
      kind: 'ordinary',
      title: `旧行 ${id}`,
      body: '',
      author: { kind: author },
      revision: 1,
      createdAt: 1_800_000_000,
      updatedAt: 1_800_000_000,
      followUp: { state: 'on', changedAt: 1_800_000_000, changedBy: author },
      discussion: { comments: [], questions: [], summary: null },
      relations: [],
      timeline: [],
      quick: {},
      unread: false,
      ...(ended
        ? { outcome: 'done', endedAt: 1_800_000_100, endedBy: 'manager', endReason: null }
        : {}),
    }
    devDb.prepare('INSERT INTO issues VALUES(?,?,?)').run(managerId, id, JSON.stringify(body))
  }
  legacyInsert('X-10', 'manager')
  legacyInsert('X-11', 'manager')
  legacyInsert('X-12', 'user')
  legacyInsert('X-13', 'manager', true)
  devDb
    .prepare(
      'INSERT INTO external_refs(provider,repo_id,number,manager_id,issue_id,body) VALUES(?,?,?,?,?,?)',
    )
    .run(
      'github',
      'r2',
      '11',
      managerId,
      'X-11',
      JSON.stringify({ createdAt: 1_800_000_050, url: 'https://github.com/o/r/issues/11' }),
    )
  env.device.managers.issueIndex.rebuild(managerId)

  // 无来源旧行 X-10 归 other 且可按 origins:['other'] 筛选，已结束旧行 X-13 在 ended 可筛
  assert.deepEqual(
    (await query({ origins: ['other'] })).entries.map((e) => e.id),
    ['X-10'],
  )
  assert.deepEqual(
    (await query({ scope: 'ended', origins: ['other'] })).entries.map((e) => e.id),
    ['X-13'],
  )
  assert.deepEqual((await query({})).counts.byOrigin, {
    feishu: 0,
    github: 1,
    user: 1,
    manager: 0,
    other: 1,
  })

  // 人工修改历史旧行 X-11（原为 github）→ user，X-10（原为 other）→ manager
  const d11 = await read('X-11')
  assert.equal(d11.issue.origin, 'github')
  await client.call(M.update, {
    managerId,
    id: 'X-11',
    revision: d11.issue.revision,
    patch: { origin: 'user' },
    why: '人工覆盖历史来源',
  })
  const d10 = await read('X-10')
  assert.equal(d10.issue.origin, 'other')
  await client.call(M.update, {
    managerId,
    id: 'X-10',
    revision: d10.issue.revision,
    patch: { origin: 'manager' },
    why: '确认为经理自主',
  })
  const beforeRebuild = await query({})
  // 清空索引重建后结果、计数完全一致，人工修改优先于外部绑定
  devDb.prepare('DELETE FROM issue_state WHERE manager_id=?').run(managerId)
  env.device.managers.issueIndex.rebuild(managerId)
  const afterRebuild = await query({})
  assert.deepEqual(afterRebuild.counts.byOrigin, beforeRebuild.counts.byOrigin)
  assert.deepEqual(afterRebuild.counts.byOrigin, {
    feishu: 0,
    github: 0,
    user: 2,
    manager: 1,
    other: 0,
  })
  assert.equal((await read('X-11')).issue.origin, 'user')
  assert.deepEqual(env.device.managers.issueIndex.heads(managerId, ['X-11'])[0]?.sources, [
    'github',
  ])
  const ev11 = (await read('X-11')).contents.timeline.entries.find((e) => e.kind === 'edited')
  assert.ok(ev11 && ev11.kind === 'edited')
  assert.deepEqual(ev11.body, { fields: ['origin'], origin: { from: 'github', to: 'user' } })
})

test('未声明 litchManagerIssueV2 的旧连接看不到 origin 且传入 origin 被拒绝', async (t) => {
  const { env, client: v2Client, managerId, ok } = await setup()
  t.after(() => env.close())
  const v1Client = env.connect()
  await v1Client.initialize(['harness', 'litchManager', 'litchManagerIssues', 'litchManagerPaging'])

  const created = await ok('issue_create', { title: '旧连接不可见来源', origin: 'user' })
  const v1Read = (await v1Client.call(M.read, { managerId, id: created.issue.id })) as {
    issue: Record<string, unknown>
  }
  assert.equal('origin' in v1Read.issue, false)
  const v1List = (await v1Client.call(M.list, { managerId, order: 'newest' })) as {
    page: { entries: Record<string, unknown>[] }
  }
  assert.equal('origin' in (v1List.page.entries[0] ?? {}), false)

  await assert.rejects(
    v1Client.call(M.create, { managerId, title: '旧端传来源', body: '', origin: 'user' }),
    { message: /requires litchManagerIssueV2/ },
  )
  await assert.rejects(
    v1Client.call(M.update, {
      managerId,
      id: created.issue.id,
      revision: created.issue.revision,
      patch: { origin: 'other' },
      why: '旧端改来源',
    }),
    { message: /requires litchManagerIssueV2/ },
  )
  // V2 客户端仍能正常读写
  const v2Read = (await v2Client.call(M.read, { managerId, id: created.issue.id })) as {
    issue: ManagerIssue
  }
  assert.equal(v2Read.issue.origin, 'user')
})
