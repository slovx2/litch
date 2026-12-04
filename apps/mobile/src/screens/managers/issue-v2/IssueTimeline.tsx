// issue 详情的时间线（71 号 4.7、8.3）：新在前，[全部 | 讨论] 两档；同一条线连续回报、小改动、待办增减折成一行，点开展开。
// 详情首读带最近 20 条“全部”，更早的和“讨论”用 managers.issue.timeline 翻；compact（对话里的半屏卡）只列最近 5 条。
import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type {
  ManagerIssueEvent,
  ManagerIssueNumber,
  ManagerIssueTimelinePage,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import { foldManagerIssueTimeline } from '../../../../../../packages/core/src/projection/manager-issue-v2-rows.mts'
import { useT } from '../../../ui/i18n'
import { Button } from '../../../ui/kit/controls'
import { useTheme } from '../../../ui/theme'
import type { IssueV2Commands } from './data'
import { eventLine, foldText, shortAgo } from './labels'

export function IssueTimeline({
  id,
  first,
  pages,
  commands,
  loading,
  now,
  compact,
}: {
  id: ManagerIssueNumber
  /** 详情首读带的最近一页“全部” */
  first: ManagerIssueTimelinePage | null
  pages: { all?: ManagerIssueTimelinePage; talk?: ManagerIssueTimelinePage } | undefined
  commands: IssueV2Commands
  loading: (key: string) => boolean
  now: number
  compact?: boolean
}) {
  const t = useT()
  const { c, font, radius, hit } = useTheme()
  const [filter, setFilter] = useState<'all' | 'talk'>('all')
  const page = filter === 'all' ? (pages?.all ?? first) : pages?.talk
  useEffect(() => {
    if (filter === 'talk' && !pages?.talk) void commands.timeline(id, 'talk').catch(() => {})
  }, [filter, pages?.talk, commands, id])
  const events = page?.entries ?? []
  const rows = foldManagerIssueTimeline(compact ? events.slice(0, 5) : events)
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
      {!page ? (
        <Text style={{ color: c.ink3, fontSize: font.size.meta }}>{t('manager.loading')}</Text>
      ) : !events.length ? (
        <Text style={{ color: c.ink3, fontSize: font.size.meta }}>{t('mgr.x.timeline.empty')}</Text>
      ) : (
        rows.map((row) =>
          row.kind === 'event' ? (
            <EventRow key={row.event.seq} event={row.event} now={now} />
          ) : (
            <FoldedRows
              key={`fold:${row.events[0]?.seq}`}
              label={foldText(row, t)}
              events={row.events}
              now={now}
            />
          ),
        )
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

function EventRow({ event, now }: { event: ManagerIssueEvent; now: number }) {
  const t = useT()
  const { c, font } = useTheme()
  const line = eventLine(event, t)
  const talk = event.kind === 'comment' || event.kind === 'question' || event.kind === 'answer'
  return (
    <View style={styles.row} testID={`iv2-event:${event.seq}`}>
      <Text style={[styles.text, { color: c.ink, fontSize: font.size.meta }]}>
        <Text style={{ fontWeight: '600' }}>{line.who}</Text>{' '}
        <Text style={{ color: talk ? c.ink : c.ink2 }}>{line.text}</Text>
        {line.note ? <Text style={{ color: c.ink3 }}> · {line.note}</Text> : null}
      </Text>
      <Text style={{ color: c.ink3, fontSize: font.size.small }}>{shortAgo(event.at, now, t)}</Text>
    </View>
  )
}

function FoldedRows({
  label,
  events,
  now,
}: {
  label: string
  events: ManagerIssueEvent[]
  now: number
}) {
  const { c, font } = useTheme()
  const [open, setOpen] = useState(false)
  return (
    <View style={styles.fold}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={6}
        onPress={() => setOpen(!open)}
      >
        <Text style={{ color: c.ink3, fontSize: font.size.meta }}>
          {open ? '▾' : '▸'} {label}
        </Text>
      </Pressable>
      {open ? events.map((event) => <EventRow key={event.seq} event={event} now={now} />) : null}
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
