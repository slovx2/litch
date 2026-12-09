import * as Clipboard from 'expo-clipboard'
import { Component, type ErrorInfo, type ReactNode, useState } from 'react'
import { ScrollView, Share, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useT } from '../ui/i18n'
import { Button, Empty, Row } from '../ui/kit/controls'
import { IconButton } from '../ui/kit/Icon'
import { Screen } from '../ui/kit/Screen'
import { useTheme } from '../ui/theme'
import { diagnostics } from '.'
import type { DiagnosticRecord } from './record'
import { finishTestRenderFailure } from './test-fault'

function DiagnosticActions({ record, onDone }: { record: DiagnosticRecord; onDone?(): void }) {
  const t = useT()
  const { c } = useTheme()
  const [error, setError] = useState<'copyFailed' | 'shareFailed' | null>(null)
  const text = () => JSON.stringify(record, null, 2)
  return (
    <>
      <View style={styles.actions}>
        <Button
          label={t('diagnostics.copy')}
          testID="diagnostics:copy"
          onPress={() =>
            void Clipboard.setStringAsync(text())
              .then((copied) => {
                if (copied) onDone?.()
                else setError('copyFailed')
              })
              .catch(() => setError('copyFailed'))
          }
        />
        <Button
          kind="quiet"
          label={t('diagnostics.share')}
          testID="diagnostics:share"
          onPress={() =>
            void Share.share({ message: text() })
              .then((result) => {
                if (result.action === Share.sharedAction) onDone?.()
              })
              .catch(() => setError('shareFailed'))
          }
        />
      </View>
      {error ? <Text style={{ color: c.err }}>{t(`diagnostics.${error}`)}</Text> : null}
    </>
  )
}

export function CrashNotice() {
  const t = useT()
  const { c, radius, font } = useTheme()
  const { bottom } = useSafeAreaInsets()
  const [record, setRecord] = useState(() => diagnostics.pending())
  if (!record) return null
  const dismiss = () => {
    diagnostics.acknowledge(record.id)
    setRecord(null)
  }
  return (
    <View
      testID="diagnostics:previous-crash"
      style={[
        styles.notice,
        {
          bottom: bottom + 8,
          backgroundColor: c.panel,
          borderColor: c.line1,
          borderRadius: radius.m,
        },
      ]}
    >
      <View style={styles.noticeHeading}>
        <Text style={{ flex: 1, color: c.ink, fontSize: font.size.title }}>
          {t('diagnostics.crashed')}
        </Text>
        <IconButton
          icon="close"
          label={t('diagnostics.dismiss')}
          testID="diagnostics:dismiss"
          onPress={dismiss}
        />
      </View>
      <DiagnosticActions record={record} onDone={dismiss} />
    </View>
  )
}

export function DiagnosticsScreen() {
  const t = useT()
  const { c, font } = useTheme()
  const { bottom } = useSafeAreaInsets()
  const [records] = useState(() => diagnostics.records())
  const [selected, setSelected] = useState<string | null>(null)
  const record = records.find((one) => one.id === selected)
  const dateTime = new Intl.DateTimeFormat(t.lang, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  })
  return (
    <Screen title={t('diagnostics.title')} testID="diagnostics:history">
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: bottom + 20 }]}>
        {records.length ? (
          records.map((item) => {
            const at = new Date(item.at).getTime()
            return (
              <Row
                key={item.id}
                title={t(
                  item.kind === 'fatal' ? 'diagnostics.crashed' : 'diagnostics.renderFailed',
                )}
                meta={Number.isFinite(at) ? dateTime.format(at) : undefined}
                detail={item.message}
                onPress={() => setSelected((id) => (id === item.id ? null : item.id))}
                selected={item.id === selected}
                testID="diagnostics:record"
              />
            )
          })
        ) : (
          <Empty title={t('diagnostics.empty')} />
        )}
        {record ? (
          <>
            <Text selectable style={{ color: c.ink, fontFamily: font.mono }}>
              {[record.name, record.message, record.stack].filter(Boolean).join('\n')}
            </Text>
            <DiagnosticActions record={record} />
          </>
        ) : null}
      </ScrollView>
    </Screen>
  )
}

function Recovery({ record, retry }: { record: DiagnosticRecord | null; retry(): void }) {
  const t = useT()
  return (
    <Screen title={t('diagnostics.renderFailed')} testID="diagnostics:render-error">
      <View style={styles.recovery}>
        <Button label={t('diagnostics.resume')} testID="diagnostics:retry" onPress={retry} />
        {record ? <DiagnosticActions record={record} /> : null}
      </View>
    </Screen>
  )
}

export class ManagerErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean; record: DiagnosticRecord | null }
> {
  state = { failed: false, record: null as DiagnosticRecord | null }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    finishTestRenderFailure()
    const record = diagnostics.capture(error, 'render', info.componentStack ?? undefined)
    if (record) this.setState({ record })
  }
  render() {
    return this.state.failed ? (
      <Recovery
        record={this.state.record}
        retry={() => this.setState({ failed: false, record: null })}
      />
    ) : (
      this.props.children
    )
  }
}

const styles = StyleSheet.create({
  notice: {
    position: 'absolute',
    left: 12,
    right: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    zIndex: 10,
    gap: 8,
  },
  noticeHeading: { flexDirection: 'row', alignItems: 'center' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  content: { padding: 16, gap: 10 },
  recovery: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 12 },
})
