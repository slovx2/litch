// 设备主线程热路径的耗时：经理看板摘要、工作线、列会话、建议列表。
// 先构建 device；node scripts/bench-device-hotpaths.mjs [轮数] [输出JSON]
// 规模按一台真实的远程设备取：6 个经理、每个 60 条工作线、每个会话带约 75 KB 的动态工具清单、
// 每个经理 70 个看板对象、57 张建议卡、58 个工作树。全部在 treeRig 的临时目录里，用假引擎。
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'

// 对比修改前后时用 DEVICE_DIST 指向另一份构建产物
const dist = process.env.DEVICE_DIST ?? new URL('../packages/device/dist', import.meta.url).pathname
const { MANAGER_DEFAULT_CONTACT, MANAGER_DEFAULT_DISPATCH } = await import(
  `${dist}/packages/protocol/src/manager.mjs`
)
const { treeRig } = await import(`${dist}/packages/device/test/tree-kit.mjs`)

const rounds = Number(process.argv[2] ?? 5)
const MANAGERS = 6
const LINES = 60
const env = treeRig()
const owner = env.device.managers
const tree = env.device.sessionTree
owner.kick = () => {}
const tool = (i) => ({
  name: `tool${i}`,
  description: 'd'.repeat(1800),
  inputSchema: {
    type: 'object',
    properties: { a: { type: 'string', description: 'x'.repeat(300) } },
  },
})
const tools = [
  {
    type: 'namespace',
    name: 'litch_sessions',
    tools: Array.from({ length: 18 }, (_, i) => tool(i)),
  },
  {
    type: 'namespace',
    name: 'litch_browser',
    tools: Array.from({ length: 18 }, (_, i) => tool(i)),
  },
]
const now = Math.floor(Date.now() / 1000)
let threadCount = 0
const addThread = (id, extra = {}) => {
  env.pi.threads.push({
    id,
    updatedAt: now - threadCount++,
    cwd: env.stateDir,
    preview: '工作',
    ...extra,
  })
  tree.store.setTools(id, tools)
}
for (let m = 0; m < MANAGERS; m++) {
  const manager = {
    id: `m${m}`,
    threadId: `manager-${m}`,
    name: `经理 ${m}`,
    cwd: env.stateDir,
    harness: 'pi',
    model: null,
    effort: null,
    scope: '',
    template: 'blank',
    rules: '',
    dispatch: { ...MANAGER_DEFAULT_DISPATCH },
    contact: { ...MANAGER_DEFAULT_CONTACT, desktopNotification: false },
    status: 'active',
    createdAt: 1,
    updatedAt: 1,
    endedAt: null,
    pendingDecisions: 0,
    runningLines: 0,
    latestActivity: null,
  }
  owner.store.saveManager(manager)
  addThread(manager.threadId)
  for (let i = 0; i < LINES; i++) {
    const threadId = `line-${m}-${i}`
    tree.store.addLineage({
      threadId,
      parentThreadId: manager.threadId,
      harness: 'pi',
      kind: 'fresh',
      origin: 'model',
      title: `工作线 ${i}`,
      prompt: '隔离工作线',
      wakeParent: false,
      createdAt: now - i,
      proposalId: null,
    })
    addThread(threadId)
    owner.lines.snapshots.set(threadId, {
      id: threadId,
      name: `工作线 ${i}`,
      cwd: join(env.stateDir, 'repo', `line-${m}-${i}`),
      status: { type: 'idle' },
    })
    owner.store.saveReport(threadId, {
      text: '完成。\n没验：真实环境'.repeat(20),
      at: now - i,
      turnId: 't',
      status: 'completed',
    })
  }
  for (let i = 0; i < 70; i++)
    owner.writer.tool(manager.id, 'add', {
      kind: 'decision',
      decision: { title: `决策 ${i}`, background: '背景'.repeat(400) },
    })
}
for (let i = 0; i < 57; i++)
  tree.store.addProposal({
    id: `p${i}`,
    threadId: `line-${i % MANAGERS}-${i % LINES}`,
    title: `建议 ${i}`,
    prompt: '做点事'.repeat(150),
    harness: 'pi',
    model: null,
    cwd: env.stateDir,
    kind: 'fresh',
    wakeParent: false,
    createdAt: now - i,
    expiresAt: now + 86400 * 7,
    offer: false,
    background: '背景'.repeat(150),
  })
const worktrees = new DatabaseSync(join(env.stateDir, 'worktrees.sqlite'))
const insertTree = worktrees.prepare(
  `INSERT INTO worktrees(id, source_root, path, branch, base_ref, base_commit, owner_thread_id, state, created_at, updated_at)
   VALUES(?, ?, ?, ?, 'main', 'abc', ?, 'active', ?, ?)`,
)
for (let i = 0; i < 58; i++)
  insertTree.run(
    `w${i}`,
    join(env.stateDir, 'repo'),
    join(env.stateDir, 'wt', `w${i}`),
    `b${i}`,
    `other-${i}`,
    i,
    i,
  )
worktrees.close()
tree.read = async (id) => ({ thread: { id, status: { type: 'idle' }, cwd: env.stateDir } })

const client = env.connect()
await client.initialize([
  'harness',
  'deviceWorkspaces',
  'sessionTree',
  'clientTools',
  'suggestionInbox',
  'litchManager',
])
const times = {}
const measure = async (name, run) => {
  const start = performance.now()
  await run()
  ;(times[name] ??= []).push(performance.now() - start)
}
for (let round = 0; round < rounds; round++) {
  await measure('board/summary ×6', async () => {
    for (let m = 0; m < MANAGERS; m++) owner.paging.summary(`m${m}`)
  })
  await measure('lines/read ×6', async () => {
    for (let m = 0; m < MANAGERS; m++)
      await owner.call('litch/manager/lines/read', { managerId: `m${m}` }, true, true)
  })
  await measure('thread/list 50', async () => {
    const page = await client.call('thread/list', { limit: 50 })
    if (page.data.length !== 50) throw new Error(`thread/list 只回了 ${page.data.length} 行`)
  })
  await measure('suggestions/list', () => client.call('litch/suggestions/list', {}))
}
const report = Object.fromEntries(
  Object.entries(times).map(([name, list]) => {
    const sorted = [...list].sort((a, b) => a - b)
    return [
      name,
      { median: +sorted[Math.floor(sorted.length / 2)].toFixed(1), first: +list[0].toFixed(1) },
    ]
  }),
)
console.log(JSON.stringify(report, null, 2))
if (process.argv[3]) writeFileSync(process.argv[3], JSON.stringify(report, null, 2))
void env.close()
process.exit(0)
