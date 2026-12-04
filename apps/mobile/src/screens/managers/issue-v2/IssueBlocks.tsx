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
  ManagerIssueDetailView,
  ManagerIssueNeed,
  ManagerIssueNumber,
  ManagerIssueV2View,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import { useChannel, useKey } from '../../../shell/services'
import { useT } from '../../../ui/i18n'
import { useTheme } from '../../../ui/theme'
import { Issue } from '../Issue'
import { IssueContext } from '../IssueRelations'
import type { IssueV2Commands } from './data'
import { IssueTimeline } from './IssueTimeline'
import { eventLine, shortAgo, whyText } from './labels'
import { StateChip } from './parts'

export interface IssueLinks {
  onOpenIssue(id: string): void
  onOpenItem(id: string): void
  onOpenSession(threadId: string, title?: string): void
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
  const staleBy = contents?.staleBy ?? []
  const capture = issue.capture
  return (
    <View style={styles.blocks} testID={`iv2-detail:${id}`}>
      <View style={styles.head}>
        <StateChip state={state} outcome={issue.outcome} label={label} />
        <Text style={{ color: c.ink, fontSize: font.size.title + 2, fontWeight: '600' }}>
          {issue.title}
        </Text>
        {issue.summary ? (
          <View style={styles.summary}>
            <Text style={{ color: c.ink2, fontSize: font.size.body - 1, lineHeight: 21 }}>
              {issue.summary.text}
            </Text>
            <View style={styles.summaryMeta}>
              <Text style={{ color: c.ink3, fontSize: font.size.meta }}>
                {t('mgr.x.summary.by', { ago: shortAgo(issue.summary.at, now, t) })}
              </Text>
              {staleBy.length ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: staleOpen }}
                  hitSlop={8}
                  onPress={() => setStaleOpen(!staleOpen)}
                  testID="iv2-stale"
                >
                  <Text style={{ color: c.wait, fontSize: font.size.meta }}>
                    {t('mgr.x.stale', { n: staleBy.length })} {staleOpen ? '▾' : '▸'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}
        {staleOpen
          ? staleBy.map((event) => {
              const line = eventLine(event, t)
              return (
                <Text key={event.seq} style={{ color: c.ink3, fontSize: font.size.meta }}>
                  · {line.who} {line.text}
                </Text>
              )
            })
          : null}
        {issue.wait && state === 'stuck' ? (
          <Text style={{ color: overdue ? c.wait : c.ink3, fontSize: font.size.meta }}>
            {t('mgr.x.wait.until', {
              what: issue.wait.what,
              when: shortAgo(issue.wait.checkAt, Math.max(now, issue.wait.checkAt), t),
            })}
          </Text>
        ) : null}
        {capture && capture.raw.trim() !== issue.title.trim() && !compact ? (
          <View style={[styles.raw, { borderLeftColor: c.line3, backgroundColor: c.sunken }]}>
            <Text style={{ color: c.ink3, fontSize: font.size.meta }}>
              {t('mgr.x.capture.raw')}
            </Text>
            <Text style={{ color: c.ink2, fontSize: font.size.meta + 1 }}>{capture.raw}</Text>
          </View>
        ) : null}
        {issue.mergedInto ? (
          <Pressable
            accessibilityRole="link"
            onPress={() => links.onOpenIssue(issue.mergedInto ?? '')}
          >
            <Text style={{ color: c.accent, fontSize: font.size.meta + 1 }}>
              {t('mgr.x.mergedInto', { id: issue.mergedInto })} ↗
            </Text>
          </Pressable>
        ) : null}
      </View>
      {contents?.needs.length ? (
        <View style={styles.needs} testID="iv2-needs">
          <Text style={{ color: c.wait, fontSize: font.size.meta + 1, fontWeight: '600' }}>
            {t('mgr.x.sec.needs')} · {contents.needs.length}
          </Text>
          <NeedCards manager={manager} view={view} needs={contents.needs} links={links} />
        </View>
      ) : null}
      <IssueTimeline
        id={id}
        first={contents?.timeline ?? null}
        pages={v2.timelines[id]}
        commands={commands}
        loading={(key) => v2.loading.includes(key)}
        now={now}
        compact={compact}
      />
    </View>
  )
}

/** 需要你：条目用控制台的卡片；分页看板里卡片的完整内容要另读 board.detail */
function NeedCards({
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
              >
                <Text style={{ color: c.accent, fontSize: font.size.meta }}>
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
  blocks: { gap: 18 },
  head: { gap: 8 },
  summary: { gap: 2 },
  summaryMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  raw: { gap: 2, padding: 8, borderLeftWidth: 2 },
  needs: { gap: 8 },
  need: { gap: 4 },
  card: { marginHorizontal: -12, marginVertical: -8 },
  lineNeed: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderWidth: 1,
  },
})
