import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ISOLATED_SKILLS,
  RESTRICTED_RULES,
  SKILL_ISOLATION_CAPABILITY,
} from '../../protocol/src/restricted-rules.mjs'
import type { Ask } from './dialect.mjs'
import type { RestrictedSessionSpec } from './restricted-session.mjs'
import { supportsAgyCapability } from './session-permissions.mjs'
import { composeRules, rulesFingerprint } from './session-rules.mjs'
import { PrincipalPolicyError } from './turn-principal-policy.mjs'
import { isObject } from './wire.mjs'

function invalid(reason: string): never {
  throw new PrincipalPolicyError('PRINCIPAL_POLICY_INVALID', reason)
}

// 在设备侧以只读文件描述符取有界快照。不装插件、不执行内联命令、不让引擎得到源目录的写权限。
function skillSnapshot(spec: RestrictedSessionSpec): string[] {
  let budget = 256 * 1024
  const entries: string[] = []
  for (const root of spec.skillDirs ?? []) {
    if (realpathSync(root) !== resolve(root)) invalid('Linked skill roots are forbidden.')
    const children = readdirSync(root, { withFileTypes: true })
    if (children.length > 2048 || children.some((c) => c.isSymbolicLink()))
      invalid('Invalid skill root.')
    const dirs = children.some((c) => c.name === 'SKILL.md')
      ? [root]
      : children
          .filter((c) => c.isDirectory() && !c.name.startsWith('.'))
          .map((c) => join(root, c.name))
          .sort()
    for (const dir of dirs) {
      const file = join(dir, 'SKILL.md')
      if (realpathSync(dir) !== resolve(dir)) invalid('Linked skill directories are forbidden.')
      let fd: number
      try {
        fd = openSync(
          file,
          constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
        )
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
      try {
        const stat = fstatSync(fd)
        if (!stat.isFile() || stat.nlink !== 1 || realpathSync(file) !== file || stat.size > budget)
          invalid('Invalid or oversized SKILL.md.')
        const body = readFileSync(fd, 'utf8')
        budget -= Buffer.byteLength(body)
        if (budget < 0 || !body.trim()) invalid('Invalid skill snapshot.')
        entries.push('<skill name=' + JSON.stringify(basename(dir)) + '>\n' + body + '\n</skill>')
      } finally {
        closeSync(fd)
      }
    }
  }
  return entries
}

// 不改进程级 extraRoots，也不改用户的配置。原生 Codex 的 skills.config 按 SKILL.md 绝对路径匹配。
async function disabledCodexSkills(cwd: string, ask: Ask) {
  const result = await ask('skills/list', { cwds: [cwd], forceReload: true })
  const row =
    isObject(result) && Array.isArray(result.data) && result.data.length === 1
      ? result.data[0]
      : null
  if (
    !isObject(row) ||
    row.cwd !== cwd ||
    !Array.isArray(row.skills) ||
    !Array.isArray(row.errors) ||
    row.errors.length
  )
    invalid('Cannot verify the complete Codex skill catalog.')
  return row.skills
    .map((skill: unknown) => {
      if (!isObject(skill) || typeof skill.path !== 'string') invalid('Invalid Codex skill path.')
      const path = skill.path.startsWith('file:') ? fileURLToPath(skill.path) : skill.path
      if (!isAbsolute(path)) invalid('Invalid Codex skill path.')
      return { path, enabled: false }
    })
    .sort((a, b) => a.path.localeCompare(b.path))
}

export async function restrictedRules(
  spec: RestrictedSessionSpec,
  harness: string,
  native: boolean,
  ask: Ask,
  runtime?: Record<string, unknown> | null,
) {
  const isolated = spec.isolateUserSkills === true || spec.skillDirs !== undefined
  if (isolated && !native) {
    const supported =
      harness === 'agy'
        ? await supportsAgyCapability(runtime, SKILL_ISOLATION_CAPABILITY, ask)
        : harness === 'claude-code' &&
          runtime?.engine === harness &&
          Array.isArray(runtime.capabilities) &&
          runtime.capabilities.includes(SKILL_ISOLATION_CAPABILITY)
    if (!supported) invalid('This harness cannot isolate skills.')
  }
  const skills = spec.skillDirs?.length ? skillSnapshot(spec) : []
  const disabled = isolated && native ? await disabledCodexSkills(spec.cwd, ask) : undefined
  const fingerprint = rulesFingerprint({
    rules: spec.rules,
    revision: spec.revision,
    skillDirs: spec.skillDirs,
    isolated,
    skills,
    disabled,
  })
  const instructions = composeRules([
    spec.rules ?? '',
    ...(isolated ? ['Use only the following approved skills for this session.', ...skills] : []),
  ])
  return {
    fingerprint,
    apply(params: Record<string, unknown>, resume = false): Record<string, unknown> {
      if (!instructions) return params
      if (native) {
        // 原生 Codex 会丢弃没有函数的命名空间，直接走与经理工具相同的开发者指令拼接点。
        return {
          ...params,
          developerInstructions: instructions,
          ...(disabled
            ? {
                config: {
                  'skills.config': disabled,
                  'features.skill_search': false,
                  'features.plugins': false,
                },
              }
            : {}),
        }
      }
      if (resume && !Array.isArray(params.dynamicTools)) return params
      const tools = Array.isArray(params.dynamicTools)
        ? params.dynamicTools.filter(
            (t) => t?.name !== RESTRICTED_RULES && t?.name !== ISOLATED_SKILLS,
          )
        : []
      return {
        ...params,
        dynamicTools: [
          ...tools,
          {
            type: 'namespace',
            description: 'Restricted session',
            name: isolated ? ISOLATED_SKILLS : RESTRICTED_RULES,
            instructions,
            tools: [],
          },
        ],
      }
    },
  }
}
