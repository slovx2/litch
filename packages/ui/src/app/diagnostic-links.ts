/** 把错误按纯文本显示；只有不带用户信息的 HTTP(S) 地址可以点击。 */
type Part = { text: string; offset: number; href?: string }

export function diagnosticLinks(text: string): Part[] {
  const parts: Part[] = []
  let offset = 0
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'\x60()[\]，。；！？]+/gi)) {
    const href = match[0].replace(/[.,;:!?]+$/, '')
    if (!href || !/^https?:\/\/[^/@?#]+(?:[/?#]|$)/i.test(href)) continue
    const start = match.index
    if (start > offset) parts.push({ text: text.slice(offset, start), offset })
    parts.push({ text: href, href, offset: start })
    offset = start + href.length
  }
  if (offset < text.length) parts.push({ text: text.slice(offset), offset })
  return parts
}
