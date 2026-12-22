// 模拟核心的 issue 第二版：经通道的命令与看板话题，桌面、手机预览看到的就是这一份。
import assert from 'node:assert/strict'
import test from 'node:test'
import type { ManagerIssueContents } from '../../protocol/src/manager-issue-v2.mjs'
import type {
  ManagerIssueHead,
  ManagerIssuePage,
  ManagerRequestIssueStatus,
} from '../../protocol/src/manager-issues.mjs'
import {
  createMockCore,
  isManagerIssueOrigin,
  isManagerProxyIssue,
  issueOriginTotal,
  MANAGER_ISSUE_ORIGINS,
  type ManagerBoardTopicView,
  type ManagerIssueFilter,
  type ManagerIssueOrigin,
  normalizeIssueFilter,
  sanitizeIssueListFilter,
} from '../src/index.mjs'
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
        })) as { page: { entries: ManagerIssueHead[] } }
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

test('忽略请你做后只匹配已忽略状态，第二版 issue 详情也显示已忽略', async () => {
  const f = open(true)
  try {
    const request = () => f.board()?.board?.requests?.find((one) => one.id === 'R-1')
    const entries = async (status: ManagerRequestIssueStatus) =>
      (
        (await f.run('managers.issues.list', {
          kinds: ['request'],
          statuses: [status],
        })) as { page: ManagerIssuePage }
      ).page.entries
    const before = request()
    assert.ok(before)
    assert.ok((await entries('open')).some((one) => one.id === before.id))
    await f.run('managers.feedback.submit', {
      answers: [],
      requests: [
        {
          requestId: before.id,
          revision: before.revision,
          delivered: false,
          ignored: true,
          text: '',
        },
      ],
    })
    assert.equal(request()?.status, 'replied')
    assert.equal(request()?.response?.ignored, true)
    assert.equal((await entries('ignored')).find((one) => one.id === before.id)?.status, 'ignored')
    for (const status of ['replied', 'open'] as const)
      assert.ok(!(await entries(status)).some((one) => one.id === before.id), status)

    const { contents } = (await f.run('managers.issue.read', { id: 'X-12' })) as {
      contents: ManagerIssueContents
    }
    const head = contents.items.find((one) => one.id === before.id)
    assert.equal(head?.status, 'ignored')
    assert.equal(head?.pending, false)
  } finally {
    f.stop()
  }
})

test('工作线页：看板上的线带归属，与 issue 详情里列的线一致；示例里的线都在看板上', async () => {
  const f = open(true)
  try {
    const lines = f.board()?.board?.lines ?? []
    const of = (id: string) => lines.find((one) => one.threadId === id)
    assert.equal(of('manager-k1')?.issue, 'X-12')
    assert.deepEqual(of('manager-k3')?.relatedIssues, ['X-16'])
    assert.equal(of('manager-k4')?.issue, null)
    assert.equal(of('manager-k9')?.issue, 'none')
    await f.run('managers.issue.watch', { watcher: 'w', ids: ['X-14'] })
    await flush()
    const detail = f.board()?.issuesV2?.details['X-14']?.contents?.lines ?? []
    assert.deepEqual(
      detail.map((one) => one.threadId),
      lines.filter((one) => one.issue === 'X-14').map((one) => one.threadId),
    )
    assert.equal(detail[0]?.title, of(detail[0]!.threadId)?.title)
    // 改归属后工作线页跟着变
    await f.run('managers.issue.move', { object: 'thread:manager-k4', to: 'X-12' })
    await flush()
    assert.equal(
      f.board()?.board?.lines.find((one) => one.threadId === 'manager-k4')?.issue,
      'X-12',
    )
  } finally {
    f.stop()
  }
})

test('条目页组头：列表里没有的 issue（已结束没展开）由核心补读，refs 给出状态与结果', async () => {
  const f = open(true)
  try {
    await f.run('managers.issues.query')
    await f.run('managers.issues.list', { kinds: ['decision'], order: 'newest', groupBy: 'issue' })
    for (let i = 0; i < 5; i++) await flush()
    const refs = f.board()?.issuesV2?.refs ?? {}
    assert.equal(refs['X-8']?.state, 'ended')
    assert.ok(refs['X-8']?.outcome)
    assert.equal(refs['X-12']?.state, 'waiting')
    // 工作线的相关也在里面
    assert.ok(refs['X-16'])
  } finally {
    f.stop()
  }
})

test('详情的外部一节与对话里的编号：X-12 带 GitHub 引用与接单授权，X-15 绑定飞书线程，X-n 可核对', async () => {
  const f = open(true)
  try {
    await f.run('managers.issue.watch', { watcher: 'w', ids: ['X-12', 'X-15'] })
    await flush()
    const x12 = f.board()?.issuesV2?.details['X-12']?.issue
    assert.equal(x12?.externalRefs?.[0]?.url, 'https://github.com/org/repo/issues/108')
    assert.equal(x12?.intakeMandates?.length, 1)
    assert.ok((x12?.discussion.comments[0]?.body.length ?? 0) > 160)
    assert.equal(f.board()?.issuesV2?.details['X-15']?.contents?.feishuThreads.length, 1)
    const resolved = (await f.run('managers.references.resolve', {
      ids: ['X-12', 'X-999', 'D-15'],
    })) as { ids: string[] }
    assert.deepEqual(resolved.ids, ['X-12', 'D-15'])
  } finally {
    f.stop()
  }
})

test('@litch/core 导出来源契约与通道 update(patch.origin) 端到端联动', async () => {
  assert.deepEqual(MANAGER_ISSUE_ORIGINS, ['feishu', 'github', 'user', 'manager', 'other'])
  assert.equal(isManagerIssueOrigin('feishu'), true)
  assert.equal(isManagerIssueOrigin('invalid'), false)
  const filter: ManagerIssueFilter = sanitizeIssueListFilter({
    origins: ['user', 'feishu'],
    externalSources: true,
    untriaged: true,
  })
  assert.deepEqual(normalizeIssueFilter(filter), {
    origins: ['feishu', 'user'],
    order: 'attention',
  })

  const f = open(true)
  try {
    await f.run('managers.issues.query', { filter: { origins: ['user'] } })
    await flush()
    const list = f.board()?.issuesV2?.list
    assert.ok(list?.counts?.byOrigin)
    const total = issueOriginTotal(list.counts.byOrigin)
    assert.ok(total !== null && total > 0)
    const x16 = list.groups.waiting.entries.find((one) => one.id === 'X-16')!
    assert.equal(x16.origin, 'user')
    assert.equal(isManagerProxyIssue(x16), true)

    await f.run('managers.issue.watch', { watcher: 'w', ids: ['X-16'] })
    await flush()
    const detail = f.board()?.issuesV2?.details['X-16']
    assert.ok(detail)
    const nextOrigin: ManagerIssueOrigin = 'other'
    await f.run('managers.issue.update', {
      id: 'X-16',
      revision: detail.issue.revision,
      patch: { origin: nextOrigin },
      why: '改来源测试',
    })
    await flush()
    assert.equal(f.board()?.issuesV2?.details['X-16']?.issue.origin, 'other')
    assert.ok(!f.board()?.issuesV2?.list.groups.waiting.entries.some((one) => one.id === 'X-16'))
  } finally {
    f.stop()
  }
})
