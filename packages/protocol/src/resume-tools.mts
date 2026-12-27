/** 设备与引擎之间的内部工具核对，不转发给客户端。 */
export const RESUME_TOOLS_READ = 'litch/internal/thread/tools/read'
export const RESUME_TOOLS_CHANGED = 'litch/internal/thread/tools/changed'

export interface ResumeToolsSnapshot {
  dynamicTools: unknown[]
  restricted: boolean
  instance: string
  revision: number
  /** 仅 agy：该会话以空底座创建，支持 TurnOverlay 原地热更与换进程重挂 MCP。 */
  overlay?: boolean
  /** 仅 agy：经理工具桥已读取工具清单且规则已注入。 */
  managerConfirmed?: boolean
  /** 仅共享 ACP：路由核验候选经理时实际生效的订阅账号。 */
  litchAgyAccountId?: string
  activePermissionProfile?: unknown
  approvalPolicy?: unknown
}

/** ACP 已声明系统提示追加与接回，可核验经理会话并在空底座会话上支持原地刷新。 */
export const AGY_MANAGER_TAKEOVER = 'manager.takeover.agy-acp'

/** WorkBuddy 可接回会话并通过 HTTP MCP 挂载私人助手工具，审批模式取自权限预设。 */
export const WORKBUDDY_ASSISTANT_MODES = 'manager.assistant.workbuddy-modes'
