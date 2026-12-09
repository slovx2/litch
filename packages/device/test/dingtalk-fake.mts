// 回环上的钉钉 Stream 与 REST；测试能制造平台收到了发送但不给结果的情形。
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer } from 'ws'

export const APP_KEY = 'example-app'
export const SECRET = 'example-test-secret'
export const ROBOT = 'example-robot'
export const CORP = 'example-org'
export const EMPLOYEE = 'example-employee'
export const GROUP = 'cid-example'
export const DOWNLOAD_CODE = 'download-test-capability'

export class FakeDingTalk {
  private readonly ws = new WebSocketServer({ noServer: true })
  private readonly server = createServer((req, res) => {
    void this.rest(req, res).catch(() => res.destroy())
  })
  private readonly tickets = new Set<string>()
  private readonly acks = new Map<string, (ack: Record<string, unknown>) => void>()
  private count = 0
  origin = ''
  connections = 0
  invalidCredentials = false
  sent: { path: string; body: Record<string, unknown> }[] = []
  downloads = 0
  dropResponse = false

  async start(): Promise<void> {
    this.server.on('upgrade', (req, socket, head) => {
      const ticket = new URL(req.url ?? '/', this.origin).searchParams.get('ticket') ?? ''
      if (!this.tickets.delete(ticket)) return socket.destroy()
      this.ws.handleUpgrade(req, socket, head, (client) => {
        this.connections++
        client.on('message', (raw) => {
          const ack = JSON.parse(raw.toString())
          const id = String(ack.headers?.messageId)
          this.acks.get(id)?.(ack)
          this.acks.delete(id)
        })
      })
    })
    await new Promise<void>((resolve) => {
      this.server.listen(0, '127.0.0.1', resolve)
    })
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  drop(): void {
    for (const socket of this.ws.clients) socket.terminate()
  }

  async close(): Promise<void> {
    this.drop()
    this.ws.close()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  async push(
    data: Record<string, unknown>,
    type = 'CALLBACK',
    topic = '/v1.0/im/bot/messages/get',
  ): Promise<Record<string, unknown>> {
    const socket = [...this.ws.clients].find((item) => item.readyState === item.OPEN)
    assert.ok(socket, '有已经连接的钉钉客户端')
    const id = `callback-${++this.count}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.acks.delete(id)
        reject(new Error('Stream ACK 超时'))
      }, 2500).unref()
      this.acks.set(id, (ack) => {
        clearTimeout(timer)
        resolve(ack)
      })
      socket.send(
        JSON.stringify({
          specVersion: '1.0',
          type,
          headers: { messageId: id, topic, contentType: 'application/json' },
          data: JSON.stringify(data),
        }),
      )
    })
  }

  message(msgId: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      msgId,
      conversationType: '1',
      conversationId: 'example-private-thread',
      chatbotCorpId: CORP,
      senderCorpId: CORP,
      senderStaffId: EMPLOYEE,
      senderId: '$:LWCP_v1:$opaque-ciphertext',
      chatbotUserId: 'bot-user',
      robotCode: ROBOT,
      msgtype: 'text',
      text: { content: '测试请求' },
      ...extra,
    }
  }

  private async rest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.origin)
    const reply = (status: number, data: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    if (req.method === 'GET' && url.pathname === '/fake-attachment') {
      assert.equal(req.headers['x-acs-dingtalk-access-token'], undefined)
      assert.equal(url.searchParams.get('sig'), 'temporary-test-capability')
      res.end('示例附件')
      return
    }
    assert.equal(req.method, 'POST')
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const body = JSON.parse(Buffer.concat(chunks).toString())
    if (url.pathname === '/v1.0/gateway/connections/open') {
      assert.deepEqual(body.subscriptions, [
        { type: 'CALLBACK', topic: '/v1.0/im/bot/messages/get' },
      ])
      if (this.invalidCredentials || body.clientId !== APP_KEY || body.clientSecret !== SECRET)
        return reply(401, {})
      const ticket = `ticket-${++this.count}`
      this.tickets.add(ticket)
      return reply(200, { endpoint: `${this.origin.replace('http:', 'ws:')}/connect`, ticket })
    }
    if (url.pathname === '/v1.0/oauth2/accessToken') {
      assert.equal(body.appKey, APP_KEY)
      assert.equal(body.appSecret, SECRET)
      return reply(200, { accessToken: 'fixture-token', expireIn: 7200 })
    }
    if (url.pathname === '/robot/sendBySession')
      assert.equal(req.headers['x-acs-dingtalk-access-token'], undefined)
    else assert.equal(req.headers['x-acs-dingtalk-access-token'], 'fixture-token')
    if (url.pathname === '/v1.0/robot/messageFiles/download') {
      assert.deepEqual(body, { robotCode: ROBOT, downloadCode: DOWNLOAD_CODE })
      this.downloads++
      return reply(200, {
        downloadUrl: `${this.origin}/fake-attachment?sig=temporary-test-capability`,
      })
    }
    if (
      [
        '/v1.0/robot/oToMessages/batchSend',
        '/v1.0/robot/groupMessages/send',
        '/robot/sendBySession',
      ].includes(url.pathname)
    ) {
      this.sent.push({ path: url.pathname, body })
      if (this.dropResponse) {
        this.dropResponse = false
        res.destroy()
        return
      }
      return reply(
        200,
        url.pathname === '/robot/sendBySession'
          ? { errcode: 0 }
          : { processQueryKey: 'fixture-receipt' },
      )
    }
    reply(404, {})
  }
}
