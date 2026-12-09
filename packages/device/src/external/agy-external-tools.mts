// ACP 只交工具参数；设备用真实回合、仓库和经理关系选择身份。
import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import {
  type ClientToolCallResponse,
  clientToolFailure,
  LITCH_TOOL_REASON,
} from '../../../protocol/src/client-tools.mjs'
import { AGY_EXTERNAL_NAMESPACE } from '../../../protocol/src/client-tools-agy-external.mjs'
import { FEISHU_TOOL } from '../../../protocol/src/client-tools-feishu.mjs'
import { GITHUB_TOKEN_KEYS } from '../../../shared/src/device-github-environment.mjs'
import type { DeviceToolHandler } from '../device-tools.mjs'
import type { SessionTree } from '../session-tree.mjs'
import { isObject } from '../wire.mjs'
import { executableOnPath, prepareGithubCommandEnvironment } from './device-agent-command.mjs'
import type { DeviceAgentLaunch } from './device-agent-launch.mjs'
import { redactGithubSecrets } from './github/write-api.mjs'
import { GITHUB_INBOX_REPLY, githubCommentTarget } from './github-comment-target.mjs'

const exec = promisify(execFile)
const success = (value: unknown): ClientToolCallResponse => ({
  success: true,
  contentItems: [{ type: 'inputText', text: JSON.stringify(value) }],
})

class Rejected extends Error {}
function reject(message: string): never {
  throw new Rejected(message)
}

const string = (value: unknown, valid: RegExp, field: string, max = 255): string => {
  if (typeof value !== 'string' || value.length > max || !valid.test(value))
    return reject(`Invalid ${field}.`)
  return value
}

const branch = (value: unknown) =>
  string(
    value,
    /^(?!.*(?:\.\.|\.lock(?:\/|$)|\/\.|\/\/|\/$|\.$))[a-zA-Z0-9][a-zA-Z0-9_./-]*$/,
    'branch',
  )

function keys(args: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(args).some((key) => !allowed.includes(key)))
    reject('Unknown arguments. Use the structured fields in the tool schema.')
}

export function githubArguments(args: Record<string, unknown>): string[] {
  const operation = typeof args.operation === 'string' ? args.operation : ''
  const [kind = '', verb = '', ...rest] = operation.split('_')
  if (
    rest.length ||
    !['pr', 'issue'].includes(kind) ||
    !['list', 'view', 'create', 'comment'].includes(verb)
  )
    return reject('Unknown GitHub operation.')
  const repo = string(args.repo, /^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9_][a-zA-Z0-9._-]*$/, 'repo')
  const result = [kind, verb, '--repo', repo]
  const base = ['operation', 'repo']
  if (verb === 'list') {
    keys(args, base)
    return [...result, '--limit', '30', '--json', 'number,title,state,url']
  }
  if (verb === 'view' || verb === 'comment') {
    keys(args, [...base, 'number', ...(verb === 'comment' ? ['body'] : [])])
    if (!Number.isSafeInteger(args.number) || (args.number as number) < 1) reject('Invalid number.')
    result.splice(2, 0, String(args.number))
    return verb === 'view'
      ? [...result, '--json', 'number,title,state,url,body']
      : [...result, `--body=${string(args.body, /^[^\0]+$/, 'body', 16_384)}`]
  }
  keys(args, [...base, 'title', 'body', ...(kind === 'pr' ? ['base', 'head'] : [])])
  const fields = [
    `--title=${string(args.title, /^[^\r\n\0]+$/, 'title')}`,
    `--body=${string(args.body, /^[^\0]*$/, 'body', 16_384)}`,
  ]
  if (kind === 'pr') fields.push(`--base=${branch(args.base)}`, `--head=${branch(args.head)}`)
  return [...result, ...fields]
}

export function gitArguments(args: Record<string, unknown>): {
  operation: 'fetch' | 'pull' | 'push'
  remote: string
  branch?: string
} {
  keys(args, ['operation', 'remote', 'branch'])
  const operation = args.operation
  if (operation !== 'fetch' && operation !== 'pull' && operation !== 'push')
    return reject('Unknown Git operation.')
  return {
    operation,
    remote: string(
      args.remote ?? 'origin',
      /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/,
      'configured remote name',
    ),
    ...(args.branch === undefined ? {} : { branch: branch(args.branch) }),
  }
}

function output(text: string, env: NodeJS.ProcessEnv): string {
  let clean = redactGithubSecrets(text)
  for (const key of GITHUB_TOKEN_KEYS) {
    const token = env[key]
    if (token && token.length >= 8) clean = clean.replaceAll(token, '[credential removed]')
  }
  return clean
    .replace(/(https?:\/\/)[^\s/@]+@/gi, '$1[credential removed]@')
    .trim()
    .slice(0, 16_384)
}

function baseEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(?:LITCH_AGY_ACP_SHELL$|LITCH_THREAD_ID$|LARKSUITE_CLI_|GIT_TRACE|GH_DEBUG$|GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|EXEC_PATH)$|GIT_CONFIG_(?:COUNT|KEY_|VALUE_|PARAMETERS))/i.test(
          key,
        ),
    ),
  )
}

const feishuActions = new Map([
  ['chats', FEISHU_TOOL.chats],
  ['send', FEISHU_TOOL.send],
  ['send_get', FEISHU_TOOL.sendGet],
  ['send_cancel', FEISHU_TOOL.sendCancel],
])

export const agyExternalTool =
  (
    tree: SessionTree,
    agent: () => DeviceAgentLaunch | null,
    feishu: DeviceToolHandler,
  ): DeviceToolHandler =>
  async (call, context) => {
    const { signal } = context
    const { threadId, turnId } = call
    const current = () => {
      signal.throwIfAborted()
      if (!tree.isCurrentExternalTurn(threadId, turnId))
        reject('This operation requires the current active session turn.')
    }
    try {
      if (
        call.harness !== 'agy' ||
        !threadId.startsWith('agy:acp:') ||
        tree.host.index.lookup(threadId) !== 'agy' ||
        !turnId
      )
        return clientToolFailure(
          'forbidden',
          'This tool requires a verified Antigravity ACP session.',
        )
      current()
      if (!isObject(call.arguments)) reject('Expected structured arguments.')
      const args = call.arguments
      if (call.tool === 'feishu') {
        const tool = feishuActions.get(String(args.operation))
        if (!tool) reject('Unknown Feishu operation.')
        const { operation: _, ...input } = args
        keys(
          input,
          tool === FEISHU_TOOL.send
            ? ['chat', 'user', 'text', 'replyTo', 'operationId']
            : tool === FEISHU_TOOL.chats
              ? []
              : ['operationId'],
        )
        if (
          tool === FEISHU_TOOL.send &&
          (typeof input.text !== 'string' || input.text.length > 16_384)
        )
          reject('A message of at most 16384 characters is required.')
        return feishu(
          { ...call, namespace: AGY_EXTERNAL_NAMESPACE, tool, arguments: input },
          context,
        )
      }
      const git = call.tool === 'git' ? gitArguments(args) : null
      const ghArgs = call.tool === 'github' ? githubArguments(args) : null
      if (!git && !ghArgs) reject('Unknown Antigravity external tool.')
      const launcher = agent()
      if (!launcher)
        return clientToolFailure('disabled', 'The device external command service is unavailable.')
      const { thread } = await tree.read(threadId, false)
      const cwd = typeof thread.cwd === 'string' && isAbsolute(thread.cwd) ? thread.cwd : null
      if (!cwd || thread.ephemeral) reject('This session has no eligible working directory.')
      current()
      const comment =
        ghArgs &&
        githubCommentTarget({
          action: args.operation,
          repo: args.repo,
          number: String(args.number),
        })
      if (comment && !launcher.agyGithubCommentAllowed(threadId, comment))
        return clientToolFailure(
          'forbidden',
          GITHUB_INBOX_REPLY,
          LITCH_TOOL_REASON.githubInboxReply,
        )
      const base = baseEnvironment()
      return await launcher.withAgyGithub(threadId, base, current, async (scope) => {
        const env = { ...scope.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' }
        const run = (bin: string, argv: string[], runEnv: NodeJS.ProcessEnv = env) => {
          current()
          return exec(bin, argv, {
            cwd,
            env: runEnv,
            timeout: 90_000,
            maxBuffer: 128 * 1024,
            signal,
            windowsHide: true,
          })
        }
        if (scope.managed) prepareGithubCommandEnvironment(env, scope.ghPath, base, false)
        // HTTP 跳转、Git hooks 和隐式子模块不能扩大一次调用的范围。
        if (ghArgs) {
          const executable = scope.managed ? scope.ghPath : executableOnPath('gh', base)
          if (!executable) reject('GitHub CLI is not available on this device.')
          const prefix = scope.managed ? (scope.ghArgs ?? []) : []
          const result = await run(prefix.length ? process.execPath : executable, [
            ...prefix,
            ...ghArgs,
          ])
          return success({ output: output(result.stdout, base) })
        }
        if (!git) return reject('Unknown operation.')
        const executable = executableOnPath('git', base)
        if (!executable) reject('Git is not available on this device.')
        const { operation, remote } = git
        const options = [
          '-c',
          `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
          '-c',
          'protocol.ext.allow=never',
          '-c',
          'http.followRedirects=false',
        ]
        // 只取仓库已配置的远端。用解析后的地址发给 Git，避开 remote.<name> 的任意命令设置。
        const resolved = (
          await run(executable, [
            'remote',
            'get-url',
            '--all',
            ...(operation === 'push' ? ['--push'] : []),
            remote,
          ])
        ).stdout.trim()
        if (!resolved || /[\r\n\0]/.test(resolved))
          return reject('The configured remote has no single usable URL.')
        let target: URL | null = null
        try {
          if (!isAbsolute(resolved)) target = new URL(resolved)
        } catch {
          /* scp: 路径和本地绝对路径由 Git 解析 */
        }
        const local = isAbsolute(resolved) || target?.protocol === 'file:'
        if (
          (!local && !target && !/^git@[a-zA-Z0-9.-]+:[a-zA-Z0-9_./-]+$/.test(resolved)) ||
          (target && !['https:', 'http:', 'ssh:', 'file:'].includes(target.protocol)) ||
          target?.password ||
          (target?.username && !(target.protocol === 'ssh:' && target.username === 'git'))
        )
          return reject(
            'The remote must use HTTPS, SSH, or a local repository without embedded credentials.',
          )
        if (
          scope.managed &&
          !local &&
          (target?.protocol !== 'https:' || target.hostname !== 'github.com' || target.port)
        )
          return reject('Managed GitHub identity can be used only with HTTPS to github.com.')
        const selected =
          git.branch ??
          (operation === 'fetch'
            ? undefined
            : branch(
                (await run(executable, ['symbolic-ref', '--short', 'HEAD'], base)).stdout.trim(),
              ))
        const ref = selected ? `refs/heads/${selected}` : undefined
        const parameters =
          operation === 'push'
            ? ['push', '--no-verify', '--no-recurse-submodules', '--', resolved, `${ref}:${ref}`]
            : operation === 'pull'
              ? [
                  'pull',
                  '--ff-only',
                  '--no-rebase',
                  '--no-recurse-submodules',
                  '--',
                  resolved,
                  ...(ref ? [ref] : []),
                ]
              : [
                  'fetch',
                  '--no-recurse-submodules',
                  '--',
                  resolved,
                  ref
                    ? `+${ref}:refs/remotes/${remote}/${selected}`
                    : `+refs/heads/*:refs/remotes/${remote}/*`,
                ]
        // 本地 bare 仓库不需要凭据，服务器侧钩子不继承租约或宿主令牌。
        const localEnv = Object.fromEntries(
          Object.entries(base).filter(
            ([key]) => !GITHUB_TOKEN_KEYS.some((name) => name === key.toUpperCase()),
          ),
        )
        const result = await run(
          executable,
          [...options, ...parameters],
          local ? { ...localEnv, GIT_TERMINAL_PROMPT: '0' } : env,
        )
        return success({ output: output(`${result.stdout}\n${result.stderr}`, base) })
      })
    } catch (error) {
      if (error instanceof Rejected) return clientToolFailure('invalid', error.message)
      const code =
        error instanceof Error && /^github_[a-z_]+$/.test(error.message) ? error.message : ''
      return clientToolFailure(
        'failed',
        signal.aborted
          ? 'The turn ended before the tool returned. Check the remote before retrying a write.'
          : code ||
              'The command did not succeed. Check the remote, permissions and branch before retrying.',
      )
    }
  }
