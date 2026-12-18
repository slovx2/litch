import type { AcpAuthView } from '../../protocol/src/acp-controls.mjs'

export interface AgyAccountProof {
  view: AcpAuthView
  identity: unknown
  pid: number | undefined
}

/** 启动前记录日志位置；握手后由同一进程回答 session/list，核验通过才可用。 */
export type AgyStartupGuard = () => (proof: AgyAccountProof) => void
