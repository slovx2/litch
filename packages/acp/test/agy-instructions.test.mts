import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  PRESENTATION_RULES,
  PRESENTATION_SPEC,
} from '../../protocol/src/client-tools-presentation.mjs'
import { AGY_MANAGER_TAKEOVER, RESUME_TOOLS_READ } from '../../protocol/src/resume-tools.mjs'
import { AGY_WAIT_RULE } from '../src/agy-shell.mjs'
import { capabilitiesOf } from '../src/declaration.mjs'
import { AcpServer } from '../src/server.mjs'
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

test('agy 声明了追加系统提示：经理会话的规矩随 session/new 交，MCP 服务不再带；换进程接回不重交', async () => {
  const isolated = await isolate()
  let s = agy(isolated, APPEND_CAPS)
  try {
    await open(s)
    const { thread } = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      dynamicTools: [MANAGER, PRESENTATION_SPEC],
    })
    const [created] = await sent(s, 'session/new')
    assert.deepEqual(created.params._meta, {
      antigravity: { systemPrompt: { append: `${WAIT}\n\n${RULES}` } },
    })
    // 工具照挂，规矩不再放在 MCP 服务里
    const mounted = (await mounts(s)).filter((entry) => entry.sessionId === thread.id)
    assert.deepEqual(mounted.at(-1).servers, [
      { name: created.params.mcpServers[0].name, instructions: null, tools: ['manager_summary'] },
    ])
    // 只有规矩、没有工具的会话：不挂 MCP 服务，规矩照交
    await s.desktop.call('thread/start', { cwd: s.cwd, dynamicTools: [PRESENTATION_SPEC] })
    const plain = (await sent(s, 'session/new')).at(-1)
    assert.deepEqual(plain.params.mcpServers, [])
    assert.equal(
      plain.params._meta.antigravity.systemPrompt.append,
      `${WAIT}\n\n# Tool instructions: litch_presentation\n${PRESENTATION_RULES}`,
    )
    // 即使后台工具关了，普通 agy 会话也会收到登记失败时怎么办。
    await s.desktop.call('thread/start', { cwd: s.cwd })
    assert.equal(
      (await sent(s, 'session/new')).at(-1).params._meta.antigravity.systemPrompt.append,
      WAIT,
    )
    await s.server.close()

    // 适配器重启：agy 已经把建会话时的那段存进会话，接回时不再带
    s = agy(isolated, APPEND_CAPS)
    await open(s)
    await s.desktop.call('thread/resume', { threadId: thread.id })
    assert.equal((await turn(s, thread.id, text('hello'))).status, 'completed')
    const resumed = (await sent(s, 'session/resume')).at(-1)
    assert.equal(resumed.params.sessionId, thread.id)
    assert.equal(resumed.params._meta, undefined)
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

test('Antigravity 接班只确认已读取且保存规则的经理桥，返回有效权限', async () => {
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
    assert.deepEqual(await modern.desktop.call(RESUME_TOOLS_READ, { threadId: thread.id }), {
      dynamicTools: [MANAGER],
      activePermissionProfile: { id: ':danger-full-access', extends: null },
      approvalPolicy: 'never',
    })
    const ordinary = await modern.desktop.call('thread/start', { cwd: work.cwd })
    await assert.rejects(
      modern.desktop.call(RESUME_TOOLS_READ, { threadId: ordinary.thread.id }),
      /did not confirm/,
    )
  } finally {
    await modern.server.close()
    await work.restore()
  }
})

test('没有持久规则的旧 Antigravity 不宣告或确认经理接班', async () => {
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
    await assert.rejects(
      legacy.desktop.call(RESUME_TOOLS_READ, { threadId: old.thread.id }),
      /did not confirm/,
    )
  } finally {
    await legacy.server.close()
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
