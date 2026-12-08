// agy 只在进程启动时读登录状态。常驻进程看不到之后的登录：模型探测（新进程）给新账号的模型，
// 常驻进程建的会话只认旧的，新建会话报“没有模型”；回合也可能一直等不到回应。
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { AcpServer } from '../src/server.mjs'
import { client, dispose, isolate, text } from './client.mjs'

const caps = {
  loadSession: true,
  sessionCapabilities: { list: {}, resume: {}, close: {} },
}

async function agyScene() {
  const isolated = await isolate({ CHA_ACP_AGENT: 'agy', FAKE_ACP_CAPS: JSON.stringify(caps) })
  isolated.env.CHA_AGY_CLI = isolated.env.CHA_ACP_CLI
  isolated.env.CHA_AGY_ARGS = isolated.env.CHA_ACP_ARGS
  const cliDir = join(isolated.root, '.gemini', 'antigravity-cli')
  await mkdir(join(cliDir, 'cache'), { recursive: true })
  const auth = join(cliDir, 'cache', 'acp-auth-state.json')
  await writeFile(join(cliDir, 'antigravity-oauth-token'), 'fixture-token')
  await writeFile(auth, '{"methodId":"oauth-personal"}')
  const server = new AcpServer(isolated.home, isolated.env)
  const s = { ...isolated, server, desktop: client(server), auth }
  await s.desktop.call('initialize', {
    clientInfo: { name: 'test', version: '0' },
    capabilities: { litchExtensions: ['acpControls'] },
  })
  return s
}

const modelOf = (started: any) => started.model

test('在终端换了账号：模型清单里的新模型能直接建会话，常驻 agy 进程闲着时换新', async () => {
  const s = await agyScene()
  try {
    const first = await s.desktop.call('thread/start', { cwd: s.cwd })
    const original = s.server.runtime.current()
    assert.ok(original)
    assert.equal(modelOf(first), 'fake-small')
    // 新账号多了一个模型：只有换了账号之后起的进程看得到
    s.env.FAKE_ACP_MODELS = JSON.stringify([
      { value: 'fake-small', name: '小模型' },
      { value: 'fake-neon', name: '新模型' },
    ])
    await writeFile(s.auth, '{"methodId":"oauth-business"}')
    const listed = (await s.desktop.call('model/list')).data.map((row: any) => row.id)
    assert.ok(listed.includes('fake-neon'), '模型清单（新进程探测）给出新模型')
    const second = await s.desktop.call('thread/start', { cwd: s.cwd, model: 'fake-neon' })
    assert.equal(modelOf(second), 'fake-neon', '会话用的就是清单里选的模型')
    assert.notEqual(s.server.runtime.current(), original, '常驻进程换成了新的')
    // 旧会话照常能用（接回到新进程）
    const done = await s.desktop.call('turn/start', {
      threadId: first.thread.id,
      input: text('hello'),
    })
    const ended = await s.desktop.until('turn/completed', (p) => p.turn.id === done.turn.id)
    assert.equal(ended.turn.status, 'completed')
  } finally {
    await dispose(s)
  }
})

test('在 Litch 里登录之后：常驻进程作废，有回合在跑时等它结束再换', async () => {
  const s = await agyScene()
  try {
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const original = s.server.runtime.current()
    const { turn } = await s.desktop.call('turn/start', {
      threadId: thread.id,
      input: text('wait'),
    })
    await s.desktop.until('item/agentMessage/delta', (p) => p.turnId === turn.id)
    s.env.FAKE_ACP_MODELS = JSON.stringify([{ value: 'fake-neon', name: '新模型' }])
    s.env.FAKE_ACP_DEFAULT_MODEL = 'fake-neon'
    s.server.accountChanged()
    // 回合还在跑：不换进程，新建会话仍在原进程里（新模型不在它的清单里，改用默认并说明）
    const during = await s.desktop.call('thread/start', { cwd: s.cwd, model: 'fake-neon' })
    assert.equal(s.server.runtime.current(), original)
    assert.equal(modelOf(during), 'fake-small')
    await s.desktop.call('turn/interrupt', { threadId: thread.id, turnId: turn.id })
    await s.desktop.until('turn/completed', (p) => p.turn.id === turn.id)
    const after = await s.desktop.call('thread/start', { cwd: s.cwd, model: 'fake-neon' })
    assert.notEqual(s.server.runtime.current(), original, '回合结束后换新进程')
    assert.equal(modelOf(after), 'fake-neon')
  } finally {
    await dispose(s)
  }
})

test('记着的模型、强度 agent 已经不给了：照默认建会话并说明，不报“没有模型”', async () => {
  const s = await agyScene()
  try {
    const started = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      model: 'gemini-retired',
      config: { model_reasoning_effort: 'ultra' },
    })
    assert.equal(modelOf(started), 'fake-small')
    const warning = await s.desktop.until('warning', (p) => p.threadId === started.thread.id)
    assert.match(warning.message, /没有模型 gemini-retired，已改用 小模型/)
    assert.match(warning.message, /没有强度 ultra/)
    // 会话照常能用
    const { turn } = await s.desktop.call('turn/start', {
      threadId: started.thread.id,
      input: text('hello'),
    })
    const ended = await s.desktop.until('turn/completed', (p) => p.turn.id === turn.id)
    assert.equal(ended.turn.status, 'completed')
  } finally {
    await dispose(s)
  }
})

test('交出提示词后 agy 一直没动静：查出登录失效就报登录错误，不一直转圈', async () => {
  process.env.CHA_AGY_SILENCE_MS = '300'
  const s = await agyScene()
  try {
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const original = s.server.runtime.current()
    // 常驻进程起来之后登录失效：新起的进程（探测）报 Authentication required
    s.env.FAKE_ACP_AUTH_REQUIRED = '1'
    const { turn } = await s.desktop.call('turn/start', {
      threadId: thread.id,
      input: text('silent'),
    })
    const ended = await s.desktop.until('turn/completed', (p) => p.turn.id === turn.id)
    assert.equal(ended.turn.status, 'failed')
    assert.match(ended.turn.error?.message ?? '', /未登录或登录已失效/)
    assert.match(ended.turn.error?.message ?? '', /“账号”页登录/)
    const cancels = (await s.received()).filter((m) => m.method === 'session/cancel')
    assert.equal(cancels.length, 1, '让 agy 那头也停下')
    // 下一回合换新进程：新进程直接报未登录，不再等
    const next = await s.desktop.call('turn/start', { threadId: thread.id, input: text('hello') })
    const failed = await s.desktop.until('turn/completed', (p) => p.turn.id === next.turn.id)
    assert.equal(failed.turn.status, 'failed')
    assert.match(failed.turn.error?.message ?? '', /未登录或登录已失效/)
    assert.notEqual(s.server.runtime.current(), original)
  } finally {
    delete process.env.CHA_AGY_SILENCE_MS
    await dispose(s)
  }
})

test('登录正常却一直没动静：不停回合，只提示一句；回合停下后才换进程', async () => {
  process.env.CHA_AGY_SILENCE_MS = '200'
  const s = await agyScene()
  try {
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const original = s.server.runtime.current()
    const { turn } = await s.desktop.call('turn/start', {
      threadId: thread.id,
      input: text('silent'),
    })
    const notice = await s.desktop.until('warning', (p) => p.threadId === thread.id)
    assert.match(notice.message, /没有回应，可能仍在思考或等待工具/)
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(
      (await s.received()).filter((m) => m.method === 'session/cancel').length,
      0,
      '登录正常不取消',
    )
    assert.ok(
      !s.desktop.notifications.some(
        (n) => n.method === 'turn/completed' && n.params.turn.id === turn.id,
      ),
      '回合还在跑',
    )
    // 回合中途新建会话：还在原进程里（这个回合占着它）
    await s.desktop.call('thread/start', { cwd: s.cwd })
    assert.equal(s.server.runtime.current(), original)
    await s.desktop.call('turn/interrupt', { threadId: thread.id, turnId: turn.id })
    const ended = await s.desktop.until('turn/completed', (p) => p.turn.id === turn.id)
    assert.equal(ended.turn.status, 'interrupted')
    const next = await s.desktop.call('turn/start', { threadId: thread.id, input: text('hello') })
    const done = await s.desktop.until('turn/completed', (p) => p.turn.id === next.turn.id)
    assert.equal(done.turn.status, 'completed')
    assert.notEqual(s.server.runtime.current(), original, '回合停下后换了新进程')
  } finally {
    delete process.env.CHA_AGY_SILENCE_MS
    await dispose(s)
  }
})

test('有动静的回合不受静默看门狗影响', async () => {
  process.env.CHA_AGY_SILENCE_MS = '200'
  const s = await agyScene()
  try {
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const { turn } = await s.desktop.call('turn/start', {
      threadId: thread.id,
      input: text('wait'),
    })
    await s.desktop.until('item/agentMessage/delta', (p) => p.turnId === turn.id)
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal(
      (await s.received()).filter((m) => m.method === 'session/cancel').length,
      0,
      '说过话的回合不追究',
    )
    await s.desktop.call('turn/interrupt', { threadId: thread.id, turnId: turn.id })
    const ended = await s.desktop.until('turn/completed', (p) => p.turn.id === turn.id)
    assert.equal(ended.turn.status, 'interrupted')
  } finally {
    delete process.env.CHA_AGY_SILENCE_MS
    await dispose(s)
  }
})

test('模拟令牌过期与额度耗尽：账号状态、失败回合和恢复可区分', async () => {
  const s = await agyScene()
  try {
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const auth = () => s.desktop.call('litch/acp/auth/read', {})
    const run = async (value: string) => {
      const { turn } = await s.desktop.call('turn/start', {
        threadId: thread.id,
        input: text(value),
      })
      return (await s.desktop.until('turn/completed', (p) => p.turn.id === turn.id)).turn
    }
    assert.equal((await auth()).status, 'signedIn')
    const limited = await run('fixture quota exhausted')
    assert.equal(limited.status, 'failed')
    assert.match(limited.error.message, /429 RESOURCE_EXHAUSTED/)
    assert.doesNotMatch(limited.error.message, /登录/)
    // 官方 agy 也可能把错误包在正文里，最后仍回 end_turn。
    for (const [input, reason] of [
      ['fixture-executor-error quota', /429 RESOURCE_EXHAUSTED/],
      ['fixture-executor-error auth', /401 UNAUTHENTICATED/],
      ['fixture-executor-error invalid', /400 INVALID_ARGUMENT: Fixture$/],
      [
        'fixture-service-error INVALID_ARGUMENT 400 Request contains an invalid argument.',
        /^Antigravity.*400 INVALID_ARGUMENT: Request contains an invalid argument\.$/,
      ],
      ['fixture-service-error UNAVAILABLE 503 api_key=AIza-secret overloaded', /503 UNAVAILABLE/],
    ] as const) {
      const failed = await run(input)
      assert.equal(failed.status, 'failed', input)
      assert.match(failed.error.message, reason)
      assert.doesNotMatch(failed.error.message, /AIza-secret/)
      // 失败原因只进回合错误，不再当正文显示
      assert.ok(
        !failed.items.some((item: any) => item.type === 'agentMessage' && /⚠/.test(item.text)),
      )
    }
    // 状态与码对不上的不是 agy 的独立错误帧，照正文处理
    assert.equal(
      (await run('fixture-service-error INVALID_ARGUMENT 429 Fixture')).status,
      'completed',
    )
    assert.equal((await run('fixture-executor-error quota recovered')).status, 'completed')
    assert.equal((await auth()).status, 'signedIn')
    s.env.FAKE_ACP_AUTH_REQUIRED = '1'
    s.server.accountChanged()
    assert.equal((await auth()).status, 'signedOut')
    const expired = await run('expired')
    assert.equal(expired.status, 'failed')
    assert.match(expired.error.message, /登录已失效/)
    delete s.env.FAKE_ACP_AUTH_REQUIRED
    s.server.accountChanged()
    assert.equal((await auth()).status, 'signedIn')
    assert.equal((await run('hello again')).status, 'completed')
  } finally {
    await dispose(s)
  }
})

test('验证标题、正文和 ACP 详情统一进失败回合与账号页，凭据不进入历史', async () => {
  const s = await agyScene()
  try {
    const payload = {
      code: -32603,
      message: 'Permission denied: Bearer fake_bearer_original',
      data: {
        error: {
          status: 'PERMISSION_DENIED',
          details: [
            {
              reason: 'VALIDATION_REQUIRED',
              metadata: {
                validation_error_message: 'Verify this Google account on your current device.',
                validation_url: 'https://accounts.google.com/example?plt=fake_one_time_proof',
                validation_learn_more_url: 'https://support.google.com/example',
                validation_learn_more_link_text: 'Learn more',
                access_token: 'fake_field_original',
              },
            },
          ],
        },
      },
      _meta: {
        instructions: 'Choose the same account. refresh_token="fake_text_original"',
        links: [
          { description: 'More help', url: 'https://support.google.com/other' },
          { description: 'Hidden', url: 'https://username:fake_password@example.com/' },
        ],
      },
    }
    s.env.FAKE_ACP_RPC_FAILURES = JSON.stringify({
      title: { code: -32000, message: 'Verification Required' },
      linked: {
        code: -32603,
        message: 'Verification Required: Open https://accounts.google.com/example to continue.',
      },
      structured: payload,
    })
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const auth = () => s.desktop.call('litch/acp/auth/read', {})
    const run = async (input: string) => {
      const { turn } = await s.desktop.call('turn/start', {
        threadId: thread.id,
        input: text(input),
      })
      return (await s.desktop.until('turn/completed', (p) => p.turn.id === turn.id)).turn
    }
    const blocked = async (input: string) => {
      const turn = await run(input)
      assert.equal(turn.status, 'failed')
      const { status, issue } = await auth()
      assert.equal(status, 'signedIn', '身份验证和登录状态是两个不同的事实')
      assert.equal(issue.kind, 'verificationRequired')
      assert.equal(turn.error.message, `Antigravity：${issue.text}`)
      return turn
    }

    const chunk = await blocked('fixture-verification-chunk')
    assert.match(chunk.error.message, /Verification Required/)
    assert.match(chunk.error.message, /support\.google\.com\/accounts\?p=al_alert/)
    assert.ok(chunk.items.every((item: any) => item.type !== 'agentMessage'))

    const title = await blocked('fixture-rpc title')
    assert.match(title.error.message, /Follow the verification prompt/)
    assert.doesNotMatch(title.error.message, /登录已失效/)
    const linked = await blocked('fixture-rpc linked')
    assert.match(linked.error.message, /https:\/\/accounts\.google\.com\/example/)
    const structured = await blocked('fixture-rpc structured')
    const faultText = structured.error.message
    assert.match(faultText, /Verify this Google account/)
    assert.match(faultText, /Learn more: https:\/\/support\.google\.com\/example/)
    assert.match(faultText, /Choose the same account/)
    assert.match(faultText, /More help: https:\/\/support\.google\.com\/other/)
    assert.doesNotMatch(faultText, /fake_(?:bearer|one_time|field|text|password)/)
    assert.doesNotMatch(JSON.stringify((await auth()).issue), /fake_/)
    const saved = await s.desktop.call('thread/read', { threadId: thread.id, includeTurns: true })
    const savedFailure = saved.thread.turns.find((turn: any) => turn.id === structured.id)?.error
    assert.equal(savedFailure?.message, faultText)
    assert.doesNotMatch(JSON.stringify(saved), /fake_(?:bearer|one_time|field|text|password)/)

    assert.equal((await run('healthy again')).status, 'completed')
    assert.equal((await auth()).issue, undefined)
    await blocked('fixture-rpc title')
    // 在另一个终端换号时，不能把上一账号的验证要求显示在新账号上。
    await writeFile(s.auth, '{"methodId":"oauth-business"}')
    assert.equal((await auth()).issue, undefined)

    s.env.FAKE_ACP_LIST_FAILURE = JSON.stringify(payload)
    s.server.accountChanged()
    const account = await auth()
    assert.equal(account.status, 'unknown')
    assert.equal(account.issue.kind, 'verificationRequired')
    assert.match(account.issue.text, /Verify this Google account/)
    assert.doesNotMatch(account.issue.text, /fake_/)
  } finally {
    await dispose(s)
  }
})
