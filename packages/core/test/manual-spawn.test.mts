// 手动派出（session.spawn）：核心去缓存 projectId 透传与显式位置拦截、目标默认 '' 透传、
// 不误伤 proposal.accept，以及 Mock 核心与真实设备保持一致（经理 dispatch 继承/覆写/跨引擎/边界与改名同步）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type ChannelError,
  connectChannel,
  createMockCore,
  createPortPair,
  keys,
  type ManagersView,
  type ManagerView,
  type SessionSummary,
  type SessionView,
  serveChannel,
} from '../src/index.mjs'
import { deviceWorld } from './device-world.mjs'
import { harness } from './fake-device.mjs'
import { thread } from './fixtures.mjs'
import { fakeClock, settle } from './helpers.mjs'

async function failureOf(work: Promise<unknown>): Promise<ChannelError> {
  try {
    await work
  } catch (error) {
    return error as ChannelError
  }
  assert.fail('预期拒绝但成功了')
}

test('核心：session.spawn 不透传缓存 projectId、拒绝显式位置、保留目标默认空串且不误伤 proposal.accept', async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const codex = harness('codex', {
    threads: [thread({ id: 'p', cwd: '/repo/src', projectId: 'proj-cached' } as never)],
  })
  const world = deviceWorld([codex, harness('pi')], {
    prepare: (device) => {
      device.extensions.push('sessionTree', 'deviceWorkspaces')
    },
    extra: {
      'project/list': () => ({
        data: [
          {
            id: 'proj-cached',
            name: '旧缓存项目',
            roots: [{ path: '/repo' }],
            metadata: {},
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'proj-other',
            name: '另一个项目',
            roots: [{ path: '/other' }],
            metadata: {},
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        nextCursor: null,
      }),
      'litch/session/start': (params) => {
        calls.push({ method: 'litch/session/start', params: params as Record<string, unknown> })
        const id = `child-${calls.length}`
        codex.threads.push(thread({ id, cwd: '/repo/src', projectId: 'proj-cached' } as never))
        return { threadId: id }
      },
      'litch/sessionProposal/accept': (params) => {
        calls.push({
          method: 'litch/sessionProposal/accept',
          params: params as Record<string, unknown>,
        })
        codex.threads.push(
          thread({ id: 'prop-child', cwd: '/other', projectId: 'proj-other' } as never),
        )
        return { threadId: 'prop-child' }
      },
    },
  })
  world.core.start()
  try {
    await settle()
    // 1) 不传 workspaceId/cwd：即使本地缓存了 parent.projectId，发往 litch/session/start 也不带 projectId/cwd
    await world.command('session.spawn', {
      parentId: 'p',
      kind: 'fresh',
      title: '默认派生',
      prompt: '去做',
      wakeParent: false,
    })
    const first = calls.find((entry) => entry.method === 'litch/session/start')?.params
    assert.ok(first)
    assert.equal('projectId' in first, false)
    assert.equal('cwd' in first, false)
    assert.equal('model' in first, false)
    assert.equal('effort' in first, false)

    // 2) 显式传 model: '' / effort: '' 原样透传给设备（目标默认语义）
    await world.command('session.spawn', {
      parentId: 'p',
      kind: 'fresh',
      title: '目标默认',
      prompt: '去做',
      wakeParent: false,
      model: '',
      effort: '',
    })
    const second = calls.filter((entry) => entry.method === 'litch/session/start').at(-1)?.params
    assert.equal(second?.model, '')
    assert.equal(second?.effort, '')

    // 3) 显式传 workspaceId 或 cwd：核心直接拒绝且不发 RPC
    const before = calls.length
    for (const bad of [
      { workspaceId: 'proj-other' },
      { workspaceId: 'proj-cached' },
      { cwd: '/other' },
    ]) {
      const err = await failureOf(
        world.command('session.spawn', {
          parentId: 'p',
          kind: 'fresh',
          title: '越界',
          prompt: '去做',
          wakeParent: false,
          ...bad,
        }),
      )
      assert.equal(err.code, 'rejected')
    }
    assert.equal(calls.length, before)

    // 4) proposal.accept 仍正常透传 overrides.projectId 与 overrides.cwd
    await world.command('session.proposal.accept', {
      sessionId: 'p',
      proposalId: 'pr1',
      overrides: { workspaceId: 'proj-other', cwd: '/other' },
    })
    const accept = calls.find((entry) => entry.method === 'litch/sessionProposal/accept')
      ?.params as {
      overrides?: Record<string, unknown>
    }
    assert.equal(accept?.overrides?.projectId, 'proj-other')
    assert.equal(accept?.overrides?.cwd, '/other')
  } finally {
    world.core.stop()
  }
})

test('Mock：手动派出锁定位置、经理 dispatch 继承/目标默认/跨引擎/边界拦截与改名同步一致', async () => {
  const time = fakeClock(1_700_000_000_000)
  const core = createMockCore({ clock: time.clock, lang: 'zh-CN' })
  const [clientPort, serverPort] = createPortPair()
  const stop = serveChannel(serverPort, core, { clock: time.clock })
  const channel = connectChannel(clientPort)
  const readSession = async (sessionId: string): Promise<SessionView> => {
    let view: SessionView | undefined
    const off = channel.subscribe(
      { kind: 'session', deviceId: 'local', sessionId },
      {
        snapshot: (data) => {
          view = data as SessionView
        },
        delta() {},
        error(error) {
          throw error
        },
      },
    )
    await settle()
    off()
    assert.ok(view)
    return view
  }
  const readManagers = async (): Promise<ManagerView[]> => {
    let list: ManagerView[] = []
    const off = channel.subscribe(
      { kind: 'managers', deviceId: 'local' },
      {
        snapshot: (data) => {
          list = (data as ManagersView).managers
        },
        delta() {},
        error(error) {
          throw error
        },
      },
    )
    await settle()
    off()
    return list
  }
  try {
    // 1) 普通父会话拒绝显式 workspaceId / cwd
    for (const bad of [{ workspaceId: 'w1' }, { cwd: '/tmp/other' }]) {
      const err = await failureOf(
        channel.command('session.spawn', {
          deviceId: 'local',
          parentId: 's6',
          kind: 'fresh',
          title: '拒改位置',
          prompt: '去做',
          wakeParent: false,
          ...bad,
        }),
      )
      assert.equal(err.code, 'rejected')
    }

    // 1b) 区分度回归：普通父会话同引擎改型号未传强度仍继承父强度，传 '' 不清除父设置
    await channel.command('session.configure', {
      deviceId: 'local',
      sessionId: 's6',
      settings: { model: 'claude-custom-parent', effort: 'xhigh' },
    })
    const { sessionId: plainModelChangedId } = (await channel.command('session.spawn', {
      deviceId: 'local',
      parentId: 's6',
      kind: 'fresh',
      title: '普通父改型号保留父强度',
      prompt: '检查',
      wakeParent: false,
      model: 'claude-alt-model',
    })) as { sessionId: string }
    const plainModelChanged = await readSession(plainModelChangedId)
    assert.equal(plainModelChanged.settings.model, 'claude-alt-model')
    assert.equal(plainModelChanged.settings.effort, 'xhigh')

    const { sessionId: plainEmptyId } = (await channel.command('session.spawn', {
      deviceId: 'local',
      parentId: 's6',
      kind: 'fresh',
      title: '普通父空串不清除继承',
      prompt: '检查',
      wakeParent: false,
      model: '',
      effort: '',
    })) as { sessionId: string }
    const plainEmpty = await readSession(plainEmptyId)
    assert.equal(plainEmpty.settings.model, 'claude-custom-parent')
    assert.equal(plainEmpty.settings.effort, 'xhigh')

    // 2) 创建经理（claude-code / dispatch -> dsh，均支持三档权限）并核验继承、改型号、目标默认 ''、跨引擎
    const { manager, threadId: mgrThread } = (await channel.command('managers.create', {
      deviceId: 'local',
      manager: {
        name: '模拟派线经理',
        scope: '验证派线',
        cwd: '/Users/dev/codex-harness-adapter',
        harness: 'claude-code',
        model: 'claude-sonnet-4-6',
        effort: 'medium',
        permission: ':workspace',
        template: 'blank',
        dispatch: {
          harness: 'dsh',
          model: 'dsh-dispatch-model',
          effort: 'high',
          worktree: false,
          merge: 'manager',
          maxRunningLines: 4,
        },
        contact: { desktopNotification: true, unanswered: 'wait' },
        rules: '',
        firstTask: '',
      },
    })) as { manager: ManagerView; threadId: string }

    const { sessionId: inheritedId } = (await channel.command('session.spawn', {
      deviceId: 'local',
      parentId: mgrThread,
      kind: 'fresh',
      title: '继承 dispatch',
      prompt: '检查',
      wakeParent: false,
    })) as { sessionId: string }
    const inherited = await readSession(inheritedId)
    assert.equal(inherited.harness, 'dsh')
    assert.equal(inherited.settings.model, 'dsh-dispatch-model')
    assert.equal(inherited.settings.effort, 'high')

    // 改型号未给强度：不盲套 'high'
    const { sessionId: modelChangedId } = (await channel.command('session.spawn', {
      deviceId: 'local',
      parentId: mgrThread,
      kind: 'fresh',
      title: '改型号',
      prompt: '检查',
      wakeParent: false,
      model: 'dsh-other-model',
    })) as { sessionId: string }
    const modelChanged = await readSession(modelChangedId)
    assert.equal(modelChanged.settings.model, 'dsh-other-model')
    assert.notEqual(modelChanged.settings.effort, 'high')

    // 显式 ''：目标默认
    const { sessionId: targetDefaultId } = (await channel.command('session.spawn', {
      deviceId: 'local',
      parentId: mgrThread,
      kind: 'fresh',
      title: '目标默认',
      prompt: '检查',
      wakeParent: false,
      model: '',
      effort: '',
    })) as { sessionId: string }
    const targetDefault = await readSession(targetDefaultId)
    assert.notEqual(targetDefault.settings.model, 'dsh-dispatch-model')
    assert.notEqual(targetDefault.settings.effort, 'high')

    // 改回经理引擎 claude-code 不传模型/强度：不串 dsh-dispatch-model / high，回退经理自身设置
    const { sessionId: backId } = (await channel.command('session.spawn', {
      deviceId: 'local',
      parentId: mgrThread,
      harness: 'claude-code',
      kind: 'fresh',
      title: '改回经理引擎',
      prompt: '检查',
      wakeParent: false,
    })) as { sessionId: string }
    const back = await readSession(backId)
    assert.equal(back.harness, 'claude-code')
    assert.equal(back.settings.model, 'claude-sonnet-4-6')
    assert.equal(back.settings.effort, 'medium')

    // 改名同步 manager.name
    await channel.command('session.rename', {
      deviceId: 'local',
      sessionId: mgrThread,
      title: '改名后经理',
    })
    assert.equal((await readManagers()).find((m) => m.id === manager.id)?.name, '改名后经理')

    // 结束后禁止派子线
    await channel.command('managers.end', { deviceId: 'local', managerId: manager.id })
    const endedErr = await failureOf(
      channel.command('session.spawn', {
        deviceId: 'local',
        parentId: mgrThread,
        kind: 'fresh',
        title: '已结束',
        prompt: '检查',
        wakeParent: false,
      }),
    )
    assert.equal(endedErr.code, 'rejected')

    // 非 claude 经理禁止 fork
    const { threadId: codexMgrThread } = (await channel.command('managers.create', {
      deviceId: 'local',
      manager: {
        name: 'Codex 经理',
        scope: '验证 fork 边界',
        cwd: '/Users/dev/codex-harness-adapter',
        harness: 'codex',
        model: null,
        effort: null,
        template: 'blank',
        dispatch: {
          harness: null,
          model: null,
          effort: null,
          worktree: false,
          merge: 'manager',
          maxRunningLines: 4,
        },
        contact: { desktopNotification: true, unanswered: 'wait' },
        rules: '',
        firstTask: '',
      },
    })) as { manager: ManagerView; threadId: string }
    const forkErr = await failureOf(
      channel.command('session.spawn', {
        deviceId: 'local',
        parentId: codexMgrThread,
        harness: 'codex',
        kind: 'fork',
        title: '禁止分叉',
        prompt: '检查',
        wakeParent: false,
      }),
    )
    assert.equal(forkErr.code, 'rejected')
    // 顺手确认类型导出未被破坏
    assert.ok(keys.manager('local', manager.id))
    const _: SessionSummary | null = null
    assert.equal(_, null)
  } finally {
    stop()
    channel.close()
  }
})
