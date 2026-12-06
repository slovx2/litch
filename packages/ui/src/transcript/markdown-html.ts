// 两端共用的 HTML 白名单。parse5 只生成数据树；不把模型的 HTML 交给浏览器或 WebView。
import type { Token } from 'marked'
import { type DefaultTreeAdapterTypes, parseFragment } from 'parse5'

const tags = [
  'br',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'del',
  'ins',
  'kbd',
  'mark',
  'small',
  'code',
  'details',
  'summary',
  'p',
  'div',
  'span',
  'blockquote',
  'hr',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'a',
  'img',
] as const
export type HtmlTag = (typeof tags)[number]
const allowed: ReadonlySet<string> = new Set(tags)
const blocked = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'form',
  'input',
  'textarea',
  'select',
  'button',
  'template',
  'noscript',
  'noembed',
  'noframes',
  'plaintext',
  'xmp',
  'svg',
  'math',
  'audio',
  'video',
  'canvas',
])
const blockTags: ReadonlySet<HtmlTag> = new Set([
  'details',
  'summary',
  'p',
  'div',
  'blockquote',
  'hr',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
])
export interface HtmlAttrs {
  href?: string
  title?: string
  src?: string
  alt?: string
  width?: number
  height?: number
  colSpan?: number
  rowSpan?: number
  align?: 'left' | 'center' | 'right'
}
export interface HtmlElement {
  kind: 'element'
  tag: HtmlTag
  attrs: HtmlAttrs
  children: HtmlPart[]
}
export type HtmlPart =
  | HtmlElement
  | { kind: 'text'; text: string }
  | { kind: 'markdown'; token: Token }

export const isHtmlBlock = (part: HtmlPart): boolean =>
  part.kind === 'element' && blockTags.has(part.tag)

export function htmlDestination(value: string | undefined, image = false): string | undefined {
  const url = value?.trim()
  if (!url || url.length > 4096 || /[\u0000-\u001f\u007f]/.test(url)) return undefined
  if (/^https?:\/\//i.test(url)) return url
  if (!image && /^litch-board:/.test(url)) return url
  // 本机设备的 Windows 路径和普通 Markdown 相对路径仍由现有链接组件校验。
  if (/^[a-z]:[\\/]/i.test(url)) return url
  return /^[^/\\?#]*:|^[\\/]{2}/.test(url) ? undefined : url
}

function numberAttr(value: string | undefined, max: number): number | undefined {
  if (!value || !/^\d{1,4}$/.test(value)) return undefined
  const n = Number(value)
  return n >= 1 && n <= max ? n : undefined
}

function safeAttrs(attrs: DefaultTreeAdapterTypes.Element['attrs'], tag: HtmlTag): HtmlAttrs {
  const values = new Map(
    attrs.filter((attr) => !attr.namespace).map(({ name, value }) => [name, value]),
  )
  const result: HtmlAttrs = {}
  if (tag === 'a') {
    const href = htmlDestination(values.get('href'))
    if (href) result.href = href
    const title = values.get('title')
    if (title) result.title = title
  } else if (tag === 'img') {
    const src = htmlDestination(values.get('src'), true)
    if (src) result.src = src
    result.alt = values.get('alt') ?? ''
    const width = numberAttr(values.get('width'), 1024)
    const height = numberAttr(values.get('height'), 1024)
    if (width) result.width = width
    if (height) result.height = height
  } else if (tag === 'td' || tag === 'th') {
    const colSpan = numberAttr(values.get('colspan'), 100)
    const rowSpan = numberAttr(values.get('rowspan'), 100)
    const align = values.get('align')?.toLowerCase()
    if (colSpan) result.colSpan = colSpan
    if (rowSpan) result.rowSpan = rowSpan
    if (align === 'left' || align === 'center' || align === 'right') result.align = align
  }
  return result
}

export function hasHtml(tokens: readonly Token[] | undefined): boolean {
  return tokens?.some((token) => token.type === 'html' || token.type === 'partialHtml') ?? false
}

const MARKDOWN_SLOT = '<!--md-->'

function htmlFragment(tokens: readonly Token[]) {
  const markdown = new Map<number, Token>()
  const rawOffsets: { parsed: number; raw: number }[] = []
  let source = ''
  let raw = 0
  for (const token of tokens) {
    if (token.type === 'html') {
      rawOffsets.push({ parsed: source.length, raw })
      source += token.raw
    } else if (token.type !== 'partialHtml') {
      markdown.set(source.length, token)
      source += MARKDOWN_SLOT
    }
    raw += token.raw.length
  }
  return { fragment: parseFragment(source, { sourceCodeLocationInfo: true }), markdown, rawOffsets }
}

/** 标记独立的 HTML 容器范围，手机不能在容器内的空行封口。末尾省略闭合标签时保持开放。 */
export function htmlBlockRanges(tokens: readonly Token[]): Array<[number, number]> {
  if (!hasHtml(tokens)) return []
  const { fragment, rawOffsets } = htmlFragment(tokens)
  const rawAt = (position: number) => {
    let lo = 0
    let hi = rawOffsets.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if ((rawOffsets[mid]?.parsed ?? Infinity) <= position) lo = mid + 1
      else hi = mid
    }
    const offset = rawOffsets[lo - 1]
    return offset ? offset.raw + position - offset.parsed : position
  }
  return fragment.childNodes.flatMap((node): Array<[number, number]> => {
    if (!('tagName' in node) || !blockTags.has(node.tagName as HtmlTag)) return []
    const loc = node.sourceCodeLocation
    if (!loc?.startTag || node.tagName === 'hr') return []
    const end = loc.endTag
      ? rawAt(loc.endTag.startOffset) + loc.endTag.endOffset - loc.endTag.startOffset
      : node.tagName === 'p'
        ? rawAt(loc.startTag.startOffset) + loc.endOffset - loc.startOffset
        : Infinity
    return [[rawAt(loc.startTag.startOffset), end]]
  })
}

/** 把 Markdown 原有的记号嵌回树里。占位按源码位置认：用户自己写的注释无法引用 Markdown 记号。 */
export function htmlParts(tokens: readonly Token[] | undefined): HtmlPart[] {
  if (!tokens) return []
  if (!hasHtml(tokens)) return tokens.map((token) => ({ kind: 'markdown', token }))
  const { fragment, markdown } = htmlFragment(tokens)
  const clean = (nodes: DefaultTreeAdapterTypes.ChildNode[], depth: number): HtmlPart[] => {
    if (depth > 48) return []
    return nodes.flatMap((node): HtmlPart[] => {
      if ('tagName' in node) {
        if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml' || blocked.has(node.tagName))
          return []
        const children = clean(node.childNodes, depth + 1)
        if (!allowed.has(node.tagName)) return children
        const tag = node.tagName as HtmlTag
        return [{ kind: 'element', tag, attrs: safeAttrs(node.attrs, tag), children }]
      }
      if ('value' in node && node.nodeName === '#text') return [{ kind: 'text', text: node.value }]
      const at = node.sourceCodeLocation?.startOffset
      const token = node.nodeName === '#comment' && at !== undefined ? markdown.get(at) : undefined
      return token ? [{ kind: 'markdown', token }] : []
    })
  }
  return clean(fragment.childNodes, 0)
}
