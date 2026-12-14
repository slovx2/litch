// 真实步骤组件的 props/交互回归；不把 RN Web 布局当作原生触摸证明。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { transformSync } from '../../../node_modules/esbuild/lib/main.js'

const source = transformSync(
  readFileSync(new URL('../src/detail/steps.tsx', import.meta.url), 'utf8'),
  { loader: 'tsx', format: 'cjs', jsx: 'automatic' },
).code
const nodes = (node) =>
  Array.isArray(node)
    ? node.flatMap(nodes)
    : !node || typeof node !== 'object'
      ? []
      : [node, ...nodes(node.props?.children)]
function fixture() {
  const element = (type, props) => ({ type, props })
  const module = { exports: {} }
  const t = Object.assign(
    (key, vars) => (key === 'detail.labelled' ? `${vars.head} ${vars.text}` : key),
    { text: (value) => value },
  )
  const states = []
  let cursor = 0
  const reset = () => {
    cursor = 0
  }
  const useState = (initial) => {
    const index = cursor++
    if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
    const set = (next) => {
      states[index] = typeof next === 'function' ? next(states[index]) : next
    }
    return [states[index], set]
  }
  const modules = {
    '@litch/core': {
      stepKindOf: (item) =>
        item?.kind === 'toolCall' && typeof item.tool === 'string' && /^read\b/i.test(item.tool)
          ? 'read'
          : 'tool',
    },
    react: { memo: (fn) => fn, Children: { toArray: (children) => [children] }, useState },
    'react/jsx-runtime': { jsx: element, jsxs: element },
    'react-native': {
      View: 'view',
      Text: 'text',
      Pressable: 'press',
      ScrollView: 'scroll',
      StyleSheet: { create: (styles) => styles },
    },
    '../ui/theme': { useTheme: () => ({ c: {}, font: { size: {} }, radius: {} }) },
    '../ui/i18n': { useT: () => t },
    './cells': {
      styles: { grow: { flex: 1, minWidth: 0 } },
      useTicking: () => 104000,
      useLasting: () => false,
    },
    './context': {
      useTranscript: () => ({}),
      useToggleInPlace: () => () => {},
      useBackgroundView: () => null,
    },
    '../ui/kit/Icon': { Icon: 'icon', Caret: 'caret' },
    '../ui/kit/marks': { StatusMark: 'status' },
    '../../../../packages/ui/src/app/format.ts': {
      elapsed: () => '1m44s',
      duration: () => '1m44s',
    },
  }
  runInNewContext(source, { module, require: (name) => modules[name] ?? {} })
  return { ...module.exports, reset }
}
for (const state of ['running', 'done', 'failed', 'declined'])
  test(`${state}：命令独占剩余宽度、尾部省略，状态图标可读`, () => {
    const { StepCell } = fixture()
    const tree = StepCell({
      row: {
        key: 'step',
        turnId: 't',
        state,
        item: { id: 'command', kind: 'command', command: 'cd /srv/nebula && verify', startedAt: 1 },
        durationMs: 104000,
        exitCode: state === 'failed' ? 7 : 0,
        expanded: false,
      },
    })
    const flat = nodes(tree)
    const mark = flat.find((n) => n.props?.accessibilityRole === 'image')
    assert.ok(mark.props.accessibilityLabel)
    assert.equal(mark.props.style.flexShrink, 0)
    const command = flat.find((n) => n.props?.children === '$ cd /srv/nebula && verify')
    assert.equal(command.props.numberOfLines, 1)
    assert.equal(command.props.ellipsizeMode, 'tail')
    const stateText = flat
      .filter((n) => n.type === 'text')
      .map((n) => n.props.children)
      .filter((x) => typeof x === 'string')
      .join(' ')
    assert.equal(/command.running|detail.step.failed|detail.step.declined/.test(stateText), false)
  })
test('运行中无输出仍能展开，完整命令可选中，收到增量后复用输出区', () => {
  const { StepCell } = fixture()
  const row = {
    key: 'step',
    turnId: 't',
    state: 'running',
    item: {
      id: 'command',
      kind: 'command',
      command: 'cd /srv/nebula && verify',
      startedAt: 1,
      elided: null,
    },
    expanded: true,
    output: '',
    tail: '',
    durationMs: null,
    exitCode: null,
  }
  const tree = StepCell({ row })
  const detail = nodes(tree).find(
    (n) => typeof n.type === 'function' && n.type.name === 'StepDetail',
  )
  const commandDetail = detail.type(detail.props)
  let rendered = commandDetail.type(commandDetail.props)
  const full = nodes(rendered).find((n) => n.props?.testID === 'command-source')
  assert.equal(full.props.selectable, true)
  assert.equal(full.props.numberOfLines, undefined)
  assert.equal(full.props.children, row.item.command)
  assert.equal(
    nodes(rendered).some((n) => n.type === 'text' && n !== full),
    false,
  )
  row.output = 'Incremental output\n'
  rendered = commandDetail.type(commandDetail.props)
  assert.ok(nodes(rendered).some((n) => n.props?.children === 'Incremental output'))
})

test('移动端展开框默认横向滚动，点击折行按钮切换为自动换行视图', () => {
  const { StepCell, reset } = fixture()
  const row = {
    key: 'step',
    turnId: 't',
    state: 'done',
    item: { id: 'command', kind: 'command', command: 'echo hi', startedAt: 1, elided: null },
    expanded: true,
    output: 'long output line\n',
    tail: '',
    durationMs: 10,
    exitCode: 0,
  }
  const tree = StepCell({ row })
  const detail = nodes(tree).find(
    (n) => typeof n.type === 'function' && n.type.name === 'StepDetail',
  )
  const commandDetail = detail.type(detail.props)
  const rendered = commandDetail.type(commandDetail.props)
  const wellEl = nodes(rendered).find((n) => typeof n.type === 'function' && n.type.name === 'Well')
  assert.ok(wellEl)
  reset()
  let well = wellEl.type(wellEl.props)
  let flat = nodes(well)
  assert.ok(flat.some((n) => n.type === 'scroll' && n.props.horizontal === true))
  const btn = flat.find((n) => n.props?.testID === 'step:wrap')
  assert.ok(btn)
  assert.equal(btn.props.accessibilityState.selected, false)
  assert.equal(btn.props.accessibilityLabel, 'activity.wrap.on')

  btn.props.onPress()
  reset()
  well = wellEl.type(wellEl.props)
  flat = nodes(well)
  assert.equal(
    flat.some((n) => n.type === 'scroll'),
    false,
  )
  const active = flat.find((n) => n.props?.testID === 'step:wrap')
  assert.equal(active.props.accessibilityState.selected, true)
  assert.equal(active.props.accessibilityLabel, 'activity.wrap.off')
})

test('移动端：命令有 summary 时单行优先显示摘要，展开详情仍保留完整原命令', () => {
  const { StepCell } = fixture()
  const row = {
    key: 'step',
    turnId: 't',
    state: 'done',
    item: {
      id: 'command',
      kind: 'command',
      command: 'rg -n unavailable packages/ui',
      summary: '搜索不可用提示文案',
      startedAt: 1,
      elided: null,
    },
    expanded: true,
    output: 'hit\n',
    tail: '',
    durationMs: 25,
    exitCode: 0,
  }
  const tree = StepCell({ row })
  const flat = nodes(tree)
  assert.ok(flat.some((n) => n.props?.children === '搜索不可用提示文案'))
  const detail = flat.find((n) => typeof n.type === 'function' && n.type.name === 'StepDetail')
  const commandDetail = detail.type(detail.props)
  const rendered = commandDetail.type(commandDetail.props)
  const full = nodes(rendered).find((n) => n.props?.testID === 'command-source')
  assert.equal(full.props.children, 'rg -n unavailable packages/ui')
})

test('移动端：读文件步骤显示读取动词与文件名行号', () => {
  const { StepCell } = fixture()
  const tree = StepCell({
    row: {
      key: 'step-read',
      turnId: 't',
      state: 'done',
      item: {
        id: 'read-1',
        kind: 'toolCall',
        source: 'agy',
        tool: 'Read zh-CN-hconfig.ts #L1-297',
        input: [{ kind: 'text', text: '{"Path":"/repo/zh-CN-hconfig.ts"}' }],
        output: [],
        error: null,
        durationMs: 10,
        status: 'completed',
      },
      expanded: false,
      output: '',
      tail: '',
      durationMs: 10,
      exitCode: null,
    },
  })
  const flat = nodes(tree)
  assert.ok(flat.some((n) => n.props?.children === 'tool.read.verb zh-CN-hconfig.ts #L1-297'))
})
