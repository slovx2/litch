import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chunkText, emptyChunks } from '../src/core/blocks.ts'
import { richMarkdown } from '../src/detail/media/html-parts.ts'
import { outsideHtml } from '../src/detail/protect-html.ts'

test('手机为 HTML 表格单元格保留换行及原有 Markdown 样式', () => {
  const [table, code] = richMarkdown('| 道具 |\n| --- |\n| 甲<br>**乙** |\n\n```html\n<br>\n```')
  const cell = table.children[1].children[0].children[0]
  assert.deepEqual(
    cell.children.map((node) => node.tag ?? node.text),
    ['甲', 'br', 'strong'],
  )
  assert.equal(code.token.type, 'code')
  assert.equal(code.token.text, '<br>')
  assert.equal(richMarkdown('`<br>`'), null)
  assert.equal(richMarkdown('`<br>', true), null)
})

test('手机不会在长 details 的空行处封口，闭合后前面的块保持稳定', () => {
  const text = `<details>\n<summary>步骤</summary>\n\n${'一'.repeat(4_000)}\n\n`
  const state = emptyChunks()
  assert.deepEqual(chunkText(state, text, null, true), [{ index: 0, text, open: true }])
  const closed = `${text}</details>\n\n`
  const chunks = chunkText(state, `${closed}下一段`, text, true)
  assert.equal(chunks.length, 2)
  assert.equal(chunks[0].text, closed.trimEnd())
  assert.equal(chunks[0].open, false)
})

test('链接、文件路径、看板编号的文字改写跳过 HTML 属性', () => {
  const source = '<a href="https://example.invalid/D-1" title="#D-1 > #D-2">#D-1</a>'
  assert.equal(
    outsideHtml(source, (text) => text.replaceAll('#D-1', '条目')),
    '<a href="https://example.invalid/D-1" title="#D-1 > #D-2">条目</a>',
  )
})
