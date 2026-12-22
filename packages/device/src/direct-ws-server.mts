// 可选的去 SSH 设备端 WSS/TLS 鉴权直连监听：wss://<bind>:<port>/litch/v1/ws。
// 默认关闭，仅在显式配置时开启，不影响现有本机 Unix Socket / Windows 命名管道和 SSH 路径。
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import { type RawData, WebSocket, WebSocketServer } from 'ws'
import {
  DIRECT_WS_AUTH_METHOD,
  DIRECT_WS_FIRST_FRAME_TIMEOUT_MS,
  DIRECT_WS_PATH,
  type DirectWsAuthErrorCode,
  type DirectWsEndpointInfo,
  type DirectWsPrincipal,
} from '../../protocol/src/direct-ws.mjs'
import { websocketShutdown } from '../../shared/src/websocket-shutdown.mjs'
import {
  DirectWsAuthError,
  type DirectWsAuthOptions,
  type DirectWsIdentity,
  DirectWsTokenVerifier,
  formatAuditScopes,
  listLocalCandidateIps,
  loadOrCreateDirectWsIdentity,
  maskPrincipalSub,
} from './direct-ws-auth.mjs'
import type { Listener } from './sockets.mjs'
import { isObject, type Wire, type WireHandlers } from './wire.mjs'

export interface DirectWsServerOptions {
  /** 适配器主目录（持久化设备身份与自签名 TLS 证书） */
  readonly adapterHome: string
  /** 监听地址，例如 127.0.0.1 或 0.0.0.0 */
  readonly bind: string
  /** 监听端口（0 表示由系统分配临时端口） */
  readonly port: number
  /** 鉴权配置（deviceId 由持久化身份自动填入） */
  readonly auth: Omit<DirectWsAuthOptions, 'deviceId'>
  /** 首帧鉴权超时（毫秒，默认 5000） */
  readonly firstFrameTimeoutMs?: number
  /** 心跳保活（与 SSH 代理入口保持一致） */
  readonly heartbeat?: { everyMs: number; timeoutMs: number }
  /** 将已核验连接接入设备 JSON-RPC 聚合面（deviceAdmin 仅在配置 adminScopes 且主体满足 owner + scope 时为 true） */
  readonly attach: (wire: Wire, principal: DirectWsPrincipal, deviceAdmin: boolean) => WireHandlers
  readonly log?: (line: string) => void
}

export interface DirectWsListener extends Listener {
  readonly identity: DirectWsIdentity
  readonly port: number
  readonly bind: string
  readonly url: string
  info(): DirectWsEndpointInfo
  refreshJwks(force?: boolean): Promise<void>
}

const DEFLATE = { threshold: 1024 } as const

function textOf(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}

function wireOf(ws: WebSocket): Wire {
  return {
    send(text, flushed) {
      if (ws.readyState !== WebSocket.OPEN) return
      try {
        if (flushed) ws.send(text, (error) => (error ? undefined : flushed()))
        else ws.send(text)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        if (code !== 'EPIPE' && code !== 'ECONNRESET' && code !== 'EBADF') throw error
      }
    },
    close() {
      ws.close()
    },
    backlog() {
      return ws.bufferedAmount
    },
  }
}

function rejectUpgrade(
  socket: import('node:stream').Duplex,
  status: number,
  reason: string,
  code: DirectWsAuthErrorCode | 'not_found',
  message: string,
): void {
  const body = JSON.stringify({ error: { code, message } })
  const response =
    `HTTP/1.1 ${status} ${reason}\r\n` +
    'Content-Type: application/json; charset=utf-8\r\n' +
    `Content-Length: ${Buffer.byteLength(body)}\r\n` +
    `X-Litch-Auth-Error: ${code}\r\n` +
    'Connection: close\r\n\r\n' +
    body
  try {
    socket.end(response)
  } catch {
    socket.destroy()
  }
}

function parseBearerToken(header: string | undefined): string | null | 'malformed' {
  if (header === undefined) return null
  const trimmed = header.trim()
  if (!trimmed) return 'malformed'
  const match = /^Bearer\s+(\S+)$/i.exec(trimmed)
  return match?.[1] ?? 'malformed'
}

interface ParsedFirstFrame {
  token: string
  rpcId?: string | number
}

function parseFirstAuthFrame(raw: string): ParsedFirstFrame | null {
  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isObject(decoded)) return null
  if (decoded.type === 'auth' && typeof decoded.token === 'string' && decoded.token.trim()) {
    return { token: decoded.token.trim() }
  }
  if (
    decoded.method === DIRECT_WS_AUTH_METHOD &&
    isObject(decoded.params) &&
    typeof decoded.params.token === 'string' &&
    decoded.params.token.trim()
  ) {
    const id =
      typeof decoded.id === 'string' || typeof decoded.id === 'number' ? decoded.id : undefined
    return { token: decoded.params.token.trim(), ...(id !== undefined ? { rpcId: id } : {}) }
  }
  return null
}

/** 启动可选的 WSS/TLS 鉴权直连监听，路径固定为 /litch/v1/ws */
export async function listenDirectWs(options: DirectWsServerOptions): Promise<DirectWsListener> {
  const identity = loadOrCreateDirectWsIdentity(options.adapterHome)
  const verifier = new DirectWsTokenVerifier({
    ...options.auth,
    deviceId: identity.device_id,
  })
  const firstFrameTimeoutMs = options.firstFrameTimeoutMs ?? DIRECT_WS_FIRST_FRAME_TIMEOUT_MS
  const heartbeat = options.heartbeat ?? { everyMs: 20_000, timeoutMs: 30_000 }

  const server = https.createServer(
    {
      cert: identity.tlsCertPem,
      key: identity.tlsKeyPem,
      minVersion: 'TLSv1.2',
    },
    (_req, res) => {
      res.writeHead(426, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(
        JSON.stringify({
          error: { code: 'upgrade_required', message: 'Use WebSocket upgrade on /litch/v1/ws.' },
        }),
      )
    },
  )

  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: DEFLATE,
    allowSynchronousEvents: false,
  })
  const shutdown = websocketShutdown(server, wss)

  const attachVerified = (ws: WebSocket, principal: DirectWsPrincipal) => {
    const grant = verifier.evaluateDeviceAdmin(principal)
    if (grant.deviceAdmin) {
      options.log?.(
        `WSS 直连鉴权授予远端拥有者管理员权限：remote=true sub=${maskPrincipalSub(principal.sub)} role=${principal.role} scopes=${formatAuditScopes(grant.matchedScopes)}`,
      )
    }
    const handlers = options.attach(wireOf(ws), principal, grant.deviceAdmin)
    ws.on('message', (data) => handlers.message(textOf(data)))
    let failure: string | null = null
    let deadline: NodeJS.Timeout | undefined
    const clearDeadline = () => {
      clearTimeout(deadline)
      deadline = undefined
    }
    const beat = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN || deadline) return
      deadline = setTimeout(() => {
        failure = '直连 WSS 客户端未回应 WebSocket 心跳'
        ws.terminate()
      }, heartbeat.timeoutMs).unref()
      ws.ping()
    }, heartbeat.everyMs).unref()
    ws.on('pong', clearDeadline)
    ws.once('close', (code, reason) => {
      clearInterval(beat)
      clearDeadline()
      handlers.close(failure ?? (reason.toString() || `客户端断开（${code}）`))
    })
    ws.on('error', (error) => {
      failure =
        (error as NodeJS.ErrnoException).code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH'
          ? '请求超过 WebSocket 100 MiB 上限'
          : error.message
    })
  }

  server.on('upgrade', (request, socket, head) => {
    const pathname = (request.url ?? '/').split('?')[0]
    if (pathname !== DIRECT_WS_PATH) {
      rejectUpgrade(socket, 404, 'Not Found', 'not_found', `Unknown path ${pathname}.`)
      return
    }

    const authHeader =
      typeof request.headers.authorization === 'string' ? request.headers.authorization : undefined
    const bearer = parseBearerToken(authHeader)
    if (bearer === 'malformed') {
      rejectUpgrade(
        socket,
        401,
        'Unauthorized',
        'invalid_token',
        'Authorization header must use Bearer <token>.',
      )
      return
    }

    if (bearer !== null) {
      void verifier.verify(bearer).then(
        (principal) => {
          if (socket.destroyed) return
          wss.handleUpgrade(request, socket, head, (ws) => {
            attachVerified(ws, principal)
          })
        },
        (error: unknown) => {
          const authErr =
            error instanceof DirectWsAuthError
              ? error
              : new DirectWsAuthError('invalid_token', 'Authentication failed.')
          options.log?.(`WSS 直连鉴权拒绝（header）：${authErr.code}`)
          rejectUpgrade(
            socket,
            authErr.httpStatus,
            authErr.httpStatus === 403
              ? 'Forbidden'
              : authErr.httpStatus === 409
                ? 'Conflict'
                : 'Unauthorized',
            authErr.code,
            authErr.message,
          )
        },
      )
      return
    }

    // 未带 Authorization 头时，升级后仅允许首帧在 5 秒内完成鉴权，未通过前绝不接入聚合面
    wss.handleUpgrade(request, socket, head, (ws) => {
      let settled = false
      const failClose = (authErr: DirectWsAuthError, rpcId?: string | number) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        options.log?.(`WSS 直连鉴权拒绝（首帧）：${authErr.code}`)
        if (ws.readyState === WebSocket.OPEN) {
          const payload =
            rpcId !== undefined
              ? {
                  id: rpcId,
                  error: {
                    code: -32600,
                    message: authErr.message,
                    data: { code: authErr.code },
                  },
                }
              : { type: 'auth_error', code: authErr.code, message: authErr.message }
          try {
            ws.send(JSON.stringify(payload))
          } catch {
            // 忽略关闭前写入错误
          }
          ws.close(authErr.wsCloseCode, `${authErr.code}: ${authErr.message}`.slice(0, 120))
        }
      }

      const timer = setTimeout(() => {
        failClose(
          new DirectWsAuthError(
            'auth_timeout',
            `Authentication first frame timed out after ${firstFrameTimeoutMs}ms.`,
          ),
        )
      }, firstFrameTimeoutMs).unref()

      ws.once('close', () => {
        settled = true
        clearTimeout(timer)
      })
      ws.on('error', () => {
        settled = true
        clearTimeout(timer)
      })

      const onFirstMessage = (data: RawData) => {
        if (settled) return
        ws.off('message', onFirstMessage)
        // 在异步验签完成前，后续任何帧都拒绝接入，防止未鉴权消息抢跑
        const rejectEarly = () => {
          failClose(
            new DirectWsAuthError(
              'invalid_token',
              'Received message before authentication completed.',
            ),
          )
        }
        ws.on('message', rejectEarly)
        const parsed = parseFirstAuthFrame(textOf(data))
        if (!parsed) {
          ws.off('message', rejectEarly)
          failClose(
            new DirectWsAuthError(
              'missing_token',
              'First WebSocket frame must authenticate with { type: "auth", token }.',
            ),
          )
          return
        }
        void verifier.verify(parsed.token).then(
          (principal) => {
            ws.off('message', rejectEarly)
            if (settled || ws.readyState !== WebSocket.OPEN) return
            settled = true
            clearTimeout(timer)
            const ack =
              parsed.rpcId !== undefined
                ? {
                    id: parsed.rpcId,
                    result: {
                      device_id: identity.device_id,
                      principal: {
                        sub: principal.sub,
                        tenant_id: principal.tenant_id,
                        role: principal.role,
                        scopes: principal.scopes,
                      },
                    },
                  }
                : {
                    type: 'auth_ok',
                    device_id: identity.device_id,
                    principal: {
                      sub: principal.sub,
                      tenant_id: principal.tenant_id,
                      role: principal.role,
                      scopes: principal.scopes,
                    },
                  }
            ws.send(JSON.stringify(ack))
            attachVerified(ws, principal)
          },
          (error: unknown) => {
            ws.off('message', rejectEarly)
            const authErr =
              error instanceof DirectWsAuthError
                ? error
                : new DirectWsAuthError('invalid_token', 'Authentication failed.')
            failClose(authErr, parsed.rpcId)
          },
        )
      }
      ws.on('message', onFirstMessage)
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.once('listening', resolve)
    server.listen(options.port, options.bind)
  })
  const address = server.address() as AddressInfo
  const actualPort = address.port
  const hostForUrl = options.bind.includes(':') ? `[${options.bind}]` : options.bind

  return {
    identity,
    bind: options.bind,
    port: actualPort,
    url: `wss://${hostForUrl}:${actualPort}${DIRECT_WS_PATH}`,
    info(): DirectWsEndpointInfo {
      return {
        enabled: true,
        device_id: identity.device_id,
        device_public_key: identity.device_public_key,
        tls_cert_sha256: identity.tls_cert_sha256,
        bind: options.bind,
        port: actualPort,
        path: DIRECT_WS_PATH,
        addresses: listLocalCandidateIps(options.bind),
      }
    },
    refreshJwks: (force) => verifier.refreshJwks(force),
    async close() {
      await shutdown()
    },
  }
}
