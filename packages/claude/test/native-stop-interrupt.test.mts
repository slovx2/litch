// 停机时等人审批的工具：入口作废审批前先打断回合，交回 CLI 的是“拒绝并停下”。
// 以前作废的审批先以普通拒绝送到 CLI，CLI 当即带着拒绝结果请求模型，抢在随后才发的打断之前
// （CI 上 APPROVAL-002 sigterm 多出一次模型请求）。这里不靠时序：先后由假 SDK 记下来比对。
import assert from 'node:assert/strict'
import test from 'node:test'
import { NativeClaudeRuntime } from '../src/native-runtime.mjs'
import type { RuntimeTurnContext } from '../src/types.mjs'

const context: RuntimeTurnContext = {
  threadId: 'stopping',
  turnId: 'stopping-turn',
  prompt: '写个文件',
  cwd: process.cwd(),
  runtimeType: null,
  model: null,
  effort: null,
  claudeSessionId: null,
  forkSession: false,
  mcpServers: null,
  allowedTools: null,
  addDirs: [],
  outputFormat: null,
  approvalPolicy: 'on-request',
  sandboxMode: 'danger-full-access',
  systemPromptAddendum: null,
  planMode: false,
  imageInputs: [],
}

type CanUseTool = (
  tool: string,
  input: Record<string, unknown>,
  options: { toolUseID: string; signal: AbortSignal },
) => Promise<{ behavior: string; interrupt?: boolean }>

test('停机开始：先打断回合，再把作废的审批答成拒绝并停下', async () => {
  const runtime = new NativeClaudeRuntime()
  const order: string[] = []
  let answer: { behavior: string; interrupt?: boolean } | undefined
  let later: { behavior: string; interrupt?: boolean } | undefined
  Reflect.set(runtime, 'sdk', {
    query: ({ options }: { options: { canUseTool: CanUseTool } }) => {
      const signal = new AbortController().signal
      const stream = (async function* () {
        yield { type: 'system', subtype: 'session_state_changed', state: 'running' }
        answer = await options.canUseTool(
          'Write',
          { file_path: `${process.cwd()}/never.txt`, content: 'x' },
          { toolUseID: 'toolu_stop', signal },
        )
        order.push('answer')
        // 停机开始之后才来的审批也不再问
        later = await options.canUseTool(
          'Write',
          { file_path: `${process.cwd()}/never-2.txt`, content: 'x' },
          { toolUseID: 'toolu_after', signal },
        )
        yield { type: 'result', subtype: 'success', origin: { kind: 'human' }, num_turns: 1 }
      })()
      return Object.assign(stream, {
        interrupt: async () => {
          order.push('interrupt')
          return { cancelled: [], still_queued: [] }
        },
      })
    },
  })
  let asked = 0
  await runtime.runTurn(context, {
    onEvent: async () => {},
    onPermissionRequest: async () => {
      asked++
      // 入口停机的顺序：先让运行时开始停机，再作废等人回答的请求（这次请求随之失败）
      runtime.beginStop()
      throw new Error('运行时停止，交互请求失效')
    },
    onUserInputRequest: async () => ({ answers: {} }),
  })
  assert.deepEqual(order, ['interrupt', 'answer'], '打断要先于作废的审批送到 CLI')
  assert.equal(answer?.behavior, 'deny')
  assert.equal(answer?.interrupt, true, '作废的审批不能让 CLI 接着请求模型')
  assert.equal(later?.behavior, 'deny')
  assert.equal(later?.interrupt, true)
  assert.equal(asked, 1, '停机开始之后不再向客户端要审批')
})
