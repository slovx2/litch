// issue 详情（整屏，71 号 8.6）：状态、现状 → 需要你 → 时间线 → 折叠的工作线 / 报告 / 经理待办 / 外部 / 相关；
// 底部评论条。右上角 ⋯：完成、放弃（写原因）、重开、合并到…；不能结束时菜单项写明原因、不让点。
// 设备有 issue 第二版时 ManagerIssue 路由打开 X-n 走这里，其余仍是第一版的讨论页。
import { keys, type ManagerBoardTopicView, type ManagerView } from '@litch/core'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { useKeyboardState } from 'react-native-keyboard-controller'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type {
  ManagerChatMessageRef,
  ManagerIssueNumber,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import { requestChatReveal } from '../../../detail/chat-reveal'
import { useGrow } from '../../../detail/composer/grow'
import type { RootStackParamList } from '../../../nav/routes'
import { useKey } from '../../../shell/services'
import { useT } from '../../../ui/i18n'
import { Button, Empty } from '../../../ui/kit/controls'
import { KeyboardArea } from '../../../ui/kit/KeyboardForm'
import { Dialog, type SheetAction } from '../../../ui/kit/overlays'
import { Screen } from '../../../ui/kit/Screen'
import { useTheme } from '../../../ui/theme'
import { BoardError } from '../BoardError'
import { BoardActionScrollView } from '../CardActions'
import { commentBottomPadding } from '../comment-scroll'
import { errorText, issueV2View, useIssueV2Commands, useIssueV2Watch, useNow } from './data'
import { IssueBlocks, type IssueLinks, NeedCards } from './IssueBlocks'
import { IssueFolds } from './IssueFolds'
import { closeBlock } from './labels'
import { OriginalSheet } from './OriginalSheet'
import { PickerSheet } from './PickerSheet'

type Props = NativeStackScreenProps<RootStackParamList, 'ManagerIssue'>

const commentDrafts = new Map<string, string>()

export function IssueDetailScreen({ route, navigation }: Props) {
  const { deviceId, managerId } = route.params
  const id = route.params.id as ManagerIssueNumber
  const t = useT()
  const { c, font, radius } = useTheme()
  const insets = useSafeAreaInsets()
  const keyboardShown = useKeyboardState((state) => state.isVisible)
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
  const draftKey = JSON.stringify([deviceId, managerId, id])
  const [comment, setCommentState] = useState(() => commentDrafts.get(draftKey) ?? '')
  const commentInput = useRef<TextInput>(null)
  const grow = useGrow(commentInput, comment)
  const setComment = (value: string) => {
    setCommentState(value)
    if (value) commentDrafts.set(draftKey, value)
    else commentDrafts.delete(draftKey)
  }
  const [original, setOriginal] = useState<ManagerChatMessageRef | null>(null)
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
    // 当前经理会话里的消息切到对话页签去找；经理重置前的旧会话直接读设备保存的原文
    onOpenOriginal: (ref) => {
      if (ref.threadId !== manager?.threadId) return setOriginal(ref)
      requestChatReveal(deviceId, ref)
      navigation.navigate('ManagerConsole', { deviceId, managerId, tab: 'chat' })
    },
  }
  if (!manager || !view || !v2 || !detail)
    return (
      <Screen title={id} testID="iv2-detail-screen">
        {v2?.error ? (
          <View style={{ padding: 12 }}>
            <BoardError error={v2.error} testID="iv2-detail-load-error" />
          </View>
        ) : (
          <Empty busy title={t('manager.loading')} />
        )}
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
      <KeyboardArea>
        <BoardActionScrollView
          testID="iv2-detail-scroll"
          style={styles.fill}
          contentContainerStyle={styles.body}
        >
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
          {contents ? (
            <IssueFolds
              issue={issue}
              contents={contents}
              links={links}
              renderReports={(reports) => (
                <NeedCards
                  manager={manager}
                  view={view}
                  needs={reports.map((head) => ({ kind: 'object', head, related: false }))}
                  links={links}
                />
              )}
            />
          ) : null}
        </BoardActionScrollView>
        <View
          testID="iv2-comment-bar"
          style={[
            styles.bar,
            {
              borderTopColor: c.line1,
              backgroundColor: c.panel,
              paddingBottom: commentBottomPadding(10, insets.bottom, keyboardShown),
            },
          ]}
        >
          {ended ? (
            <Text style={{ color: c.ink3, fontSize: font.size.meta }}>
              {t('mgr.x.comment.ended')}
            </Text>
          ) : null}
          <View style={styles.barRow}>
            <TextInput
              ref={commentInput}
              {...grow}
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
                  minHeight: 40,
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
      </KeyboardArea>
      {menu ? <IssueMenu actions={actions} onClose={() => setMenu(false)} /> : null}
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
      {original ? (
        <OriginalSheet target={original} commands={commands} onClose={() => setOriginal(null)} />
      ) : null}
    </Screen>
  )
}

/**
 * ⋯ 的下拉小菜单：挂在顶栏右下，点外侧收起。不能点的项淡色，原因写在菜单末尾（去重后一行一条）。
 */
function IssueMenu({ actions, onClose }: { actions: SheetAction[]; onClose(): void }) {
  const t = useT()
  const { c, font, radius } = useTheme()
  const reasons = [...new Set(actions.flatMap((action) => action.disabled ?? []))]
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('app.cancel')}
        onPress={onClose}
        style={StyleSheet.absoluteFill}
      />
      <View
        role="menu"
        testID="iv2-menu-list"
        style={[
          styles.menu,
          { borderColor: c.line2, borderRadius: radius.m, backgroundColor: c.raised },
        ]}
      >
        {actions.map((action) => (
          <Pressable
            key={action.label}
            role="menuitem"
            aria-disabled={Boolean(action.disabled)}
            accessibilityLabel={
              action.disabled ? `${action.label} · ${action.disabled}` : action.label
            }
            disabled={Boolean(action.disabled)}
            testID={action.testID}
            onPress={() => {
              onClose()
              action.onPress()
            }}
            style={({ pressed }) => [
              styles.menuItem,
              { backgroundColor: pressed ? c.press : 'transparent' },
            ]}
          >
            <Text style={{ color: action.disabled ? c.ink3 : c.ink, fontSize: font.size.body }}>
              {action.label}
            </Text>
          </Pressable>
        ))}
        {reasons.map((reason) => (
          <Text key={reason} style={[styles.menuNote, { color: c.ink3 }]}>
            {reason}
          </Text>
        ))}
      </View>
    </>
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
  fill: { flex: 1, minHeight: 0 },
  body: { padding: 12, gap: 16 },
  bar: { gap: 4, paddingHorizontal: 10, paddingTop: 10, borderTopWidth: 1 },
  barRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8, maxHeight: 140 },
  reason: { borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8 },
  menu: {
    position: 'absolute',
    top: 4,
    right: 8,
    zIndex: 10,
    minWidth: 180,
    maxWidth: 260,
    padding: 4,
    borderWidth: 1,
  },
  menuItem: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 10 },
  menuNote: { paddingHorizontal: 10, paddingBottom: 6, fontSize: 12 },
  dialogButtons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
})
