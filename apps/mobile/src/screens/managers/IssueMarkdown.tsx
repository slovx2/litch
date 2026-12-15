import { type ManagerView, managerRequestStatus } from '@litch/core'
// 议题正文：沿用对话 Markdown，#D-n 等编号点按跳转、长按看标题与状态。
import { useContext, useMemo, useState } from 'react'
import { Alert, Linking, StyleSheet, View } from 'react-native'
import { isWebUrl, linkify } from '../../detail/links'
import { EnrichedMarkdownText } from '../../detail/media/MediaMarkdown'
import { MermaidCard } from '../../detail/mermaid/MermaidCard'
import { type MermaidShown, MermaidViewer } from '../../detail/mermaid/MermaidViewer'
import { splitMermaid } from '../../detail/mermaid/segments'
import { outsideHtml } from '../../detail/protect-html'
import { useT } from '../../ui/i18n'
import { useTheme } from '../../ui/theme'
import { IssueContext } from './IssueRelations'
import { issueMarkdownStyle, situationMarkdownStyle } from './presentation'
import { issueLinks } from './relations'
import { useBoardFile } from './use-board-reference'

/** situation：概览现状用的排版（小标题更醒目、行距更宽） */
export function Markdown({
  text,
  situation,
  manager,
}: {
  text: string
  situation?: boolean
  /** 独立议题页与讨论抽屉不一定在 IssueContext 内。 */
  manager?: ManagerView
}) {
  const theme = useTheme()
  const t = useT()
  const context = useContext(IssueContext)
  const openFile = useBoardFile(manager ?? context?.manager)
  const segments = useMemo(() => splitMermaid(text), [text])
  const [shown, setShown] = useState<MermaidShown | null>(null)
  const ids = new Set([
    ...(context?.board.posts ?? []).map((p) => p.id),
    ...(context?.board.items ?? []).map((i) => i.id),
  ])
  const prose = (text: string, key: number) => (
    <EnrichedMarkdownText
      key={key}
      markdown={outsideHtml(text, (plain) =>
        linkify(issueLinks(plain, ids, context?.features.paging), null),
      )}
      flavor="github"
      markdownStyle={situation ? situationMarkdownStyle(theme) : issueMarkdownStyle(theme)}
      onLinkLongPress={({ url }) => {
        if (!url.startsWith('litch-issue:')) return
        const id = url.slice('litch-issue:'.length)
        const item = context?.board.items.find((i) => i.id === id)
        const post = context?.board.posts?.find((p) => p.id === id)
        const decision = context?.board.decisions.find((d) => d.id === id)
        const request = context?.board.requests?.find((r) => r.id === id)
        const status = item
          ? t(`manager.status.${item.status}`)
          : request
            ? t(`manager.request.${managerRequestStatus(request)}`)
            : decision
              ? t(
                  decision.status === 'open'
                    ? 'manager.open'
                    : decision.status === 'answered'
                      ? 'manager.answered'
                      : 'manager.closed',
                )
              : post?.kind === 'report'
                ? t(post.unread ? 'manager.reportUnread' : 'manager.reportRead')
                : ''
        Alert.alert(`${id} · ${post?.title ?? item?.title ?? ''}`, status)
      }}
      onLinkPress={({ url }) => {
        if (url.startsWith('litch-issue:')) context?.open(url.slice('litch-issue:'.length))
        else if (isWebUrl(url)) void Linking.openURL(url)
        else {
          // 只解析原始链接地址；不接受正文提供的 litch-file: 内部导航参数。
          try {
            openFile(url, 'markdown')
          } catch {
            Alert.alert(t('manager.linkUnavailable'))
          }
        }
      }}
    />
  )
  return (
    <View style={styles.root}>
      {segments.map((segment) =>
        segment.kind === 'md' ? (
          prose(segment.text, segment.at)
        ) : (
          <MermaidCard
            key={segment.at}
            source={segment.source}
            onOpen={(source, svg) => setShown({ source, svg })}
          />
        ),
      )}
      {shown ? <MermaidViewer shown={shown} onClose={() => setShown(null)} /> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  root: { minWidth: 0 },
})
