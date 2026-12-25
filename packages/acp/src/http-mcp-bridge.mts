// 回环 Streamable HTTP MCP 桥：供声明支持 HTTP MCP（且不支持 stdio MCP）的 ACP agent（如 WorkBuddy）使用。
// 仅监听 127.0.0.1 随机空闲端口，按桥接 key 分路径（/mcp/<key>），严格校验 Bearer 口令与请求体上限。
import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** 单次 HTTP MCP 请求体上限（16 MiB），足够承载带图片/长文本的工具参数同时避免内存耗尽。 */
const MAX_BODY_BYTES = 16 * 1024 * 1024

class BodyTooLargeError extends Error {}

export interface HttpMcpHandler {
  hasBridge(key: string): boolean
  handleMessage(
    key: string,
    message: any,
    calls: Map<string, AbortController>,
    signal: AbortSignal,
  ): Promise<unknown | null>
}

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) return Promise.reject(new BodyTooLargeError())
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    let done = false
    const fail = (error: Error) => {
      if (done) return
      done = true
      reject(error)
    }
    req.on('data', (chunk: Buffer | string) => {
      if (done) return
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      bytes += buf.length
      if (bytes > limit) {
        req.pause()
        fail(new BodyTooLargeError())
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => {
      if (done) return
      done = true
      resolve(Buffer.concat(chunks, bytes).toString('utf8'))
    })
    req.on('error', (error) => fail(error))
    req.on('aborted', () => fail(new Error('HTTP 请求已中止')))
  })
}

export class HttpMcpBridge {
  private readonly expectedAuth: Buffer
  private readonly handler: HttpMcpHandler
  /** 按桥接 key 追踪在途 HTTP 工具调用，便于 DELETE、撤销桥或关闭服务时统一中止。 */
  private readonly calls = new Map<string, Map<string, AbortController>>()
  private server: Server | null = null
  private listening: Promise<number> | null = null

  constructor(secret: string, handler: HttpMcpHandler) {
    this.expectedAuth = Buffer.from(`Bearer ${secret}`, 'utf8')
    this.handler = handler
  }

  /** 首次挂 HTTP MCP 桥时按需启动回环监听，返回实际分配端口。 */
  listen(): Promise<number> {
    this.listening ??= new Promise<number>((resolve, reject) => {
      const server = createServer((req, res) => {
        void this.onRequest(req, res).catch(() => {
          if (!res.writableEnded) {
            this.sendJson(res, 500, {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32603, message: 'Internal error' },
            })
          }
        })
      })
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address() as AddressInfo | null
        if (!address || typeof address === 'string') {
          server.close()
          reject(new Error('无法获取回环 HTTP MCP 监听端口'))
          return
        }
        this.server = server
        resolve(address.port)
      })
    }).catch((error) => {
      this.listening = null
      throw error
    })
    return this.listening
  }

  /** 取消指定桥接上所有尚未返回的 HTTP 工具调用。 */
  cancelBridge(key: string): void {
    const active = this.calls.get(key)
    if (!active) return
    this.calls.delete(key)
    for (const controller of active.values()) controller.abort()
    active.clear()
  }

  /** 关闭回环 HTTP 服务并释放全部连接与在途调用。 */
  async close(): Promise<void> {
    for (const active of this.calls.values())
      for (const controller of active.values()) controller.abort()
    this.calls.clear()
    const server = this.server
    this.server = null
    this.listening = null
    if (!server) return
    server.closeIdleConnections?.()
    server.closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  private authorized(header: string | undefined): boolean {
    if (typeof header !== 'string') return false
    const actual = Buffer.from(header, 'utf8')
    return actual.length === this.expectedAuth.length && timingSafeEqual(actual, this.expectedAuth)
  }

  private sendJson(
    res: ServerResponse,
    status: number,
    body: unknown,
    extraHeaders?: Record<string, string>,
  ): void {
    if (res.writableEnded) return
    const payload = JSON.stringify(body)
    res.writeHead(status, {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(payload)),
      ...extraHeaders,
    })
    res.end(payload)
  }

  private async onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authorized(req.headers.authorization)) {
      this.sendJson(res, 401, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Unauthorized' },
      })
      return
    }
    let pathname = ''
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    } catch {
      this.sendJson(res, 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      })
      return
    }
    const match = /^\/mcp\/([^/]+)$/.exec(pathname)
    let key = ''
    if (match?.[1]) {
      try {
        key = decodeURIComponent(match[1])
      } catch {
        key = ''
      }
    }
    if (!key || !this.handler.hasBridge(key)) {
      this.sendJson(res, 404, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32004, message: 'Not Found' },
      })
      return
    }
    const method = (req.method ?? '').toUpperCase()
    if (method === 'GET') {
      res.writeHead(405, { allow: 'POST, DELETE' })
      res.end()
      return
    }
    if (method === 'DELETE') {
      this.cancelBridge(key)
      res.writeHead(204)
      res.end()
      return
    }
    if (method !== 'POST') {
      res.writeHead(405, { allow: 'POST, DELETE' })
      res.end()
      return
    }
    let rawBody: string
    try {
      rawBody = await readBody(req, MAX_BODY_BYTES)
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        this.sendJson(
          res,
          413,
          {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Payload Too Large' },
          },
          { connection: 'close' },
        )
        return
      }
      if (!res.writableEnded) res.destroy()
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(rawBody)
    } catch {
      this.sendJson(res, 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: '不是 JSON' },
      })
      return
    }
    const controller = new AbortController()
    const onClose = () => {
      if (!res.writableEnded) controller.abort()
    }
    res.on('close', onClose)
    let bridgeCalls = this.calls.get(key)
    if (!bridgeCalls) {
      bridgeCalls = new Map()
      this.calls.set(key, bridgeCalls)
    }
    try {
      if (Array.isArray(parsed)) {
        if (!parsed.length) {
          this.sendJson(res, 400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Invalid Request' },
          })
          return
        }
        const replies = (
          await Promise.all(
            parsed.map((one) =>
              this.handler.handleMessage(key, one, bridgeCalls, controller.signal),
            ),
          )
        ).filter((entry) => entry !== null)
        if (res.writableEnded || controller.signal.aborted) return
        if (!replies.length) {
          res.writeHead(202)
          res.end()
          return
        }
        this.sendJson(res, 200, replies)
        return
      }
      const reply = await this.handler.handleMessage(key, parsed, bridgeCalls, controller.signal)
      if (res.writableEnded || controller.signal.aborted) return
      if (reply === null) {
        res.writeHead(202)
        res.end()
        return
      }
      this.sendJson(res, 200, reply)
    } finally {
      res.off('close', onClose)
      if (!bridgeCalls.size && this.calls.get(key) === bridgeCalls) this.calls.delete(key)
    }
  }
}
