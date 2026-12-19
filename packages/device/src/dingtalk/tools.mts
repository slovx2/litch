import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import {
  type ClientToolCallResponse,
  clientToolFailure,
} from '../../../protocol/src/client-tools.mjs'
import { ProtocolError } from '../../../shared/src/protocol-contract.mjs'
import type { DeviceToolCall, DeviceToolHandler } from '../device-tools.mjs'
import { object } from './content.mjs'
import { type DeviceDingTalkService, dingTalkProblem, requestLabel } from './service.mjs'
import { requestDetails } from './wake.mjs'

interface Actor {
  managerId: string
  role: 'manager' | 'line'
}
interface Host {
  actor(call: DeviceToolCall): Actor | null
  attachedLine(managerId: string, threadId: string): boolean
}
const ok = (data: unknown): ClientToolCallResponse => ({
  success: true,
  contentItems: [{ type: 'inputText', text: JSON.stringify(data) }],
})
const toolFields: Record<string, string[]> = {
  list: [],
  read: ['requestId'],
  reply: ['requestId', 'text', 'mentionSender', 'format'],
  attachment: ['requestId', 'index'],
  delegate: ['requestId', 'threadId', 'revoke'],
}
const downloadedLimit = 2

export class DingTalkTools {
  private downloads = 0
  private readonly service: DeviceDingTalkService
  private readonly host: Host
  constructor(service: DeviceDingTalkService, host: Host) {
    this.service = service
    this.host = host
  }

  readonly handle: DeviceToolHandler = async (call, context) => {
    try {
      return await this.run(call, context.signal)
    } catch (error) {
      return clientToolFailure(
        'invalid',
        error instanceof ProtocolError ? error.message : 'DingTalk request failed.',
      )
    }
  }

  private async run(call: DeviceToolCall, signal: AbortSignal): Promise<ClientToolCallResponse> {
    const { store } = this.service
    const actor = this.host.actor(call)
    const config = actor ? store.botForManager(actor.managerId) : null
    if (!actor || !config?.enabled || config.managerId !== actor.managerId || signal.aborted)
      return dingTalkProblem('DingTalk is unavailable for this session.')
    const args = object(call.arguments)
    if (
      !Object.hasOwn(toolFields, call.tool) ||
      Object.keys(args).some((key) => !toolFields[call.tool]?.includes(key))
    )
      return dingTalkProblem('Unexpected arguments.')
    const delegated = (seq: number) =>
      actor.role === 'manager' ||
      !!store.db
        .prepare('SELECT 1 FROM dt_lines WHERE scope=? AND seq=? AND thread=?')
        .get(config.scope, seq, call.threadId)
    if (call.tool === 'list') {
      return ok(
        store
          .records(config.scope, "AND state<>'discarded' ORDER BY seq DESC LIMIT 100")
          .filter((record) => delegated(record.seq) && this.service.allowed(record))
          .slice(0, 30)
          .map((record) => ({
            id: requestLabel(record.seq),
            state: record.state,
            receivedAt: record.received,
          })),
      )
    }
    const record = store.request(config.scope, args.requestId)
    if (
      !record ||
      record.state === 'discarded' ||
      !delegated(record.seq) ||
      !this.service.allowed(record)
    )
      return dingTalkProblem('No authorized request with that number.')
    if (call.tool === 'read')
      return ok({
        ...requestDetails(this.service, record),
        replies: this.service.outbox.list(record),
      })
    if (call.tool === 'delegate') {
      if (
        actor.role !== 'manager' ||
        typeof args.threadId !== 'string' ||
        !this.host.attachedLine(actor.managerId, args.threadId) ||
        (args.revoke !== undefined && typeof args.revoke !== 'boolean')
      )
        return dingTalkProblem('Only the manager may authorize an attached workline.')
      const query = args.revoke
        ? 'DELETE FROM dt_lines WHERE scope=? AND seq=? AND thread=?'
        : 'INSERT OR IGNORE INTO dt_lines VALUES(?,?,?)'
      store.db.prepare(query).run(config.scope, record.seq, args.threadId)
      return ok({ requestId: args.requestId, threadId: args.threadId, granted: !args.revoke })
    }
    if (call.tool === 'reply') {
      if (
        typeof args.text !== 'string' ||
        !args.text.trim() ||
        args.text.length > 1800 ||
        (args.mentionSender !== undefined && typeof args.mentionSender !== 'boolean') ||
        (args.format !== undefined && args.format !== 'text' && args.format !== 'markdown')
      )
        return dingTalkProblem('Provide reply text of at most 1800 characters.')
      const result = this.service.outbox.enqueue(
        record,
        args.text.trim(),
        {
          mention: args.mentionSender === true,
          format: args.format === 'markdown' ? 'markdown' : 'text',
        },
        { managerId: actor.managerId, threadId: call.threadId, turnId: call.turnId },
      )
      return ok({ id: result.id, status: result.status, reviewId: result.reviewId })
    }
    const api = this.service.botApi(config.botId)
    const index = args.index
    const attachment =
      Number.isInteger(index) && Number(index) > 0 && Number(index) <= 24
        ? requestDetails(this.service, record).attachment(Number(index))
        : undefined
    if (!api || !attachment) return dingTalkProblem('Attachment is unavailable.')
    if (this.downloads >= downloadedLimit)
      return dingTalkProblem('DingTalk attachment download is busy.')
    const canceled = AbortSignal.any([signal, this.service.botSignal(config.botId)])
    const allowed = () =>
      !canceled.aborted &&
      delegated(record.seq) &&
      this.service.allowed(record) &&
      !!this.host.actor(call)
    this.downloads++
    try {
      if (!allowed()) return dingTalkProblem('Attachment access expired.')
      const bytes = await api.attachment(attachment.code, canceled, allowed)
      if (!allowed()) return dingTalkProblem('Attachment access expired.')
      const path = this.service.files.path(`download-${randomUUID()}`)
      await writeFile(path, bytes, { mode: 0o600, flag: 'wx', signal: canceled })
      if (!allowed()) return dingTalkProblem('Attachment access expired.')
      return ok({ path, bytes: bytes.length, index, requestId: args.requestId })
    } finally {
      this.downloads--
    }
  }
}
