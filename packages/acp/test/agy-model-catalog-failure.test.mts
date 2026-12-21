import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { agyTerminalFailure } from '../src/agy-failure.mjs'
import { models as catalogModels } from '../src/catalog.mjs'
import { Projection } from '../src/projection.mjs'
import { AcpServer } from '../src/server.mjs'
import { client, dispose, isolate, text } from './client.mjs'

const caps = {
  loadSession: true,
  sessionCapabilities: { list: {}, resume: {}, close: {} },
}

const NEON_MODELS = [
  { value: 'gemini-4-neon', name: 'Gemini Neon' },
  { value: 'gemini-4-carbon', name: 'Gemini Carbon' },
]

async function agyScene(extra: NodeJS.ProcessEnv = {}) {
  const isolated = await isolate({
    CHA_ACP_AGENT: 'agy',
    CHA_AGY_CATALOG_RETRY_DELAY_MS: '10',
    FAKE_ACP_CAPS: JSON.stringify(caps),
    FAKE_ACP_CONFIG_MODE: '1',
    FAKE_ACP_LEGACY_MODELS: '1',
    FAKE_ACP_MODELS: JSON.stringify(NEON_MODELS),
    FAKE_ACP_DEFAULT_MODEL: 'gemini-4-neon',
    ...extra,
  })
  isolated.env.CHA_AGY_CLI = isolated.env.CHA_ACP_CLI
  isolated.env.CHA_AGY_ARGS = isolated.env.CHA_ACP_ARGS
  const cliDir = join(isolated.root, '.gemini', 'antigravity-cli')
  await mkdir(join(cliDir, 'cache'), { recursive: true })
  await writeFile(join(cliDir, 'antigravity-oauth-token'), 'fixture-token')
  await writeFile(join(cliDir, 'cache', 'acp-auth-state.json'), '{"methodId":"oauth-personal"}')
  const server = new AcpServer(isolated.home, isolated.env)
  const desktop = client(server)
  await desktop.call('initialize', {
    clientInfo: { name: 'test', version: '0' },
    capabilities: { litchExtensions: ['acpControls', 'threadCapabilities'] },
  })
  return { ...isolated, server, desktop }
}

async function runTurn(
  s: { desktop: ReturnType<typeof client> },
  threadId: string,
  prompt: string,
) {
  const { turn } = await s.desktop.call('turn/start', { threadId, input: text(prompt) })
  return (await s.desktop.until('turn/completed', (p) => p.turn.id === turn.id)).turn
}

test('agyTerminalFailure 识别独立执行器构造警告并保留脱敏诊断，不误伤普通引用', () => {
  const m532 = agyTerminalFailure(
    '\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n',
  )
  assert.equal(m532?.kind, 'other')
  assert.equal(
    m532?.text,
    'failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found',
  )

  const generic = agyTerminalFailure(
    '\r\n⚠ failed to construct executor: invalid provider config api_key=AIza-secret-value\r\n',
  )
  assert.match(generic?.text ?? '', /^failed to construct executor: invalid provider config/)
  assert.doesNotMatch(generic?.text ?? '', /AIza-secret-value/)

  for (const plain of [
    '⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n',
    '\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found',
    '报错是 \n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n',
    '\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n后续解释',
    '\n⚠ ordinary warning line\n',
  ]) {
    assert.equal(agyTerminalFailure(plain), undefined, plain)
  }
})

test('agy 独立构造警告令回合 failed、不重发 prompt，普通引用与其他引擎不受影响', async () => {
  const s = await agyScene()
  try {
    const { thread } = await s.desktop.call('thread/start', { cwd: s.cwd })
    const failed = await runTurn(s, thread.id, 'fixture-construct-error')
    assert.equal(failed.status, 'failed')
    assert.match(
      failed.error?.message ?? '',
      /failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found/,
    )
    assert.ok(
      !failed.items.some((item: any) => item.type === 'agentMessage' && /⚠/.test(item.text)),
    )
    const promptsAfterFailure = (await s.received()).filter((m) => m.method === 'session/prompt')
    assert.equal(promptsAfterFailure.length, 1, '已发出的 prompt 不可自动重发')

    for (const input of [
      'fixture-quote-construct-error',
      'fixture-multiline-construct-error',
      'fixture-inline-construct-error',
    ]) {
      const quoted = await runTurn(s, thread.id, input)
      assert.equal(quoted.status, 'completed', input)
      const body = quoted.items.find((item: any) => item.type === 'agentMessage')?.text ?? ''
      assert.match(body, /MODEL_PLACEHOLDER_M532/, input)
    }
    assert.equal((await runTurn(s, thread.id, 'healthy again')).status, 'completed')
  } finally {
    await dispose(s)
  }

  // 非 agy 引擎收到相同独立警告文本不受 agy 规则误伤。
  const other = await isolate({ CHA_ACP_AGENT: 'acp', FAKE_ACP_CAPS: JSON.stringify(caps) })
  const otherServer = new AcpServer(other.home, other.env)
  const otherDesktop = client(otherServer)
  try {
    await otherDesktop.call('initialize', { clientInfo: { name: 'test', version: '0' } })
    const { thread } = await otherDesktop.call('thread/start', { cwd: other.cwd })
    const done = await runTurn({ desktop: otherDesktop }, thread.id, 'fixture-construct-error')
    assert.equal(done.status, 'completed')
  } finally {
    await dispose({ ...other, server: otherServer, desktop: otherDesktop })
  }
})

test('agy 模型目录暂空不沿用过期列表、拒绝切换、同进程恢复后同步名称与可用性', async () => {
  for (const emptyMode of ['omit', 'empty'] as const) {
    const s = await agyScene()
    const controlFile = join(s.root, 'resume-catalog.json')
    s.env.FAKE_ACP_RESUME_CATALOG_FILE = controlFile
    try {
      await writeFile(controlFile, JSON.stringify({ mode: 'ok' }))
      const started = await s.desktop.call('thread/start', {
        cwd: s.cwd,
        model: 'gemini-4-neon',
        config: { model_reasoning_effort: 'high' },
      })
      const threadId = started.thread.id
      assert.equal(started.model, 'gemini-4-neon')
      assert.equal(started.reasoningEffort, 'high')
      assert.equal(
        started.thread.litchCapabilities.models.find((m: any) => m.id === 'gemini-4-neon')
          ?.displayName,
        'Gemini Neon',
      )

      // 模拟新进程模型目录请求失败：session/resume 未广告模型清单。
      await writeFile(controlFile, JSON.stringify({ mode: emptyMode }))
      s.server.runtime.retire('测试换进程')
      const beforeNotifs = s.desktop.notifications.length
      const failed = await runTurn(s, threadId, 'fixture-construct-error')
      assert.equal(failed.status, 'failed')
      const afterDrop = s.desktop.notifications
        .slice(beforeNotifs)
        .filter((n) => n.method === 'thread/settings/updated')
        .at(-1)
      assert.ok(afterDrop, `${emptyMode}: 目录变空时应广播 thread/settings/updated`)
      assert.deepEqual(
        afterDrop.params.threadSettings.thread.litchCapabilities.models,
        [],
        `${emptyMode}: 不可沿用过期的旧模型列表`,
      )
      await assert.rejects(
        s.desktop.call('thread/settings/update', { threadId, model: 'gemini-4-neon' }),
        (error: any) => error.code === -32602 && /没有模型 gemini-4-neon/.test(error.message),
        `${emptyMode}: 目录为空时不可放松校验`,
      )

      // 同一进程目录恢复后：
      // - omit 分支走显式 thread/settings/update 触发同进程重取并恢复；
      // - empty 分支直接发下一回合，由 attach 同进程原地重取并广播恢复后的名称。
      const pidBefore = s.server.runtime.current()?.child.pid
      const beforeRecoveryNotifs = s.desktop.notifications.length
      await writeFile(controlFile, JSON.stringify({ mode: 'ok' }))
      if (emptyMode === 'omit') {
        await s.desktop.call('thread/settings/update', {
          threadId,
          model: 'gemini-4-neon',
          effort: 'high',
        })
      }
      assert.equal((await runTurn(s, threadId, 'hello after recovery')).status, 'completed')
      assert.equal(s.server.runtime.current()?.child.pid, pidBefore, '同进程原地恢复不换进程')
      const recoveryNotif = s.desktop.notifications
        .slice(beforeRecoveryNotifs)
        .filter((n) => n.method === 'thread/settings/updated')
        .at(-1)
      assert.ok(recoveryNotif, `${emptyMode}: 目录恢复时应广播 thread/settings/updated`)
      assert.equal(recoveryNotif.params.threadSettings.model, 'gemini-4-neon')
      assert.equal(recoveryNotif.params.threadSettings.reasoningEffort, 'high')
      assert.equal(
        recoveryNotif.params.threadSettings.thread.litchCapabilities.models.find(
          (m: any) => m.id === 'gemini-4-neon',
        )?.displayName,
        'Gemini Neon',
      )
      const resumed = await s.desktop.call('thread/resume', { threadId })
      assert.equal(resumed.model, 'gemini-4-neon')
      assert.equal(resumed.reasoningEffort, 'high')
      assert.equal(
        resumed.thread.litchCapabilities.models.find((m: any) => m.id === 'gemini-4-neon')
          ?.displayName,
        'Gemini Neon',
      )
    } finally {
      await dispose(s)
    }
  }
})

test('agy 发 prompt 前首次接回目录为空时有限重探一次即恢复，跨账号不沿用旧列表', async () => {
  const s = await agyScene()
  const controlFile = join(s.root, 'transient-catalog.json')
  s.env.FAKE_ACP_RESUME_CATALOG_FILE = controlFile
  try {
    await writeFile(controlFile, JSON.stringify({ mode: 'ok' }))
    const started = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      model: 'gemini-4-neon',
      config: { model_reasoning_effort: 'high' },
    })
    const threadId = started.thread.id
    // 换新进程后仅首次 session/resume 缺模型，重试 1 次即恢复，prompt 只发一次即成功。
    await writeFile(controlFile, JSON.stringify({ mode: 'empty', remaining: 1 }))
    s.server.runtime.retire('测试发 prompt 前恢复')
    const ok = await runTurn(s, threadId, 'hello transient')
    assert.equal(ok.status, 'completed')
    const prompts = (await s.received()).filter((m) => m.method === 'session/prompt')
    assert.equal(prompts.length, 1)
    const resumed = await s.desktop.call('thread/resume', { threadId })
    assert.equal(resumed.model, 'gemini-4-neon')
    assert.equal(
      resumed.thread.litchCapabilities.models.find((m: any) => m.id === 'gemini-4-neon')
        ?.displayName,
      'Gemini Neon',
    )

    // 换账号后若新进程目录未广告模型，不沿用上一账号的可选列表。
    await writeFile(controlFile, JSON.stringify({ mode: 'no-config' }))
    s.server.accountChanged()
    const failed = await runTurn(s, threadId, 'fixture-construct-error')
    assert.equal(failed.status, 'failed')
    const afterAccount = await s.desktop.call('thread/resume', { threadId })
    assert.deepEqual(afterAccount.thread.litchCapabilities.models, [])
    await assert.rejects(
      s.desktop.call('thread/settings/update', { threadId, model: 'gemini-4-neon' }),
      (error: any) => error.code === -32602,
    )
  } finally {
    await dispose(s)
  }
})

test('非 agy 引擎保留增量目录语义；agy 收到整包 {} 不盲目清空既有目录', async () => {
  // 1. Projection.config_option_update 移除模型项：仅 agy 清空旧 legacy availableModels，非 agy 保留。
  for (const serverId of ['acp', 'agy'] as const) {
    const p = new Projection({
      id: `t-${serverId}`,
      cwd: '/tmp',
      name: null,
      preview: '',
      createdAt: 0,
      updatedAt: 0,
      forkedFromId: null,
      ephemeral: false,
    })
    p.server = serverId
    p.configOptions = [
      {
        id: 'model',
        category: 'model',
        type: 'select',
        currentValue: 'gemini-4-neon',
        options: [{ value: 'gemini-4-neon', name: 'Gemini Neon' }],
      },
    ]
    p.models = {
      currentModelId: 'gemini-4-neon-high',
      availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini Neon (High)' }],
    }
    p.update(
      {
        sessionUpdate: 'config_option_update',
        configOptions: [
          {
            id: 'mode',
            category: 'mode',
            type: 'select',
            currentValue: 'default',
            options: [{ value: 'default', name: 'Default' }],
          },
        ],
      },
      () => {},
    )
    assert.deepEqual(
      catalogModels(p).map((entry) => entry.value),
      serverId === 'agy' ? [] : ['gemini-4-neon-high'],
      `${serverId}: config_option_update 增量行为符合预期`,
    )
  }

  // 2. 非 agy ACP 引擎 session/resume 仅返回 modes 时保留原有模型与配置项。
  const other = await isolate({
    CHA_ACP_AGENT: 'acp',
    FAKE_ACP_CAPS: JSON.stringify(caps),
    FAKE_ACP_LEGACY_MODELS: '1',
  })
  const otherControl = join(other.root, 'other-resume.json')
  other.env.FAKE_ACP_RESUME_CATALOG_FILE = otherControl
  const otherServer = new AcpServer(other.home, other.env)
  const otherDesktop = client(otherServer)
  try {
    await otherDesktop.call('initialize', {
      clientInfo: { name: 'test', version: '0' },
      capabilities: { litchExtensions: ['threadCapabilities'] },
    })
    await writeFile(otherControl, JSON.stringify({ mode: 'ok' }))
    const started = await otherDesktop.call('thread/start', { cwd: other.cwd })
    assert.deepEqual(
      started.thread.litchCapabilities.models.map((m: any) => m.id),
      ['fake-small', 'fake-large'],
    )
    await writeFile(otherControl, JSON.stringify({ mode: 'modes-only' }))
    otherServer.runtime.retire('测试非 agy 只返 modes')
    assert.equal(
      (await runTurn({ desktop: otherDesktop }, started.thread.id, 'hello')).status,
      'completed',
    )
    const resumed = await otherDesktop.call('thread/resume', { threadId: started.thread.id })
    assert.deepEqual(
      resumed.thread.litchCapabilities.models.map((m: any) => m.id),
      ['fake-small', 'fake-large'],
      '非 agy 只返 modes 时必须保留原模型清单',
    )
  } finally {
    await dispose({ ...other, server: otherServer, desktop: otherDesktop })
  }

  // 3. agy 收到整包 {}（无任何目录字段）时不拍脑袋清空既有目录。
  const s = await agyScene()
  const controlFile = join(s.root, 'bare-resume.json')
  s.env.FAKE_ACP_RESUME_CATALOG_FILE = controlFile
  try {
    await writeFile(controlFile, JSON.stringify({ mode: 'ok' }))
    const started = await s.desktop.call('thread/start', {
      cwd: s.cwd,
      model: 'gemini-4-neon',
      config: { model_reasoning_effort: 'high' },
    })
    await writeFile(controlFile, JSON.stringify({ mode: 'bare' }))
    s.server.runtime.retire('测试 agy 整包 {}')
    assert.equal((await runTurn(s, started.thread.id, 'hello bare')).status, 'completed')
    const resumed = await s.desktop.call('thread/resume', { threadId: started.thread.id })
    assert.equal(resumed.model, 'gemini-4-neon')
    assert.equal(
      resumed.thread.litchCapabilities.models.find((m: any) => m.id === 'gemini-4-neon')
        ?.displayName,
      'Gemini Neon',
    )
  } finally {
    await dispose(s)
  }
})

test('agy updateSettings 排队等锁期间新回合启动后，不中途插发 session/resume', async () => {
  const s = await agyScene()
  const controlFile = join(s.root, 'race-resume.json')
  s.env.FAKE_ACP_RESUME_CATALOG_FILE = controlFile
  try {
    await writeFile(controlFile, JSON.stringify({ mode: 'ok' }))
    const started = await s.desktop.call('thread/start', { cwd: s.cwd })
    const threadId = started.thread.id
    await writeFile(controlFile, JSON.stringify({ mode: 'empty' }))
    s.server.runtime.retire('进入空目录')
    assert.equal((await runTurn(s, threadId, 'fixture-construct-error')).status, 'failed')
    const resumesBefore = (await s.received()).filter((m) => m.method === 'session/resume').length
    const live = s.server.live.get(threadId)
    assert.ok(live)
    const firstTurn = live.projection.turns[0]
    assert.ok(firstTurn)
    // 占住接回锁，让 updateSettings 排队；排到前回合已进入 running。
    let releaseLock = () => {}
    const gate = new Promise<void>((resolve) => {
      releaseLock = resolve
    })
    const held = (s.server as any).serialAttach(threadId, () => gate)
    const updating = s.server.updateSettings(live, { model: 'gemini-4-neon' })
    live.running = {
      turn: firstTurn,
      timing: {} as any,
      abort: new AbortController(),
      sent: true,
      stopped: false,
      done: Promise.resolve(),
      accepted: Promise.resolve(true),
      agent: s.server.runtime.current(),
      prompt: null,
      heard: false,
    }
    releaseLock()
    await held
    await assert.rejects(updating, (error: any) => error.code === -32602)
    live.running = null
    const resumesAfter = (await s.received()).filter((m) => m.method === 'session/resume').length
    assert.equal(resumesAfter, resumesBefore, '回合运行中不可中途发 session/resume')
  } finally {
    await dispose(s)
  }
})
