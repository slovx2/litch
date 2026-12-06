import assert from 'node:assert/strict'
import { test } from 'node:test'
import { htmlBlockRanges, htmlParts } from '../src/transcript/markdown-html.ts'
import { lex } from '../src/transcript/markdown-lex.ts'

const raw = (source) => htmlParts([{ type: 'html', raw: source }])
const all = (parts) =>
  parts.flatMap((part) => (part.kind === 'element' ? [part, ...all(part.children)] : [part]))
const tags = (parts) => all(parts).flatMap((part) => (part.kind === 'element' ? [part.tag] : []))
const cell = (source, streaming = false) =>
  htmlParts(lex(`| 道具 |\n| --- |\n| ${source} |`, streaming)[0].rows[0][0].tokens)

test('同一个 GFM 表格单元格有换行、样式，带引号的属性可解析', () => {
  const parts = cell(
    '青羽吊坠<BR /><b>夜光护符</b> <a href="guide.md#top" title="甲 > 乙">说明</a>',
  )
  assert.deepEqual(tags(parts), ['br', 'b', 'a'])
  assert.equal(parts[0].token.text, '青羽吊坠')
  assert.deepEqual(all(parts).find((part) => part.tag === 'a').attrs, {
    href: 'guide.md#top',
    title: '甲 > 乙',
  })
})

test('HTML 表格只留单元格跨度与对齐；图片只留可用尺寸和明确属性', () => {
  const parts = raw(
    '<table id="t"><tr><th colspan="2" style="color:red" align="CENTER">种类</th></tr>' +
      '<tr><td rowspan="3" colspan="0" align="justify">材料</td></tr></table>' +
      '<img src="https://example.invalid/a.png" alt="星砂 &amp; 月石" width="60" height="9999" srcset="b 2x" onerror="alert(1)">',
  )
  assert.deepEqual(tags(parts), ['table', 'tbody', 'tr', 'th', 'tr', 'td', 'img'])
  const elements = all(parts)
  assert.deepEqual(elements.find((p) => p.tag === 'th').attrs, { colSpan: 2, align: 'center' })
  assert.deepEqual(elements.find((p) => p.tag === 'td').attrs, { rowSpan: 3 })
  assert.deepEqual(elements.find((p) => p.tag === 'img').attrs, {
    src: 'https://example.invalid/a.png',
    alt: '星砂 & 月石',
    width: 60,
  })
})

test('危险元素连内容过滤，未知包装保留文字，属性与协议默认拒绝', () => {
  const parts = raw(
    [
      '<script>bad-script</script><style>bad-style</style><iframe src="https://example.invalid">bad-frame</iframe>',
      '<object data="https://example.invalid">bad-object</object><embed src="https://example.invalid">',
      '<form action="https://example.invalid"><input autofocus>bad-form</form>',
      '<svg><foreignObject><div>bad-svg</div></foreignObject></svg>',
      '<custom-box><strong OnClick="bad" style="display:none" id="shadow">保留</strong></custom-box>',
      '<a href="jav&#x61;&#x09;script:alert(1)" target="_blank">甲</a>',
      '<a href="data:text/html,hello">乙</a><a href="//example.invalid">丙</a>',
      '<img src="javascript&#58;alert(1)" alt="丁" />',
    ].join(''),
  )
  assert.deepEqual(tags(parts), ['strong', 'a', 'a', 'a', 'img'])
  assert.deepEqual(
    all(parts).map((part) => (part.kind === 'text' ? part.text : part.attrs)),
    [{}, '保留', {}, '甲', {}, '乙', {}, '丙', { alt: '丁' }],
  )
})

test('代码、转义字面量和自行写的占位注释不会变成 HTML', () => {
  const source =
    '范例：`<br>` \\<mark> <!--md--> <strong>文字</strong>\n\n```html\n<script>示例</script>\n```'
  const [paragraph, , fence] = lex(source, true)
  const parts = htmlParts(paragraph.tokens)
  assert.deepEqual(tags(parts), ['strong'])
  assert.equal(parts.find((p) => p.token?.type === 'codespan').token.text, '<br>')
  assert.equal(parts.find((p) => p.token?.type === 'escape').token.text, '<')
  assert.equal(fence.type, 'code')
  assert.equal(fence.text, '<script>示例</script>')
  assert.equal(all(parts).filter((p) => p.token?.text === '文字').length, 1)
})

test('流式半截标签暂藏，标签到齐后才渲染；未闭合代码照原样', () => {
  for (const partial of ['<', '<b', '<br /', '<a href="https://example.invalid/unfinished']) {
    const parts = htmlParts(lex(`甲${partial}`, true)[0].tokens)
    assert.deepEqual(
      parts.map((part) => part.token?.text),
      ['甲'],
    )
    assert.equal(
      lex(`甲${partial}`)[0]
        .tokens.map((token) => token.text)
        .join(''),
      `甲${partial}`,
    )
  }
  assert.deepEqual(tags(cell('甲<br', true)), [])
  assert.deepEqual(tags(cell('甲<br>乙', true)), ['br'])
  assert.equal(lex('```html\n<br', true)[0].text, '<br')
})

test('跨多个 Markdown 段落的 details 保持一个折叠，手机块边界可定位闭合标签', () => {
  const source = '前文\n\n<details>\n<summary>步骤</summary>\n\n**材料**\n\n</details>\n\n末尾'
  const tokens = lex(source, true)
  const parts = htmlParts(tokens)
  assert.deepEqual(tags(parts), ['details', 'summary'])
  const details = parts.find((part) => part.tag === 'details')
  assert.ok(details.children.some((part) => part.token?.type === 'paragraph'))
  assert.deepEqual(htmlBlockRanges(tokens), [
    [source.indexOf('<details>'), source.indexOf('</details>') + 10],
  ])
  assert.deepEqual(htmlBlockRanges(lex(source.split('</details>')[0])), [
    [source.indexOf('<details>'), Infinity],
  ])
})

test('静态文件预览沿用原样显示 HTML 的策略', () => {
  const parts = htmlParts(lex('<details><summary>说明</summary></details>', false, false))
  assert.deepEqual(tags(parts), [])
  assert.equal(parts[0].token.raw, '<details><summary>说明</summary></details>')
})
