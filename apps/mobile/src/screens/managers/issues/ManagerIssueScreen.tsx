// 经理 issue 的完整讨论页：和半屏抽屉同一套讨论界面（IssueThread），整页滚动，输入框在页尾。
// 特殊 issue 把原来的快速处理卡放在原帖位置，评论不代替快速处理。
import {
  keys,
  type ManagerBoardTopicView,
  type ManagerObjectId,
  type ManagerView,
  type SuggestionView,
} from '@litch/core'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { useEffect, useState } from 'react'
import { StyleSheet, Text } from 'react-native'
import type { RootStackParamList } from '../../../nav/routes'
import { useChannel, useKey, useReplica } from '../../../shell/services'
import { useT } from '../../../ui/i18n'
import { Empty } from '../../../ui/kit/controls'
import { Screen } from '../../../ui/kit/Screen'
import { useTheme } from '../../../ui/theme'
import { BoardActionScrollView, CardActionArea, CardActions } from '../CardActions'
import { Issue } from '../Issue'
import { IssueContext } from '../IssueRelations'
import { issueV2On } from '../issue-v2/data'
import { IssueDetailScreen } from '../issue-v2/IssueDetailScreen'
import { useIssueCommands, useIssueWatch, useManagerIssues } from './data'
import {
  IssueComposer,
  IssueMetaLine,
  IssueNextTag,
  IssueThread,
  IssueWaitLine,
} from './IssueThread'
import { useIssueSeen } from './issue-seen'

type Props = NativeStackScreenProps<RootStackParamList, 'ManagerIssue'>

/** 设备有 issue 第二版时 X-n 打开第二版详情（issue-v2/IssueDetailScreen），其余照旧 */
export function ManagerIssueScreen(props: Props) {
  const { deviceId, managerId, id } = props.route.params
  const replica = useReplica()
  useEffect(() => replica.openManagerBoard(deviceId, managerId), [replica, deviceId, managerId])
  const view = useKey<ManagerBoardTopicView>(keys.managerBoard(deviceId, managerId))
  if (issueV2On(view) && id.startsWith('X-')) return <IssueDetailScreen {...props} />
  return <ManagerIssueV1 {...props} />
}

function ManagerIssueV1({ route, navigation }: Props) {
  const { deviceId, managerId, id } = route.params
  const t = useT()
  const { c, font } = useTheme()
  const replica = useReplica()
  const channel = useChannel()
  useEffect(() => replica.openManagerBoard(deviceId, managerId), [replica, deviceId, managerId])
  const manager = useKey<ManagerView>(keys.manager(deviceId, managerId))
  const view = useKey<ManagerBoardTopicView>(keys.managerBoard(deviceId, managerId))
  const suggestions = useKey<readonly SuggestionView[]>(keys.suggestions) ?? []
  const device = useKey<{ connection?: string }>(keys.device(deviceId))
  const board = view?.board ?? null
  const issues = useManagerIssues(view)
  const commands = useIssueCommands({ deviceId, id: managerId }, issues.discussions === true)
  const issue = issues.details[id as keyof typeof issues.details]
  useIssueWatch({ deviceId, id: managerId }, [], [id])
  const [readError, setReadError] = useState('')
  useEffect(() => {
    let current = true
    setReadError('')
    void commands.read(id).catch((error) => {
      if (current) setReadError(String(error))
    })
    return () => {
      current = false
    }
  }, [commands, id])
  const offline = device?.connection !== 'online'
  const disabled = offline || manager?.status !== 'active'
  useIssueSeen({ manager: { deviceId, id: managerId }, issue, open: true, disabled, commands })
  const paged = Boolean(view?.paging)
  const detailId = issue && issue.kind !== 'ordinary' ? issue.id : undefined
  useEffect(() => {
    if (!paged || !detailId) return
    void channel
      .command('managers.board.detail', { deviceId, managerId, id: detailId as ManagerObjectId })
      .catch(() => {})
  }, [channel, deviceId, managerId, paged, detailId])
  const reason = t(offline ? 'issue.offline' : 'issue.readOnly')
  const openItem = (item: string) =>
    navigation.navigate('ManagerConsole', { deviceId, managerId, issue: item })
  if (!issue || !manager)
    return (
      <Screen title={t('issue.full.title')} testID="manager-issue">
        <Empty busy={!readError} title={readError || t('manager.loading')} />
      </Screen>
    )
  const post = board?.posts?.find((one) => one.id === (issue.id as string))
  const quick =
    issue.kind !== 'ordinary' && board && post && view ? (
      <IssueContext.Provider value={{ manager, board, features: view.features, open: openItem }}>
        <Issue
          manager={manager}
          post={post}
          board={board}
          suggestions={suggestions}
          talking={false}
          onTalk={() => {}}
          onBack={() => {}}
          onPosition={() => {}}
          bare
          inline
          hideDiscussion
        />
      </IssueContext.Provider>
    ) : undefined
  return (
    <Screen title={`${issue.id} · ${t('issue.full.title')}`} testID="manager-issue">
      <BoardActionScrollView testID="manager-issue-scroll" style={styles.fill}>
        <CardActionArea style={styles.body}>
          <Text style={{ color: c.ink, fontSize: font.size.title + 1, fontWeight: '600' }}>
            {issue.title}
          </Text>
          <IssueMetaLine
            withKind
            head={{
              ...issue,
              author: issue.author.kind,
              followUp: issue.followUp.state,
              preview: '',
            }}
            comments={issue.discussion.comments.length}
          />
          <IssueNextTag waiting={issue.waiting} withWhy />
          <IssueWaitLine full head={issue} />
          {offline ? (
            <Text testID="issue-offline" style={{ color: c.wait, fontSize: font.size.meta }}>
              {t('issue.offline')}
            </Text>
          ) : null}
          <IssueThread
            bodyMode="folded"
            key={issue.id}
            changes={board?.changes ?? []}
            manager={manager}
            issue={issue}
            disabled={disabled}
            reason={reason}
            commands={commands}
            quick={quick}
            onOpenItem={openItem}
          />
          <CardActions full>
            <IssueComposer
              manager={manager}
              issue={issue}
              disabled={disabled}
              reason={reason}
              commands={commands}
            />
          </CardActions>
        </CardActionArea>
      </BoardActionScrollView>
    </Screen>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: 16, gap: 12 },
})
