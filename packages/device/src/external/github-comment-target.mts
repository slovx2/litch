import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

export const GITHUB_INBOX_REPLY =
  '这条请求已进入外部收件箱，请用 litch_manager.external_write 回复。 / This request is in your external inbox. Reply using litch_manager.external_write.'

export interface GithubCommentTarget {
  repo: string
  number: string
  action: 'issue_comment' | 'pr_comment'
}

function githubRepo(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 301) return null
  const match = /^(?:github\.com\/)?([a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*)$/i.exec(value)
  return match?.[1]?.toLowerCase() ?? null
}

export function githubCommentTarget(value: unknown): GithubCommentTarget | null {
  if (typeof value !== 'object' || value === null) return null
  const { repo, number, action } = value as Record<string, unknown>
  const name = githubRepo(repo)
  if (
    !name ||
    typeof number !== 'string' ||
    !/^\d{1,20}$/.test(number) ||
    (action !== 'issue_comment' && action !== 'pr_comment')
  )
    return null
  const normalized = number.replace(/^0+/, '')
  return normalized ? { repo: name, number: normalized, action } : null
}

/** 对齐 gh 的 gh-resolved 和非交互默认 remote；只读取本地 Git 配置。 */
async function currentGithubRepo(
  git: string | undefined,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  if (!git) return null
  const run = async (args: string[]) =>
    (await exec(git, args, { cwd, env, timeout: 1000, maxBuffer: 32_768 })).stdout
  const remotes = await run(['remote', '-v']).catch(() => '')
  const rows = remotes.split('\n').flatMap((line) => {
    const [, name, url] = /^([^\s]+)\s+(.+)\s+\(fetch\)$/.exec(line.trim()) ?? []
    if (!name || !url) return []
    const parsed =
      /^(?:(?:https?:\/\/|ssh:\/\/git@)github\.com\/|git@github\.com:)([^\s/]+\/[^\s/]+)$/i.exec(
        url,
      )
    const repo = githubRepo(parsed?.[1]?.replace(/\.git$/i, ''))
    return repo ? [{ name, repo }] : []
  })
  if (!rows.length) return null
  const defaults = await run(['config', '--get-regexp', '^remote\\..*\\.gh-resolved$']).catch(
    () => '',
  )
  const scores = new Map([
    ['upstream', 3],
    ['github', 2],
    ['origin', 1],
  ])
  for (const row of rows) {
    const prefix = `remote.${row.name}.gh-resolved `
    const named = defaults
      .split('\n')
      .find((line) => line.startsWith(prefix))
      ?.slice(prefix.length)
    if (named) return named === 'base' ? row.repo : githubRepo(named)
  }
  rows.sort(
    (a, b) => (scores.get(b.name.toLowerCase()) ?? 0) - (scores.get(a.name.toLowerCase()) ?? 0),
  )
  return rows[0]?.repo ?? null
}

/** 解析 gh api 写评论/评审的 REST 路径；只读请求返回 null。 */
async function ghApiCommentTarget(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  git: string | undefined,
): Promise<GithubCommentTarget | null> {
  let method: string | undefined
  let hostname: string | undefined
  let implicitPost = false
  let endpoint: string | undefined
  const takesValue = new Set([
    '-H',
    '--header',
    '-p',
    '--preview',
    '-q',
    '--jq',
    '-t',
    '--template',
    '--cache',
  ])
  for (let i = 0; i < args.length; i++) {
    const token = args[i] ?? ''
    if (token === '--') {
      endpoint ??= args[i + 1]
      break
    }
    if (token === '--help' || token === '-h') return null
    if (token === '-X' || token === '--method') method = args[++i]
    else if (token.startsWith('--method=')) method = token.slice(9)
    else if (token.startsWith('-X') && token.length > 2) method = token.slice(2).replace(/^=/, '')
    else if (token === '--hostname') hostname = args[++i]
    else if (token.startsWith('--hostname=')) hostname = token.slice(11)
    else if (
      token === '-f' ||
      token === '-F' ||
      token === '--raw-field' ||
      token === '--field' ||
      token === '--input'
    ) {
      implicitPost = true
      i++
    } else if (
      token.startsWith('--raw-field=') ||
      token.startsWith('--field=') ||
      token.startsWith('--input=') ||
      (token.startsWith('-f') && token.length > 2) ||
      (token.startsWith('-F') && token.length > 2)
    ) {
      implicitPost = true
    } else if (takesValue.has(token)) {
      i++
    } else if (!token.startsWith('-')) {
      endpoint ??= token
    }
  }
  const effectiveMethod = (method ?? (implicitPost ? 'POST' : 'GET')).toUpperCase()
  if (effectiveMethod === 'GET' || effectiveMethod === 'HEAD' || effectiveMethod === 'OPTIONS')
    return null
  const host = (hostname ?? env.GH_HOST)?.toLowerCase()
  if (host && host !== 'github.com') return null
  if (!endpoint) return null

  let path = endpoint
  if (/^https?:\/\//i.test(endpoint)) {
    let parsed: URL
    try {
      parsed = new URL(endpoint)
    } catch {
      return null
    }
    const urlHost = parsed.hostname.toLowerCase()
    if (
      parsed.protocol !== 'https:' ||
      parsed.port ||
      (urlHost !== 'api.github.com' && urlHost !== 'github.com')
    )
      return null
    path = parsed.pathname
    if (urlHost === 'github.com') {
      if (!/^\/api\/v3(?:\/|$)/i.test(path)) return null
      path = path.slice('/api/v3'.length)
    }
  } else {
    path = path.replace(/[?#].*$/, '')
  }
  path = path.replace(/^\/+|\/+$/g, '')

  const match =
    /^repos\/([^/]+)\/([^/]+)\/(issues|pulls)\/(\d+)\/(comments|reviews)(?:\/(\d+)\/(replies|events))?$/i.exec(
      path,
    )
  if (!match) return null
  const [, rawOwner = '', rawRepo = '', rawKind = '', number = '', rawTail = '', , rawSub] = match
  const kind = rawKind.toLowerCase()
  const tail = rawTail.toLowerCase()
  const sub = rawSub?.toLowerCase()
  let action: GithubCommentTarget['action'] | null = null
  if (kind === 'issues' && tail === 'comments' && !sub) action = 'issue_comment'
  else if (kind === 'pulls' && tail === 'comments' && (!sub || sub === 'replies'))
    action = 'pr_comment'
  else if (kind === 'pulls' && tail === 'reviews' && (!sub || sub === 'events'))
    action = 'pr_comment'
  if (!action) return null

  const ownerPlaceholder = rawOwner === '{owner}' || rawOwner === ':owner'
  const repoPlaceholder = rawRepo === '{repo}' || rawRepo === ':repo'
  let fullRepo = `${rawOwner}/${rawRepo}`
  if (ownerPlaceholder || repoPlaceholder) {
    const fallback =
      (env.GH_REPO ? githubRepo(env.GH_REPO) : null) ?? (await currentGithubRepo(git, cwd, env))
    if (!fallback) return null
    const [curOwner = '', curRepo = ''] = fallback.split('/')
    fullRepo = `${ownerPlaceholder ? curOwner : rawOwner}/${repoPlaceholder ? curRepo : rawRepo}`
  }
  return githubCommentTarget({ repo: fullRepo, number, action })
}

/** 识别 issue/pr 评论与评审以及 gh api 评论/评审写请求；不读正文。 */
export async function ghCommentTarget(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  git: string | undefined,
): Promise<GithubCommentTarget | null> {
  if (args[0] === 'api') return ghApiCommentTarget(args.slice(1), env, cwd, git)
  let repo: string | undefined
  let hostname: string | undefined
  const position: string[] = []
  const takesValue = new Set(['--body', '-b', '--body-file', '-F', '--attach'])
  for (let i = 0; i < args.length; i++) {
    const token = args[i] ?? ''
    if (token === '--') {
      position.push(...args.slice(i + 1))
      break
    }
    if (token === '--help' || token === '-h') return null
    if (token === '--repo' || token === '-R') repo = args[++i]
    else if (token.startsWith('--repo=')) repo = token.slice(7)
    else if (token.startsWith('-R') && token.length > 2) repo = token.slice(2).replace(/^=/, '')
    else if (token === '--hostname') hostname = args[++i]
    else if (token.startsWith('--hostname=')) hostname = token.slice(11)
    else if (takesValue.has(token)) i++
    else if (!token.startsWith('-')) position.push(token)
  }
  if (position[0] === 'api') {
    const index = args.indexOf('api')
    return index >= 0 ? ghApiCommentTarget(args.slice(index + 1), env, cwd, git) : null
  }
  const [kind, verb, target] = position
  const action: GithubCommentTarget['action'] | null =
    kind === 'issue' && verb === 'comment'
      ? 'issue_comment'
      : kind === 'pr' && (verb === 'comment' || verb === 'review')
        ? 'pr_comment'
        : null
  if (!action || !target) return null
  const url = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)(?:[/#?].*)?$/i.exec(
    target,
  )
  if (url) return githubCommentTarget({ repo: url[1], number: url[2], action })
  const number = target.startsWith('#') ? target.slice(1) : target
  if (!/^\d+$/.test(number)) return null
  const override = repo ?? env.GH_REPO
  const effectiveHost = (hostname ?? env.GH_HOST)?.toLowerCase()
  if (
    effectiveHost &&
    effectiveHost !== 'github.com' &&
    !override?.toLowerCase().startsWith('github.com/')
  )
    return null
  const repoName =
    override === undefined ? await currentGithubRepo(git, cwd, env) : githubRepo(override)
  return githubCommentTarget({ repo: repoName, number, action })
}
