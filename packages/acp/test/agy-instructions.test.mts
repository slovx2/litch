import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  PRESENTATION_RULES,
  PRESENTATION_SPEC,
} from '../../protocol/src/client-tools-presentation.mjs'
import {
  AGY_MANAGER_TAKEOVER,
  RESUME_TOOLS_CHANGED,
  RESUME_TOOLS_READ,
} from '../../protocol/src/resume-tools.mjs'
import {
  TOOL_SUMMARY_NAMESPACE,
  TOOL_SUMMARY_ZH_CN,
  toolSummarySpec,
} from '../../protocol/src/tool-summary-language.mjs'
import { AGY_WAIT_RULE } from '../src/agy-shell.mjs'
import { capabilitiesOf } from '../src/declaration.mjs'
import { AcpServer } from '../src/server.mjs'
import { SYSTEM_PROMPT_META, SYSTEM_PROMPT_OVERLAY } from '../src/session-instructions.mjs'
import { client, type Isolated, isolate, type Scene, text, turn, violations } from './client.mjs'

// Litch 的会话规矩交给 agy（session-instructions.mts）：握手声明了 _meta.antigravity.systemPrompt.append 的，
// 建会话时放进 _meta、接上时只给没存下的会话带；没声明的（旧版）照旧放在 MCP 服务的 instructions 里。

const APPEND_CAPS = JSON.stringify({
  loadSession: true,
  promptCapabilities: { image: true, embeddedContext: true, audio: false },
  sessionCapabilities: { list: {}, resume: {} },
  _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
})
const OLD_CAPS = JSON.stringify({
  loadSession: true,
  promptCapabilities: { image: true, embeddedContext: true, audio: false },
  sessionCapabilities: { list: {}, resume: {} },
})

const MANAGER = {
  type: 'namespace',
  name: 'litch_manager',
  description: '经理看板。',
  instructions: '你是经理：先读看板。',
  tools: [
    { type: 'function', name: 'summary', description: '看板摘要', inputSchema: { type: 'object' } },
  ],
}
const RULES = `# Tool instructions: litch_manager\n你是经理：先读看板。\n\n# Tool instructions: litch_presentation\n${PRESENTATION_RULES}`
const WAIT = `# Tool instructions: litch_shell\n${AGY_WAIT_RULE}`

function agy(isolated: Isolated, caps: string): Scene {
  const env = {
    ...isolated.env,
    CHA_ACP_AGENT: 'agy',
    CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
    CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
    CHA_BACKGROUND_SHELL: '0',
    FAKE_ACP_CAPS: caps,
    ...(isolated.env.FAKE_ACP_SKIP_MCP === '1' ? { FAKE_ACP_SKIP_MCP: '1' } : {}),
  }
  const server = new AcpServer(isolated.home, env)
  return { ...isolated, env, server, desktop: client(server) }
}

async function open(s: Scene): Promise<void> {
  await s.desktop.call('initialize', { capabilities: { litchExtensions: ['threadCapabilities'] } })
}

/** 假 agent 每次挂上 MCP 服务时记的那一行 */
async function mounts(s: Isolated): Promise<any[]> {
  const raw = await readFile(join(s.root, 'agent-messages.jsonl'), 'utf8').catch(() => '')
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.mcp)
    .map((entry) => entry.mcp)
}

const sent = async (s: Isolated, method: string) =>
  (await s.received()).filter((m) => m.method === method)

test('握手的 _meta.antigravity.systemPrompt.append 认成能力；缺的、形状不对的按没有', () => {
  assert.equal(
    capabilitiesOf(JSON.parse(`{"agentCapabilities":${APPEND_CAPS}}`)).systemPromptAppend,
    true,
  )
  assert.equal(
    capabilitiesOf({ agentCapabilities: JSON.parse(OLD_CAPS) }).systemPromptAppend,
    false,
  )
  assert.equal(
    capabilitiesOf({
      agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: 'yes' } } } },
    }).systemPromptAppend,
    false,
  )
})

test('agy 声明了追加系统提示与接回：采用空底座建会话，规矩经 session/resume 注入 TurnOverlay 且换进程接回仍带最新规矩', async () => {
  const isolated = await isolate()
  let s = agy(isolated, APPEND_CAPS)
  try {
    await open(s)
    const { thread } = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      dynamicTools: [MANAGER, PRESENTATION_SPEC],
    })
    const [created] = await sent(s, 'session/new')
    // 空底座：session/new 不写入 _meta，避免把易变指令落盘到会话底座
    assert.equal(created.params._meta, undefined)
    const [initialOverlay] = await sent(s, 'session/resume')
    assert.equal(initialOverlay.params.sessionId, thread.id)
    assert.deepEqual(initialOverlay.params._meta, {
      antigravity: { systemPrompt: { append: `${WAIT}\n\n${RULES}` } },
    })
    // 工具照挂，规矩不再放在 MCP 服务里
    const mounted = (await mounts(s)).filter((entry) => entry.sessionId === thread.id)
    assert.deepEqual(mounted.at(-1).servers, [
      { name: created.params.mcpServers[0].name, instructions: null, tools: ['manager_summary'] },
    ])
    // 只有规矩、没有工具的会话：不挂 MCP 服务，规矩经 TurnOverlay 注入
    await s.desktop.call('thread/start', { cwd: s.cwd, dynamicTools: [PRESENTATION_SPEC] })
    const plain = (await sent(s, 'session/new')).at(-1)
    assert.deepEqual(plain.params.mcpServers, [])
    assert.equal(plain.params._meta, undefined)
    assert.equal(
      (await sent(s, 'session/resume')).at(-1).params._meta.antigravity.systemPrompt.append,
      `${WAIT}\n\n# Tool instructions: litch_presentation\n${PRESENTATION_RULES}`,
    )
    // 即使后台工具关了，普通 agy 会话也会经 TurnOverlay 收到登记失败时怎么办。
    await s.desktop.call('thread/start', { cwd: s.cwd })
    assert.equal((await sent(s, 'session/new')).at(-1).params._meta, undefined)
    assert.equal(
      (await sent(s, 'session/resume')).at(-1).params._meta.antigravity.systemPrompt.append,
      WAIT,
    )
    await s.server.close()

    // 适配器重启：空底座会话每次接回都经 session/resume 注入最新完整 TurnOverlay
    s = agy(isolated, APPEND_CAPS)
    await open(s)
    await s.desktop.call('thread/resume', { threadId: thread.id })
    assert.equal((await turn(s, thread.id, text('hello'))).status, 'completed')
    const resumed = (await sent(s, 'session/resume')).at(-1)
    assert.equal(resumed.params.sessionId, thread.id)
    assert.deepEqual(resumed.params._meta, {
      antigravity: { systemPrompt: { append: `${WAIT}\n\n${RULES}` } },
    })
    assert.match(resumed.params.mcpServers[0]?.name, /^litch_[0-9a-f]{12}$/)
    assert.equal(resumed.params.mcpServers[0]?.name, created.params.mcpServers[0]?.name)
    assert.deepEqual([...violations], [])
  } finally {
    await s.server.close()
    await isolated.restore()
  }
})

test('旧版 agy 没声明：规矩照旧放在 MCP 服务的 instructions 里；升级之后接回这类会话时每次都带', async () => {
  const isolated = await isolate()
  let s = agy(isolated, OLD_CAPS)
  try {
    await open(s)
    const { thread } = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      dynamicTools: [MANAGER, PRESENTATION_SPEC],
    })
    const [created] = await sent(s, 'session/new')
    assert.equal(created.params._meta, undefined)
    const mounted = (await mounts(s)).filter((entry) => entry.sessionId === thread.id)
    assert.deepEqual(mounted.at(-1).servers, [
      { name: created.params.mcpServers[0].name, instructions: RULES, tools: ['manager_summary'] },
    ])
    assert.equal((await turn(s, thread.id, text('hello'))).status, 'completed')
    await s.server.close()

    // agy 升级到声明了的版本：建会话时没存下规矩，接上时带（只管这一次接上），两次接上都带
    for (let round = 0; round < 2; round++) {
      s = agy(isolated, APPEND_CAPS)
      await open(s)
      await s.desktop.call('thread/resume', { threadId: thread.id })
      assert.equal((await turn(s, thread.id, text('hello'))).status, 'completed')
      const resumed = (await sent(s, 'session/resume')).at(-1)
      assert.deepEqual(resumed.params._meta, {
        antigravity: { systemPrompt: { append: `${WAIT}\n\n${RULES}` } },
      })
      const again = (await mounts(s)).filter((entry) => entry.sessionId === thread.id)
      assert.equal(again.at(-1).servers[0].instructions, null)
      if (round === 0) await s.server.close()
    }
    assert.equal((await sent(s, 'session/resume')).length, 2)
    assert.deepEqual([...violations], [])
  } finally {
    await s.server.close()
    await isolated.restore()
  }
})

test('Antigravity 经理在桥未绑定或 agent 不读取工具清单时拒绝创建', async () => {
  const work = await isolate()
  const originalTmp = process.env.TMPDIR
  const first = agy(work, APPEND_CAPS)
  try {
    await open(first)
    process.env.TMPDIR = join(work.root, 'missing')
    await assert.rejects(
      first.desktop.call('thread/start', { cwd: work.cwd, dynamicTools: [MANAGER] }),
      /could not start its MCP bridge/,
    )
    assert.equal((await sent(first, 'session/new')).length, 0)
  } finally {
    if (originalTmp === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = originalTmp
    await first.server.close()
  }
  work.env.FAKE_ACP_SKIP_MCP = '1'
  const second = agy(work, APPEND_CAPS)
  try {
    await open(second)
    await assert.rejects(
      second.desktop.call('thread/start', { cwd: work.cwd, dynamicTools: [MANAGER] }),
      /did not read the Litch MCP tool list/,
    )
    assert.equal((await sent(second, 'session/new')).length, 1)
    const list = await second.desktop.call('thread/list', { cwd: work.cwd })
    // 假 agent 的原生历史可以留有未完成建连的记录；Litch 没有保存会话或报告工具装好。
    assert.ok(!second.server.clientTools.raw(list.data[0]?.id ?? ''))
  } finally {
    await second.server.close()
    await work.restore()
  }
})

test('Antigravity 接班只确认已读取且具备规则的经理桥，返回完整快照与有效权限', async () => {
  const work = await isolate()
  const modern = agy(work, APPEND_CAPS)
  try {
    await open(modern)
    const runtime = await modern.desktop.call('runtime/info', {})
    assert.ok(runtime.capabilities.includes(AGY_MANAGER_TAKEOVER))
    const { thread } = await modern.desktop.call('thread/start', {
      cwd: work.cwd,
      dynamicTools: [MANAGER],
      permissions: ':danger-full-access',
    })
    const snapshot = await modern.desktop.call(RESUME_TOOLS_READ, {
      threadId: thread.id,
      verifyManager: true,
    })
    assert.deepEqual(snapshot.dynamicTools, [MANAGER])
    assert.equal(snapshot.overlay, true)
    assert.equal(snapshot.restricted, false)
    assert.equal(snapshot.managerConfirmed, true)
    assert.deepEqual(snapshot.activePermissionProfile, {
      id: ':danger-full-access',
      extends: null,
    })
    assert.equal(snapshot.approvalPolicy, 'never')
    assert.equal(typeof snapshot.instance, 'string')
    assert.equal(snapshot.revision, 0)
    const ordinary = await modern.desktop.call('thread/start', { cwd: work.cwd })
    const ordinarySnapshot = await modern.desktop.call(RESUME_TOOLS_READ, {
      threadId: ordinary.thread.id,
    })
    assert.equal(ordinarySnapshot.overlay, true)
    assert.equal(ordinarySnapshot.managerConfirmed, false)
    await assert.rejects(
      modern.desktop.call(RESUME_TOOLS_READ, { threadId: ordinary.thread.id, verifyManager: true }),
      /did not confirm/,
    )
  } finally {
    await modern.server.close()
    await work.restore()
  }
})

test('没有系统提示追加能力的旧 Antigravity 不宣告或确认经理接班', async () => {
  const work = await isolate()
  const legacy = agy(work, OLD_CAPS)
  try {
    await open(legacy)
    const oldRuntime = await legacy.desktop.call('runtime/info', {})
    assert.ok(!oldRuntime.capabilities.includes(AGY_MANAGER_TAKEOVER))
    const old = await legacy.desktop.call('thread/start', {
      cwd: work.cwd,
      dynamicTools: [MANAGER],
    })
    const snapshot = await legacy.desktop.call(RESUME_TOOLS_READ, { threadId: old.thread.id })
    assert.equal(snapshot.overlay, false)
    assert.equal(snapshot.restricted, true)
    assert.equal(snapshot.managerConfirmed, false)
    await assert.rejects(
      legacy.desktop.call(RESUME_TOOLS_READ, { threadId: old.thread.id, verifyManager: true }),
      /did not confirm/,
    )
  } finally {
    await legacy.server.close()
    await work.restore()
  }
})

test('空底座 agy 会话：改规则同进程热更 TurnOverlay，改工具安全换进程重挂同名 MCP；存量旧会话拒绝原地覆盖', async () => {
  const work = await isolate()
  const s = agy(work, APPEND_CAPS)
  try {
    await s.desktop.call('initialize', {
      capabilities: { litchExtensions: ['threadCapabilities', 'clientTools'] },
    })
    const { thread } = await s.desktop.call('thread/start', {
      cwd: work.cwd,
      dynamicTools: [MANAGER, PRESENTATION_SPEC],
    })
    const beforeSnapshot = await s.desktop.call(RESUME_TOOLS_READ, { threadId: thread.id })
    assert.equal(beforeSnapshot.overlay, true)
    assert.equal(beforeSnapshot.revision, 0)
    const createdBridge = (await sent(s, 'session/new'))[0]?.params?.mcpServers?.[0]?.name
    assert.match(createdBridge, /^litch_[0-9a-f]{12}$/)
    const initialGen = s.server.live.get(thread.id)?.generation
    assert.ok(initialGen && initialGen > 0)
    const resumesBefore = (await sent(s, 'session/resume')).length

    // 1. 传入完全相同的 dynamicTools：无变更即 no-op，不发 session/resume，不递增 revision
    await s.desktop.call('thread/resume', {
      threadId: thread.id,
      dynamicTools: [MANAGER, PRESENTATION_SPEC],
    })
    assert.equal((await sent(s, 'session/resume')).length, resumesBefore)
    assert.equal((await s.desktop.call(RESUME_TOOLS_READ, { threadId: thread.id })).revision, 0)

    // 2. 仅修改 instructions（工具 schema 不变）：同进程调用一次 session/resume 覆写 TurnOverlay，不换进程
    const updatedRule = { ...MANAGER, instructions: '你是经理：新规则 V2。' }
    await s.desktop.call('thread/resume', {
      threadId: thread.id,
      dynamicTools: [updatedRule, PRESENTATION_SPEC],
    })
    const resumesAfterRule = await sent(s, 'session/resume')
    assert.equal(resumesAfterRule.length, resumesBefore + 1)
    assert.equal(s.server.live.get(thread.id)?.generation, initialGen, '仅改规则不换进程')
    assert.match(resumesAfterRule.at(-1).params._meta.antigravity.systemPrompt.append, /新规则 V2/)
    assert.doesNotMatch(
      resumesAfterRule.at(-1).params._meta.antigravity.systemPrompt.append,
      /先读看板/,
    )
    assert.ok(
      s.desktop.notifications.some(
        (n) =>
          n.method === RESUME_TOOLS_CHANGED &&
          n.params.threadId === thread.id &&
          n.params.revision === 1,
      ),
    )

    // 3. 工具集新增工具（schema 变化）：安全 retire 换新进程重挂同名 MCP 桥并刷新 TurnOverlay
    const upgradedTools = {
      ...updatedRule,
      instructions: '你是经理：工具升级 V3。',
      tools: [
        ...MANAGER.tools,
        {
          type: 'function',
          name: 'board_list',
          description: '列出看板',
          inputSchema: { type: 'object' },
        },
      ],
    }
    await s.desktop.call('thread/resume', {
      threadId: thread.id,
      dynamicTools: [upgradedTools, PRESENTATION_SPEC],
    })
    const nextGen = s.server.live.get(thread.id)?.generation
    assert.ok(nextGen && nextGen > initialGen, '工具集变化应切换到新 agy 进程')
    const latestMount = (await mounts(s)).filter((entry) => entry.sessionId === thread.id).at(-1)
    assert.equal(latestMount.servers[0].name, createdBridge, '换进程后仍挂同名 MCP 桥')
    assert.deepEqual(latestMount.servers[0].tools, ['manager_summary', 'manager_board_list'])
    const latestResume = (await sent(s, 'session/resume')).at(-1)
    assert.match(latestResume.params._meta.antigravity.systemPrompt.append, /工具升级 V3/)
    assert.equal((await s.desktop.call(RESUME_TOOLS_READ, { threadId: thread.id })).revision, 2)

    // 4. 模拟存量旧会话（SYSTEM_PROMPT_META = true，无 SYSTEM_PROMPT_OVERLAY）：拒绝原地覆盖
    s.server.store.deleteMeta(SYSTEM_PROMPT_OVERLAY, thread.id)
    s.server.store.setMeta(SYSTEM_PROMPT_META, thread.id, true)
    const legacySnapshot = await s.desktop.call(RESUME_TOOLS_READ, { threadId: thread.id })
    assert.equal(legacySnapshot.overlay, false)
    assert.equal(legacySnapshot.restricted, true)
    await assert.rejects(
      s.desktop.call('thread/resume', {
        threadId: thread.id,
        dynamicTools: [{ ...upgradedTools, instructions: '尝试覆盖旧会话' }, PRESENTATION_SPEC],
      }),
      /不支持原地更新/,
    )
    assert.deepEqual([...violations], [])
  } finally {
    await s.server.close()
    await work.restore()
  }
})

test('同进程有另一 agy 会话正忙时：工具刷新不强杀运行中会话，待空闲后下轮自动换新进程挂新工具', async () => {
  const work = await isolate()
  const s = agy(work, APPEND_CAPS)
  try {
    await s.desktop.call('initialize', {
      capabilities: { litchExtensions: ['threadCapabilities', 'clientTools'] },
    })
    const manager = await s.desktop.call('thread/start', {
      cwd: work.cwd,
      dynamicTools: [MANAGER],
    })
    const sibling = await s.desktop.call('thread/start', { cwd: work.cwd })
    const initialGen = s.server.live.get(manager.thread.id)?.generation
    assert.equal(s.server.live.get(sibling.thread.id)?.generation, initialGen)

    // 启动同进程另一条会话的慢回合
    const siblingTurn = turn(s, sibling.thread.id, text('fixture-slow-ok 300'))
    await s.desktop.until('turn/started', (params) => params.threadId === sibling.thread.id)
    // 等待提示词真正发给 agent
    await new Promise((resolve) => setTimeout(resolve, 60))

    // 在另一会话忙时升级 manager 工具：不应强杀进程
    const upgraded = {
      ...MANAGER,
      instructions: '延迟切换后生效',
      tools: [
        ...MANAGER.tools,
        { type: 'function', name: 'extra', description: '新工具', inputSchema: { type: 'object' } },
      ],
    }
    await s.desktop.call('thread/resume', {
      threadId: manager.thread.id,
      dynamicTools: [upgraded],
    })
    const finishedSibling = await siblingTurn
    assert.equal(finishedSibling.status, 'completed', '同进程正在跑回合的会话不得被强杀')

    // 空闲后 manager 跑下一轮：自动换新进程重挂同名 MCP 桥并加载新工具
    const nextTurn = await turn(s, manager.thread.id, text('hello'))
    assert.equal(nextTurn.status, 'completed')
    const afterGen = s.server.live.get(manager.thread.id)?.generation
    assert.ok(afterGen && initialGen && afterGen > initialGen, '空闲后下一轮应切换到新进程')
    const latestMount = (await mounts(s))
      .filter((entry) => entry.sessionId === manager.thread.id)
      .at(-1)
    assert.deepEqual(latestMount.servers[0].tools, ['manager_summary', 'manager_extra'])

    // 自身正忙时修改规则：不打断当前回合，回合结束后自动应用最新 TurnOverlay
    const busyTurn = turn(s, manager.thread.id, text('fixture-slow-ok 250'))
    await s.desktop.until('turn/started', (params) => params.threadId === manager.thread.id)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const resumesBeforeBusyEdit = (await sent(s, 'session/resume')).length
    await s.desktop.call('thread/resume', {
      threadId: manager.thread.id,
      dynamicTools: [{ ...upgraded, instructions: '忙时热更规则 V4' }],
    })
    assert.equal(
      (await sent(s, 'session/resume')).length,
      resumesBeforeBusyEdit,
      '忙时不立刻插发 session/resume',
    )
    assert.equal((await busyTurn).status, 'completed')
    await new Promise((resolve) => setTimeout(resolve, 50))
    const resumesAfterBusyTurn = await sent(s, 'session/resume')
    assert.ok(
      resumesAfterBusyTurn.length > resumesBeforeBusyEdit,
      '回合结束后自动应用新 TurnOverlay',
    )
    assert.match(
      resumesAfterBusyTurn.at(-1).params._meta.antigravity.systemPrompt.append,
      /忙时热更规则 V4/,
    )
    assert.deepEqual([...violations], [])
  } finally {
    await s.server.close()
    await work.restore()
  }
})

test('设备声明专属执行器后，既有和新建 ACP 会话都挂载受控外部工具', async () => {
  const work = await isolate()
  let s = agy(work, APPEND_CAPS)
  try {
    await open(s)
    const { thread } = await s.desktop.call('thread/start', { cwd: work.cwd })
    assert.equal((await turn(s, thread.id, text('hello'))).status, 'completed')
    assert.ok(
      !(await mounts(s)).some((entry) =>
        entry.servers.some((server: any) => server.tools.includes('agy_external_git')),
      ),
    )
    await s.server.close()
    s = agy(work, APPEND_CAPS)
    await s.desktop.call('initialize', {
      capabilities: {
        litchExtensions: ['clientTools'],
        litchClientTools: {
          namespaces: ['litch_agy_external'],
          anyThread: ['litch_agy_external'],
        },
      },
    })
    await assert.rejects(
      s.desktop.call('thread/start', { cwd: work.cwd, dynamicTools: {} }),
      /dynamicTools 必须是数组/,
    )
    assert.equal((await turn(s, thread.id, text('resume'))).status, 'completed')
    const fresh = await s.desktop.call('thread/start', { cwd: work.cwd })
    for (const id of [thread.id, fresh.thread.id]) {
      const mounted = (await mounts(s)).findLast((entry) => entry.sessionId === id)
      assert.ok(
        mounted?.servers.some((server: any) =>
          ['git', 'github', 'feishu'].every((name) =>
            server.tools.includes(`agy_external_${name}`),
          ),
        ),
      )
    }
  } finally {
    await s.server.close()
    await work.restore()
  }
})

test('受限技能运行在独立的 AGY 进程，换进程恢复仍禁用默认自定义内容并重新挂载规则', async () => {
  const work = await isolate()
  let s = agy(work, APPEND_CAPS)
  try {
    await open(s)
    const tools = [
      {
        type: 'namespace',
        name: 'litch_isolated_skills',
        description: 'Restricted',
        instructions: 'RULE_V1\nSKILL_V1',
        tools: [],
      },
    ]
    const { thread } = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      dynamicTools: tools,
      permissions: 'acp:mode:plan',
    })
    const restricted = s.server.currentAgyAgent(thread.id)
    assert.ok(restricted)
    assert.ok(restricted.child.spawnargs.includes('--include-default-customizations=false'))
    assert.ok(restricted.child.spawnargs.includes('--sandbox'))
    assert.ok(
      (await readFile(join(work.root, 'agent-messages.jsonl'), 'utf8')).includes(
        JSON.stringify({ isolatedHome: join(work.home, 'restricted-home') }).slice(1, -1),
      ),
    )
    const normal = await s.desktop.call('thread/start', { cwd: s.cwd })
    const ordinary = s.server.currentAgyAgent(normal.thread.id)
    assert.notEqual(ordinary?.generation, restricted.generation)
    assert.equal(
      ordinary?.child.spawnargs.includes('--include-default-customizations=false'),
      false,
    )
    await s.server.close()
    s = agy(work, APPEND_CAPS)
    await open(s)
    await s.desktop.call('thread/resume', { threadId: thread.id })
    assert.equal((await turn(s, thread.id, text('hello'))).status, 'completed')
    assert.ok(
      s.server
        .currentAgyAgent(thread.id)
        ?.child.spawnargs.includes('--include-default-customizations=false'),
    )
    const resumed = (await sent(s, 'session/resume')).at(-1)
    assert.equal(
      resumed.params._meta.antigravity.systemPrompt.append,
      '# Tool instructions: litch_isolated_skills\nRULE_V1\nSKILL_V1',
    )
    assert.deepEqual(resumed.params.mcpServers, [])
  } finally {
    await s.server.close()
    await work.restore()
  }
})

test('litch_tool_summary 仅允许 agy 白名单短句：拒绝伪造文本与工具，反复中英切换不叠加且切回英文彻底清除', async () => {
  const work = await isolate()
  const s = agy(work, APPEND_CAPS)
  const zhSpec = toolSummarySpec('zh-CN')
  assert.ok(zhSpec)
  try {
    await s.desktop.call('initialize', {
      capabilities: { litchExtensions: ['threadCapabilities', 'clientTools'] },
    })
    // 拒绝未校验的自由文本与带工具的伪造命名空间
    await assert.rejects(
      s.desktop.call('thread/start', {
        cwd: work.cwd,
        dynamicTools: [
          {
            type: 'namespace',
            name: TOOL_SUMMARY_NAMESPACE,
            description: 'forged',
            tools: [],
            instructions: '任意注入指令',
          },
        ],
      }),
      /litch_tool_summary/,
    )
    await assert.rejects(
      s.desktop.call('thread/start', {
        cwd: work.cwd,
        dynamicTools: [
          {
            type: 'namespace',
            name: TOOL_SUMMARY_NAMESPACE,
            description: 'forged',
            tools: [
              { type: 'function', name: 'x', description: 'x', inputSchema: { type: 'object' } },
            ],
            instructions: TOOL_SUMMARY_ZH_CN,
          },
        ],
      }),
      /litch_tool_summary/,
    )

    // 无工具会话：英文初始无 -> 切中文一次且不挂 MCP 桥 -> 切回英文清除并保留其他规则 -> 再次中文不叠加
    const { thread } = await s.desktop.call('thread/start', {
      cwd: work.cwd,
      dynamicTools: [PRESENTATION_SPEC],
    })
    const initialAppend = (await sent(s, 'session/resume')).at(-1).params._meta.antigravity
      .systemPrompt.append as string
    assert.equal(initialAppend.includes(TOOL_SUMMARY_ZH_CN), false)
    assert.equal(initialAppend.includes(PRESENTATION_RULES), true)
    assert.deepEqual((await sent(s, 'session/new')).at(-1).params.mcpServers, [])
    const initialGen = s.server.live.get(thread.id)?.generation

    await s.desktop.call('thread/resume', {
      threadId: thread.id,
      dynamicTools: [PRESENTATION_SPEC, zhSpec],
    })
    assert.equal(s.server.live.get(thread.id)?.generation, initialGen, '切换语言不换进程')
    const zhAppend = (await sent(s, 'session/resume')).at(-1).params._meta.antigravity.systemPrompt
      .append as string
    assert.equal(zhAppend.split(TOOL_SUMMARY_ZH_CN).length - 1, 1)
    assert.equal(zhAppend.includes(PRESENTATION_RULES), true)
    assert.deepEqual((await sent(s, 'session/resume')).at(-1).params.mcpServers, [])

    // 切模型后下轮不丢指令
    await s.desktop.call('thread/settings/update', { threadId: thread.id, model: 'fake-large' })
    assert.equal((await turn(s, thread.id, text('hello'))).status, 'completed')

    // 切回英文：彻底移除旧指令且保留其他规则
    await s.desktop.call('thread/resume', {
      threadId: thread.id,
      dynamicTools: [PRESENTATION_SPEC],
    })
    const enAppend = (await sent(s, 'session/resume')).at(-1).params._meta.antigravity.systemPrompt
      .append as string
    assert.equal(enAppend.includes(TOOL_SUMMARY_ZH_CN), false)
    assert.equal(enAppend.includes(TOOL_SUMMARY_NAMESPACE), false)
    assert.equal(enAppend.includes(PRESENTATION_RULES), true)

    // 再次切中文并重复同语言：精确 1 次，重复同语言为 no-op
    await s.desktop.call('thread/resume', {
      threadId: thread.id,
      dynamicTools: [PRESENTATION_SPEC, zhSpec],
    })
    const resumesCount = (await sent(s, 'session/resume')).length
    await s.desktop.call('thread/resume', {
      threadId: thread.id,
      dynamicTools: [PRESENTATION_SPEC, zhSpec],
    })
    assert.equal((await sent(s, 'session/resume')).length, resumesCount, '同语言重复更新应为 no-op')
    const zhAgain = (await sent(s, 'session/resume')).at(-1).params._meta.antigravity.systemPrompt
      .append as string
    assert.equal(zhAgain.split(TOOL_SUMMARY_ZH_CN).length - 1, 1)
    assert.deepEqual([...violations], [])
  } finally {
    await s.server.close()
    await work.restore()
  }
})

test('非 agy 的 ACP agent 不把 litch_tool_summary 注入指令', async () => {
  const work = await isolate()
  const env = { ...work.env, CHA_ACP_AGENT: 'acp', FAKE_ACP_CAPS: APPEND_CAPS }
  const server = new AcpServer(work.home, env)
  const desktop = client(server)
  try {
    await desktop.call('initialize', {
      capabilities: { litchExtensions: ['threadCapabilities', 'clientTools'] },
    })
    const zhSpec = toolSummarySpec('zh-CN')
    assert.ok(zhSpec)
    await desktop.call('thread/start', {
      cwd: work.cwd,
      dynamicTools: [PRESENTATION_SPEC, zhSpec],
    })
    const created = (await sent(work, 'session/new')).at(-1)
    const append = created?.params?._meta?.antigravity?.systemPrompt?.append ?? ''
    assert.equal(String(append).includes(TOOL_SUMMARY_ZH_CN), false)
    assert.equal(String(append).includes(PRESENTATION_RULES), true)
  } finally {
    await server.close()
    await work.restore()
  }
})
