// 桌面侧栏与经理列表行菜单构建逻辑（row-actions.ts）测试：
// 覆盖经理根、经理工作线、普通会话在对话视图、经理树与全部经理页的有效操作边界。
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { buildRowActions, contextMenuPoint, isManagerActionable, isManagerResetting } = await import(
  '../src/sidebar/row-actions.ts'
)
const { canMentionSession, onMention, subscribeMentionTarget } = await import(
  '../src/composer/drafts.ts'
)

const t = (key, vars) => (vars ? `${key}:${JSON.stringify(vars)}` : key)

const onlineDevice = {
  connection: 'online',
  organizable: true,
  sessionTree: true,
  reportControl: true,
}

const organizer = {
  status: 'ok',
  groups: [
    { id: 'g1', name: '常用' },
    { id: 'g2', name: '排障' },
  ],
}

const workspaces = [
  { id: 'w1', name: '主仓', color: 'blue' },
  { id: 'w2', name: '文档', color: 'violet' },
]

const sections = [{ id: 'sec1', name: '关注' }]

const ids = (actions) => actions.map((item) => item.id)

const baseSummary = {
  pinned: false,
  section: null,
  workspaceId: 'w1',
  lineage: null,
  worktree: null,
  status: 'idle',
}

test('经理根：经理树与全部经理页不依赖未读，且不出置顶/分组/排序/归档/删除；引用仅在可接收输入区时出现', () => {
  for (const surface of ['manager-tree', 'manager-list']) {
    const withQuote = buildRowActions({
      role: 'manager',
      surface,
      device: onlineDevice,
      summary: baseSummary,
      manager: { status: 'active' },
      down: false,
      can: { rename: true, archive: true, remove: true },
      hasUnread: false,
      schedulable: true,
      canQuote: true,
      workspaces,
      sections,
      organizer,
      localGroup: { id: 'g1', name: '常用' },
      place: { index: 1, count: 3 },
      t,
    })
    assert.deepEqual(ids(withQuote), ['quote', 'schedule', 'spawn', 'rename', 'manager-settings'])
    assert.equal(ids(withQuote).includes('manager-end'), false)
    assert.equal(ids(withQuote).includes('archive'), false)
    assert.equal(ids(withQuote).includes('delete'), false)

    const withoutQuote = buildRowActions({
      role: 'manager',
      surface,
      device: onlineDevice,
      summary: baseSummary,
      manager: { status: 'active' },
      down: false,
      can: { rename: true, archive: true, remove: true },
      hasUnread: false,
      schedulable: true,
      canQuote: false,
      workspaces,
      sections,
      organizer,
      localGroup: { id: 'g1', name: '常用' },
      place: { index: 1, count: 3 },
      t,
    })
    assert.deepEqual(ids(withoutQuote), ['schedule', 'spawn', 'rename', 'manager-settings'])
  }
})

test('经理根：对话视图（最近/未读/快捷区）仅保留确有效的本地分组与排序，不出设备置顶/分组/移动/归档/删除', () => {
  const actions = buildRowActions({
    role: 'manager',
    surface: 'chat',
    device: onlineDevice,
    summary: { ...baseSummary, pinned: true, section: { id: 'sec1', name: '关注' } },
    manager: { status: 'active' },
    down: false,
    can: { rename: true, archive: true, remove: true },
    hasUnread: true,
    schedulable: true,
    canQuote: true,
    workspaces,
    sections,
    organizer,
    localGroup: { id: 'g1', name: '常用' },
    place: { index: 1, count: 3 },
    t,
  })
  assert.deepEqual(ids(actions), [
    'markRead',
    'local',
    'unlocal',
    'up',
    'down',
    'quote',
    'schedule',
    'spawn',
    'rename',
    'manager-settings',
  ])
})

test('经理根：已结束、收尾中、重置中、离线、harness 不可用及能力缺失时精确收敛', () => {
  // 已结束（在线）无可用输入区且已读时返回空菜单（隐藏更多按钮），避免空壳
  assert.deepEqual(
    ids(
      buildRowActions({
        role: 'manager',
        surface: 'manager-list',
        device: onlineDevice,
        summary: baseSummary,
        manager: { status: 'ended' },
        down: false,
        can: null,
        hasUnread: false,
        schedulable: true,
        canQuote: false,
        t,
      }),
    ),
    [],
  )

  // 已结束（在线）有可接收输入区且有未读时可标已读与引用
  assert.deepEqual(
    ids(
      buildRowActions({
        role: 'manager',
        surface: 'manager-tree',
        device: onlineDevice,
        summary: baseSummary,
        manager: { status: 'ended' },
        down: false,
        can: null,
        hasUnread: true,
        schedulable: true,
        canQuote: true,
        t,
      }),
    ),
    ['markRead', 'quote'],
  )

  // 重置中（waiting/summarizing/applying）不可派出、改名、定时；设置仍按既有活跃态保留
  for (const phase of ['waiting', 'summarizing', 'applying']) {
    assert.equal(isManagerResetting({ reset: { phase } }), true)
    assert.equal(isManagerActionable({ status: 'active', reset: { phase } }), false)
    assert.deepEqual(
      ids(
        buildRowActions({
          role: 'manager',
          surface: 'manager-tree',
          device: onlineDevice,
          summary: baseSummary,
          manager: { status: 'active', reset: { phase } },
          down: false,
          can: null,
          hasUnread: false,
          schedulable: true,
          canQuote: true,
          t,
        }),
      ),
      ['quote', 'manager-settings'],
    )
  }

  // 离线且已读：经理树无可用项；离线但有未读时可本地标已读
  assert.deepEqual(
    ids(
      buildRowActions({
        role: 'manager',
        surface: 'manager-tree',
        device: { ...onlineDevice, connection: 'offline' },
        summary: baseSummary,
        manager: { status: 'active' },
        down: false,
        can: null,
        hasUnread: false,
        schedulable: true,
        t,
      }),
    ),
    [],
  )
  assert.deepEqual(
    ids(
      buildRowActions({
        role: 'manager',
        surface: 'manager-tree',
        device: { ...onlineDevice, connection: 'offline' },
        summary: baseSummary,
        manager: { status: 'active' },
        down: false,
        can: null,
        hasUnread: true,
        schedulable: true,
        t,
      }),
    ),
    ['markRead'],
  )

  // harness 不可用但设备在线：引用/定时/派出隐藏，设备级经理改名与设置保留（不含破坏性结束）
  assert.deepEqual(
    ids(
      buildRowActions({
        role: 'manager',
        surface: 'manager-tree',
        device: onlineDevice,
        summary: baseSummary,
        manager: { status: 'active' },
        down: true,
        can: null,
        hasUnread: false,
        schedulable: true,
        t,
      }),
    ),
    ['rename', 'manager-settings'],
  )

  // 设备无 sessionTree / 无定时任务能力时隐藏对应项
  assert.deepEqual(
    ids(
      buildRowActions({
        role: 'manager',
        surface: 'manager-tree',
        device: { ...onlineDevice, sessionTree: false },
        summary: baseSummary,
        manager: { status: 'active' },
        down: false,
        can: null,
        hasUnread: false,
        schedulable: false,
        canQuote: true,
        t,
      }),
    ),
    ['quote', 'rename', 'manager-settings'],
  )
})

test('经理工作线：经理树不出组织/排序项，对话视图仅保留本地分组与排序，引用受可接收输入区约束，所属经理结束时隐藏派出与定时', () => {
  const lineSummary = {
    ...baseSummary,
    lineage: { parentId: 'm-thread', reportParent: true },
    worktree: { id: 'wt1', branch: 'litch/line', state: 'active' },
  }
  const inManagerTree = buildRowActions({
    role: 'line',
    surface: 'manager-tree',
    device: onlineDevice,
    summary: lineSummary,
    manager: { status: 'active' },
    down: false,
    can: { rename: true, archive: true, remove: true },
    hasUnread: false,
    schedulable: true,
    canQuote: true,
    workspaces,
    sections,
    organizer,
    localGroup: { id: 'g1', name: '常用' },
    place: { index: 1, count: 3 },
    t,
  })
  assert.deepEqual(ids(inManagerTree), [
    'report',
    'quote',
    'schedule',
    'spawn',
    'detach',
    'worktree-remove',
    'rename',
    'archive',
    'delete',
  ])

  // 无可用输入区或引用自身时，经理工作线也不出 quote
  const withoutQuote = buildRowActions({
    role: 'line',
    surface: 'manager-tree',
    device: onlineDevice,
    summary: lineSummary,
    manager: { status: 'active' },
    down: false,
    can: { rename: true, archive: true, remove: true },
    hasUnread: false,
    schedulable: true,
    canQuote: false,
    t,
  })
  assert.equal(ids(withoutQuote).includes('quote'), false)

  const inChat = buildRowActions({
    role: 'line',
    surface: 'chat',
    device: onlineDevice,
    summary: lineSummary,
    manager: { status: 'ended' },
    down: false,
    can: { rename: true, archive: true, remove: false },
    hasUnread: false,
    schedulable: true,
    canQuote: true,
    workspaces,
    sections,
    organizer,
    localGroup: { id: 'g1', name: '常用' },
    place: { index: 0, count: 2 },
    t,
  })
  assert.deepEqual(ids(inChat), [
    'report',
    'local',
    'unlocal',
    'down',
    'quote',
    'detach',
    'worktree-remove',
    'rename',
    'archive',
  ])
})

test('普通会话：保持全部既有对话树行为（即使 canQuote 为 false 也不改变引用项）', () => {
  const actions = buildRowActions({
    role: 'session',
    surface: 'chat',
    device: onlineDevice,
    summary: baseSummary,
    down: false,
    can: { rename: true, archive: true, remove: true },
    hasUnread: true,
    schedulable: true,
    canQuote: false,
    workspaces,
    sections,
    organizer,
    place: { index: 0, count: 2 },
    t,
  })
  assert.deepEqual(ids(actions), [
    'markRead',
    'pin',
    'group',
    'move',
    'local',
    'down',
    'quote',
    'schedule',
    'spawn',
    'rename',
    'archive',
    'delete',
  ])
})

test('输入区引用预检：复用 onMention 注册，无副作用判定无输入区/自身/跨设备/同设备其他会话', () => {
  let events = 0
  const unsub = subscribeMentionTarget(() => {
    events += 1
  })
  let inserted = 0
  assert.equal(canMentionSession('d1', 'm1'), false)

  const off = onMention(
    () => {
      inserted += 1
      return true
    },
    {
      canAcceptSession: (dev, thread) => dev === 'd1' && thread !== 's1',
    },
  )
  assert.equal(events, 1)
  assert.equal(canMentionSession('d1', 'm1'), true)
  assert.equal(canMentionSession('d1', 's1'), false)
  assert.equal(canMentionSession('d2', 'm1'), false)
  // 预检绝不触发真实插入
  assert.equal(inserted, 0)

  off()
  assert.equal(events, 2)
  assert.equal(canMentionSession('d1', 'm1'), false)
  unsub()
})

test('右键坐标：鼠标用点击点，键盘菜单键落在行下方', () => {
  assert.deepEqual(contextMenuPoint({ clientX: 120, clientY: 80 }, { left: 10, bottom: 50 }), {
    x: 120,
    y: 80,
  })
  assert.deepEqual(contextMenuPoint({ clientX: 0, clientY: 0 }, { left: 10, bottom: 50 }), {
    x: 34,
    y: 50,
  })
})
