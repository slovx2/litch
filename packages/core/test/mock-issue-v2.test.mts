// 模拟核心的 issue 第二版：经通道的命令与看板话题，桌面、手机预览看到的就是这一份。
import assert from 'node:assert/strict'
import test from 'node:test'
import { createMockCore } from '../src/mock/mock-core.mjs'
import type { ManagerBoardTopicView } from '../src/model-manager.mjs'
import type { ManagerIssueItemHead } from '../src/model-manager-issue-v2.mjs'
import { fakeClock } from './helpers.mjs'

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function open(managerIssueV2: boolean) {
  const time = fakeClock()
  const core = createMockCore({ clock: time.clock, chunkMs: 0, managerIssueV2 })
  const signal = new AbortController().signal
  let board: ManagerBoardTopicView | undefined
  const stop = core.subscribe(
    { kind: 'managerBoard', deviceId: 'local', managerId: 'm1' },
    {
      snapshot: (value) => {
        board = value as ManagerBoardTopicView
      },
      delta: (ops) => {
        board = (ops.at(-1) as { view: ManagerBoardTopicView }).view
      },
      error: (error) => {
        throw error
      },
    },
  )
  const run = (name: string, params: Record<string, unknown> = {}) =>
    core.command(name as never, { deviceId: 'local', managerId: 'm1', ...params } as never, signal)
  return { time, run, stop, board: () => board }
}

test('模拟核心默认不宣告第二版：第二版命令回 unsupported', async () => {
  const f = open(false)
  try {
    assert.equal(f.board()?.features.issueV2, undefined)
    await assert.rejects(f.run('managers.issues.query'), /older|旧/)
  } finally {
    f.stop()
  }
})

test('打开第二版示例：看板话题带分组列表，快速记录经通道出现在进行中', async () => {
  const f = open(true)
  try {
    assert.equal(f.board()?.features.issueV2, true)
    await f.run('managers.issues.query')
    await flush()
    const list = f.board()?.issuesV2?.list
    assert.ok(list)
    assert.deepEqual(
      new Set(list.groups.waiting.entries.map((one) => one.id)),
      new Set(['X-12', 'X-15', 'X-16']),
    )
    assert.ok((list.counts?.ended ?? 0) > 30)
    const result = (await f.run('managers.issue.capture', {
      text: '记一下',
      from: 'composer',
    })) as {
      id: string
    }
    assert.ok(f.board()?.issuesV2?.list.groups.active.entries.some((one) => one.id === result.id))
  } finally {
    f.stop()
  }
})

test('条目页：第二版设备上决策卡头带归属，按 issue 分组时同组相邻，按 issue 筛选含相关', async () => {
  const f = open(true)
  try {
    const page = async (extra: Record<string, unknown>) =>
      (
        (await f.run('managers.issues.list', {
          kinds: ['decision'],
          order: 'newest',
          ...extra,
        })) as { page: { entries: ManagerIssueItemHead[] } }
      ).page.entries
    const grouped = await page({ groupBy: 'issue' })
    const owners = grouped.map((one) => one.issue ?? 'none')
    // 同一组的条目相邻
    for (const owner of new Set(owners)) {
      const at = owners.map((one, index) => (one === owner ? index : -1)).filter((one) => one >= 0)
      assert.equal(at.at(-1)! - at[0]! + 1, at.length)
    }
    const d15 = grouped.find((one) => one.id === 'D-15')
    assert.equal(d15?.issue, 'X-12')
    assert.equal(d15?.issueTitle, '登录后跳回首页')
    assert.deepEqual(d15?.relatedIssues, ['X-16'])
    const related = await page({ issue: 'X-16' })
    assert.deepEqual(
      related.map((one) => one.id),
      ['D-15'],
    )
    const none = await page({ issue: 'none' })
    assert.deepEqual(new Set(none.map((one) => one.id)), new Set(['D-12', 'D-17']))
  } finally {
    f.stop()
  }
})
