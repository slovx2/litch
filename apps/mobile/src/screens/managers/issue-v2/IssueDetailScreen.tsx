// issue 详情（整屏，71 号 8.6）：状态、现状 → 需要你 → 时间线 → 折叠的工作线 / 报告 / 经理待办 / 外部 / 相关；
// 底部评论条。右上角 ⋯：完成、放弃（写原因）、重开、合并到…；不能结束时菜单项写明原因、不让点。
// 设备有 issue 第二版时 ManagerIssue 路由打开 X-n 走这里，其余仍是第一版的讨论页。
import { keys, type ManagerBoardTopicView, type ManagerView } from '@litch/core'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { useState } from 'react'
import { StyleSheet, Text, TextInput, View } from 'react-native'
import type { ManagerIssueNumber } from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import type { RootStackParamList } from '../../../nav/routes'
import { useKey } from '../../../shell/services'
import { useT } from '../../../ui/i18n'
import { Button, Empty } from '../../../ui/kit/controls'
import { Dialog, Sheet, type SheetAction } from '../../../ui/kit/overlays'
import { Screen } from '../../../ui/kit/Screen'
import { useTheme } from '../../../ui/theme'
import { BoardActionScrollView } from '../CardActions'
import { errorText, issueV2View, useIssueV2Commands, useIssueV2Watch, useNow } from './data'
import { IssueBlocks, type IssueLinks } from './IssueBlocks'
import { IssueFolds } from './IssueFolds'
import { closeBlock } from './labels'
import { PickerSheet } from './PickerSheet'

type Props = NativeStackScreenProps<RootStackParamList, 'ManagerIssue'>

export function IssueDetailScreen({ route, navigation }: Props) {
  const { deviceId, managerId } = route.params
  const id = route.params.id as ManagerIssueNumber
  const t = useT()
  const { c, font, radius, hit } = useTheme()
  const now = useNow()
  const manager = useKey<ManagerView>(keys.manager(deviceId, managerId))
  const view = useKey<ManagerBoardTopicView>(keys.managerBoard(deviceId, managerId))
  const device = useKey<{ connection?: string }>(keys.device(deviceId))
  const v2 = issueV2View(view)
  const commands = useIssueV2Commands({ deviceId, id: managerId })
  const [watcher] = useState(() => `issue-detail:${Math.random().toString(36).slice(2)}`)
  useIssueV2Watch(commands, watcher, [id])
  const [menu, setMenu] = useState(false)
  const [closing, setClosing] = useState<'done' | 'dropped' | null>(null)
  const [merging, setMerging] = useState(false)
  const [comment, setComment] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const detail = v2?.details[id]
  const offline = device?.connection !== 'online'
  const readOnly = offline || manager?.status !== 'active'
  const reason = t(offline ? 'issue.offline' : 'issue.readOnly')
  const links: IssueLinks = {
    onOpenIssue: (next) => navigation.push('ManagerIssue', { deviceId, managerId, id: next }),
    onOpenItem: (next) =>
      navigation.navigate('ManagerConsole', { deviceId, managerId, issue: next }),
    onOpenSession: (sessionId, title) =>
      navigation.push('Detail', { deviceId, sessionId, ...(title ? { title } : {}) }),
  }
  if (!manager || !view || !v2 || !detail)
    return (
      <Screen title={id} testID="iv2-detail-screen">
        <Empty busy={!v2?.error} title={v2?.error ?? t('manager.loading')} />
      </Screen>
    )
  const { issue, contents } = detail
  const ended = issue.state === 'ended'
  const writing = v2.writing.includes(id)
  const head = {
    needs: issue.needs ?? { count: 0, related: 0 },
    lines: issue.lines ?? { running: 0, failed: 0, total: 0 },
    replyOwed:
      [...Object.values(v2.list.groups)]
        .flatMap((group) => group.entries)
        .find((one) => one.id === id)?.replyOwed ?? Boolean(issue.missingResultReply),
  }
  const block = closeBlock(head)
  const run = (work: () => Promise<unknown>) => {
    setError('')
    void work().catch((cause) => setError(errorText(cause)))
  }
  const blocked = readOnly ? reason : block ? t(`mgr.x.block.${block}`) : undefined
  const actions: SheetAction[] = ended
    ? [
        {
          label: t('mgr.x.reopen'),
          testID: 'iv2-menu:reopen',
          ...(readOnly ? { disabled: reason } : {}),
          onPress: () => run(() => commands.reopen(id)),
        },
      ]
    : [
        {
          label: t('mgr.x.done'),
          testID: 'iv2-menu:done',
          ...(blocked ? { disabled: blocked } : {}),
          onPress: () => setClosing('done'),
        },
        {
          label: t('mgr.x.drop'),
          testID: 'iv2-menu:drop',
          ...(blocked ? { disabled: blocked } : {}),
          onPress: () => setClosing('dropped'),
        },
        {
          label: t('mgr.x.mergeTo'),
          testID: 'iv2-menu:merge',
          ...(readOnly ? { disabled: reason } : {}),
          onPress: () => setMerging(true),
        },
      ]
  const send = async () => {
    const body = comment.trim()
    if (!body || sending) return
    setSending(true)
    setError('')
    try {
      await commands.comment(id, issue.revision, body)
      setComment('')
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setSending(false)
    }
  }
  return (
    <Screen
      title={id}
      testID="iv2-detail-screen"
      actions={[
        {
          label: t('mgr.x.menu'),
          icon: 'more',
          testID: 'iv2-menu',
          disabled: writing,
          onPress: () => setMenu(true),
        },
      ]}
    >
      <BoardActionScrollView style={styles.fill} contentContainerStyle={styles.body}>
        {error ? (
          <Text accessibilityRole="alert" style={{ color: c.err }} testID="iv2-detail-error">
            {error}
          </Text>
        ) : null}
        <IssueBlocks
          manager={manager}
          view={view}
          v2={v2}
          detail={detail}
          commands={commands}
          now={now}
          links={links}
        />
        {contents ? <IssueFolds issue={issue} contents={contents} links={links} /> : null}
      </BoardActionScrollView>
      <View style={[styles.bar, { borderTopColor: c.line1, backgroundColor: c.panel }]}>
        {ended ? (
          <Text style={{ color: c.ink3, fontSize: font.size.meta }}>
            {t('mgr.x.comment.ended')}
          </Text>
        ) : null}
        <View style={styles.barRow}>
          <TextInput
            value={comment}
            onChangeText={setComment}
            multiline
            editable={!readOnly}
            placeholder={readOnly ? reason : t('mgr.x.comment')}
            placeholderTextColor={c.ink3}
            accessibilityLabel={t('mgr.x.comment')}
            testID="iv2-comment"
            style={[
              styles.input,
              {
                minHeight: hit - 4,
                color: c.ink,
                borderColor: c.line2,
                borderRadius: radius.m,
                backgroundColor: c.sunken,
                fontSize: font.size.body,
              },
            ]}
          />
          <Button
            kind="plain"
            label={t('mgr.x.comment.send')}
            busy={sending}
            disabled={readOnly || !comment.trim()}
            testID="iv2-comment-send"
            onPress={() => void send()}
          />
        </View>
      </View>
      <Sheet visible={menu} title={id} actions={actions} onClose={() => setMenu(false)} />
      {closing ? (
        <ReasonDialog
          outcome={closing}
          onClose={() => setClosing(null)}
          onSubmit={(text) => run(() => commands.close(id, closing, text || undefined))}
        />
      ) : null}
      {merging ? (
        <PickerSheet
          commands={commands}
          title={t('mgr.x.mergeTo')}
          exclude={id}
          onClose={() => setMerging(false)}
          onPick={(into) => {
            if (into && into !== 'none') run(() => commands.merge(id, into))
          }}
        />
      ) : null}
    </Screen>
  )
}

/** 完成、放弃前写一行原因：放弃必填，完成可空 */
function ReasonDialog({
  outcome,
  onClose,
  onSubmit,
}: {
  outcome: 'done' | 'dropped'
  onClose(): void
  onSubmit(reason: string): void
}) {
  const t = useT()
  const { c, font, radius, hit } = useTheme()
  const [text, setText] = useState('')
  const required = outcome === 'dropped'
  const ok = !required || Boolean(text.trim())
  return (
    <Dialog visible onClose={onClose}>
      <Text style={{ color: c.ink, fontSize: font.size.title, fontWeight: '600' }}>
        {t(required ? 'mgr.x.drop' : 'mgr.x.done')}
      </Text>
      <TextInput
        autoFocus
        value={text}
        onChangeText={setText}
        placeholder={t(required ? 'mgr.x.drop.reason' : 'mgr.x.done.reason')}
        placeholderTextColor={c.ink3}
        accessibilityLabel={t(required ? 'mgr.x.drop.reason' : 'mgr.x.done.reason')}
        testID="iv2-reason"
        style={[
          styles.reason,
          {
            minHeight: hit,
            color: c.ink,
            borderColor: c.line2,
            borderRadius: radius.m,
            backgroundColor: c.panel,
          },
        ]}
      />
      <View style={styles.dialogButtons}>
        <Button kind="plain" label={t('app.cancel')} onPress={onClose} />
        <Button
          label={t(required ? 'mgr.x.drop' : 'mgr.x.done')}
          spoken={ok ? undefined : t('mgr.x.drop.required')}
          disabled={!ok}
          testID="iv2-reason-ok"
          onPress={() => {
            onClose()
            onSubmit(text.trim())
          }}
        />
      </View>
    </Dialog>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: 12, gap: 18 },
  bar: { gap: 4, padding: 8, borderTopWidth: StyleSheet.hairlineWidth },
  barRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8, maxHeight: 140 },
  reason: { borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8 },
  dialogButtons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
})
