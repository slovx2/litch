import type { HtmlPart } from '../../../../../packages/ui/src/transcript/markdown-html'
import { isMath } from '../../../../../packages/ui/src/transcript/markdown-math'
import { formulaHtml } from '../../../../../packages/ui/src/transcript/math-html'

const escaped = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const inlineTags = new Set([
  'b',
  'strong',
  'i',
  'em',
  'u',
  'ins',
  's',
  'del',
  'code',
  'kbd',
  'mark',
  'small',
])

/** 仅投影同一行内流；源 HTML 和 href 都不会注入预览页。 */
export function mathFlow(parts: readonly HtmlPart[]) {
  const links: string[] = []
  let formulas = 0
  const render = (part: HtmlPart, inLink = false): string => {
    if (part.kind === 'text') return escaped(part.text.replace(/\s*\n\s*/g, ' '))
    if (part.kind === 'markdown') {
      if (!isMath(part.token)) return escaped(part.token.raw)
      const html = formulaHtml(part.token)
      if (!html) return escaped(part.token.raw)
      formulas++
      return `<span class="formula${part.token.display ? ' display' : ''}">${html}</span>`
    }
    if (part.tag === 'br') return '<br>'
    if (part.tag === 'img') return escaped(part.attrs.alt ?? '')
    const body = part.children.map((child) => render(child, inLink || part.tag === 'a')).join('')
    if (part.tag === 'a' && !inLink && part.attrs.href) {
      const index = links.push(part.attrs.href) - 1
      return `<a href="#" data-link="${index}">${body}</a>`
    }
    return inlineTags.has(part.tag) ? `<${part.tag}>${body}</${part.tag}>` : body
  }
  const html = parts.map((part) => render(part)).join('')
  return formulas ? { html, links } : null
}
