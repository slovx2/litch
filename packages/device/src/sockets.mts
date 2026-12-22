// unix 套接字上的 WebSocket：聚合面的监听端，和连到运行时的客户端。
// Windows 上同一套东西走命名管道（\\.\pipe\名字），Go 层传过来的地址写成 pipe://，net 模块两样都认。
// 线上格式和运行时一样（packages/shared/src/transports.mts）：HTTP 升级成 WebSocket，每帧一条 JSON。
// 没有直接用 shared 里的那个监听函数，是因为路由要拿到每帧的原文、也要能把原文原样发出去，
// 那个函数只给解析之后的对象。
import { chmodSync, existsSync, readdirSync, rmSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { type RawData, WebSocket, WebSocketServer } from 'ws'
import type { DirectWsPrincipal } from '../../protocol/src/direct-ws.mjs'
import { ensureParent } from '../../shared/src/util.mjs'
import { websocketShutdown } from '../../shared/src/websocket-shutdown.mjs'
import {
  type DirectWsListener,
  type DirectWsServerOptions,
  listenDirectWs,
} from './direct-ws-server.mjs'
import type { Connector, Wire, WireHandlers } from './wire.mjs'

function textOf(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}

function wireOf(ws: WebSocket): Wire {
  return {
    send(text, flushed) {
      if (ws.readyState !== WebSocket.OPEN) return
      // 对面刚好在这一刻断开时 send 会抛错：丢掉这一帧，断开的事由 close 事件处理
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

/** 连到一个运行时的套接字。地址写法和启动参数一致：unix://路径（Windows 上是 pipe://命名管道） */
export function unixConnector(path: string): Connector {
  return (handlers) =>
    new Promise<Wire>((resolve, reject) => {
      // 路径不写进地址里：地址里的路径会被转义，空格、中文都变成 %xx，拿转义过的去连就是“没有这个文件”
      // （主目录带空格或中文的用户，状态目录的路径就是这样）。地址只是个摆设，连哪里由 createConnection 定
      const ws = new WebSocket('ws://localhost/', {
        perMessageDeflate: false,
        createConnection: () => net.createConnection(path),
      })
      let opened = false
      let failure: string | null = null
      ws.on('message', (data) => handlers.message(textOf(data)))
      ws.once('open', () => {
        opened = true
        resolve(wireOf(ws))
      })
      ws.on('error', (error) => {
        // 连上之前的错误就是“连不上”；连上之后的错误后面一定跟着 close，在那里报
        if (!opened) reject(error)
        else
          failure =
            (error as NodeJS.ErrnoException).code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH'
              ? '运行时响应超过 WebSocket 100 MiB 上限，请使用分页读取历史'
              : error.message
      })
      ws.once('close', (code, reason) => {
        if (opened) handlers.close(failure ?? (reason.toString('utf8') || `连接关闭（${code}）`))
      })
    })
}

/** 这个套接字文件后面有没有进程在听 */
function isListening(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection(path)
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

export interface Listener {
  close(): Promise<void>
}

/**
 * SSH 代理入口上的 WebSocket 压缩（客户端提出才启用，不提的照旧）。远程链路常常只有几十 KB/s，
 * 一条 MiB 级的恢复应答能占住通道几十秒，排在它后面的小应答跟着超时；会话 JSON 压缩后通常小几倍。
 * 压缩在 libuv 线程池里做，不占主线程。本机套接字不开：本机带宽不缺，压缩只白费 CPU
 */
const PROXY_DEFLATE = { threshold: 1024 } as const

interface ProxyHeartbeat {
  everyMs: number
  timeoutMs: number
}

export type DirectWsEndpointOptions = Omit<DirectWsServerOptions, 'attach'> & {
  /** 可选钩子：收到启动后的直连监听器，供设备查询端点信息 */
  onReady?: (listener: DirectWsListener) => void
}

/** 代理与本机入口都经过系统权限检查。Windows 默认管道 ACL 不允许其他普通用户发起双向 RPC。可选直连 WSS 默认关闭。 */
export async function listenDeviceEndpoints(
  local: string,
  proxy: string | undefined,
  attach: (wire: Wire, deviceAdmin: boolean, principal?: DirectWsPrincipal | null) => WireHandlers,
  proxyHeartbeat: ProxyHeartbeat = { everyMs: 20_000, timeoutMs: 30_000 },
  directWs?: DirectWsEndpointOptions,
): Promise<Listener[]> {
  const listeners: Listener[] = []
  try {
    listeners.push(
      await listenUnix(local, (wire) => attach({ ...wire, localDeviceSocket: true }, true, null)),
    )
    if (proxy && proxy !== local)
      listeners.push(
        await listenUnix(proxy, (wire) => attach(wire, true, null), proxyHeartbeat, PROXY_DEFLATE),
      )
    if (directWs) {
      const { onReady, ...wsOptions } = directWs
      const listener = await listenDirectWs({
        ...wsOptions,
        heartbeat: wsOptions.heartbeat ?? proxyHeartbeat,
        // 直连 WSS 默认关闭管理员权限（adminScopes 为空时 deviceAdmin 恒为 false）；
        // 仅在显式配置 adminScopes 且主体满足 owner + scope + 非受限通道时才授予 deviceAdmin = true
        attach: (wire, principal, deviceAdmin) => attach(wire, deviceAdmin, principal),
      })
      onReady?.(listener)
      listeners.push(listener)
    }
    return listeners
  } catch (error) {
    await Promise.allSettled(listeners.map((listener) => listener.close()))
    throw error
  }
}

/**
 * 在 unix 套接字上提供聚合面。套接字文件只有属主可读写：
 * 能连上它就等同于拥有这个用户的 shell（终端和文件都不加沙箱），不能让别的用户连。
 * Windows 上是命名管道：没有文件可删、可改权限，管道用进程令牌的默认安全描述符
 * （系统、管理员和创建者本人完全控制，Everyone 只读，打不开双向的连接，发不了请求）。
 */
export async function listenUnix(
  path: string,
  attach: (wire: Wire) => WireHandlers,
  heartbeat?: ProxyHeartbeat,
  deflate: false | typeof PROXY_DEFLATE = false,
): Promise<Listener> {
  const pipe = isPipePath(path)
  if (pipe) {
    if (await isListening(path)) throw new Error(`聚合面已经有进程在监听：${path}`)
  } else {
    ensureParent(path)
    if (existsSync(path)) {
      // 已经有设备进程在听的话不能抢：把文件删掉重建会让那个进程的客户端全部变成孤儿
      if (await isListening(path)) throw new Error(`聚合面已经有进程在监听：${path}`)
      rmSync(path, { force: true })
    }
  }
  const server = http.createServer()
  // 每帧之间让出事件循环，避免一批同步 SQLite 请求阻止前面已完成的应答和其它连接投递。
  const wss = new WebSocketServer({
    server,
    perMessageDeflate: deflate,
    allowSynchronousEvents: false,
  })
  const shutdown = websocketShutdown(server, wss)
  wss.on('connection', (ws) => {
    const handlers = attach(wireOf(ws))
    ws.on('message', (data) => handlers.message(textOf(data)))
    let failure: string | null = null
    // SSH 代理只转发字节。桌面已断线时，代理的本地套接字可能迟迟不关；
    // 设备须主动探测，才能收回挂在旧连接上的工具调用。
    let deadline: NodeJS.Timeout | undefined
    const clearDeadline = () => {
      clearTimeout(deadline)
      deadline = undefined
    }
    const beat = heartbeat
      ? setInterval(() => {
          if (ws.readyState !== WebSocket.OPEN || deadline) return
          deadline = setTimeout(() => {
            failure = '代理客户端未回应 WebSocket 心跳'
            ws.terminate()
          }, heartbeat.timeoutMs).unref()
          ws.ping()
        }, heartbeat.everyMs).unref()
      : undefined
    if (heartbeat) ws.on('pong', clearDeadline)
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
  })
  const listen = () =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.once('listening', resolve)
      server.listen(path)
    })
  if (pipe) await listen()
  else {
    // 套接字文件的权限在创建时由 umask 决定：先收紧再监听，不留“先建出来再改权限”的空当
    const previous = process.umask(0o077)
    try {
      await listen()
    } finally {
      process.umask(previous)
    }
    chmodSync(path, 0o600)
  }
  return {
    async close() {
      await shutdown()
      if (!pipe) rmSync(path, { force: true })
    },
  }
}

const PIPE_PREFIX = '\\\\.\\pipe\\'

/** Windows 的命名管道（\\.\pipe\名字），不是文件 */
export function isPipePath(path: string): boolean {
  return path.startsWith(PIPE_PREFIX)
}

/**
 * 这个套接字在不在。命名管道不能用 existsSync 看：那要打开它，所有实例都被占着时报 EBUSY，
 * 看起来就像不在（Go 层的控制通道就是这样）；列出管道目录不连它
 */
export function socketExists(path: string): boolean {
  if (!isPipePath(path)) return existsSync(path)
  const name = path.slice(PIPE_PREFIX.length).toLowerCase()
  return readdirSync(PIPE_PREFIX).some((entry) => entry.toLowerCase() === name)
}

/** 启动参数里的套接字地址：unix://绝对路径；Windows 上 Go 层给的是 pipe://\\.\pipe\名字 */
export function parseSocketUrl(value: string, what: string): string {
  if (value.startsWith('pipe://')) {
    const path = value.slice('pipe://'.length)
    if (process.platform !== 'win32' || !isPipePath(path))
      throw new Error(`${what} 的 pipe:// 只能是本机 Windows 的命名管道，收到的是 ${value}`)
    return path
  }
  const path = value.startsWith('unix://') ? value.slice('unix://'.length) : ''
  if (!path.startsWith('/')) throw new Error(`${what} 要写成 unix://绝对路径，收到的是 ${value}`)
  return path
}
