// 依赖手机包里的 marked：CI 的 unit 作业不装手机依赖，由装了依赖的 test:markdown 跑
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CHUNK_CHARS,
  DIAGRAMS,
  documentBlocks,
} from '../../src/screens/files/preview/markdown-document.ts'

const prose = (blocks) =>
  blocks
    .filter((block) => block.kind === 'md')
    .map((block) => block.text)
    .join('')

test('短文档是一段，原文照样交给原生 Markdown；表格、列表、代码块不拆', () => {
  const source =
    '# 标题\n\n段落 [链接](./b.md) 和 `code`。\n\n| 列 | 列 |\n|---|---|\n| a | b |\n\n- 一\n- 二\n\n```ts\nconst a = 1\n```\n'
  const blocks = documentBlocks(source)
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].kind, 'md')
  assert.equal(blocks[0].text, source)
  assert.deepEqual(blocks[0].images, [])
})

test('长文档按顶层块切成多段：每段不超过上限，拼回去还是原文，键唯一且不随内容后移而变', () => {
  const para = (n) => `第 ${n} 段：${'字'.repeat(300)}\n\n`
  const source = Array.from({ length: 60 }, (_, n) => para(n)).join('')
  const blocks = documentBlocks(source)
  assert.ok(blocks.length > 1)
  assert.equal(prose(blocks), source)
  for (const block of blocks) assert.ok(block.text.length <= CHUNK_CHARS)
  assert.equal(new Set(blocks.map((block) => block.key)).size, blocks.length)
  const appended = documentBlocks(`${source}${para(60)}`)
  assert.deepEqual(
    appended.slice(0, blocks.length - 1).map((block) => block.key),
    blocks.slice(0, -1).map((block) => block.key),
  )
  // 单个超长块自己成一段，不切开
  const table = `| a | b |\n|---|---|\n${'| 1 | 2 |\n'.repeat(800)}`
  const big = documentBlocks(`前言\n\n${table}\n后记\n`)
  assert.ok(big.some((block) => block.text.includes(table.trimEnd())))
})

test('图片换成同名链接，图画在所在那一段后面，后面的字另起一段', () => {
  const source = '前面\n\n![架构图](./img/a.png)\n\n后面'
  const blocks = documentBlocks(source)
  assert.equal(blocks.length, 2)
  assert.deepEqual(blocks[0].images, [{ href: './img/a.png', alt: '架构图' }])
  assert.ok(blocks[0].text.includes('[架构图](<./img/a.png>)'))
  assert.ok(!blocks[0].text.includes('!['))
  assert.equal(blocks[1].images.length, 0)
  assert.ok(blocks[1].text.includes('后面'))
  // 代码里的图片语法不读
  assert.deepEqual(documentBlocks('```md\n![x](a.png)\n```\n')[0].images, [])
})

test('引用式链接的定义补到用到它的段后面，定义本身不单独成段', () => {
  const filler = `${'填充'.repeat(1200)}\n\n`
  const source = `开头 [文档][ref]\n\n${filler}${filler}结尾 [又一次][ref]\n\n[ref]: ./docs/a.md\n`
  const blocks = documentBlocks(source)
  assert.ok(blocks.length > 1)
  const using = blocks.filter((block) => block.text.includes('][ref]'))
  assert.equal(using.length, 2)
  for (const block of using) assert.ok(block.text.includes('[ref]: ./docs/a.md'))
  assert.ok(blocks.every((block) => block.text.trim() !== '[ref]: ./docs/a.md'))
})

test('mermaid 块画成图卡，最多 8 张；超长、边太多、缩进代码照代码显示', () => {
  const diagram = '```mermaid\ngraph TD\n  A --> B\n```\n\n'
  const blocks = documentBlocks(`说明\n\n${diagram.repeat(DIAGRAMS + 2)}`)
  const diagrams = blocks.filter((block) => block.kind === 'mermaid')
  assert.equal(diagrams.length, DIAGRAMS)
  assert.equal(diagrams[0].source, 'graph TD\n  A --> B')
  assert.equal(prose(blocks).match(/```mermaid/g)?.length, 2)
  const edges = `\`\`\`mermaid\ngraph TD\n${'  A --> B\n'.repeat(201)}\`\`\`\n`
  assert.equal(documentBlocks(edges)[0].kind, 'md')
  assert.equal(documentBlocks('    mermaid\n    A --> B\n')[0].kind, 'md')
})

test('很长的代码块去掉语言标记不上色，围栏比正文里的反引号长', () => {
  const body = `${'x'.repeat(20_001)}\n\`\`\`\`inside`
  const [block] = documentBlocks(`\`\`\`\`\`ts\n${body}\n\`\`\`\`\`\n`)
  assert.equal(block.kind, 'md')
  assert.ok(block.text.startsWith('`````\n'))
  assert.ok(!block.text.includes('ts\n'))
  assert.ok(block.text.includes(body))
})
