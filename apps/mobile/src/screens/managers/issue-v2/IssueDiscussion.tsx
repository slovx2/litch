// 时间线里条目讨论的展开区（71 号 12.2、12.8）：就地展开这个条目的完整讨论（追问、答复、评论、归纳按时间一列），
// 本次折叠的几条高亮，更早的收成“更早 N 条”；底部“打开卡片 ↗”进条目页。另有经理归纳的用户发言一行（WordsRow）。
import { expandManagerIssueDiscussion } from '@litch/core'
import { type ReactNode, useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type {
  ManagerChatMessageRef,
  ManagerIssueDiscussionRow,
  ManagerIssueEvent,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import type { ManagerPostId } from '../../../../../../packages/protocol/src/manager-posts.mts'
import { useT } from '../../../ui/i18n'
import { useTheme } from '../../../ui/theme'
import { Markdown } from '../IssueMarkdown'
import { errorText, type IssueV2Commands } from './data'
import type { IssueTalkEntry } from './discussion'
import { actorText, shortAgo } from './labels'

type Linked = Extract<ManagerIssueEvent, { kind: 'item_discussed' | 'item_resolved' }>

export interface DiscussionLinks {
  onOpenItem(id: string): void
  onOpenOriginal?(ref: ManagerChatMessageRef): void
}

/** “经理归纳”小标：次要色描边 */
export function DistilledTag() {
  const t = useT()
  const { c, radius } = useTheme()
  return (
    <Text
      accessibilityHint={t('mgr.x.distilled.tip')}
      style={[styles.tag, { color: c.ink2, borderColor: c.line2, borderRadius: radius.s }]}
    >
      {t('mgr.x.distilled')}
    </Text>
  )
}

/** “原文 ↗”：一条消息一个链接，多条时逐条写编号 */
export function OriginalLinks({
  messages,
  onOpen,
}: {
  messages: ManagerChatMessageRef[]
  onOpen?: ((ref: ManagerChatMessageRef) => void) | undefined
}) {
  const t = useT()
  const { c, font } = useTheme()
  if (!onOpen || !messages.length) return null
  return (
    <View style={styles.links}>
      {messages.map((ref) => (
        <Pressable
          key={ref.id}
          accessibilityRole="link"
          hitSlop={8}
          testID={`iv2-original:${ref.id}`}
          onPress={() => onOpen(ref)}
        >
          <Text style={{ color: c.accent, fontSize: font.size.meta }}>
            {messages.length > 1 ? t('mgr.x.original.one', { id: ref.id }) : t('mgr.x.original')}
          </Text>
        </Pressable>
      ))}
    </View>
  )
}

/** 归纳发言：“你 · 经理归纳”，下面引号里是经理写的话（两行截断、点开看全），再下面“原文 ↗” */
export function WordsRow({
  event,
  now,
  onOpenOriginal,
}: {
  event: Extract<ManagerIssueEvent, { kind: 'user_words' }>
  now: number
  onOpenOriginal?: ((ref: ManagerChatMessageRef) => void) | undefined
}) {
  const t = useT()
  const { c, font } = useTheme()
  const [full, setFull] = useState(false)
  return (
    <View style={styles.words} testID={`iv2-event:${event.seq}`}>
      <View style={styles.wordsHead}>
        <Text style={{ color: c.ink, fontSize: font.size.meta, fontWeight: '600' }}>
          {t('mgr.x.who.user')}
        </Text>
        <DistilledTag />
        <View style={styles.grow} />
        <Text style={{ color: c.ink3, fontSize: font.size.small }}>
          {shortAgo(event.at, now, t)}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: full }}
        onPress={() => setFull(!full)}
      >
        <Text
          numberOfLines={full ? undefined : 2}
          style={{ color: c.ink, fontSize: font.size.meta }}
        >
          {t('mgr.x.ev.words', { text: event.body.text })}
        </Text>
      </Pressable>
      <OriginalLinks messages={event.body.messages} onOpen={onOpenOriginal} />
    </View>
  )
}

/** 展开的讨论：左侧一条细竖线；讨论还没读过就先读（managers.issue.discussion） */
export function DiscussionPanel({
  objectId,
  events,
  discussion,
  commands,
  links,
  now,
}: {
  objectId: ManagerPostId
  /** 进来的那几条（折叠行或单行的 item_discussed，已作答行的 item_resolved） */
  events: readonly Linked[]
  discussion: ManagerIssueDiscussionRow[] | undefined
  commands: IssueV2Commands
  links: DiscussionLinks
  now: number
}) {
  const t = useT()
  const { c, font } = useTheme()
  const [error, setError] = useState('')
  const [earlierOpen, setEarlierOpen] = useState(false)
  useEffect(() => {
    if (discussion) return
    setError('')
    void commands.discussion(objectId).catch((cause) => setError(errorText(cause)))
  }, [discussion, commands, objectId])
  let body: ReactNode
  if (error)
    body = (
      <Text style={{ color: c.err, fontSize: font.size.meta }}>
        {t('mgr.x.disc.failed', { reason: error })}
      </Text>
    )
  else if (!discussion)
    body = <Text style={{ color: c.ink3, fontSize: font.size.meta }}>{t('manager.loading')}</Text>
  else if (!discussion.length)
    body = <Text style={{ color: c.ink3, fontSize: font.size.meta }}>{t('mgr.x.disc.empty')}</Text>
  else {
    const { earlier, entries } = expandManagerIssueDiscussion(discussion, events)
    body = (
      <>
        {earlier.length ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: earlierOpen }}
            hitSlop={6}
            testID={`iv2-disc-earlier:${objectId}`}
            onPress={() => setEarlierOpen(!earlierOpen)}
          >
            <Text style={{ color: c.ink3, fontSize: font.size.meta }}>
              {t('mgr.x.disc.earlier', { n: earlier.length })} {earlierOpen ? '▾' : '▸'}
            </Text>
          </Pressable>
        ) : null}
        {earlierOpen
          ? earlier.map((entry) => (
              <EntryRow
                key={`${entry.entryId}:${entry.role}`}
                entry={entry}
                highlighted={false}
                now={now}
                links={links}
              />
            ))
          : null}
        {entries.map(({ entry, highlighted }) => (
          <EntryRow
            key={`${entry.entryId}:${entry.role}`}
            entry={entry}
            highlighted={highlighted}
            now={now}
            links={links}
          />
        ))}
      </>
    )
  }
  return (
    <View style={[styles.panel, { borderLeftColor: c.line3 }]} testID={`iv2-disc:${objectId}`}>
      {body}
      <Pressable
        accessibilityRole="link"
        hitSlop={6}
        testID={`iv2-disc-open:${objectId}`}
        onPress={() => links.onOpenItem(objectId)}
        style={styles.open}
      >
        <Text style={{ color: c.accent, fontSize: font.size.meta }}>
          {t('mgr.x.disc.openCard')}
        </Text>
      </Pressable>
    </View>
  )
}

function EntryRow({
  entry,
  highlighted,
  now,
  links,
}: {
  entry: ManagerIssueDiscussionRow
  highlighted: boolean
  now: number
  links: DiscussionLinks
}) {
  const t = useT()
  const { c, font, radius } = useTheme()
  return (
    <View
      style={[
        styles.entry,
        { borderRadius: radius.s, backgroundColor: highlighted ? `${c.accent}1a` : 'transparent' },
      ]}
    >
      <View style={styles.entryHead}>
        <Text style={{ color: c.ink, fontSize: font.size.meta, fontWeight: '600' }}>
          {actorText(entry.actor, t)}
        </Text>
        {entry.role === 'distilled' ? <DistilledTag /> : null}
        <View style={styles.grow} />
        <Text style={{ color: c.ink3, fontSize: font.size.small }}>
          {shortAgo(entry.at, now, t)}
        </Text>
      </View>
      {entry.role === 'distilled' ? (
        <Text style={{ color: highlighted ? c.ink : c.ink2, fontSize: font.size.meta }}>
          {t('mgr.x.ev.words', { text: entry.text })}
        </Text>
      ) : (
        <View style={styles.markdown}>
          <Markdown text={entry.text} />
        </View>
      )}
      {entry.role === 'distilled' ? (
        <OriginalLinks messages={entry.messages} onOpen={links.onOpenOriginal} />
      ) : null}
    </View>
  )
}

/** 时间线与讨论区里的单条评论/问答：完整正文按 Markdown 渲染，不截断、不裁切。 */
export function TalkEntryRow({ entry, now }: { entry: IssueTalkEntry; now: number }) {
  const t = useT()
  const { c, font, radius } = useTheme()
  const note =
    entry.via && 'related' in entry.via
      ? t('mgr.x.ev.fromRelated', { id: entry.via.related })
      : entry.via && 'mergedFrom' in entry.via
        ? t('mgr.x.ev.fromMerged', { id: entry.via.mergedFrom })
        : null
  const accent = entry.actor.kind === 'manager' || entry.actor.kind === 'question'
  return (
    <View
      testID={entry.seq !== undefined ? `iv2-event:${entry.seq}` : `iv2-talk:${entry.id}`}
      style={[
        styles.talk,
        {
          borderLeftColor: accent ? c.accent : c.line3,
          backgroundColor: c.sunken,
          borderRadius: radius.s,
        },
      ]}
    >
      <View style={styles.entryHead}>
        <Text style={{ color: c.ink, fontSize: font.size.meta, fontWeight: '600' }}>
          {actorText(entry.actor, t)}
        </Text>
        {entry.role === 'question' || entry.role === 'answer' ? (
          <Text style={{ color: c.ink3, fontSize: font.size.small }}>
            {t(entry.role === 'question' ? 'issue.timeline.question' : 'issue.timeline.answer')}
          </Text>
        ) : null}
        {note ? <Text style={{ color: c.ink3, fontSize: font.size.small }}>· {note}</Text> : null}
        <View style={styles.grow} />
        <Text style={{ color: c.ink3, fontSize: font.size.small }}>
          {shortAgo(entry.at, now, t)}
        </Text>
      </View>
      <View style={styles.markdown}>
        <Markdown text={entry.text} />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  tag: { paddingHorizontal: 5, borderWidth: 1, fontSize: 11, overflow: 'hidden' },
  links: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 10 },
  words: { gap: 4 },
  wordsHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  grow: { flex: 1 },
  panel: { gap: 6, marginLeft: 6, paddingLeft: 10, borderLeftWidth: 1 },
  entry: { gap: 4, paddingHorizontal: 6, paddingVertical: 6 },
  entryHead: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  talk: { borderLeftWidth: 3, paddingHorizontal: 10, paddingVertical: 8, gap: 4 },
  markdown: { minWidth: 0 },
  open: { alignSelf: 'flex-start', minHeight: 32, justifyContent: 'center' },
})
