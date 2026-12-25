import { backgroundShellEnabled } from '../../shared/src/background-shell.mjs'
import { BACKGROUND_SHELL_AGENTS, resolveAgent } from './agent.mjs'
import { AcpRuntime } from './runtime.mjs'
import { runtimeInfo } from './versions.mjs'

/** 只做 initialize，不查账号、不建会话。CLI 和协议错误留给命令行的环境诊断。 */
export async function probeRuntime(env: NodeJS.ProcessEnv) {
  const resolved = resolveAgent(env)
  const { id, home } = resolved.spec
  const runtime = new AcpRuntime(
    home,
    {
      request: async () => null,
      notification: () => {},
      closed: () => {},
    },
    env,
  )
  try {
    const agent = await runtime.agent(resolved)
    const shell = BACKGROUND_SHELL_AGENTS.has(id) && backgroundShellEnabled(env)
    return { ...runtimeInfo(id, agent.caps, shell), cliPath: resolved.cli }
  } finally {
    await runtime.close()
  }
}
