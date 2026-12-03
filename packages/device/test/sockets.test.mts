// 套接字文件的路径里有空格、有中文时也要连得上。
// 用户的主目录就可能是这样（macOS 上带空格的全名、中文的用户名），状态目录默认在主目录下面。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, statSync } from 'node:fs'
import net from 'node:net'
import { join } from 'node:path'
import test from 'node:test'
import { listenDeviceEndpoints, listenUnix, unixConnector } from '../src/sockets.mjs'
import { tempDir } from './helpers.mjs'

test('本机和代理走同一管理员监听器；Unix 两条套接字均为 0600', async () => {
  const root = tempDir()
  const local =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\litch-device-test-' + randomUUID()
      : join(root, 'device.sock')
  const paths = [local, local + '.r'] as const
  const seen: boolean[] = []
  const listeners = await listenDeviceEndpoints(...paths, (wire, admin) => ({
    message(text) {
      seen.push(admin)
      wire.send(text)
    },
    close() {},
  }))
  try {
    assert.equal(listeners.length, 2)
    for (const path of paths) {
      if (process.platform !== 'win32') {
        const file = statSync(path)
        assert.equal(file.mode & 0o777, 0o600)
        assert.equal(file.uid, process.getuid?.())
      }
      let reply!: (text: string) => void
      const promise = new Promise<string>((resolve) => {
        reply = resolve
      })
      const wire = await unixConnector(path)({ message: reply, close() {} })
      wire.send(path)
      assert.equal(await promise, path)
      wire.close()
    }
    assert.deepEqual(seen, [true, true])
  } finally {
    await Promise.all(listeners.map((listener) => listener.close()))
    rmSync(root, { recursive: true, force: true })
  }
})

test('一批同步请求之间投递已完成应答，不等整批处理完', async () => {
  const { WebSocket } = await import('ws')
  const root = tempDir()
  const path = join(root, 'fair.sock')
  const count = 100
  let processed = 0
  const completedAt: number[] = []
  const listener = await listenUnix(path, (wire) => ({
    message(text) {
      processed++
      void Promise.resolve().then(() => {
        completedAt.push(processed)
        wire.send(text)
      })
    },
    close() {},
  }))
  const ws = new WebSocket(`ws+unix://${path}:/`)
  try {
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve)
      ws.once('error', reject)
    })
    const replies = new Promise<void>((resolve) => {
      let received = 0
      ws.on('message', () => {
        if (++received === count) resolve()
      })
    })
    // cork 确保接收器一次拿到多帧，直接复现同步解帧压住 Promise 应答的条件。
    const socket = (ws as unknown as { _socket: import('node:net').Socket })._socket
    socket.cork()
    for (let n = 0; n < count; n++) ws.send(String(n))
    socket.uncork()
    await replies
    assert.equal(processed, count)
    assert.equal(completedAt[0], 1, '第一条回包在处理第二帧前就能执行')
  } finally {
    ws.close()
    await listener.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('套接字的路径里有空格和中文：监听得起来，连得上，帧对得上', async () => {
  const root = tempDir()
  const directory = join(root, '张 三')
  mkdirSync(directory)
  const path = join(directory, 'runtime.sock')
  const received: string[] = []
  const listener = await listenUnix(path, (wire) => ({
    message(text) {
      received.push(text)
      wire.send(`收到：${text}`)
    },
    close() {},
  }))
  try {
    let answered: (text: string) => void = () => {}
    const answer = new Promise<string>((resolve) => {
      answered = resolve
    })
    // 连不上的话在这里就抛出来，不会干等那一句回话
    const wire = await unixConnector(path)({ message: answered, close() {} })
    wire.send('你好')
    assert.equal(await answer, '收到：你好')
    wire.close()
    assert.deepEqual(received, ['你好'])
  } finally {
    await listener.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('只发送超大帧头就明确报告100MiB上限，不退化成1006', async () => {
  const { createHash } = await import('node:crypto')
  const { createServer } = await import('node:http')
  const root = tempDir()
  const path = join(root, 'oversized.sock')
  const server = createServer()
  let peer: import('node:stream').Duplex | undefined
  server.on('upgrade', (request, socket) => {
    peer = socket
    const accept = createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    // 声明101MiB，不分配正文、不落盘。ws会在读取长度时拒绝。
    const header = Buffer.alloc(10)
    header[0] = 0x81
    header[1] = 127
    header.writeBigUInt64BE(101n * 1024n * 1024n, 2)
    socket.write(header)
    socket.on('data', () => socket.end())
  })
  await new Promise<void>((resolve) => server.listen(path, resolve))
  try {
    let report!: (reason: string) => void
    const closed = new Promise<string>((resolve) => {
      report = resolve
    })
    await unixConnector(path)({ message: () => assert.fail('不能收到超大正文'), close: report })
    assert.match(await closed, /100 MiB.*分页/)
  } finally {
    peer?.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
})

test('SSH 代理入口接受 WebSocket 压缩，本机入口不压缩；大应答之后的小应答照常送到', async () => {
  if (process.platform === 'win32') return
  const { WebSocket } = await import('ws')
  const root = tempDir()
  const local = join(root, 'device.sock')
  const big = JSON.stringify({ id: 1, result: { text: 'thread/resume '.repeat(100_000) } })
  const listeners = await listenDeviceEndpoints(local, local + '.r', (wire) => ({
    message(text) {
      if (JSON.parse(text).id === 1) wire.send(big)
      else wire.send(text)
    },
    close() {},
  }))
  try {
    for (const [path, compressed] of [
      [local, false],
      [local + '.r', true],
    ] as const) {
      const ws = new WebSocket('ws://localhost/', {
        perMessageDeflate: { threshold: 1024 },
        createConnection: () => net.createConnection(path),
      })
      await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))
      assert.equal(ws.extensions.includes('permessage-deflate'), compressed, path)
      let wire = 0
      ;(ws as unknown as { _socket: net.Socket })._socket.on('data', (chunk: Buffer) => {
        wire += chunk.length
      })
      const replies: string[] = []
      ws.on('message', (data) => replies.push(String(data)))
      ws.send(JSON.stringify({ id: 1 }))
      ws.send(JSON.stringify({ id: 2 }))
      while (replies.length < 2) await new Promise((resolve) => setTimeout(resolve, 10))
      assert.equal(replies[0], big)
      assert.equal(JSON.parse(replies[1]!).id, 2)
      assert.ok(compressed ? wire < big.length / 10 : wire > big.length, `${path}: ${wire}`)
      ws.close()
    }
  } finally {
    await Promise.all(listeners.map((listener) => listener.close()))
    rmSync(root, { recursive: true, force: true })
  }
})
