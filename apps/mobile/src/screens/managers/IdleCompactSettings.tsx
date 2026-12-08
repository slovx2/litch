// 经理设置页里“上下文维护”一节：空闲自动压缩。开关与名称同一行，两个短数值并排；
// 草稿、校验和提交补丁与桌面共用 packages/ui/src/manager/idle-compact-draft.ts，由设置页一起保存。
import {
  IDLE_COMPACT_MINUTES,
  IDLE_COMPACT_PERCENT,
  idleCompactSupports,
  type ManagerView,
} from '@litch/core'
import { StyleSheet, Switch, Text, TextInput, View } from 'react-native'
import type {
  IdleCompactCheck,
  IdleCompactDraft,
} from '../../../../../packages/ui/src/manager/idle-compact-draft.ts'
import { useT } from '../../ui/i18n'
import { SectionLabel } from '../../ui/kit/controls'
import { InfoTip } from '../../ui/kit/InfoTip'
import { useTheme } from '../../ui/theme'

export function IdleCompactFields({
  manager,
  draft,
  check,
  disabled,
  onChange,
}: {
  manager: ManagerView
  draft: IdleCompactDraft
  check: IdleCompactCheck
  disabled: boolean
  onChange(next: IdleCompactDraft): void
}) {
  const t = useT()
  const theme = useTheme()
  const { c, font } = theme
  const valuesOff = disabled || !draft.enabled
  const number = (
    field: 'minutes' | 'percent',
    label: string,
    unit: string,
    ok: boolean,
    range: { min: number; max: number },
  ) => (
    <View style={styles.field}>
      <Text style={[styles.label, { color: valuesOff ? c.ink3 : c.ink2 }]}>{label}</Text>
      <View style={styles.inputRow}>
        <TextInput
          accessibilityLabel={label}
          testID={`manager-idle-${field}`}
          keyboardType="number-pad"
          value={draft[field]}
          editable={!valuesOff}
          onChangeText={(value) => onChange({ ...draft, [field]: value })}
          style={[
            styles.input,
            {
              color: valuesOff ? c.ink3 : c.ink,
              backgroundColor: valuesOff ? c.panel : c.raised,
              borderColor: ok ? c.line2 : c.err,
              borderRadius: theme.radius.m,
              minHeight: theme.hit,
              fontFamily: font.mono,
            },
          ]}
        />
        <Text style={{ color: valuesOff ? c.ink3 : c.ink2 }}>{unit}</Text>
      </View>
      {!ok ? (
        <Text style={[styles.note, { color: c.err }]}>{t('manager.idleCompact.range', range)}</Text>
      ) : null}
    </View>
  )
  return (
    <View testID="manager-idle-compact">
      <SectionLabel
        help={
          <InfoTip
            title={t('manager.idleCompact.title')}
            text={t('manager.idleCompact.hint')}
            testID="manager-idle-help"
          />
        }
      >
        {t('manager.idleCompact.title')}
      </SectionLabel>
      <View style={[styles.body, { backgroundColor: c.panel }]}>
        <View>
          <View style={styles.switchRow}>
            <Text style={{ flex: 1, color: c.ink, fontSize: font.size.body }}>
              {t('manager.idleCompact.enabled')}
            </Text>
            <Switch
              value={draft.enabled}
              onValueChange={(enabled) => onChange({ ...draft, enabled })}
              disabled={disabled}
              accessibilityLabel={t('manager.idleCompact.enabled')}
              testID="manager-idle-enabled"
            />
          </View>
          {!idleCompactSupports(manager.harness) ? (
            <Text style={[styles.note, { color: c.ink3 }]} testID="manager-idle-lines-only">
              {t('manager.idleCompact.linesOnly')}
            </Text>
          ) : null}
        </View>
        <View style={styles.values}>
          {number(
            'minutes',
            t('manager.idleCompact.minutes'),
            t('manager.idleCompact.minutesUnit'),
            check.minutesOk,
            IDLE_COMPACT_MINUTES,
          )}
          {number(
            'percent',
            t('manager.idleCompact.percent'),
            '%',
            check.percentOk,
            IDLE_COMPACT_PERCENT,
          )}
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  body: { gap: 14, paddingHorizontal: 16, paddingVertical: 12 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  note: { fontSize: 12, lineHeight: 17 },
  values: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 20, rowGap: 10 },
  field: { gap: 6, maxWidth: 150 },
  label: { fontSize: 13, fontWeight: '500' },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  input: { width: 72, borderWidth: 1, paddingHorizontal: 10, fontSize: 15, textAlign: 'right' },
})
