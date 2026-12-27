import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import type { ManagedWorkBuddy } from '../../protocol/src/managed-provider.mjs'
import { AcpRuntime } from '../src/runtime.mjs'
import { AcpServer } from '../src/server.mjs'
import { managedEnvironment, prepareProduct, WorkBuddyAnswer } from '../src/workbuddy-product.mjs'
import { workbuddyEnvironment } from '../src/workbuddy-profile.mjs'
import { isolate } from './client.mjs'

const provider: ManagedWorkBuddy = {
  harness: 'workbuddy',
  credential: 'synthetic-only',
  providerId: 'example',
  catalogVersion: '1',
  baseUrl: 'https://example.invalid/v1',
  defaultModel: 'responses',
  models: (['responses', 'chat'] as const).map((api) => ({
    id: api,
    name: api,
    api,
    supportsToolCall: true,
    supportsReasoning: true,
    maxInputTokens: 1234,
    maxOutputTokens: 123,
  })),
}

test('完整 WorkBuddy 产品覆盖所有显式列表；临时文件私有，启动失败也删除', async () => {
  const s = await isolate({ CHA_ACP_AGENT: 'workbuddy' })
  try {
    const cli = join(s.root, 'bin', 'codebuddy-acp-server')
    mkdirSync(join(s.root, 'bin'))
    writeFileSync(cli, '#!/usr/bin/env node\nprocess.exit(1)', { mode: 0o700 })
    writeFileSync(
      join(s.root, 'package.json'),
      JSON.stringify({ name: '@tencent-ai/codebuddy-code', version: '2.191.6' }),
    )
    const base = {
      productConfigEnv: 'env',
      productConfigPathEnv: 'path',
      agents: [
        { name: 'cli', tags: ['default'], models: ['old'] },
        { name: 'sub', models: [] },
        { name: 'inherit' },
      ],
      productFeatures: { CustomModelsJSON: true },
      prompts: ['original'],
      builtInMarketplaces: { old: true },
    }
    writeFileSync(join(s.root, 'product.json'), JSON.stringify(base))
    mkdirSync(s.home, { recursive: true })
    const product = prepareProduct(s.home, cli, provider)
    const path = product.args.at(-1)
    assert.ok(path)
    if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600)
    const { configuration: c } = JSON.parse(readFileSync(path, 'utf8'))
    assert.deepEqual(
      c.agents.map((a: any) => a.models),
      [['responses', 'chat'], ['responses', 'chat'], undefined],
    )
    assert.equal(c.models[0].api, 'openai-responses')
    assert.ok(!('api' in c.models[1]))
    assert.equal(c.models[0].apiKey, provider.credential)
    assert.deepEqual(c.prompts, base.prompts)
    assert.ok(!('productConfigEnv' in c) && !('productConfigPathEnv' in c))
    assert.equal(c.productFeatures.CustomModelsJSON, false)
    assert.equal(c.telemetry.tracing.enabled, false)
    assert.deepEqual(c.builtInMarketplaces, {})
    product.cleanup()
    const runtime = new AcpRuntime(
      s.home,
      { request: async () => null, notification() {}, closed() {}, provider },
      { ...s.env, CHA_WORKBUDDY_CLI: cli },
    )
    await assert.rejects(runtime.agent())
    assert.equal(
      readdirSync(s.home).some((f) => f.startsWith('host-product-')),
      false,
    )
  } finally {
    await s.restore()
  }
})

test('托管 WorkBuddy 不接收官方凭据或本地缓存，保留历史目录，切回官方仍用原环境', async () => {
  const s = await isolate({ CHA_ACP_AGENT: 'workbuddy' })
  try {
    const source = {
      HOME: s.root,
      USERPROFILE: s.root,
      CODEBUDDY_MODEL: 'old',
      CODEBUDDY_API_KEY: 'old',
      OPENAI_API_KEY: 'old',
      CODEBUDDY_CREDENTIALS_IN_MEMORY: '0',
      CODEBUDDY_DISABLE_LOCAL_STORAGE: '0',
      CODEBUDDY_AUTH_SESSION_FILE_DESCRIPTOR: '3',
      CODEBUDDY_AUTH_FILE_PATH: join(s.root, 'official.info'),
    }
    const env = managedEnvironment(source)
    assert.equal(env.CODEBUDDY_CONFIG_DIR, join(s.root, '.codebuddy'))
    assert.equal(env.CODEBUDDY_CREDENTIALS_IN_MEMORY, '1')
    assert.equal(env.CODEBUDDY_DISABLE_LOCAL_STORAGE, '1')
    assert.equal(env.CODEBUDDY_AUTH_SESSION_FILE_DESCRIPTOR, undefined)
    assert.equal(env.CODEBUDDY_AUTH_FILE_PATH, undefined)
    assert.equal(env.CODEBUDDY_MODEL, undefined)
    assert.equal(env.CODEBUDDY_API_KEY, undefined)
    assert.equal(env.OPENAI_API_KEY, undefined)
    const official = workbuddyEnvironment(s.home, { ...source, CODEBUDDY_API_KEY: '' })
    assert.equal(official.CODEBUDDY_CREDENTIALS_IN_MEMORY, '0')
    assert.equal(official.CODEBUDDY_DISABLE_LOCAL_STORAGE, '0')
    assert.equal(official.CODEBUDDY_AUTH_FILE_PATH, source.CODEBUDDY_AUTH_FILE_PATH)
  } finally {
    await s.restore()
  }
})

test('WorkBuddy 换代同时失效全局、会话和 live 目录，保留工作目录与历史', async () => {
  const f = await isolate({ CHA_ACP_AGENT: 'workbuddy' })
  const server = new AcpServer(f.home, f.env, null)
  try {
    const id = 'existing'
    const old = { models: { currentModelId: 'old', availableModels: [{ modelId: 'old' }] } }
    server.store.setMeta('session', id, {
      id,
      cwd: f.cwd,
      createdAt: 1,
      updatedAt: 1,
      spoken: true,
    })
    for (const key of [id, '']) server.store.setMeta('catalog', key, old)
    await server.load(id)
    assert.ok(server.latestCatalog())
    server.accountChanged()
    assert.equal(server.latestCatalog(), null)
    for (const key of [id, '']) assert.equal(server.store.getMeta('catalog', key), null)
    assert.equal(server.record(id)?.cwd, f.cwd)
  } finally {
    await server.close()
    await f.restore()
  }
})

test('WorkBuddy 空回答、断流重试或只有工具前回答时，end_turn 不能证明成功', () => {
  const answer = new WorkBuddyAnswer()
  assert.equal(answer.complete(), false)
  const chunk = {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'fragment' },
  }
  const usage = { sessionUpdate: 'usage_update', _meta: { usage: { completion_tokens: 17 } } }
  for (let i = 0; i < 4; i++) answer.update(chunk)
  assert.equal(answer.complete(), false)
  answer.update(usage)
  assert.equal(answer.complete(), false)
  answer.update({ ...chunk, _meta: { 'codebuddy.ai/timestamp': 'now' } })
  assert.equal(answer.complete(), true)
  answer.update({ sessionUpdate: 'tool_call' })
  assert.equal(answer.complete(), false)
})

function toolAnswer() {
  const answer = new WorkBuddyAnswer()
  const usage = (id: string) =>
    answer.update({
      sessionUpdate: 'usage_update',
      _meta: { 'codebuddy.ai/messageId': id, usage: { outputTokens: 8 } },
    })
  const tool = (toolCallId: string, status: string) =>
    answer.update({ sessionUpdate: 'tool_call_update', toolCallId, status })
  tool('a', 'pending')
  tool('b', 'pending')
  usage('first')
  tool('a', 'completed')
  tool('b', 'completed')
  return { answer, usage, tool }
}

test('纯工具回合完成后收到新请求的用量即可成功；旧用量重放或工具失败不能成功', () => {
  const { answer, usage, tool } = toolAnswer()
  assert.equal(answer.complete(), false)
  usage('first')
  assert.equal(answer.complete(), false)
  usage('second')
  assert.equal(answer.complete(), true)
  tool('c', 'failed')
  usage('third')
  assert.equal(answer.complete(), false)
})

test('工具完成后断流：有前缀但无定稿，随后收到用量也不算完整', () => {
  const { answer, usage } = toolAnswer()
  answer.update({ sessionUpdate: 'agent_message_chunk', content: { text: 'partial' } })
  usage('second')
  assert.equal(answer.complete(), false)
})
