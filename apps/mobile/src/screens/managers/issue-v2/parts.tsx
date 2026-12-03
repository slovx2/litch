// issue 第二版的小零件：状态记号、状态小标、列表行、分组标题、“再显示 30 条”、小标签。
// 状态靠颜色和形状区分（等你菱形、卡住双竖、进行中方块、已完成圆点、放弃横线），原因写在行右侧。
import type { ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type {
  ManagerIssueHeadV2,
  ManagerIssueOutcome,
  ManagerIssueState,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import {
  managerIssueRowBadge,
  managerIssueRowNote,
  managerIssueRowTags,
  managerIssueRowTime,
} from '../../../../../../packages/core/src/projection/manager-issue-v2-list.mts'
import { useT } from '../../../ui/i18n'
import { Icon, IconButton } from '../../../ui/kit/Icon'
import { useTheme } from '../../../ui/theme'
import { badgeText, noteText, shortAgo, stateTint } from './labels'

/** 状态记号：形状区分四态，色盲也认得出 */
export function StateMark({
  state,
  outcome,
}: {
  state: ManagerIssueState
  outcome?: ManagerIssueOutcome | undefined
}) {
  const { c } = useTheme()
  const tint = stateTint(state, c)
  const shape =
    state === 'waiting'
      ? { width: 7, height: 7, backgroundColor: tint, transform: [{ rotate: '45deg' }] }
      : state === 'stuck'
        ? { width: 7, height: 9, borderLeftWidth: 2, borderRightWidth: 2, borderColor: tint }
        : state === 'active'
          ? { width: 7, height: 7, backgroundColor: tint }
          : outcome === 'dropped'
            ? { width: 9, height: 0, borderTopWidth: 1.5, borderColor: tint }
            : { width: 7, height: 7, borderRadius: 4, backgroundColor: tint }
  return (
    <View style={styles.markBox}>
      <View style={shape} />
    </View>
  )
}

/** 详情页头的状态小标：记号加字，带框 */
export function StateChip({
  state,
  outcome,
  label,
}: {
  state: ManagerIssueState
  outcome?: ManagerIssueOutcome | undefined
  label: string
}) {
  const { c, radius, font } = useTheme()
  const tint = stateTint(state, c)
  return (
    <View
      accessibilityLabel={label}
      style={[styles.chip, { borderColor: tint, borderRadius: radius.s }]}
      testID={`iv2-state:${state}`}
    >
      <StateMark state={state} outcome={outcome} />
      <Text
        style={{
          color: tint,
          fontSize: font.size.meta,
          textDecorationLine: outcome === 'dropped' ? 'line-through' : 'none',
        }}
      >
        {label}
      </Text>
    </View>
  )
}

export function Tag({ text, dashed, tone }: { text: string; dashed?: boolean; tone?: string }) {
  const { c, radius, font } = useTheme()
  return (
    <Text
      numberOfLines={1}
      style={[
        styles.tag,
        {
          color: tone ?? c.ink3,
          borderColor: tone ?? c.line2,
          borderStyle: dashed ? 'dashed' : 'solid',
          borderRadius: radius.s,
          fontSize: font.size.meta - 1,
        },
      ]}
    >
      {text}
    </Text>
  )
}

/** issue 列表的一行：第一层记号、编号、标题、右侧标记；第二层现状或“最近”；有来源、待整理时第三层小标签 */
export function IssueRow({
  head,
  now,
  onOpen,
}: {
  head: ManagerIssueHeadV2
  now: number
  onOpen(id: string): void
}) {
  const t = useT()
  const { c, radius, font } = useTheme()
  const ended = head.state === 'ended'
  const badge = badgeText(managerIssueRowBadge(head, now), t)
  const note = managerIssueRowNote(head)
  const tags = managerIssueRowTags(head)
  const tint = stateTint(head.state, c)
  const tone = badge.tone === 'wait' ? c.wait : badge.tone === 'tint' ? tint : c.ink3
  const hasTags = tags.sources.length > 0 || tags.replyOwed || tags.untriaged
  return (
    <Pressable
      accessibilityRole="button"
      testID={`iv2-issue:${head.id}`}
      onPress={() => onOpen(head.id)}
      style={({ pressed }) => [
        styles.row,
        {
          borderColor: c.line1,
          borderRadius: radius.m,
          backgroundColor: pressed ? c.press : c.raised,
          opacity: ended ? 0.78 : 1,
        },
      ]}
    >
      <View style={styles.rowHead}>
        <StateMark state={head.state} outcome={head.outcome} />
        <Text style={[styles.id, { color: c.ink3, fontFamily: font.mono }]}>{head.id}</Text>
        <Text
          numberOfLines={2}
          style={[
            styles.title,
            {
              color: tags.untriaged ? c.ink2 : c.ink,
              fontSize: font.size.body,
              textDecorationLine: head.outcome === 'dropped' ? 'line-through' : 'none',
            },
          ]}
        >
          {head.title}
        </Text>
        <Text numberOfLines={2} style={[styles.badge, { color: tone, fontSize: font.size.meta }]}>
          {badge.text}
        </Text>
      </View>
      {note ? (
        <View style={styles.rowNote}>
          <Text
            numberOfLines={2}
            style={{
              flex: 1,
              color: note.kind === 'summary' ? c.ink2 : c.ink3,
              fontSize: font.size.meta + 1,
            }}
          >
            {noteText(note, t)}
          </Text>
          <Text style={{ color: c.ink3, fontSize: font.size.meta }}>
            {shortAgo(managerIssueRowTime(head), now, t)}
          </Text>
        </View>
      ) : (
        <Text style={{ color: c.ink3, fontSize: font.size.meta, alignSelf: 'flex-end' }}>
          {shortAgo(managerIssueRowTime(head), now, t)}
        </Text>
      )}
      {hasTags ? (
        <View style={styles.tags}>
          {tags.untriaged ? <Tag text={t('mgr.x.untriaged')} tone={c.accent} /> : null}
          {tags.sources.map((source) => (
            <Tag key={source} text={t(`mgr.x.source.${source}`)} />
          ))}
          {tags.replyOwed ? <Tag text={t('mgr.x.replyOwed')} dashed tone={c.wait} /> : null}
        </View>
      ) : null}
    </Pressable>
  )
}

/** 分组标题：状态名加数量，后面一道淡线 */
export function GroupTitle({
  state,
  count,
  trailing,
}: {
  state: ManagerIssueState
  count: number
  trailing?: ReactNode
}) {
  const t = useT()
  const { c, font } = useTheme()
  const tint = stateTint(state, c)
  return (
    <View style={styles.group} accessibilityRole="header" testID={`iv2-group-title:${state}`}>
      <Text style={{ color: tint, fontSize: font.size.meta + 1, fontWeight: '600' }}>
        {t(`mgr.x.state.${state}`)}
      </Text>
      <Text style={{ color: c.ink3, fontSize: font.size.meta + 1 }}>{count}</Text>
      <View style={[styles.rule, { backgroundColor: c.line1 }]} />
      {trailing}
    </View>
  )
}

/** 折叠分组的标题（不属于任何 issue、已结束）：三角、名字、数量；右侧可放“需要你 n” */
export function FoldTitle({
  open,
  label,
  count,
  onPress,
  testID,
  extra,
  trailing,
}: {
  open: boolean
  label: string
  count: number
  onPress(): void
  testID: string
  extra?: ReactNode
  trailing?: ReactNode
}) {
  const { c, font, hit } = useTheme()
  return (
    <View style={[styles.group, { minHeight: hit }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        testID={testID}
        hitSlop={6}
        onPress={onPress}
        style={styles.foldPress}
      >
        <Text style={{ color: c.ink2, fontSize: font.size.meta + 1, fontWeight: '600' }}>
          {open ? '▾' : '▸'} {label}
        </Text>
        <Text style={{ color: c.ink3, fontSize: font.size.meta + 1 }}>{count}</Text>
      </Pressable>
      {extra}
      <View style={[styles.rule, { backgroundColor: c.line1 }]} />
      {trailing}
    </View>
  )
}

/** “再显示 30 条（共 N）”；读取中写“加载中” */
export function MoreButton({
  total,
  loading,
  onPress,
  testID,
}: {
  total: number
  loading: boolean
  onPress(): void
  testID: string
}) {
  const t = useT()
  const { c, font, hit } = useTheme()
  return (
    <Pressable
      accessibilityRole="button"
      disabled={loading}
      testID={testID}
      onPress={onPress}
      style={({ pressed }) => [
        styles.more,
        { minHeight: hit, backgroundColor: pressed ? c.press : 'transparent' },
      ]}
    >
      <Text style={{ color: loading ? c.ink3 : c.accent, fontSize: font.size.meta + 1 }}>
        {loading ? t('manager.loading') : t('mgr.x.more', { total })}
      </Text>
    </Pressable>
  )
}

/**
 * 条目页、工作线页按 issue 分组的组头：三角、状态点、编号标题，点了收起或展开；右侧“n 项”和单独的箭头进 issue 详情。
 * 状态点来自核心补读的 refs，还没读到时不画。
 */
export function IssueGroupHead({
  issue,
  title,
  count,
  collapsed,
  state,
  outcome,
  onToggle,
  onOpen,
}: {
  issue: string
  title: string | null
  count: number
  collapsed: boolean
  state: ManagerIssueState | null
  outcome?: ManagerIssueOutcome | null
  onToggle(): void
  onOpen(id: string): void
}) {
  const t = useT()
  const { c, font, hit } = useTheme()
  const none = issue === 'none'
  return (
    <View style={[styles.groupHead, { minHeight: hit }]} testID={`items-group:${issue}`}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: !collapsed }}
        accessibilityLabel={[
          none ? t('mgr.x.none') : `${issue} ${title ?? ''}`,
          state ? t(`mgr.x.state.${state}`) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
        testID={`items-group-toggle:${issue}`}
        onPress={onToggle}
        style={styles.groupToggle}
      >
        <Icon name={collapsed ? 'forward' : 'caret'} size={12} color={c.ink3} />
        {state ? <StateMark state={state} outcome={outcome ?? undefined} /> : null}
        {none ? null : (
          <Text
            numberOfLines={1}
            style={{ flexShrink: 0, color: c.ink3, fontFamily: font.mono, fontSize: 12 }}
          >
            {issue}
          </Text>
        )}
        <Text
          numberOfLines={1}
          style={{
            flexShrink: 1,
            color: state === 'ended' ? c.ink2 : c.ink,
            fontSize: font.size.meta + 2,
            fontWeight: '600',
            textDecorationLine: outcome === 'dropped' ? 'line-through' : 'none',
          }}
        >
          {none ? t('mgr.x.none') : (title ?? issue)}
        </Text>
      </Pressable>
      <Text style={{ color: c.ink3, fontSize: font.size.meta }}>
        {t('mgr.x.group.count', { n: count })}
      </Text>
      {none ? null : (
        <IconButton
          icon="forward"
          size={16}
          label={t('mgr.x.group.open', { id: issue })}
          testID={`items-group-open:${issue}`}
          onPress={() => onOpen(issue)}
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  groupToggle: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
  markBox: { width: 12, height: 20, alignItems: 'center', justifyContent: 'center' },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderWidth: 1,
  },
  tag: { paddingHorizontal: 5, paddingVertical: 1, borderWidth: 1, overflow: 'hidden' },
  row: { borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10, gap: 4 },
  rowHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  id: { fontSize: 12, lineHeight: 20 },
  title: { flex: 1, minWidth: 0, fontWeight: '600', lineHeight: 20 },
  badge: { flexShrink: 0, maxWidth: '40%', textAlign: 'right', paddingTop: 2 },
  rowNote: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingTop: 2 },
  group: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  foldPress: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6 },
  rule: { flex: 1, height: StyleSheet.hairlineWidth },
  more: { alignItems: 'center', justifyContent: 'center' },
})
