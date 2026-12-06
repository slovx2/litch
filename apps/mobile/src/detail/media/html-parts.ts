// 只有遇到 HTML 的 Markdown 块才转成这棵树；其它块保留原生 Markdown 的字号、复制和选择。
import { repairStreamingMarkdown } from '@litch/core'
import type { Token, Tokens } from 'marked'
import {
  type HtmlAttrs,
  type HtmlElement,
  type HtmlPart,
  type HtmlTag,
  hasHtml,
  htmlParts,
} from '../../../../../packages/ui/src/transcript/markdown-html'
import { lex } from '../../../../../packages/ui/src/transcript/markdown-lex'

const node = (tag: HtmlTag, children: HtmlPart[], attrs: HtmlAttrs = {}): HtmlElement => ({
  kind: 'element',
  tag,
  attrs,
  children,
})
const text = (value: string): HtmlPart => ({ kind: 'text', text: value })
const inside = (tokens: Token[] | undefined) => htmlParts(tokens).flatMap(expand)
const inlineTags = { strong: 'strong', em: 'em', del: 'del' } as const

function expand(part: HtmlPart): HtmlPart[] {
  if (part.kind === 'text') return [part]
  if (part.kind === 'element') return [{ ...part, children: part.children.flatMap(expand) }]
  const { token } = part
  switch (token.type) {
    case 'strong':
    case 'em':
    case 'del':
      return [node(inlineTags[token.type], inside((token as Tokens.Strong).tokens))]
    case 'codespan':
      return [node('code', [text((token as Tokens.Codespan).text)])]
    case 'link': {
      const { href, tokens, title } = token as Tokens.Link
      return [node('a', inside(tokens), title ? { href, title } : { href })]
    }
    case 'image': {
      const { href, text: alt } = token as Tokens.Image
      return [node('img', [], { src: href, alt })]
    }
    case 'br':
    case 'hr':
      return [node(token.type, [])]
    case 'paragraph':
    case 'blockquote':
      return [
        node(
          token.type === 'blockquote' ? 'blockquote' : 'p',
          inside((token as Tokens.Paragraph).tokens),
        ),
      ]
    case 'list': {
      const { ordered, items } = token as Tokens.List
      return [
        node(
          ordered ? 'ol' : 'ul',
          items.map((item) => node('li', inside(item.tokens))),
        ),
      ]
    }
    case 'table': {
      const { header, rows, align } = token as Tokens.Table
      const row = (cells: Tokens.TableCell[], tag: 'th' | 'td') =>
        node(
          'tr',
          cells.map(({ tokens }, at) =>
            node(tag, inside(tokens), { align: align[at] ?? undefined }),
          ),
        )
      return [
        node('table', [
          node('thead', [row(header, 'th')]),
          node(
            'tbody',
            rows.map((cells) => row(cells, 'td')),
          ),
        ]),
      ]
    }
    case 'escape':
    case 'text': {
      const value = token as Tokens.Text
      return value.tokens ? inside(value.tokens) : [text(value.text)]
    }
    case 'space':
    case 'def':
    case 'partialHtml':
      return []
    default:
      return [part]
  }
}

function containsHtml(tokens: readonly Token[]): boolean {
  if (hasHtml(tokens)) return true
  return tokens.some((token) => {
    if (token.type === 'table') {
      const table = token as Tokens.Table
      return [table.header, ...table.rows].some((row) =>
        row.some((cell) => containsHtml(cell.tokens)),
      )
    }
    if (token.type === 'list') {
      return (token as Tokens.List).items.some((item) => containsHtml(item.tokens))
    }
    return 'tokens' in token && Array.isArray(token.tokens) && containsHtml(token.tokens)
  })
}

/** null 表示保持整段走原生组件。顶层 HTML 可以包住空行分隔的 Markdown 段落。 */
export function richMarkdown(source: string, streaming = false): HtmlPart[] | null {
  if (!source.includes('<')) return null
  const tokens = lex(streaming ? repairStreamingMarkdown(source) : source, streaming)
  if (!containsHtml(tokens)) return null
  // 在 HTML 外面的块交给原组件：它们可能有引用式链接和原生图片。
  const definitions = tokens
    .filter((token) => token.type === 'def')
    .map((token) => token.raw)
    .join('\n')
  return htmlParts(tokens).flatMap((part): HtmlPart[] => {
    if (part.kind !== 'markdown') return expand(part)
    if (part.token.type === 'space' || part.token.type === 'def') return []
    if (containsHtml([part.token])) return expand(part)
    return definitions
      ? [{ ...part, token: { ...part.token, raw: `${part.token.raw}\n\n${definitions}` } }]
      : [part]
  })
}
