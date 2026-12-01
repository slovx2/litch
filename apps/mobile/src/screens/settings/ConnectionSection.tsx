import { useEffect, useState } from 'react'
import { AppState, Platform, StyleSheet, Text, View } from 'react-native'
import { BACKGROUND_MINUTES, batteryState, openBatterySettings } from '../../platform/background'
import { useServices } from '../../shell/services'
import { useT } from '../../ui/i18n'
import { Button, Row, SectionLabel, ValueRow } from '../../ui/kit/controls'
import { InfoText, InfoTip, SetupSheet } from '../../ui/kit/InfoTip'
import { Sheet } from '../../ui/kit/overlays'
import { useTheme } from '../../ui/theme'

export function ConnectionSection() {
  const t = useT()
  const { c, font } = useTheme()
  const { prefs, setPrefs } = useServices()
  const [choosing, setChoosing] = useState(false)
  const [status, setStatus] = useState(batteryState)
  const [opened, setOpened] = useState<boolean | null>(null)
  const [setup, setSetup] = useState(false)
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') setStatus(batteryState())
    })
    return () => subscription.remove()
  }, [])
  // 网页预览展示 Android 布局，iOS 不提供无法兑现的后台分钟数设置。
  if (Platform.OS === 'ios') return null
  const minutes = prefs.backgroundDisconnectMinutes
  const label = (value: number | null) =>
    value === null ? t('connection.never') : t('connection.minutes', { n: value })
  const note = [styles.note, { color: c.ink2, fontFamily: font.ui }]
  return (
    <View testID="settings:connection">
      <SectionLabel help={<InfoTip title={t('connection.timeout')} text={t('connection.help')} />}>
        {t('connection.settings')}
      </SectionLabel>
      <View style={[styles.group, { borderColor: c.line2 }]}>
        <ValueRow
          title={t('connection.timeout')}
          value={label(minutes)}
          onPress={() => setChoosing(true)}
          testID="settings:backgroundTimeout"
        />
        {/* 系统后台设置是要动手配的一项：行上只有状态，说明、按钮和操作路径在弹出的框里 */}
        <Row
          title={t('connection.system')}
          detail={t(`connection.battery.${status}`)}
          trail="forward"
          testID="settings:system"
          onPress={() => setSetup(true)}
        />
      </View>
      <SetupSheet visible={setup} title={t('connection.system')} onClose={() => setSetup(false)}>
        <InfoText>{t('connection.system.note')}</InfoText>
        <Text
          testID={`settings:battery:${status}`}
          style={{
            color: status === 'restricted' ? c.wait : status === 'unknown' ? c.ink3 : c.ok,
            fontFamily: font.ui,
            fontSize: font.size.body,
          }}
        >
          {t(`connection.battery.${status}`)}
        </Text>
        <InfoText>{t('connection.battery.note')}</InfoText>
        <View style={{ alignSelf: 'flex-start' }}>
          <Button
            label={t('connection.open')}
            testID="settings:openBattery"
            onPress={() => setOpened(openBatterySettings())}
          />
        </View>
        {opened === false ? (
          <Text style={{ color: c.err, fontFamily: font.ui }}>{t('connection.open.failed')}</Text>
        ) : null}
        {opened !== null ? (
          <Text testID="settings:batteryGuide" style={[note, styles.inset]}>
            {t('connection.guide')}
          </Text>
        ) : null}
      </SetupSheet>
      <Sheet
        visible={choosing}
        title={t('connection.timeout')}
        onClose={() => setChoosing(false)}
        actions={[...BACKGROUND_MINUTES, null].map((value) => ({
          label: label(value),
          selected: minutes === value,
          testID: `settings:backgroundTimeout:${value ?? 'never'}`,
          onPress: () => setPrefs({ backgroundDisconnectMinutes: value }),
        }))}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  group: { borderTopWidth: 1, borderBottomWidth: 1 },
  note: { paddingHorizontal: 16, paddingTop: 6, fontSize: 12, lineHeight: 17 },
  inset: { paddingHorizontal: 0, paddingTop: 0 },
})
