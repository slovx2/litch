// 会话走 ACP v1；它刻意不提供 authenticate。只在用户发起登录/退出时开独立的官方托管认证连接。
import { spawn } from 'node:child_process'
import type { HarnessAuthStep } from '../../protocol/src/harness-config.mjs'
import { resolveAgent } from './agent.mjs'
import { AcpConnection, HandlerError } from './connection.mjs'
import { elicitationUrl } from './elicitation.mjs'
import { versions } from './versions.mjs'
import { type Region, workbuddyEnvironment } from './workbuddy-profile.mjs'

function browserStep(value: unknown): HarnessAuthStep {
  const url = elicitationUrl(value)
  if (
    url.protocol !== 'https:' ||
    url.hash ||
    url.port ||
    !/(^|\.)(codebuddy\.(ai|cn)|tencent\.com|workbuddy\.(cn|com|link))$/i.test(url.hostname) ||
    [...url.searchParams.keys()].some((key) =>
      /^(access_token|refresh_token|id_token|api_key)$/i.test(key),
    )
  )
    throw new HandlerError(-32602, '无效的 WorkBuddy 登录地址')
  const redirect = url.searchParams.get('redirect_uri')
  const target = redirect ? URL.parse(redirect) : null
  const callbackPort =
    target &&
    target.protocol === 'http:' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) &&
    target.port
      ? Number(target.port)
      : null
  return { kind: 'openUrl', url: url.href, callbackPort, message: null }
}

export async function managedAuth(
  home: string,
  source: NodeJS.ProcessEnv,
  region: Region,
  signal: AbortSignal,
  open?: (step: HarnessAuthStep) => void,
) {
  const [command, ...args] = resolveAgent(source).argv as [string, ...string[]]
  const child = spawn(command, [...args, '--acp-version', 'v2'], {
    cwd: home,
    env: workbuddyEnvironment(home, source, region),
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  })
  let accepting = false
  let deadline: NodeJS.Timeout | undefined
  const connection = new AcpConnection(child.stdout, child.stdin, {
    notification: () => {},
    request: async (method, params) => {
      if (
        !open ||
        !accepting ||
        signal.aborted ||
        method !== 'elicitation/create' ||
        params.mode !== 'url' ||
        !params.elicitationId
      )
        return { action: 'cancel' }
      accepting = false
      try {
        const step = browserStep(params.url)
        clearTimeout(deadline)
        open(step)
        return { action: 'accept' }
      } catch {
        return { action: 'decline' }
      }
    },
  })
  const fail = () => connection.close(new Error('WorkBuddy 认证已结束'))
  child.once('error', fail)
  child.once('exit', fail)
  signal.addEventListener('abort', fail, { once: true })
  try {
    signal.throwIfAborted()
    const hello = await connection.request(
      'initialize',
      {
        protocolVersion: 1,
        clientInfo: { name: 'litch', version: versions.adapter },
        capabilities: { agent: { elicitation: { form: {}, url: {} } } },
      },
      15000,
    )
    if (
      hello.protocolVersion !== 1 ||
      !hello.authMethods?.some((m: any) => m.type === 'agent' && m.methodId === region) ||
      !hello.capabilities?.agent?.auth?.status
    )
      throw new Error('WorkBuddy 不支持账号管理')
    connection.notify('initialized', {})
    accepting = !!open
    if (open) deadline = setTimeout(fail, 30000).unref()
    await connection.request(
      open ? 'auth/login' : 'auth/logout',
      open ? { methodId: region } : {},
      open ? 600000 : 30000,
    )
    // 状态 RPC 只用于确认本次主动操作，不用于账号页读状态。
    const status = await connection.request('auth/status', {}, 10000)
    if (status?.state !== (open ? 'authenticated' : 'unauthenticated'))
      throw new Error('WorkBuddy 认证未完成')
  } finally {
    clearTimeout(deadline)
    signal.removeEventListener('abort', fail)
    fail()
    child.stdin.end()
    const kill = setTimeout(() => child.kill(), 2000).unref()
    child.once('exit', () => clearTimeout(kill))
  }
}
