// issues/query：只查 issue_state。键集合游标带查询指纹和第一页的 now，同一次翻页闲置判定不跳动。
// 状态筛选翻译成 base 与 last_activity 的条件：soft 行按 now 判进行中（recent）或卡住（idle）。
import {
  ISSUE_IDLE_SECONDS,
  isManagerIssueNumber,
  isManagerIssueOrigin,
  MANAGER_ISSUE_IDS_MAX,
  MANAGER_ISSUE_ORIGINS,
  MANAGER_ISSUE_SEARCH_MAX,
  MANAGER_ISSUE_SEARCH_MIN,
  type ManagerIssueListParams,
  type ManagerIssueListResult,
  type ManagerIssueNumber,
  type ManagerIssueOpenState,
  type ManagerIssueOrigin,
} from '../../protocol/src/manager-issue-v2.mjs'
import { MANAGER_PAGE_SIZE } from '../../protocol/src/manager-paging.mjs'
import type { ManagerIssueIndex } from './manager-issue-index.mjs'
import { managerNow } from './manager-store.mjs'
import { fields, invalid, keys } from './manager-validate.mjs'

const EFFECTIVE_RANK =
  "CASE WHEN base='soft' THEN (CASE WHEN last_activity>=:cutoff THEN 2 ELSE 1 END) ELSE rank END"
const EFFECTIVE_SINCE = "CASE WHEN base='soft' THEN last_activity ELSE since END"

interface Cursor {
  scope: string
  now: number
  key: number[]
}
type Bind = Record<string, string | number>
/** 只传语句里出现的命名参数（node:sqlite 默认拒绝多余的）。 */
const used = (sql: string, bind: Bind): Bind =>
  Object.fromEntries(Object.entries(bind).filter(([key]) => new RegExp(`:${key}\\b`).test(sql)))

export interface IssueQueryHooks {
  /** 不属于任何 issue 分组的对象数与其中需要你处理的数（counts.none、counts.noneNeeds） */
  none(managerId: string): { total: number; needs: number }
  /** 全经理需要你的对象数（按对象去重） */
  needsYou(managerId: string): number
}

function validate(given: unknown, chat: boolean): ManagerIssueListParams {
  const p = fields(given)
  keys(p, [
    'managerId',
    'scope',
    'audience',
    'states',
    'needs',
    'sources',
    'origins',
    'relatedTo',
    'untriaged',
    'text',
    'ids',
    'order',
    'cursor',
    'limit',
  ])
  if (chat && p.audience !== undefined && !['mine', 'external'].includes(String(p.audience)))
    invalid('Invalid audience.', 'audience')
  if (!['open', 'ended', 'none'].includes(String(p.scope)))
    invalid('scope must be open, ended or none.')
  if (!['attention', 'updated', 'newest'].includes(String(p.order ?? 'attention')))
    invalid('order must be attention, updated or newest.')
  const list = (value: unknown, allowed: readonly string[], field: string) => {
    if (value === undefined) return
    if (
      !Array.isArray(value) ||
      !value.every((one) => typeof one === 'string' && allowed.includes(one))
    )
      invalid(`Invalid ${field}.`, field)
  }
  list(p.states, ['waiting', 'stuck', 'active'], 'states')
  list(p.sources, ['github', 'feishu', 'none'], 'sources')
  list(p.origins, MANAGER_ISSUE_ORIGINS, 'origins')
  if (p.needs !== undefined && !['any', 'owned', 'relatedOnly'].includes(String(p.needs)))
    invalid('Invalid needs.', 'needs')
  if (p.relatedTo !== undefined && !isManagerIssueNumber(p.relatedTo))
    invalid('relatedTo must be an X-n.', 'relatedTo')
  if (p.untriaged !== undefined && p.untriaged !== true) invalid('untriaged can only be true.')
  if (p.text !== undefined) {
    const length = typeof p.text === 'string' ? Array.from(p.text.trim()).length : -1
    if (length < MANAGER_ISSUE_SEARCH_MIN || length > MANAGER_ISSUE_SEARCH_MAX)
      invalid(
        `text must be ${MANAGER_ISSUE_SEARCH_MIN}–${MANAGER_ISSUE_SEARCH_MAX} characters.`,
        'text',
      )
  }
  if (
    p.ids !== undefined &&
    (!Array.isArray(p.ids) ||
      p.ids.length > MANAGER_ISSUE_IDS_MAX ||
      !p.ids.every(isManagerIssueNumber))
  )
    invalid(`ids must be a list of at most ${MANAGER_ISSUE_IDS_MAX} X-n.`, 'ids')
  const limit = p.limit ?? MANAGER_PAGE_SIZE
  if (!Number.isInteger(limit) || Number(limit) < 1 || Number(limit) > 100)
    invalid('Page limit must be between 1 and 100.')
  const { audience, origins: rawOrigins, ...rest } = p
  // 来源多选去重并按五类顺序排列；空选或全选五类均视为不限，省略不进筛选和游标指纹。
  const normalizedOrigins = Array.isArray(rawOrigins)
    ? MANAGER_ISSUE_ORIGINS.filter((origin) => rawOrigins.includes(origin))
    : []
  const origins =
    normalizedOrigins.length > 0 && normalizedOrigins.length < MANAGER_ISSUE_ORIGINS.length
      ? normalizedOrigins
      : undefined
  return {
    ...(rest as unknown as ManagerIssueListParams),
    ...(origins ? { origins } : {}),
    ...(chat &&
    p.scope === 'open' &&
    !p.text &&
    !p.relatedTo &&
    !(p.sources as unknown[] | undefined)?.length &&
    !origins &&
    audience
      ? { audience: audience as 'mine' | 'external' }
      : {}),
    order: (p.order ?? 'attention') as ManagerIssueListParams['order'],
    limit: Number(limit),
  }
}

const encode = (cursor: Cursor) => Buffer.from(JSON.stringify(cursor)).toString('base64url')
function decode(value: string | undefined, scope: string): Cursor | null {
  if (value === undefined) return null
  try {
    const cursor = fields(JSON.parse(Buffer.from(value, 'base64url').toString()))
    if (
      value.length > 2048 ||
      cursor.scope !== scope ||
      !Number.isSafeInteger(cursor.now) ||
      !Array.isArray(cursor.key) ||
      !cursor.key.every((one) => Number.isSafeInteger(one))
    )
      throw new Error('mismatch')
    return cursor as unknown as Cursor
  } catch {
    return invalid('The page cursor does not match this query. Reload this list.')
  }
}

/** 除 states、origins 外的筛选（byOrigin 计数也用它）。 */
function baseFilters(
  index: ManagerIssueIndex,
  params: ManagerIssueListParams,
  bind: Bind,
): string[] {
  const where: string[] = []
  if (params.needs === 'any') where.push('needs_owned+needs_related>0')
  else if (params.needs === 'owned') where.push('needs_owned>0')
  else if (params.needs === 'relatedOnly') where.push('needs_owned=0 AND needs_related>0')
  if (params.sources?.length) {
    const parts = params.sources.map((source) =>
      source === 'none' ? "sources=''" : `instr(sources,'${source}')>0`,
    )
    where.push(`(${parts.join(' OR ')})`)
  }
  if (params.relatedTo) {
    bind.related = JSON.stringify(
      index.owner.issueMembers.relatedIssues(params.managerId, params.relatedTo),
    )
    where.push('issue_id IN (SELECT value FROM json_each(:related))')
  }
  if (params.untriaged) where.push('untriaged=1')
  if (params.text) {
    bind.text = `%${params.text
      .trim()
      .toLowerCase()
      .replace(/[\\%_]/g, (c) => `\\${c}`)}%`
    where.push("search_text LIKE :text ESCAPE '\\'")
  }
  return where
}

function originFilter(params: ManagerIssueListParams, bind: Bind): string[] {
  if (!params.origins?.length) return []
  bind.origins = JSON.stringify(params.origins)
  return ['origin IN (SELECT value FROM json_each(:origins))']
}

const stateCondition = (state: ManagerIssueOpenState) =>
  state === 'waiting'
    ? "base='waiting'"
    : state === 'stuck'
      ? "(base='stuck' OR (base='soft' AND last_activity<:cutoff))"
      : "(base='active' OR (base='soft' AND last_activity>=:cutoff))"

const EXTERNAL = "user_involved=0 AND sources<>'' AND base NOT IN ('waiting','ended')"
export function issueQuery(
  index: ManagerIssueIndex,
  given: unknown,
  hooks: IssueQueryHooks,
  chat = false,
): ManagerIssueListResult {
  const params = validate(given, chat)
  const { managerId } = params
  const db = index.owner.store.db
  const { cursor: _cursor, limit: _limit, ...fingerprint } = params
  const scope = JSON.stringify(fingerprint)
  const cursor = decode(params.cursor, scope)
  const now = cursor?.now ?? managerNow()
  const cutoff = now - ISSUE_IDLE_SECONDS
  const limit = params.limit ?? MANAGER_PAGE_SIZE
  const bind: Bind = { manager: managerId, cutoff }
  const nonOrigin = baseFilters(index, params, bind)
  const common = [...nonOrigin, ...originFilter(params, bind)]
  const count = (sql: string) => Number(db.prepare(sql).get(used(sql, bind))?.n ?? 0)
  const counted = (extra: string) =>
    count(
      `SELECT count(*) AS n FROM issue_state WHERE manager_id=:manager AND ${[extra, ...common].join(' AND ')}`,
    )
  const byOriginSql = `SELECT origin, count(*) AS n FROM issue_state
    WHERE manager_id=:manager AND ${["base<>'ended'", ...nonOrigin].join(' AND ')} GROUP BY origin`
  const byOrigin: Record<ManagerIssueOrigin, number> = {
    feishu: 0,
    github: 0,
    user: 0,
    manager: 0,
    other: 0,
  }
  for (const row of db.prepare(byOriginSql).all(used(byOriginSql, bind))) {
    const key = isManagerIssueOrigin(row.origin) ? row.origin : 'other'
    byOrigin[key] += Number(row.n ?? 0)
  }
  const audience =
    params.audience === 'external'
      ? EXTERNAL
      : params.audience === 'mine'
        ? `NOT (${EXTERNAL})`
        : null
  const countState = (state: ManagerIssueOpenState) =>
    counted(audience ? `${stateCondition(state)} AND (${audience})` : stateCondition(state))
  const none = hooks.none(managerId)
  const counts = {
    waiting: countState('waiting'),
    stuck: countState('stuck'),
    active: countState('active'),
    ...(chat ? { external: counted(EXTERNAL) } : {}),
    ended: counted("base='ended'"),
    none: none.total,
    noneNeeds: none.needs,
    untriaged: counted("base<>'ended' AND untriaged=1"),
    needsYou: hooks.needsYou(managerId),
    byOrigin,
  }
  // 按编号批量取：存在的按给出的顺序返回，不分页
  if (params.ids) {
    const entries = index.heads(managerId, [...new Set(params.ids)], now)
    const order = new Map(params.ids.map((id, i) => [id, i]))
    entries.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    return { entries, total: entries.length, nextCursor: null, counts, now }
  }
  if (params.scope === 'none')
    return { entries: [], total: counts.none, nextCursor: null, counts, now }
  const where = [...common, ...(audience ? [audience] : [])]
  let order: string
  let keyColumns: string[]
  // 每个键列的方向：true 升序
  let ascending: boolean[]
  if (params.scope === 'ended') {
    where.unshift("base='ended'")
    order = 'ended_at DESC, num ASC'
    keyColumns = ['ended_at', 'num']
    ascending = [false, true]
  } else {
    const states = params.states?.length ? params.states : (['waiting', 'stuck', 'active'] as const)
    where.unshift(`(${states.map(stateCondition).join(' OR ')})`)
    if (params.order === 'updated') {
      keyColumns = ['last_activity', 'num']
      ascending = [false, false]
    } else if (params.order === 'newest') {
      keyColumns = ['created_at', 'num']
      ascending = [false, false]
    } else {
      keyColumns = [EFFECTIVE_RANK, EFFECTIVE_SINCE, 'num']
      ascending = [true, false, true]
    }
    order = keyColumns.map((column, i) => `${column} ${ascending[i] ? 'ASC' : 'DESC'}`).join(', ')
  }
  const total = count(
    `SELECT count(*) AS n FROM issue_state WHERE manager_id=:manager AND ${where.join(' AND ')}`,
  )
  if (cursor) {
    if (cursor.key.length !== keyColumns.length) invalid('Invalid page cursor. Reload this list.')
    // (a,b,c) 在游标之后：逐列展开成字典序比较
    const parts: string[] = []
    keyColumns.forEach((column, i) => {
      const equal = keyColumns.slice(0, i).map((prior, j) => `(${prior})=:k${j}`)
      parts.push([...equal, `(${column})${ascending[i] ? '>' : '<'}:k${i}`].join(' AND '))
      bind[`k${i}`] = cursor.key[i] as number
    })
    where.push(`(${parts.map((part) => `(${part})`).join(' OR ')})`)
  }
  bind.limit = limit + 1
  const sql = `SELECT issue_id, ${keyColumns.map((column, i) => `${column} AS k${i}`).join(', ')}
       FROM issue_state WHERE manager_id=:manager AND ${where.join(' AND ')} ORDER BY ${order} LIMIT :limit`
  const rows = db.prepare(sql).all(used(sql, bind))
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    entries: index.heads(
      managerId,
      page.map((row) => String(row.issue_id) as ManagerIssueNumber),
      now,
    ),
    total,
    nextCursor:
      rows.length > limit && last
        ? encode({ scope, now, key: keyColumns.map((_, i) => Number(last[`k${i}`])) })
        : null,
    counts,
    now,
  }
}
