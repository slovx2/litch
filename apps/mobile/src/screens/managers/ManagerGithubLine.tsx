// 经理设置里这位经理的 GitHub 身份与所接仓库：手机只读一行（与设备详情“无人值守”一节同一口径），
// 修改在桌面经理设置或 litch config，问号里写明。设备没开无人值守或还没读到配置时不画。
import type { DeviceView } from '@litch/core'
import { StyleSheet, Text, View } from 'react-native'
import { useT } from '../../ui/i18n'
import { InfoTip } from '../../ui/kit/InfoTip'
import { useTheme } from '../../ui/theme'
import { useExternalDevice } from './external/use-external'

export function ManagerGithubLine({
  device,
  managerId,
}: {
  device: DeviceView
  managerId: string
}) {
  const t = useT()
  const theme = useTheme()
  const view = useExternalDevice(device.id, device.externalSources === true)
  const config = view?.configuration?.value
  if (!device.externalSources || !config) return null
  const assignment = config.assignments.find((one) => one.managerId === managerId && one.identityId)
  const login = assignment
    ? (config.identities.find((one) => one.identityId === assignment.identityId)?.login ??
      assignment.identityId ??
      '')
    : ''
  const value = assignment
    ? t('mgh.assignment.line', { identity: login, count: assignment.repoIds.length })
    : t('mgh.none')
  return (
    <View style={styles.info} testID="manager-settings:github">
      <View style={styles.head}>
        <Text style={[styles.label, { color: theme.c.ink3 }]}>{t('ext.manager.github')}</Text>
        <InfoTip
          title={t('ext.manager.github')}
          text={t('mgh.edit')}
          testID="manager-settings:github-help"
        />
      </View>
      <Text selectable style={[styles.value, { color: theme.c.ink, fontFamily: theme.font.mono }]}>
        {value}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  info: { paddingHorizontal: 16, paddingVertical: 8, gap: 2 },
  head: { flexDirection: 'row', alignItems: 'center' },
  label: { fontSize: 12 },
  value: { fontSize: 13 },
})
