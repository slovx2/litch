// issue 选择器（71 号 8.7 手机）：约七成屏高的底部弹层，顶部搜索框（打开时不弹键盘，点了才弹），
// 列未结束的 issue、最近更新在前，滚到底自动加载下一页，点选即关闭。
// 筛选场景（条目页）多两个固定项“全部 issue”“无 issue”；改归属线时另有“不属于任何 issue”。
import { useCallback, useEffect, useRef, useState } from 'react'
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import type {
  ManagerIssueHeadV2,
  ManagerIssueNumber,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import { useT } from '../../../ui/i18n'
import { useTheme } from '../../../ui/theme'
import { BottomSheet } from './BottomSheet'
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
  const { c, font, radius } = useTheme()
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
  const query = () => ([...text.trim()].length >= 2 ? text.trim() : '')
  const current = typeof value === 'string' && value !== 'none' ? value : null
  const listed = entries.filter((head) => head.id !== exclude)
  const heads = current
    ? [
        ...listed.filter((head) => head.id === current),
        ...listed.filter((head) => head.id !== current),
      ]
    : listed
  // 先固定项（筛选：全部 issue、无 issue；改归属线：不属于任何 issue），搜索时不列
  const fixedRows: Row[] = query()
    ? []
    : fixed === 'filter'
      ? [
          { key: 'all', text: t('mgr.x.pick.all'), pick: null },
          { key: 'none', text: t('mgr.x.pick.none'), pick: 'none' },
        ]
      : fixed === 'line'
        ? [{ key: 'none', text: t('mgr.x.pick.noneLine'), pick: 'none' }]
        : []
  const rows: Row[] = [
    ...fixedRows,
    ...heads.map((head) => ({ key: head.id, text: head.title, pick: head.id, head })),
  ]
  return (
    <BottomSheet title={title} ratio={0.7} testID="iv2-picker" onClose={onClose}>
      <View style={styles.search}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={t('mgr.x.pick.search')}
          placeholderTextColor={c.ink3}
          accessibilityLabel={t('mgr.x.pick.search')}
          autoCorrect={false}
          autoCapitalize="none"
          testID="iv2-pick-search"
          style={[
            styles.input,
            {
              color: c.ink,
              borderColor: c.line2,
              borderRadius: radius.m,
              backgroundColor: c.sunken,
              fontSize: font.size.body,
            },
          ]}
        />
      </View>
      <FlatList
        data={rows}
        keyExtractor={(row) => row.key}
        keyboardShouldPersistTaps="handled"
        accessibilityRole="radiogroup"
        onEndReachedThreshold={0.3}
        onEndReached={() => {
          if (cursor && !busy) load(query(), cursor)
        }}
        ListFooterComponent={
          error ? (
            <Text accessibilityRole="alert" style={[styles.note, { color: c.err }]}>
              {error}
            </Text>
          ) : busy ? (
            <Text style={[styles.note, { color: c.ink3 }]}>{t('manager.loading')}</Text>
          ) : !heads.length ? (
            <Text style={[styles.note, { color: c.ink3 }]}>{t('mgr.x.pick.empty')}</Text>
          ) : null
        }
        renderItem={({ item }) => {
          const selected = item.head ? item.head.id === current : value === item.pick
          return (
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              accessibilityLabel={item.head ? `${item.head.id} ${item.text}` : item.text}
              testID={`iv2-pick:${item.key}`}
              onPress={() => pick(item.pick)}
              style={({ pressed }) => [
                styles.option,
                { backgroundColor: pressed ? c.sunken : 'transparent' },
              ]}
            >
              {item.head ? (
                <>
                  <StateMark state={item.head.state} outcome={item.head.outcome} />
                  <Text style={{ color: c.ink3, fontFamily: font.mono, fontSize: 12 }}>
                    {item.head.id}
                  </Text>
                </>
              ) : null}
              <Text
                numberOfLines={1}
                style={{ flex: 1, color: selected ? c.accent : c.ink, fontSize: font.size.body }}
              >
                {item.text}
              </Text>
              {selected ? (
                <Text style={{ color: c.accent, fontSize: font.size.body }}>✓</Text>
              ) : null}
              {item.head ? (
                <Text style={{ color: c.ink3, fontSize: 12 }}>
                  {shortAgo(item.head.updatedAt, now, t)}
                </Text>
              ) : null}
            </Pressable>
          )
        }}
      />
    </BottomSheet>
  )
}

interface Row {
  key: string
  text: string
  pick: PickedIssue
  head?: ManagerIssueHeadV2
}

const styles = StyleSheet.create({
  search: { paddingHorizontal: 12, paddingBottom: 8 },
  input: { minHeight: 40, paddingHorizontal: 10, borderWidth: 1 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 46,
    paddingHorizontal: 14,
  },
  note: { padding: 14, fontSize: 14 },
})
