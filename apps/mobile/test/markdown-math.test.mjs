import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chunkText, emptyChunks } from '../src/core/blocks.ts'
import { richMarkdown } from '../src/detail/media/html-parts.ts'
import { mathFlow } from '../src/detail/media/math-flow.ts'
import { experiment } from '../src/experiment.ts'

test('手机在列表和加粗中把双美元公式排成块，金额与代码不进入公式视图', () => {
  const plain = '价格 $5 或 $10，代码 `$x$`，变量 $HOME。'
  assert.equal(richMarkdown(plain), null)
  const parts = richMarkdown(`- 前文 **$$x+y$$** 后文\n\n${plain}`)
  assert.equal(parts[0].tag, 'ul')
  const flow = mathFlow(parts[0].children[0].children)
  assert.match(flow.html, /前文 <strong><span class="formula display">/)
  assert.match(flow.html, /<\/strong> 后文/)
  assert.equal(parts[1].token.raw, plain)
})

test('公式预览只接收投影后的格式和链接编号，坏公式退回原文', () => {
  const [part] = richMarkdown(
    String.raw`$D_p$ <b>说明</b> $\unknown{x}$ [打开](https://example.invalid/doc) <script>脚本</script>`,
  )
  const flow = mathFlow(part.children)
  assert.match(flow.html, /katex/)
  assert.match(flow.html, /<b>说明<\/b>/)
  assert.ok(flow.html.includes(String.raw`$\unknown{x}$`))
  assert.match(flow.html, /href="#" data-link="0"/)
  assert.doesNotMatch(flow.html, /example\.invalid|<script|脚本/)
  assert.deepEqual(flow.links, ['https://example.invalid/doc'])
})

test('公式里的空行不封口；补齐后仍用同一段原文', () => {
  const state = emptyChunks()
  const open = `$$\n${'x+'.repeat(experiment.seal)}\n\ny`
  assert.deepEqual(chunkText(state, open, null, true), [{ index: 0, text: open, open: true }])
  const full = `${open}\n$$\n\n后文`
  assert.equal(chunkText(state, full, open, false)[0].text, `${open}\n$$`)
})
