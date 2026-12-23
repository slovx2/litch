import { CLIENT_TOOL_NAMESPACE } from '../../protocol/src/client-tools.mjs'
import { sessionClientTools } from '../../protocol/src/client-tools-session.mjs'
import {
  deviceMachineEnabled,
  deviceToolSwitches,
} from '../../protocol/src/client-tools-settings.mjs'
import { clientToolSpecs } from '../../protocol/src/client-tools-specs.mjs'
import { TASKS_TOOLS } from '../../protocol/src/client-tools-tasks.mjs'
import { EXTENSION } from '../../protocol/src/device.mjs'
import { taskCardsSettingKey } from '../../protocol/src/session-tree.mjs'
import {
  type UiLanguage,
  withoutToolSummarySpec,
  withToolSummaryLanguage,
} from '../../protocol/src/tool-summary-language.mjs'
import { installSharedAutomationSkills } from '../../shared/src/automation-skills.mjs'
import { isAutomationSpec, withAutomationGuide } from '../../shared/src/automation-tools.mjs'
import { DEVICE_CHROME_GUIDE, DEVICE_COMPUTER_USE_GUIDE } from './automation-guide.mjs'
import { managerTools, ruleSettings } from './manager-rules.mjs'
import { pruneRestrictedDynamicTools } from './restricted-session.mjs'
import { isObject } from './wire.mjs'

export function attachAutomationGuides(
  dynamicTools: unknown[],
  deviceChrome: boolean | undefined,
  deviceComputerUse: boolean | undefined,
): unknown[] {
  const guided = withAutomationGuide(dynamicTools)
  const needsChromeGuide =
    deviceChrome && dynamicTools.some((spec) => isObject(spec) && spec.name === 'litch_browser')
  const needsComputerGuide =
    deviceComputerUse &&
    dynamicTools.some((spec) => isObject(spec) && spec.name === 'litch_computer')
  if (!needsChromeGuide && !needsComputerGuide) return guided
  return guided.map((spec) => {
    if (!isObject(spec)) return spec
    if (needsChromeGuide && spec.name === 'litch_browser') {
      return {
        ...spec,
        instructions: [spec.instructions, DEVICE_CHROME_GUIDE].filter(Boolean).join('\n'),
      }
    }
    if (needsComputerGuide && spec.name === 'litch_computer') {
      return {
        ...spec,
        // 仅顶层调用带路由字段，批处理的子动作不能切换目标。
        ...(Array.isArray(spec.tools)
          ? {
              tools: spec.tools.map((tool: unknown) => {
                if (
                  !isObject(tool) ||
                  !isObject(tool.inputSchema) ||
                  !isObject(tool.inputSchema.properties)
                )
                  return tool
                return {
                  ...tool,
                  inputSchema: {
                    ...tool.inputSchema,
                    properties: {
                      ...tool.inputSchema.properties,
                      location: { type: 'string', enum: ['sessionDevice', 'controller'] },
                      deviceId: { type: 'string', minLength: 1 },
                    },
                  },
                }
              }),
            }
          : {}),
        instructions: [spec.instructions, DEVICE_COMPUTER_USE_GUIDE].filter(Boolean).join('\n'),
      }
    }
    return spec
  })
}

/** 设备所有新会话入口最后统一整理一次；不给不支持 clientTools 的引擎增加参数。 */
export function prepareSessionTools(
  params: Record<string, unknown>,
  harness: string,
  runtime: Record<string, unknown> | null,
  native: boolean,
  values: Record<string, unknown> | undefined,
  options: {
    tasks: boolean
    desktopNamespaces?: readonly string[]
    deviceChrome?: boolean
    deviceComputerUse?: boolean
    /** 受限会话：彻底硬裁剪 litch_sessions、litch_manager、litch_machine 及全局 IM 工具。 */
    restricted?: boolean
    /** 仅 agy 非受限新会话：按发起客户端生效语言设置/清除 litch_tool_summary。 */
    uiLanguage?: UiLanguage | null
  },
): Record<string, unknown> {
  if (params.ephemeral === true) return params
  if (!Array.isArray(runtime?.extensions) || !runtime.extensions.includes(EXTENSION.clientTools))
    return params
  let given = Array.isArray(params.dynamicTools) ? params.dynamicTools : []
  if (options.restricted) {
    const pruned = withoutToolSummarySpec(pruneRestrictedDynamicTools(given))
    const { dynamicTools: _given, ...rest } = params
    const dynamicTools = sessionClientTools(
      pruned,
      native ? 'codex' : harness,
      deviceToolSwitches(values, harness),
      null,
      // 受限会话硬禁止 litch_machine，不随设备全局开关注入。
      false,
    )
    const clean = withoutToolSummarySpec(pruneRestrictedDynamicTools(dynamicTools))
    if (clean.some(isAutomationSpec)) installSharedAutomationSkills()
    if (!clean.length) return rest
    return {
      ...rest,
      dynamicTools: attachAutomationGuides(clean, options.deviceChrome, options.deviceComputerUse),
    }
  }
  // 常驻工具与经理角色工具在同一新建入口汇合；按当前任务卡开关重拼角色定义，避免带回旧提卡提示。
  const role = given.find((spec) => isObject(spec) && spec.name === CLIENT_TOOL_NAMESPACE.manager)
  const manager =
    isObject(role) && typeof role.instructions === 'string' ? ruleSettings(role.instructions) : null
  if (manager) {
    const sessions = managerTools(manager, values?.[taskCardsSettingKey(harness)] !== false).find(
      (spec) => spec.name === CLIENT_TOOL_NAMESPACE.sessions,
    )
    if (sessions)
      given = given.map((spec) =>
        isObject(spec) && spec.name === CLIENT_TOOL_NAMESPACE.sessions ? sessions : spec,
      )
  }
  const names = new Set(given.filter(isObject).map((spec) => spec.name))
  const tools = [
    ...given,
    ...clientToolSpecs(
      (options.desktopNamespaces ?? []).filter(
        (name) =>
          names.has(CLIENT_TOOL_NAMESPACE.manager) &&
          name === CLIENT_TOOL_NAMESPACE.echo &&
          !names.has(name),
      ),
    ),
    ...(options.tasks &&
    names.has(CLIENT_TOOL_NAMESPACE.manager) &&
    !names.has(CLIENT_TOOL_NAMESPACE.tasks)
      ? [TASKS_TOOLS]
      : []),
  ]
  const assembled = sessionClientTools(
    tools,
    native ? 'codex' : harness,
    deviceToolSwitches(values, harness),
    null,
    deviceMachineEnabled(values),
  )
  const dynamicTools =
    !native && harness === 'agy' && options.uiLanguage != null
      ? withToolSummaryLanguage(assembled, options.uiLanguage)
      : assembled
  const { dynamicTools: _given, ...rest } = params
  if (dynamicTools.some(isAutomationSpec)) installSharedAutomationSkills()
  if (!dynamicTools.length) return rest
  return {
    ...rest,
    dynamicTools: attachAutomationGuides(
      dynamicTools,
      options.deviceChrome,
      options.deviceComputerUse,
    ),
  }
}
