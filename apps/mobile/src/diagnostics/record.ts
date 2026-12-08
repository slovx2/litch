// 错误对象可能含正文、URL 或服务器回包。只保留已知错误句式、编译产物坐标和受控标识。
const names = new Set([
  'Error',
  'TypeError',
  'ReferenceError',
  'RangeError',
  'SyntaxError',
  'Invariant Violation',
  'AggregateError',
])
const routes = new Set([
  'App',
  'Devices',
  'DeviceDetail',
  'Managers',
  'ManagerConsole',
  'ManagerIssue',
  'Settings',
  'Diagnostics',
  'Sessions',
  'Detail',
  'Other',
])
const tabs = new Set([
  'chat',
  'console',
  'overview',
  'issues',
  'ordinary',
  'decision',
  'suggestion',
  'request',
  'report',
  'lines',
  'github',
  'feishu',
  'reviews',
])
const failures = new Set([
  'board-detail',
  'issue-list',
  'issue-read',
  'issue-update',
  'issue-comment',
  'request-action',
])
const componentNames = new Set([
  'App',
  'Navigator',
  'Workbench',
  'ManagerConsoleScreen',
  'ManagerIssueScreen',
  'SafeManagerConsole',
  'SafeManagerIssue',
  'IssueDetailScreen',
  'IssueSheet',
  'IssueSheetDrawer',
  'IssueV2Sheet',
  'IssueConsole',
  'Issue',
  'IssueThread',
  'IssueList',
  'CardActionArea',
  'FixedCardActions',
  'DiscussionDrawer',
  'Markdown',
  'EnrichedMarkdownText',
  'HtmlMarkdown',
  'HtmlTable',
  'CardActions',
  'ManagerOverview',
  'PagedBoard',
  'View',
  'Text',
  'ScrollView',
  'RCTView',
  'RCTText',
])
const properties = new Set([
  'map',
  'trim',
  'find',
  'filter',
  'slice',
  'length',
  'comments',
  'messages',
  'discussion',
  'status',
  'body',
  'description',
  'links',
  'basis',
  'title',
  'revision',
  'createdAt',
  'updatedAt',
  'response',
  'target',
  'kind',
])
const fixedMessages = [
  'Objects are not valid as a React child',
  'Text strings must be rendered within a <Text> component',
  'Maximum update depth exceeded',
  'Rendered more hooks than during the previous render',
  'Rendered fewer hooks than expected',
  'Invalid hook call',
  'Invalid time value',
  'Invalid Date',
  'Out of memory',
  'Maximum call stack size exceeded',
]
const idPattern = /^[RDX]-[1-9]\d{0,8}$/
const limit = 30

export interface DiagnosticEnvironment {
  platform: string
  version: string
  build: string
  model: string
  os: string
}
export interface DiagnosticCrumb {
  type: 'navigation' | 'manager-tab' | 'manager-open' | 'request-failed'
  value: string
  id?: string
  at: number
}
export interface DiagnosticRecord {
  id: string
  at: number
  kind: 'fatal' | 'render'
  page: string
  environment: DiagnosticEnvironment
  name: string
  message: string
  stack: string
  componentStack?: string
  breadcrumbs: DiagnosticCrumb[]
}
interface History {
  records: DiagnosticRecord[]
  pending: string | null
}
export interface DiagnosticStorage {
  read(): string
  metadata(): DiagnosticEnvironment
  write(json: string, fatalSummary: string | null): void
}

type FatalHandler = (error: unknown, fatal?: boolean) => void
export interface GlobalErrorHandler {
  getGlobalHandler(): FatalHandler
  setGlobalHandler(handler: FatalHandler): void
}

export function chainGlobalErrorHandler(
  errors: GlobalErrorHandler,
  record: (error: unknown) => DiagnosticRecord | null,
) {
  const previous = errors.getGlobalHandler()
  errors.setGlobalHandler((error, fatal) => {
    let forwarded = error
    try {
      if (fatal) {
        // RN 还会把传入的 Error 写进原生异常日志；同一边界也不把原始消息传给它。
        const safe = new Error('Error details omitted')
        safe.stack = ''
        forwarded = safe
        const result = record(error)
        if (result) {
          safe.name = result.name
          safe.message = result.message
          safe.stack = result.stack.split('\n').slice(0, 6).join('\n')
        }
      }
    } finally {
      previous(forwarded, fatal)
    }
  })
}

const safeString = (v: unknown) => (typeof v === 'string' ? v : '')
function safeMessage(raw: string): string {
  const known = fixedMessages.find((prefix) => raw.startsWith(prefix))
  if (known) return known
  const reactCode = /^Minified React error #([1-9]\d{0,3})[;.]?/.exec(raw)
  if (reactCode) return `Minified React error #${reactCode[1]}`
  const missing =
    /^(Cannot read (?:properties|property) (?:of )?)(?:(['"])([a-zA-Z]\w*)\2 of (undefined|null)|(undefined|null)(?: \(reading ['"]([a-zA-Z]\w*)['"]\))?)/.exec(
      raw,
    )
  if (missing) {
    const property = missing[3] ?? missing[6] ?? ''
    return `Cannot read property '${properties.has(property) ? property : '<field>'}' of ${missing[4] ?? missing[5]}`
  }
  if (/\bis not a function\b/.test(raw)) return 'Value is not a function'
  if (/\bis not an object\b/.test(raw)) return 'Value is not an object'
  if (/^Property ['"][a-zA-Z_$]\w*['"] doesn't exist/.test(raw)) return 'Property does not exist'
  if (/^Unexpected (?:token|end of (?:input|JSON input))\b/.test(raw)) return 'Unexpected input'
  return 'Error details omitted'
}

function safeStack(raw: string, components: boolean): string {
  return raw
    .slice(0, 48_000)
    .split('\n')
    .flatMap((line) => {
      // Hermes 偏移用于符号化；文件名前的任意路径、函数参数和查询串绝不进记录。
      const loc =
        /\b(main\.jsbundle|index(?:\.android|\.ios)?\.bundle):([1-9]\d{0,8}):([0-9]\d{0,9})(?=[)\s?#]|$)/.exec(
          line,
        )
      const name = components ? /^\s*(?:at|in) ([A-Za-z][\w]*)\b/.exec(line)?.[1] : undefined
      if (components)
        return name ? [`    at ${componentNames.has(name) ? name : '<component>'}`] : []
      return loc ? [`    at <anonymous> (address at ${loc[1]}:${loc[2]}:${loc[3]})`] : []
    })
    .slice(0, components ? 18 : 24)
    .join('\n')
}

export function createDiagnostics(storage: DiagnosticStorage, now = Date.now) {
  let page = 'App'
  let seq = 0
  let writing = false
  const breadcrumbs: DiagnosticCrumb[] = []
  function history(): History {
    try {
      const data = JSON.parse(storage.read() || '{}') as Partial<History>
      return {
        records: Array.isArray(data.records) ? data.records : [],
        pending: data.pending ?? null,
      }
    } catch {
      return { records: [], pending: null }
    }
  }
  function mark(type: DiagnosticCrumb['type'], value: string, id?: string) {
    if (type === 'navigation') {
      page = routes.has(value) ? value : 'Other'
      value = page
    } else if (
      (type === 'manager-tab' && !tabs.has(value)) ||
      (type === 'request-failed' && !failures.has(value)) ||
      (type === 'manager-open' && !idPattern.test(value))
    )
      return
    const previous = breadcrumbs.at(-1)
    if (previous?.type === type && previous.value === value && previous.id === id) return
    breadcrumbs.push({ type, value, ...(id && idPattern.test(id) ? { id } : {}), at: now() })
    if (breadcrumbs.length > limit) breadcrumbs.shift()
  }
  function capture(error: unknown, kind: DiagnosticRecord['kind'], componentStack?: string) {
    // 错误对象上的 getter 和存储错误都不能打断 RN 原有的错误处理器。
    if (writing) return null
    writing = true
    try {
      const value = error as {
        name?: unknown
        message?: unknown
        stack?: unknown
        componentStack?: unknown
      } | null
      const name = safeString(value?.name)
      const components = safeStack(componentStack ?? safeString(value?.componentStack), true)
      const at = now()
      const record: DiagnosticRecord = {
        id: `${at}-${++seq}`,
        at,
        kind,
        page,
        environment: storage.metadata(),
        name: names.has(name) ? name : 'Error',
        message: safeMessage(safeString(value?.message)),
        stack: safeStack(safeString(value?.stack), false),
        ...(components ? { componentStack: components } : {}),
        breadcrumbs: [...breadcrumbs],
      }
      const data = history()
      const fatal = kind === 'fatal'
      const summary = [`${record.name}: ${record.message}`, ...record.stack.split('\n').slice(0, 6)]
        .filter(Boolean)
        .join('\n')
        .slice(0, 720)
      const records = [record, ...data.records].slice(0, 8)
      const pending = fatal
        ? record.id
        : records.some((entry) => entry.id === data.pending)
          ? data.pending
          : null
      storage.write(JSON.stringify({ records, pending }), fatal ? summary : null)
      return record
    } catch {
      return null
    } finally {
      writing = false
    }
  }
  return {
    mark,
    capture,
    records: () => history().records,
    pending() {
      const data = history()
      return data.records.find((record) => record.id === data.pending) ?? null
    },
    acknowledge(id: string) {
      const data = history()
      if (data.pending !== id) return
      try {
        storage.write(JSON.stringify({ ...data, pending: null }), null)
      } catch {
        /* 保留标记，下次可重试。 */
      }
    },
  }
}
