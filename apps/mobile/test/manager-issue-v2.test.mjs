import assert from 'node:assert/strict'
import test from 'node:test'
import { managerIssueRowBadge } from '../../../packages/core/src/projection/manager-issue-v2-list.mts'
import {
  badgeText,
  closeBlock,
  eventLine,
  feishuLink,
  foldText,
  noteText,
  stateTint,
  whyText,
} from '../src/screens/managers/issue-v2/labels.ts'
import { en, zhCN } from '../src/ui/messages/manager-issues.ts'
import { PALETTES } from '../src/ui/palettes.ts'

/** 只认本文件文案的翻译器；别处的键原样返回，够判断拼法 */
const translator = (messages, lang) => {
  const t = (key, args = {}) =>
    String(messages[key] ?? key).replace(/\{(\w+)\}/g, (whole, name) => String(args[name] ?? whole))
  t.lang = lang
  return t
}
const t = translator(zhCN, 'zh-CN')

const head = (patch = {}) => ({
  id: 'X-12',
  title: '登录后跳回首页',
  author: 'user',
  revision: 1,
  createdAt: 0,
  updatedAt: 1000,
  unread: false,
  sources: [],
  replyOwed: false,
  todos: { open: 0, total: 0 },
  state: 'active',
  stateWhy: 'recent',
  stateSince: 0,
  summary: null,
  latest: null,
  needs: { count: 0, related: 0 },
  lines: { running: 0, failed: 0, total: 0 },
  ...patch,
})

test('issue 第二版：中英文案键一一对应', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zhCN).sort())
})

test('issue 列表行右侧：需要你带相关、线在跑、等外部过了复查时间、结束结果', () => {
  const badge = (patch, now = 0) => badgeText(managerIssueRowBadge(head(patch), now), t)
  assert.deepEqual(
    badge({ state: 'waiting', stateWhy: 'needs', needs: { count: 2, related: 0 } }),
    {
      text: '需要你：2 项',
      tone: 'wait',
    },
  )
  assert.equal(
    badge({ state: 'waiting', stateWhy: 'needs', needs: { count: 1, related: 1 } }).text,
    '需要你：1 项（相关）',
  )
  assert.equal(
    badge({ stateWhy: 'line', lines: { running: 2, failed: 0, total: 2 } }).text,
    '2 条线在跑',
  )
  const wait = { on: 'other', what: '等上游发版', checkAt: 100, at: 0 }
  assert.equal(badge({ state: 'stuck', stateWhy: 'external_other', wait }, 50).text, '等外部')
  assert.equal(
    badge({ state: 'stuck', stateWhy: 'external_other', wait }, 200).text,
    '已过复查时间',
  )
  assert.equal(badge({ state: 'stuck', stateWhy: 'idle' }).text, '闲置')
  assert.deepEqual(
    badge({ state: 'ended', stateWhy: 'merged', outcome: 'merged', mergedInto: 'X-9' }),
    { text: '已并入 X-9', tone: 'muted' },
  )
  assert.equal(badge({ state: 'ended', stateWhy: 'dropped', outcome: 'dropped' }).text, '已放弃')
})

test('issue 列表行第二层：现状原文，过时或缺失时写“最近：谁 做了什么”', () => {
  assert.equal(noteText({ kind: 'summary', text: '等你选回跳策略', at: 0 }, t), '等你选回跳策略')
  const event = {
    seq: 3,
    issueId: 'X-12',
    objectId: 'R-7',
    at: 0,
    actor: { kind: 'manager' },
    kind: 'item_created',
    body: { id: 'R-7', kind: 'request', title: '在飞书后台补权限' },
  }
  assert.equal(
    noteText({ kind: 'latest', event }, t),
    '最近：经理 新建issue.kind.request R-7 在飞书后台补权限',
  )
})

test('issue 时间线：线回报带没验条数，相关条目与并入的事件带附注，快速记录单独写', () => {
  const base = { seq: 1, issueId: 'X-12', objectId: null, at: 0 }
  const report = eventLine(
    {
      ...base,
      actor: { kind: 'line', threadId: 't1', title: '复现登录跳转' },
      kind: 'line_reported',
      body: { threadId: 't1', title: '复现登录跳转', firstLine: '已复现', unverified: 1 },
    },
    t,
  )
  assert.deepEqual(report, {
    who: '线「复现登录跳转」',
    text: '回报：已复现 · 没验 1 条',
    note: null,
  })
  const related = eventLine(
    {
      ...base,
      actor: { kind: 'user' },
      kind: 'item_resolved',
      body: { id: 'D-41', kind: 'decision', title: '保留旧 token', result: 'answered' },
      via: { related: 'X-15' },
    },
    t,
  )
  assert.deepEqual(related, { who: '你', text: 'D-41 已作答', note: '属于 X-15' })
  assert.equal(
    eventLine(
      {
        ...base,
        actor: { kind: 'user' },
        kind: 'created',
        body: { title: 'x', via: 'capture', from: 'quick' },
      },
      t,
    ).text,
    '快速记录了这条 issue',
  )
  assert.equal(
    eventLine(
      {
        ...base,
        actor: { kind: 'external', provider: 'github', login: 'alice' },
        kind: 'external',
        body: { provider: 'github', type: 'comment', ref: 'org/repo#108', url: null },
      },
      t,
    ).who,
    'GitHub @alice',
  )
  assert.equal(
    foldText({ kind: 'lineReports', threadId: 't1', title: '复现', events: [base, base, base] }, t),
    '线「复现」回报 3 次',
  )
})

test('issue 结束被拒的原因：先看归属的待处理条目，再看线在跑，再看原帖回复', () => {
  const facts = (needs, related, running, replyOwed) => ({
    needs: { count: needs, related },
    lines: { running, failed: 0, total: running },
    replyOwed,
  })
  assert.equal(closeBlock(facts(2, 0, 1, true)), 'needs')
  // 只剩相关条目不拦（相关条目属于别的 issue）
  assert.equal(closeBlock(facts(1, 1, 1, true)), 'lines')
  assert.equal(closeBlock(facts(0, 0, 0, true)), 'reply')
  assert.equal(closeBlock(facts(0, 0, 0, false)), null)
})

test('issue 四态取皮肤颜色：等你等待色、进行中蓝、卡住黄、已结束次要墨色', () => {
  for (const c of Object.values(PALETTES).flatMap((one) => [one.light, one.dark])) {
    assert.equal(stateTint('waiting', c), c.wait)
    assert.equal(stateTint('active', c), c.wire.blue)
    assert.equal(stateTint('stuck', c), c.wire.yellow)
    assert.equal(stateTint('ended', c), c.ink3)
  }
  assert.equal(whyText('external_ci', t), '等 CI')
  assert.equal(whyText('external_ci', t, true), '已过复查时间')
})

test('issue 外部一节的飞书线程：只放行飞书、Lark 域名的 https 链接', () => {
  const app = 'https://applink.feishu.cn/client/chat/open?openChatId=oc_1'
  assert.equal(feishuLink(app), app)
  assert.equal(feishuLink('https://example.larksuite.com/x'), 'https://example.larksuite.com/x')
  assert.equal(feishuLink('http://applink.feishu.cn/x'), null)
  assert.equal(feishuLink('https://feishu.cn.evil.com/x'), null)
  assert.equal(feishuLink('javascript:alert(1)'), null)
  assert.equal(feishuLink('not a url'), null)
  assert.equal(feishuLink(null), null)
})
