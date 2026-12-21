import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from '../../../node_modules/esbuild/lib/main.js'

test('新会话切页前准备自己的选择器：第一帧保留计划模式，缓存不混用会话、设置或能力', async () => {
  const values = new Map()
  const calls = []
  const pending = []
  const services = {
    replica: { store: { get: (key) => values.get(key) } },
    channel: {
      command: (name, params, { signal }) => {
        calls.push({ name, params })
        return new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          pending.push({ resolve, reject })
        })
      },
    },
  }
  globalThis.__composeOptionsFixture = { services, values }
  const out = await build({
    stdin: {
      contents:
        "export { prepareSessionComposeOptions, useComposeOptions } from './SettingsBar.tsx'",
      resolveDir: new URL('../src/composer/', import.meta.url).pathname,
    },
    bundle: true,
    write: false,
    format: 'esm',
    plugins: [
      {
        name: 'compose-options-hooks',
        setup(api) {
          const sources = {
            react: 'export const useState=x=>[x,()=>{}]; export const useEffect=()=>{};',
            '@litch/core': `export const keys={
              device:d=>'device:'+d,
              session:(d,s)=>'session:'+d+':'+s,
              settings:(d,s)=>'settings:'+d+':'+s
            }; export const STANDARD_SPEED='standard'; export const shownEffort=()=>{}; export const shownSpeed=()=>{};`,
            '../app/services.tsx': `export const useServices=()=>globalThis.__composeOptionsFixture.services;
              export const useKey=k=>globalThis.__composeOptionsFixture.values.get(k);`,
            '../app/appearance.ts': 'export const useT=()=>{};',
            '../app/device.ts': 'export const downHarness=()=>null;',
            './Picker.tsx': 'export const Picker=()=>{};',
            './project-permission.ts': 'export const useProjectPermission=()=>{};',
          }
          api.onResolve({ filter: /.*/ }, ({ path }) =>
            path in sources ? { path, namespace: 'fixture' } : undefined,
          )
          api.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
            contents: sources[path],
          }))
        },
      },
    ],
  })
  try {
    const { prepareSessionComposeOptions, useComposeOptions } = await import(
      `data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`
    )
    const settings = { model: 'one', effort: null, speed: null, permission: null, mode: 'plan' }
    const meta = { harness: 'agy', can: { images: false } }
    values.set('device:local', { connection: 'online' })
    for (const id of ['new', 'sdk', 'failed', 'slow']) {
      values.set(`session:local:${id}`, meta)
      values.set(`settings:local:${id}`, settings)
    }
    const read = (id = 'new', device = 'local', harness = 'agy') =>
      // biome-ignore lint/correctness/useHookAtTopLevel: 测试首帧渲染，不运行 effect，不等待后续回包。
      useComposeOptions(device, harness, id)
    assert.equal(read(), null)
    const prepare = (id, signal = new AbortController().signal) =>
      prepareSessionComposeOptions(services, 'local', id, signal)
    const prepared = prepare('new')
    assert.deepEqual(calls, [
      {
        name: 'device.composeOptions',
        params: { deviceId: 'local', harness: 'agy', sessionId: 'new' },
      },
    ])
    assert.equal(read(), null, '尚未取得新会话的能力，不借用 harness 的清单')
    const options = { models: [], permissions: [], plan: true }
    pending.shift().resolve(options)
    await prepared
    assert.equal(read(), options, '第一帧不依赖 effect 再问一次，计划开关即可呈现')
    assert.equal(values.get('settings:local:new').mode, 'plan')
    assert.equal(read('sdk'), null)
    assert.equal(read('new', 'other'), null)
    assert.equal(read('new', 'local', 'other'), null)

    const sdk = prepare('sdk')
    pending.shift().resolve({ ...options, plan: false })
    await sdk
    assert.equal(read('sdk').plan, false, '同一 harness 的另一会话明确不支持计划模式')
    assert.equal(read().plan, true)
    values.set('settings:local:new', { ...settings, mode: 'default' })
    assert.equal(read(), null, '设置更新后不使用旧版本的选择器')
    values.set('settings:local:new', settings)
    values.set('session:local:new', { ...meta, can: { images: true } })
    assert.equal(read(), null, '能力更新后不使用旧版本的选择器')
    values.set('device:local', { connection: 'offline' })
    assert.equal(read(), options, '断线后改本地设置仍可用最后取得的选择器')
    assert.equal(read('new', 'other'), null, '离线缓存不跨设备')
    assert.equal(read('new', 'local', 'other'), null, '离线缓存不跨引擎')
    values.set('device:local', { connection: 'online' })

    const failed = prepare('failed')
    pending.shift().reject(new Error('设备断开'))
    await assert.doesNotReject(failed, '选择器加载失败不能把已创建的会话报成新建失败')
    assert.equal(read('failed'), null)
    await prepare('missing')
    assert.equal(calls.length, 3, '会话快照没到时留待进入会话后再问')
    const controller = new AbortController()
    const slow = prepare('slow', controller.signal)
    controller.abort(new Error('切页等待已到期'))
    await assert.doesNotReject(slow, '选择器未及时返回也能进入已建成的会话')
    pending.shift().resolve(options)
    assert.equal(read('slow'), null, '取消后的迟到回包不写入缓存')
  } finally {
    delete globalThis.__composeOptionsFixture
  }
})

test('会话设置通知刷新同值新引用时重新查询 composeOptions，恢复空模型清单的名称', async () => {
  const values = new Map()
  const calls = []
  const responses = [
    { models: [], permissions: [], plan: true },
    {
      models: [
        {
          id: 'gemini-4-neon',
          title: 'Gemini Neon',
          efforts: [{ id: 'high', note: 'High' }],
          defaultEffort: 'high',
          speeds: [],
          defaultSpeed: null,
          isDefault: true,
          acceptsImages: true,
        },
      ],
      permissions: [],
      plan: true,
    },
  ]
  const services = {
    replica: { store: { get: (key) => values.get(key) } },
    channel: {
      command: (name, params) => {
        calls.push({ name, params })
        return Promise.resolve(responses.shift())
      },
    },
  }
  const hookState = {
    states: [],
    effects: [],
    cursor: 0,
    effectCursor: 0,
  }
  globalThis.__composeOptionsFixture = { services, values, hookState }
  const out = await build({
    stdin: {
      contents: "export { useComposeOptions } from './SettingsBar.tsx'",
      resolveDir: new URL('../src/composer/', import.meta.url).pathname,
    },
    bundle: true,
    write: false,
    format: 'esm',
    plugins: [
      {
        name: 'compose-options-effect',
        setup(api) {
          const sources = {
            react: `
              export const useState = (init) => {
                const h = globalThis.__composeOptionsFixture.hookState;
                const i = h.cursor++;
                if (!(i in h.states)) h.states[i] = typeof init === 'function' ? init() : init;
                return [h.states[i], (next) => { h.states[i] = typeof next === 'function' ? next(h.states[i]) : next; }];
              };
              export const useEffect = (fn, deps) => {
                const h = globalThis.__composeOptionsFixture.hookState;
                const i = h.effectCursor++;
                const prev = h.effects[i];
                const changed = !prev || !deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]));
                if (changed) {
                  prev?.cleanup?.();
                  h.effects[i] = { deps, cleanup: fn() };
                }
              };
            `,
            '@litch/core': `export const keys={
              device:d=>'device:'+d,
              session:(d,s)=>'session:'+d+':'+s,
              settings:(d,s)=>'settings:'+d+':'+s
            }; export const STANDARD_SPEED='standard'; export const shownEffort=()=>{}; export const shownSpeed=()=>{};`,
            '../app/services.tsx': `export const useServices=()=>globalThis.__composeOptionsFixture.services;
              export const useKey=k=>globalThis.__composeOptionsFixture.values.get(k);`,
            '../app/appearance.ts': 'export const useT=()=>{};',
            '../app/device.ts': 'export const downHarness=()=>null;',
            './Picker.tsx': 'export const Picker=()=>{};',
            './project-permission.ts': 'export const useProjectPermission=()=>{};',
          }
          api.onResolve({ filter: /.*/ }, ({ path }) =>
            path in sources ? { path, namespace: 'fixture' } : undefined,
          )
          api.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
            contents: sources[path],
          }))
        },
      },
    ],
  })
  try {
    const { useComposeOptions } = await import(
      `data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`
    )
    const render = () => {
      hookState.cursor = 0
      hookState.effectCursor = 0
      // biome-ignore lint/correctness/useHookAtTopLevel: 隔离测试 hook effect 依赖刷新。
      return useComposeOptions('local', 'agy', 't-recover')
    }
    values.set('device:local', { connection: 'online' })
    values.set('session:local:t-recover', { harness: 'agy', can: { images: true } })
    values.set('settings:local:t-recover', {
      model: 'gemini-4-neon',
      effort: 'high',
      speed: null,
      permission: 'acp:mode:default',
      mode: 'default',
    })
    render()
    await Promise.resolve()
    await Promise.resolve()
    assert.deepEqual(render()?.models, [])
    assert.equal(calls.length, 1)

    // 模拟 thread/settings/updated 推回同值新引用，而核心里 litchCapabilities.models 已恢复。
    values.set('settings:local:t-recover', {
      model: 'gemini-4-neon',
      effort: 'high',
      speed: null,
      permission: 'acp:mode:default',
      mode: 'default',
    })
    render()
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(calls.length, 2, '同值新引用应重查 composeOptions')
    assert.equal(render()?.models[0]?.title, 'Gemini Neon')

    // 非 agy 引擎不因同值 settings 新引用重复查询。
    const otherHook = { states: [], effects: [], cursor: 0, effectCursor: 0 }
    globalThis.__composeOptionsFixture.hookState = otherHook
    responses.push({ models: [], permissions: [], plan: false })
    values.set('session:local:t-claude', { harness: 'claude', can: { images: true } })
    values.set('settings:local:t-claude', {
      model: 'sonnet',
      effort: null,
      speed: null,
      permission: null,
      mode: 'default',
    })
    const renderClaude = () => {
      otherHook.cursor = 0
      otherHook.effectCursor = 0
      // biome-ignore lint/correctness/useHookAtTopLevel: 隔离测试非 agy 不重复触发 effect。
      return useComposeOptions('local', 'claude', 't-claude')
    }
    renderClaude()
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(calls.length, 3)
    values.set('settings:local:t-claude', {
      model: 'sonnet',
      effort: null,
      speed: null,
      permission: null,
      mode: 'default',
    })
    renderClaude()
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(calls.length, 3, '非 agy 同值新引用不应重查 composeOptions')
  } finally {
    delete globalThis.__composeOptionsFixture
  }
})

test('手机 useComposeOptions：仅 agy 同值新引用重查，旧请求晚回不污染已恢复缓存', async () => {
  const values = new Map()
  const pending = []
  const channel = {
    command: (name, params) =>
      new Promise((resolve) => {
        pending.push({ name, params, resolve })
      }),
  }
  const hookState = { states: [], effects: [], cursor: 0, effectCursor: 0 }
  globalThis.__mobileComposeOptionsFixture = { channel, values, hookState }
  const out = await build({
    stdin: {
      contents: "export { useComposeOptions } from './options.ts'",
      resolveDir: new URL('../../../apps/mobile/src/detail/composer/', import.meta.url).pathname,
    },
    bundle: true,
    write: false,
    format: 'esm',
    plugins: [
      {
        name: 'mobile-compose-options',
        setup(api) {
          const sources = {
            react: `
              export const useState = (init) => {
                const h = globalThis.__mobileComposeOptionsFixture.hookState;
                const i = h.cursor++;
                if (!(i in h.states)) h.states[i] = typeof init === 'function' ? init() : init;
                return [h.states[i], (next) => { h.states[i] = typeof next === 'function' ? next(h.states[i]) : next; }];
              };
              export const useEffect = (fn, deps) => {
                const h = globalThis.__mobileComposeOptionsFixture.hookState;
                const i = h.effectCursor++;
                const prev = h.effects[i];
                const changed = !prev || !deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]));
                if (changed) {
                  prev?.cleanup?.();
                  h.effects[i] = { deps, cleanup: fn() };
                }
              };
            `,
            '@litch/core': `export const keys={
              device:d=>'device:'+d,
              session:(d,s)=>'session:'+d+':'+s,
              settings:(d,s)=>'settings:'+d+':'+s
            };`,
            '../../shell/services': `export const useChannel=()=>globalThis.__mobileComposeOptionsFixture.channel;
              export const useKey=k=>globalThis.__mobileComposeOptionsFixture.values.get(k);`,
            './availability': 'export const downHarness=()=>null;',
          }
          api.onResolve({ filter: /.*/ }, ({ path }) =>
            path in sources ? { path, namespace: 'fixture' } : undefined,
          )
          api.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
            contents: sources[path],
          }))
        },
      },
    ],
  })
  try {
    const { useComposeOptions } = await import(
      `data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`
    )
    const render = (harness = 'agy', id = 'm-recover') => {
      hookState.cursor = 0
      hookState.effectCursor = 0
      // biome-ignore lint/correctness/useHookAtTopLevel: 隔离测试手机 hook 的竞态与缓存。
      return useComposeOptions('local', harness, id)
    }
    values.set('device:local', { connection: 'online' })
    values.set('session:local:m-recover', { harness: 'agy', can: { images: true } })
    values.set('settings:local:m-recover', {
      model: 'gemini-4-neon',
      effort: 'high',
      speed: null,
      permission: 'acp:mode:default',
      mode: 'default',
    })
    render()
    assert.equal(pending.length, 1)

    // 同值新引用触发第二次查询；第二次先返回已恢复清单，第一次旧请求晚回空清单。
    values.set('settings:local:m-recover', {
      model: 'gemini-4-neon',
      effort: 'high',
      speed: null,
      permission: 'acp:mode:default',
      mode: 'default',
    })
    render()
    assert.equal(pending.length, 2)
    const recovered = {
      models: [{ id: 'gemini-4-neon', title: 'Gemini Neon' }],
      permissions: [],
      plan: true,
    }
    pending[1].resolve(recovered)
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(render()?.models[0]?.title, 'Gemini Neon')

    // 旧请求晚回不能污染 known/lastKnown 或 asked。
    pending[0].resolve({ models: [], permissions: [], plan: true })
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(render()?.models[0]?.title, 'Gemini Neon')
    // 重新挂载读取缓存（模拟切走再切回），确认缓存未被旧请求污染。
    const remount = { states: [], effects: [], cursor: 0, effectCursor: 0 }
    globalThis.__mobileComposeOptionsFixture.hookState = remount
    remount.cursor = 0
    remount.effectCursor = 0
    // biome-ignore lint/correctness/useHookAtTopLevel: 隔离检查缓存未被旧请求覆盖。
    const cached = useComposeOptions('local', 'agy', 'm-recover')
    assert.equal(cached?.models[0]?.title, 'Gemini Neon', '缓存不可被晚回的旧请求污染')
  } finally {
    delete globalThis.__mobileComposeOptionsFixture
  }
})
