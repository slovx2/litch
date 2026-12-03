import assert from 'node:assert/strict'
import test from 'node:test'
import { share } from '../src/replica/share.mjs'

test('内容相同整份沿用旧对象；变了只换变了的那一支', () => {
  const before = { a: { x: 1 }, list: [{ id: 1 }, { id: 2 }], n: null }
  assert.equal(share(before, structuredClone(before)), before)
  const next = share(before, { a: { x: 1 }, list: [{ id: 1 }, { id: 3 }], n: null })
  assert.notEqual(next, before)
  assert.equal(next.a, before.a)
  assert.equal(next.list[0], before.list[0])
  assert.deepEqual(next.list[1], { id: 3 })
  assert.notEqual(share(before, { a: { x: 1 }, list: before.list }), before, '少了键算变了')
  assert.notEqual(share([1, 2], [1, 2, 3]), [1, 2])
  assert.equal(share(undefined, before), before)
})
