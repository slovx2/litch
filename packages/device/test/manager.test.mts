import assert from 'node:assert/strict'
import test from 'node:test'
import '../../protocol/test/client-tools-schema.test.mjs'
import { MANAGER_TODO_NOTE } from '../../protocol/src/client-tools-manager.mjs'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
  type ManagerCreateParams,
} from '../../protocol/src/manager.mjs'
import { formatSessionEvent, parseSessionEvent } from '../../protocol/src/session-tree.mjs'
import { prepareInstructions } from '../src/codex-instructions.mjs'
import { managerTools } from '../src/manager-rules.mjs'
import { startChild } from '../src/session-start.mjs'
import { card } from './approvals-kit.mjs'
import type { TestClient } from './helpers.mjs'
import { brief, parent, plain, refuseSteer, treeRig, until } from './tree-kit.mjs'

const params = (cwd: string, patch: Partial<ManagerCreateParams> = {}): ManagerCreateParams => ({
  cwd,
  harness: 'pi',
  model: null,
  effort: null,
  name: '测试经理',
  scope: '完成设备实现',
  template: 'blank',
  rules: 'Keep evidence in the repository.',
  dispatch: { ...MANAGER_DEFAULT_DISPATCH, worktree: false },
  contact: { ...MANAGER_DEFAULT_CONTACT },
  firstTask: '',
  ...patch,
})
async function client(env: ReturnType<typeof treeRig>, extensions = ['harness', 'litchManager']) {
  const connection = env.connect()
  await connection.initialize(extensions)
  return connection
}
async function create(
  env: ReturnType<typeof treeRig>,
  connection: TestClient,
  patch: Partial<ManagerCreateParams> = {},
) {
  const result = await connection.call(MANAGER_METHOD.create, params(env.stateDir, patch))
  await until(() => env.pi.running(result.threadId), '经理开场')
  return result
}
async function tool(
  env: ReturnType<typeof treeRig>,
  threadId: string,
  name: string,
  args: unknown,
  namespace = 'litch_manager',
) {
  const result = await env.pi.callTool(threadId, namespace, name, args)
  assert.ok(result)
  return result.answer.result
}
const value = (response: any) => {
  assert.equal(response.success, true, JSON.stringify(response))
  return JSON.parse(response.contentItems[0].text)
}

test('工作线等待 Chrome 站点审批时看板立即标记等待，并发出原有经理变更通知', async () => {
  const env = treeRig()
  try {
    const connection = await client(env, [
      'harness',
      'litchManager',
      'sessionTree',
      'clientApprovals',
    ])
    const { manager, threadId } = await create(env, connection)
    const child = await startChild(
      env.device.sessionTree,
      threadId,
      {
        kind: 'fresh',
        title: '浏览器工作线',
        prompt: '检查页面',
        worktree: false,
        wakeParent: true,
      },
      'model',
    )
    const state = () =>
      env.device.managers.board(manager.id).lines.find((line) => line.threadId === child.threadId)
        ?.status
    assert.equal(state(), 'running')
    const before = connection.notifications.length
    const site = {
      ...card({ threadId: child.threadId }),
      kind: 'browserSite',
      summary: {
        origin: 'https://example.com',
        device: 'Isolated desktop',
        browser: 'chrome',
      },
    }
    await connection.call('litch/approval/open', site)
    assert.equal(state(), 'waiting')
    await until(
      () =>
        connection.notifications.slice(before).some((n) => n.method === 'litch/manager/changed'),
      '经理收到审批变更',
    )
    await connection.call('litch/approval/close', { id: site.id })
    assert.equal(state(), 'running')
  } finally {
    await env.close()
  }
})

test('经理归档别的会话：看板答复回合放行，wake 与其他事件仍拦，旧答复不授权后续回合', async () => {
  const env = treeRig()
  refuseSteer(env.pi)
  try {
    const connection = await client(env)
    const { manager, threadId } = await create(env, connection)
    const { threadId: targetId } = await parent(connection, false)
    const child = await startChild(
      env.device.sessionTree,
      threadId,
      { kind: 'fresh', title: '已完成的线', prompt: '工作', worktree: false, wakeParent: true },
      'model',
    )
    env.pi.end(child.threadId, 'completed', '已完成且无改动')
    await until(() => env.device.sessionTree.store.notes(threadId).length > 0, '线回报')
    const archive = () => tool(env, threadId, 'archive', { thread_id: targetId }, 'litch_sessions')
    const refused = async () => {
      const result = await archive()
      assert.equal(result.success, false)
      assert.match(result.contentItems[0].text, /\[litch:blocked\]/)
      assert.equal(env.device.sessionTree.host.index.archived(targetId), false)
    }
    await refused() // manager-open 不算同意。
    const { id } = value(
      await tool(env, threadId, 'add', {
        kind: 'decision',
        decision: { title: '归档普通会话？', background: '会话已停下' },
        newIssue: { title: '归档普通会话' },
      }),
    )
    env.pi.end(threadId, 'completed', '等用户决定')
    await until(() => env.pi.running(threadId), '回报唤醒经理')
    const wake = env.pi.current(threadId)
    assert.equal(
      parseSessionEvent((wake?.items[0]?.content as any)?.[0]?.text ?? '').event?.kind,
      'wake',
    )
    await refused()
    env.pi.end(threadId, 'completed', '收到回报')
    await until(() => !env.device.sessionTree.isActive(threadId), '经理空闲')
    await connection.call(MANAGER_METHOD.answersSubmit, {
      managerId: manager.id,
      answers: [{ decisionId: id, revision: 1, optionId: null, text: '归档该会话' }],
    })
    await until(() => env.pi.running(threadId), '看板答复开启回合')
    assert.equal(env.device.sessionTree.isUserTurn('pi', env.pi.current(threadId)?.id ?? ''), false)
    const archived = value(await archive())
    assert.equal(archived.thread_id, targetId)
    assert.equal(env.device.sessionTree.host.index.archived(targetId), true)
    await connection.call('thread/unarchive', { threadId: targetId })
    for (const kind of [
      'notes',
      'remind',
      'manager-open',
      'manager-end',
      'manager-rules',
    ] as const) {
      env.pi.end(threadId, 'completed', '处理完毕')
      await until(() => !env.device.sessionTree.isActive(threadId), '下一事件前空闲')
      const text = formatSessionEvent({
        kind,
        notes: [],
        ...(kind.startsWith('manager-')
          ? { manager: { managerId: manager.id, text: '事件' } }
          : {}),
      })
      assert.equal(await env.device.sessionTree.deliverManagerEvent(threadId, text, kind), true)
      await refused()
    }
  } finally {
    await env.close()
  }
})

test('经理在 wake 回合自行归档整棵线子树，不能归档别的经理的线或自己，仍拦在跑和置顶的线', async () => {
  const env = treeRig()
  refuseSteer(env.pi)
  try {
    const connection = await client(env)
    const { manager, threadId } = await create(env, connection)
    const other = await create(env, connection)
    const spec = {
      kind: 'fresh' as const,
      title: '线',
      prompt: '工作',
      worktree: false,
      wakeParent: false,
    }
    const child = await startChild(
      env.device.sessionTree,
      threadId,
      { ...spec, wakeParent: true },
      'model',
    )
    const grandchild = await startChild(env.device.sessionTree, child.threadId, spec, 'model')
    const foreign = await startChild(env.device.sessionTree, other.threadId, spec, 'model')
    const archive = (targetId: string) =>
      tool(env, threadId, 'archive', { thread_id: targetId }, 'litch_sessions')
    const busy = await archive(child.threadId)
    assert.equal(busy.success, false)
    // 归档前检查整棵后代树：线和它的子会话都在跑，整次归档被拦下并列出活跃会话
    assert.match(
      busy.contentItems[0].text,
      /^\[litch:blocked\] Stop sub-sessions before archiving: /,
    )
    assert.ok(
      [child.threadId, grandchild.threadId].some((id) => busy.contentItems[0].text.includes(id)),
    )
    env.pi.end(grandchild.threadId, 'completed', '无改动')
    env.pi.end(foreign.threadId, 'completed', '无改动')
    env.pi.end(child.threadId, 'completed', '改动已落地')
    await until(() => env.device.sessionTree.store.notes(threadId).length > 0, '线回报')
    env.pi.end(threadId, 'completed', '等待回报')
    await until(() => env.pi.running(threadId), 'wake 回合')
    const wake = env.pi.current(threadId)
    assert.equal(
      parseSessionEvent((wake?.items[0]?.content as any)?.[0]?.text ?? '').event?.kind,
      'wake',
    )
    assert.equal(env.device.sessionTree.isUserTurn('pi', wake?.id ?? ''), false)
    for (const targetId of [foreign.threadId, 'self']) {
      const refused = await archive(targetId)
      assert.equal(refused.success, false)
      assert.match(refused.contentItems[0].text, /Ask the user first/)
    }
    assert.equal(env.device.sessionTree.host.index.archived(foreign.threadId), false)
    env.device.sessionTree.host.workspaces.pin(child.threadId, true)
    const pinned = await archive(child.threadId)
    assert.equal(pinned.success, false)
    assert.match(pinned.contentItems[0].text, /pinned/)
    env.device.sessionTree.host.workspaces.pin(child.threadId, false)
    // 孙线必须按同一个 managerId 识别，不能只认直属父会话。
    for (const line of [grandchild, child]) {
      assert.deepEqual(env.device.managers.lines.mark(line.threadId), {
        managerId: manager.id,
        role: 'line',
      })
      assert.equal(value(await archive(line.threadId)).thread_id, line.threadId)
      assert.equal(env.device.sessionTree.host.index.archived(line.threadId), true)
    }
  } finally {
    await env.close()
  }
})

test('新增待办返回记录本提示；决策保留依据提醒，请你做不带待办提示', async () => {
  const env = treeRig()
  try {
    const connection = await client(env)
    const { manager, threadId } = await create(env, connection)
    const basis = [{ kind: 'file', target: 'README.md', label: null }]
    for (const [index, fields] of [{}, { basis: [] }, { basis }].entries()) {
      const added = value(
        await tool(env, threadId, 'add', {
          kind: 'decision',
          decision: { title: '选择方案？', background: '依据仓库', ...fields },
          ...(index === 0 ? { newIssue: { title: '选择方案' } } : { issue: 'X-1' }),
        }),
      )
      assert.equal(added.issue, 'X-1')
      assert.deepEqual(env.device.managers.store.object(manager.id, added.id), added.object)
      assert.notEqual(added.note, MANAGER_TODO_NOTE)
      if (added.object.basis.length === 0) {
        assert.match(added.note, /basis is empty; use update/)
        const updated = value(
          await tool(env, threadId, 'update', {
            kind: 'decision',
            id: added.id,
            patch: { basis },
            why: '补上文件依据',
          }),
        )
        assert.deepEqual(updated.object.basis, basis)
      } else assert.equal(added.note, undefined)
    }
    // 第二版：经理事项变成 issue 里的待办，回执提示它只是经理自己的步骤
    const added = value(await tool(env, threadId, 'todo_add', { issue: 'X-1', title: '待办' }))
    assert.equal(added.note, MANAGER_TODO_NOTE)
    const { issue: _issue, ...stored } = added.todo
    assert.equal(_issue, 'X-1')
    assert.deepEqual(env.device.managers.store.object(manager.id, added.todo.id), stored)
    assert.equal(Object.hasOwn(added.todo, 'note'), false, '提示仅在回执，不写进待办正文')
    const request = value(
      await tool(env, threadId, 'add', {
        kind: 'request',
        request: { title: '请验证', description: '手机上检查显示' },
        revision: 0,
        why: '需要用户操作',
        issue: 'X-1',
      }),
    )
    assert.equal(request.note, undefined)
  } finally {
    await env.close()
  }
})

test('经理工具：设备拒绝 kind 错配、缺失参数与旧事项写法，错误返回模型且看板不变', async () => {
  const env = treeRig()
  try {
    const connection = await client(env)
    const { manager, threadId } = await create(env, connection)
    value(
      await tool(env, threadId, 'add', {
        kind: 'decision',
        decision: { title: '待定', background: '' },
        newIssue: { title: '待定' },
      }),
    )
    value(await tool(env, threadId, 'todo_add', { issue: 'X-1', title: '待办' }))
    const board = () => connection.call(MANAGER_METHOD.boardRead, { managerId: manager.id })
    const before = await board()
    const owned = { issue: 'X-1' }
    const cases: [string, Record<string, unknown>, RegExp][] = [
      ['add', {}, /kind/],
      ['add', { kind: 'line' }, /kind/],
      ['add', { kind: 'decision', ...owned }, /decision is required/],
      [
        'add',
        { kind: 'decision', request: { title: '错配', description: '' }, ...owned },
        /decision is required/,
      ],
      [
        'add',
        {
          kind: 'decision',
          decision: { title: '双传', background: '' },
          request: { title: '双传', description: '' },
          ...owned,
        },
        /omit request/,
      ],
      ['add', { kind: 'decision', decision: { title: '缺背景' }, ...owned }, /background/],
      ['add', { kind: 'decision', decision: { background: '' }, ...owned }, /title/],
      // 第二版：新建决策必须归属一个 issue
      [
        'add',
        { kind: 'decision', decision: { title: '无归属', background: '' } },
        /issue is required/,
      ],
      // 旧会话的事项写法在 schema 之前拦下，给出改法
      ['add', { kind: 'item', item: { title: '旧事项' } }, /Items became issue todos/],
      ['update', { kind: 'item', id: 'I-1', patch: { title: '改' }, why: '旧' }, /todo_update/],
      ['close', { kind: 'item', id: 'I-1', status: 'done', reason: '旧' }, /todo_update/],
      [
        'update',
        { kind: 'decision', id: 'D-1', patch: { buttonLabel: '错配' }, why: '错配' },
        /patch.buttonLabel.*kind=decision/,
      ],
      [
        'update',
        { kind: 'decision', id: 'D-1', patch: {}, why: '空修改' },
        /patch must not be empty/,
      ],
      [
        'update',
        { kind: 'decision', id: 'D-1', patch: { title: '改' }, why: ' ' },
        /why must be nonempty/,
      ],
      [
        'close',
        { kind: 'decision', id: 'D-1', status: 'cancelled', reason: '错配' },
        /status must be expired or withdrawn/,
      ],
      [
        'close',
        { kind: 'decision', id: 'D-1', status: 'expired', reason: ' ' },
        /reason must be nonempty/,
      ],
      ['todo_add', { title: '无归属' }, /issue is required/],
      ['todo_add', { title: '两行\n标题', ...owned }, /one plain-text line/],
      ['todo_update', { id: 'I-1', revision: 1, patch: {} }, /patch must not be empty/],
      ['todo_update', { id: 'I-1', revision: 9, patch: { title: '改' } }, /revision/],
      [
        'todo_update',
        { id: 'I-1', revision: 1, patch: { state: 'dropped' } },
        /reason is required when dropping/,
      ],
    ]
    // 通用 schema 仍校验每个必填字段，不能因展平分支而放松执行入口。
    for (const [name, args] of [
      ['update', { kind: 'decision', id: 'D-1', patch: { title: '改' }, why: '更新' }],
      ['close', { kind: 'decision', id: 'D-1', status: 'expired', reason: '完成' }],
      ['todo_update', { id: 'I-1', revision: 1, patch: { title: '改' } }],
    ] as const) {
      for (const key of Object.keys(args)) {
        const incomplete: Record<string, unknown> = { ...args }
        delete incomplete[key]
        cases.push([name, incomplete, new RegExp(key)])
      }
    }
    for (const [name, args, message] of cases) {
      const result = await tool(env, threadId, name, args)
      assert.equal(result.success, false, JSON.stringify({ name, args }))
      assert.match(result.contentItems[0].text, message)
      assert.deepEqual(await board(), before, '拒绝后不能改对象、修订号或历史')
    }
    const updated = value(
      await tool(env, threadId, 'update', {
        kind: 'decision',
        id: 'D-1',
        patch: { background: '已核对' },
        why: '进展',
      }),
    )
    assert.equal(updated.object.background, '已核对')
    const renamed = value(
      await tool(env, threadId, 'todo_update', {
        id: 'I-1',
        revision: 1,
        patch: { title: '改名' },
      }),
    )
    assert.equal(renamed.todo.title, '改名')
    for (const status of ['expired', 'withdrawn'] as const) {
      const { id } = value(
        await tool(env, threadId, 'add', {
          kind: 'decision',
          decision: { title: status, background: '' },
          ...owned,
        }),
      )
      const closed = value(
        await tool(env, threadId, 'close', { kind: 'decision', id, status, reason: '已核对' }),
      )
      assert.equal(closed.object.status, status)
    }
    for (const state of ['done', 'dropped'] as const) {
      const { todo } = value(await tool(env, threadId, 'todo_add', { title: state, ...owned }))
      const closed = value(
        await tool(env, threadId, 'todo_update', {
          id: todo.id,
          revision: todo.revision,
          patch: { state },
          ...(state === 'dropped' ? { reason: '已核对' } : {}),
        }),
      )
      assert.equal(closed.todo.state, state)
    }
  } finally {
    await env.close()
  }
})

test('经理扩展：声明、路由、创建工具/规则、每条投递连接独立 decorate，普通会话伪造工具无权限', async () => {
  const env = treeRig()
  try {
    const declared = await client(env)
    const other = await plain(env)
    const info = await declared.call('runtime/info')
    assert.ok(info.device.extensions.includes('litchManager'))
    // 后加的经理能力各自宣告；客户端没看到就当旧设备，禁用对应入口
    for (const name of ['litchManagerFeedback', 'litchManagerPosts', 'litchManagerIgnore'])
      assert.ok(info.device.extensions.includes(name), name)
    // 不认识的经理方法回标准的“方法不存在”，不当成参数错误
    const unknown = await declared.fails('litch/manager/not/yet', { managerId: 'm' })
    assert.equal(unknown.code, -32601)
    assert.equal(unknown.data.litch, 'methodNotFound')
    for (const method of Object.values(MANAGER_METHOD)) {
      const error = await other.fails(method, {})
      assert.equal(error.data.litch, 'extensionRequired')
      assert.deepEqual(error.data.required, ['litchManager'])
    }
    const { manager, threadId } = await create(env, declared)
    const specs = env.device.sessionTree.store.tools(threadId) as any[]
    assert.ok(
      specs
        .find((spec) => spec.name === 'litch_manager')
        .instructions.includes('You are a Litch manager'),
    )
    const sessions = specs.find((spec) => spec.name === 'litch_sessions')
    assert.ok(sessions.instructions.includes('Manager sessions'))
    assert.match(sessions.description, /Delegate user-requested or approved in-scope work/)
    assert.match(sessions.description, /Scope alone does not authorize self-discovered work/)
    const startDescription = sessions.tools.find((item: any) => item.name === 'start').description
    assert.match(startDescription, /Start user-requested or approved in-scope work/)
    assert.match(startDescription, /self-discovered work the user has not requested or approved/)
    assert.match(startDescription, /initiation propose with a complete brief/)
    assert.match(
      startDescription,
      /drop any corresponding todo with a reason that references the card/,
    )
    assert.match(startDescription, /Out-of-scope work requires a board decision first/)
    assert.match(startDescription, /Do not use cards for already-authorized work/)
    assert.ok(
      sessions.tools
        .find((item: any) => item.name === 'start')
        .inputSchema.properties.initiation.enum.includes('propose'),
    )
    const archiveDescription = sessions.tools.find(
      (item: any) => item.name === 'archive',
    ).description
    assert.match(archiveDescription, /on the board or in chat/)
    assert.match(archiveDescription, /without asking the user, including on event turns/)
    assert.match(archiveDescription, /Other sessions require explicit user agreement/)
    assert.doesNotMatch(archiveDescription, /message they typed|in one short question/)
    assert.equal(
      sessions.tools.some((item: any) => item.name === 'wrap_up'),
      false,
    )
    assert.ok(
      sessions.tools.find((item: any) => item.name === 'start').description.includes('event turns'),
    )
    assert.equal(
      parseSessionEvent(
        String(
          env.pi.current(threadId)?.items[0]?.content &&
            (env.pi.current(threadId)?.items[0]?.content as any)?.[0]?.text,
        ),
      ).event?.kind,
      'manager-open',
    )
    assert.deepEqual((await declared.call('thread/read', { threadId })).thread.litchManager, {
      managerId: manager.id,
      role: 'manager',
    })
    assert.equal((await other.call('thread/read', { threadId })).thread.litchManager, undefined)
    assert.equal(
      (await declared.call('thread/list', {})).data.find((thread: any) => thread.id === threadId)
        .litchManager.role,
      'manager',
    )
    assert.equal(
      (await other.call('thread/list', {})).data.find((thread: any) => thread.id === threadId)
        .litchManager,
      undefined,
    )
    await until(
      () => declared.notifications.some((frame) => frame.method === 'litch/manager/changed'),
      '经理通知到达',
    )
    assert.equal(
      other.notifications.some((frame) => frame.method?.startsWith('litch/manager/')),
      false,
    )
    env.pi.notify('thread/name/updated', { threadId, threadName: '自动命名后的经理' })
    await until(
      () => env.device.managers.manager(manager.id).name === '自动命名后的经理',
      '经理同步自动命名',
    )
    const ordinary = await other.call('thread/start', {
      harness: 'pi',
      cwd: env.stateDir,
      dynamicTools: managerTools(manager),
    })
    const forged = await tool(env, ordinary.thread.id, 'status', { text: '越权' })
    assert.equal(forged.success, false)
    assert.match(forged.contentItems[0].text, /owning manager/)
  } finally {
    await env.close()
  }
})

test('经理：事件回合直接派线、子树标记、默认 harness、并发上限与完整回报', async () => {
  const env = treeRig()
  try {
    const connection = await client(env)
    const { manager, threadId } = await create(env, connection, {
      dispatch: {
        ...MANAGER_DEFAULT_DISPATCH,
        harness: 'claude-code',
        maxRunningLines: 1,
        worktree: false,
      },
    })
    // 调用来自开场事件，设备允许范围内直接派线；开场是否开始由角色规则约束。
    const started = value(
      await tool(
        env,
        threadId,
        'start',
        {
          initiation: 'user_asked',
          title: '线一',
          ...brief('完成一项'),
          newIssue: { title: '线一' },
        },
        'litch_sessions',
      ),
    )
    const childId = started.thread_id
    assert.ok(childId.startsWith('claude-code'))
    const childTools = env.device.sessionTree.store.tools(childId) as any[]
    assert.equal(
      childTools.some((spec) => spec.name === 'litch_manager'),
      false,
    )
    assert.ok(
      childTools
        .find((spec) => spec.name === 'litch_sessions')
        .instructions.includes('You are a line started by manager'),
    )
    assert.match(
      childTools.find((spec) => spec.name === 'litch_sessions').instructions,
      /Do not send progress messages to the manager during work unless/,
    )
    assert.match(
      childTools.find((spec) => spec.name === 'litch_sessions').instructions,
      /outside this assignment.*initiation "propose".*without waiting for the manager/,
    )
    assert.deepEqual(
      (await connection.call('thread/read', { threadId: childId })).thread.litchManager,
      { managerId: manager.id, role: 'line' },
    )
    await assert.rejects(
      startChild(
        env.device.sessionTree,
        childId,
        { kind: 'fresh', title: '孙线', prompt: '任务', wakeParent: true, worktree: false },
        'model',
      ),
      /limit 1/,
    )
    const report = `${'已验证内容。'.repeat(120)}\n没验：真机\nUnverified: packaging`
    env.claude.end(childId, 'completed', report)
    await until(() => env.device.managers.store.report(childId)?.text === report, '完整回报持久化')
    const board = (await connection.call(MANAGER_METHOD.boardRead, { managerId: manager.id })).board
    assert.equal(board.lines[0].report.text, report)
    assert.deepEqual(board.lines[0].unverified, ['没验：真机', 'Unverified: packaging'])
    assert.equal(
      board.activities.find((activity: any) => activity.kind === 'report')?.source?.kind,
      'line',
    )
    const next = await startChild(
      env.device.sessionTree,
      childId,
      { kind: 'fresh', title: '孙线', prompt: '任务', wakeParent: true, worktree: false },
      'model',
    )
    assert.equal(env.device.managers.lines.mark(next.threadId)?.role, 'line')
    assert.equal(
      env.device.sessionTree.store
        .tools(next.threadId)
        ?.some((spec: any) => spec.name === 'litch_manager'),
      false,
    )
    const restart = await connection.fails('turn/start', {
      threadId: childId,
      input: [{ type: 'text', text: '重跑', text_elements: [] }],
    })
    assert.equal(restart.data.litch, 'lineLimitReached')
  } finally {
    await env.close()
  }
})

test('经理答复：忙时插入、闲时开回合、收尾后只读，不自动归档线', async () => {
  const env = treeRig()
  try {
    const connection = await client(env)
    const { manager, threadId } = await create(env, connection, { firstTask: '执行第一件事' })
    assert.equal((env.pi.current(threadId)?.items[0]?.content as any)?.[0]?.text, '执行第一件事')
    value(
      await tool(env, threadId, 'add', {
        kind: 'decision',
        decision: { title: '甲？', background: '' },
        newIssue: { title: '甲乙' },
      }),
    )
    value(
      await tool(env, threadId, 'add', {
        kind: 'decision',
        decision: { title: '乙？', background: '' },
        issue: 'X-1',
      }),
    )
    const turnId = env.pi.current(threadId)?.id
    const submit = (id: string) =>
      connection.call(MANAGER_METHOD.answersSubmit, {
        managerId: manager.id,
        answers: [{ decisionId: id, revision: 1, optionId: null, text: '同意' }],
      })
    assert.equal((await submit('D-1')).delivery, 'queued')
    await until(() => env.device.managers.store.deliveries(manager.id).length === 0, '答复插话送达')
    assert.equal(env.pi.current(threadId)?.id, turnId)
    assert.equal(
      parseSessionEvent((env.pi.current(threadId)?.items.at(-1)?.content as any)?.[0]?.text).event
        ?.kind,
      'manager-answers',
    )
    env.pi.end(threadId, 'completed', '已处理')
    assert.equal((await submit('D-2')).accepted.length, 1)
    await until(
      () => env.pi.running(threadId) && env.pi.current(threadId)?.id !== turnId,
      '闲时答复开回合',
    )
    env.pi.end(threadId, 'completed', '已处理第二项')
    const line = await startChild(
      env.device.sessionTree,
      threadId,
      { kind: 'fresh', title: '未完成线', prompt: '工作', wakeParent: false, worktree: false },
      'model',
    )
    await connection.call(MANAGER_METHOD.end, { managerId: manager.id })
    await until(() => env.pi.running(threadId), '结束回合')
    const endTurn = env.pi.current(threadId)?.id
    assert.equal(
      parseSessionEvent((env.pi.current(threadId)?.items[0]?.content as any)?.[0]?.text).event
        ?.kind,
      'manager-end',
    )
    await connection.call(MANAGER_METHOD.end, { managerId: manager.id })
    assert.equal(env.pi.current(threadId)?.id, endTurn)
    assert.equal(env.pi.running(line.threadId), true)
    assert.equal(env.pi.thread(line.threadId).archived, undefined)
    assert.equal(env.device.managers.manager(manager.id).status, 'ending')
    assert.equal((await tool(env, threadId, 'status', { text: '收尾总结' })).success, true)
    env.pi.end(threadId, 'completed', '收尾完成')
    await until(() => env.device.managers.manager(manager.id).status === 'ended', '收尾后只读')
    assert.equal((await tool(env, threadId, 'status', { text: '不能改' })).success, false)
    assert.equal(
      (await connection.fails(MANAGER_METHOD.update, { managerId: manager.id, name: '不能改' }))
        .data.litch,
      'managerEnded',
    )
  } finally {
    await env.close()
  }
})

test('Codex 经理规则：恢复和分叉按 CURRENT 重拼，保留用户底子及手写规矩', async () => {
  const env = treeRig()
  try {
    const connection = await client(env)
    const { manager, threadId } = await create(env, connection)
    const store = env.device.sessionTree.store
    const context = {
      store,
      ask: async () => ({ config: { developer_instructions: 'project rules' } }),
      log: () => {},
    }
    const started = await prepareInstructions(
      'thread/start',
      { cwd: env.stateDir, dynamicTools: managerTools(manager) },
      context,
    )
    assert.ok(started)
    started.remember({ thread: { id: threadId, cwd: env.stateDir } })
    for (const method of ['thread/resume', 'thread/fork']) {
      const prepared = await prepareInstructions(method, { threadId }, context)
      assert.ok(prepared)
      const text = String(prepared.params.developerInstructions)
      assert.ok(text.includes('project rules'))
      assert.ok(text.includes('Manager sessions'))
      assert.ok(text.includes('You are a Litch manager'))
      assert.ok(text.includes(manager.rules))
      assert.equal(text.includes('Suggested tasks (Litch)'), false)
      prepared.remember({ thread: { id: 'fork-manager', cwd: env.stateDir } })
    }
    assert.ok(
      store.instructions('fork-manager')?.namespaces.some((one) => one.name === 'litch_manager'),
    )
  } finally {
    await env.close()
  }
})

test('经理工作线停报：保留归属和运行状态，不入父队列或唤醒；恢复后新回合正常报告', async () => {
  const env = treeRig()
  refuseSteer(env.pi)
  try {
    const connection = await client(env, ['harness', 'litchManager', 'sessionTree'])
    const { manager, threadId } = await create(env, connection)
    const child = await startChild(
      env.device.sessionTree,
      threadId,
      {
        kind: 'fresh',
        title: '停报工作线',
        prompt: '检查回报',
        worktree: false,
        wakeParent: true,
      },
      'model',
    )
    const tree = env.device.sessionTree
    await connection.call('litch/session/report/set', {
      threadId: child.threadId,
      reportParent: false,
    })
    const line = env.device.managers
      .board(manager.id)
      .lines.find((line) => line.threadId === child.threadId)
    assert.equal(line?.running, true)
    assert.equal(line?.parentThreadId, threadId)
    env.pi.end(child.threadId, 'completed', '静默结果')
    await until(() => !tree.isActive(child.threadId), '工作线停下')
    assert.equal(tree.queuedNotes(threadId).length, 0)
    assert.equal(
      env.device.managers.board(manager.id).lines.find((line) => line.threadId === child.threadId)
        ?.status,
      'idle',
    )
    await connection.call('litch/session/report/set', {
      threadId: child.threadId,
      reportParent: true,
    })
    env.pi.selfTurn(child.threadId)
    env.pi.end(child.threadId, 'completed', '新的工作线结果')
    await until(() => tree.queuedNotes(threadId).length === 1, '恢复后的回报进入队列')
    assert.equal(env.device.managers.store.report(child.threadId)?.text, '新的工作线结果')
  } finally {
    await env.close()
  }
})

test('经理提案：点击前不派线，点击后从完整简报建立本经理名下工作线', async () => {
  const env = treeRig()
  try {
    const connection = await client(env, ['harness', 'litchManager', 'sessionTree', 'clientTools'])
    const { manager, threadId } = await create(env, connection)
    const proposed = value(
      await tool(
        env,
        threadId,
        'start',
        {
          title: '待用户发起的工作',
          ...brief('完整工作简报'),
          initiation: 'propose',
          worktree: false,
          newIssue: { title: '待用户发起的工作' },
        },
        'litch_sessions',
      ),
    )
    // 第二版：经理提的卡归属 issue；卡开成的线跟卡走
    assert.equal(proposed.issue, 'X-1')
    assert.equal(env.device.managers.board(manager.id).lines.length, 0)
    const started = await connection.call('litch/sessionProposal/accept', {
      proposalId: proposed.proposal_id,
    })
    assert.equal(env.device.managers.lines.managerFor(started.threadId)?.id, manager.id)
    assert.equal(env.device.sessionTree.store.parentOf(started.threadId)?.parentThreadId, threadId)
    await until(
      () =>
        env.device.managers.issueMembers.owner(manager.id, `thread:${started.threadId}`) === 'X-1',
      '线继承卡的归属',
    )
  } finally {
    await env.close()
  }
})
