// 对话里点 X-n 拉起的半屏卡（71 号 8.6）：详情的前三块（状态现状、需要你、最近 5 条时间线），
// 标题行的“打开 issue”进整屏详情。快速记录后的提示条（Toast）也放这里：3 秒后自己消失，点了打开那条。
import type { ManagerBoardTopicView, ManagerView } from '@litch/core'
import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text } from 'react-native'
import type {
  ManagerIssueNumber,
  ManagerIssueV2View,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import { useT } from '../../../ui/i18n'
import { useTheme } from '../../../ui/theme'
import { BoardError } from '../BoardError'
import { DiscussionDrawer } from '../DiscussionDrawer'
import { type IssueV2Commands, useIssueV2Watch, useNow } from './data'
import { IssueBlocks, type IssueLinks } from './IssueBlocks'

export function IssueV2Sheet({
  manager,
  view,
  v2,
  id,
  commands,
  links,
  onClose,
}: {
  manager: ManagerView
  view: ManagerBoardTopicView
  v2: ManagerIssueV2View
  id: ManagerIssueNumber
  commands: IssueV2Commands
  links: IssueLinks
  onClose(): void
}) {
  const t = useT()
  const { c } = useTheme()
  const now = useNow()
  const [watcher] = useState(() => `issue-sheet:${Math.random().toString(36).slice(2)}`)
  useIssueV2Watch(commands, watcher, [id])
  const detail = v2.details[id]
  const full = () => {
    onClose()
    links.onOpenIssue(id)
  }
  return (
    <DiscussionDrawer
      visible
      id={id}
      title={detail?.issue.title ?? ''}
      backLabel={t('mgr.x.openFull')}
      testID={`iv2-sheet:${id}`}
      open={{ label: t('mgr.x.openFull'), onPress: full }}
      stickToEnd={false}
      onClose={onClose}
      onBack={full}
    >
      {detail ? (
        <IssueBlocks
          manager={manager}
          view={view}
          v2={v2}
          detail={detail}
          commands={commands}
          now={now}
          compact
          links={{
            ...links,
            onOpenItem: (next) => {
              onClose()
              links.onOpenItem(next)
            },
          }}
        />
      ) : v2.error ? (
        <BoardError error={v2.error} />
      ) : (
        <Text style={{ color: c.ink3 }}>{t('manager.loading')}</Text>
      )}
    </DiscussionDrawer>
  )
}

/** 顶栏下方的一条提示：“已记为 X-17 ↗”，3 秒后消失 */
export function Toast({
  text,
  onPress,
  onDone,
}: {
  text: string
  onPress(): void
  onDone(): void
}) {
  const { c, radius } = useTheme()
  useEffect(() => {
    const timer = setTimeout(onDone, 3000)
    return () => clearTimeout(timer)
  }, [onDone])
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLiveRegion="polite"
      testID="iv2-toast"
      onPress={onPress}
      style={[styles.toast, { backgroundColor: c.ink, borderRadius: radius.l }]}
    >
      <Text style={{ color: c.win, fontSize: 14, fontWeight: '600' }}>{text} ↗</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  toast: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 24,
    alignItems: 'center',
    padding: 12,
    zIndex: 10,
  },
})
