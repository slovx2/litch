import assert from 'node:assert/strict'
import test from 'node:test'
import { EXTENSION } from '../../protocol/src/device.mjs'
import {
  isToolSummarySpec,
  TOOL_SUMMARY_ZH_CN,
  toolSummarySpec,
  UI_LANGUAGE_FIELD,
} from '../../protocol/src/tool-summary-language.mjs'
import { RESTRICTED_SESSION_FIELD } from '../src/restricted-session.mjs'
import { FakeEngine, resultOf } from './fake-engine.mjs'
import { rig } from './helpers.mjs'
import { brief, ECHO_SPEC } from './tree-kit.mjs'

const DESKTOP_EXTENSIONS = [
  'harness',
  'deviceWorkspaces',
  'sessionTree',
  'clientTools',
  EXTENSION.manager,
  EXTENSION.uiLanguage,
]

const hasZhToolSummary = (tools: unknown): boolean =>
  Array.isArray(tools) &&
  tools.filter(isToolSummarySpec).length === 1 &&
  tools.some(
    (spec) =>
      isToolSummarySpec(spec) &&
      (spec as { instructions?: unknown }).instructions === TOOL_SUMMARY_ZH_CN,
  )

const hasNoToolSummary = (tools: unknown): boolean =>
  !Array.isArray(tools) || tools.every((spec) => !isToolSummarySpec(spec))

const rawSentTo = (engine: FakeEngine, method: string) =>
  engine.connections
    .flatMap((connection) => connection.raw)
    .map((line) => JSON.parse(line))
    .filter((frame) => frame.method === method)

test('默认与未知不注入；桌面握手记中文、手机不覆盖；桌面切英文后老中文接回保持原样、新英文无注入', async () => {
  const agy = new FakeEngine('agy')
  const claude = new FakeEngine('claude-code')
  const env = rig({ agy, 'claude-code': claude })
  try {
    // 1. 未连过桌面前（内存语言为 null）：默认不注入；未声明 uiLanguage 或未知语言、手搓 litch_tool_summary 均不生效
    const undeclared = env.connect()
    await undeclared.initialize(['harness', 'clientTools'], {
      [UI_LANGUAGE_FIELD]: 'zh-CN',
    })
    const forgedZh = toolSummarySpec('zh-CN')
    assert.ok(forgedZh)
    const { thread: beforeDesktop } = await undeclared.call('thread/start', {
      harness: 'agy',
      cwd: '/work/app',
      dynamicTools: [ECHO_SPEC, forgedZh],
      [UI_LANGUAGE_FIELD]: 'zh-CN',
    })
    assert.equal(hasNoToolSummary(agy.thread(beforeDesktop.id).dynamicTools), true)

    // 2. 桌面握手携带 zh-CN：设备内存记住 zh-CN，且剥离不透传给上游引擎
    const desktop = env.connect()
    await desktop.initialize(DESKTOP_EXTENSIONS, {
      [UI_LANGUAGE_FIELD]: 'zh-CN',
      litchClientTools: { namespaces: ['litch_echo'] },
    })
    const info = await desktop.call('runtime/info')
    assert.ok(info.device.extensions.includes(EXTENSION.uiLanguage))
    assert.ok(
      rawSentTo(agy, 'initialize').every(
        (frame) => !(UI_LANGUAGE_FIELD in (frame.params?.capabilities ?? {})),
      ),
      'initialize 中的 litchUiLanguage 绝不能透传给上游引擎',
    )

    // 手机端连接（不带 litchUiLanguage）不覆盖桌面已记中文，新开 agy 会话吃到桌面中文
    const mobile = env.connect()
    await mobile.initialize(DESKTOP_EXTENSIONS)
    const { thread: mobileZh } = await mobile.call('thread/start', {
      harness: 'agy',
      cwd: '/work/app',
    })
    assert.equal(hasZhToolSummary(agy.thread(mobileZh.id).dynamicTools), true)

    // 桌面新建中文 agy 会话（含未知语言字段不覆盖桌面中文）
    const { thread: oldZh } = await desktop.call('thread/start', {
      harness: 'agy',
      cwd: '/work/app',
      dynamicTools: [ECHO_SPEC],
      [UI_LANGUAGE_FIELD]: 'ja-JP',
    })
    assert.equal(hasZhToolSummary(agy.thread(oldZh.id).dynamicTools), true)

    // 3. 桌面切英文后开新对话：更新设备内存为 en，新英文会话无注入，且绝不透传 litchUiLanguage
    const { thread: newEn } = await desktop.call('thread/start', {
      harness: 'agy',
      cwd: '/work/app',
      dynamicTools: [ECHO_SPEC],
      [UI_LANGUAGE_FIELD]: 'en',
    })
    assert.equal(hasNoToolSummary(agy.thread(newEn.id).dynamicTools), true)
    assert.ok(
      rawSentTo(agy, 'thread/start').every((frame) => !(UI_LANGUAGE_FIELD in frame.params)),
      'thread/start 中的 litchUiLanguage 绝不能透传给上游引擎',
    )

    // 4. 关键回归：桌面已切英文后，接回旧中文会话并继续发消息仍保持原样（不被移除）
    await desktop.call('thread/resume', { threadId: oldZh.id })
    assert.equal(hasZhToolSummary(agy.thread(oldZh.id).dynamicTools), true)
    await desktop.call('turn/start', {
      threadId: oldZh.id,
      input: [{ type: 'text', text: '继续' }],
    })
    assert.equal(hasZhToolSummary(agy.thread(oldZh.id).dynamicTools), true)

    // 手机端在桌面切英文后新开 agy 会话：同样无注入
    const { thread: mobileEn } = await mobile.call('thread/start', {
      harness: 'agy',
      cwd: '/work/app',
    })
    assert.equal(hasNoToolSummary(agy.thread(mobileEn.id).dynamicTools), true)

    // 5. 受限会话与非 agy 引擎即使桌面切回中文也绝不注入
    const { thread: claudeZh } = await desktop.call('thread/start', {
      harness: 'claude-code',
      cwd: '/work/app',
      [UI_LANGUAGE_FIELD]: 'zh-CN',
    })
    assert.equal(hasNoToolSummary(claude.thread(claudeZh.id).dynamicTools), true)
    const { thread: restricted } = await desktop.call('thread/start', {
      harness: 'agy',
      cwd: '/work/app',
      [RESTRICTED_SESSION_FIELD]: {
        sessionMode: 'restricted',
        serviceId: 'svc-1',
        cwd: '/work/app',
      },
      [UI_LANGUAGE_FIELD]: 'zh-CN',
    })
    assert.equal(hasNoToolSummary(agy.thread(restricted.id).dynamicTools), true)
  } finally {
    await env.close()
  }
})

test('同路径经理新建、手动派工作线与开始任务卡随桌面语言生效；桌面切英文后新工作线不继承老父会话中文', async () => {
  const agy = new FakeEngine('agy')
  const env = rig({ agy })
  try {
    const desktop = env.connect()
    await desktop.initialize(DESKTOP_EXTENSIONS, {
      [UI_LANGUAGE_FIELD]: 'zh-CN',
      litchClientTools: { namespaces: ['litch_echo'] },
    })

    // 中文下新建 agy 经理：自动注入中文 toolSummary
    const created = await desktop.call('litch/manager/create', {
      name: '中文经理',
      harness: 'agy',
      cwd: env.stateDir,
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
      contact: { desktopNotification: true, unanswered: 'wait' },
      [UI_LANGUAGE_FIELD]: 'zh-CN',
    })
    const managerThreadId = String(created.manager.threadId)
    assert.equal(hasZhToolSummary(agy.thread(managerThreadId).dynamicTools), true)

    // 桌面切英文后，从老中文经理派新工作线：更新内存为 en，新工作线不继承老中文、无注入；老经理保持中文
    const enLine = await desktop.call('litch/session/start', {
      parentThreadId: managerThreadId,
      harness: 'agy',
      kind: 'fresh',
      cwd: env.stateDir,
      title: 'English line',
      prompt: 'check',
      wakeParent: false,
      [UI_LANGUAGE_FIELD]: 'en',
    })
    assert.equal(hasNoToolSummary(agy.thread(enLine.threadId).dynamicTools), true)
    assert.equal(hasZhToolSummary(agy.thread(managerThreadId).dynamicTools), true)

    // 桌面切回中文后，经任务卡（proposal）开始新工作线：更新内存为 zh-CN 并注入中文 toolSummary
    if (!agy.running(managerThreadId))
      await desktop.call('turn/start', {
        threadId: managerThreadId,
        input: [{ type: 'text', text: '提一个任务卡' }],
      })
    const proposedCall = await agy.callTool(managerThreadId, 'litch_sessions', 'start', {
      initiation: 'propose',
      title: '中文任务卡',
      harness: 'agy',
      newIssue: { title: '查日志' },
      ...brief('work'),
      worktree: false,
    })
    assert.ok(proposedCall)
    const proposed = resultOf(proposedCall.answer)
    const accepted = await desktop.call('litch/sessionProposal/accept', {
      proposalId: proposed.proposal_id,
      threadId: managerThreadId,
      [UI_LANGUAGE_FIELD]: 'zh-CN',
    })
    assert.equal(hasZhToolSummary(agy.thread(accepted.threadId).dynamicTools), true)
  } finally {
    await env.close()
  }
})
