// Antigravity（agy）思考按正文显示的全局偏好（transcript/thought-prose-logic.ts、thought-prose.ts）。
// 跑法：npm run test --prefix packages/ui（Node 直接读 .ts，不用先构建）。
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { DEFAULT_AGY_THOUGHT_AS_PROSE, agyThoughtAsProseOf, readAgyThoughtAsProse } = await import(
  '../src/transcript/thought-prose-logic.ts'
)
const { agyThoughtAsProse, setAgyThoughtAsProse } = await import(
  '../src/transcript/thought-prose.ts'
)

test('默认关闭，非法或缺失存储一律按关闭处理', () => {
  assert.equal(DEFAULT_AGY_THOUGHT_AS_PROSE, false)
  assert.equal(agyThoughtAsProseOf(undefined), false)
  assert.equal(agyThoughtAsProseOf(null), false)
  assert.equal(agyThoughtAsProseOf(false), false)
  assert.equal(agyThoughtAsProseOf('true'), false)
  assert.equal(agyThoughtAsProseOf(1), false)
  assert.equal(agyThoughtAsProseOf(true), true)

  assert.equal(readAgyThoughtAsProse(null), false)
  assert.equal(readAgyThoughtAsProse(''), false)
  assert.equal(readAgyThoughtAsProse('not json'), false)
  assert.equal(readAgyThoughtAsProse('{}'), false)
  assert.equal(readAgyThoughtAsProse('{"enabled":"true"}'), false)
  assert.equal(readAgyThoughtAsProse('{"enabled":false}'), false)
  assert.equal(readAgyThoughtAsProse('{"enabled":true}'), true)
})

test('桌面内存状态默认关闭，切换后立即更新', () => {
  assert.equal(agyThoughtAsProse(), false)
  setAgyThoughtAsProse(true)
  assert.equal(agyThoughtAsProse(), true)
  setAgyThoughtAsProse(false)
  assert.equal(agyThoughtAsProse(), false)
})
