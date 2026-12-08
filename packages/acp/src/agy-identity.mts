import { createHash } from 'node:crypto'

// 只收 ACP 显式给出的 Google 身份字段。绝不从令牌、日志或会话文本提取。
export function agyIdentity(response: any): Partial<Record<'subject' | 'id' | 'email', string>> {
  const account = response?._meta?.antigravity?.account
  const identity: ReturnType<typeof agyIdentity> = {}
  for (const [field, value] of [
    ['subject', account?.subject ?? account?.sub],
    ['id', account?.id],
    ['email', account?.email],
  ] as const) {
    if (typeof value !== 'string' || !value.trim() || value.length > 320) continue
    const normalized = field === 'email' ? value.trim().toLowerCase() : value.trim()
    identity[field] = createHash('sha256').update(`agy:${field}:${normalized}`).digest('hex')
  }
  return identity
}
