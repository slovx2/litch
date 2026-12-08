// 真实 agy 接假 Gemini：记录模型能看到的角色与工具，按明确的探针标记调用工具。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'

export const originalRule = 'AGY_MANAGER_ORIGINAL_ROLE_493'
export const editedRule = 'AGY_MANAGER_EDITED_ROLE_548'
export const background =
  'This is an isolated manager acceptance check. Only run the fixture task and return its marker.'
export const sameTask = 'AGY_SAME_WORKLINE_119'
export const crossTask = 'AGY_CODEX_WORKLINE_291'
export const sameResult = 'AGY_SAME_RESULT_837'
export const crossResult = 'AGY_CROSS_RESULT_629'

export async function agyModel(log) {
  const requests = []
  const errors = []
  const gates = new Map()
  const commands = new Map()
  const failures = new Map()
  const contextSizes = new Map()
  const compactions = []
  const compactReplies = []
  const server = createServer(async (req, res) => {
    try {
      const data = []
      for await (const chunk of req) data.push(chunk)
      const body = JSON.parse(Buffer.concat(data).toString())
      const names = (body.tools ?? []).flatMap((tool) =>
        (tool.functionDeclarations ?? []).map((decl) => decl.name),
      )
      const system = JSON.stringify(body.systemInstruction ?? '')
      const user = (body.contents ?? [])
        .filter((entry) => entry.role === 'user')
        .map((entry) => (entry.parts ?? []).map((part) => part.text ?? '').join('\n'))
      // agy 在恢复后可能在真实提示词之后另放一条系统消息。
      const prompt = user.findLast((entry) => entry.includes('<USER_REQUEST>')) ?? user.at(-1) ?? ''
      const contents = JSON.stringify(body.contents ?? [])
      let part = { text: 'Litch fixture title' }
      let usageMetadata
      if (names.includes('run_command')) {
        const record = { names, system, prompt, contents }
        requests.push(record)
        const command = [...commands.entries()].find(([marker]) => prompt.includes(marker))
        log({
          prompt: prompt.slice(0, 280),
          isManager: names.some((name) => name.endsWith('_manager_summary')),
          originalRule: system.includes(originalRule),
          editedRule: system.includes(editedRule),
          toolResults: body.contents
            ?.at(-1)
            ?.parts?.flatMap((item) => (item.functionResponse ? [item.functionResponse] : [])),
        })
        const failure = [...failures.entries()].find(([marker]) => prompt.includes(marker))?.[1]
        if (failure) {
          const { code, status, message } = failure
          res.writeHead(code, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { code, status, message } }))
          return
        }
        const compact = user.at(-1)?.includes('continuation summary')
        if (compact) {
          const scripted = compactReplies.shift()
          compactions.push(record)
          if (scripted?.gate) await scripted.gate
          if (scripted?.fail) {
            res.writeHead(401, { 'content-type': 'application/json' })
            res.end(
              JSON.stringify({
                error: { code: 401, status: 'UNAUTHENTICATED', message: 'Fixture summary refused' },
              }),
            )
            return
          }
          part = { text: 'AGY_FIXTURE_COMPACT_SUMMARY: continue the original task.' }
        } else if (command) {
          const position = command[1].next++
          const action = command[1].steps[position]
          if (action?.native) {
            assert.ok(names.includes(action.native))
            part = { functionCall: { name: action.native, args: action.args } }
          } else if (action?.call) {
            const name = names.find(
              (name) => name.startsWith('mcp_litch_') && name.endsWith(`_${action.call}`),
            )
            assert.ok(
              name,
              `缺少模型工具：${action.call}；${names.filter((name) => name.includes('litch')).join(' ')}`,
            )
            const args = typeof action.args === 'function' ? action.args(body) : action.args
            part = { functionCall: { name, args: { toolSummary: 'Run fixture step', ...args } } }
          } else part = { text: action?.text ?? 'Fixture completed.' }
        } else if (prompt.includes(sameTask)) {
          part = { text: sameResult }
        } else {
          part = { text: 'Fixture received.' }
        }
        const gate = [...gates.entries()].find(([marker]) => prompt.includes(marker))
        if (gate) await gate[1]
        const tokens = compact
          ? 500
          : [...contextSizes.entries()].find(([marker]) => prompt.includes(marker))?.[1]
        if (tokens)
          usageMetadata = {
            promptTokenCount: tokens,
            candidatesTokenCount: 20,
            totalTokenCount: tokens + 20,
          }
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(
        `data: ${JSON.stringify({
          candidates: [
            { content: { role: 'model', parts: [part] }, index: 0, finishReason: 'STOP' },
          ],
          ...(usageMetadata ? { usageMetadata } : {}),
        })}\n\n`,
      )
    } catch (error) {
      errors.push(error)
      res.writeHead(500).end(String(error))
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    errors,
    compactions,
    context(marker, tokens) {
      contextSizes.set(marker, tokens)
    },
    compactNext(options = {}) {
      compactReplies.push(options)
    },
    fail(marker, error) {
      assert.ok(!failures.has(marker))
      failures.set(marker, error)
      return () => failures.delete(marker)
    },
    script(marker, steps) {
      assert.ok(!commands.has(marker))
      commands.set(marker, { steps, next: 0 })
    },
    hold(marker) {
      let release
      gates.set(
        marker,
        new Promise((resolve) => {
          release = resolve
        }),
      )
      return () => {
        gates.delete(marker)
        release()
      }
    },
    async close() {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
