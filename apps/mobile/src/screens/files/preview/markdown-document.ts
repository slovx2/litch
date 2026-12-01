// 文件页把一份 Markdown 切成若干段交给列表：一段一个原生 Markdown 视图，列表只挂看得见的几段，
// 长文档不在一个原生视图里一次排完。切在顶层块之间，列表、引用、表格、代码块都不拆开。
// 图片照回答里的做法换成同名链接，图另画在这一段后面；mermaid 块单独画成图卡，预算照桌面。
import { Marked, type Token, type Tokens } from 'marked'
import { type ImageSegment, inlineImages } from '../../../detail/media/segments'

export type DocumentBlock =
  | { kind: 'md'; key: string; text: string; images: ImageSegment[] }
  | { kind: 'mermaid'; key: string; source: string }

/** 一段最多攒多少字：再长的单个块（大表格、长代码）自己成一段 */
export const CHUNK_CHARS = 4_000
/** 一份文档最多画几张图、每张多长、多少条边，照桌面的文件预览；超了照代码显示 */
export const DIAGRAMS = 8
const DIAGRAM_CHARS = 20_000
const DIAGRAM_EDGES = 200
/** 代码块再长就不上色（照桌面），只等宽显示 */
const HIGHLIGHT_CHARS = 20_000

const parser = new Marked({ gfm: true })

function isDiagram(token: Token): token is Tokens.Code {
  if (token.type !== 'code') return false
  const code = token as Tokens.Code
  return (
    code.codeBlockStyle !== 'indented' &&
    code.lang?.trim().split(/\s+/)[0]?.toLowerCase() === 'mermaid' &&
    code.text.length <= DIAGRAM_CHARS &&
    (code.text.match(/-->|---|==>|-\.->/g)?.length ?? 0) <= DIAGRAM_EDGES
  )
}

/** 去掉语言标记重写围栏：围栏比正文里最长的一串反引号多一个 */
function plainFence(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}\n${text}\n${fence}\n`
}

/** 引用式链接的定义只在用到的段后面补上 */
function withDefinitions(text: string, definitions: string): string {
  return definitions && text.includes(']') ? `${text.trimEnd()}\n\n${definitions}` : text
}

export function documentBlocks(markdown: string): DocumentBlock[] {
  const tokens = parser.lexer(markdown)
  const definitions = tokens
    .filter((token) => token.type === 'def')
    .map((token) => token.raw.trimEnd())
    .join('\n')
  const out: DocumentBlock[] = []
  let open: { at: number; text: string; images: ImageSegment[] } | null = null
  let at = 0
  let diagrams = 0
  const close = () => {
    if (open?.text.trim())
      out.push({
        kind: 'md',
        key: `md:${open.at}`,
        text: withDefinitions(open.text, definitions),
        images: open.images,
      })
    open = null
  }
  for (const token of tokens) {
    const start = at
    at += token.raw.length
    if (token.type === 'def') continue
    if (diagrams < DIAGRAMS && isDiagram(token)) {
      close()
      diagrams++
      out.push({ kind: 'mermaid', key: `mermaid:${start}`, source: token.text })
      continue
    }
    const piece =
      token.type === 'code' && (token as Tokens.Code).text.length > HIGHLIGHT_CHARS
        ? { text: plainFence((token as Tokens.Code).text), images: [] }
        : inlineImages(token)
    if (open && open.text.length + piece.text.length > CHUNK_CHARS) close()
    open ??= { at: start, text: '', images: [] }
    open.text += piece.text
    open.images.push(...piece.images)
    // 图画在这一段后面：有图就在这里断开，图不跑到后面的字下面去
    if (piece.images.length) close()
  }
  close()
  return out
}
