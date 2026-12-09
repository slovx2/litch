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

/** 只接管 issue/pr comment 的编号或 GitHub 链接；不读正文，不识别 gh api。 */
export async function ghCommentTarget(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  git: string | undefined,
): Promise<GithubCommentTarget | null> {
  let repo: string | undefined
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
    else if (takesValue.has(token)) i++
    else if (!token.startsWith('-')) position.push(token)
  }
  const [kind, verb, target] = position
  if ((kind !== 'issue' && kind !== 'pr') || verb !== 'comment' || !target) return null
  const action = kind === 'issue' ? 'issue_comment' : 'pr_comment'
  const url = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)(?:[/#?].*)?$/i.exec(
    target,
  )
  if (url) return githubCommentTarget({ repo: url[1], number: url[2], action })
  if (!/^\d+$/.test(target)) return null
  const override = repo ?? env.GH_REPO
  if (
    env.GH_HOST &&
    env.GH_HOST.toLowerCase() !== 'github.com' &&
    !override?.toLowerCase().startsWith('github.com/')
  )
    return null
  const repoName =
    override === undefined ? await currentGithubRepo(git, cwd, env) : githubRepo(override)
  return githubCommentTarget({ repo: repoName, number: target, action })
}
