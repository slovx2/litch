import type { AcpAuthView } from '../../protocol/src/acp-controls.mjs'

export interface AgyAccountProof {
  view: AcpAuthView
  identity: unknown
  pid: number | undefined
}

/** 受限进程另有日志目录；启动前按本次配置记录起点，核验同一进程回答的 session/list。 */
export type AgyStartupGuard = (profile?: string) => ((proof: AgyAccountProof) => void) | undefined
