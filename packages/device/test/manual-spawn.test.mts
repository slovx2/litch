// 手动派出（litch/session/start）：锁定父项目与嵌套目录、旧核心同位置兼容、系统工作树派生、
// 经理 dispatch 继承/当次覆写/显式 '' 目标默认/改型号不盲套旧强度/跨引擎不串旧值、越界拦截与自动/提案不回退。
import assert from 'node:assert/strict'
import { mkdirSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { SESSION_TOOLS } from '../../protocol/src/client-tools-sessions.mjs'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
  type ManagerCreateParams,
} from '../../protocol/src/manager.mjs'
import { SESSION_TREE_METHOD } from '../../protocol/src/session-tree.mjs'
import { FakeEngine, resultOf } from './fake-engine.mjs'
import { rig, tempDir } from './helpers.mjs'
import { brief, ECHO_SPEC, SESSIONS, text, until } from './tree-kit.mjs'
import { makeRepo } from './worktree-kit.mjs'

const EXTENSIONS = [
  'harness',
  'deviceWorkspaces',
  'sessionTree',
  'clientTools',
  'litchManager',
  'worktrees',
]

function threeEngineRig() {
  const root = realpathSync(tempDir())
  const repo = makeRepo(root)
  const nested = join(repo, 'src')
  const otherDir = join(root, 'other')
  mkdirSync(otherDir, { recursive: true })
  const pi = new FakeEngine('pi')
  const claude = new FakeEngine('claude-code')
  const codex = new FakeEngine('codex')
  pi.config = { ...pi.config, model: 'pi-default', reasoningEffort: 'xhigh' } as never
  claude.config = { ...claude.config, model: 'claude-mgr', reasoningEffort: 'medium' } as never
  codex.config = { ...codex.config, model: 'codex-default', reasoningEffort: 'high' } as never
  const models = (ids: string[]) => ({
    data: ids.map((id, i) => ({
      id,
      model: id,
      isDefault: i === 0,
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'].map((reasoningEffort) => ({
        reasoningEffort,
      })),
    })),
    nextCursor: null,
  })
  pi.handlers['model/list'] = () => ({
    data: [
      ...models(['pi-default', 'pi-fast', 'pi-alt']).data,
      {
        id: 'pi-low-only',
        model: 'pi-low-only',
        isDefault: false,
        supportedReasoningEfforts: [{ reasoningEffort: 'low' }],
      },
    ],
    nextCursor: null,
  })
  claude.handlers['model/list'] = () => models(['claude-default', 'claude-mgr', 'claude-alt'])
  codex.handlers['model/list'] = () => models(['codex-default', 'codex-alt'])
  const env = rig({ pi, 'claude-code': claude, codex }, { needsUserMs: 60 })
  return {
    ...env,
    pi,
    claude,
    codex,
    root,
    repo,
    nested,
    otherDir,
    async done() {
      await env.close()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

function lastChildStart(engine: FakeEngine, childId: string) {
  const started = engine.sent('thread/start').at(-1)
  const turn = engine.sent('turn/start').find((entry) => entry.threadId === childId)
  return { cwd: started?.cwd, model: started?.model, effort: turn?.effort }
}

test('MANUAL-SPAWN-001：普通父会话锁定父项目与嵌套目录、兼容同值并拦截不同位置，工作树保留嵌套子路径', async () => {
  const env = threeEngineRig()
  try {
    const client = env.connect()
    await client.initialize(EXTENSIONS, { litchClientTools: { namespaces: ['litch_echo'] } })
    const projA = (
      await client.call('project/create', {
        idempotencyKey: 'ms-a',
        name: '项目 A',
        roots: [{ path: env.repo }],
      })
    ).project.id as string
    const projB = (
      await client.call('project/create', {
        idempotencyKey: 'ms-b',
        name: '项目 B',
        roots: [{ path: env.otherDir }],
      })
    ).project.id as string
    const created = await client.call('thread/start', {
      harness: 'pi',
      cwd: env.nested,
      projectId: projA,
      dynamicTools: [ECHO_SPEC, SESSION_TOOLS],
    })
    const parentId = created.thread.id as string

    const projectOf = async (threadId: string) =>
      (await client.call('thread/read', { threadId, includeTurns: false })).thread.projectId

    // 1) 不传 cwd / projectId：服务端沿用当前项目 projA 与嵌套目录 src
    const { threadId: c1 } = await client.call(SESSION_TREE_METHOD.start, {
      parentThreadId: parentId,
      kind: 'fresh',
      title: '沿用父位置',
      prompt: '检查',
      wakeParent: false,
    })
    assert.equal(await projectOf(c1), projA)
    assert.equal(lastChildStart(env.pi, c1).cwd, env.nested)

    // 2) 父会话改项目到 projB 后，不传 projectId 立刻跟随服务端新归属
    await client.call('thread/metadata/update', { threadId: parentId, projectId: projB })
    const { threadId: c2 } = await client.call(SESSION_TREE_METHOD.start, {
      parentThreadId: parentId,
      kind: 'fresh',
      title: '跟新项目',
      prompt: '检查',
      wakeParent: false,
    })
    assert.equal(await projectOf(c2), projB)

    // 3) 显式传不同 projectId / 不同 cwd / 空串均拒绝且不建会话
    const beforeStarts = env.pi.sent('thread/start').length
    for (const bad of [
      { projectId: projA },
      { projectId: '' },
      { cwd: env.repo },
      { cwd: env.otherDir },
      { cwd: '' },
    ]) {
      const err = await client.fails(SESSION_TREE_METHOD.start, {
        parentThreadId: parentId,
        kind: 'fresh',
        title: '越界位置',
        prompt: '检查',
        wakeParent: false,
        ...bad,
      })
      assert.equal(err.code, -32602, JSON.stringify(bad))
    }
    assert.equal(env.pi.sent('thread/start').length, beforeStarts)

    // 4) 旧核心兼容：显式传与当前父完全一致的 projectId / cwd 接受但不覆盖服务端绑定与工作树派生
    const { threadId: c3 } = await client.call(SESSION_TREE_METHOD.start, {
      parentThreadId: parentId,
      kind: 'fresh',
      title: '旧入口同值兼容',
      prompt: '检查',
      wakeParent: false,
      projectId: projB,
      cwd: env.nested,
      worktree: true,
    })
    assert.equal(await projectOf(c3), projB)
    const wt = env.device.worktrees?.forThread(c3)
    assert.ok(wt, '工作树已创建')
    assert.equal(wt.subPath, 'src')
    assert.equal(lastChildStart(env.pi, c3).cwd, join(wt.path, 'src'))

    // 5) 区分度回归：普通父会话同引擎显式改型号未传强度仍走原 fitEffort；传 '' 不清除父设置
    const { threadId: c4 } = await client.call(SESSION_TREE_METHOD.start, {
      parentThreadId: parentId,
      kind: 'fresh',
      title: '普通改型号按fitEffort保留',
      prompt: '检查',
      wakeParent: false,
      model: 'pi-alt',
    })
    assert.deepEqual(lastChildStart(env.pi, c4), {
      cwd: env.nested,
      model: 'pi-alt',
      effort: 'xhigh',
    })
    const { threadId: c5 } = await client.call(SESSION_TREE_METHOD.start, {
      parentThreadId: parentId,
      kind: 'fresh',
      title: '普通改型号按fitEffort降默认',
      prompt: '检查',
      wakeParent: false,
      model: 'pi-low-only',
    })
    assert.deepEqual(lastChildStart(env.pi, c5), {
      cwd: env.nested,
      model: 'pi-low-only',
      effort: undefined,
    })
    const { threadId: c6 } = await client.call(SESSION_TREE_METHOD.start, {
      parentThreadId: parentId,
      kind: 'fresh',
      title: '普通空串不清除继承',
      prompt: '检查',
      wakeParent: false,
      model: '',
      effort: '',
    })
    assert.deepEqual(lastChildStart(env.pi, c6), {
      cwd: env.nested,
      model: 'pi-default',
      effort: 'xhigh',
    })
  } finally {
    await env.done()
  }
})

test('MANUAL-SPAWN-002：经理手动派出创建真实工作线、继承 dispatch、支持目标默认与跨引擎不串旧值及边界拦截', async () => {
  const env = threeEngineRig()
  try {
    const client = env.connect()
    await client.initialize(EXTENSIONS)
    const draft: ManagerCreateParams = {
      cwd: env.nested,
      harness: 'claude-code',
      model: 'claude-mgr',
      effort: 'medium',
      permission: ':workspace',
      name: '派线经理',
      scope: '验收手动派线',
      template: 'blank',
      rules: '',
      dispatch: {
        ...MANAGER_DEFAULT_DISPATCH,
        harness: 'pi',
        model: 'pi-fast',
        effort: 'xhigh',
        worktree: true,
        maxRunningLines: 8,
      },
      contact: { ...MANAGER_DEFAULT_CONTACT },
      firstTask: '',
    }
    const { manager, threadId: mgrThread } = await client.call(MANAGER_METHOD.create, draft)
    await until(() => env.claude.running(mgrThread), '经理首回合已开始')
    env.claude.end(mgrThread, 'completed', '就绪')

    // 1) 全缺省：继承 dispatch（pi / pi-fast / xhigh / worktree=true 且保留嵌套 src）+ 真实工作线
    const { threadId: inheritedId } = await client.call(SESSION_TREE_METHOD.start, {
      parentThreadId: mgrThread,
      kind: 'fresh',
      title: '默认工作线',
      prompt: '执行任务',
      wakeParent: true,
    })
    const inheritedCall = lastChildStart(env.pi, inheritedId)
    const wt = env.device.worktrees?.forThread(inheritedId)
    assert.ok(wt && wt.subPath === 'src')
    assert.deepEqual(inheritedCall, {
      cwd: join(wt.path, 'src'),
      model: 'pi-fast',
      effort: 'xhigh',
    })
    const board = (await client.call(MANAGER_METHOD.boardRead, { managerId: manager.id })).board
    assert.ok(
      board.lines.some((line: any) => line.threadId === inheritedId),
      '看板可见真实工作线',
    )
    const lineTools = (env.device.sessionTree.store.tools(inheritedId) ?? []).map(
      (t: any) => t.name,
    )
    assert.ok(lineTools.includes('litch_sessions') && !lineTools.includes('litch_manager'))
    env.pi.end(inheritedId, 'completed', '已完成')

    // 2) 当次覆写 worktree=false + 改型号且未给强度：不建工作树，不盲套上一模型 xhigh
    const { threadId: modelChangedId } = await client.call(SESSION_TREE_METHOD.start, {
      parentThreadId: mgrThread,
      kind: 'fresh',
      title: '改型号不套旧强度',
      prompt: '执行任务',
      wakeParent: false,
      model: 'pi-alt',
      worktree: false,
    })
    assert.equal(env.device.worktrees?.forThread(modelChangedId), null)
    assert.deepEqual(lastChildStart(env.pi, modelChangedId), {
      cwd: env.nested,
      model: 'pi-alt',
      effort: undefined,
    })
    env.pi.end(modelChangedId, 'completed', '完成')

    // 3) 经理根手动 fresh 传 model='' / effort='' 表示本次目标默认
    const { threadId: defaultModelId } = await client.call(SESSION_TREE_METHOD.start, {
      parentThreadId: mgrThread,
      kind: 'fresh',
      title: '目标默认模型',
      prompt: '执行任务',
      wakeParent: false,
      model: '',
      worktree: false,
    })
    assert.deepEqual(lastChildStart(env.pi, defaultModelId), {
      cwd: env.nested,
      model: undefined,
      effort: undefined,
    })
    env.pi.end(defaultModelId, 'completed', '完成')

    const { threadId: defaultEffortId } = await client.call(SESSION_TREE_METHOD.start, {
      parentThreadId: mgrThread,
      kind: 'fresh',
      title: '目标默认强度',
      prompt: '执行任务',
      wakeParent: false,
      effort: '',
      worktree: false,
    })
    assert.deepEqual(lastChildStart(env.pi, defaultEffortId), {
      cwd: env.nested,
      model: 'pi-fast',
      effort: undefined,
    })
    env.pi.end(defaultEffortId, 'completed', '完成')

    // 4) 跨引擎切到 codex（第三方）不传模型/强度：不串 pi-fast / xhigh
    const { threadId: crossId } = await client.call(SESSION_TREE_METHOD.start, {
      parentThreadId: mgrThread,
      harness: 'codex',
      kind: 'fresh',
      title: '跨到 codex',
      prompt: '执行任务',
      wakeParent: false,
      worktree: false,
    })
    assert.deepEqual(lastChildStart(env.codex, crossId), {
      cwd: env.nested,
      model: undefined,
      effort: undefined,
    })
    env.codex.end(crossId, 'completed', '完成')

    // 5) 改回经理自身引擎 claude-code：不串 pi-fast / xhigh，未传时回退经理自身配置；显式 '' 走目标默认
    const { threadId: backMgrId } = await client.call(SESSION_TREE_METHOD.start, {
      parentThreadId: mgrThread,
      harness: 'claude-code',
      kind: 'fresh',
      title: '改回经理引擎',
      prompt: '执行任务',
      wakeParent: false,
      worktree: false,
    })
    assert.deepEqual(lastChildStart(env.claude, backMgrId), {
      cwd: env.nested,
      model: 'claude-mgr',
      effort: 'medium',
    })
    env.claude.end(backMgrId, 'completed', '完成')

    const { threadId: backDefaultId } = await client.call(SESSION_TREE_METHOD.start, {
      parentThreadId: mgrThread,
      harness: 'claude-code',
      kind: 'fresh',
      title: '改回经理引擎目标默认',
      prompt: '执行任务',
      wakeParent: false,
      model: '',
      effort: '',
      worktree: false,
    })
    assert.deepEqual(lastChildStart(env.claude, backDefaultId), {
      cwd: env.nested,
      model: undefined,
      effort: undefined,
    })
    env.claude.end(backDefaultId, 'completed', '完成')

    // 6) 越界拦截：越权、改目录、非 claude 经理 fork、经理结束
    const permErr = await client.fails(SESSION_TREE_METHOD.start, {
      parentThreadId: mgrThread,
      kind: 'fresh',
      title: '越权',
      prompt: '执行',
      wakeParent: false,
      permission: ':danger-full-access',
    })
    assert.equal(permErr.code, -32602)

    const dirErr = await client.fails(SESSION_TREE_METHOD.start, {
      parentThreadId: mgrThread,
      kind: 'fresh',
      title: '改目录',
      prompt: '执行',
      wakeParent: false,
      cwd: env.otherDir,
    })
    assert.equal(dirErr.code, -32602)

    // 另建 pi 经理验证非 claude 经理禁止 fork
    const { threadId: piMgrThread } = await client.call(MANAGER_METHOD.create, {
      ...draft,
      harness: 'pi',
      model: 'pi-fast',
      effort: 'high',
      name: 'Pi 经理',
      dispatch: { ...MANAGER_DEFAULT_DISPATCH, worktree: false },
    })
    await until(() => env.pi.running(piMgrThread), 'Pi 经理首回合')
    env.pi.end(piMgrThread, 'completed', '就绪')
    const forkErr = await client.fails(SESSION_TREE_METHOD.start, {
      parentThreadId: piMgrThread,
      harness: 'pi',
      kind: 'fork',
      title: '禁止分叉',
      prompt: '执行',
      wakeParent: false,
    })
    assert.equal(forkErr.code, -32602)

    // 结束经理后禁止再派工作线
    await client.call(MANAGER_METHOD.end, { managerId: manager.id })
    const endedErr = await client.fails(SESSION_TREE_METHOD.start, {
      parentThreadId: mgrThread,
      kind: 'fresh',
      title: '已结束经理派线',
      prompt: '执行',
      wakeParent: false,
      worktree: false,
    })
    assert.equal(endedErr.code, -32600)
    assert.equal((endedErr.data as { litch?: string } | undefined)?.litch, 'managerEnded')

    // 经理 reset 期间及历史只读线程禁止手动派工作线
    const { manager: piMgr } = await client.call(MANAGER_METHOD.list, {}).then((res: any) => ({
      manager: res.managers.find((one: any) => one.threadId === piMgrThread),
    }))
    env.device.managers.store.saveReset({
      managerId: piMgr.id,
      oldThreadId: piMgrThread,
      phase: 'waiting',
      applied: null,
    })
    const resetHeldErr = await client.fails(SESSION_TREE_METHOD.start, {
      parentThreadId: piMgrThread,
      kind: 'fresh',
      title: '重置冻结期派线',
      prompt: '执行',
      wakeParent: false,
      worktree: false,
    })
    assert.equal((resetHeldErr.data as { litch?: string } | undefined)?.litch, 'managerResetBusy')

    // 历史旧经理线程禁止手动派工作线（走真实 finishRebind 写入 manager_history）
    const storedPiMgr = env.device.managers.store.manager(piMgr.id)
    assert.ok(storedPiMgr)
    env.device.managers.store.finishRebind({
      managerId: piMgr.id,
      oldThreadId: piMgrThread,
      phase: 'applying',
      applied: null,
      committed: {
        manager: { ...storedPiMgr, threadId: 'pi-rebound-thread' },
        input: '接班完成',
      },
    })
    const oldThreadErr = await client.fails(SESSION_TREE_METHOD.start, {
      parentThreadId: piMgrThread,
      kind: 'fresh',
      title: '旧经理线程派线',
      prompt: '执行',
      wakeParent: false,
      worktree: false,
    })
    assert.equal(oldThreadErr.code, -32600)
    assert.match(oldThreadErr.message, /read-only/i)
  } finally {
    await env.done()
  }
})

test('MANUAL-SPAWN-003：自动派线与提案接受不回退（仍允许自定义 cwd/projectId，且跨引擎不串 dispatch 旧值）', async () => {
  const env = threeEngineRig()
  try {
    const client = env.connect()
    await client.initialize(EXTENSIONS, { litchClientTools: { namespaces: ['litch_echo'] } })
    const projB = (
      await client.call('project/create', {
        idempotencyKey: 'ms-prop-b',
        name: '提案目标项目',
        roots: [{ path: env.otherDir }],
      })
    ).project.id as string
    const created = await client.call('thread/start', {
      harness: 'pi',
      cwd: env.nested,
      dynamicTools: [ECHO_SPEC, SESSION_TOOLS],
    })
    const parentId = created.thread.id as string
    await client.call('turn/start', { threadId: parentId, input: text('派线并提提案') })

    // 自动工具 litch_sessions.start 带自定义 cwd 且同引擎改型号未传强度：不受手动锁定与经理收窄规则影响
    const auto = resultOf(
      (
        await env.pi.callTool(parentId, SESSIONS, 'start', {
          title: '自动派线带目录',
          ...brief('自动派线带目录'),
          cwd: env.otherDir,
          model: 'pi-alt',
          initiation: 'user_asked',
        })
      )?.answer,
    )
    assert.ok(auto.thread_id)
    assert.deepEqual(lastChildStart(env.pi, auto.thread_id), {
      cwd: env.otherDir,
      model: 'pi-alt',
      effort: 'xhigh',
    })

    // 提案接受 overrides 传 cwd / projectId 且改型号未传强度：不受手动锁定与经理收窄规则影响
    const proposed = resultOf(
      (
        await env.pi.callTool(parentId, SESSIONS, 'start', {
          title: '提案改位置',
          ...brief('提案改位置'),
          initiation: 'propose',
        })
      )?.answer,
    )
    const { threadId: acceptedId } = await client.call(SESSION_TREE_METHOD.proposalAccept, {
      proposalId: proposed.proposal_id,
      threadId: parentId,
      overrides: { cwd: env.otherDir, projectId: projB, model: 'pi-alt' },
    })
    const readAccepted = await client.call('thread/read', {
      threadId: acceptedId,
      includeTurns: false,
    })
    assert.equal(readAccepted.thread.projectId, projB)
    assert.deepEqual(lastChildStart(env.pi, acceptedId), {
      cwd: env.otherDir,
      model: 'pi-alt',
      effort: 'xhigh',
    })
  } finally {
    await env.done()
  }
})
