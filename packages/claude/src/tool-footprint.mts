// 这一次 CLI 进程里 Litch 自己的工具（动态工具、目标、权限申请）按组的数量和字节（toolLoading 扩展）。
// 只有数字，不含工具说明原文；诊断日志和会话详情都用它。
import type { ToolGroupFootprint } from '../../protocol/src/tool-loading.mjs'
import { addFootprint, toolDefinitionBytes } from './dynamic-tools.mjs'
import { goalToolList } from './goal-tools.mjs'
import { permissionToolList } from './permission-tools.mjs'
import type { ToolLoading } from './tool-loading.mjs'

export function toolFootprint(
  dynamic: ToolGroupFootprint[],
  context: { goalTools?: boolean; permissionTools?: boolean },
  loading: ToolLoading | undefined,
): ToolGroupFootprint[] {
  const groups = [...dynamic]
  const internal = (group: string, server: string, tools: ReturnType<typeof goalToolList>) => {
    for (const tool of tools)
      addFootprint(
        groups,
        group,
        toolDefinitionBytes(server, tool),
        tool._meta ? 'upfront' : 'onDemand',
      )
  }
  if (context.goalTools) internal('goal-tools', 'codex_harness_adapter_goal', goalToolList(loading))
  if (context.permissionTools)
    internal('permission-tools', 'codex_harness_adapter_permissions', permissionToolList(loading))
  return groups
}
