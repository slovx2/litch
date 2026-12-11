import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'

const nodes = (node) =>
  Array.isArray(node)
    ? node.flatMap(nodes)
    : !node || typeof node !== 'object'
      ? []
      : [node, ...nodes(node.props?.children)]

function loadModule(relativePath, overrides = {}) {
  const source = transformSync(readFileSync(new URL(relativePath, import.meta.url), 'utf8'), {
    loader: 'tsx',
    format: 'cjs',
    jsx: 'automatic',
  }).code
  const element = (type, props) => ({ type, props })
  const module = { exports: {} }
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
  const t = Object.assign((key) => key, { text: (v) => (typeof v === 'string' ? v : v.key) })
  const modules = {
    react: {
      memo: (fn) => fn,
      Fragment: 'fragment',
      useState,
      useMemo: (fn) => fn(),
      useRef: (v) => ({ current: v }),
      useContext: () => () => {},
    },
    'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: 'fragment' },
    '../app/appearance.ts': { useT: () => t },
    '../app/icons.tsx': {
      Icon: 'icon',
      Ban: 'ban',
      Caret: 'caret',
      Check: 'check',
      Close: 'close',
    },
    '../diff/state.ts': { openDiffAt: () => {} },
    '../files/lines.ts': { byteSize: (n) => `${n} B` },
    './FileLinks.tsx': { ToolPath: 'tool-path' },
    './media/ToolImages.tsx': {
      ToolImageGroup: 'img-group',
      ToolImageStrip: 'img-strip',
      ToolImageSummary: 'img-summary',
    },
    './Diff.tsx': { Diff: 'diff-view' },
    './PeerHead.tsx': { desktopSessionLink: () => null, PeerLinks: 'peer-links' },
    './messages.tsx': { sessionKeyOf: () => 's', useItem: () => null },
    './scroll.ts': { usePin: () => () => {} },
    './state.ts': { seenSince: () => 0, TurnTouch: {}, useFold: () => [false, () => {}] },
    './steps-text.ts': {
      messageTarget: () => '',
      nowOf: () => '',
      stepsSummary: () => '',
      suggestTitles: () => '',
    },
    '../app/clock.ts': { useElapsed: () => 0 },
    '../app/format.ts': { duration: () => '', elapsed: () => '' },
    '../app/ImageViewer.tsx': { ImageViewer: 'img-viewer' },
    '../app/services.tsx': { useKey: () => null, useKeys: () => [] },
    '../tree/agents.ts': { openAgent: () => {} },
    './command-state.ts': { commandLook: () => ({ durationMs: null }), commandState: () => '' },
    ...overrides,
  }
  runInNewContext(source, {
    module,
    require(name) {
      return modules[name] ?? {}
    },
  })
  return { exports: module.exports, reset }
}

const renderTree = (fn, props, reset) => {
  reset()
  const expand = (node) => {
    if (Array.isArray(node)) return node.map(expand)
    if (!node || typeof node !== 'object') return node
    if (typeof node.type === 'function') return expand(node.type(node.props))
    if (node.props?.children !== undefined) {
      return { ...node, props: { ...node.props, children: expand(node.props.children) } }
    }
    return node
  }
  return expand(fn(props))
}

test('ToolDetail：自动换行按钮默认关闭，点击后同步切换参数与结果的换行状态', () => {
  const { exports, reset } = loadModule('../src/transcript/activity.tsx')
  const item = {
    id: 't1',
    kind: 'toolCall',
    tool: 'read_file',
    status: 'completed',
    input: [{ kind: 'text', text: '{"path":"/very/long/path"}' }],
    output: [{ kind: 'text', text: 'a'.repeat(200) }],
    error: null,
    durationMs: 12,
  }
  let tree = renderTree(exports.ToolDetail, { item, deviceId: 'd', sessionId: 's' }, reset)
  let flat = nodes(tree)
  const toggles = flat.filter((n) => n.props?.['data-act'] === 'toggle-wrap')
  assert.equal(toggles.length, 1, '参数和结果共用一个换行切换按钮')
  assert.equal(toggles[0].props['aria-pressed'], false)
  assert.equal(toggles[0].props.title, 'activity.wrap.on')
  let wells = flat.filter((n) => n.props?.className === 'well')
  assert.equal(wells.length, 2)
  assert.equal(wells[0].props['data-wrap'], undefined)
  assert.equal(wells[1].props['data-wrap'], undefined)

  toggles[0].props.onClick()
  tree = renderTree(exports.ToolDetail, { item, deviceId: 'd', sessionId: 's' }, reset)
  flat = nodes(tree)
  const active = flat.find((n) => n.props?.['data-act'] === 'toggle-wrap')
  assert.equal(active.props['aria-pressed'], true)
  assert.equal(active.props.title, 'activity.wrap.off')
  wells = flat.filter((n) => n.props?.className === 'well')
  assert.equal(wells[0].props['data-wrap'], 'on')
  assert.equal(wells[1].props['data-wrap'], 'on')
})

test('OutputWell：命令输出展开框提供自动换行切换按钮并更新 data-wrap', () => {
  const { exports, reset } = loadModule('../src/transcript/activity.tsx')
  const item = {
    id: 'c1',
    kind: 'command',
    command: 'echo hi',
    output: 'x'.repeat(200),
    elided: null,
  }
  let tree = renderTree(exports.OutputWell, { item }, reset)
  let flat = nodes(tree)
  const btn = flat.find((n) => n.props?.['data-act'] === 'toggle-wrap')
  assert.ok(btn)
  assert.equal(btn.props['aria-pressed'], false)
  assert.equal(flat.find((n) => n.props?.className === 'well').props['data-wrap'], undefined)

  btn.props.onClick()
  tree = renderTree(exports.OutputWell, { item }, reset)
  flat = nodes(tree)
  assert.equal(
    flat.find((n) => n.props?.['data-act'] === 'toggle-wrap').props['aria-pressed'],
    true,
  )
  assert.equal(flat.find((n) => n.props?.className === 'well').props['data-wrap'], 'on')
})

test('FileDiffCard 与 Diff：顶栏自动换行按钮默认关闭，点击切换并透传 wrap', () => {
  const { exports, reset } = loadModule('../src/transcript/activity.tsx')
  const change = {
    path: '/repo/plan.md',
    change: 'update',
    added: 1,
    removed: 1,
    diff: '@@ -1,1 +1,1 @@\n-old\n+new\n',
  }
  let tree = renderTree(exports.FileDiffCard, { change }, reset)
  let flat = nodes(tree)
  const btn = flat.find((n) => n.props?.['data-act'] === 'toggle-wrap')
  assert.ok(btn)
  assert.equal(btn.props['aria-pressed'], false)
  assert.equal(flat.find((n) => n.type === 'diff-view').props.wrap, false)

  btn.props.onClick()
  tree = renderTree(exports.FileDiffCard, { change }, reset)
  flat = nodes(tree)
  assert.equal(
    flat.find((n) => n.props?.['data-act'] === 'toggle-wrap').props['aria-pressed'],
    true,
  )
  assert.equal(flat.find((n) => n.type === 'diff-view').props.wrap, true)

  const diffMod = loadModule('../src/transcript/Diff.tsx', {
    '@litch/core': {
      diffLines: () => [
        { type: 'hunk', text: '@@ -1,1 +1,1 @@' },
        { type: 'add', oldNo: null, newNo: 1, text: 'long line' },
      ],
    },
  })
  const plain = diffMod.exports.Diff({ change, wrap: false })
  assert.equal(plain.props['data-wrap'], undefined)
  const wrapped = diffMod.exports.Diff({ change, wrap: true })
  assert.equal(wrapped.props['data-wrap'], 'on')
})
