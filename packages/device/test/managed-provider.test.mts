import assert from 'node:assert/strict'
import test from 'node:test'
import { managedCodexInput, originalModel } from '../src/managed-provider.mjs'
import { RestartResume } from '../src/restart-resume.mjs'
import type { RestartStore } from '../src/restart-store.mjs'

test('新服务商恢复旧会话时保留路径、使用新默认，显式越界选模或重定向在转发前拒绝', async () => {
  const managed = {
    id: 'current',
    revision: 3,
    models: ['fast', 'chat'],
    defaultModel: 'fast',
    efforts: { fast: ['medium'] },
  }
  const old = { threadId: 'existing', cwd: '/project', modelProvider: 'previous' }
  const previous = await originalModel(old, async (id) => ({ thread: { id, model: 'chat' } }))
  for (const method of ['thread/resume', 'thread/fork']) {
    assert.equal(managedCodexInput(managed, method, old, previous).model, 'chat')
    assert.equal(managedCodexInput(managed, method, old, 'removed').model, 'fast')
    assert.equal(
      managedCodexInput(managed, method, { ...old, model: 'fast' }, previous).model,
      'fast',
    )
    assert.throws(
      () => managedCodexInput(managed, method, { ...old, model: 'removed' }, previous),
      { code: -32602 },
    )
  }
  await assert.rejects(originalModel(old, async () => ({ thread: { id: 'other', model: 'chat' } })))
  assert.deepEqual(managedCodexInput(managed, 'thread/resume', old), {
    ...old,
    modelProvider: 'current',
    model: 'fast',
  })
  assert.equal(managedCodexInput(managed, 'thread/start', { model: 'chat' }).model, 'chat')
  for (const p of [
    { model: 'fast', effort: 'invalid' },
    { model: 'old' },
    { collaborationMode: { settings: { model: 'old' } } },
    { config: { model_provider: 'old' } },
    { config: { shell_environment_policy: { exclude: [] } } },
  ])
    assert.throws(() => managedCodexInput(managed, 'turn/start', p), { code: -32602 })
  assert.equal(managedCodexInput(undefined, 'thread/resume', old), old)
})
test('托管切换只封住目标引擎，重启屏障不能相互释放', async () => {
  const guard = new RestartResume({
    store: {} as RestartStore,
    service: () => '',
    open: async () => {
      throw Error()
    },
    excluded: () => false,
    log() {},
  })
  assert.equal(guard.holdProvider('workbuddy'), true)
  assert.equal(guard.blocked('codex'), false)
  assert.throws(() => guard.input('workbuddy', 'thread'))
  await assert.rejects(guard.prepare('workbuddy'))
  guard.release('workbuddy')
  assert.equal(guard.blocked('workbuddy'), true)
  guard.releaseProvider('workbuddy')
  assert.equal(guard.blocked('workbuddy'), false)
  guard.close()
})
