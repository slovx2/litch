import type { SuggestionView } from '../model-suggestions.mjs'
import { managerBoardIssueRefIds } from '../projection/manager-issue-v2-rows.mjs'
import { mockPosts, sampleReport } from './manager-posts.mjs'
import { MockIssueV2 } from './mock-manager-issue-v2.mjs'
import { MockManagerIssues } from './mock-manager-issues.mjs'
import {
  ISSUE_CHAT_SAMPLE,
  ISSUE_V2_SAMPLE_MANAGER,
  sampleIssueV2Chat,
} from './sample-issue-v2.mjs'
import { sampleManagerIssues } from './sample-manager-issues.mjs'

// 模拟经理：与真实通道同形的快照、增量和命令，答复按项校验版本。

import type { ManagerIssue } from '../../../protocol/src/manager-issues.mjs'
import { forwardedManagerQuestion } from '../../../protocol/src/manager-question.mjs'
import { formatSessionEvent } from '../../../protocol/src/session-tree.mjs'
import { ChannelError, type Commands } from '../channel/protocol.mjs'
import type { HostSink } from '../channel/server.mjs'
import type {
  ManagerBoardView,
  ManagerChangeView,
  ManagerDecisionView,
  ManagerFeaturesView,
  ManagerView,
} from '../model-manager.mjs'
import { phrase } from '../phrase.mjs'
import { managerMark } from '../projection/manager.mjs'
import { projectManagerChatMessageRef } from '../projection/manager-issue-v2.mjs'
import type { MockTasksHost } from './mock-tasks.mjs'
import {
  type ManagerSessionSummary,
  sampleManagerHistory,
  sampleManagerOpening,
  sampleManagers,
} from './sample-manager.mjs'
import { SERVICE_VERSIONS } from './sample-service.mjs'

const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T
/** 属于 litchManagerPosts 的命令 */
const POSTS_COMMANDS = new Set([
  'managers.reference.read',
  'managers.post.forward',
  'managers.post.question',
  'managers.report.read',
  'managers.question.ask',
  'managers.question.forward',
])

export interface MockManagerHost
  extends Pick<MockTasksHost, 'clock' | 'lang' | 'devices' | 'device' | 'spawn'> {
  summaries?(deviceId: string): readonly import('../model.mjs').SessionSummary[]
  suggestions?(deviceId: string, includeSettled?: boolean): readonly SuggestionView[]
  say(deviceId: string, threadId: string, prompt: string, answer: string): void
  add(deviceId: string, session: ManagerSessionSummary): void
  mark(deviceId: string, threadId: string, manager: ManagerView): void
  rebind?(deviceId: string, oldThreadId: string, newThreadId: string): void
  /** 是否宣告经理 issue；不给当作宣告 */
  issues?: boolean
  /** 是否宣告 issue 第二版（litchManagerIssueV2）；不给当作不宣告（宣告了 issue 时才算） */
  issuesV2?: boolean
  issueChat?: boolean
  /** 发出结束事件并开始收尾回合；回合停止时由宿主调用 turnEnded。 */
  ending(deviceId: string, threadId: string, prompt: string, answer: string): string
}

export function createMockManagers(host: MockManagerHost) {
  const issuesV2 = new MockIssueV2({
    clock: host.clock,
    lang: host.lang,
    board: (deviceId, managerId) =>
      state(deviceId).boards.find((board) => board.managerId === managerId) ?? null,
    issueChat: (deviceId) => features(deviceId).issueChat === true,
    itemIssue: (deviceId, managerId, id) => {
      const board = state(deviceId).boards.find((row) => row.managerId === managerId)
      if (!board) throw new ChannelError('notFound', 'Manager board not found')
      return (
        issues.command(
          key(deviceId, managerId),
          board,
          'managers.issue.read',
          { id },
          host.clock.now(),
        ) as { issue: ManagerIssue }
      ).issue
    },
    publish: (deviceId, managerId) => {
      for (const sink of boards.get(key(deviceId, managerId)) ?? [])
        sink.delta([{ op: 'managerBoard.set', view: copy(boardView(deviceId, managerId)) }])
    },
  })
  const issues = new MockManagerIssues({
    // 第二版设备上条目页的卡头带归属
    membership: (managerKey, id) => {
      const [deviceId, managerId] = JSON.parse(managerKey) as [string, string]
      return features(deviceId).issueV2 ? issuesV2.membership(deviceId, managerId, id) : null
    },
    seed: (key, specials) => {
      const [deviceId, managerId] = JSON.parse(key) as [string, string]
      const sample = sampleManagerIssues(managerId, specials, host.clock.now(), host.lang)
      if (features(deviceId).issueChat && managerId === ISSUE_CHAT_SAMPLE.managerId) {
        const seeded = issuesV2.chatSample(deviceId, managerId)
        for (const id of [
          ISSUE_CHAT_SAMPLE.foldedDiscussion,
          ISSUE_CHAT_SAMPLE.resolvedDiscussion,
        ]) {
          const issue = sample.find((row) => row.id === id) ?? specials.find((row) => row.id === id)
          if (!issue || !seeded) continue
          const comments = seeded.comments[id].map((c) => ({
            ...c,
            createdAt: c.createdAt * 1000,
            updatedAt: c.updatedAt * 1000,
          }))
          issue.discussion = { ...issue.discussion, comments }
          if (!sample.includes(issue)) sample.push(issue)
        }
      }
      return sample
    },
  })
  const states = new Map<string, ReturnType<typeof sampleManagers>>()
  const histories = new Map<string, ReturnType<typeof sampleManagerHistory>>()
  const lists = new Map<string, Set<HostSink>>()
  const boards = new Map<string, Set<HostSink>>()
  const endingTurns = new Map<string, string>()
  const resetRequests = new Map<
    string,
    {
      fingerprint: string
      operation: import('../../../protocol/src/manager.mjs').ManagerResetOperation
    }
  >()
  const liveLines = new Set<string>()
  let seq = 0
  const t = (zh: string, en: string) => (host.lang === 'zh-CN' ? zh : en)
  const available = (id: string) => {
    const device = host.device(id)
    return device?.mode !== 'full' ? false : device.stale ? null : true
  }
  /**
   * 设备服务比应用旧（远程升级那几出里的关键字把它变旧，mock-remote-upgrade.mts）就当成没宣告后加的经理能力，
   * 与真实设备里 0.28.1 及以前的服务一样：入口禁用、写明去设备详情升级，升级换上新版后恢复。
   */
  const features = (id: string): ManagerFeaturesView => {
    const version = host.device(id)?.service?.version
    const parts = (value: string) => value.split('.').map(Number)
    const [a = 0, b = 0, c = 0] = version ? parts(version) : []
    const [x = 0, y = 0, z = 0] = parts(SERVICE_VERSIONS.bundled)
    const old = version !== undefined && (a - x || b - y || c - z) < 0
    return {
      feedback: !old,
      posts: !old,
      ignore: !old,
      requestIgnore: !old,
      issues: !old && host.issues !== false,
      issueDiscussions: !old && host.issues !== false,
      issueWaiting: !old && host.issues !== false,
      // 第二版只在显式打开时宣告（不出现这个键与旧设备服务同形）
      ...(!old && host.issues !== false && host.issuesV2 === true ? { issueV2: true } : {}),
      ...(!old && host.issues !== false && host.issuesV2 === true && host.issueChat === true
        ? { issueChat: true }
        : {}),
      resetTarget: !old,
    }
  }
  const oldDevice = () =>
    new ChannelError(
      'unsupported',
      t(
        '设备服务版本较旧，不支持这个操作。请在设备详情里升级设备服务后再试。',
        'The device service is older than this app and does not support this action. Upgrade the device service in the device details, then try again.',
      ),
    )
  const state = (id: string) => {
    let value = states.get(id)
    if (!value) {
      value =
        available(id) === true
          ? sampleManagers(id, host.clock.now(), host.lang)
          : { managers: [], boards: [], sessions: [] }
      for (const board of value.boards) {
        if (board.managerId === 'm1') board.posts = [sampleReport(host.clock.now(), host.lang)]
        if (host.issues !== false && ['m1', 'm3'].includes(board.managerId)) {
          const at = host.clock.now()
          board.posts = [
            ...(board.posts ?? []),
            {
              id: 'S-preview-discussed',
              kind: 'suggestion',
              title: t('改进示例项目的错误提示', 'Improve error messages in the sample project'),
              body: t(
                '已有替代方案，保留讨论供后续参考。',
                'An alternative is available; keep this discussion for reference.',
              ),
              revision: 1,
              createdAt: at,
              updatedAt: at,
              fields: { status: 'dismissed' },
              proposalId: 'preview-discussed',
              discussion: { messages: [], light: false, summary: null, forwarded: 0 },
              versions: [],
            },
          ]
        }
        board.posts = mockPosts(board)
      }
      for (const manager of value.managers)
        manager.pendingReports =
          value.boards.find((b) => b.managerId === manager.id)?.posts?.filter((p) => p.unread)
            .length ?? 0
      states.set(id, value)
      if (features(id).issueV2) alignLines(id, value)
      for (const session of value.sessions) host.add(id, session)
      for (const manager of value.managers) {
        const board = value.boards.find((board) => board.managerId === manager.id)
        if (!board) continue
        const chat = features(id).issueChat ? issuesV2.chatSample(id, manager.id) : undefined
        const answered = board.decisions.find((decision) => decision.id === 'D-11')
        if (chat && answered) {
          for (const [decisionId, title] of [
            ['D-40', chat.titles.d40],
            ['D-41', chat.titles.d41],
          ] as const) {
            board.decisions.push({
              ...answered,
              id: decisionId,
              title,
              options: [
                {
                  id: 'a',
                  label: decisionId === 'D-41' ? t('保留', 'Keep') : t('原页面', 'Original page'),
                  description: '',
                },
                {
                  id: 'b',
                  label: decisionId === 'D-41' ? t('移除', 'Remove') : t('首页', 'Home page'),
                  description: '',
                },
              ],
              answer: {
                optionId: 'a',
                text: '',
                by: 'user',
                at: host.clock.now() - (decisionId === 'D-41' ? 41 : 43) * 60_000,
              },
              discussion: {
                light: false,
                summary: null,
                forwarded: 0,
                messages: chat.questions[decisionId].map((q) => ({
                  ...q,
                  at: q.at * 1000,
                  ...(q.answeredAt !== undefined ? { answeredAt: q.answeredAt * 1000 } : {}),
                  ...(q.messages ? { messages: q.messages.map(projectManagerChatMessageRef) } : {}),
                })),
              },
            })
          }
          board.posts = mockPosts(board)
        }
        const history = sampleManagerHistory(manager, board, host.lang)
        // 第二版示例：经理的回答里提到 X-n，对话里点编号拉起半屏卡
        if (features(id).issueV2 && id === 'local' && manager.id === ISSUE_V2_SAMPLE_MANAGER)
          for (const item of Object.values(history.items))
            if (item.kind === 'agentMessage')
              item.text = `${item.text}\n\n${sampleIssueV2Chat(host.lang)}`
        if (chat) {
          const opening = history.turns[0]
          const firstMessage = chat.history.turns[0]?.startedAt
          if (
            opening &&
            firstMessage != null &&
            (opening.startedAt ?? firstMessage) >= firstMessage
          )
            opening.startedAt = firstMessage - 60_000
          history.turns.push(...chat.history.turns)
          Object.assign(history.items, chat.history.items)
        }
        histories.set(key(id, manager.threadId), history)
      }
    }
    return value
  }
  /**
   * 第二版示例的工作线与看板对齐：详情里列的线就是工作线页上的线。看板已有的线取示例的标题和分支
   * （运行状态仍以会话为准），示例里有而看板没有的线补上会话和看板行。
   */
  const alignLines = (deviceId: string, value: ReturnType<typeof sampleManagers>) => {
    for (const board of value.boards) {
      const seeded = issuesV2.lines(deviceId, board.managerId)
      if (!seeded.length) continue
      const template = value.sessions.find(
        (one) => one.litchManager?.managerId === board.managerId && one.lineage,
      )
      for (const line of seeded) {
        const existing = board.lines.find((one) => one.threadId === line.threadId)
        const session = value.sessions.find((one) => one.id === line.threadId)
        if (existing) {
          existing.title = line.title
          existing.branch = line.branch
          existing.ahead = line.ahead
          existing.merged = line.merged
          line.status = existing.status
          line.running = existing.running
          if (session) {
            session.title = line.title
            if (session.lineage) session.lineage = { ...session.lineage, title: line.title }
          }
          continue
        }
        if (!template?.lineage) continue
        value.sessions.push({
          ...template,
          id: line.threadId,
          title: line.title,
          status: line.running ? 'running' : 'idle',
          unread: false,
          lineage: { ...template.lineage, title: line.title },
        })
        board.lines.push({
          threadId: line.threadId,
          parentThreadId: template.lineage.parentId,
          title: line.title,
          harness: template.harness,
          cwd: template.cwd,
          status: line.status,
          running: line.running,
          startedAt: null,
          elapsedSeconds: null,
          branch: line.branch,
          ahead: line.ahead,
          merged: line.merged,
          worktreeExists: null,
          report: null,
          unverified: [],
        })
      }
      const manager = value.managers.find((one) => one.id === board.managerId)
      if (manager) manager.runningLines = board.lines.filter((one) => one.running).length
    }
  }
  const key = (deviceId: string, managerId: string) => JSON.stringify([deviceId, managerId])
  const boardView = (deviceId: string, managerId: string) => {
    const board = state(deviceId).boards.find((b) => b.managerId === managerId) ?? null
    if (board) {
      // 新派出的工作线来自模拟会话树，不能只保留开场时预置的四条线。
      for (const summary of host.summaries?.(deviceId) ?? []) {
        const mark = managerMark(summary)
        if (mark?.managerId !== managerId || mark.role !== 'line' || !summary.lineage) continue
        const previous = board.lines.find((line) => line.threadId === summary.id)
        const lineKey = JSON.stringify([deviceId, summary.id])
        if (previous && !liveLines.has(lineKey)) continue
        const status =
          summary.status === 'running' || summary.status === 'waiting' ? summary.status : 'idle'
        if (previous) {
          previous.status = status
          previous.running = status !== 'idle'
          continue
        }
        liveLines.add(lineKey)
        board.lines.push({
          threadId: summary.id,
          parentThreadId: summary.lineage.parentId,
          title: typeof summary.title === 'string' ? summary.title : summary.id,
          harness: summary.harness,
          cwd: summary.cwd,
          status:
            summary.status === 'running' || summary.status === 'waiting' ? summary.status : 'idle',
          running: summary.status === 'running' || summary.status === 'waiting',
          startedAt: null,
          elapsedSeconds: null,
          branch: summary.worktree?.branch ?? null,
          ahead: null,
          merged: null,
          worktreeExists: null,
          report: null,
          unverified: [],
        })
      }
      board.posts = mockPosts(
        board,
        host.suggestions?.(deviceId, true).filter((s) => s.managerId === managerId) ?? [],
      )
    }
    // 第二版设备上工作线带归属（与 issue 详情里列的线同源）
    if (board && features(deviceId).issueV2)
      for (const line of board.lines)
        Object.assign(line, issuesV2.lineMembership(deviceId, managerId, line.threadId))
    if (board) issues.sync(key(deviceId, managerId), board)
    const view = {
      deviceId,
      managerId,
      available: available(deviceId),
      board,
      features: features(deviceId),
      issues: issues.view(key(deviceId, managerId)),
    }
    // 第二版：条目页、工作线页上出现的 issue 交给真缓存补读组头要的列表头（与核心同一条路）
    if (board && features(deviceId).issueV2)
      issuesV2.refs(deviceId, managerId, managerBoardIssueRefIds(view))
    const v2 = issuesV2.view(deviceId, managerId)
    return { ...view, ...(v2 ? { issuesV2: v2 } : {}) }
  }
  const publish = (deviceId: string, manager: ManagerView, board: ManagerBoardView) => {
    manager.pendingDecisions = board.decisions.filter((d) => d.status === 'open').length
    manager.pendingRequests = (board.requests ?? []).filter((r) => r.status === 'open').length
    boardView(deviceId, manager.id)
    manager.pendingReports = board.posts?.filter((p) => p.unread).length ?? 0
    manager.pendingSuggestions =
      host.suggestions?.(deviceId).filter((s) => s.managerId === manager.id).length ?? 0
    manager.latestActivity = board.activities[0] ?? null
    manager.updatedAt = host.clock.now()
    // 作答、忽略、建议开始：需要你变了，相关 issue 的状态跟着推导
    if (features(deviceId).issueV2) issuesV2.boardChanged(deviceId, manager.id)
    host.mark(deviceId, manager.threadId, manager)
    for (const sink of lists.get(deviceId) ?? [])
      sink.delta([{ op: 'manager.upsert', manager: copy(manager) }])
    for (const sink of boards.get(key(deviceId, manager.id)) ?? [])
      sink.delta([{ op: 'managerBoard.set', view: copy(boardView(deviceId, manager.id)) }])
  }
  const activity = (board: ManagerBoardView, text: string) =>
    board.activities.unshift({
      id: `mock-activity-${++seq}`,
      kind: 'manager',
      source: { kind: 'user' },
      at: host.clock.now(),
      text,
      objectId: null,
      threadId: null,
      changeId: null,
    })
  /**
   * 决策状态变化记一条变更（新的在前，同设备）：客户端靠它判断本地草稿能不能随重开恢复。
   * 只记状态、关闭记录和版本，模拟核心不需要完整前后值。
   */
  const statusChange = (
    board: ManagerBoardView,
    decision: ManagerDecisionView,
    apply: () => void,
    by: ManagerChangeView['by'],
    why: string,
  ) => {
    const pick = () => ({
      status: decision.status,
      closed: decision.closed,
      answer: decision.answer,
      revision: decision.revision,
    })
    const before = pick()
    apply()
    const after = pick()
    board.changes.unshift({
      id: `mock-change-${++seq}`,
      objectId: decision.id,
      by,
      at: host.clock.now(),
      fields: Object.keys(after).filter(
        (key) =>
          JSON.stringify(before[key as keyof typeof before]) !==
          JSON.stringify(after[key as keyof typeof after]),
      ),
      before,
      after,
      why,
    })
  }
  const run = async (name: string, params: unknown): Promise<unknown> => {
    const { deviceId } = params as { deviceId: string }
    const device = host.device(deviceId)
    if (!device) throw new ChannelError('notFound', t('设备不存在', 'Device not found'))
    if (device.stale) throw new ChannelError('offline', t('设备未连接', 'Device is offline'))
    if (!available(deviceId))
      throw new ChannelError(
        'unsupported',
        t('此设备不支持经理', 'This device does not support managers'),
      )
    // 与核心一致：没宣告的能力不发请求；只有决策答复的 feedback 照常（核心改走 answers/submit）
    const has = features(deviceId)
    if (
      !has.issueChat &&
      (name === 'managers.issue.discussion' || name === 'managers.chat.original')
    )
      throw oldDevice()
    const given = params as { questions?: unknown[]; requests?: unknown[] }
    if (
      (!has.posts && POSTS_COMMANDS.has(name)) ||
      (!has.ignore && name === 'managers.decision.ignore') ||
      (!has.feedback &&
        name === 'managers.feedback.submit' &&
        (given.questions?.length || given.requests?.length))
    )
      throw oldDevice()
    if (has.issueV2) {
      const handled = issuesV2.command(name, params)
      if (handled) return handled
    } else if (name.startsWith('managers.issues.') && name !== 'managers.issues.list')
      throw oldDevice()
    else if (
      ['capture', 'close', 'reopen', 'merge', 'move', 'relate', 'watch', 'timeline'].some(
        (one) => name === `managers.issue.${one}`,
      )
    )
      throw oldDevice()
    const data = state(deviceId)
    if (name === 'managers.create') {
      const { manager: draft } = params as Commands['managers.create']['params']
      if (!Number.isInteger(draft.dispatch.maxRunningLines) || draft.dispatch.maxRunningLines < 1)
        throw new ChannelError(
          'invalid',
          t('并行线数必须为正整数', 'The concurrent line limit must be a positive integer'),
        )
      const id = `manager-${++seq}`
      const threadId = host.spawn(deviceId, {
        harness: draft.harness,
        cwd: draft.cwd,
        workspaceId: null,
        title: draft.name || draft.scope,
        ...(draft.permission ? { permission: draft.permission } : {}),
      })
      const { firstTask, ...settings } = copy(draft)
      const manager: ManagerView = {
        ...settings,
        id,
        deviceId,
        threadId,
        status: 'active',
        pendingDecisions: 0,
        runningLines: 0,
        latestActivity: null,
        createdAt: host.clock.now(),
        updatedAt: host.clock.now(),
        endedAt: null,
      }
      const board: ManagerBoardView = {
        deviceId,
        managerId: id,
        situation: null,
        decisions: [],
        items: [],
        lines: [],
        activities: [],
        changes: [],
      }
      data.managers.push(manager)
      data.boards.push(board)
      host.say(
        deviceId,
        threadId,
        firstTask.trim() ? firstTask : sampleManagerOpening(manager, host.lang),
        t(
          '已建立看板，先整理计划，等待开始。',
          'The board is ready. I will organize the plan and wait to start.',
        ),
      )
      activity(board, t('经理已建立', 'Manager created'))
      publish(deviceId, manager, board)
      return { manager: copy(manager), threadId }
    }
    const { managerId } = params as { managerId: string }
    const manager = data.managers.find((m) => m.id === managerId)
    const board = data.boards.find((b) => b.managerId === managerId)
    if (!manager || !board) throw new ChannelError('notFound', t('经理不存在', 'Manager not found'))
    if (name === 'managers.reset.preview') {
      if (!has.resetTarget) throw oldDevice()
      const { target: requested } = params as Commands['managers.reset.preview']['params']
      const source = {
        harness: manager.harness,
        model: manager.model ?? (manager.harness === 'codex' ? 'gpt-6.1' : 'claude-sonnet-4-6'),
        effort: manager.effort ?? 'medium',
        permission: manager.permission ?? ':workspace',
      }
      const target = requested ?? { ...source }
      const candidates = ['claude-code', 'codex', 'pi', 'opencode', 'dsh', 'acp'].map((harness) => {
        const enabled = ['claude-code', 'codex'].includes(harness)
        const id =
          harness === 'codex'
            ? 'gpt-6.1'
            : harness === 'claude-code'
              ? 'claude-sonnet-4-6'
              : 'default'
        return {
          harness,
          enabled,
          reasons: enabled
            ? []
            : [
                {
                  code: 'notValidated',
                  message: 'This harness has not passed manager handover acceptance.',
                },
              ],
          defaultModel: id,
          permissions: [':read-only', ':workspace', ':danger-full-access'],
          models: [{ id, name: id, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' }],
        }
      })
      const candidate = candidates.find((one) => one.harness === target.harness)
      const resolved = {
        ...target,
        model: target.model ?? candidate?.defaultModel ?? null,
        effort: target.effort ?? 'medium',
      }
      const reasons = candidate?.reasons.slice() ?? [
        { code: 'unavailableHarness', message: 'Harness unavailable.' },
      ]
      if (target.permission !== source.permission)
        reasons.push({ code: 'permissionMismatch', message: 'The manager permission is fixed.' })
      const dispatch = target.dispatch ?? manager.dispatch
      const effective = (
        harness: string,
        model: string | null,
        effort: string | null,
        defaults: typeof dispatch,
      ) => ({
        harness: defaults.harness ?? harness,
        model: defaults.model ?? (!defaults.harness || defaults.harness === harness ? model : null),
        effort:
          defaults.effort ?? (!defaults.harness || defaults.harness === harness ? effort : null),
      })
      const before = effective(source.harness, source.model, source.effort, manager.dispatch)
      const after = effective(resolved.harness, resolved.model, resolved.effort, dispatch)
      return {
        managerId,
        cwd: manager.cwd,
        source,
        target: resolved,
        candidates,
        reasons,
        canSubmit: !reasons.length,
        expectedThreadId: manager.threadId,
        expectedSettingsHash: JSON.stringify({
          threadId: manager.threadId,
          source,
          target: resolved,
          dispatch,
        }),
        mode:
          source.harness === resolved.harness &&
          source.model === resolved.model &&
          source.effort === resolved.effort &&
          source.harness === 'claude-code'
            ? 'refresh'
            : 'replace',
        capabilityChanges:
          source.harness === resolved.harness
            ? []
            : [
                {
                  capability: 'nativeBackground',
                  before: source.harness === 'claude-code',
                  after: resolved.harness === 'claude-code',
                },
              ],
        dispatchChanges: (['harness', 'model', 'effort'] as const).flatMap((field) =>
          before[field] === after[field]
            ? []
            : [{ field, before: before[field], after: after[field] }],
        ),
      } satisfies import('../../../protocol/src/manager.mjs').ManagerResetPreview
    }
    if (name.startsWith('managers.issue.') || name === 'managers.issues.list') {
      if (!has.issues) throw oldDevice()
      boardView(deviceId, managerId)
      const result = issues.command(
        key(deviceId, managerId),
        board,
        name,
        params as Record<string, unknown>,
        host.clock.now(),
      )
      if (name === 'managers.issue.comment' && has.issueChat) {
        const { id } = params as Commands['managers.issue.comment']['params']
        if (/^[DRPS]-/.test(id))
          issuesV2.itemDiscussionChanged(
            deviceId,
            managerId,
            id as import('../../../protocol/src/manager-posts.mjs').ManagerPostId,
          )
      }
      publish(deviceId, manager, board)
      // 模拟经理：跟进开着时过一会儿回一条（暂停时不回），回复标成未读
      if (name === 'managers.issue.comment' && manager.status === 'active')
        host.clock.setTimer(() => {
          const id = (params as { id: string }).id
          const body = t(
            '收到。我先看一下现状，有结论再回复。',
            'Got it. I will look into it and reply when I have something.',
          )
          if (issues.reply(key(deviceId, managerId), id, body, host.clock.now()))
            publish(deviceId, manager, board)
        }, 2500)
      return result
    }
    if (manager.status !== 'active')
      throw new ChannelError(
        'rejected',
        manager.status === 'ending'
          ? t('经理正在收尾，看板只读', 'The manager is wrapping up; the board is read-only')
          : t('经理已结束，看板只读', 'The manager has ended; the board is read-only'),
      )
    boardView(deviceId, managerId)
    if (name === 'managers.references.resolve') {
      const { ids } = params as Commands['managers.references.resolve']['params']
      if (has.issues) {
        return {
          ids: ids.filter((id) => {
            if (id.startsWith('I-')) return board.items.some((item) => item.id === id)
            // 第二版的 X-n 在 issue 库里（对话里点编号拉起半屏卡）
            if (has.issueV2 && id.startsWith('X-')) return issuesV2.has(deviceId, managerId, id)
            try {
              issues.command(
                key(deviceId, managerId),
                board,
                'managers.issue.read',
                { id },
                host.clock.now(),
              )
              return true
            } catch {
              return false
            }
          }),
        }
      }
      const known = new Set(
        [...board.decisions, ...board.items, ...(board.requests ?? []), ...(board.posts ?? [])].map(
          (object) => object.id as string,
        ),
      )
      return { ids: ids.filter((id) => known.has(id)) }
    }
    if (name === 'managers.reference.read')
      return {
        text: 'commit a9a85c1\n\n    Manager console update\n\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-Litch\n+Litch Console',
      }
    if (
      name === 'managers.post.forward' ||
      name === 'managers.report.read' ||
      name === 'managers.post.question'
    ) {
      const given = params as Commands['managers.post.question']['params']
      const post = board.posts?.find((p) => p.id === given.id)
      if (!post || (name !== 'managers.post.forward' && post.revision !== given.revision))
        throw new ChannelError('invalid', 'The post changed; review it again.')
      if (name === 'managers.post.forward') {
        post.discussion.forwarded = post.discussion.messages.length
        host.say(
          deviceId,
          manager.threadId,
          forwardedManagerQuestion(post.id, post.title, post.discussion),
          t('已收到追问记录。', 'Received the discussion.'),
        )
        publish(deviceId, manager, board)
        return { queued: true }
      }
      if (name === 'managers.report.read') {
        if (post.kind !== 'report') throw new ChannelError('invalid', 'Expected a report.')
        post.unread = false
      } else {
        if (!given.question?.trim()) throw new ChannelError('invalid', 'Question required.')
        // 让验收在回复到达前写下一份草稿，覆盖编辑中收到原帖修订和讨论记录的情况。
        if (given.question === '请稍后更新这项决策（验收）') {
          host.clock.setTimer(() => {
            const decision = board.decisions.find((entry) => entry.id === post.id)
            if (!decision) return
            decision.revision += 1
            decision.background += `\n\n异步补充背景 v${decision.revision}`
            decision.updatedAt = host.clock.now()
            post.discussion.messages.push({
              id: `post-question-${++seq}`,
              question: '',
              answer: '经理已更新决策，正在编辑的草稿应保留。',
              mode: 'manager',
              at: host.clock.now(),
              answeredAt: host.clock.now(),
              status: 'completed',
              refreshed: false,
            })
            publish(deviceId, manager, board)
          }, 1200)
        }
        post.discussion.messages.push({
          id: `post-question-${++seq}`,
          question: given.question,
          answer: t(
            '已核对这条内容。可以继续追问具体范围。',
            'I checked this post. You can ask about its specific scope.',
          ),
          mode: given.mode,
          at: host.clock.now(),
          answeredAt: host.clock.now(),
          status: 'completed',
          refreshed: false,
        })
        if (post.kind === 'decision') {
          const d = board.decisions.find((d) => d.id === post.id)
          if (d) {
            d.discussion = post.discussion
            // 隐藏窗口验收：临时追问更新决策，完整走看板增量和客户端草稿处理。
            if (given.mode === 'temporary' && given.question === '请更新这项决策的背景（验收）') {
              const before = copy(d) as unknown as Record<string, unknown>
              d.revision += 1
              d.background += `\n\n补充背景 v${d.revision}`
              d.updatedAt = host.clock.now()
              board.changes.unshift({
                id: `mock-change-${++seq}`,
                objectId: d.id,
                by: 'manager',
                at: host.clock.now(),
                fields: ['background', 'revision'],
                before,
                after: copy(d) as unknown as Record<string, unknown>,
                why: '追问后补充背景',
              })
            }
          }
        }
        if (given.mode === 'manager')
          host.say(
            deviceId,
            manager.threadId,
            formatSessionEvent({
              kind: 'manager-answers',
              notes: [],
              manager: {
                managerId,
                answers: [],
                postQuestions: [
                  {
                    id: post.id,
                    revision: post.revision,
                    title: post.title,
                    question: given.question,
                  },
                ],
                text: '',
              },
            }),
            t('已在帖子中回复。', 'Replied on the post.'),
          )
      }
      publish(deviceId, manager, board)
      return { post: copy(post) }
    }
    let result: unknown
    if (name === 'managers.update') {
      const { patch } = params as Commands['managers.update']['params']
      if (
        patch.dispatch &&
        (!Number.isInteger(patch.dispatch.maxRunningLines) || patch.dispatch.maxRunningLines < 1)
      )
        throw new ChannelError(
          'invalid',
          t('并行线数必须为正整数', 'The concurrent line limit must be a positive integer'),
        )
      const rulesChanged =
        (patch.scope !== undefined && patch.scope !== manager.scope) ||
        (patch.rules !== undefined && patch.rules !== manager.rules)
      Object.assign(manager, copy(patch))
      if (rulesChanged) {
        host.say(
          deviceId,
          manager.threadId,
          formatSessionEvent({
            kind: 'manager-rules',
            notes: [],
            manager: {
              managerId,
              text: [manager.scope, manager.rules].filter(Boolean).join('\n\n'),
            },
          }),
          t(
            '已更新经理设定，将按新设定安排工作。',
            'Manager settings updated; future work will follow the new instructions.',
          ),
        )
      }
      result = { manager }
    } else if (name === 'managers.reset.cancel') {
      if (manager.reset?.phase === 'waiting' || manager.reset?.phase === 'summaryFailed') {
        manager.reset.phase = 'idle'
        delete manager.reset.error
      } else if (['summarizing', 'applying'].includes(manager.reset?.phase ?? ''))
        throw new ChannelError('busy', 'Manager reset is applying', phrase('manager.resetApplying'))
      result = { manager }
    } else if (name === 'managers.reset.retryHandover') {
      if (!manager.reset?.operation?.committed || manager.reset.operation.handover !== 'failed')
        throw new ChannelError('invalid', 'There is no failed handover to retry.')
      manager.reset = {
        ...manager.reset,
        phase: 'ready',
        operation: { ...manager.reset.operation, handover: 'accepted' },
      }
      delete manager.reset.error
      result = { manager }
    } else if (name === 'managers.reset.dismissHandover') {
      if (manager.reset?.operation?.committed && manager.reset.operation.handover === 'failed') {
        manager.reset = {
          ...manager.reset,
          phase: 'ready',
          operation: { ...manager.reset.operation, handover: 'accepted' },
        }
        delete manager.reset.error
      }
      result = { manager }
    } else if (name === 'managers.reset') {
      const input = params as Commands['managers.reset']['params']
      const requestKey = JSON.stringify([deviceId, managerId, input.requestId])
      const fingerprint = JSON.stringify({
        target: input.target,
        expectedThreadId: input.expectedThreadId,
        expectedSettingsHash: input.expectedSettingsHash,
      })
      const previous = resetRequests.get(requestKey)
      if (input.target && previous) {
        if (previous.fingerprint !== fingerprint)
          throw new ChannelError(
            'invalid',
            'This requestId was already used with another reset plan.',
          )
        return { manager: copy(manager), operation: copy(previous.operation) }
      }
      let operation: import('../../../protocol/src/manager.mjs').ManagerResetOperation | undefined
      let mode = manager.harness === 'claude-code' ? ('refresh' as const) : ('replace' as const)
      if (input.target) {
        const preview = (await run('managers.reset.preview', {
          deviceId,
          managerId,
          target: input.target,
        })) as import('../../../protocol/src/manager.mjs').ManagerResetPreview
        if (
          !preview.canSubmit ||
          input.expectedThreadId !== preview.expectedThreadId ||
          input.expectedSettingsHash !== preview.expectedSettingsHash ||
          !input.requestId
        )
          throw new ChannelError('invalid', 'Manager reset preview changed; preview again.')
        mode = preview.mode
        const oldId = manager.threadId
        if (mode === 'replace') {
          manager.historyThreadIds = [...(manager.historyThreadIds ?? []), oldId]
          manager.threadId = host.spawn(deviceId, {
            harness: preview.target.harness,
            cwd: manager.cwd,
            workspaceId: null,
            title: manager.name,
            permission: preview.target.permission,
          })
          for (const line of board.lines)
            if (line.parentThreadId === oldId) line.parentThreadId = manager.threadId
          host.rebind?.(deviceId, oldId, manager.threadId)
        }
        operation = {
          requestId: input.requestId,
          source: { ...preview.source, threadId: oldId },
          target: preview.target,
          expectedSettingsHash: preview.expectedSettingsHash,
          candidateThreadId: manager.threadId,
          committed: true,
          handover: 'accepted',
        }
        resetRequests.set(requestKey, { fingerprint, operation: copy(operation) })
        if (resetRequests.size > 32)
          resetRequests.delete(resetRequests.keys().next().value as string)
        Object.assign(manager, preview.target)
        host.mark(deviceId, manager.threadId, manager)
      }
      manager.reset = {
        mode,
        current: 'mock-current',
        applied: 'mock-current',
        outdated: false,
        phase: 'ready',
        ...(operation ? { operation } : {}),
      }
      result = { manager, ...(operation ? { operation } : {}) }
    } else if (name === 'managers.end') {
      manager.status = 'ending'
      activity(board, t('经理正在收尾', 'Manager is wrapping up'))
      const turnId = host.ending(
        deviceId,
        manager.threadId,
        formatSessionEvent({
          kind: 'manager-end',
          notes: [],
          manager: {
            managerId,
            text: t(
              '请整理总结，保留未完成事项。',
              'Summarize the work and preserve unfinished items.',
            ),
          },
        }),
        t(
          '本轮工作已结束，已整理工作结果，未完成事项和决策保留在看板上。',
          'This round has ended. The results are summarized, and unfinished items and decisions remain on the board.',
        ),
      )
      endingTurns.set(key(deviceId, manager.threadId), turnId)
      result = { manager }
    } else if (name === 'managers.question.ask' || name === 'managers.question.forward') {
      const { decisionId } = params as Commands['managers.question.forward']['params']
      const decision = board.decisions.find((entry) => entry.id === decisionId)
      if (!decision) throw new ChannelError('notFound', t('决策不存在', 'Decision not found'))
      const discussion = (decision.discussion ??= {
        messages: [],
        light: false,
        summary: null,
        forwarded: 0,
      })
      if (name === 'managers.question.ask') {
        const { question, revision } = params as Commands['managers.question.ask']['params']
        if (revision !== decision.revision || !question.trim())
          throw new ChannelError(
            'invalid',
            t('决策已变化或问题为空', 'Decision changed or question is empty'),
          )
        discussion.messages.push({
          id: `question-${discussion.messages.length + 1}`,
          question,
          answer: t(
            `这项决策的背景是：${decision.background}\n${discussion.messages.length ? '根据前一轮追问，' : ''}建议结合依据确认影响范围；不确定的部分可以转给经理核实。`,
            `The context is: ${decision.background}\n${discussion.messages.length ? 'Following up on your previous question, ' : ''}review the evidence to confirm the scope. Forward any uncertainty to the manager.`,
          ),
          status: 'completed',
          refreshed: false,
          at: host.clock.now(),
        })
        result = {}
      } else {
        const queued = discussion.messages.length > discussion.forwarded
        if (queued) {
          host.say(
            deviceId,
            manager.threadId,
            forwardedManagerQuestion(decisionId, decision.title, discussion),
            t(
              '已收到背景问答，将进一步核实。',
              'I received the background questions and will check further.',
            ),
          )
          discussion.forwarded = discussion.messages.length
        }
        result = { queued }
      }
    } else if (name === 'managers.decision.reopen') {
      const { decisionId } = params as Commands['managers.decision.reopen']['params']
      const decision = board.decisions.find((d) => d.id === decisionId)
      if (!decision) throw new ChannelError('notFound', t('决策不存在', 'Decision not found'))
      if (
        decision.status !== 'expired' &&
        decision.status !== 'withdrawn' &&
        decision.status !== 'ignored'
      )
        throw new ChannelError(
          'rejected',
          t('只能重开已关闭的决策', 'Only closed decisions can be reopened'),
        )
      // 真设备重开时清掉 closed，客户端从变更记录里找回；模拟核心直接留下。
      // 撤销自己的忽略不留“上次关闭”（同投影：ignored→open 不给 previousClosed）
      decision.previousClosed = decision.status === 'ignored' ? null : decision.closed
      decision.reopened = null
      statusChange(
        board,
        decision,
        () => {
          decision.status = 'open'
          decision.closed = null
          decision.revision++
        },
        'user',
        'Decision reopened',
      )
      decision.updatedAt = host.clock.now()
      activity(board, t(`你重开了 ${decisionId}`, `You reopened ${decisionId}`))
      result = { decision }
    } else if (name === 'managers.decision.ignore') {
      const { decisionId, revision, reason } =
        params as Commands['managers.decision.ignore']['params']
      const decision = board.decisions.find((d) => d.id === decisionId)
      if (!decision) throw new ChannelError('notFound', t('决策不存在', 'Decision not found'))
      if (decision.status !== 'open' || decision.revision !== revision)
        throw new ChannelError(
          'rejected',
          t('决策已变化，请刷新后再试', 'The decision changed; refresh and try again'),
        )
      statusChange(
        board,
        decision,
        () => {
          decision.status = 'ignored'
          decision.closed = { reason: reason?.trim() ?? '', by: 'user', at: host.clock.now() }
          decision.revision++
        },
        'user',
        'Decision ignored',
      )
      decision.previousClosed = null
      decision.reopened = null
      decision.updatedAt = host.clock.now()
      activity(board, t(`你忽略了 ${decisionId}`, `You ignored ${decisionId}`))
      result = { decision }
    } else {
      const {
        answers,
        questions = [],
        requests = [],
      } = params as Commands['managers.feedback.submit']['params']
      const submitted: Commands['managers.feedback.submit']['result'] = {
        accepted: [],
        rejected: [],
        acceptedQuestions: [],
        rejectedQuestions: [],
        acceptedRequests: [],
        rejectedRequests: [],
        delivery: 'none',
      }
      for (const entry of requests) {
        const request = board.requests?.find((one) => one.id === entry.requestId)
        if (
          !request ||
          request.revision !== entry.revision ||
          request.status === 'cancelled' ||
          (!entry.delivered && !entry.ignored && !entry.text.trim()) ||
          (entry.ignored === true && entry.delivered) ||
          (entry.ignored !== undefined && typeof entry.ignored !== 'boolean')
        ) {
          submitted.rejectedRequests.push({
            requestId: entry.requestId,
            code:
              request?.status === 'cancelled'
                ? 'requestCancelled'
                : request
                  ? 'requestConflict'
                  : 'unknownRequest',
            message: t('请核对最新请求', 'Review the current request'),
            request: request ? copy(request) : null,
          })
          continue
        }
        request.response = {
          delivered: entry.delivered,
          text: entry.text,
          at: host.clock.now(),
          ...(entry.ignored ? { ignored: true } : {}),
        }
        request.status = entry.delivered ? 'delivered' : 'replied'
        request.revision++
        request.updatedAt = host.clock.now()
        submitted.acceptedRequests.push(request)
      }
      for (const question of questions) {
        const decision = board.decisions.find((one) => one.id === question.decisionId)
        if (
          !decision ||
          decision.revision !== question.revision ||
          !question.question.trim() ||
          questions.filter((one) => one.decisionId === question.decisionId).length !== 1
        ) {
          submitted.rejectedQuestions.push({
            decisionId: question.decisionId,
            code: decision ? 'decisionConflict' : 'unknownDecision',
            message: t('决策已变化，请核对后重交', 'Review the changed decision and resubmit.'),
            decision: decision ? copy(decision) : null,
          })
          continue
        }
        const discussion = (decision.discussion ??= {
          messages: [],
          light: false,
          summary: null,
          forwarded: 0,
        })
        discussion.messages.push({
          id: `manager-question-${discussion.messages.length + 1}`,
          mode: 'manager',
          question: question.question,
          answer: t(`经理回复：${decision.background}`, `Manager reply: ${decision.background}`),
          status: 'completed',
          refreshed: false,
          at: host.clock.now(),
        })
        submitted.acceptedQuestions.push(decision)
      }
      const seen = new Set<string>()
      for (const answer of answers) {
        const decision = board.decisions.find((d) => d.id === answer.decisionId)
        const duplicate = seen.has(answer.decisionId)
        seen.add(answer.decisionId)
        const code = !decision
          ? 'unknownDecision'
          : duplicate
            ? 'invalidAnswer'
            : decision.revision !== answer.revision
              ? 'decisionConflict'
              : (answer.optionId !== null &&
                    !decision.options.some((o) => o.id === answer.optionId)) ||
                  (answer.optionId === null && !answer.text.trim())
                ? 'invalidAnswer'
                : null
        if (code || !decision) {
          submitted.rejected.push({
            decisionId: answer.decisionId,
            code: code ?? 'unknownDecision',
            message: t(
              '决策已变化或答复无效，请核对后重交',
              'The decision changed or the answer is invalid. Review and resubmit.',
            ),
            decision: decision ? copy(decision) : null,
          })
          continue
        }
        statusChange(
          board,
          decision,
          () => {
            decision.answer = {
              optionId: answer.optionId,
              text: answer.text,
              by: 'user',
              at: host.clock.now(),
            }
            decision.status = 'answered'
            decision.closed = null
            decision.revision++
          },
          'user',
          'Board answer submitted',
        )
        decision.previousClosed = null
        decision.reopened = null
        decision.updatedAt = host.clock.now()
        submitted.accepted.push(decision)
      }
      for (const decision of submitted.acceptedQuestions) {
        decision.revision += 2
        decision.updatedAt = host.clock.now()
      }
      if (
        submitted.accepted.length ||
        submitted.acceptedQuestions.length ||
        submitted.acceptedRequests.length
      ) {
        submitted.delivery = 'queued'
        const text = t(
          `你在看板上答复了 ${submitted.accepted.length} 项决策`,
          `You answered ${submitted.accepted.length} decisions on the board`,
        )
        host.say(
          deviceId,
          manager.threadId,
          formatSessionEvent({
            kind: 'manager-answers',
            notes: [],
            manager: {
              managerId,
              text,
              requests: submitted.acceptedRequests.map((request) => ({
                requestId: request.id,
                revision: request.revision,
                title: request.title,
                buttonLabel: request.buttonLabel,
                delivered: request.response?.delivered ?? false,
                ...(request.response?.ignored ? { ignored: true } : {}),
                text: request.response?.text ?? '',
              })),
              questions: submitted.acceptedQuestions.map((decision) => ({
                decisionId: decision.id,
                revision: decision.revision,
                title: decision.title,
                question: questions.find((one) => one.decisionId === decision.id)?.question ?? '',
              })),
              answers: submitted.accepted.map((decision) => ({
                decisionId: decision.id,
                title: decision.title,
                optionId: decision.answer?.optionId ?? null,
                optionLabel:
                  decision.options.find((option) => option.id === decision.answer?.optionId)
                    ?.label ?? null,
                text: decision.answer?.text ?? '',
                ...(decision.discussion ? { discussion: decision.discussion } : {}),
              })),
            },
          }),
          t(
            '已收到答复，将据此安排后续工作。',
            'Answers received. I will use them to plan the next steps.',
          ),
        )
        activity(board, text)
      }
      result = submitted
    }
    publish(deviceId, manager, board)
    return copy(result)
  }
  for (const device of host.devices()) state(device.id)
  const readOnlyNote = (deviceId: string, threadId: string): string | null => {
    if (state(deviceId).managers.some((entry) => entry.historyThreadIds?.includes(threadId)))
      return t(
        '此经理会话已被替换，对话只读',
        'This manager session was replaced. Chat is read-only.',
      )
    const manager = state(deviceId).managers.find((entry) => entry.threadId === threadId)
    if (!manager || manager.status === 'active') return null
    return manager.status === 'ending'
      ? t(
          '经理正在收尾，对话和看板只读',
          'The manager is wrapping up. Chat and board are read-only.',
        )
      : t('经理已结束，对话和看板只读', 'This manager has ended. Chat and board are read-only.')
  }
  return {
    /** 设备服务换了版本（变旧或升级换上）：重发看板，能力位跟着变 */
    refreshBoards(deviceId: string) {
      if (!states.has(deviceId)) return
      for (const manager of state(deviceId).managers)
        for (const sink of boards.get(key(deviceId, manager.id)) ?? [])
          sink.delta([{ op: 'managerBoard.set', view: copy(boardView(deviceId, manager.id)) }])
    },
    refreshSuggestions(deviceId: string) {
      for (const manager of state(deviceId).managers) {
        const board = boardView(deviceId, manager.id).board
        if (!board) continue
        manager.runningLines = board.lines.filter((line) => line.running).length
        manager.pendingSuggestions =
          host.suggestions?.(deviceId).filter((s) => s.managerId === manager.id).length ?? 0
        for (const sink of lists.get(deviceId) ?? [])
          sink.delta([{ op: 'manager.upsert', manager: copy(manager) }])
        for (const sink of boards.get(key(deviceId, manager.id)) ?? [])
          sink.delta([{ op: 'managerBoard.set', view: copy(boardView(deviceId, manager.id)) }])
      }
    },
    readOnlyNote,
    managerFor(deviceId: string, threadId: string): ManagerView | null {
      const data = state(deviceId)
      const own = data.managers.find((entry) => entry.threadId === threadId)
      if (own) return own
      const summary = host.summaries?.(deviceId).find((entry) => entry.id === threadId)
      const mark = summary ? managerMark(summary) : null
      return mark ? (data.managers.find((entry) => entry.id === mark.managerId) ?? null) : null
    },
    rename(deviceId: string, threadId: string, name: string): void {
      const data = state(deviceId)
      const manager = data.managers.find((entry) => entry.threadId === threadId)
      const board = data.boards.find((entry) => entry.managerId === manager?.id)
      if (!manager || !board || manager.name === name) return
      manager.name = name
      publish(deviceId, manager, board)
    },
    history(deviceId: string, threadId: string) {
      const history = histories.get(key(deviceId, threadId))
      return history ? copy(history) : undefined
    },
    readOnly(deviceId: string, threadId: string): boolean {
      return readOnlyNote(deviceId, threadId) !== null
    },
    turnEnded(deviceId: string, threadId: string, turnId: string) {
      const id = key(deviceId, threadId)
      if (endingTurns.get(id) !== turnId) return
      endingTurns.delete(id)
      const data = state(deviceId)
      const manager = data.managers.find((entry) => entry.threadId === threadId)
      const board = data.boards.find((entry) => entry.managerId === manager?.id)
      if (!manager || !board) return
      manager.status = 'ended'
      manager.endedAt = host.clock.now()
      activity(board, t('经理已结束，看板只读', 'Manager ended; board is read-only'))
      publish(deviceId, manager, board)
    },
    subscribe(deviceId: string, sink: HostSink, managerId?: string) {
      const map = managerId === undefined ? lists : boards
      const id = managerId === undefined ? deviceId : key(deviceId, managerId)
      const sinks = map.get(id) ?? new Set<HostSink>()
      map.set(id, sinks)
      sinks.add(sink)
      sink.snapshot(
        copy(
          managerId === undefined
            ? { deviceId, available: available(deviceId), managers: state(deviceId).managers }
            : boardView(deviceId, managerId),
        ),
      )
      return () => {
        sinks.delete(sink)
      }
    },
    command(name: string, params: unknown): Promise<unknown> | undefined {
      // 模拟核心的 issue 缓存每次都整份重算，不需要知道界面在看什么
      if (name === 'managers.issues.watch') return Promise.resolve(null)
      return [
        'managers.issues.query',
        'managers.issues.more',
        'managers.issues.search',
        'managers.issue.watch',
        'managers.issue.timeline',
        'managers.issue.discussion',
        'managers.chat.original',
        'managers.issue.capture',
        'managers.issue.close',
        'managers.issue.reopen',
        'managers.issue.merge',
        'managers.issue.move',
        'managers.issue.relate',
        'managers.reference.read',
        'managers.references.resolve',
        'managers.post.forward',
        'managers.post.question',
        'managers.report.read',
        'managers.create',
        'managers.update',
        'managers.end',
        'managers.reset',
        'managers.reset.preview',
        'managers.reset.cancel',
        'managers.reset.retryHandover',
        'managers.reset.dismissHandover',
        'managers.answers.submit',
        'managers.feedback.submit',
        'managers.decision.reopen',
        'managers.decision.ignore',
        'managers.question.ask',
        'managers.question.forward',
        'managers.issues.list',
        'managers.issue.read',
        'managers.issue.create',
        'managers.issue.update',
        'managers.issue.comment',
        'managers.issue.follow',
        'managers.issue.seen',
      ].includes(name)
        ? run(name, params)
        : undefined
    },
    openChatMarks(deviceId: string, managerId: string, threadId: string, sink: HostSink) {
      return issuesV2.openChatMarks(deviceId, managerId, threadId, sink)
    },
  }
}
