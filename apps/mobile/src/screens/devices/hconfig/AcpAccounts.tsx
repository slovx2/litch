import * as Clipboard from 'expo-clipboard'
import { useEffect, useState } from 'react'
import { Linking, ScrollView, StyleSheet, TextInput, View } from 'react-native'
import { whyNot } from '../../../../../../packages/ui/src/app/errors.ts'
import { useAcpAuth } from '../../../../../../packages/ui/src/devices/hconfig/useAcpAuth.ts'
import { DiagnosticText } from '../../../detail/DiagnosticText'
import { useChannel } from '../../../shell/services'
import { useT } from '../../../ui/i18n'
import { Button } from '../../../ui/kit/controls'
import { InfoText, SetupSheet } from '../../../ui/kit/InfoTip'
import { useTheme } from '../../../ui/theme'
import { Note } from './parts'

export function AcpAccounts({
  deviceId,
  harness,
  account,
  nested,
}: {
  deviceId: string
  harness: string
  account?: string
  nested?: boolean
}) {
  const t = useT()
  const channel = useChannel()
  const { data, busy, error, methods, login, run } = useAcpAuth(channel, deviceId, harness, account)
  const [code, setCode] = useState('')
  /** 开着登录步骤的框：新的一次登录自己打开 */
  const [open, setOpen] = useState(false)
  const attemptId = login?.attemptId ?? null
  useEffect(() => {
    if (attemptId) setOpen(true)
  }, [attemptId])
  const { c, font } = useTheme()
  const status =
    data?.issue?.kind === 'verificationRequired'
      ? 'verificationRequired'
      : (data?.status ?? 'unknown')
  const Container = nested ? View : ScrollView
  return (
    <Container testID="hc:acp:accounts">
      <Note text={t('hc.acp.title')} />
      <Note testID="hc:acp:status" text={t(busy ? `hc.acp.${busy}` : `hc.acp.${status}`)} />
      {data?.issue ? (
        <DiagnosticText
          text={data.issue.text}
          style={{ color: c.ink, fontSize: font.size.meta, paddingHorizontal: 16 }}
        />
      ) : null}
      {error ? <Note text={t('hc.acp.failed', { reason: whyNot(error, t) })} /> : null}
      {/* 登录的几步在弹出的框里；关了框登录照旧进行，按钮行里留一个入口 */}
      {login ? (
        <SetupSheet visible={open} title={t('hc.acp.personal')} onClose={() => setOpen(false)}>
          <InfoText>{t('hc.acp.linkInstruction')}</InfoText>
          <Note text={login.url} />
          <Button
            label={t('hc.acp.copy')}
            onPress={() => void Clipboard.setStringAsync(login.url)}
          />
          <Button label={t('hc.acp.open')} onPress={() => void Linking.openURL(login.url)} />
          <TextInput
            style={[styles.input, { borderColor: c.line2, color: c.ink }]}
            placeholderTextColor={c.ink3}
            testID="hc:acp:code"
            value={code}
            placeholder={t('hc.acp.code')}
            onChangeText={setCode}
            autoCapitalize="none"
          />
          <Button
            disabled={busy !== null || !code.trim()}
            testID="hc:acp:submit"
            label={t('hc.acp.submit')}
            onPress={() => {
              void run('continue', code)
              setCode('')
            }}
          />
          <Button
            disabled={busy !== null && busy !== 'continue'}
            label={t('hc.acp.cancel')}
            onPress={() => void run('cancel', login.attemptId)}
          />
        </SetupSheet>
      ) : null}
      {data && methods.length === 0 ? <Note text={t('hc.acp.terminal')} /> : null}
      <View style={styles.actions}>
        {login && !open ? (
          <Button
            testID="hc:acp:progress"
            label={t('hcm.auth.progress')}
            onPress={() => setOpen(true)}
          />
        ) : null}
        {methods.map((method) => (
          <Button
            key={method.id}
            disabled={busy !== null || Boolean(login)}
            testID={`hc:acp:login:${method.id}`}
            label={t('hc.acp.personal')}
            onPress={() => void run('login', method.id)}
          />
        ))}
        {data?.logout ? (
          <Button
            kind="plain"
            disabled={busy !== null || Boolean(login) || data.status === 'signedOut'}
            testID="hc:acp:logout"
            label={t(account ? 'agy.localSignOut' : 'hc.acp.signOut')}
            onPress={() => void run('logout')}
          />
        ) : null}
        <Button
          kind="plain"
          disabled={busy !== null}
          testID="hc:acp:refresh"
          label={t('hc.acp.refresh')}
          onPress={() => void run('read')}
        />
      </View>
    </Container>
  )
}
const styles = StyleSheet.create({
  actions: { padding: 16, gap: 10 },
  input: { borderWidth: 1, padding: 10 },
})
