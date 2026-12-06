// 先把 HTML 标签从路径、网址和编号的文本改写里隔离。属性里的 URL 必须按原样交给白名单。
import { partialHtmlAt } from '../../../../packages/ui/src/transcript/markdown-lex'

const TAG = /<\/?[a-z][\w-]*(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi

export function outsideHtml(
  source: string,
  rewrite: (text: string) => string,
  streaming = false,
): string {
  if (!source.includes('<')) return rewrite(source)
  const raw: string[] = []
  let marker = '\uE000'
  while (source.includes(marker)) marker += '\uE001'
  const protect = (tag: string) => {
    raw.push(tag)
    return `<${marker}${raw.length - 1}>`
  }
  const partial = streaming ? partialHtmlAt(source) : undefined
  const hidden =
    partial === undefined
      ? source.replace(TAG, protect)
      : source.slice(0, partial).replace(TAG, protect) + protect(source.slice(partial))
  return rewrite(hidden).replace(
    new RegExp(`<${marker}(\\d+)>`, 'g'),
    (whole, index) => raw[Number(index)] ?? whole,
  )
}
