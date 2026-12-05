import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  GITHUB_GUARD_ENVIRONMENT,
  GITHUB_HOST_SETTINGS,
  GITHUB_TOKEN_KEYS,
} from '../../../shared/src/device-github-environment.mjs'
import { shellQuoteGithubHelper } from './secrets-agent-helper.mjs'

export function agentCommandShim(
  directory: string,
  mode: 'git' | 'gh' | 'lark-cli',
  adapter: string,
): string {
  const cli = fileURLToPath(new URL('./device-agent-command.mjs', import.meta.url))
  const command = [adapter, 'agent-command', directory, process.execPath, cli, mode]
  return process.platform === 'win32'
    ? `@echo off\r\n${command.map((value) => `"${value.replaceAll('%', '%%')}"`).join(' ')} %*\r\n`
    : `#!/bin/sh\nexec ${command.map(shellQuoteGithubHelper).join(' ')} "$@"\n`
}

/** Bash 读完 login profile 再加载 BASH_ENV。只在设备确认当前线程要注入时改凭据环境。 */
export function agentBashEnvironment(directory: string, node = process.execPath): string {
  const cli = fileURLToPath(new URL('./device-agent-command.mjs', import.meta.url))
  const q = shellQuoteGithubHelper
  return [
    `if [ "${'${'}${GITHUB_GUARD_ENVIRONMENT}:-}" != 1 ]; then`,
    `  if ! ${q(node)} ${q(cli)} github-probe </dev/null >/dev/null 2>&1; then`,
    '    unset BASH_ENV',
    '    return 0',
    '  fi',
    ...Object.entries(GITHUB_HOST_SETTINGS).map(
      ([name, alias]) =>
        `  if [ "${'${'}${name}+set}" = set ]; then export ${alias}="$${name}"; else unset ${alias}; fi`,
    ),
    'fi',
    `export ${GITHUB_GUARD_ENVIRONMENT}=1`,
    `export GH_CONFIG_DIR=${q(join(directory, 'github-identity-required', 'config'))}`,
    'export GH_PROMPT_DISABLED=1 GIT_ALLOW_PROTOCOL=file',
    `unset ${GITHUB_TOKEN_KEYS.join(' ')}`,
    `export PATH=${q(directory)}${'${PATH:+:$PATH}'}`,
    '',
  ].join('\n')
}
