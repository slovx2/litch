// issue 与待办的经理工具。issue/newIssue/noIssue 的互斥、编号归属和状态流转由设备校验，
// schema 顶层保持普通对象（不用 anyOf），避免 Claude 丢弃工具。
import type { ClientToolNamespaceSpec } from './client-tools.mjs'
import {
  ISSUE_NUMBER,
  ISSUE_ORIGIN,
  ISSUE_OWNER_INPUTS,
  RELATION_INPUTS,
  SUMMARY,
} from './client-tools-manager-posts.mjs'

const string = { type: 'string' }
const markdown = { ...string, description: 'Markdown.' }
const id = { ...string, description: 'Issue id in this manager: X-n, D-n, R-n, P-n or S-proposal.' }
const revision = { type: 'integer', minimum: 1 }
const object = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
const issueNumber = (description: string) => ({
  ...ISSUE_NUMBER,
  description: `${description} Format X-n, such as X-12.`,
})
const LINKS = {
  type: 'array',
  items: object(
    {
      kind: { enum: ['file', 'branch', 'commit', 'thread', 'url'] },
      target: string,
      label: { type: ['string', 'null'] },
    },
    ['kind', 'target', 'label'],
  ),
}
const WAIT = object(
  {
    on: { type: 'string', enum: ['github', 'feishu', 'other'] },
    what: {
      ...string,
      description: 'Who or what you are waiting for, and the unblocking condition.',
    },
    checkAt: { type: 'integer', description: 'When you will check again (Unix seconds).' },
  },
  ['on', 'what', 'checkAt'],
)

/** 待办的定位：todo_add 的说明与创建回执共用，避免把要用户处理的事藏进经理的内部清单。 */
export const MANAGER_TODO_NOTE =
  'A todo is your internal step inside an issue; the user can read it but does not act on it. Use a decision or For you request for anything the user must answer or do.'

const TODO_OWNER = {
  anyOf: [
    object({ kind: { type: 'string', const: 'manager' } }, ['kind']),
    object({ kind: { type: 'string', const: 'line' }, threadId: string }, ['kind', 'threadId']),
  ],
}

export const MANAGER_ISSUE_TOOLS: ClientToolNamespaceSpec['tools'] = [
  {
    type: 'function',
    name: 'issue_create',
    description:
      'Create an issue (X-n) for one thing the user cares about. Check summary for an existing issue first. Pass origin: "user" when creating an issue on the user’s behalf (defaults to manager). Optionally give a one-line summary, related issues and an external wait. Returns the issue; then create its decisions, requests, reports and todos with issue.',
    inputSchema: object(
      {
        title: string,
        body: markdown,
        origin: ISSUE_ORIGIN,
        summary: SUMMARY,
        relatedIssues: ISSUE_OWNER_INPUTS.relatedIssues,
        wait: WAIT,
        idempotencyKey: string,
        ...RELATION_INPUTS,
      },
      ['title'],
    ),
  },
  {
    type: 'function',
    name: 'issue_get',
    description:
      'Read an issue: derived state and why, summary (stale or not, and the events since), items needing the user, reports, todos, lines, related issues, the latest 20 timeline events, external bindings and comments. Also reads D/R/P/S by id. Temporary question sessions can only read their current issue.',
    inputSchema: object({ id }, ['id']),
  },
  {
    type: 'function',
    name: 'issue_comment',
    description:
      'Append a manager comment after reading issue_get; to edit your own comment, include commentId and commentRevision. Comments do not answer decisions or deliver user requests. Reuse idempotencyKey when retrying.',
    inputSchema: object(
      {
        id,
        revision,
        body: string,
        why: string,
        idempotencyKey: string,
        replyTo: string,
        commentId: string,
        commentRevision: revision,
      },
      ['id', 'revision', 'body', 'why'],
    ),
  },
  {
    type: 'function',
    name: 'issue_update',
    description:
      'Update an issue with the current revision and a reason: title, body, origin, the one-line summary, an external wait (null clears it), or ackFailure to record that a failed line of this issue was handled. State is derived by Litch; end issues with issue_close.',
    inputSchema: object(
      {
        id,
        revision,
        why: string,
        patch: object(
          {
            title: string,
            body: markdown,
            origin: ISSUE_ORIGIN,
            summary: SUMMARY,
            wait: {
              ...WAIT,
              type: ['object', 'null'],
              description:
                'Only for an external wait Litch cannot observe; never to shelve an issue. null clears it.',
            },
            ackFailure: { ...string, description: 'threadId of a failed line you have handled.' },
          },
          [],
        ),
      },
      ['id', 'revision', 'patch', 'why'],
    ),
  },
  {
    type: 'function',
    name: 'issue_close',
    description:
      'End an issue as done or dropped with a reason. Rejected while items it owns still wait for the user, a line of it is running, or an accepted GitHub request lacks a result reply (pass noReply with a real reason to skip that). Its open todos are dropped.',
    inputSchema: object(
      {
        id: issueNumber('The issue to end.'),
        outcome: { type: 'string', enum: ['done', 'dropped'] },
        reason: markdown,
        noReply: {
          ...string,
          description: 'Why the accepted GitHub request gets no result reply.',
        },
      },
      ['id', 'outcome', 'reason'],
    ),
  },
  {
    type: 'function',
    name: 'issue_reopen',
    description: 'Reopen an ended issue with a reason. Todos dropped when it ended stay dropped.',
    inputSchema: object({ id: issueNumber('The issue to reopen.'), reason: markdown }, [
      'id',
      'reason',
    ]),
  },
  {
    type: 'function',
    name: 'issue_merge',
    description:
      'Merge a duplicate issue (from) into another (into). Everything it owns, its relations, external bindings and reply obligations move to into; from ends as merged and later writes to it are recorded under into. Cannot be split again.',
    inputSchema: object(
      {
        from: issueNumber('The duplicate.'),
        into: issueNumber('The open issue that remains.'),
        why: markdown,
      },
      ['from', 'into', 'why'],
    ),
  },
  {
    type: 'function',
    name: 'issue_move',
    description:
      'Change which issue owns a decision, request, report, suggestion, todo or line. A moved line takes its cards and pending requests along. Use "none" only for a line that serves no user issue.',
    inputSchema: object(
      {
        object: {
          ...string,
          description: 'D-n, R-n, P-n, S-<proposal id>, I-n, or thread:<threadId>.',
        },
        to: { ...string, description: 'An open X-n, or "none" for a line.' },
        why: markdown,
      },
      ['object', 'to', 'why'],
    ),
  },
  {
    type: 'function',
    name: 'issue_relate',
    description:
      'Add or remove related issues of a decision, request, report, suggestion, line or another issue, without changing its owner. Todos cannot be related.',
    inputSchema: object(
      {
        object: {
          ...string,
          description: 'D-n, R-n, P-n, S-<proposal id>, thread:<threadId>, or X-n.',
        },
        add: { type: 'array', items: ISSUE_NUMBER },
        remove: { type: 'array', items: ISSUE_NUMBER },
        why: markdown,
      },
      ['object', 'why'],
    ),
  },
  {
    type: 'function',
    name: 'todo_add',
    description: `${MANAGER_TODO_NOTE} Pass issue or newIssue. Returns the todo (I-n).`,
    inputSchema: object(
      {
        issue: ISSUE_OWNER_INPUTS.issue,
        newIssue: ISSUE_OWNER_INPUTS.newIssue,
        title: { ...string, description: 'One plain-text line, at most 120 characters.' },
        owner: { ...TODO_OWNER, description: 'Default manager.' },
        links: LINKS,
      },
      ['title'],
    ),
  },
  {
    type: 'function',
    name: 'todo_update',
    description:
      'Edit, finish (state done) or drop (state dropped, reason required) a todo with its current revision. Arrays replace whole arrays. Move it to another issue with issue_move.',
    inputSchema: object(
      {
        id: { ...string, description: 'I-n.' },
        revision,
        patch: object(
          {
            title: string,
            owner: TODO_OWNER,
            links: LINKS,
            state: { type: 'string', enum: ['open', 'done', 'dropped'] },
          },
          [],
        ),
        reason: markdown,
      },
      ['id', 'revision', 'patch'],
    ),
  },
]
