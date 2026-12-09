import katex from 'katex'
import type { MathToken } from './markdown-math.ts'

/** 只返回 KaTeX 生成的标记；无效或不信任的命令交给调用方显示原文。 */
export function formulaHtml({ latex, display }: MathToken): string | null {
  try {
    const html = katex.renderToString(latex, {
      displayMode: display,
      trust: false,
      throwOnError: false,
      strict: 'ignore',
      maxExpand: 250,
      maxSize: 20,
    })
    // KaTeX 也会把未知或被拒绝的命令标成带颜色的控制词。
    return /class="katex-error"|mathcolor="#cc0000"><mtext>\\[a-zA-Z]+<\/mtext>/u.test(html)
      ? null
      : html
  } catch {
    return null
  }
}
