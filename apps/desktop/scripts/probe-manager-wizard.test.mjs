import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { installManagerWizard } from '../src/probe-manager-wizard.mts'

function fixture(steps) {
  const model = { options: [{ value: '' }, { value: 'claude-fixture' }] }
  const calls = []
  const harness = {
    value: 'claude-code',
    options: [{ value: 'claude-code' }, { value: 'codex' }],
    dispatchEvent(event) {
      assert.equal(event.type, 'change')
      assert.ok(event.bubbles)
      calls.push(['switch', this.value])
    },
  }
  let enabled = true
  const next = { click: () => calls.push(['click', harness.value, model.options[1]?.value]) }
  const window = {
    __filesKit: {
      one: (selector) => {
        if (selector === '[data-manager-step="runtime"] [data-manager-field="harness"]')
          return harness
        if (selector === '[data-manager-step="runtime"] [data-manager-field="model"]') return model
        if (selector === '[data-manager-step="runtime"] button[type="submit"]:enabled')
          return enabled ? next : null
        return null
      },
      frame: async () => {
        if (harness.value === 'codex' && model.options[1]?.value === 'claude-fixture')
          model.options.pop()
      },
      until: async (what, check) => {
        let found = check()
        while (!found && steps.length) {
          const step = steps.shift()
          assert.deepEqual(calls, [['switch', 'codex']])
          if (step.model) model.options.push({ value: step.model })
          enabled = step.enabled
          found = check()
        }
        if (!found) throw new Error(`等不到：${what}`)
        return found
      },
    },
  }
  runInNewContext(`(${installManagerWizard.toString()})()`, { window, Event })
  return { advance: window.__managerWizard, calls }
}

test('切换到 Codex 后，等新清单到达且按钮可用，只提交一次', async () => {
  const steps = [{ enabled: true }, { model: 'codex-fixture', enabled: false }, { enabled: true }]
  const { advance, calls } = fixture(steps)
  await advance('codex')
  assert.equal(steps.length, 0)
  assert.deepEqual(calls, [
    ['switch', 'codex'],
    ['click', 'codex', 'codex-fixture'],
  ])
})

test('清单始终只有默认项时，报告缺少 Codex 清单，不提前点击', async () => {
  const { advance, calls } = fixture([{ enabled: true }])
  await assert.rejects(advance('codex'), /等不到：codex 的经理模型清单/)
  assert.deepEqual(calls, [['switch', 'codex']])
})
