import { mentionTitle } from '@litch/core'
import { useSyncExternalStore } from 'react'
import type { ManagerView } from '../../../core/src/model-manager.mts'
import { requestManagerSettings, requestManagers, requestTasks } from '../app/actions.ts'
import { reasonOf } from '../app/errors.ts'
import { markReadScope } from '../app/read.ts'
import type { Services } from '../app/services.tsx'
import { showToast } from '../app/toasts.tsx'
import { canMentionSession, mentionInComposer, subscribeMentionTarget } from '../composer/drafts.ts'
import type { Translator } from '../i18n/index.ts'

const NOOP_SUBSCRIBE = () => () => {}

/**
 * 订阅当前是否有可接收指定会话引用的输入区。
 * 普通对话传 enabled=false，零订阅且保持既有行为；启用时仅在输入区登记/切换/卸载导致本行布尔值翻转时重渲染。
 */
export function useCanMentionSession(
  enabled: boolean,
  deviceId: string,
  threadId: string,
): boolean {
  return useSyncExternalStore(enabled ? subscribeMentionTarget : NOOP_SUBSCRIBE, () =>
    enabled ? canMentionSession(deviceId, threadId) : true,
  )
}

export interface ManagerRowDispatchContext {
  channel: Services['channel']
  replica: Services['replica']
  manager: ManagerView
  t: Translator
  onStartRename(): void
  onError?(message: string): void
}

/** 统一向用户报告经理行动作的失败：组件提供行内错误槽时走槽，否则弹错误提示。 */
function reportError(ctx: ManagerRowDispatchContext, error: unknown): void {
  const text = ctx.t('session.failed', { reason: reasonOf(error, ctx.t) })
  if (ctx.onError) ctx.onError(text)
  else showToast({ id: 'manager-row-action', lifeMs: 6000, tone: 'err', text: () => text })
}

/** 提交经理改名：统一经 managers.update 写入，真实设备与模拟核心均同步更新经理名与会话标题。 */
export function renameManager(
  ctx: Pick<ManagerRowDispatchContext, 'channel' | 'manager' | 't' | 'onError'>,
  raw: string,
): Promise<boolean> {
  const name = raw.trim()
  if (!name || name === ctx.manager.name) return Promise.resolve(false)
  return ctx.channel
    .command('managers.update', {
      deviceId: ctx.manager.deviceId,
      managerId: ctx.manager.id,
      patch: { name },
    })
    .then(
      () => true,
      (error: unknown) => {
        reportError(ctx as ManagerRowDispatchContext, error)
        return false
      },
    )
}

/** 执行经理行菜单里的公共操作（经理树、最近/未读/本地分组、全部经理页共用）。返回 true 表示已处理。 */
export function executeManagerRowAction(id: string, ctx: ManagerRowDispatchContext): boolean {
  const { channel, replica, manager, t } = ctx
  if (id === 'markRead') {
    void markReadScope(channel, replica.store, manager.deviceId, manager.threadId).catch((error) =>
      reportError(ctx, error),
    )
    return true
  }
  if (id === 'quote') {
    const label = manager.name || t('manager.manager')
    const title = mentionTitle(label) || manager.threadId.slice(0, 8)
    if (
      !mentionInComposer({
        kind: 'session',
        deviceId: manager.deviceId,
        threadId: manager.threadId,
        title,
      })
    ) {
      showToast({ id: 'session-quote', lifeMs: 4000, text: (say) => say('session.quote.none') })
    }
    return true
  }
  if (id === 'schedule') {
    requestTasks({ view: 'new', deviceId: manager.deviceId, threadId: manager.threadId })
    return true
  }
  if (id === 'spawn') {
    requestManagers({
      view: 'spawn',
      deviceId: manager.deviceId,
      managerId: manager.id,
      sessionId: manager.threadId,
    })
    return true
  }
  if (id === 'rename') {
    ctx.onStartRename()
    return true
  }
  if (id === 'manager-settings') {
    requestManagerSettings({ deviceId: manager.deviceId, sessionId: manager.threadId })
    return true
  }
  return false
}
