// 给一个 Antigravity 账号槽登录 Google（照桌面端的 AgyLoginDialog）：打开就要登录链接，
// 在手机浏览器里授权后把授权码贴回来；关掉会停止等待，已提交的请求以设备结果为准。
import * as Clipboard from 'expo-clipboard'
import { Linking, StyleSheet, TextInput } from 'react-native'
import { whyNot } from '../../../../../../packages/ui/src/app/errors.ts'
import { useAgyLogin } from '../../../../../../packages/ui/src/devices/hconfig/useAgyLogin.ts'
import { DiagnosticText } from '../../../detail/DiagnosticText'
import { useChannel } from '../../../shell/services'
import { useT } from '../../../ui/i18n'
import { Button } from '../../../ui/kit/controls'
import { InfoText, SetupSheet } from '../../../ui/kit/InfoTip'
import { useTheme } from '../../../ui/theme'
import { Note } from './parts'

export function AgyLoginSheet({
  deviceId,
  account,
  expectedCurrent,
  name,
  onClose,
  onDone,
}: {
  deviceId: string
  account: string
  expectedCurrent: string
  name: string
  onClose(): void
  onDone(): void
}) {
  const t = useT()
  const channel = useChannel()
  const { c, font } = useTheme()
  const { login, issue, error, problem, busy, code, setCode, submit, retry, progress, closeLabel } =
    useAgyLogin(channel, deviceId, account, expectedCurrent, onDone)
  return (
    <SetupSheet
      visible
      title={`${t('hc.acp.title')} · ${name}`}
      onClose={onClose}
      closeLabel={t(closeLabel)}
    >
      {login ? (
        <>
          <InfoText>{t('hc.acp.linkInstruction')}</InfoText>
          {account === 'default' ? <InfoText>{t('agy.defaultLogin')}</InfoText> : null}
          <Note text={login.url} />
          <Button
            kind="plain"
            label={t('hc.acp.copy')}
            onPress={() => void Clipboard.setStringAsync(login.url)}
          />
          <Button
            kind="plain"
            label={t('hc.acp.open')}
            onPress={() => void Linking.openURL(login.url)}
          />
          <TextInput
            style={[styles.input, { borderColor: c.line2, color: c.ink }]}
            placeholderTextColor={c.ink3}
            testID="hc:acp:code"
            value={code}
            placeholder={t('hc.acp.code')}
            onChangeText={setCode}
            onSubmitEditing={submit}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Button
            disabled={busy !== null || !code.trim()}
            testID="hc:acp:submit"
            label={t('hc.acp.submit')}
            onPress={submit}
          />
        </>
      ) : progress ? (
        <Note testID="hc:acp:status" text={t(progress)} />
      ) : null}
      {issue ? (
        <DiagnosticText text={issue} style={{ color: c.ink, fontSize: font.size.meta }} />
      ) : null}
      {error || problem ? <Note tone="err" text={problem ? t(problem) : whyNot(error, t)} /> : null}
      {retry ? <Button label={t('sidebar.retry')} testID="hc:acp:retry" onPress={retry} /> : null}
    </SetupSheet>
  )
}

const styles = StyleSheet.create({
  input: { borderWidth: 1, padding: 10 },
})
