import { createHash } from 'node:crypto'

// 规则版本只取决于内容，忽略对象字段顺序，保留工具和目录顺序。
export function rulesFingerprint(tools: unknown): string {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([key, entry]) => [key, canonical(entry)]),
          )
        : value
  return createHash('sha256')
    .update(JSON.stringify(canonical(tools)))
    .digest('hex')
}

export function composeRules(parts: readonly string[]): string {
  return parts.filter(Boolean).join('\n\n')
}

export function rulesChanged(
  before: { scope?: string; rules?: string },
  after: { scope?: string; rules?: string },
): boolean {
  return before.scope !== after.scope || before.rules !== after.rules
}

export function rulesResume(threadId: string, dynamicTools?: unknown[]) {
  return { threadId, excludeTurns: true, ...(dynamicTools ? { dynamicTools } : {}) }
}
