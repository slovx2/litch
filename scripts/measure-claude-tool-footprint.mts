// 量 Claude 会话首个模型请求里的常驻工具开销：经理、工作线各发一条短输入，真实 Claude Code CLI 加回环假模型，
// 按工具组报工具数与字节数，另报系统提示和整个请求体的字节数。全在临时目录里，不用模型凭据，不读用户的会话与配置。
//
// 用法：npm run build --prefix packages/claude
//      CHA_CLAUDE_CLI=<隔离的 claude> node --import tsx scripts/measure-claude-tool-footprint.mts [选项]
//   --loading auto|on|off   Litch 的工具按需加载模式（默认 auto；假模型地址是自定义网关，auto 走回退）
//   --search true|false     另设原生 ENABLE_TOOL_SEARCH（默认不设）
//   --computer              设备开着 Computer Use（默认关，和设备默认一致）
//   --machine               设备开着“远程操作本机”（默认关）
//   --rules 文件            经理的自定义规则从这个文件读（默认空）
//   --json 文件             原始结果另存一份
// 工具定义按 CLI 实际发给模型的那一份（name、description、input_schema 等）序列化后数 UTF-8 字节。
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const option = (name: string): string | undefined => {
  const index = process.argv.indexOf(`--${name}`)
  return index < 0 ? undefined : process.argv[index + 1]
}
const flag = (name: string) => process.argv.includes(`--${name}`)
if (!process.env.CHA_CLAUDE_CLI?.trim()) {
  console.error('请把 CHA_CLAUDE_CLI 设为隔离的 Claude Code CLI 路径（不会改用 PATH 里的 claude）')
  process.exit(1)
}
// 设备整理工具时会把自动化 skill 装进 HOME：先换成临时目录，不碰真实用户目录。
const home = mkdtempSync(join(tmpdir(), 'litch-footprint-'))
process.env.HOME = home

const { MANAGER_DEFAULT_DISPATCH } = await import('../packages/protocol/src/manager.mjs')
const { managerBundle, lineInstructions } = await import('../packages/device/src/manager-rules.mjs')
const { sessionTools } = await import('../packages/protocol/src/client-tools-sessions.mjs')
const { TASKS_TOOLS } = await import('../packages/protocol/src/client-tools-tasks.mjs')
const { PRESENTATION_SPEC } = await import('../packages/protocol/src/client-tools-presentation.mjs')
const { prepareSessionTools } = await import('../packages/device/src/session-client-tools.mjs')
const { EXTENSION } = await import('../packages/protocol/src/device.mjs')
const dist = '../packages/claude/dist/claude/test/fixtures'
const { MockLLM } = await import(`${dist}/mock-llm.mjs`)
const { ProtocolClient } = await import(`${dist}/protocol-client.mjs`)

const manager = {
  name: '示例经理',
  scope: '',
  rules: option('rules') ? readFileSync(option('rules') as string, 'utf8').trim() : '',
  dispatch: { ...MANAGER_DEFAULT_DISPATCH },
  contact: { desktopNotification: true, unanswered: 'wait' as const },
}
const values: Record<string, unknown> = {
  ...(flag('computer') ? { 'tools.computer': true } : {}),
  ...(flag('machine') ? { 'tools.machine': true } : {}),
}
const runtime = { extensions: [EXTENSION.clientTools] }
const prepare = (given: unknown[]) =>
  (
    prepareSessionTools({ dynamicTools: given }, 'claude-code', runtime, false, values, {
      tasks: true,
    }) as { dynamicTools?: unknown[] }
  ).dynamicTools ?? []
const line = sessionTools(true, true)
line.instructions = `${line.instructions}\n\n${lineInstructions(manager, true)}`
const roles: Record<string, unknown[]> = {
  manager: prepare(managerBundle(manager, false, true)),
  line: prepare([TASKS_TOOLS, line, PRESENTATION_SPEC]),
}

const group = (tool: Record<string, any>): string => {
  const name = String(tool.name)
  if (name.startsWith('mcp__codex_harness_adapter_goal__')) return 'goal-tools'
  if (name.startsWith('mcp__codex_harness_adapter_permissions__')) return 'permission-tools'
  if (name.startsWith('mcp__codex_harness_adapter__'))
    return /^\[([\w-]+)\./.exec(String(tool.description ?? ''))?.[1] ?? 'functions'
  return name.startsWith('mcp__') ? 'other-mcp' : 'claude-code'
}
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

const results: Record<string, unknown> = {}
for (const [role, dynamicTools] of Object.entries(roles)) {
  const dir = mkdtempSync(join(tmpdir(), `litch-footprint-${role}-`))
  const model = new MockLLM()
  const client = await ProtocolClient.start(
    dir,
    await model.start(),
    false,
    'api-key',
    {
      CHA_CLAUDE_TOOL_LOADING: option('loading') ?? 'auto',
      ...(option('search') ? { ENABLE_TOOL_SEARCH: option('search') as string } : {}),
      CHA_CLAUDE_KEEP_ALIVE_IDLE_SECONDS: '0',
    },
    {
      litchExtensions: ['clientTools'],
      litchClientTools: {
        namespaces: [
          ...new Set(dynamicTools.map((spec) => String((spec as { name: string }).name))),
        ].filter((name) => name.startsWith('litch_')),
      },
    },
  )
  try {
    const { thread } = await client.request('thread/start', {
      cwd: dir,
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      dynamicTools,
    })
    model.enqueue(() => [{ type: 'text', text: 'OK' }])
    const { turn } = await client.request('turn/start', {
      threadId: thread.id,
      input: [{ type: 'text', text: '在吗' }],
    })
    await client.completed(turn.id)
    const first = model.requests[0] as Record<string, any>
    const groups: Record<string, { tools: number; bytes: number }> = {}
    for (const tool of first.tools ?? []) {
      const key = group(tool)
      const entry = (groups[key] ??= { tools: 0, bytes: 0 })
      entry.tools++
      entry.bytes += bytes(tool)
    }
    // 系统提示里各命名空间的说明（# Tool instructions: <命名空间> 开头的段）
    const systemText = [first.system ?? []]
      .flat()
      .map((part: any) => (typeof part === 'string' ? part : String(part?.text ?? '')))
      .join('\n')
    const instructions: Record<string, number> = {}
    for (const section of systemText.split(/(?=^# Tool instructions: )/m).slice(1)) {
      const name = /^# Tool instructions: (\S+)/.exec(section)?.[1] ?? '?'
      instructions[name] = Buffer.byteLength(section.split(/\n# (?!Tool instructions)/)[0] ?? '')
    }
    const litch = Object.entries(groups).filter(([key]) => key !== 'claude-code')
    results[role] = {
      body: bytes(first),
      system: bytes(first.system),
      tools: { count: first.tools?.length ?? 0, bytes: bytes(first.tools ?? []) },
      litch: {
        count: litch.reduce((sum, [, value]) => sum + value.tools, 0),
        bytes: litch.reduce((sum, [, value]) => sum + value.bytes, 0),
      },
      toolSearch: (first.tools ?? []).some((tool: any) => tool.name === 'ToolSearch'),
      instructions,
      groups: Object.fromEntries(Object.entries(groups).sort(([, a], [, b]) => b.bytes - a.bytes)),
    }
  } finally {
    await client.close()
    await model.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}
rmSync(home, { recursive: true, force: true })

for (const [role, value] of Object.entries(results) as [string, any][]) {
  console.log(
    `\n${role}: 请求体 ${value.body} B，系统提示 ${value.system} B，工具 ${value.tools.count} 个 ${value.tools.bytes} B（Litch ${value.litch.count} 个 ${value.litch.bytes} B），ToolSearch ${value.toolSearch ? '有' : '无'}`,
  )
  for (const [name, entry] of Object.entries(value.groups) as [string, any][])
    console.log(
      `  ${name.padEnd(20)} ${String(entry.tools).padStart(3)} 个 ${String(entry.bytes).padStart(7)} B`,
    )
}
const out = option('json')
if (out) writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`)
process.exit(0)
