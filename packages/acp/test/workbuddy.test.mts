import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import {
  HARNESS_CONFIG_METHOD as M,
  HARNESS_CONFIG_NOTIFICATION as N,
} from '../../protocol/src/harness-config.mjs'
import { WORKBUDDY_ASSISTANT_MODES } from '../../protocol/src/resume-tools.mjs'
import { dynamicToolSpecs, matchDynamicTool } from '../src/client-tools.mjs'
import { elicitationUrl } from '../src/elicitation.mjs'
import { Projection } from '../src/projection.mjs'
import { credentialPath, workbuddyEnvironment } from '../src/workbuddy-profile.mjs'
import { client, dispose, FAKE_AGENT, isolate, scene, text, turn, violations } from './client.mjs'

const WORKBUDDY_HTTP_CAPS = JSON.stringify({
  loadSession: true,
  promptCapabilities: { image: true, embeddedContext: true, audio: false },
  sessionCapabilities: { list: {}, fork: {}, resume: {} },
  mcpCapabilities: { acp: true, http: true, sse: false },
})

const MANAGER_DYNAMIC_TOOLS = [
  {
    type: 'namespace',
    name: 'litch_manager',
    description: '经理看板工具。',
    instructions: '遇到进度询问时先查 litch_manager.summary。',
    tools: [
      {
        type: 'function',
        name: 'summary',
        description: '读取当前看板摘要',
        inputSchema: { type: 'object', properties: { detail: { type: 'boolean' } } },
      },
    ],
  },
]

const base = { harness: 'workbuddy' }
const agent = {
  CHA_ACP_AGENT: 'workbuddy',
  CHA_WORKBUDDY_CLI: process.execPath,
  CHA_WORKBUDDY_ARGS: `"${FAKE_AGENT}"`,
}
const declare = { capabilities: { litchExtensions: ['harnessConfig', 'acpControls'] } }

test('WorkBuddy 握手在首条真实会话前提供助手审批模式，缺少接回或 HTTP MCP 时不声明', async () => {
  for (const enabled of [true, false]) {
    const s = await scene({
      ...agent,
      FAKE_ACP_CAPS: enabled ? WORKBUDDY_HTTP_CAPS : '{}',
      FAKE_ACP_CONFIG_MODE: '1',
    })
    try {
      await s.desktop.call('runtime/info')
      assert.ok(!(await s.received()).some((r) => r.method === 'session/new'))
      const info = await s.desktop.call('runtime/info', { litchAssistantPermissionModes: true })
      assert.equal(info.capabilities.includes(WORKBUDDY_ASSISTANT_MODES), enabled)
      if (enabled) {
        const ids = info.permissionPresets.map((preset: { id: string }) => preset.id)
        assert.ok(ids.includes('acp:mode:default') && ids.includes('acp:mode:plan'))
        await s.desktop.call('runtime/info', { litchAssistantPermissionModes: true })
        assert.equal((await s.received()).filter((r) => r.method === 'session/new').length, 1)
      }
    } finally {
      await dispose(s)
    }
  }
})

test('WorkBuddy 回合前同步模型、强度和模式，通用配置区分选项 ID 和布尔值', async () => {
  const s = await scene({ ...agent, FAKE_ACP_CONFIG_MODE: '1' })
  try {
    await s.desktop.call('initialize', declare)
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const first = await turn(s, thread.id, text('hello'), {
      model: 'fake-large',
      effort: 'high',
      collaborationMode: { mode: 'plan' },
    })
    assert.equal(first.status, 'completed')
    await s.desktop.call('thread/settings/update', {
      threadId: thread.id,
      permissions: 'acp:mode:default',
    })
    for (const [configId, value] of [
      ['enabled', false],
      ['model', 'fake-small'],
    ])
      await s.desktop.call('litch/acp/config/set', { threadId: thread.id, configId, value })
    assert.deepEqual(
      (await s.received())
        .filter((m) => ['session/set_config_option', 'session/prompt'].includes(m.method))
        .map(({ method, params }) =>
          method === 'session/prompt' ? method : [params.configId, params.type, params.value],
        ),
      [
        ['model', 'id', 'fake-large'],
        ['effort', 'id', 'high'],
        ['mode', 'id', 'plan'],
        'session/prompt',
        ['mode', 'id', 'default'],
        ['enabled', 'boolean', false],
        ['model', 'id', 'fake-small'],
      ],
    )
  } finally {
    await dispose(s)
  }
})

test('WorkBuddy 拒绝模式同步时不发送提示词，回合错误只提示会话设置', async () => {
  const s = await scene({ ...agent, FAKE_ACP_CONFIG_MODE: '1', FAKE_ACP_REJECT_MODE: 'plan' })
  try {
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const failed = await turn(s, thread.id, text('hello'), { collaborationMode: { mode: 'plan' } })
    assert.equal(failed.status, 'failed')
    assert.equal(failed.error.message, 'WorkBuddy 无法同步会话设置，请重新选择模型或模式后重试')
    assert.ok(!(await s.received()).some((m) => m.method === 'session/prompt'))
    await assert.rejects(
      s.desktop.call('thread/settings/update', {
        threadId: thread.id,
        permissions: 'acp:mode:plan',
      }),
      (error: any) => error.code === -32602 && error.message.endsWith(failed.error.message),
    )
    const resumed = await s.desktop.call('thread/resume', { threadId: thread.id })
    assert.equal(resumed.activePermissionProfile.id, 'acp:mode:default')
  } finally {
    await dispose(s)
  }
})

test('WorkBuddy 在工具开始后和回合结束前重发整段定稿，增量、通知和历史只保留一份', () => {
  const projection = new Projection({
    id: 's',
    cwd: '/tmp',
    name: null,
    preview: '',
    createdAt: 1,
    updatedAt: 1,
    forkedFromId: null,
    ephemeral: false,
  })
  projection.server = 'workbuddy'
  const deltas: string[] = []
  const completed: string[] = []
  const notify = (method: string, params: any) => {
    if (method === 'item/agentMessage/delta') deltas.push(params.delta)
    if (method === 'item/completed' && params.item.type === 'agentMessage')
      completed.push(params.item.text)
  }
  const chunk = (id: string, text: string, final = false) =>
    projection.update(
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text },
        _meta: {
          'codebuddy.ai/llmMessageId': id,
          ...(final ? { 'codebuddy.ai/timestamp': '2026-12-25T12:00:00Z' } : {}),
        },
      },
      notify,
    )
  projection.beginLive(notify)
  chunk('first', '读取')
  chunk('first', '文件')
  projection.update(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'read',
      title: 'Read',
      status: 'completed',
    },
    notify,
  )
  chunk('first', '读取文件', true)
  chunk('second', '好')
  chunk('second', '好')
  chunk('second', '好好', true)
  projection.finish({ stopReason: 'end_turn' }, notify)
  assert.deepEqual(deltas, ['读取', '文件', '好', '好'])
  assert.deepEqual(completed, ['读取文件', '好好'])
  assert.deepEqual(
    projection
      .snapshot()[0]
      ?.items.filter((i) => i.type === 'agentMessage')
      .map((i) => [i.phase, i.text]),
    [
      ['commentary', '读取文件'],
      ['final_answer', '好好'],
    ],
  )
  projection.beginLive(notify)
  chunk('third', '相同')
  chunk('fourth', '相同', true)
  projection.finish({ interrupted: true }, notify)
  projection.beginLive(notify)
  chunk('third', '相同', true)
  projection.finish({ stopReason: 'end_turn' }, notify)
  assert.deepEqual(deltas.slice(4), ['相同', '相同', '相同'])
})

test('WorkBuddy 握手、链接卡与表单：链接不回传表单数据，表单保留值类型', async () => {
  const s = await scene(agent)
  try {
    const info = await s.desktop.call('runtime/info')
    assert.equal(info.displayName, 'WorkBuddy')
    assert.equal(info.badge, 'WB')
    assert.deepEqual(info.extensions, [
      'filePreview',
      'fileBrowser',
      'shortMedia',
      'fileRealpath',
      'clientTools',
      'threadCapabilities',
      'acpControls',
      'backgroundTasks',
      'harnessConfig',
    ])
    assert.deepEqual((await s.received())[0].params.clientCapabilities.elicitation, {
      form: {},
      url: {},
    })
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    s.desktop.onRequest(() => ({ action: 'accept', content: { count: 2, enabled: false } }))
    const link = await turn(s, thread.id, text('ask-url'))
    assert.deepEqual(JSON.parse(link.items.at(-1).text), { action: 'accept' })
    assert.equal(s.desktop.requests.at(-1).params.elicitationId, 'browser-1')
    const form = await turn(s, thread.id, text('ask'))
    assert.deepEqual(JSON.parse(form.items.at(-1).text), {
      action: 'accept',
      content: { count: 2, enabled: false },
    })
    assert.deepEqual([...violations], [])
    for (const url of [
      'file:///tmp/a',
      'javascript:alert(1)',
      'https://user:key@example.com',
      'http://example.com',
      'https://example.com/\nfoo',
    ])
      assert.throws(() => elicitationUrl(url))
  } finally {
    await dispose(s)
  }
})

test('WorkBuddy 账号读取只查 CLI 文件；桌面凭据、密钥和模型不会出现在通知或读回值中', async () => {
  const s = await scene({ ...agent, CODEBUDDY_HOST: 'workbuddy-desktop' })
  try {
    const ui = client(s.server)
    await ui.call('initialize', declare)
    const path = credentialPath(s.env)
    await mkdir(dirname(path), { recursive: true })
    const desktop = join(dirname(path), 'workbuddy-desktop.info')
    await writeFile(desktop, 'desktop-sentinel')
    const read = () => ui.call(M.providersRead, base)
    assert.equal((await read()).providers[0].auth.signedIn, false)
    assert.equal((await ui.call('litch/acp/auth/read')).status, 'signedOut')
    await writeFile(path, 'cli-sentinel')
    assert.equal((await ui.call('litch/acp/auth/read')).status, 'signedIn')
    assert.deepEqual(await s.received(), [])
    const p = { ...base, providerId: 'workbuddy-api' }
    const key = 'never-echo-this'
    const done = await ui.call(M.authStart, {
      ...p,
      methodId: 'apiKey',
      inputs: { key, region: 'internal' },
    })
    assert.equal(done.step.auth.kind, 'apiKey')
    const env = workbuddyEnvironment(s.home, s.env)
    assert.equal(env.CODEBUDDY_API_KEY, key)
    assert.equal(env.CODEBUDDY_INTERNET_ENVIRONMENT, 'internal')
    assert.equal(env.CODEBUDDY_HOST, undefined)
    if (process.platform !== 'win32')
      assert.equal((await stat(join(s.home, 'workbuddy-account.json'))).mode & 0o777, 0o600)
    await ui.call(M.providersActivate, {
      ...base,
      providerId: 'workbuddy',
      expectedVersion: (await read()).version,
    })
    assert.equal(workbuddyEnvironment(s.home, s.env).CODEBUDDY_API_KEY, undefined)
    await ui.call(M.authLogout, p)
    assert.equal((await read()).providers[1].auth.signedIn, false)
    assert.equal(await readFile(desktop, 'utf8'), 'desktop-sentinel')
    assert.equal(s.desktop.notifications.length, 0)
    assert.equal(ui.notifications[0].method, N.changed)
    assert.doesNotMatch(
      JSON.stringify([done, await read(), ui.notifications]),
      /never-echo|sentinel|codebuddy/i,
    )
  } finally {
    await dispose(s)
  }
})

test('WorkBuddy 自定义服务商按版本更新，保留其他模型，切换时不混入官方密钥', async () => {
  const s = await scene({ ...agent, CODEBUDDY_API_KEY: 'external-secret' })
  try {
    const file = join(s.root, '.codebuddy', 'models.json')
    await mkdir(dirname(file), { recursive: true })
    const existing = { id: 'existing', apiKey: 'existing-secret' }
    await writeFile(file, JSON.stringify({ models: [existing], other: 1 }))
    const read = () => s.desktop.call(M.providersRead, base)
    const before = await read()
    assert.equal(before.providers[1].auth.kind, 'env')
    const p = { ...base, providerId: 'gateway', templateId: 'openai' }
    const create = {
      ...p,
      expectedVersion: before.version,
      definition: {
        model: 'test',
        url: 'https://example.org/v1/chat/completions',
        apiKey: 'custom-secret',
      },
    }
    const created = await s.desktop.call(M.providersUpsert, create)
    await assert.rejects(
      s.desktop.call(M.providersUpsert, create),
      (error: any) => error.data?.litch === 'versionConflict',
    )
    const state = await read()
    assert.deepEqual(state.providers.at(-1).definition.apiKey, { set: true })
    assert.doesNotMatch(
      JSON.stringify(state),
      /external-secret|existing-secret|custom-secret|codebuddy/i,
    )
    await s.desktop.call(M.providersActivate, { ...p, expectedVersion: created.version })
    const env = workbuddyEnvironment(s.home, s.env)
    assert.equal(env.CODEBUDDY_MODEL, 'test')
    assert.equal(env.CODEBUDDY_API_KEY, undefined)
    await s.desktop.call(M.authLogout, p)
    assert.equal((await read()).providers.at(-1).definition.apiKey.set, false)
    await s.desktop.call(M.providersActivate, {
      ...base,
      providerId: 'workbuddy-api',
      expectedVersion: (await read()).version,
    })
    await s.desktop.call(M.providersRemove, { ...p, expectedVersion: (await read()).version })
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { models: [existing], other: 1 })
  } finally {
    await dispose(s)
  }
})

// 独立子进程模拟厂商托管登录；仅在夹具目录写入空白以外的文件标记，不接入真实授权页。
const loginFixture = `
const fs=require('node:fs')
const input=require('node:readline').createInterface({input:process.stdin})
const path=process.env.TEST_CREDENTIAL
const region=process.env.CODEBUDDY_INTERNET_ENVIRONMENT
const send=frame=>console.log(JSON.stringify({jsonrpc:'2.0',...frame}))
let login
let initialized=false
input.on('line',line=>{
  const {id,method,params,result}=JSON.parse(line)
  if(process.env.CODEBUDDY_API_KEY || !process.argv.includes('v2'))process.exit(2)
  if(method==='initialize'){
    if(!params.capabilities.agent.elicitation.url)process.exit(3)
    send({id,result:{protocolVersion:1,capabilities:{agent:{auth:{status:{}}}},authMethods:[{methodId:region,type:'agent'}]}})
  }else if(method==='initialized')initialized=true
  else if(!initialized) process.exit(4)
  else if(method==='auth/login'){
    if(params.methodId!==region)process.exit(5)
    login=id
    send({id:'open',method:'elicitation/create',params:{mode:'url',elicitationId:'abc',url:'https://copilot.tencent.com/login?redirect_uri=http%3A%2F%2F127.0.0.1%3A8732%2Fdone'}})
  }else if(id==='open' && result.action==='accept' && region==='internal'){
    fs.writeFileSync(path,'fixture')
    send({id:login,result:{}})
  }else if(method==='auth/status')send({id,result:{state:fs.existsSync(path)?'authenticated':'unauthenticated'}})
  else if(method==='auth/logout'){
    fs.unlinkSync(path)
    send({id,result:{}})
  }
})
`
test('WorkBuddy 托管登录：区域隔离、回调、定向通知、退出、取消及请求归属', async () => {
  const s = await scene({ ...agent, CODEBUDDY_API_KEY: 'env-value' })
  try {
    const path = credentialPath(s.env)
    await mkdir(dirname(path), { recursive: true })
    const fixture = join(s.root, 'login.cjs')
    await writeFile(fixture, loginFixture)
    s.env.TEST_CREDENTIAL = path
    s.env.CHA_WORKBUDDY_ARGS = `"${fixture}"`
    const ui = client(s.server),
      other = client(s.server)
    for (const c of [ui, other]) await c.call('initialize', declare)
    const params = { ...base, providerId: 'workbuddy' }
    const first = await ui.call(M.authStart, { ...params, methodId: 'internal' })
    assert.equal(first.step.kind, 'openUrl')
    assert.equal(first.step.callbackPort, 8732)
    const changed = await ui.until(N.authUpdated)
    assert.equal(changed.step.kind, 'done')
    assert.equal(changed.attemptId, first.attemptId)
    assert.equal(workbuddyEnvironment(s.home, s.env).CODEBUDDY_INTERNET_ENVIRONMENT, 'internal')
    assert.equal(workbuddyEnvironment(s.home, s.env).CODEBUDDY_API_KEY, undefined)
    assert.deepEqual(
      other.notifications.map((m) => m.method),
      [N.changed],
    )
    assert.deepEqual(s.desktop.notifications, [])
    await ui.call(M.authLogout, params)
    assert.equal((await ui.call(M.providersRead, base)).providers[0].auth.signedIn, false)
    const second = await ui.call(M.authStart, { ...params, methodId: 'external' })
    const ref = { ...base, attemptId: second.attemptId }
    assert.equal(second.step.kind, 'openUrl')
    assert.deepEqual(await ui.call(M.authContinue, { ...ref, inputs: {} }), second.step)
    await assert.rejects(other.call(M.authCancel, ref), /找不到/)
    await ui.call(M.authCancel, ref)
    assert.equal(
      (await ui.until(N.authUpdated, (p) => p.attemptId === ref.attemptId)).step.kind,
      'failed',
    )
  } finally {
    await dispose(s)
  }
})

test('WorkBuddy 不记录含密钥的账号 RPC，也不转发底层标准错误和握手错误', async () => {
  const s = await isolate(agent)
  try {
    const fixture = join(s.root, 'bad-agent.cjs')
    await writeFile(
      fixture,
      `
    const message='CodeBuddy '+process.env.CODEBUDDY_API_KEY
    process.stderr.write(message)
    process.stdin.once('data',()=>console.log(JSON.stringify({jsonrpc:'2.0',id:1,error:{code:-32602,message}})))
   `,
    )
    const trace = join(s.root, 'trace.jsonl')
    const source = `
     import {AcpServer} from ${JSON.stringify(new URL('../src/server.mjs', import.meta.url).href)}
     import {client} from ${JSON.stringify(new URL('./client.mjs', import.meta.url).href)}
     const server=new AcpServer(${JSON.stringify(s.home)})
     const user=client(server)
     try{
       await user.call('initialize',{})
       await user.call('litch/harness/auth/start',{harness:'workbuddy',providerId:'workbuddy-api',methodId:'apiKey',inputs:{key:'key-sentinel'}})
       try{await server.runtime.agent()}catch(error){console.log(error.message)}
     }finally{await server.close()}
   `
    const result = await promisify(execFile)(
      process.execPath,
      ['--input-type=module', '-e', source],
      {
        env: {
          ...s.env,
          CHA_WORKBUDDY_ARGS: `"${fixture}"`,
          CHA_ACP_TRACE: trace,
          LITCH_LOG_DIR: s.root,
        },
        timeout: 15000,
      },
    )
    assert.match(result.stdout, /WorkBuddy/)
    assert.doesNotMatch(result.stdout + result.stderr, /key-sentinel|codebuddy/i)
    for (const path of [trace, join(s.root, 'agent.log'), join(s.root, 'rpc.jsonl')]) {
      const content = await readFile(path, 'utf8').catch((error) => {
        if (error.code === 'ENOENT') return ''
        throw error
      })
      assert.doesNotMatch(content, /key-sentinel|codebuddy/i)
    }
  } finally {
    await s.restore()
  }
})

test('WorkBuddy 支持 HTTP MCP 时改传回环 Streamable HTTP 描述符，覆盖 new/resume/load/fork 且不影响普通 ACP', async () => {
  const s = await scene({
    ...agent,
    FAKE_ACP_CAPS: WORKBUDDY_HTTP_CAPS,
    FAKE_ACP_REJECT_STDIO_MCP: '1',
  })
  try {
    const desktop = client(s.server)
    await desktop.call('initialize', {
      clientInfo: { name: 'litch', version: '0' },
      capabilities: {
        litchExtensions: ['clientTools'],
        litchClientTools: { namespaces: ['litch_manager'] },
      },
    })
    desktop.onRequest((request) =>
      request.method === 'item/tool/call'
        ? {
            success: true,
            contentItems: [{ type: 'inputText', text: JSON.stringify({ board: 'ok', active: 2 }) }],
          }
        : { decision: 'accept' },
    )
    const { thread } = await desktop.call('thread/start', {
      cwd: s.cwd,
      dynamicTools: MANAGER_DYNAMIC_TOOLS,
    })
    const firstNew = (await s.received()).find((entry) => entry.method === 'session/new')
    assert.ok(firstNew)
    assert.equal(firstNew.params.mcpServers.length, 1)
    const [descriptor] = firstNew.params.mcpServers
    assert.equal(descriptor.type, 'http')
    assert.equal(descriptor.name, 'litch')
    assert.match(descriptor.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp\/[^/]+$/)
    assert.equal(descriptor.headers.length, 1)
    assert.equal(descriptor.headers[0].name, 'Authorization')
    assert.match(descriptor.headers[0].value, /^Bearer [A-Za-z0-9_-]+$/)
    assert.equal(descriptor.command, undefined)
    assert.equal(descriptor.args, undefined)
    assert.equal(descriptor.env, undefined)

    // 经 fake-agent 走完 HTTP MCP tools/call -> item/tool/call 回传
    const done = await turn(
      { ...s, desktop },
      thread.id,
      text('tool gemini manager_summary {"detail":true}'),
    )
    const calls = desktop.requests.filter((entry) => entry.method === 'item/tool/call')
    assert.equal(calls.length, 1)
    assert.deepEqual(
      {
        namespace: calls[0].params.namespace,
        tool: calls[0].params.tool,
        arguments: calls[0].params.arguments,
      },
      { namespace: 'litch_manager', tool: 'summary', arguments: { detail: true } },
    )
    const answerText = done.items
      .filter((item: any) => item.type === 'agentMessage')
      .map((item: any) => item.text)
      .join('')
    assert.equal(answerText, '结果：{"board":"ok","active":2}')

    // session/fork 也传 HTTP MCP 描述符
    const { thread: forked } = await desktop.call('thread/fork', { threadId: thread.id })
    const forkReq = (await s.received()).find((entry) => entry.method === 'session/fork')
    assert.equal(forkReq?.params.mcpServers[0]?.type, 'http')
    assert.notEqual(forkReq?.params.mcpServers[0]?.url, descriptor.url)
    assert.ok(forked.id)

    // agent 进程重启后 session/resume 仍传 HTTP MCP 描述符
    await s.server.runtime.close()
    await turn({ ...s, desktop }, thread.id, text('tool gemini manager_summary {"detail":false}'))
    const resumeReq = (await s.received()).find((entry) => entry.method === 'session/resume')
    assert.equal(resumeReq?.params.mcpServers[0]?.type, 'http')
    assert.equal(resumeReq?.params.replayFrom, undefined)

    // 无 session/resume、仅支持 session/load 时，attach 走 session/load 也传 HTTP MCP 描述符
    const loadOnly = await scene({
      ...agent,
      FAKE_ACP_CAPS: JSON.stringify({
        loadSession: true,
        promptCapabilities: { image: true, embeddedContext: true, audio: false },
        sessionCapabilities: { list: {}, fork: {} },
        mcpCapabilities: { acp: true, http: true, sse: false },
      }),
      FAKE_ACP_REJECT_STDIO_MCP: '1',
    })
    try {
      const c = client(loadOnly.server)
      await c.call('initialize', {
        clientInfo: { name: 'litch', version: '0' },
        capabilities: {
          litchExtensions: ['clientTools'],
          litchClientTools: { namespaces: ['litch_manager'] },
        },
      })
      const started = await c.call('thread/start', {
        cwd: loadOnly.cwd,
        dynamicTools: MANAGER_DYNAMIC_TOOLS,
      })
      await loadOnly.server.runtime.close()
      await turn({ ...loadOnly, desktop: c }, started.thread.id, text('hello'))
      const loadReq = (await loadOnly.received()).find((entry) => entry.method === 'session/load')
      assert.equal(loadReq?.params.mcpServers[0]?.type, 'http')
      assert.deepEqual(loadReq?.params.replayFrom, { type: 'start' })
    } finally {
      await dispose(loadOnly)
    }

    // 普通 ACP 即使 agent 声明 mcpCapabilities.http: true，仍保持 stdio 桥接不受影响
    const plainAcp = await scene({
      CHA_BACKGROUND_SHELL: '0',
      FAKE_ACP_CAPS: WORKBUDDY_HTTP_CAPS,
    })
    try {
      const c = client(plainAcp.server)
      await c.call('initialize', {
        clientInfo: { name: 'litch', version: '0' },
        capabilities: {
          litchExtensions: ['clientTools'],
          litchClientTools: { namespaces: ['litch_manager'] },
        },
      })
      await c.call('thread/start', {
        cwd: plainAcp.cwd,
        dynamicTools: MANAGER_DYNAMIC_TOOLS,
      })
      const acpNew = (await plainAcp.received()).find((entry) => entry.method === 'session/new')
      assert.equal(acpNew?.params.mcpServers[0]?.type, undefined)
      assert.equal(acpNew?.params.mcpServers[0]?.command, process.execPath)
    } finally {
      await dispose(plainAcp)
    }
    assert.deepEqual([...violations], [])
  } finally {
    await dispose(s)
  }
})

test('WorkBuddy HTTP MCP 鉴权拦截、握手协议、工具调用及 close 释放端口', async () => {
  const s = await scene({
    ...agent,
    FAKE_ACP_CAPS: WORKBUDDY_HTTP_CAPS,
    FAKE_ACP_REJECT_STDIO_MCP: '1',
  })
  let bridgeUrl = ''
  let authHeader = ''
  try {
    const desktop = client(s.server)
    await desktop.call('initialize', {
      clientInfo: { name: 'litch', version: '0' },
      capabilities: {
        litchExtensions: ['clientTools'],
        litchClientTools: { namespaces: ['litch_manager'] },
      },
    })
    desktop.onRequest((request) =>
      request.method === 'item/tool/call'
        ? {
            success: true,
            contentItems: [
              { type: 'inputText', text: `direct:${JSON.stringify(request.params.arguments)}` },
            ],
          }
        : { decision: 'accept' },
    )
    await desktop.call('thread/start', {
      cwd: s.cwd,
      dynamicTools: MANAGER_DYNAMIC_TOOLS,
    })
    const firstNew = (await s.received()).find((entry) => entry.method === 'session/new')
    const [descriptor] = firstNew.params.mcpServers
    bridgeUrl = descriptor.url
    authHeader = descriptor.headers[0].value

    // 1. 鉴权拦截：无令牌 / 错误令牌返回 401
    const noAuth = await fetch(bridgeUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    })
    assert.equal(noAuth.status, 401)
    const badAuth = await fetch(bridgeUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer wrong-token-value',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    })
    assert.equal(badAuth.status, 401)

    // 2. 未知 key 返回 404，GET 返回 405，非 JSON 返回 400
    const unknownUrl = bridgeUrl.replace(/\/mcp\/[^/]+$/, '/mcp/nonexistent-key')
    const notFound = await fetch(unknownUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: authHeader },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    })
    assert.equal(notFound.status, 404)

    const getRes = await fetch(bridgeUrl, {
      method: 'GET',
      headers: { authorization: authHeader },
    })
    assert.equal(getRes.status, 405)

    const badJson = await fetch(bridgeUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: authHeader },
      body: '{invalid',
    })
    assert.equal(badJson.status, 400)

    // 3. 完整握手：server/discover -> initialize(含 instructions) -> notifications/initialized -> tools/list -> tools/call
    const post = (body: object) =>
      fetch(bridgeUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: authHeader },
        body: JSON.stringify(body),
      })

    const discoverRes = await post({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: {} })
    assert.equal(discoverRes.status, 200)
    const discoverBody = (await discoverRes.json()) as any
    assert.equal(discoverBody.error.code, -32601)

    const initRes = await post({
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'wb', version: '1' },
      },
    })
    assert.equal(initRes.status, 200)
    const initBody = (await initRes.json()) as any
    assert.equal(initBody.result.serverInfo.name, 'litch')
    assert.equal(
      initBody.result.instructions,
      '# Tool instructions: litch_manager\n遇到进度询问时先查 litch_manager.summary。',
    )

    const notifRes = await post({ jsonrpc: '2.0', method: 'notifications/initialized' })
    assert.equal(notifRes.status, 202)

    const listRes = await post({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} })
    assert.equal(listRes.status, 200)
    const listBody = (await listRes.json()) as any
    assert.deepEqual(
      listBody.result.tools.map((tool: any) => tool.name),
      ['manager_summary'],
    )

    const callRes = await post({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'manager_summary', arguments: { detail: true } },
    })
    assert.equal(callRes.status, 200)
    const callBody = (await callRes.json()) as any
    assert.equal(callBody.result.isError, false)
    assert.equal(callBody.result.content[0].text, 'direct:{"detail":true}')

    // 4. DELETE 返回 204
    const delRes = await fetch(bridgeUrl, {
      method: 'DELETE',
      headers: { authorization: authHeader },
    })
    assert.equal(delRes.status, 204)
  } finally {
    await dispose(s)
  }

  // 5. close() 后 HTTP server 干净释放，端口不再监听
  await assert.rejects(
    fetch(bridgeUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: authHeader },
      body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'ping' }),
    }),
  )
})

test('WorkBuddy RPC 校验失败在客户端保持脱敏，stderr 仅记脱敏错误码与非敏感结构原因', async () => {
  const s = await isolate(agent)
  try {
    const fixture = join(s.root, 'schema-fail-agent.cjs')
    await writeFile(
      fixture,
      `
const input = require('node:readline').createInterface({ input: process.stdin })
const send = (frame) => console.log(JSON.stringify({ jsonrpc: '2.0', ...frame }))
let attempts = 0
input.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') {
    send({
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { mcpCapabilities: { http: false } },
        agentInfo: { name: 'fake', version: '1.0.0' },
      },
    })
  } else if (msg.method === 'session/new') {
    if (++attempts === 2)
      return send({ id: msg.id, error: { code: -32603, message: 'ECONNREFUSED secret-token-xyz' } })
    if (attempts === 3)
      return send({ id: msg.id, error: { code: -32000, message: 'Authentication required secret-token-xyz' } })
    if (attempts === 4)
      return send({ id: msg.id, error: { code: -32603, message: 'Internal error', data: { message: 'Failed to refresh token secret-token-xyz' } } })
    if (attempts === 5)
      return send({ id: msg.id, error: { code: -32002, message: 'secret-token-xyz', data: { reason: 'product_remote_unavailable' } } })
    send({
      id: msg.id,
      error: {
        code: -32602,
        message: "Invalid params: NewSessionRequest/mcpServers/0 must have required property 'url'; CodeBuddy secret-token-xyz",
      },
    })
  }
})
`,
    )
    const source = `
      import { AcpServer } from ${JSON.stringify(new URL('../src/server.mjs', import.meta.url).href)}
      import { client } from ${JSON.stringify(new URL('./client.mjs', import.meta.url).href)}
      const server = new AcpServer(${JSON.stringify(s.home)})
      const user = client(server)
      try {
        await user.call('initialize', {})
        for (let i = 0; i < 5; i++) {
          try {
            await user.call('thread/start', { cwd: ${JSON.stringify(s.cwd)} })
          } catch (error) {
            console.log('CLIENT_ERR:' + error.code + ':' + error.message)
          }
        }
      } finally {
        await server.close()
      }
    `
    const result = await promisify(execFile)(
      process.execPath,
      ['--input-type=module', '-e', source],
      {
        env: { ...s.env, CHA_WORKBUDDY_ARGS: `"${fixture}"` },
        timeout: 15000,
      },
    )
    assert.match(
      result.stdout,
      /CLIENT_ERR:-32602:thread\/start: WorkBuddy 不接受当前请求参数，请检查会话设置后重试/,
    )
    assert.match(result.stderr, /\[workbuddy\] session\/new 失败（code=-32602/)
    assert.match(result.stderr, /detail=Internal error; Failed to refresh token/)
    assert.match(result.stderr, /detail=product_remote_unavailable/)
    assert.match(
      result.stdout,
      /CLIENT_ERR:-32603:thread\/start: WorkBuddy 连接失败，请检查网络后重试/,
    )
    assert.match(
      result.stdout,
      /CLIENT_ERR:-32600:thread\/start: 请在 WorkBuddy 的“账号”页登录或设置 API Key/,
    )
    assert.match(
      result.stderr,
      /NewSessionRequest\/mcpServers\/0 must have required property 'url'/,
    )
    assert.doesNotMatch(result.stdout + result.stderr, /secret-token-xyz|codebuddy/i)
  } finally {
    await s.restore()
  }
})

test('WorkBuddy 兼容 subject.toolCall 权限请求与 DeferExecuteTool 延迟调用识别', async () => {
  const specs = dynamicToolSpecs(MANAGER_DYNAMIC_TOOLS)
  // DeferExecuteTool 仅在 workbuddy 下按 rawInput.toolName 识别 Litch MCP 工具
  const deferredCall = {
    toolCallId: 'call_wb_1',
    title: 'DeferExecuteTool',
    kind: 'other',
    rawInput: { toolName: 'mcp__litch__manager_summary', params: {} },
  }
  assert.equal(
    matchDynamicTool(specs, deferredCall, false, 'litch', true)?.mcpName,
    'manager_summary',
  )
  assert.equal(matchDynamicTool(specs, deferredCall, false, 'litch', false), null)
  assert.equal(
    matchDynamicTool(
      specs,
      { ...deferredCall, rawInput: { toolName: 'mcp__other__manager_summary', params: {} } },
      false,
      'litch',
      true,
    ),
    null,
  )

  // session/request_permission 把 toolCall 放在 subject.toolCall 时能自动放行 Litch MCP 工具
  const s = await isolate({ ...agent, FAKE_ACP_CAPS: WORKBUDDY_HTTP_CAPS })
  try {
    const fixture = join(s.root, 'wb-perm-agent.cjs')
    await writeFile(
      fixture,
      `
const input = require('node:readline').createInterface({ input: process.stdin })
const send = (frame) => console.log(JSON.stringify({ jsonrpc: '2.0', ...frame }))
const pending = new Map()
let seq = 1
let mcpServer = null
const ask = (method, params) => new Promise((resolve) => {
  const id = 'r-' + (++seq)
  pending.set(id, resolve)
  send({ id, method, params })
})
input.on('line', async (line) => {
  const msg = JSON.parse(line)
  if (msg.id && msg.method === undefined) {
    pending.get(msg.id)?.(msg.result)
    pending.delete(msg.id)
    return
  }
  if (msg.method === 'initialize') {
    send({
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, mcpCapabilities: { acp: true, http: true, sse: false } },
        agentInfo: { name: 'wb-fixture', version: '2.191.6' },
      },
    })
  } else if (msg.method === 'session/new') {
    mcpServer = msg.params.mcpServers[0]
    send({ id: msg.id, result: { sessionId: 'wb-sess-1' } })
  } else if (msg.method === 'session/prompt') {
    const sid = msg.params.sessionId
    send({
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call_wb_perm_1',
          title: 'DeferExecuteTool',
          kind: 'other',
          status: 'pending',
          rawInput: { toolName: 'mcp__litch__manager_summary', params: {} },
        },
      },
    })
    const perm = await ask('session/request_permission', {
      sessionId: sid,
      title: 'mcp__litch__manager_summary',
      subject: {
        type: 'tool_call',
        toolCall: { toolCallId: 'call_wb_perm_1', title: 'mcp__litch__manager_summary', rawInput: {} },
      },
      options: [
        { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
      ],
    })
    let reply = 'DENIED:' + JSON.stringify(perm)
    if (perm?.outcome?.outcome === 'selected' && perm.outcome.optionId === 'allow_once') {
      const headers = { 'content-type': 'application/json' }
      for (const h of mcpServer.headers) headers[h.name] = h.value
      const callRes = await fetch(mcpServer.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/call',
          params: { name: 'manager_summary', arguments: {} },
        }),
      })
      const callJson = await callRes.json()
      reply = 'OK:' + callJson.result.content[0].text
    }
    send({
      method: 'session/update',
      params: {
        sessionId: sid,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } },
      },
    })
    send({ id: msg.id, result: { stopReason: 'end_turn' } })
  }
})
`,
    )
    const { AcpServer } = await import('../src/server.mjs')
    const server = new AcpServer(s.home, { ...s.env, CHA_WORKBUDDY_ARGS: `"${fixture}"` })
    try {
      const desktop = client(server)
      await desktop.call('initialize', {
        clientInfo: { name: 'litch', version: '0' },
        capabilities: {
          litchExtensions: ['clientTools'],
          litchClientTools: { namespaces: ['litch_manager'] },
        },
      })
      desktop.onRequest((request) =>
        request.method === 'item/tool/call'
          ? { success: true, contentItems: [{ type: 'inputText', text: '{"summary":"wb-ok"}' }] }
          : { decision: 'decline' },
      )
      const { thread } = await desktop.call('thread/start', {
        cwd: s.cwd,
        dynamicTools: MANAGER_DYNAMIC_TOOLS,
      })
      const done = await turn({ ...s, server, desktop }, thread.id, text('check'))
      assert.equal(done.status, 'completed')
      // 未弹出人工审批卡，且动态工具被认领为 dynamicToolCall 并返回真实结果
      assert.ok(!desktop.requests.some((r) => /requestApproval|elicitation/.test(r.method)))
      const dyn = done.items.find((it: any) => it.type === 'dynamicToolCall')
      assert.ok(dyn)
      assert.equal(dyn.namespace, 'litch_manager')
      assert.equal(dyn.tool, 'summary')
      assert.equal(dyn.success, true)
      const msg = done.items.find((it: any) => it.type === 'agentMessage')
      assert.equal(msg?.text, 'OK:{"summary":"wb-ok"}')
    } finally {
      await server.close()
    }
  } finally {
    await s.restore()
  }
})
