// 测试用的假 ACP agent：标准输入输出上一行一条 JSON-RPC，照 ACP 第 1 版答。回合怎么演看用户说的那句话
//（见 PROMPT 那几句），会话记在 FAKE_ACP_STATE 指的文件里，换了进程也能列出来、回放出来。
// 收到的每条消息记一行到 FAKE_ACP_LOG（用例拿来对：交没交设置、发没发取消）。
//   FAKE_ACP_VERSION      initialize 回报的协议版本（默认 1）
//   FAKE_ACP_AGY_FORK     演 agy 的原生消息号和按位置分叉；ignore 演只返回整份历史
//   FAKE_ACP_CAPS         agentCapabilities 整个换成这一份 JSON
//   FAKE_ACP_IGNORE_EOF=1 标准输入关了也不退（收场要发信号才走）
//   FAKE_ACP_IGNORE_TERM=1 收到结束信号也不退（只能强杀）
//   FAKE_ACP_MODES        availableModes 整个换成这一份 JSON（演 agy 报 auto）
//   FAKE_ACP_DEFAULT_MODE 新会话的原生初始模式
//   FAKE_ACP_CONFIG_MODE  同时通过 configOptions 报告模式，模拟官方 agy
//   FAKE_ACP_REJECT_MODE  切到这个模式时回 -32602
//   FAKE_ACP_STEER=1      照 agy 插话：回合进行中又来一条 prompt，前一条立刻回 end_turn，新这条接着演
//   FAKE_ACP_COMMANDS     available_commands_update 的命令清单整个换成这一份 JSON（演 agy 报 compact）
//   FAKE_ACP_COMPACT_MS   “/compact”（照 agy 的压缩）要等多久才回，默认立刻
// 建会话、接回会话时带了 stdio 的 MCP 服务就起起来，握手、列工具（记一行 { mcp: … } 到 FAKE_ACP_LOG），
// 回合里按“tool…”那几句调它的工具（见 callTool）。
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const log = (entry: object) => {
  const path = process.env.FAKE_ACP_LOG
  if (path) appendFileSync(path, `${JSON.stringify({ pid: process.pid, ...entry })}\n`)
}
// 进程起来时记一行：它环境里的会话号文件（Gemini 会话自己的进程才有，见 session-agents.mts）
log({
  started: true,
  ...(process.argv.includes('--include-default-customizations=false')
    ? { isolatedHome: homedir() }
    : {}),
  threadFile: process.env.LITCH_THREAD_ID_FILE ?? null,
  hasLogDir: 'LITCH_LOG_DIR' in process.env,
})

// 起来时就没登录：照 agy，建会话、接回会话、交提示词都回 Authentication required
//（FAKE_ACP_AUTH_REQUIRED 之后在进程里变，只影响 session/list，演常驻进程看不到登录变化）
const signedOutAtStart = process.env.FAKE_ACP_AUTH_REQUIRED === '1'
const AUTH_REQUIRED = { code: -32000, message: 'Authentication required' }

interface Session {
  sessionId: string
  cwd: string
  title: string | null
  updatedAt: string
  model: string
  effort: string
  mode: string
  enabled?: boolean
  history: Array<{ role: 'user' | 'agent'; text: string }>
}

const scratchIndex = process.argv.lastIndexOf('--app-data-dir')
const scratchName = scratchIndex < 0 ? undefined : process.argv[scratchIndex + 1]
const probeDir =
  !scratchName || process.env.FAKE_ACP_IGNORE_PROBE_DIR
    ? null
    : join(homedir(), '.gemini', scratchName)
const statePath = probeDir ? join(probeDir, 'fake-state.json') : (process.env.FAKE_ACP_STATE ?? '')
// 同一个状态文件可能有几个进程在用（Gemini 的会话进程，见 session-agents.mts）：写的时候和盘上的合起来，
// 不认识的会话号再读一次盘
const onDisk = (): Record<string, Session> =>
  statePath && existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {}
const sessions = new Map<string, Session>(Object.entries(onDisk()))
const deleted = new Set<string>()
const agyFork = process.env.FAKE_ACP_AGY_FORK
const persist = () => {
  if (!statePath) return
  const merged = { ...onDisk(), ...Object.fromEntries(sessions) }
  for (const id of deleted) delete merged[id]
  writeFileSync(statePath, JSON.stringify(merged))
}

const defaultCaps = {
  loadSession: true,
  promptCapabilities: { image: true, embeddedContext: true, audio: false },
  sessionCapabilities: { list: {}, fork: {}, resume: {} },
}

const configOptions = (session: Session) => [
  ...(process.env.FAKE_ACP_CONFIG_MODE
    ? [
        {
          id: 'mode',
          name: '模式',
          category: 'mode',
          type: 'select',
          currentValue: session.mode,
          options: modes(session).availableModes.map(
            ({ id, name }: { id: string; name: string }) => ({ value: id, name }),
          ),
        },
      ]
    : []),
  { id: 'enabled', name: '开关', type: 'boolean', currentValue: session.enabled ?? false },
  {
    id: 'model',
    name: '模型',
    category: 'model',
    type: 'select',
    currentValue: session.model,
    options: process.env.FAKE_ACP_MODELS
      ? JSON.parse(process.env.FAKE_ACP_MODELS)
      : [
          { value: 'fake-small', name: '小模型' },
          { value: 'fake-large', name: '大模型', description: '慢一些' },
        ],
  },
  {
    id: 'effort',
    name: '强度',
    category: 'thought_level',
    type: 'select',
    currentValue: session.effort,
    options: [
      { value: 'low', name: '低' },
      { value: 'high', name: '高' },
    ],
  },
]
const modes = (session: Session) => ({
  currentModeId: session.mode,
  availableModes: process.env.FAKE_ACP_MODES
    ? JSON.parse(process.env.FAKE_ACP_MODES)
    : [
        { id: 'default', name: 'Default' },
        { id: 'plan', name: 'Plan', description: '只出计划' },
      ],
})
const legacyModels = (session: Session) => {
  const base = process.env.FAKE_ACP_MODELS
    ? JSON.parse(process.env.FAKE_ACP_MODELS)
    : [
        { value: 'fake-small', name: '小模型' },
        { value: 'fake-large', name: '大模型', description: '慢一些' },
      ]
  const availableModels = base.flatMap((entry: { value: string; name: string }) => [
    { modelId: `${entry.value}-low`, name: `${entry.name} (Low)` },
    { modelId: `${entry.value}-high`, name: `${entry.name} (High)` },
  ])
  return { currentModelId: `${session.model}-${session.effort}`, availableModels }
}
const settings = (session: Session) => ({
  configOptions: configOptions(session),
  ...(process.env.FAKE_ACP_LEGACY_MODELS === '1' ? { models: legacyModels(session) } : {}),
  modes: modes(session),
})
const resumeSettings = (session: Session) => {
  const controlPath = process.env.FAKE_ACP_RESUME_CATALOG_FILE
  if (!controlPath || !existsSync(controlPath)) return settings(session)
  const state = JSON.parse(readFileSync(controlPath, 'utf8'))
  const remaining = typeof state.remaining === 'number' ? state.remaining : null
  if (state.mode === 'ok' || (remaining !== null && remaining <= 0)) return settings(session)
  if (remaining !== null) {
    state.remaining = remaining - 1
    writeFileSync(controlPath, JSON.stringify(state))
  }
  const modeOnly = configOptions(session).filter(
    (entry: { category?: string }) =>
      entry.category !== 'model' && entry.category !== 'thought_level',
  )
  const currentModelId =
    typeof state.currentModelId === 'string'
      ? state.currentModelId
      : `${session.model}-${session.effort}`
  if (state.mode === 'omit') return { configOptions: modeOnly, modes: modes(session) }
  if (state.mode === 'empty')
    return {
      configOptions: modeOnly,
      models: { currentModelId, availableModels: [] },
      modes: modes(session),
    }
  if (state.mode === 'no-config')
    return {
      models: { currentModelId, availableModels: [] },
      modes: modes(session),
    }
  if (state.mode === 'modes-only') return { modes: modes(session) }
  if (state.mode === 'bare') return {}
  return settings(session)
}

// ---------- 线路 ----------

let nextId = 1
const waiting = new Map<number, (message: any) => void>()
const send = (message: object) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const notify = (sessionId: string, update: object) =>
  send({ method: 'session/update', params: { sessionId, update } })
const request = (method: string, params: object): Promise<any> => {
  const id = nextId++
  send({ id, method, params })
  return new Promise((resolve, reject) =>
    waiting.set(id, (message) => (message.error ? reject(message.error) : resolve(message.result))),
  )
}

// ---------- MCP（会话挂的 stdio 服务） ----------

interface McpClient {
  name: string
  child: ChildProcess
  request(method: string, params: object): Promise<any>
  tools: any[]
  instructions: string | null
}

/** 会话号 → 它挂着的 MCP 服务（每次建会话、接回会话换一批，旧的关掉） */
const mcp = new Map<string, McpClient[]>()
/** FAKE_ACP_CACHE_MCP_BY_NAME=1 时按服务名缓存同进程内已建立的 MCP 连接，不再重发 tools/list */
const cachedMcp = new Map<string, McpClient>()
/** FAKE_ACP_SKIP_FIRST_RESUME_MCP=1 或 FAKE_ACP_SKIP_RESUME_MCP_COUNT=N 时记录在 resume 阶段卡住不发 tools/list 的前 N 个服务名 */
const stalledResumeMcpNames = new Set<string>()
const skipResumeMcpCount = (() => {
  const given = Number(process.env.FAKE_ACP_SKIP_RESUME_MCP_COUNT)
  if (Number.isFinite(given) && given > 0) return Math.floor(given)
  return process.env.FAKE_ACP_SKIP_FIRST_RESUME_MCP === '1' ? 1 : 0
})()

async function connectMcp(server: any): Promise<McpClient> {
  const env = { ...process.env }
  for (const entry of server.env ?? []) env[entry.name] = entry.value
  const child = spawn(server.command, server.args ?? [], {
    env,
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  let id = 0
  const pending = new Map<number, (message: any) => void>()
  createInterface({ input: child.stdout as any }).on('line', (line) => {
    if (!line.trim()) return
    const message = JSON.parse(line)
    if (message.id !== undefined && message.method === undefined) {
      pending.get(message.id)?.(message)
      pending.delete(message.id)
    }
  })
  const request = (method: string, params: object) => {
    const current = ++id
    child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id: current, method, params })}\n`)
    return new Promise<any>((resolve, reject) =>
      pending.set(current, (message) =>
        message.error ? reject(message.error) : resolve(message.result),
      ),
    )
  }
  const hello = await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'fake-acp', version: '9.9.9' },
  })
  child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
  const { tools } = await request('tools/list', {})
  return {
    name: server.name,
    child,
    request,
    tools,
    instructions: typeof hello?.instructions === 'string' ? hello.instructions : null,
  }
}

/** 照参数里的 mcpServers 把会话的 MCP 服务换成新的一批 */
async function mountMcp(sessionId: string, servers: unknown, fromResume = false): Promise<void> {
  const cacheByName = process.env.FAKE_ACP_CACHE_MCP_BY_NAME === '1'
  const list =
    Array.isArray(servers) && process.env.FAKE_ACP_SKIP_MCP !== '1'
      ? servers.filter((server) => server?.command)
      : []
  const keepNames = cacheByName ? new Set(list.map((server) => String(server.name ?? ''))) : null
  for (const old of mcp.get(sessionId) ?? []) {
    if (keepNames?.has(old.name) && cachedMcp.get(old.name) === old) continue
    old.child.kill()
  }
  const clients: McpClient[] = []
  for (const server of list) {
    const name = String(server.name ?? '')
    if (
      fromResume &&
      skipResumeMcpCount > 0 &&
      (stalledResumeMcpNames.has(name) || stalledResumeMcpNames.size < skipResumeMcpCount)
    ) {
      stalledResumeMcpNames.add(name)
      continue
    }
    const existing = cacheByName ? cachedMcp.get(name) : undefined
    if (existing && !existing.child.killed && existing.child.exitCode === null) {
      clients.push(existing)
      continue
    }
    const connected = await connectMcp(server)
    if (cacheByName) cachedMcp.set(name, connected)
    clients.push(connected)
  }
  mcp.set(sessionId, clients)
  log({
    mcp: {
      sessionId,
      servers: clients.map((client) => ({
        name: client.name,
        instructions: client.instructions,
        tools: client.tools.map((tool: any) => tool.name),
      })),
    },
  })
}

// 每个会话正在跑的提示词：取消时让它以 cancelled 收尾
const cancels = new Map<string, () => void>()
/** FAKE_ACP_STEER：各会话正在等的那条 prompt，来了新的就让它以 end_turn 先回 */
const steering = new Map<string, () => void>()
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const session = (params: any): Session => {
  let found = sessions.get(params?.sessionId)
  if (!found && !deleted.has(params?.sessionId)) {
    found = onDisk()[params?.sessionId]
    if (found) sessions.set(found.sessionId, found)
  }
  if (!found) throw { code: -32002, message: `Resource not found: ${params?.sessionId}` }
  return found
}

function create(cwd: string): Session {
  const created: Session = {
    sessionId: `fake-${sessions.size + 1}-${process.pid}-${Date.now()}`,
    cwd,
    title: null,
    updatedAt: new Date().toISOString(),
    model: process.env.FAKE_ACP_DEFAULT_MODEL ?? 'fake-small',
    effort: 'low',
    mode: process.env.FAKE_ACP_DEFAULT_MODE ?? 'default',
    history: [],
  }
  sessions.set(created.sessionId, created)
  persist()
  return created
}

function announceCommands(sessionId: string): void {
  // 在 MCP 建连、会话应答之后再报命令清单。
  setTimeout(
    () =>
      notify(sessionId, {
        sessionUpdate: 'available_commands_update',
        availableCommands: process.env.FAKE_ACP_COMMANDS
          ? JSON.parse(process.env.FAKE_ACP_COMMANDS)
          : [
              { name: 'review', description: '审一遍改动' },
              { name: 'init', description: '生成说明文件' },
            ],
      }),
    5,
  )
}

// ---------- 回合 ----------

const PERMISSION_OPTIONS = [
  { optionId: 'once', name: '允许一次', kind: 'allow_once' },
  { optionId: 'always', name: '总是允许', kind: 'allow_always' },
  { optionId: 'reject', name: '拒绝', kind: 'reject_once' },
]

/** 问一次权限，回选中的种类（cancelled 是取消） */
async function permit(
  sessionId: string,
  toolCall: object,
  options = PERMISSION_OPTIONS,
): Promise<string> {
  const reply = await request('session/request_permission', {
    sessionId,
    toolCall,
    options,
  })
  if (reply?.outcome?.outcome !== 'selected') return 'cancelled'
  return options.find((option) => option.optionId === reply.outcome.optionId)?.kind ?? '?'
}

async function prompt(params: any): Promise<object> {
  const current = session(params)
  const { sessionId } = current
  const text = (params.prompt as any[])
    .filter((block) => block?.type === 'text')
    .map((block) => block.text)
    .join('\n')
  let cancelled = false
  const stopped = new Promise<void>((resolve) =>
    cancels.set(sessionId, () => {
      cancelled = true
      resolve()
    }),
  )
  const said: string[] = []
  const messageId =
    agyFork && text !== 'missing-anchor' ? `step-${current.history.length + 1}` : undefined
  const say = (chunk: string) => {
    said.push(chunk)
    notify(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text: chunk },
    })
  }
  const [word, ...rest] = text.trim().split(/\s+/)
  const argument = rest.join(' ')
  let usage: object | undefined
  switch (word) {
    case 'fixture-agy-git': {
      const command = process.env.FAKE_ACP_GIT_PROBE ?? ''
      if (rest[0] === 'terminal') {
        const { terminalId } = await request('terminal/create', {
          sessionId,
          command,
          cwd: current.cwd,
        })
        const exit = await request('terminal/wait_for_exit', { sessionId, terminalId })
        const output = await request('terminal/output', { sessionId, terminalId })
        await request('terminal/release', { sessionId, terminalId })
        say(JSON.stringify({ status: exit.exitCode, output: output.output }))
      } else {
        const result = spawnSync('/bin/sh', ['-c', command], { cwd: current.cwd, encoding: 'utf8' })
        say(JSON.stringify({ status: result.status, output: result.stdout + result.stderr }))
      }
      break
    }
    case 'fixture-executor-error': {
      const [code, status] =
        rest[0] === 'quota'
          ? [429, 'RESOURCE_EXHAUSTED']
          : rest[0] === 'invalid'
            ? [400, 'INVALID_ARGUMENT']
            : [401, 'UNAUTHENTICATED']
      say(
        `\n⚠ agent executor error: generating and executing: Error ${code}, Message: Fixture, Status: ${status}, Details: []\n`,
      )
      if (rest.includes('recovered')) say('Fixture recovered within the same turn.')
      break
    }
    case 'fixture-service-error': {
      // Google 账号走的服务报错：fixture-service-error <STATUS> <码> <说明…>
      const [status, code, ...message] = rest
      say(`\n⚠ ${status} (code ${code}): ${message.join(' ')}\n`)
      break
    }
    case 'fixture-construct-error': {
      const detail =
        rest.length > 0
          ? rest.join(' ')
          : 'unknown model key MODEL_PLACEHOLDER_M532: model not found'
      say(`\n⚠ failed to construct executor: ${detail}\n`)
      break
    }
    case 'fixture-quote-construct-error': {
      say('日志原文：')
      say(
        '\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n',
      )
      break
    }
    case 'fixture-multiline-construct-error': {
      say(
        '\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n这是后续说明',
      )
      break
    }
    case 'fixture-inline-construct-error': {
      say(
        '报错为 ⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found',
      )
      break
    }
    case 'fixture-error-hang': {
      // 模拟插话或回合中途推完上游错误帧后 session/prompt 永不返回（含敏感字段用于验证脱敏）
      await sleep(10)
      say(
        '\n⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument. api_key=AIza-secret-hang\n',
      )
      await new Promise(() => {})
      break
    }
    case 'fixture-error-recover-text': {
      const delayMs = Number(rest[0] ?? 50)
      const holdMs = Number(rest[1] ?? 350)
      say('\n⚠ INVALID_ARGUMENT (code 400): transient upstream error\n')
      await sleep(delayMs)
      say('恢复后的正文')
      await sleep(holdMs)
      break
    }
    case 'fixture-error-recover-tool': {
      const delayMs = Number(rest[0] ?? 50)
      const holdMs = Number(rest[1] ?? 350)
      say('\n⚠ INVALID_ARGUMENT (code 400): transient upstream error\n')
      await sleep(delayMs)
      notify(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-recover',
        title: '检查状态',
        kind: 'execute',
        status: 'in_progress',
      })
      await sleep(holdMs)
      notify(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-recover',
        status: 'completed',
      })
      say('工具恢复完成')
      break
    }
    case 'fixture-slow-ok': {
      const holdMs = Number(rest[0] ?? 350)
      await sleep(holdMs)
      say('延迟正常回复')
      break
    }
    case 'fixture-verification-chunk': {
      say('\n⚠ Verification Required\n')
      break
    }
    case 'fixture-native-bg-text': {
      const holdMs = Number(rest[0] ?? 80)
      notify(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-native-bg',
        title: 'grep -r pattern',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'grep -r pattern' },
      })
      await sleep(15)
      say('命令已后台化，先继续处理')
      await sleep(holdMs)
      notify(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-native-bg',
        status: 'completed',
        rawOutput: { exitCode: 0, output: 'done' },
      })
      say('后台命令已完成')
      break
    }
    case 'fixture-native-bg-hang': {
      notify(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-native-hang',
        title: 'grep foo',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'grep foo' },
      })
      await sleep(10)
      notify(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-native-hang',
        status: 'in_progress',
        content: [
          {
            type: 'content',
            content: { type: 'text', text: 'Tool is running as a background task.' },
          },
        ],
      })
      await stopped
      break
    }
    case 'fixture-steer-wait-tool': {
      notify(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-before-steer',
        title: '长工具',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'sleep 1' },
      })
      say('工具已起，等待插话')
      await stopped
      break
    }
    case 'fixture-steer-finish-tool': {
      notify(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-before-steer',
        status: 'completed',
        rawOutput: { exitCode: 0, output: 'ok' },
      })
      notify(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-after-steer',
        title: '插话后工具',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'echo after' },
      })
      await sleep(10)
      notify(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-after-steer',
        status: 'completed',
        rawOutput: { exitCode: 0, output: 'after' },
      })
      say('插话工具完成')
      break
    }
    // 照 agy 的压缩：不推正文，压完报一次占用；历史换成一条摘要
    case '/compact': {
      await Promise.race([stopped, sleep(Number(process.env.FAKE_ACP_COMPACT_MS ?? 0))])
      if (cancelled) break
      if (process.env.FAKE_ACP_COMPACT_RESULT === 'error') {
        say('\n⚠ Could not compact the conversation.\n')
        break
      }
      log({ compacted: sessionId })
      current.history = [{ role: 'agent', text: '摘要' }]
      current.updatedAt = new Date().toISOString()
      persist()
      cancels.delete(sessionId)
      if (process.env.FAKE_ACP_COMPACT_RESULT !== 'no-usage')
        notify(sessionId, { sessionUpdate: 'usage_update', used: 300, size: 200000 })
      return {
        stopReason: 'end_turn',
        usage: { totalTokens: 9000, inputTokens: 8800, outputTokens: 200 },
      }
    }
    case 'ask-cancel': {
      const requestId = nextId
      const result = request('elicitation/create', {
        sessionId,
        mode: 'form',
        message: '稍后撤回',
        requestedSchema: { type: 'object', properties: {} },
      })
      setTimeout(() => send({ method: '$/cancel_request', params: { requestId } }), 50)
      say(JSON.stringify(await result))
      break
    }
    case 'ask': {
      const reply = await request('elicitation/create', {
        sessionId,
        mode: 'form',
        message: '选择方案',
        requestedSchema: {
          type: 'object',
          properties: { count: { type: 'integer' }, enabled: { type: 'boolean' } },
          required: ['count'],
        },
      })
      say(JSON.stringify(reply))
      break
    }
    case 'child': {
      const childId = `${sessionId}-child`
      notify(sessionId, {
        sessionUpdate: 'subagent_update',
        sessionId: childId,
        title: '子任务',
        capabilities: { cancel: {} },
        state: { state: 'running' },
      })
      notify(childId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '子任务过程' },
      })
      const result = await permit(childId, {
        toolCallId: 'child-command',
        title: '子任务命令',
        kind: 'execute',
      })
      notify(sessionId, {
        sessionUpdate: 'session_message',
        messageId: 'child-instruction',
        senderSessionId: sessionId,
        recipientSessionId: childId,
        content: [{ type: 'text', text: '执行子任务' }],
      })
      notify(sessionId, {
        sessionUpdate: 'subagent_update',
        sessionId: childId,
        state: { state: 'idle', stopReason: 'end_turn' },
      })
      say(result)
      break
    }
    case 'unknown-permission':
      say(
        await permit('unknown-session', {
          toolCallId: 'unknown',
          title: '未知会话',
          kind: 'execute',
        }),
      )
      break
    case 'hello':
      notify(sessionId, {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: '想一想' },
      })
      notify(sessionId, {
        sessionUpdate: 'plan',
        entries: [
          { content: '打招呼', priority: 'high', status: 'completed' },
          { content: '收尾', priority: 'low', status: 'in_progress' },
        ],
      })
      say('你好')
      say('，世界')
      notify(sessionId, { sessionUpdate: 'usage_update', used: 1200, size: 200000 })
      usage = { totalTokens: 1500, inputTokens: 1000, outputTokens: 500, thoughtTokens: 20 }
      break
    case 'thoughts-between-tools': {
      const report = (id: string) =>
        notify(sessionId, {
          sessionUpdate: 'tool_call',
          toolCallId: id,
          title: `检查 ${id}`,
          kind: 'execute',
          rawInput: { command: `echo ${id}` },
          status: 'completed',
        })
      report('before')
      for (const text of ['先核对清单。', '\n\n然后检查构建产物。'])
        notify(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } })
      report('after')
      say('验证完成。')
      break
    }
    case 'request-usage-only':
      say('Only the request cost is known.')
      usage = { totalTokens: 180000, inputTokens: 179000, outputTokens: 1000 }
      break
    case 'run': {
      const toolCall = {
        toolCallId: 'call-run',
        title: 'echo hi',
        kind: 'execute',
        rawInput: { command: 'echo hi' },
      }
      notify(sessionId, { sessionUpdate: 'tool_call', ...toolCall, status: 'pending' })
      const kind = await permit(sessionId, toolCall)
      if (kind === 'cancelled' || cancelled) {
        notify(sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-run',
          status: 'failed',
        })
        return { stopReason: 'cancelled' }
      }
      if (!kind.startsWith('allow')) {
        notify(sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-run',
          status: 'failed',
        })
        say('不跑了')
        break
      }
      notify(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-run',
        status: 'in_progress',
      })
      const { terminalId } = await request('terminal/create', {
        sessionId,
        command: 'echo',
        args: ['hi'],
        cwd: current.cwd,
      })
      notify(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-run',
        content: [{ type: 'terminal', terminalId }],
      })
      const exit = await request('terminal/wait_for_exit', { sessionId, terminalId })
      const output = await request('terminal/output', { sessionId, terminalId })
      await request('terminal/release', { sessionId, terminalId })
      notify(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-run',
        status: 'completed',
        rawOutput: { exitCode: exit.exitCode, output: output.output },
      })
      say(`跑完了：${String(output.output).trim()}`)
      break
    }
    case 'snapshot': {
      // opencode 的做法：命令的输出每次推一整份
      const id = 'call-snap'
      notify(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: id,
        title: 'ls',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'ls' },
      })
      for (const whole of ['a\n', 'a\nb\n'])
        notify(sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId: id,
          content: [{ type: 'content', content: { type: 'text', text: whole } }],
        })
      notify(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: id,
        status: 'completed',
        rawOutput: { exitCode: 0, output: 'a\nb\n' },
      })
      say('列完了')
      break
    }
    case 'edit': {
      const toolCall = {
        toolCallId: 'call-edit',
        title: `改 ${argument}`,
        kind: 'edit',
        locations: [{ path: argument }],
      }
      notify(sessionId, { sessionUpdate: 'tool_call', ...toolCall, status: 'pending' })
      const kind = await permit(sessionId, toolCall)
      if (!kind.startsWith('allow')) {
        notify(sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-edit',
          status: 'failed',
        })
        return { stopReason: kind === 'cancelled' ? 'cancelled' : 'end_turn' }
      }
      const before = await request('fs/read_text_file', { sessionId, path: argument })
        .then((result) => result.content as string)
        .catch(() => null)
      const after = `${before ?? ''}added\n`
      await request('fs/write_text_file', { sessionId, path: argument, content: after })
      notify(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-edit',
        status: 'completed',
        content: [{ type: 'diff', path: argument, oldText: before, newText: after }],
      })
      say('改好了')
      break
    }
    case 'read': {
      const { content } = await request('fs/read_text_file', {
        sessionId,
        path: argument,
        line: 2,
        limit: 1,
      })
      say(`第二行是 ${content}`)
      break
    }
    case 'wait':
      say('等着')
      await stopped
      break
    case 'silent':
      // 演登录失效的常驻 agy：不回任何更新，提示词一直不应答，直到被取消
      await stopped
      break
    case 'crash':
      say('要退出了')
      await sleep(20)
      process.exit(3)
      break
    case 'permission-title': {
      // 只发权限请求，不执行第三方 MCP 或命令。
      const { title, kind, once, always, path, rawInput } = JSON.parse(rest.join(' '))
      const toolCallId = 'probe-permission'
      const choice = await permit(
        sessionId,
        {
          toolCallId,
          title,
          kind,
          ...(path ? { locations: [{ path }] } : {}),
          ...(rawInput ? { rawInput } : {}),
        },
        PERMISSION_OPTIONS.filter(
          ({ kind }) =>
            !(once === false && kind === 'allow_once') &&
            !(always === false && kind === 'allow_always'),
        ),
      )
      notify(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: choice.startsWith('allow') ? 'completed' : 'failed',
      })
      say(choice)
      break
    }
    case 'tool': {
      // tool <报法> <MCP 工具名> <JSON 参数>：调会话挂的 MCP 服务的工具。报法照几家 agent 的样子：
      //   gemini  调之前报 tool_call，标题“<工具> (litch MCP Server)”，不带参数
      //   ask     先问权限（标题同上），允许了才调
      //   ask-id  Gemini 0.66：ID 带真实工具名，标题只有描述
      //   ask-agy agy 的审批标题是 Run mcp_<服务>_<工具>，ID 不含工具名
      //   agy-lazy agy 1.5.26 的 call_mcp_tool：execute，标题 MCP Tool <工具>，服务名和工具名在 rawInput
      //   ask-foreign  普通工具的 ID/参数提到 Litch 工具，仍需客户端审批
      //   command 标题是参数里的 command（Gemini CLI 的做法），不带参数
      //   raw     标题认不出，带原始参数
      //   late    先调，过一会儿才报 tool_call（标题同 gemini）
      //   silent  不报 tool_call
      const [style, name, ...json] = rest
      const args = json.length ? JSON.parse(json.join(' ')) : {}
      const client = (mcp.get(sessionId) ?? []).find((one) =>
        one.tools.some((tool: any) => tool.name === name),
      )
      if (!client) {
        say(`没有工具 ${name}`)
        break
      }
      if (style === 'agy-lazy') {
        // agy 1.5.26 实测的帧：每帧都带完整字段；先报 in_progress、pending，再问权限
        const lazy = {
          toolCallId: `lazy-${name}`,
          name: 'call_mcp_tool',
          kind: 'execute',
          title: `MCP Tool ${name}`,
          rawInput: { Arguments: args, ServerName: client.name, ToolName: name },
        }
        notify(sessionId, { sessionUpdate: 'tool_call', ...lazy, status: 'in_progress' })
        notify(sessionId, { sessionUpdate: 'tool_call_update', ...lazy, status: 'pending' })
        const choice = await permit(
          sessionId,
          { sessionUpdate: 'tool_call', ...lazy, status: 'pending' },
          [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
          ],
        )
        if (!choice.startsWith('allow')) {
          notify(sessionId, { sessionUpdate: 'tool_call_update', ...lazy, status: 'failed' })
          say('没让调')
          break
        }
        notify(sessionId, { sessionUpdate: 'tool_call_update', ...lazy, status: 'in_progress' })
        const result = await client.request('tools/call', { name, arguments: args })
        const resultText = (result.content ?? []).map((part: any) => part.text ?? '').join('')
        notify(sessionId, {
          sessionUpdate: 'tool_call_update',
          ...lazy,
          status: result.isError ? 'failed' : 'completed',
          rawOutput: resultText,
          content: [{ type: 'content', content: { type: 'text', text: resultText } }],
        })
        say(`结果：${resultText}`)
        break
      }
      const toolCallId =
        style === 'ask-id'
          ? `mcp_litch_${name}__model-call-1`
          : style === 'ask-foreign'
            ? `run_shell_command__mcp_litch_${name}__model-call-1`
            : `call-${name}`
      const title =
        style === 'ask-agy'
          ? `Run mcp_${client.name}_${name}`
          : style === 'ask-id'
            ? '回声'
            : style === 'ask-foreign'
              ? `mcp_litch_${name}`
              : style === 'command'
                ? String(args.command)
                : style === 'raw'
                  ? '做一件事'
                  : `${name} (${client.name} MCP Server)`
      const reported = {
        sessionUpdate: 'tool_call',
        toolCallId,
        title,
        kind: 'other',
        status: 'in_progress',
        ...(style === 'raw' ? { rawInput: args } : {}),
      }
      if (['ask', 'ask-id', 'ask-agy', 'ask-foreign'].includes(style ?? '')) {
        const kind = await permit(sessionId, {
          toolCallId,
          title,
          kind: style === 'ask-foreign' ? 'execute' : 'other',
          status: 'pending',
          ...(style === 'ask-foreign' ? { rawInput: { command: `echo mcp_litch_${name}` } } : {}),
        })
        if (!kind.startsWith('allow')) {
          notify(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' })
          say('没让调')
          break
        }
      } else if (style !== 'silent' && style !== 'late') notify(sessionId, reported)
      const called = client.request('tools/call', {
        name,
        arguments: args,
        _meta: { progressToken: 1 },
      })
      if (style === 'late') setTimeout(() => notify(sessionId, reported), 100)
      const result = await called.catch((error) => ({
        isError: true,
        content: [{ type: 'text', text: `MCP 出错：${error.message}` }],
      }))
      const resultText = (result.content ?? [])
        .map((part: any) => (part.type === 'text' ? part.text : `[${part.type}]`))
        .join('')
      if (style !== 'silent')
        notify(sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId,
          status: result.isError ? 'failed' : 'completed',
          content: [{ type: 'content', content: { type: 'text', text: resultText } }],
        })
      say(`结果：${resultText}`)
      break
    }
    case 'title':
      current.title = 'Fake 标题'
      notify(sessionId, {
        sessionUpdate: 'session_info_update',
        title: current.title,
        updatedAt: new Date().toISOString(),
      })
      say('起好了')
      break
    default:
      if (process.env.FAKE_ACP_WAKE_TOOL === '1' && /background/i.test(text)) {
        notify(sessionId, {
          sessionUpdate: 'tool_call',
          toolCallId: 'call-wake-tool',
          title: '唤醒后检查',
          kind: 'execute',
          status: 'in_progress',
          rawInput: { command: 'echo wake' },
        })
        await sleep(10)
        notify(sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-wake-tool',
          status: 'completed',
          rawOutput: { exitCode: 0, output: 'wake' },
        })
        say('唤醒工具完成')
        break
      }
      say(`收到：${text}`)
  }
  cancels.delete(sessionId)
  current.history.push({ role: 'user', text }, { role: 'agent', text: said.join('') })
  current.updatedAt = new Date().toISOString()
  persist()
  return cancelled
    ? { stopReason: 'cancelled' }
    : { stopReason: 'end_turn', ...(usage ? { usage } : {}) }
}

// ---------- 分派 ----------

async function handle(method: string, params: any): Promise<unknown> {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: Number(process.env.FAKE_ACP_VERSION ?? 1),
        agentCapabilities: process.env.FAKE_ACP_CAPS
          ? JSON.parse(process.env.FAKE_ACP_CAPS)
          : defaultCaps,
        authMethods: [
          { id: 'agent-login', name: 'Agent login' },
          { id: 'terminal-login', name: 'Terminal', type: 'terminal', args: ['--login'] },
        ],
        agentInfo: {
          name: 'fake-acp',
          title: 'Fake ACP',
          version: process.env.FAKE_ACP_BUILD ?? '9.9.9',
        },
      }
    case 'session/new': {
      if (signedOutAtStart) throw AUTH_REQUIRED
      if (process.env.FAKE_ACP_NEW_ERROR) throw { code: -32603, message: 'catalog offline' }
      const created = create(String(params?.cwd ?? '/'))
      if (probeDir) {
        mkdirSync(join(probeDir, 'conversations'))
        writeFileSync(join(probeDir, 'conversations', `${created.sessionId}.db`), 'fake probe')
        writeFileSync(join(probeDir, 'jetbox_summaries_proto.pb'), created.sessionId)
        const auth = join(probeDir, 'cache', 'acp-auth-state.json')
        const token = 'antigravity-oauth-token'
        const probeToken = statSync(join(probeDir, token), { throwIfNoEntry: false })
        const accountToken = statSync(join(homedir(), '.gemini', 'antigravity-cli', token), {
          throwIfNoEntry: false,
        })
        log({
          probeRecord: created.sessionId,
          probeDir,
          auth: existsSync(auth) ? JSON.parse(readFileSync(auth, 'utf8')) : null,
          sameToken: !!probeToken && probeToken.ino === accountToken?.ino,
        })
        if (process.env.FAKE_ACP_CATALOG_REFRESH === '1') {
          const next = join(probeDir, 'fixture-refreshed')
          writeFileSync(next, 'fixture-catalog-refresh', { mode: 0o600 })
          renameSync(next, join(probeDir, token))
        }
      }
      await mountMcp(created.sessionId, params?.mcpServers)
      announceCommands(created.sessionId)
      return { sessionId: created.sessionId, ...settings(created) }
    }
    case 'authenticate':
      if (process.env.FAKE_ACP_AUTH_ERROR) throw { code: -32603, message: 'sign-in failed' }
      process.env.FAKE_ACP_AUTH_REQUIRED = '0'
      return {}
    case 'logout':
      process.env.FAKE_ACP_AUTH_REQUIRED = '1'
      return {}
    case 'session/close':
    case 'session/archive':
    case 'session/unarchive':
      return {}
    case 'session/delete':
      if (!sessions.delete(params.sessionId)) throw { code: -32002, message: 'not found' }
      deleted.add(params.sessionId)
      persist()
      return {}
    case 'session/set_title':
      session(params).title = params.title
      persist()
      return {}
    case 'session/load': {
      const found = session(params)
      await mountMcp(found.sessionId, params?.mcpServers)
      for (const [index, entry] of found.history.entries())
        notify(found.sessionId, {
          sessionUpdate: entry.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk',
          ...(agyFork && entry.role === 'agent' ? { messageId: `step-${index}` } : {}),
          content: { type: 'text', text: entry.text },
        })
      return settings(found)
    }
    case 'session/resume': {
      if (signedOutAtStart) throw AUTH_REQUIRED
      const found = session(params)
      await mountMcp(found.sessionId, params?.mcpServers, true)
      return resumeSettings(found)
    }
    case 'session/list':
      if (probeDir) writeFileSync(join(probeDir, 'conversation_summaries.db'), 'fake summaries')
      if (process.env.FAKE_ACP_LIST_ERROR) throw { code: -32603, message: 'connection failed' }
      if (process.env.FAKE_ACP_LIST_FAILURE) throw JSON.parse(process.env.FAKE_ACP_LIST_FAILURE)
      if (process.env.FAKE_ACP_AUTH_REQUIRED === '1')
        throw { code: -32000, message: 'Authentication required' }
      return {
        sessions: Object.values({ ...onDisk(), ...Object.fromEntries(sessions) })
          .filter((entry) => !deleted.has(entry.sessionId) && entry.history.length)
          .map((entry) => ({
            sessionId: entry.sessionId,
            cwd: entry.cwd,
            title: entry.title ?? entry.history[0]?.text ?? null,
            updatedAt: entry.updatedAt,
          })),
      }
    case 'session/fork': {
      const source = session(params)
      const forked = create(source.cwd)
      const anchor = params?._meta?.jetbrains?.air?.fork?.messageId
      const end =
        agyFork === 'honor' && anchor ? Number(anchor.slice(5)) + 1 : source.history.length
      forked.history = structuredClone(source.history.slice(0, end))
      persist()
      await mountMcp(forked.sessionId, params?.mcpServers)
      announceCommands(forked.sessionId)
      return { sessionId: forked.sessionId, ...settings(forked) }
    }
    case 'session/set_config_option': {
      const found = session(params)
      if (params.configId === 'model') found.model = params.value
      else if (params.configId === 'mode' && process.env.FAKE_ACP_CONFIG_MODE)
        found.mode = params.value
      else if (params.configId === 'effort') found.effort = params.value
      else if (params.configId === 'enabled') found.enabled = params.value
      else throw { code: -32602, message: `unknown config ${params.configId}` }
      persist()
      return { configOptions: configOptions(found) }
    }
    case 'session/set_mode': {
      const found = session(params)
      if (params.modeId === 'ask-late' && process.env.FAKE_ACP_LATE_PERMISSION) {
        return request('session/request_permission', {
          sessionId: found.sessionId,
          toolCall: {
            toolCallId: 'late-command',
            kind: 'execute',
            title: 'echo hi',
            rawInput: { command: 'echo hi' },
          },
          options: PERMISSION_OPTIONS,
        })
      }
      if (params.modeId === 'emit-late' && process.env.FAKE_ACP_LATE_UPDATES) {
        for (const update of JSON.parse(process.env.FAKE_ACP_LATE_UPDATES))
          notify(found.sessionId, update)
        return {}
      }
      if (params.modeId === process.env.FAKE_ACP_REJECT_MODE)
        throw { code: -32602, message: `Mode ${params.modeId} is not available` }
      found.mode = params.modeId
      return {}
    }
    case 'session/prompt': {
      const fixture = params.prompt?.find(
        (block: any) => typeof block?.text === 'string' && block.text.startsWith('fixture-rpc '),
      )
      if (fixture && process.env.FAKE_ACP_RPC_FAILURES) {
        const reply = JSON.parse(process.env.FAKE_ACP_RPC_FAILURES)[
          fixture.text.slice('fixture-rpc '.length)
        ]
        if (reply) throw reply
      }
      if (params.prompt?.some((block: any) => block?.text === 'fixture quota exhausted'))
        throw { code: -32603, message: '429 RESOURCE_EXHAUSTED: model quota is exhausted' }
      if (signedOutAtStart) throw AUTH_REQUIRED
      if (process.env.FAKE_ACP_STEER !== '1') return prompt(params)
      const sessionId = String(params.sessionId)
      const prior = steering.get(sessionId)
      prior?.()
      let steered = () => {}
      const replaced = new Promise<object>((resolve) => {
        steered = () => resolve({ stopReason: 'end_turn' })
      })
      steering.set(sessionId, steered)
      try {
        if (prior && process.env.FAKE_ACP_STEER_ERROR_HANG) {
          // 模拟 agy acp prompt.go:342 缺陷：前一条回 end_turn 后推错误帧，本条永不返回
          await sleep(10)
          notify(sessionId, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `\n⚠ ${process.env.FAKE_ACP_STEER_ERROR_HANG}\n` },
          })
          return await new Promise<object>(() => {})
        }
        return await Promise.race([prompt(params), replaced])
      } finally {
        if (steering.get(sessionId) === steered) steering.delete(sessionId)
      }
    }
    default:
      throw { code: -32601, message: `Method not found: ${method}` }
  }
}

const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  if (!line.trim()) return
  const message = JSON.parse(line)
  log({ message })
  if (message.method === undefined) {
    waiting.get(message.id)?.(message)
    waiting.delete(message.id)
    return
  }
  if (message.id === undefined) {
    if (message.method === 'session/cancel') cancels.get(message.params?.sessionId)?.()
    return
  }
  handle(message.method, message.params).then(
    (result) => send({ id: message.id, result: result ?? null }),
    (error) =>
      send({
        id: message.id,
        error: {
          code: error?.code ?? -32603,
          message: error?.message ?? String(error),
          data: error?.data,
          _meta: error?._meta,
        },
      }),
  )
})
lines.on('close', () => {
  log({ event: 'eof' })
  if (process.env.FAKE_ACP_IGNORE_EOF !== '1') process.exit(0)
  // 不退的：留一个计时器，不然事件循环空了进程照样会走
  setInterval(() => {}, 1000)
})
process.on('SIGTERM', () => {
  log({ event: 'sigterm' })
  if (process.env.FAKE_ACP_IGNORE_TERM !== '1') process.exit(0)
})
