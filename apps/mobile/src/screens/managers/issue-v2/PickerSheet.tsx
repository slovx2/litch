// issue 选择器（71 号 8.7 手机）：底部弹层，顶部搜索框（打开时不弹键盘，点了才弹），
// 列未结束的 issue、最近更新在前，滚到底自动加载下一页，点选即关闭。
// 筛选场景（条目页）多两个固定项“全部 issue”“无 issue”；改归属线时另有“不属于任何 issue”。
import { useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import type {
  ManagerIssueHeadV2,
  ManagerIssueNumber,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import { useT } from '../../../ui/i18n'
import { Icon } from '../../../ui/kit/Icon'
import { useTheme } from '../../../ui/theme'
import { DiscussionDrawer } from '../DiscussionDrawer'
import { errorText, type IssueV2Commands, useNow } from './data'
import { shortAgo } from './labels'
import { StateMark } from './parts'

/** 选出来的值：一个 X-n；筛选场景的“全部”（null）与“无 issue”（none） */
export type PickedIssue = ManagerIssueNumber | 'none' | null

export function PickerSheet({
  commands,
  title,
  value,
  fixed = 'none',
  exclude,
  onPick,
  onClose,
}: {
  commands: IssueV2Commands
  title: string
  /** 当前值：打勾并排在固定项之后 */
  value?: PickedIssue
  /** filter：带“全部 issue”“无 issue”；line：带“不属于任何 issue”；none：只有 issue */
  fixed?: 'filter' | 'line' | 'none'
  /** 不列出的（合并时的自己） */
  exclude?: ManagerIssueNumber
  onPick(value: PickedIssue): void
  onClose(): void
}) {
  const t = useT()
  const { c, font, radius, hit } = useTheme()
  const now = useNow()
  const [text, setText] = useState('')
  const [entries, setEntries] = useState<ManagerIssueHeadV2[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const asked = useRef(0)
  const load = useCallback(
    (query: string, after?: string) => {
      const mine = ++asked.current
      setBusy(true)
      commands.search(query, after).then(
        (page) => {
          if (mine !== asked.current) return
          setEntries((old) => (after ? [...old, ...page.entries] : page.entries))
          setCursor(page.nextCursor)
          setError('')
          setBusy(false)
        },
        (cause) => {
          if (mine !== asked.current) return
          setError(errorText(cause))
          setBusy(false)
        },
      )
    },
    [commands],
  )
  // 输入停 300 毫秒再查；短于两个字时按没有搜索列出全部
  useEffect(() => {
    const query = [...text.trim()].length >= 2 ? text.trim() : ''
    const timer = setTimeout(() => load(query), query ? 300 : 0)
    return () => clearTimeout(timer)
  }, [text, load])
  const pick = (next: PickedIssue) => {
    onPick(next)
    onClose()
  }
  const option = (key: string, label: string, next: PickedIssue, mark?: boolean) => (
    <Pressable
      key={key}
      accessibilityRole="radio"
      accessibilityState={{ checked: value === next }}
      testID={`iv2-pick:${key}`}
      onPress={() => pick(next)}
      style={({ pressed }) => [
        styles.option,
        { minHeight: hit, backgroundColor: pressed ? c.press : 'transparent' },
      ]}
    >
      <Text style={{ flex: 1, color: c.ink, fontSize: font.size.body }}>{label}</Text>
      {mark ? <Icon name="check" size={16} color={c.accent} /> : null}
    </Pressable>
  )
  const current = typeof value === 'string' && value !== 'none' ? value : null
  const listed = entries.filter((head) => head.id !== exclude)
  const rows = current
    ? [
        ...listed.filter((head) => head.id === current),
        ...listed.filter((head) => head.id !== current),
      ]
    : listed
  return (
    <DiscussionDrawer
      visible
      id=""
      title={title}
      backLabel={t('app.cancel')}
      testID="iv2-picker"
      stickToEnd={false}
      onClose={onClose}
      onBack={onClose}
      onEnd={() => {
        if (cursor && !busy) load([...text.trim()].length >= 2 ? text.trim() : '', cursor)
      }}
      header={
        <View style={[styles.search, { borderBottomColor: c.line1 }]}>
          <View
            style={[
              styles.field,
              { borderColor: c.line2, borderRadius: radius.s, backgroundColor: c.sunken },
            ]}
          >
            <Icon name="search" size={15} color={c.ink3} />
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder={t('mgr.x.pick.search')}
              placeholderTextColor={c.ink3}
              accessibilityLabel={t('mgr.x.pick.search')}
              autoCorrect={false}
              autoCapitalize="none"
              testID="iv2-pick-search"
              style={[styles.input, { color: c.ink, fontSize: font.size.body }]}
            />
          </View>
        </View>
      }
    >
      <View role="radiogroup">
        {fixed === 'filter'
          ? [
              option('all', t('mgr.x.pick.all'), null, value === null),
              option('none', t('mgr.x.pick.none'), 'none', value === 'none'),
            ]
          : null}
        {fixed === 'line' ? option('none', t('mgr.x.pick.noneLine'), 'none') : null}
        {fixed !== 'none' ? <View style={[styles.rule, { backgroundColor: c.line1 }]} /> : null}
        {rows.map((head) => (
          <Pressable
            key={head.id}
            accessibilityRole="radio"
            accessibilityState={{ checked: head.id === current }}
            accessibilityLabel={`${head.id} ${head.title}`}
            testID={`iv2-pick:${head.id}`}
            onPress={() => pick(head.id)}
            style={({ pressed }) => [
              styles.option,
              { minHeight: hit, backgroundColor: pressed ? c.press : 'transparent' },
            ]}
          >
            <StateMark state={head.state} outcome={head.outcome} />
            <Text style={{ color: c.ink3, fontFamily: font.mono, fontSize: 12 }}>{head.id}</Text>
            <Text numberOfLines={1} style={{ flex: 1, color: c.ink, fontSize: font.size.body }}>
              {head.title}
            </Text>
            {head.id === current ? <Icon name="check" size={16} color={c.accent} /> : null}
            <Text style={{ color: c.ink3, fontSize: font.size.meta }}>
              {shortAgo(head.updatedAt, now, t)}
            </Text>
          </Pressable>
        ))}
        {error ? (
          <Text accessibilityRole="alert" style={[styles.note, { color: c.err }]}>
            {error}
          </Text>
        ) : busy ? (
          <Text style={[styles.note, { color: c.ink3 }]}>{t('manager.loading')}</Text>
        ) : !rows.length ? (
          <Text style={[styles.note, { color: c.ink3 }]}>{t('mgr.x.pick.empty')}</Text>
        ) : null}
      </View>
    </DiscussionDrawer>
  )
}

const styles = StyleSheet.create({
  search: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    paddingHorizontal: 10,
  },
  input: { flex: 1, minHeight: 40, paddingVertical: 6 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
  note: { paddingVertical: 12, textAlign: 'center' },
})
