// 仅挑出业务字段；平台能力地址与下载码只留设备内部。
export interface DingTalkAttachment {
  name: string
  size: number | null
  kind: 'picture' | 'file' | 'audio' | 'video'
  code: string
}
interface Content {
  text: string
  attachments: DingTalkAttachment[]
}
export interface DingTalkMessage extends Content {
  id: string
  corpId: string
  userId: string
  staffId: string
  unionId?: string
  group: boolean
  conversation: string
  quote?: Content & { id?: string }
  webhook?: { url: string; expires: number }
}

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
export const string = (value: unknown, max = 512): string =>
  typeof value === 'string' ? value.slice(0, max).trim() : ''

function identifier(value: unknown): string {
  return typeof value === 'string' && value.length <= 256 && /^[^\s\x00-\x1f]+$/.test(value)
    ? value
    : ''
}

function parseContent(p: Record<string, unknown>, group: boolean): Content {
  const content = object(p.content)
  const attachments: DingTalkAttachment[] = []
  const kind = string(p.msgtype ?? p.msgType)
  const attach = (part: Record<string, unknown>, kind: DingTalkAttachment['kind']) => {
    if (attachments.length >= 12) return
    const code = string(part.downloadCode ?? part.pictureDownloadCode, 4096)
    if (!code) return
    const size = Number(part.fileSize ?? part.size ?? NaN)
    attachments.push({
      kind,
      code,
      name: string(part.fileName, 120) || kind,
      size: Number.isSafeInteger(size) && size >= 0 ? size : null,
    })
  }
  let text = ''
  if (kind === 'richText') {
    const parts = Array.isArray(content.richText) ? content.richText.slice(0, 100) : []
    text = parts
      .map((value) => {
        const part = object(value)
        if (part.type === 'picture' || part.downloadCode || part.pictureDownloadCode)
          attach(part, 'picture')
        return string(part.text, 4000)
      })
      .filter(Boolean)
      .join('\n')
      .slice(0, 8000)
  } else if (kind === 'picture' || (!group && ['file', 'audio', 'video'].includes(kind))) {
    if (kind === 'picture' || kind === 'file' || kind === 'audio' || kind === 'video')
      attach(content, kind)
  } else if (!kind || kind === 'text') {
    // 原生引用的文字可能在被引消息的 content.text。
    text = string(
      object(p.text).content ?? (typeof p.text === 'string' ? p.text : content.text),
      8000,
    )
  }
  return { text, attachments }
}

export function normalizeMessage(
  raw: unknown,
  corpId: string,
  robotCode: string,
): DingTalkMessage | null {
  const p = object(raw)
  const id = identifier(p.msgId)
  const userId = identifier(p.senderStaffId)
  const unionId = identifier(p.senderUnionId ?? p.unionId)
  const conversation = identifier(p.conversationId)
  const bot = identifier(p.chatbotUserId)
  const group = p.conversationType === '2'
  if (
    !id ||
    !userId ||
    userId.startsWith('$:') ||
    !conversation ||
    (!group && p.conversationType !== '1') ||
    p.chatbotCorpId !== corpId ||
    p.senderCorpId !== corpId ||
    p.robotCode !== robotCode ||
    (p.senderUserId !== undefined && p.senderUserId !== userId) ||
    p.isExternal === true ||
    p.isExternalGroup === true
  )
    return null
  if (
    group &&
    p.isInAtList !== true &&
    !(bot && Array.isArray(p.atUsers) && p.atUsers.some((user) => object(user).dingtalkId === bot))
  )
    return null
  const rich = parseContent(p, group)
  const quoted = object(
    p.repliedMsg ?? object(p.text).repliedMsg ?? object(p.content).repliedMsg ?? p.repliedMessage,
  )
  const related = identifier(
    p.originalMsgId ?? p.repliedMsgId ?? p.parentId ?? quoted.msgId ?? quoted.messageId,
  )
  const quote = parseContent(quoted, false)
  const url = string(p.sessionWebhook, 8192)
  const expires = Number(p.sessionWebhookExpiredTime)
  return {
    ...rich,
    id,
    corpId,
    userId,
    staffId: userId,
    ...(unionId ? { unionId } : {}),
    group,
    conversation,
    ...(related || quote.text || quote.attachments.length
      ? { quote: { ...quote, ...(related ? { id: related } : {}) } }
      : {}),
    ...(group && url && Number.isSafeInteger(expires) ? { webhook: { url, expires } } : {}),
  }
}
