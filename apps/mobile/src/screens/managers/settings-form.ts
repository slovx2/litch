// 手机新建经理与经理设置的纯逻辑：发给设备的新建参数、设置页的补丁和能不能保存。页面只管画和收输入。
import type { ManagerDraft, ManagerEdit, ManagerView } from '@litch/core'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
} from '../../../../../packages/protocol/src/manager.mjs'
import { managerPositiveInteger } from '../../../../../packages/protocol/src/manager-validation.mjs'
import type { IdleCompactCheck } from '../../../../../packages/ui/src/manager/idle-compact-draft.ts'
import { managerEditPatch } from '../../../../../packages/ui/src/manager/idle-compact-draft.ts'

/**
 * 新建参数。模型、强度只发用户明确选的（null 由设备按 harness 默认）；任务分配和通知取默认值，
 * 建好后在设置里改。界面固定发 blank 模板、空 scope，与桌面一致。
 */
export function newManagerDraft(input: {
  name: string
  cwd: string
  harness: string
  model: string | null
  effort: string | null
  permission: string | null
  rules: string
  firstTask: string
  account: string | undefined
}): ManagerDraft {
  return {
    name: input.name.trim(),
    cwd: input.cwd.trim(),
    harness: input.harness,
    model: input.model,
    effort: input.effort,
    permission: input.permission,
    template: 'blank',
    scope: '',
    rules: input.rules,
    firstTask: input.firstTask,
    ...(input.account ? { litchAgyAccountId: input.account } : {}),
    dispatch: { ...MANAGER_DEFAULT_DISPATCH },
    contact: { ...MANAGER_DEFAULT_CONTACT },
  }
}

export interface SettingsDraft {
  name: string
  rules: string
  dispatch: ManagerView['dispatch']
  contact: ManagerView['contact']
  /** 并行上限的输入框原文 */
  max: string
}

/**
 * 设置页的保存状态：补丁沿用桌面的 managerEditPatch（只改了空闲压缩时只发 idleCompact）；
 * 并行上限不是正整数、压缩数值越界时不能保存；什么都没改时也不能保存。
 */
export function managerSettingsSave(
  manager: Pick<ManagerView, 'name' | 'rules' | 'dispatch' | 'contact'>,
  draft: SettingsDraft,
  compact: IdleCompactCheck | null,
): { patch: ManagerEdit; changed: boolean; maxOk: boolean; ready: boolean } {
  const value = Number(draft.max.trim())
  const maxOk = draft.max.trim() !== '' && managerPositiveInteger(value)
  const form = {
    name: draft.name,
    rules: draft.rules,
    contact: draft.contact,
    dispatch: {
      ...draft.dispatch,
      maxRunningLines: maxOk ? value : draft.dispatch.maxRunningLines,
    },
  }
  const stamp = (fields: typeof form) =>
    JSON.stringify([fields.name, fields.rules, fields.dispatch, fields.contact])
  const changed = stamp(form) !== stamp(manager) || compact?.changed === true
  const compactOk = compact === null || compact.value !== null
  return {
    patch: managerEditPatch(manager, form, compact?.changed ? compact.value : null),
    changed,
    maxOk,
    ready: changed && maxOk && compactOk,
  }
}
