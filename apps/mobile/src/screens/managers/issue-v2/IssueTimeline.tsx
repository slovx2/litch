// issue 详情的时间线（71 号 4.7、8.3、12.2、12.4）：新在前，[全部 | 讨论] 两档；同一条线连续回报、小改动、待办增减、
// 同一条目上连续的讨论折成一行，点开展开。条目讨论（单行、折叠行、有讨论的已作答行）就地展开完整讨论；
// 经理归纳的用户发言带“经理归纳”小标和“原文 ↗”。
// 详情首读带最近 20 条“全部”，更早的和“讨论”用 managers.issue.timeline 翻；compact（对话里的半屏卡）只列最近 5 条。
import { type ReactNode, useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type {
  ManagerIssueEvent,
  ManagerIssueNumber,
  ManagerIssueTimelinePage,
  ManagerIssueV2View,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import {
  foldManagerIssueTimeline,
  type ManagerIssueTimelineRow,
} from '../../../../../../packages/core/src/projection/manager-issue-v2-rows.mts'
import type { ManagerIssue } from '../../../../../../packages/protocol/src/manager-issues.mts'
import type { ManagerPostId } from '../../../../../../packages/protocol/src/manager-posts.mts'
import { useT } from '../../../ui/i18n'
import { Button } from '../../../ui/kit/controls'
import { useTheme } from '../../../ui/theme'
import type { IssueV2Commands } from './data'
import {
  buildIssueTalkRows,
  filterTalkEvents,
  type IssueTalkRow,
  resolveTimelineTalkText,
} from './discussion'
import { type DiscussionLinks, DiscussionPanel, TalkEntryRow, WordsRow } from './IssueDiscussion'
import { eventLine, foldText, shortAgo } from './labels'

export function IssueTimeline({
  id,
  issue,
  first,
  pages,
  commands,
  loading,
  now,
  compact,
  discussions,
  links,
}: {
  id: ManagerIssueNumber
  /** issue 详情（含完整评论与问答，避免只显示时间线 160 字 preview） */
  issue: ManagerIssue
  /** 详情首读带的最近一页“全部” */
  first: ManagerIssueTimelinePage | null
  pages: { all?: ManagerIssueTimelinePage; talk?: ManagerIssueTimelinePage } | undefined
  commands: IssueV2Commands
  loading: (key: string) => boolean
  now: number
  compact?: boolean
  /** 读过的条目讨论（issuesV2.discussions） */
  discussions: ManagerIssueV2View['discussions']
  /** 打开条目卡、跳回对话原文；不给时讨论不能展开（对话里的半屏卡） */
  links?: DiscussionLinks | undefined
}) {
  const t = useT()
  const { c, font, radius, hit } = useTheme()
  const [filter, setFilter] = useState<'all' | 'talk'>('all')
  const page = filter === 'all' ? (pages?.all ?? first) : pages?.talk
  useEffect(() => {
    if (filter === 'talk' && !pages?.talk) void commands.timeline(id, 'talk').catch(() => {})
  }, [filter, pages?.talk, commands, id])
  const allEvents = (pages?.all ?? first)?.entries ?? []
  const talkRows: IssueTalkRow[] =
    filter === 'talk'
      ? buildIssueTalkRows(
          issue.discussion,
          pages?.talk?.entries ?? filterTalkEvents(first?.entries ?? []),
        )
      : []
  const rows: IssueTalkRow[] =
    filter === 'talk'
      ? talkRows
      : foldManagerIssueTimeline(compact ? allEvents.slice(0, 5) : allEvents)
  const counts = { ...first?.discussions, ...pages?.all?.discussions, ...pages?.talk?.discussions }
  const panel = (objectId: ManagerPostId, linked: Linked[]) =>
    links ? (
      <DiscussionPanel
        objectId={objectId}
        events={linked}
        discussion={discussions[objectId]}
        commands={commands}
        links={links}
        now={now}
      />
    ) : null
  const renderEvent = (event: ManagerIssueEvent) => {
    if (event.kind === 'comment' || event.kind === 'question' || event.kind === 'answer')
      return (
        <TalkEntryRow
          key={event.seq}
          now={now}
          entry={{
            kind: 'talk',
            id:
              event.kind === 'comment'
                ? `comment:${event.body.commentId}`
                : `${event.kind}:${event.body.questionId}`,
            role: event.kind,
            at: event.at,
            actor: event.actor,
            text: resolveTimelineTalkText(event, issue.discussion),
            ...(event.via ? { via: event.via } : {}),
            seq: event.seq,
          }}
        />
      )
    if (event.kind === 'user_words')
      return (
        <WordsRow key={event.seq} event={event} now={now} onOpenOriginal={links?.onOpenOriginal} />
      )
    if (links && event.kind === 'item_discussed')
      return (
        <Expandable key={event.seq} event={event} now={now} lead>
          {panel(event.body.id, [event])}
        </Expandable>
      )
    if (links && event.kind === 'item_resolved' && counts[event.body.id])
      return (
        <Expandable key={event.seq} event={event} now={now}>
          {panel(event.body.id, [event])}
        </Expandable>
      )
    return <EventRow key={event.seq} event={event} now={now} />
  }
  const renderRow = (row: IssueTalkRow) => {
    if (row.kind === 'talk') return <TalkEntryRow key={row.id} entry={row} now={now} />
    if (row.kind === 'discussion')
      return (
        <FoldedRows
          key={`fold:${row.first.seq}`}
          label={foldText(row, t)}
          at={row.events[0]?.at}
          now={now}
          testID={`iv2-fold-disc:${row.objectId}`}
        >
          {panel(row.objectId, row.events)}
        </FoldedRows>
      )
    if (row.kind !== 'event')
      return (
        <FoldedRows
          key={`fold:${row.events[0]?.seq}`}
          label={foldText(row as Exclude<ManagerIssueTimelineRow, { kind: 'event' }>, t)}
          now={now}
        >
          {row.events.map((event) => (
            <EventRow key={event.seq} event={event} now={now} />
          ))}
        </FoldedRows>
      )
    return renderEvent(row.event)
  }
  const waiting = filter === 'talk' ? !pages?.talk && !rows.length : !page
  return (
    <View style={styles.block} testID="iv2-timeline">
      <View style={styles.head}>
        <Text style={{ flex: 1, color: c.ink2, fontSize: font.size.meta, fontWeight: '600' }}>
          {t('mgr.x.sec.timeline')}
        </Text>
        {compact ? null : (
          <View
            role="radiogroup"
            style={[styles.seg, { borderColor: c.line2, borderRadius: radius.s }]}
          >
            {(['all', 'talk'] as const).map((key) => (
              <Pressable
                key={key}
                role="radio"
                aria-checked={filter === key}
                testID={`iv2-timeline-filter:${key}`}
                onPress={() => setFilter(key)}
                style={[
                  styles.segItem,
                  {
                    borderRadius: radius.s,
                    backgroundColor: filter === key ? c.selBg : 'transparent',
                  },
                ]}
              >
                <Text
                  style={{ color: filter === key ? c.selFg : c.ink2, fontSize: font.size.meta }}
                >
                  {t(`mgr.x.timeline.${key}`)}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
      </View>
      {waiting ? (
        <Text style={{ color: c.ink3, fontSize: font.size.meta }}>{t('manager.loading')}</Text>
      ) : !rows.length ? (
        <Text style={{ color: c.ink3, fontSize: font.size.meta }}>{t('mgr.x.timeline.empty')}</Text>
      ) : (
        rows.map(renderRow)
      )}
      {!compact && page?.nextCursor ? (
        <Button
          kind="quiet"
          label={
            loading(`timeline:${id}:${filter}`) ? t('manager.loading') : t('mgr.x.timeline.more')
          }
          disabled={loading(`timeline:${id}:${filter}`)}
          testID="iv2-timeline-more"
          onPress={() => void commands.timeline(id, filter, true).catch(() => {})}
        />
      ) : null}
      <View style={{ height: compact ? 0 : hit / 4 }} />
    </View>
  )
}

type Linked = Extract<ManagerIssueEvent, { kind: 'item_discussed' | 'item_resolved' }>

function EventRow({
  event,
  now,
  lead,
  trailing,
}: {
  event: ManagerIssueEvent
  now: number
  /** 行首的三角（单条讨论行） */
  lead?: string
  trailing?: ReactNode
}) {
  const t = useT()
  const { c, font } = useTheme()
  const line = eventLine(event, t)
  const talk = event.kind === 'comment' || event.kind === 'question' || event.kind === 'answer'
  return (
    <View style={styles.row} testID={`iv2-event:${event.seq}`}>
      <Text style={[styles.text, { color: c.ink, fontSize: font.size.meta }]}>
        {lead ? <Text style={{ color: c.ink3 }}>{lead} </Text> : null}
        <Text style={{ fontWeight: '600' }}>{line.who}</Text>{' '}
        <Text style={{ color: talk ? c.ink : c.ink2 }}>{line.text}</Text>
        {line.note ? <Text style={{ color: c.ink3 }}> · {line.note}</Text> : null}
      </Text>
      {trailing}
      <Text style={{ color: c.ink3, fontSize: font.size.small }}>{shortAgo(event.at, now, t)}</Text>
    </View>
  )
}

/** 能就地展开讨论的一行：单条讨论整行可点（行首三角），已作答行右侧“展开 ▸” */
function Expandable({
  event,
  now,
  lead,
  children,
}: {
  event: Linked
  now: number
  lead?: boolean
  children: ReactNode
}) {
  const t = useT()
  const { c, font } = useTheme()
  const [open, setOpen] = useState(false)
  const toggle = () => setOpen(!open)
  return (
    <View style={styles.fold}>
      {lead ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          hitSlop={4}
          testID={`iv2-disc-row:${event.seq}`}
          onPress={toggle}
        >
          <EventRow event={event} now={now} lead={open ? '▾' : '▸'} />
        </Pressable>
      ) : (
        <EventRow
          event={event}
          now={now}
          trailing={
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
              hitSlop={8}
              testID={`iv2-disc-expand:${event.body.id}`}
              onPress={toggle}
            >
              <Text style={{ color: c.accent, fontSize: font.size.meta }}>
                {t('mgr.x.disc.expand')} {open ? '▾' : '▸'}
              </Text>
            </Pressable>
          }
        />
      )}
      {open ? children : null}
    </View>
  )
}

function FoldedRows({
  label,
  at,
  now,
  testID,
  children,
}: {
  label: string
  /** 折叠行显示最新一条的时间（讨论行） */
  at?: number | undefined
  now: number
  testID?: string
  children: ReactNode
}) {
  const t = useT()
  const { c, font } = useTheme()
  const [open, setOpen] = useState(false)
  return (
    <View style={styles.fold}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={6}
        testID={testID}
        onPress={() => setOpen(!open)}
        style={styles.row}
      >
        <Text style={[styles.text, { color: c.ink3, fontSize: font.size.meta }]}>
          {open ? '▾' : '▸'} {label}
        </Text>
        {at === undefined ? null : (
          <Text style={{ color: c.ink3, fontSize: font.size.small }}>{shortAgo(at, now, t)}</Text>
        )}
      </Pressable>
      {open ? children : null}
    </View>
  )
}

const styles = StyleSheet.create({
  block: { gap: 6 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  seg: { flexDirection: 'row', borderWidth: 1, padding: 2, gap: 2 },
  segItem: { paddingHorizontal: 10, paddingVertical: 4 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  text: { flex: 1 },
  fold: { gap: 6 },
})
