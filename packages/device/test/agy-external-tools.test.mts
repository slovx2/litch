import assert from 'node:assert/strict'
import test from 'node:test'
import type { ClientToolCallResponse } from '../../protocol/src/client-tools.mjs'
import { AGY_EXTERNAL_NAMESPACE } from '../../protocol/src/client-tools-agy-external.mjs'
import { DeviceTools, declareDeviceTools } from '../src/device-tools.mjs'
import {
  agyExternalTool,
  gitArguments,
  githubArguments,
} from '../src/external/agy-external-tools.mjs'
import type { SessionTree } from '../src/session-tree.mjs'

test('受控 Git 和 GitHub 只收结构化参数，拒绝选项、任意 URL 和多义引用', () => {
  assert.deepEqual(gitArguments({ operation: 'push', remote: 'origin', branch: 'feature/one' }), {
    operation: 'push',
    remote: 'origin',
    branch: 'feature/one',
  })
  for (const fields of [
    { branch: '--force' },
    { branch: 'main:main' },
    { branch: 'HEAD~1' },
    { remote: 'https://example.invalid/repo' },
    { remote: 'ext::fixture' },
    { force: true },
    { cwd: '/other' },
    { remote: '-config' },
  ])
    assert.throws(() => gitArguments({ operation: 'push', ...fields }))
  assert.deepEqual(
    githubArguments({ operation: 'issue_comment', repo: 'one/two', number: 3, body: '--editor' }),
    ['issue', 'comment', '3', '--repo', 'one/two', '--body=--editor'],
  )
  for (const fields of [
    { repo: 'https://example.invalid/one/two' },
    { repo: '-R/one' },
    { number: -3 },
    { number: '3' },
    { operation: 'auth_token' },
    { identity: 'another-manager' },
    { env: { GH_TOKEN: 'fixture' } },
  ])
    assert.throws(() =>
      githubArguments({
        operation: 'issue_comment',
        repo: 'one/two',
        number: 3,
        body: 'ok',
        ...fields,
      }),
    )
})

test('Claude 和 Codex 的设备握手无 Antigravity 专属工具，伪造同名请求也被拒绝', async () => {
  const tools = new DeviceTools()
  let starts = 0
  const call = {
    threadId: 'agy:acp:fixture',
    turnId: 'turn',
    callId: 'call',
    namespace: AGY_EXTERNAL_NAMESPACE,
    tool: 'git',
  }
  tools.register('litch_tasks', async () => ({ success: true, contentItems: [] }))
  const before = declareDeviceTools({}, tools.namespaces())
  tools.register(
    AGY_EXTERNAL_NAMESPACE,
    async () => {
      starts++
      return { success: true, contentItems: [] }
    },
    { harness: 'agy' },
  )
  const dispatch = (harness: string) =>
    new Promise<ClientToolCallResponse>((resolve) =>
      tools.dispatch(harness, call, (answer) => {
        resolve(answer)
        return true
      }),
    )
  for (const harness of ['claude-code', 'codex']) {
    assert.deepEqual(declareDeviceTools({}, tools.namespaces(harness)), before)
    assert.equal((await dispatch(harness)).success, false)
  }
  assert.equal(starts, 0)
  assert.ok(tools.namespaces('agy').includes(AGY_EXTERNAL_NAMESPACE))
  assert.equal((await dispatch('agy')).success, true)
})

test('即使工具已挂载，也不能从 SDK、未知线程或过期的回合执行飞书操作', async () => {
  const id = 'agy:acp:verified'
  const tree = {
    host: { index: { lookup: (thread: string) => (thread === id ? 'agy' : null) } },
    isCurrentExternalTurn: (thread: string, turn: string) => thread === id && turn === 'current',
  } as unknown as SessionTree
  let sends = 0
  const handler = agyExternalTool(
    tree,
    () => null,
    async () => {
      sends++
      return { success: true, contentItems: [] }
    },
  )
  const base = {
    harness: 'agy',
    threadId: id,
    callId: 'request',
    turnId: 'current',
    namespace: AGY_EXTERNAL_NAMESPACE,
    tool: 'feishu',
    arguments: { operation: 'chats' },
  }
  const context = { signal: new AbortController().signal }
  for (const changed of [
    { threadId: 'agy:sdk:verified' },
    { threadId: 'agy:acp:unknown' },
    { turnId: 'previous' },
  ])
    assert.equal((await handler({ ...base, ...changed }, context)).success, false)
  assert.equal(sends, 0)
  assert.equal((await handler(base, context)).success, true)
})
