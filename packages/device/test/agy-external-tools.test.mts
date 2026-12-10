import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import test from 'node:test'
import type { ClientToolCallResponse } from '../../protocol/src/client-tools.mjs'
import { AGY_EXTERNAL_NAMESPACE } from '../../protocol/src/client-tools-agy-external.mjs'
import { DeviceTools, declareDeviceTools } from '../src/device-tools.mjs'
import {
  assertManagedGithubTargets,
  classifyRemoteUrl,
  parseCommandInput,
  resolveSessionDirectory,
  validateGitArgv,
  validateGithubArgv,
} from '../src/external/agy-external-guards.mjs'
import { agyExternalTool, redactCommandOutput } from '../src/external/agy-external-tools.mjs'
import type { DeviceAgentLaunch } from '../src/external/device-agent-launch.mjs'
import { ghCommentTarget } from '../src/external/github-comment-target.mjs'
import type { SessionTree } from '../src/session-tree.mjs'

function parseOk(response: ClientToolCallResponse): Record<string, unknown> {
  assert.equal(response.success, true, JSON.stringify(response.contentItems))
  const text = response.contentItems[0]?.type === 'inputText' ? response.contentItems[0].text : ''
  return JSON.parse(text) as Record<string, unknown>
}

function errorText(response: ClientToolCallResponse): string {
  assert.equal(response.success, false, JSON.stringify(response.contentItems))
  return response.contentItems[0]?.type === 'inputText' ? response.contentItems[0].text : ''
}

test('受控命令参数校验：只接受 { directory?, argv }，拒绝空数组、未知字段与 NUL', () => {
  assert.deepEqual(parseCommandInput({ argv: ['status'] }), { argv: ['status'] })
  assert.deepEqual(parseCommandInput({ directory: 'litch', argv: ['push', 'origin', '--tags'] }), {
    directory: 'litch',
    argv: ['push', 'origin', '--tags'],
  })
  for (const invalid of [
    { operation: 'push', remote: 'origin' },
    { argv: [] },
    { argv: 'status' },
    { argv: ['status', 1] },
    { argv: ['ok\0bad'] },
    { argv: ['status'], extra: true },
    { directory: '', argv: ['status'] },
    { directory: 'bad\0dir', argv: ['status'] },
    { argv: Array.from({ length: 129 }, () => 'a') },
  ])
    assert.throws(() => parseCommandInput(invalid as Record<string, unknown>))
})

test('Git 护栏拦截全部危险选项与 ext::，放行原生标签、删远端分支等参数', () => {
  assert.deepEqual(validateGitArgv(['tag', '-a', 'v1.0.0', '-m', 'release']), {
    subcommand: 'tag',
    subArgs: ['-a', 'v1.0.0', '-m', 'release'],
  })
  assert.deepEqual(validateGitArgv(['push', 'origin', '--tags']), {
    subcommand: 'push',
    subArgs: ['origin', '--tags'],
  })
  assert.deepEqual(validateGitArgv(['push', 'origin', ':feature/old']), {
    subcommand: 'push',
    subArgs: ['origin', ':feature/old'],
  })
  assert.deepEqual(validateGitArgv(['push', 'origin', '--delete', 'feature/old']), {
    subcommand: 'push',
    subArgs: ['origin', '--delete', 'feature/old'],
  })
  assert.deepEqual(validateGitArgv(['-P', 'log', '-n', '5']), {
    subcommand: 'log',
    subArgs: ['-n', '5'],
  })
  // 子命令之后的 -c / -C 不应误杀
  assert.equal(validateGitArgv(['branch', '-c', 'a', 'b']).subcommand, 'branch')
  assert.equal(validateGitArgv(['diff', '-C', 'HEAD~1']).subcommand, 'diff')

  for (const dangerous of [
    ['-c', 'core.hooksPath=/tmp/evil', 'status'],
    ['-ccore.sshCommand=evil', 'fetch'],
    ['--config-env=core.hooksPath=HOOKS', 'status'],
    ['--config-env', 'core.hooksPath=HOOKS', 'status'],
    ['--exec-path=/tmp/bin', 'status'],
    ['--exec-path', 'status'],
    ['--git-dir=/tmp/.git', 'status'],
    ['--git-dir', '/tmp/.git', 'status'],
    ['--work-tree=/tmp', 'status'],
    ['--namespace=ns', 'status'],
    ['-C', '/tmp', 'status'],
    ['-C/tmp', 'status'],
    ['fetch', '--upload-pack=/bin/sh', 'origin'],
    ['fetch', '--upload-pack', '/bin/sh', 'origin'],
    ['push', '--receive-pack=/bin/sh', 'origin', 'main'],
    ['push', '--receive-pack', '/bin/sh', 'origin', 'main'],
    ['ls-remote', 'ext::sh -c id'],
    ['fetch', 'EXT::fixture'],
    ['clone', '-c', 'core.hooksPath=/tmp', 'https://github.com/a/b.git'],
    ['clone', '--config=core.hooksPath=/tmp', 'https://github.com/a/b.git'],
    ['clone', '-u', '/bin/sh', 'https://github.com/a/b.git'],
    ['archive', '--exec=/bin/sh', '--remote=origin', 'HEAD'],
    ['remote-ext', 'fixture'],
  ])
    assert.throws(() => validateGitArgv(dangerous), JSON.stringify(dangerous))
})

test('远端 URL 分类与托管身份边界：托管仅限 https://github.com，本地仓归 local', () => {
  assert.equal(classifyRemoteUrl('https://github.com/example/repo.git', true), 'remote')
  assert.equal(classifyRemoteUrl('/tmp/bare.git', true), 'local')
  assert.equal(classifyRemoteUrl('file:///tmp/bare.git', true), 'local')
  assert.equal(classifyRemoteUrl('./bare.git', true), 'local')
  assert.equal(classifyRemoteUrl('https://gitlab.example/org/repo.git', false), 'remote')
  assert.equal(classifyRemoteUrl('git@github.com:org/repo.git', false), 'remote')

  for (const deniedManaged of [
    'https://evil.example/org/repo.git',
    'http://github.com/org/repo.git',
    'https://github.com:8443/org/repo.git',
    'git@github.com:org/repo.git',
    'ssh://git@github.com/org/repo.git',
  ])
    assert.throws(() => classifyRemoteUrl(deniedManaged, true), deniedManaged)

  for (const deniedAlways of [
    'https://user:pass@github.com/org/repo.git',
    'https://user@github.com/org/repo.git',
    'ext::sh -c id',
    'ftp://github.com/org/repo.git',
    'git://github.com/org/repo.git',
    'not-a-valid-remote',
  ])
    assert.throws(() => classifyRemoteUrl(deniedAlways, false), deniedAlways)
})

test('GitHub CLI 护栏：禁止认证泄露/变更和托管模式非 github.com 主机，放行原生子命令', () => {
  assert.equal(validateGithubArgv(['run', 'list', '--limit', '5']).subcommand, 'run')
  assert.equal(validateGithubArgv(['workflow', 'view', 'ci.yml']).subcommand, 'workflow')
  assert.equal(validateGithubArgv(['release', 'view', 'v1.0.0']).subcommand, 'release')
  assert.equal(validateGithubArgv(['auth', 'status']).subcommand, 'auth')

  for (const blocked of [
    ['auth', 'token'],
    ['auth', 'login'],
    ['auth', 'logout'],
    ['auth', 'switch'],
    ['auth', 'refresh'],
    ['auth', 'setup-git'],
    ['auth', 'status', '-t'],
    ['auth', 'status', '-at'],
    ['auth', 'status', '--show-token'],
    ['auth', 'status', '--show-token=true'],
    ['pr', 'list', '--show-token'],
  ])
    assert.throws(() => validateGithubArgv(blocked), JSON.stringify(blocked))

  // 托管身份下限制非 github.com 的 hostname / repo / api URL
  for (const foreign of [
    ['api', '--hostname', 'evil.example', 'user'],
    ['api', '--hostname=evil.example', 'user'],
    ['auth', 'status', '-h', 'evil.example'],
    ['auth', 'status', '-hevil.example'],
    ['pr', 'list', '-R', 'evil.example/org/repo'],
    ['issue', 'view', '1', '--repo=https://evil.example/org/repo'],
    ['api', 'https://evil.example/repos/a/b'],
    ['api', 'http://api.github.com/user'],
  ]) {
    const parsed = validateGithubArgv(foreign)
    assert.throws(() => assertManagedGithubTargets(parsed, true), JSON.stringify(foreign))
    // 非托管宿主会话放行企业主机
    assert.doesNotThrow(() => assertManagedGithubTargets(parsed, false), JSON.stringify(foreign))
  }

  for (const okManaged of [
    ['api', '--hostname', 'github.com', 'user'],
    ['auth', 'status', '-h', 'github.com'],
    ['pr', 'list', '-R', 'github.com/org/repo'],
    ['api', 'https://api.github.com/repos/org/repo/releases'],
  ]) {
    const parsed = validateGithubArgv(okManaged)
    assert.doesNotThrow(() => assertManagedGithubTargets(parsed, true), JSON.stringify(okManaged))
  }
})

test('目录边界校验阻止 ..、符号链接逃逸、不存在目录与普通文件', (t) => {
  const outer = mkdtempSync(join(tmpdir(), 'agy-dir-guard-'))
  t.after(() => rmSync(outer, { recursive: true, force: true }))
  const sessionCwd = join(outer, 'workspace')
  const subRepo = join(sessionCwd, 'litch')
  const secretDir = join(outer, 'outside')
  const plainFile = join(sessionCwd, 'note.txt')
  mkdirSync(subRepo, { recursive: true })
  mkdirSync(secretDir, { recursive: true })
  writeFileSync(plainFile, 'hello\n')
  if (process.platform !== 'win32') symlinkSync(secretDir, join(sessionCwd, 'escape-link'))

  assert.equal(resolveSessionDirectory(sessionCwd), realpathSync(sessionCwd))
  assert.equal(resolveSessionDirectory(sessionCwd, 'litch'), realpathSync(subRepo))
  assert.equal(resolveSessionDirectory(sessionCwd, subRepo), realpathSync(subRepo))

  assert.throws(() => resolveSessionDirectory(sessionCwd, '..'))
  assert.throws(() => resolveSessionDirectory(sessionCwd, '../outside'))
  assert.throws(() => resolveSessionDirectory(sessionCwd, secretDir))
  assert.throws(() => resolveSessionDirectory(sessionCwd, 'missing'))
  assert.throws(() => resolveSessionDirectory(sessionCwd, 'note.txt'))
  if (process.platform !== 'win32')
    assert.throws(() => resolveSessionDirectory(sessionCwd, 'escape-link'))
})

test('收件箱回帖门禁解析器：覆盖 issue/pr comment、pr review 及 gh api 显式/隐式写路径，放行只读 GET', async (t) => {
  const repoDir = mkdtempSync(join(tmpdir(), 'agy-gh-target-'))
  t.after(() => rmSync(repoDir, { recursive: true, force: true }))
  execFileSync('git', ['-C', repoDir, 'init', '-q'])
  execFileSync('git', [
    '-C',
    repoDir,
    'remote',
    'add',
    'origin',
    'https://github.com/Example/Repo.git',
  ])

  const detect = (argv: string[]) => ghCommentTarget(argv, {}, repoDir, 'git')

  assert.deepEqual(await detect(['issue', 'comment', '42', '-b', 'hi']), {
    repo: 'example/repo',
    number: '42',
    action: 'issue_comment',
  })
  assert.deepEqual(await detect(['pr', 'review', '#42', '--comment', '-b', 'lgtm']), {
    repo: 'example/repo',
    number: '42',
    action: 'pr_comment',
  })
  assert.deepEqual(
    await detect(['api', 'repos/Example/Repo/issues/42/comments', '-f', 'body=hi']),
    {
      repo: 'example/repo',
      number: '42',
      action: 'issue_comment',
    },
  )
  assert.deepEqual(
    await detect(['api', '/repos/{owner}/{repo}/pulls/42/comments', '--raw-field=body=hi']),
    { repo: 'example/repo', number: '42', action: 'pr_comment' },
  )
  assert.deepEqual(
    await detect(['api', 'repos/:owner/:repo/pulls/42/reviews', '-F', 'event=COMMENT']),
    { repo: 'example/repo', number: '42', action: 'pr_comment' },
  )
  assert.deepEqual(
    await detect(['api', '-X', 'POST', 'repos/Example/Repo/pulls/42/comments/99/replies']),
    { repo: 'example/repo', number: '42', action: 'pr_comment' },
  )
  assert.deepEqual(
    await detect(['api', 'repos/Example/Repo/issues/42/comments', '--input', 'body.json']),
    { repo: 'example/repo', number: '42', action: 'issue_comment' },
  )
  // 只读 GET 与非评论路径放行
  assert.equal(await detect(['api', 'repos/Example/Repo/issues/42/comments']), null)
  assert.equal(
    await detect([
      'api',
      '--method',
      'GET',
      '-f',
      'per_page=10',
      'repos/Example/Repo/issues/42/comments',
    ]),
    null,
  )
  assert.equal(await detect(['api', 'repos/Example/Repo/releases', '-f', 'tag_name=v1']), null)
  assert.equal(await detect(['pr', 'view', '42']), null)
})

test('受控 git/github 端到端透传：支持 tag/push --tags/删远端分支/子目录与 gh run/release，且脱敏输出', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-external-e2e-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const sessionCwd = join(root, 'workspace')
  const subRepo = join(sessionCwd, 'subrepo')
  const bare = join(root, 'bare.git')
  const fakeGhDir = join(root, 'fake-gh')
  mkdirSync(subRepo, { recursive: true })
  mkdirSync(bare, { recursive: true })
  mkdirSync(fakeGhDir, { recursive: true })

  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-C', dir, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: join(root, 'empty.gitconfig'),
      },
    }).trim()

  git(bare, 'init', '--bare', '-q')
  git(subRepo, 'init', '-q')
  git(subRepo, 'checkout', '-qb', 'main')
  git(
    subRepo,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--allow-empty',
    '-qm',
    'initial',
  )
  git(subRepo, 'remote', 'add', 'sandbox', bare)
  git(subRepo, 'remote', 'add', 'evil', 'https://evil.example/org/repo.git')
  git(subRepo, 'remote', 'add', 'gh', 'https://github.com/Example/Repo.git')

  // 安装一个会破坏结果的 pre-push hook，验证设备侧 core.hooksPath 彻底禁用了钩子
  if (process.platform !== 'win32') {
    const hookMarker = join(root, 'hook-ran')
    writeFileSync(
      join(subRepo, '.git', 'hooks', 'pre-push'),
      `#!/bin/sh\ntouch "${hookMarker}"\nexit 1\n`,
      { mode: 0o700 },
    )
  }

  // 用 Node 脚本作为托管假 gh，跨平台可测且验证参数与脱敏
  const fakeGhScript = join(fakeGhDir, 'fake-gh.mjs')
  const fakeSecret = 'ghp_1234567890abcdefghijklmnop'
  const fakeEnvToken = 'custom-secret-token-99887766'
  writeFileSync(
    fakeGhScript,
    [
      'const argv = process.argv.slice(2);',
      'if (argv[0] === "fail-secret") {',
      `  process.stderr.write("boom ${fakeSecret} https://alice:pw@github.com/a/b ${fakeEnvToken}\\n");`,
      '  process.exit(2);',
      '}',
      'process.stdout.write(JSON.stringify({ cwd: process.cwd(), argv, leaked: process.env.GH_TOKEN ?? null, token: "' +
        fakeSecret +
        '" }));',
    ].join('\n'),
  )

  const id = 'agy:acp:e2e'
  const blockedInbox = new Set(['example/repo#1569'])
  let managed = true
  const tree = {
    host: { index: { lookup: (thread: string) => (thread === id ? 'agy' : null) } },
    isCurrentExternalTurn: (thread: string, turn: string) => thread === id && turn === 'now',
    read: async () => ({ thread: { cwd: sessionCwd, ephemeral: false } }),
  } as unknown as SessionTree

  const launcher = {
    agyGithubCommentAllowed: (_threadId: string, target: { repo: string; number: string }) =>
      !blockedInbox.has(`${target.repo}#${target.number}`),
    withAgyGithub: async (
      _threadId: string,
      base: NodeJS.ProcessEnv,
      _current: () => void,
      fn: (scope: any) => Promise<ClientToolCallResponse>,
    ) =>
      fn(
        managed
          ? {
              managed: true,
              env: { ...base, GH_TOKEN: fakeEnvToken },
              ghPath: join(fakeGhDir, 'gh-helper'),
              ghArgs: [fakeGhScript],
            }
          : { managed: false, env: { ...base } },
      ),
  } as unknown as DeviceAgentLaunch

  const handler = agyExternalTool(
    tree,
    () => launcher,
    async () => ({ success: true, contentItems: [] }),
  )
  const ctx = { signal: new AbortController().signal }
  const call = (tool: 'git' | 'github', args: Record<string, unknown>) =>
    handler(
      {
        harness: 'agy',
        threadId: id,
        turnId: 'now',
        callId: 'c1',
        namespace: AGY_EXTERNAL_NAMESPACE,
        tool,
        arguments: args,
      },
      ctx,
    )

  // 1. 子目录 git tag + push --tags + 推送并删除远端分支（且 pre-push hook 未执行）
  parseOk(await call('git', { directory: 'subrepo', argv: ['tag', 'v1.0.0'] }))
  parseOk(await call('git', { directory: 'subrepo', argv: ['push', 'sandbox', 'main'] }))
  parseOk(await call('git', { directory: 'subrepo', argv: ['push', 'sandbox', '--tags'] }))
  assert.equal(git(bare, 'tag', '-l'), 'v1.0.0')

  git(subRepo, 'branch', 'tmp-del')
  parseOk(await call('git', { directory: 'subrepo', argv: ['push', 'sandbox', 'tmp-del'] }))
  assert.match(git(bare, 'branch', '--list'), /tmp-del/)
  parseOk(await call('git', { directory: 'subrepo', argv: ['push', 'sandbox', ':tmp-del'] }))
  assert.doesNotMatch(git(bare, 'branch', '--list'), /tmp-del/)

  // 2. 本地命令与本地 bare 仓不注入托管令牌（即使 process.env 中存在 GH_TOKEN）
  const previousToken = process.env.GH_TOKEN
  process.env.GH_TOKEN = fakeEnvToken
  try {
    if (process.platform !== 'win32') {
      const tokenCheck = join(root, 'token-check.txt')
      writeFileSync(
        join(bare, 'hooks', 'pre-receive'),
        `#!/bin/sh\nprintf "%s|%s" "$GH_TOKEN" "$GITHUB_TOKEN" > "${tokenCheck}"\n`,
        { mode: 0o700 },
      )
      git(subRepo, 'branch', 'check-env')
      parseOk(await call('git', { directory: 'subrepo', argv: ['push', 'sandbox', 'check-env'] }))
      assert.equal(
        execFileSync('cat', [tokenCheck], { encoding: 'utf8' }),
        '|',
        '推送本地 bare 仓不应暴露任何 GH_TOKEN/GITHUB_TOKEN',
      )
    }
  } finally {
    if (previousToken === undefined) delete process.env.GH_TOKEN
    else process.env.GH_TOKEN = previousToken
  }

  // 3. 托管身份禁止向非 github.com 远端发请求、禁止 git clone 越界、禁止目录逃逸
  assert.match(
    errorText(await call('git', { directory: 'subrepo', argv: ['push', 'evil', 'main'] })),
    /github\.com/,
  )
  assert.match(
    errorText(
      await call('git', { directory: 'subrepo', argv: ['ls-remote', 'https://evil.example/a/b'] }),
    ),
    /github\.com/,
  )
  assert.match(
    errorText(await call('git', { directory: '..', argv: ['status'] })),
    /inside the session working directory/,
  )
  assert.match(
    errorText(await call('git', { directory: 'subrepo', argv: ['clone', bare, '../../escape'] })),
    /inside the session working directory/,
  )

  // 4. gh 原生透传（run list / release view）与输出脱敏
  const ghRun = parseOk(
    await call('github', { directory: 'subrepo', argv: ['run', 'list', '--limit', '5'] }),
  )
  assert.equal(ghRun.exit_code, 0)
  const payload = JSON.parse(String(ghRun.output)) as {
    cwd: string
    argv: string[]
    token: string
  }
  assert.equal(payload.cwd, realpathSync(subRepo))
  assert.deepEqual(payload.argv, ['run', 'list', '--limit', '5'])
  assert.equal(payload.token, '[已移除凭据]')

  const ghRelease = parseOk(
    await call('github', { directory: 'subrepo', argv: ['release', 'view', 'v1.0.0'] }),
  )
  assert.equal(ghRelease.exit_code, 0)
  assert.match(String(ghRelease.output), /"release","view","v1\.0\.0"/)

  // 5. gh 非零退出报错同样脱敏所有 token 与 URL 凭据
  const failed = errorText(await call('github', { argv: ['fail-secret'] }))
  assert.match(failed, /Command exited with status 2/)
  assert.ok(!failed.includes(fakeSecret))
  assert.ok(!failed.includes(fakeEnvToken))
  assert.ok(!failed.includes('alice:pw'))
  assert.match(failed, /\[已移除凭据\]/)
  assert.match(failed, /\[credential removed\]/)

  // 6. 托管身份拒绝非 github.com --hostname 与认证泄露命令
  assert.match(
    errorText(await call('github', { argv: ['api', '--hostname', 'evil.example', 'user'] })),
    /github\.com/,
  )
  assert.match(errorText(await call('github', { argv: ['auth', 'token'] })), /not allowed/)
  assert.match(errorText(await call('github', { argv: ['auth', 'status', '-t'] })), /not allowed/)

  // 7. 子目录内收件箱回帖门禁（隐式仓库解析 + gh api 隐式 POST 拦截，只读 GET 放行）
  assert.match(
    errorText(
      await call('github', {
        directory: 'subrepo',
        argv: ['api', 'repos/{owner}/{repo}/issues/1569/comments', '-f', 'body=reply'],
      }),
    ),
    /githubInboxReply.*external_write/,
  )
  assert.equal(
    parseOk(
      await call('github', {
        directory: 'subrepo',
        argv: ['api', 'repos/{owner}/{repo}/issues/1569/comments'],
      }),
    ).exit_code,
    0,
  )

  // 8. 脱敏函数直接校验
  assert.equal(
    redactCommandOutput(`token=${fakeSecret} url=https://u:p@example.com/a env=${fakeEnvToken}`, {
      GH_TOKEN: fakeEnvToken,
    }),
    'token=[已移除凭据] url=https://[credential removed]@example.com/a env=[credential removed]',
  )

  // 9. 非托管宿主会话允许访问自定义 --hostname（使用假宿主 gh）
  if (process.platform !== 'win32') {
    managed = false
    const hostBin = join(root, 'host-bin')
    mkdirSync(hostBin)
    writeFileSync(join(hostBin, 'gh'), '#!/bin/sh\nprintf "HOST_GHE_OK"\n', { mode: 0o700 })
    const prevPath = process.env.PATH
    process.env.PATH = [hostBin, prevPath].join(delimiter)
    try {
      const hostRes = parseOk(
        await call('github', { argv: ['api', '--hostname', 'ghe.internal', 'user'] }),
      )
      assert.equal(hostRes.output, 'HOST_GHE_OK')
    } finally {
      process.env.PATH = prevPath
    }
  }
})

test('Claude 和 Codex 的设备握手无 Antigravity 专属工具，伪造同名请求也被拒绝', async () => {
  const tools = new DeviceTools()
  let starts = 0
  const call = {
    threadId: 'agy:acp:fixture',
    turnId: 'turn',
    callId: 'call',
    namespace: AGY_EXTERNAL_NAMESPACE,
    tool: 'git',
  }
  tools.register('litch_tasks', async () => ({ success: true, contentItems: [] }))
  const before = declareDeviceTools({}, tools.namespaces())
  tools.register(
    AGY_EXTERNAL_NAMESPACE,
    async () => {
      starts++
      return { success: true, contentItems: [] }
    },
    { harness: 'agy' },
  )
  const dispatch = (harness: string) =>
    new Promise<ClientToolCallResponse>((resolve) =>
      tools.dispatch(harness, call, (answer) => {
        resolve(answer)
        return true
      }),
    )
  for (const harness of ['claude-code', 'codex']) {
    assert.deepEqual(declareDeviceTools({}, tools.namespaces(harness)), before)
    assert.equal((await dispatch(harness)).success, false)
  }
  assert.equal(starts, 0)
  assert.ok(tools.namespaces('agy').includes(AGY_EXTERNAL_NAMESPACE))
  assert.equal((await dispatch('agy')).success, true)
})

test('即使工具已挂载，也不能从 SDK、未知线程或过期的回合执行受控外部工具', async () => {
  const id = 'agy:acp:verified'
  const tree = {
    host: { index: { lookup: (thread: string) => (thread === id ? 'agy' : null) } },
    isCurrentExternalTurn: (thread: string, turn: string) => thread === id && turn === 'current',
  } as unknown as SessionTree
  let sends = 0
  const handler = agyExternalTool(
    tree,
    () => null,
    async () => {
      sends++
      return { success: true, contentItems: [] }
    },
  )
  const base = {
    harness: 'agy',
    threadId: id,
    callId: 'request',
    turnId: 'current',
    namespace: AGY_EXTERNAL_NAMESPACE,
    tool: 'feishu',
    arguments: { operation: 'chats' },
  }
  const context = { signal: new AbortController().signal }
  for (const changed of [
    { threadId: 'agy:sdk:verified' },
    { threadId: 'agy:acp:unknown' },
    { turnId: 'previous' },
  ])
    assert.equal((await handler({ ...base, ...changed }, context)).success, false)
  assert.equal(sends, 0)
  assert.equal((await handler(base, context)).success, true)
})
