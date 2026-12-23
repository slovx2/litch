import type {
  DeviceView,
  HarnessAbilities,
  LocalGroup,
  OrganizerView,
  SectionView,
  SessionSummary,
  WorkspaceView,
} from '@litch/core'
import type { ManagerView } from '../../../core/src/model-manager.mts'
import type { MessageKey } from '../i18n/index.ts'
import type { RowAction } from './RowMenu.tsx'

/** 菜单里“移到组 / 加入本地分组”那一屏最后的“新建…”选项标识。 */
export const NEW_SECTION = ':new'

export type RowMenuRole = 'session' | 'manager' | 'line'
export type RowMenuSurface = 'chat' | 'manager-tree' | 'manager-list'

export interface RowMenuPlace {
  index: number
  count: number
}

export type RowActionTranslator = (
  key: MessageKey,
  vars?: Record<string, string | number>,
) => string

export interface RowActionsInput {
  role: RowMenuRole
  surface: RowMenuSurface
  device:
    | Pick<DeviceView, 'connection' | 'organizable' | 'sessionTree' | 'reportControl'>
    | undefined
  /** 当前会话摘要。经理行在目录尚未到达时可为空，仍按经理视图构建有效操作。 */
  summary:
    | Pick<SessionSummary, 'pinned' | 'section' | 'workspaceId' | 'lineage' | 'worktree' | 'status'>
    | undefined
  /** 经理根对应的经理视图，或工作线所属的经理视图。 */
  manager?: Pick<ManagerView, 'status' | 'reset'> | undefined
  /** 所属 harness 当前不可用（offline 另判）。 */
  down: boolean
  can: Pick<HarnessAbilities, 'rename' | 'archive' | 'remove'> | null
  hasUnread: boolean
  schedulable: boolean
  /**
   * 当前是否存在可接收该会话引用的同设备其他对话输入区。
   * 仅约束经理根（manager）与经理工作线（line）；普通对话（session）保持既有行为不受此项影响。
   */
  canQuote?: boolean | undefined
  workspaces?: readonly Pick<WorkspaceView, 'id' | 'name' | 'color'>[]
  sections?: readonly Pick<SectionView, 'id' | 'name'>[]
  organizer?: Pick<OrganizerView, 'status' | 'groups'> | undefined
  localGroup?: Pick<LocalGroup, 'id' | 'name'> | undefined
  place?: RowMenuPlace | undefined
  t: RowActionTranslator
}

const RESETTING_PHASES = new Set(['waiting', 'summarizing', 'applying'])

/** 经理是否正处于重置流程（等待、摘要或应用阶段）。 */
export const isManagerResetting = (
  manager: Pick<ManagerView, 'reset'> | undefined | null,
): boolean => RESETTING_PHASES.has(manager?.reset?.phase ?? '')

/** 经理当前是否可被操作（活跃且非重置中）。 */
export const isManagerActionable = (
  manager: Pick<ManagerView, 'status' | 'reset'> | undefined | null,
): boolean => manager?.status === 'active' && !isManagerResetting(manager)

/** 统一判断“打开菜单的位置”：右键取指针位置，键盘菜单键落在行下方。 */
export function contextMenuPoint(
  event: Pick<MouseEvent, 'clientX' | 'clientY'>,
  box: Pick<DOMRect, 'left' | 'bottom'>,
): { x: number; y: number } {
  const keyed = event.clientX === 0 && event.clientY === 0
  return {
    x: keyed ? box.left + 24 : event.clientX,
    y: keyed ? box.bottom : event.clientY,
  }
}

function appendLocalAndOrder(
  actions: RowAction[],
  organizer: Pick<OrganizerView, 'status' | 'groups'> | undefined,
  localGroup: Pick<LocalGroup, 'id' | 'name'> | undefined,
  place: RowMenuPlace | undefined,
  t: RowActionTranslator,
): void {
  if (organizer?.status === 'ok') {
    actions.push({
      id: 'local',
      title: t('local.join'),
      choices: {
        title: t('local.join.title'),
        back: t('session.move.back'),
        options: [
          ...organizer.groups
            .filter((entry) => entry.id !== localGroup?.id)
            .map((entry) => ({ id: entry.id, title: entry.name })),
          { id: NEW_SECTION, title: t('local.join.new') },
        ],
      },
    })
    if (localGroup)
      actions.push({ id: 'unlocal', title: t('local.leave', { name: localGroup.name }) })
  }
  if (place && place.index > 0) actions.push({ id: 'up', title: t('section.up') })
  if (place && place.index < place.count - 1) actions.push({ id: 'down', title: t('section.down') })
}

/**
 * 统一构建桌面侧栏与经理列表行的“更多”菜单：
 * - 经理根（manager）：经理树/全部经理页不出置顶/分组/排序等对话树项；对话视图（最近/未读/本地分组）仅保留确有效的本地分组与快捷区排序；
 *   绝不出普通会话的归档、删除、设备置顶/分组/移动；派出与改名/定时/结束受活跃与非重置约束。
 * - 经理工作线（line）：已被核心排除出设备分组，故不出设备置顶/分组/移动；对话视图保留本地分组与快捷区排序，经理树不出任何组织/排序项；
 *   所属经理非活跃时隐藏派出与定时。
 * - 普通会话（session）：完整保留既有行为。
 */
export function buildRowActions(input: RowActionsInput): RowAction[] {
  const {
    role,
    surface,
    device,
    summary,
    manager,
    down,
    can,
    hasUnread,
    schedulable,
    canQuote = false,
    workspaces = [],
    sections = [],
    organizer,
    localGroup,
    place,
    t,
  } = input
  const deviceConnected = device?.connection === 'online'
  const online = deviceConnected && !down
  const actions: RowAction[] = []

  if (hasUnread) actions.push({ id: 'markRead', title: t('session.markRead') })

  if (role === 'manager') {
    const active = manager?.status === 'active'
    const actionable = isManagerActionable(manager)
    if (surface === 'chat') appendLocalAndOrder(actions, organizer, localGroup, place, t)
    if (online && canQuote) actions.push({ id: 'quote', title: t('session.quote') })
    if (online && schedulable && actionable)
      actions.push({ id: 'schedule', title: t('tasks.forSession') })
    if (online && device?.sessionTree && actionable)
      actions.push({ id: 'spawn', title: t('tree.spawnMenu') })
    if (deviceConnected && actionable) actions.push({ id: 'rename', title: t('session.rename') })
    if (deviceConnected && active)
      actions.push({ id: 'manager-settings', title: t('manager.settings') })
    return actions
  }

  if (summary?.lineage && device?.reportControl) {
    actions.push({
      id: 'report',
      title: t(summary.lineage.reportParent === false ? 'tree.report.resume' : 'tree.report.stop'),
      ...(deviceConnected ? {} : { disabled: t('tree.report.offline') }),
    })
  }

  // 普通会话在对话视图保留设备置顶/分组/项目移动；经理工作线已被核心从设备组排除，不出这些无效项。
  if (role === 'session' && surface === 'chat' && device?.organizable === true && summary) {
    if (summary.pinned) actions.push({ id: 'unpin', title: t('session.unpin') })
    else {
      if (summary.section)
        actions.push({
          id: 'unsection',
          title: t('session.unsection', { name: summary.section.name }),
        })
      actions.push({ id: 'pin', title: t('session.pin') })
    }
    actions.push({
      id: 'group',
      title: t('section.move'),
      choices: {
        title: t('section.move.title'),
        back: t('session.move.back'),
        options: [
          ...sections
            .filter((entry) => entry.id !== summary.section?.id || summary.pinned)
            .map((entry) => ({ id: entry.id, title: entry.name })),
          { id: NEW_SECTION, title: t('section.add') },
        ],
      },
    })
    const elsewhere = workspaces.filter((entry) => entry.id !== summary.workspaceId)
    if (online && elsewhere.length > 0) {
      actions.push({
        id: 'move',
        title: t('session.move'),
        choices: {
          title: t('session.move.title'),
          back: t('session.move.back'),
          options: elsewhere.map((entry) => ({
            id: entry.id,
            title: entry.name,
            wire: entry.color,
          })),
        },
      })
    }
  }

  if (surface === 'chat') appendLocalAndOrder(actions, organizer, localGroup, place, t)

  const ownerActive = role !== 'line' || !manager || manager.status === 'active'
  if (online && (role === 'session' || canQuote))
    actions.push({ id: 'quote', title: t('session.quote') })
  if (online && schedulable && ownerActive)
    actions.push({ id: 'schedule', title: t('tasks.forSession') })
  if (deviceConnected && device?.sessionTree) {
    if (online && ownerActive) actions.push({ id: 'spawn', title: t('tree.spawnMenu') })
    if (summary?.lineage) {
      actions.push({
        id: 'detach',
        title: t('tree.detach'),
        confirm: {
          title: t('tree.detach.title'),
          note: t('tree.detach.note'),
          yes: t('tree.detach.yes'),
          no: t('tree.dialog.cancel'),
        },
      })
    }
  }

  const tree = summary?.worktree
  if (online && tree && tree.state !== 'removed' && summary?.status !== 'running') {
    actions.push({
      id: 'worktree-remove',
      title: t('session.worktree.remove'),
      confirm: {
        title: t('session.worktree.remove.title'),
        note: t('session.worktree.remove.note', { branch: tree.branch }),
        yes: t('worktree.remove'),
        no: t('permission.confirm.no'),
      },
    })
  }

  if (online) {
    if (can?.rename !== false) actions.push({ id: 'rename', title: t('session.rename') })
    if (can?.archive !== false) actions.push({ id: 'archive', title: t('session.archive') })
    if (can?.remove !== false) {
      actions.push({
        id: 'delete',
        title: t('session.delete'),
        confirm: {
          title: t('session.delete.title'),
          note:
            tree && tree.state !== 'removed'
              ? t('session.delete.worktree', { branch: tree.branch })
              : t('session.delete.note'),
          yes: t('session.delete'),
          no: t('permission.confirm.no'),
        },
      })
    }
  }

  return actions
}
