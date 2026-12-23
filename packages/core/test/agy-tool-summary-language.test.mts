import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CONFIG_NAMESPACE } from '../../protocol/src/client-tools-config.mjs'
import { EXTENSION } from '../../protocol/src/device.mjs'
import { MANAGER_DEFAULT_CONTACT, MANAGER_DEFAULT_DISPATCH } from '../../protocol/src/manager.mjs'
import { UI_LANGUAGE_FIELD } from '../../protocol/src/tool-summary-language.mjs'
import { connectChannel, createCore, createPortPair, serveChannel } from '../src/index.mjs'
import { fakeDevice, harness } from './fake-device.mjs'
import { fakeOpener, type Handler } from './fake-server.mjs'
import { thread, turn } from './fixtures.mjs'
import { fakeClock, settle } from './helpers.mjs'
import { watchSession } from './wire.mjs'

function bootCore(
  handlers: Record<string, Handler>,
  options: { kind?: 'local' | 'ssh'; desktopLang?: () => 'zh-CN' | 'en' } = {},
) {
  const { clock } = fakeClock()
  const server = fakeOpener(handlers)
  let opens = 0
  const core = createCore({
    clock,
    version: '0.61.1',
    ...(options.desktopLang ? { config: { lang: options.desktopLang } } : {}),
    devices: [
      {
        id: 'remote',
        name: 'Remote',
        host: 'dev@remote',
        kind: options.kind ?? 'ssh',
        target: null,
        wire: 'green',
        open(callbacks) {
          opens++
          return server.open(callbacks)
        },
      },
    ],
  })
  const [uiPort, corePort] = createPortPair()
  const unserve = serveChannel(corePort, core, { clock })
  const channel = connectChannel(uiPort)
  core.start()
  return {
    clock,
    core,
    server,
    opens: () => opens,
    channel,
    stop() {
      channel.close()
      unserve()
      core.stop()
    },
  }
}

test('仅桌面端在握手与新建动作携带 litchUiLanguage 且不重连；发消息/恢复/旧设备/移动端/直连单引擎均不携带', async () => {
  let lang: 'zh-CN' | 'en' = 'zh-CN'
  let seq = 0
  const seen: { method: string; params: Record<string, unknown> }[] = []
  const startedThread = thread({ id: 'agy-1', cwd: '/work/app', turns: [] })
  const { handlers: baseDevice } = fakeDevice([
    harness('agy', {
      declaration: {
        extensions: ['clientTools', 'threadCapabilities', 'acpControls'],
        features: { steer: false } as never,
        permissionPresets: [],
      },
    }),
  ])

  const withUiLang = (enabled: boolean): Record<string, Handler> => ({
    ...baseDevice,
    'runtime/info': (params) => {
      const info = baseDevice['runtime/info']?.(params) as {
        device: { extensions: string[] }
      }
      return {
        ...info,
        device: {
          ...info.device,
          extensions: [
            ...new Set([
              ...info.device.extensions,
              EXTENSION.sessionTree,
              EXTENSION.manager,
              ...(enabled ? [EXTENSION.uiLanguage] : []),
            ]),
          ].filter((name) => enabled || name !== EXTENSION.uiLanguage),
        },
      }
    },
    'thread/list': () => ({ data: [], nextCursor: null, backwardsCursor: null }),
    'litch/manager/list': () => ({ managers: [] }),
  })

  const desktop = bootCore(
    {
      ...withUiLang(true),
      initialize: (params) => {
        seen.push({ method: 'initialize', params: params as Record<string, unknown> })
        return baseDevice.initialize?.(params) ?? { userAgent: 'fake' }
      },
      'thread/start': (params) => {
        seen.push({ method: 'thread/start', params: params as Record<string, unknown> })
        return {
          thread: { ...startedThread, id: `agy-${++seq}`, harness: 'agy' },
          model: 'm',
          reasoningEffort: null,
        }
      },
      'thread/resume': (params) => {
        seen.push({ method: 'thread/resume', params: params as Record<string, unknown> })
        return { thread: { ...startedThread, harness: 'agy' }, model: 'm', reasoningEffort: null }
      },
      'turn/start': (params) => {
        seen.push({ method: 'turn/start', params: params as Record<string, unknown> })
        return { turn: turn(`t-${++seq}`, [], { status: 'completed' }) }
      },
      'litch/manager/create': (params) => {
        seen.push({ method: 'litch/manager/create', params: params as Record<string, unknown> })
        return {
          manager: {
            id: 'm1',
            name: 'M',
            harness: 'agy',
            cwd: '/work/app',
            threadId: 't-mgr',
            status: 'active',
            createdAt: 1,
            updatedAt: 1,
          },
        }
      },
      'litch/session/start': (params) => {
        seen.push({ method: 'litch/session/start', params: params as Record<string, unknown> })
        return { threadId: 'child-1' }
      },
      'litch/sessionProposal/accept': (params) => {
        seen.push({
          method: 'litch/sessionProposal/accept',
          params: params as Record<string, unknown>,
        })
        return { threadId: 'prop-1' }
      },
      'thread/read': () => ({
        thread: { ...thread({ id: 'child-1', cwd: '/work/app' }), harness: 'agy' },
      }),
    },
    { kind: 'local', desktopLang: () => lang },
  )

  try {
    await settle()
    const initCaps = (seen.find((entry) => entry.method === 'initialize')?.params.capabilities ??
      {}) as {
      litchExtensions?: string[]
      litchClientTools?: { namespaces?: string[] }
      [UI_LANGUAGE_FIELD]?: string
    }
    assert.ok(initCaps.litchExtensions?.includes(EXTENSION.uiLanguage))
    assert.ok(initCaps.litchClientTools?.namespaces?.includes(CONFIG_NAMESPACE))
    assert.equal(initCaps[UI_LANGUAGE_FIELD], 'zh-CN')

    // 1. 桌面中文新建对话、新建经理均携带 zh-CN；turn/start 不携带
    await desktop.channel.command('session.create', {
      deviceId: 'remote',
      harness: 'agy',
      cwd: '/work/app',
      text: '你好',
    })
    assert.equal(
      seen.filter((entry) => entry.method === 'thread/start').at(-1)?.params[UI_LANGUAGE_FIELD],
      'zh-CN',
    )
    assert.equal(
      UI_LANGUAGE_FIELD in
        (seen.filter((entry) => entry.method === 'turn/start').at(-1)?.params ?? {}),
      false,
      'turn/start 不应携带 litchUiLanguage',
    )

    await desktop.channel.command('managers.create', {
      deviceId: 'remote',
      manager: {
        name: 'M',
        harness: 'agy',
        cwd: '/work/app',
        model: null,
        effort: null,
        scope: '',
        template: 'blank',
        dispatch: { ...MANAGER_DEFAULT_DISPATCH },
        contact: { ...MANAGER_DEFAULT_CONTACT },
        rules: '',
        firstTask: '',
      },
    })
    assert.equal(
      seen.filter((entry) => entry.method === 'litch/manager/create').at(-1)?.params[
        UI_LANGUAGE_FIELD
      ],
      'zh-CN',
    )

    // 2. 桌面切英文：不重连，后续新建对话/子会话/任务卡携带 en；老会话恢复与发消息不携带
    lang = 'en'
    await desktop.channel.command('session.create', {
      deviceId: 'remote',
      harness: 'agy',
      cwd: '/work/app',
      text: 'hello en',
    })
    assert.equal(
      seen.filter((entry) => entry.method === 'thread/start').at(-1)?.params[UI_LANGUAGE_FIELD],
      'en',
    )
    await desktop.channel.command('session.spawn', {
      deviceId: 'remote',
      parentId: 'agy-1',
      kind: 'fresh',
      title: 'sub',
      prompt: 'do',
      wakeParent: false,
    })
    assert.equal(
      seen.filter((entry) => entry.method === 'litch/session/start').at(-1)?.params[
        UI_LANGUAGE_FIELD
      ],
      'en',
    )
    await desktop.channel.command('session.proposal.accept', {
      deviceId: 'remote',
      sessionId: 'agy-1',
      proposalId: 'p-1',
    })
    assert.equal(
      seen.filter((entry) => entry.method === 'litch/sessionProposal/accept').at(-1)?.params[
        UI_LANGUAGE_FIELD
      ],
      'en',
    )

    const watch = watchSession(desktop.core, 'remote', 'agy-1')
    await settle()
    await desktop.channel.command('session.send', {
      deviceId: 'remote',
      sessionId: 'agy-1',
      text: 'next turn',
    })
    watch.close()
    assert.equal(
      UI_LANGUAGE_FIELD in
        (seen.filter((entry) => entry.method === 'thread/resume').at(-1)?.params ?? {}),
      false,
    )
    assert.equal(
      UI_LANGUAGE_FIELD in
        (seen.filter((entry) => entry.method === 'turn/start').at(-1)?.params ?? {}),
      false,
    )
    assert.equal(desktop.opens(), 1, '切语言不得触发重连')
  } finally {
    desktop.stop()
  }

  // 3. 移动端（无 config）：握手不带 litchUiLanguage、不声明 litch_config，新建也不带 litchUiLanguage
  const mobileSeen: { method: string; params: Record<string, unknown> }[] = []
  const mobile = bootCore(
    {
      ...withUiLang(true),
      initialize: (params) => {
        mobileSeen.push({ method: 'initialize', params: params as Record<string, unknown> })
        return baseDevice.initialize?.(params) ?? { userAgent: 'fake' }
      },
      'thread/start': (params) => {
        mobileSeen.push({ method: 'thread/start', params: params as Record<string, unknown> })
        return {
          thread: { ...startedThread, id: 'mob-1', harness: 'agy' },
          model: 'm',
          reasoningEffort: null,
        }
      },
      'turn/start': () => ({ turn: turn('turn-mob', [], { status: 'completed' }) }),
    },
    { kind: 'local' },
  )
  try {
    await settle()
    const mobileCaps = (mobileSeen[0]?.params.capabilities ?? {}) as Record<string, unknown>
    assert.equal(UI_LANGUAGE_FIELD in mobileCaps, false)
    assert.equal(mobileCaps.litchClientTools, undefined)
    await mobile.channel.command('session.create', {
      deviceId: 'remote',
      harness: 'agy',
      cwd: '/work/app',
      text: 'from mobile',
    })
    assert.equal(
      UI_LANGUAGE_FIELD in
        (mobileSeen.find((entry) => entry.method === 'thread/start')?.params ?? {}),
      false,
    )
  } finally {
    mobile.stop()
  }

  // 4. 旧设备（未声明 uiLanguage）：桌面端新建不附带 litchUiLanguage
  const legacyStarts: Record<string, unknown>[] = []
  const legacy = bootCore(
    {
      ...withUiLang(false),
      'thread/start': (params) => {
        legacyStarts.push(params as Record<string, unknown>)
        return {
          thread: { ...startedThread, id: 'legacy-1', harness: 'agy' },
          model: 'm',
          reasoningEffort: null,
        }
      },
      'turn/start': () => ({ turn: turn('turn-legacy', [], { status: 'completed' }) }),
    },
    { desktopLang: () => 'zh-CN' },
  )
  try {
    await settle()
    await legacy.channel.command('session.create', {
      deviceId: 'remote',
      harness: 'agy',
      cwd: '/work/app',
      text: 'old device',
    })
    assert.equal(UI_LANGUAGE_FIELD in (legacyStarts[0] ?? {}), false)
  } finally {
    legacy.stop()
  }

  // 5. 直连单引擎 agy（mode=single）：不附带 litchUiLanguage，也不额外触发 thread/resume
  const singleResumes: Record<string, unknown>[] = []
  const singleStarts: Record<string, unknown>[] = []
  const singleThread = thread({ id: 'single-1', cwd: '/work/app', turns: [] })
  const single = bootCore(
    {
      'runtime/info': () => ({
        engine: 'agy',
        protocolVersion: '0.163.0',
        cliBuild: '1.5.30',
        capabilities: [],
        releaseReady: true,
        extensions: ['clientTools', 'threadCapabilities', 'acpControls'],
      }),
      'project/list': () => ({ data: [], nextCursor: null }),
      'thread/list': () => ({
        data: [singleThread],
        nextCursor: null,
        backwardsCursor: null,
      }),
      'thread/start': (params) => {
        singleStarts.push(params as Record<string, unknown>)
        return { thread: singleThread, model: 'm', reasoningEffort: null }
      },
      'thread/resume': (params) => {
        singleResumes.push(params as Record<string, unknown>)
        return { thread: singleThread, model: 'm', reasoningEffort: null }
      },
      'turn/start': () => ({ turn: turn('turn-s1', [], { status: 'completed' }) }),
    },
    { desktopLang: () => 'zh-CN' },
  )
  try {
    await settle()
    await single.channel.command('session.create', {
      deviceId: 'remote',
      cwd: '/work/app',
      text: 'single new',
    })
    assert.equal(UI_LANGUAGE_FIELD in (singleStarts[0] ?? {}), false)
    const watch = watchSession(single.core, 'remote', 'single-1')
    await settle()
    const resumesBeforeSend = singleResumes.length
    await single.channel.command('session.send', {
      deviceId: 'remote',
      sessionId: 'single-1',
      text: 'single turn',
    })
    watch.close()
    assert.equal(singleResumes.length, resumesBeforeSend)
  } finally {
    single.stop()
  }
})
