import { CLIENT_TOOL_NAMESPACE } from '../../protocol/src/client-tools.mjs'
import { sessionClientTools } from '../../protocol/src/client-tools-session.mjs'
import {
  deviceMachineEnabled,
  deviceToolSwitches,
} from '../../protocol/src/client-tools-settings.mjs'
import { TASKS_TOOLS } from '../../protocol/src/client-tools-tasks.mjs'
import { RESUME_TOOLS_CHANGED, RESUME_TOOLS_READ } from '../../protocol/src/resume-tools.mjs'
import {
  toolSummaryLanguageFromTools,
  type UiLanguage,
  withToolSummaryLanguage,
} from '../../protocol/src/tool-summary-language.mjs'
import { installSharedAutomationSkills } from '../../shared/src/automation-skills.mjs'
import { isAutomationSpec } from '../../shared/src/automation-tools.mjs'
import { attachAutomationGuides } from './session-client-tools.mjs'
import { isObject, UpstreamRpcError } from './wire.mjs'

const refreshed = new Set<string>([
  'litch_automation',
  CLIENT_TOOL_NAMESPACE.browser,
  CLIENT_TOOL_NAMESPACE.computer,
  CLIENT_TOOL_NAMESPACE.machine,
])
type Request = (method: string, params: unknown) => Promise<unknown>

/** 外部恢复、内部恢复和重启恢复共用；同会话的读、替换、确认串行执行。 */
export class ResumeTools {
  private closed = false
  private readonly pending = new Map<string, Promise<unknown>>()
  private readonly revisions = new Map<string, { instance: string; revision: number }>()
  constructor(
    privateValues: () => Record<string, unknown> | undefined,
    privateStore: { setTools(threadId: string, tools: unknown[]): void },
    privateRestricted: (threadId: string) => boolean,
    tasksEnabled: () => boolean = () => false,
    computerRouting: () => boolean = () => false,
  ) {
    this.values = privateValues
    this.store = privateStore
    this.restricted = privateRestricted
    this.tasksEnabled = tasksEnabled
    this.computerRouting = computerRouting
  }
  private readonly values: () => Record<string, unknown> | undefined
  private readonly store: { setTools(threadId: string, tools: unknown[]): void }
  private readonly restricted: (threadId: string) => boolean
  private readonly computerRouting: () => boolean
  private readonly tasksEnabled: () => boolean

  supports(harness: string, native: boolean): boolean {
    return !native && (harness === 'claude-code' || harness === 'pi' || harness === 'agy')
  }

  /** 恢复和经理重置共用；只更新常驻工具，角色与自定义定义保持原样。 */
  tools(harness: string, current: unknown[]): unknown[] {
    const values = this.values()
    const managedNames = new Set(refreshed)
    const manager = current.some(
      (tool) => isObject(tool) && tool.name === CLIENT_TOOL_NAMESPACE.manager,
    )
    if (manager) managedNames.add(CLIENT_TOOL_NAMESPACE.tasks)
    const managed = sessionClientTools(
      manager && this.tasksEnabled() ? [TASKS_TOOLS] : [],
      harness,
      deviceToolSwitches(values, harness),
      null,
      deviceMachineEnabled(values),
    ).filter((tool) => isObject(tool) && managedNames.has(String(tool.name)))
    if (managed.some(isAutomationSpec)) installSharedAutomationSkills()
    return attachAutomationGuides(
      [
        ...current.filter((tool) => !isObject(tool) || !managedNames.has(String(tool.name))),
        ...managed,
      ],
      false,
      this.computerRouting(),
    )
  }

  observe(method: string, params: unknown): void {
    if (this.closed) return
    if (method !== RESUME_TOOLS_CHANGED || !isObject(params)) return
    if (typeof params.threadId === 'string') this.remember(params.threadId, params, false)
  }

  private remember(id: string, snapshot: Record<string, unknown>, read: boolean): void {
    this.assertOpen()
    if (
      !Array.isArray(snapshot.dynamicTools) ||
      typeof snapshot.instance !== 'string' ||
      typeof snapshot.revision !== 'number'
    )
      throw new Error('工具快照缺少版本')
    const known = this.revisions.get(id)
    // 同一通知会从多个连接到达；迟到的副本和旧引擎实例不能把设备库改回去。
    if (
      known &&
      (known.instance === snapshot.instance ? known.revision >= snapshot.revision : !read)
    )
      return
    this.revisions.set(id, { instance: snapshot.instance, revision: snapshot.revision })
    this.store.setTools(id, snapshot.dynamicTools)
  }

  async resume(
    harness: string,
    params: Record<string, unknown>,
    request: Request,
    replaceTools = false,
  ): Promise<unknown> {
    const id = String(params.threadId ?? '')
    const key = `${harness}:${id}`
    const previous = this.pending.get(key)
    const work = (async () => {
      await previous?.catch(() => {})
      this.assertOpen()
      // 经理重置明确替换完整角色定义，也排在同一队列，不能和普通恢复互相覆盖。
      if (replaceTools) return request('thread/resume', params)
      const snapshot = await request(RESUME_TOOLS_READ, { threadId: id })
      if (!isObject(snapshot) || !Array.isArray(snapshot.dynamicTools))
        throw new Error('恢复会话时没有取得工具清单')
      this.remember(id, snapshot, true)
      // 恢复者携带的旧清单不作权威，角色和自定义工具始终取引擎的现有值。
      const { dynamicTools: _ignored, ...rest } = params
      if (
        snapshot.restricted ||
        params.ephemeral === true ||
        params.sandbox === 'read-only' ||
        params.permissions === ':read-only' ||
        (isObject(params.sandboxPolicy) && params.sandboxPolicy.type === 'readOnly') ||
        this.restricted(id)
      )
        return request('thread/resume', rest)
      const dynamicTools = this.tools(harness, snapshot.dynamicTools)
      const result = await request('thread/resume', { ...rest, dynamicTools })
      this.assertOpen()
      // 活动回合只记待生效；这里读取实际值，不能把尚未生效的请求写进 thread_tools。
      const applied = await request(RESUME_TOOLS_READ, { threadId: id })
      if (isObject(applied)) this.remember(id, applied, true)
      return result
    })()
    this.pending.set(key, work)
    try {
      return await work
    } finally {
      if (this.pending.get(key) === work) this.pending.delete(key)
    }
  }

  /**
   * 仅 agy 用户实际发送（含排队）前调用：在同会话串行队列中仅调整 litch_tool_summary。
   * 语言未变或为存量固化底座时静默跳过，绝不报错打断发送；不动其他工具与规则。
   */
  async syncToolSummary(
    harness: string,
    threadId: string,
    language: UiLanguage,
    request: Request,
  ): Promise<void> {
    if (harness !== 'agy' || !threadId) return
    const key = `${harness}:${threadId}`
    const previous = this.pending.get(key)
    const work = (async () => {
      await previous?.catch(() => {})
      if (this.closed) return
      let snapshot: unknown
      try {
        snapshot = await request(RESUME_TOOLS_READ, { threadId })
      } catch (error) {
        if (error instanceof UpstreamRpcError && (error.code === -32601 || error.code === -32004))
          return
        return
      }
      if (!isObject(snapshot) || !Array.isArray(snapshot.dynamicTools)) return
      if (this.closed) return
      this.remember(threadId, snapshot, true)
      // 存量固化底座会话（overlay !== true）不支持原地覆写系统指令，静默跳过不打断发送。
      if (snapshot.overlay !== true) return
      const currentLang = toolSummaryLanguageFromTools(snapshot.dynamicTools)
      if (currentLang === language) return
      const dynamicTools = withToolSummaryLanguage(snapshot.dynamicTools, language)
      try {
        await request('thread/resume', { threadId, excludeTurns: true, dynamicTools })
      } catch (error) {
        if (error instanceof UpstreamRpcError && (error.code === -32601 || error.code === -32004))
          return
        throw error
      }
      if (this.closed) return
      const applied = await request(RESUME_TOOLS_READ, { threadId }).catch(() => null)
      if (!this.closed && isObject(applied)) this.remember(threadId, applied, true)
    })()
    this.pending.set(key, work)
    try {
      await work
    } finally {
      if (this.pending.get(key) === work) this.pending.delete(key)
    }
  }

  /** 停止接收更新；已经排队或正在等待引擎的恢复在下一次续体中明确失败。 */
  close(): void {
    this.closed = true
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('设备已关闭，停止恢复工具清单')
  }
}
