// ACP 只交工具参数；设备用真实回合、目录边界和经理关系选择身份并实施安全护栏。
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
import {
  AgyExternalRejected,
  assertAllowedKeys,
  assertManagedGithubTargets,
  assertNewPathInsideSession,
  classifyRemoteUrl,
  extractGitRemoteSpec,
  GIT_SAFE_OPTIONS,
  type GitRemoteSpec,
  parseCommandInput,
  rejectExternal,
  resolveSessionDirectory,
  validateGitArgv,
  validateGithubArgv,
} from './agy-external-guards.mjs'
import { executableOnPath, prepareGithubCommandEnvironment } from './device-agent-command.mjs'
import type { DeviceAgentLaunch } from './device-agent-launch.mjs'
import { redactGithubSecrets } from './github/write-api.mjs'
import { GITHUB_INBOX_REPLY, ghCommentTarget } from './github-comment-target.mjs'

export {
  classifyRemoteUrl,
  extractGitRemoteSpec,
  parseCommandInput,
  resolveSessionDirectory,
  validateGitArgv,
  validateGithubArgv,
}

const exec = promisify(execFile)
const success = (value: unknown): ClientToolCallResponse => ({
  success: true,
  contentItems: [{ type: 'inputText', text: JSON.stringify(value) }],
})

export function redactCommandOutput(text: string, ...envs: NodeJS.ProcessEnv[]): string {
  let clean = redactGithubSecrets(text)
  for (const env of envs) {
    for (const key of GITHUB_TOKEN_KEYS) {
      const token = env[key]
      if (token && token.length >= 8) clean = clean.replaceAll(token, '[credential removed]')
    }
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

function cleanLocalEnvironment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const cleaned = Object.fromEntries(
    Object.entries(base).filter(
      ([key]) => !GITHUB_TOKEN_KEYS.some((name) => name === key.toUpperCase()),
    ),
  )
  return { ...cleaned, GIT_TERMINAL_PROMPT: '0' }
}

const feishuActions = new Map([
  ['chats', FEISHU_TOOL.chats],
  ['send', FEISHU_TOOL.send],
  ['send_get', FEISHU_TOOL.sendGet],
  ['send_cancel', FEISHU_TOOL.sendCancel],
])

interface ExecFailure {
  code?: unknown
  killed?: boolean
  stdout?: string
  stderr?: string
}

async function resolveGitRemoteEnvironment(
  spec: Extract<GitRemoteSpec, { kind: 'remotes' }>,
  executable: string,
  workDir: string,
  localEnv: NodeJS.ProcessEnv,
  managed: boolean,
  signal: AbortSignal,
  current: () => void,
): Promise<boolean> {
  const probe = async (args: string[]): Promise<string | null> => {
    current()
    try {
      const { stdout } = await exec(executable, [...GIT_SAFE_OPTIONS, ...args], {
        cwd: workDir,
        env: localEnv,
        timeout: 15_000,
        maxBuffer: 64 * 1024,
        signal,
        windowsHide: true,
      })
      return stdout
    } catch {
      return null
    }
  }

  let hasNetworkRemote = false
  const checkUrl = (url: string) => {
    if (classifyRemoteUrl(url, managed) === 'remote') hasNetworkRemote = true
  }

  const assertRemoteConfigSafe = async (remoteName: string) => {
    const upload = (await probe(['config', '--get', `remote.${remoteName}.uploadpack`]))?.trim()
    const receive = (await probe(['config', '--get', `remote.${remoteName}.receivepack`]))?.trim()
    if (upload || receive)
      rejectExternal(`Configured remote "${remoteName}" overrides uploadpack/receivepack.`)
  }

  const remoteUrls = async (remoteName: string): Promise<string[] | null> => {
    const out = await probe([
      'remote',
      'get-url',
      '--all',
      ...(spec.mode === 'push' ? ['--push'] : []),
      '--',
      remoteName,
    ])
    if (out === null) return null
    const urls = out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    if (!urls.length) rejectExternal(`Configured remote "${remoteName}" has no usable URL.`)
    await assertRemoteConfigSafe(remoteName)
    return urls
  }

  const defaultRemote = async (): Promise<string> => {
    const branch = (await probe(['symbolic-ref', '--short', 'HEAD']))?.trim()
    if (spec.mode === 'push') {
      const candidates = [
        ...(branch ? [`branch.${branch}.pushRemote`] : []),
        'remote.pushDefault',
        ...(branch ? [`branch.${branch}.remote`] : []),
      ]
      for (const key of candidates) {
        const value = (await probe(['config', '--get', key]))?.trim()
        if (value) return value
      }
      return 'origin'
    }
    if (branch) {
      const value = (await probe(['config', '--get', `branch.${branch}.remote`]))?.trim()
      if (value) return value
    }
    return 'origin'
  }

  const namedRemotes = new Set<string>()
  if (spec.useAllRemotes) {
    const list = (await probe(['remote'])) ?? ''
    for (const line of list.split(/\r?\n/)) {
      const name = line.trim()
      if (name) namedRemotes.add(name)
    }
  }
  if (spec.useDefaultRemote) namedRemotes.add(await defaultRemote())
  if (spec.remoteGroups?.length) {
    for (const group of spec.remoteGroups) {
      const expanded = (await probe(['config', '--get', `remotes.${group}`]))?.trim()
      if (expanded) {
        for (const item of expanded.split(/\s+/)) if (item) namedRemotes.add(item)
      } else {
        namedRemotes.add(group)
      }
    }
  }

  for (const name of namedRemotes) {
    const urls = await remoteUrls(name)
    if (!urls) rejectExternal(`Configured remote "${name}" is not available.`)
    for (const url of urls) checkUrl(url)
  }

  for (const target of spec.explicit) {
    const urls = await remoteUrls(target)
    if (urls) {
      for (const url of urls) checkUrl(url)
    } else {
      checkUrl(target)
    }
  }

  if (spec.checkSubmoduleConfig) {
    const submoduleUrls: string[] = []
    for (const configArgs of [
      ['config', '--file', '.gitmodules', '--get-regexp', '^submodule\\..*\\.url$'],
      ['config', '--get-regexp', '^submodule\\..*\\.url$'],
    ]) {
      const out = await probe(configArgs)
      if (!out) continue
      for (const line of out.split(/\r?\n/)) {
        const space = line.indexOf(' ')
        const url = space > 0 ? line.slice(space + 1).trim() : ''
        if (url) submoduleUrls.push(url)
      }
    }
    let hasRelativeSubmodule = false
    for (const url of submoduleUrls) {
      if (url.startsWith('./') || url.startsWith('../')) {
        hasRelativeSubmodule = true
        continue
      }
      checkUrl(url)
    }
    if (hasRelativeSubmodule || submoduleUrls.length === 0) {
      const fallback = await remoteUrls(await defaultRemote())
      if (fallback) for (const url of fallback) checkUrl(url)
    }
  }

  return hasNetworkRemote
}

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
        rejectExternal('This operation requires the current active session turn.')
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
      if (!isObject(call.arguments)) rejectExternal('Expected structured arguments.')
      const args = call.arguments
      if (call.tool === 'feishu') {
        const tool = feishuActions.get(String(args.operation))
        if (!tool) rejectExternal('Unknown Feishu operation.')
        const { operation: _, ...input } = args
        assertAllowedKeys(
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
          rejectExternal('A message of at most 16384 characters is required.')
        return feishu(
          { ...call, namespace: AGY_EXTERNAL_NAMESPACE, tool, arguments: input },
          context,
        )
      }
      if (call.tool !== 'git' && call.tool !== 'github')
        rejectExternal('Unknown Antigravity external tool.')

      const input = parseCommandInput(args)
      const parsedGit = call.tool === 'git' ? validateGitArgv(input.argv) : null
      const parsedGh = call.tool === 'github' ? validateGithubArgv(input.argv) : null

      const launcher = agent()
      if (!launcher)
        return clientToolFailure('disabled', 'The device external command service is unavailable.')
      const { thread } = await tree.read(threadId, false)
      const cwd = typeof thread.cwd === 'string' && isAbsolute(thread.cwd) ? thread.cwd : null
      if (!cwd || thread.ephemeral)
        rejectExternal('This session has no eligible working directory.')
      current()

      const workDir = resolveSessionDirectory(cwd, input.directory)
      const base = baseEnvironment()
      const localEnv = cleanLocalEnvironment(base)

      if (parsedGh) {
        const comment = await ghCommentTarget(
          input.argv,
          base,
          workDir,
          executableOnPath('git', base),
        )
        if (comment && !launcher.agyGithubCommentAllowed(threadId, comment))
          return clientToolFailure(
            'forbidden',
            GITHUB_INBOX_REPLY,
            LITCH_TOOL_REASON.githubInboxReply,
          )
      }

      return await launcher.withAgyGithub(threadId, base, current, async (scope) => {
        const env = { ...scope.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' }
        if (scope.managed) prepareGithubCommandEnvironment(env, scope.ghPath, base, false)
        const redactionEnvs = [base, scope.env, env]

        const run = async (
          bin: string,
          argv: string[],
          runEnv: NodeJS.ProcessEnv,
        ): Promise<{ stdout: string; stderr: string } | ClientToolCallResponse> => {
          current()
          try {
            return await exec(bin, argv, {
              cwd: workDir,
              env: runEnv,
              timeout: 90_000,
              maxBuffer: 256 * 1024,
              signal,
              windowsHide: true,
            })
          } catch (error) {
            if (signal.aborted)
              return clientToolFailure(
                'failed',
                'The turn ended before the tool returned. Check the remote before retrying a write.',
              )
            const failure = error as ExecFailure
            if (typeof failure.code === 'number') {
              const combined = [failure.stdout ?? '', failure.stderr ?? '']
                .filter(Boolean)
                .join('\n')
              const clean = redactCommandOutput(combined, ...redactionEnvs)
              return clientToolFailure(
                'failed',
                clean
                  ? `Command exited with status ${failure.code}:\n${clean}`
                  : `Command exited with status ${failure.code}.`,
              )
            }
            if (failure.killed || failure.code === 'ETIMEDOUT')
              return clientToolFailure(
                'failed',
                'The command timed out. Check the remote before retrying a write.',
              )
            throw error
          }
        }

        if (parsedGh) {
          assertManagedGithubTargets(parsedGh, scope.managed)
          const executable = scope.managed ? scope.ghPath : executableOnPath('gh', base)
          if (!executable) rejectExternal('GitHub CLI is not available on this device.')
          const prefix = scope.managed ? (scope.ghArgs ?? []) : []
          const result = await run(
            prefix.length ? process.execPath : executable,
            [...prefix, ...input.argv],
            env,
          )
          if ('success' in result) return result
          const cleanOut = redactCommandOutput(result.stdout, ...redactionEnvs)
          const cleanErr = redactCommandOutput(result.stderr, ...redactionEnvs)
          return success({
            exit_code: 0,
            output: cleanOut || cleanErr,
            ...(cleanOut && cleanErr ? { stderr: cleanErr } : {}),
          })
        }

        if (!parsedGit) rejectExternal('Unknown operation.')
        const executable = executableOnPath('git', base)
        if (!executable) rejectExternal('Git is not available on this device.')
        const remoteSpec = extractGitRemoteSpec(parsedGit.subcommand, parsedGit.subArgs)
        let useManagedEnv = false
        if (remoteSpec.kind === 'remotes') {
          if (remoteSpec.cloneTargetDir)
            assertNewPathInsideSession(cwd, workDir, remoteSpec.cloneTargetDir)
          useManagedEnv = await resolveGitRemoteEnvironment(
            remoteSpec,
            executable,
            workDir,
            localEnv,
            scope.managed,
            signal,
            current,
          )
        }
        const result = await run(
          executable,
          [...GIT_SAFE_OPTIONS, ...input.argv],
          useManagedEnv ? env : localEnv,
        )
        if ('success' in result) return result
        const combined = [result.stdout, result.stderr].filter(Boolean).join('\n')
        return success({
          exit_code: 0,
          output: redactCommandOutput(combined, ...redactionEnvs),
        })
      })
    } catch (error) {
      if (error instanceof AgyExternalRejected) return clientToolFailure('invalid', error.message)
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
