// 桌面与手机正式后台页及背景条：校验 shell、agy-result-watch 看护与 agy-native 只读项的按钮可达、文案区分与停止命令参数。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { build } from '../../../node_modules/esbuild/lib/main.js'

async function compile(path, name, extraValues = {}) {
  const imports = new Map(
    [...readFileSync(path, 'utf8').matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)].map(
      (match) => [
        match[2],
        match[1]
          .split(',')
          .map((part) => part.trim())
          .filter((part) => part && !part.startsWith('type ')),
      ],
    ),
  )
  const values = {
    memo: 'f=>f',
    useEffect: '()=>{}',
    useMemo: 'f=>f()',
    useRef: 'x=>({current:x})',
    useState: 'x=>[x,()=>{}]',
    useKey: 'k=>globalThis.__bgKeys?.[k]',
    useKeys: '()=>[]',
    useReported: '()=>new Map()',
    usePickedBackground: '()=>globalThis.__bgPicked ?? null',
    useBackgroundEntries: '()=>globalThis.__bgView',
    useAgentList: '()=>[]',
    useElapsed: '()=>12000',
    useSide: '()=>({open:false,tab:"files"})',
    useSessionStore: '()=>globalThis.__bgStore',
    useServices: '()=>({channel:globalThis.__bgChannel})',
    useChannel: '()=>globalThis.__bgChannel',
    useT: '()=>((key,args)=>args?`${key}:${JSON.stringify(args)}`:key)',
    useTheme:
      '()=>({c:{wire:{},ink:"",ink2:"",ink3:"",accent:"",err:"",ok:"",line1:"",line3:""},font:{mono:""},radius:{s:4,m:8}})',
    StyleSheet: '{create:x=>x,absoluteFill:{}}',
    keys: '{device:d=>`dev:${d}`,summary:(d,s)=>`sum:${d}:${s}`,session:(d,s)=>`ses:${d}:${s}`,turnIds:()=>"tids",turn:()=>"t",item:()=>"i"}',
    Text: '"Text"',
    View: '"View"',
    ScrollView: '"ScrollView"',
    Pressable: '"Pressable"',
    Icon: '"Icon"',
    Screen: '"Screen"',
    Empty: '"Empty"',
    SectionLabel: '"SectionLabel"',
    OutputWell: '"OutputWell"',
    AgentDetail: '"AgentDetail"',
    toggleBackgroundTab: '()=>globalThis.__bgToggled?.()',
    pickBackground: '()=>{}',
    duration: '()=>"12s"',
    whyNot: '(e)=>String(e)',
    showToast: '()=>{}',
    ...extraValues,
  }
  const result = await build({
    entryPoints: [path],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    tsconfigRaw: {
      compilerOptions: { jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: 'Fragment' },
    },
    jsx: 'transform',
    jsxFactory: 'h',
    jsxFragment: 'Fragment',
    banner: {
      js: 'const h=(type,props,...children)=>({type,props:{...props,children}}),Fragment="fragment";',
    },
    plugins: [
      {
        name: 'background-stop-fixture',
        setup(api) {
          api.onResolve({ filter: /.*/ }, (args) =>
            imports.has(args.path) && args.importer === path
              ? { path: args.path, namespace: 'fixture' }
              : undefined,
          )
          api.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({
            resolveDir: new URL('../../../', import.meta.url).pathname,
            contents: imports
              .get(args.path)
              .map((key) => {
                if (
                  key === 'backgroundStoppable' ||
                  key === 'backgroundHint' ||
                  key === 'nativeBackgroundHint'
                )
                  return `export {${key}} from "./packages/core/src/projection/background.mts";`
                if (key === 'abilitiesForSession')
                  return 'export {abilitiesForSession} from "./packages/ui/src/app/device.ts";'
                if (key === 'isAgyResultWatch')
                  return 'export const isAgyResultWatch = (e) => e.source === "task" && e.id.startsWith("agy-result-watch:");'
                if (key === 'isAgyNativeTask')
                  return 'export const isAgyNativeTask = (e) => e.source === "task" && e.id.startsWith("agy-native:");'
                if (key === 'elapsedOf')
                  return 'export const elapsedOf = (t, now) => (t.startedAt === null ? null : (t.endedAt ?? now) - t.startedAt);'
                return `export const ${key}=${values[key] ?? '()=>null'};`
              })
              .join('\n'),
          }))
        },
      },
    ],
  })
  return (
    await import(
      `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
    )
  )[name]
}

const renderTree = (node) => {
  if (!node || typeof node !== 'object') return []
  if (Array.isArray(node)) return node.flatMap(renderTree)
  if (typeof node.type === 'function') return renderTree(node.type(node.props))
  return [node, ...renderTree(node.props?.children)]
}

const textOf = (node) => {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object') return textOf(node.props?.children)
  return ''
}

const ENTRIES_VIEW = {
  running: 3,
  wakesOnFinish: true,
  entries: [
    {
      key: 'task:shell-watch-1',
      source: 'task',
      kind: 'shell',
      title: 'wind-agy 定时看护',
      status: 'running',
      id: 'shell-watch-1',
      task: {
        id: 'shell-watch-1',
        kind: 'shell',
        title: 'wind-agy 定时看护',
        status: 'running',
        itemId: 'call-shell-1',
        turnId: 'turn-1',
        agentThreadId: null,
        startedAt: 1000,
        endedAt: null,
      },
      startedAt: 1000,
      endedAt: null,
    },
    {
      key: 'task:agy-result-watch:turn-1',
      source: 'task',
      kind: 'monitor',
      title: '子智能体可能仍在运行',
      status: 'running',
      id: 'agy-result-watch:turn-1',
      task: {
        id: 'agy-result-watch:turn-1',
        kind: 'monitor',
        title: '子智能体可能仍在运行',
        status: 'running',
        itemId: null,
        turnId: 'turn-1',
        agentThreadId: null,
        startedAt: 2000,
        endedAt: null,
      },
      startedAt: 2000,
      endedAt: null,
    },
    {
      key: 'task:agy-native:call-9',
      source: 'task',
      kind: 'shell',
      title: 'native run_command',
      status: 'running',
      id: 'agy-native:call-9',
      task: {
        id: 'agy-native:call-9',
        kind: 'shell',
        title: 'native run_command',
        status: 'running',
        itemId: 'call-9',
        turnId: 'turn-1',
        agentThreadId: null,
        startedAt: 3000,
        endedAt: null,
      },
      startedAt: 3000,
      endedAt: null,
    },
  ],
}

test('桌面 BackgroundBar 与 BackgroundTab：按钮可达、区分停止看护与只读原生项、点停发精确命令', async () => {
  const BackgroundBar = await compile(
    new URL('../src/background/BackgroundBar.tsx', import.meta.url).pathname,
    'BackgroundBar',
  )
  const BackgroundTab = await compile(
    new URL('../src/background/BackgroundTab.tsx', import.meta.url).pathname,
    'BackgroundTab',
  )
  const commands = []
  let toggled = 0
  globalThis.__bgView = ENTRIES_VIEW
  globalThis.__bgPicked = null
  globalThis.__bgToggled = () => toggled++
  globalThis.__bgChannel = {
    command: (name, params) => {
      commands.push({ name, params })
      return Promise.resolve({})
    },
  }
  globalThis.__bgKeys = {
    'dev:d1': {
      harnesses: [{ id: 'agy', abilities: { backgroundTasks: true, stopBackground: true } }],
    },
    'sum:d1:agy:acp:s1': {
      harness: 'agy',
      abilities: { backgroundTasks: true, stopBackground: true },
    },
  }
  try {
    // 无前台回合时背景条照常显示并可点开后台页
    const barNodes = renderTree(BackgroundBar({ deviceId: 'd1', sessionId: 'agy:acp:s1' }))
    const barButton = barNodes.find((n) => n.type === 'button' && n.props?.className === 'bgbar')
    assert.ok(barButton)
    assert.equal(barButton.props['data-background'], 3)
    barButton.props.onClick()
    assert.equal(toggled, 1)

    const tabNodes = renderTree(
      BackgroundTab({ place: { deviceId: 'd1', sessionId: 'agy:acp:s1' } }),
    )
    const buttons = tabNodes.filter((n) => n.type === 'button' && n.props?.className === 'bg-stop')
    assert.deepEqual(
      buttons.map((b) => [b.props['data-stop'], textOf(b), b.props.title]),
      [
        ['shell-watch-1', 'background.stop', 'background.stop.title'],
        ['agy-result-watch:turn-1', 'background.stopWatch', 'background.stopWatch.title'],
      ],
    )
    // 原生只读项无停止按钮，且行 tooltip 说明不可单独停止
    const nativeRow = tabNodes.find((n) => n.props?.['data-entry'] === 'task:agy-native:call-9')
    assert.ok(nativeRow)
    assert.match(nativeRow.props.title, /background\.native\.readOnly/)

    buttons[0].props.onClick({ stopPropagation() {} })
    buttons[1].props.onClick({ stopPropagation() {} })
    assert.deepEqual(commands, [
      {
        name: 'session.stopBackground',
        params: {
          deviceId: 'd1',
          sessionId: 'agy:acp:s1',
          taskId: 'shell-watch-1',
          itemId: 'call-shell-1',
        },
      },
      {
        name: 'session.stopBackground',
        params: {
          deviceId: 'd1',
          sessionId: 'agy:acp:s1',
          taskId: 'agy-result-watch:turn-1',
          itemId: null,
        },
      },
    ])

    // 选中 agy-result-watch 与 agy-native 时详情页给出准确说明而非“找不到命令输出”
    globalThis.__bgPicked = 'task:agy-result-watch:turn-1'
    const watchDetail = renderTree(
      BackgroundTab({ place: { deviceId: 'd1', sessionId: 'agy:acp:s1' } }),
    ).find((n) => n.props?.className === 'bg-task-none dim')
    assert.equal(textOf(watchDetail), 'background.watch.detail')

    globalThis.__bgPicked = 'task:agy-native:call-9'
    const nativeDetail = renderTree(
      BackgroundTab({ place: { deviceId: 'd1', sessionId: 'agy:acp:s1' } }),
    ).find((n) => n.props?.className === 'bg-task-none dim')
    assert.equal(textOf(nativeDetail), 'background.native.readOnly')
  } finally {
    delete globalThis.__bgView
    delete globalThis.__bgPicked
    delete globalThis.__bgToggled
    delete globalThis.__bgChannel
    delete globalThis.__bgKeys
  }
})

test('手机 BackgroundScreen：按钮可达、summary 尚未同步时回退 store.meta.harness、区分停止看护与原生只读项', async () => {
  const BackgroundScreen = await compile(
    new URL('../../../apps/mobile/src/screens/background/BackgroundScreen.tsx', import.meta.url)
      .pathname,
    'BackgroundScreen',
  )
  const commands = []
  globalThis.__bgView = ENTRIES_VIEW
  globalThis.__bgStore = { getMeta: () => ({ harness: 'agy' }) }
  globalThis.__bgChannel = {
    command: (name, params) => {
      commands.push({ name, params })
      return Promise.resolve({})
    },
  }
  // 模拟重开会话瞬间 summary 尚未到达，仅 device.harnesses 与 store.meta 存在
  globalThis.__bgKeys = {
    'dev:d1': {
      wire: 'blue',
      harnesses: [{ id: 'agy', abilities: { backgroundTasks: true, stopBackground: true } }],
    },
  }
  try {
    const screenNodes = renderTree(
      BackgroundScreen({
        route: { params: { deviceId: 'd1', sessionId: 'agy:acp:s1', title: 'Wind-agy' } },
        navigation: { push() {} },
      }),
    )
    const stops = screenNodes.filter((n) => n.props?.testID === 'background:stop:task')
    assert.deepEqual(
      stops.map((btn) => [btn.props.accessibilityLabel, textOf(btn)]),
      [
        ['background.stop.title', 'background.stop'],
        ['background.stopWatch.title', 'background.stopWatch'],
      ],
    )
    const rows = screenNodes.filter((n) => n.props?.testID === 'background:entry:task:running')
    assert.equal(rows.length, 3)
    assert.equal(rows[2].props.accessibilityHint, 'background.native.readOnly')

    stops[0].props.onPress()
    stops[1].props.onPress()
    assert.deepEqual(commands, [
      {
        name: 'session.stopBackground',
        params: {
          deviceId: 'd1',
          sessionId: 'agy:acp:s1',
          taskId: 'shell-watch-1',
          itemId: 'call-shell-1',
        },
      },
      {
        name: 'session.stopBackground',
        params: {
          deviceId: 'd1',
          sessionId: 'agy:acp:s1',
          taskId: 'agy-result-watch:turn-1',
          itemId: null,
        },
      },
    ])
  } finally {
    delete globalThis.__bgView
    delete globalThis.__bgStore
    delete globalThis.__bgChannel
    delete globalThis.__bgKeys
  }
})
