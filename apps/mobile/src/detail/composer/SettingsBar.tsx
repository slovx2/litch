// 对话参数：模型、强度、速度、权限预设、计划模式。可选值全部来自设备，这里只管显示和交回改动
// （会话里走 session.configure 立即保存，之后的各类回合沿用；新建会话页记着，建会话时一起发）。
// 逻辑在 useComposeSettings：输入框的“+”面板（ComposeBox）列成带当前值的几行；定时任务的表单仍是一排片（SettingsBar）。
// 规矩照桌面端（packages/ui/src/composer/SettingsBar.tsx）：换模型时没有现在那一档强度就换成它的默认档；
// 会话建好之后换不了的那几档权限只在新建时能选；声明了要确认的那一档切过去之前先问一句。
import {
  type ComposeOptions,
  type ContextUsage,
  type PermissionPreset,
  type SessionSettings,
  STANDARD_SPEED,
  shownEffort,
  shownSpeed,
} from '@litch/core'
import { type ReactNode, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useServices } from '../../shell/services'
import { useT } from '../../ui/i18n'
import { Icon } from '../../ui/kit/Icon'
import { Confirm } from '../../ui/kit/overlays'
import { useTheme } from '../../ui/theme'
import { effortTitle, permissionText } from './labels'
import { type PickerOption, PickerSheet } from './PickerSheet'
import { type ProjectPermissionController, useProjectPermission } from './project-permission'

type Open = 'model' | 'effort' | 'speed' | 'permission' | null

/** 快速档在原生 codex 里的标识（上游 ServiceTier::Fast 发的是 priority，老写法是 fast）：按界面的语言叫它 */
const FAST_SPEEDS = new Set(['priority', 'fast'])

function Chip({
  label,
  spoken,
  onPress,
  testID,
}: {
  label: string
  /** 读屏名称“设置名：值”；片上只写值 */
  spoken?: string
  onPress?(): void
  testID?: string
}) {
  const theme = useTheme()
  const { c } = theme
  return (
    <Pressable
      accessibilityRole="button"
      {...(spoken ? { accessibilityLabel: spoken } : {})}
      disabled={!onPress}
      onPress={onPress}
      testID={testID}
      hitSlop={4}
      style={({ pressed }) => [
        styles.chip,
        {
          borderColor: c.line2,
          borderRadius: theme.radius.s,
          backgroundColor: pressed ? c.press : 'transparent',
        },
      ]}
    >
      <Text numberOfLines={1} style={[styles.chipText, { color: onPress ? c.ink : c.ink3 }]}>
        {label}
      </Text>
      {/* 点了出选择单：值后面一个下箭头 */}
      {onPress ? <Icon name="down" size={12} color={c.ink3} /> : null}
    </Pressable>
  )
}

/**
 * 计划模式的开关：前面一个小拨块，后面是名字。关着拨块在左、灰的；开着拨块在右、底是强调色，名字也是。
 * 不做成和别的选择一样的片：光看底栏上有“计划”两个字分不出开没开（别的产品里出现计划标识就是开着）
 */
function PlanSwitch({ on, onPress }: { on: boolean; onPress(): void }) {
  const t = useT()
  const theme = useTheme()
  const { c } = theme
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
      accessibilityLabel={t('composer.plan')}
      accessibilityHint={t(on ? 'composer.plan.on' : 'composer.plan.off')}
      onPress={onPress}
      testID="settings:plan"
      hitSlop={4}
      style={({ pressed }) => [
        styles.chip,
        styles.mode,
        {
          borderColor: on ? c.line3 : c.line2,
          borderRadius: theme.radius.s,
          backgroundColor: pressed ? c.press : 'transparent',
        },
      ]}
    >
      <View
        style={[
          styles.track,
          {
            // 开关在有圆角的皮肤里是胶囊形
            borderRadius: theme.radius.s ? 999 : 0,
            borderColor: on ? c.accentSolid : c.line3,
            backgroundColor: on ? c.accentSolid : c.sunken,
            alignItems: on ? 'flex-end' : 'flex-start',
          },
        ]}
      >
        <View
          style={[
            styles.knob,
            { borderRadius: theme.radius.s ? 999 : 0, backgroundColor: on ? c.onAccent : c.ink3 },
          ]}
        />
      </View>
      <Text numberOfLines={1} style={[styles.chipText, { color: on ? c.accent : c.ink3 }]}>
        {t('composer.plan')}
      </Text>
    </Pressable>
  )
}

export interface SettingsProps {
  projectPermission?: ProjectPermissionController | undefined
  deviceId?: string | undefined
  harness?: string | undefined
  cwd?: string | null | undefined
  options: ComposeOptions | null
  settings: SessionSettings
  usage?: ContextUsage | null
  /** 这是在新建会话：会话建好之后换不了的那几档权限这时可以选 */
  fresh?: boolean
  /** 给了的话上下文用量能点，打开用量页（上下文、账号额度） */
  onUsage?(): void
  onChange(patch: Partial<SessionSettings>): void
}

/** 一项可选的参数：名字、现在的值，点了打开它的选择单 */
export interface SettingEntry {
  id: 'model' | 'effort' | 'speed' | 'permission'
  title: string
  value: string
  testID: string
  open(): void
}

export interface ComposeSettings {
  entries: SettingEntry[]
  /** 计划模式：设备不支持时是 null */
  plan: { on: boolean; toggle(): void } | null
  /** 上下文用了百分之几；不知道是 null */
  percent: number | null
  /** 写出来的占比（“42%”）；压缩后的估计前面加“~”。percent 是 null 时是 null */
  percentText: string | null
  /** 各项的选择单、权限确认框和出错的那句，挂在页面里 */
  pickers: ReactNode
}

const NO_SETTINGS: SettingsProps = {
  options: null,
  settings: { model: null, effort: null, speed: null, permission: null, mode: null },
  onChange: () => {},
}

/** 上下文用了百分之几；窗口大小不知道时是 null */
export function usagePercent(usage: ContextUsage | null | undefined): number | null {
  return usage?.windowTokens && usage.windowTokens > 0
    ? Math.min(100, Math.round((usage.usedTokens / usage.windowTokens) * 100))
    : null
}

/** props 是 null：这个输入框没有对话参数（只列“添加图片”） */
export function useComposeSettings(props: SettingsProps | null): ComposeSettings {
  const {
    deviceId = '',
    harness = '',
    cwd,
    options,
    settings,
    usage,
    fresh,
    onChange,
    projectPermission,
  } = props ?? NO_SETTINGS
  const t = useT()
  const theme = useTheme()
  const ownProject = useProjectPermission(
    useServices(),
    projectPermission ? '' : deviceId,
    cwd,
    harness,
    options,
  )
  const project = projectPermission ?? ownProject
  const applyPermission = (id: string) => {
    void project.save(id, true, !fresh).then((saved) => {
      if (saved) onChange({ permission: id })
    })
  }
  const [open, setOpen] = useState<Open>(null)
  const [asking, setAsking] = useState<{ preset: PermissionPreset; title: string } | null>(null)
  const percent = usagePercent(usage)
  const percentText = percent === null ? null : `${usage?.estimated ? '~' : ''}${percent}%`
  if (!options) return { entries: [], plan: null, percent, percentText, pickers: null }
  const model = options.models.find((entry) => entry.id === settings.model)
  const effort = model ? shownEffort(settings.effort, model) : null
  // 没选过的时候用的是模型自己的默认档（有的模型默认就是快速）
  const speed = model && model.speeds.length > 0 ? shownSpeed(settings.speed, model) : null
  // 标准不在对面给的清单里：明着选它要发 default，不然用的是模型的默认档。
  // 几张单子都只列名字，不带说明（桌面同样）；只有选不了的那一项在名字下面写为什么
  const speedOptions: PickerOption[] = model
    ? [
        { id: STANDARD_SPEED, title: t('composer.speed.standard') },
        ...model.speeds.map((entry) =>
          FAST_SPEEDS.has(entry.id)
            ? { id: entry.id, title: t('composer.speed.fast') }
            : { id: entry.id, title: entry.title },
        ),
      ]
    : []
  const speedTitle = speedOptions.find((entry) => entry.id === speed)?.title ?? speed
  // 只有一档的（没得选）：它就是现在这一档，对面没说也这样显示
  const sole = options.permissions.length === 1 ? options.permissions[0]?.id : undefined
  const permission = settings.permission ?? sole ?? null
  const currentPreset = options.permissions.find((entry) => entry.id === permission)

  const pickModel = (id: string) => {
    const next = options.models.find((entry) => entry.id === id)
    // 现在用的本来就是模型的默认档（强度是 null）的，换了模型还跟着新模型的默认档走。
    // 新模型一档也没得选的，不发强度（它报的默认档对面不一定认）
    const keep =
      settings.effort === null || next?.efforts.some((entry) => entry.id === settings.effort)
    const fallback = next?.efforts.length ? next.defaultEffort : null
    onChange({ model: id, ...(keep || !fallback ? {} : { effort: fallback }) })
  }
  const pickPermission = (id: string) => {
    const preset = options.permissions.find((entry) => entry.id === id)
    if (!preset) return
    if (preset.confirm && !project.confirmed(id))
      setAsking({ preset, title: permissionText(t, preset).title })
    else applyPermission(id)
  }
  const permissionOptions: PickerOption[] = options.permissions.map((preset) => {
    const text = permissionText(t, preset)
    const locked = (!fresh && !preset.switchable && preset.id !== permission) || project.saving
    return {
      id: preset.id,
      title: text.title,
      note: locked
        ? t(
            project.loading
              ? 'permission.project.loading'
              : project.saving
                ? 'permission.project.saving'
                : 'permission.newOnly',
          )
        : null,
      disabled: locked,
    }
  })
  const plan = settings.mode === 'plan'
  const modelTitle =
    model?.title ??
    (settings.model && options.hiddenTitles?.[settings.model]) ??
    settings.model ??
    t('composer.model')
  const entries: SettingEntry[] = [
    ...(options.models.length > 0
      ? [
          {
            id: 'model' as const,
            title: t('composer.model'),
            value: modelTitle,
            testID: 'settings:model',
            open: () => setOpen('model'),
          },
        ]
      : []),
    ...(model && model.efforts.length > 0
      ? [
          {
            id: 'effort' as const,
            title: t('composer.effort'),
            value: effort ? effortTitle(t, effort) : t('composer.effort'),
            testID: 'settings:effort',
            open: () => setOpen('effort'),
          },
        ]
      : []),
    ...(speed !== null
      ? [
          {
            id: 'speed' as const,
            title: t('composer.speed'),
            value: speedTitle ?? '',
            testID: 'settings:speed',
            open: () => setOpen('speed'),
          },
        ]
      : []),
    ...(options.permissions.length > 0
      ? [
          {
            id: 'permission' as const,
            title: t('composer.permission'),
            value: currentPreset
              ? permissionText(t, currentPreset).title
              : t('composer.permission'),
            testID: 'settings:permission',
            open: () => setOpen('permission'),
          },
        ]
      : []),
  ]
  const pickers = (
    <>
      <PickerSheet
        visible={open === 'model'}
        title={t('composer.model')}
        value={settings.model}
        search={t('composer.modelSearch')}
        // 只列名字，不带简介：清单长的时候一眼找得到（所有 harness 一样）
        options={options.models.map((entry) => ({ id: entry.id, title: entry.title }))}
        onPick={pickModel}
        onClose={() => setOpen(null)}
      />
      <PickerSheet
        visible={open === 'effort'}
        title={t('composer.effort')}
        value={effort}
        options={(model?.efforts ?? []).map((entry) => ({
          id: entry.id,
          title: effortTitle(t, entry.id),
        }))}
        onPick={(id) => onChange({ effort: id })}
        onClose={() => setOpen(null)}
      />
      <PickerSheet
        visible={open === 'speed'}
        title={t('composer.speed')}
        value={speed}
        options={speedOptions}
        onPick={(id) => onChange({ speed: id })}
        onClose={() => setOpen(null)}
      />
      <PickerSheet
        visible={open === 'permission'}
        reselect
        title={t('composer.permission')}
        value={permission}
        options={permissionOptions}
        onPick={pickPermission}
        onClose={() => setOpen(null)}
      />
      <Confirm
        visible={asking !== null}
        title={t('permission.confirm.title', { name: asking?.title ?? '' })}
        detail={
          asking?.preset.title
            ? (permissionText(t, asking.preset).note ?? t('permission.confirm.declared'))
            : t('permission.confirm.note')
        }
        confirmLabel={t('permission.confirm.yes')}
        danger
        onConfirm={() => asking && applyPermission(asking.preset.id)}
        onClose={() => setAsking(null)}
      />
    </>
  )
  return {
    entries,
    plan: options.plan
      ? { on: plan, toggle: () => onChange({ mode: plan ? 'default' : 'plan' }) }
      : null,
    percent,
    percentText,
    pickers,
  }
}

/** 一排片：定时任务表单用（那里没有输入框，也没有“+”）。每片写着现在的值，点了打开选择单 */
export function SettingsBar(props: SettingsProps) {
  const t = useT()
  const theme = useTheme()
  const { entries, plan, percent, percentText, pickers } = useComposeSettings(props)
  const { onUsage } = props
  if (entries.length === 0 && !plan && percent === null) return null
  return (
    <>
      <View style={styles.bar}>
        {entries.map((entry) => (
          <Chip
            key={entry.id}
            testID={entry.testID}
            label={entry.value}
            spoken={t('app.valued', { name: entry.title, value: entry.value })}
            onPress={entry.open}
          />
        ))}
        {plan ? <PlanSwitch on={plan.on} onPress={plan.toggle} /> : null}
        {percent !== null ? (
          <Pressable
            disabled={!onUsage}
            accessibilityRole={onUsage ? 'button' : 'text'}
            testID="settings:usage"
            hitSlop={8}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}
            {...(onUsage ? { onPress: onUsage } : {})}
          >
            <Text style={[styles.usage, { color: theme.c.ink3, fontFamily: theme.font.mono }]}>
              {t('compose.context')} {percentText}
            </Text>
            {onUsage ? <Icon name="forward" size={12} color={theme.c.ink3} /> : null}
          </Pressable>
        ) : null}
      </View>
      {pickers}
    </>
  )
}

const styles = StyleSheet.create({
  // 放不下就折到下一行：安卓上横着滚的条几乎划不动（实测，320 宽的屏上速度一多，计划就够不着了）
  bar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingBottom: 6,
  },
  chip: {
    borderWidth: 1,
    paddingHorizontal: 8,
    height: 28,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  chipText: { fontSize: 13 },
  mode: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 6 },
  track: { width: 24, height: 14, borderWidth: 1, padding: 2, justifyContent: 'center' },
  knob: { width: 8, height: 8 },
  usage: { fontSize: 11, marginLeft: 4 },
})
