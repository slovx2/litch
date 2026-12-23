import { AGY_ACCOUNT_HANDOVER } from '../../protocol/src/agy-accounts.mjs'
import { isQuestionSourceId } from '../../protocol/src/pending-asks.mjs'
// 会话树里客户端发起的方法（litch/session/*、litch/sessionProposal/*，参数和应答见
// packages/protocol/src/session-tree.mts）。只有聚合面有，由设备进程自己答，不转给引擎；
// 设置里“会话编排”关着时一律回“不支持”（设备信息里这时也不列 sessionTree）。
// 答 offer 卡（litch/sessionProposal/answer）只收握手时声明了 sessionTree 的连接：没声明的看不到 offer 卡。
// 答复提案的几个方法带了 threadId（提案所属的会话）的，设备进程核对提案是不是那个会话的（proposalIdOf）。
// 普通提案卡上的“在这里做”（litch/sessionProposal/here）只收 pending 的提案，往父会话发一条用户消息（session-tree.mts）；
// litch/sessionProposal/markHere 只了结提案、把那句话交回给客户端，由客户端放进自己的输入队列发（看得见、能撤）。

import { SESSION_TREE_METHOD, type SessionLineageKind } from '../../protocol/src/session-tree.mjs'
import type { UiLanguage } from '../../protocol/src/tool-summary-language.mjs'
import { ProtocolError, requiredString } from '../../shared/src/protocol-contract.mjs'
import {
  acceptProposal,
  checkProposalWorktree,
  type ProposalOverrides,
  parentSettings,
  StartRefused,
  sameDir,
  startChild,
} from './session-start.mjs'
import type { SessionTree } from './session-tree.mjs'
import { DeviceError, isObject } from './wire.mjs'

const optional = (value: unknown, name: string): string | undefined => {
  if (value == null) return undefined
  if (typeof value !== 'string') throw new ProtocolError(-32602, `${name} 必须是字符串`)
  return value || undefined
}

/** 保留显式空字符串（用于经理根手动 fresh 表示目标默认）；null/undefined 归为 null（继承）。 */
const optionalAllowEmpty = (value: unknown, name: string): string | null => {
  if (value == null) return null
  if (typeof value !== 'string') throw new ProtocolError(-32602, `${name} 必须是字符串`)
  return value
}

const flag = (value: unknown, name: string): boolean | undefined => {
  if (value == null) return undefined
  if (typeof value !== 'boolean') throw new ProtocolError(-32602, `${name} 必须是布尔值`)
  return value
}

function kindOf(value: unknown): SessionLineageKind {
  if (value === 'fresh' || value === 'fork') return value
  throw new ProtocolError(-32602, 'kind 只能是 fresh 或 fork')
}

/** 提案开始时改的东西。字符串项给空字符串是清掉提案里的值、用缺省（背景是去掉）；标题、任务给了就不能是空的 */
function overridesOf(value: unknown): ProposalOverrides {
  if (value == null) return {}
  if (!isObject(value)) throw new ProtocolError(-32602, 'overrides 必须是对象')
  const out: ProposalOverrides = {}
  for (const name of [
    'harness',
    'model',
    'effort',
    'cwd',
    'projectId',
    'background',
    'permission',
    'litchAgyAccountId',
  ] as const) {
    const given = value[name]
    if (given == null) continue
    if (typeof given !== 'string') throw new ProtocolError(-32602, `overrides.${name} 必须是字符串`)
    out[name] = given
  }
  if (value.modelSelected === true) out.modelSelected = true
  if (value.kind != null) out.kind = kindOf(value.kind)
  if (value.title != null) out.title = requiredString(value.title, 'overrides.title')
  if (value.prompt != null) out.prompt = requiredString(value.prompt, 'overrides.prompt')
  if (value.approvalPolicy != null) out.approvalPolicy = value.approvalPolicy
  if (value.sandbox != null) out.sandbox = value.sandbox
  if (value.wakeParent != null) {
    if (typeof value.wakeParent !== 'boolean')
      throw new ProtocolError(-32602, 'overrides.wakeParent 必须是布尔值')
    out.wakeParent = value.wakeParent
  }
  const worktree = flag(value.worktree, 'overrides.worktree')
  if (worktree !== undefined) out.worktree = worktree
  return out
}

/**
 * 答复提案的方法（accept、dismiss、answer、here、markHere）的提案号。带了 threadId 的核对提案是不是这个会话的，
 * 不是回参数不对；没有这个提案的照旧由后面各自报。不带（旧客户端）不核对
 */
function proposalIdOf(tree: SessionTree, fields: Record<string, unknown>): string {
  const id = requiredString(fields.proposalId, 'proposalId')
  const threadId = optional(fields.threadId, 'threadId')
  if (threadId === undefined) return id
  const owner = tree.proposal(id)?.threadId
  if (owner !== undefined && owner !== threadId)
    throw new ProtocolError(-32602, `提案 ${id} 不是会话 ${threadId} 的`)
  return id
}

/** 派不出来的原因（StartRefused）按参数不对回给客户端 */
async function refusedAsInvalid<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof StartRefused && error.kind === 'forbidden')
      throw Object.assign(new ProtocolError(-32600, error.message), {
        data: { litch: 'forbidden' },
      })
    if (error instanceof StartRefused) throw new ProtocolError(-32602, error.message)
    throw error
  }
}

export async function sessionTreeCall(
  tree: SessionTree,
  enabled: boolean,
  method: string,
  params: unknown,
  declared: boolean,
  uiLanguage: UiLanguage | null = null,
): Promise<unknown> {
  if (!enabled) throw new ProtocolError(-32602, `这台设备的设置里关掉了会话编排，${method} 用不了`)
  const fields = isObject(params) ? params : {}
  switch (method) {
    case SESSION_TREE_METHOD.reportSet: {
      if (!declared) throw new DeviceError('extensionRequired', 'sessionTree must be declared')
      if (typeof fields.reportParent !== 'boolean')
        throw new ProtocolError(-32602, 'reportParent 必须是布尔值')
      return tree.setReportParent(requiredString(fields.threadId, 'threadId'), fields.reportParent)
    }
    case SESSION_TREE_METHOD.ignoreQuestions: {
      if (!declared) throw new DeviceError('extensionRequired', 'sessionTree must be declared')
      if (
        !Array.isArray(fields.sourceIds) ||
        !fields.sourceIds.length ||
        fields.sourceIds.length > 1000 ||
        fields.sourceIds.some((id) => !isQuestionSourceId(id))
      )
        throw new ProtocolError(-32602, 'sourceIds 必须是问题来源标识数组')
      return tree.ignoreQuestions(
        requiredString(fields.threadId, 'threadId'),
        fields.sourceIds as string[],
      )
    }
    case AGY_ACCOUNT_HANDOVER:
      throw new DeviceError('unsupported', '请在 Antigravity 账号页切换当前账号，原会话可继续')
    case SESSION_TREE_METHOD.start: {
      const parentId = requiredString(fields.parentThreadId, 'parentThreadId')
      const refusal = tree.managers?.resets.refusal(parentId)
      if (refusal) throw new ProtocolError(-32600, refusal)
      if (tree.managers?.resets.held(parentId)) throw tree.managers.resets.busyError()
      const wakeParent = fields.wakeParent
      if (typeof wakeParent !== 'boolean')
        throw new ProtocolError(-32602, 'wakeParent 必须是布尔值')
      // 手动派出锁定父项目与目录：拒绝不同位置；兼容旧核心携带与当前父会话一致的值，但仍由服务端绑定。
      if (fields.projectId != null) {
        if (typeof fields.projectId !== 'string')
          throw new ProtocolError(-32602, 'projectId 必须是字符串')
        const parentProjectId = tree.host.workspaces.projectOf(parentId)
        if (!fields.projectId || fields.projectId !== parentProjectId)
          throw new ProtocolError(-32602, '手动派子会话不能修改项目，必须沿用父会话项目')
      }
      if (fields.cwd != null) {
        if (typeof fields.cwd !== 'string') throw new ProtocolError(-32602, 'cwd 必须是字符串')
        if (!fields.cwd)
          throw new ProtocolError(-32602, '手动派子会话不能修改目录，必须沿用父会话目录')
        const parentHarness = await tree.owner(parentId)
        const { config: parentConfig } = await parentSettings(tree, parentId, parentHarness)
        const parentThread = isObject(parentConfig?.thread) ? parentConfig.thread : null
        const parentCwd =
          (typeof parentConfig?.cwd === 'string' && parentConfig.cwd) ||
          (typeof parentThread?.cwd === 'string' && parentThread.cwd) ||
          null
        if (!sameDir(fields.cwd, parentCwd))
          throw new ProtocolError(-32602, '手动派子会话不能修改目录，必须沿用父会话目录')
      }
      const { threadId } = await refusedAsInvalid(() =>
        startChild(
          tree,
          parentId,
          {
            harness: optional(fields.harness, 'harness') ?? null,
            litchAgyAccountId: optional(fields.litchAgyAccountId, 'litchAgyAccountId') ?? null,
            model: optionalAllowEmpty(fields.model, 'model'),
            effort: optionalAllowEmpty(fields.effort, 'effort'),
            cwd: null,
            projectId: null,
            kind: kindOf(fields.kind),
            title: requiredString(fields.title, 'title'),
            prompt: requiredString(fields.prompt, 'prompt'),
            background: optional(fields.background, 'background') ?? null,
            wakeParent,
            permission: optional(fields.permission, 'permission') ?? null,
            approvalPolicy: fields.approvalPolicy,
            sandbox: fields.sandbox,
            worktree: flag(fields.worktree, 'worktree') ?? null,
            ...(uiLanguage ? { uiLanguage } : {}),
          },
          'user',
        ),
      )
      return { threadId }
    }
    case SESSION_TREE_METHOD.detach:
      tree.detach(requiredString(fields.threadId, 'threadId'))
      return {}
    case SESSION_TREE_METHOD.proposalList:
      return {
        proposals: tree.proposals(
          requiredString(fields.threadId, 'threadId'),
          fields.includeSettled === true,
        ),
      }
    case SESSION_TREE_METHOD.proposalCheckWorktree:
      return checkProposalWorktree(
        tree,
        proposalIdOf(tree, fields),
        fields.cwd === undefined
          ? undefined
          : typeof fields.cwd === 'string'
            ? fields.cwd
            : requiredString(fields.cwd, 'cwd'),
      )
    case SESSION_TREE_METHOD.proposalAccept: {
      const id = proposalIdOf(tree, fields)
      // 应答丢失、旧卡片或另一个客户端再点：已创建的子会话只返回原标识，不重复派出。
      const settled = tree.proposal(id)
      if (settled?.status === 'started' && settled.startedThreadId)
        return { threadId: settled.startedThreadId }
      const overrides = overridesOf(fields.overrides)
      const { threadId } = await refusedAsInvalid(() =>
        acceptProposal(tree, id, overrides, 'pending', 'user', uiLanguage),
      )
      return { threadId }
    }
    case SESSION_TREE_METHOD.proposalDismiss: {
      const id = proposalIdOf(tree, fields)
      if (tree.accepting.has(id)) throw new ProtocolError(-32602, `提案 ${id} 正在开始`)
      // 只对同一个已忽略结果幂等；已开始、撤回等不同结果仍返回真实拒绝原因。
      if (tree.proposal(id)?.status === 'dismissed') return {}
      tree.pendingProposal(id)
      tree.settleProposal(id, 'dismissed', null)
      return {}
    }
    case SESSION_TREE_METHOD.proposalAnswer: {
      if (!declared)
        throw new DeviceError(
          'extensionRequired',
          `${method} 只给握手时声明了 sessionTree 的连接用`,
          {
            method,
          },
        )
      const id = proposalIdOf(tree, fields)
      const choice = fields.choice
      if (choice !== 'session' && choice !== 'here')
        throw new ProtocolError(-32602, 'choice 只能是 session 或 here')
      tree.answerOffer(id, choice, flag(fields.worktree, 'worktree'))
      return {}
    }
    case SESSION_TREE_METHOD.proposalHere:
      tree.assertProposalHere(proposalIdOf(tree, fields))
      await restoreProposalSource(tree, proposalIdOf(tree, fields))
      tree.proposalHere(proposalIdOf(tree, fields), optional(fields.lead, 'lead'))
      return {}
    case SESSION_TREE_METHOD.proposalMarkHere:
      tree.assertProposalHere(proposalIdOf(tree, fields))
      await restoreProposalSource(tree, proposalIdOf(tree, fields))
      return {
        text: tree.proposalHere(proposalIdOf(tree, fields), optional(fields.lead, 'lead'), false),
      }
    case SESSION_TREE_METHOD.queuedNotesDeliver:
      return { delivered: await tree.deliver(requiredString(fields.threadId, 'threadId')) }
    default:
      throw new DeviceError('unsupported', `聚合面不支持 ${method}`, { method })
  }
}

async function restoreProposalSource(tree: SessionTree, id: string): Promise<void> {
  const proposal = tree.proposal(id)
  if (proposal?.status !== 'pending' || !tree.host.index.archived(proposal.threadId)) return
  if (!tree.restoreSource) throw new ProtocolError(-32602, '无法恢复来源会话')
  await tree.restoreSource(proposal.threadId)
}
