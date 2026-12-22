// issue 详情的前三块（详情页与对话里的半屏卡共用）：状态与现状 → 需要你（照旧的条目卡竖排）→ 时间线。
// “需要你”的条目卡就是控制台的 Issue 组件，作答、忽略、交付行为与条目页一致；相关条目卡上方标“属于 X-n ↗”。
// 线的待答请求只写一行“线「…」等你批准 ↗”，跳到那条线处理。
import {
  keys,
  type ManagerBoardTopicView,
  type ManagerObjectId,
  type ManagerView,
  type SuggestionView,
} from '@litch/core'
import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type {
  ManagerChatMessageRef,
  ManagerIssueDetailView,
  ManagerIssueNeed,
  ManagerIssueNumber,
  ManagerIssueV2View,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import { useChannel, useKey } from '../../../shell/services'
import { useT } from '../../../ui/i18n'
import { useTheme } from '../../../ui/theme'
import { Issue } from '../Issue'
import { Markdown } from '../IssueMarkdown'
import { IssueContext } from '../IssueRelations'
import type { IssueV2Commands } from './data'
import { issueBodySection } from './discussion'
import { IssueTimeline } from './IssueTimeline'
import { eventLine, shortAgo, whyText } from './labels'
import { OriginEditor } from './OriginPicker'
import { StateChip } from './parts'

export interface IssueLinks {
  onOpenIssue(id: string): void
  onOpenItem(id: string): void
  onOpenSession(threadId: string, title?: string): void
  /** 时间线“原文 ↗”：切到经理对话定位那条消息 */
  onOpenOriginal?(ref: ManagerChatMessageRef): void
}

export function IssueBlocks({
  manager,
  view,
  v2,
  detail,
  commands,
  now,
  compact,
  links,
}: {
  manager: ManagerView
  view: ManagerBoardTopicView
  v2: ManagerIssueV2View
  detail: ManagerIssueDetailView
  commands: IssueV2Commands
  now: number
  compact?: boolean
  links: IssueLinks
}) {
  const t = useT()
  const { c, font } = useTheme()
  const device = useKey<{ connection?: string }>(keys.device(manager.deviceId))
  const offline = device?.connection !== 'online'
  const readOnly = offline || manager.status !== 'active'
  const disabledReason = t(offline ? 'issue.offline' : 'issue.readOnly')
  const { issue, contents } = detail
  const id = issue.id as ManagerIssueNumber
  const state = issue.state ?? 'active'
  const why = issue.stateWhy
  const overdue = Boolean(issue.wait && issue.wait.checkAt <= now && why?.startsWith('external_'))
  // 状态小标：已结束写结果（并入写目标），其余写状态加原因（等你不加）
  const label =
    state === 'ended'
      ? issue.outcome
        ? t(`mgr.x.outcome.${issue.outcome}`, { id: issue.mergedInto ?? '' })
        : t('mgr.x.state.ended')
      : why && why !== 'needs'
        ? `${t(`mgr.x.state.${state}`)} · ${whyText(why, t, overdue)}`
        : t(`mgr.x.state.${state}`)
  const [staleOpen, setStaleOpen] = useState(false)
  const [bodyOpenFor, setBodyOpenFor] = useState<string | null>(null)
  const bodyOpen = bodyOpenFor === id
  const staleBy = contents?.staleBy ?? []
  const capture = issue.capture
  const untriaged = Boolean(capture && !capture.triaged)
  const bodySection = compact ? null : issueBodySection(issue)
  const content = (
    <View style={styles.blocks} testID={`iv2-detail:${id}`}>
      <View style={styles.head}>
        <StateChip state={state} outcome={issue.outcome} label={label} />
        <Text
          style={{
            color: untriaged ? c.ink3 : c.ink,
            fontSize: 20,
            fontWeight: '600',
            fontStyle: untriaged ? 'italic' : 'normal',
          }}
        >
          {issue.title}
        </Text>
        <OriginEditor
          issue={issue}
          listFilter={v2.list.filter}
          commands={commands}
          readOnly={readOnly}
          disabledReason={disabledReason}
          writing={v2.writing.includes(id)}
          compact={compact}
        />
        {/* 现状一段话，末尾跟着小字“经理 · 时间”；过时时再跟“之后有 n 条更新”，点开列出 */}
        {issue.summary ? (
          <Text style={{ color: c.ink2, fontSize: 14 }}>
            {issue.summary.text}{' '}
            <Text style={{ color: c.ink3, fontSize: 12 }}>
              {t('mgr.x.summary.by', { ago: shortAgo(issue.summary.at, now, t) })}
            </Text>
            {staleBy.length ? (
              <Text
                accessibilityRole="button"
                accessibilityState={{ expanded: staleOpen }}
                onPress={() => setStaleOpen(!staleOpen)}
                testID="iv2-stale"
                style={{ color: c.wait, fontSize: 12 }}
              >
                {' · '}
                {t('mgr.x.stale', { n: staleBy.length })} {staleOpen ? '▾' : '▸'}
              </Text>
            ) : null}
          </Text>
        ) : null}
        {staleOpen
          ? staleBy.map((event) => {
              const line = eventLine(event, t)
              return (
                <Text key={event.seq} style={{ color: c.ink3, fontSize: 12 }}>
                  · {line.who} {line.text}
                </Text>
              )
            })
          : null}
        {issue.wait && state === 'stuck' ? (
          <Text style={{ color: overdue ? c.wait : c.ink3, fontSize: 12 }}>
            {t('mgr.x.wait.until', {
              what: issue.wait.what,
              when: shortAgo(issue.wait.checkAt, Math.max(now, issue.wait.checkAt), t),
            })}
          </Text>
        ) : null}
        {issue.mergedInto ? (
          <Pressable
            accessibilityRole="link"
            onPress={() => links.onOpenIssue(issue.mergedInto ?? '')}
          >
            <Text style={{ color: c.accent, fontSize: font.size.meta }}>
              {t('mgr.x.mergedInto', { id: issue.mergedInto })} ↗
            </Text>
          </Pressable>
        ) : null}
      </View>
      {contents?.needs.length ? (
        <View style={styles.needs} testID="iv2-needs">
          <Text style={{ color: c.wait, fontSize: font.size.meta, fontWeight: '600' }}>
            {t('mgr.x.sec.needs')} · {contents.needs.length}
          </Text>
          <NeedCards manager={manager} view={view} needs={contents.needs} links={links} />
        </View>
      ) : null}
      {bodySection ? (
        <View style={styles.bodySec}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: bodyOpen }}
            testID="iv2-body-toggle"
            onPress={() => setBodyOpenFor(bodyOpen ? null : id)}
            style={styles.foldHead}
          >
            <Text style={{ color: c.ink2, fontSize: font.size.meta, fontWeight: '600' }}>
              {bodyOpen ? '▾' : '▸'} {t('mgr.x.sec.body')}
            </Text>
          </Pressable>
          {bodyOpen ? (
            <View style={styles.bodyContent} testID="iv2-body">
              {bodySection.body ? <Markdown text={bodySection.body} manager={manager} /> : null}
              {bodySection.raw ? (
                <Text
                  accessibilityLabel={t('mgr.x.sec.raw')}
                  testID="iv2-body-raw"
                  style={[
                    styles.raw,
                    { color: c.ink2, fontSize: font.size.meta, borderLeftColor: c.line3 },
                    { backgroundColor: c.sunken },
                  ]}
                >
                  {bodySection.raw}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
      <IssueTimeline
        id={id}
        issue={issue}
        first={contents?.timeline ?? null}
        pages={v2.timelines[id]}
        commands={commands}
        loading={(key) => v2.loading.includes(key)}
        now={now}
        compact={compact}
        discussions={v2.discussions}
        links={compact ? undefined : links}
      />
    </View>
  )
  return view.board ? (
    <IssueContext.Provider
      value={{ manager, board: view.board, features: view.features, open: links.onOpenItem }}
    >
      {content}
    </IssueContext.Provider>
  ) : (
    content
  )
}

/** 需要你（以及详情里的报告）：条目用控制台的卡片；分页看板里卡片的完整内容要另读 board.detail */
export function NeedCards({
  manager,
  view,
  needs,
  links,
}: {
  manager: ManagerView
  view: ManagerBoardTopicView
  needs: ManagerIssueNeed[]
  links: IssueLinks
}) {
  const t = useT()
  const channel = useChannel()
  const { c, font } = useTheme()
  const suggestions = useKey<readonly SuggestionView[]>(keys.suggestions) ?? []
  const board = view.board
  const [talking, setTalking] = useState<string | null>(null)
  const missing = needs
    .filter((need) => need.kind === 'object')
    .map((need) => need.head.id)
    .filter((id) => !board?.posts?.some((post) => post.id === id))
    .join(',')
  useEffect(() => {
    if (!view.paging || !missing) return
    for (const id of missing.split(','))
      void channel
        .command('managers.board.detail', {
          deviceId: manager.deviceId,
          managerId: manager.id,
          id: id as ManagerObjectId,
        })
        .catch(() => {})
  }, [view.paging, missing, channel, manager.deviceId, manager.id])
  if (!board) return null
  return (
    <IssueContext.Provider
      value={{ manager, board, features: view.features, open: links.onOpenItem }}
    >
      {needs.map((need) => {
        if (need.kind === 'line')
          return (
            <Pressable
              key={`line:${need.threadId}`}
              accessibilityRole="link"
              testID={`iv2-need-line:${need.threadId}`}
              onPress={() => links.onOpenSession(need.threadId, need.title)}
              style={[styles.lineNeed, { borderColor: c.line1, backgroundColor: c.raised }]}
            >
              <Text style={{ flex: 1, color: c.ink, fontSize: font.size.body - 1 }}>
                {t('mgr.x.lineNeed', {
                  title: need.title,
                  what: t(`mgr.x.request.${need.request}`),
                })}
              </Text>
              <Text style={{ color: c.accent }}>↗</Text>
            </Pressable>
          )
        const post = board.posts?.find((one) => one.id === need.head.id)
        const owner = need.head.issue && need.head.issue !== 'none' ? need.head.issue : null
        return (
          <View key={need.head.id} style={styles.need} testID={`iv2-need:${need.head.id}`}>
            {need.related && owner ? (
              <Pressable
                accessibilityRole="link"
                hitSlop={6}
                onPress={() => links.onOpenIssue(owner)}
                style={styles.owner}
              >
                <Text style={{ color: c.accent, fontSize: 12 }}>
                  {t('mgr.x.belongs', { id: owner })} ↗
                </Text>
              </Pressable>
            ) : null}
            {post ? (
              // 卡片自带 12 的外边距；这里外层已有页边距，抵掉它让卡片与标题左缘对齐
              <View style={styles.card}>
                <Issue
                  manager={manager}
                  post={post}
                  board={board}
                  suggestions={suggestions}
                  talking={talking === post.id}
                  onTalk={(open) => setTalking(open ? post.id : null)}
                  onBack={() => setTalking(null)}
                  onPosition={() => {}}
                />
              </View>
            ) : (
              <Text style={{ color: c.ink3, fontSize: font.size.meta }}>
                {need.head.id} {need.head.title}
              </Text>
            )}
          </View>
        )
      })}
    </IssueContext.Provider>
  )
}

const styles = StyleSheet.create({
  blocks: { gap: 16 },
  head: { gap: 6 },
  bodySec: { gap: 8 },
  foldHead: { minHeight: 32, justifyContent: 'center' },
  bodyContent: { gap: 8, minWidth: 0 },
  raw: { padding: 8, borderLeftWidth: 2 },
  needs: { gap: 10 },
  need: { gap: 4 },
  owner: { alignSelf: 'flex-end' },
  card: { marginHorizontal: -12, marginVertical: -8 },
  lineNeed: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderWidth: 1,
  },
})
