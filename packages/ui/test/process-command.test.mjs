import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'

const source = transformSync(
  readFileSync(new URL('../src/transcript/activity.tsx', import.meta.url), 'utf8'),
  { loader: 'tsx', format: 'cjs', jsx: 'automatic' },
).code
const element = (type, props) => ({ type, props })
const module = { exports: {} }
let currentItem = null
const t = Object.assign((key) => key, { text: (value) => value })
runInNewContext(source, {
  module,
  require(name) {
    if (name === 'react') return { memo: (fn) => fn }
    if (name === 'react/jsx-runtime') return { jsx: element, jsxs: element, Fragment: 'fragment' }
    if (name === '@litch/core')
      return {
        stepKindOf: (item) =>
          item?.kind === 'toolCall' && typeof item.tool === 'string' && /^read\b/i.test(item.tool)
            ? 'read'
            : 'tool',
      }
    if (name === '../app/appearance.ts') return { useT: () => t }
    if (name === '../app/format.ts') return { duration: (ms) => `${ms}ms` }
    if (name === './command-state.ts') return { commandLook: () => ({ durationMs: null }) }
    if (name === './messages.tsx') return { useItem: () => currentItem }
    if (name === './PeerHead.tsx') return { desktopSessionLink: () => null }
    return {}
  },
})
const command = 'cd /srv/nebula && npm run verify -- --report detailed-results.json'
for (const status of ['inProgress', 'completed', 'failed', 'declined'])
  test(`${status}：无输出也显示完整命令，命令在输出之前且不设置截断`, () => {
    const item = { command, status, output: '', elided: null }
    const node = module.exports.CommandDetail({ item })
    const [full, output] = node.props.children
    assert.equal(full.type, 'pre')
    assert.equal(full.props.children, command)
    assert.equal(full.props['data-command-source'], true)
    assert.equal(output, null)
    item.output = 'Streaming output\n'
    const withOutput = module.exports.CommandDetail({ item }).props.children
    assert.equal(withOutput[0].props.children, command)
    assert.equal(withOutput[1].props.item, item)
    assert.equal(withOutput[1].type, module.exports.OutputWell)
  })

test('命令单行优先显示 summary，展开详情仍保留完整原始命令', () => {
  currentItem = {
    id: 'c1',
    kind: 'command',
    command,
    summary: '校验构建产物',
    status: 'completed',
    output: 'ok\n',
    elided: null,
  }
  const row = module.exports.Command({ deviceId: 'd', sessionId: 's', itemId: 'c1' })
  assert.equal(row.props.target, '校验构建产物')
  const detail = row.props.detail()
  assert.equal(detail.props.item.command, command)
})

test('读文件步骤单行显示读取动词与文件名行号，不暴露丑陋来源前缀', () => {
  currentItem = {
    id: 'r1',
    kind: 'toolCall',
    source: 'agy',
    tool: 'Read zh-CN-hconfig.ts #L1-297',
    input: [{ kind: 'text', text: '{"Path":"/repo/zh-CN-hconfig.ts"}' }],
    output: [],
    error: null,
    durationMs: 12,
    status: 'completed',
  }
  const row = module.exports.ToolCall({ deviceId: 'd', sessionId: 's', itemId: 'r1' })
  assert.equal(row.props.icon, 'file')
  assert.equal(row.props.verb, 'tool.read.verb')
  assert.equal(row.props.target, 'zh-CN-hconfig.ts #L1-297')
})
