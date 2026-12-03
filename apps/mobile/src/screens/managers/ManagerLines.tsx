// 经理页“工作线”页签（35-manager 17.5）：每条线一行（记号、标题、最近动静；状态 · 分支或回报第一句；行尾“没验 N”），
// 等人、出错在前；已合并的收在最下面“已结束 N”。点一行进这条线的会话页，那里副标题“↰ 经理名”回到这里。
// 设备有 issue 第二版时（LinesIssueContext 有值）在跑的线按归属 issue 分组（组头带状态点、可收起、箭头进详情），
// 顶上一个 issue 选择器只看某个 issue 的线；收起的组和选中的 issue 按设备 + 经理在本次运行内记住。
import {
  keys,
  type ManagerBoardView,
  type ManagerLineRow,
  managerLineRows,
  type SessionSummary,
} from '@litch/core'
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { ManagerIssueRef } from '../../../../../packages/core/src/model-manager-issue-v2.mts'
import {
  groupManagerItemsByIssue,
  managerItemGroupKey,
} from '../../../../../packages/core/src/projection/manager-issue-v2-rows.mts'
import { ago } from '../../../../../packages/ui/src/app/format.ts'
import { useReplica } from '../../shell/services'
import { useT } from '../../ui/i18n'
import { Empty, Row } from '../../ui/kit/controls'
import { Fold, Icon } from '../../ui/kit/Icon'
import { StatusMark } from '../../ui/kit/marks'
import { useTheme } from '../../ui/theme'
import type { IssueV2Commands } from './issue-v2/data'
import { type PickedIssue, PickerSheet } from './issue-v2/PickerSheet'
import { IssueGroupHead } from './issue-v2/parts'
import { lineRowParts } from './presentation'

/** 工作线页按 issue 分组要的东西（经理页在设备有 issue 第二版时给） */
export interface LinesByIssue {
  /** 按设备 + 经理记住筛选与收起 */
  memoryKey: string
  commands: IssueV2Commands
  refs: Record<string, ManagerIssueRef>
  onOpenIssue(id: string): void
}
export const LinesIssueContext = createContext<LinesByIssue | null>(null)
const linesViews = new Map<string, { only: PickedIssue; collapsed: string[] }>()

/** 各条线的会话摘要（排序要全部一起看）：任何一条变了整组重算 */
function useLineSummaries(deviceId: string, ids: readonly string[]) {
  const { store } = useReplica()
  const key = ids.join('\n')
  const subscribe = useCallback(
    (changed: () => void) => {
      const stops = key
        ? key.split('\n').map((id) => store.subscribe(keys.summary(deviceId, id), changed))
        : []
      return () => {
        for (const stop of stops) stop()
      }
    },
    [store, deviceId, key],
  )
  const snapshot = useCallback(
    () =>
      key
        .split('\n')
        .map((id) => store.get<SessionSummary>(keys.summary(deviceId, id))?.updatedAt ?? 0)
        .join(','),
    [store, deviceId, key],
  )
  // 快照只用来知道“变了”，真正的摘要按需从仓库取
  const version = useSyncExternalStore(subscribe, snapshot)
  return useMemo(() => {
    void version
    return (id: string) => store.get<SessionSummary>(keys.summary(deviceId, id))
  }, [store, deviceId, version])
}

function LineRow({
  row,
  onOpen,
  head,
}: {
  row: ManagerLineRow
  onOpen(): void
  head?:
    | import('../../../../../packages/protocol/src/manager-paging.mts').ManagerLineHead
    | undefined
}) {
  const t = useT()
  const { c, font, radius } = useTheme()
  const parts = lineRowParts(row)
  const detail = [
    head?.checkedAt === null ? t('manager.paging.unchecked') : t(parts.state),
    parts.branch,
    parts.merged ? t('manager.merged') : null,
    head?.reportPreview ?? parts.report,
    head?.checkedAt ? `${t('manager.paging.checked')} ${ago(head.checkedAt, Date.now(), t)}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  const meta = row.at ? ago(row.at, Date.now(), t) : undefined
  const unverifiedCount = head?.unverifiedCount ?? parts.unverified
  const unverified = unverifiedCount ? t('mgr.lines.unverified', { count: unverifiedCount }) : ''
  return (
    <Row
      testID={`manager-line:${row.line.threadId}`}
      title={row.line.title}
      detail={detail}
      {...(meta ? { meta } : {})}
      label={[row.line.title, detail, unverified, meta].filter(Boolean).join(' · ')}
      left={<StatusMark status={parts.mark} />}
      trail="forward"
      right={
        unverified ? (
          <Text
            testID={`manager-line:${row.line.threadId}:unverified`}
            style={[
              styles.unverified,
              {
                color: c.wait,
                borderColor: c.wait,
                borderRadius: radius.s,
                fontSize: font.size.meta,
              },
            ]}
          >
            {unverified}
          </Text>
        ) : undefined
      }
      onPress={onOpen}
    />
  )
}

export function ManagerLines({
  deviceId,
  board,
  onOpen,
  lineHeads,
}: {
  deviceId: string
  board: ManagerBoardView
  onOpen(threadId: string, title: string): void
  lineHeads?: import('../../../../../packages/protocol/src/manager-paging.mts').ManagerLineHead[]
}) {
  const t = useT()
  const { c } = useTheme()
  const [showEnded, setShowEnded] = useState(false)
  const summaryOf = useLineSummaries(
    deviceId,
    board.lines.map((line) => line.threadId),
  )
  const { active, ended } = useMemo(
    () => managerLineRows(board.lines, summaryOf),
    [board.lines, summaryOf],
  )
  const byIssue = useContext(LinesIssueContext)
  if (!active.length && !ended.length) return <Empty title={t('mgr.lines.none')} />
  const row = (each: ManagerLineRow) => (
    <LineRow
      key={each.line.threadId}
      row={each}
      head={lineHeads?.find((head) => head.threadId === each.line.threadId)}
      onOpen={() => onOpen(each.line.threadId, each.line.title)}
    />
  )
  return (
    <View testID="manager-lines">
      {byIssue ? <GroupedLines byIssue={byIssue} rows={active} row={row} /> : active.map(row)}
      {ended.length ? (
        <Fold
          open={showEnded}
          testID="manager-lines:ended"
          onToggle={() => setShowEnded(!showEnded)}
          style={[styles.group, { backgroundColor: c.win }]}
        >
          <Text style={{ color: c.ink2 }}>{t('mgr.lines.ended', { count: ended.length })}</Text>
        </Fold>
      ) : null}
      {showEnded ? ended.map(row) : null}
    </View>
  )
}

/** 在跑的线按归属 issue 分组：同一 issue 的排在一起，组的先后按组内第一条的位置，“不属于任何 issue”在最后 */
function GroupedLines({
  byIssue,
  rows,
  row,
}: {
  byIssue: LinesByIssue
  rows: ManagerLineRow[]
  row(each: ManagerLineRow): React.ReactNode
}) {
  const t = useT()
  const { c, font, radius } = useTheme()
  const [view, setViewState] = useState(
    () => linesViews.get(byIssue.memoryKey) ?? { only: null, collapsed: [] },
  )
  const setView = (patch: Partial<typeof view>) => {
    const next = { ...view, ...patch }
    linesViews.set(byIssue.memoryKey, next)
    setViewState(next)
  }
  const [picking, setPicking] = useState(false)
  const { only } = view
  const shown = rows.filter((each) =>
    only === null
      ? true
      : only === 'none'
        ? managerItemGroupKey(each.line) === 'none'
        : each.line.issue === only || (each.line.relatedIssues ?? []).includes(only),
  )
  const order = new Map<string, number>()
  for (const each of shown) {
    const key = managerItemGroupKey(each.line)
    if (!order.has(key)) order.set(key, key === 'none' ? Number.MAX_SAFE_INTEGER : order.size)
  }
  const keyOf = (each: ManagerLineRow) => order.get(managerItemGroupKey(each.line)) ?? 0
  const sorted = [...shown].sort((a, b) => keyOf(a) - keyOf(b))
  const label =
    only === null
      ? t('mgr.x.pick.all')
      : only === 'none'
        ? t('mgr.x.pick.none')
        : t('mgr.x.filter.issue', { id: only })
  return (
    <>
      <View style={[styles.bar, { borderBottomColor: c.line1 }]}>
        <Pressable
          accessibilityRole="button"
          testID="lines-issue-filter"
          onPress={() => setPicking(true)}
          style={({ pressed }) => [
            styles.pick,
            {
              borderRadius: radius.m,
              borderColor: only === null ? c.line2 : c.accent,
              backgroundColor: pressed ? c.press : 'transparent',
            },
          ]}
        >
          <Text numberOfLines={1} style={{ color: c.ink2, fontSize: font.size.meta + 1 }}>
            {label}
          </Text>
          <Icon name="caret" size={12} color={c.ink3} />
        </Pressable>
      </View>
      {!sorted.length ? (
        <Text style={[styles.note, { color: c.ink3 }]}>{t('manager.none')}</Text>
      ) : only !== null ? (
        sorted.map(row)
      ) : (
        groupManagerItemsByIssue(
          sorted.map((each) => ({
            each,
            issue: each.line.issue ?? null,
            relatedIssues: each.line.relatedIssues ?? [],
            issueTitle: null,
          })),
          new Set(view.collapsed),
          byIssue.refs,
        ).map((one) =>
          one.kind === 'item' ? (
            row(one.head.each)
          ) : (
            <View key={`group:${one.issue}`} style={styles.groupHead}>
              <IssueGroupHead
                issue={one.issue}
                title={one.title}
                count={one.count}
                collapsed={one.collapsed}
                state={one.state}
                outcome={one.outcome}
                onToggle={() =>
                  setView({
                    collapsed: one.collapsed
                      ? view.collapsed.filter((key) => key !== one.issue)
                      : [...view.collapsed, one.issue],
                  })
                }
                onOpen={byIssue.onOpenIssue}
              />
            </View>
          ),
        )
      )}
      {picking ? (
        <PickerSheet
          commands={byIssue.commands}
          title={t('mgr.x.pick.title')}
          fixed="filter"
          value={only}
          onPick={(next) => setView({ only: next })}
          onClose={() => setPicking(false)}
        />
      ) : null}
    </>
  )
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  pick: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    maxWidth: '100%',
    paddingHorizontal: 12,
    borderWidth: 1,
  },
  groupHead: { paddingHorizontal: 12 },
  note: { padding: 12 },
  unverified: { borderWidth: 1, paddingHorizontal: 4, marginLeft: 8, alignSelf: 'center' },
  group: { justifyContent: 'center', paddingHorizontal: 16 },
})
