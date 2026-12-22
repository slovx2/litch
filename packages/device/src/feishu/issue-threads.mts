import type {
  ManagerFeishuThreadBinding,
  ManagerIssueNumber,
} from '../../../protocol/src/manager-issue-v2.mjs'
import { recordExternalIssueEvent } from '../external/issue-events.mjs'
import type { ManagerIssueWrites } from '../manager-issue-writes.mjs'
import type { ManagerStore } from '../manager-store.mjs'
import { invalid } from '../manager-validate.mjs'
import type { StoredMessage } from './messages.mjs'

export const FEISHU_ISSUE_THREADS_MIGRATION = `
CREATE TABLE feishu_issue_threads(
  manager_id TEXT NOT NULL, issue_id TEXT NOT NULL, app_id TEXT NOT NULL,
  chat_id TEXT NOT NULL, thread_key TEXT NOT NULL, url TEXT, at INTEGER NOT NULL, root_id TEXT NOT NULL,
  PRIMARY KEY(app_id, chat_id, thread_key)
);
CREATE INDEX feishu_issue_threads_issue ON feishu_issue_threads(manager_id, issue_id);
CREATE UNIQUE INDEX feishu_issue_threads_root ON feishu_issue_threads(app_id,chat_id,root_id);
CREATE TABLE feishu_issue_events(
  app_id TEXT NOT NULL, message_id TEXT NOT NULL, PRIMARY KEY(app_id, message_id)
);
`

const threadKey = (m: StoredMessage) =>
  (m.chatKind === 'group' ? m.threadId : undefined) ?? m.rootId ?? m.messageId
const rootId = (m: StoredMessage) =>
  m.rootId ?? (m.threadId || !m.parentId ? m.messageId : m.parentId)
const messageUrl = (m: StoredMessage) => {
  const base = 'https://applink.feishu.cn'
  if (m.threadId && m.threadPosition !== undefined) {
    const params = new URLSearchParams({
      openthreadid: m.threadId,
      openchatid: m.chatId,
      open_thread_id: m.threadId,
      open_chat_id: m.chatId,
      thread_position: m.threadPosition,
    })
    return `${base}/client/thread/open?${params}`
  }
  const params = new URLSearchParams({ openChatId: m.chatId })
  if (m.position !== undefined) params.set('position', m.position)
  return `${base}/client/chat/open?${params}`
}

type Binding = ManagerFeishuThreadBinding & { managerId: string; issueId: ManagerIssueNumber }
const decode = (row: Record<string, unknown>): Binding => ({
  managerId: String(row.manager_id),
  issueId: String(row.issue_id) as ManagerIssueNumber,
  appId: String(row.app_id),
  chatId: String(row.chat_id),
  threadKey: String(row.thread_key),
  url: typeof row.url === 'string' ? row.url : null,
  at: Number(row.at),
})

export function feishuIssueThreads(store: ManagerStore, managerId: string, issueId: string) {
  return store.db
    .prepare(
      'SELECT * FROM feishu_issue_threads WHERE manager_id=? AND issue_id=? ORDER BY at,rowid',
    )
    .all(managerId, issueId)
    .map((row) => {
      const { managerId: _managerId, issueId: _issueId, ...binding } = decode(row)
      return binding
    })
}

export class FeishuIssueThreads {
  private readonly store: ManagerStore
  constructor(store: ManagerStore) {
    this.store = store
  }

  private binding(message: StoredMessage): Binding | null {
    const row = this.store.db
      .prepare(`SELECT * FROM feishu_issue_threads WHERE app_id=? AND chat_id=?
        AND (thread_key=? OR root_id=?) ORDER BY thread_key=? DESC LIMIT 1`)
      .get(message.appId, message.chatId, threadKey(message), rootId(message), threadKey(message))
    return row ? decode(row) : null
  }

  issueFor(message: StoredMessage, managerId: string): ManagerIssueNumber | undefined {
    const existing = this.binding(message)
    return existing?.managerId === managerId ? existing.issueId : undefined
  }

  bind(
    managerId: string,
    message: StoredMessage,
    input: Record<string, unknown>,
    at: number,
    writes: ManagerIssueWrites,
  ) {
    return this.store.atomic(() => {
      const existing = this.binding(message)
      if (existing && existing.managerId !== managerId)
        invalid('This Feishu thread is already bound.')
      const plan = writes.plan(managerId, input)
      if (plan.kind === 'none') return invalid('Provide issue or newIssue.')
      if (existing) {
        if (plan.kind === 'issue' && existing.issueId === plan.issue)
          return { issue: existing.issueId, ...(plan.note ? { note: plan.note } : {}) }
        return invalid(`This Feishu thread is already bound to ${existing.issueId}.`)
      }
      const issue =
        plan.kind === 'new'
          ? writes.create(
              managerId,
              {
                title: plan.title,
                ...(plan.summary !== undefined ? { summary: plan.summary } : {}),
                origin: plan.origin ?? 'feishu',
                via: 'external',
              },
              'manager',
            )
          : plan.issue
      this.store.db
        .prepare('INSERT INTO feishu_issue_threads VALUES(?,?,?,?,?,?,?,?)')
        .run(
          managerId,
          issue,
          message.appId,
          message.chatId,
          threadKey(message),
          messageUrl(message),
          at,
          rootId(message),
        )
      this.store.onExternalIssueChanged?.(managerId, issue)
      return { issue, ...(plan.kind === 'issue' && plan.note ? { note: plan.note } : {}) }
    })
  }

  received(message: StoredMessage, managerId: string, login: string): boolean {
    return this.store.atomic(() => {
      const binding = this.binding(message)
      const at = Math.floor(message.createTime / 1000)
      if (!binding || binding.managerId !== managerId || at < binding.at) return false
      const added = this.store.db
        .prepare('INSERT OR IGNORE INTO feishu_issue_events VALUES(?,?)')
        .run(message.appId, message.messageId)
      if (!added.changes) return false
      recordExternalIssueEvent(
        this.store,
        managerId,
        binding.issueId,
        {
          provider: 'feishu',
          type: 'message',
          messageId: message.messageId,
          ref: `${binding.chatId}/${binding.threadKey}`,
          url: messageUrl(message),
        },
        login,
        at,
        true,
      )
      return true
    })
  }
}
