import assert from 'node:assert/strict'
import test from 'node:test'
import { tsImport } from 'tsx/esm/api'

const { managerCatalogsForStep, managerFieldStep, managerStepError, managerTabTarget } =
  await tsImport('../src/manager/form-steps.ts', import.meta.url)

const invalid = { cwd: '', harnessReady: false, maxRunningLines: 0 }

test('经理新建：基本信息可全空，不提前校验运行环境和任务分配', () => {
  assert.equal(managerStepError('basic', invalid), null)
})

test('经理向导只等待本步骤会用到且可查询的模型清单', () => {
  const ready = { own: true, line: true }
  assert.deepEqual(managerCatalogsForStep('basic', false, ready), [])
  assert.deepEqual(managerCatalogsForStep('runtime', false, ready), ['own'])
  assert.deepEqual(managerCatalogsForStep('dispatch', false, ready), ['own', 'line'])
  assert.deepEqual(managerCatalogsForStep('runtime', true, ready), [])
  assert.deepEqual(managerCatalogsForStep('dispatch', true, ready), ['line'])
  assert.deepEqual(managerCatalogsForStep('runtime', false, { ...ready, own: false }), [])
  assert.deepEqual(managerCatalogsForStep('dispatch', true, { ...ready, line: false }), [])
})

test('经理运行环境：目录与可用 harness 缺一不可，不校验下一步的并行数', () => {
  for (const input of [invalid, { ...invalid, harnessReady: true }])
    assert.equal(managerStepError('runtime', input), 'manager.cwdRequired')
  assert.equal(managerStepError('runtime', { ...invalid, cwd: '/repo' }), 'manager.harnessRequired')
  assert.equal(
    managerStepError('runtime', { ...invalid, cwd: '  ', harnessReady: true }),
    'manager.cwdRequired',
  )
  assert.equal(managerStepError('runtime', { ...invalid, cwd: '/repo', harnessReady: true }), null)
})

test('目录支持目标设备 home，拒绝相对目录；错误字段能返回前一步', () => {
  for (const cwd of ['~', '~/project', '/repo', 'C:\\repo', '\\\\server\\share'])
    assert.equal(managerStepError('runtime', { ...invalid, cwd, harnessReady: true }), null)
  for (const cwd of ['project', './project', '~other/project'])
    assert.equal(
      managerStepError('runtime', { ...invalid, cwd, harnessReady: true }),
      'manager.cwdAbsolute',
    )
  for (const field of ['cwd', 'harness', 'model', 'effort', 'permission'])
    assert.equal(managerFieldStep(field), 'runtime')
  for (const field of ['name', 'rules', 'scope', 'firstTask', 'template'])
    assert.equal(managerFieldStep(field), 'basic')
  for (const field of ['dispatch.harness', 'dispatch.maxRunningLines', 'contact.unanswered'])
    assert.equal(managerFieldStep(field), 'dispatch')
  assert.equal(managerFieldStep('unknown'), null)
})

test('经理任务分配：只收正安全整数，保存编辑时不校验只读的运行环境', () => {
  for (const maxRunningLines of [
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ])
    assert.equal(
      managerStepError('dispatch', { ...invalid, maxRunningLines }),
      'manager.updateRequired',
    )
  for (const maxRunningLines of [1, 4, Number.MAX_SAFE_INTEGER])
    assert.equal(managerStepError('dispatch', { ...invalid, maxRunningLines }), null)
})

test('经理编辑页签：方向键循环，Home 与 End 定位首尾，其余键保留原用途', () => {
  assert.equal(managerTabTarget('basic', 'ArrowLeft'), 'dispatch')
  assert.equal(managerTabTarget('dispatch', 'ArrowRight'), 'basic')
  assert.equal(managerTabTarget('basic', 'ArrowRight'), 'runtime')
  assert.equal(managerTabTarget('runtime', 'Home'), 'basic')
  assert.equal(managerTabTarget('runtime', 'End'), 'dispatch')
  assert.equal(managerTabTarget('runtime', 'Tab'), null)
  assert.equal(managerTabTarget('runtime', 'Enter'), null)
})

const {
  agyRulesWillInvalidateCache,
  checkIdleCompact,
  idleCompactDraft,
  isAgyOverlayManager,
  managerEditPatch,
} = await tsImport('../src/manager/idle-compact-draft.ts', import.meta.url)
const savedCompact = { enabled: true, idleMinutes: 50, contextPercent: 70 }
const editable = {
  name: '经理',
  rules: '规则',
  dispatch: {
    harness: null,
    model: null,
    effort: null,
    worktree: true,
    merge: 'manager',
    maxRunningLines: 3,
  },
  contact: { desktopNotification: true, unanswered: 'wait' },
}

test('空闲压缩草稿：越界或空值拦保存；关着时越界值沿用已保存的值', () => {
  const draft = idleCompactDraft(savedCompact)
  assert.deepEqual(checkIdleCompact(draft, savedCompact), {
    minutesOk: true,
    percentOk: true,
    value: savedCompact,
    changed: false,
  })
  for (const minutes of ['56', '4', '', '5.5', 'x']) {
    const check = checkIdleCompact({ ...draft, minutes }, savedCompact)
    assert.equal(check.minutesOk, false, minutes)
    assert.equal(check.value, null)
  }
  assert.equal(checkIdleCompact({ ...draft, percent: '100' }, savedCompact).percentOk, false)
  const off = checkIdleCompact({ enabled: false, minutes: '99', percent: '0' }, savedCompact)
  assert.deepEqual(off, {
    minutesOk: true,
    percentOk: true,
    value: { ...savedCompact, enabled: false },
    changed: true,
  })
  assert.equal(checkIdleCompact({ ...draft, minutes: '45' }, savedCompact).value.idleMinutes, 45)
})

test('经理编辑保存：只改空闲压缩时只发 idleCompact，不重新提交经理规则', () => {
  const next = { ...savedCompact, idleMinutes: 40 }
  assert.deepEqual(managerEditPatch(editable, { ...editable }, next), { idleCompact: next })
  const rules = managerEditPatch(editable, { ...editable, rules: '新规则' }, next)
  assert.deepEqual(rules, { ...editable, rules: '新规则', scope: '', idleCompact: next })
  // 压缩没改：照旧整份发送可编辑字段，不带 idleCompact
  assert.deepEqual(managerEditPatch(editable, { ...editable }, null), { ...editable, scope: '' })
})

test('空闲压缩字段的错误定位到运行环境页签', () => {
  for (const field of ['idleCompact', 'idleCompact.minutes', 'idleCompact.percent'])
    assert.equal(managerFieldStep(field), 'runtime')
})

test('空底座 Antigravity 经理仅在修改系统指令字段时要求 Cache Miss 确认弹窗', () => {
  const overlayAgy = {
    harness: 'agy',
    scope: '',
    rules: '旧规则',
    reset: { mode: 'refresh', current: 'a', applied: 'a', outdated: false, phase: 'idle' },
  }
  const legacyAgy = {
    harness: 'agy',
    scope: '',
    rules: '旧规则',
    reset: { mode: 'replace', current: 'a', applied: 'a', outdated: false, phase: 'idle' },
  }
  const claude = {
    harness: 'claude-code',
    scope: '',
    rules: '旧规则',
    reset: { mode: 'refresh', current: 'a', applied: 'a', outdated: false, phase: 'idle' },
  }
  assert.equal(isAgyOverlayManager(overlayAgy), true)
  assert.equal(isAgyOverlayManager(legacyAgy), false)
  assert.equal(isAgyOverlayManager(claude), false)

  // 空底座 agy 改 rules -> 需要 Cache Miss 弹窗确认
  assert.equal(agyRulesWillInvalidateCache(overlayAgy, '新规则'), true)
  // 空底座 agy 未改 rules（只改名称、空闲压缩、通知或派线参数）-> 直接保存不弹窗
  assert.equal(agyRulesWillInvalidateCache(overlayAgy, '旧规则'), false)
  // 存量旧 agy 经理与 Claude Code 不弹 Cache Miss 弹窗
  assert.equal(agyRulesWillInvalidateCache(legacyAgy, '新规则'), false)
  assert.equal(agyRulesWillInvalidateCache(claude, '新规则'), false)
})
