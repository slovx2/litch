import assert from 'node:assert/strict'
import test from 'node:test'
import { PRESENTATION_SPEC } from '../../protocol/src/client-tools-presentation.mjs'
import { SESSION_TOOLS } from '../../protocol/src/client-tools-sessions.mjs'
import { EXTENSION } from '../../protocol/src/device.mjs'
import { RESUME_TOOLS_READ } from '../../protocol/src/resume-tools.mjs'
import {
  isToolSummarySpec,
  TOOL_SUMMARY_NAMESPACE,
  TOOL_SUMMARY_ZH_CN,
  toolSummaryLanguageFromTools,
  toolSummarySpec,
  UI_LANGUAGE_FIELD,
} from '../../protocol/src/tool-summary-language.mjs'
import { RESTRICTED_SESSION_FIELD } from '../src/restricted-session.mjs'
import { FakeEngine, resultOf } from './fake-engine.mjs'
import { rig } from './helpers.mjs'
import { brief, ECHO_SPEC, text } from './tree-kit.mjs'

const EXTENSIONS = [
  'harness',
  'deviceWorkspaces',
  'sessionTree',
  'clientTools',
  EXTENSION.manager,
  EXTENSION.uiLanguage,
]

function agyRig() {
  const agy = new FakeEngine('agy')
  const claude = new FakeEngine('claude-code')
  const legacyThreads = new Set<string>()
  const baseRead = agy.handlers[RESUME_TOOLS_READ]
  assert.ok(baseRead)
  agy.handlers[RESUME_TOOLS_READ] = (params, connection) => {
    const result = baseRead(params, connection) as Record<string, unknown>
    const overlay = !legacyThreads.has(String(params.threadId))
    return { ...result, overlay, restricted: !overlay }
  }
  agy.handlers['thread/queue/add'] = (params) => {
    agy.thread(params.threadId)
    return { queued: true }
  }
  const env = rig({ agy, 'claude-code': claude })
  return { ...env, agy, claude, legacyThreads }
}

const rawSentTo = (engine: FakeEngine, method: string) =>
  engine.connections
    .flatMap((connection) => connection.raw)
    .map((line) => JSON.parse(line))
    .filter((frame) => frame.method === method)

test('新会话与已有会话发送（含排队）：中文注入、英文清除、只读打开不覆盖、旧固化底座不报错、绝不透传语言字段', async () => {
  const env = agyRig()
  try {
    const zhClient = env.connect()
    await zhClient.initialize(EXTENSIONS, { litchClientTools: { namespaces: ['litch_echo'] } })
    const enClient = env.connect()
    await enClient.initialize(EXTENSIONS, { litchClientTools: { namespaces: ['litch_echo'] } })
    const oldClient = env.connect()
    await oldClient.initialize(['harness', 'clientTools'])

    const info = await zhClient.call('runtime/info')
    assert.ok(info.device.extensions.includes(EXTENSION.uiLanguage))

    // 1. 中文新建 agy 会话：注入精确 1 份，且不透传 litchUiLanguage 给引擎
    const { thread: zhThread } = await zhClient.call('thread/start', {
      harness: 'agy',
      cwd: '/work/app',
      dynamicTools: [ECHO_SPEC],
      [UI_LANGUAGE_FIELD]: 'zh-CN',
    })
    assert.equal(toolSummaryLanguageFromTools(env.agy.thread(zhThread.id).dynamicTools), 'zh-CN')
    assert.equal(
      (env.agy.thread(zhThread.id).dynamicTools as unknown[]).filter(isToolSummarySpec).length,
      1,
    )
    assert.ok(
      rawSentTo(env.agy, 'thread/start').every((frame) => !(UI_LANGUAGE_FIELD in frame.params)),
      'litchUiLanguage 绝不能透传给引擎',
    )

    // 2. 英文客户端只读打开/恢复该会话：不覆盖别人的中文设置
    await enClient.call('thread/resume', { threadId: zhThread.id })
    assert.equal(toolSummaryLanguageFromTools(env.agy.thread(zhThread.id).dynamicTools), 'zh-CN')

    // 3. 未声明 uiLanguage 的旧客户端、或传入未知语言：即使手搓 litch_tool_summary 也不透传
    const forgedZh = toolSummarySpec('zh-CN')
    assert.ok(forgedZh)
    const { thread: unverified } = await oldClient.call('thread/start', {
      harness: 'agy',
      cwd: '/work/app',
      dynamicTools: [forgedZh],
      [UI_LANGUAGE_FIELD]: 'zh-CN',
    })
    assert.equal(toolSummaryLanguageFromTools(env.agy.thread(unverified.id).dynamicTools), 'en')
    const { thread: unknownLang } = await zhClient.call('thread/start', {
      harness: 'agy',
      cwd: '/work/app',
      dynamicTools: [forgedZh],
      [UI_LANGUAGE_FIELD]: 'ja-JP',
    })
    assert.equal(toolSummaryLanguageFromTools(env.agy.thread(unknownLang.id).dynamicTools), 'en')

    // 4. 英文客户端实际发送下一轮：清除旧中文指令且保留其他工具；再次英文发送 0 次额外 thread/resume
    await enClient.call('turn/start', {
      threadId: zhThread.id,
      input: text('run check'),
      [UI_LANGUAGE_FIELD]: 'en',
    })
    assert.equal(toolSummaryLanguageFromTools(env.agy.thread(zhThread.id).dynamicTools), 'en')
    assert.ok(
      (env.agy.thread(zhThread.id).dynamicTools as { name?: string }[]).some(
        (spec) => spec.name === 'litch_echo',
      ),
    )
    assert.ok(
      rawSentTo(env.agy, 'turn/start').every((frame) => !(UI_LANGUAGE_FIELD in frame.params)),
    )
    env.agy.end(zhThread.id, 'completed', 'done')

    const resumesBeforeSame = rawSentTo(env.agy, 'thread/resume').length
    await enClient.call('turn/start', {
      threadId: zhThread.id,
      input: text('still english'),
      [UI_LANGUAGE_FIELD]: 'en',
    })
    assert.equal(
      rawSentTo(env.agy, 'thread/resume').length,
      resumesBeforeSame,
      '语言未变时不得多发 thread/resume',
    )

    // 5. 回合进行中经排队发送切回中文：排队消息会触发待生效更新，回合结束后自动写入中文且仅 1 份
    await zhClient.call('thread/queue/add', {
      threadId: zhThread.id,
      input: text('排队切中文'),
      [UI_LANGUAGE_FIELD]: 'zh-CN',
    })
    assert.ok(
      rawSentTo(env.agy, 'thread/queue/add').every((frame) => !(UI_LANGUAGE_FIELD in frame.params)),
    )
    env.agy.end(zhThread.id, 'completed', 'done')
    assert.equal(toolSummaryLanguageFromTools(env.agy.thread(zhThread.id).dynamicTools), 'zh-CN')
    assert.equal(
      (env.agy.thread(zhThread.id).dynamicTools as unknown[]).filter(isToolSummarySpec).length,
      1,
    )

    // 6. 存量固化底座（overlay: false）：切语言发送不报错、不打断
    const { thread: legacy } = await enClient.call('thread/start', {
      harness: 'agy',
      cwd: '/work/app',
      [UI_LANGUAGE_FIELD]: 'en',
    })
    env.legacyThreads.add(legacy.id)
    const legacyTurn = await zhClient.call('turn/start', {
      threadId: legacy.id,
      input: text('legacy ok'),
      [UI_LANGUAGE_FIELD]: 'zh-CN',
    })
    assert.ok(legacyTurn.turn.id)
    assert.equal(toolSummaryLanguageFromTools(env.agy.thread(legacy.id).dynamicTools), 'en')
  } finally {
    await env.close()
  }
})

test('非 agy 引擎零污染、受限会话硬边界、经理及工作线（含非 agy 经理派 agy 线）按规则生效', async () => {
  const env = agyRig()
  try {
    const client = env.connect()
    await client.initialize(EXTENSIONS, { litchClientTools: { namespaces: ['litch_echo'] } })

    // 1. Claude 新建与发送：不注入 litch_tool_summary，也不透传 litchUiLanguage
    const { thread: claudeThread } = await client.call('thread/start', {
      harness: 'claude-code',
      cwd: '/work/app',
      dynamicTools: [PRESENTATION_SPEC, SESSION_TOOLS],
      [UI_LANGUAGE_FIELD]: 'zh-CN',
    })
    assert.equal(
      toolSummaryLanguageFromTools(env.claude.thread(claudeThread.id).dynamicTools),
      'en',
    )
    await client.call('turn/start', {
      threadId: claudeThread.id,
      input: text('hi'),
      [UI_LANGUAGE_FIELD]: 'zh-CN',
    })
    assert.ok(
      rawSentTo(env.claude, 'thread/start').every((frame) => !(UI_LANGUAGE_FIELD in frame.params)),
    )
    assert.ok(
      rawSentTo(env.claude, 'turn/start').every((frame) => !(UI_LANGUAGE_FIELD in frame.params)),
    )

    // 2. 受限 agy 会话：即使客户端传 zh-CN，也不注入 litch_tool_summary
    const { thread: restricted } = await client.call('thread/start', {
      harness: 'agy',
      cwd: '/work/app',
      [RESTRICTED_SESSION_FIELD]: {
        sessionMode: 'restricted',
        serviceId: 'svc-1',
        cwd: '/work/app',
      },
      [UI_LANGUAGE_FIELD]: 'zh-CN',
    })
    assert.equal(toolSummaryLanguageFromTools(env.agy.thread(restricted.id).dynamicTools), 'en')

    // 3. 中文新建 agy 经理：经理带中文 toolSummary 且不影响重置过期状态；手动英文派 agy 子会话为英文
    const agyManager = await client.call('litch/manager/create', {
      name: 'AGY 经理',
      cwd: env.stateDir,
      harness: 'agy',
      model: null,
      effort: null,
      permission: ':workspace',
      scope: '',
      rules: '',
      firstTask: '',
      template: 'blank',
      dispatch: {
        harness: 'agy',
        model: null,
        effort: null,
        maxRunningLines: 2,
        worktree: false,
        merge: 'manager',
      },
      contact: { desktopNotification: false, unanswered: 'wait' },
      [UI_LANGUAGE_FIELD]: 'zh-CN',
    })
    assert.equal(
      toolSummaryLanguageFromTools(env.agy.thread(agyManager.threadId).dynamicTools),
      'zh-CN',
    )
    assert.equal(agyManager.manager.reset?.outdated, false)

    // 4. 中文新建 Claude 经理：Claude 经理自身不带，但自动派出的 agy 工作线继承中文，派出的 Claude 工作线不带
    const claudeManager = await client.call('litch/manager/create', {
      name: 'Claude 经理',
      cwd: env.stateDir,
      harness: 'claude-code',
      model: null,
      effort: null,
      permission: ':workspace',
      scope: '',
      rules: '',
      firstTask: '',
      template: 'blank',
      dispatch: {
        harness: 'agy',
        model: null,
        effort: null,
        maxRunningLines: 2,
        worktree: false,
        merge: 'manager',
      },
      contact: { desktopNotification: false, unanswered: 'wait' },
      [UI_LANGUAGE_FIELD]: 'zh-CN',
    })
    assert.equal(
      toolSummaryLanguageFromTools(env.claude.thread(claudeManager.threadId).dynamicTools),
      'en',
    )
    if (!env.claude.running(claudeManager.threadId))
      await client.call('turn/start', {
        threadId: claudeManager.threadId,
        input: text('派一条 agy 线'),
        [UI_LANGUAGE_FIELD]: 'zh-CN',
      })
    const spawned = await env.claude.callTool(claudeManager.threadId, 'litch_sessions', 'start', {
      initiation: 'user_asked',
      title: 'agy 线',
      harness: 'agy',
      worktree: false,
      newIssue: { title: '查日志' },
      ...brief('查一下日志'),
    })
    assert.ok(spawned)
    const spawnedId = resultOf(spawned.answer).thread_id as string
    assert.equal(toolSummaryLanguageFromTools(env.agy.thread(spawnedId).dynamicTools), 'zh-CN')
    const agySpec = (
      env.agy.thread(spawnedId).dynamicTools as { name?: string; instructions?: string }[]
    ).find((spec) => spec.name === TOOL_SUMMARY_NAMESPACE)
    assert.equal(agySpec?.instructions, TOOL_SUMMARY_ZH_CN)

    // 5. 用户手动以英文在中文经理下派 agy 工作线：以发起者英文为准（不注入）
    const manualEn = await client.call('litch/session/start', {
      parentThreadId: agyManager.threadId,
      harness: 'agy',
      kind: 'fresh',
      title: 'english line',
      prompt: 'do check',
      wakeParent: false,
      worktree: false,
      [UI_LANGUAGE_FIELD]: 'en',
    })
    assert.equal(toolSummaryLanguageFromTools(env.agy.thread(manualEn.threadId).dynamicTools), 'en')
  } finally {
    await env.close()
  }
})
