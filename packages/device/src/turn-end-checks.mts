import type {
  SessionChatRoutingCheck,
  SessionRemindCheck,
} from '../../protocol/src/session-tree.mjs'

export interface TurnEndContext {
  threadId: string
  harness: string
  turnId: string
  userDriven: boolean
  wrapped: boolean
  status: unknown
  error: unknown
  stopped: boolean
}

type Finding = { key: string; check: SessionRemindCheck }
type CheckName = SessionRemindCheck['name']

interface TurnEndCheck {
  name: CheckName
  collect(context: TurnEndContext): Finding[]
  sent?(threadId: string, findings: Finding[]): void
}

export interface PendingTurnEndChecks {
  origin: TurnEndContext
  findings: Finding[]
}

export class TurnEndChecks {
  private readonly registered = new Map<CheckName, TurnEndCheck>()
  private readonly pending = new Map<string, PendingTurnEndChecks>()

  register(check: TurnEndCheck): void {
    this.registered.set(check.name, check)
  }

  note(context: TurnEndContext): void {
    const { threadId } = context
    if (context.stopped || context.status !== 'completed' || context.error) {
      this.discard(threadId)
      return
    }
    if (context.userDriven) this.discard(threadId)
    const findings = [...this.registered.values()].flatMap((check) => check.collect(context))
    if (findings.length) this.pending.set(threadId, { origin: context, findings })
  }

  peek(threadId: string): PendingTurnEndChecks | undefined {
    return this.pending.get(threadId)
  }

  discard(threadId: string, name?: CheckName): void {
    if (!name) {
      this.pending.delete(threadId)
      return
    }
    const pending = this.pending.get(threadId)
    if (!pending) return
    const findings = pending.findings.filter((finding) => finding.check.name !== name)
    if (findings.length === pending.findings.length) return
    if (findings.length) this.pending.set(threadId, { origin: pending.origin, findings })
    else this.pending.delete(threadId)
  }

  /** 只重核待发的条目，格式化前排除排队期间已处理的消息。 */
  current(pending: PendingTurnEndChecks): Finding[] {
    const { threadId } = pending.origin
    if (this.peek(threadId) !== pending) return []
    const current = [...new Set(pending.findings.map(({ check }) => check.name))].flatMap(
      (name) => this.registered.get(name)?.collect(pending.origin) ?? [],
    )
    const keys = new Set(current.map(({ key }) => key))
    const findings = pending.findings.filter(({ key }) => keys.has(key))
    if (!findings.length) this.discard(threadId)
    return findings
  }

  matches(pending: PendingTurnEndChecks, findings: Finding[], name?: CheckName): boolean {
    const current = this.current(pending).filter(({ check }) => !name || check.name === name)
    return (
      current.length === findings.length && current.every(({ key }, i) => key === findings[i]?.key)
    )
  }

  sent(pending: PendingTurnEndChecks, findings: Finding[]): void {
    const { threadId } = pending.origin
    if (this.peek(threadId) === pending) {
      const keys = new Set(findings.map(({ key }) => key))
      const remaining = pending.findings.filter(({ key }) => !keys.has(key))
      if (remaining.length)
        this.pending.set(threadId, { origin: pending.origin, findings: remaining })
      else this.discard(threadId)
    }
    for (const { name, sent } of this.registered.values())
      if (sent) {
        const batch = findings.filter((finding) => finding.check.name === name)
        if (batch.length) sent(threadId, batch)
      }
  }

  clear(): void {
    this.pending.clear()
  }
}

export function remindChecks(findings: Finding[]): SessionRemindCheck[] {
  const checks: SessionRemindCheck[] = []
  if (findings.some(({ check }) => check.name === 'wrapUp')) checks.push({ name: 'wrapUp' })
  const messages = findings.flatMap(({ check }) =>
    check.name === 'chatRouting' ? check.messages : [],
  )
  if (messages.length) checks.push({ name: 'chatRouting', messages })
  return checks
}

export type UnroutedMessage = SessionChatRoutingCheck['messages'][number]
