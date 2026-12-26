// 标准 app-server 无对应字段的 ACP 控制。只能由声明 acpControls 的客户端显式调用。

import type { AcpAuthView } from '../../protocol/src/acp-controls.mjs'
import type { AgyAccountProof } from '../../shared/src/agy-account-proof.mjs'
import { ProtocolError, requiredString } from '../../shared/src/protocol-contract.mjs'
import { agyRpcFailure } from './agy-failure.mjs'
import { agyIdentity } from './agy-identity.mjs'
import { choices, configOptionParams } from './catalog.mjs'
import { AcpError } from './connection.mjs'
import { settings } from './envelope.mjs'
import type { AgentHandle } from './runtime.mjs'
import type { AcpServer } from './server.mjs'

export async function readAuth(s: AcpServer): Promise<AgyAccountProof> {
  if (s.workbuddy)
    return {
      pid: undefined,
      identity: null,
      view: {
        status: s.workbuddy.signedIn() ? 'signedIn' : 'signedOut',
        methods: [],
        logout: false,
        instruction: null,
      },
    }
  const agent = await s.runtime.agent()
  const result = await readAgentAuth(s, agent)
  if (s.agentId === 'agy' && !s.runtime.isCurrentAccount(agent)) {
    // 首次读取可能让 CLI 落下鉴权方式缓存。闲置进程退休后再核对一次，不采信旧进程。
    const current = await s.runtime.agent()
    if (current !== agent) return readAgentAuth(s, current)
  }
  return result
}

export async function readAgentAuth(
  s: AcpServer,
  agent: AgentHandle,
  current = () => s.runtime.isCurrentAccount(agent),
): Promise<AgyAccountProof> {
  let status: AcpAuthView['status'] = 'unknown'
  let issue: AcpAuthView['issue']
  let identity = agent.accountIdentity
  let conflict = false
  // 列表只读。运行时换代后，旧进程的结果不能代表新登录。
  if (s.agentId === 'agy' && agent.caps.list) {
    try {
      const page = await agent.connection.request('session/list', {}, 10000)
      if (current()) {
        const observed = agyIdentity(page)
        const existing = identity
        conflict = (['subject', 'id', 'email'] as const).some(
          (field) => existing?.[field] && observed[field] && existing[field] !== observed[field],
        )
        identity = { ...identity, ...observed }
        status = 'signedIn'
        const verification = s.verificationFor(agent)
        if (verification) issue = { kind: 'verificationRequired', text: verification }
      }
    } catch (error) {
      if (!(error instanceof AcpError)) throw error
      const failure = agyRpcFailure(error)
      if (failure.kind === 'verification') {
        if (current()) issue = { kind: 'verificationRequired', text: failure.text }
      } else if (failure.kind === 'authentication') {
        if (current()) {
          status = 'signedOut'
          issue = { kind: 'authenticationRequired', text: failure.text }
        }
      } else throw new ProtocolError(-32603, failure.text)
    }
  }
  return {
    pid: agent.child.pid,
    view: {
      status,
      ...(issue ? { issue } : {}),
      methods:
        s.agentId === 'agy'
          ? agent.caps.authMethods.filter((entry) => entry.id === 'oauth-personal')
          : agent.caps.authMethods,
      logout: agent.caps.logout,
      instruction: s.agentId === 'agy' ? 'agy acp --login' : null,
    },
    identity:
      status === 'signedIn' ? { ...identity, ...(conflict ? { conflict: true } : {}) } : null,
  }
}

export async function control(s: AcpServer, method: string, params: any): Promise<unknown> {
  if (method === 'litch/acp/auth/read') return (await readAuth(s)).view
  const agent = await s.runtime.agent()
  if (method === 'litch/acp/auth/authenticate') {
    const id = requiredString(params.methodId, 'methodId')
    const choice = agent.caps.authMethods.find((entry) => entry.id === id)
    if (choice?.type !== 'agent')
      throw new ProtocolError(
        -32602,
        '只能 authenticate agent 已声明的 agent 类型鉴权方式；terminal 类型需用户在终端完成',
      )
    // 本机、远程设备一律走复制链接；浏览器由客户端上的用户打开。
    if (s.agentId === 'agy') return { login: await s.startTerminalLogin(id) }
    // 不传 key、token 或任意用户附加字段；登录交给 agent 自己完成。
    await s.ask(agent, 'authenticate', { methodId: id })
    return {}
  }
  if (method === 'litch/acp/auth/continue') {
    if (s.agentId !== 'agy') throw new ProtocolError(-32601, '只有 agy 支持终端登录回填')
    const attemptId = requiredString(params.attemptId, 'attemptId')
    const code = requiredString(params.authorizationCode, 'authorizationCode')
    await s.continueTerminalLogin(attemptId, code)
    return {}
  }
  if (method === 'litch/acp/auth/cancel') {
    if (s.agentId === 'agy') s.cancelTerminalLogin(requiredString(params.attemptId, 'attemptId'))
    return {}
  }
  if (method === 'litch/acp/auth/logout') {
    if (!agent.caps.logout) throw new ProtocolError(-32601, 'agent 没有声明 logout')
    await s.ask(agent, 'logout', {})
    s.accountChanged()
    return {}
  }
  if (!['litch/acp/config/read', 'litch/acp/config/set'].includes(method))
    throw new ProtocolError(-32601, `未知 ACP 控制方法 ${method}`)
  const live = await s.load(requiredString(params.threadId, 'threadId'))
  if (method.endsWith('/read')) {
    if (s.workbuddy && !live.running && !live.projection.thread.ephemeral) await s.attach(live)
    return { configOptions: live.projection.configOptions ?? [] }
  }
  if (live.running) throw new ProtocolError(-32004, 'ACP 配置在回合结束后才能修改')
  await s.attach(live)
  const configId = requiredString(params.configId, 'configId')
  const option = live.projection.configOptions?.find((entry) => entry.id === configId)
  if (!option || (option.type !== 'select' && option.type !== 'boolean'))
    throw new ProtocolError(-32602, 'agent 没有声明这个可编辑配置项')
  if (
    option.type === 'boolean'
      ? typeof params.value !== 'boolean'
      : !choices(option).some((entry) => entry.value === params.value)
  )
    throw new ProtocolError(-32602, '配置值不在 agent 声明范围内')
  const result = await s.ask(
    agent,
    'session/set_config_option',
    configOptionParams(s.agentId, params.threadId, configId, params.value),
  )
  if (!Array.isArray(result?.configOptions))
    throw new ProtocolError(-32603, 'agent 未返回完整 configOptions')
  live.projection.configOptions = result.configOptions
  s.persistCatalog(live)
  s.notify(params.threadId, 'thread/settings/updated', { threadSettings: settings(s, live) })
  return { configOptions: result.configOptions }
}
