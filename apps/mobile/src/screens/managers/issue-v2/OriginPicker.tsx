// 手机端 issue 来源多选与单条来源编辑独立组件（X-37）：
// 1. OriginFilterSheet：列表顶部的来源多选底部弹层，含“全部来源”与五类复选，点选不关弹层，未返回 byOrigin 时不展示数字。
// 2. OriginEditSheet / OriginEditor：单条 issue 来源展示与编辑组件，复用已有 managers.issue.update，处理旧设备、失败与列表筛选联动。
import { useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type {
  ManagerIssueFilter,
  ManagerIssueNumber,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import type { ManagerIssue } from '../../../../../../packages/protocol/src/manager-issues.mts'
import { useT } from '../../../ui/i18n'
import { Caret, Icon } from '../../../ui/kit/Icon'
import { ChoiceMark } from '../../../ui/kit/marks'
import { useTheme } from '../../../ui/theme'
import { errorText, type IssueV2Commands } from './data'
import { originText } from './labels'
import {
  type IssueOriginCounts,
  isExcludedByListFilter,
  isManagerProxyOrigin,
  issueOriginOf,
  isUnsupportedOriginError,
  MANAGER_ISSUE_ORIGINS,
  type ManagerIssueOrigin,
  toggleOriginSelection,
  verifyOriginUpdateResult,
} from './origin'
import { Tag } from './parts'

/** 列表来源多选底部弹层：勾选多项保持打开，“全部来源”切回不限，未返回计数时不显示数字。 */
export function OriginFilterSheet({
  visible,
  selected,
  counts,
  onChange,
  onClose,
}: {
  visible: boolean
  selected: readonly ManagerIssueOrigin[]
  counts: IssueOriginCounts | null
  onChange(next: ManagerIssueOrigin[]): void
  onClose(): void
}) {
  const t = useT()
  const insets = useSafeAreaInsets()
  const { c, font, radius, hit } = useTheme()
  if (!visible) return null
  const allSelected = selected.length === 0
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.root}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('app.cancel')}
          onPress={onClose}
          testID="iv2-origin-filter:scrim"
          style={[StyleSheet.absoluteFill, { backgroundColor: c.scrim }]}
        />
        <View
          testID="iv2-origin-filter-sheet"
          style={[
            styles.sheet,
            {
              backgroundColor: c.raised,
              borderColor: c.line3,
              borderTopLeftRadius: radius.l,
              borderTopRightRadius: radius.l,
              paddingBottom: insets.bottom + 8,
            },
          ]}
        >
          <View style={[styles.head, { borderBottomColor: c.line1 }]}>
            <Text style={{ flex: 1, color: c.ink, fontSize: font.size.body, fontWeight: '600' }}>
              {t('mgr.x.origin.label')}
            </Text>
            <Pressable
              accessibilityRole="button"
              hitSlop={10}
              testID="iv2-origin-filter:done"
              onPress={onClose}
            >
              <Text style={{ color: c.accent, fontSize: font.size.body, fontWeight: '600' }}>
                {t('mgr.x.origin.filterDone')}
              </Text>
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled">
            <Pressable
              role="radio"
              aria-checked={allSelected}
              testID="iv2-origin-opt:all"
              onPress={() => onChange([])}
              style={({ pressed }) => [
                styles.row,
                {
                  minHeight: hit + 2,
                  backgroundColor: pressed ? c.press : allSelected ? c.selBg : 'transparent',
                },
              ]}
            >
              <View style={styles.checkSlot}>
                {allSelected ? <Icon name="check" size={14} color={c.accent} /> : null}
              </View>
              <Text
                style={{
                  flex: 1,
                  color: allSelected ? c.accent : c.ink,
                  fontSize: font.size.body,
                  fontWeight: allSelected ? '600' : '400',
                }}
              >
                {t('mgr.x.origin.all')}
              </Text>
              {counts ? (
                <Text
                  testID="iv2-origin-count:all"
                  style={{
                    color: allSelected ? c.accent : c.ink3,
                    fontFamily: font.mono,
                    fontSize: font.size.meta,
                  }}
                >
                  {counts.all}
                </Text>
              ) : null}
            </Pressable>
            <View style={[styles.sep, { backgroundColor: c.line1 }]} />
            {MANAGER_ISSUE_ORIGINS.map((origin) => {
              const checked = selected.includes(origin)
              return (
                <Pressable
                  key={origin}
                  role="checkbox"
                  aria-checked={checked}
                  testID={`iv2-origin-opt:${origin}`}
                  onPress={() => onChange(toggleOriginSelection(selected, origin))}
                  style={({ pressed }) => [
                    styles.row,
                    {
                      minHeight: hit + 2,
                      backgroundColor: pressed
                        ? c.press
                        : checked
                          ? `${c.accent}1a`
                          : 'transparent',
                    },
                  ]}
                >
                  <View style={styles.checkSlot}>
                    <ChoiceMark kind="check" state={checked ? 'on' : 'off'} />
                  </View>
                  <View style={styles.rowMain}>
                    <View style={styles.rowTitleLine}>
                      <Text
                        style={{
                          color: c.ink,
                          fontSize: font.size.body,
                          fontWeight: checked ? '600' : '400',
                        }}
                      >
                        {originText(origin, t)}
                      </Text>
                      {origin === 'user' ? (
                        <Text style={{ color: c.ink3, fontSize: font.size.small }}>
                          {t('mgr.x.origin.user.short')}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                  {counts ? (
                    <Text
                      testID={`iv2-origin-count:${origin}`}
                      style={{
                        color: checked ? c.accent : c.ink3,
                        fontFamily: font.mono,
                        fontSize: font.size.meta,
                      }}
                    >
                      {counts.byOrigin[origin]}
                    </Text>
                  ) : null}
                </Pressable>
              )
            })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  )
}

/** 单条来源编辑底部弹层：五类单选加说明，点选即触发更新。 */
export function OriginEditSheet({
  visible,
  current,
  busy,
  onSelect,
  onClose,
}: {
  visible: boolean
  current: ManagerIssueOrigin | null
  busy?: boolean
  onSelect(origin: ManagerIssueOrigin): void
  onClose(): void
}) {
  const t = useT()
  const insets = useSafeAreaInsets()
  const { c, font, radius, hit } = useTheme()
  if (!visible) return null
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.root}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('app.cancel')}
          onPress={onClose}
          testID="iv2-origin-edit:scrim"
          style={[StyleSheet.absoluteFill, { backgroundColor: c.scrim }]}
        />
        <View
          testID="iv2-origin-edit-sheet"
          style={[
            styles.sheet,
            {
              backgroundColor: c.raised,
              borderColor: c.line3,
              borderTopLeftRadius: radius.l,
              borderTopRightRadius: radius.l,
              paddingBottom: insets.bottom + 8,
            },
          ]}
        >
          <View style={[styles.head, { borderBottomColor: c.line1 }]}>
            <Text style={{ flex: 1, color: c.ink, fontSize: font.size.body, fontWeight: '600' }}>
              {t('mgr.x.origin.editTitle')}
            </Text>
            <Pressable
              accessibilityRole="button"
              hitSlop={10}
              testID="iv2-origin-edit:close"
              onPress={onClose}
            >
              <Text style={{ color: c.ink2, fontSize: font.size.body }}>{t('app.cancel')}</Text>
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" accessibilityRole="radiogroup">
            {MANAGER_ISSUE_ORIGINS.map((origin) => {
              const selected = current === origin
              return (
                <Pressable
                  key={origin}
                  role="radio"
                  aria-checked={selected}
                  disabled={busy}
                  testID={`iv2-origin-edit:${origin}`}
                  onPress={() => {
                    onClose()
                    onSelect(origin)
                  }}
                  style={({ pressed }) => [
                    styles.editRow,
                    {
                      minHeight: hit + 8,
                      backgroundColor: pressed ? c.press : selected ? c.selBg : 'transparent',
                    },
                  ]}
                >
                  <View style={styles.checkSlot}>
                    <ChoiceMark kind="radio" state={selected ? 'on' : 'off'} />
                  </View>
                  <View style={styles.rowMain}>
                    <Text
                      style={{
                        color: selected ? c.accent : c.ink,
                        fontSize: font.size.body,
                        fontWeight: selected ? '600' : '500',
                      }}
                    >
                      {originText(origin, t)}
                    </Text>
                    <Text style={{ color: c.ink3, fontSize: font.size.small }}>
                      {t(`mgr.x.origin.${origin}.desc`)}
                    </Text>
                  </View>
                </Pressable>
              )
            })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  )
}

/**
 * 独立的单条来源展示与编辑入口（可嵌入详情头部或单独复用）：
 * 展示五类来源、经理代建标记、修改来源弹层、已更新/不在当前列表筛选中提示与失败反馈。
 */
export function OriginEditor({
  issue,
  listFilter,
  commands,
  readOnly = false,
  disabledReason,
  writing = false,
  compact = false,
}: {
  issue: ManagerIssue
  listFilter?: ManagerIssueFilter | undefined
  commands: Pick<IssueV2Commands, 'updateOrigin' | 'query'>
  readOnly?: boolean
  disabledReason?: string | null
  writing?: boolean
  compact?: boolean
}) {
  const t = useT()
  const { c, font, radius } = useTheme()
  const id = issue.id as ManagerIssueNumber
  const origin = issueOriginOf(issue)
  const proxy = isManagerProxyOrigin(issue)
  const excluded = !compact && isExcludedByListFilter(issue, listFilter)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const seqRef = useRef(0)

  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换 issue 时清空编辑态与提示
  useEffect(() => {
    seqRef.current += 1
    setOpen(false)
    setSaving(false)
    setSaved(false)
    setError('')
  }, [id])

  useEffect(() => {
    if (!saved) return
    const timer = setTimeout(() => setSaved(false), 3000)
    return () => clearTimeout(timer)
  }, [saved])

  // 半屏卡（compact）只读展示；旧设备未返回 origin 时不占多余空间
  if (compact) {
    if (!origin) return null
    return (
      <View style={styles.metaRow} testID="iv2-origin-row">
        <Text style={{ color: c.ink3, fontSize: font.size.meta }}>{t('mgr.x.origin.label')}</Text>
        <Tag text={originText(origin, t)} tone={origin === 'other' ? c.ink3 : undefined} />
        {proxy ? <Tag text={t('mgr.x.origin.proxy')} dashed tone={c.ink3} /> : null}
      </View>
    )
  }

  const disabled = readOnly || saving || writing
  const label = origin ? originText(origin, t) : t('mgr.x.origin.unset')
  const a11yLabel =
    readOnly && disabledReason
      ? `${t('mgr.x.origin.editTitle')} · ${label} · ${disabledReason}`
      : `${t('mgr.x.origin.editTitle')} · ${label}`

  const handleSelect = (next: ManagerIssueOrigin) => {
    if (next === origin || disabled) return
    const token = ++seqRef.current
    setSaving(true)
    setError('')
    setSaved(false)
    void commands.updateOrigin(id, issue.revision, next, t('mgr.x.origin.editWhy')).then(
      (detail) => {
        if (token !== seqRef.current) return
        setSaving(false)
        if (!verifyOriginUpdateResult(detail, next)) {
          setError(t('mgr.x.origin.unsupported'))
          return
        }
        setSaved(true)
        // 刷新列表缓存，确保返回列表即反映最新筛选与分页计数
        void commands.query().catch(() => {})
      },
      (cause) => {
        if (token !== seqRef.current) return
        setSaving(false)
        setError(isUnsupportedOriginError(cause) ? t('mgr.x.origin.unsupported') : errorText(cause))
      },
    )
  }

  return (
    <View style={styles.editorWrap} testID="iv2-origin-row">
      <View style={styles.metaRow}>
        <Text style={{ color: c.ink3, fontSize: font.size.meta }}>{t('mgr.x.origin.label')}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={a11yLabel}
          accessibilityState={{ disabled, expanded: open }}
          disabled={disabled}
          hitSlop={6}
          testID="iv2-origin-trigger"
          onPress={() => {
            setError('')
            setOpen(true)
          }}
          style={({ pressed }) => [
            styles.trigger,
            {
              borderRadius: radius.m,
              borderColor: open ? c.accent : c.line2,
              backgroundColor: pressed ? c.press : c.raised,
              opacity: disabled ? 0.55 : 1,
            },
          ]}
        >
          <Text
            numberOfLines={1}
            style={{
              color: origin === 'other' ? c.ink2 : c.ink,
              fontSize: font.size.meta,
              fontWeight: '500',
            }}
          >
            {label}
          </Text>
          {saving ? (
            <ActivityIndicator size="small" color={c.ink3} />
          ) : (
            <Caret open color={c.ink3} />
          )}
        </Pressable>
        {proxy ? <Tag text={t('mgr.x.origin.proxy')} dashed tone={c.ink3} /> : null}
        {saved && !error ? (
          <Text testID="iv2-origin-saved" style={{ color: c.ok, fontSize: font.size.small }}>
            {t('mgr.x.origin.saved')}
          </Text>
        ) : null}
        {excluded ? (
          <View
            testID="iv2-origin-excluded"
            style={[styles.excluded, { borderRadius: radius.s, backgroundColor: `${c.wait}22` }]}
          >
            <Text style={{ color: c.wait, fontSize: font.size.small }}>
              {t('mgr.x.origin.excluded')}
            </Text>
          </View>
        ) : null}
      </View>
      {error ? (
        <Text
          accessibilityRole="alert"
          testID="iv2-origin-error"
          style={{ color: c.err, fontSize: font.size.small }}
        >
          {error}
        </Text>
      ) : null}
      <OriginEditSheet
        visible={open}
        current={origin}
        busy={saving}
        onSelect={handleSelect}
        onClose={() => setOpen(false)}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  sheet: { maxHeight: '80%', borderTopWidth: 1 },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  editRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  checkSlot: { width: 18, alignItems: 'center', justifyContent: 'center' },
  rowMain: { flex: 1, minWidth: 0, gap: 2 },
  rowTitleLine: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', gap: 6 },
  sep: { height: 1, marginHorizontal: 14, marginVertical: 2 },
  editorWrap: { gap: 4 },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  trigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 28,
    paddingHorizontal: 8,
    borderWidth: 1,
  },
  excluded: { paddingHorizontal: 6, paddingVertical: 2 },
})
