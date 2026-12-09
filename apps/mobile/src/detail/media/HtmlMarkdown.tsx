// biome-ignore-all lint/suspicious/noArrayIndexKey: 流式正文里的节点按位置追加。
import { type ReactNode, useState } from 'react'
import { Pressable, Text, type TextStyle, View } from 'react-native'
import type { EnrichedMarkdownTextProps } from 'react-native-enriched-markdown'
import {
  type HtmlAttrs,
  type HtmlElement,
  type HtmlPart,
  isHtmlBlock,
} from '../../../../../packages/ui/src/transcript/markdown-html'
import { isMath } from '../../../../../packages/ui/src/transcript/markdown-math'
import { useT } from '../../ui/i18n'
import { Caret } from '../../ui/kit/Icon'
import { useTheme } from '../../ui/theme'
import { useWebLinkMenu } from '../../ui/WebLinkMenu'
import { HtmlTable } from './HtmlTable'
import { MathFlow } from './MathFlow'

interface Renderers {
  props: Omit<EnrichedMarkdownTextProps, 'markdown'>
  image(attrs: HtmlAttrs): ReactNode
  markdown(source: string): ReactNode
  open(url: string): void
  menu(url: string): void
  styles: Record<string, TextStyle>
}

export function HtmlMarkdown({
  parts,
  image,
  markdown,
  ...props
}: Renderers['props'] & {
  parts: HtmlPart[]
  image: Renderers['image']
  markdown: Renderers['markdown']
}) {
  const links = useWebLinkMenu()
  const { c, font } = useTheme()
  const mono = { fontFamily: font.mono, backgroundColor: c.press }
  const render: Renderers = {
    props,
    image,
    markdown,
    open: (url) => props.onLinkPress?.({ url }),
    menu: (url) => {
      if (!links.open(url)) props.onLinkLongPress?.({ url })
    },
    styles: {
      b: { fontWeight: '700' },
      strong: { fontWeight: '700' },
      i: { fontStyle: 'italic' },
      em: { fontStyle: 'italic' },
      u: { textDecorationLine: 'underline' },
      ins: { textDecorationLine: 'underline' },
      s: { textDecorationLine: 'line-through' },
      del: { textDecorationLine: 'line-through' },
      code: mono,
      kbd: mono,
      mark: { backgroundColor: c.sel },
      small: { fontSize: 12 },
      a: { color: c.accent, textDecorationLine: 'underline' },
    },
  }
  return (
    <View onLayout={props.onLayout}>
      <Flow parts={parts} render={render} />
      {links.menu}
    </View>
  )
}

function inline(part: HtmlPart, key: number, render: Renderers, inLink = false): ReactNode {
  if (part.kind === 'text') return part.text.replace(/\s*\n\s*/g, ' ')
  if (part.kind === 'markdown') return part.token.raw
  if (part.tag === 'br') return '\n'
  if (part.tag === 'img') return part.attrs.alt
  const href = !inLink && part.tag === 'a' ? part.attrs.href : undefined
  return (
    <Text
      key={key}
      style={part.tag === 'a' && !href ? undefined : render.styles[part.tag]}
      accessibilityRole={href ? 'link' : undefined}
      accessibilityHint={href ? part.attrs.title : undefined}
      onPress={href ? () => render.open(href) : undefined}
      onLongPress={href ? () => render.menu(href) : undefined}
    >
      {part.children.map((child, i) => inline(child, i, render, inLink || part.tag === 'a'))}
    </Text>
  )
}

/** 连续的行内节点共用一个 Text，换行和表格内的文字仍由原生排版。 */
function Flow({
  parts,
  render,
  style,
}: {
  parts: HtmlPart[]
  render: Renderers
  style?: TextStyle
}) {
  const { c } = useTheme()
  const base = render.props.markdownStyle?.paragraph
  const children: ReactNode[] = []
  let run: HtmlPart[] = []
  let hasText = false
  const flush = () => {
    if (!hasText) {
      run = []
      return
    }
    const fallback = (
      <Text
        key={children.length}
        selectable={render.props.selectable}
        style={[
          {
            color: base?.color ?? c.ink,
            fontSize: base?.fontSize ?? 15,
            fontFamily: base?.fontFamily,
            lineHeight: base?.lineHeight ?? 22,
          },
          style,
        ]}
      >
        {run.map((part, index) => inline(part, index, render))}
      </Text>
    )
    if (!render.props.selectable && run.some(hasFormula)) {
      children.push(
        <MathFlow
          key={children.length}
          parts={run}
          fallback={fallback}
          color={String(style?.color ?? base?.color ?? c.ink)}
          accent={c.accent}
          mark={c.sel}
          monoBackground={c.press}
          size={style?.fontSize ?? base?.fontSize ?? 15}
          lineHeight={base?.lineHeight ?? 22}
          align={style?.textAlign}
          bold={style?.fontWeight === '600' || style?.fontWeight === '700'}
          onOpen={render.open}
          onMenu={render.menu}
        />,
      )
    } else children.push(fallback)
    run = []
    hasText = false
  }
  for (const part of parts) {
    if (
      (part.kind === 'markdown' && !isMath(part.token)) ||
      isHtmlBlock(part) ||
      (part.kind === 'element' && part.tag === 'img')
    ) {
      flush()
      children.push(<Block key={children.length} part={part} render={render} />)
    } else {
      run.push(part)
      hasText ||= part.kind !== 'text' || Boolean(part.text.trim())
    }
  }
  flush()
  return <>{children}</>
}

function hasFormula(part: HtmlPart): boolean {
  if (part.kind === 'markdown') return isMath(part.token)
  return part.kind === 'element' && part.children.some(hasFormula)
}

function Details({ part, render }: { part: HtmlElement; render: Renderers }) {
  const [open, setOpen] = useState(false)
  const t = useT()
  const { c } = useTheme()
  const summary = part.children.find((child) => child.kind === 'element' && child.tag === 'summary')
  return (
    <View style={{ marginVertical: 4 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        testID="markdown:details"
        style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32 }}
      >
        <Caret open={open} />
        <Flow
          parts={
            summary?.kind === 'element'
              ? summary.children
              : [{ kind: 'text', text: t('transcript.htmlDetails') }]
          }
          render={render}
          style={{ color: c.ink, fontWeight: '600', flexShrink: 1 }}
        />
      </Pressable>
      {open ? (
        <Flow parts={part.children.filter((child) => child !== summary)} render={render} />
      ) : null}
    </View>
  )
}

function Block({ part, render }: { part: HtmlPart; render: Renderers }) {
  const { c } = useTheme()
  if (part.kind === 'markdown') return render.markdown(part.token.raw)
  if (part.kind !== 'element') return null
  switch (part.tag) {
    case 'details':
      return <Details part={part} render={render} />
    case 'img':
      return render.image(part.attrs)
    case 'hr':
      return <View style={{ borderTopWidth: 1, borderColor: c.line2, marginVertical: 14 }} />
    case 'table':
      return (
        <HtmlTable
          table={part}
          render={(parts, cell) => (
            <Flow
              parts={parts}
              render={render}
              style={{
                fontSize: 14,
                fontWeight: cell.tag === 'th' ? '700' : undefined,
                textAlign: cell.attrs.align,
              }}
            />
          )}
        />
      )
    case 'ul':
    case 'ol':
      return part.children
        .filter((child): child is HtmlElement => child.kind === 'element' && child.tag === 'li')
        .map((child, at) => (
          <View key={at} style={{ flexDirection: 'row', gap: 8 }}>
            <Text style={{ color: c.ink2, lineHeight: 22 }}>
              {part.tag === 'ol' ? `${at + 1}.` : '•'}
            </Text>
            <View style={{ flex: 1 }}>
              <Flow parts={child.children} render={render} />
            </View>
          </View>
        ))
    default:
      return (
        <View
          style={
            part.tag === 'blockquote'
              ? { borderLeftWidth: 3, borderColor: c.line3, paddingLeft: 10, marginVertical: 4 }
              : { marginVertical: 3 }
          }
        >
          <Flow parts={part.children} render={render} />
        </View>
      )
  }
}
