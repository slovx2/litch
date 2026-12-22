import { MANAGER_IDLE_COMPACT_EXTENSION } from '../../protocol/src/manager-idle-compact.mjs'
import { SKILL_ISOLATION_CAPABILITY } from '../../protocol/src/restricted-rules.mjs'
import { AGY_MANAGER_TAKEOVER } from '../../protocol/src/resume-tools.mjs'
import { CODEX_PROTOCOL_VERSION } from '../../shared/src/runtime-version.mjs'
import pkg from '../package.json' with { type: 'json' }
import type { AcpAgentId } from './agent.mjs'
import { agyNeedsReadback } from './agy-background.mjs'
import type { Catalog } from './catalog.mjs'
import { type AgentCapabilities, declarationFor } from './declaration.mjs'

// acpProtocol：ACP 的协议版本（initialize 里的 protocolVersion，是个整数），只认这一个，
// 和 protocol/versions.json 的 acpProtocol 一致（有测试核对）。ACP 不查 agent 自己的 CLI 版本：
// 能不能接只看握手时协议版本对不对、报了哪些能力。
export const versions = {
  protocol: CODEX_PROTOCOL_VERSION,
  node: '24.0.0',
  acpProtocol: 1,
  adapter: pkg.version,
} as const

/** 注入的 shell 可用，或旧版 agy 会启动可手动停止的结果看护时声明 stopBackground。 */
export function canStopBackground(
  id: AcpAgentId,
  caps: AgentCapabilities | null,
  backgroundShell: boolean,
): boolean {
  return backgroundShell || (id === 'agy' && agyNeedsReadback(caps?.agentInfo?.version))
}

/**
 * runtime/info 的应答（也是 --runtime-info 打出来的那一行）。engine 就是扮演的标识，命令行按它核对。
 * caps 是握手拿到的能力，拿不到（agent 起不来）时按什么都没有报。
 */
/** backgroundShell：注入的 shell 可用，或旧版 agy 会启动可手动停止的结果看护时声明 stopBackground；所有 ACP 都保留自发回合来历。 */
export function runtimeInfo(
  id: AcpAgentId,
  caps: AgentCapabilities | null,
  backgroundShell = false,
  catalog?: Catalog | null,
) {
  const declaration = declarationFor(id, caps, catalog)
  const stopBackground = canStopBackground(id, caps, backgroundShell)
  return {
    engine: id,
    protocolVersion: versions.protocol,
    nodeVersion: process.versions.node,
    // agent 在 initialize 里报的版本；不报的 agent 记成 unknown
    cliBuild: caps?.agentInfo?.version || 'unknown',
    // 同一个 clientUserMessageId 再发一遍回的是同一个回合（AcpServer.start）
    capabilities: [
      'submission.idempotency',
      ...(id === 'agy' && caps?.systemPromptAppend && caps.resume
        ? [AGY_MANAGER_TAKEOVER, SKILL_ISOLATION_CAPABILITY]
        : []),
    ],
    releaseReady: false,
    ...declaration,
    ...(id === 'agy'
      ? { extensions: [...(declaration.extensions ?? []), MANAGER_IDLE_COMPACT_EXTENSION] }
      : {}),
    ...(stopBackground ? { features: { ...declaration.features, stopBackground: true } } : {}),
  }
}
