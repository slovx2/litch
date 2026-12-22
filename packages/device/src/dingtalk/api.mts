// 平台回包一律视为外部数据，错误只保留分类。
import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { publicAddress } from '../media-images.mjs'
import { type DingTalkMessage, object, string } from './content.mjs'
import type { DingTalkReplyFormat } from './store.mjs'

export interface DingTalkCredentials {
  appKey: string
  appSecret: string
  robotCode: string
}
export interface DingTalkFixture {
  origin: string
  now?: () => number
  heartbeatMs?: number
  tickMs?: number
  reconnectMs?: number
  batchSeconds?: number
}
export type DingTalkFailure =
  | 'authentication'
  | 'permission'
  | 'rateLimited'
  | 'offline'
  | 'rejected'
  | 'unknown'
export class DingTalkError extends Error {
  readonly kind: DingTalkFailure
  constructor(kind: DingTalkFailure) {
    super(kind)
    this.kind = kind
  }
}
export const DINGTALK_CALLBACK = '/v1.0/im/bot/messages/get'
const MAX_ATTACHMENT = 8 * 1024 * 1024

export function attachmentUrl(value: unknown, fixtureOrigin?: string): URL {
  const url = new URL(string(value, 8192))
  if (url.username || url.password || url.hash) throw new DingTalkError('rejected')
  if (fixtureOrigin && url.origin === fixtureOrigin) return url
  // 钉钉换码可能返回阿里云存储的 HTTP 地址；保持签名原样，只用 HTTPS 下载。
  if (url.protocol === 'http:' && !url.port && url.hostname.endsWith('.aliyuncs.com'))
    url.protocol = 'https:'
  if (url.protocol !== 'https:' || url.port) throw new DingTalkError('rejected')
  return url
}

function httpFailure(status: number, writing: boolean): DingTalkError {
  if (status === 401) return new DingTalkError('authentication')
  if (status === 403) return new DingTalkError('permission')
  if (status === 429) return new DingTalkError('rateLimited')
  if (status >= 400 && status < 500 && ![408, 409, 425].includes(status))
    return new DingTalkError('rejected')
  return new DingTalkError(writing ? 'unknown' : 'offline')
}

export class DingTalkApi {
  private token?: { value: string; until: number }

  readonly credentials: DingTalkCredentials
  private readonly fixture: DingTalkFixture | undefined
  constructor(credentials: DingTalkCredentials, fixture?: DingTalkFixture) {
    this.credentials = credentials
    this.fixture = fixture
  }

  get now(): number {
    return this.fixture?.now?.() ?? Date.now()
  }

  private get origin(): string {
    return this.fixture?.origin ?? 'https://api.dingtalk.com'
  }

  private async post(
    url: URL,
    body: unknown,
    options: { token?: string; writing?: boolean; signal?: AbortSignal | undefined } = {},
  ): Promise<Record<string, unknown>> {
    const { token, writing = false } = options
    const signal = AbortSignal.timeout(12000)
    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'content-type': 'application/json',
          ...(token ? { 'x-acs-dingtalk-access-token': token } : {}),
        },
        body: JSON.stringify(body),
        signal: options.signal ? AbortSignal.any([options.signal, signal]) : signal,
      })
    } catch {
      throw new DingTalkError(writing ? 'unknown' : 'offline')
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw httpFailure(response.status, writing)
    }
    let data: Record<string, unknown>
    try {
      const raw = await readBounded(response, 128 * 1024)
      data = object(JSON.parse(raw.toString('utf8')))
    } catch {
      throw new DingTalkError(writing ? 'unknown' : 'offline')
    }
    if (data.errcode !== undefined && data.errcode !== 0 && data.errcode !== '0') {
      const error = String(data.errcode)
      throw new DingTalkError(
        ['40001', '40014', '42001'].includes(error)
          ? 'authentication'
          : ['88', '45009'].includes(error)
            ? 'rateLimited'
            : 'rejected',
      )
    }
    if (data.code !== undefined && !['0', '200', 'OK'].includes(String(data.code)))
      throw new DingTalkError(writing ? 'unknown' : 'rejected')
    return data
  }

  async open(signal: AbortSignal): Promise<URL> {
    const data = await this.post(
      new URL('/v1.0/gateway/connections/open', this.origin),
      {
        clientId: this.credentials.appKey,
        clientSecret: this.credentials.appSecret,
        ua: 'Litch',
        subscriptions: [{ type: 'CALLBACK', topic: DINGTALK_CALLBACK }],
      },
      { signal },
    )
    try {
      const url = new URL(string(data.endpoint, 2048))
      const fixtureHost = this.fixture ? new URL(this.origin).host : null
      if (
        url.username ||
        url.password ||
        url.hash ||
        !(fixtureHost
          ? url.protocol === 'ws:' && url.host === fixtureHost
          : url.protocol === 'wss:' &&
            url.hostname === 'wss-open-connection.dingtalk.com' &&
            !url.port)
      )
        throw new Error()
      const ticket = string(data.ticket, 8192)
      if (!ticket) throw new Error()
      url.searchParams.set('ticket', ticket)
      return url
    } catch {
      throw new DingTalkError('offline')
    }
  }

  private async accessToken(signal?: AbortSignal): Promise<string> {
    if (this.token && this.token.until > this.now) return this.token.value
    const data = await this.post(
      new URL('/v1.0/oauth2/accessToken', this.origin),
      {
        appKey: this.credentials.appKey,
        appSecret: this.credentials.appSecret,
      },
      { signal },
    )
    const value = string(data.accessToken, 8192)
    const lifetime = Number(data.expireIn)
    if (!value || !Number.isFinite(lifetime) || lifetime <= 0)
      throw new DingTalkError('authentication')
    this.token = { value, until: this.now + Math.max(0, lifetime - 60) * 1000 }
    return value
  }

  private validWebhook(value: DingTalkMessage['webhook']): URL | null {
    if (!value || value.expires <= this.now) return null
    try {
      const url = new URL(value.url)
      const valid = this.fixture
        ? url.origin === this.origin
        : url.origin === 'https://oapi.dingtalk.com'
      return valid &&
        !url.username &&
        !url.password &&
        !url.hash &&
        url.pathname === '/robot/sendBySession' &&
        url.searchParams.has('session')
        ? url
        : null
    } catch {
      return null
    }
  }

  async send(
    message: Pick<DingTalkMessage, 'group' | 'conversation' | 'userId' | 'webhook'>,
    reply: { body: string; title: string; format: DingTalkReplyFormat; mention: boolean },
    signal: AbortSignal,
    allowed: () => boolean,
  ): Promise<{ mentioned: boolean; receipt?: string }> {
    const { body, title, format, mention } = reply
    const webhook = message.group && mention ? this.validWebhook(message.webhook) : null
    if (webhook) {
      if (!allowed()) throw new DingTalkError('permission')
      const response = await this.post(
        webhook,
        {
          msgtype: 'text',
          text: { content: `@${message.userId} ${body}` },
          at: { atUserIds: [message.userId], isAtAll: false },
        },
        { writing: true, signal },
      )
      if (response.errcode !== 0 && response.errcode !== '0') throw new DingTalkError('unknown')
      return { mentioned: true }
    }
    const path = message.group
      ? '/v1.0/robot/groupMessages/send'
      : '/v1.0/robot/oToMessages/batchSend'
    const token = await this.accessToken(signal)
    if (!allowed()) throw new DingTalkError('permission')
    const payload = {
      robotCode: this.credentials.robotCode,
      ...(message.group
        ? { openConversationId: message.conversation }
        : { userIds: [message.userId] }),
      ...(format === 'markdown' && !mention
        ? { msgKey: 'sampleMarkdown', msgParam: JSON.stringify({ title, text: body }) }
        : { msgKey: 'sampleText', msgParam: JSON.stringify({ content: body }) }),
    }
    const response = await this.post(new URL(path, this.origin), payload, {
      token,
      writing: true,
      signal,
    })
    const failed = [response.invalidStaffIdList, response.flowControlledStaffIdList].some(
      (ids) => Array.isArray(ids) && ids.includes(message.userId),
    )
    if (failed) throw new DingTalkError('rejected')
    const receipt = string(response.processQueryKey, 512)
    if (!receipt) throw new DingTalkError('unknown')
    return { mentioned: false, receipt }
  }

  async attachment(code: string, signal: AbortSignal, allowed: () => boolean): Promise<Buffer> {
    const token = await this.accessToken(signal)
    if (!allowed()) throw new DingTalkError('permission')
    const response = await this.post(
      new URL('/v1.0/robot/messageFiles/download', this.origin),
      { robotCode: this.credentials.robotCode, downloadCode: code },
      { token, signal },
    )
    try {
      const url = attachmentUrl(response.downloadUrl, this.fixture?.origin)
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(15000)])
      if (!allowed()) throw new Error()
      if (this.fixture && url.origin === this.origin) {
        const res = await fetch(url, { redirect: 'error', signal: timeout })
        if (!res.ok) throw new Error()
        return await readBounded(res, MAX_ATTACHMENT)
      }
      return await downloadPublic(url, timeout, allowed)
    } catch {
      throw new DingTalkError('rejected')
    }
  }
}

async function readBounded(response: Response, max: number): Promise<Buffer> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error()
  const chunks: Buffer[] = []
  let size = 0
  try {
    if (Number(response.headers.get('content-length')) > max) throw new Error()
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return Buffer.concat(chunks)
      size += value.byteLength
      if (size > max) throw new Error()
      chunks.push(Buffer.from(value))
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

async function downloadPublic(
  url: URL,
  signal: AbortSignal,
  allowed: () => boolean,
): Promise<Buffer> {
  const addresses = await lookup(url.hostname, { all: true })
  signal.throwIfAborted()
  const target = addresses[0]
  if (!target || addresses.some(({ address }) => !publicAddress(address)) || !allowed())
    throw new Error()
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        signal,
        agent: false,
        family: target.family,
        lookup: (_host, _options, done) => done(null, target.address, target.family),
        headers: { 'Accept-Encoding': 'identity' },
      },
      (res) => {
        if (
          res.statusCode !== 200 ||
          Number(res.headers['content-length']) > MAX_ATTACHMENT ||
          (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity')
        ) {
          res.destroy()
          reject(new Error())
          return
        }
        let size = 0
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > MAX_ATTACHMENT) res.destroy(new Error())
          else chunks.push(chunk)
        })
        res.on('error', reject)
        res.on('end', () => resolve(Buffer.concat(chunks)))
      },
    )
    req.on('error', reject)
    req.end()
  })
}
