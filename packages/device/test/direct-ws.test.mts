import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import type { TLSSocket } from 'node:tls'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { WebSocket } from 'ws'
import {
  DEVICE_COMPUTER_USE_CONFIGURE,
  DEVICE_COMPUTER_USE_EXTENSION,
  DEVICE_COMPUTER_USE_STATUS,
} from '../../protocol/src/device-computer-use.mjs'
import { HARNESS_INSTALL_METHOD } from '../../protocol/src/device-harness-install.mjs'
import {
  DEVICE_DIAGNOSTICS_RUN,
  DEVICE_LOGS_READ,
  DEVICE_SETTINGS_READ,
} from '../../protocol/src/device-settings.mjs'
import { DINGTALK_EXTENSION, DINGTALK_METHOD } from '../../protocol/src/dingtalk.mjs'
import {
  DIRECT_WS_EXTENSION,
  DIRECT_WS_INFO,
  type DirectWsEndpointInfo,
  type DirectWsPrincipal,
} from '../../protocol/src/direct-ws.mjs'
import { FEISHU_EXTENSION, FEISHU_METHOD } from '../../protocol/src/feishu.mjs'
import {
  RESTRICTED_AUTHORIZER_EXTENSION,
  RESTRICTED_AUTHORIZER_METHOD,
} from '../../protocol/src/restricted-authorizer.mjs'
import { REVIEWS_EXTENSION, REVIEWS_METHOD } from '../../protocol/src/reviews.mjs'
import { parseArgs } from '../src/args.mjs'
import {
  certSha256,
  evaluateDirectWsDeviceAdmin,
  listLocalCandidateIps,
  loadOrCreateDirectWsIdentity,
  maskPrincipalSub,
  normalizeCertSha256,
  signDirectWsToken,
} from '../src/direct-ws-auth.mjs'
import { listenDirectWs } from '../src/direct-ws-server.mjs'
import { listenDeviceEndpoints } from '../src/sockets.mjs'
import { FakeControl, managed } from './fake-control.mjs'
import { FakeUpstream } from './fake-upstream.mjs'
import { REPO, rig, TestClient, tempDir } from './helpers.mjs'

test('本机 device.sock 免握手查直连端点：上游慢 2600ms 时探活仍不到 200ms', async (t) => {
  const agy = new FakeUpstream('agy')
  let started!: () => void
  const probing = new Promise<void>((resolve) => {
    started = resolve
  })
  agy.handlers['runtime/info'] = (_, connection) => {
    const id = agy.seen.at(-1)?.id
    started()
    setTimeout(() => connection.send({ id, result: { engine: 'agy' } }), 2600).unref()
  }
  const env = rig({ agy }, { settleMs: 3000, handshakeTimeoutMs: 4000 })
  const sock =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\litch-probe-${randomUUID()}`
      : join(env.stateDir, 'device.sock')
  const proxy = `${sock}-proxy`
  const listeners = await listenDeviceEndpoints(sock, proxy, (wire, admin, principal) =>
    env.device.attach(wire, admin, principal),
  )
  t.after(async () => {
    await Promise.all(listeners.map((listener) => listener.close()))
    await env.close()
  })
  const endpoint: DirectWsEndpointInfo = {
    enabled: true,
    device_id: 'local',
    device_public_key: 'key',
    tls_cert_sha256: 'a'.repeat(64),
    bind: '127.0.0.1',
    port: 1234,
    path: '/litch/v1/ws',
    addresses: ['127.0.0.1'],
  }
  const normal = env.connect().initialize()
  await probing
  const connections = agy.connections.length
  env.device.setDirectWsInfo(() => endpoint)
  const start = performance.now()
  const local = await TestClient.overSocket(sock)
  const info = await local.call(DIRECT_WS_INFO, {})
  const elapsed = performance.now() - start
  t.diagnostic(`本机连接及探活耗时 ${elapsed.toFixed(1)}ms`)
  assert.ok(elapsed < 200)
  assert.deepEqual(info, endpoint)
  assert.equal(agy.connections.length, connections)
  env.device.setDirectWsInfo(null)
  assert.partialDeepStrictEqual(await local.fails(DIRECT_WS_INFO), {
    data: { litch: 'unsupported' },
  })
  env.device.setDirectWsInfo(() => endpoint)
  assert.equal((await local.fails('runtime/info')).code, -32600)
  const remote = await TestClient.overSocket(proxy)
  assert.equal((await remote.fails(DIRECT_WS_INFO)).code, -32600)
  await Promise.all([normal, local.initialize()])
  assert.equal((await local.fails(DIRECT_WS_INFO)).data.litch, 'extensionRequired')
})

function makeClaims(
  deviceId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000)
  return {
    iss: 'https://control.litch.test',
    sub: 'user-alice',
    tenant_id: 'tenant-acme',
    aud: deviceId,
    role: 'member',
    scopes: ['session:use', 'rpc:connect'],
    jti: randomUUID(),
    iat: now - 1,
    exp: now + 60,
    ...overrides,
  }
}

function connectWss(
  url: string,
  options: { headers?: Record<string, string>; expectedCertSha256?: string } = {},
): Promise<{
  ws: WebSocket
  peerCertSha256: string
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, {
      rejectUnauthorized: false,
      ...(options.headers ? { headers: options.headers } : {}),
    })
    ws.once('open', () => {
      const socket = (ws as unknown as { _socket: TLSSocket })._socket
      const peer = socket.getPeerCertificate(true)
      const actualSha256 = createHash('sha256').update(peer.raw).digest('hex')
      if (
        options.expectedCertSha256 &&
        normalizeCertSha256(options.expectedCertSha256) !== actualSha256
      ) {
        ws.terminate()
        reject(new Error(`Certificate fingerprint mismatch: ${actualSha256}`))
        return
      }
      resolve({ ws, peerCertSha256: actualSha256 })
    })
    ws.once('unexpected-response', (_req, res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        const err = Object.assign(new Error(`HTTP ${res.statusCode}`), {
          statusCode: res.statusCode,
          authError: res.headers['x-litch-auth-error'],
          body: Buffer.concat(chunks).toString('utf8'),
        })
        reject(err)
      })
    })
    ws.once('error', reject)
  })
}

async function rpcCall(ws: WebSocket, id: number, method: string, params: unknown = {}) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const onClose = () => {
      ws.off('message', onMessage)
      reject(new Error('closed before reply'))
    }
    const onMessage = (data: Buffer | string) => {
      const parsed = JSON.parse(String(data)) as Record<string, unknown>
      if (parsed.id === id) {
        ws.off('message', onMessage)
        ws.off('close', onClose)
        resolve(parsed)
      }
    }
    ws.on('message', onMessage)
    ws.once('close', onClose)
    ws.send(JSON.stringify({ id, method, params }))
  })
}

test('设备身份与自签名 TLS 证书在 adapterHome 持久化且指纹确定，只读网卡枚举不做扫描', () => {
  const home = tempDir()
  try {
    const first = loadOrCreateDirectWsIdentity(home)
    const second = loadOrCreateDirectWsIdentity(home)
    assert.equal(second.device_id, first.device_id)
    assert.equal(second.device_public_key, first.device_public_key)
    assert.equal(second.tls_cert_sha256, first.tls_cert_sha256)
    assert.equal(Buffer.from(first.device_public_key, 'base64url').length, 32)
    assert.match(first.tls_cert_sha256, /^[a-f0-9]{64}$/)
    assert.equal(certSha256(first.tlsCertPem), first.tls_cert_sha256)
    if (process.platform !== 'win32') {
      const mode = statSync(`${home}/direct-ws/tls-key.pem`).mode & 0o777
      assert.equal(mode, 0o600)
    }
    assert.deepEqual(listLocalCandidateIps('127.0.0.1'), ['127.0.0.1'])
    assert.deepEqual(listLocalCandidateIps('::1'), ['::1'])
    const nics = listLocalCandidateIps('0.0.0.0')
    assert.ok(Array.isArray(nics))
    assert.equal(
      nics.some((ip) => ip.startsWith('169.254.') || ip.toLowerCase().startsWith('fe80:')),
      false,
    )
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('CLI 参数解析：直连 WSS 默认关闭，显式传参才开启', () => {
  const off = parseArgs(['--listen', 'unix:///tmp/a.sock', '--state', '/tmp/state'])
  assert.equal(off.directWs, undefined)

  const on = parseArgs([
    '--listen',
    'unix:///tmp/a.sock',
    '--state',
    '/tmp/state',
    '--direct-ws-bind',
    '127.0.0.1',
    '--direct-ws-port',
    '8443',
    '--direct-ws-issuer',
    'https://cp.example.com',
    '--direct-ws-issuer-key',
    'k1=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  ])
  assert.deepEqual(on.directWs, {
    bind: '127.0.0.1',
    port: 8443,
    allowedIssuers: ['https://cp.example.com'],
    issuerKeys: [{ kid: 'k1', publicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }],
    adminScopes: [],
  })

  const withScopes = parseArgs([
    '--listen',
    'unix:///tmp/a.sock',
    '--state',
    '/tmp/state',
    '--direct-ws-port',
    '8443',
    '--direct-ws-admin-scope',
    'device:admin,ops:admin',
    '--direct-ws-admin-scope',
    'device:admin',
  ])
  assert.deepEqual(withScopes.directWs?.adminScopes, ['device:admin', 'ops:admin'])

  // 仅给 --direct-ws-admin-scope 缺 --direct-ws-port、空项、空白、受限 scope 一律拒绝
  for (const badArgs of [
    ['--direct-ws-admin-scope', 'device:admin'],
    ['--direct-ws-port', '0', '--direct-ws-admin-scope', '   '],
    ['--direct-ws-port', '0', '--direct-ws-admin-scope', 'device:admin,'],
    ['--direct-ws-port', '0', '--direct-ws-admin-scope', 'device admin'],
    ['--direct-ws-port', '0', '--direct-ws-admin-scope', 'restricted'],
    ['--direct-ws-port', '0', '--direct-ws-admin-scope', 'restricted:session'],
    ['--direct-ws-port', '0', '--direct-ws-admin-scope', 'session:restricted'],
  ]) {
    assert.throws(() =>
      parseArgs(['--listen', 'unix:///tmp/a.sock', '--state', '/tmp/state', ...badArgs]),
    )
  }
})

test('adminScopes 策略判定与主体脱敏：默认关闭、仅 owner+匹配 scope、严防受限通道提权', () => {
  const base: DirectWsPrincipal = {
    iss: 'https://control.litch.test',
    sub: 'owner-alice-9988',
    tenant_id: 'tenant-acme',
    role: 'owner',
    scopes: ['session:use', 'device:admin'],
    jti: 'jti-1',
    iat: 100,
    exp: 160,
  }
  // 默认未配置 adminScopes（undefined / 空数组）：即便 owner + device:admin 也一律拒绝
  assert.deepEqual(evaluateDirectWsDeviceAdmin(base), { deviceAdmin: false, matchedScopes: [] })
  assert.deepEqual(evaluateDirectWsDeviceAdmin(base, []), { deviceAdmin: false, matchedScopes: [] })

  // 配置 adminScopes: ['device:admin'] 后：仅 owner + 匹配 scope 放行
  assert.deepEqual(evaluateDirectWsDeviceAdmin(base, ['device:admin']), {
    deviceAdmin: true,
    matchedScopes: ['device:admin'],
  })
  // operator / member / 伪造 role / 大小写不符 / 缺少 scope 一律拒绝
  for (const denied of [
    { ...base, role: 'operator' },
    { ...base, role: 'member' },
    { ...base, role: 'admin' },
    { ...base, role: 'OWNER' },
    { ...base, scopes: ['session:use'] },
    { ...base, scopes: ['device:admin', 'restricted:im'] },
    { ...base, scopes: ['device:admin', 'session:restricted'] },
    { ...base, session_mode: 'restricted' },
    { ...base, restricted: true },
  ]) {
    assert.deepEqual(evaluateDirectWsDeviceAdmin(denied, ['device:admin']), {
      deviceAdmin: false,
      matchedScopes: [],
    })
  }
  // 即使误配置受限 scope，也绝不允许受限 scope 授予管理员权限
  assert.deepEqual(
    evaluateDirectWsDeviceAdmin({ ...base, scopes: ['restricted:admin'] }, ['restricted:admin']),
    { deviceAdmin: false, matchedScopes: [] },
  )

  // 审计脱敏不泄漏完整 sub 且过滤控制字符
  assert.equal(maskPrincipalSub('a'), '***')
  assert.equal(maskPrincipalSub('ab'), '***')
  assert.equal(maskPrincipalSub('alice'), 'a***e')
  assert.equal(maskPrincipalSub('owner-alice-9988'), 'own***988')
  assert.equal(maskPrincipalSub('owner\nfake'), 'own***ake')
})

test('直连 WSS 管理员权限矩阵：默认关闭；配置 adminScopes 后仅远端 owner 可调管理 RPC 并写脱敏审计日志', async () => {
  const issuer = generateKeyPairSync('ed25519')
  const extensions = [
    'harness',
    'deviceSettings',
    'harnessInstall',
    DIRECT_WS_EXTENSION,
    DEVICE_COMPUTER_USE_EXTENSION,
    FEISHU_EXTENSION,
    DINGTALK_EXTENSION,
    REVIEWS_EXTENSION,
    RESTRICTED_AUTHORIZER_EXTENSION,
  ]

  const startDevice = async (adminScopes?: string[]) => {
    const home = tempDir()
    const logs: string[] = []
    const traces: { event: string; fields: Record<string, unknown> }[] = []
    const pi = new FakeUpstream('pi')
    const control = new FakeControl([managed('pi')])
    control.handlers['harness.versions'] = () => ({ harnesses: [] })
    const env = rig(
      {},
      {},
      {
        control,
        dial: () => pi.connector,
        feishu: {},
        dingtalk: {},
        computerUse: {
          enabled: false,
          probeDesktop: async () => 'interactive',
          deviceId: 'direct-ws-admin-test',
          hostLabel: 'Worker',
          platform: 'darwin',
        },
        log: (line) => logs.push(line),
        trace: (event, fields) => traces.push({ event, fields }),
      },
    )
    const sock =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\litch-dws-admin-${randomUUID()}`
        : join(env.stateDir, 'device.sock')
    let endpointUrl = ''
    let deviceId = ''
    const listeners = await listenDeviceEndpoints(
      sock,
      undefined,
      (wire, admin, principal) => env.device.attach(wire, admin, principal ?? null),
      undefined,
      {
        adapterHome: home,
        bind: '127.0.0.1',
        port: 0,
        auth: {
          issuerKeys: [{ kid: 'k1', publicKey: issuer.publicKey }],
          allowedIssuers: ['https://control.litch.test'],
          ...(adminScopes ? { adminScopes } : {}),
        },
        log: (line) => logs.push(line),
        onReady: (listener) => {
          endpointUrl = listener.url
          deviceId = listener.identity.device_id
          env.device.setDirectWsInfo(() => listener.info())
        },
      },
    )
    return {
      env,
      logs,
      traces,
      endpointUrl,
      deviceId,
      async close() {
        await Promise.all(listeners.map((listener) => listener.close()))
        await env.close()
        rmSync(home, { recursive: true, force: true })
      },
    }
  }

  const connectAs = async (url: string, deviceId: string, claims: Record<string, unknown>) => {
    const token = signDirectWsToken(makeClaims(deviceId, claims), issuer.privateKey, { kid: 'k1' })
    const { ws } = await connectWss(url, { headers: { Authorization: `Bearer ${token}` } })
    const init = await rpcCall(ws, 1, 'initialize', {
      clientInfo: { name: 'remote-desktop', version: '1.0.0' },
      capabilities: { litchExtensions: extensions },
    })
    assert.ok(init.result, JSON.stringify(init))
    return { ws, token }
  }

  // 1. 默认未配置 adminScopes：即便 owner 携带 device:admin 也一律被 deviceAdminRequired 拒绝
  const defaultOff = await startDevice()
  try {
    const { ws } = await connectAs(defaultOff.endpointUrl, defaultOff.deviceId, {
      sub: 'owner-default-off',
      role: 'owner',
      scopes: ['session:use', 'device:admin'],
    })
    try {
      const feishuList = await rpcCall(ws, 2, FEISHU_METHOD.appList, {})
      assert.equal((feishuList.result as { admin: boolean }).admin, false)
      const dingtalkList = await rpcCall(ws, 3, DINGTALK_METHOD.botList, {})
      assert.equal((dingtalkList.result as { admin: boolean }).admin, false)
      for (const [id, method, params] of [
        [4, DEVICE_COMPUTER_USE_CONFIGURE, { enabled: true }],
        [5, DEVICE_SETTINGS_READ, {}],
        [6, DEVICE_DIAGNOSTICS_RUN, {}],
        [7, DEVICE_LOGS_READ, { source: 'device' }],
        [8, HARNESS_INSTALL_METHOD.versions, {}],
        [9, FEISHU_METHOD.appRemove, { appId: 'cli_a', expectedRevision: 1 }],
        [10, DINGTALK_METHOD.botEnable, { botId: 'b1', enabled: true, expectedRevision: 1 }],
        [11, REVIEWS_METHOD.decide, { reviewId: 'A-1', decision: 'approve', expectedRevision: 1 }],
        [12, RESTRICTED_AUTHORIZER_METHOD.register, {}],
      ] as const) {
        const denied = await rpcCall(ws, id, method, params)
        assert.partialDeepStrictEqual(
          denied.error,
          { data: { litch: 'deviceAdminRequired' } },
          `${method} 默认未配 adminScopes 时应拒绝`,
        )
      }
    } finally {
      ws.close()
    }
  } finally {
    await defaultOff.close()
  }

  // 2. 配置 adminScopes: ['device:admin']
  const enabled = await startDevice(['device:admin'])
  try {
    // 2a. 远端 owner + device:admin：获得 deviceAdmin = true，可调 IM/CU/settings/diagnostics/logs/install/reviews
    const rawSub = 'owner-secret-user-7890'
    const { ws: ownerWs, token: ownerToken } = await connectAs(
      enabled.endpointUrl,
      enabled.deviceId,
      {
        sub: rawSub,
        role: 'owner',
        scopes: ['session:use', 'device:admin'],
      },
    )
    try {
      const feishuList = await rpcCall(ownerWs, 2, FEISHU_METHOD.appList, {})
      assert.equal((feishuList.result as { admin: boolean }).admin, true)
      const dingtalkList = await rpcCall(ownerWs, 3, DINGTALK_METHOD.botList, {})
      assert.equal((dingtalkList.result as { admin: boolean }).admin, true)

      const cuEnabled = await rpcCall(ownerWs, 4, DEVICE_COMPUTER_USE_CONFIGURE, { enabled: true })
      assert.equal((cuEnabled.result as { enabled: boolean }).enabled, true)

      const settings = await rpcCall(ownerWs, 5, DEVICE_SETTINGS_READ, {})
      assert.ok(settings.result, JSON.stringify(settings))
      const diag = await rpcCall(ownerWs, 6, DEVICE_DIAGNOSTICS_RUN, {})
      assert.ok(diag.result, JSON.stringify(diag))
      const logsReply = await rpcCall(ownerWs, 7, DEVICE_LOGS_READ, { source: 'device' })
      assert.ok(logsReply.result, JSON.stringify(logsReply))
      const versions = await rpcCall(ownerWs, 8, HARNESS_INSTALL_METHOD.versions, {})
      assert.ok(versions.result, JSON.stringify(versions))

      // reviews/decide 越过管理员门禁（因无该单据返回业务错误 review_not_found，而非 deviceAdminRequired）
      const decide = await rpcCall(ownerWs, 9, REVIEWS_METHOD.decide, {
        reviewId: 'A-1',
        decision: 'approve',
        expectedRevision: 1,
      })
      assert.notEqual(
        (decide.error as { data?: { litch?: string } } | undefined)?.data?.litch,
        'deviceAdminRequired',
      )

      // 物理本机回环专有能力（litch/restricted/authorizer/*）即使远端 owner 也绝不可调用
      const runtime = await rpcCall(ownerWs, 10, 'runtime/info')
      assert.equal(
        (runtime.result as { device: { extensions: string[] } }).device.extensions.includes(
          RESTRICTED_AUTHORIZER_EXTENSION,
        ),
        false,
      )
      const localOnlyDenied = await rpcCall(ownerWs, 11, RESTRICTED_AUTHORIZER_METHOD.register, {})
      assert.partialDeepStrictEqual(localOnlyDenied.error, {
        data: { litch: 'deviceAdminRequired' },
      })

      // 审计日志包含脱敏 sub、scope 与 remote=true，绝不打印原始 sub 或令牌
      const combinedLogs = enabled.logs.join('\n')
      assert.match(combinedLogs, /remote=true/)
      assert.match(combinedLogs, /sub=own\*\*\*890/)
      assert.match(combinedLogs, /device:admin/)
      assert.match(combinedLogs, /method=litch\/device\/settings\/read/)
      assert.match(combinedLogs, /method=litch\/deviceComputerUse\/configure/)
      assert.equal(combinedLogs.includes(rawSub), false, '审计日志绝不能包含未脱敏的 sub')
      assert.equal(combinedLogs.includes(ownerToken), false, '审计日志绝不能包含 JWS 令牌')
      assert.ok(
        enabled.traces.some(
          (item) =>
            item.event === 'audit.remoteAdmin' &&
            item.fields.remote === true &&
            item.fields.sub === 'own***890' &&
            item.fields.method === DEVICE_SETTINGS_READ,
        ),
      )
    } finally {
      ownerWs.close()
    }

    // 2b. operator / 缺 scope / 伪造 role / 受限会话通道：一律被 deviceAdminRequired 拒绝
    const deniedPrincipals: { label: string; claims: Record<string, unknown> }[] = [
      { label: 'operator+adminScope', claims: { role: 'operator', scopes: ['device:admin'] } },
      { label: 'member+adminScope', claims: { role: 'member', scopes: ['device:admin'] } },
      { label: 'forged-admin-role', claims: { role: 'admin', scopes: ['device:admin'] } },
      { label: 'forged-upper-role', claims: { role: 'OWNER', scopes: ['device:admin'] } },
      { label: 'owner-no-adminScope', claims: { role: 'owner', scopes: ['session:use'] } },
      {
        label: 'owner-restricted-mode',
        claims: { role: 'owner', scopes: ['device:admin'], session_mode: 'restricted' },
      },
      {
        label: 'owner-restricted-flag',
        claims: { role: 'owner', scopes: ['device:admin'], restricted: true },
      },
      {
        label: 'owner-restricted-scope',
        claims: { role: 'owner', scopes: ['device:admin', 'restricted:session'] },
      },
    ]
    for (const tc of deniedPrincipals) {
      const { ws } = await connectAs(enabled.endpointUrl, enabled.deviceId, {
        sub: `denied-${tc.label}`,
        ...tc.claims,
      })
      try {
        const feishuList = await rpcCall(ws, 2, FEISHU_METHOD.appList, {})
        assert.equal((feishuList.result as { admin: boolean }).admin, false, tc.label)
        for (const [id, method, params] of [
          [3, DEVICE_COMPUTER_USE_CONFIGURE, { enabled: false }],
          [4, DEVICE_SETTINGS_READ, {}],
          [5, FEISHU_METHOD.appRemove, { appId: 'cli_a', expectedRevision: 1 }],
          [6, DINGTALK_METHOD.botEnable, { botId: 'b1', enabled: true, expectedRevision: 1 }],
          [7, REVIEWS_METHOD.decide, { reviewId: 'A-1', decision: 'approve', expectedRevision: 1 }],
          [8, 'litch/harness/config/read', { harness: 'pi' }],
        ] as const) {
          const denied = await rpcCall(ws, id, method, params)
          assert.partialDeepStrictEqual(
            denied.error,
            { data: { litch: 'deviceAdminRequired' } },
            `${tc.label} 调用 ${method} 应被 deviceAdminRequired 拒绝`,
          )
        }
      } finally {
        ws.close()
      }
    }
  } finally {
    await enabled.close()
  }
})

test('自环回 WSS 端到端集成：有效令牌走通 RPC、证书指纹核对、主体绑定与全部拒绝路径', async () => {
  const home = tempDir()
  const issuer1 = generateKeyPairSync('ed25519')
  const issuer2 = generateKeyPairSync('ed25519')
  const attacker = generateKeyPairSync('ed25519')
  const issuer2Jwk = {
    ...issuer2.publicKey.export({ format: 'jwk' }),
    kid: 'jwks-k2',
    use: 'sig',
    alg: 'EdDSA',
  }
  let serveJwks = false
  let jwksFetches = 0

  const pi = new FakeUpstream('pi')
  const env = rig({ pi })
  const seenPrincipals: DirectWsPrincipal[] = []
  const listener = await listenDirectWs({
    adapterHome: home,
    bind: '127.0.0.1',
    port: 0,
    firstFrameTimeoutMs: 150,
    auth: {
      issuerKeys: [{ kid: 'static-k1', publicKey: issuer1.publicKey }],
      allowedIssuers: ['https://control.litch.test'],
      jwksRefreshMinIntervalMs: 0,
      fetchJwks: async () => {
        jwksFetches++
        return { keys: serveJwks ? [issuer2Jwk] : [] }
      },
    },
    attach: (wire, principal) => {
      seenPrincipals.push(principal)
      return env.device.attach(wire, false, principal)
    },
  })
  env.device.setDirectWsInfo(() => listener.info())

  try {
    const info = listener.info()
    assert.equal(info.enabled, true)
    assert.equal(info.path, '/litch/v1/ws')
    assert.deepEqual(info.addresses, ['127.0.0.1'])
    assert.equal(info.port, listener.port)

    // 1. 有效令牌（Authorization: Bearer）连入、核对证书 SHA-256 指纹、走通 JSON-RPC 与只读 info 查询
    const replayableJti = randomUUID()
    const validToken = signDirectWsToken(
      makeClaims(info.device_id, { jti: replayableJti }),
      issuer1.privateKey,
      { kid: 'static-k1' },
    )
    const { ws, peerCertSha256 } = await connectWss(listener.url, {
      headers: { Authorization: `Bearer ${validToken}` },
      expectedCertSha256: info.tls_cert_sha256,
    })
    assert.equal(peerCertSha256, info.tls_cert_sha256)
    assert.partialDeepStrictEqual((await rpcCall(ws, 0, DIRECT_WS_INFO)).error, { code: -32600 })
    const init = await rpcCall(ws, 1, 'initialize', {
      clientInfo: { name: 'neon-direct-test', version: '1.0.0' },
      capabilities: {
        litchExtensions: ['harness', DIRECT_WS_EXTENSION, RESTRICTED_AUTHORIZER_EXTENSION],
      },
    })
    assert.ok(init.result, JSON.stringify(init))
    const runtimeInfo = await rpcCall(ws, 2, 'runtime/info')
    const deviceExtensions = (runtimeInfo.result as { device: { extensions: string[] } }).device
      .extensions
    assert.ok(deviceExtensions.includes(DIRECT_WS_EXTENSION))
    assert.ok(!deviceExtensions.includes(RESTRICTED_AUTHORIZER_EXTENSION))
    for (const method of [
      RESTRICTED_AUTHORIZER_METHOD.register,
      RESTRICTED_AUTHORIZER_METHOD.unregister,
    ]) {
      const denied = await rpcCall(ws, 4, method)
      assert.partialDeepStrictEqual(denied.error, { data: { litch: 'deviceAdminRequired' } })
    }
    const queriedInfo = await rpcCall(ws, 3, DIRECT_WS_INFO)
    const endpoint = queriedInfo.result as DirectWsEndpointInfo
    assert.equal(endpoint.device_id, info.device_id)
    assert.equal(endpoint.tls_cert_sha256, info.tls_cert_sha256)
    assert.equal(endpoint.device_public_key, info.device_public_key)

    // 确认已核验主体绑定到 ClientSession 上下文
    assert.equal(seenPrincipals.length, 1)
    assert.equal(seenPrincipals[0]?.sub, 'user-alice')
    assert.equal(seenPrincipals[0]?.tenant_id, 'tenant-acme')
    assert.equal(seenPrincipals[0]?.role, 'member')
    assert.deepEqual(seenPrincipals[0]?.scopes, ['session:use', 'rpc:connect'])
    assert.ok(env.device.connectedPrincipals().some((p) => p?.jti === replayableJti))
    ws.close()

    // 2. 重放相同 jti 立即被拒绝（409 / token_replayed）
    await assert.rejects(
      connectWss(listener.url, { headers: { Authorization: `Bearer ${validToken}` } }),
      (err: unknown) => {
        const e = err as { statusCode?: number; authError?: string }
        return e.statusCode === 409 && e.authError === 'token_replayed'
      },
    )

    // 3. 伪造签名拒绝（401 / invalid_signature）
    const forgedToken = signDirectWsToken(makeClaims(info.device_id), attacker.privateKey, {
      kid: 'static-k1',
    })
    await assert.rejects(
      connectWss(listener.url, { headers: { Authorization: `Bearer ${forgedToken}` } }),
      (err: unknown) => {
        const e = err as { statusCode?: number; authError?: string }
        return e.statusCode === 401 && e.authError === 'invalid_signature'
      },
    )

    // 4. aud 不匹配（模拟局域网 IP 冲突指向另一台设备）拒绝（403 / aud_mismatch）
    const wrongAudToken = signDirectWsToken(makeClaims('other-device-id'), issuer1.privateKey, {
      kid: 'static-k1',
    })
    await assert.rejects(
      connectWss(listener.url, { headers: { Authorization: `Bearer ${wrongAudToken}` } }),
      (err: unknown) => {
        const e = err as { statusCode?: number; authError?: string }
        return e.statusCode === 403 && e.authError === 'aud_mismatch'
      },
    )

    // 5. 过期令牌拒绝（401 / token_expired）
    const now = Math.floor(Date.now() / 1000)
    const expiredToken = signDirectWsToken(
      makeClaims(info.device_id, { iat: now - 90, exp: now - 10 }),
      issuer1.privateKey,
      { kid: 'static-k1' },
    )
    await assert.rejects(
      connectWss(listener.url, { headers: { Authorization: `Bearer ${expiredToken}` } }),
      (err: unknown) => {
        const e = err as { statusCode?: number; authError?: string }
        return e.statusCode === 401 && e.authError === 'token_expired'
      },
    )

    // 6. 超长 TTL（> 120s）拒绝（401 / ttl_exceeded）
    const longTtlToken = signDirectWsToken(
      makeClaims(info.device_id, { iat: now - 1, exp: now + 125 }),
      issuer1.privateKey,
      { kid: 'static-k1' },
    )
    await assert.rejects(
      connectWss(listener.url, { headers: { Authorization: `Bearer ${longTtlToken}` } }),
      (err: unknown) => {
        const e = err as { statusCode?: number; authError?: string }
        return e.statusCode === 401 && e.authError === 'ttl_exceeded'
      },
    )

    // 7. 错误路径返回 404
    await assert.rejects(
      connectWss(`wss://127.0.0.1:${listener.port}/wrong/path`),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 404,
    )

    // 8. JWKS 动态刷新：未知 kid 触发拉取新公钥后验签通过
    serveJwks = true
    const jwksToken = signDirectWsToken(makeClaims(info.device_id), issuer2.privateKey, {
      kid: 'jwks-k2',
    })
    const { ws: wsJwks } = await connectWss(listener.url, {
      headers: { Authorization: `Bearer ${jwksToken}` },
    })
    assert.ok(jwksFetches >= 1)
    wsJwks.close()

    // 9. 首帧鉴权模式：成功连入并走通 RPC
    const firstFrameToken = signDirectWsToken(
      makeClaims(info.device_id, { sub: 'user-bob' }),
      issuer1.privateKey,
      { kid: 'static-k1' },
    )
    const { ws: wsFirst } = await connectWss(listener.url)
    const ack = await new Promise<Record<string, unknown>>((resolve) => {
      wsFirst.once('message', (data) => resolve(JSON.parse(String(data))))
      wsFirst.send(JSON.stringify({ type: 'auth', token: firstFrameToken }))
    })
    assert.equal(ack.type, 'auth_ok')
    assert.equal(ack.device_id, info.device_id)
    const init2 = await rpcCall(wsFirst, 10, 'initialize', {
      clientInfo: { name: 'first-frame-client', version: '1.0.0' },
      capabilities: { litchExtensions: ['harness'] },
    })
    assert.ok(init2.result)
    // 未声明 directWs 扩展的连接上看不到 directWs，调用 litch/directWs/info 被拒绝
    const infoNoExt = await rpcCall(wsFirst, 11, 'runtime/info')
    assert.equal(
      (infoNoExt.result as { device: { extensions: string[] } }).device.extensions.includes(
        DIRECT_WS_EXTENSION,
      ),
      false,
    )
    const deniedRpc = await rpcCall(wsFirst, 12, DIRECT_WS_INFO)
    assert.ok(deniedRpc.error)
    wsFirst.close()

    // 10. 首帧鉴权超时被拒绝（4401 / auth_timeout）
    const { ws: wsTimeout } = await connectWss(listener.url)
    const closeInfo = await new Promise<{ code: number; reason: string; frame: string }>(
      (resolve) => {
        let frame = ''
        wsTimeout.on('message', (data) => {
          frame = String(data)
        })
        wsTimeout.once('close', (code, reason) =>
          resolve({ code, reason: reason.toString('utf8'), frame }),
        )
      },
    )
    assert.equal(closeInfo.code, 4401)
    assert.match(closeInfo.reason, /auth_timeout/)
    assert.match(closeInfo.frame, /auth_timeout/)
  } finally {
    await listener.close()
    await env.close()
    rmSync(home, { recursive: true, force: true })
  }
})

const HERE = dirname(fileURLToPath(import.meta.url))

test('端到端：Go CLI device-start 透传 --direct-ws-* 拉起真实设备服务并返回 litch/directWs/info', {
  timeout: 180_000,
}, async (t) => {
  if (spawnSync('go', ['version']).status !== 0) {
    t.skip('当前环境没有 go，跳过 Go CLI 端到端测试')
    return
  }
  const root = tempDir()
  const binary = join(root, process.platform === 'win32' ? 'cha.exe' : 'cha')
  const built = spawnSync('go', ['build', '-o', binary, '.'], {
    cwd: join(REPO, 'cmd/codex-harness-adapter'),
    encoding: 'utf8',
  })
  assert.equal(built.status, 0, `编译 codex-harness-adapter 失败：\n${built.stderr}`)

  const adapterRoot = join(root, 'r')
  const deviceEntry = join(
    adapterRoot,
    'packages',
    'device',
    'dist',
    'packages',
    'device',
    'src',
    'main.mjs',
  )
  mkdirSync(dirname(deviceEntry), { recursive: true })
  writeFileSync(
    deviceEntry,
    `import ${JSON.stringify(pathToFileURL(join(HERE, '../src/main.mjs')).href)}\n`,
  )

  const home = join(root, 'h')
  const userHome = join(root, 'u')
  mkdirSync(userHome, { recursive: true })
  const cliEnv: NodeJS.ProcessEnv = {
    ...(process.platform === 'win32'
      ? {
          SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
          ComSpec: process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe',
          PATH: process.env.PATH ?? '',
        }
      : { PATH: '/usr/bin:/bin' }),
    HOME: userHome,
    USERPROFILE: userHome,
    CODEX_HOME: join(userHome, '.codex'),
    TMPDIR: process.env.TMPDIR ?? '/tmp',
    CHA_LANG: 'zh-CN',
  }
  const runCli = (...args: string[]) => {
    const done = spawnSync(binary, args, {
      env: cliEnv,
      encoding: 'utf8',
      timeout: 120_000,
    })
    const last = done.stdout.trim().split('\n').pop() ?? ''
    return { code: done.status, result: last ? JSON.parse(last) : null, stderr: done.stderr }
  }

  let client: TestClient | null = null
  let servicePid: number | null = null
  try {
    const started = runCli(
      'device-start',
      '--home',
      home,
      '--root',
      adapterRoot,
      '--node',
      process.execPath,
      '--ssh=off',
      '--direct-ws-bind',
      '127.0.0.1',
      '--direct-ws-port',
      '0',
      '--direct-ws-admin-scope',
      'device:admin',
    )
    assert.equal(started.code, 0, `device-start 失败：\n${started.stderr}`)
    assert.equal(started.result?.ready, true)
    assert.equal(started.result?.started, true)
    assert.equal(typeof started.result?.socket, 'string')
    servicePid = typeof started.result?.pid === 'number' ? started.result.pid : null
    const recordedOptions: string[] = started.result?.service?.options ?? []
    const bindIdx = recordedOptions.indexOf('--direct-ws-bind')
    assert.ok(
      bindIdx >= 0,
      `service.options 缺少 --direct-ws-bind: ${JSON.stringify(recordedOptions)}`,
    )
    assert.deepEqual(recordedOptions.slice(bindIdx, bindIdx + 6), [
      '--direct-ws-bind',
      '127.0.0.1',
      '--direct-ws-port',
      '0',
      '--direct-ws-admin-scope',
      'device:admin',
    ])

    client = await TestClient.overSocket(started.result.socket)
    await client.initialize(['harness', DIRECT_WS_EXTENSION, DEVICE_COMPUTER_USE_EXTENSION])
    const cu = await client.call(DEVICE_COMPUTER_USE_STATUS)
    assert.equal(cu.enabled, false)
    if (process.platform === 'linux') assert.equal(cu.condition, 'unsupported')
    assert.deepEqual((await client.call('runtime/info')).device.computerUse, cu)
    const info = (await client.call(DIRECT_WS_INFO, {})) as DirectWsEndpointInfo
    assert.equal(info.enabled, true)
    assert.equal(typeof info.device_id, 'string')
    assert.ok(info.device_id.length > 0)
    assert.equal(cu.deviceId, info.device_id)
    assert.match(info.tls_cert_sha256, /^[a-f0-9]{64}$/)
    assert.equal(info.bind, '127.0.0.1')
    assert.equal(typeof info.port, 'number')
    assert.ok(info.port !== null && info.port > 0 && info.port <= 65535)
    assert.equal(info.path, '/litch/v1/ws')
    assert.deepEqual(info.addresses, ['127.0.0.1'])
  } finally {
    client?.close()
    runCli('device-stop', '--home', home)
    if (servicePid) {
      try {
        process.kill(servicePid, 'SIGKILL')
      } catch {
        // 已正常退出
      }
    }
    rmSync(root, { recursive: true, force: true })
  }
})
