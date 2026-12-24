import assert from 'node:assert/strict'
import test from 'node:test'
import { en } from '../src/i18n/en.ts'
import { translator } from '../src/i18n/index.ts'
import { zhCN } from '../src/i18n/zh-CN.ts'

test('WorkBuddy 在两种语言里使用统一的名称、引导和安装文案', () => {
  for (const [lang, catalog] of [
    ['en', en],
    ['zh-CN', zhCN],
  ]) {
    const t = translator(lang)
    assert.equal(t.harness('workbuddy'), 'WorkBuddy')
    assert.equal(t.harness('workbuddy', 'CodeBuddy'), 'WorkBuddy')
    assert.match(t('onboard.intro.workbuddy'), /WorkBuddy/)
    for (const [key, entry] of Object.entries(catalog)) {
      if (typeof entry === 'string') assert.doesNotMatch(entry, /codebuddy/i, key)
    }
  }
})
