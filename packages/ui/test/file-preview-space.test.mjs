// 文件预览的空间：铺满工作区与还原、收起文件树、同目录前后翻、图片灯箱的缩放。
// 前半段测不碰页面的状态与算术，后半段把查看器的工具条和灯箱画成静态标记，看按钮在不在、提示写没写。
// 跑法：npm run test --prefix packages/ui（Node 直接读 .ts，不用先构建）。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { build } from '../../../node_modules/esbuild/lib/main.js'

const stored = new Map()
globalThis.localStorage = {
  getItem: (key) => stored.get(key) ?? null,
  setItem: (key, value) => void stored.set(key, value),
}

const side = await import('../src/side/side.ts')
const state = await import('../src/files/state.ts')
const { siblingFile } = await import('../src/files/nav.ts')
const zoom = await import('../src/transcript/media/zoom.ts')

test('铺满与还原：只在面板开着时铺满；换标签、换会话、收起面板都还原；不记进本地存储', () => {
  side.setSideView('dev:a')
  side.setSideExpanded(true)
  assert.equal(side.sideNow().expanded, false, '面板收着不能铺满')

  side.setSideOpen(true)
  side.setSideExpanded(true)
  assert.equal(side.sideNow().expanded, true)
  assert.equal(JSON.parse(stored.get('litch.side')).expanded, undefined, '铺满只在这次运行里')
  side.setSideExpanded(false)
  assert.equal(side.sideNow().expanded, false, '再按一次还原')

  side.setSideTab('files')
  side.setSideExpanded(true)
  side.setSideTab('files')
  assert.equal(side.sideNow().expanded, true, '点同一个标签不算换')
  side.setSideTab('terminal')
  assert.equal(side.sideNow().expanded, false, '换标签还原')

  side.setSideTab('files')
  side.setSideExpanded(true)
  side.setSideView('dev:b')
  assert.equal(side.sideNow().expanded, false, '换会话还原')

  side.setSideView('dev:a')
  side.setSideExpanded(true)
  side.setSideOpen(false)
  assert.equal(side.sideNow().expanded, false, '收起面板还原')
  side.setSideOpen(true)
  assert.equal(side.sideNow().expanded, false, '再打开面板不自己铺满')
})

test('Esc 还原只接没人接过的那一下：菜单、对话框、灯箱、组字、清查找框优先', () => {
  const key = (more = {}) => ({
    key: 'Escape',
    defaultPrevented: false,
    isComposing: false,
    ...more,
  })
  assert.equal(side.escapeRestores(key(), false), true)
  assert.equal(side.escapeRestores(key(), true), false, '开着对话框或菜单（灯箱也是对话框）')
  assert.equal(side.escapeRestores(key({ defaultPrevented: true }), false), false)
  assert.equal(side.escapeRestores(key({ isComposing: true }), false), false)
  assert.equal(side.escapeRestores(key({ key: 'Enter' }), false), false)
})

test('文件树收没收起和宽度记在同一份本地存储里，互不覆盖；旧记录没有这一项按展开读', () => {
  assert.deepEqual(state.readTreeLayout('{"tree":260}'), { tree: 260, collapsed: false })
  assert.deepEqual(state.readTreeLayout('坏的'), { tree: 200, collapsed: false })
  assert.deepEqual(state.readTreeLayout('{"tree":20,"collapsed":true}'), {
    tree: state.TREE_MIN,
    collapsed: true,
  })

  state.setTreeCollapsed(true)
  assert.equal(state.treeCollapsedNow(), true)
  state.setTreeWidth(320)
  assert.deepEqual(JSON.parse(stored.get('litch.files')), { tree: 320, collapsed: true })
  state.setTreeCollapsed(false)
  assert.deepEqual(JSON.parse(stored.get('litch.files')), { tree: 320, collapsed: false })
})

test('同目录前后翻：跳过子目录里的行、目录本身和说明行；出了目录就到头；不在摊开的树里说不上前后', () => {
  const rows = [
    { path: '/p/a.md', depth: 0, kind: 'file', expanded: false },
    { path: '/p/src', depth: 0, kind: 'dir', expanded: true },
    { path: '/p/src/x.ts', depth: 1, kind: 'file', expanded: false },
    { path: '/p/src/lib', depth: 1, kind: 'dir', expanded: true },
    { path: '/p/src/lib/deep.ts', depth: 2, kind: 'file', expanded: false },
    { path: '/p/src/lib', depth: 2, kind: 'loading', expanded: false },
    { path: '/p/src/y.png', depth: 1, kind: 'file', expanded: false },
    { path: '/p/z.txt', depth: 0, kind: 'file', expanded: false },
  ]
  assert.deepEqual(siblingFile(rows, '/p/src/x.ts', 1), { kind: 'file', path: '/p/src/y.png' })
  assert.deepEqual(siblingFile(rows, '/p/src/y.png', -1), { kind: 'file', path: '/p/src/x.ts' })
  assert.deepEqual(siblingFile(rows, '/p/src/y.png', 1), { kind: 'end' }, '下一行出了 src')
  assert.deepEqual(siblingFile(rows, '/p/src/x.ts', -1), { kind: 'end' })
  assert.deepEqual(siblingFile(rows, '/p/a.md', 1), { kind: 'file', path: '/p/z.txt' })
  assert.deepEqual(siblingFile(rows, '/p/z.txt', -1), { kind: 'file', path: '/p/a.md' })
  assert.deepEqual(siblingFile(rows, '/p/other.ts', 1), { kind: 'hidden' })
  assert.deepEqual(siblingFile(rows, '/p/src', 1), { kind: 'hidden' }, '目录不是文件')
})

test('灯箱缩放：上滚放大；触控板捏合（带 Ctrl）按量连续缩；鼠标一格有封顶；绕指针缩时指针下那一点不动', () => {
  assert.ok(zoom.wheelFactor(-100, 0, false) > 1)
  assert.ok(zoom.wheelFactor(100, 0, false) < 1)
  assert.equal(zoom.wheelFactor(-1000, 0, false), zoom.wheelFactor(-120, 0, false), '单次封顶')
  assert.equal(zoom.wheelFactor(-3, 1, false), zoom.wheelFactor(-48, 0, false), '按行滚换算成像素')
  const small = zoom.wheelFactor(-4, 0, true)
  assert.ok(small > 1 && small < 1.05, '捏合的小事件只缩一点')
  assert.ok(Math.abs(zoom.wheelFactor(10, 0, true) * zoom.wheelFactor(-10, 0, true) - 1) < 1e-12)
  assert.equal(zoom.clampScale(100), zoom.SCALE_MAX)
  assert.equal(zoom.clampScale(0), zoom.SCALE_MIN)

  // 图心在舞台中心右边 40 处，指针在 (100, -20)，放大到 2 倍后指针下的那一点仍在 (100, -20)
  const offset = { x: 40, y: 0 }
  const point = { x: 100, y: -20 }
  const before = { x: (point.x - offset.x) / 1, y: (point.y - offset.y) / 1 }
  const after = zoom.zoomAround(offset, 2, point)
  assert.deepEqual(
    { x: after.x + before.x * 2, y: after.y + before.y * 2 },
    point,
    '图里同一点缩放后还在指针下',
  )
  assert.deepEqual(zoom.zoomAround(offset, 2, { x: 0, y: 0 }), { x: 80, y: 0 }, '按钮绕中心缩')
  assert.deepEqual(zoom.spread({ x: 0, y: 0 }, { x: 6, y: 8 }), {
    distance: 10,
    middle: { x: 3, y: 4 },
  })
})

// ---------- 画成静态标记 ----------

const root = new URL('../', import.meta.url).pathname
const i18n = new URL('../src/i18n/index.ts', import.meta.url).pathname
/** 换成替身的文件（相对 src）：查看器和灯箱以外的界面、数据副本、外壳都不进这一包 */
const stubs = {
  'app/appearance.ts': `import {translator} from ${JSON.stringify(i18n)}; export const useT=()=>translator('zh-CN');`,
  'app/services.tsx':
    'export const useKey=()=>undefined; export const useKeys=()=>[]; export const useServices=()=>({});',
  'app/toasts.tsx': 'export const showToast=()=>{}; export const releaseToastHost=()=>{};',
  'side/tabs.ts': "export const FILES_TAB='files';",
  'transcript/media/MediaMenu.tsx':
    'export const useMediaMenu=()=>({onContextMenu:undefined,menu:null});',
  'files/CodeView.tsx': 'export const CodeView=()=>null;',
  'files/preview/PreviewPanel.tsx': 'export const PreviewPanel=()=>null;',
  'files/preview/registry.ts': 'export const rendererFor=()=>null;',
  'files/content.ts': 'export const useFileContent=()=>({state:"loading",content:null});',
  'files/ContextMenu.tsx': 'export const ContextMenu=()=>null;',
  'files/FileDestination.tsx':
    'export const FileDestination=()=>null; export const useFileActions=()=>[]; export const fileActionLabel=()=>"x";',
  'files/FileLinkDetails.tsx': 'export const FileLinkInfo=()=>null;',
  'files/actions.ts': 'export const runFileAction=()=>{};',
}
const src = new URL('../src/', import.meta.url).pathname
const compiled = await build({
  stdin: {
    contents: `import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {FileViewer} from './src/files/FileViewer.tsx';
import {Lightbox} from './src/transcript/media/Lightbox.tsx';
export * as side from './src/side/side.ts';
export * as files from './src/files/state.ts';
export const viewer = (props) => renderToStaticMarkup(React.createElement(FileViewer, props));
export const lightbox = (props) => renderToStaticMarkup(React.createElement(Lightbox, props));`,
    resolveDir: root,
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  tsconfig: new URL('../tsconfig.json', import.meta.url).pathname,
  loader: { '.css': 'empty' },
  plugins: [
    {
      name: 'preview-space-stubs',
      setup(api) {
        // 静态渲染要 getServerSnapshot；界面里的外部状态都只在客户端，替身里拿 getSnapshot 顶上
        api.onResolve({ filter: /^react$/ }, (args) =>
          args.importer.startsWith(src) ? { path: 'react', namespace: 'react-shim' } : undefined,
        )
        api.onLoad({ filter: /.*/, namespace: 'react-shim' }, () => ({
          contents: `import * as R from 'react'; export * from 'react'; export default R;
export const useSyncExternalStore = (s, g, gs) => R.useSyncExternalStore(s, g, gs ?? g);`,
          resolveDir: root,
        }))
        api.onResolve({ filter: /^\.\.?\// }, (args) => {
          const full = resolve(args.resolveDir, args.path)
          const name = full.startsWith(src) ? full.slice(src.length) : ''
          return name in stubs ? { path: name, namespace: 'stub' } : undefined
        })
        api.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
          contents: stubs[args.path],
          resolveDir: root,
        }))
      },
    },
  ],
})
const ui = { exports: {} }
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(
  createRequire(import.meta.url),
  ui,
  ui.exports,
)
const { viewer, lightbox, side: shownSide, files } = ui.exports

/** 标记里 data-tool 为 tool 的那个按钮的开标签 */
const button = (html, tool) => html.match(new RegExp(`<button[^>]*data-tool="${tool}"[^>]*>`))?.[0]

test('查看器工具条：平时有收起文件树和铺满；铺满后只剩还原和同目录前后翻，提示写明按 Esc 还原', () => {
  const props = { deviceId: 'dev', root: '/p', scope: 's', uiKey: files.treeKey('dev', '/p', 's') }
  assert.doesNotMatch(viewer(props), /data-tool="expand"/, '没开文件时没有铺满')

  files.openFile(props.uiKey, '/p/shot.png')
  shownSide.setSideView('dev:s')
  shownSide.setSideOpen(true)
  let html = viewer(props)
  assert.match(button(html, 'expand'), /title="铺满工作区"/)
  assert.match(button(html, 'expand'), /aria-pressed="false"/)
  assert.match(button(html, 'tree'), /title="隐藏文件树"/)
  assert.equal(button(html, 'prev-file'), undefined, '没铺满时不出前后翻')

  files.setTreeCollapsed(true)
  html = viewer(props)
  assert.match(button(html, 'tree'), /title="显示文件树"/)
  assert.match(button(html, 'tree'), /data-side-focus/, '树收着时面板打开把焦点给它')
  files.setTreeCollapsed(false)

  shownSide.setSideExpanded(true)
  html = viewer(props)
  assert.match(button(html, 'expand'), /title="还原（Esc）"/)
  assert.match(button(html, 'expand'), /aria-pressed="true"/)
  assert.equal(button(html, 'tree'), undefined, '铺满时树一律不出')
  // 文件树的行没订阅到（测试里没有数据副本）：前后翻点不了，提示写明为什么
  assert.match(button(html, 'prev-file'), /disabled/)
  assert.match(button(html, 'prev-file'), /所在目录未在文件树中展开/)
  assert.match(button(html, 'next-file'), /title="同目录下一个文件（/)

  shownSide.setSideExpanded(false)
  html = viewer(props)
  assert.match(button(html, 'expand'), /title="铺满工作区"/, '还原后回到平时的样子')
  assert.ok(button(html, 'tree'))
})

test('灯箱：一张图不出翻页和计数；几张图有；适应窗口、原始尺寸标出按下与否；图标按钮都有悬停提示', () => {
  const entry = (id) => ({
    id,
    url: `blob:${id}`,
    width: 800,
    height: 600,
    label: id,
    href: id,
    source: { kind: 'tool' },
  })
  const one = lightbox({ entries: [entry('a.png')], selected: 'a.png', close() {} })
  assert.match(one, /<dialog[^>]*class="media-lightbox"/)
  assert.doesNotMatch(one, /上一张|1 \/ 1/)
  assert.match(one, /<button[^>]*aria-pressed="true"[^>]*>适应窗口/)
  assert.match(one, /aria-pressed="false" title="原始尺寸"/)
  for (const label of ['放大', '缩小', '复制图片', '保存图片', '关闭'])
    assert.match(one, new RegExp(`title="${label}" aria-label="${label}"`))

  const two = lightbox({ entries: [entry('a.png'), entry('b.png')], selected: 'b.png', close() {} })
  assert.match(two, /title="上一张"/)
  assert.match(two, /<span>2 \/ 2<\/span>/)
})
