import assert from 'node:assert/strict'
import test from 'node:test'
import { managerIssueRowBadge } from '../../../packages/core/src/projection/manager-issue-v2-list.mts'
import { linkify } from '../src/detail/links.ts'
import {
  buildIssueTalkRows,
  filterTalkEvents,
  issueBodySection,
  resolveTimelineTalkText,
} from '../src/screens/managers/issue-v2/discussion.ts'
import {
  badgeText,
  closeBlock,
  eventLine,
  feishuLink,
  foldText,
  noteText,
  originText,
  stateTint,
  whyText,
} from '../src/screens/managers/issue-v2/labels.ts'
import {
  hasActiveIssueListFilter,
  hasLegacyIssueFilters,
  isExcludedByListFilter,
  isManagerProxyOrigin,
  issueOriginOf,
  isUnsupportedOriginError,
  MANAGER_ISSUE_ORIGINS,
  normalizeOrigins,
  patchIssueListFilter,
  readFilterOrigins,
  readOriginCounts,
  sanitizeIssueListFilter,
  toggleOriginSelection,
  verifyOriginUpdateResult,
} from '../src/screens/managers/issue-v2/origin.ts'
import { issueLinks } from '../src/screens/managers/relations.ts'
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

test('issue 讨论正文解析：优先取完整评论与问答，不被 160 字 preview 截断，并入来源回退 preview', () => {
  const fullBody = [
    `${'长评论正文'.repeat(45)}，用于验证超过 160 字不会被截断。`,
    '',
    '- 列表项 1',
    '- 列表项 2：https://example.invalid/doc',
    '',
    '```ts',
    'const ok = true',
    '```',
    '',
    '| 列 A | 列 B |',
    '| --- | --- |',
    '| 甲 | 乙<br>**丙** |',
  ].join('\n')
  const preview = Array.from(fullBody).slice(0, 160).join('')
  assert.ok(Array.from(fullBody).length > 160)
  assert.equal(Array.from(preview).length, 160)

  const discussion = {
    comments: [
      {
        id: 'c-1',
        revision: 2,
        author: { kind: 'user' },
        body: fullBody,
        replyTo: null,
        createdAt: 2000,
        updatedAt: 2100,
      },
    ],
    questions: [
      {
        id: 'q-1',
        question: `完整追问：${'细节'.repeat(100)}`,
        answer: `完整答复：${'说明'.repeat(100)}`,
        mode: 'manager',
        status: 'completed',
        refreshed: false,
        at: 3000,
        answeredAt: 3100,
      },
    ],
    summary: null,
  }
  const base = { seq: 1, issueId: 'X-12', objectId: null, at: 2000 }
  assert.equal(
    resolveTimelineTalkText(
      {
        ...base,
        actor: { kind: 'user' },
        kind: 'comment',
        body: { commentId: 'c-1', preview },
      },
      discussion,
    ),
    fullBody,
  )
  assert.equal(
    resolveTimelineTalkText(
      {
        ...base,
        seq: 2,
        actor: { kind: 'user' },
        kind: 'question',
        body: { questionId: 'q-1', preview: '完整追问：截断' },
      },
      discussion,
    ),
    discussion.questions[0].question,
  )
  assert.equal(
    resolveTimelineTalkText(
      {
        ...base,
        seq: 3,
        actor: { kind: 'manager' },
        kind: 'answer',
        body: { questionId: 'q-1', preview: '完整答复：截断' },
      },
      discussion,
    ),
    discussion.questions[0].answer,
  )
  // 并入源 issue 的评论不在本 issue 的 discussion 里，回退到事件 preview
  assert.equal(
    resolveTimelineTalkText(
      {
        ...base,
        seq: 4,
        actor: { kind: 'user' },
        kind: 'comment',
        via: { mergedFrom: 'X-10' },
        body: { commentId: 'c-merged', preview: '来自旧 issue 的评论摘要' },
      },
      discussion,
    ),
    '来自旧 issue 的评论摘要',
  )
})

test('issue 讨论页签合并：完整评论去重、保留超页评论、保留合并来源与条目讨论折叠', () => {
  const longBody = `开头说明\n\n${'完整段落内容。'.repeat(40)}\n\n末尾验证`
  const discussion = {
    comments: [
      {
        id: 'c-old',
        revision: 1,
        author: { kind: 'manager' },
        body: '更早的评论（不在当前时间线分页里）',
        replyTo: null,
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        id: 'c-long',
        revision: 1,
        author: { kind: 'user' },
        body: longBody,
        replyTo: null,
        createdAt: 4000,
        updatedAt: 4000,
      },
    ],
    questions: [],
    summary: null,
  }
  const events = [
    {
      seq: 10,
      issueId: 'X-12',
      objectId: null,
      at: 4000,
      actor: { kind: 'user' },
      kind: 'comment',
      body: { commentId: 'c-long', preview: Array.from(longBody).slice(0, 160).join('') },
    },
    {
      seq: 9,
      issueId: 'X-12',
      objectId: 'D-40',
      at: 3500,
      actor: { kind: 'manager' },
      kind: 'item_discussed',
      body: { id: 'D-40', kind: 'decision', title: '回跳策略', entryId: 'e2', role: 'answer' },
    },
    {
      seq: 8,
      issueId: 'X-12',
      objectId: 'D-40',
      at: 3400,
      actor: { kind: 'user' },
      kind: 'item_discussed',
      body: { id: 'D-40', kind: 'decision', title: '回跳策略', entryId: 'e2', role: 'question' },
    },
    {
      seq: 7,
      issueId: 'X-12',
      objectId: null,
      at: 2500,
      actor: { kind: 'user' },
      kind: 'user_words',
      body: { text: '先按原页面回跳', messages: [], distilledBy: 'manager' },
    },
    {
      seq: 6,
      issueId: 'X-10',
      objectId: null,
      at: 2000,
      actor: { kind: 'user' },
      kind: 'comment',
      via: { mergedFrom: 'X-10' },
      body: { commentId: 'c-from-x10', preview: '旧 issue 的讨论' },
    },
    {
      seq: 5,
      issueId: 'X-12',
      objectId: null,
      at: 1500,
      actor: { kind: 'manager' },
      kind: 'edited',
      body: { fields: ['body'] },
    },
  ]

  const talkOnly = filterTalkEvents(events)
  assert.equal(talkOnly.length, 5)

  const rows = buildIssueTalkRows(discussion, talkOnly)
  assert.deepEqual(
    rows.map((row) =>
      row.kind === 'talk'
        ? row.id
        : row.kind === 'discussion'
          ? `fold:${row.objectId}:${row.count}`
          : row.event.kind,
    ),
    ['comment:c-long', 'fold:D-40:2', 'user_words', 'comment:c-from-x10', 'comment:c-old'],
  )
  // 长评论未截断，且没有因事件和 discussion 同时存在而重复
  assert.equal(rows[0].kind, 'talk')
  assert.equal(rows[0].text, longBody)
  assert.equal(rows[3].kind, 'talk')
  assert.deepEqual(rows[3].via, { mergedFrom: 'X-10' })
  assert.equal(rows[4].kind, 'talk')
  assert.equal(rows[4].text, '更早的评论（不在当前时间线分页里）')
})

test('issue 讨论 Markdown 预处理：支持条目编号与裸链接，代码块内保持原样', () => {
  const source = [
    '详见 #D-15 与 https://example.invalid/path',
    '```ts',
    'const url = "https://example.invalid/in-code #D-15"',
    '```',
  ].join('\n')
  const rendered = linkify(issueLinks(source, new Set(['D-15']), false), null)
  assert.match(rendered, /\[#D-15\]\(litch-issue:D-15\)/)
  assert.match(rendered, /<https:\/\/example\.invalid\/path>/)
  assert.match(rendered, /const url = "https:\/\/example\.invalid\/in-code #D-15"/)
})

test('issue 第二版正文折叠块：无正文无不同原话时不显示，原话与标题或正文相同时不重复', () => {
  assert.equal(issueBodySection({ title: '标题', body: '  \n ' }), null)
  assert.equal(
    issueBodySection({
      title: '标题',
      body: '',
      capture: { raw: '标题', from: 'quick', at: 0, triaged: false },
    }),
    null,
  )
  assert.deepEqual(
    issueBodySection({
      title: '标题',
      body: '正文 **加粗**',
      capture: { raw: '正文 **加粗**', from: 'quick', at: 0, triaged: true },
    }),
    { body: '正文 **加粗**', raw: null },
  )
  assert.deepEqual(
    issueBodySection({
      title: '标题',
      body: '整理后的正文',
      capture: { raw: '用户原始记录\n第二行', from: 'quick', at: 0, triaged: true },
    }),
    { body: '整理后的正文', raw: '用户原始记录\n第二行' },
  )
  assert.deepEqual(
    issueBodySection({
      title: '标题',
      body: '',
      capture: { raw: '标题\n补充原话', from: 'quick', at: 0, triaged: false },
    }),
    { body: null, raw: '标题\n补充原话' },
  )
})

test('issue 来源多选规范化：五类固定排序、去重，未选或全选归一为空数组', () => {
  assert.deepEqual(MANAGER_ISSUE_ORIGINS, ['feishu', 'github', 'user', 'manager', 'other'])
  assert.deepEqual(normalizeOrigins(undefined), [])
  assert.deepEqual(normalizeOrigins([]), [])
  assert.deepEqual(normalizeOrigins(['other', 'feishu', 'other', 'bad']), ['feishu', 'other'])
  assert.deepEqual(normalizeOrigins(['other', 'manager', 'user', 'github', 'feishu']), [])
  // 连续切换：勾选单项、多选、满五项自动回全部、取消末项自动回全部
  assert.deepEqual(toggleOriginSelection([], 'github'), ['github'])
  assert.deepEqual(toggleOriginSelection(['github'], 'feishu'), ['feishu', 'github'])
  assert.deepEqual(toggleOriginSelection(['feishu', 'github', 'user', 'manager'], 'other'), [])
  assert.deepEqual(toggleOriginSelection(['github'], 'github'), [])
})

test('issue 单一来源与经理代建：绝不从外部绑定 sources 推断，原 author 为 manager 且 origin 为 user 判代建', () => {
  assert.equal(issueOriginOf({ origin: 'feishu', sources: ['github'] }), 'feishu')
  assert.equal(issueOriginOf({ sources: ['github'] }), null)
  assert.equal(issueOriginOf({ origin: 'unknown', sources: ['feishu'] }), null)
  assert.equal(issueOriginOf(null), null)

  assert.equal(isManagerProxyOrigin({ author: 'manager', origin: 'user' }), true)
  assert.equal(isManagerProxyOrigin({ author: { kind: 'manager' }, origin: 'user' }), true)
  assert.equal(isManagerProxyOrigin({ author: 'manager', origin: 'manager' }), false)
  assert.equal(isManagerProxyOrigin({ author: 'user', origin: 'user' }), false)
  assert.equal(isManagerProxyOrigin({ author: 'manager' }), false)
})

test('issue 来源聚合计数：完整五类返回合计，旧设备缺失或残缺时返回 null 不伪造数字', () => {
  const baseCounts = {
    waiting: 2,
    stuck: 1,
    active: 3,
    ended: 4,
    none: 0,
    noneNeeds: 0,
    untriaged: 0,
    needsYou: 2,
  }
  assert.deepEqual(
    readOriginCounts({
      ...baseCounts,
      byOrigin: { feishu: 2, github: 1, user: 3, manager: 0, other: 1 },
    }),
    {
      byOrigin: { feishu: 2, github: 1, user: 3, manager: 0, other: 1 },
      all: 7,
    },
  )
  assert.equal(readOriginCounts(baseCounts), null)
  assert.equal(readOriginCounts(null), null)
  assert.equal(
    readOriginCounts({
      ...baseCounts,
      byOrigin: { feishu: 2, github: 1, user: 3, manager: 0 },
    }),
    null,
  )
  assert.equal(
    readOriginCounts({
      ...baseCounts,
      byOrigin: { feishu: -1, github: 1, user: 3, manager: 0, other: 0 },
    }),
    null,
  )
})

test('issue 列表筛选清理：移除旧界面隐藏条件，只保留 text / states / origins / order', () => {
  const legacy = {
    states: ['waiting'],
    origins: ['other', 'feishu'],
    text: '回调',
    order: 'updated',
    needs: 'owned',
    sources: ['github'],
    externalSources: true,
    relatedTo: 'X-12',
    untriaged: true,
  }
  assert.equal(hasLegacyIssueFilters(legacy), true)
  assert.deepEqual(sanitizeIssueListFilter(legacy), {
    states: ['waiting'],
    origins: ['feishu', 'other'],
    text: '回调',
    order: 'updated',
  })
  assert.equal(hasLegacyIssueFilters(sanitizeIssueListFilter(legacy)), false)
  assert.deepEqual(readFilterOrigins(legacy), ['feishu', 'other'])
  assert.deepEqual(patchIssueListFilter(legacy, { origins: undefined }), {
    states: ['waiting'],
    text: '回调',
    order: 'updated',
  })
  assert.deepEqual(
    patchIssueListFilter(legacy, {
      origins: ['feishu', 'github', 'user', 'manager', 'other'],
      states: undefined,
    }),
    { text: '回调', order: 'updated' },
  )
  assert.equal(hasActiveIssueListFilter({ origins: ['feishu'] }), true)
  assert.equal(hasActiveIssueListFilter({ text: 'a' }, { includeSearch: true }), false)
  assert.equal(hasActiveIssueListFilter({ text: '回调' }, { includeSearch: true }), true)
})

test('issue 详情来源编辑：列表排除联动判断、旧设备静默忽略检测与不支持错误识别', () => {
  assert.equal(
    isExcludedByListFilter({ state: 'waiting', origin: 'github' }, { origins: ['feishu'] }),
    true,
  )
  assert.equal(
    isExcludedByListFilter({ state: 'waiting', origin: 'feishu' }, { origins: ['feishu'] }),
    false,
  )
  assert.equal(isExcludedByListFilter({ state: 'waiting' }, { origins: ['feishu'] }), false)
  assert.equal(
    isExcludedByListFilter({ state: 'active', origin: 'feishu' }, { states: ['waiting'] }),
    true,
  )
  assert.equal(
    isExcludedByListFilter({ state: 'ended', origin: 'feishu' }, { states: ['waiting'] }),
    false,
  )

  assert.equal(verifyOriginUpdateResult({ issue: { origin: 'github' } }, 'github'), true)
  assert.equal(verifyOriginUpdateResult({ issue: { origin: 'other' } }, 'github'), false)
  assert.equal(verifyOriginUpdateResult({ issue: {} }, 'github'), false)
  assert.equal(verifyOriginUpdateResult(null, 'github'), false)

  assert.equal(isUnsupportedOriginError({ code: 'unsupported' }), true)
  assert.equal(isUnsupportedOriginError({ code: 'extensionRequired' }), true)
  assert.equal(isUnsupportedOriginError(new Error('network error')), false)
})

test('issue 来源时间线与中英文文案：代建、单改来源 from→to 及多字段编辑', () => {
  const tEn = translator(en, 'en')
  assert.equal(originText('user', t), '由我创建')
  assert.equal(originText('user', tEn), 'Created by me')

  const base = { seq: 1, issueId: 'X-37', objectId: null, at: 0 }
  assert.equal(
    eventLine(
      {
        ...base,
        actor: { kind: 'manager' },
        kind: 'created',
        body: { title: '代建条目', via: 'manager', origin: 'user' },
      },
      t,
    ).text,
    '代你新建了这条 issue',
  )
  assert.equal(
    eventLine(
      {
        ...base,
        actor: { kind: 'manager' },
        kind: 'created',
        body: { title: '代建条目', via: 'manager', origin: 'user' },
      },
      tEn,
    ).text,
    'created this issue on your behalf',
  )
  assert.equal(
    eventLine(
      {
        ...base,
        actor: { kind: 'user' },
        kind: 'edited',
        body: { fields: ['origin'], origin: { from: 'other', to: 'feishu' } },
      },
      t,
    ).text,
    '修改了来源：其他 → 飞书',
  )
  assert.equal(
    eventLine(
      {
        ...base,
        actor: { kind: 'user' },
        kind: 'edited',
        body: { fields: ['origin'], origin: { from: 'other', to: 'feishu' } },
      },
      tEn,
    ).text,
    'changed source: Other → Feishu',
  )
  assert.equal(
    eventLine(
      {
        ...base,
        actor: { kind: 'user' },
        kind: 'edited',
        body: { fields: ['title', 'origin'] },
      },
      t,
    ).text,
    '修改了标题、来源',
  )
})
