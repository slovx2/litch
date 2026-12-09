import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'
import { WebView } from 'react-native-webview'
import type { HtmlPart } from '../../../../../packages/ui/src/transcript/markdown-html'
import { MATH_HTML } from '../../web/math-html.generated'
import { mathFlow } from './math-flow'

const origin = 'https://math.litch.invalid/'
const source = { html: MATH_HTML, baseUrl: origin }

interface Props {
  parts: HtmlPart[]
  fallback: ReactNode
  color: string
  accent: string
  mark: string
  monoBackground: string
  size: number
  lineHeight: number
  align?: string
  bold: boolean
  onOpen(url: string): void
  onMenu(url: string): void
}

/** 只有含有效公式的行内流进入离线排版；图片、详情和其它块仍由原来的组件处理。 */
export function MathFlow({
  parts,
  fallback,
  color,
  accent,
  mark,
  monoBackground,
  size,
  lineHeight,
  align,
  bold,
  onOpen,
  onMenu,
}: Props) {
  const flow = useMemo(() => mathFlow(parts), [parts])
  const { fontScale } = useWindowDimensions()
  const web = useRef<WebView>(null)
  const revision = useRef(0)
  const [ready, setReady] = useState(false)
  const [layout, setLayout] = useState<{ height: number; overflow: boolean } | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!ready || !flow) return
    const json = JSON.stringify([
      ++revision.current,
      flow.html,
      {
        color,
        '--accent': accent,
        '--mark': mark,
        '--mono': monoBackground,
        'font-size': `${size * fontScale}px`,
        'line-height': `${lineHeight * fontScale}px`,
        'text-align': align ?? 'start',
        'font-weight': bold ? '600' : '400',
      },
    ])
    web.current?.injectJavaScript(`window.litchMath(...${json});true;`)
  }, [accent, align, bold, color, flow, fontScale, lineHeight, mark, monoBackground, ready, size])
  if (!flow || failed) return fallback
  const fail = () => setFailed(true)
  return (
    <View style={{ minWidth: 0 }}>
      {!layout && fallback}
      <View style={{ height: layout?.height ?? 1 }}>
        <WebView
          ref={web}
          source={source}
          originWhitelist={['*']}
          onShouldStartLoadWithRequest={({ url }) => [origin, 'about:blank'].includes(url)}
          javaScriptCanOpenWindowsAutomatically={false}
          allowFileAccess={false}
          allowFileAccessFromFileURLs={false}
          allowUniversalAccessFromFileURLs={false}
          mixedContentMode="never"
          thirdPartyCookiesEnabled={false}
          domStorageEnabled={false}
          incognito
          textZoom={100}
          setBuiltInZoomControls={false}
          overScrollMode="never"
          nestedScrollEnabled={layout?.overflow ?? false}
          onError={fail}
          onRenderProcessGone={fail}
          onContentProcessDidTerminate={fail}
          onMessage={({ nativeEvent }) => {
            try {
              const message = JSON.parse(nativeEvent.data)
              if (message.ready === true) setReady(true)
              if (message.revision !== revision.current) return
              if (
                Number.isInteger(message.height) &&
                message.height > 0 &&
                message.height <= 100_000
              ) {
                const height = Number(message.height)
                const overflow = message.overflow === true
                setLayout((previous) =>
                  previous?.height === height && previous.overflow === overflow
                    ? previous
                    : { height, overflow },
                )
              }
              const url = Number.isInteger(message.link) ? flow.links[message.link] : undefined
              if (url) (message.menu === true ? onMenu : onOpen)(url)
            } catch {
              // 忽略非页面消息。
            }
          }}
          testID="markdown:math"
          style={styles.web}
        />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  web: { ...StyleSheet.absoluteFill, flex: 0, backgroundColor: 'transparent' },
})
