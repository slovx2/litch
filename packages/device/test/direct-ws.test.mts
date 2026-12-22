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
  DEVICE_COMPUTER_USE_EXTENSION,
  DEVICE_COMPUTER_USE_STATUS,
} from '../../protocol/src/device-computer-use.mjs'
import {
  DIRECT_WS_EXTENSION,
  DIRECT_WS_INFO,
  type DirectWsEndpointInfo,
  type DirectWsPrincipal,
} from '../../protocol/src/direct-ws.mjs'
import {
  RESTRICTED_AUTHORIZER_EXTENSION,
  RESTRICTED_AUTHORIZER_METHOD,
} from '../../protocol/src/restricted-authorizer.mjs'
import { parseArgs } from '../src/args.mjs'
import {
  certSha256,
  listLocalCandidateIps,
  loadOrCreateDirectWsIdentity,
  normalizeCertSha256,
  signDirectWsToken,
} from '../src/direct-ws-auth.mjs'
import { listenDirectWs } from '../src/direct-ws-server.mjs'
import { FakeUpstream } from './fake-upstream.mjs'
import { REPO, rig, TestClient, tempDir } from './helpers.mjs'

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
    const onMessage = (data: Buffer | string) => {
      const parsed = JSON.parse(String(data)) as Record<string, unknown>
      if (parsed.id === id) {
        ws.off('message', onMessage)
        resolve(parsed)
      }
    }
    ws.on('message', onMessage)
    ws.once('close', () => reject(new Error('closed before reply')))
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
  })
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
    assert.deepEqual(recordedOptions.slice(bindIdx, bindIdx + 4), [
      '--direct-ws-bind',
      '127.0.0.1',
      '--direct-ws-port',
      '0',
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
