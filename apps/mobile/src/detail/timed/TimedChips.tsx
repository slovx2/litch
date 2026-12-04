// 输入框上方（和后台任务、待办的小按钮排在一起）：这个会话里生效的限时授权，每类一个小胶囊，
// 写类别和剩多久，右边的叉撤销（撤销后立即恢复询问）。没有就不占地方。
import {
  MANAGER_TIMED_APPROVAL_MAX_HOURS,
  TIMED_APPROVAL_MIN_HOURS,
  TIMED_APPROVAL_PRESETS,
  timedApprovalCovers,
  timedRemaining,
  validTimedApprovalHours,
} from '@litch/core'
import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { whyNot } from '../../../../../packages/ui/src/app/errors.ts'
import { useChannel } from '../../shell/services'
import { useT } from '../../ui/i18n'
import { Icon } from '../../ui/kit/Icon'
import { CardTextInput } from '../../ui/kit/KeyboardCardScrollView'
import { useTheme } from '../../ui/theme'
import { CardButton } from '../requests/Card'
import { timedWhat, useTimedApprovals } from './timed'

/** 剩余时长按分钟显示，半分钟重画一次 */
function useMinuteClock(): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

export function TimedChips({
  deviceId,
  sessionId,
  onError,
}: {
  deviceId: string
  sessionId: string
  onError(message: string): void
}) {
  const t = useT()
  const theme = useTheme()
  const { c } = theme
  const channel = useChannel()
  const view = useTimedApprovals(deviceId)
  const now = useMinuteClock()
  const [revoking, setRevoking] = useState<string | null>(null)
  const [edit, setEdit] = useState<{ id: string; hours: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const grants = (view?.grants ?? []).filter(
    (grant) => timedApprovalCovers(grant, sessionId, view?.managerThreads) && grant.expiresAt > now,
  )
  if (!grants.length) return null
  const hours = Number(edit?.hours)
  const valid = validTimedApprovalHours(hours) && hours <= MANAGER_TIMED_APPROVAL_MAX_HOURS
  const save = async () => {
    if (!edit || !valid || saving) return
    setSaving(true)
    try {
      await channel.command('timedApproval.resize', { deviceId, id: edit.id, hours })
      setEdit(null)
    } catch (failure) {
      onError(t('timed.failed', { reason: whyNot(failure, t) }))
    } finally {
      setSaving(false)
    }
  }
  const revoke = (id: string) => {
    setRevoking(id)
    channel.command('timedApproval.revoke', { deviceId, id }).then(
      () => setRevoking(null),
      (failure: unknown) => {
        setRevoking(null)
        onError(t('timed.revokeFailed', { reason: whyNot(failure, t) }))
      },
    )
  }
  return (
    <>
      {grants.map((grant) => {
        const kind = timedWhat(t, grant)
        if (!kind) return null
        const { hours, minutes } = timedRemaining(grant.expiresAt, now)
        const left = hours
          ? minutes
            ? t('timed.left.hm', { hours, minutes })
            : t('timed.left.h', { hours })
          : t('timed.left.m', { minutes: Math.max(1, minutes) })
        const what = t(grant.managerId ? 'timed.managerBar' : 'timed.bar', { what: kind })
        const editable = grant.managerId && grant.category !== 'machine'
        return (
          <View
            key={grant.id}
            testID={`timed:chip:${grant.category}${grant.scope ? `:${grant.scope}` : ''}`}
            style={[styles.chip, { borderColor: c.accent, borderRadius: theme.radius.m }]}
          >
            <Icon name="clock" size={14} color={c.ink2} />
            <Text style={[styles.lead, { color: c.ink }]} numberOfLines={1}>
              {what}
            </Text>
            {editable ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('timed.edit')}
                accessibilityState={{ expanded: edit?.id === grant.id }}
                testID={`timed:edit:${grant.category}`}
                disabled={saving}
                onPress={() =>
                  setEdit(
                    edit?.id === grant.id
                      ? null
                      : {
                          id: grant.id,
                          hours: String(
                            Math.min(
                              24,
                              Math.max(0.25, Math.ceil((grant.expiresAt - now) / 900_000) / 4),
                            ),
                          ),
                        },
                  )
                }
              >
                <Text style={[styles.left, { color: c.accent, textDecorationLine: 'underline' }]}>
                  {t('timed.left', { left })}
                </Text>
              </Pressable>
            ) : (
              <Text style={[styles.left, { color: c.ink3 }]}>{t('timed.left', { left })}</Text>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${t(grant.managerId ? 'timed.managerRevoke' : 'timed.revoke')} ${what}`}
              testID={`timed:revoke:${grant.category}${grant.scope ? `:${grant.scope}` : ''}`}
              disabled={revoking === grant.id}
              hitSlop={8}
              onPress={() => revoke(grant.id)}
              style={styles.x}
            >
              <Icon name="close" size={14} color={c.ink3} />
            </Pressable>
          </View>
        )
      })}
      {edit && grants.some((grant) => grant.id === edit.id) ? (
        <View style={styles.editor} testID="timed:editor">
          <View style={styles.editorRow}>
            {TIMED_APPROVAL_PRESETS.map((preset) => (
              <CardButton
                key={preset}
                kind={hours === preset ? 'plain' : 'ghost'}
                testID={`timed:edit:${preset}`}
                label={t('timed.preset', { hours: preset })}
                disabled={saving}
                onPress={() => setEdit({ ...edit, hours: String(preset) })}
              />
            ))}
            <CardTextInput
              value={edit.hours}
              onChangeText={(hours) => setEdit({ ...edit, hours })}
              keyboardType="decimal-pad"
              accessibilityLabel={t('timed.hoursLabel')}
              editable={!saving}
              testID="timed:edit:hours"
              style={[
                styles.input,
                { color: c.ink, borderColor: c.line2, borderRadius: theme.radius.m },
              ]}
            />
          </View>
          <Text style={{ color: valid ? c.ink3 : c.err }}>
            {valid
              ? t('timed.fromNow')
              : t('timed.range', {
                  min: TIMED_APPROVAL_MIN_HOURS,
                  max: MANAGER_TIMED_APPROVAL_MAX_HOURS,
                })}
          </Text>
          <CardButton
            kind="primary"
            label={t('timed.saveDuration')}
            disabled={saving || !valid}
            testID="timed:edit:save"
            onPress={() => void save()}
          />
        </View>
      ) : null}
    </>
  )
}

const styles = StyleSheet.create({
  chip: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 32,
    paddingLeft: 10,
    paddingRight: 4,
    marginBottom: 6,
    borderWidth: 1,
    maxWidth: '100%',
  },
  lead: { fontSize: 13, flexShrink: 1 },
  left: { fontSize: 12 },
  x: { padding: 4 },
  editor: { width: '100%', gap: 6 },
  editorRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  input: { borderWidth: 1, minWidth: 52, minHeight: 32, paddingHorizontal: 6 },
})
