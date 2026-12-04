import './isolate-process.mjs'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { MockLLM } from '../../claude/test/fixtures/mock-llm.mjs'
import { protocolEnv } from '../../claude/test/fixtures/protocol-client.mjs'
import { SESSION_TOOLS } from '../../protocol/src/client-tools-sessions.mjs'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
} from '../../protocol/src/manager.mjs'
import { DeviceServer } from '../src/device.mjs'
import { unixConnector } from '../src/sockets.mjs'
import type { Frame } from '../src/wire.mjs'
import { REPO, TestClient, tempDir } from './helpers.mjs'
import { until } from './tree-kit.mjs'

const input = (text: string) => [{ type: 'text', text, text_elements: [] }]
const turnId = (frame: Frame) => (frame.params as { turn?: { id: string } })?.turn?.id

test('Claude 普通会话的收尾提醒和经理对话：运行时已结束时，插话被明确拒绝且没有留在历史', {
  timeout: 120_000,
  skip: process.platform === 'win32',
}, async () => {
  const root = tempDir()
  const gate = join(root, 'gate')
  const entered = join(root, 'entered')
  const work = join(root, 'work')
  mkdirSync(work)
  execFileSync('git', ['init', '-q', work])
  const git = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  // 只卡最后一次 git diff；原生运行时已经交回回合，适配器还没发 turn/completed。
  writeFileSync(
    join(root, 'git'),
    `#!/bin/sh\nif [ "$1" = diff ] && [ "$2" = --no-ext-diff ] && [ -f '${gate}' ]; then\n  : > '${entered}'\n  while [ -f '${gate}' ]; do sleep 0.02; done\nfi\nexec '${git}' "$@"\n`,
    { mode: 0o755 },
  )
  const model = new MockLLM()
  const socket = join(root, 'claude.sock')
  const child = spawn(
    process.execPath,
    [
      join(REPO, 'packages/claude/dist/claude/src/adapter.mjs'),
      'app-server',
      '--listen',
      `unix://${socket}`,
    ],
    {
      env: protocolEnv(root, await model.start(), false, 'api-key', {
        PATH: `${root}:${dirname(process.execPath)}:/usr/bin:/bin`,
      }),
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  )
  let stderr = ''
  child.stderr?.on('data', (data) => {
    stderr = (stderr + data).slice(-4000)
  })
  const exited = new Promise<void>((resolve) => child.once('close', () => resolve()))
  const device = new DeviceServer({
    stateDir: join(root, 'device'),
    version: '9.9.9',
    importExisting: false,
    upstreams: [{ id: 'claude-code', connect: unixConnector(socket) }],
  })
  const client = new TestClient(device)
  const answer = (text: string, arm = false) =>
    model.enqueue(() => {
      if (arm) writeFileSync(gate, '')
      return [{ type: 'text', text }]
    })
  try {
    await until(() => existsSync(socket), 'Claude 入口就绪', 30_000)
    await client.initialize(['harness', 'sessionTree', 'litchManager', 'inputDelivery'])
    for (const kind of ['普通会话', '经理会话']) {
      rmSync(entered, { force: true })
      const marker = `边界消息：${kind}`
      let threadId: string
      if (kind === '普通会话') {
        const { thread } = await client.call('thread/start', {
          harness: 'claude-code',
          cwd: work,
          dynamicTools: [SESSION_TOOLS],
        })
        threadId = thread.id
        answer('普通用户回合结束')
        answer('收尾提醒结束', true)
        await client.call('turn/start', { threadId, input: input('普通用户消息') })
      } else {
        answer('经理开场结束', true)
        ;({ threadId } = await client.call(MANAGER_METHOD.create, {
          cwd: work,
          harness: 'claude-code',
          model: null,
          effort: null,
          name: '回合边界的经理',
          scope: '检查发送',
          template: 'blank',
          rules: '',
          dispatch: { ...MANAGER_DEFAULT_DISPATCH, worktree: false },
          contact: MANAGER_DEFAULT_CONTACT,
          firstTask: '',
        }))
      }
      await client.call('thread/resume', { threadId })
      assert.equal(device.sessionTree.hasWrapUp(threadId), kind === '普通会话')
      await until(() => existsSync(entered), `${kind}进入最后的 git diff`, 25_000)
      const reading = await client.call('thread/turns/list', { threadId, limit: 1 })
      const old = reading.data[0]
      assert.equal(old.status, 'inProgress')
      if (kind === '普通会话')
        assert.match(JSON.stringify(old.items), /remind/, '卡在自动收尾提醒的回合')
      const refused = await client.fails('turn/steer', {
        threadId,
        expectedTurnId: old.id,
        clientUserMessageId: 'refused-' + kind,
        input: input(marker),
      })
      assert.deepEqual([refused.code, refused.message], [-32009, '原生回合未启动或已结束'])
      assert.ok(
        !client.notifications.some(
          (frame) => frame.method === 'turn/completed' && turnId(frame) === old.id,
        ),
      )
      assert.ok(!client.raw.join('\n').includes(marker), '拒绝前没有排队或接纳回显')
      rmSync(gate, { force: true })
      await client.waitFor((frame) => frame.method === 'turn/completed' && turnId(frame) === old.id)
      const late = await client.fails('turn/steer', {
        threadId,
        expectedTurnId: old.id,
        clientUserMessageId: 'late-' + kind,
        input: input(marker),
      })
      assert.deepEqual([late.code, late.message], [-32009, '指定回合与当前活动回合不一致'])
      // 下一回合用模型所见和历史原文同时核对：先前的两次拒绝均没有提交消息。
      model.enqueue((request) => {
        assert.equal(JSON.stringify(request.messages).split(marker).length - 1, 1)
        return [{ type: 'text', text: '收到了边界消息' }]
      })
      // 普通会话的下一次发送也会触发一次提醒；回归只检查刚才那次提醒。
      device.sessionTree.store.dropTools(threadId)
      const { turn: next } = await client.call('turn/start', { threadId, input: input(marker) })
      assert.notEqual(next.id, old.id)
      await client.waitFor(
        (frame) => frame.method === 'turn/completed' && turnId(frame) === next.id,
        20_000,
      )
      const { thread } = await client.call('thread/read', { threadId, includeTurns: true })
      assert.equal(JSON.stringify(thread.turns).split(marker).length - 1, 1)
      console.log(`${kind}：收尾中与结束后的两次明确拒绝；新回合只收到一份原文`)
    }
    model.assertConsumed()
  } catch (error) {
    throw new Error(`发送边界夹具失败：${stderr}`, { cause: error })
  } finally {
    rmSync(gate, { force: true })
    client.close()
    await device.close()
    child.kill('SIGTERM')
    await exited
    await model.close()
    rmSync(root, { recursive: true, force: true })
  }
})
