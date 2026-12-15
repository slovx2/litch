import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { explicitFileRef, fileRefOf, keys, pathTwin, sessionFileScope } from '@litch/core'
import { transformSync } from '../../../node_modules/esbuild/lib/main.js'
import { isWebUrl, linkify } from '../src/detail/links.ts'
import { splitMermaid } from '../src/detail/mermaid/segments.ts'
import { outsideHtml } from '../src/detail/protect-html.ts'
import { issueLinks } from '../src/screens/managers/relations.ts'

function load(name, sources) {
  const module = { exports: {} }
  runInNewContext(
    transformSync(
      readFileSync(new URL(`../src/screens/managers/${name}`, import.meta.url), 'utf8'),
      { loader: 'tsx', format: 'cjs', jsx: 'automatic' },
    ).code,
    { module, require: (id) => sources[id] ?? {} },
  )
  return module.exports
}

function fixture(context = null) {
  const element = (type, props) => ({ type, props })
  const routes = []
  const web = []
  const alerts = []
  const store = new Map()
  const sources = {
    '@litch/core': { explicitFileRef, fileRefOf, keys, pathTwin, sessionFileScope },
    '@react-navigation/native': {
      useNavigation: () => ({ navigate: (...args) => routes.push(args) }),
    },
    '../../shell/services': { useReplica: () => ({ store }) },
    react: { useContext: () => context, useMemo: (fn) => fn(), useState: () => [null, () => {}] },
    'react/jsx-runtime': { jsx: element, jsxs: element },
    'react-native': {
      View: 'view',
      StyleSheet: { create: (styles) => styles },
      Linking: { openURL: (value) => web.push(value) },
      Alert: { alert: (value) => alerts.push(value) },
    },
    '../../ui/theme': { useTheme: () => ({}) },
    '../../ui/i18n': { useT: () => (key) => key },
    './presentation': { issueMarkdownStyle: () => ({}), situationMarkdownStyle: () => ({}) },
    './relations': { issueLinks },
    '../../detail/links': { isWebUrl, linkify },
    '../../detail/media/MediaMarkdown': { EnrichedMarkdownText: 'markdown' },
    '../../detail/protect-html': { outsideHtml },
    '../../detail/mermaid/MermaidCard': { MermaidCard: 'shared-mermaid' },
    '../../detail/mermaid/MermaidViewer': { MermaidViewer: 'viewer' },
    '../../detail/mermaid/segments': { splitMermaid },
  }
  sources['./use-board-reference'] = load('use-board-reference.ts', sources)
  return { ...load('IssueMarkdown.tsx', sources), routes, web, alerts, store }
}

test('手机看板所有正文共用对话的 Mermaid 分段、卡片和全屏查看器', () => {
  const tree = fixture().Markdown({
    text: '正文 https://example.test/issue\n\n```mermaid\nflowchart LR\n A --> B\n```\n\n结尾',
  })
  const [segments] = tree.props.children
  assert.deepEqual(
    segments.map((node) => node.type),
    ['markdown', 'shared-mermaid', 'markdown'],
  )
  assert.match(segments[0].props.markdown, /<https:\/\/example\.test\/issue>/)
  assert.equal(segments[1].props.source, 'flowchart LR\n A --> B')
  assert.equal(typeof segments[1].props.onOpen, 'function')
})

test('正文只在点按时按经理的设备、会话和工作树打开显式文件链接', () => {
  const manager = { deviceId: 'build', id: 'm', threadId: 'worker', cwd: '/original' }
  const opened = []
  const { Markdown, routes, web, alerts, store } = fixture({
    manager,
    features: { paging: true },
    board: { posts: [{ id: 'D-2', title: '决策' }], items: [], decisions: [] },
    open: (id) => opened.push(id),
  })
  const text = '[记录](<docs/现场 记录.md#L3>) docs/plain.md `docs/code.md` #D-2'
  const { markdown, onLinkPress, onLinkLongPress } = Markdown({ text }).props.children[0][0].props
  assert.equal(markdown, text.replace('#D-2', '[#D-2](litch-issue:D-2)'))
  assert.deepEqual(routes, [])
  onLinkPress({ url: 'https://example.test/a.md' })
  onLinkLongPress({ url: 'litch-issue:D-2' })
  onLinkPress({ url: 'litch-issue:D-2' })
  assert.deepEqual(alerts, ['D-2 · 决策'])
  assert.deepEqual(web, ['https://example.test/a.md'])
  assert.deepEqual(opened, ['D-2'])
  assert.deepEqual(routes, [])

  store.set(keys.summary('build', 'worker'), {
    cwd: '/tree/sub',
    workspaceId: 'project',
    worktree: { state: 'ready', path: '/tree' },
  })
  store.set(keys.workspaces('build'), [{ id: 'project', roots: ['/original'] }])
  onLinkPress({ url: 'docs/现场 记录.md#L3' })
  const [[screen, params]] = routes
  assert.equal(screen, 'Files')
  assert.equal(params.deviceId, 'build')
  assert.equal(params.sessionId, 'worker')
  assert.equal(params.root, '/tree')
  assert.equal(params.path, '/tree/sub/docs/现场 记录.md')
  assert.equal(params.ref.alt, '/original/docs/现场 记录.md')
  assert.equal(params.line, 3)
})

test('独立讨论使用传入的经理，拒绝非网页协议、共享路径和无效编码', () => {
  const { Markdown, routes, web, alerts } = fixture()
  const manager = { deviceId: 'other', threadId: 'm2', cwd: '/srv' }
  const { onLinkPress } = Markdown({ text: '讨论', manager }).props.children[0][0].props
  for (const url of [
    'file:///a',
    'javascript:noop',
    'javascript:123',
    'tel:123',
    'litch-file:123',
    'data:text/plain,a',
    'litch-file:bad',
    '//host/path',
    '/bad%ZZ',
  ]) {
    onLinkPress({ url })
  }
  assert.deepEqual(routes, [])
  assert.deepEqual(web, [])
  assert.ok(alerts.includes('manager.linkUnavailable'))
  onLinkPress({ url: '报告%20甲.md:12' })
  assert.equal(routes[0][1].path, '/srv/报告 甲.md')
  assert.equal(routes[0][1].sessionId, 'm2')
  assert.equal(routes[0][1].deviceId, 'other')
  assert.equal(routes[0][1].line, 12)
  onLinkPress({ url: 'README:12' })
  assert.equal(routes[1][1].path, '/srv/README')
  assert.equal(routes[1][1].line, 12)
  onLinkPress({ url: 'C:/项目/文件 甲.md#L5' })
  assert.equal(routes[2][1].path, 'C:/项目/文件 甲.md')
  assert.equal(routes[2][1].line, 5)
})
