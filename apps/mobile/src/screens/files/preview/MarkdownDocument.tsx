// 文件页按文档看 Markdown：切段（markdown-document.ts）后放进列表，只挂看得见的几段。
// 排版用回答正文的样式（markdownStyleOf），表格和代码块在原生组件里各自横着滑，长行不撑宽页面。
// 链接和图片按这份文件所在的目录解析（桌面的 documentTarget）：图片只读文件树根以内的，
// 经 files.preview 读取并守像素预算；文件链接交给文件页打开，网页交给系统浏览器。
import { previewKind } from '@litch/core'
import { useIsFocused } from '@react-navigation/native'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { FlatList, Linking, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { documentTarget } from '../../../../../../packages/ui/src/files/preview/paths.ts'
import { PreviewResources } from '../../../../../../packages/ui/src/files/preview/resources'
import { markdownStyleOf } from '../../../detail/markdownStyle'
import { ImageCard } from '../../../detail/media/MediaMarkdown'
import type { ImageSegment } from '../../../detail/media/segments'
import { MermaidCard } from '../../../detail/mermaid/MermaidCard'
import { type MermaidShown, MermaidViewer } from '../../../detail/mermaid/MermaidViewer'
import { useChannel } from '../../../shell/services'
import { useTheme } from '../../../ui/theme'
import { WebLinkMarkdown } from '../../../ui/WebLinkMenu'
import { type DocumentBlock, documentBlocks } from './markdown-document'

/** 一份文档里的图累计最多解码多少像素（约 64 MiB RGBA） */
const DOCUMENT_PIXELS = 16_000_000

export function MarkdownDocument({
  text,
  deviceId,
  root,
  path,
  onOpen,
}: {
  text: string
  deviceId: string
  /** 文件树的根：图片只读它以内的 */
  root: string
  path: string
  /** 点了指向别的文件（或本文件某一行）的链接 */
  onOpen(path: string, line?: number, fragment?: string): void
}) {
  const theme = useTheme()
  const channel = useChannel()
  const focused = useIsFocused()
  const insets = useSafeAreaInsets()
  const blocks = useMemo(() => documentBlocks(text), [text])
  const [shown, setShown] = useState<MermaidShown | null>(null)
  // 切文件、内容变了或失焦就撤销整份图片资源，未完成的读取一并取消。
  const [resources, setResources] = useState<PreviewResources | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: 内容变化时也换一份新的资源预算
  useEffect(() => {
    if (!focused) return
    const next = new PreviewResources(
      (scope, format, signal) => channel.command('files.preview', { ...scope, format }, { signal }),
      DOCUMENT_PIXELS,
    )
    setResources(next)
    return () => {
      next.dispose()
      setResources(null)
    }
  }, [channel, focused, deviceId, root, path, text])

  const openLink = useCallback(
    (href: string) => {
      const target = documentTarget(root, path, href, true)
      if (target.kind === 'external') void Linking.openURL(target.href)
      // 手机还不定位标题：本文件内的锚点不跳
      else if (target.kind === 'local' && (target.path !== path || target.line))
        onOpen(target.path, target.line, target.fragment)
    },
    [root, path, onOpen],
  )

  const image = useCallback(
    (segment: ImageSegment, at: number) => {
      const target = documentTarget(root, path, segment.href)
      const kind = target.kind === 'local' ? previewKind(target.path) : null
      const loads = kind === 'image' || kind === 'svg'
      return resources ? (
        <ImageCard
          key={`${segment.href}:${at}`}
          image={segment}
          resources={resources}
          scope={loads && target.kind === 'local' ? { deviceId, root, path: target.path } : null}
          format={kind === 'svg' ? 'svg' : 'image'}
          note={
            target.kind === 'blocked' && target.outside
              ? 'preview.imageOutside'
              : target.kind === 'external'
                ? 'preview.blocked'
                : 'preview.invalid'
          }
          onOpen={() => openLink(segment.href)}
        />
      ) : null
    },
    [root, path, deviceId, resources, openLink],
  )

  const renderItem = useCallback(
    ({ item }: { item: DocumentBlock }) =>
      item.kind === 'mermaid' ? (
        <View style={{ paddingHorizontal: 16, marginBottom: 12 }}>
          <MermaidCard source={item.source} onOpen={(source, svg) => setShown({ source, svg })} />
        </View>
      ) : (
        <View style={{ paddingHorizontal: 16, marginBottom: 8 }}>
          <WebLinkMarkdown
            markdown={item.text}
            flavor="github"
            markdownStyle={markdownStyleOf(theme)}
            onLinkPress={({ url }) => openLink(url)}
          />
          {item.images.map(image)}
        </View>
      ),
    [theme, openLink, image],
  )

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        data={blocks}
        keyExtractor={(block) => block.key}
        renderItem={renderItem}
        initialNumToRender={6}
        windowSize={7}
        contentContainerStyle={{ paddingTop: 12, paddingBottom: insets.bottom + 16 }}
        testID="files:markdown"
      />
      {shown ? <MermaidViewer shown={shown} onClose={() => setShown(null)} /> : null}
    </View>
  )
}
