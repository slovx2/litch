import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { SESSION_TOOLS } from '../../protocol/src/client-tools-sessions.mjs'
import { ACP_MCP_APPROVAL_DECISIONS } from '../../protocol/src/timed-approvals.mjs'
import { requestPermission } from '../src/approvals.mjs'
import { declarationFor } from '../src/declaration.mjs'
import { AcpServer } from '../src/server.mjs'
import { client, dispose, isolate, text, turn, violations } from './client.mjs'

test('agy 默认仍按原生配置审批，完全访问与原生模式均可在回合内切换', () => {
  const fallback = declarationFor('agy', null).permissionPresets
  assert.ok(fallback)
  assert.equal(fallback.length, 2)
  assert.equal(fallback[0]?.id, 'acp:mode:default')
  assert.equal(fallback[0]?.title['zh-CN'], '按 agy 配置审批')
  const configured = declarationFor('agy', null, {
    models: null,
    modes: null,
    configOptions: [
      {
        id: 'mode',
        type: 'select',
        category: 'mode',
        currentValue: 'default',
        options: ['default', 'accept-edits', 'plan'].map((value) => ({ value, name: value })),
      },
    ],
  }).permissionPresets
  assert.ok(configured)
  assert.deepEqual(
    configured.map((preset) => preset.id),
    [':danger-full-access', 'acp:mode:default', 'acp:mode:accept-edits', 'acp:mode:plan'],
  )
  assert.ok(configured.every((preset) => preset.switchInSession && preset.switchDuringTurn))
})

async function setup(extra: NodeJS.ProcessEnv = {}) {
  const isolated = await isolate({ CHA_ACP_AGENT: 'agy', ...extra })
  isolated.env.CHA_AGY_CLI = isolated.env.CHA_ACP_CLI
  isolated.env.CHA_AGY_ARGS = isolated.env.CHA_ACP_ARGS
  const server = new AcpServer(isolated.home, isolated.env)
  const desktop = client(server)
  const s = { ...isolated, server, desktop }
  await desktop.call('initialize', {
    capabilities: {
      litchExtensions: ['threadCapabilities', 'clientTools'],
      litchClientTools: { namespaces: ['litch_sessions'] },
    },
  })
  return s
}

test('agy 完全访问只放行当前会话且零审批事件；默认权限不变，恢复后保留选择', async () => {
  const s = await setup()
  const { desktop, server } = s
  try {
    const started = await desktop.call('thread/start', {
      cwd: s.cwd,
      permissions: ':danger-full-access',
    })
    const id = started.thread.id
    assert.equal(started.activePermissionProfile.id, ':danger-full-access')
    assert.equal(started.approvalPolicy, 'never')
    assert.ok(
      started.thread.litchCapabilities.permissionPresets.every(
        (preset: any) => preset.switchInSession && preset.switchDuringTurn,
      ),
    )
    desktop.onRequest(() => ({ decision: 'accept' }))
    await turn(s, id, text('run'))
    assert.equal(desktop.requests.length, 0)
    assert.equal(
      desktop.notifications.some((n) =>
        n.params.status?.activeFlags?.includes('waitingOnApproval'),
      ),
      false,
    )
    assert.equal(
      (await s.received()).some((m) => m.result?.outcome?.optionId === 'always'),
      false,
    )
    assert.equal(server.store.getMeta('agyApproval', id), true)
    server.live.delete(id)
    assert.equal((await server.load(id)).agyFullAccess, true)
    await server.attach(await server.load(id))
    const other = await desktop.call('thread/start', { cwd: s.cwd })
    assert.equal(other.activePermissionProfile.id, 'acp:mode:default')
    await turn(s, other.thread.id, text('run'))
    assert.ok(
      desktop.requests.some(
        (request) => request.method === 'item/commandExecution/requestApproval',
      ),
    )
    for (const mode of ['plan', 'default']) {
      await desktop.call('thread/settings/update', {
        threadId: id,
        permissions: `acp:mode:${mode}`,
      })
      const updated = desktop.notifications
        .filter((n) => n.method === 'thread/settings/updated')
        .at(-1)
      assert.equal(updated.params.threadSettings.activePermissionProfile.id, `acp:mode:${mode}`)
      assert.ok(
        (await s.received()).some(
          (message) => message.method === 'session/set_mode' && message.params.modeId === mode,
        ),
      )
    }
    for (const permissions of [':read-only', ':workspace'])
      await assert.rejects(
        desktop.call('thread/settings/update', { threadId: id, permissions }),
        /不提供此沙箱权限档/,
      )
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})

test('agy 同一活动回合按最新权限处理下一次请求；没有 allow_once 不扩大为永久允许', async () => {
  const s = await setup({ FAKE_ACP_MODES: AUTO_MODES })
  try {
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    await s.desktop.call('turn/start', { threadId: thread.id, input: text('wait') })
    await s.desktop.until('item/agentMessage/delta', (p) => p.delta === '等着')
    const live = s.server.live.get(thread.id)
    assert.ok(live?.running)
    s.desktop.onRequest(() => ({ decision: 'accept' }))
    let sequence = 0
    const ask = (once = true) =>
      requestPermission(
        s.server,
        live,
        {
          toolCall: {
            toolCallId: `probe-${++sequence}`,
            title: 'echo hi',
            kind: 'execute',
            rawInput: { command: 'echo hi' },
          },
          options: [
            { optionId: 'always', kind: 'allow_always', name: 'Always' },
            ...(once ? [{ optionId: 'once', kind: 'allow_once', name: 'Once' }] : []),
          ],
        },
        new AbortController().signal,
      )
    for (const [permissions, expectedCards] of [
      [':danger-full-access', 0],
      ['acp:mode:default', 1],
      [':danger-full-access', 0],
    ] as const) {
      await s.desktop.call('thread/settings/update', { threadId: thread.id, permissions })
      const before = s.desktop.requests.length
      assert.deepEqual(await ask(), { outcome: { outcome: 'selected', optionId: 'once' } })
      assert.equal(s.desktop.requests.length - before, expectedCards)
    }
    s.desktop.onRequest(() => ({ decision: 'decline' }))
    const before = s.desktop.requests.length
    assert.deepEqual(await ask(false), { outcome: { outcome: 'cancelled' } })
    assert.equal(s.desktop.requests.length - before, 0)
    await s.desktop.call('turn/interrupt', { threadId: thread.id })
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})

const AUTO_MODES = JSON.stringify([
  { id: 'default', name: 'Default' },
  { id: 'accept-edits', name: 'Accept edits' },
  { id: 'auto', name: 'Auto' },
  { id: 'plan', name: 'Plan' },
])

test('agy 的 Run mcp_litch_sessions_wrap_up 在各权限档只交给 Litch 执行', async () => {
  const s = await setup({ FAKE_ACP_MODES: AUTO_MODES })
  const { desktop } = s
  try {
    desktop.onRequest((request) =>
      request.method === 'item/tool/call'
        ? { success: true, contentItems: [{ type: 'inputText', text: '已收尾' }] }
        : { decision: 'accept' },
    )
    for (const permissions of [
      ':danger-full-access',
      'acp:mode:default',
      'acp:mode:accept-edits',
      'acp:mode:plan',
    ]) {
      const started = await desktop.call('thread/start', {
        cwd: s.cwd,
        permissions,
        dynamicTools: [SESSION_TOOLS],
      })
      const before = desktop.requests.length
      const done = await turn(
        s,
        started.thread.id,
        text('tool ask-agy sessions_wrap_up {"suggestions":[]}'),
      )
      const requests = desktop.requests.slice(before)
      assert.deepEqual(
        requests.map((request) => ({
          method: request.method,
          namespace: request.params.namespace,
          tool: request.params.tool,
          command: request.params.command,
        })),
        [
          {
            method: 'item/tool/call',
            namespace: 'litch_sessions',
            tool: 'wrap_up',
            command: undefined,
          },
        ],
        permissions,
      )
      assert.equal(done.items.filter((item: any) => item.type === 'dynamicToolCall').length, 1)
    }
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})

test('agy 1.5.26 的 call_mcp_tool 在各权限档只交给 Litch 执行，只显示一条动态工具', async () => {
  const s = await setup({ FAKE_ACP_MODES: AUTO_MODES })
  const { desktop } = s
  try {
    desktop.onRequest((request) =>
      request.method === 'item/tool/call'
        ? { success: true, contentItems: [{ type: 'inputText', text: '已收尾' }] }
        : { decision: 'accept' },
    )
    for (const permissions of [
      ':danger-full-access',
      'acp:mode:default',
      'acp:mode:accept-edits',
      'acp:mode:plan',
    ]) {
      const started = await desktop.call('thread/start', {
        cwd: s.cwd,
        permissions,
        dynamicTools: [SESSION_TOOLS],
      })
      const before = desktop.requests.length
      const done = await turn(
        s,
        started.thread.id,
        text('tool agy-lazy sessions_wrap_up {"suggestions":[]}'),
      )
      assert.deepEqual(
        desktop.requests.slice(before).map((request) => request.method),
        ['item/tool/call'],
        permissions,
      )
      const tools = done.items.filter((item: any) =>
        ['dynamicToolCall', 'commandExecution', 'mcpToolCall'].includes(item.type),
      )
      assert.equal(tools.length, 1, permissions)
      assert.equal(tools[0].type, 'dynamicToolCall')
      assert.equal(tools[0].tool, 'wrap_up')
      assert.deepEqual(tools[0].arguments, { suggestions: [] })
      assert.equal(tools[0].status, 'completed')
    }
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})

const reportPermission = (title: string, kind = 'other', once = true, rawInput?: object) =>
  text(`permission-title ${JSON.stringify({ title, kind, once, rawInput })}`)

test('agy 1.5.26 的 MCP Tool 标题：没有对上的 rawInput 按命令审批，第三方服务按 MCP 工具审批', async () => {
  const s = await setup()
  const { desktop } = s
  try {
    const { thread } = await desktop.call('thread/start', {
      cwd: s.cwd,
      dynamicTools: [SESSION_TOOLS],
    })
    desktop.onRequest((request) =>
      request.method === 'mcpServer/elicitation/request'
        ? { action: 'decline' }
        : { decision: 'decline' },
    )
    const title = 'MCP Tool sessions_wrap_up'
    for (const rawInput of [undefined, { command: 'echo hi' }]) {
      assert.equal(
        lastText(await turn(s, thread.id, reportPermission(title, 'execute', true, rawInput))),
        'reject_once',
      )
      assert.equal(desktop.requests.at(-1)?.method, 'item/commandExecution/requestApproval')
    }
    const vendor = { ServerName: 'vendor', ToolName: 'docs_search', Arguments: {} }
    assert.equal(
      lastText(
        await turn(s, thread.id, reportPermission('MCP Tool docs_search', 'execute', true, vendor)),
      ),
      'reject_once',
    )
    const request = desktop.requests.at(-1)
    assert.equal(request?.method, 'mcpServer/elicitation/request')
    assert.equal(request.params.serverName, 'vendor')
    assert.equal(request.params._meta.codex_approval_kind, 'mcp_tool_call')
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})
const lastText = (done: any) =>
  done.items.filter((item: any) => item.type === 'agentMessage').at(-1)?.text

test('agy 自有工具免审只认当前挂载的完整工具名，不批准同名命令或永久放行', async () => {
  const s = await setup()
  const { desktop } = s
  try {
    const own = await desktop.call('thread/start', { cwd: s.cwd, dynamicTools: [SESSION_TOOLS] })
    const other = await desktop.call('thread/start', { cwd: s.cwd })
    const title = 'Run mcp_litch_sessions_wrap_up'
    desktop.onRequest((request) =>
      request.method === 'mcpServer/elicitation/request'
        ? { action: 'decline' }
        : { decision: 'decline' },
    )
    assert.equal(
      lastText(await turn(s, own.thread.id, reportPermission(title, 'other', false))),
      'cancelled',
    )
    assert.equal(desktop.requests.length, 0)
    assert.equal(
      lastText(await turn(s, own.thread.id, reportPermission(title, 'execute'))),
      'reject_once',
    )
    assert.equal(desktop.requests.at(-1)?.method, 'item/commandExecution/requestApproval')
    for (const [id, label] of [
      [other.thread.id, title],
      [own.thread.id, `${title}_extra`],
    ]) {
      assert.equal(lastText(await turn(s, id, reportPermission(label))), 'reject_once')
      assert.equal(desktop.requests.at(-1)?.method, 'mcpServer/elicitation/request')
    }
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})

test('agy 第三方 MCP 走工具审批，保留允许/拒绝语义；完全访问代答模式仍只允许本次', async () => {
  const s = await setup()
  const { desktop } = s
  try {
    const { thread } = await desktop.call('thread/start', { cwd: s.cwd })
    desktop.onRequest(() => ({ action: 'accept' }))
    const title = 'Run mcp_vendor_docs_search'
    assert.equal(lastText(await turn(s, thread.id, reportPermission(title))), 'allow_once')
    const request = desktop.requests.at(-1)
    assert.equal(request?.method, 'mcpServer/elicitation/request')
    assert.equal(request.params.serverName, '')
    assert.equal(request.params._meta.tool_title, 'mcp_vendor_docs_search')
    assert.equal(request.params._meta.codex_approval_kind, 'mcp_tool_call')
    assert.deepEqual(request.params._meta[ACP_MCP_APPROVAL_DECISIONS], [
      'accept',
      'acceptForSession',
      'decline',
      'cancel',
    ])
    await desktop.call('thread/settings/update', {
      threadId: thread.id,
      permissions: ':danger-full-access',
    })
    const before = desktop.requests.length
    assert.equal(lastText(await turn(s, thread.id, reportPermission(title))), 'allow_once')
    assert.equal(desktop.requests.length, before)
    desktop.onRequest(() => ({ action: 'decline' }))
    assert.equal(
      lastText(await turn(s, thread.id, reportPermission(title, 'other', false))),
      'cancelled',
    )
    assert.equal(desktop.requests.length, before)
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})

test('agy 原生 Auto 下完全访问：目录内外写文件、命令、MCP 都不产生待答审批', async () => {
  const s = await setup({ FAKE_ACP_MODES: AUTO_MODES })
  try {
    const { thread } = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      permissions: ':danger-full-access',
    })
    // 基线发生审批时也继续跑完，逐类记录，不把测试卡在第一张审批上。
    s.desktop.onRequest((request) =>
      request.method === 'mcpServer/elicitation/request'
        ? { action: 'accept' }
        : { decision: 'accept' },
    )
    const outside = join(s.root, 'outside.txt')
    const inside = join(s.cwd, 'inside.txt')
    const seen = []
    for (const [kind, input] of [
      ['outside', text(`edit ${outside}`)],
      ['inside', text(`edit ${inside}`)],
      ['command', text('run')],
      ['mcp', reportPermission('Run mcp_vendor_docs_search')],
    ] as const) {
      const before = s.desktop.requests.length
      assert.equal((await turn(s, thread.id, input)).status, 'completed')
      seen.push([kind, s.desktop.requests.slice(before).map((request) => request.method)])
    }
    assert.equal(await readFile(outside, 'utf8'), 'added\n')
    assert.equal(await readFile(inside, 'utf8'), 'added\n')
    assert.deepEqual(seen, [
      ['outside', []],
      ['inside', []],
      ['command', []],
      ['mcp', []],
    ])
    assert.ok(
      !s.desktop.notifications.some((n) =>
        n.params.status?.activeFlags?.includes('waitingOnApproval'),
      ),
    )
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})

test('agy 文件本会话允许不发 allow_always，作用于同会话同类；审批理由用绝对路径', async () => {
  const s = await setup({ FAKE_ACP_MODES: AUTO_MODES })
  const { desktop } = s
  try {
    const { thread } = await desktop.call('thread/start', { cwd: s.cwd })
    const other = await desktop.call('thread/start', { cwd: s.cwd })
    desktop.onRequest(() => ({ decision: 'acceptForSession' }))
    const outside = join(s.root, 'release scan.yaml')
    const label = `File ${relative(s.cwd, outside)}`
    // 真 agy 1.5.25 的文件审批只给 Allow / Deny；协议的“本会话允许”应由 Litch 处理。
    const edit = (title: string, path: string) =>
      text(`permission-title ${JSON.stringify({ title, kind: 'edit', always: false, path })}`)
    assert.equal(lastText(await turn(s, thread.id, edit(label, outside))), 'allow_once')
    assert.equal(desktop.requests.length, 1)
    assert.equal(desktop.requests[0]?.method, 'item/fileChange/requestApproval')
    assert.equal(desktop.requests[0]?.params.reason, `File ${outside}`)
    const next = `File ${relative(s.cwd, join(s.root, 'run-bg-ssh.mjs'))}`
    assert.equal(
      lastText(await turn(s, thread.id, edit(next, join(s.root, 'run-bg-ssh.mjs')))),
      'allow_once',
    )
    assert.equal(desktop.requests.length, 1)
    desktop.onRequest(() => ({ decision: 'decline' }))
    for (const [id, kind] of [
      [thread.id, 'delete'],
      [other.thread.id, 'edit'],
    ])
      assert.equal(lastText(await turn(s, id, reportPermission(next, kind))), 'reject_once')
    assert.equal(desktop.requests.length, 3)
    assert.equal(desktop.requests.at(-1)?.params.reason, `File ${join(s.root, 'run-bg-ssh.mjs')}`)
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})

test('agy 原生 Auto 和 Litch 完全访问分开；选过完全访问的会话恢复后继续代答', async () => {
  const s = await setup({ FAKE_ACP_MODES: AUTO_MODES })
  const { desktop, server } = s
  try {
    const started = await desktop.call('thread/start', {
      cwd: s.cwd,
      permissions: ':danger-full-access',
    })
    const id = started.thread.id
    const presets = started.thread.litchCapabilities.permissionPresets
    assert.deepEqual(
      presets.map((preset: any) => preset.id),
      [
        ':danger-full-access',
        'acp:mode:default',
        'acp:mode:accept-edits',
        'acp:mode:auto',
        'acp:mode:plan',
      ],
    )
    assert.match(presets[0].description['zh-CN'], /自动批准/)
    assert.equal(started.activePermissionProfile.id, ':danger-full-access')
    assert.equal(started.approvalPolicy, 'never')
    const modeCalls = async () =>
      (await s.received())
        .filter((m) => m.method === 'session/set_mode')
        .map((m) => m.params.modeId)
    assert.deepEqual(await modeCalls(), ['auto'])
    await turn(s, id, text('run'))
    assert.equal(desktop.requests.length, 0)
    // 较低档：切回原生模式；再回完全访问又切到 Auto
    await desktop.call('thread/settings/update', { threadId: id, permissions: 'acp:mode:default' })
    await desktop.call('thread/settings/update', {
      threadId: id,
      permissions: ':danger-full-access',
    })
    assert.deepEqual(await modeCalls(), ['auto', 'default', 'auto'])
    const native = await desktop.call('thread/start', { cwd: s.cwd, permissions: 'acp:mode:auto' })
    assert.equal(native.activePermissionProfile.id, 'acp:mode:auto')
    assert.equal(native.approvalPolicy, 'on-request')
    desktop.onRequest(() => ({ decision: 'accept' }))
    await turn(s, native.thread.id, text('run'))
    assert.equal(desktop.requests.at(-1)?.method, 'item/commandExecution/requestApproval')
    // 以前在代答时期选了完全访问、还停在 Default 的会话：接上时补切 Auto
    const old = await desktop.call('thread/start', { cwd: s.cwd })
    assert.equal(old.activePermissionProfile.id, 'acp:mode:default')
    server.store.setMeta('agyApproval', old.thread.id, true)
    server.live.delete(old.thread.id)
    const reopened = await server.load(old.thread.id)
    assert.equal(reopened.agyFullAccess, true)
    await server.flush(reopened, await server.attach(reopened))
    assert.deepEqual((await modeCalls()).at(-1), 'auto')
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})

test('agy 报了 Auto 却切不过去：完全访问退回 Litch 代答，回合不失败', async () => {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    FAKE_ACP_MODES: AUTO_MODES,
    FAKE_ACP_REJECT_MODE: 'auto',
  })
  isolated.env.CHA_AGY_CLI = isolated.env.CHA_ACP_CLI
  isolated.env.CHA_AGY_ARGS = isolated.env.CHA_ACP_ARGS
  const server = new AcpServer(isolated.home, isolated.env)
  const desktop = client(server)
  const s = { ...isolated, server, desktop }
  try {
    await desktop.call('initialize', { capabilities: { litchExtensions: ['threadCapabilities'] } })
    const started = await desktop.call('thread/start', {
      cwd: s.cwd,
      permissions: ':danger-full-access',
    })
    assert.equal(started.activePermissionProfile.id, ':danger-full-access')
    assert.equal(started.approvalPolicy, 'never')
    const done = await turn(s, started.thread.id, text('run'))
    assert.equal(done.status, 'completed')
    assert.equal(desktop.requests.length, 0)
    assert.ok((await s.received()).some((m) => m.result?.outcome?.optionId === 'once'))
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})
