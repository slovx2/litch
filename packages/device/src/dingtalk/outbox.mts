import { createHash, randomUUID } from 'node:crypto'
import type { Review } from '../../../protocol/src/reviews.mjs'
import { DingTalkError } from './api.mjs'
import {
  type DeviceDingTalkService,
  DINGTALK_PROVIDER,
  dingTalkProblem,
  requestLabel,
} from './service.mjs'
import type { DingTalkReplyFormat, Outbound, RequestRecord } from './store.mjs'

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const frozen = (row: Outbound) =>
  hash([row.scope, row.request, row.text, row.format, row.mention, row.threadId])

export class DingTalkOutbox {
  private running = false
  private readonly service: DeviceDingTalkService
  constructor(service: DeviceDingTalkService) {
    this.service = service
    service.reviews.register(DINGTALK_PROVIDER, {
      settled: (review) => this.settled(review),
      after: () => {
        this.service.changed()
        this.tick()
      },
    })
  }

  private settled(review: Review): void {
    const store = this.service.store
    const row = store.outbox(review.subjectRef)
    if (row?.status !== 'pending' || row.reviewId !== review.reviewId) return
    const status =
      review.state === 'approved' && review.payloadHash === frozen(row) ? 'queued' : 'rejected'
    store.saveOutbox({ ...row, status }, this.service.seconds)
  }

  enqueue(
    record: RequestRecord,
    text: string,
    options: { mention: boolean; format: DingTalkReplyFormat },
    actor: { managerId: string; threadId: string; turnId?: string },
  ): Outbound {
    const { store, seconds: at } = this.service
    const { message } = record
    if (!this.service.allowed(record)) return dingTalkProblem('dingtalk_request_unavailable')
    const mode = message.group
      ? this.service.speech.decide(DINGTALK_PROVIDER, `${record.scope}/${message.conversation}`)
      : 'free'
    if (mode === 'denied') return dingTalkProblem('dingtalk_speech_denied')
    const row: Outbound = {
      id: `dto-${randomUUID()}`,
      scope: record.scope,
      request: record.seq,
      text: `[${requestLabel(record.seq)}] ${text}`,
      format: message.group && options.mention ? 'text' : options.format,
      mention: message.group && options.mention,
      status: mode === 'approval' ? 'pending' : 'queued',
      threadId: actor.threadId,
    }
    // 网络结果未知时，即使同一句话被再次提交，也不重新发送。
    const duplicate = store.db
      .prepare(`SELECT body FROM dt_outbox WHERE scope=? AND
      json_extract(body,'$.request')=? AND json_extract(body,'$.text')=? AND status NOT IN ('failed','rejected')
      ORDER BY at DESC LIMIT 1`)
      .get(row.scope, row.request, row.text)
    if (duplicate) return JSON.parse(String(duplicate.body)) as Outbound
    let review: Review | null = null
    const pending = store.managers.transaction(() => {
      if (mode === 'approval') {
        const group = store.group(record.scope, message.conversation)
        if (!group) return dingTalkProblem('dingtalk_speech_denied')
        review = this.service.reviews.create({
          provider: DINGTALK_PROVIDER,
          kind: 'speech',
          scope: hash([record.scope, group.id]),
          subjectRef: row.id,
          requestedBy: actor,
          payloadHash: frozen(row),
          expiresAt: at + 86400,
          preview: {
            kind: 'speech',
            provider: DINGTALK_PROVIDER,
            appId: 'dingtalk',
            appName: 'DingTalk',
            actingAs: { type: 'bot' },
            target: { kind: 'chat', id: group.id, name: group.name },
            mentions: row.mention
              ? [
                  {
                    userId: message.userId,
                    name: store.member(record.scope, message.userId)?.name ?? message.userId,
                  },
                ]
              : [],
            parts: [{ format: row.format === 'markdown' ? 'post' : 'text', text: row.text }],
          },
        })
        row.reviewId = review.reviewId
      }
      store.saveOutbox(row, at)
      return review
    })
    if (pending) this.service.reviews.announce(pending)
    this.service.changed()
    this.tick()
    return row
  }

  list(record: RequestRecord): object[] {
    return this.service.store.db
      .prepare(`SELECT body FROM dt_outbox WHERE scope=? AND
      json_extract(body,'$.request')=? ORDER BY at DESC LIMIT 30`)
      .all(record.scope, record.seq)
      .map(({ body }) => {
        const { id, status, reviewId, mentioned, failure, receipt } = JSON.parse(
          String(body),
        ) as Outbound
        return { id, status, reviewId, mentioned, failure, receipt }
      })
  }

  tick(): void {
    if (this.running || this.service.signal.aborted) return
    this.running = true
    void this.sendOne()
      .catch(() => {})
      .finally(() => {
        this.running = false
      })
  }

  private async sendOne(): Promise<void> {
    const { store } = this.service
    for (const config of store.bots()) {
      if (!config.enabled || config.binding?.targetKind === 'restricted_service') continue
      const api = this.service.botApi(config.botId)
      const signal = this.service.botSignal(config.botId)
      if (!api || signal.aborted) continue
      const next = store.db
        .prepare(
          "SELECT body FROM dt_outbox WHERE scope=? AND status='queued' ORDER BY at,rowid LIMIT 1",
        )
        .get(config.scope)
      if (!next) continue
      const row = JSON.parse(String(next.body)) as Outbound
      const record = store.request(row.scope, requestLabel(row.request))
      const allowed = () => {
        if (!record || signal.aborted || !this.service.allowed(record)) return false
        const manager = store.managers.manager(config.managerId)
        if (
          row.threadId !== manager?.threadId &&
          (!this.service.attachedLine(config.managerId, row.threadId) ||
            !store.db
              .prepare('SELECT 1 FROM dt_lines WHERE scope=? AND seq=? AND thread=?')
              .get(row.scope, row.request, row.threadId))
        )
          return false
        if (!record.message.group) return true
        const mode = this.service.speech.decide(
          DINGTALK_PROVIDER,
          `${row.scope}/${record.message.conversation}`,
        )
        if (mode === 'denied') return false
        if (row.reviewId) {
          const review = this.service.reviews.get(row.reviewId)
          return review?.state === 'approved' && review.payloadHash === frozen(row)
        }
        return mode === 'free'
      }
      store.saveOutbox({ ...row, status: 'sending' }, this.service.seconds)
      let updated: Outbound
      try {
        if (!record || !allowed()) throw new DingTalkError('permission')
        const result = await api.send(
          record.message,
          {
            body: row.text,
            title: requestLabel(row.request),
            mention: row.mention,
            format: row.format,
          },
          signal,
          allowed,
        )
        updated = { ...row, status: 'sent', ...result }
      } catch (error) {
        const failure = error instanceof DingTalkError ? error.kind : 'unknown'
        updated = { ...row, failure, status: failure === 'unknown' ? 'check' : 'failed' }
      }
      if (this.service.stopped) return
      store.saveOutbox(updated, this.service.seconds)
      if (updated.status === 'failed' && row.reviewId && updated.failure)
        this.service.reviews.executionFailed(row.reviewId, updated.failure)
      this.service.changed()
      return
    }
  }
}
