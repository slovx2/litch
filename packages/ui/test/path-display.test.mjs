import assert from 'node:assert/strict'
import { test } from 'node:test'
import { middlePath, splitPath } from '../src/app/path-display.ts'

test('短路径原样显示，长路径中间省略且保留结尾的目录名', () => {
  assert.equal(middlePath('/home/me/app'), '/home/me/app')
  const long = '/Users/someone/.codex-harness-adapter/device/worktrees/abc123/my-project'
  const shown = middlePath(long, 30)
  assert.equal(Array.from(shown).length, 30)
  assert.match(shown, /…/)
  assert.ok(shown.startsWith('/Users/'))
  assert.ok(shown.endsWith('my-project'))
})

test('拆出目录名和上一级，忽略结尾的斜杠', () => {
  assert.deepEqual(splitPath('/home/me/app/'), { name: 'app', parent: '/home/me' })
  assert.deepEqual(splitPath('/app'), { name: 'app', parent: '/' })
  assert.deepEqual(splitPath('C:\\work\\repo'), { name: 'repo', parent: 'C:\\work' })
})
