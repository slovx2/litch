// biome-ignore-all lint/suspicious/noArrayIndexKey: Markdown 顶层块按正文中的位置标识。
import {
  type DeviceView,
  decodeBase64,
  type FilePreview,
  keys,
  transcriptImageTarget,
} from '@litch/core'
import { useIsFocused } from '@react-navigation/native'
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  AppState,
  Image,
  Linking,
  Modal,
  Pressable,
  Text,
  useWindowDimensions,
  View,
} from 'react-native'
import type { EnrichedMarkdownTextProps } from 'react-native-enriched-markdown'
import { imageInfo } from '../../../../../packages/core/src/image-info.mts'
import type { PreviewScope } from '../../../../../packages/ui/src/files/preview/contract'
import type { PreviewResources } from '../../../../../packages/ui/src/files/preview/resources'
import type { MessageKey } from '../../../../../packages/ui/src/i18n/index.ts'
import type { HtmlAttrs } from '../../../../../packages/ui/src/transcript/markdown-html'
import { useChannel, useKey } from '../../shell/services'
import { useT } from '../../ui/i18n'
import { Icon } from '../../ui/kit/Icon'
import { useTheme } from '../../ui/theme'
import { WebLinkMarkdown as NativeMarkdown } from '../../ui/WebLinkMenu'
import { TranscriptContext, useTranscript } from '../context'
import { HtmlMarkdown } from './HtmlMarkdown'
import { richMarkdown } from './html-parts'
import { ImageSurface } from './ImageSurface'
import { MessageImages } from './message-images'
import { type ImageSegment, mediaBlocks } from './segments'

const SharedImages = createContext<MessageImages | null | undefined>(undefined)

/** Mermaid 会把一条回答拆成多段；整条只分配一份预算和一个临时解码器。 */
export function MessageMedia({
  message,
  children,
}: {
  message: string | null
  children: ReactNode
}) {
  const channel = useChannel()
  const context = useContext(TranscriptContext)
  const connection = useKey<DeviceView>(keys.device(context?.deviceId ?? ''))?.connection
  const focused = useIsFocused()
  const [resources, setResources] = useState<MessageImages | null>(null)
  const deviceId = context?.deviceId
  // biome-ignore lint/correctness/useExhaustiveDependencies: 列表复用、会话身份或连接变化时撤销旧图片与读取。
  useLayoutEffect(() => {
    if (!message || !deviceId || !focused || !hasMedia(message)) return
    const next = new MessageImages((source, signal) =>
      channel.command('media.image', { deviceId, source }, { signal }),
    )
    next.setPaused(AppState.currentState === 'background')
    const change = AppState.addEventListener('change', (state) =>
      next.setPaused(state !== 'active'),
    )
    setResources(next)
    return () => {
      change.remove()
      next.dispose()
      setResources(null)
    }
  }, [channel, deviceId, context?.sessionId, message, connection, focused])
  return (
    <SharedImages.Provider value={resources}>
      {children}
      {resources ? <ThumbnailDecoder resources={resources} /> : null}
    </SharedImages.Provider>
  )
}

type MarkdownProps = EnrichedMarkdownTextProps & { streaming?: boolean }

const hasMedia = (text: string) => text.includes('![') || /<img\b/i.test(text)

export function EnrichedMarkdownText(props: MarkdownProps) {
  const shared = useContext(SharedImages)
  const { markdown, streaming } = props
  if (shared !== undefined || streaming || !hasMedia(markdown)) {
    return <MarkdownParts {...props} />
  }
  return (
    <MessageMedia message={markdown}>
      <MarkdownParts {...props} />
    </MessageMedia>
  )
}

function MarkdownParts({ markdown, streaming, ...props }: MarkdownProps) {
  const resources = useContext(SharedImages)
  const rich = useMemo(() => richMarkdown(markdown, streaming), [markdown, streaming])
  const blocks = useMemo(
    () => (!rich && markdown.includes('![') ? mediaBlocks(markdown) : []),
    [markdown, rich],
  )
  const renderBlocks = (source: string, blocks: ReturnType<typeof mediaBlocks>, layout = false) => {
    if (!blocks.some((block) => block.images.length))
      return (
        <NativeMarkdown
          {...props}
          md4cFlags={{ ...props.md4cFlags, latexMath: false }}
          markdown={source}
          onLayout={layout ? props.onLayout : undefined}
          containerStyle={layout ? props.containerStyle : undefined}
        />
      )
    return (
      <View onLayout={layout ? props.onLayout : undefined}>
        {blocks.map((block, index) => (
          <View key={index} style={{ marginBottom: block.text.trim() ? 8 : 0 }}>
            <NativeMarkdown
              {...props}
              md4cFlags={{ ...props.md4cFlags, latexMath: false }}
              containerStyle={undefined}
              onLayout={undefined}
              markdown={block.text}
            />
            {resources
              ? block.images.map((image, at) => (
                  <MediaImage key={`${image.href}:${at}`} image={image} resources={resources} />
                ))
              : null}
          </View>
        ))}
      </View>
    )
  }
  return rich ? (
    <HtmlMarkdown
      {...props}
      parts={rich}
      markdown={(source) => renderBlocks(source, source.includes('![') ? mediaBlocks(source) : [])}
      image={(attrs) => (
        <HtmlImage
          attrs={attrs}
          resources={resources ?? null}
          onOpen={(url) => props.onLinkPress?.({ url })}
        />
      )}
    />
  ) : (
    renderBlocks(markdown, blocks, true)
  )
}

function ThumbnailDecoder({ resources }: { resources: MessageImages }) {
  const job = useSyncExternalStore(resources.subscribe, resources.current)
  useEffect(() => {
    if (!job) return
    const timer = setTimeout(() => resources.complete(job, null), 25_000)
    return () => clearTimeout(timer)
  }, [resources, job])
  if (!job) return null
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', opacity: 0, width: 64, height: 64 }}
    >
      <ImageSurface
        key={job.path}
        thumbnail
        data={job.data}
        claimPixels={(w, h) => resources.authorize(job, w, h)}
        onRaster={(uri, ratio) => resources.complete(job, { uri, ratio })}
        onEmpty={() => resources.complete(job, 'empty')}
        onFail={() => resources.complete(job, null)}
      />
    </View>
  )
}

function HtmlImage({
  attrs,
  resources,
  onOpen,
}: {
  attrs: HtmlAttrs
  resources: MessageImages | null
  onOpen(url: string): void
}) {
  const [requested, request] = useState<{ src: string; resources: MessageImages } | null>(null)
  const { c } = useTheme()
  const t = useT()
  const { src, alt = '' } = attrs
  if (!src) return alt ? <Text style={{ color: c.ink }}>{alt}</Text> : null
  const image = { href: src, alt }
  const external = /^https?:\/\//i.test(src)
  if (resources && (!external || (requested?.src === src && requested.resources === resources)))
    return <MediaImage image={image} resources={resources} html={attrs} />
  return (
    <Text
      accessibilityRole={external && resources ? 'button' : 'link'}
      style={{ color: c.accent, textDecorationLine: 'underline', marginVertical: 4 }}
      onPress={() => (external && resources ? request({ src, resources }) : onOpen(src))}
    >
      {external && resources ? t('media.loadExternal', { name: alt || src }) : alt || src}
    </Text>
  )
}

function MediaImage({
  image,
  resources,
  html,
}: {
  image: ImageSegment
  resources: MessageImages
  html?: HtmlAttrs
}) {
  const context = useTranscript()
  const target = transcriptImageTarget(image.href, context.scope)
  const path =
    target.kind === 'file' ? target.path : target.kind === 'external' ? target.href : null
  return (
    <ImageCard
      image={image}
      html={html}
      resources={resources}
      scope={path ? { deviceId: context.deviceId, root: '', path } : null}
      format="image"
      onOpen={() => {
        if (/^https?:\/\//i.test(image.href)) void Linking.openURL(image.href)
        else context.openLink(image.href)
      }}
    />
  )
}

/**
 * Markdown 里的一张图：靠近屏幕才读，解码前核对结构和像素预算，点了看大图；读不了时写原因，点了交给 onOpen。
 * scope 是 null 时不读，写 note（默认“无效”）。回答和文件页的文档共用
 */
type CardProps = {
  image: ImageSegment
  resources: PreviewResources | MessageImages
  scope: PreviewScope | null
  format: 'image' | 'svg'
  note?: MessageKey
  html?: HtmlAttrs
  onOpen(): void
}

export function ImageCard(props: CardProps) {
  return <Card key={props.scope?.path ?? props.image.href} {...props} />
}

const noopSubscribe = () => () => {}

function Card({
  image,
  resources,
  scope,
  format,
  note = 'preview.invalid',
  html,
  onOpen,
}: CardProps) {
  const path = scope?.path ?? null
  const deviceId = scope?.deviceId
  const root = scope?.root
  const t = useT()
  const { c, font, radius: r } = useTheme()
  const { height: screenHeight } = useWindowDimensions()
  const host = useRef<View>(null)
  const [visible, setVisible] = useState(false)
  const [file, setData] = useState<Extract<FilePreview, { kind: 'ready' }> | null>(null)
  const [fileUri, setUri] = useState('')
  const [fileRatio, setRatio] = useState(1.5)
  const [error, setFailure] = useState<'failed' | 'tooLarge' | 'invalid' | null>(null)
  const message = resources instanceof MessageImages ? resources : null
  const state = useSyncExternalStore(message?.subscribe ?? noopSubscribe, () =>
    path ? message?.state(path) : undefined,
  )
  const preview = typeof state === 'object' ? state : null
  const data = preview?.data ?? file
  const ratio = preview?.ratio ?? fileRatio
  const uri = preview?.uri ?? fileUri
  const failure =
    error ?? (typeof state === 'string' && state !== 'manual' && state !== 'loading' ? state : null)
  const [ready, setReady] = useState(false)
  const [full, setFull] = useState(false)
  useEffect(() => {
    if (visible) return
    // FlashList 预挂载的单元格不立刻下载；只有靠近屏幕时才读图片。
    const check = () =>
      host.current?.measureInWindow((_x, y, width, height) => {
        if (width > 0 && height > 0 && y + height >= -200 && y <= screenHeight + 200)
          setVisible(true)
      })
    check()
    const timer = setInterval(check, 400)
    return () => clearInterval(timer)
  }, [visible, screenHeight])
  useEffect(() => {
    if (!visible || !path || deviceId === undefined || root === undefined) return
    let live = true
    setData(null)
    setUri('')
    setReady(false)
    setFull(false)
    setFailure(null)
    if (resources instanceof MessageImages) {
      resources.load(path)
      return
    }
    resources.load({ deviceId, root, path }, format, true).then(
      (result) => {
        if (!live) return
        if (result.kind !== 'ready') {
          setFailure(result.kind === 'tooLarge' ? 'tooLarge' : 'failed')
          return
        }
        if (result.format === 'svg') {
          // 离线 WebView 先验证 SVG，并在解码前申请消息累计像素预算。
          setData(result)
          return
        }
        try {
          const bytes = decodeBase64(result.dataBase64)
          const info = bytes.length === result.bytes ? imageInfo(bytes) : null
          if (!info) {
            setFailure('invalid')
            return
          }
          if (!resources.claimPixels(path, info.width * info.height)) {
            setFailure('tooLarge')
            return
          }
          setRatio(info.width / info.height)
          setData(result)
          setUri(`data:${info.mime};base64,${result.dataBase64}`)
        } catch {
          setFailure('invalid')
        }
      },
      () => {
        if (live) setFailure('failed')
      },
    )
    return () => {
      live = false
    }
  }, [visible, path, resources, deviceId, root, format])
  useEffect(() => {
    if (!uri || ready || failure) return
    const timer = setTimeout(() => setFailure('invalid'), 20_000)
    return () => clearTimeout(timer)
  }, [uri, ready, failure])
  const fail = () => {
    setFailure((previous) => previous ?? 'invalid')
    setData(null)
    setUri('')
    setFull(false)
  }
  const status = () => {
    if (!path) return t(note)
    if (!failure) return t('files.view.loading')
    if (failure === 'empty') return t('mobilePreview.imageEmpty')
    if (failure === 'tooLarge')
      return t(message ? 'mobilePreview.imageSize' : 'preview.imageTooLarge')
    if (failure === 'svgInvalid') return t('mobilePreview.svgInvalid')
    if (failure === 'failed') return t('mobilePreview.failed')
    return t(message ? 'mobilePreview.imageInvalid' : 'preview.imageInvalid')
  }
  return (
    <View ref={host} collapsable={false} style={{ marginVertical: 6 }} testID="media:card">
      {state === 'manual' && path && message ? (
        <Pressable
          testID={`media:manual:${image.alt}`}
          accessibilityRole="button"
          onPress={() => message.load(path, true)}
          style={{ borderWidth: 1, borderColor: c.line1, borderRadius: r.m, padding: 12, gap: 6 }}
        >
          <Text style={{ color: c.ink2, fontSize: font.size.meta }}>
            {t('mobilePreview.autoLimit')}
          </Text>
          <Text style={{ color: c.accent }}>{t('mobilePreview.loadImage')}</Text>
        </Pressable>
      ) : data && !failure ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('media.enlarge', { name: image.alt || image.href })}
          testID={ready ? `media:thumbnail:${image.alt}` : 'media:thumbnail-loading'}
          onPress={() => ready && setFull(true)}
          style={{
            width: html?.width ? Math.min(640, html.width) : undefined,
            height: Math.min(240, html?.height ?? (html?.width ?? 300) / ratio),
            maxWidth: '100%',
            // Android 倒置列表里父级 overflow:hidden 会把已解码的 Image 整张裁掉。
            justifyContent: 'center',
          }}
        >
          {!ready ? (
            <Text style={{ position: 'absolute', alignSelf: 'center', color: c.ink2 }}>
              {t('files.view.loading')}
            </Text>
          ) : null}
          {!(resources instanceof MessageImages) && data.format === 'svg' && !uri ? (
            <View pointerEvents="none" style={{ flex: 1 }}>
              <ImageSurface
                data={data}
                thumbnail
                onRaster={setUri}
                onFail={fail}
                claimPixels={(width, height) => {
                  const allowed = resources.claimPixels(path ?? image.href, width * height)
                  if (!allowed) setFailure('tooLarge')
                  else setRatio(width / height)
                  return allowed
                }}
              />
            </View>
          ) : (
            <Image
              source={{ uri }}
              resizeMode="contain"
              onLoad={() => setReady(true)}
              onError={fail}
              style={{ width: '100%', height: '100%', borderRadius: r.m }}
            />
          )}
        </Pressable>
      ) : (
        <Pressable
          testID={failure || !path ? `media:failure:${image.alt}` : 'media:thumbnail-loading'}
          onPress={onOpen}
          accessibilityRole="link"
          style={{
            borderWidth: 1,
            borderColor: c.line1,
            borderRadius: r.m,
            padding: 8,
            minHeight:
              message && path && !failure
                ? Math.min(200, html?.height ?? (html?.width ?? 300) / 1.5)
                : undefined,
            justifyContent: 'center',
          }}
        >
          <Text style={{ color: c.ink2, fontSize: font.size.meta }}>
            {image.alt || image.href} · {status()}
          </Text>
        </Pressable>
      )}
      {full && data ? (
        <Modal visible animationType="fade" onRequestClose={() => setFull(false)}>
          <View style={{ flex: 1, backgroundColor: c.panel, paddingTop: 40 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('viewer.close')}
              testID="media:close"
              onPress={() => setFull(false)}
              style={{ padding: 12, alignSelf: 'flex-end' }}
            >
              <Icon name="close" size={20} color={c.ink} />
            </Pressable>
            <ImageSurface data={data} onFail={fail} onClose={() => setFull(false)} />
          </View>
        </Modal>
      ) : null}
    </View>
  )
}
