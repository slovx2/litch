import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from '../../../node_modules/esbuild/lib/main.js'

async function load(path, stubs = {}) {
  const out = await build({
    entryPoints: [new URL(path, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    plugins: [
      {
        name: 'stubs',
        setup(api) {
          api.onResolve({ filter: /.*/ }, (args) =>
            args.path in stubs ? { path: args.path, namespace: 'stub' } : undefined,
          )
          api.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
            contents: stubs[args.path],
          }))
        },
      },
    ],
  })
  return import(
    `data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`
  )
}

const flush = () => new Promise((resolve) => setImmediate(resolve))
const idle = { code: 'busy', key: 'agyAccountIdle' }

async function mount(t, path, invoke) {
  const hooks = `
    export const useState=(v)=>globalThis.__h.state(v);
    export const useRef=(v)=>globalThis.__h.ref(v);
    export const useCallback=(f,deps)=>globalThis.__h.callback(f,deps);
    export const useEffect=(f,deps)=>globalThis.__h.effect(f,deps);`
  const module = await load(path, { react: hooks })
  const slots = []
  let cursor = 0
  const effects = []
  const same = (a, b) => a?.length === b.length && a.every((v, i) => v === b[i])
  globalThis.__h = {
    state(initial) {
      const i = cursor++
      if (!(i in slots)) slots[i] = initial
      return [slots[i], (v) => (slots[i] = typeof v === 'function' ? v(slots[i]) : v)]
    },
    ref: (initial) => (slots[cursor++] ??= { current: initial }),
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
  const clean = () => {
    for (const slot of slots) slot?.clean?.()
    delete globalThis.__h
  }
  t.after(clean)
  const render = () => {
    cursor = 0
    const value = invoke(module)
    for (const effect of effects.splice(0)) effect()
    return value
  }
  return { render, clean, module }
}

test('能力门控与非选账号流程：仅 forceSelect===true 且 expectedCurrent 非空时暴露停止并切换', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const channel = {
    async command(name, params) {
      calls.push({ name, params })
      throw idle
    },
  }
  const { render, module } = await mount(t, '../src/devices/hconfig/useAgyAccounts.ts', (hooks) =>
    hooks.useAgyAccountAction(channel, 'dev'),
  )
  assert.equal(module.canForceSelectAgy(null), false)
  assert.equal(module.canForceSelectAgy({ current: 'default', accounts: [] }), false)
  assert.equal(
    module.canForceSelectAgy({ current: 'default', accounts: [], forceSelect: false }),
    false,
  )
  assert.equal(
    module.canForceSelectAgy({ current: 'default', accounts: [], forceSelect: true }),
    true,
  )

  // 未声明 forceSelect：普通等待可用，不展示强切
  const legacySelect = render().run('select', 'slot-1', 'default')
  await flush()
  assert.equal(render().pending.progress, 'agy.wait.select')
  assert.equal(render().pending.forceSwitch, null)
  assert.ok(render().pending.cancel)
  render().pending.cancel()
  assert.equal(await legacySelect, false)

  // expectedCurrent 为空串：不允许强切
  const emptyCurrent = render().run('select', 'slot-1', '   ', { allowForce: true })
  await flush()
  assert.equal(render().pending.forceSwitch, null)
  render().pending.cancel()
  assert.equal(await emptyCurrent, false)

  // 退出与删除：即便传入 allowForce 也不提供强切
  for (const action of ['logout', 'delete']) {
    const job = render().run(action, 'slot-1', 'slot-1', { allowForce: true })
    await flush()
    assert.equal(render().pending.progress, `agy.wait.${action}`)
    assert.equal(render().pending.forceSwitch, null)
    render().pending.cancel()
    assert.equal(await job, false)
  }
})

test('确认期间暂停重试、取消恢复原等待、确认强切绑定原 expectedCurrent 且连点只发一次', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  let resolveForce
  const channel = {
    async command(name, params) {
      calls.push({ name, params })
      if (params.force === true) {
        return new Promise((resolve) => {
          resolveForce = () => resolve({ current: params.litchAgyAccountId })
        })
      }
      throw idle
    },
  }
  const { render } = await mount(t, '../src/devices/hconfig/useAgyAccounts.ts', (hooks) =>
    hooks.useAgyAccountAction(channel, 'dev'),
  )
  const switching = render().run('select', 'slot-work', 'default', { allowForce: true })
  await flush()
  let pending = render().pending
  assert.equal(pending.progress, 'agy.wait.select')
  assert.equal(pending.expectedCurrent, 'default')
  assert.ok(pending.forceSwitch)
  assert.equal(calls.length, 1)
  assert.equal('force' in calls[0].params, false)

  // 打开确认框：暂停重试，长等待期间绝不发普通重试
  assert.equal(pending.forceSwitch.begin(), true)
  assert.equal(render().pending.forceSwitch.begin(), false, '重复进入确认应被拦截')
  t.mock.timers.tick(10_000)
  await flush()
  assert.equal(calls.length, 1)

  // 取消确认：恢复普通等待重试
  assert.equal(render().pending.forceSwitch.resume(), true)
  t.mock.timers.tick(1500)
  await flush()
  assert.equal(calls.length, 2)
  assert.equal('force' in calls[1].params, false)
  assert.equal(calls[1].params.expectedCurrent, 'default')

  // 再次确认强切，模拟快速连点两次确认按钮
  pending = render().pending
  assert.equal(pending.forceSwitch.begin(), true)
  const control = render().pending.forceSwitch
  assert.equal(control.confirm(), true)
  assert.equal(control.confirm(), false, '连点第二次确认必须被忽略')
  await flush()
  assert.equal(calls.length, 3)
  assert.deepEqual(calls[2], {
    name: 'agy.accounts.select',
    params: {
      deviceId: 'dev',
      litchAgyAccountId: 'slot-work',
      expectedCurrent: 'default',
      force: true,
    },
  })
  // 强切在途期间隐藏强切和取消按钮
  const running = render().pending
  assert.equal(running.progress, 'agy.running.forceSelect')
  assert.equal(running.forceSwitch, null)
  assert.equal(running.cancel, null)

  resolveForce()
  assert.equal(await switching, true)
  assert.equal(render().pending, null)
  t.mock.timers.tick(5000)
  await flush()
  assert.equal(calls.length, 3)
})

test('默认账号核验并切换支持强切，强切遇到任何错误（含 busy/unsupported/rejected）均不续试', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { agyRows, agyActionKey } = await load('../src/devices/hconfig/agy-account-rows.ts')
  const [defaultRow] = agyRows({
    current: 'slot-work',
    accounts: [
      { id: 'default', label: null, state: 'mismatch', identityVerified: false },
      { id: 'slot-work', label: '工作号', state: 'ready', identityVerified: true },
    ],
  })
  assert.equal(agyActionKey(defaultRow, 'select'), 'agy.act.recheck')

  const failures = [
    idle,
    { code: 'unsupported', key: 'agyAccountForceUnsupported', message: 'old device' },
    { code: 'rejected', message: '默认账号身份核验失败' },
  ]

  for (const forceError of failures) {
    const calls = []
    const channel = {
      async command(name, params) {
        calls.push({ name, params })
        if (params.force === true) throw forceError
        throw idle
      },
    }
    const { render, module } = await mount(t, '../src/devices/hconfig/useAgyAccounts.ts', (hooks) =>
      hooks.useAgyAccountAction(channel, 'dev'),
    )
    if (forceError.key === 'agyAccountForceUnsupported') {
      assert.equal(module.isAgyForceUnsupported(forceError), true)
    } else {
      assert.equal(module.isAgyForceUnsupported(forceError), false)
    }
    const job = render().run('select', 'default', 'slot-work', { allowForce: true })
    await flush()
    assert.equal(render().pending.forceSwitch.begin(), true)
    assert.equal(render().pending.forceSwitch.confirm(), true)
    await assert.rejects(job, (err) => err === forceError)
    assert.equal(render().pending, null)
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[1].params, {
      deviceId: 'dev',
      litchAgyAccountId: 'default',
      expectedCurrent: 'slot-work',
      force: true,
    })
    // 强切失败后不再轮询重试
    t.mock.timers.tick(10_000)
    await flush()
    assert.equal(calls.length, 2)
  }
})

test('离页时不触发强切；非当前账号重登（含默认账号重新登录并切换）不自动强切', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const channel = {
    async command(name, params) {
      calls.push({ name, params })
      throw idle
    },
  }
  const { render, clean } = await mount(t, '../src/devices/hconfig/useAgyAccounts.ts', (hooks) =>
    hooks.useAgyAccountAction(channel, 'dev'),
  )
  const switching = render().run('select', 'slot-work', 'default', { allowForce: true })
  await flush()
  const control = render().pending.forceSwitch
  assert.equal(control.begin(), true)
  // 确认框打开期间离开页面（卸载）
  clean()
  assert.equal(await switching, false)
  assert.equal(control.confirm(), false)
  t.mock.timers.tick(10_000)
  await flush()
  assert.equal(calls.length, 1)

  // 非当前默认账号重新登录并切换：遇 busy + agyAccountIdle 仅等待登录，不发任何 select/force
  const loginCalls = []
  const loginChannel = {
    async command(name, params) {
      loginCalls.push({ name, params })
      if (name === 'acp.auth.read')
        return {
          status: 'signedIn',
          methods: [{ id: 'oauth-personal', type: 'agent' }],
          logout: true,
        }
      if (name === 'acp.auth.authenticate') throw idle
      return {}
    },
  }
  const loginMount = await mount(t, '../src/devices/hconfig/useAgyLogin.ts', (hooks) =>
    hooks.useAgyLogin(loginChannel, 'dev', 'default', 'slot-work', () => {}),
  )
  loginMount.render()
  await flush()
  loginMount.render()
  await flush()
  assert.equal(loginMount.render().progress, 'agy.wait.login')
  assert.equal(loginMount.render().closeLabel, 'agy.cancelWait')
  t.mock.timers.tick(3000)
  await flush()
  assert.equal(
    loginCalls.some((c) => c.name === 'agy.accounts.select' || c.params?.force === true),
    false,
  )
})

test('双语文案完整覆盖强切确认风险与旧设备降级提示', async () => {
  const { zhHconfig } = await load('../src/i18n/zh-CN-hconfig.ts')
  const { enHconfig } = await load('../src/i18n/en-hconfig.ts')
  const keys = [
    'agy.running.forceSelect',
    'agy.forceSwitch.action',
    'agy.forceSwitch.title',
    'agy.forceSwitch.note',
    'agy.forceSwitch.unsupported',
  ]
  for (const key of keys) {
    assert.ok(zhHconfig[key], `缺少中文文案 ${key}`)
    assert.ok(enHconfig[key], `缺少英文文案 ${key}`)
  }
  assert.match(zhHconfig['agy.forceSwitch.note'], /\{device\}.*\{current\}.*回合.*看护.*无法回滚/)
  assert.match(zhHconfig['agy.forceSwitch.note'], /不.*自动恢复.*保留原账号/)
  assert.match(zhHconfig['agy.forceSwitch.unsupported'], /等待.*升级/)
  assert.match(
    enHconfig['agy.forceSwitch.note'],
    /\{current\}.*\{device\}.*rolled back.*stays active/i,
  )
  assert.match(enHconfig['agy.forceSwitch.unsupported'], /wait.*upgrade/i)
})
