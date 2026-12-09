// Prepare 48113994813 attempt 1 的作业快照与人工复核计划，仅保留规划所需的字段。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildRecoveryGraph } from './recovery-graph.mjs'
import { controllerPlan } from './recovery-plan.mjs'

const sha = '2fb7dd792b699a03ca79c2fb344cacb69efec401'
const path = '.github/workflows/release.yml'
const readWorkflow = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const browser = 'gate / tests / gate / browser'
const realEngines = 'gate / tests / real-engines / checks'
const ready = 'gate / tests / native / priority / ready'
const macId = 147646718325
const marker = '##[error]LITCH_RECOVERY_UPSTREAM_FAILURE'
const now = Date.parse('2026-12-08T17:27:00Z')

function snapshot() {
  const identity = { run_id: 48113994813, head_sha: sha, run_attempt: 1, status: 'completed' }
  const repository = { full_name: 'slovx2/litch' }
  const jobs = [
    [147646345369, 'candidate', 'success'],
    [147646718048, 'desktop-windows', 'success'],
    [147646718320, 'adapter', 'success'],
    [macId, 'desktop-macos', 'cancelled'],
    [147646718432, 'cha', 'success'],
    [147646718683, 'gate / impact', 'success'],
    [147646718724, 'android', 'success'],
    [147646718844, 'gate / mobile-static', 'success'],
    [147646919231, 'gate / tests / source', 'success'],
    [147647154476, 'gate / tests / adapters-linux (ubuntu-24.04, platform)', 'success'],
    [147647154498, 'gate / tests / computer-use-windows', 'success'],
    [147647154508, 'gate / tests / opencode', 'success'],
    [147647154539, 'gate / tests / adapters-linux (ubuntu-24.04, claude)', 'success'],
    [147647154675, 'gate / tests / dsh', 'success'],
    [147647155265, ready, 'failure'],
    [147647155314, 'gate / tests / gate / unit', 'success'],
    [147647155454, 'gate / tests / gate / mobile-static', 'success'],
    [147647155486, 'gate / tests / gate / protocol-fixtures', 'success'],
    [147647155525, 'gate / tests / gate / unit-claude (1)', 'success'],
    [147647155728, 'gate / tests / gate / client / checks', 'success'],
    [147647155770, 'gate / tests / gate / windows / windows', 'success'],
    [147647155845, 'gate / tests / gate / unit-claude (2)', 'success'],
    [147647157299, 'gate / tests / client-unit', 'skipped'],
    [147647157801, 'gate / tests / mobile-build', 'skipped'],
    [147647158124, browser, 'skipped'],
    [147647159488, 'gate / tests / mobile', 'skipped'],
    [147657718911, 'gate / tests / gate / report', 'success'],
    [147657881575, 'gate / tests / adapters', 'failure'],
    [147657884796, 'gate / tests / adapters-macos', 'skipped'],
    [147657886525, 'gate / tests / native / checks', 'skipped'],
    [147657979246, realEngines, 'success'],
    [147661774247, 'gate / tests / report', 'failure'],
    [147661968014, 'gate / result', 'skipped'],
    [147661970162, 'ios-testflight', 'skipped'],
    [147661970342, 'seal', 'skipped'],
  ].map(([id, name, conclusion]) => ({
    ...identity,
    id,
    name,
    conclusion,
    runner_name: null,
    runner_id: id === macId ? 0 : null,
    labels: id === macId ? ['macos-15'] : [],
    steps: [],
  }))
  const evidence = {
    [macId]: {
      annotations: [
        {
          annotation_level: 'failure',
          message: 'The job was not acquired by Runner of type hosted even after multiple attempts',
        },
      ],
    },
  }
  // 从复核计划重建用于分类的固定标记，不保存步骤日志原文或 runner 标识。
  for (const [id, number, name, text] of [
    [147647155265, 4, '同候选签名成功后再申请Mac', `${marker}_JOB:${macId}`],
    [147657881575, 2, '阻断失败的上游', marker],
    [147661774247, 5, '阻断失败的上游', marker],
  ]) {
    jobs.find((job) => job.id === id).steps = [{ number, name, conclusion: 'failure' }]
    evidence[id] = { stepLog: { number, complete: true, text } }
  }
  return {
    run: {
      ...identity,
      id: identity.run_id,
      repository,
      head_repository: repository,
      path,
      event: 'workflow_dispatch',
      conclusion: 'failure',
      created_at: '2026-12-08T17:05:24Z',
      updated_at: '2026-12-08T17:26:58Z',
    },
    jobs,
    evidence,
    activeMac: [],
    sourceBinding: {
      matched: true,
      sha,
      trustedSha: '93db591c5a349bfedbc0aaa44bab13efbda8eb39',
      digest: '66963f1895e8721a57a2ccf890537ede6f9e4762a40d6e2d94627cb9e17c641d',
    },
  }
}

test('Prepare 首轮静态关闭的浏览器调用不扩大签名恢复闭包，复用已通过的真实引擎', () => {
  const value = snapshot()
  const graph = buildRecoveryGraph(path, value.jobs, readWorkflow)
  const plan = controllerPlan(value, readWorkflow, { now })
  assert.equal(plan.decision, 'eligible', plan.reason)
  assert.equal(plan.automatic, false)
  assert.equal(plan.dependencyClosureVerified, true)
  assert.deepEqual(plan.roots, [
    { id: macId, name: 'desktop-macos', reason: 'hosted-runner-not-acquired' },
  ])
  assert.deepEqual(plan.request, { kind: 'failed-jobs' })
  assert.deepEqual(
    plan.closure.map(({ name }) => name),
    [
      'gate / tests / adapters',
      ready,
      'gate / tests / native / checks',
      'gate / tests / adapters-macos',
      'gate / tests / report',
      'gate / result',
      'desktop-macos',
      'ios-testflight',
      'seal',
    ],
  )
  assert.deepEqual(
    plan.preservedJobs.map(({ id }) => id),
    value.jobs.filter((job) => job.conclusion === 'success').map(({ id }) => id),
  )
  assert.equal(plan.preservedJobs.find(({ name }) => name === realEngines)?.id, 147657979246)
  assert.equal(graph.nodes.find(({ name }) => name === browser)?.actual?.conclusion, 'skipped')
  assert.ok(graph.nodes.find(({ name }) => name === ready)?.ancestors.includes('desktop-macos'))
})

test('条件未知或占位证据不完整时仍阻断 Prepare 恢复', () => {
  const full = '.github/workflows/full.yml'
  const ci = '.github/workflows/ci.yml'
  for (const [file, from, to] of [
    [full, 'include-browser: false', 'include-browser: true'],
    [full, 'include-browser: false', "include-browser: 'false'"],
    [full, 'include-browser: false', 'include-browser: ${{ inputs.run-ci }}'],
    [ci, "if: ${{ toJSON(inputs.include-browser) != 'false' }}", 'if: ${{ !cancelled() }}'],
  ]) {
    const read = (path) => {
      const source = readWorkflow(path)
      if (path !== file) return source
      assert.ok(source.includes(from))
      return source.replace(from, to)
    }
    const plan = controllerPlan(snapshot(), read, { now })
    assert.equal(plan.decision, 'blocked')
    assert.equal(plan.reason, 'would-repeat-successful-work')
  }
  const value = snapshot()
  value.jobs = value.jobs.filter((job) => job.name !== browser)
  assert.equal(controllerPlan(value, readWorkflow, { now }).reason, 'would-repeat-successful-work')
  const inconsistent = snapshot()
  const placeholder = inconsistent.jobs.find((job) => job.name === browser)
  placeholder.steps = [{ number: 1, name: 'Set up job', conclusion: 'success' }]
  assert.equal(
    controllerPlan(inconsistent, readWorkflow, { now }).reason,
    'would-repeat-successful-work',
  )
})

test('静态条件与浏览器子作业冲突时仍保留依赖并阻断 Prepare 恢复', () => {
  for (const keepPlaceholder of [false, true]) {
    const value = snapshot()
    const placeholder = value.jobs.find((job) => job.name === browser)
    if (!keepPlaceholder) value.jobs = value.jobs.filter((job) => job !== placeholder)
    value.jobs.push({
      ...placeholder,
      id: 147647158125,
      name: `${browser} / priority / ready`,
      conclusion: 'success',
      runner_name: '测试 runner',
      runner_id: 1,
    })
    const plan = controllerPlan(value, readWorkflow, { now })
    assert.equal(plan.decision, 'blocked')
    assert.equal(plan.reason, 'would-repeat-successful-work')
  }
})
