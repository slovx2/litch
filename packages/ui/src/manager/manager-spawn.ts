// 经理手动派出工作线专用页的纯逻辑：继承经理有效派线配置、单次覆盖（不写回）、
// 防止跨引擎串设置、换型号清空旧强度、区分“省略（继承）”与“显式空串（目标引擎默认）”、
// 权限约束、仅可替换工具的同引擎 Claude Code 允许 fork，以及过期/重置/离线守卫。
import type {
  ComposeOptions,
  DeviceView,
  HarnessId,
  LineageKind,
  SandboxLevel,
  SessionSettings,
} from '@litch/core'
import type { ManagerView } from '../../../core/src/model-manager.mts'
import type { MessageKey } from '../i18n/index.ts'
import { isManagerResetting } from '../sidebar/row-actions.ts'
import { defaultSpawnTitle } from '../tree/spawn-form.ts'

/** 表单下拉哨兵：表示本次省略参数、由设备按经理/派线设置继承。绝不直接发给后端。 */
export const INHERIT_VALUE = '__inherit__'

/** 表单下拉哨兵：表示本次明确使用目标引擎默认，不回落经理或派线默认。 */
export const ENGINE_DEFAULT_VALUE = ''

export type ManagerSpawnFieldKey =
  | 'harness'
  | 'model'
  | 'effort'
  | 'sandbox'
  | 'kind'
  | 'title'
  | 'prompt'
  | 'background'
  | 'wake'
  | 'worktree'

export interface ManagerSpawnFields {
  harness: HarnessId
  /** INHERIT_VALUE=跟随继承，''=目标引擎默认（仅 fresh 有效），其余为具体模型 ID */
  model: string
  /** INHERIT_VALUE=跟随继承，''=目标引擎默认（仅 fresh 有效），其余为具体强度 ID */
  effort: string
  sandbox: SandboxLevel | ''
  kind: LineageKind
  title: string
  prompt: string
  background: string
  wake: boolean
  worktree: boolean
}

export interface ManagerInheritedDefaults {
  /** 省略参数时后端回落的来源：派线设置、经理自身设置，或目标引擎默认。 */
  source: 'dispatch' | 'manager' | 'engine'
  model: string | null
  effort: string | null
}

export type ManagerSpawnTarget = Pick<
  ManagerView,
  'id' | 'threadId' | 'harness' | 'model' | 'effort' | 'dispatch' | 'status' | 'reset'
>

/** 经理默认派线引擎：dispatch.harness 另设时取它，否则取经理自身 harness。 */
export const effectiveDispatchHarness = (
  manager: Pick<ManagerView, 'harness' | 'dispatch'>,
): HarnessId => manager.dispatch.harness || manager.harness

/**
 * 经理手动 fork 仅允许可替换动态工具的同引擎 Claude Code；
 * 未确认支持（含其他引擎、跨引擎、未声明 abilities.fork===true）时不展示。
 */
export function canManagerFork(
  managerHarness: HarnessId,
  targetHarness: HarnessId,
  device?: Pick<DeviceView, 'harnesses'> | null,
): boolean {
  if (managerHarness !== 'claude-code' || targetHarness !== 'claude-code') return false
  const info = device?.harnesses.find((entry) => entry.id === 'claude-code')
  return info?.state === 'ready' && info.abilities?.fork === true
}

/**
 * 计算选定 targetHarness 下，如果省略 model/effort 后端会回落到的默认配置：
 * - 与经理派线默认引擎一致：优先取 dispatch.model / dispatch.effort；若该引擎也是经理自身引擎，再回落经理实时设置/配置。
 * - 切回经理自身引擎（dispatch.harness 另设且本次选回 manager.harness）：回落经理自身实时设置/配置，不串旧 dispatch。
 * - 切到其他第三方引擎：不回落旧 dispatch 或经理自身设置，直接使用目标引擎默认。
 */
export function inheritedForHarness(
  manager: Pick<ManagerView, 'harness' | 'model' | 'effort' | 'dispatch'>,
  targetHarness: HarnessId,
  parentSettings?: Pick<SessionSettings, 'model' | 'effort'> | null,
): ManagerInheritedDefaults {
  const dispatchHarness = effectiveDispatchHarness(manager)
  const ownModel = parentSettings?.model ?? manager.model ?? null
  const ownEffort = parentSettings?.effort ?? manager.effort ?? null

  if (targetHarness === dispatchHarness) {
    const sameAsManager = targetHarness === manager.harness
    const model = manager.dispatch.model ?? (sameAsManager ? ownModel : null)
    const effort = manager.dispatch.effort ?? (sameAsManager ? ownEffort : null)
    const fromDispatch = Boolean(manager.dispatch.model || manager.dispatch.effort)
    return {
      source: fromDispatch ? 'dispatch' : model || effort ? 'manager' : 'engine',
      model,
      effort,
    }
  }

  if (targetHarness === manager.harness) {
    return {
      source: ownModel || ownEffort ? 'manager' : 'engine',
      model: ownModel,
      effort: ownEffort,
    }
  }

  return { source: 'engine', model: null, effort: null }
}

/** 标题留空时按任务首行非空文字生成默认标题，避免真实设备拒绝空标题。 */
export const resolveManagerSpawnTitle = defaultSpawnTitle

/** 经理手动派出页的初值：继承经理当前有效的派线引擎、模型、强度与工作树。 */
export function initialManagerSpawnFields(
  manager: ManagerSpawnTarget,
  parentSettings?: Pick<SessionSettings, 'model' | 'effort'> | null,
  worktrees = false,
): ManagerSpawnFields {
  const harness = effectiveDispatchHarness(manager)
  const inherited = inheritedForHarness(manager, harness, parentSettings)
  return {
    harness,
    model: inherited.model ? INHERIT_VALUE : ENGINE_DEFAULT_VALUE,
    effort: inherited.effort ? INHERIT_VALUE : ENGINE_DEFAULT_VALUE,
    sandbox: '',
    kind: 'fresh',
    title: '',
    prompt: '',
    background: '',
    wake: true,
    worktree: worktrees ? manager.dispatch.worktree : false,
  }
}

/**
 * 延迟到达的 parentSettings / worktrees 能力同步：绝不覆盖用户已经手动修改过的字段。
 */
export function syncManagerSpawnDefaults(
  fields: ManagerSpawnFields,
  dirty: ReadonlySet<ManagerSpawnFieldKey>,
  manager: ManagerSpawnTarget,
  parentSettings?: Pick<SessionSettings, 'model' | 'effort'> | null,
  worktrees = false,
): ManagerSpawnFields {
  let next = fields
  const inherited = inheritedForHarness(manager, fields.harness, parentSettings)

  if (
    !dirty.has('harness') &&
    !dirty.has('model') &&
    next.model === ENGINE_DEFAULT_VALUE &&
    inherited.model
  ) {
    next = { ...next, model: INHERIT_VALUE }
  }
  if (
    !dirty.has('harness') &&
    !dirty.has('model') &&
    !dirty.has('effort') &&
    next.effort === ENGINE_DEFAULT_VALUE &&
    inherited.effort
  ) {
    next = { ...next, effort: INHERIT_VALUE }
  }
  if (!dirty.has('worktree')) {
    const desired = worktrees ? manager.dispatch.worktree : false
    if (next.worktree !== desired) next = { ...next, worktree: desired }
  }
  return next
}

/** 切换引擎：清掉旧引擎的型号与强度，防跨引擎串设置；不支持 fork 时切回 fresh。 */
export function changeManagerSpawnHarness(
  fields: ManagerSpawnFields,
  nextHarness: HarnessId,
  manager: ManagerSpawnTarget,
  parentSettings?: Pick<SessionSettings, 'model' | 'effort'> | null,
  device?: Pick<DeviceView, 'harnesses'> | null,
): ManagerSpawnFields {
  const inherited = inheritedForHarness(manager, nextHarness, parentSettings)
  return {
    ...fields,
    harness: nextHarness,
    model: inherited.model ? INHERIT_VALUE : ENGINE_DEFAULT_VALUE,
    effort: inherited.effort ? INHERIT_VALUE : ENGINE_DEFAULT_VALUE,
    kind: canManagerFork(manager.harness, nextHarness, device) ? fields.kind : 'fresh',
  }
}

/** 切换上下文模式：fork 不支持显式空串清空，切到 fork 时将无效的 '' 归位为继承。 */
export function changeManagerSpawnKind(
  fields: ManagerSpawnFields,
  nextKind: LineageKind,
  inherited: ManagerInheritedDefaults,
): ManagerSpawnFields {
  if (nextKind === fields.kind) return fields
  if (nextKind !== 'fork') return { ...fields, kind: nextKind }
  const model =
    fields.model === ENGINE_DEFAULT_VALUE && inherited.model ? INHERIT_VALUE : fields.model
  const effort =
    fields.effort === ENGINE_DEFAULT_VALUE &&
    inherited.effort &&
    isInheritedModelChoice(model, inherited)
      ? INHERIT_VALUE
      : fields.effort
  return { ...fields, kind: 'fork', model, effort }
}

/** 模型未偏离当前引擎的继承默认（无继承模型时即 ''，有继承模型时即 INHERIT_VALUE）。 */
export const isInheritedModelChoice = (
  model: string,
  inherited: Pick<ManagerInheritedDefaults, 'model'>,
): boolean => model === (inherited.model ? INHERIT_VALUE : ENGINE_DEFAULT_VALUE)

/** 切换型号：一旦更换型号或改用目标引擎默认，立即清空旧强度，不遗留旧型号的强度选择。 */
export function changeManagerSpawnModel(
  fields: ManagerSpawnFields,
  nextModel: string,
  inherited: ManagerInheritedDefaults,
): ManagerSpawnFields {
  if (nextModel === fields.model) return fields
  return {
    ...fields,
    model: nextModel,
    effort:
      isInheritedModelChoice(nextModel, inherited) && inherited.effort
        ? INHERIT_VALUE
        : ENGINE_DEFAULT_VALUE,
  }
}

export type SpawnModelChoice = ComposeOptions['models'][number]

/** 当前表单选中的有效模型对象，用于渲染对应的强度选项。 */
export function resolveSelectedModel(
  fields: Pick<ManagerSpawnFields, 'model'>,
  inherited: ManagerInheritedDefaults,
  models: readonly SpawnModelChoice[],
): SpawnModelChoice | undefined {
  if (fields.model === INHERIT_VALUE) {
    return inherited.model
      ? models.find((entry) => entry.id === inherited.model)
      : models.find((entry) => entry.isDefault)
  }
  if (fields.model === ENGINE_DEFAULT_VALUE) {
    return models.find((entry) => entry.isDefault)
  }
  return models.find((entry) => entry.id === fields.model)
}

/**
 * 致命阻塞（缺失、换绑、收尾、结束、重置中、离线或不支持会话树）：
 * 出现这些状态时整页不可交互，表单应整体禁用。
 */
export function managerSpawnFatalBlocker(input: {
  manager: ManagerSpawnTarget | undefined
  expectedSessionId: string
  device: Pick<DeviceView, 'connection' | 'sessionTree'> | undefined
}): MessageKey | null {
  const { manager, expectedSessionId, device } = input
  if (!manager) return 'manager.spawn.missing'
  if (manager.threadId !== expectedSessionId) return 'manager.spawn.stale'
  if (manager.status === 'ending') return 'manager.endingNote'
  if (manager.status === 'ended') return 'manager.readOnly'
  if (isManagerResetting(manager)) return 'manager.resetApplying'
  if (device?.connection !== 'online') return 'manager.offline'
  if (!device.sessionTree) return 'manager.spawn.unsupported'
  return null
}

/**
 * 提交阻塞：在致命阻塞之外再检查目标引擎是否就绪。
 * 仅目标引擎暂不可用时属于可恢复状态，不应锁死引擎下拉，允许用户改选其他就绪引擎。
 */
export function managerSpawnBlocker(input: {
  manager: ManagerSpawnTarget | undefined
  expectedSessionId: string
  device: Pick<DeviceView, 'connection' | 'sessionTree' | 'harnesses'> | undefined
  targetHarness: HarnessId
}): MessageKey | null {
  const fatal = managerSpawnFatalBlocker(input)
  if (fatal) return fatal
  const target = input.device?.harnesses.find((entry) => entry.id === input.targetHarness)
  if (target?.state !== 'ready') return 'manager.harnessRequired'
  return null
}

/**
 * 构造经理手动派出的 session.spawn 参数（不含 deviceId 与 parentId）：
 * - 始终显式携带 harness（防止 dispatch.harness 另设时改回父引擎被误派）；
 * - 永不携带 workspaceId 与 cwd（隐藏且不可覆盖）；
 * - 仅在 fresh 下区分“省略（继承）”与“显式空串 ''（本次使用目标引擎默认）”；
 * - 不修改、不写回经理的 dispatch 配置。
 */
export function managerSpawnParams(
  fields: ManagerSpawnFields,
  manager: ManagerSpawnTarget,
  options: {
    parentSettings?: Pick<SessionSettings, 'model' | 'effort'> | null | undefined
    device?: Pick<DeviceView, 'harnesses' | 'worktrees'> | null | undefined
  } = {},
) {
  const { parentSettings, device } = options
  const kind: LineageKind = canManagerFork(manager.harness, fields.harness, device)
    ? fields.kind
    : 'fresh'
  const inherited = inheritedForHarness(manager, fields.harness, parentSettings)
  const prompt = fields.prompt.trim()
  const title = resolveManagerSpawnTitle(fields.title, prompt)
  const background = kind === 'fresh' ? fields.background.trim() : ''

  let modelParam: { model: string } | Record<string, never> = {}
  if (fields.model !== INHERIT_VALUE) {
    if (fields.model !== ENGINE_DEFAULT_VALUE) modelParam = { model: fields.model }
    else if (kind === 'fresh' && inherited.model !== null) modelParam = { model: '' }
  }

  let effortParam: { effort: string } | Record<string, never> = {}
  if (fields.effort !== INHERIT_VALUE) {
    if (fields.effort !== ENGINE_DEFAULT_VALUE) effortParam = { effort: fields.effort }
    else if (kind === 'fresh' && inherited.effort !== null) effortParam = { effort: '' }
  }

  return {
    kind,
    harness: fields.harness,
    title,
    prompt,
    ...(background ? { background } : {}),
    wakeParent: fields.wake,
    ...modelParam,
    ...effortParam,
    ...(fields.sandbox ? { sandbox: fields.sandbox } : {}),
    ...(device?.worktrees === true ? { worktree: fields.worktree } : {}),
  }
}
