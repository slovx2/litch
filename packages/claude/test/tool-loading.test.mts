import assert from 'node:assert/strict'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { dynamicToolServer } from '../src/dynamic-tools.mjs'
import { goalToolServer } from '../src/goal-tools.mjs'
import { permissionToolServer } from '../src/permission-tools.mjs'
import {
  deferredToolHint,
  loadingOverrides,
  toolLoadingPlan,
  toolLoadingPolicy,
  toolSearchAvailable,
  toolSearchFallback,
} from '../src/tool-loading.mjs'

const model = 'claude-sonnet-4-6'
const active = { ENABLE_TOOL_SEARCH: 'true' }
test('auto 默认分层：不看版本和网关，只在明确不搜索的环境全部常驻', () => {
  const gateway = { ANTHROPIC_BASE_URL: 'https://gateway.invalid' }
  for (const [env, selected] of [
    [{}, model],
    [{}, null],
    [{}, 'opus[1m]'],
    [{}, 'haiku'],
    [{}, 'claude-opus-5-5'],
    [{}, 'claude-sonnet-5-5[1m]'],
    [{}, 'claude-haiku-4-5-20251001'],
    [{}, 'claude-fable-5-2'],
    [gateway, model],
    [gateway, 'deepseek-flash'],
    [{ ANTHROPIC_BASE_URL: 'http://127.0.0.1:1234' }, 'custom-model'],
    [{ ANTHROPIC_BASE_URL: 'not a url' }, model],
    [{ ...gateway, ENABLE_TOOL_SEARCH: 'auto:5' }, model],
    [{ ENABLE_TOOL_SEARCH: 'AUTO' }, model],
    [active, model],
  ] as const)
    assert.equal(toolSearchAvailable(env, selected), true, JSON.stringify([env, selected]))
  for (const [env, selected] of [
    [{ ENABLE_TOOL_SEARCH: 'false' }, model],
    [{ ...gateway, ENABLE_TOOL_SEARCH: 'false' }, 'deepseek-flash'],
    [{ ENABLE_TOOL_SEARCH: 'invalid' }, model],
    [{ ENABLE_TOOL_SEARCH: 'auto:101' }, model],
    [{ ...active, CLAUDE_CODE_USE_VERTEX: '1' }, model],
    [{ ...active, CLAUDE_CODE_USE_BEDROCK: 'true' }, model],
    [{ ...active, CLAUDE_CODE_USE_FOUNDRY: '1' }, model],
    [{ ...active, CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1' }, model],
    [active, 'claude-3-5-haiku'],
    [active, 'claude-3-opus-20240229'],
  ] as const)
    assert.equal(toolSearchAvailable(env, selected), false, JSON.stringify([env, selected]))
})

test('全部常驻的原因按先后只报第一个', () => {
  assert.equal(
    toolSearchFallback(
      { CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1', CLAUDE_CODE_USE_VERTEX: '1' },
      model,
    ),
    'betasDisabled',
  )
  assert.equal(toolSearchFallback({ CLAUDE_CODE_USE_BEDROCK: '1' }, model), 'cloud')
  assert.equal(
    toolSearchFallback({ ENABLE_TOOL_SEARCH: 'false' }, 'claude-3-opus'),
    'searchDisabled',
  )
  assert.equal(toolSearchFallback({}, 'claude-3-opus'), 'model')
  assert.equal(toolSearchFallback({ ANTHROPIC_BASE_URL: 'https://gateway.invalid' }, model), null)
})

test('按需加载且没设 ENABLE_TOOL_SEARCH 时替 CLI 补 true；设了的照传，off 与常驻不补', () => {
  const gateway = { ANTHROPIC_BASE_URL: 'https://gateway.invalid' }
  const auto = toolLoadingPlan(gateway, model)
  assert.deepEqual(
    [auto.mode, auto.strategy, auto.fallback, auto.setSearch],
    ['auto', 'search', null, true],
  )
  const explicitFalse = toolLoadingPlan({ ...gateway, ENABLE_TOOL_SEARCH: 'false' }, model)
  assert.deepEqual(
    [explicitFalse.strategy, explicitFalse.fallback, explicitFalse.setSearch],
    ['upfront', 'searchDisabled', false],
  )
  assert.equal(explicitFalse.defer('litch_browser', 'navigate'), false)
  assert.equal(toolLoadingPlan({ ENABLE_TOOL_SEARCH: 'auto:5' }, model).setSearch, false)
  const on = toolLoadingPlan({ CHA_CLAUDE_TOOL_LOADING: 'on' }, 'claude-3-opus')
  assert.deepEqual([on.strategy, on.fallback, on.setSearch], ['search', null, true])
  assert.equal(
    toolLoadingPlan({ CHA_CLAUDE_TOOL_LOADING: 'on', ENABLE_TOOL_SEARCH: 'false' }, model)
      .setSearch,
    false,
  )
  const off = toolLoadingPlan({ CHA_CLAUDE_TOOL_LOADING: 'off' }, model)
  assert.deepEqual([off.strategy, off.fallback, off.setSearch], ['upfront', null, false])
  assert.equal(off.defer('litch_browser', 'navigate'), false)
  assert.equal(off.defer('external', 'read', { deferLoading: true }), true)
  // 云路由等全部常驻时不补
  assert.equal(toolLoadingPlan({ CLAUDE_CODE_USE_VERTEX: '1' }, model).setSearch, false)
})

test('默认分层、覆盖优先级和调用方逐工具声明；不改原定义', () => {
  const defaults = toolLoadingPolicy(active, model)
  for (const namespace of [
    'litch_browser',
    'litch_computer',
    'litch_tasks',
    'litch_repository',
    'litch_config',
    'litch_machine',
  ])
    assert.equal(defaults(namespace, 'read'), true)
  // 经理里不常用的外部来源、议题、帖子工具按需，其余经理工具常驻
  for (const name of ['external_read', 'issue_create', 'post_get'])
    assert.equal(defaults('litch_manager', name), true, name)
  for (const name of ['summary', 'add', 'update', 'report'])
    assert.equal(defaults('litch_manager', name), false, name)
  assert.equal(defaults('litch_sessions', 'issue_x'), false)
  for (const namespace of [
    'litch_sessions',
    'litch_manager',
    'goal-tools',
    'permission-tools',
    'litch_automation',
    'litch_feishu',
    'litch_background',
    'litch_shell',
    'unknown',
  ])
    assert.equal(defaults(namespace, 'read'), false)
  const declared = Object.freeze({ deferLoading: false })
  const env = {
    ...active,
    CHA_CLAUDE_TOOL_LOADING_OVERRIDES:
      'litch_browser=always,litch_browser.navigate=defer,goal-tools=defer,permission-tools=defer,litch_sessions.read=defer',
  }
  const policy = toolLoadingPolicy(env, model)
  assert.equal(policy('litch_browser', 'snapshot'), false)
  assert.equal(policy('litch_browser', 'navigate'), true)
  assert.equal(policy('litch_browser', 'navigate', declared), false)
  assert.equal(policy('litch_sessions', 'read'), true)
  assert.equal(policy('goal-tools', 'get_goal'), true)
  assert.equal(policy('permission-tools', 'request_permissions'), true)
  for (const mode of ['auto', 'off']) {
    // auto 下的回退取自明确不搜索的环境；off 无论环境都不按默认分层。
    const fallback = toolLoadingPolicy(
      {
        ...env,
        CHA_CLAUDE_TOOL_LOADING: mode,
        ...(mode === 'auto' ? { ENABLE_TOOL_SEARCH: 'false' } : {}),
      },
      model,
    )
    assert.equal(fallback('goal-tools', 'get_goal'), false)
    assert.equal(fallback('litch_browser', 'navigate'), false)
    assert.equal(fallback('external', 'read', { deferLoading: true }), true)
    assert.equal(fallback('external', 'read', { defer_loading: true }), true)
    assert.equal(fallback('external', 'read', { deferLoading: 'true' }), false)
  }
  assert.equal(
    toolLoadingPolicy({ CHA_CLAUDE_TOOL_LOADING: 'on' }, 'claude-3-opus')('litch_browser', 'read'),
    true,
  )
  assert.throws(() => loadingOverrides('litch_browser=false'), /格式无效/)
  assert.throws(() => toolLoadingPolicy({ CHA_CLAUDE_TOOL_LOADING: 'wrong' }, null), /auto/)
  assert.equal(deferredToolHint([]), '')
  assert.match(
    deferredToolHint([{ namespace: 'litch_tasks', name: 'list' }]),
    /ToolSearch.*namespace/s,
  )
})

test('动态、目标、权限 MCP 共用配置，不把自有工具写死常驻', async () => {
  const loading = toolLoadingPolicy(
    {
      ...active,
      CHA_CLAUDE_TOOL_LOADING_OVERRIDES: 'goal-tools.get_goal=defer,permission-tools=defer',
    },
    model,
  )
  const handlers = {
    onEvent: async () => {},
    onPermissionRequest: async () => ({ decision: 'decline' as const }),
  }
  const servers = [
    dynamicToolServer(
      [
        {
          type: 'namespace',
          name: 'litch_tasks',
          tools: [
            {
              type: 'function',
              name: 'list',
              description: '列任务',
              inputSchema: { type: 'object', properties: {} },
            },
          ],
        },
      ],
      handlers,
      () => 'fixture',
      loading,
    ),
    goalToolServer(handlers, () => 'fixture', loading),
    permissionToolServer(
      async () => {
        throw new Error('不调用权限工具')
      },
      () => 'fixture',
      loading,
    ),
  ]
  const all: unknown[][] = []
  for (const server of servers) {
    const client = new Client({ name: 'loading', version: '1.0.0' })
    try {
      const [local, remote] = InMemoryTransport.createLinkedPair()
      await server.instance.connect(remote)
      await client.connect(local)
      all.push((await client.listTools()).tools.map((tool) => tool._meta?.['anthropic/alwaysLoad']))
    } finally {
      await client.close()
      await server.instance.close()
    }
  }
  assert.deepEqual(all, [[undefined], [undefined, true, true], [undefined]])
})
