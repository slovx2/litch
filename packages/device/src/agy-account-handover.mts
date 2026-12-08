import { agyAccountOf, isAgyAccountId } from '../../protocol/src/agy-accounts.mjs'
import { ProtocolError, requiredString } from '../../shared/src/protocol-contract.mjs'
import type { EngineLink } from './engine-link.mjs'
import { currentPermission } from './session-permissions.mjs'
import type { SessionTree } from './session-tree.mjs'
import { isObject } from './wire.mjs'

/** 经理与普通会话共用新会话的账号归属核验；接班前旧线程不变。 */
export async function createAgySuccessor(
  link: EngineLink,
  account: string,
  params: Record<string, unknown>,
): Promise<any> {
  const created = await link.request('thread/start', { ...params, litchAgyAccountId: account })
  if (typeof created?.thread?.id !== 'string' || agyAccountOf(created.thread.id) !== account)
    throw new ProtocolError(-32603, 'Antigravity 接班会话的账号与确认项不符')
  return created
}

/** 普通会话接班和经理接班使用相同的新会话边界。这里只交用户确认的摘要，不转移会话关系。 */
export async function agyAccountHandover(
  tree: SessionTree,
  params: Record<string, unknown>,
): Promise<{ threadId: string }> {
  const source = requiredString(params.threadId, 'threadId')
  const summary = requiredString(params.summary, 'summary').trim()
  const account = params.litchAgyAccountId
  const previousAccount = agyAccountOf(source)
  if (!previousAccount || !isAgyAccountId(account) || account === previousAccount)
    throw new ProtocolError(-32602, '请选择另一个 Antigravity 账号')
  if (!summary || Array.from(summary).length > 6000)
    throw new ProtocolError(-32602, '交接摘要须为 1 至 6000 个字符')
  if (tree.managers?.store.forThread(source) || tree.managers?.resets.refusal(source))
    throw new ProtocolError(-32602, '请从经理设置发起经理接班')
  if ((await tree.owner(source)) !== 'agy')
    throw new ProtocolError(-32602, 'Antigravity 会话不存在')
  const link = await tree.link('agy')
  const original = await link.request('thread/resume', { threadId: source, excludeTurns: true })
  const permission = currentPermission(original)
  if (!permission || !isObject(original.thread) || typeof original.thread.cwd !== 'string')
    throw new ProtocolError(-32004, '无法核对原会话的权限或目录')
  if (isObject(original.thread.status) && original.thread.status.type === 'active')
    throw new ProtocolError(-32004, '请等原会话空闲后交接')
  const created = await createAgySuccessor(link, account, {
    cwd: original.thread.cwd,
    permissions: permission,
  })
  const candidate = created?.thread
  if (!isObject(candidate) || typeof candidate.id !== 'string')
    throw new ProtocolError(-32603, 'Antigravity 未返回新的会话')
  if (currentPermission(created) !== permission)
    throw new ProtocolError(-32603, '接班会话的账号或权限与本次确认不符')
  const threadId = candidate.id
  tree.noteSubscribed('agy', threadId)
  tree.host.index.see(
    { id: threadId, updatedAt: candidate.updatedAt, ephemeral: candidate.ephemeral },
    'agy',
  )
  const project = tree.host.workspaces.projectOf(source)
  if (project) tree.host.workspaces.adoptThread(threadId, project)
  tree.host.threadStarted('agy', candidate)
  const started = await link.request('turn/start', {
    threadId,
    input: [
      {
        type: 'text',
        text: `Reference summary approved by the user for this new session. Wait for their next instruction.\n\n${summary}`,
        text_elements: [],
      },
    ],
  })
  if (started?.turn?.id) tree.turnEvent('agy', 'turn/started', { threadId, turn: started.turn })
  return { threadId }
}
