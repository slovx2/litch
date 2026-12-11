// litch_machine 的接线：开关、三档审批、命令里提到禁止位置时再弹、卡片过期、
// 同一回合里拒过的不再问、对话里和全局待处理两种卡片、系统通知、关开关时收拾、握手声明、建会话时的说明、
// 交给执行器的两台机器。执行器是假的（真的那份归执行器那条线，见 machine-*.test.mts），设备是假对端。
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { type ClientToolCallResponse, clientToolFailure } from '../../protocol/src/client-tools.mjs'
import { withDeveloperInstructions } from '../../protocol/src/codex-developer-instructions.mjs'
import type { JsonRpcMessage, Thread } from '../../protocol/src/index.mjs'
import {
  MACHINE_APPROVAL_METHOD as MACHINE,
  MACHINE_APPROVAL_CONTROLS,
  MACHINE_APPROVAL_DEFERRED_READ_BYTES,
  MACHINE_APPROVAL_DEFERRED_WRITE_BYTES,
  MACHINE_APPROVAL_SIGNING,
  type MachineApprovalCard,
  type MachinePhoneAnswer,
} from '../../protocol/src/machine-approvals.mjs'
import { TIMED_APPROVAL, type TimedApproval } from '../../protocol/src/timed-approvals.mjs'
import { codexRejects } from '../../shared/test/codex-params.mjs'
import { approved } from '../src/device/machine/common.mjs'
import { createMachineExecutor } from '../src/device/machine/executor.mjs'
import { SENSITIVE_PRESETS, sensitivePresets } from '../src/device/machine/presets.mjs'
import type {
  MachineApprovalResult,
  MachineCallContext,
  MachineExecutor,
  MachineFacts,
  MachineProcessRecord,
} from '../src/device/machine/types.mjs'
import {
  CLIENT_TOOL,
  type ClientAskRequest,
  type ClientToolPort,
  checkSaved,
  createCore,
  type DeviceView,
  type TimedApprovalsView,
  type ToolToCore,
  type ToolToMain,
} from '../src/index.mjs'
import type { MachineApprovalSigner } from '../src/machine-deferred.mjs'
import { MACHINE_ASK_EXPIRES_MS } from '../src/machine-wiring.mjs'
import type {
  MachineActivityView,
  MachineAskView,
  MachineLogEntry,
  MachineOp,
} from '../src/model-machine.mjs'
import { fakeDevice, harness } from './fake-device.mjs'
import { fakeOpener, type Handler } from './fake-server.mjs'
import { fakeToolSettings } from './fake-tool-settings.mjs'
import { thread, turn } from './fixtures.mjs'
import { fakeClock, settle } from './helpers.mjs'
import { FakeMachine } from './machine-kit.test.mjs'
import { watchSession } from './wire.mjs'

const never = { aborted: false, addEventListener() {} }

const DESKTOP: MachineFacts = {
  name: '开发者的 MacBook',
  hostname: 'dev-mac',
  system: 'macOS 26.5 arm64',
  user: 'dev',
  home: '/Users/dev',
  shell: '/bin/zsh',
}

/** 远程设备上现查情况时那条 sh 的输出：主机名、内核、架构、用户、主目录、shell、macOS 版本（空） */
const BOX_FACTS = 'box.internal\nLinux\nx86_64\ndev\n/home/dev\n/bin/bash\n\n'

/** 假的主进程：只记核心发来的（这里只关心系统通知） */
function fakeMain() {
  const sent: ToolToMain[] = []
  const port: ClientToolPort = {
    namespaces: () => [],
    post: (message) => sent.push(structuredClone(message)),
    listen(_handler: (message: ToolToCore) => void) {},
  }
  return {
    port,
    notices: () =>
      sent.filter(
        (message): message is Extract<ToolToMain, { op: 'notify' }> => message.op === 'notify',
      ),
  }
}

interface Seen {
  tool: string
  args: Record<string, unknown>
  context: MachineCallContext
}

/**
 * 假的执行器：exec、write_file 按 mutate 要用户点头，read_file 按 read；args.flagged 原样放进卡片。
 * 点头了回 ok，没点头回 declined 并带上结局（expired、cancelled、declined:理由）。machines 回两台机器的情况
 */
function fakeExecutor() {
  let fingerprint = 'original'
  const seen: Seen[] = []
  const outcomes: MachineApprovalResult[] = []
  const stopped: (string | undefined)[] = []
  const presence: [string, boolean][] = []
  let records: MachineProcessRecord[] = []
  const listeners = new Set<() => void>()
  const executor: MachineExecutor = {
    async call(tool, raw, context): Promise<ClientToolCallResponse> {
      const args = (raw ?? {}) as Record<string, unknown>
      seen.push({ tool, args, context })
      if (tool === 'machines') {
        const list = await Promise.all(
          context.targets().map(async (target) => ({ id: target.id, ...(await target.facts()) })),
        )
        return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(list) }] }
      }
      const mutate = tool !== 'read_file'
      const ask: MachineAskView = {
        kind: 'machine',
        action:
          tool === 'exec'
            ? 'exec'
            : tool === 'write_file'
              ? 'write'
              : tool === 'copy'
                ? 'copy'
                : 'read',
        command: typeof args.command === 'string' ? args.command : null,
        cwd: null,
        path: typeof args.path === 'string' ? args.path : null,
        copy: tool === 'copy' ? (args as unknown as NonNullable<MachineAskView['copy']>) : null,
        flagged: Array.isArray(args.flagged) ? (args.flagged as string[]) : [],
      }
      const result = await context.approve({
        class: mutate ? 'mutate' : 'read',
        ask,
        ...(context.deferred && ask.flagged.length === 0 ? { fingerprint } : {}),
      })
      outcomes.push(result)
      if (result.kind === 'submitted')
        return { success: true, contentItems: [{ type: 'inputText', text: 'submitted' }] }
      if (result.kind !== 'allowed') {
        const note = result.kind === 'declined' && result.note ? `:${result.note}` : ''
        context.log({
          tool,
          summary: String(args.command ?? args.path),
          result: result.kind === 'expired' ? 'expired' : 'declined',
          flagged: false,
        })
        return clientToolFailure('declined', `${result.kind}${note}`)
      }
      context.log({
        tool,
        summary: String(args.command ?? args.path),
        result: 'ok',
        flagged: ask.flagged.length > 0,
      })
      return { success: true, contentItems: [{ type: 'inputText', text: 'ok' }] }
    },
    processes: () => records,
    onProcessesChanged(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    kill(processId) {
      const before = records.length
      records = records.filter((record) => record.id !== processId)
      for (const listener of listeners) listener()
      return records.length !== before
    },
    stopAll(deviceId) {
      stopped.push(deviceId)
      records = records.filter(
        (record) => deviceId !== undefined && record.owner.deviceId !== deviceId,
      )
      for (const listener of listeners) listener()
    },
    ownerPresence(deviceId, online) {
      presence.push([deviceId, online])
    },
    dispose() {},
  }
  return {
    executor,
    seen,
    outcomes,
    stopped,
    presence,
    replacePath() {
      fingerprint = 'replacement'
    },
    /** 假装起了一个进程 */
    start(record: MachineProcessRecord) {
      records = [...records, record]
      for (const listener of listeners) listener()
    },
  }
}

function setup(
  options: {
    threads?: Thread[]
    machine?: boolean
    desktop?: MachineFacts
    desktopId?: string
    timed?: boolean
    timedState?: { grants: TimedApproval[]; beforeList?: () => Promise<void> }
    grantFiles?: Map<string, unknown>
    deferred?: boolean
    extended?: boolean
    signing?: MachineApprovalSigner
    executor?: (clock: ReturnType<typeof fakeClock>['clock']) => MachineExecutor
  } = {},
) {
  const threads = options.threads ?? [
    thread({
      id: 'a',
      cwd: '/work/app',
      turns: [turn('t1', [], { status: 'inProgress' })],
    }),
  ]
  const remoteHandlers: Record<string, Handler> = {
    'runtime/info': () => ({
      engine: 'pi',
      protocolVersion: '0.163.0',
      cliBuild: '0.99.1',
      capabilities: [],
      releaseReady: true,
      extensions: ['clientTools'],
    }),
    'project/list': () => ({ data: [], nextCursor: null }),
    'thread/list': () => ({
      data: threads.map((entry) => ({ ...entry, harness: 'pi', turns: [] })),
      nextCursor: null,
      backwardsCursor: null,
    }),
    'thread/resume': (params) => {
      const found = threads.find((entry) => entry.id === (params as { threadId: string }).threadId)
      return {
        thread: { ...found, harness: 'pi' },
        model: 'm',
        reasoningEffort: null,
        sandbox: { type: 'readOnly' },
      }
    },
    'thread/start': () => {
      const created = thread({ id: 'new', preview: '', turns: [] })
      threads.push(created)
      return { thread: created, model: 'm', reasoningEffort: null, sandbox: { type: 'readOnly' } }
    },
    'turn/start': () => ({ turn: turn('srv-1', [], { status: 'inProgress' }) }),
    'thread/unsubscribe': () => ({ status: 'unsubscribed' }),
    // 现查设备情况的那条 sh：应答之后发退出的通知，输出是 BOX_FACTS
    'process/spawn': (params) => {
      const { processHandle } = params as { processHandle: string }
      setImmediate(() =>
        remote
          .last()
          .notify('process/exited', { processHandle, exitCode: 0, stdout: BOX_FACTS, stderr: '' }),
      )
      return {}
    },
  }
  const localHandlers: Record<string, Handler> = {
    'runtime/info': () => ({
      engine: 'pi',
      protocolVersion: '0.163.0',
      cliBuild: '0.99.1',
      capabilities: [],
      releaseReady: true,
      extensions: ['clientTools'],
    }),
    'project/list': () => ({ data: [], nextCursor: null }),
    'thread/list': () => ({ data: [], nextCursor: null, backwardsCursor: null }),
    'thread/start': () => ({
      thread: thread({ id: 'mine', preview: '', turns: [] }),
      model: 'm',
      reasoningEffort: null,
      sandbox: { type: 'readOnly' },
    }),
    'turn/start': () => ({ turn: turn('srv-1', [], { status: 'inProgress' }) }),
  }
  const aggregate = fakeDevice([
    harness('pi', { threads, declaration: { extensions: ['clientTools'], features: {} as never } }),
  ])
  aggregate.device.extensions.push('deviceSettings')
  const deferredCalls: { method: string; params: unknown }[] = []
  if (options.deferred) {
    aggregate.device.extensions.push('machineApprovals')
    if (options.signing || options.extended)
      aggregate.device.extensions.push(MACHINE_APPROVAL_SIGNING)
    if (options.extended) aggregate.device.extensions.push(MACHINE_APPROVAL_CONTROLS)
    remoteHandlers[MACHINE.list] = () => ({ cards: [] })
    for (const method of [MACHINE.open, MACHINE.start, MACHINE.finish])
      remoteHandlers[method] = (params) => {
        deferredCalls.push({ method, params })
        return {}
      }
  }
  // 限时授权记在会话所在的远程设备上（timedApprovals）
  const timed = options.timedState ?? { grants: [] }
  if (options.timed) {
    aggregate.device.extensions.push('timedApprovals')
    Object.assign(remoteHandlers, {
      [TIMED_APPROVAL.list]: async () => {
        await timed.beforeList?.()
        return { grants: timed.grants }
      },
      [TIMED_APPROVAL.grant]: (params: unknown) => {
        const {
          threadId,
          category,
          hours,
          scope = '',
          machineDesktop,
        } = params as {
          threadId: string
          category: TimedApproval['category']
          hours: number
          scope?: string
          machineDesktop?: string
        }
        const now = time.clock.now()
        const grant = {
          id: randomUUID(),
          threadId,
          category,
          scope,
          grantedAt: now,
          expiresAt: now + hours * 3_600_000,
          ...(machineDesktop ? { machineDesktop } : {}),
        }
        timed.grants = [
          ...timed.grants.filter(
            (g) => !(g.threadId === threadId && g.category === category && g.scope === scope),
          ),
          grant,
        ]
        return grant
      },
      [TIMED_APPROVAL.revoke]: (params: unknown) => {
        const before = timed.grants.length
        timed.grants = timed.grants.filter((g) => g.id !== (params as { id: string }).id)
        remote.last().notify(TIMED_APPROVAL.changed, { grants: timed.grants })
        return { revoked: before - timed.grants.length }
      },
    } satisfies Record<string, Handler>)
  }
  remoteHandlers['runtime/info'] = aggregate.handlers['runtime/info']!
  Object.assign(remoteHandlers, fakeToolSettings(['pi']).handlers)
  const remote = fakeOpener(remoteHandlers)
  const local = fakeOpener(localHandlers)
  const time = fakeClock()
  const main = fakeMain()
  const fake = fakeExecutor()
  const logs = new Map<string, unknown>()
  const core = createCore({
    clock: time.clock,
    version: '9.9.9',
    log: () => {},
    clientTools: main.port,
    ...(options.machine === false
      ? {}
      : {
          machine: {
            desktop: options.desktop ?? DESKTOP,
            ...(options.desktopId ? { desktopId: options.desktopId } : {}),
            executor: () => options.executor?.(time.clock) ?? fake.executor,
            randomApprovalId: randomUUID,
            ...(options.signing ? { signing: options.signing } : {}),
          },
        }),
    store: {
      load: () => ({ localWire: null, remotes: [] }),
      save() {},
      snapshot: () => ({ load: () => null, save() {} }),
      forget() {},
      machineLog: (deviceId) => ({
        load: () => logs.get(deviceId) ?? null,
        save: (entries) => logs.set(deviceId, structuredClone(entries)),
      }),
      ...(options.grantFiles
        ? {
            machineGrants: (deviceId: string) => ({
              load: () => options.grantFiles?.get(deviceId),
              save: (record: unknown) => options.grantFiles?.set(deviceId, structuredClone(record)),
            }),
          }
        : {}),
    },
    devices: [
      {
        id: 'local',
        name: '本机',
        host: 'dev@dev-mac',
        kind: 'local',
        target: null,
        wire: 'green',
        open: local.open,
      },
      {
        id: 'box',
        name: 'dev-box',
        host: 'dev@box',
        kind: 'ssh',
        target: { kind: 'host', host: 'box', port: null, user: 'dev', keyFile: null },
        wire: 'orange',
        open: remote.open,
      },
    ],
  })
  const app = { devices: [] as DeviceView[] }
  core.subscribe(
    { kind: 'app' },
    {
      snapshot: (data) => {
        app.devices = (data as { devices: DeviceView[] }).devices
      },
      delta: (ops) => {
        for (const op of ops as { op: string; device?: DeviceView }[]) {
          const { device } = op
          if (op.op === 'device.upsert' && device) {
            app.devices = [...app.devices.filter((entry) => entry.id !== device.id), device]
          }
        }
      },
      error() {},
    },
  )
  const activity = { view: null as MachineActivityView | null }
  core.subscribe(
    { kind: 'machine' },
    {
      snapshot: (data) => {
        activity.view = data as MachineActivityView
      },
      delta: (ops) => {
        for (const op of ops as MachineOp[]) activity.view = op.view
      },
      error() {},
    },
  )
  const command = (name: string, params: object) => core.command(name, params, never)
  /** 远程设备上的引擎发来一次回合里的工具调用 */
  const call = (args: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    remote.last().ask('item/tool/call', {
      threadId: 'a',
      turnId: 't1',
      callId: `c${Math.random()}`,
      namespace: 'litch_machine',
      tool: 'exec',
      arguments: args,
      ...more,
    })
  /** 设备进程转来的命令行调用 */
  const detached = (args: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    remote.last().ask('litch/clientTool/call', {
      callId: `d${Math.random()}`,
      namespace: 'litch_machine',
      tool: 'exec',
      arguments: args,
      threadId: null,
      turnId: null,
      harness: null,
      ...more,
    })
  const enable = () => command('device.tools.set', { deviceId: 'box', machine: true })
  const box = () => app.devices.find((entry) => entry.id === 'box')
  return {
    core,
    remote,
    local,
    time,
    main,
    fake,
    logs,
    app,
    activity,
    command,
    call,
    detached,
    deferredCalls,
    enable,
    box,
  }
}

const textOf = (message: JsonRpcMessage) => {
  const result = (message as { result?: ClientToolCallResponse }).result
  const first = result?.contentItems[0]
  return first?.type === 'inputText' ? first.text : ''
}

/** 会话 a 里挂着的 litch_machine 卡片 */
const cardsOf = (session: ReturnType<typeof watchSession>) =>
  (session.seen.view?.requests ?? []).filter(
    (request): request is ClientAskRequest =>
      request.kind === 'clientAsk' && request.ask.kind === 'machine',
  )

async function started(options: Parameters<typeof setup>[0] = {}) {
  const world = setup(options)
  world.core.start()
  await settle()
  await settle()
  return world
}

function watchTimed(world: ReturnType<typeof setup>) {
  let view: TimedApprovalsView | undefined
  const close = world.core.subscribe(
    { kind: 'timedApprovals', deviceId: 'box' },
    {
      snapshot: (data) => {
        view = data as TimedApprovalsView
      },
      delta() {},
      error() {},
    },
  )
  return { close, grants: () => view?.grants ?? [] }
}

test('Windows 桌面端：宣告工具、敏感名单、自定义范围、命令行审批原样展示路径', async () => {
  const desktop = {
    ...DESKTOP,
    system: 'Windows 11 x64',
    home: 'C:\\Users\\dev',
    shell: 'powershell.exe',
    appData: 'D:/配置',
  }
  const { core, command, box, enable, detached, activity, fake } = await started({ desktop })
  try {
    assert.deepEqual(box()?.machine?.presets, sensitivePresets(desktop))
    await enable()
    await command('device.machine.set', { deviceId: 'box', access: { mode: 'custom' } })
    assert.deepEqual(box()?.machine?.access.custom, sensitivePresets(desktop))
    await assert.rejects(
      command('device.machine.set', {
        deviceId: 'box',
        access: { mode: 'custom', custom: ['C:relative'] },
      }),
      { code: 'invalid' },
    )
    await command('device.machine.set', {
      deviceId: 'box',
      access: { mode: 'custom', custom: ['C:\\机密'] },
    })
    const pending = detached(
      { path: 'C:\\Users\\dev\\中文.txt' },
      { tool: 'read_file', harness: 'dsh' },
    )
    await settle()
    const card = activity.view?.pending[0]
    assert.equal(card?.ask.path, 'C:\\Users\\dev\\中文.txt')
    assert.deepEqual(fake.seen.at(-1)?.context.policy, { mode: 'custom', denied: ['C:\\机密'] })
    await command('machine.answer', { pendingId: card?.id, optionId: 'once', note: null })
    assert.equal(textOf(await pending), 'ok')
    await command('device.machine.set', { deviceId: 'box', access: { mode: 'open' } })
    const machines = detached({}, { tool: 'machines' })
    await machines
    assert.deepEqual(fake.seen.at(-1)?.context.policy.denied, [])
  } finally {
    core.stop()
  }
})

test('开关：默认关闭时展示开启卡；拒绝仍回 disabled 和双语提示，不执行并记录', async () => {
  const world = await started()
  const { app, call, command, fake, box } = world
  assert.equal(app.devices.find((entry) => entry.id === 'local')?.machine, null)
  assert.deepEqual(box()?.machine, {
    enabled: false,
    approval: 'session',
    access: { mode: 'sensitive', custom: [] },
    presets: [...SENSITIVE_PRESETS],
  })
  const session = watchSession(world.core, 'a', 'box')
  const pending = call({ command: 'ls' })
  await settle()
  const [card] = cardsOf(session)
  assert.deepEqual(card?.ask.kind === 'machine' && card.ask.enable, { sessionId: 'a' })
  assert.deepEqual(
    card?.options.map((option) => option.id),
    ['once', 'decline'],
  )
  assert.equal(world.activity.view?.pending.length, 1)
  assert.equal(world.main.notices().length, 1)
  assert.equal(
    world.remote.last().seen.some((entry) => entry.method === 'litch/approval/open'),
    false,
  )
  await respond(world, card, 'decline')
  const off = textOf(await pending)
  assert.match(off, /^\[litch:disabled\] .*Operate this computer/)
  assert.match(off, /enable card was shown/)
  assert.match(off, /不要反复重试/)
  assert.match(off, /do not retry repeatedly or use other tools to bypass/)
  assert.equal(cardsOf(session).length, 0)
  assert.equal(world.activity.view?.pending.length, 0)
  assert.equal(fake.seen.length, 0)
  const { entries } = (await command('machine.log', { deviceId: 'box' })) as {
    entries: MachineLogEntry[]
  }
  assert.deepEqual(
    entries.map((entry) => [entry.tool, entry.summary, entry.result, entry.sessionId]),
    [['exec', 'ls', 'disabled', 'a']],
  )
  assert.match(textOf(await call({ command: 'another command' })), /^\[litch:disabled\]/)
  assert.equal(cardsOf(session).length, 0)
  // 本机设备改不了这一项
  await assert.rejects(command('device.tools.set', { deviceId: 'local', machine: true }), {
    code: 'invalid',
  })
  await assert.rejects(command('device.machine.set', { deviceId: 'local', approval: 'never' }), {
    code: 'invalid',
  })
  // 打开之后下一次就交给执行器
  await command('device.tools.set', { deviceId: 'box', machine: true })
  assert.equal(box()?.machine?.enabled, true)
  void call({ command: 'ls' })
  await settle()
  assert.equal(fake.seen.length, 1)
})

test('握手：远程设备声明 litch_machine 并报桌面端的主机名和名字；本机设备不声明', async () => {
  const { remote, local } = await started()
  const capsOf = (server: typeof remote) => {
    const init = server.last().seen.find((entry) => entry.method === 'initialize')
    assert.ok(init)
    return (init.params as { capabilities: Record<string, unknown> }).capabilities
  }
  const far = capsOf(remote)
  assert.ok((far.litchExtensions as string[]).includes('clientTools'))
  assert.deepEqual(far.litchClientTools, {
    namespaces: ['litch_machine'],
    desktop: { hostname: 'dev-mac', name: '开发者的 MacBook' },
  })
  // 本机：主进程什么都执行不了，litch_machine 也不给本机，干脆不声明
  const near = capsOf(local)
  assert.equal(near.litchClientTools, undefined)

  // 这台桌面端执行不了 litch_machine（核心没给）：远程也不声明
  const bare = setup({ machine: false })
  bare.core.start()
  await settle()
  assert.equal(capsOf(bare.remote).litchClientTools, undefined)
})

test('建会话：远程会话带上 litch_machine，说明开头写这个会话在哪台、桌面端是哪台；本机会话不带', async () => {
  const { command, remote, local } = await started()
  await command('device.tools.set', { deviceId: 'box', machine: true })
  await command('session.create', { deviceId: 'box', cwd: '/work', text: '你好' })
  const start = remote.last().seen.find((entry) => entry.method === 'thread/start')
  assert.ok(start)
  const tools = (start.params as { dynamicTools?: { name: string; description: string }[] })
    .dynamicTools
  const spec = tools?.find((entry) => entry.name === 'litch_machine')
  assert.ok(spec)
  assert.match(spec.description, /^You are running on "dev-box" \(box\.internal, Linux x86_64\)\./)
  assert.match(
    spec.description,
    /"开发者的 MacBook" \(dev-mac, macOS 26\.5 arm64\) is the user's desktop/,
  )
  assert.ok(spec.description.length <= 1024)
  // 整份参数过得了原生 codex 对 thread/start 的校验（命名空间说明的上限就在这里面）。
  // 呈现风格只给不是原生 codex 的 harness（这里是 pi），原生 codex 不收没有工具的命名空间，核对时去掉
  assert.deepEqual(
    codexRejects(
      'thread/start',
      withDeveloperInstructions(
        {
          ...Object.fromEntries(
            Object.entries(start.params as object).filter(([key]) => key !== 'harness'),
          ),
          dynamicTools: tools?.filter((entry) => entry.name !== 'litch_presentation'),
        },
        null,
      ),
    ),
    [],
  )

  await command('session.create', { deviceId: 'local', cwd: '/work', text: '你好' })
  const mine = local.last().seen.find((entry) => entry.method === 'thread/start')
  assert.ok(mine)
  // 本机会话只有呈现风格（client-tools-presentation.mts）
  assert.deepEqual(
    (mine.params as { dynamicTools?: { name: string }[] }).dynamicTools?.map((entry) => entry.name),
    ['litch_browser', 'litch_presentation'],
  )
})

test('机器：desktop 是外壳给的这台桌面端，session 是会话所在设备现查的；本机设备的连接在 desktop 背后', async () => {
  const { call, enable, fake } = await started()
  await enable()
  const listed = JSON.parse(textOf(await call({}, { tool: 'machines' })))
  assert.deepEqual(listed, [
    { id: 'desktop', ...DESKTOP },
    {
      id: 'session',
      name: 'dev-box',
      hostname: 'box.internal',
      system: 'Linux x86_64',
      user: 'dev',
      home: '/home/dev',
      shell: '/bin/bash',
    },
  ])
  const { context } = fake.seen[0] ?? {}
  assert.deepEqual(context?.owner, { deviceId: 'box', threadId: 'a', harness: 'pi' })
  assert.deepEqual(context?.settings, { approval: 'session', access: 'sensitive' })
  assert.deepEqual(context?.policy, { mode: 'sensitive', denied: SENSITIVE_PRESETS })
  assert.equal(context?.target('desktop')?.role, 'desktop')
  assert.equal(context?.target('session')?.role, 'session')
  assert.equal(context?.target('elsewhere'), null)
})

/** 在会话 a 里答一张卡片 */
const respond = (
  world: Awaited<ReturnType<typeof started>>,
  card: ClientAskRequest | undefined,
  optionId: string,
  note?: string,
) =>
  world.command('session.respond', {
    deviceId: 'box',
    sessionId: 'a',
    requestId: card?.id,
    optionId,
    ...(note === undefined ? {} : { note }),
  })

test('开启并继续：最保守范围、逐条审批持久化；同一次调用仍需操作审批', async () => {
  const world = await started()
  await world.command('device.machine.set', {
    deviceId: 'box',
    approval: 'never',
    access: { mode: 'open' },
  })
  const session = watchSession(world.core, 'a', 'box')
  const pending = world.call({ command: 'make' })
  await settle()
  assert.equal(world.fake.seen.length, 0)
  const [enableCard] = cardsOf(session)
  await assert.rejects(respond(world, enableCard, 'session'))
  assert.equal(world.box()?.machine?.enabled, false)
  await respond(world, enableCard, 'once')
  await settle()
  assert.equal(world.box()?.machine?.enabled, true)
  assert.equal(world.box()?.machine?.approval, 'each')
  assert.equal(world.box()?.machine?.access.mode, 'sensitive')
  assert.equal(world.activity.view?.pending.length, 0)
  const [operationCard] = cardsOf(session)
  assert.equal(operationCard?.ask.kind === 'machine' && operationCard.ask.enable, undefined)
  assert.equal(world.fake.seen.length, 1)
  await respond(world, operationCard, 'once')
  assert.equal(textOf(await pending), 'ok')
  assert.equal(world.fake.seen.length, 1)
  assert.deepEqual(world.fake.seen[0]?.context.policy, {
    mode: 'sensitive',
    denied: SENSITIVE_PRESETS,
  })
})

test('开启卡超时：暂停调用计时，十分钟后撤销两处卡片，不开启且本回合不再问', async () => {
  const world = await started()
  const session = watchSession(world.core, 'a', 'box')
  const pending = world.call({ command: 'make' })
  await settle()
  world.time.advance(200_000)
  await settle()
  assert.equal(cardsOf(session).length, 1)
  world.time.advance(MACHINE_ASK_EXPIRES_MS - 200_000)
  assert.match(textOf(await pending), /^\[litch:disabled\]/)
  assert.equal(cardsOf(session).length, 0)
  assert.equal(world.activity.view?.pending.length, 0)
  assert.equal(world.box()?.machine?.enabled, false)
  assert.equal(world.fake.seen.length, 0)
  assert.match(textOf(await world.call({ command: 'make' })), /do not retry/)
  assert.equal(cardsOf(session).length, 0)
  await assert.rejects(
    world.command('machine.answer', { pendingId: 'machine-pending:1', optionId: 'once' }),
    { code: 'notFound' },
  )
})

test('全局待处理可回答开启卡，回答后同步撤掉会话卡；全部停止不能开启', async () => {
  const world = await started()
  const session = watchSession(world.core, 'a', 'box')
  const pending = world.call({ command: 'make' })
  await settle()
  const [card] = world.activity.view?.pending ?? []
  assert.ok(card)
  assert.deepEqual(
    card.options.map((option) => option.id),
    ['once', 'decline'],
  )
  await world.command('machine.answer', { pendingId: card.id, optionId: 'once' })
  await settle()
  assert.equal(world.box()?.machine?.enabled, true)
  assert.equal(cardsOf(session).length, 1)
  await respond(world, cardsOf(session)[0], 'decline')
  assert.match(textOf(await pending), /^\[litch:declined\]/)

  await world.command('device.tools.set', { deviceId: 'box', machine: false })
  const detached = world.detached({ path: '/tmp/a' }, { tool: 'read_file' })
  await settle()
  assert.equal(world.activity.view?.pending.length, 1)
  await world.command('machine.stopAll', {})
  assert.match(textOf(await detached), /^\[litch:disabled\]/)
  assert.equal(world.box()?.machine?.enabled, false)
  assert.equal(world.activity.view?.pending.length, 0)
})

test('审批·每个会话确认一次（默认）：执行、读各弹一次，“本会话都允许”两类各管各的', async () => {
  const world = await started()
  const { call, enable, fake } = world
  await enable()
  const session = watchSession(world.core, 'a', 'box')
  const first = call({ command: 'make' })
  await settle()
  const [card] = cardsOf(session)
  assert.equal(card?.tool.namespace, 'litch_machine')
  assert.deepEqual(card?.device, { name: 'dev-box', kind: 'ssh', host: 'dev@box' })
  assert.deepEqual(
    card?.options.map((option) => [option.role, option.note === true]),
    [
      ['accept', false],
      ['acceptSession', false],
      ['decline', true],
    ],
  )
  await respond(world, card, 'session')
  assert.equal(textOf(await first), 'ok')
  // 同一会话再执行：不弹
  assert.equal(textOf(await call({ command: 'make test' })), 'ok')
  assert.equal(cardsOf(session).length, 0)
  // 读是另一类：第一次照样弹
  const read = call({ path: '/etc/hosts' }, { tool: 'read_file' })
  await settle()
  const [readCard] = cardsOf(session)
  assert.equal(readCard?.ask.kind === 'machine' && readCard.ask.action, 'read')
  await respond(world, readCard, 'once')
  assert.equal(textOf(await read), 'ok')
  // “允许这一次”只管那一条
  const again = call({ path: '/etc/hosts' }, { tool: 'read_file' })
  await settle()
  assert.equal(cardsOf(session).length, 1)
  await respond(world, cardsOf(session)[0], 'session')
  assert.equal(textOf(await again), 'ok')
  assert.equal(fake.outcomes.length, 4)
})

test('UNATTENDED-MACHINE-001：关闭时提示用户启用；已有授权照常执行', async () => {
  const notice = 'Litch is running this session unattended (test).'
  const litchUnattended = { notice }
  const older = await started()
  assert.equal(
    textOf(await older.call({ command: 'ls' }, { litchUnattended })),
    `[litch:unattended] ${notice}`,
  )
  await older.enable()
  await older.call({ command: 'make' }, { litchUnattended })
  assert.deepEqual(older.fake.outcomes, [{ kind: 'unattended', message: notice }])
  assert.equal(older.activity.view?.deferred?.length ?? 0, 0)
  const world = await started({ deferred: true, extended: true })
  const session = watchSession(world.core, 'a', 'box')
  // 开关关着：不出开启卡
  const off = textOf(await world.call({ command: 'ls' }, { litchUnattended }))
  assert.match(off, /^\[litch:disabled\].*Only the user can enable/)
  assert.equal(cardsOf(session).length, 0)
  assert.equal(world.activity.view?.pending.length, 0)
  assert.equal(world.box()?.machine?.enabled, false)
  // 命令行调用一样
  const cli = textOf(await world.detached({ command: 'ls' }, { threadId: 'a', litchUnattended }))
  assert.match(cli, /^\[litch:disabled\].*Only the user can enable/)
  await world.enable()
  assert.equal(cardsOf(session).length, 0)
  // 先在有人的回合里给了“本会话都允许”：无人值守时已放行的照常执行
  const attended = world.call({ command: 'make' })
  await settle()
  await respond(world, cardsOf(session)[0], 'session')
  assert.equal(textOf(await attended), 'ok')
  assert.equal(textOf(await world.call({ command: 'make test' }, { litchUnattended })), 'ok')
  // 审批方式“不确认”：照常执行
  await world.command('device.machine.set', { deviceId: 'box', approval: 'never' })
  assert.equal(
    textOf(await world.call({ path: '/etc/hosts' }, { tool: 'read_file', litchUnattended })),
    'ok',
  )
  assert.equal(cardsOf(session).length, 0)
  // 真执行器把 unattended 的结果原话交给模型，记成拒绝
  const outcome = await approved(
    { context: { approve: async () => ({ kind: 'unattended', message: notice }) } } as never,
    { class: 'mutate', ask: { kind: 'machine', action: 'exec', flagged: [] } } as never,
    'make',
  )
  assert.equal(outcome?.response.contentItems[0]?.type, 'inputText')
  assert.deepEqual(outcome?.response.contentItems[0], {
    type: 'inputText',
    text: `[litch:unattended] ${notice}`,
  })
  assert.equal(outcome?.note.result, 'declined')
})

test('审批·逐条确认：执行每次都弹，读每个会话一次；不确认：都不弹，命令里提到禁止位置也不弹', async () => {
  const world = await started()
  const { call, enable, command } = world
  await enable()
  await command('device.machine.set', { deviceId: 'box', approval: 'each' })
  assert.equal(world.box()?.machine?.approval, 'each')
  const session = watchSession(world.core, 'a', 'box')
  for (const cmd of ['a', 'b']) {
    const pending = call({ command: cmd })
    await settle()
    assert.equal(cardsOf(session).length, 1, `命令 ${cmd} 要弹`)
    const [card] = cardsOf(session)
    // 每次都问：卡片上没有“本会话都允许”
    assert.deepEqual(
      card?.options.map((option) => option.id),
      ['once', 'decline'],
    )
    await respond(world, card, 'once')
    assert.equal(textOf(await pending), 'ok')
  }
  const read = call({ path: '/x' }, { tool: 'read_file' })
  await settle()
  await respond(world, cardsOf(session)[0], 'session')
  await read
  assert.equal(textOf(await call({ path: '/y' }, { tool: 'read_file' })), 'ok')

  await command('device.machine.set', { deviceId: 'box', approval: 'never' })
  assert.equal(textOf(await call({ command: 'rm -rf build' })), 'ok')
  assert.equal(textOf(await call({ command: 'cat ~/.ssh/id', flagged: ['~/.ssh'] })), 'ok')
  assert.equal(cardsOf(session).length, 0)
  const { entries } = (await command('machine.log', { deviceId: 'box' })) as {
    entries: MachineLogEntry[]
  }
  // 新的在前；不确认那档下照样跑了的禁止位置标出来
  assert.deepEqual(
    entries.slice(0, 2).map((entry) => [entry.summary, entry.flagged]),
    [
      ['cat ~/.ssh/id', true],
      ['rm -rf build', false],
    ],
  )
})

test('审批·命令里提到禁止位置：已经“本会话都允许”也再弹一次；卡片上带着是哪几处', async () => {
  const world = await started()
  const { call, enable } = world
  await enable()
  const session = watchSession(world.core, 'a', 'box')
  const first = call({ command: 'ls' })
  await settle()
  await respond(world, cardsOf(session)[0], 'session')
  await first
  const flagged = call({ command: 'cat ~/.aws/credentials', flagged: ['~/.aws'] })
  await settle()
  const [card] = cardsOf(session)
  assert.deepEqual(card?.ask.kind === 'machine' && card.ask.flagged, ['~/.aws'])
  await respond(world, card, 'once')
  assert.equal(textOf(await flagged), 'ok')
  // 没提到的照旧不弹
  assert.equal(textOf(await call({ command: 'pwd' })), 'ok')
})

test('卡片过期：10 分钟没人答当作拒绝（expired），卡片撤掉；等人答的时候不算 120 秒的超时', async () => {
  const world = await started()
  const { call, enable, time, fake } = world
  await enable()
  const session = watchSession(world.core, 'a', 'box')
  const pending = call({ command: 'sleep 1' })
  await settle()
  assert.equal(cardsOf(session).length, 1)
  // 过了 120 秒：卡片挂着，不超时
  time.advance(200_000)
  await settle()
  assert.equal(cardsOf(session).length, 1)
  // 拨到正好 10 分钟（再往后拨的话，卡片作废之后重新起的 120 秒也会在同一次拨动里到点）
  time.advance(MACHINE_ASK_EXPIRES_MS - 200_000)
  assert.match(textOf(await pending), /^\[litch:declined\] expired/)
  assert.equal(cardsOf(session).length, 0)
  assert.deepEqual(fake.outcomes, [{ kind: 'expired' }])
})

test('拒绝：理由交给执行器；同一回合里拒过的同一件事不再问直接拒，换一件事、换一个回合照样问', async () => {
  const world = await started()
  const { call, enable, fake, remote } = world
  await enable()
  const session = watchSession(world.core, 'a', 'box')
  const first = call({ command: 'rm -rf /tmp/x' })
  await settle()
  await respond(world, cardsOf(session)[0], 'decline', '别删')
  assert.match(textOf(await first), /^\[litch:declined\] declined:别删/)
  // 同一回合、同一条：不弹，原样拒
  assert.match(textOf(await call({ command: 'rm -rf /tmp/x' })), /declined:别删/)
  assert.equal(cardsOf(session).length, 0)
  // 换一条：照样问
  const other = call({ command: 'ls /tmp' })
  await settle()
  assert.equal(cardsOf(session).length, 1)
  await respond(world, cardsOf(session)[0], 'once')
  await other
  // 回合结束之后（下一个回合）同一条再问
  remote.last().notify('turn/completed', {
    threadId: 'a',
    turn: turn('t1', [], { status: 'completed' }),
  })
  await settle()
  const next = call({ command: 'rm -rf /tmp/x' }, { turnId: 't2' })
  await settle()
  assert.equal(cardsOf(session).length, 1)
  await respond(world, cardsOf(session)[0], 'decline')
  assert.match(textOf(await next), /^\[litch:declined\] declined$/)
  assert.equal(fake.outcomes.filter((outcome) => outcome.kind === 'declined').length, 3)
})

test('命令行调用：找不到会话的卡片进全局待处理并发系统通知，machine.answer 答它；会话找得到的进那个会话', async () => {
  const world = await started()
  const { detached, enable, activity, main, command } = world
  await enable()
  const pending = detached({ command: 'uname -a' })
  await settle()
  const [card] = activity.view?.pending ?? []
  assert.ok(card)
  assert.deepEqual(
    { deviceId: card.deviceId, deviceName: card.deviceName, host: card.host, ask: card.ask },
    {
      deviceId: 'box',
      deviceName: 'dev-box',
      host: 'dev@box',
      ask: {
        kind: 'machine',
        action: 'exec',
        command: 'uname -a',
        cwd: null,
        path: null,
        copy: null,
        flagged: [],
      },
    },
  )
  assert.deepEqual(
    card.options.map((option) => option.role),
    ['accept', 'acceptSession', 'decline'],
  )
  assert.equal(card.expiresAt, world.time.clock.now() + MACHINE_ASK_EXPIRES_MS)
  assert.deepEqual(main.notices(), [
    {
      type: CLIENT_TOOL,
      op: 'notify',
      notice: {
        pendingId: card.id,
        deviceName: 'dev-box',
        host: 'dev@box',
        action: 'exec',
        summary: 'uname -a',
      },
    },
  ])
  await command('machine.answer', { pendingId: card.id, optionId: 'session' })
  assert.equal(textOf(await pending), 'ok')
  assert.deepEqual(activity.view?.pending, [])
  await assert.rejects(command('machine.answer', { pendingId: card.id, optionId: 'once' }), {
    code: 'notFound',
  })
  // “本会话都允许”在全局那里是“这台设备上找不到会话的调用都允许”
  assert.equal(textOf(await detached({ command: 'id' })), 'ok')

  // 会话在这台设备上找得到：卡片进那个会话，不进全局、不发通知
  const session = watchSession(world.core, 'a', 'box')
  const known = detached({ command: 'whoami' }, { threadId: 'a', harness: 'claude' })
  await settle()
  assert.equal(activity.view?.pending.length, 0)
  assert.equal(cardsOf(session).length, 1)
  assert.equal(main.notices().length, 1)
  await respond(world, cardsOf(session)[0], 'once')
  assert.equal(textOf(await known), 'ok')
  // 只认 litch_machine
  const other = await detached({}, { namespace: 'litch_browser', tool: 'tabs' })
  assert.match(textOf(other), /^\[litch:noExecutor\]/)
})

test('关开关的那一刻：进行中的调用回 disabled、两种卡片都撤掉、这台设备起的进程都结束、“本会话都允许”作废', async () => {
  const world = await started()
  const { call, detached, enable, command, fake, activity } = world
  await enable()
  const session = watchSession(world.core, 'a', 'box')
  // 先拿到“本会话都允许”
  const granted = call({ command: 'ls' })
  await settle()
  await respond(world, cardsOf(session)[0], 'session')
  await granted
  fake.start({
    id: 'p1',
    owner: { deviceId: 'box', threadId: 'a', harness: 'pi' },
    targetId: 'desktop',
    command: 'npm run dev',
    cwd: '/Users/dev/app',
    startedAt: 5,
  })
  const inSession = call({ path: '/x' }, { tool: 'read_file' })
  const global = detached({ command: 'id' })
  await settle()
  assert.equal(cardsOf(session).length, 1)
  assert.equal(activity.view?.pending.length, 1)
  assert.equal(activity.view?.running.length, 1)

  await command('device.tools.set', { deviceId: 'box', machine: false })
  assert.match(textOf(await inSession), /^\[litch:disabled\] .*Operate this computer/)
  assert.match(textOf(await global), /^\[litch:disabled\]/)
  await settle()
  assert.equal(cardsOf(session).length, 0)
  assert.deepEqual(activity.view, { running: [], pending: [] })
  assert.deepEqual(fake.stopped, ['box'])
  assert.equal(world.box()?.machine?.enabled, false)

  // 再打开：之前的“本会话都允许”不算数了
  await enable()
  void call({ command: 'ls' })
  await settle()
  assert.equal(cardsOf(session).length, 1)
})

test('主题 machine：执行器的进程表带上设备名和会话，变了整份推；结束一个、全部停', async () => {
  const world = await started()
  const { fake, activity, command, enable, detached } = world
  await enable()
  assert.deepEqual(activity.view, { running: [], pending: [] })
  fake.start({
    id: 'p2',
    owner: { deviceId: 'box', threadId: null, harness: 'dsh' },
    targetId: 'desktop',
    command: 'make',
    cwd: '/Users/dev',
    startedAt: 9,
  })
  assert.deepEqual(activity.view?.running, [
    {
      id: 'p2',
      deviceId: 'box',
      deviceName: 'dev-box',
      sessionId: null,
      harness: 'dsh',
      command: 'make',
      cwd: '/Users/dev',
      startedAt: 9,
    },
  ])
  await command('machine.process.kill', { processId: 'p2' })
  assert.deepEqual(activity.view?.running, [])
  await assert.rejects(command('machine.process.kill', { processId: 'p2' }), { code: 'notFound' })

  const waiting = detached({ command: 'id' })
  await settle()
  assert.equal(activity.view?.pending.length, 1)
  await command('machine.stopAll', {})
  assert.match(textOf(await waiting), /^\[litch:declined\] cancelled/)
  assert.deepEqual(activity.view, { running: [], pending: [] })
  assert.deepEqual(fake.stopped, [undefined])
})

test('设备断开、连回来时告诉执行器（断开 10 分钟由执行器计）', async () => {
  const { remote, fake, time } = await started()
  assert.deepEqual(fake.presence, [['box', true]])
  remote.last().drop()
  await settle()
  assert.deepEqual(fake.presence.at(-1), ['box', false])
  time.advance(60_000)
  await settle()
  await settle()
  assert.deepEqual(fake.presence.at(-1), ['box', true])
})

test('设置：审批方式和访问范围存起来；第一次切到自定义从内置名单抄一份，之后给什么存什么（去空、去重）', async () => {
  const world = await started()
  const { command, box, enable, call, fake } = world
  await command('device.machine.set', { deviceId: 'box', access: { mode: 'custom' } })
  assert.deepEqual(box()?.machine?.access, { mode: 'custom', custom: [...SENSITIVE_PRESETS] })
  await command('device.machine.set', {
    deviceId: 'box',
    access: { mode: 'custom', custom: [' ~/secret ', '', '~/secret', '/opt/keys'] },
  })
  assert.deepEqual(box()?.machine?.access, { mode: 'custom', custom: ['~/secret', '/opt/keys'] })
  // 切走再切回来：自定义的那份还在
  await command('device.machine.set', { deviceId: 'box', access: { mode: 'open' } })
  await command('device.machine.set', { deviceId: 'box', access: { mode: 'custom' } })
  assert.deepEqual(box()?.machine?.access.custom, ['~/secret', '/opt/keys'])
  await assert.rejects(command('device.machine.set', { deviceId: 'box', approval: 'sometimes' }), {
    code: 'invalid',
  })
  // 交给执行器的访问范围按设置算
  await enable()
  await command('device.machine.set', { deviceId: 'box', approval: 'never' })
  await call({ command: 'ls' })
  assert.deepEqual(fake.seen.at(-1)?.context.policy, {
    mode: 'custom',
    denied: ['~/secret', '/opt/keys'],
  })
  await command('device.machine.set', { deviceId: 'box', access: { mode: 'open' } })
  await call({ command: 'ls' })
  assert.deepEqual(fake.seen.at(-1)?.context.policy, { mode: 'open', denied: [] })
})

test('操作记录：按设备存在外壳给的存储里，新的在前、条数有上限，能清空', async () => {
  const world = await started()
  const { command, enable, call, logs } = world
  await enable()
  await command('device.machine.set', { deviceId: 'box', approval: 'never' })
  for (let n = 0; n < 3; n++) await call({ command: `echo ${n}` })
  const { entries } = (await command('machine.log', { deviceId: 'box' })) as {
    entries: MachineLogEntry[]
  }
  assert.deepEqual(
    entries.map((entry) => entry.summary),
    ['echo 2', 'echo 1', 'echo 0'],
  )
  assert.equal((logs.get('box') as unknown[]).length, 3)
  await command('machine.log.clear', { deviceId: 'box' })
  assert.deepEqual((await command('machine.log', { deviceId: 'box' })) as object, { entries: [] })
  assert.deepEqual(logs.get('box'), [])
})

test('存下来的设置：本机没有“操作这台电脑”的开关；审批方式、访问范围不合规矩的那一项丢掉', () => {
  const target = { kind: 'host', host: 'box', port: null, user: 'dev', keyFile: null }
  const saved = checkSaved({
    remotes: [{ id: 'ssh-1', name: 'box', target, wire: 'orange' }],
    tools: { local: { machine: true, browser: false }, 'ssh-1': { machine: true } },
    machine: {
      'ssh-1': { approval: 'each', access: 'nowhere', custom: ['~/a', 3, '~/a', ' '] },
      gone: { approval: 'never' },
    },
  })
  assert.deepEqual(saved.tools, { local: { browser: false }, 'ssh-1': { machine: true } })
  assert.deepEqual(saved.machine, { 'ssh-1': { approval: 'each', custom: ['~/a'] } })
})

test('UNATTENDED-MACHINE-002：无人值守时限时授权内的操作本机照常执行；提到禁止位置、别的会话才当场 unattended', async () => {
  const notice = 'Litch is running this session unattended (test).'
  const litchUnattended = { notice }
  const world = await started({
    timed: true,
    threads: ['a', 'b'].map((id) =>
      thread({ id, cwd: '/work/app', turns: [turn('t1', [], { status: 'inProgress' })] }),
    ),
  })
  const { call, enable, command } = world
  await enable()
  await command('device.machine.set', { deviceId: 'box', approval: 'each' })
  const session = watchSession(world.core, 'a', 'box')
  await command('timedApproval.grant', {
    deviceId: 'box',
    threadId: 'a',
    category: 'machine',
    hours: 4,
  })
  await settle()
  assert.equal(textOf(await call({ command: 'rm -rf build' }, { litchUnattended })), 'ok')
  assert.equal(cardsOf(session).length, 0)
  // 提到禁止位置的本来要问：不出卡
  await call({ command: 'cat ~/.ssh/id', flagged: ['~/.ssh'] }, { litchUnattended })
  assert.deepEqual(world.fake.outcomes.at(-1), { kind: 'unattended', message: notice })
  // 别的会话没有授权
  await call({ command: 'make' }, { threadId: 'b', litchUnattended })
  assert.deepEqual(world.fake.outcomes.at(-1), { kind: 'unattended', message: notice })
  assert.equal(cardsOf(session).length, 0)
})

test('无人值守：原调用立刻完成，回合结束不收卡；变更路径不执行，限时批准只运行指定的一张', async () => {
  const world = await started({ deferred: true, timed: true })
  await world.enable()
  const source = { litchUnattended: { notice: 'unattended' } }
  const session = watchSession(world.core, 'a', 'box')
  assert.equal(textOf(await world.call({ command: 'pwd' }, source)), 'submitted')
  assert.deepEqual(
    world.fake.outcomes.map(({ kind }) => kind),
    ['submitted'],
  )
  assert.deepEqual(cardsOf(session), [], '不进阻塞待答区')
  const first = world.activity.view?.deferred?.[0]
  assert.ok(first)
  world.remote.last().notify('turn/completed', { threadId: 'a', turn: turn('t1', []) })
  await settle()
  assert.equal(world.activity.view?.deferred?.[0]?.id, first.id)
  world.fake.replacePath()
  await world.command('machine.deferredAnswer', { deviceId: 'box', id: first.id, decision: 'once' })
  await settle()
  assert.equal(world.fake.outcomes.at(-1)?.kind, 'changed')
  const report = world.deferredCalls.findLast((entry) => entry.method === MACHINE.finish)
  assert.equal((report?.params as { outcome: string })?.outcome, 'failed')
  assert.equal(textOf(await world.call({ command: 'pwd' }, source)), 'submitted')
  assert.equal(textOf(await world.call({ command: 'true' }, source)), 'submitted')
  const cards = world.activity.view?.deferred ?? []
  assert.equal(cards.length, 2)
  await world.command('machine.deferredAnswer', {
    deviceId: 'box',
    id: cards[0]?.id,
    decision: 'timed',
    hours: 1,
  })
  await settle()
  assert.equal(world.fake.outcomes.at(-1)?.kind, 'allowed')
  assert.deepEqual(
    world.activity.view?.deferred?.map((card) => card.id),
    [cards[1]?.id],
  )
  assert.equal(textOf(await world.call({ command: 'echo again' }, source)), 'ok')
  assert.equal(world.deferredCalls.filter((entry) => entry.method === MACHINE.start).length, 2)
})

test('限时授权·操作本机：远程会话授权内（含逐条确认）执行与读都不再弹；提到禁止位置的仍弹；别的会话、撤销、到期后恢复', async () => {
  const world = await started({
    timed: true,
    threads: ['a', 'b'].map((id) =>
      thread({ id, cwd: '/work/app', turns: [turn('t1', [], { status: 'inProgress' })] }),
    ),
  })
  const { call, enable, command, time } = world
  await enable()
  await command('device.machine.set', { deviceId: 'box', approval: 'each' })
  const session = watchSession(world.core, 'a', 'box')
  // 卡片挂着时授予：这张按这一次允许答掉
  const waiting = call({ command: 'make' })
  await settle()
  assert.equal(cardsOf(session).length, 1)
  const grant = (await command('timedApproval.grant', {
    deviceId: 'box',
    threadId: 'a',
    category: 'machine',
    hours: 4,
  })) as { id: string }
  assert.equal(textOf(await waiting), 'ok')
  await settle()
  assert.equal(cardsOf(session).length, 0)
  // 授权内：逐条确认下的执行、读都不弹
  assert.equal(textOf(await call({ command: 'rm -rf build' })), 'ok')
  assert.equal(textOf(await call({ path: '/etc/hosts' }, { tool: 'read_file' })), 'ok')
  assert.equal(cardsOf(session).length, 0)
  // 提到禁止位置的仍要问
  const flagged = call({ command: 'cat ~/.ssh/id', flagged: ['~/.ssh'] })
  await settle()
  assert.equal(cardsOf(session).length, 1, '禁止位置不在限时授权里')
  await respond(world, cardsOf(session)[0], 'decline')
  await flagged
  // 别的会话照常问
  const other = watchSession(world.core, 'b', 'box')
  const elsewhere = call({ command: 'make' }, { threadId: 'b' })
  await settle()
  assert.equal(cardsOf(other).length, 1, '不跨会话')
  await command('session.respond', {
    deviceId: 'box',
    sessionId: 'b',
    requestId: cardsOf(other)[0]?.id,
    optionId: 'decline',
  })
  await elsewhere
  // 撤销立即恢复询问
  await command('timedApproval.revoke', { deviceId: 'box', id: grant.id })
  const revoked = call({ command: 'make' })
  await settle()
  assert.equal(cardsOf(session).length, 1, '撤销后恢复询问')
  await respond(world, cardsOf(session)[0], 'once')
  await revoked
  // 到期后恢复询问
  await command('timedApproval.grant', {
    deviceId: 'box',
    threadId: 'a',
    category: 'machine',
    hours: 1,
  })
  assert.equal(textOf(await call({ command: 'make' })), 'ok')
  time.advance(3_600_000)
  await settle()
  const expired = call({ command: 'make' })
  await settle()
  assert.equal(cardsOf(session).length, 1, '到期后恢复询问')
  await respond(world, cardsOf(session)[0], 'once')
  await expired
})

test('无人值守：同一桌面断线重连，对账后 copy 和 exec 均不出卡；离线期间撤销会恢复询问', async () => {
  const timedState: NonNullable<Parameters<typeof setup>[0]>['timedState'] = { grants: [] }
  const world = await started({ deferred: true, extended: true, timed: true, timedState })
  const bar = watchTimed(world)
  const litchUnattended = { notice: 'unattended' }
  const copy = () =>
    world.call(
      {
        from: { machine: 'desktop', path: '/fixture/from.txt' },
        to: { machine: 'session', path: '/fixture/to.txt' },
      },
      { tool: 'copy', litchUnattended },
    )
  const exec = () => world.call({ command: 'pwd' }, { litchUnattended })
  const opened = () => world.deferredCalls.filter(({ method }) => method === MACHINE.open).length
  const drop = async () => {
    world.remote.last().drop()
    await settle()
    assert.deepEqual(bar.grants(), [], '离线暂不显示可用的授权')
  }
  const reconnect = async () => {
    world.time.advance(60_000)
    await settle()
    await settle()
  }
  try {
    await world.enable()
    assert.equal(textOf(await copy()), 'submitted')
    const card = world.activity.view?.deferred?.[0]
    assert.ok(card)
    await world.command('machine.deferredAnswer', {
      deviceId: 'box',
      id: card.id,
      decision: 'timed',
      hours: 1,
    })
    await settle()
    const grant = timedState.grants[0]
    assert.ok(grant)
    assert.deepEqual(bar.grants(), [grant])

    await drop()
    // 模拟连接恢复后工具先到，名单回复后一拍才到。
    let releaseList: () => void = () => {}
    const list = new Promise<void>((resolve) => {
      releaseList = resolve
    })
    timedState.beforeList = () => list
    await reconnect()
    assert.ok(world.remote.last().seen.some(({ method }) => method === TIMED_APPROVAL.list))
    const executions = world.fake.seen.length
    const pendingCopy = copy()
    const pendingExec = exec()
    await settle()
    assert.equal(opened(), 1, '名单没回来不误出新卡')
    assert.equal(world.fake.seen.length, executions, '名单没回来也不能放行')
    delete timedState.beforeList
    releaseList()
    assert.deepEqual((await Promise.all([pendingCopy, pendingExec])).map(textOf), ['ok', 'ok'])
    assert.deepEqual(bar.grants(), [grant])
    assert.equal(opened(), 1, '两次操作均直接执行')

    await drop()
    timedState.grants = []
    await reconnect()
    assert.equal(textOf(await exec()), 'submitted')
    assert.deepEqual(bar.grants(), [])
    assert.equal(opened(), 2)
  } finally {
    bar.close()
    world.core.stop()
  }
})

test('重开同一桌面身份可恢复本机操作授权；改用另一身份不放行，手机只显示获准桌面', async () => {
  const timedState = { grants: [] as TimedApproval[] }
  const grantFiles = new Map<string, unknown>()
  const desktopId = randomUUID()
  const common = { deferred: true, timed: true, grantFiles, timedState }
  const first = await started({ ...common, desktopId })
  const give = { deviceId: 'box', threadId: 'a', category: 'machine', hours: 1 }
  const grant = (await first.command('timedApproval.grant', give)) as TimedApproval
  first.core.stop()

  const verify = async (world: Awaited<ReturnType<typeof started>>, permitted: boolean) => {
    const bar = watchTimed(world)
    try {
      await world.enable()
      assert.deepEqual(bar.grants(), permitted ? [grant] : [])
      const answer = await world.call(
        { command: 'pwd' },
        { litchUnattended: { notice: 'unattended' } },
      )
      assert.equal(textOf(answer), permitted ? 'ok' : 'submitted')
    } finally {
      bar.close()
      world.core.stop()
    }
  }
  await verify(await started({ ...common, desktopId }), true)
  await verify(await started({ ...common, desktopId: randomUUID() }), false)

  const phone = await started({ ...common, machine: false })
  const bar = watchTimed(phone)
  try {
    assert.equal(bar.grants()[0]?.machineDesktop, DESKTOP.name)
    await phone.command('timedApproval.revoke', { deviceId: 'box', id: grant.id })
    assert.deepEqual(bar.grants(), [])
  } finally {
    bar.close()
    phone.core.stop()
  }
  await verify(await started({ ...common, desktopId }), false)
})

test('远程答卡必须经过 Mac 核对；设备名单不能自己授予本机执行权限', async () => {
  const mark = 'A'.repeat(86) + '=='
  const hashes: string[] = []
  const world = await started({
    deferred: true,
    timed: true,
    signing: {
      desktopId: randomUUID(),
      hash: (payload) => {
        hashes.push(payload)
        return createHash('sha256').update(payload).digest('hex')
      },
      verify: async (_device, _card, answer) => answer.signature === mark,
    },
  })
  await world.enable()
  const remote = world.remote.last()
  const source = { litchUnattended: { notice: 'unattended' } }
  remote.notify('litch/timedApproval/changed', {
    grants: [
      {
        id: 'forwarder-claim',
        threadId: 'a',
        category: 'machine',
        scope: '',
        expiresAt: world.time.clock.now() + 3_600_000,
      },
    ],
  })
  await settle()
  assert.equal(textOf(await world.call({ command: 'pwd' }, source)), 'submitted')
  const opened = world.deferredCalls.find(({ method }) => method === MACHINE.open)
    ?.params as MachineApprovalCard
  assert.ok(opened?.review)
  assert.ok(hashes[0]?.includes('pwd'))
  const { desktopId, nonce, version, payloadHash } = opened.review
  const proof: MachinePhoneAnswer = {
    id: opened.id,
    threadId: opened.threadId,
    expiresAt: opened.expiresAt,
    desktopId,
    nonce,
    version,
    payloadHash,
    phoneId: 'f83898df0bef57a4',
    decision: 'timed',
    hours: 1,
    signature: mark,
  }
  const check = async (wire: unknown, accepted: boolean) => {
    const reply = await remote.ask(MACHINE.verify, wire)
    assert.ok('result' in reply)
    assert.deepEqual(reply.result, { accepted })
  }
  await check({ ...proof, signature: undefined }, false)
  await check({ ...proof, signature: 'B'.repeat(86) + '==' }, false)
  await check({ ...proof, nonce: randomUUID() }, false)
  await check({ ...proof, expiresAt: proof.expiresAt - 1 }, false)
  assert.equal(world.deferredCalls.filter(({ method }) => method === MACHINE.start).length, 0)
  await check(proof, true)
  await check(proof, false)
  assert.equal(textOf(await world.call({ command: 'echo allowed' }, source)), 'ok')
  assert.equal(world.deferredCalls.filter(({ method }) => method === MACHINE.start).length, 1)
})

test('无人值守 read_file：17 KB 与 64 KB 完整走异步审批回传，超限与图片不回落通用 unattendedNotice', async () => {
  const desktop = new FakeMachine('desktop', 'desktop', DESKTOP)
  const sessionMachine = new FakeMachine('session', 'session', {
    name: 'dev-box',
    hostname: 'box.internal',
    system: 'Linux x86_64',
    home: '/home/dev',
    shell: '/bin/bash',
  })
  const doc17k = '中文日志行\n'.repeat(1100) // ~17.6 KB UTF-8
  const doc64k = '汉'.repeat(10_000) + 'a'.repeat(MACHINE_APPROVAL_DEFERRED_READ_BYTES - 30_000) // 精确 64 KiB
  const doc70k = 'z'.repeat(70_000)
  desktop.fs.file('/Users/dev/report-17k.md', doc17k)
  desktop.fs.file('/Users/dev/report-64k.txt', doc64k)
  desktop.fs.file('/Users/dev/report-70k.txt', doc70k)
  desktop.fs.file('/Users/dev/shot.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]))

  const world = await started({
    deferred: true,
    extended: true,
    timed: true,
    executor: (clock) => {
      const real = createMachineExecutor({ clock })
      return {
        ...real,
        call: (tool, args, context) =>
          real.call(tool, args, {
            ...context,
            target: (id) => (id === 'desktop' ? desktop : id === 'session' ? sessionMachine : null),
            targets: () => [desktop, sessionMachine],
          }),
      }
    },
  })
  try {
    await world.enable()
    const notice = 'Litch is running this session unattended. Do not retry.'
    const unattended = { tool: 'read_file', litchUnattended: { notice } }

    const waitFinish = async (afterCount: number) => {
      for (let i = 0; i < 40; i++) {
        const finishes = world.deferredCalls.filter(({ method }) => method === MACHINE.finish)
        if (finishes.length > afterCount)
          return finishes.at(-1)?.params as { outcome: string; text?: string }
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      return undefined
    }

    // 1. 17 KB 文件（传 length: 20000）进入异步审批，批准后完整无截断回传
    const r17 = await world.call({ path: '~/report-17k.md', length: 20_000 }, unattended)
    assert.match(textOf(r17), /Submitted for approval/)
    const card17 = world.activity.view?.deferred?.[0]
    assert.ok(card17)
    await world.command('machine.deferredAnswer', {
      deviceId: 'box',
      id: card17.id,
      decision: 'once',
    })
    const finish17 = await waitFinish(0)
    assert.equal(finish17?.outcome, 'completed')
    assert.equal(
      finish17?.text,
      `/Users/dev/report-17k.md (${Buffer.byteLength(doc17k)} bytes)\n${doc17k}`,
    )

    // 2. 64 KB（含中文 UTF-8 与 ASCII）完整无截断回传
    const r64 = await world.call({ path: '~/report-64k.txt' }, unattended)
    assert.match(textOf(r64), /Submitted for approval/)
    const card64 = world.activity.view?.deferred?.[0]
    assert.ok(card64)
    await world.command('machine.deferredAnswer', {
      deviceId: 'box',
      id: card64.id,
      decision: 'once',
    })
    const finish64 = await waitFinish(1)
    assert.equal(finish64?.outcome, 'completed')
    assert.equal(
      finish64?.text,
      `/Users/dev/report-64k.txt (${MACHINE_APPROVAL_DEFERRED_READ_BYTES} bytes)\n${doc64k}`,
    )

    // 3. 超过 64 KB（length: 70000 且文件 70 KB）返回清晰可操作提示，不回落通用 unattendedNotice
    const openedBefore = world.deferredCalls.filter(({ method }) => method === MACHINE.open).length
    const over = textOf(await world.call({ path: '~/report-70k.txt', length: 70_000 }, unattended))
    assert.match(over, /^\[litch:invalid\]/)
    assert.match(over, /64 KB/)
    assert.match(over, /offset/)
    assert.match(over, /length <= 65536/)
    assert.match(over, /litch_machine\.copy/)
    assert.equal(over.includes(notice), false)

    // 4. 图片文件返回清晰可操作提示引导 copy，不回落通用 unattendedNotice
    const img = textOf(await world.call({ path: '~/shot.png' }, unattended))
    assert.match(img, /^\[litch:invalid\]/)
    assert.match(img, /image/i)
    assert.match(img, /litch_machine\.copy/)
    assert.equal(img.includes(notice), false)

    // 5. write_file 超 4 KiB 同样返回明确提示而非通用 unattendedNotice
    const bigWrite = textOf(
      await world.call(
        { path: '~/out.txt', content: 'w'.repeat(MACHINE_APPROVAL_DEFERRED_WRITE_BYTES + 10) },
        { tool: 'write_file', litchUnattended: { notice } },
      ),
    )
    assert.match(bigWrite, /^\[litch:invalid\]/)
    assert.match(bigWrite, /4 KiB/)
    assert.match(bigWrite, /litch_machine\.copy/)
    assert.equal(bigWrite.includes(notice), false)
    assert.equal(
      world.deferredCalls.filter(({ method }) => method === MACHINE.open).length,
      openedBefore,
      '不支持异步审批的调用不得创建卡片',
    )

    // 6. 已有定时授权时，70 KB 与图片均直接执行成功，不受异步审批门槛限制
    await world.command('timedApproval.grant', {
      deviceId: 'box',
      threadId: 'a',
      category: 'machine',
      hours: 1,
    })
    await settle()
    const direct70 = await world.call({ path: '~/report-70k.txt', length: 70_000 }, unattended)
    assert.equal(textOf(direct70), `/Users/dev/report-70k.txt (${doc70k.length} bytes)\n${doc70k}`)
    const directImg = (await world.call({ path: '~/shot.png' }, unattended)) as {
      result?: ClientToolCallResponse
    }
    assert.equal(directImg.result?.success, true)
    assert.equal(directImg.result?.contentItems[1]?.type, 'inputImage')
  } finally {
    world.core.stop()
  }
})
