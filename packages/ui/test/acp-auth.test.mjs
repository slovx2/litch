import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { build } from '../../../node_modules/esbuild/lib/main.js'

// 执行两端正式登录框；仅替换平台控件和登录状态来源，按钮事件仍走正式实现。
async function component(path, name) {
  const source = readFileSync(path, 'utf8')
  const imports = new Map(
    [...source.matchAll(/import\s*(?:\*\s*as\s*(\w+)|\{([^}]+)\})\s*from\s*['"]([^'"]+)['"]/g)].map(
      (m) => [m[3], m[1] ? [`*${m[1]}`] : m[2].split(',').map((p) => p.trim())],
    ),
  )
  const values = {
    useT: '()=>((key,args)=>key+(args?.reason ?? ""))',
    useServices: '()=>({channel:{}})',
    useChannel: '()=>({})',
    whyNot: '(error)=>error.message',
    useAgyLogin: '()=>globalThis.__agyLogin',
    openOutside: '(url)=>{globalThis.__authOpened=url}',
    Linking: '{openURL:async(url)=>globalThis.__authOpened=url}',
    '*Clipboard': '{setStringAsync:async(url)=>{globalThis.__authCopied=url}}',
    TextInput: '"TextInput"',
    View: '"View"',
    Note: '"Note"',
    Button: '"Button"',
    StyleSheet: '{create:x=>x}',
    SetupDialog: '"SetupDialog"',
    SetupSheet: '"SetupSheet"',
    InfoText: '"InfoText"',
    DiagnosticText: '"DiagnosticText"',
    useTheme: '()=>({c:{},font:{size:{}}})',
  }
  const out = await build({
    entryPoints: [path],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    tsconfigRaw: { compilerOptions: { jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: 'F' } },
    jsx: 'transform',
    jsxFactory: 'h',
    jsxFragment: 'F',
    banner: {
      js: 'const F="Fragment";const h=(type,props,...children)=>({type,props:{...props,children}});',
    },
    plugins: [
      {
        name: 'platform',
        setup(api) {
          api.onResolve({ filter: /.*/ }, (args) =>
            imports.has(args.path) ? { path: args.path, namespace: 'stub' } : undefined,
          )
          api.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
            contents: imports
              .get(args.path)
              .map((key) =>
                key.startsWith('*')
                  ? `const v=${values[key]};export const setStringAsync=v.setStringAsync;`
                  : `export const ${key}=${values[key]};`,
              )
              .join('\n'),
          }))
        },
      },
    ],
  })
  return (
    await import(
      `data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`
    )
  )[name]
}
const nodes = (node) =>
  !node || typeof node !== 'object'
    ? []
    : Array.isArray(node)
      ? node.flatMap(nodes)
      : [node, ...nodes(node.props?.children)]

for (const [label, path, name] of [
  ['桌面', new URL('../src/devices/hconfig/AgyLoginDialog.tsx', import.meta.url), 'AgyLoginDialog'],
  [
    '手机',
    new URL('../../../apps/mobile/src/screens/devices/hconfig/AgyLoginSheet.tsx', import.meta.url),
    'AgyLoginSheet',
  ],
])
  test(`${label}登录框：先显示进度，拿到链接后可复制、打开、提交；失败可重试`, async () => {
    const Login = await component(path.pathname, name)
    const calls = []
    const state = {
      login: null,
      issue: undefined,
      error: null,
      busy: 'read',
      code: '',
      setCode: () => {},
      submit: () => calls.push('submit'),
      retry: null,
      progress: 'hc.acp.read',
    }
    globalThis.__agyLogin = state
    let closed = 0
    try {
      const render = () =>
        Login({
          deviceId: 'dev',
          account: 'default',
          name: 'me@example.com',
          onClose: () => closed++,
        })
      const buttons = () =>
        nodes(render()).filter((n) => n.type === 'button' || n.type === 'Button')
      const named = (key) => buttons().find((n) => JSON.stringify(n.props).includes(key))
      assert.match(JSON.stringify(render()), /hc.acp.read/)
      assert.match(JSON.stringify(render()), /me@example.com/)
      assert.equal(named('hc.acp.submit'), undefined)
      state.busy = null
      state.progress = null
      state.login = {
        attemptId: 'one',
        url: 'https://accounts.google.com/o/oauth2/auth?state=fake',
      }
      state.code = 'abc'
      for (const key of ['hc.acp.copy', 'hc.acp.open', 'hc.acp.code'])
        assert.match(JSON.stringify(render()), new RegExp(key))
      const open = named('hc.acp.open')
      ;(open.props.onClick ?? open.props.onPress)()
      assert.equal(globalThis.__authOpened, state.login.url)
      const submit = named('hc.acp.submit')
      assert.equal(submit.props.disabled, false)
      ;(submit.props.onClick ?? submit.props.onPress)()
      assert.deepEqual(calls, ['submit'])
      state.busy = 'continue'
      assert.equal(named('hc.acp.submit').props.disabled, true)
      state.busy = null
      state.login = null
      state.error = new Error('device offline')
      state.retry = () => calls.push('retry')
      assert.match(JSON.stringify(render()), /device offline/)
      assert.doesNotMatch(JSON.stringify(render()), /hc.acp.login|hc.acp.read|hc.acp.continue/)
      const retry = named('sidebar.retry')
      ;(retry.props.onClick ?? retry.props.onPress)()
      assert.deepEqual(calls.at(-1), 'retry')
      state.error = null
      state.retry = null
      state.busy = 'continue'
      state.waiting = true
      state.closeLabel = 'agy.cancelWait'
      state.progress = 'agy.wait.login'
      assert.match(JSON.stringify(render()), /agy.wait.login/)
      assert.equal(named('hc.acp.submit'), undefined)
      assert.equal(named('sidebar.retry'), undefined)
      const cancel = named('agy.cancelWait')
      if (cancel) cancel.props.onClick()
      else {
        assert.equal(render().props.closeLabel, 'agy.cancelWait')
        render().props.onClose()
      }
      assert.equal(closed, 1)
    } finally {
      delete globalThis.__agyLogin
      delete globalThis.__authOpened
    }
  })

test('共享状态机：链接跨重渲染保留、回填成功刷新、错误可重试、取消和离页清理', async () => {
  const out = await build({
    entryPoints: [new URL('../src/devices/hconfig/useAcpAuth.ts', import.meta.url).pathname],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    plugins: [
      {
        name: 'hooks',
        setup(api) {
          api.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'hooks' }))
          api.onLoad({ filter: /.*/, namespace: 'hooks' }, () => ({
            contents: `
        export const useState=(v)=>globalThis.__authHooks.state(v);
        export const useRef=(v)=>globalThis.__authHooks.ref(v);
        export const useCallback=(f,deps)=>globalThis.__authHooks.callback(f,deps);
        export const useEffect=(f,deps)=>globalThis.__authHooks.effect(f,deps);`,
          }))
        },
      },
    ],
  })
  const { useAcpAuth } = await import(
    `data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`
  )
  const slots = []
  let cursor = 0
  const effects = []
  const same = (a, b) => a?.length === b.length && a.every((v, i) => v === b[i])
  globalThis.__authHooks = {
    state(initial) {
      const i = cursor++
      if (!(i in slots)) slots[i] = initial
      return [
        slots[i],
        (v) => {
          slots[i] = v
        },
      ]
    },
    ref(initial) {
      return (slots[cursor++] ??= { current: initial })
    },
    callback(fn, deps) {
      const i = cursor++
      if (!same(slots[i]?.deps, deps)) slots[i] = { fn, deps }
      return slots[i].fn
    },
    effect(fn, deps) {
      const i = cursor++
      if (!same(slots[i]?.deps, deps)) {
        const before = slots[i]
        const next = { deps, clean: null }
        slots[i] = next
        effects.push(() => {
          before?.clean?.()
          next.clean = fn()
        })
      }
    },
  }
  const login = {
    attemptId: 'attempt',
    url: 'https://accounts.google.com/o/oauth2/auth?state=fake',
  }
  const methods = ['oauth-personal', 'oauth-business', 'gemini-api-key'].map((id) => ({
    id,
    type: 'agent',
  }))
  const calls = []
  let status = 'signedOut',
    resolveStart,
    rejectSubmit,
    hold = false,
    wrong = false
  const channel = {
    async command(name, params) {
      calls.push({ name, params })
      if (name === 'acp.auth.authenticate')
        return new Promise((resolve) => {
          resolveStart = resolve
        })
      if (name === 'acp.auth.continue') {
        if (wrong) throw new Error('invalid code')
        if (hold)
          await new Promise((_resolve, reject) => {
            rejectSubmit = reject
          })
        status = 'signedIn'
      }
      if (name === 'acp.auth.cancel') {
        rejectSubmit?.(new Error('cancelled'))
        return {}
      }
      if (name === 'acp.auth.logout') status = 'signedOut'
      return { status, methods, logout: true }
    },
  }
  const render = () => {
    cursor = 0
    // biome-ignore lint/correctness/useHookAtTopLevel: 固定顺序运行正式 hook，模拟依赖变化和 effect 清理。
    const value = useAcpAuth(channel, 'remote-device', 'agy')
    for (const effect of effects.splice(0)) effect()
    return value
  }
  const clean = () => {
    for (const slot of slots) slot?.clean?.()
  }
  const flush = () => new Promise((resolve) => setImmediate(resolve))
  const start = async () => {
    const pending = render().run('login', 'oauth-personal')
    resolveStart({ login })
    await pending
    return render()
  }
  try {
    render()
    await flush()
    assert.equal(render().data.status, 'signedOut')
    assert.deepEqual(
      render().methods.map((m) => m.id),
      ['oauth-personal'],
    )
    const pending = render().run('login', 'oauth-personal')
    await render().run('login', 'oauth-personal')
    assert.equal(calls.filter((c) => c.name === 'acp.auth.authenticate').length, 1)
    resolveStart({ login })
    await pending
    assert.deepEqual(render().login, login)
    await flush()
    assert.deepEqual(render().login, login, '收到 URL 后重渲染不能触发挂载清理')
    await render().run('continue', 'good')
    assert.equal(render().data.status, 'signedIn')
    assert.equal(render().login, null)
    assert.equal(calls.at(-1).name, 'acp.auth.read')
    await render().run('logout')
    await start()
    wrong = true
    await render().run('continue', 'bad')
    assert.match(render().error.message, /invalid code/)
    assert.equal(render().login, null)
    wrong = false
    await start()
    await render().run('cancel')
    assert.equal(render().login, null)
    await start()
    hold = true
    const submitted = render().run('continue', 'good')
    await render().run('cancel')
    await submitted
    assert.equal(render().error, null, '取消成功不能被被取消的提交回包覆盖')
    assert.equal(render().login, null)
    hold = false
    await start()
    clean()
    await flush()
    assert.equal(calls.at(-1).name, 'acp.auth.cancel')
    const stale = render().run('login', 'oauth-personal')
    clean()
    resolveStart({ login })
    await stale
    assert.equal(calls.at(-1).name, 'acp.auth.cancel', '离页后迟到的登录进程也必须撤销')
    assert.ok(calls.every((c) => c.params.deviceId === 'remote-device'))
  } finally {
    clean()
    delete globalThis.__authHooks
  }
})
