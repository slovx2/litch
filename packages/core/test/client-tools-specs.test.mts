// 建会话时带的客户端工具定义（packages/protocol/src/client-tools-specs.mts）要过原生 codex 的校验：
// 不过的话 codex 整个拒绝 thread/start，Litch 在 Codex 上一个会话都建不成（0.8.0 就这样，命名空间说明超长）。
// 规矩只有一份，照上游逐条抄在 packages/shared/test/codex-params.mts（validate_dynamic_tools 连同参数结构的整理与反序列化）；
// 核心真的发出去的整份参数（连同工具定义）在 codex-params.test.mts 里核对，真的对着 codex 走一遍在
// scripts/check-client-tools-codex.mjs 和 apps/desktop/scripts/check-first-turn.mjs。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CLIENT_TOOL_NAMESPACE,
  type ClientToolFunctionSpec,
} from '../../protocol/src/client-tools.mjs'
import { signInResult } from '../../protocol/src/client-tools-browser.mjs'
import { MANAGER_CHAT_TOOL } from '../../protocol/src/client-tools-manager-chat.mjs'
import { clientToolSpecs } from '../../protocol/src/client-tools-specs.mjs'
import { dynamicToolProblems } from '../../shared/test/codex-params.mjs'

const specs = clientToolSpecs(Object.values(CLIENT_TOOL_NAMESPACE))

test('每个命名空间都有定义', () => {
  assert.deepEqual(
    specs.map((spec) => spec.name),
    Object.values(CLIENT_TOOL_NAMESPACE),
  )
})

test('过得了原生 codex 的校验', () => {
  assert.deepEqual(dynamicToolProblems(specs), [])
})

test('每个工具的参数最外层是对象', () => {
  // 守的是模型接口（OpenAI、Anthropic 的函数调用都要求参数是对象）的要求，不是 codex 的：codex 的整理
  // 对最外层不是对象的结构不报错（没有类型提示的会被清空），过得了上面那一条也照样会让模型那一头出错
  for (const spec of specs)
    for (const tool of spec.tools)
      assert.equal(tool.inputSchema.type, 'object', `${spec.name}.${tool.name} 的参数要是对象`)
})

test('Codex 丢弃的约束按工具检查：常规工具只丢数值范围，经理对话工具另有长度与去重约束', () => {
  const chat: ReadonlySet<string> = new Set(Object.values(MANAGER_CHAT_TOOL))
  const dropped = new Set<string>()
  dynamicToolProblems(
    specs.map((spec) =>
      spec.name === CLIENT_TOOL_NAMESPACE.manager
        ? { ...spec, tools: spec.tools.filter(({ name }) => !chat.has(name)) }
        : spec,
    ),
    dropped,
  )
  // codex 的参数结构（codex-rs/tools/src/json_schema/types.rs 的 JsonSchema）不认范围：模型看不到上下限，
  // 写在说明里的才看得到。新用到别的会被丢掉的键时这里会知道
  assert.deepEqual([...dropped].sort(), ['maximum', 'minimum'])
  const manager = specs.find(({ name }) => name === CLIENT_TOOL_NAMESPACE.manager)
  assert.ok(manager)
  const byTool = [
    [MANAGER_CHAT_TOOL.chatDistill, ['maxLength', 'minLength', 'uniqueItems']],
    [MANAGER_CHAT_TOOL.chatSkip, ['minLength', 'uniqueItems']],
    [MANAGER_CHAT_TOOL.chatMessages, ['maximum', 'minimum']],
  ] as const
  for (const [name, expected] of byTool) {
    const tool: ClientToolFunctionSpec | undefined = manager.tools.find(
      (entry) => entry.name === name,
    )
    assert.ok(tool)
    const lost = new Set<string>()
    assert.deepEqual(dynamicToolProblems([tool], lost), [])
    assert.deepEqual([...lost].sort(), expected, name)
  }
  const distill = manager.tools.find(({ name }) => name === MANAGER_CHAT_TOOL.chatDistill)
  const fields = distill?.inputSchema.properties as { text?: { description?: string } } | undefined
  assert.match(fields?.text?.description ?? '', /at most 2000 characters/)
  assert.match(
    manager.tools.find(({ name }) => name === MANAGER_CHAT_TOOL.chatMessages)?.description ?? '',
    /returns at most 30/,
  )
})

test('litch_computer 的说明按桌面的平台出：Windows 那份也过得了校验，多一个 window 参数', () => {
  const [mac] = clientToolSpecs([CLIENT_TOOL_NAMESPACE.computer], { machine: null })
  const [win] = clientToolSpecs([CLIENT_TOOL_NAMESPACE.computer], {
    machine: null,
    desktopPlatform: 'win32',
  })
  assert.ok(mac && win)
  assert.deepEqual(dynamicToolProblems([win]), [])
  assert.match(mac.description, /macOS apps/)
  assert.match(mac.description, /without a window/)
  assert.match(win.description, /^Control Windows apps/)
  assert.match(win.description, /Windows key/)
  assert.deepEqual(
    win.tools.map((tool) => tool.name),
    mac.tools.map((tool) => tool.name),
  )
  for (const tool of win.tools) {
    const properties = tool.inputSchema.properties as Record<string, unknown>
    if (tool.name === 'list_apps') continue
    assert.ok('window' in properties, `${tool.name} 在 Windows 上要有 window`)
  }
  for (const tool of mac.tools) {
    assert.ok(!('window' in (tool.inputSchema.properties as Record<string, unknown>)))
  }
  // 认不出的平台按 macOS
  const [other] = clientToolSpecs([CLIENT_TOOL_NAMESPACE.computer], {
    machine: null,
    desktopPlatform: 'linux',
  })
  assert.equal(other?.description, mac.description)
})

test('litch_browser 的命名空间说明不超过 1024 个字（codex 的上限；安全规则加句子时最容易超）', () => {
  const browser = specs.find((spec) => spec.name === CLIENT_TOOL_NAMESPACE.browser)
  assert.ok(browser)
  assert.ok(
    browser.description.length <= 1024,
    `litch_browser 的说明有 ${browser.description.length} 个字`,
  )
  // 浏览器可使用任务已授权的凭据直接登录；需要用户本人操作时仍保留手动登录入口。
  assert.match(browser.description, /Sign in directly with available authorized credentials/)
  assert.match(browser.description, /including those provided in the task or chat/)
  assert.match(
    browser.description,
    /Use `request_sign_in` only when credentials are unavailable or the user must act/,
  )
  assert.match(browser.description, /other modes request manual sign-in/)
  assert.ok(browser.tools.some((tool) => tool.name === 'request_sign_in'))
  // 直接登录规则只适用于浏览器，不能改变两个平台的 Computer Use 敏感操作审批。
  for (const desktopPlatform of ['darwin', 'win32'] as const) {
    const [computer] = clientToolSpecs([CLIENT_TOOL_NAMESPACE.computer], {
      machine: null,
      desktopPlatform,
    })
    assert.ok(computer)
    assert.match(computer.description, /Ask the user before anything irreversible or sensitive/)
    assert.match(computer.description, /entering passwords or personal data/)
    assert.doesNotMatch(computer.description, /Sign in directly/)
  }
})

test('request_sign_in 只增不改：原有的 tabId、site、reason 和必填照旧，新加的提示都是可选的平铺字符串', () => {
  const browser = specs.find((spec) => spec.name === CLIENT_TOOL_NAMESPACE.browser)
  const signIn = browser?.tools.find((tool) => tool.name === 'request_sign_in')
  assert.ok(signIn)
  const properties = signIn.inputSchema.properties as Record<string, Record<string, unknown>>
  assert.deepEqual(Object.keys(properties), [
    'tabId',
    'site',
    'reason',
    'origin',
    'usernameRef',
    'passwordRef',
    'submitRef',
  ])
  // 老的模型调用只带这三个、只有 reason 必填：新参数一个都不能变成必填
  assert.deepEqual(signIn.inputSchema.required, ['reason'])
  for (const name of ['origin', 'usernameRef', 'passwordRef', 'submitRef'])
    assert.deepEqual(Object.keys(properties[name] ?? {}), ['type', 'description'], name)
  for (const name of ['tabId', 'site', 'reason']) assert.equal(properties[name]?.type, 'string')
})

test('手动登录结果区分拒绝、来源变化和过期', () => {
  assert.match(signInResult.declined('GitHub'), /user declined/)
  assert.match(signInResult.originChanged(), /requested origin/)
  assert.match(signInResult.expired(), /expired before anyone answered/)
})
