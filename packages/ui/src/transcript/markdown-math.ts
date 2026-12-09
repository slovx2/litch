import type { Token, TokenizerExtension } from 'marked'

export interface MathToken {
  type: 'mathInline' | 'mathBlock'
  raw: string
  latex: string
  display: boolean
}

export function isMath(token: Token): token is Token & MathToken {
  return token.type === 'mathInline' || token.type === 'mathBlock'
}

export const maxMathLength = 4096
export const displayMathFence = /^ {0,3}\$\$[ \t]*$/u

function inlineMath(source: string): MathToken | undefined {
  if (source[0] !== '$') return
  const size = source[1] === '$' ? 2 : 1
  if (!source[size] || /[\s$]/u.test(source[size])) return
  for (let at = size; at < source.length && at - size <= maxMathLength; at++) {
    const char = source[at]
    if (char === '\n' || char === '`') return
    if (char === '\\') {
      at++
      continue
    }
    if (char !== '$') continue
    if ((source[at + 1] === '$') !== (size === 2)) return
    const end = at + size
    // 遇到第一个不合法的闭符就停，避免价格与后面的公式配成一对。
    if (/\s/u.test(source[at - 1] ?? '') || /[\d$]/u.test(source[end] ?? '')) return
    const latex = source.slice(size, at)
    // 路径中相邻的 shell 变量（如 $HOME/$USER）不是成对的美元符号。
    if (
      size === 1 &&
      /^[a-zA-Z_]\w*[/.:][\w/.:~-]*$/u.test(latex) &&
      /[a-zA-Z_{]/u.test(source[end] ?? '')
    )
      return
    return {
      type: 'mathInline',
      raw: source.slice(0, end),
      latex,
      display: size === 2,
    }
  }
}

export const mathExtensions: TokenizerExtension[] = [
  {
    name: 'mathBlock',
    level: 'block',
    start: (source) => /^ {0,3}\$\$[ \t]*$/m.exec(source)?.index,
    tokenizer(source) {
      const open = /^ {0,3}\$\$[ \t]*\n/u.exec(source)
      if (!open) return
      const body = source.slice(open[0].length, open[0].length + maxMathLength + 32)
      const close = /^ {0,3}\$\$[ \t]*(?=\n|$)/m.exec(body)
      if (!close || close.index > maxMathLength) return
      const latex = body.slice(0, close.index).trim()
      if (!latex) return
      let end = open[0].length + close.index + close[0].length
      if (source[end] === '\n') end++
      return { type: 'mathBlock', raw: source.slice(0, end), latex, display: true }
    },
  },
  {
    name: 'mathInline',
    level: 'inline',
    start(source) {
      const at = source.indexOf('$')
      return at < 0 ? undefined : at
    },
    tokenizer: inlineMath,
  },
]
