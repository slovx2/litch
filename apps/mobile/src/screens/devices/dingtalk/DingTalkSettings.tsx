import type { DeviceView } from '@litch/core'
import { useState } from 'react'
import { StyleSheet, Switch, Text, TextInput, View } from 'react-native'
import { isDingTalkUpdate } from '../../../../../../packages/protocol/src/dingtalk.mts'
import {
  dingTalkFields,
  emptyDingTalkCredentials,
  useDingTalk,
} from '../../../../../../packages/ui/src/dingtalk/model.ts'
import { useChannel } from '../../../shell/services'
import { useT } from '../../../ui/i18n'
import { Button, Row, SectionLabel } from '../../../ui/kit/controls'
import { InfoTip } from '../../../ui/kit/InfoTip'
import { useTheme } from '../../../ui/theme'

function Input({
  label,
  value,
  onChange,
  secret,
}: {
  label: string
  value: string
  onChange(value: string): void
  secret?: boolean
}) {
  const { c, radius, font, hit } = useTheme()
  return (
    <View style={styles.field}>
      <Text style={{ color: c.ink2, fontSize: font.size.meta }}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        secureTextEntry={secret === true}
        style={[
          styles.input,
          {
            color: c.ink,
            fontSize: font.size.body,
            minHeight: hit,
            borderColor: c.line3,
            borderRadius: radius.m,
          },
        ]}
      />
    </View>
  )
}

export function DingTalkSettings({ device }: { device: DeviceView }) {
  const t = useT()
  const { c, font } = useTheme()
  const channel = useChannel()
  const { view, run, busy, editable, failed } = useDingTalk(
    channel,
    device.id,
    device.dingtalk === true,
  )
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<'credentials' | 'member' | 'group' | null>(null)
  const [credentials, setCredentials] = useState(emptyDingTalkCredentials)
  const [managerId, setManager] = useState('')
  const [member, setMember] = useState({ userId: '', name: '' })
  const [group, setGroup] = useState({ id: '', name: '' })
  if (!device.dingtalk) return null
  const state = view?.value
  const locked = !editable || busy
  const config = { action: 'configure', ...credentials, managerId } as const
  const bind = { action: 'member', ...member } as const
  const allow = { action: 'group', ...group, mode: 'approval' } as const
  return (
    <View testID="detail:dingtalk">
      <SectionLabel
        help={
          !editable && open ? (
            <InfoTip
              title={t('dingtalk.title')}
              text={t(view?.online ? 'feishu.readOnly' : 'feishu.offline')}
            />
          ) : undefined
        }
      >
        {t('dingtalk.title')}
      </SectionLabel>
      <Row
        title={t('dingtalk.settings')}
        testID="dingtalk:settings"
        detail={state ? t(`dingtalk.status.${state.connection}`) : t('feishu.loading')}
        trail="forward"
        onPress={() => setOpen(!open)}
      />
      {open ? (
        <View testID="dingtalk:panel">
          <View style={styles.actions}>
            <Button
              label={t('dingtalk.credentials')}
              kind="plain"
              disabled={locked || !state}
              onPress={() => {
                setEditing(editing === 'credentials' ? null : 'credentials')
                setCredentials({ ...emptyDingTalkCredentials, corpId: state?.corpId ?? '' })
                setManager(state?.managerId ?? '')
              }}
            />
            {state?.configured ? (
              <Button
                label={t(state.enabled ? 'dingtalk.disable' : 'dingtalk.enable')}
                kind="plain"
                disabled={locked}
                onPress={() => {
                  void run({ action: 'enable', enabled: !state.enabled })
                }}
              />
            ) : null}
          </View>
          {editing === 'credentials' && editable ? (
            <View style={styles.fields}>
              {dingTalkFields.map((field) => (
                <Input
                  key={field}
                  label={t(`dingtalk.field.${field}`)}
                  value={credentials[field]}
                  secret={field === 'appSecret'}
                  onChange={(text) => setCredentials({ ...credentials, [field]: text })}
                />
              ))}
              <View style={styles.field}>
                <SectionLabel>{t('dingtalk.allowOthers')}</SectionLabel>
                <Switch
                  accessibilityLabel={t('dingtalk.allowOthers')}
                  value={credentials.allowOthersConfirmed}
                  disabled={locked}
                  onValueChange={(allowOthersConfirmed) =>
                    setCredentials({ ...credentials, allowOthersConfirmed })
                  }
                />
              </View>
              <SectionLabel>{t('dingtalk.manager')}</SectionLabel>
              {(state?.managers ?? []).map(({ id, name }) => (
                <Button
                  key={id}
                  label={name || id}
                  kind={id === managerId ? 'solid' : 'plain'}
                  disabled={busy}
                  onPress={() => setManager(id)}
                />
              ))}
              <Button
                label={t('dingtalk.save')}
                disabled={locked || !isDingTalkUpdate(config)}
                onPress={() => {
                  setCredentials({ ...credentials, appSecret: '' })
                  void run(config).then((success) => {
                    if (success) setEditing(null)
                  })
                }}
              />
            </View>
          ) : null}
          {state?.configured ? (
            <>
              <SectionLabel
                right={
                  editable ? (
                    <Button
                      label={t('dingtalk.bind')}
                      kind="quiet"
                      disabled={busy}
                      onPress={() => setEditing(editing === 'member' ? null : 'member')}
                    />
                  ) : undefined
                }
              >
                {t('dingtalk.members')}
              </SectionLabel>
              {state.members.map((entry) => (
                <Row
                  key={entry.userId}
                  title={entry.name}
                  detail={entry.userId}
                  right={
                    <Button
                      label={t('dingtalk.remove')}
                      kind="quiet"
                      disabled={locked}
                      onPress={() => {
                        void run({ action: 'member', ...entry, remove: true })
                      }}
                    />
                  }
                />
              ))}
              {editing === 'member' && editable ? (
                <View style={styles.fields}>
                  <Input
                    label={t('dingtalk.userId')}
                    value={member.userId}
                    onChange={(userId) => setMember({ ...member, userId })}
                  />
                  <Input
                    label={t('dingtalk.name')}
                    value={member.name}
                    onChange={(name) => setMember({ ...member, name })}
                  />
                  <Button
                    label={t('dingtalk.bind')}
                    disabled={locked || !isDingTalkUpdate(bind)}
                    onPress={() => {
                      void run(bind).then((success) => {
                        if (success) {
                          setEditing(null)
                          setMember({ userId: '', name: '' })
                        }
                      })
                    }}
                  />
                </View>
              ) : null}
              <SectionLabel
                help={<InfoTip title={t('dingtalk.groups')} text={t('dingtalk.internalOnly')} />}
                right={
                  editable ? (
                    <Button
                      label={t('dingtalk.addGroup')}
                      kind="quiet"
                      disabled={busy}
                      onPress={() => setEditing(editing === 'group' ? null : 'group')}
                    />
                  ) : undefined
                }
              >
                {t('dingtalk.groups')}
              </SectionLabel>
              {state.groups.map((entry) => (
                <View key={entry.id}>
                  <Row
                    title={entry.name}
                    detail={t(`dingtalk.mode.${entry.mode}`)}
                    right={
                      <Button
                        label={t('dingtalk.remove')}
                        kind="quiet"
                        disabled={locked}
                        onPress={() => {
                          void run({ action: 'group', ...entry, remove: true })
                        }}
                      />
                    }
                  />
                  {!locked ? (
                    <View style={styles.actions}>
                      {(['approval', 'free'] as const).map((mode) => (
                        <Button
                          key={mode}
                          label={t(`dingtalk.mode.${mode}`)}
                          kind={mode === entry.mode ? 'solid' : 'plain'}
                          disabled={mode === entry.mode}
                          onPress={() => {
                            void run({ action: 'group', ...entry, mode })
                          }}
                        />
                      ))}
                    </View>
                  ) : null}
                </View>
              ))}
              {editing === 'group' && editable ? (
                <View style={styles.fields}>
                  <Input
                    label={t('dingtalk.groupId')}
                    value={group.id}
                    onChange={(id) => setGroup({ ...group, id })}
                  />
                  <Input
                    label={t('dingtalk.name')}
                    value={group.name}
                    onChange={(name) => setGroup({ ...group, name })}
                  />
                  <Button
                    label={t('dingtalk.addGroup')}
                    disabled={locked || !isDingTalkUpdate(allow)}
                    onPress={() => {
                      void run(allow).then((success) => {
                        if (success) {
                          setEditing(null)
                          setGroup({ id: '', name: '' })
                        }
                      })
                    }}
                  />
                </View>
              ) : null}
              <SectionLabel
                help={<InfoTip title={t('dingtalk.coverage')} text={t('dingtalk.noHistory')} />}
              >
                {t('dingtalk.coverage')}
              </SectionLabel>
              {state.gaps.map(({ from, to }) => (
                <Text key={from} style={[styles.note, { color: c.ink2, fontSize: font.size.meta }]}>
                  {new Date(from).toLocaleString()} –{' '}
                  {to === null ? t('dingtalk.openGap') : new Date(to).toLocaleString()}
                </Text>
              ))}
              {state.limited ? (
                <Text style={[styles.note, { color: c.wait }]}>{t('dingtalk.limited')}</Text>
              ) : null}
              {state.pendingChecks ? (
                <Text style={[styles.note, { color: c.wait }]}>
                  {t('dingtalk.pendingCheck', { n: state.pendingChecks })}
                </Text>
              ) : null}
            </>
          ) : null}
          {failed || view?.error ? (
            <Text accessibilityRole="alert" style={[styles.note, { color: c.err }]}>
              {t('dingtalk.failed')}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  fields: { gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
  field: { gap: 4 },
  input: { borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12 },
  note: { paddingHorizontal: 16, paddingVertical: 6 },
})
