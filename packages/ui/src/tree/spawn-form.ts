// 派子会话弹窗的表单：手动派（session.spawn）和提案的“改了再开始”（session.proposal.accept 带 overrides）
// 共用一张表。这里只有纯函数：表单的初值、提交时发什么。弹窗本身在 SpawnDialog.tsx。
import type {
  HarnessId,
  LineageKind,
  ProposalOverrides,
  SandboxLevel,
  SessionProposalView,
  SessionSettings,
} from '@litch/core'
import { levelOf } from './sandbox.ts'

/** 弹窗里填的东西。空串是“不改、照默认” */
export interface SpawnFields {
  harness: HarnessId
  account?: string | undefined
  model: string
  modelSelected?: boolean
  effort: string
  workspaceId: string
  cwd: string
  kind: LineageKind
  title: string
  prompt: string
  /** 任务之前的背景：全新开始时才发，带上下文的不发 */
  background: string
  sandbox: SandboxLevel | ''
  wake: boolean
  /** 在新工作树里开（设备能建工作树时才发） */
  worktree: boolean
}

/** 父会话里弹窗要用到的那几样 */
export interface SpawnParent {
  harness: HarnessId
  workspaceId: string | null
  /** 父会话是设备层工作树的主人：手动派时“新工作树”默认勾上（同设备的缺省） */
  worktree?: object | null
}

/**
 * 表单的初值：缺省的底是父会话此刻的设置（settings，和设备进程起子会话时一样），提案里写了的盖过它。
 * 目标 harness 和父会话不同、提案又没写的模型、强度留空（用那个 harness 的默认）
 */
export function fieldsFor(
  parent: SpawnParent,
  proposal: SessionProposalView | null,
  settings?: Pick<SessionSettings, 'model' | 'effort'> | null,
): SpawnFields {
  const harness = proposal?.harness ?? parent.harness
  const inherited = harness === parent.harness ? settings : null
  return {
    harness,
    model: proposal?.model ?? inherited?.model ?? '',
    effort: proposal?.effort ?? inherited?.effort ?? '',
    workspaceId: parent.workspaceId ?? '',
    cwd: proposal?.cwd ?? '',
    kind: proposal?.kind ?? 'fresh',
    title: proposal?.title ?? '',
    prompt: proposal?.prompt ?? '',
    background: proposal?.background ?? '',
    sandbox: levelOf(proposal?.permission) ?? '',
    wake: proposal?.wakeParent ?? true,
    worktree: proposal
      ? (proposal.worktree ?? proposal.worktreeDefault)
      : parent.worktree !== null && parent.worktree !== undefined,
  }
}

/** 带上下文只能同一个 harness：换了别的就是全新开始 */
export const kindOf = (fields: SpawnFields, parent: SpawnParent): LineageKind =>
  fields.harness === parent.harness ? fields.kind : 'fresh'

/** 标题留空时取任务首行非空文本（截断 80 字），与表单“可选，默认取任务开头”及设备非空校验一致 */
export function defaultSpawnTitle(title: string, prompt: string): string {
  const given = title.trim()
  if (given) return given
  const firstLine =
    prompt
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ''
  return firstLine.slice(0, 80)
}

/**
 * 手动派：session.spawn 的参数（不含设备和父会话）。和父会话一样的不带，
 * 不允许覆盖项目和目录（始终沿用父会话归属）；设备能建工作树（worktrees）时工作树开关照表单上的发
 */
export function spawnParams(fields: SpawnFields, parent: SpawnParent, worktrees = false) {
  const kind = kindOf(fields, parent)
  const prompt = fields.prompt.trim()
  const background = kind === 'fresh' ? fields.background.trim() : ''
  return {
    kind,
    title: defaultSpawnTitle(fields.title, prompt),
    prompt,
    ...(background ? { background } : {}),
    wakeParent: fields.wake,
    ...(fields.harness === 'agy' && fields.account && kind === 'fresh'
      ? { litchAgyAccountId: fields.account }
      : {}),
    ...(fields.harness !== parent.harness ? { harness: fields.harness } : {}),
    ...(fields.model ? { model: fields.model } : {}),
    ...(fields.effort ? { effort: fields.effort } : {}),
    ...(fields.sandbox ? { sandbox: fields.sandbox } : {}),
    ...(worktrees ? { worktree: fields.worktree } : {}),
  }
}

/** 改了再开始：和提案不一样的那几项（工作树开关在设备能建时照表单上的发）。什么都没改是空对象 */
export function overridesOf(
  fields: SpawnFields,
  parent: SpawnParent,
  proposal: SessionProposalView,
  worktrees = false,
): ProposalOverrides {
  const overrides: ProposalOverrides = {}
  if (fields.modelSelected && fields.model) {
    overrides.modelSelected = true
    overrides.model = fields.model
  }
  const harnessChanged = fields.harness !== (proposal.harness ?? parent.harness)
  if (harnessChanged) overrides.harness = fields.harness
  if (fields.harness === 'agy' && fields.account && fields.kind === 'fresh')
    overrides.litchAgyAccountId = fields.account
  if (fields.model && fields.model !== proposal.model) overrides.model = fields.model
  // 换了 harness 又没另选模型：提案原来的模型多半是别家的，空字符串让设备进程清掉、用缺省
  else if (!fields.model && (harnessChanged || fields.account) && proposal.model)
    overrides.model = ''
  if (fields.effort && fields.effort !== proposal.effort) overrides.effort = fields.effort
  if (fields.workspaceId && fields.workspaceId !== (parent.workspaceId ?? '')) {
    overrides.workspaceId = fields.workspaceId
  }
  const cwd = fields.cwd.trim()
  if (cwd && cwd !== (proposal.cwd ?? '')) overrides.cwd = cwd
  const kind = kindOf(fields, parent)
  if (kind !== proposal.kind) overrides.kind = kind
  const title = fields.title.trim()
  if (title && title !== proposal.title) overrides.title = title
  const prompt = fields.prompt.trim()
  if (prompt && prompt !== proposal.prompt.trim()) overrides.prompt = prompt
  // 背景只有全新开始的才发；清空了是去掉（空字符串），带上下文的不动它（设备进程本来就不用）
  const background = fields.background.trim()
  if (kind === 'fresh' && background !== proposal.background.trim())
    overrides.background = background
  if (fields.sandbox) overrides.sandbox = fields.sandbox
  else if (proposal.permission) overrides.permission = ''
  if (fields.wake !== proposal.wakeParent) overrides.wakeParent = fields.wake
  if (worktrees) overrides.worktree = fields.worktree
  return overrides
}
