// Go 入口已恢复宿主 PATH 并取得席位；这里只处理可能需要设备凭据的命令。

import { spawn } from 'node:child_process'
import { accessSync, constants, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  deviceFeishuEnvironment,
  deviceGithubEnvironment,
  deviceGithubInjected,
  GITHUB_GUARD_ENVIRONMENT,
  GITHUB_HOST_SETTINGS,
  GITHUB_TOKEN_KEYS,
  githubThreadVariable,
  THREAD_ID_FILE_VARIABLE,
  threadIdFromFile,
} from '../../../shared/src/device-github-environment.mjs'
import { GITHUB_INBOX_REPLY, ghCommentTarget } from './github-comment-target.mjs'

export function executableOnPath(name: string, env: NodeJS.ProcessEnv): string | undefined {
  const path = env.PATH ?? env.Path ?? ''
  const names = process.platform === 'win32' ? [`${name}.exe`] : [name]
  for (const directory of path.split(delimiter)) {
    if (!isAbsolute(directory)) continue
    for (const candidate of names) {
      try {
        const target = realpathSync(join(directory, candidate))
        accessSync(target, process.platform === 'win32' ? constants.R_OK : constants.X_OK)
        if (statSync(target).isFile()) return target
      } catch {
        // 宿主目录已不存在，找下一个。
      }
    }
  }
}

/** 命令所在会话：各 harness 给命令的会话号变量不同（与 Go 入口 agentHasGithubContext 一致）。 */
export function githubCommandThread(env: NodeJS.ProcessEnv): string | undefined {
  const harness = env.LITCH_DEVICE_GITHUB_HARNESS
  if (!harness) return undefined
  const variable = githubThreadVariable(harness)
  return (
    env[variable] ||
    (variable === 'LITCH_THREAD_ID' ? threadIdFromFile(env[THREAD_ID_FILE_VARIABLE]) : undefined)
  )
}

/** Git 的 HTTPS 传输会直接读取 ~/.netrc，可能不调用设备的凭据助手。 */
function isolateGithubCommandHome(env: NodeJS.ProcessEnv, ghPath: string): void {
  const hostHome = env.HOME || env.USERPROFILE || homedir()
  const privateHome = dirname(ghPath)
  // 留下普通 Git 设置（如提交作者），但不让 curl 读取宿主的 .netrc。
  if (env.GIT_CONFIG_GLOBAL === undefined) {
    const global = join(privateHome, 'git-global-includes')
    const files = [
      join(env.XDG_CONFIG_HOME || join(hostHome, '.config'), 'git', 'config'),
      join(hostHome, '.gitconfig'),
    ].filter((name) => isAbsolute(name) && !/[\r\n]/.test(name))
    writeFileSync(
      global,
      `[include]\n${files.map((name) => `\tpath = ${JSON.stringify(name)}\n`).join('')}`,
      { mode: 0o600 },
    )
    env.GIT_CONFIG_GLOBAL = global
  }
  env.HOME = privateHome
  env.USERPROFILE = privateHome
  env.NETRC = join(privateHome, '.netrc')
}

/** shell 入口和设备直接执行共用同一套租约环境。 */
export function prepareGithubCommandEnvironment(
  childEnv: NodeJS.ProcessEnv,
  ghPath: string,
  env: NodeJS.ProcessEnv,
  guarded: boolean,
): void {
  isolateGithubCommandHome(childEnv, ghPath)
  for (const name of Object.keys(childEnv))
    if (GITHUB_TOKEN_KEYS.includes(name.toUpperCase())) delete childEnv[name]
  childEnv.GH_PROMPT_DISABLED = '1'
  childEnv.GH_CONFIG_DIR = join(dirname(ghPath), 'no-host-gh')
  const allowed = guarded
    ? childEnv[GITHUB_HOST_SETTINGS.GIT_ALLOW_PROTOCOL]
    : env.GIT_ALLOW_PROTOCOL
  if (allowed !== undefined)
    childEnv.GIT_ALLOW_PROTOCOL = ['https', 'file']
      .filter((protocol) => allowed.split(':').includes(protocol))
      .join(':')
}

/** 设备明确确认是宿主会话时，恢复入口保存的宿主设置。 */
export function restoreGithubHostEnvironment(env: NodeJS.ProcessEnv): void {
  for (const [name, saved] of Object.entries(GITHUB_HOST_SETTINGS)) {
    if (env[saved] === undefined) delete env[name]
    else env[name] = env[saved]
    delete env[saved]
  }
}

/** lark-cli：绑了飞书应用的会话用设备给的 sidecar 版和代理；没绑的用宿主自己装的 */
async function runLark(args: string[]): Promise<void> {
  const env = { ...process.env }
  const harness = env.LITCH_DEVICE_GITHUB_HARNESS
  const thread = githubCommandThread(env)
  const scope = harness && thread ? await deviceFeishuEnvironment(harness, thread, env) : null
  if (scope?.state === 'error') {
    process.stderr.write(`lark-cli: ${scope.message}\n`)
    process.exitCode = 1
    return
  }
  const lease = scope?.state === 'lease' ? scope : null
  const bin = lease?.larkPath ?? executableOnPath('lark-cli', env)
  if (!bin) {
    lease?.release()
    process.stderr.write('lark-cli: executable not found\n')
    process.exitCode = 127
    return
  }
  const child = spawn(bin, args, { stdio: 'inherit', env: lease?.env ?? env, windowsHide: true })
  child.once('error', () => {
    lease?.release()
    process.exitCode = 1
  })
  child.once('exit', (code) => {
    lease?.release()
    process.exitCode = code ?? 1
  })
}

async function run(): Promise<void> {
  const [, , mode, ...args] = process.argv
  if (mode === 'lark-cli') return runLark(args)
  const env = { ...process.env }
  const harness = env.LITCH_DEVICE_GITHUB_HARNESS
  const thread = githubCommandThread(env)
  const guarded = env[GITHUB_GUARD_ENVIRONMENT] === '1'
  if (mode === 'github-probe') {
    process.exitCode =
      harness &&
      thread &&
      env.LITCH_DEVICE_SOCKET &&
      (await deviceGithubInjected(harness, thread, env.LITCH_DEVICE_SOCKET))
        ? 0
        : 1
    return
  }
  if (mode !== 'gh' && mode !== 'git') return
  const comment =
    mode === 'gh' && thread && (harness === 'claude-code' || harness === 'codex')
      ? await ghCommentTarget(args, env, process.cwd(), executableOnPath('git', env))
      : null
  const scope =
    harness && thread
      ? await deviceGithubEnvironment(harness, thread, env, comment ?? undefined)
      : { state: 'error' as const, code: 'github_agent_context_missing' }
  if (scope.state === 'error' && scope.code === 'github_use_external_write') {
    process.stderr.write(`gh: ${GITHUB_INBOX_REPLY}\n`)
    process.exitCode = 1
    return
  }
  if (scope.state === 'error' && (guarded || ('protected' in scope && scope.protected))) {
    process.stderr.write(
      `${mode}: ${scope.code}: Litch could not verify the session GitHub identity. Retry from the managed session. System credentials are blocked.\n`,
    )
    process.exitCode = 1
    return
  }
  const lease = scope.state === 'lease' ? scope : null
  const bin = mode === 'gh' && lease ? lease.ghPath : executableOnPath(mode, env)
  if (!bin) {
    lease?.release()
    process.stderr.write(`${mode}: executable not found\n`)
    process.exitCode = 127
    return
  }
  // Windows 的二次批处理会改写参数。用 Node 入口直接驱动设备生成的 gh 助手。
  const script = process.platform === 'win32' && mode === 'gh' && extname(bin) === '.cmd'
  const childEnv = lease?.env ?? env
  if (lease) {
    try {
      prepareGithubCommandEnvironment(childEnv, lease.ghPath, env, guarded)
    } catch {
      lease.release()
      process.stderr.write(
        `${mode}: github_agent_unavailable: Litch could not isolate the GitHub command environment.\n`,
      )
      process.exitCode = 1
      return
    }
  } else if (guarded) {
    // 只有设备明确改为宿主会话时，才还原这条 shell 尚能保留的原配置。
    restoreGithubHostEnvironment(childEnv)
  }
  const command = script ? process.execPath : bin
  const commandArgs = script && lease?.ghArgs ? [...lease.ghArgs, ...args] : args
  const child = spawn(command, commandArgs, {
    stdio: 'inherit',
    env: childEnv,
    windowsHide: true,
  })
  child.once('error', () => {
    lease?.release()
    process.exitCode = 1
  })
  child.once('exit', (code, signal) => {
    lease?.release(signal !== null)
    process.exitCode = code ?? 1
  })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  void run().catch(() => {
    process.exitCode = 1
  })
}
