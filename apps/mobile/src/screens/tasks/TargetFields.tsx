// 表单里“到点之后”一块：每次新建会话（harness、项目或目录、模型强度权限，选择器和新建会话页的是同一套），
// 或者在一个已有会话里接着发（挑会话）。编辑时种类、harness、会话改不了（协议的规矩），只写出来。
// 表单的样子是桌面界面的 TaskForm（packages/ui/src/tasks/form.ts）；harness 空着是“可用的第一个”，
// 项目和目录都空着是“第一个项目”：useTargetModel 把这些默认算出来，resolvedForm 填回表单再去校验、发出去。
import {
  type DeviceView,
  keys,
  newSessionSettings,
  type SessionCatalog,
  type SessionSettings,
  type SessionSummary,
  type WorkspaceView,
} from '@litch/core'
import { useState } from 'react'
import { StyleSheet, Switch, Text, View } from 'react-native'
import { useAgyAccounts } from '../../../../../packages/ui/src/devices/hconfig/useAgyAccounts.ts'
import type { TaskForm } from '../../../../../packages/ui/src/tasks/form.ts'
import { sessionTargetOptions } from '../../../../../packages/ui/src/tasks/session-options.ts'
import { useComposeOptions, useNewSessionDefaults } from '../../detail/composer/options'
import { PickerSheet } from '../../detail/composer/PickerSheet'
import { SettingsBar } from '../../detail/composer/SettingsBar'
import { useChannel, useKey } from '../../shell/services'
import { useT } from '../../ui/i18n'
import { Chip, Row } from '../../ui/kit/controls'
import { InfoTip } from '../../ui/kit/InfoTip'
import { Prompt } from '../../ui/kit/overlays'
import { PathPicker } from '../../ui/PathPicker'
import { useTheme } from '../../ui/theme'
import { AgyAccountSelect } from '../devices/hconfig/AgyAccountSelect'
import { useBranches } from '../new-session/useBranches'

export interface TargetModel {
  /** 实际用的 harness；一个可用的都没有是 null */
  harness: string | null
  /** 实际建在哪：项目（workspaceId 和它的根）或者自己填的目录（workspaceId 是 null） */
  workspaceId: string | null
  cwd: string
  /** 设置条上显示的（没选的显示对面的默认） */
  shown: SessionSettings
  options: ReturnType<typeof useComposeOptions>
  roster: ReturnType<typeof useAgyAccounts>['roster']
}

export function useTargetModel(deviceId: string, form: TaskForm): TargetModel {
  const device = useKey<DeviceView>(keys.device(deviceId))
  const workspaces = useKey<WorkspaceView[]>(keys.workspaces(deviceId))
  const summary = useKey<SessionSummary>(keys.summary(deviceId, form.threadId ?? ''))
  const ready = device?.harnesses.filter((entry) => entry.state === 'ready') ?? []
  const harness =
    form.target === 'thread'
      ? (summary?.harness ?? (form.harness || null))
      : form.harness || ready[0]?.id || null
  const first = workspaces?.find((entry) => entry.roots[0])
  const chosen = form.workspaceId
    ? workspaces?.find((entry) => entry.id === form.workspaceId)
    : undefined
  const place =
    form.workspaceId || form.cwd
      ? { workspaceId: form.workspaceId, cwd: chosen?.roots[0] ?? form.cwd }
      : { workspaceId: first?.id ?? null, cwd: first?.roots[0] ?? '' }
  const live = form.target === 'newThread' ? (harness ?? undefined) : undefined
  const { roster } = useAgyAccounts(
    useChannel(),
    deviceId,
    live === 'agy' && device?.connection === 'online',
  )
  const account =
    live === 'agy' && roster?.subscription ? (form.litchAgyAccountId ?? 'default') : undefined
  const options = useComposeOptions(deviceId, live, undefined, account)
  const defaults = useNewSessionDefaults(deviceId, live, place.cwd || null, account)
  const picks = Object.fromEntries(
    Object.entries(form.settings).filter(([, value]) => value !== null),
  ) as Partial<SessionSettings>
  const settled = options ? newSessionSettings(picks, defaults, options) : null
  return {
    harness,
    ...place,
    shown: {
      model: settled?.model ?? form.settings.model,
      effort: settled?.effort ?? form.settings.effort,
      speed: null,
      permission: settled?.permission ?? form.settings.permission,
      mode: null,
    },
    options,
    roster,
  }
}

/** 把默认算出来的 harness 和建在哪填回表单。设置照用户选了的发（没选的是 null：用 harness 的默认），和桌面端一样 */
export function resolvedForm(form: TaskForm, model: TargetModel): TaskForm {
  return { ...form, harness: model.harness ?? '', workspaceId: model.workspaceId, cwd: model.cwd }
}

export function TargetFields({
  deviceId,
  form,
  model,
  locked,
  problem,
  onChange,
}: {
  deviceId: string
  form: TaskForm
  model: TargetModel
  /** 编辑：种类、harness、会话改不了 */
  locked: boolean
  /** 这一块没填对的地方（目录、会话） */
  problem: string | undefined
  onChange(patch: Partial<TaskForm>): void
}) {
  const t = useT()
  const { c, font } = useTheme()
  const device = useKey<DeviceView>(keys.device(deviceId))
  // 目录在不在 git 仓库里（每次在新工作树里跑要它）
  const branches = useBranches(device, form.target === 'newThread' && model.cwd ? model.cwd : null)
  const workspaces = useKey<WorkspaceView[]>(keys.workspaces(deviceId)) ?? []
  const summary = useKey<SessionSummary>(keys.summary(deviceId, form.threadId ?? ''))
  const [asking, setAsking] = useState(false)
  const [picking, setPicking] = useState(false)
  const catalog = useKey<SessionCatalog>(keys.sessionCatalog(deviceId))
  const sessions = [...(catalog ?? [])].sort((a, b) => b.updatedAt - a.updatedAt)
  const harnesses = device?.harnesses.filter((entry) => entry.state !== 'disabled') ?? []
  const harness = device?.harnesses.find((entry) => entry.id === model.harness)
  const harnessName = (id: string) =>
    t.harness(id, device?.harnesses.find((entry) => entry.id === id)?.name)
  const ownDir = model.workspaceId === null && model.cwd !== ''
  return (
    <View>
      {locked ? (
        <Text style={[styles.note, { color: c.ink3 }]}>{t('tasks.form.fixed')}</Text>
      ) : (
        <View style={styles.chips}>
          {(['newThread', 'thread'] as const).map((kind) => (
            <Chip
              key={kind}
              label={t(kind === 'newThread' ? 'tasks.form.newThread' : 'tasks.form.thread')}
              on={form.target === kind}
              onPress={() => onChange({ target: kind })}
              testID={`task:target:${kind}`}
            />
          ))}
        </View>
      )}
      {form.target === 'thread' ? (
        <Row
          testID="task:thread"
          title={
            summary
              ? t.text(summary.title)
              : form.threadId
                ? t('tasks.run.gone')
                : t('tasks.form.pickSession')
          }
          detail={
            [harness ? t.harness(harness.id, harness.name) : null, summary?.cwd]
              .filter(Boolean)
              .join(' · ') || undefined
          }
          onPress={locked ? undefined : () => setPicking(true)}
        />
      ) : (
        <>
          {harnesses.length > 1 || locked ? (
            <>
              <Text style={[styles.label, { color: c.ink2 }]}>{t('tasks.form.harness')}</Text>
              {harnesses.map((entry) =>
                locked && entry.id !== model.harness ? null : (
                  <Row
                    key={entry.id}
                    testID={`task:harness:${entry.id}`}
                    title={`${entry.badge}  ${t.harness(entry.id, entry.name)}`}
                    detail={
                      entry.state === 'ready'
                        ? (entry.version ?? undefined)
                        : t(`harness.state.${entry.state}`)
                    }
                    selected={entry.id === model.harness}
                    onPress={
                      !locked && entry.state === 'ready'
                        ? () =>
                            onChange({
                              harness: entry.id,
                              litchAgyAccountId: undefined,
                              settings: { model: null, effort: null, permission: null },
                            })
                        : undefined
                    }
                  />
                ),
              )}
            </>
          ) : null}
          {model.harness === 'agy' && !locked ? (
            <AgyAccountSelect
              roster={model.roster}
              value={form.litchAgyAccountId}
              onChange={(id) =>
                onChange({
                  litchAgyAccountId: id,
                  settings: { ...form.settings, model: null, effort: null },
                })
              }
            />
          ) : null}
          <Text style={[styles.label, { color: c.ink2 }]}>{t('tasks.form.workspace')}</Text>
          {workspaces.map((entry) => (
            <Row
              key={entry.id}
              testID={`task:where:${entry.id}`}
              title={entry.name}
              detail={entry.roots[0]}
              selected={model.workspaceId === entry.id}
              onPress={() => onChange({ workspaceId: entry.id, cwd: entry.roots[0] ?? '' })}
            />
          ))}
          <Row
            testID="task:where:dir"
            title={ownDir ? model.cwd : t('compose.new.otherDir')}
            detail={ownDir ? t('tasks.form.cwd') : undefined}
            selected={ownDir}
            onPress={() => setAsking(true)}
          />
          {/* 每次在新工作树里跑：设备能建工作树、目录在仓库里才出；已经开着的照样显示，好关掉 */}
          {device?.worktrees && (branches || form.worktree) ? (
            <View style={styles.switchRow}>
              <View style={styles.switchText}>
                <View style={styles.switchLabel}>
                  <Text style={{ color: c.ink, fontSize: font.size.body }}>
                    {t('tasks.form.worktree')}
                  </Text>
                  <InfoTip
                    title={t('tasks.form.worktree')}
                    text={t('tasks.form.worktreeHint')}
                    testID="task:worktree:help"
                  />
                </View>
                {/* 不能用的原因照常写出来 */}
                {branches === null ? (
                  <Text style={[styles.hint, { color: c.err, fontSize: font.size.meta }]}>
                    {t('tasks.form.worktreeNoRepo')}
                  </Text>
                ) : null}
              </View>
              <Switch
                testID="task:worktree"
                value={form.worktree}
                onValueChange={(worktree) => onChange({ worktree })}
                accessibilityLabel={t('tasks.form.worktree')}
              />
            </View>
          ) : null}
          <View style={styles.bar}>
            <SettingsBar
              fresh
              // 定时任务的设置里没有速度和计划模式：这两样不出选择器
              options={
                model.options
                  ? {
                      ...model.options,
                      plan: false,
                      models: model.options.models.map((entry) => ({ ...entry, speeds: [] })),
                    }
                  : null
              }
              settings={model.shown}
              onChange={(patch) => {
                const { mode: _mode, speed: _speed, ...rest } = patch
                onChange({ settings: { ...form.settings, ...rest } })
              }}
            />
          </View>
        </>
      )}
      {problem ? <Text style={[styles.note, { color: c.err }]}>{problem}</Text> : null}
      {form.target === 'newThread' ? (
        <PathPicker
          deviceId={deviceId}
          value={model.cwd ?? ''}
          kind="directory"
          onPick={(cwd) => onChange({ workspaceId: null, cwd })}
        />
      ) : null}
      <Prompt
        visible={asking}
        title={t('tasks.form.cwd')}
        initial={model.cwd}
        placeholder={t('tasks.form.cwdPlaceholder')}
        submitLabel={t('form.confirm')}
        onSubmit={(path) => onChange({ workspaceId: null, cwd: path.trim() })}
        onClose={() => setAsking(false)}
      />
      <PickerSheet
        visible={picking}
        title={t('tasks.form.pickSession')}
        value={form.threadId}
        search={t('composer.modelSearch')}
        options={sessionTargetOptions(
          sessions,
          (title) => t.text(title),
          (kind) => t(`session.kind.${kind}`),
          harnessName,
          true,
        )}
        onPick={(id) => {
          setPicking(false)
          const picked = sessions.find((entry) => entry.id === id)
          onChange({ threadId: id, harness: picked?.harness ?? '' })
        }}
        onClose={() => setPicking(false)}
        testID="task:threads"
      />
    </View>
  )
}

const styles = StyleSheet.create({
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  label: {
    fontSize: 13,
    fontWeight: '500',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 6,
  },
  note: { fontSize: 13, lineHeight: 19, paddingHorizontal: 16, paddingVertical: 8 },
  bar: { paddingTop: 10 },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  switchText: { flex: 1, gap: 2 },
  hint: { lineHeight: 18 },
  switchLabel: { flexDirection: 'row', alignItems: 'center' },
})
