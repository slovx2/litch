import assert from 'node:assert/strict'
import test from 'node:test'
import {
  connectChannel,
  createCore,
  createMockCore,
  createPortPair,
  serveChannel,
} from '../src/index.mjs'
import { fakeDevice, harness } from './fake-device.mjs'
import { fakeOpener, RpcFailure } from './fake-server.mjs'
import { fakeClock, settle } from './helpers.mjs'

const never = { aborted: false, addEventListener() {} }

test('账号命令经真实核心路由到指定设备与 harness；只透传方法标识，错误不当作成功', async () => {
  const fake = fakeDevice([
    harness('agy', { declaration: { extensions: ['acpControls'] } }),
    harness('pi'),
  ])
  let status = 'signedOut'
  let rejectLogin = false
  let selectBehavior: 'busy' | 'ok' = 'busy'
  const peer = fakeOpener({
    ...fake.handlers,
    'litch/acp/accounts/list': () => ({
      accounts: [],
      subscription: true,
      current: 'default',
      forceSelect: true,
    }),
    'litch/acp/accounts/select': (params: any) => {
      if (selectBehavior === 'busy') throw new RpcFailure(-32071, 'waiting')
      return { current: params.litchAgyAccountId }
    },
    'litch/acp/auth/read': () => ({
      methods: [{ id: 'oauth-personal', name: 'Google', type: 'agent', description: null }],
      logout: true,
      instruction: 'agy acp --login',
      status,
    }),
    'litch/acp/auth/authenticate': () => {
      if (rejectLogin) throw new RpcFailure(-32603, 'login failed')
      status = 'signedIn'
      return {}
    },
    'litch/acp/auth/logout': () => {
      status = 'signedOut'
      return {}
    },
  })
  const core = createCore({
    clock: fakeClock().clock,
    version: '0',
    log: () => {},
    devices: [
      {
        id: 'dev',
        name: 'test',
        host: 'test',
        kind: 'local',
        target: null,
        wire: 'green',
        open: peer.open,
      },
    ],
  })
  const call = (method: string, extra = {}) =>
    core.command(method, { deviceId: 'dev', harness: 'agy', ...extra }, never)
  core.start()
  try {
    for (let i = 0; i < 5; i++) await settle()
    const init = peer.last().seen.find((r) => r.method === 'initialize')?.params as any
    assert.ok(init.capabilities.litchExtensions.includes('acpControls'))
    assert.equal(((await call('acp.auth.read')) as any).status, 'signedOut')
    assert.equal(
      peer.last().seen.some((r) => r.method === 'litch/acp/auth/authenticate'),
      false,
    )
    await call('acp.auth.authenticate', { methodId: 'oauth-personal', token: 'do-not-forward' })
    assert.equal(((await call('acp.auth.read')) as any).status, 'signedIn')
    assert.deepEqual(
      peer.last().seen.find((r) => r.method === 'litch/acp/auth/authenticate')?.params,
      { harness: 'agy', methodId: 'oauth-personal' },
    )
    await call('acp.auth.logout')
    assert.equal(((await call('acp.auth.read')) as any).status, 'signedOut')
    rejectLogin = true
    await assert.rejects(call('acp.auth.authenticate', { methodId: 'oauth-personal' }))
    await assert.rejects(call('acp.auth.read', { harness: 'pi' }), { code: 'unsupported' })
    const [ui, host] = createPortPair()
    const stop = serveChannel(host, core, { clock: fakeClock().clock })
    const channel = connectChannel(ui)
    try {
      const params = { deviceId: 'dev', litchAgyAccountId: 'target', expectedCurrent: 'default' }
      const listed = await channel.command('agy.accounts.list', { deviceId: 'dev' })
      assert.equal(listed.forceSelect, true)
      await assert.rejects(channel.command('agy.accounts.select', params), {
        code: 'busy',
        key: 'agyAccountIdle',
      })
      assert.deepEqual(
        peer.last().seen.find((r) => r.method === 'litch/acp/accounts/select')?.params,
        { harness: 'agy', litchAgyAccountId: 'target', expectedCurrent: 'default' },
      )
      // force:true 必须绑定 expectedCurrent，缺失时核心直接拒绝且不发请求
      const sentBefore = peer
        .last()
        .seen.filter((r) => r.method === 'litch/acp/accounts/select').length
      await assert.rejects(
        channel.command('agy.accounts.select', {
          deviceId: 'dev',
          litchAgyAccountId: 'target',
          force: true,
        }),
        { code: 'rejected' },
      )
      assert.equal(
        peer.last().seen.filter((r) => r.method === 'litch/acp/accounts/select').length,
        sentBefore,
      )
      // 旧设备忽略 force 并在忙时返回 -32071：核心明确翻译为 unsupported，绝不进入等待空闲循环
      await assert.rejects(channel.command('agy.accounts.select', { ...params, force: true }), {
        code: 'unsupported',
        key: 'agyAccountForceUnsupported',
      })
      assert.deepEqual(
        peer
          .last()
          .seen.filter((r) => r.method === 'litch/acp/accounts/select')
          .at(-1)?.params,
        { harness: 'agy', litchAgyAccountId: 'target', expectedCurrent: 'default', force: true },
      )
      // 新设备强切成功
      selectBehavior = 'ok'
      assert.deepEqual(await channel.command('agy.accounts.select', { ...params, force: true }), {
        current: 'target',
      })
      await assert.rejects(
        channel.command('acp.auth.authenticate', {
          ...params,
          harness: 'agy',
          methodId: 'oauth-personal',
        }),
        { code: 'remote' },
      )
    } finally {
      channel.close()
      stop()
    }
  } finally {
    core.stop()
  }
})

test('Mock Core 账号列表暴露 forceSelect 且强切严格校验 expectedCurrent 与 force', async () => {
  const clock = fakeClock().clock
  const mock = createMockCore({ clock })
  const [ui, host] = createPortPair()
  const stop = serveChannel(host, mock, { clock })
  const channel = connectChannel(ui)
  try {
    const listed = await channel.command('agy.accounts.list', { deviceId: 'mock-dev' })
    assert.equal(listed.forceSelect, true)
    assert.equal(listed.current, 'default')
    const work = listed.accounts.find((a) => a.id !== 'default' && a.state === 'ready')
    assert.ok(work)
    await assert.rejects(
      channel.command('agy.accounts.select', {
        deviceId: 'mock-dev',
        litchAgyAccountId: work.id,
        force: true,
      }),
      { code: 'rejected' },
    )
    await assert.rejects(
      channel.command('agy.accounts.select', {
        deviceId: 'mock-dev',
        litchAgyAccountId: work.id,
        expectedCurrent: 'wrong',
        force: true,
      }),
      { code: 'rejected' },
    )
    assert.deepEqual(
      await channel.command('agy.accounts.select', {
        deviceId: 'mock-dev',
        litchAgyAccountId: work.id,
        expectedCurrent: 'default',
        force: true,
      }),
      { current: work.id },
    )
  } finally {
    channel.close()
    stop()
  }
})
