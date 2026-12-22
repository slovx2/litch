// 通用帖子工具只增不改；patch 的对象级权限由设备校验。
import type { ClientToolNamespaceSpec } from './client-tools.mjs'

const text = { type: 'string' }
const markdown = { ...text, description: 'Markdown.' }
const id = {
  ...text,
  description: 'D-n decision, R-n For you, P-n report, or S-<proposal id> suggestion.',
}
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
export const RELATION_TARGET = object(
  {
    kind: { enum: ['issue', 'thread', 'file', 'branch', 'commit', 'url'] },
    target: text,
    label: text,
  },
  ['kind', 'target'],
)
/** source/related 的用法：经理命名空间说明里写一次，字段上不重复 */
export const RELATION_NOTE =
  'Ownership: issue/newIssue says which issue (X-n) an object belongs to and relatedIssues which other issues it also matters to. source/related are evidence links: source is what an object derives from (a report, user question or workline); related links worklines or repository evidence. A related X-n there counts as relatedIssues.'
export const RELATION_INPUTS = {
  source: { type: 'array', items: RELATION_TARGET, description: 'Origin links.' },
  related: { type: 'array', items: RELATION_TARGET, description: 'Other related links.' },
}
/** issue 编号。Codex 交给模型时丢掉 pattern，格式只写在说明里，由设备校验并给出改法。 */
export const ISSUE_NUMBER = { type: 'string', description: 'Issue number X-n, such as X-12.' }
export const SUMMARY = {
  type: 'string',
  description: 'One plain-text line, at most 140 characters, no Markdown.',
}
/** issue 来源分类；不替代 source 证据或外部绑定。 */
export const ISSUE_ORIGIN = {
  type: 'string',
  enum: ['feishu', 'github', 'user', 'manager', 'other'],
  description:
    'Issue origin classification: feishu, github, user (user-created or manager creating on the user’s behalf), manager (manager-initiated), or other.',
}
/** 归属参数：决策、请你做、报告、待办、经理提的建议卡都要 issue 或 newIssue 之一（设备校验互斥）。 */
export const ISSUE_OWNER_INPUTS = {
  issue: { ...ISSUE_NUMBER, description: 'The open issue this belongs to (X-n, such as X-12).' },
  newIssue: {
    ...object({ title: text, summary: SUMMARY, origin: ISSUE_ORIGIN }, ['title']),
    description:
      'Create the owning issue in the same call instead of passing issue. Pass origin: "user" when creating on the user’s behalf.',
  },
  relatedIssues: {
    type: 'array',
    items: ISSUE_NUMBER,
    description: 'Other issues this also matters to.',
  },
}
/** 经理派线（start 的 user_asked、hand_off）另可 noIssue。 */
export const LINE_ISSUE_INPUTS = {
  ...ISSUE_OWNER_INPUTS,
  noIssue: {
    type: 'boolean',
    description:
      'true: this line serves no user issue (for example repository housekeeping). Exclusive with issue and newIssue.',
  },
}
export const MANAGER_POST_TOOLS: ClientToolNamespaceSpec['tools'] = [
  {
    type: 'function',
    name: 'report',
    description:
      'Publish a longer update, release summary or limitations as a report under an issue (issue or newIssue), instead of a long chat message. A report spanning several issues belongs to a release or phase issue and relates to the others. Returns P-n and revision.',
    inputSchema: object(
      { title: text, body: markdown, why: markdown, ...ISSUE_OWNER_INPUTS, ...RELATION_INPUTS },
      ['title', 'body', 'why'],
    ),
  },
  {
    type: 'function',
    name: 'relate',
    description:
      'Attach source/related evidence links to an existing issue, decision, request, report or suggestion. Source means this object derives from that target. References must belong to this manager. Use issue_move to change ownership. Markdown supported in why; explain the relationship.',
    inputSchema: object(
      {
        id: { ...text, description: 'X/D/R/P/S id.' },
        ...RELATION_INPUTS,
        why: markdown,
      },
      ['id', 'why'],
    ),
  },
  {
    type: 'function',
    name: 'post_get',
    description:
      'Read a decision, For you request, report or suggestion as a post, with discussion and original-post edit history. Use summary to discover ids.',
    inputSchema: object({ id }, ['id']),
  },
  {
    type: 'function',
    name: 'post_reply',
    description:
      'Respond on a post by updating its original content (patch), appending a reply (text), or both. Supply current revision and why. questionId targets one pending question; omit to resolve all pending manager questions. Markdown supported for body, text, why and option descriptions; use it for lists and emphasis. A question is not authorization. Cannot answer decisions or deliver requests for the user.',
    inputSchema: object(
      {
        id,
        revision: { type: 'integer', minimum: 1 },
        questionId: text,
        text: markdown,
        why: markdown,
        patch: object({
          title: text,
          body: markdown,
          buttonLabel: { type: ['string', 'null'] },
          recommend: { type: ['string', 'null'] },
          options: {
            type: 'array',
            items: object({ id: text, label: text, description: markdown }, [
              'id',
              'label',
              'description',
            ]),
          },
        }),
      },
      ['id', 'revision', 'why'],
    ),
  },
]
