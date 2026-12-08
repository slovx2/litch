// 新建页上亲手改过的项，换项目不被新项目记下的预填覆盖；没改过的照新项目预填。
// 执行两端真实页面，替换平台组件与外围数据（做法同 permission-fallback-ui.test.mjs）。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { build, transform } from 'esbuild'
import { tsImport } from 'tsx/esm/api'

const { newSessionSettings } = await tsImport(
  '../../core/src/projection/settings.mts',
  import.meta.url,
)
const { projectPermissionChoice } = await tsImport(
  '../../core/src/device/project-permissions.mts',
  import.meta.url,
)

async function load(relative) {
  const source = await readFile(new URL(relative, import.meta.url), 'utf8')
  const { code } = await transform(source, { loader: 'tsx', jsx: 'preserve' })
  const modules = new Map()
  for (const match of code.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']([^"']+)["']/g)) {
    modules.set(
      match[2],
      match[1]
        .split(',')
        .map((part) => part.trim().split(/\s+as\s+/)[0])
        .filter(Boolean),
    )
  }
  const result = await build({
    stdin: { contents: code, loader: 'jsx' },
    bundle: true,
    write: false,
    format: 'esm',
    jsx: 'automatic',
    plugins: [
      {
        name: 'platform-fixture',
        setup(api) {
          api.onResolve({ filter: /.*/ }, ({ path }) => ({ path, namespace: 'fixture' }))
          api.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
            contents:
              path === 'react/jsx-runtime'
                ? 'export const jsx=(type,props)=>({type,props});export const jsxs=jsx;export const Fragment="fragment";'
                : (modules.get(path) ?? [])
                    .map(
                      (name) =>
                        `export const ${name}=globalThis.__switchUI.${name} ?? function ${name}(){};`,
                    )
                    .join('\n'),
          }))
        },
      },
    ],
  })
  return import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
  )
}

// 页面函数只执行一层：子组件留成 { type, props }。属性里放着的元素（如输入区的 below）也要走到
function nodes(value) {
  if (Array.isArray(value)) return value.flatMap(nodes)
  if (!value || typeof value !== 'object' || !value.props) return []
  return [value, ...Object.values(value.props).flatMap(nodes)]
}

for (const platform of ['desktop', 'mobile']) {
  test(`${platform}：选了新工作树再换项目，仍在新工作树里建；没选过的照新项目记下的`, async () => {
    const calls = []
    const harness = { id: 'pi', state: 'ready', name: 'Pi', abilities: {} }
    const device = { connection: 'online', name: 'Test device', harnesses: [harness] }
    const workspaces = [
      { id: 'a', roots: ['/a'] },
      { id: 'b', roots: ['/b'] },
      { id: 'c', roots: ['/c'] },
    ]
    const options = {
      models: [],
      permissions: [{ id: ':workspace', confirm: false, switchable: true }],
      plan: false,
    }
    const channel = {
      command: async (name, params) => {
        calls.push([name, params])
        return { sessionId: 'new' }
      },
    }
    const services = {
      channel,
      replica: { openSession: () => () => {}, store: { get: () => ({}) } },
    }
    // 有状态的 useState：每次渲染按调用顺序取回上次的值
    let states = []
    let cursor = 0
    const noop = () => {}
    // 只看提交了什么，文案原样回键名
    const t = Object.assign((key) => key, {
      text: (x) => String(x?.key ?? x),
      said: (x) => String(x),
      harness: (_id, name) => name,
    })
    globalThis.__switchUI = {
      useState(initial) {
        const index = cursor++
        if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
        return [states[index], (value) => (states[index] = value)]
      },
      useEffect: noop,
      useCallback: (fn) => fn,
      useT: () => t,
      useServices: () => services,
      useChannel: () => channel,
      keys: {
        devices: 'devices',
        device: () => 'device',
        workspaces: () => 'workspaces',
        session: () => 'session',
        summary: () => 'summary',
      },
      useKey: (key) =>
        key === 'devices'
          ? ['local']
          : key === 'device'
            ? device
            : key === 'workspaces'
              ? workspaces
              : [],
      newSessionSettings,
      projectPermissionChoice,
      useProjectPermission: () => ({
        permission: null,
        persist: async () => null,
        confirmed: () => false,
      }),
      useNewHarness: () => harness,
      pickHarness: () => harness,
      useAgyAccounts: () => ({ roster: null }),
      useComposeOptions: () => options,
      useNewSessionDefaults: () => ({ model: null, effort: null, speed: null, permission: null }),
      useBranches: () => ({ current: 'main', branches: ['main'] }),
      recallPicks: () => ({}),
      fitPicks: (x) => x,
      // 项目 c 上次在新工作树里建过：没亲手选过时照它预填
      recallWhere: (_device, workspace) => ({ worktree: workspace === 'c', from: '' }),
      fitFrom: (x) => x,
      withFrom: (from) => (from ? { from } : {}),
      worktreeParam: (from) => (from ? { from } : {}),
      useTheme: () => ({ c: { wire: {} }, font: {}, radius: {} }),
      StyleSheet: { create: (x) => x },
      useSafeAreaInsets: () => ({ bottom: 0 }),
      useKeyboardState: () => 0,
      useKeyboardAccessoryHeight: () => 0,
      useDraft: () => ({ text: '' }),
      fromOptions: () => [],
      lastPlace: () => null,
      goalIntent: (text) => ({ kind: 'message', text }),
      acquireStore: () => ({ getMeta: () => ({}) }),
      localUserMessage: () => ({ text: 'hello', attachments: [] }),
    }
    const previousWindow = globalThis.window
    globalThis.window = {
      setTimeout: (fn) => {
        fn()
        return 1
      },
      clearTimeout: noop,
    }
    try {
      const page = await load(
        platform === 'desktop'
          ? '../src/composer/NewSession.tsx'
          : '../../../apps/mobile/src/screens/new-session/NewSessionScreen.tsx',
      )
      let workspaceId = 'a'
      const render = () => {
        cursor = 0
        return platform === 'desktop'
          ? page.NewSession({
              draft: { deviceId: 'local', workspaceId },
              onPlace: ({ workspaceId: next }) => {
                workspaceId = next
              },
              onCreated: noop,
              onDevices: noop,
              assist: 0,
            })
          : page.NewSessionScreen({
              route: { params: { deviceId: 'local', workspaceId: 'a' } },
              navigation: { replace: noop },
            })
      }
      const find = (root, match) => nodes(root).find(match)
      // 换项目：桌面经 onPlace 改草稿，手机在页内的项目选择里选
      const switchTo = (root, id) => {
        if (platform === 'desktop') workspaceId = id
        else find(root, (node) => node.props?.testID === 'new:project:picker').props.onPick(id)
      }
      const chooseWorktree = (root) => {
        if (platform === 'desktop')
          find(root, (node) => typeof node.props?.onWhere === 'function').props.onWhere({
            worktree: true,
            from: '',
          })
        else find(root, (node) => node.props?.testID === 'new:place:worktree').props.onPress()
      }
      const send = async () => {
        const composer = find(render(), (node) => {
          const props = node.props ?? {}
          return typeof props.onSend === 'function' || typeof props.onSubmit === 'function'
        })
        assert.ok(composer)
        const submit = composer.props.onSend ?? composer.props.onSubmit
        await submit('hello', [], [], 'hello')
        const created = calls.filter(([name]) => name === 'session.create').at(-1)
        assert.ok(created)
        return created[1]
      }

      // 没亲手选过：换到 c 照 c 记下的在新工作树里建
      switchTo(render(), 'c')
      assert.ok((await send()).worktree, '没选过的照新项目预填')
      states = []
      if (platform === 'desktop') workspaceId = 'a'

      // 在 a 上亲手选了新工作树，再换到 b（b 记的是本地）：仍在新工作树里建
      chooseWorktree(render())
      switchTo(render(), 'b')
      const created = await send()
      assert.equal(created.workspaceId, 'b')
      assert.ok(created.worktree, '换项目不覆盖亲手选的位置')
    } finally {
      globalThis.window = previousWindow
      delete globalThis.__switchUI
    }
  })
}
