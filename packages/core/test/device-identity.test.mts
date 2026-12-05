import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Manager } from '../../protocol/src/manager.mjs'
import { MANAGER_PAGING_METHOD } from '../../protocol/src/manager-paging.mjs'
import {
  connectChannel,
  createCore,
  createPortPair,
  createReplica,
  createSidebarActivity,
  type DeviceView,
  emptyOrganizer,
  keys,
  localLayout,
  type ManagerView,
  memberState,
  memoryOrganizerStore,
  type OrganizerView,
  openSessionWhenKnown,
  type SessionSummary,
  type SidebarProjections,
  serveChannel,
} from '../src/index.mjs'
import { sampleManagers } from '../src/mock/sample-manager.mjs'
import { fakeDevice, harness } from './fake-device.mjs'
import { fakeOpener, type Handler, RpcFailure } from './fake-server.mjs'
import { thread } from './fixtures.mjs'
import { fakeClock, settle } from './helpers.mjs'

const DEVICE = 'remote'
const INFO = 'runtime/info'
const CATALOG = MANAGER_PAGING_METHOD.catalog

function world() {
  const time = fakeClock()
  const rows: Manager[] = sampleManagers('local', time.clock.now(), 'zh-CN')
    .managers.filter((row) => row.status === 'active')
    .slice(0, 2)
    .map((row) => ({
      ...row,
      threadId: `thread-${row.id}`,
      harness: 'codex',
      contact: { ...row.contact, desktopNotification: false },
    }))
  const fake = fakeDevice([
    harness('codex', {
      threads: rows.map((row) => ({
        ...thread({ id: row.threadId, name: row.name }),
        litchManager: { role: 'manager', managerId: row.id },
      })),
    }),
    harness('pi'),
  ])
  fake.device.extensions = ['harness', 'sessionTree', 'litchManager', 'litchManagerPaging']
  const answer = fake.handlers[INFO]
  assert.ok(answer)
  let info: Handler = answer
  const peer = fakeOpener({
    ...fake.handlers,
    [INFO]: (params) => info(params),
    [CATALOG]: () => ({ managers: rows }),
  })
  const core = createCore({
    version: '0.55.0',
    clock: time.clock,
    organizer: memoryOrganizerStore({
      kind: 'ok',
      file: {
        ...emptyOrganizer(),
        groups: [
          {
            id: 'favorites',
            name: '常用',
            members: rows.map((row) => ({
              kind: 'session',
              deviceId: DEVICE,
              sessionId: row.threadId,
            })),
          },
        ],
      },
    }),
    devices: [
      {
        id: DEVICE,
        name: '远程设备',
        host: 'fake',
        kind: 'ssh',
        target: { kind: 'alias', alias: 'fake' },
        wire: 'green',
        open: peer.open,
      },
    ],
  })
  const [uiPort, corePort] = createPortPair()
  const channel = connectChannel(uiPort)
  const close = serveChannel(corePort, core, { clock: time.clock, frameMs: 0 })
  const activity = createSidebarActivity(channel, time.clock, {
    load: () =>
      rows.map((row) => ({ deviceId: DEVICE, sessionId: row.threadId, at: time.clock.now() })),
    save() {},
  })
  const replica = createReplica(activity.channel, activity)
  const stop = replica.start()
  const step = async (ms = 0) => {
    time.advance(ms)
    // 先送 RPC 和通道消息，再按核心的批次时钟刷新副本。
    await settle()
    time.advance(0)
    await settle()
  }
  return {
    start: async () => {
      core.start()
      await step()
    },
    finish: () => {
      stop()
      activity.channel.close()
      close()
      core.stop()
    },
    step,
    rows,
    store: replica.store,
    respond(handler = answer) {
      info = handler
    },
    device() {
      const device = replica.store.get<DeviceView>(keys.device(DEVICE))
      assert.ok(device)
      return device
    },
    ids: () => replica.store.get<string[]>(keys.managerIds(DEVICE)),
    names: () =>
      (replica.store.get<string[]>(keys.managerIds(DEVICE)) ?? []).map(
        (id) => replica.store.get<ManagerView>(keys.manager(DEVICE, id))?.name,
      ),
    available: () => replica.store.get<boolean | null>(keys.managersAvailable(DEVICE)),
    count: (method: string) => peer.last().seen.filter((call) => call.method === method).length,
    connectionCount: () => peer.servers.length,
    drop: () => peer.last().drop(),
    reconnect: () => channel.command('device.reconnect', { deviceId: DEVICE }),
  }
}

test('首次识别超时，在同一连接补问成功后加载经理目录', async (t) => {
  const w = world()
  t.after(w.finish)
  w.respond(() => undefined)
  await w.start()
  await w.step(30_000)
  assert.equal(w.device().busy, true)
  assert.deepEqual(w.device().harnesses, [], '首次未识别时不能假报原生 Codex')
  assert.equal(w.count(CATALOG), 0)

  w.respond()
  await w.step(1000)
  assert.equal(w.connectionCount(), 1)
  assert.equal(w.count(INFO), 2)
  assert.equal(w.device().mode, 'full')
  assert.equal(w.device().connection, 'online')
  assert.equal(w.device().busy, undefined)
  assert.equal(w.available(), true)
  assert.deepEqual(
    w.ids(),
    w.rows.map(({ id }) => id),
  )
})

test('重连后连续识别超时仍显示响应慢，保留经理和扩展，成功后更新目录', async (t) => {
  const w = world()
  t.after(w.finish)
  await w.start()
  assert.equal(w.ids()?.length, 2)
  const previousNames = w.names()

  w.respond(() => undefined)
  w.drop()
  await w.step()
  await w.step(500)
  assert.equal(w.count(INFO), 1)
  for (const [attempt, delay] of [1000, 2000, 4000].entries()) {
    await w.step(30_000)
    assert.equal(w.device().connection, 'reconnecting')
    assert.equal(w.device().busy, true)
    assert.equal(w.device().mode, 'full')
    assert.equal(w.device().sessionTree, true)
    assert.deepEqual(
      w.device().harnesses.map(({ id }) => id),
      ['codex', 'pi'],
    )
    assert.equal(w.available(), true)
    assert.deepEqual(w.names(), previousNames)
    assert.equal(w.count(CATALOG), 0)
    await w.step(delay - 1)
    assert.equal(w.count(INFO), attempt + 1)
    if (delay === 4000) {
      const manager = w.rows[0]
      assert.ok(manager)
      manager.name = '远程已更新的经理'
      w.respond()
    }
    await w.step(1)
    assert.equal(w.count(INFO), attempt + 2)
  }

  assert.equal(w.connectionCount(), 2)
  assert.equal(w.count(CATALOG), 1)
  assert.equal(w.device().connection, 'online')
  assert.equal(w.device().busy, undefined)
  assert.deepEqual(
    w.names(),
    w.rows.map(({ name }) => name),
  )
})

test('识别超时时从常用和最近打开远程 Codex 经理，仍能找到工作台', async (t) => {
  const w = world()
  t.after(w.finish)
  const manager = w.rows[0]
  assert.ok(manager)

  const expectDestinations = () => {
    const { store } = w
    const organizer = store.get<OrganizerView>(keys.organizer)
    assert.ok(organizer)
    const covered = store.get<string[]>(keys.pinCover(DEVICE))
    const group = localLayout(organizer.groups, [
      {
        deviceId: DEVICE,
        groups: store.get(keys.groups(DEVICE)),
        children: store.get(keys.children(DEVICE)),
        workspaces: store.get(keys.workspaces(DEVICE)),
        covered,
      },
    ]).groups.get('favorites')
    const favorite = group?.visible.find(
      (ref) => ref.kind === 'session' && ref.sessionId === manager.threadId,
    )
    assert.ok(favorite?.kind === 'session')
    assert.equal(
      memberState(favorite, {
        device: w.device(),
        listed: !!store.get<SessionSummary>(keys.summary(favorite.deviceId, favorite.sessionId)),
        covered: covered?.includes(favorite.sessionId) ?? false,
        archived: null,
      }),
      'ok',
    )
    const recent = store
      .get<SidebarProjections>(keys.sidebarProjections(DEVICE))
      ?.recent.find((row) => row.sessionId === manager.threadId)
    assert.ok(recent)

    for (const { deviceId, sessionId } of [favorite, recent]) {
      const opened: (string | null)[] = []
      openSessionWhenKnown(store, deviceId, sessionId, (destination) => opened.push(destination))()
      assert.deepEqual(opened, [manager.id], '会话行不明传经理 ID，也不能打开成普通对话')
      assert.equal(
        store.get<ManagerView>(keys.manager(deviceId, manager.id))?.threadId,
        sessionId,
        'App 能从经理目录找到当前工作台，不能只认出摘要标记后停在加载中',
      )
    }
  }

  await w.start()
  expectDestinations()
  w.respond(() => undefined)
  w.drop()
  await w.step()
  await w.step(500)
  await w.step(30_000)
  expectDestinations()

  w.respond()
  await w.step(1000)
  expectDestinations()
})

test('无效请求不等于不支持，手动重连时取消上一条连接的重试', async (t) => {
  const w = world()
  t.after(w.finish)
  w.respond(() => {
    throw new RpcFailure(-32600, 'Not initialized')
  })
  await w.start()
  assert.equal(w.device().busy, true)
  assert.deepEqual(w.device().harnesses, [])

  w.respond()
  await w.reconnect()
  await w.step(1000)
  assert.equal(w.connectionCount(), 2)
  assert.equal(w.count(INFO), 1, '上一条连接的定时器不能再发请求')
  assert.equal(w.device().busy, undefined)
  assert.equal(w.device().mode, 'full')
})

for (const [code, message] of [
  [-32601, 'Method not found: runtime/info'],
  [-32600, 'unknown variant `runtime/info`'],
] as const) {
  test(`明确不支持 runtime/info 时仍识别为原生 Codex（${code}）`, async (t) => {
    const w = world()
    t.after(w.finish)
    await w.start()
    assert.equal(w.ids()?.length, 2)

    w.respond(() => {
      throw new RpcFailure(code, message)
    })
    w.drop()
    await w.step()
    await w.step(500)
    assert.equal(w.device().connection, 'online')
    assert.equal(w.device().busy, undefined)
    assert.equal(w.device().mode, 'single')
    assert.deepEqual(
      w.device().harnesses.map(({ id }) => id),
      ['codex'],
    )
    assert.equal(w.available(), false)
    assert.deepEqual(w.ids(), [])
    await w.step(60_000)
    assert.equal(w.count(INFO), 1)
    assert.equal(w.count(CATALOG), 0)
  })
}
