import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { checkNightly, checkVersion, releasePolicy } from './release-policy.mjs'

const sha = 'a'.repeat(40)
const nightly = { id: 123, conclusion: 'failure', html_url: 'https://example.test/run/123' }
const input = { nightly, sha, blockers: [] }
test('夜间未知首次接入警告，失败必须拦，已知问题不能被绿灯掩盖', () => {
  assert.match(checkNightly({ ...input, nightly: null }), /首次接入/)
  assert.throws(() => checkNightly(input), /须同 SHA/)
  assert.throws(
    () =>
      checkNightly({
        ...input,
        nightly: { ...nightly, conclusion: 'success' },
        blockers: [{ html_url: 'issue' }],
      }),
    /release-blocker/,
  )
  assert.match(checkNightly({ ...input, fullPassed: { html_url: 'full' } }), /完整 Full 已通过/)
})
test('分诊必须属于这个候选与这次夜间，含理由且维护者已关闭', () => {
  const record = {
    nightlyRun: 123,
    candidateSha: sha,
    disposition: 'unrelated',
    reason: '已检查失败的功能与候选变更及依赖均无关联，附独立复现结果。',
  }
  const triage = {
    state: 'closed',
    labels: [{ name: 'nightly-triage' }],
    body: JSON.stringify(record),
    authorized: true,
    html_url: 'issue',
  }
  assert.match(checkNightly({ ...input, triage }), /已分诊/)
  for (const changed of [
    { state: 'open' },
    { authorized: false },
    { labels: [] },
    { body: '{}' },
    { body: JSON.stringify({ ...record, candidateSha: 'b'.repeat(40) }) },
    { body: JSON.stringify({ ...record, nightlyRun: 124 }) },
  ]) {
    assert.throws(() => checkNightly({ ...input, triage: { ...triage, ...changed } }), /须同 SHA/)
  }
})
test('发布版本严格递增，不能覆盖已公开的同版本', () => {
  checkVersion('v0.29.0', 'v0.28.9')
  checkVersion('v1.0.0', 'v0.99.99')
  for (const tag of ['v0.28.1', 'v0.28.2', 'v0.28.3-beta', 'main']) {
    assert.throws(() => checkVersion(tag, 'v0.28.2'))
  }
})

test('0.57.0 的 77 条 Release 历史允许手机单发版，并保持正式版的防倒退检查', async (t) => {
  // 保留 0.57.0 首次 Verify 时 GitHub 返回的顺序，仅留版本政策使用的三个字段。
  const releases = JSON.parse(
    readFileSync(
      new URL('./fixtures/release-policy-v0.57.0-history.json', import.meta.url),
      'utf8',
    ),
  ).map(([tag_name, draft, prerelease]) => ({ tag_name, draft, prerelease }))
  assert.equal(releases.length, 77)
  assert.deepEqual(releases[0], { tag_name: 'v0.56.1-mobile', draft: false, prerelease: false })
  for (const [key, value] of Object.entries({
    GITHUB_REPOSITORY: 'fixture/repo',
    CANDIDATE_SHA: sha,
    TAG: 'v0.57.0',
    GITHUB_STEP_SUMMARY: '',
    NIGHTLY_TRIAGE: '',
  })) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
  let latest = 'v0.56.0'
  let history = releases
  let tagExists = false
  const services = {
    api(path, paginate) {
      if (path.includes('/workflows/full.yml/runs?')) {
        return { workflow_runs: [{ ...nightly, conclusion: 'success' }] }
      }
      if (path.includes('/issues?labels=release-blocker')) return []
      if (path.includes('/git/matching-refs/tags/')) {
        return tagExists ? [{ ref: `refs/tags/${process.env.TAG}` }] : []
      }
      if (path.includes('/commits/')) return { sha }
      if (path.endsWith('/releases/latest')) return { tag_name: latest }
      if (path.includes('/releases?')) {
        assert.equal(paginate, true)
        return history
      }
      throw new Error(`意外请求：${path}`)
    },
  }
  await releasePolicy({ allowMissingTag: true }, services)
  tagExists = true
  await releasePolicy({}, services)

  latest = 'v0.56.1-mobile'
  await assert.rejects(releasePolicy({}, services), /正式发布只接受.*v0\.56\.1-mobile/)
  latest = 'v0.56.0'
  const published = (tag_name) => ({ tag_name, draft: false, prerelease: false })
  history = [published('v0.58.0-mobile'), ...releases]
  await releasePolicy({}, services)
  history = [published('v0.58.0'), ...releases]
  await assert.rejects(releasePolicy({}, services), /早于最新版 v0\.58\.0/)
  history = [published('v0.57.0'), ...releases]
  await assert.rejects(releasePolicy({}, services), /已经公开/)
  history = [published('v0.58.0-unknown'), ...releases]
  await assert.rejects(releasePolicy({}, services), /正式发布只接受.*v0\.58\.0-unknown/)
  history = releases
  process.env.TAG = 'v0.57.1-mobile'
  await assert.rejects(releasePolicy({}, services), /正式发布只接受.*v0\.57\.1-mobile/)
})

test('修复版政策不查询夜间，仍重查blocker与正式基线；没有patch证明不能借环境变量绕过', async (t) => {
  const { releasePolicy } = await import('./release-policy.mjs')
  for (const [key, value] of Object.entries({
    GITHUB_REPOSITORY: 'fixture/repo',
    CANDIDATE_SHA: sha,
    TAG: '',
    GITHUB_STEP_SUMMARY: '',
    RELEASE_MODE: 'patch',
  })) {
    const old = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
  }
  const gate = { mode: 'patch', baseline: { tag: 'v0.30.0', candidateVersion: '0.30.1' } }
  const calls = []
  let blockers = []
  const services = {
    api(path) {
      calls.push(path)
      assert.match(path, /issues\?labels=release-blocker/)
      return blockers
    },
    verifyPatchBase(input) {
      assert.equal(input.expected, gate.baseline)
      assert.equal(input.branch, 'release/0.30.1')
      return { url: 'release', commits: [sha] }
    },
  }
  assert.match(await releasePolicy({ gate, branch: 'release/0.30.1' }, services), /不依赖夜间分诊/)
  assert.equal(calls.length, 1)
  blockers = [{ number: 1 }]
  await assert.rejects(releasePolicy({ gate }, services), /release-blocker/)
  await assert.rejects(releasePolicy({}, services), /issues/)
})

test('显式手动绕过不查询检查门禁，仍拒绝标签SHA错配和覆盖已公开版本', async (t) => {
  const { releasePolicy } = await import('./release-policy.mjs')
  const { gateBypass } = await import('./ci/gate-bypass.mjs')
  const context = { repository: 'fixture/repo', sha, runId: 42, attempt: 1 }
  for (const [key, value] of Object.entries({
    GITHUB_REPOSITORY: context.repository,
    CANDIDATE_SHA: sha,
    TAG: 'v1.2.3',
  })) {
    const old = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
  }
  const gate = gateBypass(context, {
    BYPASS_GATE: 'true',
    BYPASS_REASON: '本地检查通过',
    GITHUB_ACTOR: 'maintainer',
  })
  let actualSha = sha
  let published = false
  const services = {
    api(path) {
      if (path.includes('matching-refs')) return [{ ref: 'refs/tags/v1.2.3' }]
      if (path.includes('/commits/')) return { sha: actualSha }
      if (path.includes('/releases?')) return published ? [{ tag_name: 'v1.2.3' }] : []
      throw new Error(`不应访问检查门禁：${path}`)
    },
  }
  const input = { gate, candidateFull: { run: { id: 42, run_attempt: 1 } } }
  assert.match(await releasePolicy(input, services), /手动绕过/)
  actualSha = 'b'.repeat(40)
  await assert.rejects(releasePolicy(input, services), /标签已移动/)
  actualSha = sha
  published = true
  await assert.rejects(releasePolicy(input, services), /已经公开/)
})
