// issue 列表（71 号 8.6）：顶上固定一块搜索框和三个状态数量按钮（等你 n / 卡住 n / 进行中 n，单选，再点回到全部），
// 下面是等你、卡住、进行中三组（各自“加载更多 · 已显示/共 n”），然后“不属于任何 issue”（默认收起，可归到 issue），
// 设备有对话归纳时再接“外部 n”（外部来的、你没参与过、也不在等你的，默认收起），最后“已结束 n”（点开才读，按结束时间倒序）。
// 状态筛选只作用于三个未结束分组和外部组；搜索对已结束组同样生效，搜索时没有外部组。
// 列表与计数都来自核心缓存（managers.issues.query / more），筛选由核心按设备 + 经理记住。
import type { ManagerView } from '@litch/core'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import type {
  ManagerIssueFilter,
  ManagerIssueOpenState,
  ManagerIssueUnassignedEntry,
  ManagerIssueV2View,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import { visibleOpenGroups } from '../../../../../../packages/core/src/projection/manager-issue-v2-list.mts'
import type { ManagerIssueMemberId } from '../../../../../../packages/protocol/src/manager-issue-v2.mts'
import { useT } from '../../../ui/i18n'
import { Button } from '../../../ui/kit/controls'
import { Icon } from '../../../ui/kit/Icon'
import { useTheme } from '../../../ui/theme'
import { errorText, type IssueV2Commands, useNow } from './data'
import { stateTint } from './labels'
import { PickerSheet } from './PickerSheet'
import { FoldTitle, GroupTitle, IssueRow, MoreButton, Tag } from './parts'

const OPEN: readonly ManagerIssueOpenState[] = ['waiting', 'stuck', 'active']
const ITEM_KINDS = new Set(['decision', 'request', 'report', 'suggestion'])

export function useIssueList({
  manager,
  v2,
  commands,
  active,
  disabled,
  fresh,
  onOpen,
  onOpenItem,
}: {
  manager: Pick<ManagerView, 'deviceId' | 'id'>
  v2: ManagerIssueV2View | null
  commands: IssueV2Commands
  /** 列表页签显示着：打开时读一次（核心有缓存就先显示缓存） */
  active: boolean
  /** 不能改归属的原因（离线、经理已结束） */
  disabled: string | null
  /** 刚快速记录的那条：提示条显示期间加强调色粗框 */
  fresh: string | null
  onOpen(id: string): void
  onOpenItem(id: string): void
}): { header: ReactNode; body: ReactNode; overlays: ReactNode } {
  const t = useT()
  const { c, font, radius, hit } = useTheme()
  const now = useNow()
  const list = v2?.list ?? null
  const filter: ManagerIssueFilter = list?.filter ?? {}
  const [text, setText] = useState(filter.text ?? '')
  const [error, setError] = useState('')
  const [endedOpen, setEndedOpen] = useState(false)
  const [noneOpen, setNoneOpen] = useState(false)
  const [externalOpen, setExternalOpen] = useState(false)
  const [tip, setTip] = useState<'none' | 'external' | null>(null)
  const [moving, setMoving] = useState<{ object: string; line: boolean } | null>(null)
  const filterRef = useRef(filter)
  filterRef.current = filter
  const apply = (next: ManagerIssueFilter, manual = false) =>
    commands.query(next, manual).then(
      () => setError(''),
      (cause) => setError(errorText(cause)),
    )
  const managerKey = `${manager.deviceId}:${manager.id}`
  // biome-ignore lint/correctness/useExhaustiveDependencies: 换经理或回到页签时读一次，筛选用核心记住的
  useEffect(() => {
    if (!active) return
    setEndedOpen(false)
    void commands.query().then(
      () => setError(''),
      (cause) => setError(errorText(cause)),
    )
  }, [active, managerKey, commands])
  // 搜索：输入停 300 毫秒再查
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只跟输入走，筛选从 ref 读最新的
  useEffect(() => {
    if ((filterRef.current.text ?? '') === text.trim()) return
    const timer = setTimeout(() => {
      const { text: _old, ...rest } = filterRef.current
      void apply(text.trim() ? { ...rest, text: text.trim() } : rest)
    }, 300)
    return () => clearTimeout(timer)
  }, [text])
  const counts = list?.counts ?? null
  const only = filter.states?.length === 1 ? filter.states[0] : null
  const pickState = (state: ManagerIssueOpenState) => {
    const { states: _states, ...rest } = filter
    void apply(only === state ? rest : { ...rest, states: [state] })
  }
  const loading = (key: string) => v2?.loading.includes(key) ?? false

  const header = (
    <View
      style={[styles.head, { borderBottomColor: c.line1, backgroundColor: c.win }]}
      testID="iv2-list-head"
    >
      <View
        style={[
          styles.search,
          { borderColor: c.line2, borderRadius: radius.m, backgroundColor: c.sunken },
        ]}
      >
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={t('mgr.x.search')}
          placeholderTextColor={c.ink3}
          accessibilityLabel={t('mgr.x.search')}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          testID="iv2-search"
          style={[styles.searchInput, { color: c.ink, fontSize: font.size.body }]}
        />
        {text ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('mgr.x.searchClear')}
            hitSlop={10}
            onPress={() => setText('')}
            testID="iv2-search-clear"
          >
            <Icon name="close" size={14} color={c.ink3} />
          </Pressable>
        ) : null}
      </View>
      <View style={styles.states} role="radiogroup" aria-label={t('mgr.x.stateFilter')}>
        {OPEN.map((state) => {
          const on = only === state
          const tint = stateTint(state, c)
          const n = counts?.[state] ?? 0
          const off = counts !== null && !n && !on
          return (
            <Pressable
              key={state}
              role="radio"
              aria-checked={on}
              aria-disabled={off}
              disabled={off}
              testID={`iv2-state-filter:${state}`}
              hitSlop={{ top: 6, bottom: 6 }}
              onPress={() => pickState(state)}
              style={[
                styles.stateButton,
                {
                  borderRadius: radius.m,
                  borderColor: on ? tint : c.line2,
                  backgroundColor: on ? `${tint}1f` : 'transparent',
                  opacity: off ? 0.5 : 1,
                },
              ]}
            >
              <Text
                style={{
                  color: on ? tint : c.ink2,
                  fontSize: font.size.meta,
                  fontWeight: on ? '600' : '400',
                }}
              >
                {t(`mgr.x.state.${state}`)} {counts ? n : '–'}
              </Text>
            </Pressable>
          )
        })}
      </View>
    </View>
  )

  const failure =
    error || v2?.error ? (
      <View style={styles.failure} testID="iv2-load-error">
        <Text accessibilityRole="alert" style={{ flex: 1, color: c.err }}>
          {error || v2?.error}
        </Text>
        <Button
          kind="plain"
          label={t('manager.paging.retry')}
          onPress={() => void apply(filter, true)}
        />
      </View>
    ) : null

  if (!list || !counts) {
    return {
      header,
      body: (
        <View style={styles.body}>
          {failure ?? (
            <Text testID="iv2-loading" style={{ color: c.ink3, padding: 12 }}>
              {t('manager.loading')}
            </Text>
          )}
        </View>
      ),
      overlays: null,
    }
  }

  const groups = visibleOpenGroups(filter)
    .filter((state) => list.groups[state].entries.length > 0)
    .map((state) => {
      const group = list.groups[state]
      return (
        <View key={state} style={styles.group} testID={`iv2-group:${state}`}>
          <GroupTitle state={state} />
          {group.entries.map((head) => (
            <IssueRow
              key={head.id}
              head={head}
              now={now}
              fresh={head.id === fresh}
              onOpen={onOpen}
            />
          ))}
          {group.nextCursor ? (
            <MoreButton
              shown={group.entries.length}
              total={group.total}
              loading={loading(`group:${state}`)}
              testID={`iv2-more:${state}`}
              onPress={() => void commands.more(state).catch((cause) => setError(errorText(cause)))}
            />
          ) : null}
        </View>
      )
    })
  const openTotal = visibleOpenGroups(filter).reduce((sum, state) => sum + counts[state], 0)
  const searching = Boolean(filter.text)
  const empty =
    openTotal === 0 && !groups.length ? (
      <View
        testID="iv2-empty"
        style={[styles.empty, { borderColor: c.line2, borderRadius: radius.m }]}
      >
        <Text style={{ color: c.ink3, fontSize: font.size.body - 1, textAlign: 'center' }}>
          {t(searching || only ? 'mgr.x.emptyFiltered' : 'mgr.x.empty')}
        </Text>
      </View>
    ) : null

  const none = list.none
  const noneTotal = Math.max(none.total, counts.none)
  const unassigned =
    noneTotal > 0 ? (
      <View style={styles.group} testID="iv2-group:none">
        <FoldTitle
          open={noneOpen}
          label={t('mgr.x.none')}
          count={noneTotal}
          testID="iv2-none-toggle"
          rule
          onPress={() => {
            const next = !noneOpen
            setNoneOpen(next)
            if (next && !none.loaded)
              void commands.more('none').catch((cause) => setError(errorText(cause)))
          }}
          extra={
            <FoldTip
              label={t('mgr.x.none.tip')}
              open={tip === 'none'}
              testID="iv2-none-tip"
              onToggle={() => setTip(tip === 'none' ? null : 'none')}
            />
          }
          trailing={
            none.needs ? (
              <Text style={{ color: c.wait, fontSize: font.size.meta }}>
                {t('mgr.x.none.needs', { n: none.needs })}
              </Text>
            ) : null
          }
        />
        {tip === 'none' ? (
          <Text style={{ color: c.ink3, fontSize: 12 }}>{t('mgr.x.none.tip')}</Text>
        ) : null}
        {noneOpen
          ? none.entries.map((entry) => (
              <UnassignedRow
                key={unassignedKey(entry)}
                entry={entry}
                disabled={disabled}
                onOpenItem={onOpenItem}
                onMove={(object, line) => setMoving({ object, line })}
              />
            ))
          : null}
        {noneOpen && none.nextCursor ? (
          <MoreButton
            shown={none.entries.length}
            total={none.total}
            loading={loading('group:none')}
            testID="iv2-more:none"
            onPress={() => void commands.more('none').catch((cause) => setError(errorText(cause)))}
          />
        ) : null}
      </View>
    ) : null

  // 外部：外部来的、你没参与过、也不在等你的 issue（71 号 12.3）。默认收起、展开才读；搜索时核心不给这一组
  const external = list.external
  const externalTotal = counts.external ?? 0
  const externalBlock =
    external && externalTotal > 0 ? (
      <View style={styles.group} testID="iv2-group:external">
        <FoldTitle
          open={externalOpen}
          label={t('mgr.x.external')}
          count={externalTotal}
          testID="iv2-external-toggle"
          rule
          onPress={() => {
            const next = !externalOpen
            setExternalOpen(next)
            if (next && !external.loaded)
              void commands.more('external').catch((cause) => setError(errorText(cause)))
          }}
          extra={
            <FoldTip
              label={t('mgr.x.external.tip')}
              open={tip === 'external'}
              testID="iv2-external-tip"
              onToggle={() => setTip(tip === 'external' ? null : 'external')}
            />
          }
        />
        {tip === 'external' ? (
          <Text style={{ color: c.ink3, fontSize: 12 }}>{t('mgr.x.external.tip')}</Text>
        ) : null}
        {externalOpen ? (
          external.loaded ? (
            external.entries.map((head) => (
              <IssueRow key={head.id} head={head} now={now} onOpen={onOpen} />
            ))
          ) : (
            <Text style={{ color: c.ink3, fontSize: font.size.meta }}>{t('manager.loading')}</Text>
          )
        ) : null}
        {externalOpen && external.nextCursor ? (
          <MoreButton
            shown={external.entries.length}
            total={external.total}
            loading={loading('group:external')}
            testID="iv2-more:external"
            onPress={() =>
              void commands.more('external').catch((cause) => setError(errorText(cause)))
            }
          />
        ) : null}
      </View>
    ) : null

  const ended = list.groups.ended
  const endedBlock =
    counts.ended > 0 ? (
      <View style={styles.group} testID="iv2-group:ended">
        <FoldTitle
          open={endedOpen}
          label={t('mgr.x.state.ended')}
          count={counts.ended}
          testID="iv2-ended-toggle"
          onPress={() => {
            const next = !endedOpen
            setEndedOpen(next)
            if (next && !ended.loaded)
              void commands.more('ended').catch((cause) => setError(errorText(cause)))
          }}
        />
        {endedOpen ? (
          ended.loaded ? (
            ended.entries.map((head) => (
              <IssueRow key={head.id} head={head} now={now} onOpen={onOpen} />
            ))
          ) : (
            <Text style={{ color: c.ink3, fontSize: font.size.meta }}>{t('manager.loading')}</Text>
          )
        ) : null}
        {endedOpen && ended.nextCursor ? (
          <MoreButton
            shown={ended.entries.length}
            total={ended.total}
            loading={loading('group:ended')}
            testID="iv2-more:ended"
            onPress={() => void commands.more('ended').catch((cause) => setError(errorText(cause)))}
          />
        ) : null}
      </View>
    ) : null

  const body = (
    <View style={styles.body} testID="iv2-list">
      {failure}
      {groups}
      {empty}
      {unassigned}
      {externalBlock}
      {endedBlock}
      <View style={{ height: hit }} />
    </View>
  )
  const overlays = moving ? (
    <PickerSheet
      commands={commands}
      title={t('mgr.x.move')}
      fixed={moving.line ? 'line' : 'none'}
      onClose={() => setMoving(null)}
      onPick={(to) => {
        if (!to) return
        void commands
          .move(moving.object as Exclude<ManagerIssueMemberId, `X-${number}`>, to)
          .catch((cause) => setError(errorText(cause)))
      }}
    />
  ) : null
  return { header, body, overlays }
}

const unassignedKey = (entry: ManagerIssueUnassignedEntry) =>
  entry.kind === 'object'
    ? entry.head.id
    : entry.kind === 'todo'
      ? entry.todo.id
      : `${entry.kind}:${entry.kind === 'line' ? entry.line.threadId : entry.threadId}`

/** 问号：点开在组头下面写一行说明（手机没有悬停） */
function FoldTip({
  label,
  open,
  testID,
  onToggle,
}: {
  label: string
  open: boolean
  testID: string
  onToggle(): void
}) {
  const { c, font } = useTheme()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }}
      hitSlop={10}
      testID={testID}
      onPress={onToggle}
    >
      <View style={[styles.tip, { borderColor: c.line3 }]}>
        <Text style={{ color: c.ink3, fontSize: font.size.small }}>?</Text>
      </View>
    </Pressable>
  )
}

/** 不属于任何 issue 里的一项：条目点开照旧的卡片；条目、待办、线都可“归到 issue” */
function UnassignedRow({
  entry,
  disabled,
  onOpenItem,
  onMove,
}: {
  entry: ManagerIssueUnassignedEntry
  disabled: string | null
  onOpenItem(id: string): void
  onMove(object: string, line: boolean): void
}) {
  const t = useT()
  const { c, font, radius } = useTheme()
  const origin = t(`mgr.x.origin.${entry.origin}`)
  const view =
    entry.kind === 'object'
      ? {
          id: entry.head.id as string,
          kind: ITEM_KINDS.has(entry.head.kind) ? null : t('mgr.x.kind.todo'),
          title: entry.head.title,
          needs: entry.head.pending,
          object: entry.head.id as string,
          line: false,
        }
      : entry.kind === 'todo'
        ? {
            id: entry.todo.id as string,
            kind: t('mgr.x.kind.todo'),
            title: entry.todo.title,
            needs: false,
            object: entry.todo.id as string,
            line: false,
          }
        : entry.kind === 'line'
          ? {
              id: null,
              kind: t('mgr.x.kind.line'),
              title: entry.line.title,
              needs: false,
              object: `thread:${entry.line.threadId}`,
              line: true,
            }
          : {
              id: null,
              kind: t('mgr.x.kind.line'),
              title: t('mgr.x.lineNeed', {
                title: entry.title,
                what: t(`mgr.x.request.${entry.request}`),
              }),
              needs: true,
              object: `thread:${entry.threadId}`,
              line: true,
            }
  const openable = entry.kind === 'object'
  const moveLabel = t('mgr.x.move')
  return (
    <View
      style={[
        styles.loose,
        { borderColor: c.line1, borderRadius: radius.m, backgroundColor: c.raised },
      ]}
      testID={`iv2-none:${view.object}`}
    >
      <Pressable
        accessibilityRole={openable ? 'button' : undefined}
        disabled={!openable}
        onPress={() => onOpenItem(view.object)}
        style={styles.looseMain}
      >
        <View style={styles.looseHead}>
          {view.id ? (
            <Text style={{ color: c.ink3, fontFamily: font.mono, fontSize: font.size.small }}>
              {view.id}
            </Text>
          ) : null}
          {view.kind ? <Tag text={view.kind} tone={c.ink3} /> : null}
          <Tag text={origin} tone={c.ink3} />
          {view.needs ? (
            <Text style={{ color: c.wait, fontSize: 12 }}>{t('mgr.x.sec.needs')}</Text>
          ) : null}
        </View>
        <Text
          numberOfLines={view.line ? 1 : 2}
          style={{ color: c.ink, fontSize: font.size.body, fontWeight: '600' }}
        >
          {view.title}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={disabled ? `${moveLabel} · ${disabled}` : moveLabel}
        accessibilityState={{ disabled: Boolean(disabled) }}
        disabled={Boolean(disabled)}
        testID={`iv2-move:${view.object}`}
        onPress={() => onMove(view.object, view.line)}
        hitSlop={6}
        style={styles.move}
      >
        <Text style={{ color: disabled ? c.ink3 : c.accent, fontSize: 12 }}>{moveLabel}</Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  head: {
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
  },
  searchInput: { flex: 1, minHeight: 40, paddingVertical: 6 },
  states: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  stateButton: { minHeight: 30, justifyContent: 'center', paddingHorizontal: 10, borderWidth: 1 },
  body: { padding: 12, gap: 8 },
  group: { gap: 8 },
  failure: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  empty: {
    alignItems: 'center',
    paddingVertical: 24,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  tip: {
    width: 18,
    height: 18,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: 9,
  },
  loose: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, padding: 12 },
  looseMain: { flex: 1, gap: 4 },
  looseHead: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  move: { justifyContent: 'center', paddingHorizontal: 6, paddingVertical: 4 },
})
