// Antigravity ACP 受控 git/gh 原生命令的目录边界、参数护栏与远端目标解析。
import { existsSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { insideRepository } from '../repository-path.mjs'

export class AgyExternalRejected extends Error {}

export function rejectExternal(message: string): never {
  throw new AgyExternalRejected(message)
}

const MAX_ARGV_LENGTH = 128
const MAX_ARG_CHARS = 32_768
const MAX_DIRECTORY_CHARS = 4096

export const GIT_SAFE_OPTIONS = [
  '-c',
  `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
  '-c',
  'protocol.ext.allow=never',
  '-c',
  'http.followRedirects=false',
] as const

export function assertAllowedKeys(args: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(args).some((key) => !allowed.includes(key)))
    rejectExternal('Unknown arguments. Use the fields defined in the tool schema.')
}

export interface CommandInput {
  directory?: string
  argv: string[]
}

export function parseCommandInput(args: Record<string, unknown>): CommandInput {
  assertAllowedKeys(args, ['directory', 'argv'])
  const { directory, argv } = args
  if (directory !== undefined) {
    if (
      typeof directory !== 'string' ||
      !directory.trim() ||
      directory.length > MAX_DIRECTORY_CHARS ||
      directory.includes('\0')
    )
      rejectExternal('Invalid directory.')
  }
  if (
    !Array.isArray(argv) ||
    argv.length === 0 ||
    argv.length > MAX_ARGV_LENGTH ||
    !argv.every(
      (item): item is string =>
        typeof item === 'string' && item.length <= MAX_ARG_CHARS && !item.includes('\0'),
    )
  )
    rejectExternal('argv must be a non-empty array of strings without NUL.')
  return {
    ...(directory === undefined ? {} : { directory }),
    argv,
  }
}

/** 将可选目录解析为真实目录，并确保严格位于会话 cwd 之内。 */
export function resolveSessionDirectory(sessionCwd: string, directory?: string): string {
  let realRoot: string
  try {
    realRoot = realpathSync(sessionCwd)
    if (!statSync(realRoot).isDirectory())
      rejectExternal('This session has no eligible working directory.')
  } catch (error) {
    if (error instanceof AgyExternalRejected) throw error
    rejectExternal('This session has no eligible working directory.')
  }
  if (directory === undefined) return realRoot
  const candidate = resolve(realRoot, directory)
  let realTarget: string
  try {
    if (!statSync(candidate).isDirectory()) rejectExternal('directory must point to a directory.')
    realTarget = realpathSync(candidate)
  } catch (error) {
    if (error instanceof AgyExternalRejected) throw error
    rejectExternal('directory does not exist or is not accessible.')
  }
  if (!insideRepository(realRoot, realTarget))
    rejectExternal('directory must stay inside the session working directory.')
  return realTarget
}

/** 校验尚未创建的路径（如 git clone 目标目录）不会越出会话 cwd。 */
export function assertNewPathInsideSession(
  sessionCwd: string,
  baseDir: string,
  targetPath: string,
): void {
  const realRoot = resolveSessionDirectory(sessionCwd)
  const candidate = resolve(baseDir, targetPath)
  // 找到最近的已存在祖先目录并用 realpath 解析，防通过中间符号链接逃逸。
  const suffix: string[] = []
  let probe = candidate
  while (!existsSync(probe)) {
    const parent = dirname(probe)
    if (parent === probe) rejectExternal('Target directory is outside the session directory.')
    suffix.unshift(probe.slice(parent.length).replace(/^[/\\]+/, ''))
    probe = parent
  }
  let realAncestor: string
  try {
    realAncestor = realpathSync(probe)
  } catch {
    rejectExternal('Target directory is not accessible.')
  }
  const finalTarget = suffix.length ? resolve(realAncestor, ...suffix) : realAncestor
  if (!insideRepository(realRoot, finalTarget))
    rejectExternal('Target directory must stay inside the session working directory.')
}

const SAFE_GIT_GLOBAL_FLAGS = new Set([
  '--version',
  '-v',
  '--help',
  '-h',
  '-p',
  '--paginate',
  '-P',
  '--no-pager',
  '--bare',
  '--no-replace-objects',
  '--literal-pathspecs',
  '--glob-pathspecs',
  '--noglob-pathspecs',
  '--icase-pathspecs',
  '--no-optional-locks',
  '--no-lazy-fetch',
  '--no-advice',
])

const BLOCKED_GIT_LONG_OPTIONS = [
  '--config-env',
  '--exec-path',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--upload-pack',
  '--receive-pack',
] as const

function matchesLongOption(token: string, name: string): boolean {
  return token === name || token.startsWith(`${name}=`)
}

function isExtRemoteToken(token: string): boolean {
  if (/^ext::/i.test(token)) return true
  const eq = token.indexOf('=')
  return eq > 0 && /^ext::/i.test(token.slice(eq + 1))
}

export interface ParsedGitCommand {
  subcommand: string | null
  subArgs: string[]
}

/** 校验 Git argv：拦截危险全局/传输选项与 ext:: 远端，并提取子命令与子参数。 */
export function validateGitArgv(argv: readonly string[]): ParsedGitCommand {
  let subcommand: string | null = null
  let subIndex = -1
  let afterDoubleDash = false

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? ''
    if (isExtRemoteToken(token)) rejectExternal('The ext:: Git remote protocol is not allowed.')
    if (!afterDoubleDash && token === '--') {
      afterDoubleDash = true
      continue
    }
    if (!afterDoubleDash) {
      for (const blocked of BLOCKED_GIT_LONG_OPTIONS) {
        if (matchesLongOption(token, blocked))
          rejectExternal(`Git option ${blocked} is not allowed.`)
      }
    }
    if (subcommand === null) {
      if (afterDoubleDash) rejectExternal('A Git subcommand is required.')
      if (token === '-c' || token.startsWith('-c'))
        rejectExternal('Git global option -c is not allowed.')
      if (token === '-C' || token.startsWith('-C'))
        rejectExternal('Use the directory parameter instead of Git global option -C.')
      if (token.startsWith('-')) {
        if (!SAFE_GIT_GLOBAL_FLAGS.has(token))
          rejectExternal(`Unsupported Git global option: ${token}.`)
        continue
      }
      subcommand = token
      subIndex = i
    }
  }

  const subArgs = subIndex >= 0 ? argv.slice(subIndex + 1) : []
  if (subcommand === 'remote-ext') rejectExternal('Git remote-ext is not allowed.')

  // 子命令级别的高危选项拦截（-- 之前）
  let subAfterDash = false
  for (const token of subArgs) {
    if (token === '--') {
      subAfterDash = true
      continue
    }
    if (subAfterDash) continue
    if (subcommand === 'clone') {
      if (
        token === '-c' ||
        token.startsWith('-c') ||
        matchesLongOption(token, '--config') ||
        token === '-u' ||
        token.startsWith('-u')
      )
        rejectExternal(`Git clone option ${token} is not allowed.`)
    } else if (subcommand === 'submodule') {
      if (token === '-c' || token.startsWith('-c') || matchesLongOption(token, '--config'))
        rejectExternal(`Git submodule option ${token} is not allowed.`)
    } else if (subcommand === 'archive' || subcommand === 'send-pack') {
      if (matchesLongOption(token, '--exec'))
        rejectExternal(`Git ${subcommand} option --exec is not allowed.`)
    }
  }

  return { subcommand, subArgs }
}

/** 校验并区分远端地址是本地仓库还是网络远端；托管身份下网络远端仅限 https://github.com。 */
export function classifyRemoteUrl(url: string, managed: boolean): 'local' | 'remote' {
  if (!url || /[\r\n\0]/.test(url)) rejectExternal('The remote has no single usable URL.')
  if (/^ext::/i.test(url)) rejectExternal('The ext:: Git remote protocol is not allowed.')

  if (
    isAbsolute(url) ||
    url === '.' ||
    url === '..' ||
    url.startsWith('./') ||
    url.startsWith('../')
  )
    return 'local'

  let target: URL | null = null
  try {
    target = new URL(url)
  } catch {
    // scp 风格的 git@host:owner/repo 由正则校验
  }

  if (target?.protocol === 'file:') {
    if (target.username || target.password)
      rejectExternal('The remote must not contain embedded credentials.')
    return 'local'
  }

  const isScpSsh = !target && /^git@[a-zA-Z0-9.-]+:[a-zA-Z0-9_./-]+$/.test(url)
  if (
    (!target && !isScpSsh) ||
    (target && !['https:', 'http:', 'ssh:'].includes(target.protocol)) ||
    target?.password ||
    (target?.username && !(target.protocol === 'ssh:' && target.username === 'git'))
  )
    rejectExternal(
      'The remote must use HTTPS, SSH, or a local repository without embedded credentials.',
    )

  if (
    managed &&
    (target?.protocol !== 'https:' || target.hostname.toLowerCase() !== 'github.com' || target.port)
  )
    rejectExternal('Managed GitHub identity can be used only with HTTPS to github.com.')

  return 'remote'
}

export type GitRemoteSpec =
  | { kind: 'local' }
  | {
      kind: 'remotes'
      mode: 'fetch' | 'push'
      explicit: string[]
      useAllRemotes: boolean
      useDefaultRemote: boolean
      cloneTargetDir?: string
      checkSubmoduleConfig?: boolean
      remoteGroups?: string[]
    }

function parseSubcommandArgs(
  subArgs: readonly string[],
  takesValue: ReadonlySet<string>,
  captureValue?: (flag: string, value: string) => void,
): { flags: Set<string>; positionals: string[] } {
  const flags = new Set<string>()
  const positionals: string[] = []
  let afterDash = false
  for (let i = 0; i < subArgs.length; i++) {
    const token = subArgs[i] ?? ''
    if (!afterDash && token === '--') {
      afterDash = true
      continue
    }
    if (afterDash || !token.startsWith('-') || token === '-') {
      positionals.push(token)
      continue
    }
    const eq = token.indexOf('=')
    if (eq > 0) {
      const name = token.slice(0, eq)
      flags.add(name)
      captureValue?.(name, token.slice(eq + 1))
      continue
    }
    flags.add(token)
    if (takesValue.has(token)) {
      const value = subArgs[++i]
      if (value !== undefined) captureValue?.(token, value)
    }
  }
  return { flags, positionals }
}

/** 分析 Git 子命令是否可能访问远端，提取待校验的远端名称或 URL。 */
export function extractGitRemoteSpec(
  subcommand: string | null,
  subArgs: readonly string[],
): GitRemoteSpec {
  if (!subcommand) return { kind: 'local' }

  if (subcommand === 'push') {
    const explicit: string[] = []
    const { positionals } = parseSubcommandArgs(
      subArgs,
      new Set(['-o', '--push-option', '--repo']),
      (flag, value) => {
        if (flag === '--repo') explicit.push(value)
      },
    )
    if (positionals[0]) explicit.push(positionals[0])
    return {
      kind: 'remotes',
      mode: 'push',
      explicit,
      useAllRemotes: false,
      useDefaultRemote: explicit.length === 0,
    }
  }

  if (subcommand === 'fetch') {
    const { flags, positionals } = parseSubcommandArgs(
      subArgs,
      new Set([
        '-j',
        '--jobs',
        '--depth',
        '--deepen',
        '--shallow-since',
        '--shallow-exclude',
        '--negotiation-tip',
        '--filter',
        '--refmap',
        '-o',
        '--server-option',
        '--submodule-prefix',
        '--recurse-submodules-default',
      ]),
    )
    const useAllRemotes = flags.has('--all')
    const explicit = flags.has('--multiple') ? positionals : positionals.slice(0, 1)
    return {
      kind: 'remotes',
      mode: 'fetch',
      explicit,
      useAllRemotes,
      useDefaultRemote: !useAllRemotes && explicit.length === 0,
    }
  }

  if (subcommand === 'pull') {
    const { flags, positionals } = parseSubcommandArgs(
      subArgs,
      new Set([
        '-s',
        '--strategy',
        '-X',
        '--strategy-option',
        '--depth',
        '--deepen',
        '--shallow-since',
        '--shallow-exclude',
        '--negotiation-tip',
        '--filter',
        '-o',
        '--server-option',
        '-j',
        '--jobs',
        '--cleanup',
      ]),
    )
    const useAllRemotes = flags.has('--all')
    const explicit = positionals.slice(0, 1)
    return {
      kind: 'remotes',
      mode: 'fetch',
      explicit,
      useAllRemotes,
      useDefaultRemote: !useAllRemotes && explicit.length === 0,
    }
  }

  if (subcommand === 'ls-remote') {
    const { positionals } = parseSubcommandArgs(
      subArgs,
      new Set(['--sort', '-o', '--server-option']),
    )
    const explicit = positionals.slice(0, 1)
    return {
      kind: 'remotes',
      mode: 'fetch',
      explicit,
      useAllRemotes: false,
      useDefaultRemote: explicit.length === 0,
    }
  }

  if (subcommand === 'clone') {
    const explicit: string[] = []
    const { positionals } = parseSubcommandArgs(
      subArgs,
      new Set([
        '-o',
        '--origin',
        '-b',
        '--branch',
        '--depth',
        '--shallow-since',
        '--shallow-exclude',
        '--reference',
        '--reference-if-able',
        '--template',
        '--separate-git-dir',
        '-j',
        '--jobs',
        '--filter',
        '--server-option',
        '--bundle-uri',
      ]),
      (flag, value) => {
        if (flag === '--bundle-uri') explicit.push(value)
      },
    )
    if (!positionals[0]) rejectExternal('git clone requires a repository argument.')
    explicit.unshift(positionals[0])
    return {
      kind: 'remotes',
      mode: 'fetch',
      explicit,
      useAllRemotes: false,
      useDefaultRemote: false,
      ...(positionals[1] ? { cloneTargetDir: positionals[1] } : {}),
    }
  }

  if (subcommand === 'remote') {
    const { flags, positionals } = parseSubcommandArgs(subArgs, new Set(['-t', '-m']))
    const [action, ...rest] = positionals
    if (
      !action ||
      ['add', 'remove', 'rm', 'rename', 'get-url', 'set-url', 'set-branches'].includes(action)
    )
      return { kind: 'local' }
    if (action === 'show') {
      if (flags.has('-n')) return { kind: 'local' }
      return {
        kind: 'remotes',
        mode: 'fetch',
        explicit: rest,
        useAllRemotes: false,
        useDefaultRemote: rest.length === 0,
      }
    }
    if (action === 'prune') {
      return {
        kind: 'remotes',
        mode: 'fetch',
        explicit: rest,
        useAllRemotes: false,
        useDefaultRemote: rest.length === 0,
      }
    }
    if (action === 'set-head') {
      if (!flags.has('-a') && !flags.has('--auto')) return { kind: 'local' }
      const explicit = rest.slice(0, 1)
      return {
        kind: 'remotes',
        mode: 'fetch',
        explicit,
        useAllRemotes: false,
        useDefaultRemote: explicit.length === 0,
      }
    }
    if (action === 'update') {
      return {
        kind: 'remotes',
        mode: 'fetch',
        explicit: [],
        useAllRemotes: rest.length === 0,
        useDefaultRemote: false,
        ...(rest.length ? { remoteGroups: rest } : {}),
      }
    }
    return {
      kind: 'remotes',
      mode: 'fetch',
      explicit: [],
      useAllRemotes: true,
      useDefaultRemote: false,
    }
  }

  if (subcommand === 'submodule') {
    const { positionals } = parseSubcommandArgs(
      subArgs,
      new Set(['-b', '--branch', '--name', '--reference', '--depth', '-j', '--jobs']),
    )
    const [action, ...rest] = positionals
    if (!action || action === 'status' || action === 'summary' || action === 'foreach')
      return { kind: 'local' }
    if (action === 'add') {
      return {
        kind: 'remotes',
        mode: 'fetch',
        explicit: rest.slice(0, 1),
        useAllRemotes: rest.length === 0,
        useDefaultRemote: false,
        ...(rest[1] ? { cloneTargetDir: rest[1] } : {}),
      }
    }
    return {
      kind: 'remotes',
      mode: 'fetch',
      explicit: [],
      useAllRemotes: false,
      useDefaultRemote: false,
      checkSubmoduleConfig: true,
    }
  }

  if (subcommand === 'archive') {
    const explicit: string[] = []
    parseSubcommandArgs(
      subArgs,
      new Set(['--format', '-o', '--output', '--prefix', '--remote', '--add-file']),
      (flag, value) => {
        if (flag === '--remote') explicit.push(value)
      },
    )
    return explicit.length
      ? {
          kind: 'remotes',
          mode: 'fetch',
          explicit,
          useAllRemotes: false,
          useDefaultRemote: false,
        }
      : { kind: 'local' }
  }

  if (subcommand === 'send-pack') {
    const { positionals } = parseSubcommandArgs(subArgs, new Set(['-o', '--push-option']))
    if (!positionals[0]) rejectExternal('git send-pack requires a remote argument.')
    return {
      kind: 'remotes',
      mode: 'push',
      explicit: [positionals[0]],
      useAllRemotes: false,
      useDefaultRemote: false,
    }
  }

  if (subcommand === 'fetch-pack' || subcommand === 'http-fetch' || subcommand === 'http-push') {
    const { positionals } = parseSubcommandArgs(subArgs, new Set(['--depth', '--filter']))
    return {
      kind: 'remotes',
      mode: subcommand === 'http-push' ? 'push' : 'fetch',
      explicit: positionals.slice(0, 1),
      useAllRemotes: false,
      useDefaultRemote: positionals.length === 0,
    }
  }

  if (subcommand === 'request-pull') {
    const { positionals } = parseSubcommandArgs(subArgs, new Set())
    return {
      kind: 'remotes',
      mode: 'fetch',
      explicit: positionals[1] ? [positionals[1]] : [],
      useAllRemotes: false,
      useDefaultRemote: !positionals[1],
    }
  }

  return { kind: 'local' }
}

export interface ParsedGithubCommand {
  subcommand: string | null
  hostnames: string[]
  repos: string[]
  apiEndpoint?: string
}

const GH_API_TAKES_VALUE = new Set([
  '-X',
  '--method',
  '-H',
  '--header',
  '-f',
  '-F',
  '--raw-field',
  '--field',
  '--input',
  '-p',
  '--preview',
  '-q',
  '--jq',
  '-t',
  '--template',
  '--cache',
  '--hostname',
])

const BLOCKED_GH_AUTH_ACTIONS = new Set([
  'token',
  'login',
  'logout',
  'switch',
  'refresh',
  'setup-git',
])

/** 校验 gh argv：拦截令牌输出与认证修改子命令，提取目标主机/仓库/API 端点。 */
export function validateGithubArgv(argv: readonly string[]): ParsedGithubCommand {
  const hostnames: string[] = []
  const repos: string[] = []
  const positionals: string[] = []
  let subcommand: string | null = null
  let subIndex = -1
  let afterDash = false

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? ''
    if (!afterDash && token === '--') {
      afterDash = true
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (matchesLongOption(token, '--show-token'))
      rejectExternal('GitHub CLI option --show-token is not allowed.')
    if (token === '--hostname') {
      const value = argv[++i]
      if (value === undefined) rejectExternal('Missing value for --hostname.')
      hostnames.push(value)
      continue
    }
    if (token.startsWith('--hostname=')) {
      hostnames.push(token.slice(11))
      continue
    }
    if (token === '--repo' || token === '-R') {
      const value = argv[++i]
      if (value === undefined) rejectExternal(`Missing value for ${token}.`)
      repos.push(value)
      continue
    }
    if (token.startsWith('--repo=')) {
      repos.push(token.slice(7))
      continue
    }
    if (token.startsWith('-R') && token.length > 2) {
      repos.push(token.slice(2).replace(/^=/, ''))
      continue
    }
    if (!token.startsWith('-')) {
      positionals.push(token)
      if (subcommand === null) {
        subcommand = token
        subIndex = i
      }
    }
  }

  if (subcommand === 'auth') {
    let authAction: string | null = null
    let authAfterDash = false
    for (let i = subIndex + 1; i < argv.length; i++) {
      const token = argv[i] ?? ''
      if (!authAfterDash && token === '--') {
        authAfterDash = true
        continue
      }
      if (!authAfterDash) {
        if (token === '--hostname') {
          i++
          continue
        }
        if (token.startsWith('--hostname=')) continue
        if (token === '-h') {
          const next = argv[i + 1]
          if (next !== undefined && !next.startsWith('-')) {
            hostnames.push(next)
            i++
          }
          continue
        }
        if (token.startsWith('-h') && token.length > 2) {
          hostnames.push(token.slice(2).replace(/^=/, ''))
          continue
        }
        if (
          token === '-t' ||
          token.startsWith('-t=') ||
          matchesLongOption(token, '--show-token') ||
          /^-[a-zA-Z]*t[a-zA-Z]*$/.test(token)
        )
          rejectExternal('Showing GitHub authentication tokens is not allowed.')
        if (token.startsWith('-')) continue
      }
      if (authAction === null) authAction = token
    }
    if (authAction !== null) {
      if (BLOCKED_GH_AUTH_ACTIONS.has(authAction) || authAction !== 'status')
        rejectExternal(`GitHub CLI command "auth ${authAction}" is not allowed.`)
    }
  }

  let apiEndpoint: string | undefined
  if (subcommand === 'api') {
    const rest = argv.slice(subIndex + 1)
    const apiAfterDash = false
    for (let i = 0; i < rest.length; i++) {
      const token = rest[i] ?? ''
      if (!apiAfterDash && token === '--') {
        apiEndpoint ??= rest[i + 1]
        break
      }
      if (apiAfterDash || !token.startsWith('-')) {
        apiEndpoint ??= token
        continue
      }
      if (token.includes('=')) continue
      if (GH_API_TAKES_VALUE.has(token)) i++
    }
  }

  return {
    subcommand,
    hostnames,
    repos,
    ...(apiEndpoint === undefined ? {} : { apiEndpoint }),
  }
}

/** 托管 GitHub 身份下，禁止把凭据发往非 github.com 主机。 */
export function assertManagedGithubTargets(parsed: ParsedGithubCommand, managed: boolean): void {
  if (!managed) return
  for (const host of parsed.hostnames) {
    if (host.trim().toLowerCase() !== 'github.com')
      rejectExternal('Managed GitHub identity can be used only with github.com.')
  }
  for (const repo of parsed.repos) {
    if (/^https?:\/\//i.test(repo)) {
      let url: URL
      try {
        url = new URL(repo)
      } catch {
        rejectExternal('Invalid repository URL.')
      }
      if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com' || url.port)
        rejectExternal('Managed GitHub identity can be used only with github.com.')
      continue
    }
    const parts = repo.split('/').filter(Boolean)
    if (parts.length >= 3 && parts[0]?.toLowerCase() !== 'github.com')
      rejectExternal('Managed GitHub identity can be used only with github.com.')
  }
  if (parsed.apiEndpoint && /^https?:\/\//i.test(parsed.apiEndpoint)) {
    let url: URL
    try {
      url = new URL(parsed.apiEndpoint)
    } catch {
      rejectExternal('Invalid GitHub API URL.')
    }
    const host = url.hostname.toLowerCase()
    if (
      url.protocol !== 'https:' ||
      url.port ||
      (host !== 'api.github.com' && host !== 'github.com' && host !== 'uploads.github.com')
    )
      rejectExternal('Managed GitHub identity can be used only with github.com.')
  }
}
