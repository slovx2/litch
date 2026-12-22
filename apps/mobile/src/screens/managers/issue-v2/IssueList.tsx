// issue 列表（71 号 8.6 / X-37）：顶上固定一块搜索框、三个状态数量按钮（等你 n / 卡住 n / 进行中 n，单选）
// 与来源多选按钮（底部弹层五类复选 + 全部来源；已选来源在下方排成可逐个移除的标签），
// 下面是等你、卡住、进行中三组（各自“加载更多 · 已显示/共 n”），然后“不属于任何 issue”（默认收起，可归到 issue），
// 设备有对话归纳且未按来源/搜索过滤时再接“外部 n”（默认收起），最后“已结束 n”（点开才读，按结束时间倒序）。
// 状态筛选只作用于三个未结束分组和外部组；搜索与来源筛选对已结束组同样生效。
// 列表与计数都来自核心缓存（managers.issues.query / more），筛选由核心按设备 + 经理记住。
import type { ManagerView } from '@litch/core'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import type {
  ManagerIssueFilter,
  ManagerIssueOpenState,
  ManagerIssueOrigin,
  ManagerIssueUnassignedEntry,
  ManagerIssueV2View,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import { visibleOpenGroups } from '../../../../../../packages/core/src/projection/manager-issue-v2-list.mts'
import type { ManagerIssueMemberId } from '../../../../../../packages/protocol/src/manager-issue-v2.mts'
import { useT } from '../../../ui/i18n'
import { Caret, Icon } from '../../../ui/kit/Icon'
import { useTheme } from '../../../ui/theme'
import { BoardError } from '../BoardError'
import { type IssueV2Commands, useNow } from './data'
import { originText, stateTint } from './labels'
import { OriginFilterSheet } from './OriginPicker'
import {
  hasActiveIssueListFilter,
  hasLegacyIssueFilters,
  patchIssueListFilter,
  readFilterOrigins,
  readOriginCounts,
  sanitizeIssueListFilter,
} from './origin'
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
  /** 最近一次读取没成的原因（通道错误），出错条按它说 */
  const [error, setError] = useState<unknown>(null)
  const [endedOpen, setEndedOpen] = useState(false)
  const [noneOpen, setNoneOpen] = useState(false)
  const [externalOpen, setExternalOpen] = useState(false)
  const [originOpen, setOriginOpen] = useState(false)
  const [pendingOrigins, setPendingOrigins] = useState<ManagerIssueOrigin[] | null>(null)
  const [tip, setTip] = useState<'none' | 'external' | null>(null)
  const [moving, setMoving] = useState<{ object: string; line: boolean } | null>(null)
  const filterRef = useRef(filter)
  filterRef.current = filter
  const originReqRef = useRef(0)
  const apply = (next: ManagerIssueFilter, manual = false) => {
    const clean = sanitizeIssueListFilter(next)
    filterRef.current = clean
    return commands.query(clean, manual).then(
      () => setError(null),
      (cause) => setError(cause),
    )
  }
  const managerKey = `${manager.deviceId}:${manager.id}`
  // biome-ignore lint/correctness/useExhaustiveDependencies: 换经理或回到页签时读一次，清理已移除的旧筛选记忆
  useEffect(() => {
    if (!active) return
    setEndedOpen(false)
    setOriginOpen(false)
    setPendingOrigins(null)
    const clean = hasLegacyIssueFilters(filterRef.current)
      ? sanitizeIssueListFilter(filterRef.current)
      : undefined
    void (clean ? apply(clean) : commands.query()).then(
      () => setError(null),
      (cause) => setError(cause),
    )
  }, [active, managerKey, commands])
  // 若核心记忆恢复后仍残留旧筛选字段（needs/sources/relatedTo/untriaged），主动清理避免暗中过滤
  const legacyRemembered = hasLegacyIssueFilters(list?.filter)
  // biome-ignore lint/correctness/useExhaustiveDependencies: 仅在残留旧筛选出现时清理一次
  useEffect(() => {
    if (!active || !legacyRemembered) return
    void apply(sanitizeIssueListFilter(filterRef.current))
  }, [active, legacyRemembered])
  // 搜索：输入停 300 毫秒再查
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只跟输入走，筛选从 ref 读最新的
  useEffect(() => {
    if ((filterRef.current.text ?? '') === text.trim()) return
    const timer = setTimeout(() => {
      void apply(patchIssueListFilter(filterRef.current, { text: text.trim() || undefined }))
    }, 300)
    return () => clearTimeout(timer)
  }, [text])
  const counts = list?.counts ?? null
  const originCounts = readOriginCounts(counts)
  const selectedOrigins = pendingOrigins ?? readFilterOrigins(filter)
  const only = filter.states?.length === 1 ? filter.states[0] : null
  const pickState = (state: ManagerIssueOpenState) => {
    void apply(
      patchIssueListFilter(filterRef.current, {
        states: only === state ? undefined : [state],
      }),
    )
  }
  const applyOrigins = (next: ManagerIssueOrigin[]) => {
    const token = ++originReqRef.current
    setPendingOrigins(next)
    setEndedOpen(false)
    void apply(
      patchIssueListFilter(filterRef.current, {
        origins: next.length ? next : undefined,
      }),
    ).finally(() => {
      if (originReqRef.current === token) setPendingOrigins(null)
    })
  }
  const clearFilters = (includeSearch: boolean) => {
    const token = ++originReqRef.current
    setPendingOrigins([])
    setEndedOpen(false)
    if (includeSearch) setText('')
    void apply(
      patchIssueListFilter(filterRef.current, {
        states: undefined,
        origins: undefined,
        ...(includeSearch ? { text: undefined } : {}),
      }),
    ).finally(() => {
      if (originReqRef.current === token) setPendingOrigins(null)
    })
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
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('mgr.x.origin.filterLabel')}
          accessibilityState={{ expanded: originOpen }}
          testID="iv2-origin-filter"
          hitSlop={{ top: 6, bottom: 6 }}
          onPress={() => setOriginOpen(true)}
          style={[
            styles.originButton,
            {
              borderRadius: radius.m,
              borderColor: selectedOrigins.length ? c.accent : c.line2,
              backgroundColor: selectedOrigins.length ? `${c.accent}1f` : 'transparent',
            },
          ]}
        >
          <Text
            style={{
              color: selectedOrigins.length ? c.accent : c.ink2,
              fontSize: font.size.meta,
              fontWeight: selectedOrigins.length ? '600' : '400',
            }}
          >
            {t('mgr.x.origin.label')}
          </Text>
          {selectedOrigins.length ? (
            <View
              testID="iv2-origin-filter-count"
              style={[
                styles.originCount,
                { borderRadius: radius.s, backgroundColor: `${c.accent}28` },
              ]}
            >
              <Text style={{ color: c.accent, fontSize: font.size.small, fontWeight: '600' }}>
                {selectedOrigins.length}
              </Text>
            </View>
          ) : null}
          <Caret open color={selectedOrigins.length ? c.accent : c.ink3} />
        </Pressable>
      </View>
      {selectedOrigins.length ? (
        <View style={styles.chips} testID="iv2-origin-chips">
          {selectedOrigins.map((origin) => {
            const label = t('mgr.x.origin.chip', { label: originText(origin, t) })
            return (
              <View
                key={origin}
                testID={`iv2-origin-chip:${origin}`}
                style={[
                  styles.chip,
                  {
                    borderRadius: radius.s,
                    borderColor: `${c.accent}70`,
                    backgroundColor: `${c.accent}14`,
                  },
                ]}
              >
                <Text numberOfLines={1} style={{ color: c.accent, fontSize: font.size.small }}>
                  {label}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('mgr.x.pick.clear', { label })}
                  hitSlop={6}
                  testID={`iv2-origin-chip-remove:${origin}`}
                  onPress={() => applyOrigins(selectedOrigins.filter((item) => item !== origin))}
                  style={styles.chipRemove}
                >
                  <Text style={{ color: c.accent, fontSize: font.size.meta }}>×</Text>
                </Pressable>
              </View>
            )
          })}
          <Pressable
            accessibilityRole="button"
            hitSlop={6}
            testID="iv2-origin-clear"
            onPress={() => clearFilters(false)}
            style={styles.clearLink}
          >
            <Text style={{ color: c.ink3, fontSize: font.size.small }}>
              {t('mgr.x.origin.clearFilters')}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  )

  const failure =
    error || v2?.error ? (
      <BoardError
        error={error || v2?.error}
        testID="iv2-load-error"
        onRetry={() => void apply(filter, true)}
      />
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
      overlays: (
        <OriginFilterSheet
          visible={originOpen}
          selected={selectedOrigins}
          counts={originCounts}
          onChange={applyOrigins}
          onClose={() => setOriginOpen(false)}
        />
      ),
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
              onPress={() => void commands.more(state).catch((cause) => setError(cause))}
            />
          ) : null}
        </View>
      )
    })
  const openTotal = visibleOpenGroups(filter).reduce((sum, state) => sum + counts[state], 0)
  const hasFilter =
    hasActiveIssueListFilter(filter, { includeSearch: true }) || selectedOrigins.length > 0
  const empty =
    openTotal === 0 && !groups.length ? (
      <View
        testID="iv2-empty"
        style={[styles.empty, { borderColor: c.line2, borderRadius: radius.m }]}
      >
        <Text style={{ color: c.ink3, fontSize: font.size.body - 1, textAlign: 'center' }}>
          {t(hasFilter ? 'mgr.x.emptyFiltered' : 'mgr.x.empty')}
        </Text>
        {hasFilter ? (
          <Pressable
            accessibilityRole="button"
            hitSlop={8}
            testID="iv2-empty-clear"
            onPress={() => clearFilters(true)}
            style={styles.emptyClear}
          >
            <Text style={{ color: c.accent, fontSize: font.size.meta }}>
              {t('mgr.x.origin.clearFilters')}
            </Text>
          </Pressable>
        ) : null}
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
            if (next && !none.loaded) void commands.more('none').catch((cause) => setError(cause))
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
            onPress={() => void commands.more('none').catch((cause) => setError(cause))}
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
              void commands.more('external').catch((cause) => setError(cause))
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
            onPress={() => void commands.more('external').catch((cause) => setError(cause))}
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
            if (next && !ended.loaded) void commands.more('ended').catch((cause) => setError(cause))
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
            onPress={() => void commands.more('ended').catch((cause) => setError(cause))}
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
  const overlays = (
    <>
      <OriginFilterSheet
        visible={originOpen}
        selected={selectedOrigins}
        counts={originCounts}
        onChange={applyOrigins}
        onClose={() => setOriginOpen(false)}
      />
      {moving ? (
        <PickerSheet
          commands={commands}
          title={t('mgr.x.move')}
          fixed={moving.line ? 'line' : 'none'}
          onClose={() => setMoving(null)}
          onPick={(to) => {
            if (!to) return
            void commands
              .move(moving.object as Exclude<ManagerIssueMemberId, `X-${number}`>, to)
              .catch((cause) => setError(cause))
          }}
        />
      ) : null}
    </>
  )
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
  states: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  stateButton: { minHeight: 30, justifyContent: 'center', paddingHorizontal: 10, borderWidth: 1 },
  originButton: {
    minHeight: 30,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    borderWidth: 1,
  },
  originCount: { paddingHorizontal: 5, paddingVertical: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    maxWidth: '100%',
    paddingLeft: 7,
    paddingRight: 2,
    paddingVertical: 2,
    borderWidth: 1,
  },
  chipRemove: { paddingHorizontal: 4, paddingVertical: 1 },
  clearLink: { paddingHorizontal: 4, paddingVertical: 2 },
  body: { padding: 12, gap: 8 },
  group: { gap: 8 },
  empty: {
    alignItems: 'center',
    gap: 8,
    paddingVertical: 24,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  emptyClear: { paddingHorizontal: 8, paddingVertical: 4 },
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
