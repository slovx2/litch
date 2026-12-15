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

const account = (id, state, extra = {}) => ({
  id,
  label: null,
  state,
  identityVerified: false,
  ...extra,
})

test('账号列表：邮箱优先、当前标记、状态与操作；默认账号不能删，已移除且无会话的不列', async () => {
  const { agyRows, agyRowName, agyRowNote, agyAccountName } = await load(
    '../src/devices/hconfig/agy-account-rows.ts',
  )
  const roster = {
    subscription: true,
    current: 'b',
    accounts: [
      account('default', 'ready', { email: 'me@example.com' }),
      account('b', 'ready', { label: '工作号', email: 'work@example.org' }),
      account('c', 'signedOut', { label: '备用' }),
      account('d', 'deleted', { label: '旧号', sessions: 2 }),
      account('e', 'deleted', { label: '空号' }),
      account('f', 'ready', { verificationRequired: true, label: '验证' }),
      account('g', 'mismatch', { label: '冲突' }),
    ],
  }
  const rows = agyRows(roster, { status: 'signedIn', methods: [], logout: true, instruction: null })
  const by = Object.fromEntries(rows.map((row) => [row.id, row]))
  assert.deepEqual(Object.keys(by), ['default', 'b', 'c', 'd', 'f', 'g'])
  assert.equal(agyRowName(by.default, '默认账号'), 'me@example.com')
  assert.equal(agyRowNote(by.default, '默认账号'), '默认账号')
  assert.equal(agyRowName(by.b, '默认账号'), 'work@example.org')
  assert.equal(agyRowNote(by.b, '默认账号'), '工作号')
  assert.equal(agyRowName(by.c, '默认账号'), '备用')
  assert.equal(agyRowNote(by.c, '默认账号'), null)
  assert.equal(agyAccountName(account('default', 'ready'), '默认账号'), '默认账号')
  assert.deepEqual(
    rows.filter((row) => row.current).map((row) => row.id),
    ['b'],
  )
  assert.deepEqual(by.default.actions, ['select', 'login', 'rename'])
  assert.deepEqual(by.b.actions, ['quota', 'login', 'rename', 'logout', 'delete'])
  assert.deepEqual(by.c.actions, ['login', 'rename', 'delete'])
  assert.equal(by.d.status, 'removed')
  assert.equal(by.d.sessions, 2)
  assert.deepEqual(by.d.actions, ['login'])
  assert.equal(by.f.status, 'verify')
  assert.deepEqual(by.g.actions, ['login', 'delete'])
  // 设备上 agy 的实时登录只影响当前账号，不能把当前登录失效算到默认账号上。
  const signedOut = agyRows(roster, {
    status: 'signedOut',
    methods: [],
    logout: true,
    instruction: null,
  })
  assert.equal(signedOut[0].status, 'ready')
  assert.equal(signedOut[1].status, 'signedOut')
  assert.deepEqual(signedOut[1].actions, ['login', 'rename', 'delete'])
  const challenged = agyRows(
    { ...roster, current: 'default' },
    {
      status: 'signedIn',
      issue: { kind: 'verificationRequired', text: 'verify' },
      methods: [],
      logout: true,
      instruction: null,
    },
  )
  assert.equal(challenged[0].status, 'verify')
  assert.equal(challenged[1].status, 'ready')
})

test('非当前默认账号：旧版未登录和身份冲突均能重新授权或直接核验切换，不能退出', async () => {
  const { agyRows, agyActionKey } = await load('../src/devices/hconfig/agy-account-rows.ts')
  for (const state of ['signedOut', 'mismatch']) {
    const [row] = agyRows({
      current: 'a',
      accounts: [
        account('default', state, { email: 'original@example.invalid' }),
        account('a', 'ready'),
      ],
    })
    assert.deepEqual(row.actions.slice(0, 2), ['login', 'select'])
    assert.equal(row.actions.includes('logout'), false)
    assert.equal(agyActionKey(row, 'select'), 'agy.act.recheck')
    assert.equal(agyActionKey(row, 'login'), 'agy.act.reloginSwitch')
  }
})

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
  return { render, clean }
}

test('登录流程：读到状态后自动要链接；只有提交授权码并读到已登录才结束', async (t) => {
  const calls = []
  let status = 'signedIn'
  let blocked = true
  const channel = {
    async command(name, params) {
      calls.push({ name, params })
      if (name === 'acp.auth.authenticate' && blocked)
        throw new Error('Antigravity 有运行中的回合或后台任务，请结束后再切换。')
      if (name === 'acp.auth.authenticate')
        return { login: { attemptId: 'a', url: 'https://accounts.google.com/x' } }
      if (name === 'acp.auth.continue') {
        if (params.authorizationCode === 'wrong') throw new Error('身份冲突')
        status = 'signedIn'
      }
      if (name === 'agy.accounts.list')
        return { accounts: [], subscription: true, current: 'default' }
      return { status, methods: [{ id: 'oauth-personal', type: 'agent' }], logout: true }
    },
  }
  let done = 0
  const { render } = await mount(t, '../src/devices/hconfig/useAgyLogin.ts', (hooks) =>
    hooks.useAgyLogin(channel, 'dev', 'slot-1', 'default', () => done++),
  )
  // 读到的是“已登录”（比如默认账号），也要发起这一次登录，且不能自己结束
  render()
  await flush()
  render()
  await flush()
  let view = render()
  assert.equal(calls.filter((c) => c.name === 'acp.auth.authenticate').length, 1)
  assert.match(view.error.message, /运行中的回合/)
  assert.equal(view.progress, null, '登录请求失败后不能仍显示正在生成登录链接')
  blocked = false
  view.retry()
  await flush()
  render()
  await flush()
  view = render()
  assert.ok(view.login)
  assert.equal(done, 0)
  status = 'signedOut'
  view.setCode('  ')
  render().submit()
  assert.equal(calls.filter((c) => c.name === 'acp.auth.continue').length, 0)
  render().setCode('wrong')
  render().submit()
  await flush()
  assert.equal(render().error.message, '身份冲突')
  render().retry()
  await flush()
  render()
  await flush()
  assert.ok(render().login)
  assert.equal(done, 0)
  assert.equal(calls.filter((c) => c.name === 'acp.auth.authenticate').length, 3)
  render().setCode('code-1')
  render().submit()
  await flush()
  await flush()
  view = render()
  render()
  assert.equal(view.login, null)
  assert.equal(done, 1)
  assert.ok(
    calls.every((c) => c.params.litchAgyAccountId === 'slot-1' || c.name === 'agy.accounts.list'),
  )
})

for (const outcome of ['cancel', 'success', 'unconfirmed', 'timeout']) {
  test(`授权码等待空闲：${outcome}，不重放已消费的授权码`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const calls = []
    let busy = true
    let done = 0
    const channel = {
      async command(name, params) {
        calls.push({ name, params })
        if (name === 'acp.auth.read')
          return {
            status: outcome === 'unconfirmed' ? 'unknown' : 'signedIn',
            methods: [{ id: 'oauth-personal', type: 'agent' }],
          }
        if (name === 'acp.auth.cancel') return {}
        if (busy) throw idle
        if (name === 'acp.auth.authenticate')
          return { login: { attemptId: 'one', url: 'https://example.org/' } }
        if (outcome === 'timeout') throw { code: 'timeout' }
        return {}
      },
    }
    const { render, clean } = await mount(t, '../src/devices/hconfig/useAgyLogin.ts', (hooks) =>
      hooks.useAgyLogin(channel, 'dev', 'slot', 'slot', () => done++),
    )
    render()
    await flush()
    render()
    await flush()
    assert.equal(render().progress, 'agy.wait.login')
    busy = false
    t.mock.timers.tick(2000)
    await flush()
    assert.deepEqual(calls[1], calls[2])
    assert.equal(calls[2].params.expectedCurrent, 'slot')
    render().setCode('fake')
    busy = true
    const form = render()
    form.submit()
    form.submit()
    await flush()
    assert.equal(render().closeLabel, 'agy.cancelWait')
    assert.equal(render().progress, 'agy.wait.login')
    assert.equal(render().login, null)
    assert.equal(render().code, '')
    assert.equal(done, 0)
    assert.equal(calls.length, 4)
    if (outcome === 'cancel') clean()
    busy = false
    t.mock.timers.tick(2000)
    await flush()
    if (outcome === 'cancel') {
      assert.equal(calls.length, 5)
      assert.equal(calls[4].name, 'acp.auth.cancel')
      assert.equal(calls[4].params.attemptId, 'one')
      return
    }
    assert.deepEqual(calls[3], calls[4])
    assert.equal(calls[4].params.attemptId, 'one')
    assert.equal(calls[4].params.authorizationCode, 'fake')
    const view = render()
    assert.equal(view.progress, null)
    assert.equal(done, outcome === 'success' ? 1 : 0)
    if (outcome === 'unconfirmed') assert.equal(view.problem, 'hc.acp.unconfirmed')
    if (outcome === 'timeout') assert.equal(view.error.code, 'timeout')
    t.mock.timers.tick(5000)
    await flush()
    assert.equal(calls.filter((c) => c.name === 'acp.auth.continue').length, 2)
  })
}

test('切换、退出和删除：仅空闲信号重试，固定原账号，重复点击、取消与离页不再发命令', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  let failure = idle
  const channel = {
    async command(name, params) {
      calls.push({ name, params })
      if (failure) throw failure
      return { current: params.litchAgyAccountId }
    },
  }
  const { render, clean } = await mount(t, '../src/devices/hconfig/useAgyAccounts.ts', (hooks) =>
    hooks.useAgyAccountAction(channel, 'dev'),
  )
  const selecting = render().run('select', 'slot', 'default')
  await flush()
  assert.equal(render().pending.progress, 'agy.wait.select')
  assert.equal(await render().run('select', 'other', 'default'), false)
  t.mock.timers.tick(1000)
  assert.equal(calls.length, 1)
  failure = null
  t.mock.timers.tick(1000)
  assert.equal(await selecting, true)
  assert.deepEqual(calls[0], calls[1])
  assert.equal(calls[1].params.expectedCurrent, 'default')
  assert.equal(render().pending, null)
  for (failure of [{ code: 'busy' }, { code: 'timeout', key: idle.key }, { code: 'rejected' }]) {
    await assert.rejects(render().run('select', 'slot', 'default'), (e) => e === failure)
    assert.equal(render().pending, null)
  }
  failure = idle
  const logout = render().run('logout', 'slot', 'slot')
  await flush()
  assert.equal(render().pending.progress, 'agy.wait.logout')
  render().pending.cancel()
  assert.equal(await logout, false)
  const removing = render().run('delete', 'slot', 'slot')
  await flush()
  assert.equal(render().pending.progress, 'agy.wait.delete')
  clean()
  t.mock.timers.tick(5000)
  assert.equal(await removing, false)
  assert.equal(calls.length, 7)
  assert.ok(calls.slice(-2).every((c) => c.params.expectedCurrent === 'slot'))
})

test('会话与新建页的 Antigravity 账号阻塞提示：区分状态、明确指向 Antigravity 账号并提供可跳转标记', async () => {
  const { agySessionBlock, agySelectedBlock } = await load(
    '../src/devices/hconfig/agy-account-rows.ts',
  )
  const { zhHconfig } = await load('../src/i18n/zh-CN-hconfig.ts')
  const { enHconfig } = await load('../src/i18n/en-hconfig.ts')

  const roster = (state) => ({
    subscription: true,
    current: 'slot-1',
    accounts: [account('default', 'ready'), account('slot-1', state, { label: '工作号' })],
  })

  assert.equal(agySessionBlock(undefined, roster('unavailable')), null)
  assert.equal(agySessionBlock('default', roster('ready')), null)
  assert.deepEqual(agySessionBlock('legacy-slot', roster('ready')), {
    key: 'agy.legacyReadOnly',
    manageable: false,
  })
  assert.deepEqual(agySessionBlock('default', roster('unavailable')), {
    key: 'agy.state.unavailable',
    manageable: true,
    tipKey: 'agy.statusTip.unavailable',
  })
  assert.deepEqual(agySessionBlock('default', roster('signedOut')), {
    key: 'agy.state.signedOut',
    manageable: true,
  })
  assert.deepEqual(agySessionBlock('default', roster('mismatch')), {
    key: 'agy.state.mismatch',
    manageable: true,
    tipKey: 'agy.statusTip.mismatch',
  })
  assert.deepEqual(agySessionBlock('default', roster('deleted')), {
    key: 'agy.state.deleted',
    manageable: true,
  })
  assert.deepEqual(agySelectedBlock('missing', roster('ready')), {
    key: 'agy.noAccount',
    manageable: true,
  })
  assert.deepEqual(agySelectedBlock('slot-1', roster('unavailable')), {
    key: 'agy.state.unavailable',
    manageable: true,
    tipKey: 'agy.statusTip.unavailable',
  })

  for (const key of [
    'agy.state.unavailable',
    'agy.state.signedOut',
    'agy.state.mismatch',
    'agy.state.deleted',
  ]) {
    assert.match(zhHconfig[key], /Antigravity 账号/)
    assert.match(enHconfig[key], /Antigravity account/)
  }
  assert.ok(zhHconfig['agy.manageAccounts'])
  assert.ok(enHconfig['agy.manageAccounts'])
  assert.ok(zhHconfig['agy.statusTip.unavailable'])
  assert.ok(enHconfig['agy.statusTip.unavailable'])
})
