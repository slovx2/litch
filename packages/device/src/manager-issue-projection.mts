// 未声明 litchManagerIssueV2 的连接：去掉第二版字段，change=state/membership 改成 updated。
// 设备给所有连接算同一份数据（第一版字段已按四态映射好），出站时按这条连接的声明投影。
const ISSUE_V2_FIELDS = new Set([
  'state',
  'stateWhy',
  'stateSince',
  'summary',
  'latest',
  'latest',
  'needs',
  'lines',
  'wait',
  'capture',
  'outcome',
  'mergedInto',
  'ended',
  'sources',
  'replyOwed',
  'todos',
])
const MEMBERSHIP = ['issue', 'relatedIssues', 'issueTitle']

function project(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(project)
  if (!value || typeof value !== 'object') return value
  const input = value as Record<string, unknown>
  const issueLike = 'stateGroup' in input && 'kind' in input
  const membership = 'relatedIssues' in input
  const board = 'decisions' in input && 'items' in input
  const read = 'issue' in input && typeof input.issue === 'object' && input.issue !== null
  const notice = 'change' in input && 'issueId' in input
  const result: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(input)) {
    if (issueLike && ISSUE_V2_FIELDS.has(key)) continue
    if (membership && MEMBERSHIP.includes(key)) continue
    if (board && key === 'todos') continue
    if (read && key === 'contents') continue
    if (key === 'issueOverview') continue
    if (notice && key === 'head') continue
    if (notice && key === 'change' && (field === 'state' || field === 'membership')) {
      result.change = 'updated'
      continue
    }
    result[key] = project(field)
  }
  return result
}

export function projectManagerIssueV2Payload<T>(value: T, declared: ReadonlySet<string>): T {
  return declared.has('litchManagerIssueV2') ? value : (project(value) as T)
}
