// 停服务、换版本时运行时正在写库：收到 SIGTERM 后不再接新请求，回合写成中断、关好库再退出，
// 运行时自己停不下来也只等到停机时限，赶在外层强杀（codex-harness-adapter 的宽限）之前。
// 以前停机要等运行时停完才关库，重负载下超过外层 5 秒宽限，SIGKILL 落在写事务中途，留下热日志。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { isolatedEnv } from './fixtures/isolated-env.mjs'

test('回合正在写库时收到停止信号：自己关好库退出，不留热日志，回合记为中断', {
  timeout: 40_000,
}, async () => {
  const home = mkdtempSync(join(tmpdir(), 'cha-stop-'))
  const proc = spawn(
    process.execPath,
    [resolve('packages/claude/dist/claude/src/adapter.mjs'), 'app-server', '--listen', 'stdio://'],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...isolatedEnv,
        HOME: home,
        USERPROFILE: home,
        CHA_CLAUDE_HOME: home,
        CODEX_HOME: join(home, 'codex'),
        CHA_CLAUDE_MOCK: '1',
        CHA_CLAUDE_MODELS: 'sonnet',
        // 运行时停不下来（拖一分钟），停机时限压到半秒
        CHA_CLAUDE_MOCK_STOP_MS: '60000',
        CHA_CLAUDE_STOP_BUDGET_MS: '500',
        NODE_NO_WARNINGS: '1',
      },
    },
  )
  let stderr = ''
  proc.stderr.on('data', (data) => {
    stderr += data
  })
  const messages: any[] = []
  const lines = createInterface({ input: proc.stdout })
  lines.on('line', (line) => messages.push(JSON.parse(line)))
  const until = async (find: () => any, limit = 15_000) => {
    const end = Date.now() + limit
    while (Date.now() < end) {
      const found = find()
      if (found) return found
      assert.equal(proc.exitCode, null, stderr)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    throw new Error(`等不到：${stderr}`)
  }
  const request = async (id: number, method: string, params: unknown) => {
    proc.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
    const response = await until(() => messages.find((message) => message.id === id))
    assert.equal(response.error, undefined, JSON.stringify(response.error))
    return response.result
  }
  try {
    await request(1, 'initialize', { clientInfo: { name: 'stop-fixture', version: '1' } })
    const { thread } = await request(2, 'thread/start', { cwd: home })
    // 模拟运行时每 2 毫秒吐一个字：长提示让回合在停机时还在一边流一边写库
    const started = await request(3, 'turn/start', {
      threadId: thread.id,
      input: [{ type: 'text', text: '写'.repeat(4000) }],
    })
    await until(
      () => messages.filter((message) => message.method === 'item/agentMessage/delta').length > 50,
    )
    const exited = once(proc, 'exit')
    // 外层的宽限：15 秒内没自己退出就强杀，那就是没守住时限
    const force = setTimeout(() => proc.kill('SIGKILL'), 15_000)
    const began = Date.now()
    proc.kill('SIGTERM')
    const [code, signal] = await exited
    clearTimeout(force)
    assert.equal(signal, null, `被强杀了：${stderr}`)
    assert.equal(code, 0, stderr)
    assert.ok(Date.now() - began < 10_000, '运行时停不下来也只等到停机时限')

    const path = join(home, 'state.sqlite')
    assert.equal(existsSync(`${path}-journal`), false, '不留热日志')
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
      assert.equal(
        db.prepare('SELECT status FROM turns WHERE id = ?').get(started.turn.id)?.status,
        'interrupted',
      )
    } finally {
      db.close()
    }
  } finally {
    lines.close()
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
    rmSync(home, { recursive: true, force: true })
  }
})
