import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lex } from '../src/transcript/markdown-lex.ts'
import { isMath } from '../src/transcript/markdown-math.ts'
import { formulaHtml } from '../src/transcript/math-html.ts'

function formulas(tokens) {
  return tokens.flatMap((token) => {
    if (isMath(token)) return [token]
    if (token.type === 'list') return formulas(token.items)
    if (token.type === 'table')
      return [token.header, ...token.rows].flatMap((row) =>
        row.flatMap((cell) => formulas(cell.tokens)),
      )
    return formulas(token.tokens ?? [])
  })
}

test('行内、独立多行、列表加粗里的双美元公式，共用定界且保留原文', () => {
  const source = [
    String.raw`费用 $D_p$，或 $0.49 \times (D_c + D_p)$，也可用 $A + B$。`,
    '',
    String.raw`- 前文 **$$H_c(D_p) \approx \frac{\text{人承担}}{\sqrt{D_p}}$$** 后文`,
    '',
    '$$',
    String.raw`\left(\frac{x}{y}\right)`,
    '$$',
  ].join('\n')
  const tokens = lex(source)
  assert.equal(tokens.map((token) => token.raw).join(''), source)
  const math = formulas(tokens)
  assert.deepEqual(
    math.map(({ display }) => display),
    [false, false, false, true, true],
  )
  assert.equal(math[3].raw, String.raw`$$H_c(D_p) \approx \frac{\text{人承担}}{\sqrt{D_p}}$$`)
  assert.match(formulaHtml(math[3]), /人承担/)
  assert.match(formulaHtml(math[4]), /katex-display/)
})

test('价格、变量、代码、转义美元、无效定界不吞掉前后正文', () => {
  for (const source of [
    '$5 and $10',
    '$HOME/$USER 或 $foo/$bar',
    '花费 $5，另加 $10。',
    '命令 `echo $HOME $x$`',
    '```sh\necho "$a$"\n```',
    '    echo "$a$"',
    String.raw`\$a\$`,
    '$ x$ 与 $x $ 和 $xx$2',
  ]) {
    assert.deepEqual(formulas(lex(source)), [], source)
  }
  const source = '价格 $5，公式 $x$，以及 `$no$`'
  assert.deepEqual(
    formulas(lex(source)).map((token) => token.raw),
    ['$x$'],
  )
})

test('流式输出不会给半个公式伪造闭合符', () => {
  for (const source of ['正文 $D_p', '- 前文 **$$x+y', '正文\n$$\nx+y']) {
    const tokens = lex(source, true)
    assert.deepEqual(formulas(tokens), [])
    assert.equal(tokens.map((token) => token.raw).join(''), source)
  }
  assert.equal(formulas(lex('正文 $D_p$', true)).length, 1)
})

test('坏语法和有安全限制的命令回退，文本中的标签只作文字', () => {
  for (const source of [
    String.raw`$\frac{a$`,
    String.raw`$\unknown{x}$`,
    String.raw`$\href{https://example.invalid}{x}$`,
    String.raw`$\includegraphics{https://example.invalid/a.png}$`,
    String.raw`$\htmlStyle{background:red}{x}$`,
  ]) {
    const [token] = formulas(lex(source))
    assert.equal(token.raw, source)
    assert.equal(formulaHtml(token), null)
  }
  const [token] = formulas(lex(String.raw`$\text{<b>标签</b>}$`))
  const html = formulaHtml(token)
  assert.match(html, /&lt;b&gt;/)
  assert.doesNotMatch(html, /<b>/)
})
