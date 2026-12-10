// 定时任务的一次运行怎么驱动引擎：开一条内部连接（engine-link.mts）到目标 harness，
// 新建会话（或者恢复已有的会话、等它空下来），发一个回合，等 turn/completed，取最后一条回答的开头。
// 这里只管和引擎打交道；运行记录怎么存、什么时候开始、跑完任务怎么变，在 tasks.mts。
import { existsSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { LitchBackgroundTask } from '../../protocol/src/background-tasks.mjs'
import { PRESENTATION_SPEC } from '../../protocol/src/client-tools-presentation.mjs'
import { TASKS_TOOLS } from '../../protocol/src/client-tools-tasks.mjs'
import { EXTENSION } from '../../protocol/src/device.mjs'
import {
  type DeviceTaskRun,
  TASK_RUN_SUMMARY_MAX,
  type TaskError,
  type TaskRunErrorCode,
} from '../../protocol/src/device-tasks.mjs'
import type { Worktree } from '../../protocol/src/worktrees.mjs'
import {
  type EngineLink,
  EngineUnavailable,
  lastAnswerIn,
  runTurn,
  type TurnResult,
  turnResult,
  watchTurn,
} from './engine-link.mjs'
import { sessionTurn } from './session-history.mjs'
import type { GuardedTurn } from './task-approvals.mjs'
import type { TaskRow } from './task-store.mjs'
import type { TaskTurns } from './task-turns.mjs'
import { isObject, UpstreamRpcError } from './wire.mjs'
import { type Worktrees, worktreeCwd } from './worktrees.mjs'

export interface TaskTiming {
  /** 一个回合最长跑多久，到点打断（毫秒） */
  turnTimeoutMs: number
  /** thread 目标的会话正忙时最多等它多久（毫秒） */
  threadWaitMs: number
  /** 建会话、恢复会话、发回合这些请求等应答的时限（毫秒） */
  requestTimeoutMs: number
  handshakeTimeoutMs: number
  /** 打断之后再等回合结束多久（毫秒） */
  interruptGraceMs: number
  /** harness 正在起、暂时连不上时最多等多久（毫秒） */
  harnessWaitMs: number
  /** 后台任务都结束了、引擎会接着做时，等续跑的回合开始多久（毫秒，task-follow.mts） */
  followSettleMs: number
}

export const DEFAULT_TASK_TIMING: TaskTiming = {
  turnTimeoutMs: 2 * 60 * 60 * 1000,
  // 规则里的 TASK_THREAD_WAIT
  threadWaitMs: 30 * 60 * 1000,
  // Pi 恢复会话要读原生会话文件，给得宽一些
  requestTimeoutMs: 60_000,
  handshakeTimeoutMs: 10_000,
  interruptGraceMs: 30_000,
  harnessWaitMs: 60_000,
  followSettleMs: 30_000,
}

/** 一次运行跑完的结果 */
export interface RunOutcome {
  status: 'succeeded' | 'failed'
  summary: string | null
  error: TaskError | null
  /** 本次运行启动且回合结束时仍在运行的后台任务数。为 0 时省略此字段 */
  backgroundTasks?: number
  /** 本次运行有归属后台任务在跑时留下来的连接与归属任务 ID：调度器记完结果后接着盯（task-follow.mts） */
  follow?: { threadId: string; link: EngineLink; taskIds: string[] }
}

export class RunFailure extends Error {
  readonly code: TaskRunErrorCode

  constructor(code: TaskRunErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

/**
 * 会话树（session-tree.mts）对任务回合的接应：对准已有会话的回合，排着的子会话回报放在任务的消息前面；
 * 回合开始、结束告诉它（它的连接未必订阅着这个会话），在跑时到的回报好插进去、停下后好唤醒
 */
export interface TaskTurnHooks {
  input(threadId: string, input: unknown[]): unknown[]
  started(harness: string, threadId: string, turnId: string): void
  ended(harness: string, threadId: string, turnId: string, status: TurnResult['status']): void
}

export interface RunHost {
  /** 现在的时间（毫秒） */
  now(): number
  timing: TaskTiming
  log(line: string): void
  /** 运行的进展：会话建好了、回合开始了。传进来的是改好的整份运行 */
  progress(run: DeviceTaskRun): void
  /** 新建出来的会话：登记进索引、归进工作区 */
  born(harness: string, thread: Record<string, unknown>, workspaceId: string | null): void
  /** 设备层的工作树（target.worktree 的任务每次建一个）。没有 git 时是 null */
  worktrees(): Worktrees | null
  /**
   * 开一条内部连接（DeviceServer.openEngineLink，harness 正在起、暂时连不上时最多等 harnessWaitMs）。
   * 开不了抛 EngineUnavailable。设备进程退出时它替我们关掉
   */
  openEngineLink(harness: string): Promise<EngineLink>
  /** 会话当前的后台任务快照（background.mts） */
  backgroundTasks(threadId: string): readonly LitchBackgroundTask[]
  /** 记下任务发起的回合（会话树认出它们，不拿来唤醒父会话） */
  turns: TaskTurns
  /** 会话树的接应，没有是 null */
  hooks: TaskTurnHooks | null
  /**
   * 接管这条内部连接上、任务回合里要人答的请求：等人答，到时限替人拒绝，记进这次运行（task-approvals.mts）。
   * turn 给出此刻在跑的任务回合，没有是 null。一直管到连接关
   */
  guardApprovals(link: EngineLink, run: DeviceTaskRun, turn: () => GuardedTurn | null): void
}

/** 给模型看的时间：任务时区里的 YYYY-MM-DD HH:MM */
export function wallClock(seconds: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(seconds * 1000))
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '00'
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`
}

/** 新建的会话叫什么 */
export const threadName = (task: TaskRow, scheduledFor: number): string =>
  `${task.name} · ${wallClock(scheduledFor, task.timezone)}`

/** 发给模型的提示词：一段英文说明，后面是用户写的原文 */
export function taskPrompt(task: TaskRow, run: DeviceTaskRun, nowSeconds: number): string {
  const lines = [
    '[Scheduled task run]',
    'This message was sent automatically by a scheduled task on this device, not typed by a person just now.',
    `Task: ${task.name}`,
    `Trigger: ${run.trigger === 'manual' ? 'run now (started by hand)' : 'schedule'}`,
    `Scheduled for: ${wallClock(run.scheduledFor, task.timezone)} (${task.timezone})`,
    `Current time: ${wallClock(nowSeconds, task.timezone)} (${task.timezone})`,
  ]
  if (run.coalesced > 0)
    lines.push(
      `Missed runs merged into this one: ${run.coalesced} (the device was off, asleep, or the previous run was still going).`,
    )
  lines.push(
    'No one is watching this run. Work on your own and finish as much as you can without waiting for answers; if something needs a person, say clearly what is left.',
    'The task instructions follow.',
    '---',
    task.prompt,
  )
  return lines.join('\n')
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** 任务新建会话时带的动态工具。原生 codex 不带呈现风格（按设备侧的 link.native 认，client-tools-presentation.mts） */
function taskTools(link: EngineLink): unknown[] {
  return link.native ? [TASKS_TOOLS] : [TASKS_TOOLS, PRESENTATION_SPEC]
}

/** 开内部连接；开不了的算 harnessUnavailable */
async function reach(host: RunHost, harness: string): Promise<EngineLink> {
  try {
    return await host.openEngineLink(harness)
  } catch (error) {
    if (error instanceof EngineUnavailable)
      throw new RunFailure('harnessUnavailable', error.message)
    throw error
  }
}

/** 只有引擎明确说目标会话不存在或已归档，才能让调度器暂停。错误码也可能用于临时拒绝。 */
function threadMissing(error: unknown, harness: string, threadId: string): boolean {
  if (!(error instanceof UpstreamRpcError)) return false
  const { code, message } = error
  // Antigravity 在设备侧的 ID 带后端和账号前缀，后端报错里用的是原生 ID。
  const id = harness === 'agy' ? threadId.replace(/^agy:(?:sdk|acp(?::@[^:]+)?):/, '') : threadId
  if (code === -32602)
    return (
      message === `thread not found: ${id}` || (harness === 'claude-code' && message === '未知会话')
    )
  if (code === -32000) return harness === 'claude-code' && message === `unknown thread: ${id}`
  if (code !== -32600) return false
  return (
    message === `thread not found: ${id}` ||
    message === `no rollout found for thread id ${id}` ||
    message.startsWith(`session ${id} is archived.`) ||
    /^(?:thread|session) is archived$/i.test(message) ||
    message === '会话已归档'
  )
}

export function summaryOf(text: string | null): string | null {
  if (!text) return null
  const trimmed = text.trim()
  return trimmed ? trimmed.slice(0, TASK_RUN_SUMMARY_MAX) : null
}

/** 回合的结果换成运行的结果 */
export function outcomeOf(result: TurnResult): RunOutcome {
  const summary = summaryOf(result.lastMessage)
  if (result.status === 'completed') return { status: 'succeeded', summary, error: null }
  if (result.status === 'timedOut')
    return {
      status: 'failed',
      summary,
      error: { code: 'timedOut', message: result.error ?? 'the turn timed out' },
    }
  const detail = result.error ? `: ${result.error}` : ''
  return {
    status: 'failed',
    summary,
    error: { code: 'turnFailed', message: `the turn ended as ${result.status}${detail}` },
  }
}

/** 会话的权限设置写成 thread/start 的参数：声明了预设的给预设的标识，没声明的给审批策略（同客户端） */
function permissionParams(permission: string | null, link: EngineLink): Record<string, unknown> {
  if (!permission) return {}
  const presets = link.runtime?.permissionPresets
  return Array.isArray(presets) && presets.length > 0
    ? { permissions: permission }
    : { approvalPolicy: permission }
}

const supportsClientTools = (link: EngineLink): boolean => {
  const extensions = link.runtime?.extensions
  return Array.isArray(extensions) && extensions.includes(EXTENSION.clientTools)
}

/** 给这次运行建工作树（从 cwd 所在仓库的默认分支切）。建不成这次失败，不退回原目录跑 */
async function newWorktree(host: RunHost, task: TaskRow, cwd: string): Promise<Worktree> {
  const worktrees = host.worktrees()
  if (!worktrees)
    throw new RunFailure('internal', 'this device cannot make worktrees (git is not available)')
  try {
    return await worktrees.create({ cwd, title: task.name })
  } catch (error) {
    throw new RunFailure('internal', `could not create a worktree from ${cwd}: ${message(error)}`)
  }
}

/** 失败（不论哪种）都按 RunFailure 抛，丢了连接的算 internal */
const lostOrRethrow = (error: unknown): never => {
  if (error instanceof RunFailure) throw error
  throw new RunFailure('internal', message(error))
}

/**
 * 跑一次。run 是排上的那一次（可能已经有会话：上一次设备进程在会话建好、回合还没发的时候退出了）。
 * 失败抛 RunFailure；回合跑完了（不论成败）返回结果。
 */
export async function executeRun(
  host: RunHost,
  task: TaskRow,
  initial: DeviceTaskRun,
): Promise<RunOutcome> {
  let run = { ...initial }
  const target = task.target
  if (target.kind === 'newThread' && run.threadId === null) {
    let directory = false
    try {
      directory = isAbsolute(target.cwd) && statSync(target.cwd).isDirectory()
    } catch {
      directory = false
    }
    if (!directory || !existsSync(target.cwd))
      throw new RunFailure('cwdMissing', `the working directory ${target.cwd} does not exist`)
  }
  const link = await reach(host, run.harness)
  let kept = false
  // 任务回合在跑的这段（turn/start 发出去到回合结束），回合里的审批由设备进程接管
  let guarded: GuardedTurn | null = null
  host.guardApprovals(link, initial, () => guarded)
  const resumedRunning = new Set<string>()
  try {
    if (run.threadId === null && target.kind === 'newThread') {
      // 每次在新工作树里跑：先建工作树，会话开在里面；会话没建成就删掉它
      const made = target.worktree ? await newWorktree(host, task, target.cwd) : null
      let started: unknown
      try {
        started = await link.request('thread/start', {
          cwd: made ? worktreeCwd(made) : target.cwd,
          ...(target.litchAgyAccountId ? { litchAgyAccountId: target.litchAgyAccountId } : {}),
          ...(target.settings.model ? { model: target.settings.model } : {}),
          ...permissionParams(target.settings.permission, link),
          // 任务自己的回合里模型也能管任务；常驻客户端工具随后由设备的新建入口按设置统一补齐。
          // 任务的会话也在 Litch 里看，带上呈现风格（原生 codex 不带，client-tools-presentation.mts）
          ...(supportsClientTools(link) ? { dynamicTools: taskTools(link) } : {}),
          // 原生 codex 认这个来源（上游的 ThreadSource::Feature("automation")），适配器的引擎不认，不带
          ...(link.native ? { threadSource: 'automation' } : {}),
        })
      } catch (error) {
        if (made) void host.worktrees()?.abandon(made.id)
        throw error
      }
      const thread = isObject(started) && isObject(started.thread) ? started.thread : null
      if (typeof thread?.id !== 'string') {
        if (made) void host.worktrees()?.abandon(made.id)
        throw new RunFailure('internal', `${run.harness} did not return the new thread`)
      }
      if (made) host.worktrees()?.own(made.id, thread.id)
      host.born(run.harness, thread, target.workspaceId)
      run = { ...run, threadId: thread.id }
      host.progress(run)
      // 起名不是要紧的事：不支持、失败都照样往下跑
      await link
        .request('thread/name/set', {
          threadId: thread.id,
          name: threadName(task, run.scheduledFor),
        })
        .catch((error) => host.log(`任务 ${task.id} 的会话没有起上名字：${message(error)}`))
    } else {
      const threadId = run.threadId ?? (target.kind === 'thread' ? target.threadId : null)
      if (threadId === null) throw new RunFailure('internal', 'the run has no thread')
      let resumed: unknown
      try {
        resumed = await link.request('thread/resume', { threadId, excludeTurns: true })
      } catch (error) {
        if (target.kind === 'thread' && threadMissing(error, run.harness, threadId))
          throw new RunFailure('threadMissing', `the thread ${threadId} is gone: ${message(error)}`)
        throw error
      }
      const thread = isObject(resumed) && isObject(resumed.thread) ? resumed.thread : null
      if (thread?.id !== threadId)
        throw new RunFailure(
          'internal',
          `${run.harness} did not return the requested thread ${threadId}`,
        )
      if (run.threadId !== threadId) {
        run = { ...run, threadId }
        host.progress(run)
      }
      const status = isObject(thread.status) ? thread.status : null
      if (status?.type === 'active') await waitIdle(host, link, threadId)
      const bg = isObject(thread.litchBackground) ? thread.litchBackground : null
      if (Array.isArray(bg?.tasks))
        for (const item of bg.tasks)
          if (isObject(item) && item.status === 'running' && typeof item.id === 'string')
            resumedRunning.add(item.id)
    }
    const threadId = run.threadId as string
    // 启动本轮之前采集既有运行中任务 ID，用于不带 turnId 的引擎排除常驻后台任务
    const preExisting = new Set<string>(resumedRunning)
    for (const item of host.backgroundTasks(threadId))
      if (item.status === 'running') preExisting.add(item.id)
    const effort = target.kind === 'newThread' ? target.settings.effort : null
    const prompt = [{ type: 'text', text: taskPrompt(task, run, Math.floor(host.now() / 1000)) }]
    // 对准已有会话的：排着的子会话回报放在前面一起交出去（新建的会话没有回报）
    const input =
      target.kind === 'thread' && host.hooks ? host.hooks.input(threadId, prompt) : prompt
    const sent = host.turns.starting(threadId)
    guarded = { threadId, turnId: null }
    const result = await runTurn(
      link,
      {
        threadId,
        input,
        ...(effort ? { overrides: { effort } } : {}),
      },
      {
        timeoutMs: host.timing.turnTimeoutMs,
        interruptGraceMs: host.timing.interruptGraceMs,
        onStarted: (turnId) => {
          guarded = { threadId, turnId }
          host.turns.started(threadId, turnId)
          host.hooks?.started(run.harness, threadId, turnId)
          sent()
          run = { ...run, turnId, status: 'running', startedAt: Math.floor(host.now() / 1000) }
          host.progress(run)
        },
      },
    ).finally(() => {
      sent()
      guarded = null
    })
    host.hooks?.ended(run.harness, threadId, result.turnId, result.status)
    if (result.status === 'timedOut') host.log(`任务 ${task.id} 的回合超过了时限，打断了`)
    const outcome = outcomeOf(result)
    const ownedTaskIds = host
      .backgroundTasks(threadId)
      .filter(
        (item) =>
          item.status === 'running' &&
          (typeof item.turnId === 'string' && item.turnId.length > 0
            ? item.turnId === result.turnId
            : !preExisting.has(item.id)),
      )
      .map((item) => item.id)
    if (ownedTaskIds.length === 0) return outcome
    kept = true
    return {
      ...outcome,
      backgroundTasks: ownedTaskIds.length,
      follow: { threadId, link, taskIds: ownedTaskIds },
    }
  } catch (error) {
    return lostOrRethrow(error)
  } finally {
    if (!kept) link.close()
  }
}

/** thread 目标：会话正在跑回合，等它空下来，最多等 threadWaitMs */
async function waitIdle(host: RunHost, link: EngineLink, threadId: string): Promise<void> {
  const deadline = host.now() + host.timing.threadWaitMs
  let wake: (() => void) | null = null
  let lost: string | null = null
  const stop = link.onNotification((method, params) => {
    if (!isObject(params) || params.threadId !== threadId) return
    const status = isObject(params.status) ? params.status : null
    if (
      method === 'turn/completed' ||
      (method === 'thread/status/changed' && status?.type !== 'active')
    )
      wake?.()
  })
  const unclose = link.onClose((reason) => {
    lost = reason
    wake?.()
  })
  try {
    while (lost === null) {
      const left = deadline - host.now()
      if (left <= 0)
        throw new RunFailure(
          'internal',
          `the thread stayed busy for ${Math.round(host.timing.threadWaitMs / 60000)} minutes`,
        )
      // 通知来了就醒；也隔一阵自己去看一眼，免得漏了通知一直等
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(left, 30_000))
        timer.unref()
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
      wake = null
      if (lost !== null) break
      const read = await link
        .request('thread/read', { threadId, includeTurns: false })
        .catch(() => null)
      const thread = isObject(read) && isObject(read.thread) ? read.thread : null
      const status = isObject(thread?.status) ? thread.status : null
      if (status && status.type !== 'active') return
    }
    throw new RunFailure('internal', `the connection to the harness was lost: ${lost}`)
  } finally {
    stop()
    unclose()
  }
}

/**
 * 设备进程上一次在回合结束之前退出了：去会话里查这个回合。结束了照实记；还在跑就接着等（时限从它开始时算）；
 * 查不到记 interrupted。
 */
export async function recoverRun(host: RunHost, run: DeviceTaskRun): Promise<RunOutcome> {
  const interrupted = (why: string): RunOutcome => ({
    status: 'failed',
    summary: null,
    error: {
      code: 'interrupted',
      message: `the device service stopped before the turn finished; ${why}`,
    },
  })
  if (run.threadId === null || run.turnId === null) return interrupted('the turn was never started')
  let link: EngineLink
  try {
    link = await host.openEngineLink(run.harness)
  } catch (error) {
    return interrupted(message(error))
  }
  host.turns.started(run.threadId, run.turnId)
  // 还在等的审批：引擎在 thread/resume 之后重放给这条连接，沿用原来的时限
  const turn: GuardedTurn = { threadId: run.threadId, turnId: run.turnId }
  host.guardApprovals(link, run, () => turn)
  const watch = watchTurn(link, run.threadId)
  try {
    const turn = await sessionTurn(link, run.threadId, run.turnId)
    if (!isObject(turn)) return interrupted('the turn could not be found in the thread')
    if (turn.status !== 'inProgress') return outcomeOf(turnResult(turn, lastAnswerIn(turn)))
    // 还在跑：订阅这个会话，接着等
    await link.request('thread/resume', { threadId: run.threadId, excludeTurns: true })
    const startedAt = (run.startedAt ?? Math.floor(host.now() / 1000)) * 1000
    const left = startedAt + host.timing.turnTimeoutMs - host.now()
    return outcomeOf(
      await watch.follow(run.turnId, {
        timeoutMs: Math.max(left, 0),
        interruptGraceMs: host.timing.interruptGraceMs,
      }),
    )
  } catch (error) {
    return interrupted(message(error))
  } finally {
    watch.dispose()
    link.close()
  }
}
