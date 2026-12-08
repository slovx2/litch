/** 设备与引擎之间的内部工具核对，不转发给客户端。 */
export const RESUME_TOOLS_READ = 'litch/internal/thread/tools/read'
export const RESUME_TOOLS_CHANGED = 'litch/internal/thread/tools/changed'

export interface ResumeToolsSnapshot {
  dynamicTools: unknown[]
  restricted: boolean
  instance: string
  revision: number
}

/** ACP 已声明持久化系统提示与接回，能检查 fresh 经理会话；不代表可以原地刷新。 */
export const AGY_MANAGER_TAKEOVER = 'manager.takeover.agy-acp'
