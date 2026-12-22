// issue 时间线里对话归纳的两种新事件怎么说（manager/issue-v2/text.ts）：条目上的讨论、经理归纳的用户发言。
// 跑法：npm run test --prefix packages/ui
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'

const bundle = await build({
  entryPoints: [new URL('../src/manager/issue-v2/text.ts', import.meta.url).pathname],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  alias: { '@litch/core': new URL('../../core/src/index.mts', import.meta.url).pathname },
})
const { eventText, eventWho, noteText } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
)
const { translator } = await import('../src/i18n/index.ts')

const zh = translator('zh-CN')
const en = translator('en')
const discussed = (role, actor = 'user') => ({
  seq: 1,
  issueId: 'X-12',
  kind: 'item_discussed',
  at: 0,
  actor: { kind: actor },
  body: { id: 'D-40', kind: 'decision', title: '回跳到原页面吗？', entryId: 'q1', role },
})

test('条目讨论按角色说成一句，谁写的在行首', () => {
  assert.equal(eventText(zh, discussed('question')), '在 D-40 追问')
  assert.equal(eventText(zh, discussed('answer', 'manager')), '在 D-40 答复')
  assert.equal(eventText(zh, discussed('comment')), '在 D-40 评论')
  assert.equal(eventWho(zh, discussed('question')), '你')
  assert.equal(eventWho(zh, discussed('answer', 'manager')), '经理')
  // 临时会话答的也记在经理那边
  assert.equal(eventWho(zh, discussed('answer', 'question')), '经理')
  assert.equal(eventText(en, discussed('question')), 'asked on D-40')
  assert.equal(eventText(en, discussed('distilled')), 'said on D-40, distilled by the manager')
})

test('归纳发言：引号里是经理写的那段；列表“最近”也能用', () => {
  const words = {
    seq: 2,
    issueId: 'X-12',
    kind: 'user_words',
    at: 0,
    actor: { kind: 'user' },
    body: { text: '回跳到原页面比较好', messages: [], distilledBy: 'manager' },
  }
  assert.equal(eventText(zh, words), '“回跳到原页面比较好”')
  assert.equal(noteText(zh, { kind: 'latest', event: words }).text, '最近：你 “回跳到原页面比较好”')
})
