// issue V2 单一来源（X-37）：筛选规范化、旧字段清理、计数读取、经理代建判定、更新回包校验与双语时间线文案。
// 跑法：npm run test --prefix packages/ui
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'

const loadUiModule = async (rel) => {
  const bundle = await build({
    entryPoints: [new URL(rel, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    alias: { '@litch/core': new URL('../../core/src/index.mts', import.meta.url).pathname },
  })
  return import(
    `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
  )
}

const {
  MANAGER_ISSUE_ORIGINS,
  activeV2FilterCount,
  hasLegacyIssueFilters,
  isExcludedByListFilter,
  isManagerProxyOrigin,
  issueOriginOf,
  isUnsupportedOriginError,
  normalizeOrigins,
  patchIssueListFilter,
  readFilterOrigins,
  readOriginCounts,
  sanitizeIssueListFilter,
  toggleOriginSelection,
  verifyIssueOriginUpdate,
} = await loadUiModule('../src/manager/issue-v2/origin.ts')
const { eventText, issueOriginText } = await loadUiModule('../src/manager/issue-v2/text.ts')
const { translator } = await import('../src/i18n/index.ts')

const zh = translator('zh-CN')
const en = translator('en')

test('来源多选按五类固定排序去重；空选与全选均归一为不限', () => {
  assert.deepEqual(normalizeOrigins(['user', 'feishu', 'user', 'invalid']), ['feishu', 'user'])
  assert.deepEqual(normalizeOrigins([]), [])
  assert.deepEqual(normalizeOrigins(MANAGER_ISSUE_ORIGINS), [])

  let picked = toggleOriginSelection([], 'user')
  picked = toggleOriginSelection(picked, 'feishu')
  assert.deepEqual(picked, ['feishu', 'user'])

  // 选满第五项自动归一为空（不限）
  picked = toggleOriginSelection(['feishu', 'github', 'user', 'manager'], 'other')
  assert.deepEqual(picked, [])

  // 取消最后一项也回到全部
  assert.deepEqual(toggleOriginSelection(['github'], 'github'), [])
})

test('清理已下线旧筛选字段，避免旧记忆暗中过滤', () => {
  const legacy = {
    states: ['waiting'],
    needs: 'owned',
    sources: ['github'],
    externalSources: true,
    relatedTo: 'X-12',
    untriaged: true,
    origins: ['feishu'],
    text: '回调',
  }
  assert.equal(hasLegacyIssueFilters(legacy), true)
  const clean = sanitizeIssueListFilter(legacy)
  assert.equal(hasLegacyIssueFilters(clean), false)
  assert.deepEqual(clean, {
    states: ['waiting'],
    origins: ['feishu'],
    text: '回调',
    order: 'attention',
  })
  assert.deepEqual(readFilterOrigins(clean), ['feishu'])
  assert.equal(activeV2FilterCount(clean), 2)
  assert.equal(activeV2FilterCount(clean, { includeSearch: true }), 3)

  const cleared = patchIssueListFilter(legacy, { origins: undefined, states: undefined })
  assert.deepEqual(cleared, { text: '回调', order: 'attention' })
  assert.equal(activeV2FilterCount(cleared), 0)
})

test('issueOriginOf 不从外部绑定 sources 推断；经理代建仅在 author=manager 且 origin=user 时成立', () => {
  assert.equal(issueOriginOf({ sources: ['feishu'] }), null)
  assert.equal(issueOriginOf({ origin: 'unknown' }), null)
  assert.equal(issueOriginOf({ origin: 'github' }), 'github')

  assert.equal(isManagerProxyOrigin({ author: { kind: 'manager' }, origin: 'user' }), true)
  assert.equal(isManagerProxyOrigin({ author: 'manager', origin: 'user' }), true)
  assert.equal(isManagerProxyOrigin({ author: { kind: 'user' }, origin: 'user' }), false)
  assert.equal(isManagerProxyOrigin({ author: { kind: 'manager' }, origin: 'manager' }), false)
})

test('readOriginCounts 仅在五项完整时求和，缺失或不全返回 null 不伪造数字', () => {
  assert.equal(readOriginCounts(null), null)
  assert.equal(
    readOriginCounts({ waiting: 2, stuck: 1, active: 3, ended: 1, none: 0, needsYou: 2 }),
    null,
  )
  assert.equal(
    readOriginCounts({
      waiting: 2,
      stuck: 1,
      active: 3,
      ended: 1,
      none: 0,
      needsYou: 2,
      byOrigin: { feishu: 2, github: 1 },
    }),
    null,
  )
  assert.deepEqual(
    readOriginCounts({
      waiting: 2,
      stuck: 1,
      active: 3,
      ended: 1,
      none: 0,
      needsYou: 2,
      byOrigin: { feishu: 2, github: 2, user: 2, manager: 2, other: 1 },
    }),
    {
      byOrigin: { feishu: 2, github: 2, user: 2, manager: 2, other: 1 },
      all: 9,
    },
  )
})

test('详情修改来源后按当前列表筛选准确判定联动状态，并校验 update 回包防旧设备静默忽略', () => {
  const filter = { origins: ['feishu', 'user'] }
  assert.equal(isExcludedByListFilter({ state: 'waiting', origin: 'user' }, filter), false)
  assert.equal(isExcludedByListFilter({ state: 'waiting', origin: 'manager' }, filter), true)
  assert.equal(isExcludedByListFilter({ state: 'waiting', origin: 'manager' }, {}), false)

  assert.equal(verifyIssueOriginUpdate({ issue: { origin: 'manager' } }, 'manager'), true)
  assert.equal(verifyIssueOriginUpdate({ issue: { origin: 'user' } }, 'manager'), false)
  assert.equal(verifyIssueOriginUpdate({ issue: {} }, 'manager'), false)
  assert.equal(verifyIssueOriginUpdate(null, 'manager'), false)

  assert.equal(isUnsupportedOriginError({ code: 'unsupported' }), true)
  assert.equal(isUnsupportedOriginError({ code: 'extensionRequired' }), true)
  assert.equal(isUnsupportedOriginError(new Error('network')), false)
})

test('时间线双语文案支持来源变更 from→to 与经理代建创建事件', () => {
  assert.equal(issueOriginText(zh, 'user'), '由我创建')
  assert.equal(issueOriginText(en, 'user'), 'Created by me')

  const originEdited = {
    seq: 10,
    issueId: 'X-106',
    objectId: null,
    at: 0,
    actor: { kind: 'user' },
    kind: 'edited',
    body: { fields: ['origin'], origin: { from: 'user', to: 'manager' } },
  }
  assert.equal(eventText(zh, originEdited), '修改了来源：由我创建 → 由经理创建')
  assert.equal(eventText(en, originEdited), 'changed source: Created by me → Created by manager')

  const editedWithoutDetail = {
    ...originEdited,
    body: { fields: ['title', 'origin'] },
  }
  assert.equal(eventText(zh, editedWithoutDetail), '修改了标题、来源')
  assert.equal(eventText(en, editedWithoutDetail), 'edited title, source')

  const proxyCreated = {
    seq: 1,
    issueId: 'X-106',
    objectId: null,
    at: 0,
    actor: { kind: 'manager' },
    kind: 'created',
    body: { title: '日报汇总', via: 'manager', origin: 'user' },
  }
  assert.equal(eventText(zh, proxyCreated), '代你新建了这条 issue')
  assert.equal(eventText(en, proxyCreated), 'created this issue on your behalf')
})
