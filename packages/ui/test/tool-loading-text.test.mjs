// 上下文弹层里 Litch 工具的加载情况（composer/tool-loading-text.ts）：常驻多少、按需多少、全部常驻的原因、
// Litch 是否替 CLI 开了工具搜索
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { build } from '../../../node_modules/esbuild/lib/main.js'

const compiled = await build({
  stdin: {
    contents: `export {toolLoadingText, shortBytes} from './src/composer/tool-loading-text.ts';
export {translator} from './src/i18n/index.ts';`,
    resolveDir: new URL('../', import.meta.url).pathname,
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  tsconfig: new URL('../tsconfig.json', import.meta.url).pathname,
})
const mod = { exports: {} }
new Function('module', 'exports', 'require', compiled.outputFiles[0].text)(
  mod,
  mod.exports,
  createRequire(import.meta.url),
)
const { toolLoadingText, shortBytes, translator } = mod.exports

const groups = [
  { group: 'litch_sessions', tools: 16, bytes: 17_000, state: 'upfront' },
  { group: 'litch_manager', tools: 9, bytes: 12_000, state: 'upfront' },
  { group: 'litch_manager', tools: 14, bytes: 20_000, state: 'onDemand' },
  { group: 'litch_browser', tools: 20, bytes: 30_000, state: 'onDemand' },
]

test('按需加载：常驻合计、按需的组、Litch 补了 ENABLE_TOOL_SEARCH 的提示', () => {
  const zh = translator('zh-CN')
  const text = toolLoadingText(
    { mode: 'auto', strategy: 'search', fallback: null, searchEnabledByLitch: true, groups },
    zh,
  )
  assert.equal(text.how, '按需加载（工具搜索）')
  assert.equal(text.resident, `常驻 25 个，约 ${shortBytes(29_000)}`)
  assert.equal(text.onDemand, '按需 34 个：litch_manager, litch_browser')
  assert.match(text.searchHint, /ENABLE_TOOL_SEARCH/)
  assert.equal(shortBytes(29_000), '28 KB')
  assert.equal(shortBytes(4_300), '4.2 KB')
})

test('全部常驻：写原因，没有按需、没有补变量的提示', () => {
  const en = translator('en')
  const all = groups.map((group) => ({ ...group, state: 'upfront' }))
  const text = toolLoadingText(
    {
      mode: 'auto',
      strategy: 'upfront',
      fallback: 'cloud',
      searchEnabledByLitch: false,
      groups: all,
    },
    en,
  )
  assert.equal(text.how, 'All loaded up front: routed through Bedrock, Vertex or Foundry')
  assert.equal(text.onDemand, null)
  assert.equal(text.searchHint, null)
  for (const fallback of ['betasDisabled', 'searchDisabled', 'model'])
    assert.doesNotMatch(
      toolLoadingText(
        { mode: 'auto', strategy: 'upfront', fallback, searchEnabledByLitch: false, groups: all },
        en,
      ).how,
      /context\.tools/,
    )
})
