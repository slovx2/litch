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
import { elicitationUrl } from '../src/elicitation.mjs'
import { credentialPath, workbuddyEnvironment } from '../src/workbuddy-profile.mjs'
import { client, dispose, FAKE_AGENT, isolate, scene, text, turn, violations } from './client.mjs'

const base = { harness: 'workbuddy' }
const agent = {
  CHA_ACP_AGENT: 'workbuddy',
  CHA_WORKBUDDY_CLI: process.execPath,
  CHA_WORKBUDDY_ARGS: `"${FAKE_AGENT}"`,
}
const declare = { capabilities: { litchExtensions: ['harnessConfig', 'acpControls'] } }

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
