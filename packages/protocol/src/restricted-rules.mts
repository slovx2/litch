// 只带 instructions 的内部命名空间，随线程工具快照持久化，不增加工具调用能力。
export const SKILL_ISOLATION_CAPABILITY = 'restricted.skillIsolation'
export const RESTRICTED_RULES = 'litch_restricted_rules'
export const ISOLATED_SKILLS = 'litch_isolated_skills'

export function isolatedSkills(tools: unknown): boolean {
  return (
    Array.isArray(tools) &&
    tools.some((tool) => tool?.type === 'namespace' && tool.name === ISOLATED_SKILLS)
  )
}

export interface ImServiceConfig {
  serviceId: string
  harness: string
  cwd: string
  enabled: boolean
  requireExternalAuthorizer?: boolean
  rules?: string
  skillDirs?: readonly string[]
  isolateUserSkills?: boolean
  permission?: ':read-only' | ':workspace'
  model?: string
  effort?: string
  allowedTools?: ('read_message' | 'reply')[]
  allowedApps?: string[]
  allowedDomains?: string[]
}
