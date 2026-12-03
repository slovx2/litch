// 外部事件只保存经设备核验的身份和定位，不复制正文。
import type {
  ManagerIssueEventBodies,
  ManagerIssueNumber,
} from '../../../protocol/src/manager-issue-v2.mjs'
import { IssueEvents } from '../manager-issue-events.mjs'
import type { IssueBodyV2 } from '../manager-issue-facts.mjs'
import type { ManagerStore } from '../manager-store.mjs'

export const externalIssueBody = (store: ManagerStore, managerId: string, id: string) =>
  store.issue(managerId, id) as IssueBodyV2 | null

export function externalIssueTarget(
  store: ManagerStore,
  managerId: string,
  id: ManagerIssueNumber,
) {
  const seen = new Set<string>()
  while (!seen.has(id)) {
    seen.add(id)
    const body = externalIssueBody(store, managerId, id)
    if (!body?.mergedInto) return id
    id = body.mergedInto
  }
  return id
}

export function recordExternalIssueEvent(
  store: ManagerStore,
  managerId: string,
  issueId: ManagerIssueNumber,
  event: ManagerIssueEventBodies['external'],
  login: string | null,
  at: number,
  clearsWait: boolean,
): void {
  store.atomic(() => {
    const id = externalIssueTarget(store, managerId, issueId)
    const body = externalIssueBody(store, managerId, id)
    if (!body) return
    const events = new IssueEvents(store)
    const clearedWait = clearsWait && body.wait?.on === event.provider
    if (clearedWait) {
      delete body.wait
      body.revision++
      store.saveIssue(managerId, id, body)
      events.append(
        managerId,
        id,
        null,
        'wait',
        { kind: 'device' },
        {
          wait: null,
          cleared: 'external',
        },
        at,
      )
    }
    events.append(
      managerId,
      id,
      null,
      'external',
      {
        kind: 'external',
        provider: event.provider,
        login,
      },
      { ...event, ...(clearedWait ? { clearedWait: true } : {}) },
      at,
    )
    store.onExternalIssueChanged?.(managerId, id)
  })
}

export function githubIssueRef(url: string | undefined, fallback: string): string {
  const parts = url?.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\/([0-9]+)/i)
  return parts ? `${parts[1]}#${parts[2]}` : fallback
}
