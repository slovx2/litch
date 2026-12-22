// issue 第二版的小零件：状态记号、状态小标、列表行、分组标题、“加载更多”、小标签、组头与 issue 筛选按钮。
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
import { Caret } from '../../../ui/kit/Icon'
import { useTheme } from '../../../ui/theme'
import { badgeText, noteText, originText, shortAgo, stateTint } from './labels'
import { issueOriginOf } from './origin'

/** 状态记号：形状区分四态，色盲也认得出 */
export function StateMark({
  state,
  outcome,
}: {
  state: ManagerIssueState
  outcome?: ManagerIssueOutcome | undefined
}) {
  const { c } = useTheme()
  return (
    <View style={styles.markBox}>
      <View style={shapeOf(state, outcome, stateTint(state, c))} />
    </View>
  )
}

/** 详情页头的状态小标：记号加字，底色是状态色的淡色 */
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
      style={[styles.chip, { borderRadius: radius.s, backgroundColor: `${tint}22` }]}
      testID={`iv2-state:${state}`}
    >
      <View style={shapeOf(state, outcome, tint)} />
      <Text
        style={{
          color: tint,
          fontSize: font.size.small,
          textDecorationLine: outcome === 'dropped' ? 'line-through' : 'none',
        }}
      >
        {label}
      </Text>
    </View>
  )
}

const shapeOf = (
  state: ManagerIssueState,
  outcome: ManagerIssueOutcome | undefined,
  tint: string,
) =>
  state === 'waiting'
    ? { width: 6, height: 6, backgroundColor: tint, transform: [{ rotate: '45deg' }] }
    : state === 'stuck'
      ? { width: 6, height: 8, borderLeftWidth: 2, borderRightWidth: 2, borderColor: tint }
      : state === 'active'
        ? { width: 6, height: 6, backgroundColor: tint }
        : outcome === 'dropped'
          ? { width: 8, height: 0, borderTopWidth: 1.5, borderColor: tint }
          : { width: 6, height: 6, borderRadius: 3, backgroundColor: tint }

/** 小标签：来源、迁移遗留等；tone 给了就文字和框都用它（ink3 这种淡字仍用普通框） */
export function Tag({
  text,
  dashed,
  tone,
  testID,
}: {
  text: string
  dashed?: boolean
  tone?: string
  testID?: string
}) {
  const { c, radius, font } = useTheme()
  return (
    <Text
      numberOfLines={1}
      testID={testID}
      style={[
        styles.tag,
        {
          color: tone ?? c.ink2,
          borderColor: tone && tone !== c.ink3 ? tone : c.line2,
          borderStyle: dashed ? 'dashed' : 'solid',
          borderRadius: radius.s,
          fontSize: font.size.small,
        },
      ]}
    >
      {text}
    </Text>
  )
}

/** issue 列表的一行：第一层记号、编号、标题、右侧标记；第二层现状或“最近”；有外部来源或待在原帖回复时第三层小标签 */
export function IssueRow({
  head,
  now,
  fresh,
  onOpen,
}: {
  head: ManagerIssueHeadV2
  now: number
  fresh?: boolean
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
  const origin = issueOriginOf(head)
  const hasTags = Boolean(origin) || tags.sources.length > 0 || tags.replyOwed
  return (
    <Pressable
      accessibilityRole="button"
      testID={`iv2-issue:${head.id}`}
      onPress={() => onOpen(head.id)}
      style={({ pressed }) => [
        styles.row,
        {
          borderWidth: fresh ? 2 : 1,
          borderColor: fresh ? c.accent : c.line1,
          borderRadius: radius.m,
          backgroundColor: pressed ? c.sunken : c.raised,
          opacity: ended ? 0.75 : 1,
        },
      ]}
    >
      <View style={styles.rowHead}>
        <StateMark state={head.state} outcome={head.outcome} />
        <Text style={[styles.id, { color: c.ink3, fontFamily: font.mono }]}>{head.id}</Text>
        <Text
          numberOfLines={1}
          style={[
            styles.title,
            {
              color: tags.untriaged ? c.ink3 : c.ink,
              fontSize: font.size.body,
              fontStyle: tags.untriaged ? 'italic' : 'normal',
              textDecorationLine: head.outcome === 'dropped' ? 'line-through' : 'none',
            },
          ]}
        >
          {head.title}
        </Text>
        {/* 待整理的（快速记录还没经理整理）标题斜体淡色；已结束的行右侧写时间，结果看记号（圆点完成、横线放弃）；其余写需要你、线在跑或卡住原因 */}
        {ended ? (
          <Text style={{ color: c.ink3, fontSize: font.size.small }}>
            {shortAgo(managerIssueRowTime(head), now, t)}
          </Text>
        ) : (
          <Text numberOfLines={1} style={[styles.badge, { color: tone, fontSize: 12 }]}>
            {badge.text}
          </Text>
        )}
      </View>
      {note ? (
        <Text
          numberOfLines={2}
          style={{ color: note.kind === 'summary' ? c.ink2 : c.ink3, fontSize: font.size.meta }}
        >
          {noteText(note, t)}
        </Text>
      ) : null}
      {hasTags ? (
        <View style={styles.tags}>
          {origin ? (
            <Tag
              text={originText(origin, t)}
              tone={origin === 'other' ? c.ink3 : undefined}
              testID={`iv2-issue-origin:${head.id}`}
            />
          ) : (
            tags.sources.map((source) => <Tag key={source} text={t(`mgr.x.source.${source}`)} />)
          )}
          {tags.replyOwed ? <Tag text={t('mgr.x.replyOwed')} dashed tone={c.wait} /> : null}
        </View>
      ) : null}
    </Pressable>
  )
}

/** 分组标题：状态名，后面一道状态色的淡线（数量在顶上的状态按钮里） */
export function GroupTitle({ state }: { state: ManagerIssueState }) {
  const t = useT()
  const { c, font } = useTheme()
  const tint = stateTint(state, c)
  return (
    <View style={styles.group} accessibilityRole="header" testID={`iv2-group-title:${state}`}>
      <Text style={{ color: tint, fontSize: font.size.meta, fontWeight: '600' }}>
        {t(`mgr.x.state.${state}`)}
      </Text>
      <View style={[styles.rule, { backgroundColor: `${tint}55` }]} />
    </View>
  )
}

/**
 * 折叠分组的标题（不属于任何 issue、已结束）：三角、名字、数量；
 * rule 时后面一道淡线，右侧可放“需要你 n”；已结束没有线
 */
export function FoldTitle({
  open,
  label,
  count,
  onPress,
  testID,
  rule,
  extra,
  trailing,
}: {
  open: boolean
  label: string
  count: number
  onPress(): void
  testID: string
  rule?: boolean
  extra?: ReactNode
  trailing?: ReactNode
}) {
  const { c, font } = useTheme()
  return (
    <View style={[styles.group, { minHeight: rule ? undefined : 40 }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        testID={testID}
        hitSlop={6}
        onPress={onPress}
      >
        <Text style={{ color: c.ink2, fontSize: font.size.meta, fontWeight: '600' }}>
          {open ? '▾' : '▸'} {label}{' '}
          <Text style={{ color: c.ink3, fontWeight: '400' }}>{count}</Text>
        </Text>
      </Pressable>
      {extra}
      {rule ? <View style={[styles.rule, { backgroundColor: c.line2 }]} /> : null}
      {trailing}
    </View>
  )
}

/** “加载更多 · 已显示/共 N”；读取中写“加载中” */
export function MoreButton({
  shown,
  total,
  loading,
  onPress,
  testID,
}: {
  shown: number
  total: number
  loading: boolean
  onPress(): void
  testID: string
}) {
  const t = useT()
  const { c, font } = useTheme()
  return (
    <Pressable
      accessibilityRole="button"
      disabled={loading}
      testID={testID}
      onPress={onPress}
      style={({ pressed }) => [styles.more, { backgroundColor: pressed ? c.press : 'transparent' }]}
    >
      <Text style={{ color: c.accent, fontSize: font.size.meta }}>
        {loading ? t('manager.loading') : t('mgr.x.more', { shown, total })}
      </Text>
    </Pressable>
  )
}

/**
 * 条目页、工作线页按 issue 分组的组头：三角、状态点、编号标题、“n 项”，点了收起或展开；右侧单独的 › 进 issue 详情。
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
  const { c, font } = useTheme()
  const none = issue === 'none'
  return (
    <View style={styles.groupHead} testID={`items-group:${issue}`}>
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
        <Text style={{ color: c.ink3, fontSize: font.size.meta }}>{collapsed ? '▸' : '▾'}</Text>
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
            flex: 1,
            color: none ? c.ink2 : c.ink,
            fontSize: font.size.body - 1,
            fontWeight: '600',
          }}
        >
          {none ? t('mgr.x.none') : (title ?? issue)}
        </Text>
        <Text style={{ color: c.ink3, fontSize: 12 }}>{t('mgr.x.group.count', { n: count })}</Text>
      </Pressable>
      {none ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('mgr.x.group.open', { id: issue })}
          testID={`items-group-open:${issue}`}
          hitSlop={10}
          onPress={() => onOpen(issue)}
          style={styles.jump}
        >
          <Text style={{ color: c.ink3, fontSize: 20 }}>›</Text>
        </Pressable>
      )}
    </View>
  )
}

/** 条目页、工作线页顶上的“全部 issue ▾”：选了某个 issue 或“无 issue”时强调色，后面一个 × 回到全部 */
export function IssuePickButton({
  label,
  on,
  onPress,
  onClear,
  testID,
}: {
  label: string
  on: boolean
  onPress(): void
  onClear(): void
  testID: string
}) {
  const t = useT()
  const { c, font, radius } = useTheme()
  return (
    <>
      <Pressable
        accessibilityRole="button"
        testID={testID}
        onPress={onPress}
        style={({ pressed }) => [
          styles.pick,
          {
            borderRadius: radius.m,
            borderColor: on ? c.accent : c.line2,
            backgroundColor: pressed ? c.press : 'transparent',
          },
        ]}
      >
        <Text
          numberOfLines={1}
          style={{ flexShrink: 1, color: on ? c.accent : c.ink2, fontSize: font.size.body - 1 }}
        >
          {label}
        </Text>
        <Caret open color={on ? c.accent : c.ink3} />
      </Pressable>
      {on ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('mgr.x.pick.clear', { label })}
          hitSlop={8}
          testID={`${testID}-clear`}
          onPress={onClear}
        >
          <Text style={{ color: c.ink3, fontSize: 16 }}>×</Text>
        </Pressable>
      ) : null}
    </>
  )
}

const styles = StyleSheet.create({
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  groupToggle: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    minWidth: 0,
  },
  jump: { paddingHorizontal: 6 },
  pick: {
    flexShrink: 1,
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    borderWidth: 1,
  },
  markBox: { paddingHorizontal: 2, paddingVertical: 1, alignItems: 'center' },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    alignSelf: 'flex-start',
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  tag: { paddingHorizontal: 5, borderWidth: 1, overflow: 'hidden' },
  row: { borderWidth: 1, padding: 12, gap: 4 },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  id: { fontSize: 11 },
  title: { flex: 1, minWidth: 0, fontWeight: '600' },
  badge: { flexShrink: 0, maxWidth: '45%', textAlign: 'right' },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  group: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
  rule: { flex: 1, height: 1 },
  more: { alignItems: 'center', justifyContent: 'center', minHeight: 40 },
})
