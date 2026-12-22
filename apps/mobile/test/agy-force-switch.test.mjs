// 手机端 agy 切号停止并切换回归：重点验证手机 Confirm “先 onClose 再 onConfirm”顺序、
// 能力门控、连点只发一次、取消恢复等待，以及中英文翻译与旧设备不支持提示。
import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from '../../../node_modules/esbuild/lib/main.js'
import {
  canForceSelectAgy,
  isAgyForceUnsupported,
} from '../../../packages/ui/src/devices/hconfig/agy-account-rows.ts'
import { translate } from '../../../packages/ui/src/i18n/index.ts'

const flush = () => new Promise((resolve) => setImmediate(resolve))
const idle = { code: 'busy', key: 'agyAccountIdle' }

async function mountAccountAction(t, channel) {
  const hooks = `
    export const useState=(v)=>globalThis.__mh.state(v);
    export const useRef=(v)=>globalThis.__mh.ref(v);
    export const useCallback=(f,deps)=>globalThis.__mh.callback(f,deps);
    export const useEffect=(f,deps)=>globalThis.__mh.effect(f,deps);`
  const out = await build({
    entryPoints: [
      new URL('../../../packages/ui/src/devices/hconfig/useAgyAccounts.ts', import.meta.url)
        .pathname,
    ],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    plugins: [
      {
        name: 'stubs',
        setup(api) {
          api.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'stub' }))
          api.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: hooks }))
        },
      },
    ],
  })
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`
  )
  const slots = []
  let cursor = 0
  const effects = []
  const same = (a, b) => a?.length === b.length && a.every((v, i) => v === b[i])
  globalThis.__mh = {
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
    delete globalThis.__mh
  }
  t.after(clean)
  const render = () => {
    cursor = 0
    const value = mod.useAgyAccountAction(channel, 'dev-mobile')
    for (const effect of effects.splice(0)) effect()
    return value
  }
  return { render, clean }
}

test('手机 Confirm 回调顺序：先 onClose(resume) 再 onConfirm(confirm) 不触发多余普通重试且只发一次强切', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const channel = {
    async command(name, params) {
      calls.push({ name, params })
      if (params.force === true) return { current: params.litchAgyAccountId }
      throw idle
    },
  }
  const { render } = await mountAccountAction(t, channel)
  const switching = render().run('select', 'slot-2', 'default', { allowForce: true })
  await flush()
  const control = render().pending.forceSwitch
  assert.ok(control)
  assert.equal(control.begin(), true)

  // 确认框打开 5 秒：无普通重试
  t.mock.timers.tick(5000)
  await flush()
  assert.equal(calls.length, 1)

  // 模拟手机 overlays.tsx Confirm 确认按钮：同步先 onClose() 后 onConfirm()，且连点两次
  const pressMobileConfirm = () => {
    control.resume()
    control.confirm()
  }
  pressMobileConfirm()
  pressMobileConfirm()
  assert.equal(await switching, true)
  t.mock.timers.tick(5000)
  await flush()
  assert.equal(calls.length, 2)
  assert.equal('force' in calls[0].params, false)
  assert.deepEqual(calls[1], {
    name: 'agy.accounts.select',
    params: {
      deviceId: 'dev-mobile',
      litchAgyAccountId: 'slot-2',
      expectedCurrent: 'default',
      force: true,
    },
  })
})

test('手机端双语翻译、能力判断与旧设备错误识别', () => {
  assert.equal(canForceSelectAgy({ subscription: true, current: 'default', accounts: [] }), false)
  assert.equal(
    canForceSelectAgy({
      subscription: true,
      current: 'default',
      accounts: [],
      forceSelect: true,
    }),
    true,
  )
  assert.equal(
    isAgyForceUnsupported({ code: 'unsupported', key: 'agyAccountForceUnsupported' }),
    true,
  )
  assert.equal(isAgyForceUnsupported({ code: 'unsupported' }), false)

  assert.equal(translate('zh-CN', 'agy.forceSwitch.action'), '停止并切换')
  assert.equal(translate('en', 'agy.forceSwitch.action'), 'Stop and switch')
  assert.match(
    translate('zh-CN', 'agy.forceSwitch.note', {
      device: 'build-01',
      current: 'a@x.com',
      target: 'b@x.com',
    }),
    /build-01.*a@x\.com.*b@x\.com.*无法回滚/,
  )
  assert.match(
    translate('en', 'agy.forceSwitch.note', {
      device: 'build-01',
      current: 'a@x.com',
      target: 'b@x.com',
    }),
    /a@x\.com.*build-01.*b@x\.com.*rolled back/i,
  )
  assert.match(translate('zh-CN', 'agy.forceSwitch.unsupported'), /等待.*升级/)
  assert.match(translate('en', 'agy.forceSwitch.unsupported'), /wait.*upgrade/i)
})
