import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EXTENSION } from '../../protocol/src/device.mjs'
import {
  toolSummaryLanguageFromTools,
  UI_LANGUAGE_FIELD,
} from '../../protocol/src/tool-summary-language.mjs'
import { connectChannel, createCore, createPortPair, serveChannel } from '../src/index.mjs'
import { fakeDevice, harness } from './fake-device.mjs'
import { fakeOpener, type Handler } from './fake-server.mjs'
import { thread, turn } from './fixtures.mjs'
import { fakeClock, settle } from './helpers.mjs'
import { watchSession } from './wire.mjs'

function bootCore(handlers: Record<string, Handler>, getLang: () => 'zh-CN' | 'en') {
  const { clock } = fakeClock()
  const server = fakeOpener(handlers)
  let opens = 0
  const core = createCore({
    clock,
    version: '0.61.1',
    config: { lang: getLang },
    devices: [
      {
        id: 'remote',
        name: 'Remote',
        host: 'dev@remote',
        kind: 'ssh',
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

test('核心随发起动作（含排队）动态携带 litchUiLanguage 且不重连，旧设备不携带，thread/resume 不携带', async () => {
  let currentLang: 'zh-CN' | 'en' = 'zh-CN'
  let uiLangExt = true
  let turnSeq = 0
  const recorded: { method: string; params: Record<string, unknown> }[] = []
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
  const rig = bootCore(
    {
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
                ...(uiLangExt ? [EXTENSION.uiLanguage] : []),
              ]),
            ].filter((name) => uiLangExt || name !== EXTENSION.uiLanguage),
          },
        }
      },
      'thread/list': () => ({ data: [], nextCursor: null, backwardsCursor: null }),
      'litch/manager/list': () => ({ managers: [] }),
      'thread/start': (params) => {
        recorded.push({ method: 'thread/start', params: params as Record<string, unknown> })
        return { thread: { ...startedThread, harness: 'agy' }, model: 'm', reasoningEffort: null }
      },
      'thread/resume': (params) => {
        recorded.push({ method: 'thread/resume', params: params as Record<string, unknown> })
        return { thread: { ...startedThread, harness: 'agy' }, model: 'm', reasoningEffort: null }
      },
      'turn/start': (params) => {
        recorded.push({ method: 'turn/start', params: params as Record<string, unknown> })
        const id = `t${++turnSeq}`
        return { turn: turn(id, [], { status: turnSeq === 2 ? 'inProgress' : 'completed' }) }
      },
      'litch/session/start': (params) => {
        recorded.push({ method: 'litch/session/start', params: params as Record<string, unknown> })
        return { threadId: 'child-1' }
      },
      'thread/read': () => ({
        thread: { ...thread({ id: 'child-1', cwd: '/work/app' }), harness: 'agy' },
      }),
    },
    () => currentLang,
  )
  try {
    await settle()
    const connectionsBefore = rig.opens()

    await rig.channel.command('session.create', {
      deviceId: 'remote',
      harness: 'agy',
      cwd: '/work/app',
      text: '你好',
    })
    assert.equal(
      recorded.find((r) => r.method === 'thread/start')?.params[UI_LANGUAGE_FIELD],
      'zh-CN',
    )
    assert.equal(
      recorded.find((r) => r.method === 'turn/start')?.params[UI_LANGUAGE_FIELD],
      'zh-CN',
    )

    // 切换语言不重连；打开会话（thread/resume）不带语言；实际发送带英文
    currentLang = 'en'
    const watch = watchSession(rig.core, 'remote', 'agy-1')
    await settle()
    assert.equal(
      recorded.find((r) => r.method === 'thread/resume')?.params[UI_LANGUAGE_FIELD],
      undefined,
    )

    // 发送一条保持 inProgress 的回合，在其运行期间切换回中文并排队发送下一条
    await rig.channel.command('session.send', {
      deviceId: 'remote',
      sessionId: 'agy-1',
      text: 'running turn',
    })
    assert.equal(
      recorded.filter((r) => r.method === 'turn/start').at(-1)?.params[UI_LANGUAGE_FIELD],
      'en',
    )

    currentLang = 'zh-CN'
    await rig.channel.command('session.send', {
      deviceId: 'remote',
      sessionId: 'agy-1',
      text: 'queued chinese turn',
      now: false,
    })
    // 结束运行中的回合，队列自动发出下一条并携带最新语言 zh-CN
    rig.server.last().notify('turn/completed', {
      threadId: 'agy-1',
      turn: turn('t2', [], { status: 'completed' }),
    })
    await settle()
    assert.equal(
      recorded.filter((r) => r.method === 'turn/start').at(-1)?.params[UI_LANGUAGE_FIELD],
      'zh-CN',
    )
    assert.equal(rig.opens(), connectionsBefore, '切换语言不得触发重连')

    await rig.channel.command('session.spawn', {
      deviceId: 'remote',
      parentId: 'agy-1',
      kind: 'fresh',
      title: 'child',
      prompt: 'check',
      wakeParent: false,
    })
    assert.equal(
      recorded.find((r) => r.method === 'litch/session/start')?.params[UI_LANGUAGE_FIELD],
      'zh-CN',
    )
    watch.close()
  } finally {
    rig.stop()
  }

  // 模拟旧设备（未声明 uiLanguage）：绝不发送 litchUiLanguage
  uiLangExt = false
  recorded.length = 0
  const oldRig = bootCore(
    {
      ...baseDevice,
      'runtime/info': (params) => {
        const info = baseDevice['runtime/info']?.(params) as {
          device: { extensions: string[] }
        }
        return {
          ...info,
          device: {
            ...info.device,
            extensions: info.device.extensions.filter((name) => name !== EXTENSION.uiLanguage),
          },
        }
      },
      'thread/list': () => ({ data: [], nextCursor: null, backwardsCursor: null }),
      'thread/start': (params) => {
        recorded.push({ method: 'thread/start', params: params as Record<string, unknown> })
        return { thread: { ...startedThread, harness: 'agy' }, model: 'm', reasoningEffort: null }
      },
      'turn/start': (params) => {
        recorded.push({ method: 'turn/start', params: params as Record<string, unknown> })
        return { turn: turn(`t${++turnSeq}`, [], { status: 'completed' }) }
      },
    },
    () => 'zh-CN',
  )
  try {
    await settle()
    await oldRig.channel.command('session.create', {
      deviceId: 'remote',
      harness: 'agy',
      cwd: '/work/app',
      text: 'old device',
    })
    assert.equal(
      recorded.find((r) => r.method === 'thread/start')?.params[UI_LANGUAGE_FIELD],
      undefined,
    )
    assert.equal(
      recorded.find((r) => r.method === 'turn/start')?.params[UI_LANGUAGE_FIELD],
      undefined,
    )
  } finally {
    oldRig.stop()
  }
})

test('直连单引擎 agy：新建与切语言下一轮经 dynamicTools 同步，旧固化底座失败不打断发送', async () => {
  let currentLang: 'zh-CN' | 'en' = 'zh-CN'
  let rejectResume = false
  let turnSeq = 0
  const recorded: { method: string; params: Record<string, unknown> }[] = []
  const t = thread({ id: 'single-1', cwd: '/work/app', turns: [] })
  const rig = bootCore(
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
      'thread/list': () => ({ data: [t], nextCursor: null, backwardsCursor: null }),
      'thread/start': (params) => {
        recorded.push({ method: 'thread/start', params: params as Record<string, unknown> })
        return { thread: t, model: 'm', reasoningEffort: null }
      },
      'thread/resume': (params) => {
        const record = params as Record<string, unknown>
        recorded.push({ method: 'thread/resume', params: record })
        if (rejectResume && Array.isArray(record.dynamicTools)) throw new Error('不支持原地更新')
        return { thread: t, model: 'm', reasoningEffort: null }
      },
      'turn/start': (params) => {
        recorded.push({ method: 'turn/start', params: params as Record<string, unknown> })
        return { turn: turn(`s${++turnSeq}`, [], { status: 'completed' }) }
      },
    },
    () => currentLang,
  )
  try {
    await settle()
    await rig.channel.command('session.create', {
      deviceId: 'remote',
      cwd: '/work/app',
      text: '第一轮',
    })
    const startTools = recorded.find((r) => r.method === 'thread/start')?.params.dynamicTools
    assert.equal(toolSummaryLanguageFromTools(startTools), 'zh-CN')

    // 切回英文后发送下一轮：同步移除 litch_tool_summary
    currentLang = 'en'
    const watch = watchSession(rig.core, 'remote', 'single-1')
    await settle()
    await rig.channel.command('session.send', {
      deviceId: 'remote',
      sessionId: 'single-1',
      text: 'second',
    })
    const syncResume = recorded
      .filter((r) => r.method === 'thread/resume')
      .find((r) => Array.isArray(r.params.dynamicTools))
    assert.ok(syncResume)
    assert.equal(toolSummaryLanguageFromTools(syncResume.params.dynamicTools), 'en')

    // 模拟旧固化底座拒绝原地更新：仍照常发出 turn/start，不打断用户发送
    currentLang = 'zh-CN'
    rejectResume = true
    const turnsBefore = recorded.filter((r) => r.method === 'turn/start').length
    await rig.channel.command('session.send', {
      deviceId: 'remote',
      sessionId: 'single-1',
      text: 'third',
    })
    assert.equal(recorded.filter((r) => r.method === 'turn/start').length, turnsBefore + 1)
    watch.close()
  } finally {
    rig.stop()
  }
})
